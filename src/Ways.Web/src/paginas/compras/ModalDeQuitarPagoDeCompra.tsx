import { useId, type RefObject } from 'react'
import type { PagoAplicadoALaCompra } from '../../api/tipos'
import { Modal } from '../../componentes/Modal'
import { formatearImporte } from '../../formato/importes'
import { etiquetaDePago } from './reglasDePagosDeCompra'

type Props = {
  pago: Pick<PagoAplicadoALaCompra, 'idPago' | 'importeAplicado' | 'saldoTrasQuitarlo'>
  numeroDeLaCompra: string
  proveedor: string
  /** `true` mientras el pago se quita (la lista incluida): el diálogo entero queda inerte. */
  quitando: boolean
  /** Motivo del rechazo; se muestra dentro del diálogo, que sigue abierto. */
  error: string
  /** Destino del foco al cerrar cuando el botón que abrió el diálogo ya no está (la fila desapareció). */
  focoDeReserva?: RefObject<HTMLElement | null>
  onConfirmar: () => void
  onCancelar: () => void
}

/**
 * Confirmación de quitar un pago de una compra, apilada sobre el modal de pagos. Es un `alertdialog`: el foco inicial cae
 * en "Cancelar", así que quitar exige elegir "Quitar pago" a propósito. La guarda de reentrancia es del llamador, que es
 * dueño de la escritura.
 */
export function ModalDeQuitarPagoDeCompra({
  pago,
  numeroDeLaCompra,
  proveedor,
  quitando,
  error,
  focoDeReserva,
  onConfirmar,
  onCancelar,
}: Props) {
  const idDescripcion = useId()
  const importe = formatearImporte(pago.importeAplicado, { simbolo: true })
  const saldoResultante = formatearImporte(pago.saldoTrasQuitarlo, { simbolo: true })

  return (
    <Modal
      titulo="Quitar pago de la compra"
      rol="alertdialog"
      tamano="sm"
      idDescripcion={idDescripcion}
      ocupado={quitando}
      focoDeReserva={focoDeReserva}
      onCerrar={onCancelar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" autoFocus disabled={quitando} onClick={onCancelar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-outline-danger" disabled={quitando} onClick={onConfirmar}>
            {quitando ? 'Quitando…' : 'Quitar pago'}
          </button>
        </>
      }
    >
      <div id={idDescripcion}>
        <p>
          Vas a quitar el pago <strong>{etiquetaDePago(pago.idPago)}</strong> por <strong>{importe}</strong> de la compra{' '}
          <strong>{numeroDeLaCompra}</strong>.
        </p>
        <ul className="text-muted">
          <li>El pago no se borra: su importe queda a cuenta de {proveedor} para aplicarlo a otra compra.</li>
          <li>La compra vuelve a tener {saldoResultante} de saldo pendiente.</li>
        </ul>
        <div role="note" className="alert alert-warning py-2 px-3 mb-0 fw-semibold">
          Se puede volver a aplicar desde Pagar.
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
