/** Cliente de "Pedidos" del POS — espejo de `Ways.Application.Compras.ContratosDePedidosDelDiaDePos`. */
import { api } from './cliente'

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
  fechaEsperada: string | null
  total: number | null
  lineas: LineaDeOrdenDelDia[]
}

export type PedidoDelDia = {
  idProveedor: number
  proveedor: string
  fechaEntrega: string
  seCompraPersonalmente: boolean
  orden: OrdenDelDia | null
}

export type PedidosDelDia = { hoy: string; fecha: string; proveedores: PedidoDelDia[] }

/** Solo acepta una sesión de dispositivo. */
export const clienteDePedidosDelDia = {
  /** `fecha` (`YYYY-MM-DD`) omitida es hoy en la zona del punto de venta. */
  obtener: (fecha: string | null) =>
    api.get<PedidosDelDia>(fecha === null ? '/pos/pedidos-del-dia' : `/pos/pedidos-del-dia?fecha=${encodeURIComponent(fecha)}`),
}
