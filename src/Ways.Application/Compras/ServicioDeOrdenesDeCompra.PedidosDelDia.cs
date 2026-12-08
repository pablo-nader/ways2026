using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Domain.Common;

namespace Ways.Application.Compras;

/// <summary>
/// Los pedidos del día que lee el POS. La lista sale del calendario de pedidos y entregas del punto de venta del
/// dispositivo; de cada orden se arma el detalle a costo final. Esta lectura NO aplica <c>PuedeVerCostos</c>: es la excepción
/// que decidió el dueño para el cajero, y vive solo acá — el detalle y el listado de órdenes siguen ocultando los importes.
/// </summary>
public partial class ServicioDeOrdenesDeCompra
{
    /// <param name="fecha">El día de pedido (omitido: hoy en la zona del punto de venta del dispositivo).</param>
    public async Task<PedidosDelDiaDePos> ObtenerPedidosDelDiaDePosAsync(DateOnly? fecha = null, CancellationToken ct = default)
    {
        var idPuntoVenta = await ResolverPuntoVentaDelDispositivoAsync(ct);
        var semana = await ObtenerCalendarioAsync(fecha, idPuntoVenta, ct);
        var dia = fecha ?? semana.Hoy;
        var pedidos = semana.Dias.Single(d => d.Fecha == dia).Pedidos;

        var idsDeOrden = pedidos.Where(p => p.Orden is not null).Select(p => p.Orden!.Id).Distinct().ToList();
        var ordenes = await LeerOrdenesDelDiaDePosAsync(idsDeOrden, ct);

        var proveedores = pedidos
            .Select(p => new PedidoDelDiaDePos(
                p.IdProveedor, p.Proveedor, p.FechaEntrega, p.SeCompraPersonalmente, p.SinPedido is not null,
                p.Orden is { } orden ? ordenes[orden.Id] : null))
            .ToList();

        return new PedidosDelDiaDePos(semana.Hoy, dia, proveedores);
    }

    /// <summary>Marca la orden recibida sin cotejar cantidades. 404 si no existe, es de otro tenant o de otro punto de venta que el
    /// del dispositivo (antes que cualquier 409); 409 <c>orden_anulada</c> / <c>orden_ya_recibida</c> bajo el lock; ya marcada
    /// es idempotente. Devuelve la orden como la lista del día.</summary>
    public Task<OrdenDelDiaDePos> MarcarRecibidaDeOrdenDelDiaDePosAsync(int id, CancellationToken ct = default) =>
        EscribirMarcaDeRecibidaAsync(id, marcar: true, ct);

    /// <summary>Saca la marca manual y deja el estado derivado de las compras. 404 como al marcar; 409 <c>orden_no_marcada</c> si
    /// no había marca (una orden recibida por sus compras no tiene nada que desmarcar).</summary>
    public Task<OrdenDelDiaDePos> DesmarcarRecibidaDeOrdenDelDiaDePosAsync(int id, CancellationToken ct = default) =>
        EscribirMarcaDeRecibidaAsync(id, marcar: false, ct);

