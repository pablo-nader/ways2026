import { useCallback, useRef, useState } from 'react'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeFamilias } from '../../../api/familias'
import type { FamiliaDetalle, FamiliaListado } from '../../../api/tipos'
import { usePrevisualizacion } from '../../familias/usePrevisualizacion'
import { motivoDeFamiliaNoElegible } from '../familia'

const ERROR_SIN_FAMILIAS = 'No se pudieron cargar las familias: no se puede elegir una existente y no se comprueba si el nombre de una nueva ya está en uso.'

/**
 * Lo que la pestaña Familia necesita para unir un artículo sin familia a una existente: la lista de familias (para buscar y para
 * validar el nombre de una nueva), la elegida con su detalle y la previsualización de lo que la unión cambiaría. Elegir no escribe
 * nada. Cada lectura lleva su generación (`react-async-state` regla 2): elegir otra, cancelar o escribir supera a la que estaba en
 * vuelo y su respuesta no se aplica.
 */
export function useUnionAFamilia() {
  const [familias, setFamilias] = useState<FamiliaListado[]>([])
  const [errorDeLista, setErrorDeLista] = useState('')
  const [elegida, setElegida] = useState<number | ''>('')
  const [detalle, setDetalle] = useState<FamiliaDetalle | null>(null)
  const [cargando, setCargando] = useState(false)
  const [errorDeEleccion, setErrorDeEleccion] = useState('')
  const [motivo, setMotivo] = useState('')
  const previsualizacion = usePrevisualizacion()
  const generacionDeListaRef = useRef(0)
  const generacionDeEleccionRef = useRef(0)

  /** La última lectura iniciada gana. Un fallo conserva la lista de la última que salió bien. */
  const recargarLista = useCallback(async () => {
    const generacion = (generacionDeListaRef.current += 1)
    try {
      const lista = await clienteDeFamilias.listar()
      if (generacionDeListaRef.current !== generacion) return
      setFamilias(lista)
      setErrorDeLista('')
    } catch {
      if (generacionDeListaRef.current !== generacion) return
      setErrorDeLista(ERROR_SIN_FAMILIAS)
    }
  }, [])

  const cancelar = useCallback(() => {
    generacionDeEleccionRef.current += 1
    previsualizacion.invalidar()
    setElegida('')
    setDetalle(null)
    setCargando(false)
    setErrorDeEleccion('')
  }, [previsualizacion])

  /** Lee la familia y, si admite al artículo, pide qué cambiaría al unirlo con su referencia (su miembro vivo de menor id). */
  const elegir = useCallback(
    async (idArticulo: number, idFamilia: number) => {
      const generacion = (generacionDeEleccionRef.current += 1)
      previsualizacion.invalidar()
      setElegida(idFamilia)
      setDetalle(null)
      setMotivo('')
      setErrorDeEleccion('')
      setCargando(true)

      let leida: FamiliaDetalle
      try {
        leida = await clienteDeFamilias.obtener(idFamilia)
      } catch (e) {
        if (generacionDeEleccionRef.current !== generacion) return
        setErrorDeEleccion(e instanceof ErrorApi ? e.message : 'No se pudo cargar la familia.')
        setCargando(false)
        return
      }
      if (generacionDeEleccionRef.current !== generacion) return
      setCargando(false)

      const noElegible = motivoDeFamiliaNoElegible(leida)
      if (noElegible !== '') {
        setElegida('')
        setMotivo(noElegible)
        void recargarLista()
        return
      }

      setDetalle(leida)
      void previsualizacion.previsualizar({ idArticuloReferencia: leida.articulos[0].id, idsArticulos: [idArticulo] })
    },
    [previsualizacion, recargarLista],
  )

  return {
    familias,
    errorDeLista,
    elegida,
    detalle,
    cargando,
    errorDeEleccion,
    /** Por qué la familia elegida no sirve: se muestra en la pestaña, sin abrir la confirmación. */
    motivo,
    descartarMotivo: () => setMotivo(''),
    previsualizacion: previsualizacion.previsualizacion,
    previsualizando: previsualizacion.previsualizando,
    errorDePrevisualizacion: previsualizacion.error,
    recargarLista,
    elegir,
    cancelar,
  }
}

export type UnionAFamilia = ReturnType<typeof useUnionAFamilia>
