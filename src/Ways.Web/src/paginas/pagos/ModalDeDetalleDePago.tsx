import { textoDeMediosDelPago } from '../../api/lineasDePago'
import type { PagoDeAdministracionListado } from '../../api/tipos'
import { Modal } from '../../componentes/Modal'
import { formatearImporte } from '../../formato/importes'
import { ETIQUETA_DE_CATEGORIA, ETIQUETA_DE_ORIGEN } from './utilidadesGrillaDePagos'

type Props = {
  pago: PagoDeAdministracionListado
  /** A quién se pagó, ya resuelto por la pantalla; `null` si el pago no nombra a nadie. */
  destinatario: string | null
  nombreDePuntoVenta: string | null
  /** Por qué el pago no se edita desde la grilla. */
  motivoDeBloqueo: string | null
  /** Un pago de personal se puede pasar a otro empleado desde acá. */
  onReasignar: (() => void) | null
  onCerrar: () => void
}

/** Detalle de solo lectura de un pago que no se corrige desde la grilla (de personal o de un período conciliado). */
export function ModalDeDetalleDePago({ pago, destinatario, nombreDePuntoVenta, motivoDeBloqueo, onReasignar, onCerrar }: Props) {
  const filas: [string, string][] = [
    ['Fecha', new Date(pago.fecha).toLocaleDateString('es-AR')],
    ['Destinatario', destinatario ?? '—'],
    ['Categoría', ETIQUETA_DE_CATEGORIA[pago.categoria] ?? pago.categoria],
    ['Concepto', pago.concepto],
    ['Medio', textoDeMediosDelPago(pago)],
    ['Origen', ETIQUETA_DE_ORIGEN[pago.origenFondos] ?? pago.origenFondos],
    ['Punto de venta', nombreDePuntoVenta ?? '—'],
    ['Importe', formatearImporte(pago.importe, { simbolo: true })],
  ]

  return (
    <Modal
      titulo="Detalle del pago"
      etiquetaCerrar="Cerrar el detalle"
      onCerrar={onCerrar}
      pie={
        <>
          {onReasignar && (
            <button type="button" className="btn btn-primary" onClick={onReasignar}>
              Reasignar
            </button>
          )}
          <button type="button" className="btn btn-outline-secondary" onClick={onCerrar}>
            Cerrar
          </button>
        </>
      }
    >
      {motivoDeBloqueo && (
        <div role="note" className="alert alert-secondary py-2 px-3 small">
          {motivoDeBloqueo}
        </div>
      )}
      <dl className="row mb-0">
        {filas.map(([etiqueta, valor]) => (
          <div key={etiqueta} className="row mx-0 mb-1">
            <dt className="col-sm-4 text-body-secondary fw-normal">{etiqueta}</dt>
            <dd className="col-sm-8 mb-0">{valor}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  )
}
