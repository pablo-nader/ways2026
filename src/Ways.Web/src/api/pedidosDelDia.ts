/** Cliente de "Pedidos" del POS — espejo de `Ways.Application.Compras.ContratosDePedidosDelDiaDePos`. */
import { api } from './cliente'
import type { LineaDePagoSolicitud } from './tipos'

export type EstadoDeOrdenDePedido = 'Pendiente' | 'Parcial' | 'Recibida' | 'Anulada'

/** `bultos` y `unidadesPorBulto` son `null` en una línea por unidades sueltas; `costoFinal` y `subtotal`, en una sin cotizar. */
export type LineaDeOrdenDelDia = {
  descripcion: string
  codigo: string | null
  bultos: number | null
  unidadesPorBulto: number | null
  unidades: number
  costoFinal: number | null
  subtotal: number | null
}

export type OrdenDelDia = {
  id: number
  numero: number | null
  estado: EstadoDeOrdenDePedido
  /** Marcada recibida a mano por el cajero: `estado` es `Recibida` mientras esté la marca. */
  recibidaManual: boolean
  fechaEsperada: string | null
  total: number | null
  lineas: LineaDeOrdenDelDia[]
  /** Lo que sumaron los pagos vivos de la orden (puede diferir de `total`); `null` si no tiene ninguno. */
  pagado: number | null
}

export type PedidoDelDia = {
  idProveedor: number
  proveedor: string
  fechaEntrega: string
  seCompraPersonalmente: boolean
  /** Marcado "sin pedido" ese día en el punto de venta; con orden es siempre `false` (la orden gana, como en el calendario). */
  sinPedido: boolean
  orden: OrdenDelDia | null
}

export type PedidosDelDia = { hoy: string; fecha: string; proveedores: PedidoDelDia[] }

/** Solo acepta una sesión de dispositivo. */
export const clienteDePedidosDelDia = {
  /** `fecha` (`YYYY-MM-DD`) omitida es hoy en la zona del punto de venta. */
  obtener: (fecha: string | null) =>
    api.get<PedidosDelDia>(fecha === null ? '/pos/pedidos-del-dia' : `/pos/pedidos-del-dia?fecha=${encodeURIComponent(fecha)}`),

  /** Marca la orden recibida sin cotejar cantidades. 409 `orden_anulada` / `orden_ya_recibida`; ya marcada responde 200. */
  marcarRecibida: (idOrden: number) => api.post<OrdenDelDia>(`/pos/pedidos-del-dia/ordenes/${idOrden}/recibida`),

  /** Saca la marca manual y deja el estado que dicen las compras. 409 `orden_no_marcada` si no había marca. */
  desmarcarRecibida: (idOrden: number) => api.delete<OrdenDelDia>(`/pos/pedidos-del-dia/ordenes/${idOrden}/recibida`),

  /** Paga la orden del cajón del turno abierto; el importe es la suma de las líneas. `claveDeIdempotencia` es un GUID por pago
   * (no por envío): repetida con el mismo cuerpo responde la orden sin crear otro pago. 409 `orden_ya_pagada`, `orden_anulada`,
   * `turno_no_abierto` o `clave_de_idempotencia_reutilizada`. */
  pagar: (idOrden: number, claveDeIdempotencia: string, lineas: readonly LineaDePagoSolicitud[]) =>
    api.post<OrdenDelDia>(`/pos/pedidos-del-dia/ordenes/${idOrden}/pago`, { claveDeIdempotencia, lineas }),
}

/** La clave del pago que todavía no se sabe cómo terminó, por orden, con la huella de las líneas que la usaron: el mismo pago
 * reintentado conserva la clave; con otras líneas nace una nueva (si el intento anterior sí se había guardado, la orden ya pagada
 * lo frena). Se suelta cuando el servidor responde que creó el pago o que la clave ya estaba usada. */
export const clavesPendientes = new Map<number, { clave: string; huella: string }>()

export function reiniciarClavesDePagoDePedido(): void {
  clavesPendientes.clear()
}
