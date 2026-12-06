import type { LineaCarrito } from '../api/carrito'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import type { InstantaneaDePos } from '../api/tipos'

type Entrada = {
  lineas: readonly LineaCarrito[]
  instantanea: Pick<InstantaneaDePos, 'articulos'> | null
  /** Escaneo del servidor por código interno (el mismo del escaneo de la pantalla). */
  escanearEnElServidor: (codigoInterno: string) => Promise<unknown>
}

/**
 * Artículos de las líneas que ya no se pueden vender, con la misma regla que un escaneo: la instantánea local manda y lo que
 * no está en ella se pregunta al servidor. Un artículo que el servidor no encuentra (o que no se pudo consultar teniendo
 * instantánea, como en el escaneo) deja de ser vendible; sin instantánea ni respuesta no se puede afirmar nada y la línea se
 * queda (el servidor la rechaza al cobrar si hace falta).
 */
export async function articulosNoVendibles({ lineas, instantanea, escanearEnElServidor }: Entrada): Promise<Set<number>> {
  const porArticulo = new Map<number, string>()
  for (const linea of lineas) porArticulo.set(linea.idArticulo, linea.codigoInterno)

  const noVendibles = new Set<number>()
  await Promise.all(
    [...porArticulo].map(async ([idArticulo, codigoInterno]) => {
      if (instantanea?.articulos.some((a) => a.idArticulo === idArticulo)) return
      try {
        await escanearEnElServidor(codigoInterno)
      } catch (e) {
        if (e instanceof ErrorApi && e.estado === 404) noVendibles.add(idArticulo)
        else if (e instanceof ErrorDeRed && instantanea !== null) noVendibles.add(idArticulo)
      }
    }),
  )
  return noVendibles
}
