using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>La semana (lunes a domingo) de "Pedidos y entregas". <see cref="Hoy"/> es la fecha en la zona horaria del punto
/// de venta consultado: con ella la pantalla decide qué está vencido o atrasado. <see cref="TotalAPagar"/> es <c>null</c>
/// para quien no ve costos.</summary>
public sealed record CalendarioDePedidosSemanal(
    DateOnly Hoy,
    DateOnly Desde,
    DateOnly Hasta,
    decimal? TotalAPagar,
    IReadOnlyList<DiaDelCalendario> Dias,
    IReadOnlyList<ProveedorDeCualquierDia> ProveedoresDeCualquierDia);

/// <summary><see cref="APagar"/> suma el total estimado de las órdenes pendientes del día (las sin cotizar no suman; cero si
/// no hay ninguna) y es <c>null</c> para quien no ve costos.</summary>
public sealed record DiaDelCalendario(
    DateOnly Fecha,
    int DiaSemana,
    IReadOnlyList<PedidoDelCalendario> Pedidos,
    IReadOnlyList<EntregaDelCalendario> Entregas,
    decimal? APagar);

/// <summary>Un pedido a un proveedor de días fijos. <see cref="Orden"/> es <c>null</c> mientras está por hacer.
/// <see cref="SeCompraPersonalmente"/> marca una compra en persona: no hay entrega aparte, <see cref="FechaEntrega"/> es el
/// mismo día.</summary>
public sealed record PedidoDelCalendario(
    int IdProveedor, string Proveedor, DateOnly FechaEntrega, OrdenDelPedido? Orden, bool SeCompraPersonalmente = false);

public sealed record OrdenDelPedido(int Id, long? Numero);

/// <summary>Una orden pendiente o parcial que se espera ese día. <see cref="Proveedor"/> es <c>null</c> si el proveedor está
/// dado de baja; <see cref="TotalEstimado"/> si la orden no está cotizada o el rol no ve costos.</summary>
public sealed record EntregaDelCalendario(
    int Id, long? Numero, int IdProveedor, string? Proveedor, EstadoOrdenCompra Estado, decimal? TotalEstimado);

/// <summary>Un proveedor al que se le pide cualquier día: la entrega de un pedido hecho el día D es D +
/// <see cref="DemoraDias"/> (0 si <see cref="SeCompraPersonalmente"/>).</summary>
public sealed record ProveedorDeCualquierDia(int IdProveedor, string Proveedor, int DemoraDias, bool SeCompraPersonalmente = false);

public sealed record PedidosPorHacerHoy(DateOnly Hoy, int Cantidad);
