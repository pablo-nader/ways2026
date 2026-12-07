import { ErrorApi } from '../../api/cliente'

/**
 * Mensaje de un rechazo del servidor al crear o guardar una orden. Los códigos son los de `ServicioDeOrdenesDeCompra`; el resto
 * (referencias que ya no existen, validaciones del cuerpo) usa el mensaje del servidor, que ya viene en castellano.
 */
export function textoDeErrorDeGuardadoDeOrden(error: unknown): string {
  if (!(error instanceof ErrorApi)) return 'No se pudo guardar la orden de compra.'
  switch (error.codigo) {
    case 'orden_compra_no_editable':
      return 'La orden ya no está pendiente: no se puede editar.'
    case 'orden_compra_proveedor_con_compras_ligadas':
      return 'La orden tiene compras ligadas: no se puede cambiar el proveedor.'
    case 'orden_compra_punto_venta_inmutable':
      return 'El punto de venta de una orden no se puede cambiar.'
    case 'orden_compra_sin_items':
      return 'La orden necesita al menos una línea.'
    case 'concepto_sin_alicuota_iva':
      return 'Una línea por concepto necesita su alícuota de IVA.'
    case 'orden_lote_proveedor_inmutable':
      return 'El proveedor de una orden recurrente no se puede cambiar.'
    case 'alcance_requerido':
      return 'Elegí si el cambio es para esta orden o para todas las pendientes del lote.'
    case 'alcance_invalido':
      return 'El alcance del cambio no es válido.'
    case 'alcance_no_aplica':
      return 'Esta orden no pertenece a un lote recurrente: el cambio es solo para ella.'
    default:
      return error.message
  }
}

/** El rechazo quiere decir que la orden cambió de estado desde que se abrió: hay que volver a leerla. */
export function ordenCambioDeEstado(error: unknown): boolean {
  return error instanceof ErrorApi && (error.codigo === 'orden_compra_no_editable' || error.estado === 404)
}
