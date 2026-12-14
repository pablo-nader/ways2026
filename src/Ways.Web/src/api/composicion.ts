/**
 * Cliente de la receta de un artículo compuesto — espejo de `Ways.Application.Composicion.Contratos`.
 * Los importes llegan `null` para quien no ve costos; `stock` y `alcanzaPara` son `null` sin punto de venta.
 */
import { api } from './cliente'
import type { UnidadVenta } from './tipos'

export type ComponenteDeComposicion = {
  idArticulo: number
  codigoInterno: string
  nombre: string
  unidadVenta: UnidadVenta
  activo: boolean
  cantidad: number
  costoUnitario: number | null
  costo: number | null
  stock: number | null
  alcanzaPara: number | null
}

export type ConceptoDeComposicion = { nombre: string; cantidad: number; costoUnitario: number | null; costo: number | null }

export type ComposicionDeArticulo = {
  idArticulo: number
  esCompuesto: boolean
  componentes: ComponenteDeComposicion[]
  conceptos: ConceptoDeComposicion[]
  costoTotal: number | null
  alcanzaPara: number | null
}

export type CandidatoAComponente = {
  idArticulo: number
  codigoInterno: string
  nombre: string
  unidadVenta: UnidadVenta
  activo: boolean
  costoUnitario: number | null
  stock: number | null
}

/** Las dos listas viajan siempre: vacías quitan la receta. */
export type GuardadoDeComposicion = {
  componentes: { idArticulo: number; cantidad: number }[]
  conceptos: { nombre: string; cantidad: number; costoUnitario: number }[]
}

function conQuery(ruta: string, parametros: Record<string, string | number | null>): string {
  const query = new URLSearchParams()
  for (const [clave, valor] of Object.entries(parametros)) if (valor !== null && valor !== '') query.set(clave, String(valor))
  const cadena = query.toString()
  return cadena ? `${ruta}?${cadena}` : ruta
}

export const clienteDeComposicion = {
  obtener: (idArticulo: number, idPuntoVenta: number | null) =>
    api.get<ComposicionDeArticulo>(conQuery(`/articulos/${idArticulo}/composicion`, { idPuntoVenta })),
  guardar: (idArticulo: number, datos: GuardadoDeComposicion, idPuntoVenta: number | null) =>
    api.put<ComposicionDeArticulo>(conQuery(`/articulos/${idArticulo}/composicion`, { idPuntoVenta }), datos),
  candidatos: (idArticulo: number, busqueda: string, idPuntoVenta: number | null) =>
    api.get<CandidatoAComponente[]>(
      conQuery(`/articulos/${idArticulo}/composicion/candidatos`, { busqueda: busqueda.trim(), idPuntoVenta }),
    ),
  /** Los candidatos de un artículo que todavía no existe: lo que depende de él es la unidad en que se va a vender. */
  candidatosDeAlta: (unidadVenta: UnidadVenta, busqueda: string, idPuntoVenta: number | null) =>
    api.get<CandidatoAComponente[]>(
      conQuery('/articulos/composicion/candidatos', { unidadVenta, busqueda: busqueda.trim(), idPuntoVenta }),
    ),
}
