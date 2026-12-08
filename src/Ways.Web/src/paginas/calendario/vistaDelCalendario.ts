import type {
  DiaDelCalendario,
  EntregaDelCalendario,
  OrdenDelPedido,
  PedidoDelCalendario,
  ProveedorDeCualquierDia,
} from '../../api/calendarioDePedidos'
import { formatearImporte } from '../../formato/importes'

const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

// Las fechas `YYYY-MM-DD` son días de calendario: se operan en UTC para que la zona del navegador no las corra.
function comoUtc(fecha: string): Date {
  const [anio, mes, dia] = fecha.split('-').map(Number)
  return new Date(Date.UTC(anio, mes - 1, dia))
}

export function sumarDias(fecha: string, dias: number): string {
  const resultado = comoUtc(fecha)
  resultado.setUTCDate(resultado.getUTCDate() + dias)
  return resultado.toISOString().slice(0, 10)
}

/** 0 es lunes y 6 domingo. */
export function diaDeLaSemana(fecha: string): number {
  return (comoUtc(fecha).getUTCDay() + 6) % 7
}

export function numeroDeDia(fecha: string): number {
  return comoUtc(fecha).getUTCDate()
}

export function nombreLargoDeDia(fecha: string): string {
  return DIAS[diaDeLaSemana(fecha)]
}

export function nombreCortoDeDia(fecha: string): string {
  const corto = nombreLargoDeDia(fecha).slice(0, 3)
  return corto.charAt(0).toUpperCase() + corto.slice(1)
}

function diaYMes(fecha: string): string {
  return `${numeroDeDia(fecha)} ${MESES[comoUtc(fecha).getUTCMonth()]}`
}

export function textoDeRango(desde: string, hasta: string): string {
  return `${diaYMes(desde)} – ${diaYMes(hasta)}`
}

export function textoDeEntrega(fecha: string): string {
  return `entrega ${nombreLargoDeDia(fecha).slice(0, 3)} ${numeroDeDia(fecha)}`
}

/** Lo que el chip dice de la fecha: una compra personal no tiene entrega aparte. */
export function textoDelPedido(pedido: Pick<PedidoDelCalendario, 'fechaEntrega' | 'seCompraPersonalmente'>): string {
  return pedido.seCompraPersonalmente ? 'compra' : textoDeEntrega(pedido.fechaEntrega)
}

export function etiquetaDeOrdenDelCalendario(orden: OrdenDelPedido): string {
  return orden.numero === null ? `OC #${orden.id}` : `OC-${String(orden.numero).padStart(4, '0')}`
}

const MESES_LARGOS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]

/** "Lunes 7 de diciembre". */
export function fechaLarga(fecha: string): string {
  const dia = nombreLargoDeDia(fecha)
  return `${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${numeroDeDia(fecha)} de ${MESES_LARGOS[comoUtc(fecha).getUTCMonth()]}`
}

export function textoDeArticulos(cantidad: number): string {
  return cantidad === 1 ? '1 artículo' : `${cantidad} artículos`
}

/** "OC-0142 · Entrega mar 8": una compra personal no tiene entrega aparte. */
export function textoDeOrdenDelPedido(
  pedido: Pick<PedidoDelCalendario, 'fechaEntrega' | 'seCompraPersonalmente'>,
  orden: OrdenDelPedido,
): string {
  const entrega = textoDelPedido(pedido)
  return `${etiquetaDeOrdenDelCalendario(orden)} · ${entrega.charAt(0).toUpperCase()}${entrega.slice(1)}`
}

export function importeDelCalendario(valor: number): string {
  return valor === 0 ? '—' : formatearImporte(valor, { simbolo: true, decimales: 0 })
}

export type EstadoDePedido = 'hecho' | 'vencido' | 'porHacer'

export function estadoDePedido(pedido: Pick<PedidoDelCalendario, 'orden'>, fecha: string, hoy: string): EstadoDePedido {
  if (pedido.orden !== null) return 'hecho'
  return fecha < hoy ? 'vencido' : 'porHacer'
}

export type EstadoDeEntrega = 'atrasada' | 'parcial' | 'pendiente'

export function estadoDeEntrega(entrega: Pick<EntregaDelCalendario, 'estado'>, fecha: string, hoy: string): EstadoDeEntrega {
  if (entrega.estado === 'Parcial') return 'parcial'
  return fecha < hoy ? 'atrasada' : 'pendiente'
}

export function textoDeLaEntrega(
  entrega: Pick<EntregaDelCalendario, 'id' | 'numero' | 'estado' | 'totalEstimado'>,
  fecha: string,
  hoy: string,
): string {
  const estado = estadoDeEntrega(entrega, fecha, hoy)
  return [
    etiquetaDeOrdenDelCalendario(entrega),
    entrega.totalEstimado === null ? null : importeDelCalendario(entrega.totalEstimado),
    estado === 'pendiente' ? null : estado,
  ]
    .filter((parte) => parte !== null)
    .join(' · ')
}

export type SugeridoDelDia = {
  clave: string
  idProveedor: number
  proveedor: string
  fechaEntrega: string
  detalle: string
  orden: OrdenDelPedido | null
  seCompraPersonalmente: boolean
}

/** Los pedidos del panel: los de días fijos del día y, después, los proveedores a los que se les pide cualquier día. */
export function sugeridosDelDia(
  dia: Pick<DiaDelCalendario, 'fecha' | 'pedidos'>,
  deCualquierDia: ProveedorDeCualquierDia[],
): SugeridoDelDia[] {
  const fechaLarga = (fecha: string) => `${nombreLargoDeDia(fecha)} ${numeroDeDia(fecha)}`
  const fijos = dia.pedidos.map((pedido) => ({
    clave: `fijo-${pedido.idProveedor}-${pedido.fechaEntrega}`,
    idProveedor: pedido.idProveedor,
    proveedor: pedido.proveedor,
    fechaEntrega: pedido.fechaEntrega,
    detalle: pedido.seCompraPersonalmente ? 'Compra' : `Entrega ${fechaLarga(pedido.fechaEntrega)}`,
    orden: pedido.orden,
    seCompraPersonalmente: pedido.seCompraPersonalmente,
  }))
  const libres = deCualquierDia.map((proveedor) => {
    const fechaEntrega = sumarDias(dia.fecha, proveedor.demoraDias)
    return {
      clave: `libre-${proveedor.idProveedor}`,
      idProveedor: proveedor.idProveedor,
      proveedor: proveedor.proveedor,
      fechaEntrega,
      detalle: proveedor.seCompraPersonalmente ? 'Cualquier día · compra' : `Cualquier día · entrega ${fechaLarga(fechaEntrega)}`,
      orden: null,
      seCompraPersonalmente: proveedor.seCompraPersonalmente,
    }
  })
  return [...fijos, ...libres]
}
