import { ErrorApi } from '../../api/cliente'
import { MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES } from './proveedorDeCompra'

export const MENSAJE_DE_TOTAL_NO_POSITIVO = 'El total debe ser mayor a 0. Para devoluciones cargá una nota de crédito.'

const MENSAJE_DE_STOCK_NEGATIVO = 'Las líneas con cantidad negativa dejarían el stock en negativo.'

/**
 * Texto de un rechazo del servidor a una escritura de compra, o `null` si el código no tiene copia propia. El total no
 * positivo y los datos fiscales faltantes se dicen igual que el aviso del editor; el stock negativo conserva el motivo del
 * servidor, que nombra el artículo y el lote.
 */
export function mensajeDeCodigoDeCompra(e: unknown): string | null {
  if (!(e instanceof ErrorApi)) return null
  switch (e.codigo) {
    case 'total_de_compra_no_positivo':
      return MENSAJE_DE_TOTAL_NO_POSITIVO
    case 'proveedor_sin_datos_fiscales':
      return MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES
    case 'compra_stock_negativo':
      return e.message || MENSAJE_DE_STOCK_NEGATIVO
    default:
      return null
  }
}

/** Texto de un rechazo al guardar o confirmar: la copia propia del código y, si no la hay, el mensaje del servidor. */
export function mensajeDeErrorDeCompra(e: unknown, porDefecto: string): string {
  return mensajeDeCodigoDeCompra(e) ?? (e instanceof ErrorApi ? e.message : porDefecto)
}
