using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>
/// Saldo pendiente de una compra y validación de un pago contra él. Es una regla pura: el servicio
/// la aplica con el total y lo pagado leídos bajo el lock de la compra, así que dos pagos
/// concurrentes nunca ven el mismo saldo.
/// </summary>
public static class ReglaDePagoDeCompra
{
    /// <summary>Lo que falta pagar de una compra confirmada. Una compra sobrepagada (un pago
    /// editado hacia arriba después de imputarse) no tiene saldo negativo: queda en cero.</summary>
    public static decimal SaldoPendiente(EstadoCompra estado, decimal total, decimal pagado) =>
        estado == EstadoCompra.Confirmada ? Math.Max(0m, total - pagado) : 0m;

    /// <summary>Estado de pago que muestra el listado: <c>null</c> si la compra no está confirmada; saldada cuando no
    /// queda saldo pendiente (también la de total cero) y pendiente en cualquier otro caso, parcial incluido. Es la
    /// forma en memoria del filtro <c>estadoPago</c> del listado, que lo aplica en la consulta con la misma resta.</summary>
    public static EstadoDePagoDeCompra? EstadoDePago(EstadoCompra estado, decimal total, decimal pagado) =>
        estado != EstadoCompra.Confirmada
            ? null
            : SaldoPendiente(estado, total, pagado) <= 0m ? EstadoDePagoDeCompra.Pagada : EstadoDePagoDeCompra.Pendiente;

    /// <summary>Una nota de crédito de compra es un crédito: no se paga, así que nunca tiene saldo pendiente.</summary>
    public static decimal SaldoPendiente(EstadoCompra estado, bool esNotaDeCredito, decimal total, decimal pagado) =>
        esNotaDeCredito ? 0m : SaldoPendiente(estado, total, pagado);

    /// <summary>Saldo pendiente de la compra una vez desaplicado un pago: lo que queda aplicado sin ese importe. Quitar una
    /// aplicación revierte entero el redondeo de la compra, así que lo perdonado no cuenta y el saldo es total − aplicado restante.</summary>
    public static decimal SaldoTrasQuitarUnaAplicacion(
        EstadoCompra estado, bool esNotaDeCredito, decimal total, decimal aplicadoVigente, decimal importeQuitado) =>
        SaldoPendiente(estado, esNotaDeCredito, total, aplicadoVigente - importeQuitado);

    /// <summary>Una nota de crédito no tiene estado de pago: no es ni pagada ni pendiente.</summary>
    public static EstadoDePagoDeCompra? EstadoDePago(EstadoCompra estado, bool esNotaDeCredito, decimal total, decimal pagado) =>
        esNotaDeCredito ? null : EstadoDePago(estado, total, pagado);

    /// <summary>Concepto del pago cuando el pedido no trae uno: <c>Pago &lt;tipo&gt; &lt;número&gt;</c>,
    /// con el id de la compra si no tiene número externo.</summary>
    public static string ConceptoPorDefecto(string? nombreDelTipo, string? numeroExterno, int idComprobanteCompra)
    {
        var tipo = string.IsNullOrWhiteSpace(nombreDelTipo) ? "compra" : nombreDelTipo.Trim();
        var numero = string.IsNullOrWhiteSpace(numeroExterno) ? $"#{idComprobanteCompra}" : numeroExterno.Trim();
        return $"Pago {tipo} {numero}";
    }

    public static void ExigirPagoValido(decimal importe, decimal saldoPendiente)
    {
        if (saldoPendiente <= 0m)
        {
            throw new ErrorDominio(
                "compra_sin_saldo_pendiente", "La compra no tiene saldo pendiente de pago.", 409);
        }

        if (importe > saldoPendiente)
        {
            throw new ErrorDominio(
                "pago_excede_saldo_pendiente", "El importe del pago supera el saldo pendiente de la compra.", 409);
        }
    }
}
