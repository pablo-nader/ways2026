using System.Data;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Pagos;
using Ways.Domain.Auditoria;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>
/// Aplicar el crédito de una nota de crédito de compra confirmada a facturas del mismo proveedor, y desaplicarlo. Una
/// aplicación baja el saldo pendiente de la factura (la suma <see cref="LectorDePagadoPorCompra"/>) sin mover plata:
/// aplicar ni desaplicar toca <c>proveedores.saldo</c> ni el libro de cuenta corriente, porque la nota ya bajó la deuda al
/// confirmarse.
///
/// Orden de locks: las facturas <c>FOR UPDATE</c> en id ascendente y después las notas, el mismo orden que las
/// aplicaciones de pago (compras antes que el pago). La confirmación de una nota con factura asociada toma al revés (su
/// propio header y después la factura), así que <see cref="AplicarAsync"/> exige ANTES de tomar ningún lock que la nota
/// esté confirmada: una nota que se está confirmando todavía es borrador a esa lectura y se rechaza sin esperar su fila.
/// La anulación de la nota toma su propia fila y libera sus aplicaciones con un UPDATE que no pide ninguna fila de
/// comprobante más, así que no espera a quien tenga las facturas. Solo la desaplicación de una compra con un redondeo
/// vigente toma al final la fila del proveedor.
///
/// Forma (b) de ef-retry-safe-writes: <see cref="FabricaDeEstrategiaSinReintento"/>. Aplicar y desaplicar escriben
/// aplicaciones y auditoría sin clave de idempotencia: un reintento tras un commit ambiguo aplicaría dos veces, o
/// respondería 404 a una desaplicación que sí tuvo éxito.
/// </summary>
public class ServicioDeAplicacionesDeNotasDeCredito(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDeAuditoria auditoria)
{
    /// <summary>Tope de filas de las listas de notas disponibles: las más antiguas primero.</summary>
    private const int MaximoDeNotasListadas = 200;

    // ---- aplicar y desaplicar -----------------------------------------------------------------------------------

    /// <summary>
    /// Aplica el crédito disponible de una nota a una o más facturas de su proveedor. Una sola aplicación viva por par
    /// nota-factura: aplicar de nuevo la agranda. update-404-first: la nota y cada factura inexistentes responden 404 antes de
    /// validar el cuerpo. Las reglas son las de <see cref="ReglaDeAplicacionDeNotaDeCredito"/>, evaluadas bajo los locks.
    /// </summary>
    public async Task<EstadoDeNotaDeCredito> AplicarAsync(
        int idNota, SolicitudDeAplicarNotaDeCredito solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        await ExigirCompraExistenteAsync(idNota, ct);
        var pedidas = ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas(solicitud.Aplicaciones);
        foreach (var idFactura in pedidas.Select(p => p.IdComprobanteCompra).Order())
        {
            await ExigirCompraExistenteAsync(idFactura, ct);
        }

        ReglaDeAplicacionDeNotaDeCredito.ExigirImportesValidos(pedidas.Select(p => p.Importe));

        // Sin lock, ANTES de la transacción: ver el orden de locks de la clase. La medición definitiva de la nota se repite
        // bajo su lock en AplicarParesBajoLocksAsync.
        var nota = await LeerCompraAsync(idNota, ct);
        ReglaDeAplicacionDeNotaDeCredito.ExigirNota(nota.Estado, nota.Signo);

        var pares = pedidas
            .Select(p => new ParDeAplicacionDeNota(idNota, p.IdComprobanteCompra, p.Importe))
            .ToList();

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
            await EjecutarAplicarAsync(idTenant, idNota, pares, idEmpleado, momento, ct));

