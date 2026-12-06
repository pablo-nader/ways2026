import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeCombos } from '../../../api/combos'
import { clienteDeOfertas } from '../../../api/ofertas'
import type { ComboListado, OfertaListado } from '../../../api/tipos'

/**
 * Las ofertas que alcanzan al artículo (y a su familia) y los combos del tenant, para los contadores del editor y la pestaña
 * Ofertas. Cada lectura lleva su propia generación (`react-async-state` regla 2): la última iniciada gana, y cambiar de artículo
 * o de familia, o desmontar, invalida la que está en vuelo. Los combos no tienen filtro por artículo en el servidor: se leen todos.
 */
export function useOfertasYCombos({ idArticulo, idFamilia, habilitado }: { idArticulo: number; idFamilia: number | null; habilitado: boolean }) {
  const [ofertas, setOfertas] = useState<OfertaListado[] | null>(null)
  const [combos, setCombos] = useState<ComboListado[] | null>(null)
  const [errorDeOfertas, setErrorDeOfertas] = useState('')
  const [errorDeCombos, setErrorDeCombos] = useState('')
  const generacionDeOfertasRef = useRef(0)
  const generacionDeCombosRef = useRef(0)

  const recargarOfertas = useCallback(async (): Promise<void> => {
    const generacion = (generacionDeOfertasRef.current += 1)
    try {
      const lista = await clienteDeOfertas.listar(false, idArticulo)
      if (generacionDeOfertasRef.current !== generacion) return
      setOfertas(lista)
      setErrorDeOfertas('')
    } catch (e) {
      if (generacionDeOfertasRef.current !== generacion) return
      setErrorDeOfertas(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las ofertas.')
    }
  }, [idArticulo])

  /** Devuelve los combos leídos, o `null` si la lectura falló o la superó otra. */
  const recargarCombos = useCallback(async (): Promise<ComboListado[] | null> => {
    const generacion = (generacionDeCombosRef.current += 1)
    try {
      const lista = await clienteDeCombos.listar()
      if (generacionDeCombosRef.current !== generacion) return null
      setCombos(lista)
      setErrorDeCombos('')
      return lista
    } catch (e) {
      if (generacionDeCombosRef.current !== generacion) return null
      setErrorDeCombos(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los combos.')
      return null
    }
  }, [])

  // La familia cambia qué ofertas y combos alcanzan al artículo: se releen también cuando ella cambia.
  useEffect(() => {
    if (!habilitado) return
    setOfertas(null)
    setCombos(null)
    void recargarOfertas()
    void recargarCombos()
    return () => {
      generacionDeOfertasRef.current += 1
      generacionDeCombosRef.current += 1
    }
  }, [habilitado, idFamilia, recargarOfertas, recargarCombos])

  return { ofertas, combos, errorDeOfertas, errorDeCombos, recargarOfertas, recargarCombos }
}
