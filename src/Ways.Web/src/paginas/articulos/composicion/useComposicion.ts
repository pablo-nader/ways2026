import { useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeComposicion } from '../../../api/composicion'
import { borradorDesde, borradorVacio, solicitudDeComposicion, type BorradorDeComposicion } from './modeloDeComposicion'

type Carga = 'cargando' | 'lista' | 'error'

/**
 * La receta del artículo abierto en el editor: lo leído (`base`), lo que se edita (`borrador`) y su escritura, que es propia
 * (`PUT /api/articulos/{id}/composicion`). Con `idArticulo` en `null` (un alta) no se lee nada. La receta no se relee al
 * volver a leer el artículo: un guardado parcial no puede perder lo que se estaba editando.
 */
export function useComposicion({ idArticulo, idPuntoVenta }: { idArticulo: number | null; idPuntoVenta: number | null }) {
  const [borrador, setBorrador] = useState<BorradorDeComposicion>(borradorVacio)
  const [base, setBase] = useState<BorradorDeComposicion>(borradorVacio)
  const [carga, setCarga] = useState<Carga>(idArticulo === null ? 'lista' : 'cargando')
  const [errorDeCarga, setErrorDeCarga] = useState('')
  const [errorDeGuardado, setErrorDeGuardado] = useState('')
  const [intento, setIntento] = useState(0)
  const generacionRef = useRef(0)
  // Vive con el borrador y no con la pestaña, que se desmonta al cambiar de sección.
  const conceptosCreadosRef = useRef(0)

  useEffect(() => {
    if (idArticulo === null) return
    const generacion = (generacionRef.current += 1)
    setCarga('cargando')
    setErrorDeCarga('')
    clienteDeComposicion
      .obtener(idArticulo, idPuntoVenta)
      .then((leida) => {
        if (generacionRef.current !== generacion) return
        const inicial = borradorDesde(leida)
        setBase(inicial)
        setBorrador(inicial)
        setCarga('lista')
      })
      .catch((e: unknown) => {
        if (generacionRef.current !== generacion) return
        setErrorDeCarga(e instanceof ErrorApi ? e.message : 'No se pudo cargar la composición.')
        setCarga('error')
      })
    return () => {
      generacionRef.current += 1
    }
  }, [idArticulo, idPuntoVenta, intento])

  function editar(actualizar: (previo: BorradorDeComposicion) => BorradorDeComposicion) {
    setErrorDeGuardado('')
    setBorrador(actualizar)
  }

  function nuevaClaveDeConcepto(): string {
    conceptosCreadosRef.current += 1
    return `concepto-nuevo-${conceptosCreadosRef.current}`
  }

  /** `true` si el servidor la guardó; si no, su mensaje queda en `errorDeGuardado` y el borrador intacto. La reentrancia la
   * guarda quien llama. */
  async function guardar(id: number): Promise<boolean> {
    const generacion = generacionRef.current
    setErrorDeGuardado('')
    try {
      const guardada = await clienteDeComposicion.guardar(id, solicitudDeComposicion(borrador), idPuntoVenta)
      if (generacionRef.current === generacion) {
        const nueva = borradorDesde(guardada)
        setBase(nueva)
        setBorrador(nueva)
      }
      return true
    } catch (e) {
      if (generacionRef.current === generacion) {
        setErrorDeGuardado(e instanceof ErrorApi ? e.message : 'No se pudo guardar la composición.')
      }
      return false
    }
  }

  function reiniciar() {
    setBorrador(borradorVacio())
    setBase(borradorVacio())
    setErrorDeGuardado('')
  }

  const sucia =
    carga === 'lista' && JSON.stringify(solicitudDeComposicion(borrador)) !== JSON.stringify(solicitudDeComposicion(base))

  return {
    borrador,
    editar,
    nuevaClaveDeConcepto,
    carga,
    errorDeCarga,
    errorDeGuardado,
    sucia,
    /** El artículo ya está guardado como compuesto: el servidor rechaza que se le cargue un costo. */
    persistidoCompuesto: base.compuesto,
    guardar,
    reiniciar,
    reintentar: () => setIntento((n) => n + 1),
  }
}

export type ComposicionDelEditor = ReturnType<typeof useComposicion>
