/** Cliente del calendario de pedidos y entregas — espejo de `Ways.Application.Compras.ContratosDeCalendarioDePedidos`. */
import { api } from './cliente'

export type OrdenDelPedido = { id: number; numero: number | null }

/** Quién y cuándo marcó el día "sin pedido"; `marcadoPor` es `null` si ese usuario ya no existe. */
export type MarcaDeSinPedido = { marcadoPor: string | null; marcadoEn: string }

/** `seCompraPersonalmente`: una compra en persona, sin entrega aparte (`fechaEntrega` es el mismo día).
 * `sinPedido`: la marca del proveedor ese día (la misma en todas sus entregas); `null` si no la hay o si alguna de sus
 * entregas del día ya tiene orden. */
export type PedidoDelCalendario = {
  idProveedor: number
  proveedor: string
  fechaEntrega: string
  orden: OrdenDelPedido | null
  seCompraPersonalmente: boolean
  sinPedido: MarcaDeSinPedido | null
}

export type SinPedidoMarcado = { idProveedor: number; idPuntoVenta: number; fecha: string; marcadoPor: string | null; marcadoEn: string; repetido: boolean }

export type EntregaDelCalendario = {
  id: number
  numero: number | null
  idProveedor: number
  proveedor: string | null
  estado: 'Pendiente' | 'Parcial'
  totalEstimado: number | null
}

export type DiaDelCalendario = {
  fecha: string
  diaSemana: number
  pedidos: PedidoDelCalendario[]
  entregas: EntregaDelCalendario[]
  aPagar: number | null
}

export type ProveedorDeCualquierDia = {
  idProveedor: number
  proveedor: string
  demoraDias: number
  seCompraPersonalmente: boolean
}

export type CalendarioDePedidosSemanal = {
  hoy: string
  desde: string
  hasta: string
  totalAPagar: number | null
  dias: DiaDelCalendario[]
  proveedoresDeCualquierDia: ProveedorDeCualquierDia[]
}

export type PedidosPorHacerHoy = { hoy: string; cantidad: number }

function query(parametros: Record<string, string | number | null>): string {
  const presentes = Object.entries(parametros).filter(([, valor]) => valor !== null)
  const texto = new URLSearchParams(presentes.map(([clave, valor]) => [clave, String(valor)])).toString()
  return texto === '' ? '' : `?${texto}`
}

export const clienteDeCalendarioDePedidos = {
  /** `fecha` omitida es la semana de hoy en la zona del punto de venta. */
  semana: (fecha: string | null, idPuntoVenta: number | null) =>
    api.get<CalendarioDePedidosSemanal>(`/ordenes-compra/calendario${query({ fecha, idPuntoVenta })}`),
  porHacerHoy: (idPuntoVenta: number | null) =>
    api.get<PedidosPorHacerHoy>(`/ordenes-compra/calendario/por-hacer-hoy${query({ idPuntoVenta })}`),
  /** La marca es del punto de venta. Idempotente: marcar un día ya marcado devuelve la marca vigente. `fecha` es el día del
   * pedido. */
  marcarSinPedido: (idProveedor: number, idPuntoVenta: number, fecha: string) =>
    api.post<SinPedidoMarcado>('/ordenes-compra/calendario/sin-pedido', { idProveedor, idPuntoVenta, fecha }),
  /** 404 si el día no estaba marcado. */
  desmarcarSinPedido: (idProveedor: number, idPuntoVenta: number, fecha: string) =>
    api.delete<void>(`/ordenes-compra/calendario/sin-pedido${query({ idProveedor, idPuntoVenta, fecha })}`),
}
