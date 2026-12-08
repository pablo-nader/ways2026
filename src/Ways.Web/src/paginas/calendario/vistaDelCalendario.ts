import type {
  DiaDelCalendario,
  EntregaDelCalendario,
  MarcaDeSinPedido,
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

export type EstadoDePedido = 'hecho' | 'sinPedido' | 'vencido' | 'porHacer'

/** La orden gana sobre la marca: el backend ya manda `sinPedido` en `null` si alguna entrega del día tiene orden. */
export function estadoDePedido(pedido: Pick<PedidoDelCalendario, 'orden' | 'sinPedido'>, fecha: string, hoy: string): EstadoDePedido {
  if (pedido.orden !== null) return 'hecho'
  if (pedido.sinPedido !== null) return 'sinPedido'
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
  /** Solo los proveedores de días fijos se marcan "sin pedido": los de cualquier día no figuran como pendientes. */
  fijo: boolean
  sinPedido: MarcaDeSinPedido | null
}

/** "Marcado por Ana, 7/12 10:32": quién y cuándo (hora local del navegador). Sin usuario: "Marcado, 7/12 10:32". */
export function textoDeLaMarca(marca: MarcaDeSinPedido): string {
  const momento = new Date(marca.marcadoEn)
  const hora = `${String(momento.getHours()).padStart(2, '0')}:${String(momento.getMinutes()).padStart(2, '0')}`
  const cuando = `${momento.getDate()}/${momento.getMonth() + 1} ${hora}`
  return marca.marcadoPor ? `Marcado por ${marca.marcadoPor}, ${cuando}` : `Marcado, ${cuando}`
}

export type EstadoDeProveedorDelDia = 'hecho' | 'sinPedido' | 'porHacer'

export type GrupoDeProveedor = {
  idProveedor: number
  proveedor: string
  sugeridos: SugeridoDelDia[]
  /** `hecho`: alguna de sus entregas del día tiene orden (la orden gana). */
  estado: EstadoDeProveedorDelDia
  sinPedido: MarcaDeSinPedido | null
  /** Solo un proveedor de días fijos se marca o desmarca. */
  marcable: boolean
}

/** Agrupa los pedidos del panel por proveedor, en el orden en que aparecen: la marca "sin pedido" es del proveedor y cubre
 * todas sus entregas del día. Un proveedor de cualquier día es su propio grupo y no se marca. */
export function agruparPorProveedor(sugeridos: SugeridoDelDia[]): GrupoDeProveedor[] {
  const grupos = new Map<string, SugeridoDelDia[]>()
  for (const sugerido of sugeridos) {
    const clave = sugerido.fijo ? `fijo-${sugerido.idProveedor}` : sugerido.clave
    grupos.set(clave, [...(grupos.get(clave) ?? []), sugerido])
  }
  return [...grupos.values()].map((delProveedor) => {
    const sinPedido = delProveedor.find((s) => s.sinPedido !== null)?.sinPedido ?? null
    const hecho = delProveedor.some((s) => s.orden !== null)
    return {
      idProveedor: delProveedor[0].idProveedor,
      proveedor: delProveedor[0].proveedor,
      sugeridos: delProveedor,
      estado: hecho ? 'hecho' : sinPedido !== null ? 'sinPedido' : 'porHacer',
      sinPedido: hecho ? null : sinPedido,
      marcable: delProveedor[0].fijo,
    }
  })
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
    fijo: true,
    sinPedido: pedido.sinPedido,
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
      fijo: false,
      sinPedido: null,
    }
  })
  return [...fijos, ...libres]
}
