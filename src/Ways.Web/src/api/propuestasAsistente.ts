import { api } from './cliente'
import { agregarOrdenAlQuery, type OrdenDeServidor } from './reportes'

export type EstadoDePropuesta = 'pendiente' | 'confirmada' | 'descartada' | 'vencida'

export const ETIQUETAS_DE_ESTADO_DE_PROPUESTA: Record<EstadoDePropuesta, string> = {
  pendiente: 'Pendiente',
  confirmada: 'Confirmada',
  descartada: 'Descartada',
  vencida: 'Vencida',
}

/** Los tipos que el asistente sabe proponer hoy; un tipo desconocido se muestra con su código. */
export const ETIQUETAS_DE_TIPO_DE_PROPUESTA: Record<string, string> = {
  ajuste_de_stock: 'Ajuste de stock',
}

export function etiquetaDeTipoDePropuesta(tipo: string): string {
  return ETIQUETAS_DE_TIPO_DE_PROPUESTA[tipo] ?? tipo
}

/** Espejo de `PropuestaDeAsistente` (`Ways.Application.Asistente`). */
export type PropuestaDeAsistente = {
  id: number
  tipo: string
  resumen: string
  estado: EstadoDePropuesta
  idUsuarioAutor: number
  nombreAutor: string | null
  creadaEl: string
  venceEl: string
  idUsuarioResolvio: number | null
  resueltaEl: string | null
  idEntidadResultante: number | null
  payload: unknown
}

/** Claves de `orden` de `GET /api/propuestas-asistente`; `autor` no está: el servidor no lo ordena. */
export const COLUMNAS_ORDENABLES_DE_PROPUESTAS = ['creada', 'tipo', 'resumen', 'estado', 'vence'] as const

export type ColumnaOrdenableDePropuestas = (typeof COLUMNAS_ORDENABLES_DE_PROPUESTAS)[number]
export type OrdenDePropuestas = OrdenDeServidor<ColumnaOrdenableDePropuestas>

export function esColumnaOrdenableDePropuestas(columna: string): columna is ColumnaOrdenableDePropuestas {
  return (COLUMNAS_ORDENABLES_DE_PROPUESTAS as readonly string[]).includes(columna)
}

export type FiltrosDePropuestas = {
  estado: EstadoDePropuesta | ''
  tipo: string
  resumen: string
  pagina: number
  tamanio: number
}

/** Por defecto la bandeja muestra lo que espera una decisión. */
export function filtrosDePropuestasVacios(): FiltrosDePropuestas {
  return { estado: 'pendiente', tipo: '', resumen: '', pagina: 1, tamanio: 25 }
}

type PaginaDelServidor = { items: PropuestaDeAsistente[]; total: number; pagina: number; limite: number }

export type PaginaDePropuestas = { items: PropuestaDeAsistente[]; total: number; pagina: number; tamanio: number }

/** Query de la grilla: el tamaño de página viaja como `limite`; `orden` y `direccion` solo con orden. */
export function construirQueryDePropuestas(filtros: FiltrosDePropuestas, orden: OrdenDePropuestas = null): string {
  const parametros = new URLSearchParams()
  if (filtros.estado) parametros.set('estado', filtros.estado)
  if (filtros.tipo) parametros.set('tipo', filtros.tipo)
  if (filtros.resumen.trim()) parametros.set('resumen', filtros.resumen.trim())
  agregarOrdenAlQuery(parametros, orden)
  parametros.set('pagina', String(filtros.pagina))
  parametros.set('limite', String(filtros.tamanio))
  return `?${parametros.toString()}`
}

export const clienteDePropuestasAsistente = {
  listar: async (filtros: FiltrosDePropuestas, orden: OrdenDePropuestas = null): Promise<PaginaDePropuestas> => {
    const { items, total, pagina, limite } = await api.get<PaginaDelServidor>(
      `/propuestas-asistente${construirQueryDePropuestas(filtros, orden)}`,
    )
    return { items, total, pagina, tamanio: limite }
  },
  obtener: (id: number) => api.get<PropuestaDeAsistente>(`/propuestas-asistente/${id}`),
  /** Ejecuta la operación con la sesión de quien confirma. 409 si ya se resolvió o venció. */
  confirmar: (id: number) => api.post<PropuestaDeAsistente>(`/propuestas-asistente/${id}/confirmacion`),
  descartar: (id: number) => api.post<PropuestaDeAsistente>(`/propuestas-asistente/${id}/descarte`),
}

/** `ajusteDeStock` / `id_punto_venta` → "Ajuste de stock" / "Id punto venta". */
export function etiquetaDeCampoDelPayload(clave: string): string {
  const palabras = clave
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()

  return palabras.charAt(0).toUpperCase() + palabras.slice(1)
}

export function valorDelPayload(valor: unknown): string {
  if (valor === null || valor === undefined) return '—'
  if (typeof valor === 'boolean') return valor ? 'Sí' : 'No'
  if (typeof valor === 'object') return JSON.stringify(valor)

  return String(valor)
}

/** El payload es lo que se ejecuta al confirmar: se muestra como pares etiqueta/valor. Un payload que no es un objeto se muestra entero. */
export function paresDelPayload(payload: unknown): [string, string][] {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload === null || payload === undefined ? [] : [['Datos', valorDelPayload(payload)]]
  }

  return Object.entries(payload).map(([clave, valor]) => [etiquetaDeCampoDelPayload(clave), valorDelPayload(valor)])
}
