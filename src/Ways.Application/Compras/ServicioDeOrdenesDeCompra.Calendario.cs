using Microsoft.EntityFrameworkCore;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Proveedores;
using Ways.Domain.Reportes;

namespace Ways.Application.Compras;

/// <summary>
/// Lecturas del calendario de pedidos y entregas. El alcance es el del listado de órdenes: <c>idPuntoVenta</c> opcional,
/// que además fija la zona horaria de "hoy" y limita los proveedores a los de su empresa o compartidos.
///
/// El nombre del proveedor (fantasía, si no razón social) va a todos los roles que leen el calendario, a diferencia del
/// listado de órdenes: sin él los pedidos no se pueden identificar. Los importes siguen <see cref="PuedeVerCostos"/>.
/// </summary>
public partial class ServicioDeOrdenesDeCompra
{
    private sealed record AlcanceDeCalendario(int? IdEmpresa, DateOnly Hoy);

    private sealed record ProveedorActivo(int Id, string Nombre, bool CualquierDia, int DemoraDias);

    /// <summary>La semana de <paramref name="fecha"/> (omitida: la de hoy).</summary>
    public async Task<CalendarioDePedidosSemanal> ObtenerCalendarioAsync(
        DateOnly? fecha = null, int? idPuntoVenta = null, CancellationToken ct = default)
    {
        var alcance = await ResolverAlcanceDeCalendarioAsync(idPuntoVenta, ct);
        var lunes = CalendarioDePedidos.InicioDeSemana(fecha ?? alcance.Hoy);
        var fechas = Enumerable.Range(0, 7).Select(i => lunes.AddDays(i)).ToList();
        var domingo = fechas[^1];

        var proveedores = await LeerProveedoresActivosAsync(alcance.IdEmpresa, ct);
        var reglas = await LeerReglasAsync(proveedores.Keys.ToList(), ct);
        // Un pedido del domingo puede entregarse hasta seis días después: esas órdenes lo dan por hecho.
        var ordenes = await LeerOrdenesDelCalendarioAsync(idPuntoVenta, lunes, domingo.AddDays(6), ct);

        var entregas = ordenes.Where(o => CalendarioDePedidos.EsEntregaPendiente(o.Estado)).ToList();

        var puedeVerCostos = PuedeVerCostos;
        var totales = puedeVerCostos
            ? await LeerTotalesEstimadosAsync(entregas.Select(o => o.Id).ToList(), ct)
            : new Dictionary<int, decimal?>();
        var nombresDeEntregas = await LeerNombresDeProveedoresAsync(
            entregas.Select(o => o.IdProveedor).Distinct().ToList(), ct);

        var dias = fechas
            .Select(dia =>
            {
                var pedidos = CalendarioDePedidos.PedidosDelDia(dia, reglas, ordenes)
                    .Select(p => new PedidoDelCalendario(
                        p.IdProveedor, proveedores[p.IdProveedor].Nombre, p.FechaEntrega,
                        p.Orden is { } orden ? new OrdenDelPedido(orden.Id, orden.Numero) : null))
                    .OrderBy(p => p.Proveedor, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(p => p.IdProveedor)
                    .ToList();

                var delDia = entregas
                    .Where(o => o.FechaEsperada == dia)
                    .Select(o => new EntregaDelCalendario(
                        o.Id, o.Numero, o.IdProveedor, nombresDeEntregas.GetValueOrDefault(o.IdProveedor), o.Estado,
                        totales.GetValueOrDefault(o.Id)))
                    .OrderBy(e => e.Proveedor, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(e => e.Id)
                    .ToList();

                decimal? aPagar = puedeVerCostos
                    ? delDia.Where(e => e.Estado == EstadoOrdenCompra.Pendiente).Sum(e => e.TotalEstimado ?? 0m)
                    : null;

                return new DiaDelCalendario(dia, CalendarioDePedidos.DiaIso(dia), pedidos, delDia, aPagar);
            })
            .ToList();

        var deCualquierDia = proveedores.Values
            .Where(p => p.CualquierDia)
            .OrderBy(p => p.Nombre, StringComparer.OrdinalIgnoreCase)
            .ThenBy(p => p.Id)
            .Select(p => new ProveedorDeCualquierDia(p.Id, p.Nombre, p.DemoraDias))
            .ToList();

        return new CalendarioDePedidosSemanal(
            alcance.Hoy, lunes, domingo, puedeVerCostos ? dias.Sum(d => d.APagar ?? 0m) : null, dias, deCualquierDia);
    }

    /// <summary>Los pedidos de días fijos que tocan hoy y todavía no tienen orden. Los proveedores a los que se les pide
    /// cualquier día no cuentan.</summary>
    public async Task<PedidosPorHacerHoy> ContarPedidosPorHacerHoyAsync(int? idPuntoVenta = null, CancellationToken ct = default)
    {
        var alcance = await ResolverAlcanceDeCalendarioAsync(idPuntoVenta, ct);

        var proveedores = await LeerProveedoresActivosAsync(alcance.IdEmpresa, ct);
        var reglas = await LeerReglasAsync(proveedores.Keys.ToList(), ct);
        var ordenes = await LeerOrdenesDelCalendarioAsync(idPuntoVenta, alcance.Hoy, alcance.Hoy.AddDays(6), ct);

        var cantidad = CalendarioDePedidos.PedidosDelDia(alcance.Hoy, reglas, ordenes).Count(p => p.Orden is null);

        return new PedidosPorHacerHoy(alcance.Hoy, cantidad);
    }

    private async Task<AlcanceDeCalendario> ResolverAlcanceDeCalendarioAsync(int? idPuntoVenta, CancellationToken ct)
    {
        if (idPuntoVenta is not { } id)
        {
            return new AlcanceDeCalendario(null, PeriodoDeConsulta.HoyLocal(reloj.Ahora, ZonaPorDefecto()));
        }

        var idEmpresa = await db.PuntosVenta.AsNoTracking()
            .Where(pv => pv.Id == id)
            .Select(pv => (int?)pv.IdEmpresa)
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {id}.");
        var zonas = await ResolverZonasAsync([id], ct);

        return new AlcanceDeCalendario(idEmpresa, PeriodoDeConsulta.HoyLocal(reloj.Ahora, zonas[id]));
    }

    private async Task<IReadOnlyDictionary<int, ProveedorActivo>> LeerProveedoresActivosAsync(
        int? idEmpresa, CancellationToken ct)
    {
        var query = db.Proveedores.AsNoTracking().Where(p => p.Activo);

        if (idEmpresa is { } empresa)
        {
            query = query.Where(p => p.IdEmpresa == null || p.IdEmpresa == empresa);
        }

        var filas = await query
            .Select(p => new { p.Id, p.RazonSocial, p.NombreFantasia, p.SePideCualquierDia, p.DemoraEntregaDias })
            .ToListAsync(ct);

        return filas.ToDictionary(
            p => p.Id,
            p => new ProveedorActivo(
                p.Id, NombreVisible(p.RazonSocial, p.NombreFantasia), p.SePideCualquierDia, p.DemoraEntregaDias));
    }

    private async Task<List<ReglaDeCalendario>> LeerReglasAsync(IReadOnlyList<int> idsProveedor, CancellationToken ct) =>
        await db.ProveedoresDiasPedido.AsNoTracking()
            .Where(d => idsProveedor.Contains(d.IdProveedor))
            .Select(d => new ReglaDeCalendario(d.IdProveedor, d.DiaPedido, d.DiaEntrega))
            .ToListAsync(ct);

    private async Task<List<OrdenDelCalendario>> LeerOrdenesDelCalendarioAsync(
        int? idPuntoVenta, DateOnly desde, DateOnly hasta, CancellationToken ct)
    {
        var query = db.OrdenesCompra.AsNoTracking()
            .Where(o => o.FechaEsperada >= desde && o.FechaEsperada <= hasta);

        if (idPuntoVenta is { } pv)
        {
            query = query.Where(o => o.IdPuntoVenta == pv);
        }

        return await query
            .Select(o => new OrdenDelCalendario(o.Id, o.Numero, o.IdProveedor, o.FechaEsperada!.Value, o.Estado))
            .ToListAsync(ct);
    }

    /// <summary>El mismo total estimado que muestra el listado de órdenes.</summary>
    private async Task<Dictionary<int, decimal?>> LeerTotalesEstimadosAsync(IReadOnlyList<int> idsOrden, CancellationToken ct)
    {
        var items = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => idsOrden.Contains(i.IdOrdenCompra))
            .ToListAsync(ct);

        return items
            .GroupBy(i => i.IdOrdenCompra)
            .ToDictionary(g => g.Key, g => CalcularDeItems(g.ToList()).Total);
    }

    private async Task<Dictionary<int, string>> LeerNombresDeProveedoresAsync(
        IReadOnlyList<int> idsProveedor, CancellationToken ct)
    {
        var filas = await db.Proveedores.AsNoTracking()
            .Where(p => idsProveedor.Contains(p.Id))
            .Select(p => new { p.Id, p.RazonSocial, p.NombreFantasia })
            .ToListAsync(ct);

        return filas.ToDictionary(p => p.Id, p => NombreVisible(p.RazonSocial, p.NombreFantasia));
    }

    private static string NombreVisible(string razonSocial, string? nombreFantasia) =>
        string.IsNullOrWhiteSpace(nombreFantasia) ? razonSocial : nombreFantasia;
}
