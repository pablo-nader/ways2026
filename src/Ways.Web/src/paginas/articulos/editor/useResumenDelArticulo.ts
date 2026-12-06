import { useEffect, useRef, useState } from 'react'
import { clienteDeArticulos } from '../../../api/articulos'
import type { ResumenDeArticulo } from '../../../api/tipos'

/**
 * Stock por sucursal y última compra del artículo abierto, para la cabecera. Es una lectura de apoyo: si falla (o todavía no
 * llegó) no se muestra nada y el editor sigue usable. Lleva generación (`react-async-state` regla 2): la respuesta de una lectura
 * superada o de un artículo que ya no es el abierto no se aplica; ante un fallo se descarta el resumen anterior para no mostrar
 * un dato viejo.
 */
export function useResumenDelArticulo({
  idArticulo,
  recarga,
  habilitado,
}: {
  idArticulo: number
  /** Cambia cuando el artículo se vuelve a leer (guardado, unión a una familia): el resumen se relee. */
  recarga: number
  habilitado: boolean
}): ResumenDeArticulo | null {
  const [resumen, setResumen] = useState<ResumenDeArticulo | null>(null)
  const generacionRef = useRef(0)

  useEffect(() => {
    if (!habilitado) return
    const generacion = (generacionRef.current += 1)
    clienteDeArticulos
      .resumen(idArticulo)
      .then((leido) => {
        if (generacionRef.current === generacion) setResumen(leido)
      })
      .catch(() => {
        if (generacionRef.current === generacion) setResumen(null)
      })
    return () => {
      generacionRef.current += 1
    }
  }, [habilitado, idArticulo, recarga])

  return resumen
}
