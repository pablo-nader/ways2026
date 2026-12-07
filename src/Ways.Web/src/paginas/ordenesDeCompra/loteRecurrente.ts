import { ErrorApi } from '../../api/cliente'
import type { LineaDeCompraFormulario } from '../../api/lineaDeCompra'
import { aLineaDeOrdenSolicitada, lineaDeOrdenCompleta, lineasDeOrdenIncompletas } from '../../api/ordenesDeCompra'
import type { SolicitudDeLoteRecurrente } from '../../api/tipos'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'
import { sumarDias } from '../semanaDeCargaDeHoras'
import { textoDeLineasIncompletas } from './validacionDeOrden'

/** Tope de órdenes de un lote: el mismo que `PlanificadorDeOrdenRecurrente.TopeDeOrdenes` en el servidor. */
export const TOPE_DE_ORDENES_POR_LOTE = 120

/** Días de la semana en número ISO (1 = lunes … 7 = domingo), con la letra del chip y el nombre corto. */
export const DIAS_DE_LA_SEMANA = [
  { iso: 1, letra: 'L', largo: 'Lunes', corto: 'lun' },
  { iso: 2, letra: 'M', largo: 'Martes', corto: 'mar' },
  { iso: 3, letra: 'X', largo: 'Miércoles', corto: 'mié' },
  { iso: 4, letra: 'J', largo: 'Jueves', corto: 'jue' },
  { iso: 5, letra: 'V', largo: 'Viernes', corto: 'vie' },
  { iso: 6, letra: 'S', largo: 'Sábado', corto: 'sáb' },
  { iso: 7, letra: 'D', largo: 'Domingo', corto: 'dom' },
] as const

export const TODOS_LOS_DIAS: readonly number[] = DIAS_DE_LA_SEMANA.map((d) => d.iso)

const MS_POR_DIA = 86_400_000

function milisegundosDeFecha(fechaIso: string): number {
  const [anio, mes, dia] = fechaIso.split('-').map(Number)
  return Date.UTC(anio, mes - 1, dia)
}

/** Día de la semana ISO de una fecha `YYYY-MM-DD`: 1 = lunes … 7 = domingo. */
export function diaIsoDeFecha(fechaIso: string): number {
  const dia = new Date(milisegundosDeFecha(fechaIso)).getUTCDay()
  return dia === 0 ? 7 : dia
}

export type PlanDeLote = {
  /** Las fechas del lote en orden cronológico, extremos incluidos. Al pasar el tope se corta en `TOPE + 1`. */
  fechas: string[]
  cantidad: number
  primera: string | null
  ultima: string | null
  excedeElTope: boolean
}

const PLAN_VACIO: PlanDeLote = { fechas: [], cantidad: 0, primera: null, ultima: null, excedeElTope: false }

function fechaValida(fechaIso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(fechaIso) && !Number.isNaN(milisegundosDeFecha(fechaIso))
}

/** Qué órdenes crearía un lote: una por cada fecha de `desde` a `hasta` (extremos incluidos) cuyo día de la semana fue elegido,
 * igual que `PlanificadorDeOrdenRecurrente.FechasDelLote`. Corta al pasar el tope: un rango enorme no se recorre entero. */
export function planDeLote(desde: string, hasta: string, dias: readonly number[]): PlanDeLote {
  if (!fechaValida(desde) || !fechaValida(hasta) || dias.length === 0) return PLAN_VACIO
  const elegidos = new Set(dias)
  const fin = milisegundosDeFecha(hasta)
  const fechas: string[] = []

  for (let ms = milisegundosDeFecha(desde); ms <= fin && fechas.length <= TOPE_DE_ORDENES_POR_LOTE; ms += MS_POR_DIA) {
    const fecha = new Date(ms).toISOString().slice(0, 10)
    if (elegidos.has(diaIsoDeFecha(fecha))) fechas.push(fecha)
  }

  return {
    fechas,
    cantidad: fechas.length,
    primera: fechas[0] ?? null,
    ultima: fechas[fechas.length - 1] ?? null,
    excedeElTope: fechas.length > TOPE_DE_ORDENES_POR_LOTE,
  }
}

/** Los días elegidos con su nombre corto y en orden de semana: `lun, mié, vie`. */
export function textoDeDiasDeLote(dias: readonly number[]): string {
  return DIAS_DE_LA_SEMANA.filter((d) => dias.includes(d.iso))
    .map((d) => d.corto)
    .join(', ')
}

type ResumenParaTexto = { nombreProveedor: string | null; dias: readonly number[]; hasta: string }

/** Tooltip del ícono de recurrencia de la grilla. El proveedor se omite cuando el rol no lo ve. */
export function textoDeRecurrencia({ nombreProveedor, dias, hasta }: ResumenParaTexto): string {
  const quien = nombreProveedor ? `${nombreProveedor}, ` : ''
  return `Recurrente · ${quien}${textoDeDiasDeLote(dias)} hasta ${fechaDeCalendarioATexto(hasta)}`
}

export type EntradaDeLote = {
  idProveedor: number | ''
  idPuntoVenta: number | ''
  desde: string
  hasta: string
  dias: readonly number[]
  observaciones: string
}

function diasUnicosOrdenados(dias: readonly number[]): number[] {
  return [...new Set(dias)].sort((a, b) => a - b)
}

/** GUID v4 para la clave de idempotencia. `crypto.randomUUID` en todo navegador moderno; el respaldo conserva el formato porque el
 * servidor exige un GUID. */
export function nuevaClaveDeIdempotencia(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = Math.floor(Math.random() * 16)
    return (c === 'x' ? n : (n & 0x3) | 0x8).toString(16)
  })
}

