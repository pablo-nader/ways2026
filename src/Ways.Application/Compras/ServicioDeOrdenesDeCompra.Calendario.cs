using Microsoft.EntityFrameworkCore;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Proveedores;
using Ways.Domain.Reportes;

namespace Ways.Application.Compras;

/// <summary>
/// Lecturas del calendario de pedidos y entregas. El alcance es el del listado de órdenes: <c>idPuntoVenta</c> opcional,
/// que además fija la zona horaria de "hoy" y limita los proveedores a los de su empresa o compartidos. Las marcas "sin
/// pedido" se filtran igual que las órdenes: las del punto de venta pedido o, sin él, las de cualquiera.
///
/// El nombre del proveedor (fantasía, si no razón social) va a todos los roles que leen el calendario, a diferencia del
/// listado de órdenes: sin él los pedidos no se pueden identificar. Los importes siguen <see cref="PuedeVerCostos"/>.
/// </summary>
public partial class ServicioDeOrdenesDeCompra
{
    private sealed record AlcanceDeCalendario(int? IdEmpresa, DateOnly Hoy);

    private sealed record ProveedorActivo(int Id, string Nombre, bool CualquierDia, int DemoraDias, bool SeCompraPersonalmente);

    /// <summary>La semana de <paramref name="fecha"/> (omitida: la de hoy).</summary>
    public async Task<CalendarioDePedidosSemanal> ObtenerCalendarioAsync(
        DateOnly? fecha = null, int? idPuntoVenta = null, CancellationToken ct = default)
    {
        var alcance = await ResolverAlcanceDeCalendarioAsync(idPuntoVenta, ct);
        var lunes = CalendarioDePedidos.InicioDeSemana(fecha ?? alcance.Hoy);
        var fechas = Enumerable.Range(0, 7).Select(i => lunes.AddDays(i)).ToList();
        var domingo = fechas[^1];

        var proveedores = await LeerProveedoresActivosAsync(alcance.IdEmpresa, ct);
        var idsProveedor = proveedores.Keys.ToList();
        var reglas = await LeerReglasAsync(
            db.ProveedoresDiasPedido.Where(d => idsProveedor.Contains(d.IdProveedor)), ct);
        // Un pedido del domingo puede entregarse hasta seis días después: esas órdenes lo dan por hecho.
        var hasta = domingo.AddDays(6);
        // También las que nacieron de un pedido de la semana, aunque su entrega se haya movido fuera de la ventana.
        var ordenes = await LeerOrdenesDelCalendarioAsync(
            OrdenesDelAlcance(idPuntoVenta).Where(o =>
                (o.FechaEsperada >= lunes && o.FechaEsperada <= hasta)
                || (o.FechaPedido >= lunes && o.FechaPedido <= domingo)),
            ct);

        var marcas = await LeerMarcasDeSinPedidoAsync(idsProveedor, idPuntoVenta, lunes, domingo, ct);
        var marcadores = await LeerNombresDeUsuariosAsync(marcas.Select(m => m.IdUsuario).Distinct().ToList(), ct);

        // La columna de entregas usa la fecha esperada real: una orden traída solo por su fecha de pedido puede caer fuera de la semana.
        var entregas = ordenes
            .Where(o => CalendarioDePedidos.EsEntregaPendiente(o.Estado) && o.FechaEsperada >= lunes && o.FechaEsperada <= hasta)
            .ToList();

        var puedeVerCostos = PuedeVerCostos;
        var totales = puedeVerCostos
            ? await LeerTotalesEstimadosAsync(entregas.Select(o => o.Id).ToList(), ct)
            : new Dictionary<int, decimal?>();
        var nombresDeEntregas = await LeerNombresDeProveedoresAsync(
            entregas.Select(o => o.IdProveedor).Distinct().ToList(), ct);

        var dias = fechas
            .Select(dia =>
            {
                var pedidos = CalendarioDePedidos.PedidosDelDia(dia, reglas, ordenes, marcas)
                    .Select(p => new PedidoDelCalendario(
                        p.IdProveedor, proveedores[p.IdProveedor].Nombre, p.FechaEntrega,
                        p.Orden is { } orden ? new OrdenDelPedido(orden.Id, orden.Numero) : null,
                        proveedores[p.IdProveedor].SeCompraPersonalmente,
                        p.SinPedido is { } marca
                            ? new MarcaDeSinPedido(marcadores.GetValueOrDefault(marca.IdUsuario), marca.MarcadoEn)
                            : null))
                    .OrderBy(p => p.Proveedor, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(p => p.IdProveedor)
                    .ThenBy(p => p.FechaEntrega)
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
            .Select(p => new ProveedorDeCualquierDia(p.Id, p.Nombre, p.DemoraDias, p.SeCompraPersonalmente))
            .ToList();

        return new CalendarioDePedidosSemanal(
            alcance.Hoy, lunes, domingo, puedeVerCostos ? dias.Sum(d => d.APagar ?? 0m) : null, dias, deCualquierDia);
    }

    /// <summary>Los proveedores de días fijos con pedido hoy y todavía sin orden: con varias entregas el pedido está hecho
    /// apenas una tiene orden y el marcado "sin pedido" hoy no cuenta. Los proveedores a los que se les pide cualquier día no
    /// cuentan.</summary>
    public async Task<PedidosPorHacerHoy> ContarPedidosPorHacerHoyAsync(int? idPuntoVenta = null, CancellationToken ct = default)
    {
        var alcance = await ResolverAlcanceDeCalendarioAsync(idPuntoVenta, ct);

        // Se pide desde todas las pantallas: lee solo los renglones de hoy y las órdenes que podrían darlos por hechos.
        var dia = CalendarioDePedidos.DiaIso(alcance.Hoy);
        var enAlcance = ProveedoresEnAlcance(alcance.IdEmpresa);
        var reglas = await LeerReglasAsync(
            db.ProveedoresDiasPedido.Where(d => d.DiaPedido == dia && enAlcance.Any(p => p.Id == d.IdProveedor)), ct);

        if (reglas.Count == 0)
        {
            return new PedidosPorHacerHoy(alcance.Hoy, 0);
        }

        var idsProveedor = reglas.Select(r => r.IdProveedor).Distinct().ToList();
        var fechasDeEntrega = reglas
            .Select(r => CalendarioDePedidos.FechaDeEntrega(alcance.Hoy, r.DiaEntrega))
            .Distinct()
            .ToList();
        var ordenes = await LeerOrdenesDelCalendarioAsync(
            OrdenesDelAlcance(idPuntoVenta).Where(o =>
                idsProveedor.Contains(o.IdProveedor)
                && ((o.FechaEsperada != null && fechasDeEntrega.Contains(o.FechaEsperada.Value))
                    || o.FechaPedido == alcance.Hoy)),
            ct);

        var marcas = await LeerMarcasDeSinPedidoAsync(idsProveedor, idPuntoVenta, alcance.Hoy, alcance.Hoy, ct);

        var cantidad = CalendarioDePedidos.ContarProveedoresConPedidoPorHacer(
            CalendarioDePedidos.PedidosDelDia(alcance.Hoy, reglas, ordenes, marcas));

        return new PedidosPorHacerHoy(alcance.Hoy, cantidad);
    }

    private async Task<AlcanceDeCalendario> ResolverAlcanceDeCalendarioAsync(int? idPuntoVenta, CancellationToken ct)
    {
        if (idPuntoVenta is not { } id)
        {
            return new AlcanceDeCalendario(null, PeriodoDeConsulta.HoyLocal(reloj.Ahora, ZonaPorDefecto()));
        }

        var puntoVenta = await db.PuntosVenta.AsNoTracking()
            .Where(pv => pv.Id == id)
            .Select(pv => new UbicacionDePuntoVenta(pv.Id, pv.IdEmpresa, pv.IdSucursal))
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {id}.");
        var zonas = await ResolverZonasDeAsync([puntoVenta], ct);

        return new AlcanceDeCalendario(puntoVenta.IdEmpresa, PeriodoDeConsulta.HoyLocal(reloj.Ahora, zonas[id]));
    }

    private IQueryable<Proveedor> ProveedoresEnAlcance(int? idEmpresa)
    {
        var query = db.Proveedores.AsNoTracking().Where(p => p.Activo);

        if (idEmpresa is { } empresa)
        {
            query = query.Where(p => p.IdEmpresa == null || p.IdEmpresa == empresa);
        }

        return query;
    }

    private async Task<IReadOnlyDictionary<int, ProveedorActivo>> LeerProveedoresActivosAsync(
        int? idEmpresa, CancellationToken ct)
    {
        var filas = await ProveedoresEnAlcance(idEmpresa)
            .Select(p => new { p.Id, p.RazonSocial, p.NombreFantasia, p.SePideCualquierDia, p.DemoraEntregaDias, p.SeCompraPersonalmente })
            .ToListAsync(ct);

        return filas.ToDictionary(
            p => p.Id,
            p => new ProveedorActivo(
                p.Id, NombreVisible(p.RazonSocial, p.NombreFantasia), p.SePideCualquierDia, p.DemoraEntregaDias,
                p.SeCompraPersonalmente));
    }

    private static async Task<List<ReglaDeCalendario>> LeerReglasAsync(
        IQueryable<ProveedorDiaPedido> dias, CancellationToken ct) =>
        await dias.AsNoTracking()
            .Select(d => new ReglaDeCalendario(d.IdProveedor, d.DiaPedido, d.DiaEntrega))
            .ToListAsync(ct);

    private IQueryable<OrdenCompra> OrdenesDelAlcance(int? idPuntoVenta)
    {
        var query = db.OrdenesCompra.AsNoTracking();

        return idPuntoVenta is { } pv ? query.Where(o => o.IdPuntoVenta == pv) : query;
    }

    /// <summary><paramref name="ordenes"/> ya viene limitada a órdenes con fecha esperada o con fecha de pedido.</summary>
    private static async Task<List<OrdenDelCalendario>> LeerOrdenesDelCalendarioAsync(
        IQueryable<OrdenCompra> ordenes, CancellationToken ct) =>
        await ordenes
            .Select(o => new OrdenDelCalendario(o.Id, o.Numero, o.IdProveedor, o.FechaEsperada, o.Estado, o.FechaPedido))
            .ToListAsync(ct);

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
