using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>De dónde nace una <see cref="AplicacionNotaCreditoCompra"/>: <see cref="Manual"/> es la que hace una persona
/// (aplicar la nota o consumir su crédito al pagar una factura) y <see cref="Automatica"/> la que escribe la confirmación
/// de una nota de crédito con factura asociada.</summary>
public enum OrigenAplicacionNotaCredito
{
    Manual,
    Automatica
}

/// <summary>
/// Aplicación de una parte de una nota de crédito de compra a una factura del mismo proveedor (doc 10 §5, tabla
/// <c>aplicaciones_nota_credito_compra</c>). Baja el saldo pendiente de la factura igual que una aplicación de pago, pero
/// no mueve plata: la nota ya bajó <c>proveedores.saldo</c> y el libro de cuenta corriente cuando se confirmó, así que
/// aplicarla ni desaplicarla toca ninguno de los dos. Hija operativa de los dos comprobantes: scope <c>id_tenant</c>
/// únicamente. Las invariantes («lo aplicado de una nota no supera su total, lo aplicado a una factura sumando pagos y
/// notas no supera su total, la nota y la factura están confirmadas y son del mismo proveedor») las sostienen constraint
/// triggers diferidos.
/// </summary>
public class AplicacionNotaCreditoCompra : EntidadTenant
{
    public int Id { get; set; }

    /// <summary>La nota de crédito (un comprobante de compra con tipo de signo negativo) cuyo crédito se aplica.</summary>
    public int IdNotaCredito { get; set; }

    /// <summary>La factura a la que se aplica.</summary>
    public int IdComprobanteCompra { get; set; }

    /// <summary>Siempre <c>&gt; 0</c> (<c>ck_aplicaciones_nota_credito_compra_importe_positivo</c>).</summary>
    public decimal Importe { get; set; }

    public OrigenAplicacionNotaCredito Origen { get; set; }

    /// <summary>Usuario que hizo la aplicación (FK simple, igual que <c>AplicacionPago.IdEmpleado</c>).</summary>
    public int IdEmpleado { get; set; }

    public DateTimeOffset Fecha { get; set; }
}
