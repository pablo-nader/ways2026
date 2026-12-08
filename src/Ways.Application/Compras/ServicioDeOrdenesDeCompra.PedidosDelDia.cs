using Microsoft.EntityFrameworkCore;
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
                p.IdProveedor, p.Proveedor, p.FechaEntrega, p.SeCompraPersonalmente,
                p.Orden is { } orden ? ordenes[orden.Id] : null))
            .ToList();

        return new PedidosDelDiaDePos(semana.Hoy, dia, proveedores);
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
            .Select(o => new { o.Id, o.Numero, o.IdProveedor, o.Estado, o.FechaEsperada })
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
                orden.Id, orden.Numero, orden.Estado, orden.FechaEsperada, calculada.Total, lineas);
        }

        return resultado;
    }
}
