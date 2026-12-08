using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>Un renglón pedido→entrega de un proveedor, en días ISO (1 = lunes … 7 = domingo).</summary>
public readonly record struct ReglaDeCalendario(int IdProveedor, int DiaPedido, int DiaEntrega);

/// <summary>Lo que el calendario necesita de una orden de compra con fecha esperada.</summary>
public readonly record struct OrdenDelCalendario(
    int Id, long? Numero, int IdProveedor, DateOnly FechaEsperada, EstadoOrdenCompra Estado);

/// <summary>Un pedido que toca en una fecha. <see cref="Orden"/> es <c>null</c> mientras está por hacer.</summary>
public sealed record PedidoPlanificado(int IdProveedor, DateOnly FechaEntrega, OrdenDelCalendario? Orden);

/// <summary>Reglas puras del calendario de pedidos y entregas: sin base de datos, para probarlas directo.</summary>
public static class CalendarioDePedidos
{
    private const int AnioMinimo = 2000;
    private const int AnioMaximo = 2100;

    /// <summary>El lunes de la semana de <paramref name="fecha"/>. Una fecha fuera de 2000..2100 es 400
    /// <c>fecha_invalida</c>: en los extremos de <see cref="DateOnly"/> sumar días desborda.</summary>
    public static DateOnly InicioDeSemana(DateOnly fecha)
    {
        if (fecha.Year is < AnioMinimo or > AnioMaximo)
        {
            throw new ErrorDominio("fecha_invalida", $"La fecha tiene que estar entre {AnioMinimo} y {AnioMaximo}.", 400);
        }

        return fecha.AddDays(1 - DiaIso(fecha));
    }

    public static int DiaIso(DateOnly fecha) => fecha.DayOfWeek == DayOfWeek.Sunday ? 7 : (int)fecha.DayOfWeek;

    /// <summary>La próxima ocurrencia del día de entrega desde el día del pedido; el mismo día de la semana es entrega en
    /// el día.</summary>
    public static DateOnly FechaDeEntrega(DateOnly fechaPedido, int diaEntrega) =>
        fechaPedido.AddDays((diaEntrega - DiaIso(fechaPedido) + 7) % 7);

    /// <summary>Los pedidos que tocan en <paramref name="fecha"/>. Un pedido está hecho cuando hay una orden no anulada del
    /// mismo proveedor cuya fecha esperada es la fecha de entrega calculada; si hay varias, la más vieja (menor id). La
    /// fecha de emisión de la orden no participa.</summary>
    public static IReadOnlyList<PedidoPlanificado> PedidosDelDia(
        DateOnly fecha, IEnumerable<ReglaDeCalendario> reglas, IEnumerable<OrdenDelCalendario> ordenes)
    {
        var vigentes = ordenes
            .Where(o => o.Estado != EstadoOrdenCompra.Anulada)
            .OrderBy(o => o.Id)
            .ToList();
        var dia = DiaIso(fecha);

        return reglas
            .Where(r => r.DiaPedido == dia)
            .Select(r =>
            {
                var entrega = FechaDeEntrega(fecha, r.DiaEntrega);
                var orden = vigentes
                    .Where(o => o.IdProveedor == r.IdProveedor && o.FechaEsperada == entrega)
                    .Select(o => (OrdenDelCalendario?)o)
                    .FirstOrDefault();
                return new PedidoPlanificado(r.IdProveedor, entrega, orden);
            })
            .ToList();
    }

    /// <summary>Cuántos proveedores tienen el pedido del día por hacer. Un proveedor con varias entregas en la fecha cuenta
    /// una vez y su pedido está hecho apenas una de ellas tiene orden.</summary>
    public static int ContarProveedoresConPedidoPorHacer(IEnumerable<PedidoPlanificado> pedidos) =>
        pedidos
            .GroupBy(p => p.IdProveedor)
            .Count(g => g.All(p => p.Orden is null));

    /// <summary>La mercadería todavía se espera: ni recibida ni anulada.</summary>
    public static bool EsEntregaPendiente(EstadoOrdenCompra estado) =>
        estado is EstadoOrdenCompra.Pendiente or EstadoOrdenCompra.Parcial;
}
