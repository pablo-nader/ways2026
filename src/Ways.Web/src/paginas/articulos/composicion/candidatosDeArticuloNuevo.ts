/**
 * Los candidatos a componente de un artículo que todavía no existe: el endpoint de candidatos exige el id del compuesto, así
 * que se arman con la búsqueda de artículos y, de cada uno, su stock y si ya es compuesto.
 */
import { clienteDeArticulos } from '../../../api/articulos'
import { clienteDeComposicion, type CandidatoAComponente } from '../../../api/composicion'
import { clienteDeStock } from '../../../api/stock'
import type { ArticuloListado, UnidadVenta } from '../../../api/tipos'

const MAXIMO_DE_CANDIDATOS = 8

export function admiteComoComponente(articulo: ArticuloListado, unidadDelCompuesto: UnidadVenta): boolean {
  if (!articulo.esProducto || articulo.unidadVenta === 'Importe') return false
  return unidadDelCompuesto !== 'Peso' || articulo.unidadVenta === 'Peso'
}

export async function candidatosDeArticuloNuevo(
  busqueda: string,
  unidadDelCompuesto: UnidadVenta,
  idPuntoVenta: number | null,
): Promise<CandidatoAComponente[]> {
  const pagina = await clienteDeArticulos.listar(busqueda.trim(), false)
  const admitidos = pagina.items.filter((a) => admiteComoComponente(a, unidadDelCompuesto)).slice(0, MAXIMO_DE_CANDIDATOS)

  const candidatos = await Promise.all(
    admitidos.map(async (a) => {
      const [esCompuesto, stock] = await Promise.all([
        // Si no se puede saber, se ofrece: el servidor rechaza un componente compuesto al guardar.
        clienteDeComposicion.obtener(a.id, null).then(
          (c) => c.esCompuesto,
          () => false,
        ),
        idPuntoVenta === null
          ? null
          : clienteDeStock.obtenerActual(idPuntoVenta, a.id).then(
              (s) => s.cantidad,
              () => null,
            ),
      ])
      if (esCompuesto) return null
      const candidato: CandidatoAComponente = {
        idArticulo: a.id,
        codigoInterno: a.codigoInterno,
        nombre: a.nombre,
        unidadVenta: a.unidadVenta,
        activo: a.activo,
        costoUnitario: a.costoNominal,
        stock,
      }
      return candidato
    }),
  )

  return candidatos.filter((c) => c !== null)
}
