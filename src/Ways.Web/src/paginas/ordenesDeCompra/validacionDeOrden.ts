import {
  fechaEsperadaVencida,
  lineaDeOrdenCompleta,
  lineasDeOrdenIncompletas,
  type EncabezadoDeOrdenFormulario,
} from '../../api/ordenesDeCompra'
import type { LineaDeCompraFormulario } from '../../api/lineaDeCompra'

type Entrada = {
  encabezado: EncabezadoDeOrdenFormulario
  lineas: LineaDeCompraFormulario[]
  hoy: string
  /** La fecha esperada con la que se abrió la orden: una ya vencida se conserva si no se toca. `''` en una orden nueva. */
  fechaOriginal: string
}

export function textoDeLineasIncompletas(cantidad: number): string {
  return cantidad === 1
    ? '1 línea incompleta — complétela o quítela para poder guardar.'
    : `${cantidad} líneas incompletas — complételas o quítelas para poder guardar.`
}

/** Lo primero que impide guardar la orden, o `null` si se puede. */
export function mensajeDeLoQueImpideGuardarOrden({ encabezado, lineas, hoy, fechaOriginal }: Entrada): string | null {
  if (encabezado.idProveedor === '') return 'Elegí un proveedor.'
  if (encabezado.idPuntoVenta === '') return 'Elegí un punto de venta.'
  if (encabezado.fechaEsperada !== fechaOriginal && fechaEsperadaVencida(encabezado.fechaEsperada, hoy)) {
    return 'La fecha esperada no puede ser anterior a hoy.'
  }
  const incompletas = lineasDeOrdenIncompletas(lineas).length
  if (incompletas > 0) return textoDeLineasIncompletas(incompletas)
  if (!lineas.some(lineaDeOrdenCompleta)) return 'La orden necesita al menos una línea.'
  return null
}