export type IntentoDeLote = { huella: string; clave: string }

/** La clave del próximo envío: la del intento anterior si la solicitud es la misma (un reintento tras un corte de red o un 5xx no
 * duplica el lote) y una nueva cuando cambió cualquier dato (una corrección no choca con `clave_de_idempotencia_reutilizada`).
 * `huella` es la solicitud sin su clave, serializada. */
export function intentoDeLote(previo: IntentoDeLote | null, huella: string, generar: () => string = nuevaClaveDeIdempotencia): IntentoDeLote {
  return previo !== null && previo.huella === huella ? previo : { huella, clave: generar() }
}

/** Formulario del modal → cuerpo de `POST /api/ordenes-compra/recurrentes`. Solo viajan las líneas completas, sin costo cargado. */
export function aSolicitudDeLoteRecurrente(
  entrada: EntradaDeLote,
  lineas: LineaDeCompraFormulario[],
  claveDeIdempotencia: string,
  porcentajePorAlicuota: Record<number, number>,
): SolicitudDeLoteRecurrente {
  return {
    claveDeIdempotencia,
    idProveedor: entrada.idProveedor === '' ? 0 : entrada.idProveedor,
    idPuntoVenta: entrada.idPuntoVenta === '' ? 0 : entrada.idPuntoVenta,
    desde: entrada.desde,
    hasta: entrada.hasta,
    dias: diasUnicosOrdenados(entrada.dias),
    observaciones: entrada.observaciones.trim() === '' ? null : entrada.observaciones.trim(),
    items: lineas.filter(lineaDeOrdenCompleta).map((l) => aLineaDeOrdenSolicitada(l, false, porcentajePorAlicuota)),
  }
}

export const MENSAJE_DE_TOPE = `Un lote no puede crear más de ${TOPE_DE_ORDENES_POR_LOTE} órdenes.`

/** Primera fecha que el cliente acepta como `desde`: el día anterior al de hoy del navegador. El servidor valida contra el día del
 * punto de venta, una zona que el cliente no conoce; por eso solo se bloquea lo que es pasado en cualquier zona horaria. */
export function pisoDeFechaDeLote(hoy: string): string {
  return sumarDias(hoy, -1)
}

/** Lo primero que impide crear el lote, o `null` si se puede. */
export function mensajeDeLoQueImpideCrearLote(
  entrada: Omit<EntradaDeLote, 'observaciones'> & { lineas: LineaDeCompraFormulario[]; hoy: string },
): string | null {
  if (entrada.idProveedor === '') return 'Elegí un proveedor.'
  if (entrada.idPuntoVenta === '') return 'Elegí un punto de venta.'
  if (entrada.desde === '') return 'Elegí desde cuándo.'
  if (entrada.hasta === '') return 'Elegí hasta cuándo.'
  if (entrada.desde < pisoDeFechaDeLote(entrada.hoy)) return 'La fecha desde no puede ser anterior a hoy.'
  if (entrada.hasta < entrada.desde) return 'La fecha hasta no puede ser anterior a la fecha desde.'
  if (entrada.dias.length === 0) return 'Elegí al menos un día.'
  const plan = planDeLote(entrada.desde, entrada.hasta, entrada.dias)
  if (plan.excedeElTope) return MENSAJE_DE_TOPE
  if (plan.cantidad === 0) return 'Ninguna fecha del rango cae en los días elegidos.'
  const incompletas = lineasDeOrdenIncompletas(entrada.lineas).length
  if (incompletas > 0) return textoDeLineasIncompletas(incompletas)
  if (!entrada.lineas.some(lineaDeOrdenCompleta)) return 'La orden necesita al menos una línea.'
  return null
}

/** Rechazos que dicen que la clave en uso no sirve: el próximo intento tiene que llevar una nueva. */
export function esRechazoDeLaClaveDeLote(error: unknown): boolean {
  return (
    error instanceof ErrorApi &&
    (error.codigo === 'clave_de_idempotencia_reutilizada' ||
      error.codigo === 'clave_de_idempotencia_requerida' ||
      error.codigo === 'clave_de_idempotencia_invalida')
  )
}

/** Mensaje de un rechazo de la creación del lote. Los códigos son los de `ServicioDeOrdenesDeCompra.Recurrentes`. */
export function textoDeErrorDeLote(error: unknown): string {
  if (!(error instanceof ErrorApi)) return 'No se pudieron crear las órdenes.'
  switch (error.codigo) {
    case 'lote_sin_dias':
      return 'Elegí al menos un día.'
    case 'lote_dias_invalidos':
      return 'Los días tienen que ir de lunes a domingo.'
    case 'lote_rango_invalido':
      return 'La fecha desde no puede ser posterior a la fecha hasta.'
    case 'lote_sin_ordenes':
      return 'Ninguna fecha del rango cae en los días elegidos.'
    case 'lote_demasiado_grande':
      return MENSAJE_DE_TOPE
    case 'lote_desde_en_el_pasado':
      return 'La fecha desde no puede ser anterior a hoy.'
    case 'orden_compra_sin_items':
      return 'La orden necesita al menos una línea.'
    case 'concepto_sin_alicuota_iva':
      return 'Una línea por concepto necesita su alícuota de IVA.'
    case 'clave_de_idempotencia_reutilizada':
      return 'Ese pedido ya se envió con otros datos. Volvé a crear las órdenes.'
    case 'clave_de_idempotencia_requerida':
    case 'clave_de_idempotencia_invalida':
      return 'No se pudo identificar el pedido. Volvé a crear las órdenes.'
    default:
      return error.message
  }
}