    private async Task<OrdenDelDiaDePos> EscribirMarcaDeRecibidaAsync(int id, bool marcar, CancellationToken ct)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idUsuario = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var idPuntoVenta = await ResolverPuntoVentaDelDispositivoAsync(ct);
        var esDelPuntoVenta = await db.OrdenesCompra.AsNoTracking()
            .AnyAsync(o => o.Id == id && o.IdPuntoVenta == idPuntoVenta, ct);
        if (!esDelPuntoVenta)
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);
            var conexion = await ObtenerConexionAbiertaAsync(ct);
            var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

            if (marcar)
            {
                await EscriturasDeOrdenDeCompra.MarcarRecibidaManualAsync(
                    conexion, transaccionCruda, idTenant, id, idUsuario, momento, ct);
            }
            else
            {
                await EscriturasDeOrdenDeCompra.DesmarcarRecibidaManualAsync(
                    conexion, transaccionCruda, idTenant, id, momento, ct);
            }

            await transaccion.CommitAsync(ct);
        });

        return (await LeerOrdenesDelDiaDePosAsync([id], ct))[id];
    }

    /// <summary>La orden como la lista del día, después de una escritura sobre ella (el pago desde el POS). Mismo 404 que las escrituras:
    /// no existe, es de otro tenant o de otro punto de venta que el del dispositivo.</summary>
    public async Task<OrdenDelDiaDePos> ObtenerOrdenDelDiaDePosAsync(int id, CancellationToken ct = default)
    {
        var idPuntoVenta = await ResolverPuntoVentaDelDispositivoAsync(ct);
        var esDelPuntoVenta = await db.OrdenesCompra.AsNoTracking()
            .AnyAsync(o => o.Id == id && o.IdPuntoVenta == idPuntoVenta, ct);
        if (!esDelPuntoVenta)
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");
        }

        return (await LeerOrdenesDelDiaDePosAsync([id], ct))[id];
    }

    private async Task<int> ResolverPuntoVentaDelDispositivoAsync(CancellationToken ct)
    {
        var idDispositivo = contexto.IdDispositivo
            ?? throw new ErrorDominio("prohibido", "Esta operación requiere un dispositivo autenticado.", 403);

        return await db.Dispositivos.AsNoTracking()
            .Where(d => d.Id == idDispositivo)
            .Select(d => (int?)d.IdPuntoVenta)
            .FirstOrDefaultAsync(ct)
            ?? throw new ErrorDominio("prohibido", "Este dispositivo ya no está vigente.", 403);
    }

    private async Task<Dictionary<int, OrdenDelDiaDePos>> LeerOrdenesDelDiaDePosAsync(
        IReadOnlyList<int> idsDeOrden, CancellationToken ct)
    {
        if (idsDeOrden.Count == 0)
        {
            return [];
        }

        var ordenes = await db.OrdenesCompra.AsNoTracking()
            .Where(o => idsDeOrden.Contains(o.Id))
            .Select(o => new { o.Id, o.Numero, o.IdProveedor, o.Estado, RecibidaManual = o.FechaRecibidaManual != null, o.FechaEsperada })
            .ToListAsync(ct);
        var items = (await db.ItemsOrdenCompra.AsNoTracking()
                .Where(i => idsDeOrden.Contains(i.IdOrdenCompra))
                .ToListAsync(ct))
            .GroupBy(i => i.IdOrdenCompra)
            .ToDictionary(g => g.Key, g => g.OrderBy(i => i.Orden).ToList());

        var idsDeArticulo = items.Values.SelectMany(l => l)
            .Where(i => i.IdArticulo != null).Select(i => i.IdArticulo!.Value).Distinct().ToList();
        var codigosInternos = idsDeArticulo.Count == 0
            ? []
            : await db.Articulos.AsNoTracking()
                .Where(a => idsDeArticulo.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id, a => a.CodigoInterno, ct);

        // Los pagos dados de baja no están: el filtro de baja lógica del contexto los excluye.
        var pagado = await db.Pagos.AsNoTracking()
            .Where(p => p.IdOrdenCompra != null && idsDeOrden.Contains(p.IdOrdenCompra.Value))
            .GroupBy(p => p.IdOrdenCompra!.Value)
            .Select(g => new { IdOrdenCompra = g.Key, Total = g.Sum(p => p.Importe) })
            .ToDictionaryAsync(g => g.IdOrdenCompra, g => g.Total, ct);

        var resultado = new Dictionary<int, OrdenDelDiaDePos>(ordenes.Count);

        foreach (var orden in ordenes)
        {
            var lineasLeidas = items.GetValueOrDefault(orden.Id) ?? [];
            var calculada = CalcularDeItems(lineasLeidas);
            var codigosDeProveedor = await LeerCodigosDeProveedorAsync(orden.IdProveedor, lineasLeidas, ct);

            var lineas = lineasLeidas
                .Select(i =>
                {
                    var linea = calculada.Lineas.First(l => l.Orden == i.Orden);
                    string? codigo = null;
                    if (i.IdArticulo is { } idArticulo)
                    {
                        codigo = codigosDeProveedor.GetValueOrDefault(idArticulo) ?? codigosInternos.GetValueOrDefault(idArticulo);
                    }

                    return ProyeccionDeOrdenDePos.Proyectar(
                        i.Descripcion, codigo, i.Bultos, i.UnidadesPorBulto, i.CantidadPedida, linea.TotalConIva);
                })
                .ToList();

            resultado[orden.Id] = new OrdenDelDiaDePos(
                orden.Id, orden.Numero, orden.Estado, orden.RecibidaManual, orden.FechaEsperada, calculada.Total, lineas,
                pagado.TryGetValue(orden.Id, out var importePagado) ? importePagado : null);
        }

        return resultado;
    }
}
