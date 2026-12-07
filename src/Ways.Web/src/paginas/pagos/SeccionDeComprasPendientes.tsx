import { CampoImporte } from '../../componentes/CampoImporte'
import { formatearImporte } from '../../formato/importes'
import type { CompraListada } from '../../api/tipos'
import {
  fechaDeCompraPendiente,
  numeroDeCompraPendiente,
  type RepartoEntreCompras,
  type SeleccionDeCompras,
} from './comprasPendientes'

type Props = {
  nombreProveedor: string
  compras: readonly CompraListada[]
  seleccion: SeleccionDeCompras
  reparto: RepartoEntreCompras
  onCambio: (cambio: (prev: SeleccionDeCompras) => SeleccionDeCompras) => void
  error: string
  onReintentar: () => void
  /** Texto para la lista leída y vacía; sin él la sección no se muestra. */
  avisoSinCompras?: string
}

/** Compras pendientes del proveedor, con la casilla y el importe a aplicar de cada una. Presentacional. */
export function SeccionDeComprasPendientes({
  nombreProveedor,
  compras,
  seleccion,
  reparto,
  onCambio,
  error,
  onReintentar,
  avisoSinCompras,
}: Props) {
  if (compras.length === 0 && !error && !avisoSinCompras) return null

  function marcar(id: number, marcada: boolean) {
    onCambio((prev) => {
      if (marcada) return { ...prev, [id]: { manual: false } }
      const resto = { ...prev }
      delete resto[id]
      return resto
    })
  }

  return (
    <section className="d-flex flex-column gap-2">
      {error && (
        <div role="alert" className="alert alert-danger d-flex justify-content-between align-items-center gap-2 py-2 px-3 small mb-0">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={onReintentar}>
            Reintentar
          </button>
        </div>
      )}
      {compras.length === 0 && !error && <span className="ws-pago__titulo">{avisoSinCompras}</span>}
      {compras.length > 0 && (
        <>
          <span className="ws-pago__titulo">Compras pendientes de {nombreProveedor}</span>
          <div className="table-responsive">
            <table className="table align-middle mb-0 ws-pago__compras">
              <thead>
                <tr>
                  <th scope="col" className="ws-pago__casilla">
                    <span className="visually-hidden">Aplicar</span>
                  </th>
                  <th scope="col">Compra</th>
                  <th scope="col">Fecha</th>
                  <th scope="col" className="text-end">
                    Saldo
                  </th>
                  <th scope="col" className="text-end ws-pago__aplicar">
                    Aplicar
                  </th>
                </tr>
              </thead>
              <tbody>
                {compras.map((compra) => {
                  const numero = numeroDeCompraPendiente(compra)
                  const marcada = seleccion[compra.id] !== undefined
                  const importe = marcada ? (reparto.importes[compra.id] ?? null) : null
                  return (
                    <tr key={compra.id}>
                      <td className="ws-pago__casilla">
                        <input
                          type="checkbox"
                          className="form-check-input"
                          aria-label={`Aplicar a la compra ${numero}`}
                          checked={marcada}
                          onChange={(e) => marcar(compra.id, e.target.checked)}
                        />
                      </td>
                      <td className="fw-semibold text-nowrap">{numero}</td>
                      <td className="text-nowrap">{fechaDeCompraPendiente(compra)}</td>
                      <td className="text-end text-nowrap">{formatearImporte(compra.saldoPendiente, { simbolo: true })}</td>
                      <td className="ws-pago__aplicar">
                        <CampoImporte
                          aria-label={`Importe a aplicar a ${numero}`}
                          className="form-control"
                          disabled={!marcada}
                          valor={importe}
                          onChange={(valor) => {
                            // El blur reenvía el mismo número: no debe fijar a mano un importe automático.
                            if (valor === importe) return
                            onCambio((prev) => ({ ...prev, [compra.id]: { manual: true, importe: valor } }))
                          }}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
