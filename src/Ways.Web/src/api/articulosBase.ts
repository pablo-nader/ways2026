import { api } from './cliente'
import type { AltaArticuloBase, ArticuloBaseDetalle, ArticuloBaseListado, EdicionArticuloBase } from './tipos'

export const clienteDeArticulosBase = {
  listar: () => api.get<ArticuloBaseListado[]>('/articulos-base'),
  obtener: (id: number) => api.get<ArticuloBaseDetalle>(`/articulos-base/${id}`),
  crear: (datos: AltaArticuloBase) => api.post<ArticuloBaseDetalle>('/articulos-base', datos),
  actualizar: (id: number, datos: EdicionArticuloBase) => api.put<ArticuloBaseDetalle>(`/articulos-base/${id}`, datos),
  eliminar: (id: number) => api.delete<void>(`/articulos-base/${id}`),
}
