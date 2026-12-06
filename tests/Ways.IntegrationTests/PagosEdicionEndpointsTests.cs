using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.Compras;
using Ways.Application.Pagos;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Pagos;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// Edición y baja de pagos: <c>PUT /api/pagos/{id}</c> (POS, turno abierto),
/// <c>PUT /api/pagos/administracion/{id}</c> y <c>DELETE /api/pagos/administracion/{id}</c>
/// (admin, cualquier pago), con sus ajustes de cuenta corriente de proveedor y de tesorería, el
/// recálculo del arqueo de un turno cerrado y la auditoría.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PagosEdicionEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordVendedor = "una-contraseña-larga";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, int IdAdmin, HttpClient Admin, int IdProveedor,
        int IdProveedor2, int IdArea, int IdMedioEfectivo, int IdMedioElectronico, string MailAdmin,
        string PasswordAdmin);

    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var ahora = DateTimeOffset.UtcNow;

        var idMedioEfectivo = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var idMedioElectronico = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Electronico).Select(m => m.Id).FirstAsync();

        await using var dbPlataforma = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = $"{nombre}-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        dbPlataforma.Areas.Add(area);

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        dbPlataforma.CondicionesFiscales.Add(condicionFiscal);
        await dbPlataforma.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(),
            IdTenant = resultado.IdTenant, RazonSocial = nombre, IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var proveedor2 = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(),
            IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-otro", IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        dbPlataforma.Proveedores.AddRange(proveedor, proveedor2);
        await dbPlataforma.SaveChangesAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, resultado.IdUsuarioAdmin, admin,
            proveedor.Id, proveedor2.Id, area.Id, idMedioEfectivo, idMedioElectronico, mailAdmin,
            resultado.PasswordTemporal);
    }

    private async Task<(HttpClient Cliente, int IdUsuario)> CrearVendedorAsync(Contexto ctx, string nombre)
    {
        var mailVendedor = $"{nombre.ToLowerInvariant()}-vendedor@ways.test";
        var alta = await ctx.Admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("vendedor-edicion", mailVendedor, (int)RolConocido.Vendedor, PasswordVendedor));
        var cuerpo = await alta.Content.ReadAsStringAsync();
        Assert.True(alta.StatusCode == HttpStatusCode.Created, cuerpo);
        var idUsuario = JsonDocument.Parse(cuerpo).RootElement.GetProperty("id").GetInt32();

        var vendedor = fixture.CreateClient();
        var login = await vendedor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailVendedor, PasswordVendedor));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return (vendedor, idUsuario);
    }

    private async Task<int> SembrarMedioAsync(Contexto ctx, string nombre)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var medio = new MedioPago
        {
            IdTenant = ctx.IdTenant, Nombre = nombre, Orden = 50, Comportamiento = ComportamientoMedioPago.Electronico,
            AdmiteVuelto = false, RequiereReferencia = false, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.MediosPago.Add(medio);
        await db.SaveChangesAsync();
        return medio.Id;
    }

    private static async Task<int> AbrirTurnoAsync(Contexto ctx, decimal fondoInicial)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync(
            "/api/caja/turnos", new SolicitudDeApertura(ctx.IdPuntoVenta, fondoInicial, null));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<TurnoResumen>(cuerpo, OpcionesJson)!.Id;
    }

    private static async Task CerrarTurnoAsync(HttpClient cliente, int idTurno, params ConteoDeclarado[] conteos)
    {
        var respuesta = await cliente.PostAsJsonAsync(
            $"/api/caja/turnos/{idTurno}/cierre", new SolicitudDeCierre(conteos, null));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
    }

    private static async Task<PagoRegistrado> RegistrarPagoPosAsync(
        HttpClient cliente, Contexto ctx, decimal importe, int idMedioPago,
        CategoriaPago categoria = CategoriaPago.Otros, int? idProveedor = null,
        OrigenFondosPago origen = OrigenFondosPago.CajaTurno)
    {
        var respuesta = await cliente.PostAsJsonAsync(
            "/api/pagos",
            PagoDeUnMedio.Pos(
                ctx.IdPuntoVenta, categoria, idProveedor, null, "Gasto original", null, idMedioPago, null, importe,
                origenFondos: origen));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<PagoRegistrado>(cuerpo, OpcionesJson)!;
    }

    private static async Task<PagoRegistrado> RegistrarPagoAdminAsync(
        Contexto ctx, decimal importe, CategoriaPago categoria = CategoriaPago.Otros, int? idProveedor = null,
        int? idPuntoVenta = null, int? idComprobanteCompra = null)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync(
            "/api/pagos/administracion",
            PagoDeUnMedio.Administracion(
                DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-1)), ctx.IdEmpresa, idPuntoVenta, categoria, idProveedor,
                null, "Gasto admin", null, ctx.IdMedioEfectivo, null, importe, idComprobanteCompra));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<PagoRegistrado>(cuerpo, OpcionesJson)!;
    }

    private static SolicitudDeEdicionDePagoConLineas Edicion(
        decimal importe, int idMedioPago, CategoriaPago categoria = CategoriaPago.Otros, int? idProveedor = null,
        int? idArea = null, string concepto = "Concepto editado", string? detalle = null, string? numeroFactura = null) =>
        PagoDeUnMedio.Edicion(categoria, idProveedor, idArea, concepto, detalle, idMedioPago, numeroFactura, importe);

    private static async Task<HttpResponseMessage> EditarPosAsync(HttpClient cliente, int idPago, SolicitudDeEdicionDePagoConLineas solicitud) =>
        await cliente.PutAsJsonAsync($"/api/pagos/{idPago}", solicitud);

    private static async Task<HttpResponseMessage> EditarAdminAsync(HttpClient cliente, int idPago, SolicitudDeEdicionDePagoConLineas solicitud) =>
        await cliente.PutAsJsonAsync($"/api/pagos/administracion/{idPago}", solicitud);

    private static async Task<string> CodigoDeErrorAsync(HttpResponseMessage respuesta) =>
        JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement.GetProperty("codigo").GetString()!;

    private WaysDbContext Db(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    // ---- POS ---------------------------------------------------------------------------------

    /// <summary>Prueba positiva por rol de la ruta del allowlist de
    /// <c>SuperficieDeAutorizacionTests</c>: un Vendedor edita el pago de su turno abierto, la
    /// fila guarda cada campo editado, el pago al proveedor se ajusta por la diferencia sobre una
    /// deuda previa y la auditoría registra al Vendedor como actor.</summary>
    [Fact]
    public async Task UnVendedorEditaUnPagoDeSuTurnoAbierto()
    {
        var ctx = await PrepararAsync(nameof(UnVendedorEditaUnPagoDeSuTurnoAbierto));
        var (vendedor, idVendedor) = await CrearVendedorAsync(ctx, nameof(UnVendedorEditaUnPagoDeSuTurnoAbierto));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);

        await RegistrarPagoPosAsync(vendedor, ctx, 1000m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor);
        var pago = await RegistrarPagoPosAsync(vendedor, ctx, 300m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor);

        var respuesta = await EditarPosAsync(vendedor, pago.Id, Edicion(
            120m, ctx.IdMedioElectronico, CategoriaPago.Proveedor, ctx.IdProveedor, ctx.IdArea, "Flete corregido",
            "Detalle nuevo", "0001-00000077"));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);

        var editado = JsonSerializer.Deserialize<PagoRegistrado>(cuerpo, OpcionesJson)!;
        Assert.Equal(120m, editado.Importe);
        Assert.Equal(idTurno, editado.IdTurnoCaja);

        await using var db = Db(ctx);
        var fila = await db.Pagos.SingleAsync(g => g.Id == pago.Id);
        Assert.Equal(CategoriaPago.Proveedor, fila.Categoria);
        Assert.Equal(ctx.IdProveedor, fila.IdProveedor);
        Assert.Equal(ctx.IdArea, fila.IdArea);
        Assert.Equal("Flete corregido", fila.Concepto);
        Assert.Equal("Detalle nuevo", fila.Detalle);
        Assert.Equal("0001-00000077", fila.NumeroFactura);
        Assert.Equal(120m, fila.Importe);
        Assert.Equal(OrigenFondosPago.CajaTurno, fila.OrigenFondos);
        Assert.Equal(idTurno, fila.IdTurnoCaja);

        // E2-S1: el único ítem sigue a la cabecera en el mismo guardado.
        var itemEditado = await db.ItemsPago.SingleAsync(i => i.IdPago == pago.Id);
        Assert.Equal((ctx.IdMedioElectronico, 120m), (itemEditado.IdMedioPago, itemEditado.Importe));

        Assert.Equal(-1120m, await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync());
        var ajuste = await db.MovimientosCuentaCorrienteProveedor
            .SingleAsync(m => m.IdProveedor == ctx.IdProveedor && m.Tipo == TipoMovimientoCcProveedor.Ajuste);
        Assert.Equal(180m, ajuste.Importe);
        Assert.Equal(-1120m, ajuste.SaldoResultante);
        Assert.Equal($"Edición del gasto #{pago.Id}", ajuste.Detalle);
        Assert.Null(ajuste.IdPago);
        Assert.Equal(ctx.IdPuntoVenta, ajuste.IdPuntoVenta);
        Assert.Equal(idVendedor, ajuste.IdEmpleado);

        Assert.Equal(0, await db.MovimientosTesoreria.CountAsync(m => m.Tipo == TipoMovimientoTesoreria.Ajuste));

        var auditoria = await db.Auditoria.SingleAsync(a => a.Accion == "pago.edicion" && a.IdEntidad == pago.Id);
        Assert.Equal("pago", auditoria.Entidad);
        Assert.Equal(idVendedor, auditoria.IdActor);
        var anterior = JsonDocument.Parse(auditoria.ValorAnterior!).RootElement;
        var nuevo = JsonDocument.Parse(auditoria.ValorNuevo).RootElement;
        Assert.Equal(300m, anterior.GetProperty("importe").GetDecimal());
        Assert.Equal("Gasto original", anterior.GetProperty("concepto").GetString());
        Assert.Equal(120m, nuevo.GetProperty("importe").GetDecimal());
        Assert.Equal("Flete corregido", nuevo.GetProperty("concepto").GetString());
        Assert.Equal(ctx.IdMedioElectronico, nuevo.GetProperty("id_medio_pago").GetInt32());

        // E2-S2: el payload suma el reparto por medio leído de los ítems.
        var lineaAnterior = Assert.Single(anterior.GetProperty("lineas").EnumerateArray());
        Assert.Equal(300m, lineaAnterior.GetProperty("importe").GetDecimal());
        var lineaNueva = Assert.Single(nuevo.GetProperty("lineas").EnumerateArray());
        Assert.Equal(ctx.IdMedioElectronico, lineaNueva.GetProperty("id_medio_pago").GetInt32());
        Assert.Equal(120m, lineaNueva.GetProperty("importe").GetDecimal());
    }

    [Fact]
    public async Task EditarUnPagoDeTesoreriaEncadenaAjustesDeEgresoYDeIngreso()
    {
        var ctx = await PrepararAsync(nameof(EditarUnPagoDeTesoreriaEncadenaAjustesDeEgresoYDeIngreso));
        await AbrirTurnoAsync(ctx, 0m);
        var pago = await RegistrarPagoPosAsync(
            ctx.Admin, ctx, 200m, ctx.IdMedioEfectivo, origen: OrigenFondosPago.Tesoreria);

        Assert.Equal(HttpStatusCode.OK, (await EditarPosAsync(ctx.Admin, pago.Id, Edicion(260m, ctx.IdMedioEfectivo))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await EditarPosAsync(ctx.Admin, pago.Id, Edicion(150m, ctx.IdMedioEfectivo))).StatusCode);

        await using var db = Db(ctx);
        var cadena = await db.MovimientosTesoreria
            .Where(m => m.IdEmpresa == ctx.IdEmpresa).OrderBy(m => m.Id).ToListAsync();

        Assert.Equal(3, cadena.Count);
        Assert.Equal((TipoMovimientoTesoreria.Pago, 0m, 0m, 200m, -200m), Fila(cadena[0]));
        Assert.Equal((TipoMovimientoTesoreria.Ajuste, -200m, 0m, 60m, -260m), Fila(cadena[1]));
        Assert.Equal((TipoMovimientoTesoreria.Ajuste, -260m, 110m, 0m, -150m), Fila(cadena[2]));
        Assert.All(cadena.Skip(1), m => Assert.Equal($"Edición del gasto #{pago.Id}", m.Concepto));
        Assert.All(cadena.Skip(1), m => Assert.Null(m.IdPago));

        static (TipoMovimientoTesoreria, decimal, decimal, decimal, decimal) Fila(MovimientoTesoreria m) =>
            (m.Tipo, m.Inicio, m.Ingreso, m.Egreso, m.Final);
    }

    /// <summary>LA CLÁUSULA: el <c>409 gasto_turno_cerrado</c> del POS se decide con el estado
    /// leído BAJO el lock del turno — no hay otro chequeo de estado antes de la transacción, así
    /// que este test secuencial lo alcanza directo.</summary>
    [Fact]
    public async Task ElPosNoEditaUnPagoDeUnTurnoCerradoNiUnoSinTurno()
    {
        var ctx = await PrepararAsync(nameof(ElPosNoEditaUnPagoDeUnTurnoCerradoNiUnoSinTurno));
        var idTurno = await AbrirTurnoAsync(ctx, 500m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 400m));
        var pagoAdmin = await RegistrarPagoAdminAsync(ctx, 70m);

        var respuesta = await EditarPosAsync(ctx.Admin, pago.Id, Edicion(10m, ctx.IdMedioEfectivo));
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("gasto_turno_cerrado", await CodigoDeErrorAsync(respuesta));

        var sinTurno = await EditarPosAsync(ctx.Admin, pagoAdmin.Id, Edicion(10m, ctx.IdMedioEfectivo));
        Assert.Equal(HttpStatusCode.Conflict, sinTurno.StatusCode);
        Assert.Equal("gasto_turno_cerrado", await CodigoDeErrorAsync(sinTurno));

        await using var db = Db(ctx);
        Assert.Equal(100m, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.Importe).SingleAsync());
        var arqueo = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurno);
        Assert.Equal(400m, arqueo.ImporteEsperado);
        Assert.Null(arqueo.ImporteEsperadoOriginal);
        Assert.Null(await db.TurnosCaja.Where(t => t.Id == idTurno).Select(t => t.FechaRecalculo).SingleAsync());
        Assert.Equal(0, await db.Auditoria.CountAsync(a => a.Accion == "pago.edicion"));
    }

    [Fact]
    public async Task UnPagoInexistenteDeOtroTenantODadoDeBajaEs404()
    {
        var ctx = await PrepararAsync(nameof(UnPagoInexistenteDeOtroTenantODadoDeBajaEs404));
        var otro = await PrepararAsync(nameof(UnPagoInexistenteDeOtroTenantODadoDeBajaEs404) + "B");
        await AbrirTurnoAsync(otro, 0m);
        var ajeno = await RegistrarPagoPosAsync(otro.Admin, otro, 50m, otro.IdMedioEfectivo);

        Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(ctx.Admin, ajeno.Id, Edicion(10m, ctx.IdMedioEfectivo))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await EditarAdminAsync(ctx.Admin, ajeno.Id, Edicion(10m, ctx.IdMedioEfectivo))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{ajeno.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(ctx.Admin, int.MaxValue, Edicion(10m, ctx.IdMedioEfectivo))).StatusCode);

        await using var db = Db(otro);
        Assert.Equal(50m, await db.Pagos.Where(g => g.Id == ajeno.Id).Select(g => g.Importe).SingleAsync());
    }

    /// <summary>update-404-first: un id inexistente responde 404 aunque el cuerpo sea inválido, en las dos rutas.</summary>
    [Fact]
    public async Task UnPagoInexistenteConCuerpoInvalidoEs404()
    {
        var ctx = await PrepararAsync(nameof(UnPagoInexistenteConCuerpoInvalidoEs404));

        foreach (var invalida in new[]
                 {
                     Edicion(0m, ctx.IdMedioEfectivo),
                     Edicion(-5m, ctx.IdMedioEfectivo),
                     Edicion(10m, ctx.IdMedioEfectivo, concepto: "  ")
                 })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(ctx.Admin, int.MaxValue, invalida)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await EditarAdminAsync(ctx.Admin, int.MaxValue, invalida)).StatusCode);
        }
    }

    /// <summary>Un importe con más de 2 decimales se rechaza en el alta y en la edición con 400
    /// <c>pago_linea_importe_invalido</c>: no se redondea en silencio y el pago queda como estaba.</summary>
    [Fact]
    public async Task UnImporteConMasDeDosDecimalesSeRechazaEnElAltaYEnLaEdicion()
    {
        var ctx = await PrepararAsync(nameof(UnImporteConMasDeDosDecimalesSeRechazaEnElAltaYEnLaEdicion));
        await AbrirTurnoAsync(ctx, 0m);

        var alta = await ctx.Admin.PostAsJsonAsync(
            "/api/pagos",
            PagoDeUnMedio.Pos(
                ctx.IdPuntoVenta, CategoriaPago.Otros, null, null, "Gasto con tres decimales", null,
                ctx.IdMedioEfectivo, null, 10.005m));
        Assert.Equal(HttpStatusCode.BadRequest, alta.StatusCode);
        Assert.Equal("pago_linea_importe_invalido", await CodigoDeErrorAsync(alta));

        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 10m, ctx.IdMedioEfectivo);
        var edicion = await EditarPosAsync(ctx.Admin, pago.Id, Edicion(20.005m, ctx.IdMedioEfectivo));
        Assert.Equal(HttpStatusCode.BadRequest, edicion.StatusCode);
        Assert.Equal("pago_linea_importe_invalido", await CodigoDeErrorAsync(edicion));

        await using var db = Db(ctx);
        Assert.Equal(10m, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.Importe).SingleAsync());
    }

    [Fact]
    public async Task LaEdicionReusaLasValidacionesDelAlta()
    {
        var ctx = await PrepararAsync(nameof(LaEdicionReusaLasValidacionesDelAlta));
        await AbrirTurnoAsync(ctx, 0m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        var idCuentaCorriente = await MedioDeCuentaCorrienteAsync(ctx);

        Assert.Equal("pago_linea_importe_invalido", await CodigoDeErrorAsync(await EditarPosAsync(ctx.Admin, pago.Id, Edicion(0m, ctx.IdMedioEfectivo))));
        Assert.Equal("gasto_concepto_requerido", await CodigoDeErrorAsync(await EditarPosAsync(ctx.Admin, pago.Id, Edicion(5m, ctx.IdMedioEfectivo, concepto: "  "))));
        Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(ctx.Admin, pago.Id, Edicion(5m, int.MaxValue))).StatusCode);
        Assert.Equal("gasto_medio_pago_cuenta_corriente_invalido", await CodigoDeErrorAsync(await EditarPosAsync(ctx.Admin, pago.Id, Edicion(5m, idCuentaCorriente))));
        Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(ctx.Admin, pago.Id, Edicion(5m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, int.MaxValue))).StatusCode);

        await using var db = Db(ctx);
        Assert.Equal(100m, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.Importe).SingleAsync());
    }

    /// <summary>OD4: solo una referencia NUEVA debe apuntar a una fila visible. Un pago cuyo medio de
    /// pago o proveedor se dio de baja después sigue siendo editable mientras la edición no cambie esa
    /// referencia; cambiarla a una fila dada de baja es 404.</summary>
    [Fact]
    public async Task LaEdicionConservaUnMedioDeBajaPeroNoAdmiteUnoNuevoDeBaja()
    {
        var ctx = await PrepararAsync(nameof(LaEdicionConservaUnMedioDeBajaPeroNoAdmiteUnoNuevoDeBaja));
        await AbrirTurnoAsync(ctx, 0m);
        var idMedioBaja = await SembrarMedioAsync(ctx, "Medio a dar de baja");
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, idMedioBaja);
        var idMedioOtroBaja = await SembrarMedioAsync(ctx, "Otro medio de baja");
        await DarDeBajaMedioAsync(ctx, idMedioBaja);
        await DarDeBajaMedioAsync(ctx, idMedioOtroBaja);

        Assert.Equal(HttpStatusCode.OK, (await EditarPosAsync(ctx.Admin, pago.Id, Edicion(80m, idMedioBaja))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(ctx.Admin, pago.Id, Edicion(70m, idMedioBaja))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(ctx.Admin, pago.Id, Edicion(60m, idMedioOtroBaja))).StatusCode);

        await using var db = Db(ctx);
        var fila = await db.Pagos.SingleAsync(g => g.Id == pago.Id);
        Assert.Equal(70m, fila.Importe);

        var item = await db.ItemsPago.SingleAsync(i => i.IdPago == pago.Id);
        Assert.Equal((idMedioBaja, 70m), (item.IdMedioPago, item.Importe));
    }

    [Fact]
    public async Task LaEdicionConservaUnProveedorDeBajaPeroNoAdmiteUnoNuevoDeBaja()
    {
        var ctx = await PrepararAsync(nameof(LaEdicionConservaUnProveedorDeBajaPeroNoAdmiteUnoNuevoDeBaja));
        await AbrirTurnoAsync(ctx, 0m);
        var pago = await RegistrarPagoPosAsync(
            ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor);
        await DarDeBajaProveedorAsync(ctx, ctx.IdProveedor);
        await DarDeBajaProveedorAsync(ctx, ctx.IdProveedor2);

        Assert.Equal(HttpStatusCode.OK, (await EditarPosAsync(
            ctx.Admin, pago.Id, Edicion(80m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await EditarPosAsync(
            ctx.Admin, pago.Id, Edicion(60m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor2))).StatusCode);

        await using var db = Db(ctx);
        var fila = await db.Pagos.SingleAsync(g => g.Id == pago.Id);
        Assert.Equal(80m, fila.Importe);
        Assert.Equal(ctx.IdProveedor, fila.IdProveedor);
    }

    private async Task DarDeBajaMedioAsync(Contexto ctx, int idMedio)
    {
        await using var db = Db(ctx);
        var medio = await db.MediosPago.SingleAsync(m => m.Id == idMedio);
        medio.DeletedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    private async Task DarDeBajaProveedorAsync(Contexto ctx, int idProveedor)
    {
        await using var db = Db(ctx);
        var proveedor = await db.Proveedores.SingleAsync(p => p.Id == idProveedor);
        proveedor.DeletedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    private async Task<int> MedioDeCuentaCorrienteAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        var existente = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.CuentaCorriente).Select(m => (int?)m.Id).FirstOrDefaultAsync();
        if (existente is { } id)
        {
            return id;
        }

        var ahora = DateTimeOffset.UtcNow;
        var medio = new MedioPago
        {
            IdTenant = ctx.IdTenant, Nombre = "Cuenta corriente", Orden = 60, Comportamiento = ComportamientoMedioPago.CuentaCorriente,
            AdmiteVuelto = false, RequiereReferencia = false, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.MediosPago.Add(medio);
        await db.SaveChangesAsync();
        return medio.Id;
    }

    // ---- autorización ------------------------------------------------------------------------

    [Fact]
    public async Task UnVendedorNoUsaLasRutasDeAdministracion()
    {
        var ctx = await PrepararAsync(nameof(UnVendedorNoUsaLasRutasDeAdministracion));
        var (vendedor, _) = await CrearVendedorAsync(ctx, nameof(UnVendedorNoUsaLasRutasDeAdministracion));
        var pago = await RegistrarPagoAdminAsync(ctx, 90m);

        Assert.Equal(HttpStatusCode.Forbidden, (await EditarAdminAsync(vendedor, pago.Id, Edicion(10m, ctx.IdMedioEfectivo))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await vendedor.DeleteAsync($"/api/pagos/administracion/{pago.Id}")).StatusCode);

        await using var db = Db(ctx);
        Assert.Equal(90m, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.Importe).SingleAsync());
    }

    // ---- administración: turno cerrado --------------------------------------------------------

    /// <summary>Edición administrativa de un pago de caja de un turno cerrado: recalcula el
    /// esperado con la derivación del cierre, guarda el original una sola vez, crea la fila de un
    /// medio que no la tenía y marca el turno. Un segundo turno cerrado del mismo tenant queda
    /// intacto.</summary>
    [Fact]
    public async Task LaEdicionAdministrativaDeUnTurnoCerradoRecalculaSuArqueo()
    {
        var ctx = await PrepararAsync(nameof(LaEdicionAdministrativaDeUnTurnoCerradoRecalculaSuArqueo));
        var idMedioNuevo = await SembrarMedioAsync(ctx, "Transferencia de prueba");

        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        await RegistrarPagoPosAsync(ctx.Admin, ctx, 40m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 850m));

        var idTurnoHermano = await AbrirTurnoAsync(ctx, 300m);
        await RegistrarPagoPosAsync(ctx.Admin, ctx, 25m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurnoHermano, new ConteoDeclarado(ctx.IdMedioEfectivo, 270m));

        var primera = await EditarAdminAsync(ctx.Admin, pago.Id, Edicion(70m, ctx.IdMedioEfectivo, concepto: "Primera"));
        var cuerpo = await primera.Content.ReadAsStringAsync();
        Assert.True(primera.StatusCode == HttpStatusCode.OK, cuerpo);
        var listado = JsonSerializer.Deserialize<PagoDeAdministracionListado>(cuerpo, OpcionesJson)!;
        Assert.Equal(70m, listado.Importe);
        Assert.Equal("Primera", listado.Concepto);
        Assert.Equal(idTurno, listado.IdTurnoCaja);
        Assert.False(listado.TurnoAbierto);

        await using (var db = Db(ctx))
        {
            var efectivo = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurno);
            Assert.Equal(890m, efectivo.ImporteEsperado);
            Assert.Equal(850m, efectivo.ImporteDeclarado);
            Assert.Equal(40m, efectivo.Diferencia);
            Assert.Equal(860m, efectivo.ImporteEsperadoOriginal);
        }

        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(ctx.Admin, pago.Id, Edicion(50m, ctx.IdMedioEfectivo))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(ctx.Admin, pago.Id, Edicion(50m, idMedioNuevo))).StatusCode);

        await using (var db = Db(ctx))
        {
            var filas = await db.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).OrderBy(a => a.IdMedioPago).ToListAsync();
            Assert.Equal(2, filas.Count);

            var efectivo = filas.Single(a => a.IdMedioPago == ctx.IdMedioEfectivo);
            Assert.Equal(960m, efectivo.ImporteEsperado);
            Assert.Equal(850m, efectivo.ImporteDeclarado);
            Assert.Equal(110m, efectivo.Diferencia);
            Assert.Equal(860m, efectivo.ImporteEsperadoOriginal);

            var nueva = filas.Single(a => a.IdMedioPago == idMedioNuevo);
            Assert.Equal(-50m, nueva.ImporteEsperado);
            Assert.Equal(0m, nueva.ImporteDeclarado);
            Assert.Equal(-50m, nueva.Diferencia);
            Assert.Equal(0m, nueva.ImporteEsperadoOriginal);

            var turno = await db.TurnosCaja.SingleAsync(t => t.Id == idTurno);
            Assert.NotNull(turno.FechaRecalculo);
            Assert.Equal(ctx.IdAdmin, turno.IdEmpleadoRecalculo);

            var hermano = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurnoHermano);
            Assert.Equal(275m, hermano.ImporteEsperado);
            Assert.Null(hermano.ImporteEsperadoOriginal);
            var turnoHermano = await db.TurnosCaja.SingleAsync(t => t.Id == idTurnoHermano);
            Assert.Null(turnoHermano.FechaRecalculo);
            Assert.Null(turnoHermano.IdEmpleadoRecalculo);

            Assert.Equal(3, await db.Auditoria.CountAsync(a => a.Accion == "pago.edicion" && a.IdEntidad == pago.Id));
        }

        var detalle = await ctx.Admin.GetFromJsonAsync<TurnoConArqueos>($"/api/caja/turnos/{idTurno}", OpcionesJson);
        Assert.NotNull(detalle!.FechaRecalculo);
        Assert.Equal(ctx.IdAdmin, detalle.IdEmpleadoRecalculo);
        Assert.Equal(860m, detalle.Arqueos.Single(a => a.IdMedioPago == ctx.IdMedioEfectivo).ImporteEsperadoOriginal);
        Assert.Equal(0m, detalle.Arqueos.Single(a => a.IdMedioPago == idMedioNuevo).ImporteEsperadoOriginal);

        var historico = await ctx.Admin.GetFromJsonAsync<PaginaDeHistoricoDeCajas>(
            $"/api/reportes/cajas?idPuntoVenta={ctx.IdPuntoVenta}", OpcionesJson);
        var filaRecalculada = historico!.Items.Single(f => f.IdTurnoCaja == idTurno);
        Assert.Equal(detalle.FechaRecalculo, filaRecalculada.FechaRecalculo);
        Assert.Equal(ctx.IdAdmin, filaRecalculada.IdEmpleadoRecalculo);
        Assert.Equal(910m, filaRecalculada.Esperado);

        var zRecalculado = await ctx.Admin.GetFromJsonAsync<DetalleDeTurno>($"/api/caja/turnos/{idTurno}/detalle", OpcionesJson);
        Assert.Equal(detalle.FechaRecalculo, zRecalculado!.FechaRecalculo);
        Assert.Equal(ctx.IdAdmin, zRecalculado.IdEmpleadoRecalculo);
        var zHermano = await ctx.Admin.GetFromJsonAsync<DetalleDeTurno>($"/api/caja/turnos/{idTurnoHermano}/detalle", OpcionesJson);
        Assert.Null(zHermano!.FechaRecalculo);
        Assert.Null(zHermano.IdEmpleadoRecalculo);
        var filaHermana = historico.Items.Single(f => f.IdTurnoCaja == idTurnoHermano);
        Assert.Null(filaHermana.FechaRecalculo);
        Assert.Null(filaHermana.IdEmpleadoRecalculo);
    }

    /// <summary>Cambiar solo el concepto de un pago de caja de un turno cerrado no toca el arqueo
    /// ni deja la marca de recálculo.</summary>
    [Fact]
    public async Task UnaEdicionQueNoCambiaImporteNiMedioNoRecalcula()
    {
        var ctx = await PrepararAsync(nameof(UnaEdicionQueNoCambiaImporteNiMedioNoRecalcula));
        var idTurno = await AbrirTurnoAsync(ctx, 200m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 30m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 170m));

        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(ctx.Admin, pago.Id, Edicion(30m, ctx.IdMedioEfectivo, concepto: "Otro texto"))).StatusCode);

        await using var db = Db(ctx);
        Assert.Null(await db.TurnosCaja.Where(t => t.Id == idTurno).Select(t => t.FechaRecalculo).SingleAsync());
        Assert.Null(await db.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).Select(a => a.ImporteEsperadoOriginal).SingleAsync());
    }

    /// <summary>Baja de un pago de caja de un turno cerrado: queda dado de baja (404 de ahí en
    /// más), el arqueo se recalcula y el medio que se queda sin actividad conserva su fila en 0.</summary>
    [Fact]
    public async Task LaBajaDeUnPagoDeUnTurnoCerradoRecalculaElArqueoYConservaLaFila()
    {
        var ctx = await PrepararAsync(nameof(LaBajaDeUnPagoDeUnTurnoCerradoRecalculaElArqueoYConservaLaFila));
        var idTurno = await AbrirTurnoAsync(ctx, 600m);
        var deEfectivo = await RegistrarPagoPosAsync(ctx.Admin, ctx, 45m, ctx.IdMedioEfectivo);
        var electronico = await RegistrarPagoPosAsync(ctx.Admin, ctx, 80m, ctx.IdMedioElectronico);
        await CerrarTurnoAsync(
            ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 555m), new ConteoDeclarado(ctx.IdMedioElectronico, 0m));

        var respuesta = await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{electronico.Id}");
        Assert.Equal(HttpStatusCode.NoContent, respuesta.StatusCode);

        Assert.Equal(HttpStatusCode.NotFound, (await ctx.Admin.GetAsync($"/api/pagos/administracion/{electronico.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{electronico.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await EditarAdminAsync(ctx.Admin, electronico.Id, Edicion(5m, ctx.IdMedioEfectivo))).StatusCode);

        await using var db = Db(ctx);
        Assert.NotNull(await db.Pagos.IgnoreQueryFilters().Where(g => g.Id == electronico.Id).Select(g => g.DeletedAt).SingleAsync());
        Assert.False(await db.Pagos.AnyAsync(g => g.Id == electronico.Id));
        Assert.All(
            await db.ItemsPago.IgnoreQueryFilters().Where(i => i.IdPago == electronico.Id).ToListAsync(),
            i => Assert.NotNull(i.DeletedAt));
        Assert.NotEmpty(await db.ItemsPago.IgnoreQueryFilters().Where(i => i.IdPago == electronico.Id).ToListAsync());

        var filas = await db.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).ToListAsync();
        Assert.Equal(2, filas.Count);
        var filaElectronica = filas.Single(a => a.IdMedioPago == ctx.IdMedioElectronico);
        Assert.Equal(0m, filaElectronica.ImporteEsperado);
        Assert.Equal(-80m, filaElectronica.ImporteEsperadoOriginal);
        Assert.Equal(0m, filaElectronica.Diferencia);
        var filaEfectivo = filas.Single(a => a.IdMedioPago == ctx.IdMedioEfectivo);
        Assert.Equal(555m, filaEfectivo.ImporteEsperado);
        Assert.Null(filaEfectivo.ImporteEsperadoOriginal);
        Assert.Equal(ctx.IdAdmin, await db.TurnosCaja.Where(t => t.Id == idTurno).Select(t => t.IdEmpleadoRecalculo).SingleAsync());

        var auditoria = await db.Auditoria.SingleAsync(a => a.Accion == "pago.baja" && a.IdEntidad == electronico.Id);
        Assert.Equal(80m, JsonDocument.Parse(auditoria.ValorAnterior!).RootElement.GetProperty("importe").GetDecimal());
        Assert.NotEqual(JsonValueKind.Null, JsonDocument.Parse(auditoria.ValorNuevo).RootElement.GetProperty("deleted_at").ValueKind);
        Assert.Equal(45m, await db.Pagos.Where(g => g.Id == deEfectivo.Id).Select(g => g.Importe).SingleAsync());
    }

    // ---- E2-S2: el arqueo lee los importes por medio desde los ítems ------------------------

    /// <summary>Reparte el pago en dos ítems dentro de una misma transacción (el constraint trigger de suma es diferido):
    /// el primero conserva su medio con <paramref name="importeDelPrimero"/> y el segundo lleva el resto en
    /// <paramref name="idMedioSegundo"/>. El servicio todavía escribe un ítem por pago, así que el estado se arma a mano.</summary>
    private async Task PartirEnDosItemsAsync(Contexto ctx, int idPago, decimal importeDelPrimero, int idMedioSegundo)
    {
        await using var db = Db(ctx);
        var primero = await db.ItemsPago.SingleAsync(i => i.IdPago == idPago);
        var resto = primero.Importe - importeDelPrimero;
        primero.Importe = importeDelPrimero;
        var ahora = DateTimeOffset.UtcNow;
        db.ItemsPago.Add(new ItemPago
        {
            IdTenant = ctx.IdTenant, IdPago = idPago, IdMedioPago = idMedioSegundo, Importe = resto,
            CreatedAt = ahora, UpdatedAt = ahora
        });
        await db.SaveChangesAsync();
    }

    /// <summary>Un pago de caja repartido en dos medios resta de cada fila del arqueo el importe de SU ítem, no el de
    /// la cabecera.</summary>
    [Fact]
    public async Task ElCierreRestaDeCadaMedioElImporteDeSuItem()
    {
        var ctx = await PrepararAsync(nameof(ElCierreRestaDeCadaMedioElImporteDeSuItem));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        await PartirEnDosItemsAsync(ctx, pago.Id, 60m, ctx.IdMedioElectronico);

        await CerrarTurnoAsync(
            ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 940m), new ConteoDeclarado(ctx.IdMedioElectronico, 0m));

        await using var db = Db(ctx);
        var filas = await db.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).ToListAsync();
        Assert.Equal(940m, filas.Single(a => a.IdMedioPago == ctx.IdMedioEfectivo).ImporteEsperado);
        Assert.Equal(-40m, filas.Single(a => a.IdMedioPago == ctx.IdMedioElectronico).ImporteEsperado);
    }

    /// <summary>Un ítem dado de baja no resta, aunque su pago siga vivo.</summary>
    [Fact]
    public async Task UnItemDadoDeBajaNoRestaDelArqueo()
    {
        var ctx = await PrepararAsync(nameof(UnItemDadoDeBajaNoRestaDelArqueo));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        await PartirEnDosItemsAsync(ctx, pago.Id, 60m, ctx.IdMedioElectronico);

        await using (var db = Db(ctx))
        {
            var segundo = await db.ItemsPago.SingleAsync(i => i.IdPago == pago.Id && i.IdMedioPago == ctx.IdMedioElectronico);
            segundo.DeletedAt = DateTimeOffset.UtcNow;
            var primero = await db.ItemsPago.SingleAsync(i => i.IdPago == pago.Id && i.IdMedioPago == ctx.IdMedioEfectivo);
            primero.Importe = 100m;
            await db.SaveChangesAsync();
        }

        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 900m));

        await using var lectura = Db(ctx);
        var filas = await lectura.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).ToListAsync();
        Assert.Equal(900m, filas.Single(a => a.IdMedioPago == ctx.IdMedioEfectivo).ImporteEsperado);
        Assert.DoesNotContain(filas, a => a.IdMedioPago == ctx.IdMedioElectronico && a.ImporteEsperado != 0m);
    }

    /// <summary>La baja administrativa de un pago de dos ítems en un turno cerrado devuelve a cada medio su parte.</summary>
    [Fact]
    public async Task LaBajaDeUnPagoDeDosItemsRecalculaElArqueoPorMedio()
    {
        var ctx = await PrepararAsync(nameof(LaBajaDeUnPagoDeDosItemsRecalculaElArqueoPorMedio));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        await PartirEnDosItemsAsync(ctx, pago.Id, 60m, ctx.IdMedioElectronico);
        await CerrarTurnoAsync(
            ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 940m), new ConteoDeclarado(ctx.IdMedioElectronico, 0m));

        Assert.Equal(HttpStatusCode.NoContent, (await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{pago.Id}")).StatusCode);

        await using var db = Db(ctx);
        var filas = await db.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).ToListAsync();
        var efectivo = filas.Single(a => a.IdMedioPago == ctx.IdMedioEfectivo);
        Assert.Equal(1000m, efectivo.ImporteEsperado);
        Assert.Equal(940m, efectivo.ImporteEsperadoOriginal);
        var electronico = filas.Single(a => a.IdMedioPago == ctx.IdMedioElectronico);
        Assert.Equal(0m, electronico.ImporteEsperado);
        Assert.Equal(-40m, electronico.ImporteEsperadoOriginal);

        var auditoria = await db.Auditoria.SingleAsync(a => a.Accion == "pago.baja" && a.IdEntidad == pago.Id);
        var lineas = JsonDocument.Parse(auditoria.ValorAnterior!).RootElement.GetProperty("lineas").EnumerateArray().ToList();
        Assert.Equal(
            new[] { (ctx.IdMedioEfectivo, 60m), (ctx.IdMedioElectronico, 40m) }.OrderBy(l => l.Item1),
            lineas.Select(l => (l.GetProperty("id_medio_pago").GetInt32(), l.GetProperty("importe").GetDecimal())));
    }

    // ---- administración: sin turno ------------------------------------------------------------

    [Fact]
    public async Task LaBajaAdministrativaDevuelveElPagoAlProveedorYReingresaATesoreria()
    {
        var ctx = await PrepararAsync(nameof(LaBajaAdministrativaDevuelveElPagoAlProveedorYReingresaATesoreria));
        await RegistrarPagoAdminAsync(ctx, 1000m, CategoriaPago.Proveedor, ctx.IdProveedor, ctx.IdPuntoVenta);
        var pago = await RegistrarPagoAdminAsync(ctx, 300m, CategoriaPago.Proveedor, ctx.IdProveedor, ctx.IdPuntoVenta);

        Assert.Equal(HttpStatusCode.NoContent, (await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{pago.Id}")).StatusCode);

        await using var db = Db(ctx);
        var items = await db.ItemsPago.IgnoreQueryFilters().Where(i => i.IdPago == pago.Id).ToListAsync();
        Assert.NotEmpty(items);
        Assert.All(items, i => Assert.NotNull(i.DeletedAt));
        Assert.Equal(-1000m, await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync());
        var ajuste = await db.MovimientosCuentaCorrienteProveedor
            .SingleAsync(m => m.IdProveedor == ctx.IdProveedor && m.Tipo == TipoMovimientoCcProveedor.Ajuste);
        Assert.Equal(300m, ajuste.Importe);
        Assert.Equal(-1000m, ajuste.SaldoResultante);
        Assert.Equal($"Baja del gasto #{pago.Id}", ajuste.Detalle);

        var ultimo = await db.MovimientosTesoreria.Where(m => m.IdEmpresa == ctx.IdEmpresa).OrderByDescending(m => m.Id).FirstAsync();
        Assert.Equal(TipoMovimientoTesoreria.Ajuste, ultimo.Tipo);
        Assert.Equal(-1300m, ultimo.Inicio);
        Assert.Equal(300m, ultimo.Ingreso);
        Assert.Equal(0m, ultimo.Egreso);
        Assert.Equal(-1000m, ultimo.Final);
        Assert.Equal($"Baja del gasto #{pago.Id}", ultimo.Concepto);
    }

    [Fact]
    public async Task CambiarDeProveedorDevuelveElPagoAlAnteriorYCobraAlNuevo()
    {
        var ctx = await PrepararAsync(nameof(CambiarDeProveedorDevuelveElPagoAlAnteriorYCobraAlNuevo));
        await RegistrarPagoAdminAsync(ctx, 500m, CategoriaPago.Proveedor, ctx.IdProveedor2, ctx.IdPuntoVenta);
        var pago = await RegistrarPagoAdminAsync(ctx, 300m, CategoriaPago.Proveedor, ctx.IdProveedor, ctx.IdPuntoVenta);

        var respuesta = await EditarAdminAsync(
            ctx.Admin, pago.Id, Edicion(120m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor2));
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        await using var db = Db(ctx);
        Assert.Equal(0m, await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync());
        Assert.Equal(-620m, await db.Proveedores.Where(p => p.Id == ctx.IdProveedor2).Select(p => p.Saldo).SingleAsync());

        var ajustes = await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Ajuste).OrderBy(m => m.Id).ToListAsync();
        Assert.Equal(2, ajustes.Count);
        Assert.Contains(ajustes, m => m.IdProveedor == ctx.IdProveedor && m.Importe == 300m && m.SaldoResultante == 0m);
        Assert.Contains(ajustes, m => m.IdProveedor == ctx.IdProveedor2 && m.Importe == -120m && m.SaldoResultante == -620m);

        var ultimo = await db.MovimientosTesoreria.Where(m => m.IdEmpresa == ctx.IdEmpresa).OrderByDescending(m => m.Id).FirstAsync();
        Assert.Equal((TipoMovimientoTesoreria.Ajuste, 180m, 0m), (ultimo.Tipo, ultimo.Ingreso, ultimo.Egreso));
    }

    [Fact]
    public async Task UnPagoAdministrativoSinPuntoDeVentaNoPasaAProveedor()
    {
        var ctx = await PrepararAsync(nameof(UnPagoAdministrativoSinPuntoDeVentaNoPasaAProveedor));
        var pago = await RegistrarPagoAdminAsync(ctx, 60m);

        var respuesta = await EditarAdminAsync(
            ctx.Admin, pago.Id, Edicion(60m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor));
        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("gasto_de_proveedor_requiere_punto_de_venta", await CodigoDeErrorAsync(respuesta));

        await using var db = Db(ctx);
        Assert.Equal(CategoriaPago.Otros, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.Categoria).SingleAsync());
        Assert.Equal(0m, await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync());
    }

    [Fact]
    public async Task UnPagoLigadoAUnaCompraSigueSiendoDeSuProveedor()
    {
        var ctx = await PrepararAsync(nameof(UnPagoLigadoAUnaCompraSigueSiendoDeSuProveedor));
        var idCompra = await CrearYConfirmarCompraAsync(ctx);
        var pago = await RegistrarPagoAdminAsync(
            ctx, 400m, CategoriaPago.Proveedor, ctx.IdProveedor, ctx.IdPuntoVenta, idCompra);

        var otraCategoria = await EditarAdminAsync(ctx.Admin, pago.Id, Edicion(400m, ctx.IdMedioEfectivo, CategoriaPago.Otros));
        Assert.Equal(HttpStatusCode.BadRequest, otraCategoria.StatusCode);
        Assert.Equal("gasto_de_compra_debe_ser_de_proveedor", await CodigoDeErrorAsync(otraCategoria));

        var otroProveedor = await EditarAdminAsync(
            ctx.Admin, pago.Id, Edicion(400m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor2));
        Assert.Equal(HttpStatusCode.BadRequest, otroProveedor.StatusCode);
        Assert.Equal("proveedor_no_coincide_con_la_compra", await CodigoDeErrorAsync(otroProveedor));

        var mismoProveedor = await EditarAdminAsync(
            ctx.Admin, pago.Id, Edicion(350m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor));
        Assert.Equal(HttpStatusCode.OK, mismoProveedor.StatusCode);

        await using var db = Db(ctx);
        var fila = await db.Pagos.SingleAsync(g => g.Id == pago.Id);
        Assert.Equal((350m, idCompra, ctx.IdProveedor), (fila.Importe, fila.IdComprobanteCompra, fila.IdProveedor));
        var ajuste = await db.MovimientosCuentaCorrienteProveedor
            .SingleAsync(m => m.IdProveedor == ctx.IdProveedor && m.Tipo == TipoMovimientoCcProveedor.Ajuste);
        Assert.Equal(50m, ajuste.Importe);

        var pos = await ctx.Admin.GetFromJsonAsync<PaginaDePagos>("/api/pagos?tamanio=50", OpcionesJson);
        Assert.Equal(idCompra, pos!.Items.Single(g => g.Id == pago.Id).IdComprobanteCompra);
    }

    private async Task<int> CrearYConfirmarCompraAsync(Contexto ctx)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var idTipoCFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
        var articulo = new Articulo
        {
            IdTenant = ctx.IdTenant, CodigoInterno = $"edicion-{Guid.NewGuid():N}", Nombre = "Articulo",
            IdArea = ctx.IdArea, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        var alta = await ctx.Admin.PostAsJsonAsync("/api/compras", new SolicitudDeCompra(
            ctx.IdProveedor, idTipoCFA, ctx.IdPuntoVenta, "0001-00000001", DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(articulo.Id, "Item", 10m, null, null, 100m, 0m, idAlicuotaIva21, true)]));
        var cuerpo = await alta.Content.ReadAsStringAsync();
        Assert.True(alta.StatusCode == HttpStatusCode.Created, cuerpo);
        var idCompra = JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!.Id;

        var confirmar = await ctx.Admin.PostAsync($"/api/compras/{idCompra}/confirmar", null);
        Assert.Equal(HttpStatusCode.OK, confirmar.StatusCode);
        return idCompra;
    }

    // ---- read models ---------------------------------------------------------------------------

    [Fact]
    public async Task LosListadosDicenSiElTurnoDelPagoSigueAbiertoYTraenLosCamposEditables()
    {
        var ctx = await PrepararAsync(nameof(LosListadosDicenSiElTurnoDelPagoSigueAbiertoYTraenLosCamposEditables));
        var idTurnoCerrado = await AbrirTurnoAsync(ctx, 0m);
        var deTurnoCerrado = await RegistrarPagoPosAsync(ctx.Admin, ctx, 11m, ctx.IdMedioElectronico);
        await CerrarTurnoAsync(ctx.Admin, idTurnoCerrado, new ConteoDeclarado(ctx.IdMedioElectronico, 0m));

        var idTurnoAbierto = await AbrirTurnoAsync(ctx, 0m);
        var deTurnoAbierto = await RegistrarPagoPosAsync(ctx.Admin, ctx, 22m, ctx.IdMedioEfectivo);
        Assert.Equal(HttpStatusCode.OK, (await EditarPosAsync(ctx.Admin, deTurnoAbierto.Id, Edicion(
            23m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor, ctx.IdArea, "Con todo", "Detalle", "FC-9"))).StatusCode);
        var sinTurno = await RegistrarPagoAdminAsync(ctx, 33m);

        var pos = await ctx.Admin.GetFromJsonAsync<PaginaDePagos>("/api/pagos?tamanio=50", OpcionesJson);
        var abierto = pos!.Items.Single(g => g.Id == deTurnoAbierto.Id);
        Assert.Equal(
            (idTurnoAbierto, true, ctx.IdProveedor, ctx.IdArea, "Con todo", "Detalle", "FC-9"),
            (abierto.IdTurnoCaja, abierto.TurnoAbierto, abierto.IdProveedor, abierto.IdArea, abierto.Concepto, abierto.Detalle, abierto.NumeroFactura));
        var cerrado = pos.Items.Single(g => g.Id == deTurnoCerrado.Id);
        Assert.Equal((idTurnoCerrado, false), (cerrado.IdTurnoCaja, cerrado.TurnoAbierto));
        var administrativo = pos.Items.Single(g => g.Id == sinTurno.Id);
        Assert.Equal(((int?)null, false), (administrativo.IdTurnoCaja, administrativo.TurnoAbierto));
        Assert.Null(abierto.IdComprobanteCompra);

        var admin = await ctx.Admin.GetFromJsonAsync<PaginaDePagosDeAdministracion>("/api/pagos/administracion?tamanio=50", OpcionesJson);
        Assert.True(admin!.Items.Single(g => g.Id == deTurnoAbierto.Id).TurnoAbierto);
        Assert.False(admin.Items.Single(g => g.Id == deTurnoCerrado.Id).TurnoAbierto);
        Assert.False(admin.Items.Single(g => g.Id == sinTurno.Id).TurnoAbierto);

        var detalle = await ctx.Admin.GetFromJsonAsync<DetalleDeTurno>($"/api/caja/turnos/{idTurnoAbierto}/detalle", OpcionesJson);
        var linea = Assert.Single(detalle!.Pagos);
        Assert.Null(linea.IdComprobanteCompra);
        Assert.Equal(
            (deTurnoAbierto.Id, true, ctx.IdProveedor, ctx.IdArea, "Con todo", "Detalle", "FC-9", OrigenFondosPago.CajaTurno),
            (linea.Id, linea.TurnoAbierto, linea.IdProveedor, linea.IdArea, linea.Concepto, linea.Detalle, linea.NumeroFactura, linea.OrigenFondos));
    }

    // ---- concurrencia ---------------------------------------------------------------------------

    /// <summary>Pausa la transacción de la edición justo antes de su fila de auditoría — ya con el
    /// turno <c>FOR SHARE</c> tomado y el pago ya actualizado, sin comitear.</summary>
    private sealed class PausaAntesDeLaAuditoria : DbCommandInterceptor
    {
        private int _disparado;

        public TaskCompletionSource Alcanzado { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Liberar { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("INSERT INTO auditoria", StringComparison.Ordinal)
                && Interlocked.Exchange(ref _disparado, 1) == 0)
            {
                Alcanzado.SetResult();
                await Liberar.Task.WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
            }

            return await base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    /// <summary>LA CLÁUSULA: el <c>FOR SHARE</c> sobre el turno en la edición del POS. Con la
    /// edición en vuelo (lock tomado, sin comitear), el cierre tiene que esperarla y derivar el
    /// arqueo con el importe editado; sin el lock, el cierre comitea primero con el importe viejo y
    /// el arqueo persistido queda desactualizado.</summary>
    [Fact]
    public async Task UnCierreConcurrenteEsperaALaEdicionDelPosYDerivaConElPagoEditado()
    {
        var ctx = await PrepararAsync(nameof(UnCierreConcurrenteEsperaALaEdicionDelPosYDerivaConElPagoEditado));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);

        var pausa = new PausaAntesDeLaAuditoria();
        await using var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(pausa))));
        using var editor = factory.CreateClient();
        var login = await editor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var edicion = EditarPosAsync(editor, pago.Id, Edicion(70m, ctx.IdMedioEfectivo));
        await pausa.Alcanzado.Task.WaitAsync(TimeSpan.FromSeconds(30));

        var cierre = ctx.Admin.PostAsJsonAsync(
            $"/api/caja/turnos/{idTurno}/cierre",
            new SolicitudDeCierre([new ConteoDeclarado(ctx.IdMedioEfectivo, 930m)], null));

        await EsperarCierreBloqueadoOTerminadoAsync(cierre);
        pausa.Liberar.SetResult();

        Assert.Equal(HttpStatusCode.OK, (await edicion).StatusCode);
        var respuestaCierre = await cierre;
        Assert.True(respuestaCierre.StatusCode == HttpStatusCode.OK, await respuestaCierre.Content.ReadAsStringAsync());

        await using var db = Db(ctx);
        var arqueo = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurno);
        Assert.Equal(930m, arqueo.ImporteEsperado);
        Assert.Equal(0m, arqueo.Diferencia);
        Assert.Null(arqueo.ImporteEsperadoOriginal);
    }

    private async Task EsperarCierreBloqueadoOTerminadoAsync(Task cierre)
    {
        await using var conexion = await fixture.AbrirConexionCrudaAsync("plataforma", null);
        var limite = DateTime.UtcNow.AddSeconds(15);

        while (DateTime.UtcNow < limite && !cierre.IsCompleted)
        {
            await using var comando = new NpgsqlCommand(
                "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' " +
                "AND query LIKE 'UPDATE turnos_caja SET estado%'",
                conexion);
            if ((long)(await comando.ExecuteScalarAsync())! > 0)
            {
                return;
            }

            await Task.Delay(25);
        }
    }

    // ---- sin reintento ----------------------------------------------------------------------------

    /// <summary>LA CLÁUSULA: la edición corre bajo <c>FabricaDeEstrategiaSinReintento</c>. Un fallo
    /// transitorio en la fila de auditoría (la última escritura, con el ajuste de cuenta corriente ya
    /// escrito en la misma transacción) llega como <c>503 resultado_incierto</c> tras UN solo
    /// intento y no deja nada: ni el pago editado ni el ajuste.</summary>
    [Fact]
    public async Task UnFalloTransitorioEnLaEdicionNoSeReintentaYNoDejaAjustes()
    {
        var ctx = await PrepararAsync(nameof(UnFalloTransitorioEnLaEdicionNoSeReintentaYNoDejaAjustes));
        await AbrirTurnoAsync(ctx, 0m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 300m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor);

        var interceptor = new InterceptorQueRompeLaPrimeraEscritura("auditoria", "40001");
        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await EditarPosAsync(
                ctx.Admin, pago.Id, Edicion(120m, ctx.IdMedioEfectivo, CategoriaPago.Proveedor, ctx.IdProveedor));
        }

        Assert.Equal(HttpStatusCode.ServiceUnavailable, respuesta.StatusCode);
        Assert.Equal("resultado_incierto", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(1, interceptor.Intentos);

        await using var db = Db(ctx);
        Assert.Equal(300m, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.Importe).SingleAsync());
        Assert.Equal(-300m, await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync());
        Assert.Equal(0, await db.MovimientosCuentaCorrienteProveedor.CountAsync(m => m.Tipo == TipoMovimientoCcProveedor.Ajuste));
        Assert.Equal(0, await db.Auditoria.CountAsync(a => a.Accion == "pago.edicion"));
    }

    // ---- cambio de origen de los fondos -----------------------------------------------------------

    private static SolicitudDeEdicionDePagoConLineas ConOrigen(
        SolicitudDeEdicionDePagoConLineas edicion, OrigenFondosPago? origen) => edicion with { OrigenFondos = origen };

    /// <summary>LA CLÁUSULA del cambio de origen: de caja a tesorería sobre un turno cerrado, el arqueo deja de descontar el
    /// pago (el esperado sube lo que aportaban sus líneas) y deja la marca de recálculo, la cadena de tesorería egresa el
    /// importe con un ajuste y la auditoría registra los dos orígenes.</summary>
    [Fact]
    public async Task PasarUnPagoDeCajaATesoreriaEnUnTurnoCerradoRecalculaElArqueoYEgresaDeLaTesoreria()
    {
        var ctx = await PrepararAsync(nameof(PasarUnPagoDeCajaATesoreriaEnUnTurnoCerradoRecalculaElArqueoYEgresaDeLaTesoreria));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo);
        await RegistrarPagoPosAsync(ctx.Admin, ctx, 40m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 860m));

        var respuesta = await EditarAdminAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(100m, ctx.IdMedioEfectivo), OrigenFondosPago.Tesoreria));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        Assert.Equal(OrigenFondosPago.Tesoreria, JsonSerializer.Deserialize<PagoDeAdministracionListado>(cuerpo, OpcionesJson)!.OrigenFondos);

        await using var db = Db(ctx);
        var arqueo = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurno);
        Assert.Equal(960m, arqueo.ImporteEsperado);
        Assert.Equal(860m, arqueo.ImporteEsperadoOriginal);
        Assert.Equal(100m, arqueo.Diferencia);
        var turno = await db.TurnosCaja.SingleAsync(t => t.Id == idTurno);
        Assert.NotNull(turno.FechaRecalculo);
        Assert.Equal(ctx.IdAdmin, turno.IdEmpleadoRecalculo);

        var ajuste = await db.MovimientosTesoreria.SingleAsync(m => m.IdEmpresa == ctx.IdEmpresa && m.Tipo == TipoMovimientoTesoreria.Ajuste);
        Assert.Equal((0m, 100m), (ajuste.Ingreso, ajuste.Egreso));
        Assert.Equal(idTurno, ajuste.IdTurnoCaja);
        Assert.Null(ajuste.IdPago);

        var auditoria = await db.Auditoria.SingleAsync(a => a.Accion == "pago.edicion" && a.IdEntidad == pago.Id);
        Assert.Equal("caja_turno", JsonDocument.Parse(auditoria.ValorAnterior!).RootElement.GetProperty("origen_fondos").GetString());
        Assert.Equal("tesoreria", JsonDocument.Parse(auditoria.ValorNuevo).RootElement.GetProperty("origen_fondos").GetString());
    }

    /// <summary>Simétrico: de tesorería a caja el arqueo vuelve a descontar el pago (con el importe nuevo, porque el cambio
    /// se combina con otra edición) y la tesorería reingresa lo que el pago había egresado.</summary>
    [Fact]
    public async Task PasarUnPagoDeTesoreriaACajaEnUnTurnoCerradoRecalculaElArqueoYReingresaALaTesoreria()
    {
        var ctx = await PrepararAsync(nameof(PasarUnPagoDeTesoreriaACajaEnUnTurnoCerradoRecalculaElArqueoYReingresaALaTesoreria));
        var idTurno = await AbrirTurnoAsync(ctx, 1000m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 100m, ctx.IdMedioEfectivo, origen: OrigenFondosPago.Tesoreria);
        await RegistrarPagoPosAsync(ctx.Admin, ctx, 40m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 960m));

        var respuesta = await EditarAdminAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(130m, ctx.IdMedioEfectivo), OrigenFondosPago.CajaTurno));
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        await using var db = Db(ctx);
        var arqueo = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurno);
        Assert.Equal(830m, arqueo.ImporteEsperado);
        Assert.Equal(960m, arqueo.ImporteEsperadoOriginal);
        Assert.NotNull(await db.TurnosCaja.Where(t => t.Id == idTurno).Select(t => t.FechaRecalculo).SingleAsync());

        var ajuste = await db.MovimientosTesoreria.SingleAsync(m => m.IdEmpresa == ctx.IdEmpresa && m.Tipo == TipoMovimientoTesoreria.Ajuste);
        Assert.Equal((100m, 0m), (ajuste.Ingreso, ajuste.Egreso));

        var auditoria = await db.Auditoria.SingleAsync(a => a.Accion == "pago.edicion" && a.IdEntidad == pago.Id);
        Assert.Equal("tesoreria", JsonDocument.Parse(auditoria.ValorAnterior!).RootElement.GetProperty("origen_fondos").GetString());
        Assert.Equal("caja_turno", JsonDocument.Parse(auditoria.ValorNuevo).RootElement.GetProperty("origen_fondos").GetString());
    }

    /// <summary>Con el turno abierto no hay arqueo persistido que recalcular: el cambio de origen no deja marca y el cierre
    /// posterior deriva el esperado con el origen nuevo.</summary>
    [Fact]
    public async Task PasarUnPagoDeCajaATesoreriaConElTurnoAbiertoNoDejaMarcaYElCierreLoDerivaConElOrigenNuevo()
    {
        var ctx = await PrepararAsync(nameof(PasarUnPagoDeCajaATesoreriaConElTurnoAbiertoNoDejaMarcaYElCierreLoDerivaConElOrigenNuevo));
        var idTurno = await AbrirTurnoAsync(ctx, 500m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 80m, ctx.IdMedioEfectivo);

        var respuesta = await EditarAdminAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(80m, ctx.IdMedioEfectivo), OrigenFondosPago.Tesoreria));
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 500m));

        await using var db = Db(ctx);
        var arqueo = await db.ArqueosTurno.SingleAsync(a => a.IdTurnoCaja == idTurno);
        Assert.Equal(500m, arqueo.ImporteEsperado);
        Assert.Null(arqueo.ImporteEsperadoOriginal);
        Assert.Null(await db.TurnosCaja.Where(t => t.Id == idTurno).Select(t => t.FechaRecalculo).SingleAsync());
        Assert.Equal(OrigenFondosPago.Tesoreria, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.OrigenFondos).SingleAsync());
    }

    /// <summary>Mandar el origen que el pago ya tiene (o no mandarlo) se comporta como siempre: ni recálculo ni ajuste.</summary>
    [Fact]
    public async Task ElMismoOrigenOSinOrigenNoRecalculaNiAjustaLaTesoreria()
    {
        var ctx = await PrepararAsync(nameof(ElMismoOrigenOSinOrigenNoRecalculaNiAjustaLaTesoreria));
        var idTurno = await AbrirTurnoAsync(ctx, 300m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 50m, ctx.IdMedioEfectivo);
        await CerrarTurnoAsync(ctx.Admin, idTurno, new ConteoDeclarado(ctx.IdMedioEfectivo, 250m));

        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(50m, ctx.IdMedioEfectivo, concepto: "Mismo"), OrigenFondosPago.CajaTurno))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(
            ctx.Admin, pago.Id, Edicion(50m, ctx.IdMedioEfectivo, concepto: "Sin origen"))).StatusCode);

        await using var db = Db(ctx);
        Assert.Null(await db.TurnosCaja.Where(t => t.Id == idTurno).Select(t => t.FechaRecalculo).SingleAsync());
        Assert.Null(await db.ArqueosTurno.Where(a => a.IdTurnoCaja == idTurno).Select(a => a.ImporteEsperadoOriginal).SingleAsync());
        Assert.Equal(0, await db.MovimientosTesoreria.CountAsync(m => m.IdEmpresa == ctx.IdEmpresa && m.Tipo == TipoMovimientoTesoreria.Ajuste));
        Assert.Equal(OrigenFondosPago.CajaTurno, await db.Pagos.Where(g => g.Id == pago.Id).Select(g => g.OrigenFondos).SingleAsync());
    }

    /// <summary>Un pago sin turno no tiene cajón del que descontarse: pedirle caja es <c>409 pago_sin_turno</c> y no se escribe
    /// nada (ni siquiera lo demás que traía la edición). Pedirle tesorería, que ya es, no es un cambio.</summary>
    [Fact]
    public async Task UnPagoSinTurnoNoPasaACajaYNoSeEscribeNada()
    {
        var ctx = await PrepararAsync(nameof(UnPagoSinTurnoNoPasaACajaYNoSeEscribeNada));
        var pago = await RegistrarPagoAdminAsync(ctx, 70m);

        var respuesta = await EditarAdminAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(90m, ctx.IdMedioEfectivo, concepto: "No debe guardarse"), OrigenFondosPago.CajaTurno));
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("pago_sin_turno", await CodigoDeErrorAsync(respuesta));

        await using (var db = Db(ctx))
        {
            var fila = await db.Pagos.SingleAsync(g => g.Id == pago.Id);
            Assert.Equal((OrigenFondosPago.Tesoreria, 70m, "Gasto admin"), (fila.OrigenFondos, fila.Importe, fila.Concepto));
            Assert.Equal(0, await db.Auditoria.CountAsync(a => a.Accion == "pago.edicion" && a.IdEntidad == pago.Id));
        }

        Assert.Equal(HttpStatusCode.OK, (await EditarAdminAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(70m, ctx.IdMedioEfectivo), OrigenFondosPago.Tesoreria))).StatusCode);
    }

    /// <summary>update-404-first: el id inexistente responde 404 antes que cualquier regla del origen.</summary>
    [Fact]
    public async Task ElCambioDeOrigenDeUnPagoInexistenteEs404()
    {
        var ctx = await PrepararAsync(nameof(ElCambioDeOrigenDeUnPagoInexistenteEs404));

        var respuesta = await EditarAdminAsync(
            ctx.Admin, 987654, ConOrigen(Edicion(10m, ctx.IdMedioEfectivo), OrigenFondosPago.CajaTurno));

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>dto-contract-honesty: el POS no cambia el origen, así que el campo se rechaza antes de escribir (y después
    /// del 404, que sigue primero).</summary>
    [Fact]
    public async Task ElPosRechazaElOrigenDeFondosYNoEscribeNada()
    {
        var ctx = await PrepararAsync(nameof(ElPosRechazaElOrigenDeFondosYNoEscribeNada));
        await AbrirTurnoAsync(ctx, 100m);
        var pago = await RegistrarPagoPosAsync(ctx.Admin, ctx, 30m, ctx.IdMedioEfectivo);

        var respuesta = await EditarPosAsync(
            ctx.Admin, pago.Id, ConOrigen(Edicion(40m, ctx.IdMedioEfectivo), OrigenFondosPago.Tesoreria));
        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("origen_solo_administracion", await CodigoDeErrorAsync(respuesta));

        var inexistente = await EditarPosAsync(
            ctx.Admin, 987654, ConOrigen(Edicion(40m, ctx.IdMedioEfectivo), OrigenFondosPago.Tesoreria));
        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);

        await using var db = Db(ctx);
        var fila = await db.Pagos.SingleAsync(g => g.Id == pago.Id);
        Assert.Equal((OrigenFondosPago.CajaTurno, 30m), (fila.OrigenFondos, fila.Importe));
        Assert.Equal(0, await db.Auditoria.CountAsync(a => a.Accion == "pago.edicion"));
    }

    // ---- backstop de esquema --------------------------------------------------------------------

    [Fact]
    public async Task LaMarcaDeRecalculoSinEmpleadoViolaSuCheck()
    {
        var ctx = await PrepararAsync(nameof(LaMarcaDeRecalculoSinEmpleadoViolaSuCheck));
        var idTurno = await AbrirTurnoAsync(ctx, 0m);

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant);

        foreach (var asignacion in new[] { "fecha_recalculo = now()", $"id_empleado_recalculo = {ctx.IdAdmin}" })
        {
            await using var comando = cruda.CreateCommand();
            comando.CommandText = $"UPDATE turnos_caja SET {asignacion} WHERE id_turno_caja = $1";
            comando.Parameters.Add(new NpgsqlParameter { Value = idTurno });

            var excepcion = await Assert.ThrowsAsync<PostgresException>(() => comando.ExecuteNonQueryAsync());
            Assert.Equal("23514", excepcion.SqlState);
            Assert.Equal("ck_turnos_caja_recalculo_consistente", excepcion.ConstraintName);
        }
    }
}
