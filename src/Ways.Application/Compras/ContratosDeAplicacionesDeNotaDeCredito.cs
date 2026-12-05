using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>Cuerpo de <c>POST /api/compras/{id}/aplicaciones-de-nota-de-credito</c> (<c>id</c> es la nota): de 1 a 20 facturas
/// de UN mismo proveedor, cada una una vez. Todo campo se usa: <c>idComprobanteCompra</c> elige la factura y <c>importe</c> es lo
/// que se le aplica del crédito de la nota.</summary>
public sealed record SolicitudDeAplicarNotaDeCredito(IReadOnlyList<AplicacionDeNotaDeCreditoPedida?>? Aplicaciones);

/// <summary>Una aplicación viva de una nota de crédito, tal como la devuelve el estado de la nota.</summary>
public sealed record AplicacionDeNotaDeCreditoListada(
    int Id, int IdComprobanteCompra, decimal Importe, DateTimeOffset Fecha, OrigenAplicacionNotaCredito Origen);

/// <summary>Estado de una nota de crédito de compra: su <c>total</c>, lo <c>aplicado</c> a facturas, lo <c>disponible</c> para
/// aplicar (cero si la nota no está confirmada) y sus aplicaciones vivas en id ascendente. Es la respuesta de
/// <c>GET</c>, <c>POST</c> y <c>DELETE</c> de <c>/api/compras/{id}/aplicaciones-de-nota-de-credito</c>.</summary>
public sealed record EstadoDeNotaDeCredito(
    int IdNotaDeCredito,
    decimal Total,
    decimal Aplicado,
    decimal Disponible,
    IReadOnlyList<AplicacionDeNotaDeCreditoListada> Aplicaciones);

/// <summary>Una nota de crédito confirmada con crédito para aplicar.</summary>
public sealed record NotaDeCreditoDisponible(
    int IdNotaDeCredito,
    int IdProveedor,
    string? NumeroExterno,
    DateOnly? FechaComprobante,
    decimal Total,
    decimal Disponible);

/// <summary>Respuesta de <c>GET /api/proveedores/{id}/notas-de-credito-disponibles</c> y
/// <c>GET /api/compras/{id}/notas-de-credito-aplicables</c>: las notas confirmadas del proveedor con disponible mayor a cero,
/// las más antiguas primero, hasta 200.</summary>
public sealed record NotasDeCreditoDisponibles(IReadOnlyList<NotaDeCreditoDisponible> Notas);

/// <summary>Una aplicación viva de una nota de crédito a una factura, tal como la devuelve la factura
/// (<c>GET /api/compras/{id}/notas-de-credito-aplicadas</c> y el pago de una compra).</summary>
public sealed record AplicacionDeNotaDeCreditoALaCompra(
    int IdAplicacion,
    int IdNotaDeCredito,
    string? NumeroExterno,
    decimal Importe,
    DateTimeOffset Fecha,
    OrigenAplicacionNotaCredito Origen);

/// <summary>Respuesta de <c>GET /api/compras/{id}/notas-de-credito-aplicadas</c>.</summary>
public sealed record NotasDeCreditoAplicadas(
    int IdComprobanteCompra, decimal TotalAplicado, IReadOnlyList<AplicacionDeNotaDeCreditoALaCompra> Aplicaciones);
