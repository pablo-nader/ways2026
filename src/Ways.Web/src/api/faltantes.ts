import { api } from './cliente'

export type EstadoDeFaltantes = 'pendientes' | 'repuestos' | 'todos'

export const ETIQUETAS_DE_ESTADO_DE_FALTANTES: Record<EstadoDeFaltantes, string> = {
  pendientes: 'Pendientes',
  repuestos: 'Repuestos',
  todos: 'Todos',
}

export type Faltante = {
  id: number
  idLocal: string
  fecha: string
  idArticulo: number | null
  codigo: string | null
  descripcion: string
  observacion: string | null
  cargo: string
  repuesto: boolean
}

export type ListadoDeFaltantes = { items: Faltante[]; pendientes: number; repuestos: number }

/** Lleva `idArticulo` o `texto`, nunca los dos. */
export type SolicitudDeFaltante = {
  idLocal: string
  idArticulo?: number
  texto?: string
  observacion?: string
  fecha?: string
  idUsuario?: number
}

export const LARGO_MAXIMO_DE_TEXTO_DE_FALTANTE = 150
export const LARGO_MAXIMO_DE_OBSERVACION_DE_FALTANTE = 255

/** Endpoints del POS: solo aceptan una sesión de dispositivo. */
export const clienteDeFaltantesPos = {
  registrar: (solicitud: SolicitudDeFaltante, senal?: AbortSignal) =>
    api.post<unknown>('/pos/faltantes', solicitud, undefined, senal),
  listar: (estado: EstadoDeFaltantes) => api.get<ListadoDeFaltantes>(`/pos/faltantes?estado=${estado}`),
}

export type GrupoDeFaltantes = {
  idEmpresa: number
  idArticulo: number | null
  codigo: string | null
  descripcion: string
  pedidos: number
  ultimoPedido: string
  puntosDeVenta: string[]
  observaciones: string[]
  pendiente: boolean
}

export type FiltrosDeFaltantes = {
  desde: string
  hasta: string
  idPuntoVenta: number | null
  estado: EstadoDeFaltantes
  buscar: string
}

function aDia(fecha: Date): string {
  const dos = (n: number) => String(n).padStart(2, '0')
  return `${fecha.getFullYear()}-${dos(fecha.getMonth() + 1)}-${dos(fecha.getDate())}`
}

/** Período por defecto del back office: de siete días atrás a hoy, en la fecha local. */
export function rangoDeLosUltimosSieteDias(ahora: Date = new Date()): { desde: string; hasta: string } {
  return { desde: aDia(new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 7)), hasta: aDia(ahora) }
}

/** Una fecha vacía, un punto de venta sin elegir o una búsqueda en blanco no viajan. */
export const clienteDeFaltantes = {
  listar: ({ desde, hasta, idPuntoVenta, estado, buscar }: FiltrosDeFaltantes) => {
    const query = new URLSearchParams()
    if (desde) query.set('desde', desde)
    if (hasta) query.set('hasta', hasta)
    if (idPuntoVenta !== null) query.set('idPuntoVenta', String(idPuntoVenta))
    query.set('estado', estado)
    if (buscar) query.set('buscar', buscar)
    return api.get<{ grupos: GrupoDeFaltantes[] }>(`/faltantes?${query}`)
  },
  /** El grupo se identifica por su artículo; sin artículo, por su texto. */
  marcarRepuesto: ({ idEmpresa, idArticulo, descripcion }: GrupoDeFaltantes) =>
    api.post<{ marcados: number }>(
      '/faltantes/repuesto',
      idArticulo !== null ? { idEmpresa, idArticulo } : { idEmpresa, texto: descripcion },
    ),
}
