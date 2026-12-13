import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ErrorApi } from '../../api/cliente'
import { clienteDeOrdenesDeCompra } from '../../api/ordenesDeCompra'
import { textoDeErrorDeAnulacion } from './reglasDeAccionesDeOrden'

type Opciones<T> = {
  /** La orden quedó anulada: la pantalla avisa y relee lo suyo. El diálogo se cierra recién cuando esta promesa se resuelve. */
  alAnular: (orden: T) => Promise<void>
  /** El servidor rechazó por orden inexistente o por su estado: lo que la pantalla muestra quedó viejo. */
  alRechazar: () => void
}

/**
 * Estado y escritura de la anulación de una orden, compartidos por la grilla y la pantalla de la orden. Mientras la
 * escritura (y la relectura de `alAnular`) está en vuelo el diálogo queda inerte y no se puede cerrar, así que su respuesta
 * no necesita gate; la reentrada se corta con una ref síncrona.
 */
export function useAnulacionDeOrden<T extends { id: number }>({ alAnular, alRechazar }: Opciones<T>) {
  const [anulacion, setAnulacion] = useState<T | null>(null)
  const [anulando, setAnulando] = useState(false)
  const [error, setError] = useState('')
  const [rechazada, setRechazada] = useState(false)
  const anulandoRef = useRef(false)

  function abrir(orden: T) {
    setError('')
    setRechazada(false)
    setAnulacion(orden)
  }

  function cerrar() {
    setAnulacion(null)
    setError('')
    setRechazada(false)
  }

  async function confirmar() {
    if (anulacion === null || anulandoRef.current) return
    anulandoRef.current = true
    setAnulando(true)
    setError('')
    try {
      await clienteDeOrdenesDeCompra.anular(anulacion.id)
      await alAnular(anulacion)
      // `anulando` se levanta en un commit propio antes de desmontar el diálogo: así su foco de reserva lee el destino ya activo.
      flushSync(() => setAnulando(false))
      setAnulacion(null)
    } catch (e) {
      setError(e instanceof ErrorApi ? textoDeErrorDeAnulacion(e.estado, e.message) : 'No se pudo anular la orden de compra.')
      if (e instanceof ErrorApi && (e.estado === 404 || e.estado === 409)) {
        setRechazada(true)
        alRechazar()
      }
    } finally {
      anulandoRef.current = false
      setAnulando(false)
    }
  }

  return { anulacion, anulando, error, rechazada, abrir, cerrar, confirmar }
}
