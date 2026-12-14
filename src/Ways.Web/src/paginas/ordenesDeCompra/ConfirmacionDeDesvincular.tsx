import { useRef, useState, type RefObject } from 'react'
import { ErrorApi } from '../../api/cliente'
import { clienteDeOrdenesDeCompra } from '../../api/ordenesDeCompra'
import { ConfirmacionDeBaja } from '../../componentes/ConfirmacionDeBaja'

type Props = {
  idOrden: number
  idCompra: number
  /** Número de la compra, ya resuelto por la pantalla. */
  etiquetaDeCompra: string
  disparador: HTMLElement | null
  /** Destino del foco al cerrar cuando el botón que abrió el diálogo se fue con la ligadura. */
  regreso: RefObject<HTMLElement | null>
  onDesvinculada: () => void
  /** La compra ya no está como la pantalla la muestra (404 o 409). El diálogo sigue abierto con el motivo. */
  onRechazada?: () => void
  onCancelar: () => void
}

/**
 * Confirmación y escritura de desvincular una compra de su orden, compartidas por "Ver compras" y la pantalla de la compra.
 * Mientras la escritura está en vuelo el diálogo no se puede cerrar, así que su respuesta no necesita gate.
 */
export function ConfirmacionDeDesvincular({
  idOrden,
  idCompra,
  etiquetaDeCompra,
  disparador,
  regreso,
  onDesvinculada,
  onRechazada,
  onCancelar,
}: Props) {
  const [desvinculando, setDesvinculando] = useState(false)
  const [error, setError] = useState('')
  const desvinculandoRef = useRef(false)

  async function desvincular() {
    if (desvinculandoRef.current) return
    desvinculandoRef.current = true
    setDesvinculando(true)
    setError('')
    try {
      await clienteDeOrdenesDeCompra.desvincularCompra(idOrden, idCompra)
      onDesvinculada()
    } catch (e) {
      setError(e instanceof ErrorApi ? e.message : 'No se pudo desvincular la compra.')
      if (e instanceof ErrorApi && (e.estado === 404 || e.estado === 409)) onRechazada?.()
    } finally {
      desvinculandoRef.current = false
      setDesvinculando(false)
    }
  }

  return (
    <ConfirmacionDeBaja
      titulo={`la compra ${etiquetaDeCompra} de la orden`}
      pregunta="Desvincular"
      nota={null}
      encabezado="Desvincular compra"
      etiquetaConfirmar="Desvincular"
      etiquetaEnCurso="Desvinculando…"
      ocupado={desvinculando}
      disparador={disparador}
      regreso={regreso}
      error={error}
      onConfirmar={() => void desvincular()}
      onCancelar={onCancelar}
    />
  )
}
