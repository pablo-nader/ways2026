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
