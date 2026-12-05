using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// Aplicaciones de notas de crédito de compra a facturas, <c>db-error-backstops</c>: el esquema de
/// <c>aplicaciones_nota_credito_compra</c> probado con SQL crudo sobre la conexión <c>ways_app</c> (NOBYPASSRLS), sin pasar por
/// ningún servicio. Cubre las CHECK, las FKs compuestas, la unicidad parcial, los constraint triggers diferidos (contra la
/// nota, contra la factura, y el tope combinado pagos más notas que mide la función compartida con
/// <c>aplicaciones_pago</c>) y el aislamiento por tenant. Los servicios se prueban en
/// <see cref="AplicacionesDeNotaDeCreditoEndpointsTests"/>.
///
/// Honesto sobre alcanzabilidad: ninguna de estas ramas es alcanzable por un cliente HTTP en operación normal (los
/// escritores miden cada tope bajo lock antes); prueban el respaldo que atrapa una escritura que se salte esos locks.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class AplicacionesNotaCreditoEsquemaTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string TriggerNota = "tg_aplicaciones_nota_credito_no_excede_nota";
    private const string TriggerCompraDeNota = "tg_aplicaciones_nota_credito_no_excede_compra";
    private const string TriggerCompraDePago = "tg_aplicaciones_pago_no_excede_compra";

    private sealed record Prerequisitos(
        int IdTenant, int IdEmpresa, int IdProveedor, int IdProveedorOtro, int IdPuntoVenta, int IdEmpleado,
        int IdTipoFactura, int IdTipoNota);

    private async Task<Prerequisitos> SembrarPrerequisitosAsync(string nombre)
    {
        using var _ = fixture.CreateClient(); // arranca el host (siembra roles, alícuotas, tipos de comprobante)

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var tenant = new Tenant { Nombre = nombre, Estado = EstadoTenant.Activo, CreatedAt = ahora, UpdatedAt = ahora };
        db.Tenants.Add(tenant);
        await db.SaveChangesAsync();

        var empresa = new Empresa { IdTenant = tenant.Id, RazonSocial = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.Empresas.Add(empresa);
        await db.SaveChangesAsync();

        var puntoVenta = new PuntoVenta
        {
            IdTenant = tenant.Id, IdEmpresa = empresa.Id, Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta);
        await db.SaveChangesAsync();

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            IdTenant = tenant.Id, RazonSocial = nombre, IdCondicionFiscal = condicionFiscal.Id, CreatedAt = ahora, UpdatedAt = ahora
        };
        var proveedorOtro = new Proveedor
        {
            IdTenant = tenant.Id, RazonSocial = nombre + "-otro", IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.AddRange(proveedor, proveedorOtro);
        await db.SaveChangesAsync();

        var usuario = new Usuario
        {
            IdTenant = tenant.Id,
            NombreUsuario = "vendedor",
            Mail = $"{nombre.ToLowerInvariant()}@ways.test",
            RolId = (int)RolConocido.Vendedor,
            PasswordHash = "hash-de-prueba",
            PasswordAlgoritmo = "test",
            PasswordActualizadoEl = ahora,
            CreatedAt = ahora,
            UpdatedAt = ahora
        };
        db.Usuarios.Add(usuario);
        await db.SaveChangesAsync();

        var idTipoFactura = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
        var idTipoNota = await db.TiposComprobante.Where(t => t.Codigo == "C-NCA").Select(t => t.Id).SingleAsync();

        return new Prerequisitos(
            tenant.Id, empresa.Id, proveedor.Id, proveedorOtro.Id, puntoVenta.Id, usuario.Id, idTipoFactura, idTipoNota);
    }

    private static NpgsqlParameter P(object? valor) => new() { Value = valor ?? DBNull.Value };

    private static async Task<int> EjecutarAsync(NpgsqlConnection conexion, NpgsqlTransaction? tx, string sql, params object?[] valores)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = tx;
        comando.CommandText = sql;
        foreach (var valor in valores)
        {
            comando.Parameters.Add(P(valor));
        }

        return await comando.ExecuteNonQueryAsync();
    }

    private static async Task<T> EscalarAsync<T>(NpgsqlConnection conexion, string sql, params object?[] valores)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var valor in valores)
        {
            comando.Parameters.Add(P(valor));
        }

        return (T)(await comando.ExecuteScalarAsync())!;
    }

    private static Task<int> InsertarCompraAsync(
        NpgsqlConnection conexion, Prerequisitos p, decimal total, int idTipo, string estado = "confirmada",
        int? idProveedor = null) =>
        EscalarAsync<int>(
            conexion,
            "INSERT INTO comprobantes_compra (id_tenant, id_proveedor, id_tipo_comprobante, numero_externo, " +
            "fecha_comprobante, fecha_recepcion, id_punto_venta, id_empleado, subtotal, descuento_total, total, estado, " +
            "discrimina_iva, created_at, updated_at) " +
            "VALUES ($1, $2, $3, $4::citext, $5, $6, $7, $8, $9, 0, $9, $10::estado_compra, false, now(), now()) " +
            "RETURNING id_comprobante_compra",
            p.IdTenant, idProveedor ?? p.IdProveedor, idTipo, Guid.NewGuid().ToString("N")[..16],
            new DateOnly(2026, 10, 1), DateTimeOffset.UtcNow, p.IdPuntoVenta, p.IdEmpleado, total, estado);

    private static Task<int> InsertarFacturaAsync(
        NpgsqlConnection conexion, Prerequisitos p, decimal total, string estado = "confirmada", int? idProveedor = null) =>
        InsertarCompraAsync(conexion, p, total, p.IdTipoFactura, estado, idProveedor);

    private static Task<int> InsertarNotaAsync(
        NpgsqlConnection conexion, Prerequisitos p, decimal total, string estado = "confirmada", int? idProveedor = null) =>
        InsertarCompraAsync(conexion, p, total, p.IdTipoNota, estado, idProveedor);

    private static Task<int> InsertarPagoAsync(NpgsqlConnection conexion, Prerequisitos p, decimal importe) =>
        EscalarAsync<int>(
            conexion,
            "INSERT INTO pagos (id_tenant, fecha, id_empresa, id_punto_venta, id_turno_caja, id_empleado, categoria, " +
            "origen_fondos, concepto, id_proveedor, importe, created_at, updated_at) " +
            "VALUES ($1, now(), $2, NULL, NULL, $3, 'proveedor'::categoria_pago, 'tesoreria', 'pago de prueba', $4, $5, now(), now()) " +
            "RETURNING id_pago",
            p.IdTenant, p.IdEmpresa, p.IdEmpleado, p.IdProveedor, importe);

    private static Task<int> InsertarAplicacionDePagoAsync(
        NpgsqlConnection conexion, NpgsqlTransaction? tx, Prerequisitos p, int idPago, int idCompra, decimal importe) =>
        EjecutarAsync(
            conexion, tx,
            "INSERT INTO aplicaciones_pago (id_tenant, id_pago, id_comprobante_compra, importe, origen, id_empleado, fecha, " +
            "created_at, updated_at) VALUES ($1, $2, $3, $4, 'aplicacion', $5, now(), now(), now())",
            p.IdTenant, idPago, idCompra, importe, p.IdEmpleado);

    private static Task<int> InsertarAplicacionAsync(
        NpgsqlConnection conexion, NpgsqlTransaction? tx, Prerequisitos p, int idNota, int idFactura, decimal importe,
        DateTimeOffset? baja = null, string origen = "manual") =>
        EjecutarAsync(
            conexion, tx,
            "INSERT INTO aplicaciones_nota_credito_compra (id_tenant, id_nota_credito, id_comprobante_compra, importe, origen, " +
            "id_empleado, fecha, created_at, updated_at, deleted_at) VALUES ($1, $2, $3, $4, $5, $6, now(), now(), now(), $7)",
            p.IdTenant, idNota, idFactura, importe, origen, p.IdEmpleado, baja);

    private static async Task<PostgresException> LaTransaccionFallaAlComitearAsync(
        NpgsqlConnection conexion, Func<NpgsqlTransaction, Task> escribir)
    {
        await using var tx = await conexion.BeginTransactionAsync();
        await escribir(tx);
        return await Assert.ThrowsAsync<PostgresException>(() => tx.CommitAsync());
    }

    private static async Task LaTransaccionComiteaAsync(NpgsqlConnection conexion, Func<NpgsqlTransaction, Task> escribir)
    {
        await using var tx = await conexion.BeginTransactionAsync();
        await escribir(tx);
        await tx.CommitAsync();
    }

    private static void AfirmarRechazo(PostgresException excepcion, string constraint)
    {
        Assert.Equal("23514", excepcion.SqlState);
        Assert.Equal(constraint, excepcion.ConstraintName);
    }

    // ---- CHECK, FKs y unicidad -----------------------------------------------------------------

    [Fact]
    public async Task UnaAplicacionConImporteCeroViolaLaCheckDeImportePositivo()
    {
        var p = await SembrarPrerequisitosAsync(nameof(UnaAplicacionConImporteCeroViolaLaCheckDeImportePositivo));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => InsertarAplicacionAsync(cruda, null, p, nota, factura, 0m));

        AfirmarRechazo(excepcion, "ck_aplicaciones_nota_credito_compra_importe_positivo");
    }

    [Fact]
    public async Task UnOrigenFueraDeManualOAutomaticaViolaLaCheck()
    {
        var p = await SembrarPrerequisitosAsync(nameof(UnOrigenFueraDeManualOAutomaticaViolaLaCheck));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => InsertarAplicacionAsync(cruda, null, p, nota, factura, 10m, origen: "otro"));

        AfirmarRechazo(excepcion, "ck_aplicaciones_nota_credito_compra_origen");
    }

    [Fact]
    public async Task AplicarUnComprobanteASiMismoViolaLaCheckDeComprobantesDistintos()
    {
        var p = await SembrarPrerequisitosAsync(nameof(AplicarUnComprobanteASiMismoViolaLaCheckDeComprobantesDistintos));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => InsertarAplicacionAsync(cruda, null, p, nota, nota, 10m));

        AfirmarRechazo(excepcion, "ck_aplicaciones_nota_credito_compra_comprobantes_distintos");
    }

    [Fact]
    public async Task UnaNotaOUnaFacturaInexistenteOAjenaViolanSuFkCompuesta()
    {
        var p = await SembrarPrerequisitosAsync(nameof(UnaNotaOUnaFacturaInexistenteOAjenaViolanSuFkCompuesta));
        var ajeno = await SembrarPrerequisitosAsync(nameof(UnaNotaOUnaFacturaInexistenteOAjenaViolanSuFkCompuesta) + "Ajeno");
        int facturaAjena;
        await using (var crudaAjena = await fixture.AbrirConexionCrudaAsync("tenant", ajeno.IdTenant))
        {
            facturaAjena = await InsertarFacturaAsync(crudaAjena, ajeno, 100m);
        }

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        var notaInexistente = await Assert.ThrowsAsync<PostgresException>(
            () => InsertarAplicacionAsync(cruda, null, p, 999999, factura, 10m));
        Assert.Equal("23503", notaInexistente.SqlState);
        Assert.Equal("fk_aplicaciones_nota_credito_compra_nota", notaInexistente.ConstraintName);

        var facturaDeOtroTenant = await Assert.ThrowsAsync<PostgresException>(
            () => InsertarAplicacionAsync(cruda, null, p, nota, facturaAjena, 10m));
        Assert.Equal("23503", facturaDeOtroTenant.SqlState);
        Assert.Equal("fk_aplicaciones_nota_credito_compra_compra", facturaDeOtroTenant.ConstraintName);
    }

    [Fact]
    public async Task DosAplicacionesVivasDelMismoParViolanLaUnicidadParcialYUnaDadaDeBajaNo()
    {
        var p = await SembrarPrerequisitosAsync(nameof(DosAplicacionesVivasDelMismoParViolanLaUnicidadParcialYUnaDadaDeBajaNo));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 30m));

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => InsertarAplicacionAsync(cruda, null, p, nota, factura, 20m));
        Assert.Equal("23505", excepcion.SqlState);
        Assert.Equal("ux_aplicaciones_nota_credito_compra_par", excepcion.ConstraintName);

        // Una fila dada de baja del mismo par no choca: la unicidad es solo entre las vivas.
        await LaTransaccionComiteaAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 20m, baja: DateTimeOffset.UtcNow));
    }

    // ---- constraint trigger contra la nota -------------------------------------------------------

    /// <summary>LA CLÁUSULA: lo aplicado de una nota no puede superar su total; falla AL COMITEAR (el trigger es diferido) con
    /// 23514 y el nombre del trigger como constraint, que es lo que traduce <c>ManejadorDeErrores</c>. Las facturas son de
    /// total grande: lo único que se excede es la nota.</summary>
    [Fact]
    public async Task AplicarMasQueElTotalDeLaNotaFallaAlComitearConElNombreDelTrigger()
    {
        var p = await SembrarPrerequisitosAsync(nameof(AplicarMasQueElTotalDeLaNotaFallaAlComitearConElNombreDelTrigger));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var facturaA = await InsertarFacturaAsync(cruda, p, 1000m);
        var facturaB = await InsertarFacturaAsync(cruda, p, 1000m);

        var excepcion = await LaTransaccionFallaAlComitearAsync(cruda, async tx =>
        {
            await InsertarAplicacionAsync(cruda, tx, p, nota, facturaA, 60m);
            await InsertarAplicacionAsync(cruda, tx, p, nota, facturaB, 60m);
        });

        AfirmarRechazo(excepcion, TriggerNota);
        Assert.Equal(0L, await EscalarAsync<long>(cruda, "SELECT count(*) FROM aplicaciones_nota_credito_compra WHERE id_nota_credito = $1", nota));

        // Exactamente el total de la nota, repartido entre dos facturas, comitea.
        await LaTransaccionComiteaAsync(cruda, async tx =>
        {
            await InsertarAplicacionAsync(cruda, tx, p, nota, facturaA, 60m);
            await InsertarAplicacionAsync(cruda, tx, p, nota, facturaB, 40m);
        });
    }

    [Theory]
    [InlineData("borrador")]
    [InlineData("anulada")]
    public async Task AplicarUnaNotaQueNoEstaConfirmadaFallaAlComitear(string estado)
    {
        var p = await SembrarPrerequisitosAsync(nameof(AplicarUnaNotaQueNoEstaConfirmadaFallaAlComitear) + estado);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m, estado);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        var excepcion = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 50m));

        AfirmarRechazo(excepcion, TriggerNota);
    }

    [Fact]
    public async Task AplicarUnComprobanteQueNoEsUnaNotaDeCreditoFallaAlComitear()
    {
        var p = await SembrarPrerequisitosAsync(nameof(AplicarUnComprobanteQueNoEsUnaNotaDeCreditoFallaAlComitear));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var comoNota = await InsertarFacturaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        var excepcion = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, comoNota, factura, 50m));

        AfirmarRechazo(excepcion, TriggerNota);
    }

    [Fact]
    public async Task UnaAplicacionDadaDeBajaNoCuentaNiExigeUnaNotaConfirmada()
    {
        var p = await SembrarPrerequisitosAsync(nameof(UnaAplicacionDadaDeBajaNoCuentaNiExigeUnaNotaConfirmada));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m, "anulada");
        var factura = await InsertarFacturaAsync(cruda, p, 1000m);

        await LaTransaccionComiteaAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 500m, baja: DateTimeOffset.UtcNow));
    }

    /// <summary>Anular una nota con aplicaciones vivas falla al commit (el trigger de <c>comprobantes_compra</c> vuelve a medir la
    /// nota); liberarlas en la misma transacción comitea. Sin <c>tg_comprobantes_compra_admiten_aplicaciones_de_nota</c> el UPDATE
    /// pasaría en silencio: ninguno de los otros triggers mira esa tabla.</summary>
    [Fact]
    public async Task AnularOCambiarDeProveedorUnaNotaConAplicacionesVivasFallaAlComitear()
    {
        var p = await SembrarPrerequisitosAsync(nameof(AnularOCambiarDeProveedorUnaNotaConAplicacionesVivasFallaAlComitear));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 1000m);
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 80m));

        var anulacion = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => EjecutarAsync(
                cruda, tx, "UPDATE comprobantes_compra SET estado = 'anulada' WHERE id_comprobante_compra = $1", nota));
        AfirmarRechazo(anulacion, TriggerNota);

        var porProveedor = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => EjecutarAsync(
                cruda, tx, "UPDATE comprobantes_compra SET id_proveedor = $1 WHERE id_comprobante_compra = $2",
                p.IdProveedorOtro, nota));
        AfirmarRechazo(porProveedor, TriggerCompraDeNota);

        await LaTransaccionComiteaAsync(cruda, async tx =>
        {
            await EjecutarAsync(cruda, tx, "UPDATE comprobantes_compra SET estado = 'anulada' WHERE id_comprobante_compra = $1", nota);
            await EjecutarAsync(
                cruda, tx, "UPDATE aplicaciones_nota_credito_compra SET deleted_at = now() WHERE id_nota_credito = $1", nota);
        });
    }

    // ---- constraint trigger contra la factura ----------------------------------------------------

    [Theory]
    [InlineData("borrador")]
    [InlineData("anulada")]
    public async Task AplicarAUnaFacturaQueNoEstaConfirmadaFallaAlComitear(string estado)
    {
        var p = await SembrarPrerequisitosAsync(nameof(AplicarAUnaFacturaQueNoEstaConfirmadaFallaAlComitear) + estado);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m, estado);

        var excepcion = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 50m));

        AfirmarRechazo(excepcion, TriggerCompraDePago);
    }

    [Fact]
    public async Task AplicarUnaNotaAOtraNotaOAUnaFacturaDeOtroProveedorFallaAlComitear()
    {
        var p = await SembrarPrerequisitosAsync(nameof(AplicarUnaNotaAOtraNotaOAUnaFacturaDeOtroProveedorFallaAlComitear));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var otraNota = await InsertarNotaAsync(cruda, p, 100m);
        var facturaDeOtro = await InsertarFacturaAsync(cruda, p, 100m, idProveedor: p.IdProveedorOtro);

        var aOtraNota = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, otraNota, 50m));
        AfirmarRechazo(aOtraNota, TriggerCompraDeNota);

        var aFacturaDeOtro = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, facturaDeOtro, 50m));
        AfirmarRechazo(aFacturaDeOtro, TriggerCompraDeNota);
    }

    /// <summary>LA CLÁUSULA del tope combinado: ni los pagos ni las notas solos superan el total de la factura, pero juntos sí.
    /// La función compartida suma las dos tablas y levanta el trigger de la factura de las aplicaciones de pago.</summary>
    [Fact]
    public async Task PagosYNotasQueEnConjuntoSuperanElTotalDeLaFacturaFallanAlComitearDesdeCualquierLado()
    {
        var p = await SembrarPrerequisitosAsync(nameof(PagosYNotasQueEnConjuntoSuperanElTotalDeLaFacturaFallanAlComitearDesdeCualquierLado));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 500m);
        var pago = await InsertarPagoAsync(cruda, p, 500m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        // Cada lado solo cabe en la factura (60 y 60 cada uno por separado), los dos juntos no (120 > 100).
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 60m));

        var desdeElPago = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionDePagoAsync(cruda, tx, p, pago, factura, 60m));
        AfirmarRechazo(desdeElPago, TriggerCompraDePago);

        // Desde el lado de las notas: la factura ya tiene 60 de un pago, otra nota con 60 la desborda.
        await LaTransaccionComiteaAsync(
            cruda, tx => EjecutarAsync(cruda, tx, "UPDATE aplicaciones_nota_credito_compra SET deleted_at = now() WHERE id_comprobante_compra = $1", factura));
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionDePagoAsync(cruda, tx, p, pago, factura, 60m));
        var desdeLaNota = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 60m));
        AfirmarRechazo(desdeLaNota, TriggerCompraDePago);

        // Lo que entra justo en el total, sumando las dos tablas, comitea.
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 40m));
    }

    [Fact]
    public async Task BajarElTotalAnularOCambiarDeProveedorUnaFacturaConNotasAplicadasFallaAlComitear()
    {
        var p = await SembrarPrerequisitosAsync(nameof(BajarElTotalAnularOCambiarDeProveedorUnaFacturaConNotasAplicadasFallaAlComitear));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 80m));

        var bajaDelTotal = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => EjecutarAsync(cruda, tx, "UPDATE comprobantes_compra SET total = 50 WHERE id_comprobante_compra = $1", factura));
        AfirmarRechazo(bajaDelTotal, TriggerCompraDePago);

        var anulacion = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => EjecutarAsync(
                cruda, tx, "UPDATE comprobantes_compra SET estado = 'anulada' WHERE id_comprobante_compra = $1", factura));
        AfirmarRechazo(anulacion, TriggerCompraDePago);

        var porProveedor = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => EjecutarAsync(
                cruda, tx, "UPDATE comprobantes_compra SET id_proveedor = $1 WHERE id_comprobante_compra = $2",
                p.IdProveedorOtro, factura));
        AfirmarRechazo(porProveedor, TriggerCompraDeNota);

        await LaTransaccionComiteaAsync(cruda, async tx =>
        {
            await EjecutarAsync(cruda, tx, "UPDATE comprobantes_compra SET estado = 'anulada' WHERE id_comprobante_compra = $1", factura);
            await EjecutarAsync(
                cruda, tx, "UPDATE aplicaciones_nota_credito_compra SET deleted_at = now() WHERE id_comprobante_compra = $1", factura);
        });
    }

    /// <summary>Regresión de la función compartida: las aplicaciones de pago, sin ninguna nota, siguen rechazándose por su
    /// propio trigger con el mismo nombre de siempre.</summary>
    [Fact]
    public async Task LosPagosSolosQueSuperanLaFacturaSiguenFallandoConElTriggerDeSiempre()
    {
        var p = await SembrarPrerequisitosAsync(nameof(LosPagosSolosQueSuperanLaFacturaSiguenFallandoConElTriggerDeSiempre));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var pago = await InsertarPagoAsync(cruda, p, 500m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);

        var excepcion = await LaTransaccionFallaAlComitearAsync(
            cruda, tx => InsertarAplicacionDePagoAsync(cruda, tx, p, pago, factura, 150m));

        AfirmarRechazo(excepcion, TriggerCompraDePago);
    }

    // ---- aislamiento por tenant ------------------------------------------------------------------

    /// <summary>RLS bajo <c>ways_app</c> (NOBYPASSRLS): otro tenant no ve las aplicaciones y un UPDATE suyo afecta cero filas.
    /// El UPDATE bloqueado por RLS no lanza: devuelve 0 filas, y es eso lo que se afirma.</summary>
    [Fact]
    public async Task OtroTenantNoVeNiTocaLasAplicacionesDeNotasDeCredito()
    {
        var p = await SembrarPrerequisitosAsync(nameof(OtroTenantNoVeNiTocaLasAplicacionesDeNotasDeCredito));
        var ajeno = await SembrarPrerequisitosAsync(nameof(OtroTenantNoVeNiTocaLasAplicacionesDeNotasDeCredito) + "Ajeno");
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", p.IdTenant);
        var nota = await InsertarNotaAsync(cruda, p, 100m);
        var factura = await InsertarFacturaAsync(cruda, p, 100m);
        await LaTransaccionComiteaAsync(cruda, tx => InsertarAplicacionAsync(cruda, tx, p, nota, factura, 30m));

        await using var crudaAjena = await fixture.AbrirConexionCrudaAsync("tenant", ajeno.IdTenant);
        Assert.Equal(0L, await EscalarAsync<long>(crudaAjena, "SELECT count(*) FROM aplicaciones_nota_credito_compra"));
        Assert.Equal(
            0, await EjecutarAsync(crudaAjena, null, "UPDATE aplicaciones_nota_credito_compra SET importe = 1 WHERE id_nota_credito = $1", nota));

        Assert.Equal(1L, await EscalarAsync<long>(cruda, "SELECT count(*) FROM aplicaciones_nota_credito_compra"));
        Assert.Equal(
            30m, await EscalarAsync<decimal>(cruda, "SELECT importe FROM aplicaciones_nota_credito_compra WHERE id_nota_credito = $1", nota));
    }
}
