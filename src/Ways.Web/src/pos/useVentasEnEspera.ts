import { useEffect, useMemo, useRef, useState } from 'react'
import { crearAlmacenIndexedDb } from './almacenPos'
import {
  claveDeVentasEnEspera,
  guardarVentasEnEspera,
  leerVentasEnEspera,
  type AlmacenDeVentasEnEspera,
} from './almacenDeVentasEnEspera'
import { descartar, poner, retomar, type ResultadoDePoner, type ResultadoDeRetomar, type VentaEnEspera } from './ventasEnEspera'

/** Una lectura que no responde se reintenta en segundo plano cada vez más espaciada, hasta el tope; mientras tanto no se sabe si hay ventas. */
export const PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS = 2_000
export const TOPE_DE_REINTENTO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS = 16_000

export type VentasEnEsperaDelPos = {
  ventas: VentaEnEspera[]
  /** `false` mientras se lee lo guardado del turno: hasta entonces no se sabe si hay ventas en espera. */
  cargadas: boolean
  poner: (venta: VentaEnEspera) => ResultadoDePoner | { ok: false; motivo: 'sin_cargar' }
  retomar: (id: string, actual: VentaEnEspera | null) => ResultadoDeRetomar
  descartar: (id: string) => void
}

type Params = {
  idTenant: number | null
  idPuntoVenta: number | null
  /** Turno abierto al que pertenecen las ventas; `null` mientras no se conoce. */
  idTurno: number | null
  /** Inyectable para tests; por defecto el IndexedDB del POS. */
  almacen?: AlmacenDeVentasEnEspera
}

/**
 * Ventas en espera de este punto de venta y turno, en memoria y persistidas en el dispositivo. Los cambios se aplican en el
 * momento (`ventasRef` es lo que leen las compuertas del mismo tick) y las escrituras se encolan en orden. Una lectura de un
 * turno anterior que llega tarde se descarta.
 */
export function useVentasEnEspera({ idTenant, idPuntoVenta, idTurno, almacen }: Params): VentasEnEsperaDelPos {
  const almacenRef = useRef<AlmacenDeVentasEnEspera>(almacen ?? crearAlmacenIndexedDb())
  const clave = idPuntoVenta === null ? null : claveDeVentasEnEspera(idTenant, idPuntoVenta)
  const [ventas, setVentas] = useState<VentaEnEspera[]>([])
  const [cargadas, setCargadas] = useState(false)
  const ventasRef = useRef<VentaEnEspera[]>([])
  const cargadasRef = useRef(false)
  const destinoRef = useRef<{ clave: string; idTurno: number } | null>(null)
  const generacionDeLecturaRef = useRef(0)
  const colaDeEscrituraRef = useRef<Promise<unknown>>(Promise.resolve())

  function encolar(tarea: () => Promise<unknown>) {
    colaDeEscrituraRef.current = colaDeEscrituraRef.current.then(tarea).catch(() => false)
  }

  function aplicar(siguientes: VentaEnEspera[]) {
    ventasRef.current = siguientes
    setVentas(siguientes)
    const destino = destinoRef.current
    if (destino === null) return
    encolar(() => guardarVentasEnEspera(almacenRef.current, destino.clave, destino.idTurno, siguientes))
  }

  useEffect(() => {
    const generacion = (generacionDeLecturaRef.current += 1)
    ventasRef.current = []
    setVentas([])
    cargadasRef.current = false
    setCargadas(false)
    if (clave === null || idTurno === null) {
      destinoRef.current = null
      return
    }
    destinoRef.current = { clave, idTurno }

    let idReintento: ReturnType<typeof setTimeout> | undefined
    let espera = PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS
    const intentar = () => {
      if (generacionDeLecturaRef.current !== generacion || cargadasRef.current) return
      idReintento = setTimeout(intentar, espera)
      espera = Math.min(espera * 2, TOPE_DE_REINTENTO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS)
      void colaDeEscrituraRef.current
        .then(() => leerVentasEnEspera(almacenRef.current, clave, idTurno))
        .then((leidas) => {
          // La primera lectura real que llega, aunque sea tardía, es la que vale; un fallo o un silencio no inventan una lista vacía.
          if (generacionDeLecturaRef.current !== generacion || cargadasRef.current) return
          clearTimeout(idReintento)
          ventasRef.current = leidas
          setVentas(leidas)
          cargadasRef.current = true
          setCargadas(true)
        })
        .catch(() => undefined)
    }
    intentar()
    return () => clearTimeout(idReintento)
  }, [clave, idTurno])

  return useMemo<VentasEnEsperaDelPos>(
    () => ({
      ventas,
      cargadas,
      poner: (venta) => {
        if (!cargadasRef.current) return { ok: false, motivo: 'sin_cargar' }
        const resultado = poner(ventasRef.current, venta)
        if (resultado.ok) aplicar(resultado.ventas)
        return resultado
      },
      retomar: (id, actual) => {
        if (!cargadasRef.current) return { ok: false, motivo: 'inexistente' }
        const resultado = retomar(ventasRef.current, id, actual)
        if (resultado.ok) aplicar(resultado.ventas)
        return resultado
      },
      descartar: (id) => {
        if (!cargadasRef.current) return
        aplicar(descartar(ventasRef.current, id))
      },
    }),
    // `aplicar`/`encolar` solo leen refs y setters estables.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ventas, cargadas],
  )
}
