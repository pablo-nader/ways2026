import { useId, useRef, type RefObject } from 'react'
import { Modal } from '../../componentes/Modal'

type Props = {
  numero: string
  proveedor: string
  /** `true` mientras la anulación está en vuelo: el modal entero queda inerte. */
  anulando: boolean
  /** Motivo del rechazo; se muestra dentro del modal, que sigue abierto. */
  error: string
  /** El servidor dijo que la orden ya no existe o no se puede anular: reintentar repetiría el error, así que solo queda cerrar. */
  rechazada: boolean
  onConfirmar: () => void
  onCancelar: () => void
  /** Destino del foco al cerrar cuando el botón que abrió el diálogo ya no sirve (la fila quedó anulada). */
  focoDeReserva?: RefObject<HTMLElement | null>
}

/** Confirmación de la anulación de una orden de compra: `alertdialog` con el foco inicial en "Cancelar". */
export function ModalDeAnulacionDeOrden({ numero, proveedor, anulando, error, rechazada, onConfirmar, onCancelar, focoDeReserva }: Props) {
  const confirmandoRef = useRef(false)
  const idDescripcion = useId()

  function alConfirmar() {
    if (confirmandoRef.current) return
    confirmandoRef.current = true
    queueMicrotask(() => {
      confirmandoRef.current = false
    })
    onConfirmar()
  }

  return (
    <Modal
      titulo="Anular orden de compra"
      rol="alertdialog"
      idDescripcion={idDescripcion}
      ocupado={anulando}
      focoDeReserva={focoDeReserva}
      onCerrar={onCancelar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" autoFocus disabled={anulando} onClick={onCancelar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-outline-danger" disabled={anulando || rechazada} onClick={alConfirmar}>
            {anulando ? 'Anulando…' : 'Anular orden'}
          </button>
        </>
      }
    >
      <div id={idDescripcion}>
        <p>
          Vas a anular la orden <strong>{numero}</strong> de {proveedor}.
        </p>
        <div role="note" className="alert alert-danger py-2 px-3 mb-0 fw-semibold">
          No se puede deshacer.
        </div>
      </div>
      {error && (
        <div className="alert alert-danger mt-3 mb-0" role="alert">
          {error}
        </div>
      )}
    </Modal>
  )
}
