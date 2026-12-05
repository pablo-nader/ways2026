import { useId, useRef, type RefObject } from 'react'
import { Modal } from '../../componentes/Modal'
import { formatearImporte } from '../../formato/importes'

type Props = {
  numero: string
  proveedor: string
  total: number
  /** La compra tiene líneas de artículo: solo entonces ingresó stock y el costo es algo que corregir aparte. */
  revierteStock: boolean
  /** Línea sobre los pagos ya aplicados (que no se revierten); `null` si la compra no tiene pagos. */
  textoDePagos: string | null
  /** `true` mientras la anulación está en vuelo: el modal entero queda inerte. */
  anulando: boolean
  /** Cualquier otra escritura de la pantalla en vuelo: bloquea el botón que confirma. */
  bloqueado: boolean
  /** Motivo del rechazo; se muestra dentro del modal, que sigue abierto. */
  error: string
  onConfirmar: () => void
  onCancelar: () => void
  /** Destino del foco al cerrar cuando el botón que abrió el diálogo ya no sirve (la fila quedó anulada). */
  focoDeReserva?: RefObject<HTMLElement | null>
}

/**
 * Confirmación de la anulación de una compra, compartida por el listado y el detalle. Es un `alertdialog` sin casilla
 * de confirmación: el foco inicial cae en "Cancelar", así que anular exige elegir "Anular compra" a propósito.
 */
export function ModalDeAnulacionDeCompra({
  numero,
  proveedor,
  total,
  revierteStock,
  textoDePagos,
  anulando,
  bloqueado,
  error,
  onConfirmar,
  onCancelar,
  focoDeReserva,
}: Props) {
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
      titulo="Anular compra"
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
          <button type="button" className="btn btn-outline-danger" disabled={bloqueado || anulando} onClick={alConfirmar}>
            {anulando ? 'Anulando…' : 'Anular compra'}
          </button>
        </>
      }
    >
      <div id={idDescripcion}>
        <p>
          Vas a anular la compra <strong>{numero}</strong> de {proveedor} por{' '}
          <strong>{formatearImporte(total, { simbolo: true })}</strong>.
        </p>
        <p className="fw-semibold mb-1">Al anularla:</p>
        <ul className="text-muted">
          {revierteStock && <li>Se revierte el stock que ingresó con esta compra.</li>}
          <li>Se revierte la deuda con el proveedor.</li>
          {revierteStock && <li>El costo de los artículos no se corrige solo: se edita aparte.</li>}
          {textoDePagos && <li className="text-body">{textoDePagos}</li>}
        </ul>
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
