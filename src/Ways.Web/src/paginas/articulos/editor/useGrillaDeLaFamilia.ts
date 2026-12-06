import { useEffect, useRef, useState } from 'react'
import { clienteDeArticulos, filtrosDeGrillaDeArticulosVacios } from '../../../api/articulos'
import type { FilaDeGrillaDeArticulos } from '../../../api/tipos'

/**
 * Lo que la grilla sabe del artículo abierto y de su familia: el stock total y, de cada miembro, su precio y su stock. Es una
 * lectura de apoyo: si falla (o todavía no llegó) el dato no se muestra, nunca se inventa. Lleva generación (`react-async-state`
 * regla 2): la respuesta de una lectura superada o de un artículo que ya no es el abierto no se aplica.
 */
export function useGrillaDeLaFamilia({
  idArticulo,
  codigoInterno,
  idFamilia,
  recarga,
  habilitado,
}: {
  idArticulo: number
  codigoInterno: string
  idFamilia: number | null
  /** Cambia cuando el artículo se vuelve a leer: la grilla se relee. */
  recarga: number
  habilitado: boolean
}): FilaDeGrillaDeArticulos[] | null {
  const [filas, setFilas] = useState<FilaDeGrillaDeArticulos[] | null>(null)
  const generacionRef = useRef(0)

  useEffect(() => {
    if (!habilitado) return
    const generacion = (generacionRef.current += 1)
    const base = filtrosDeGrillaDeArticulosVacios()
    const filtros =
      idFamilia !== null
        ? { ...base, idFamilia, activo: null, tamanio: 200 }
        : { ...base, codigo: codigoInterno, activo: null, tamanio: 25 }

    clienteDeArticulos
      .grilla(filtros)
      .then((pagina) => {
        if (generacionRef.current === generacion) setFilas(pagina.items)
      })
      .catch(() => {
        if (generacionRef.current === generacion) setFilas(null)
      })
    return () => {
      generacionRef.current += 1
    }
  }, [habilitado, idArticulo, codigoInterno, idFamilia, recarga])

  return filas
}