        return await ObtenerEstadoAsync(idNota, ct);
    }

    private async Task<int> EjecutarAplicarAsync(
        int idTenant, int idNota, IReadOnlyList<ParDeAplicacionDeNota> pares, int idEmpleado, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);
        await AplicarParesBajoLocksAsync(idTenant, pares, OrigenAplicacionNotaCredito.Manual, idEmpleado, momento, ct);
        await transaccion.CommitAsync(ct);

        return idNota;
    }

    /// <summary>
    /// Update-404-first para el pago de una factura que consume crédito de notas: cada nota pedida inexistente (de otro
    /// tenant o sin visibilidad) responde 404 antes de validar el resto del cuerpo, y recién después se validan los importes.
    /// Una lista con más notas que el máximo se deja pasar: <see cref="ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas"/>
    /// la rechaza con 400 sin recorrerla.
    /// </summary>
    internal async Task ExigirNotasPedidasExistentesAsync(
        IReadOnlyList<AplicacionDeNotaDeCreditoExistente?>? pedidas, CancellationToken ct)
    {
        if (pedidas is null || pedidas.Count > ReglaDeAplicacionDeNotaDeCredito.MaximoPorPedido)
        {
            return;
        }

        foreach (var id in pedidas.Where(p => p is not null).Select(p => p!.IdNotaDeCredito).Distinct().Order())
        {
            await ExigirCompraExistenteAsync(id, ct);
        }
    }

    /// <summary>
    /// Sin lock, ANTES de la transacción del pago de la factura: cada nota pedida tiene que ser una nota de crédito confirmada
    /// (<c>409 nota_de_credito_no_confirmada</c>), igual que <see cref="AplicarAsync"/>. La confirmación de una nota bloquea
    /// la nota y después la factura, así que no puede decidirse con la factura ya bloqueada; el chequeo bajo locks de
    /// <see cref="AplicarParesBajoLocksAsync"/> se mantiene como autoridad.
    /// </summary>
    internal async Task ExigirNotasPedidasConfirmadasAsync(
        IReadOnlyList<AplicacionDeNotaDeCreditoExistente> pedidas, CancellationToken ct)
    {
        foreach (var id in pedidas.Select(p => p.IdNotaDeCredito).Distinct().Order())
        {
            var nota = await LeerCompraAsync(id, ct);
            ReglaDeAplicacionDeNotaDeCredito.ExigirNota(nota.Estado, nota.Signo);
        }
    }

    /// <summary>
    /// El cuerpo de aplicar, dentro de una transacción ya abierta por el llamador, que la comitea: aplicar una nota a
    /// facturas (<see cref="AplicarAsync"/>) y consumir crédito de notas al pagar una factura
    /// (<c>ServicioDePagos.PagarCompraConAplicacionesAsync</c>, que ya tiene la factura bloqueada y los pagos que aplica).
    /// Vuelve a tomar los locks en el orden de la clase (re-tomar el de una factura que ya se tiene no espera) y mide todo
    /// sobre lo que lee bajo ellos: es la autoridad de los topes, antes de los constraint triggers diferidos.
    /// </summary>
    internal async Task AplicarParesBajoLocksAsync(
        int idTenant, IReadOnlyList<ParDeAplicacionDeNota> pares, OrigenAplicacionNotaCredito origen, int idEmpleado,
        DateTimeOffset momento, CancellationToken ct)
    {
        var idsFacturas = pares.Select(p => p.IdFactura).Distinct().Order().ToList();
        var idsNotas = pares.Select(p => p.IdNota).Distinct().Order().ToList();

        // Paso 1: las facturas y después las notas, FOR UPDATE en id ascendente. Es la ÚNICA lectura de su tipo, estado,
        // proveedor y total.
        var facturas = await BloquearComprobantesAsync(idsFacturas, idTenant, ct);
        var notas = await BloquearComprobantesAsync(idsNotas, idTenant, ct);

        foreach (var nota in notas.Values)
        {
            ReglaDeAplicacionDeNotaDeCredito.ExigirNota(nota.Estado, nota.Signo);
        }

        foreach (var par in pares)
        {
            var factura = facturas[par.IdFactura];
            ReglaDeAplicacionDeNotaDeCredito.ExigirFactura(
                factura.Estado, factura.Signo, factura.IdProveedor, notas[par.IdNota].IdProveedor);
        }

        // Paso 2: única lectura de las aplicaciones de las notas, que son las que se mutan; el disponible y el rastro salen de
        // esta misma lista. El saldo de cada factura sale de la fuente única del pagado, que también suma las notas.
        var aplicaciones = await db.AplicacionesNotaCreditoCompra
            .Where(a => idsNotas.Contains(a.IdNotaCredito))
            .ToListAsync(ct);
        var disponiblePorNota = idsNotas.ToDictionary(
            id => id,
            id => ReglaDeAplicacionDeNotaDeCredito.Disponible(
                notas[id].Total, aplicaciones.Where(a => a.IdNotaCredito == id).Sum(a => a.Importe)));

        var pagado = await LectorDePagadoPorCompra.LeerAsync(db, idsFacturas, ct);
        var saldoPorFactura = idsFacturas.ToDictionary(
            id => id,
            id => ReglaDePagoDeCompra.SaldoPendiente(
                EstadoCompra.Confirmada, facturas[id].Total, pagado.GetValueOrDefault(id, 0m)));

        ReglaDeAplicacionDeNotaDeCredito.ExigirTopes(disponiblePorNota, saldoPorFactura, pares);

        var anteriores = idsNotas.ToDictionary(
            id => id,
            id => PayloadDeLaNota(
                notas[id].Total,
                aplicaciones.Where(a => a.IdNotaCredito == id).Select(a => (a.IdComprobanteCompra, a.Importe)).ToList()));

        foreach (var par in pares)
        {
            var existente = aplicaciones.FirstOrDefault(
                a => a.IdNotaCredito == par.IdNota && a.IdComprobanteCompra == par.IdFactura);
            if (existente is not null)
            {
                existente.Importe += par.Importe;
                existente.UpdatedAt = momento;
                if (origen == OrigenAplicacionNotaCredito.Manual)
                {
                    // Lo sumado a mano pasa a ser manual: la fila deja de ser solo lo que escribió una confirmación.
                    existente.Origen = origen;
                }

                continue;
            }

            var nueva = new AplicacionNotaCreditoCompra
            {
                IdTenant = idTenant,
                IdNotaCredito = par.IdNota,
                IdComprobanteCompra = par.IdFactura,
                Importe = par.Importe,
                Origen = origen,
                IdEmpleado = idEmpleado,
                Fecha = momento,
                CreatedAt = momento,
                UpdatedAt = momento
            };
            db.AplicacionesNotaCreditoCompra.Add(nueva);
            aplicaciones.Add(nueva);
        }

        foreach (var idNota in idsNotas)
        {
            auditoria.Registrar(new RegistroDeAuditoria(
                idTenant, notas[idNota].IdPuntoVenta, AccionAuditada.NotaDeCreditoAplicacion, idNota, anteriores[idNota],
                PayloadDeLaNota(
                    notas[idNota].Total,
                    aplicaciones.Where(a => a.IdNotaCredito == idNota).Select(a => (a.IdComprobanteCompra, a.Importe)).ToList())));
        }

        await db.SaveChangesAsync(ct);
    }

    /// <summary>
    /// Libera una aplicación (baja lógica): el lugar que deja vuelve al saldo de la factura y el crédito a la nota; no se
    /// reaplica nada solo. update-404-first: la nota y la aplicación (que tiene que ser de esa nota y estar viva) responden
    /// 404 antes de cualquier otra cosa. Se bloquean la factura y la nota sin exigir su estado: una compra anulada ya liberó
    /// sus aplicaciones, así que la lectura bajo el lock responde 404. Si la factura tenía un redondeo vigente se revierte,
    /// igual que al desaplicar un pago: perdonaba una diferencia que dependía de esta aplicación.
    /// </summary>
    public async Task<EstadoDeNotaDeCredito> DesaplicarAsync(int idNota, int idAplicacion, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        await ExigirCompraExistenteAsync(idNota, ct);
        var idFactura = await db.AplicacionesNotaCreditoCompra
            .Where(a => a.Id == idAplicacion && a.IdNotaCredito == idNota)
            .Select(a => (int?)a.IdComprobanteCompra)
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la aplicación {idAplicacion} de la nota de crédito {idNota}.");

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
            await EjecutarDesaplicarAsync(idTenant, idNota, idAplicacion, idFactura, idEmpleado, momento, ct));

        return await ObtenerEstadoAsync(idNota, ct);
    }

    private async Task<int> EjecutarDesaplicarAsync(
        int idTenant, int idNota, int idAplicacion, int idFactura, int idEmpleado, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var facturas = await BloquearComprobantesAsync([idFactura], idTenant, ct);
        var notas = await BloquearComprobantesAsync([idNota], idTenant, ct);
        var factura = facturas[idFactura];
        var nota = notas[idNota];

        // Única lectura de las aplicaciones de la nota, bajo los dos locks: si una anulación o otra desaplicación liberó la
        // fila entre el chequeo y el lock, es 404.
        var aplicaciones = await db.AplicacionesNotaCreditoCompra
            .Where(a => a.IdNotaCredito == idNota)
            .ToListAsync(ct);
        var aplicacion = aplicaciones.FirstOrDefault(a => a.Id == idAplicacion)
            ?? throw ErrorDominio.NoEncontrado($"No existe la aplicación {idAplicacion} de la nota de crédito {idNota}.");

        var valorAnterior = PayloadDeLaNota(
            nota.Total, aplicaciones.Select(a => (a.IdComprobanteCompra, a.Importe)).ToList());

        aplicacion.DeletedAt = momento;
        aplicacion.UpdatedAt = momento;

        auditoria.Registrar(new RegistroDeAuditoria(
            idTenant, nota.IdPuntoVenta, AccionAuditada.NotaDeCreditoDesaplicacion, idNota, valorAnterior,
            PayloadDeLaNota(
                nota.Total,
                aplicaciones.Where(a => a.Id != idAplicacion).Select(a => (a.IdComprobanteCompra, a.Importe)).ToList())));
        await db.SaveChangesAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();
        var motivo = $"se desaplicó la nota de crédito #{idNota}";
        var revertido = await RedondeoDeProveedor.RevertirDeLaCompraAsync(
            db, conexion, transaccionCruda, idTenant, factura.IdProveedor, idFactura, factura.IdPuntoVenta, idEmpleado,
            momento, motivo, ct);
        if (revertido != 0m)
        {
            auditoria.Registrar(new RegistroDeAuditoria(
                idTenant, factura.IdPuntoVenta, AccionAuditada.CompraRedondeo, idFactura,
                new Dictionary<string, object?> { ["redondeo"] = revertido },
                new Dictionary<string, object?> { ["redondeo"] = 0m, ["motivo"] = motivo }));
            await db.SaveChangesAsync(ct);
        }

        await transaccion.CommitAsync(ct);

        return idNota;
    }

    // ---- lecturas -----------------------------------------------------------------------------------------------

    /// <summary>Lo que vale la nota, lo aplicado a facturas, lo disponible y las aplicaciones vivas en id ascendente. Una
    /// compra que no es una nota de crédito es <c>400 compra_no_es_nota_de_credito</c>; el disponible de una nota que no está
    /// confirmada es cero.</summary>
    public async Task<EstadoDeNotaDeCredito> ObtenerEstadoAsync(int idNota, CancellationToken ct = default)
    {
        var nota = await LeerCompraAsync(idNota, ct);
        if (!ReglaDeNotaDeCredito.EsNotaDeCredito(nota.Signo))
        {
            throw new ErrorDominio(
                "compra_no_es_nota_de_credito", "La compra indicada no es una nota de crédito.", 400);
        }

        var aplicaciones = await db.AplicacionesNotaCreditoCompra
            .Where(a => a.IdNotaCredito == idNota)
            .OrderBy(a => a.Id)
            .Select(a => new AplicacionDeNotaDeCreditoListada(a.Id, a.IdComprobanteCompra, a.Importe, a.Fecha, a.Origen))
            .ToListAsync(ct);

        var aplicado = aplicaciones.Sum(a => a.Importe);
        var disponible = nota.Estado == EstadoCompra.Confirmada
            ? ReglaDeAplicacionDeNotaDeCredito.Disponible(nota.Total, aplicado)
            : 0m;

        return new EstadoDeNotaDeCredito(idNota, nota.Total, aplicado, disponible, aplicaciones);
    }

    /// <summary>Notas de crédito confirmadas de un proveedor con disponible mayor a cero, las más antiguas primero: el
    /// crédito a favor que se puede aplicar a sus facturas.</summary>
    public async Task<NotasDeCreditoDisponibles> ListarDisponiblesDelProveedorAsync(int idProveedor, CancellationToken ct = default)
    {
        if (!await db.Proveedores.AnyAsync(p => p.Id == idProveedor, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el proveedor {idProveedor}.");
        }

        return await NotasDisponiblesAsync(idProveedor, ct);
    }

    /// <summary>Notas de crédito aplicables a una factura: las confirmadas de su proveedor con disponible mayor a cero. Una
    /// nota de crédito no recibe aplicaciones: <c>400 compra_es_nota_de_credito</c>.</summary>
    public async Task<NotasDeCreditoDisponibles> ListarDisponiblesParaLaCompraAsync(int idCompra, CancellationToken ct = default)
    {
        var compra = await LeerCompraAsync(idCompra, ct);
        ExigirQueNoSeaNota(compra.Signo);

        return await NotasDisponiblesAsync(compra.IdProveedor, ct);
    }

    /// <summary>Las aplicaciones vivas de notas de crédito a una factura, con el número de cada nota, en id ascendente.</summary>
    public async Task<NotasDeCreditoAplicadas> ListarAplicadasALaCompraAsync(int idCompra, CancellationToken ct = default)
    {
        var compra = await LeerCompraAsync(idCompra, ct);
        ExigirQueNoSeaNota(compra.Signo);

        var aplicaciones = await ListarAplicacionesDeLaCompraAsync(idCompra, ct);
        return new NotasDeCreditoAplicadas(idCompra, aplicaciones.Sum(a => a.Importe), aplicaciones);
    }

    /// <summary>Las aplicaciones vivas de notas a una factura en id ascendente, con el número externo de cada nota. Lo usa
    /// también el pago de una compra para devolver el estado final.</summary>
    internal async Task<IReadOnlyList<AplicacionDeNotaDeCreditoALaCompra>> ListarAplicacionesDeLaCompraAsync(
        int idCompra, CancellationToken ct) =>
        await db.AplicacionesNotaCreditoCompra
            .Where(a => a.IdComprobanteCompra == idCompra)
            .OrderBy(a => a.Id)
            .Select(a => new AplicacionDeNotaDeCreditoALaCompra(
                a.Id,
                a.IdNotaCredito,
                db.ComprobantesCompra.Where(c => c.Id == a.IdNotaCredito).Select(c => c.NumeroExterno).FirstOrDefault(),
                a.Importe,
                a.Fecha,
                a.Origen))
            .ToListAsync(ct);

    private async Task<NotasDeCreditoDisponibles> NotasDisponiblesAsync(int idProveedor, CancellationToken ct)
    {
        // El signo es del tipo, un catálogo global: se lee sin el filtro de baja lógica, aparte, para que dar de baja un tipo
        // no deje a sus notas fuera de la lista (IgnoreQueryFilters dentro de la consulta principal desactivaría también el
        // filtro de baja de las aplicaciones).
        var idsTipoDeNota = await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Where(t => t.Clase == ClaseComprobante.Compra && t.Signo < 0)
            .Select(t => t.Id)
            .ToListAsync(ct);

        // El disponible > 0 se resuelve en SQL (total menos las aplicaciones vivas) y el tope se aplica después de filtrar.
        var filas = await db.ComprobantesCompra
            .Where(c => c.IdProveedor == idProveedor
                && c.Estado == EstadoCompra.Confirmada
                && idsTipoDeNota.Contains(c.IdTipoComprobante)
                && c.Total
                    - (db.AplicacionesNotaCreditoCompra.Where(a => a.IdNotaCredito == c.Id).Sum(a => (decimal?)a.Importe) ?? 0m)
                    > 0m)
            .OrderBy(c => c.FechaComprobante).ThenBy(c => c.Id)
            .Take(MaximoDeNotasListadas)
            .Select(c => new { c.Id, c.IdProveedor, c.NumeroExterno, c.FechaComprobante, c.Total })
            .ToListAsync(ct);

        var aplicado = await LectorDeAplicacionesDeNotaDeCredito.LeerAplicadoDeLasNotasAsync(
            db, filas.Select(f => f.Id).ToList(), ct);

        return new NotasDeCreditoDisponibles(filas
            .Select(f => new NotaDeCreditoDisponible(
                f.Id, f.IdProveedor, f.NumeroExterno, f.FechaComprobante, f.Total,
                ReglaDeAplicacionDeNotaDeCredito.Disponible(f.Total, aplicado.GetValueOrDefault(f.Id, 0m))))
            .ToList());
    }

    // ---- lectura sin lock y locks -------------------------------------------------------------------------------

    private sealed record CompraLeida(EstadoCompra Estado, decimal Total, int IdProveedor, short Signo);

    /// <summary>Estado, total, proveedor y signo del tipo de un comprobante, sin lock y sin entidad rastreada. El signo es del
    /// tipo (catálogo global) y se lee sin el filtro de baja lógica.</summary>
    private async Task<CompraLeida> LeerCompraAsync(int id, CancellationToken ct)
    {
        var fila = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.Id == id)
            .Select(c => new { c.Estado, c.Total, c.IdProveedor, c.IdTipoComprobante })
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");

        var signo = await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Where(t => t.Id == fila.IdTipoComprobante)
            .Select(t => t.Signo)
            .FirstAsync(ct);

        return new CompraLeida(fila.Estado, fila.Total, fila.IdProveedor, signo);
    }

    private static void ExigirQueNoSeaNota(short signo)
    {
        if (ReglaDeNotaDeCredito.EsNotaDeCredito(signo))
        {
            throw new ErrorDominio(
                "compra_es_nota_de_credito", "La compra es una nota de crédito: no admite pagos ni aplicaciones.", 400);
        }
    }

    /// <summary>ADR-8: mismo 404 para «no existe» y «es de otro tenant».</summary>
    private async Task ExigirCompraExistenteAsync(int id, CancellationToken ct)
    {
        if (!await db.ComprobantesCompra.AnyAsync(c => c.Id == id, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
        }
    }

    private sealed record ComprobanteBloqueado(
        int Id, EstadoCompra Estado, short Signo, int IdProveedor, decimal Total, int IdPuntoVenta);

    /// <summary><c>FOR UPDATE OF c</c> de cada comprobante, en id ascendente y sin repetir, con su estado, signo de tipo,
    /// proveedor, total y punto de venta leídos en la misma sentencia que el lock. No exige ningún estado: lo valida cada
    /// llamador sobre lo que leyó.</summary>
    private async Task<Dictionary<int, ComprobanteBloqueado>> BloquearComprobantesAsync(
        IEnumerable<int> ids, int idTenant, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var bloqueados = new Dictionary<int, ComprobanteBloqueado>();
        foreach (var id in ids.Distinct().Order())
        {
            await using var comando = conexion.CreateCommand();
            comando.Transaction = transaccionCruda;
            comando.CommandText =
                "SELECT c.estado::text, t.signo, c.id_proveedor, c.total, c.id_punto_venta FROM comprobantes_compra c " +
                "JOIN tipos_comprobante t ON t.id_tipo_comprobante = c.id_tipo_comprobante " +
                "WHERE c.id_comprobante_compra = $1 AND c.id_tenant = $2 FOR UPDATE OF c";
            ParametrosDeComando.Agregar(comando, id);
            ParametrosDeComando.Agregar(comando, idTenant);

            await using var lector = await comando.ExecuteReaderAsync(ct);
            if (!await lector.ReadAsync(ct))
            {
                throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
            }

            var estado = lector.GetString(0) switch
            {
                "borrador" => EstadoCompra.Borrador,
                "confirmada" => EstadoCompra.Confirmada,
                _ => EstadoCompra.Anulada
            };

            bloqueados[id] = new ComprobanteBloqueado(
                id, estado, lector.GetInt16(1), lector.GetInt32(2), lector.GetDecimal(3), lector.GetInt32(4));
        }

        return bloqueados;
    }

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();
        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    private static Dictionary<string, object?> PayloadDeLaNota(
        decimal total, IReadOnlyCollection<(int IdComprobanteCompra, decimal Importe)> aplicaciones)
    {
        var aplicado = aplicaciones.Sum(a => a.Importe);
        return new Dictionary<string, object?>
        {
            ["total"] = total,
            ["aplicado"] = aplicado,
            ["disponible"] = ReglaDeAplicacionDeNotaDeCredito.Disponible(total, aplicado),
            ["aplicaciones"] = aplicaciones
                .OrderBy(a => a.IdComprobanteCompra)
                .Select(a => new Dictionary<string, object?>
                {
                    ["id_comprobante_compra"] = a.IdComprobanteCompra,
                    ["importe"] = a.Importe
                })
                .ToList()
        };
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            ?? throw new InvalidOperationException("ServicioDeAplicacionesDeNotasDeCredito requiere un actor de tenant.");
}
