using Ways.Domain.Common;

namespace Ways.Domain.Ventas;

/// <summary>
/// Línea de un <see cref="ComprobanteVenta"/> (doc 10 §4, design: Table Shapes — write path A).
/// Child scope: <c>id_tenant</c> únicamente, sin <c>id_punto_venta</c> propio — derivable del
/// padre, duplicarlo invitaría a drift sin que ninguna query lo necesite (mismo criterio que
/// <c>ofertas_listas</c>). Con auditoría completa (<see cref="EntidadTenant"/>), a diferencia de
/// las junctions PK-only: tiene identidad propia y nunca se edita, pero sigue la convención
/// general de <c>created_at</c>/<c>updated_at</c>/<c>deleted_at</c> (doc 10 principio 3) salvo
/// que el design la exima explícitamente (no es el caso acá).
///
/// <b>Snapshot inmutable</b> (doc 10 principio 6, spec: Snapshot Immutability of Items):
/// <see cref="Descripcion"/>, <see cref="CodigoBarra"/>, <see cref="IdArea"/>,
/// <see cref="PrecioUnitario"/>, <see cref="IdListaPrecio"/>, <see cref="IdOferta"/>,
/// <see cref="IdAlicuotaIva"/>/<see cref="PorcentajeIva"/>, <see cref="CostoUnitario"/>/
/// <see cref="CostoEsEstimado"/> se copian al emitir y nunca se re-derivan de
/// <c>articulos</c>/<c>precios</c>/<c>ofertas</c> en una reimpresión. Ningún endpoint de edición
/// existe — la única mutación del comprobante padre es la anulación.
/// </summary>
public class ItemComprobanteVenta : EntidadTenant
{
    public int Id { get; set; }

    public int IdComprobanteVenta { get; set; }

    public int Orden { get; set; }

    /// <summary><c>NULL</c> solo en líneas de concepto libre (doc 10 §4). Hoy la única es el "Envío" de una venta con
    /// envío (<see cref="ReglaDeEnvio"/>): sin stock, costo, lote, oferta ni combo. Todo lector de items tolera el NULL.</summary>
    public int? IdArticulo { get; set; }

    public required string Descripcion { get; set; }
    public string? CodigoBarra { get; set; }

    /// <summary>Área del snapshot. <c>NULL</c> solo en una línea de concepto libre sin artículo (el "Envío"): el área es un
    /// atributo del artículo, así que esa línea nunca figura en un desglose por área; sí en los totales de la venta y del turno.</summary>
    public int? IdArea { get; set; }

    /// <summary>Con qué lista se vendió — snapshot, no re-derivable.</summary>
    public int IdListaPrecio { get; set; }

    /// <summary>Si una oferta tocó esta línea (design decisión 3: el total es siempre el
    /// re-resuelto server-side, nunca el que mostró el cliente — cierto para el camino online/web
    /// sin excepción. stage-pos-venta-offline-backend abre una excepción DISTINTA y explícitamente
    /// gateada: con <c>NumeroPreasignado</c>, <see cref="PrecioUnitario"/>/<see cref="Descuento"/>/
    /// <see cref="Total"/> pueden venir del precio que el DISPOSITIVO ya cobró offline —
    /// autoritativo porque el ticket ya se le dio al cliente, no un valor de un carrito que el
    /// servidor simplemente confía. Ver <c>ServicioDeVentas.MaterializarItems</c>/docs/10 §9.3.
    /// </summary>
    public int? IdOferta { get; set; }

    /// <summary>Combo que consumió unidades de esta línea. La línea sigue siendo la del artículo real:
    /// el combo es un descuento repartido en <see cref="Descuento"/>, no una línea propia. Si varios
    /// combos consumieron unidades de la misma línea, se guarda el de menor id. En un item de nota de
    /// crédito asociada a una venta con combo es el <c>id_combo</c> del item original cuyas unidades
    /// devuelve. Snapshot inmutable: <c>NULL</c> en toda venta anterior a los combos y en la que no los usó.</summary>
    public int? IdCombo { get; set; }

    public int IdAlicuotaIva { get; set; }
    public decimal PorcentajeIva { get; set; }

    /// <summary>Con signo (design decisión 4): positiva en TX, negativa en NCX —
    /// <c>ReglaDeComprobantes.ValidarSignoDeLineas</c> lo exige contra
    /// <c>tipos_comprobante.signo</c>.</summary>
    public decimal Cantidad { get; set; }

