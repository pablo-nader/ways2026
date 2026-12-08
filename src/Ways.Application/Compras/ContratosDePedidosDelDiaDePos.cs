using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>Los proveedores cuyo día de pedido es <see cref="Fecha"/>, tal como los lee el POS. <see cref="Hoy"/> es la fecha
/// en la zona horaria del punto de venta del dispositivo.</summary>
public sealed record PedidosDelDiaDePos(DateOnly Hoy, DateOnly Fecha, IReadOnlyList<PedidoDelDiaDePos> Proveedores);

/// <summary>Un pedido a un proveedor. <see cref="Orden"/> es <c>null</c> mientras está por hacer. <see cref="SinPedido"/> es que
/// el proveedor está marcado "sin pedido" ese día en el punto de venta; igual que en el calendario, la orden gana: con orden es
/// siempre <c>false</c>.</summary>
public sealed record PedidoDelDiaDePos(
    int IdProveedor, string Proveedor, DateOnly FechaEntrega, bool SeCompraPersonalmente, bool SinPedido, OrdenDelDiaDePos? Orden);

/// <summary>La orden del pedido con sus importes a costo final (IVA incluido): en el POS los ve todo rol, a diferencia del
/// detalle de la orden. <see cref="Total"/> es <c>null</c> si ninguna línea está cotizada. <see cref="RecibidaManual"/> es que el
/// cajero la marcó recibida a mano (<see cref="Estado"/> es <c>Recibida</c> mientras esté la marca); sin marca, el estado sale
/// de las compras ligadas. <see cref="Pagado"/> es lo que sumaron los pagos vivos que el cajero hizo de la orden (puede diferir de
/// <see cref="Total"/>), o <c>null</c> si no tiene ninguno; un pago dado de baja no cuenta.</summary>
public sealed record OrdenDelDiaDePos(
    int Id,
    long? Numero,
    EstadoOrdenCompra Estado,
    bool RecibidaManual,
    DateOnly? FechaEsperada,
    decimal? Total,
    IReadOnlyList<LineaDeOrdenDelDiaDePos> Lineas,
    decimal? Pagado = null);

/// <summary><see cref="Bultos"/> y <see cref="UnidadesPorBulto"/> son <c>null</c> si la línea es por unidades sueltas.
/// <see cref="Unidades"/> es la cantidad total pedida. <see cref="CostoFinal"/> y <see cref="Subtotal"/> son <c>null</c> en una
/// línea sin cotizar.</summary>
public sealed record LineaDeOrdenDelDiaDePos(
    string Descripcion,
    string? Codigo,
    decimal? Bultos,
    decimal? UnidadesPorBulto,
    decimal Unidades,
    decimal? CostoFinal,
    decimal? Subtotal);

/// <summary>Proyección pura de una línea de orden al contrato del POS.</summary>
public static class ProyeccionDeOrdenDePos
{
    /// <summary>El costo final unitario es el total con IVA de la línea sobre sus unidades, a dos decimales.</summary>
    public static LineaDeOrdenDelDiaDePos Proyectar(
        string descripcion, string? codigo, decimal? bultos, decimal? unidadesPorBulto, decimal unidades, decimal? totalConIva)
    {
        var porBulto = bultos is > 0m && unidadesPorBulto is > 0m;
        decimal? costoFinal = totalConIva is { } total && unidades > 0m
            ? Math.Round(total / unidades, 2, MidpointRounding.AwayFromZero)
            : null;

        return new LineaDeOrdenDelDiaDePos(
            descripcion, codigo, porBulto ? bultos : null, porBulto ? unidadesPorBulto : null, unidades, costoFinal, totalConIva);
    }
}
