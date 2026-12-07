using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>
/// Línea de una <see cref="OrdenCompra"/> (proposal: Modelo de datos propuesto — §C). Child scope:
/// <c>id_tenant</c> únicamente, sin FK propia a <c>puntos_venta</c> — se deriva de la orden padre,
/// criterio verbatim de <c>ItemComprobanteCompraConfiguration.cs:12-14</c>. <c>EntidadBase</c>: SÍ,
/// como <see cref="ItemComprobanteCompra"/> — el replace-set de la edición las reescribe físicamente.
///
/// <see cref="IdArticulo"/> nulo es una línea por concepto (un flete, un servicio): descripción libre con importe, sin
/// efecto sobre stock ni costo y sin cuenta para la cobertura de la orden (<c>ck_items_orden_compra_concepto_sin_bultos</c>
/// le impide llevar bultos). La línea tiene la misma forma que una de compra: cantidad con bultos, descuento, alícuota de IVA.
///
/// Deliberadamente SIN <c>CantidadRecibida</c> (proposal decisión 2/§F): la cantidad recibida
/// siempre se deriva del libro de recepción (<c>items_comprobante_compra</c> vía comprobantes
/// ligados confirmados), nunca se cachea acá.
/// </summary>
public class ItemOrdenCompra : EntidadTenant
{
    public int Id { get; set; }

    public int IdOrdenCompra { get; set; }

    /// <summary>Asignado por el servidor en cada replace-set (mismo criterio que
    /// <c>ItemComprobanteCompra.Orden</c>, slice 2) — nunca input de cliente.</summary>
    public int Orden { get; set; }

    /// <summary><c>NULL</c> = línea por concepto, que no se recibe contra stock — mismo criterio que
    /// <c>ItemComprobanteCompra.IdArticulo</c>.</summary>
    public int? IdArticulo { get; set; }

    /// <summary>Snapshot al momento del guardado de la orden — el proveedor lee un nombre.</summary>
    public required string Descripcion { get; set; }

    /// <summary>Cantidad pedida EN UNIDADES, derivada: <c>unidades + (bultos ?? 0) × (unidadesPorBulto ?? 0)</c>
    /// (<c>CalculadorDeCompra.CantidadDeLinea</c>), nunca input directo. <c>numeric(12,3)</c> — <c>&gt; 0</c>
    /// (<c>ck_items_orden_compra_cantidad_positiva</c>). La cobertura compara siempre en unidades.</summary>
    public decimal CantidadPedida { get; set; }

    /// <summary>Inputs de la cantidad conservados, igual que en <see cref="ItemComprobanteCompra"/>. Solo en líneas con
    /// artículo.</summary>
    public decimal? Bultos { get; set; }

    public decimal? UnidadesPorBulto { get; set; }

    /// <summary>Descuento de la línea en PORCENTAJE (<c>numeric(5,2)</c>, 0 a 100), sobre el bruto
    /// <c>cantidad × costo estimado</c>. En una compra el descuento es un importe; la orden lo guarda como lo carga el usuario.</summary>
    public decimal DescuentoPorcentaje { get; set; }

    /// <summary>Alícuota de IVA de la línea (<c>alicuotas_iva</c>, global) y su porcentaje congelado al guardar.</summary>
    public int IdAlicuotaIva { get; set; }

    public decimal PorcentajeIva { get; set; }

    /// <summary><c>numeric(14,4)</c>, SIN IVA y antes del descuento, NUNCA un hecho — intención de precio, nunca lo que
    /// finalmente factura el proveedor (proposal §C). <c>NULL</c> = no cotizado.
    /// <c>&gt;= 0</c> cuando presente (<c>ck_items_orden_compra_costo_no_negativo</c>): una línea
    /// de bonificación con costo estimado cero es real, mismo criterio que
    /// <c>ItemComprobanteCompra.CostoUnitario</c>.</summary>
    public decimal? CostoUnitarioEstimado { get; set; }

    /// <summary><c>true</c> ⇒ el costo estimado lo cambió una persona al editar la orden de un lote recurrente y deja de seguir
    /// al costo del artículo (<see cref="ReglaDeCostoManualDeOrden"/>). <c>false</c> (default) ⇒ en una orden pendiente de un lote
    /// se actualiza solo cuando cambia el costo del artículo. No tiene efecto en una orden que no es de un lote.</summary>
    public bool CostoEstimadoManual { get; set; }
}
