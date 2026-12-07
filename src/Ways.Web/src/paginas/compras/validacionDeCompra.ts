import {
  fechaDeHoyParaPago,
  lineaCompletaParaEnvio,
  lineaTieneDatos,
  type EncabezadoDeCompraFormulario,
  type LineaDeCompraFormulario,
} from '../../api/compras'
import { MENSAJE_DE_TOTAL_NO_POSITIVO } from './erroresDeCompra'
import { MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES } from './proveedorDeCompra'
import { valorMedioLleno } from './numeroDeComprobante'

export const MENSAJE_PERCEPCION_NEGATIVA =
  'Hay una percepción a mano con base o importe negativo: corríjala antes de guardar.'

export const MENSAJE_FECHA_FUTURA = 'La fecha del comprobante no puede ser futura.'

/** Lo que el editor sabe además del formulario: el día de hoy, el total que muestra y si al proveedor le faltan datos fiscales. */
export type ContextoDeValidacionDeCompra = {
  hoy?: string
  total?: number
  /** El tipo registra libro IVA y el proveedor no tiene razón social y CUIT: solo bloquea confirmar. */
  faltanDatosFiscales?: boolean
  /** La fecha con la que se cargó la compra existente: si el operador no la cambió, una fecha futura previa no bloquea guardar. */
  fechaCargada?: string
}

export const MENSAJE_NUMERO_INCOMPLETO =
  'El número del comprobante está incompleto: complete el punto de venta y el número, o deje ambos vacíos.'

/** Filas con algún dato al que todavía le falta algo: no se descartan en silencio, bloquean guardar. */
export function lineasIncompletas(lineas: LineaDeCompraFormulario[]): LineaDeCompraFormulario[] {
  return lineas.filter((l) => lineaTieneDatos(l) && !lineaCompletaParaEnvio(l))
}

function unirConY(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`
}

/**
 * Lo que impide guardar, dicho antes de llamar a la API (`null` = se puede). Guardar un borrador
 * pide líneas sin huecos y un número de comprobante entero o vacío; guardar y confirmar pide además
 * lo que exige la confirmación del servidor: número, fecha y al menos una línea completa. Con líneas completas el total
 * tiene que ser mayor a 0 (para devolver mercadería se carga una nota de crédito), y la fecha del comprobante no puede
 * ser futura (salvo que sea la que ya traía la compra cargada).
 */
export function mensajeDeLoQueImpideGuardar(
  encabezado: Pick<EncabezadoDeCompraFormulario, 'numeroExterno' | 'fechaComprobante'> & Partial<Pick<EncabezadoDeCompraFormulario, 'percepciones'>>,
  lineas: LineaDeCompraFormulario[],
  confirmar: boolean,
  contexto: ContextoDeValidacionDeCompra = {},
): string | null {
  const frases: string[] = []
  const hoy = contexto.hoy ?? fechaDeHoyParaPago()

  if (valorMedioLleno(encabezado.numeroExterno)) {
    frases.push(MENSAJE_NUMERO_INCOMPLETO)
  } else if (confirmar) {
    const falta: string[] = []
    if (encabezado.numeroExterno.trim() === '') falta.push('el número del comprobante')
    if (encabezado.fechaComprobante.trim() === '') falta.push('la fecha del comprobante')
    if (!lineas.some(lineaCompletaParaEnvio)) falta.push('al menos una línea completa')
    if (falta.length > 0) frases.push(`Para guardar y confirmar falta: ${unirConY(falta)}.`)
  }

  if (encabezado.fechaComprobante > hoy && encabezado.fechaComprobante !== contexto.fechaCargada) frases.push(MENSAJE_FECHA_FUTURA)
  if (confirmar && contexto.faltanDatosFiscales) frases.push(MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES)
  if (contexto.total !== undefined && contexto.total <= 0 && lineas.some(lineaCompletaParaEnvio)) {
    frases.push(MENSAJE_DE_TOTAL_NO_POSITIVO)
  }

  if (encabezado.percepciones?.some((p) => !p.automatica && ((p.baseImponible ?? 0) < 0 || (p.importe ?? 0) < 0))) {
    frases.push(MENSAJE_PERCEPCION_NEGATIVA)
  }

  const incompletas = lineasIncompletas(lineas).length
  if (incompletas > 0) {
    frases.push(
      incompletas === 1
        ? 'Hay 1 línea incompleta: complétela o quítela antes de guardar.'
        : `Hay ${incompletas} líneas incompletas: complételas o quítelas antes de guardar.`,
    )
  }

  return frases.length === 0 ? null : frases.join(' ')
}

/** Las percepciones que viajarían al guardar, sin lo que la pantalla deriva sola: una fila automática sin importe o en cero
 * no es una percepción de la factura, y que sea automática o a mano no cambia lo guardado. Con las filas ya resueltas. */
function percepcionesParaLaHuella(percepciones: EncabezadoDeCompraFormulario['percepciones']) {
  return percepciones
    .filter((p) => p.importe !== null && !(p.automatica && p.importe === 0))
    .map((p) => ({ tipo: p.tipo, baseImponible: p.baseImponible, alicuota: p.alicuota, importe: p.importe }))
    .sort((a, b) => a.tipo.localeCompare(b.tipo))
}

/** Huella de lo que el operador puede haber cambiado: el encabezado y las filas con datos, sin las
 * claves de React ni los datos que la pantalla completa sola (unidad de venta del artículo). Las percepciones se comparan
 * resueltas (con su base e importe): el encabezado del estado las guarda sin derivar. */
export function huellaDeFormulario(encabezado: EncabezadoDeCompraFormulario, lineas: LineaDeCompraFormulario[]): string {
  return JSON.stringify({
    encabezado: { ...encabezado, percepciones: percepcionesParaLaHuella(encabezado.percepciones) },
    lineas: lineas.filter(lineaTieneDatos).map((l) => [
      l.idArticulo,
      l.descripcion,
      l.codigoProveedor,
      l.unidadDeMedida,
      l.cantidad,
      l.importe,
      l.descuentoPorcentaje,
      l.idAlicuotaIva,
      l.impuestoInterno,
      l.codigoLote,
      l.fechaVencimiento,
    ]),
  })
}

/**
 * Si hay algo sin guardar. Una compra existente se compara contra la huella de lo último guardado.
 * Una nueva no tiene baseline: cuenta lo que el operador cargó (líneas, número, fecha,
 * observaciones, proveedor o tipo), no lo que la pantalla preselecciona sola (punto de venta único,
 * percepciones sugeridas).
 */
export function hayCambiosSinGuardar(params: {
  esNuevo: boolean
  encabezado: EncabezadoDeCompraFormulario
  lineas: LineaDeCompraFormulario[]
  huellaGuardada: string | null
  /** Fecha con la que arranca un comprobante nuevo: no cuenta como algo cargado por el operador. */
  fechaPorDefecto?: string
}): boolean {
  const { esNuevo, encabezado, lineas, huellaGuardada, fechaPorDefecto = '' } = params
  if (!esNuevo) return huellaGuardada !== null && huellaDeFormulario(encabezado, lineas) !== huellaGuardada

  return (
    lineas.some(lineaTieneDatos) ||
    encabezado.numeroExterno.trim() !== '' ||
    encabezado.fechaComprobante !== fechaPorDefecto ||
    encabezado.observaciones.trim() !== '' ||
    encabezado.idProveedor !== '' ||
    encabezado.idTipoComprobante !== ''
  )
}
