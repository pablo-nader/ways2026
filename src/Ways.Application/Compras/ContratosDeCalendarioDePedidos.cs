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
/// mismo día. <see cref="SinPedido"/> es la marca "sin pedido" del proveedor ese día (la misma en todas sus entregas) y es
/// <c>null</c> si no la hay o si alguna de sus entregas del día ya tiene orden.</summary>
public sealed record PedidoDelCalendario(
    int IdProveedor,
    string Proveedor,
    DateOnly FechaEntrega,
    OrdenDelPedido? Orden,
    bool SeCompraPersonalmente = false,
    MarcaDeSinPedido? SinPedido = null);

/// <summary>Quién y cuándo marcó el día "sin pedido". <see cref="MarcadoPor"/> es <c>null</c> si el usuario ya no existe.</summary>
public sealed record MarcaDeSinPedido(string? MarcadoPor, DateTimeOffset MarcadoEn);

/// <summary>Marca "sin pedido" del día <see cref="Fecha"/> (el día del pedido) del proveedor en el punto de venta.</summary>
public sealed record SolicitudDeSinPedido(int IdProveedor, int IdPuntoVenta, DateOnly Fecha);

/// <summary>La marca vigente. <see cref="Repetido"/> es <c>true</c> si el día ya estaba marcado y no se escribió nada.</summary>
public sealed record SinPedidoMarcado(
    int IdProveedor, int IdPuntoVenta, DateOnly Fecha, string? MarcadoPor, DateTimeOffset MarcadoEn, bool Repetido);

public sealed record OrdenDelPedido(int Id, long? Numero);

/// <summary>Una orden pendiente o parcial que se espera ese día. <see cref="Proveedor"/> es <c>null</c> si el proveedor está
/// dado de baja; <see cref="TotalEstimado"/> si la orden no está cotizada o el rol no ve costos.</summary>
public sealed record EntregaDelCalendario(
    int Id, long? Numero, int IdProveedor, string? Proveedor, EstadoOrdenCompra Estado, decimal? TotalEstimado);

/// <summary>Un proveedor al que se le pide cualquier día: la entrega de un pedido hecho el día D es D +
/// <see cref="DemoraDias"/> (0 si <see cref="SeCompraPersonalmente"/>).</summary>
public sealed record ProveedorDeCualquierDia(int IdProveedor, string Proveedor, int DemoraDias, bool SeCompraPersonalmente = false);

public sealed record PedidosPorHacerHoy(DateOnly Hoy, int Cantidad);
