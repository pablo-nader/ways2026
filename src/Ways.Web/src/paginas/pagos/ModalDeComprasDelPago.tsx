import { EnlaceIcono } from '../../componentes/BotonIcono'
import { Modal } from '../../componentes/Modal'
import { formatearImporte } from '../../formato/importes'
import type { PagoDeAdministracionListado } from '../../api/tipos'

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

type Props = {
  pago: PagoDeAdministracionListado
  /** A quién se pagó, ya resuelto por la pantalla. */
  destinatario: string
  onCerrar: () => void
}

/** Compras a las que está aplicado un pago, en solo lectura: número (con enlace a la compra en una pestaña nueva), fecha e
 * importe aplicado, y lo que le queda sin aplicar al pago. */
export function ModalDeComprasDelPago({ pago, destinatario, onCerrar }: Props) {
  const aplicaciones = pago.aplicaciones ?? []
  const sinAplicar = pago.disponible ?? null

  return (
    <Modal
      titulo="Compras de este pago"
      etiquetaCerrar="Cerrar las compras"
      tamano="lg"
      onCerrar={onCerrar}
      pie={
        <button type="button" className="btn btn-outline-secondary" onClick={onCerrar}>
          Cerrar
        </button>
      }
    >
      <p className="text-body-secondary mb-3">
        {destinatario} · {formatearMoneda(pago.importe)}
      </p>
      <div className="table-responsive">
        <table className="table table-sm align-middle mb-3">
          <thead>
            <tr>
              <th scope="col">Compra</th>
              <th scope="col">Fecha</th>
              <th scope="col" className="text-end">
                Aplicado
              </th>
              <th scope="col" className="text-end">
                <span className="visually-hidden">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {aplicaciones.map((a) => {
              const numero = a.numeroCompra ?? `#${a.idComprobanteCompra}`

              return (
                <tr key={a.idAplicacion}>
                  <td className="fw-semibold">{numero}</td>
                  <td>{new Date(a.fecha).toLocaleDateString('es-AR')}</td>
                  <td className="text-end">{formatearMoneda(a.importe)}</td>
                  <td className="text-end">
                    <EnlaceIcono
                      icono="detalle"
                      etiqueta={`Ver compra ${numero} en una pestaña nueva`}
                      title="Ver compra"
                      to={`/compras/${a.idComprobanteCompra}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {sinAplicar !== null && (
        <div className="d-flex justify-content-between align-items-center p-2 rounded" style={{ background: 'var(--ws-surface-sunken)' }}>
          <span className="text-body-secondary">Sin aplicar del pago</span>
          {sinAplicar > 0 ? (
            <span className="badge text-bg-info">{formatearMoneda(sinAplicar)}</span>
          ) : (
            <span className="badge text-bg-success">Sin diferencia</span>
          )}
        </div>
      )}
    </Modal>
  )
}
