using Ways.Domain.Compras;

namespace Ways.Application.Pagos;

/// <summary>Una parte del pago que se aplica a una compra.</summary>
public sealed record AplicacionSolicitada(int IdComprobanteCompra, decimal Importe);

/// <summary>Parte del disponible de un pago ya existente que se aplica a la compra que se está pagando.</summary>
public sealed record AplicacionDePagoExistente(int IdPago, decimal Importe);

/// <summary>Comando interno de pagar una compra con líneas nuevas, pagos existentes o ambos.</summary>
public sealed record ComandoDePagoDeCompraConAplicaciones(
    DateOnly Fecha,
    IReadOnlyList<Ways.Domain.Pagos.LineaDePago>? Lineas,
    string? Concepto,
    IReadOnlyList<AplicacionDePagoExistente>? Aplicaciones,
    bool CerrarEnCero = false,
    IReadOnlyList<AplicacionDeNotaDeCreditoExistente?>? NotasDeCredito = null);

/// <summary>Cuerpo de <c>POST /api/pagos/{id}/aplicaciones</c>: de 1 a 20 compras de UN mismo proveedor, cada una una vez.
/// Todo campo se usa: <c>idComprobanteCompra</c> elige la compra y <c>importe</c> es lo que se aplica.</summary>
public sealed record SolicitudDeAplicarPago(IReadOnlyList<AplicacionSolicitada>? Aplicaciones);

/// <summary>Un pago con importe disponible que se puede aplicar. <c>idProveedor</c> es <c>null</c> en un pago sin
/// proveedor (de caja, «en concepto de»), que adopta el proveedor de la compra la primera vez que se aplica.</summary>
public sealed record PagoAplicable(
    int IdPago,
    DateTimeOffset Fecha,
    string Concepto,
    decimal Importe,
    decimal Disponible,
    int? IdProveedor);

/// <summary>Respuesta de <c>GET /api/compras/{id}/pagos-aplicables</c> y <c>GET /api/proveedores/{id}/pagos-disponibles</c>.
/// <c>toleranciaRedondeo</c> es la tolerancia de redondeo vigente para el punto de venta de la compra (para saber si se puede
/// cerrar en cero). <c>total</c>, <c>pagado</c> (lo aplicado, la misma cuenta que <c>GET /api/compras/{id}/pagos</c>) y
/// <c>conceptoPorDefecto</c> (el que se registra si el pago no trae concepto) también son de esa compra; la lista de un
/// proveedor no tiene una compra de referencia y deja los cuatro en <c>null</c>.</summary>
public sealed record PagosAplicables(
    IReadOnlyList<PagoAplicable> Pagos,
    decimal? ToleranciaRedondeo = null,
    decimal? Total = null,
    decimal? Pagado = null,
    string? ConceptoPorDefecto = null);