    public decimal PrecioUnitario { get; set; }
    public decimal Descuento { get; set; }

    /// <summary>Porcentaje que el operador aplicó a mano sobre el neto de la línea (bruto menos
    /// <see cref="Descuento"/>): negativo = descuento, positivo = recargo, <c>NULL</c> = sin ajuste.
    /// Nunca cero ni fuera de ±100 (<c>ck_items_comprobante_venta_ajuste_manual_porcentaje_valido</c>).
    /// Es el único dato del ajuste que llega del cliente; el monto lo calcula el servidor.</summary>
    public decimal? AjusteManualPorcentaje { get; set; }

    /// <summary>Monto del ajuste manual, con el signo del porcentaje sobre un neto positivo (en una
    /// línea de NCX sale con el signo opuesto, igual que <see cref="Descuento"/>). <c>0</c> sin
    /// porcentaje (<c>ck_items_comprobante_venta_ajuste_manual_con_porcentaje</c>).</summary>
    public decimal AjusteManual { get; set; }

    /// <summary>Lo que el piso de costo más margen (<c>ReglaDePisoDeCosto</c>) subió el total de la línea cuando lista, oferta,
    /// combo y ajuste manual lo dejaban por debajo; <c>0</c> si el piso no actuó, en toda devolución y en toda fila anterior a
    /// la columna. Nunca negativo (<c>ck_items_comprobante_venta_ajuste_por_piso_no_negativo</c>).</summary>
    public decimal AjustePorPiso { get; set; }

    /// <summary><c>cantidad × precio_unitario − descuento + ajuste_manual + ajuste_por_piso</c>
    /// (<c>CalculadorDeTotales</c>, redondeo <c>MidpointRounding.AwayFromZero</c>).</summary>
    public decimal Total { get; set; }

    /// <summary>Snapshot de <c>articulos.costo_nominal</c> al emitir, por unidad, sin signo
    /// (igual que <see cref="PrecioUnitario"/>: el signo vive en <see cref="Cantidad"/>) y con
    /// IVA incluido (stage 9, decisión 1). <c>NULL</c> = costo desconocido; nunca se colapsa a
    /// cero. Jamás se expone en <c>ItemEmitido</c>/<c>ComprobanteEmitido</c>.</summary>
    public decimal? CostoUnitario { get; set; }

    /// <summary><c>true</c> únicamente en filas completadas por el backfill de la migración
    /// <c>CostoCongeladoEnVentaEtapa9</c> (stage 9, decisión 2): una aproximación, no un costo
    /// real capturado al emitir.</summary>
    public bool CostoEsEstimado { get; set; }

    /// <summary>Etapa 12 (proposal decisión 8, gate §F): snapshot del lote resuelto al emitir —
    /// congelado, nunca re-derivado (doc 10 principio 6), legal bajo "Snapshot Immutability of
    /// Items" porque se AGREGA al snapshot y no existe endpoint de edición. Es lo que hace exacta
    /// la anulación: la reversión lee el <see cref="IdLote"/> de la propia fila, sin lookup ni
    /// ambigüedad. <c>NULL</c> para un artículo que no es lot-effective. Columna creada en esta
    /// slice, escrita recién en slice 8 (<c>ServicioDeVentas</c>).</summary>
    public int? IdLote { get; set; }

    /// <summary><c>true</c> si la línea se vendió por importe (el cajero tipeó el monto y <see cref="PrecioUnitario"/> es
    /// ese monto, sin lista, oferta ni combo). Es un snapshot de cómo se vendió la línea: el artículo puede cambiar de
    /// unidad después, y la reliquidación y la devolución asociada deciden por esto y no por la unidad de hoy. <c>false</c>
    /// en toda fila anterior a la columna, sin backfill (ninguna se vendió por importe).</summary>
    public bool PorImporte { get; set; }

    /// <summary>Solo en un item de nota de crédito (NCX) asociada a un ticket: el item de ESE ticket cuyas unidades devuelve. Es lo que
    /// permite saber, por item, cuántas unidades y cuánto crédito devolvieron las notas emitidas (<see cref="DevolucionDeTicket"/>),
    /// sin repetir el reparto. <c>NULL</c> en todo item que no es de una devolución y en las notas anteriores a la columna, sin backfill.</summary>
    public int? IdItemComprobanteVentaOrigen { get; set; }
}
