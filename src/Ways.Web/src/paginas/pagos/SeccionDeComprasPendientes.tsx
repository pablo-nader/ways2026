import { CampoImporte } from '../../componentes/CampoImporte'
import { EncabezadoOrdenable } from '../../componentes/grilla/EncabezadoOrdenable'
import type { ColumnasOrdenables } from '../../componentes/grilla/ordenamiento'
import { useOrdenamiento } from '../../componentes/grilla/useOrdenamiento'
import { formatearImporte } from '../../formato/importes'
import type { CompraListada } from '../../api/tipos'
import {
  fechaDeCompraPendiente,
  numeroDeCompraPendiente,
  type RepartoEntreCompras,
  type SeleccionDeCompras,
} from './comprasPendientes'

type Fila = { compra: CompraListada; perdida: boolean }

const COLUMNAS: ColumnasOrdenables<Fila> = {
  compra: { valor: (f) => numeroDeCompraPendiente(f.compra) },
  fecha: { valor: (f) => f.compra.fechaComprobante },
  saldo: { valor: (f) => (f.perdida ? null : f.compra.saldoPendiente) },
}

type Props = {
  nombreProveedor: string
  compras: readonly CompraListada[]
  /** Marcadas que una relectura ya no trajo: se siguen viendo hasta que se desmarquen. */
  desaparecidas: readonly CompraListada[]
  seleccion: SeleccionDeCompras
  reparto: RepartoEntreCompras
  onCambio: (cambio: (prev: SeleccionDeCompras) => SeleccionDeCompras) => void
  error: string
  onReintentar: () => void
  /** Texto para la lista leída y vacía; sin él la sección no se muestra. */
  avisoSinCompras?: string
}

/** Compras pendientes del proveedor, con la casilla y el importe a aplicar de cada una. El orden de los encabezados es solo
 * de la vista: el reparto lo calcula quien la monta, sobre el orden original. */
export function SeccionDeComprasPendientes({
  nombreProveedor,
  compras,
  desaparecidas,
  seleccion,
  reparto,
  onCambio,
  error,
  onReintentar,
  avisoSinCompras,
}: Props) {
  const { filas, orden, alternar } = useOrdenamiento<Fila>(
    [...compras.map((compra) => ({ compra, perdida: false })), ...desaparecidas.map((compra) => ({ compra, perdida: true }))],
    COLUMNAS,
  )

  if (filas.length === 0 && !error && !avisoSinCompras) return null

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
      {filas.length === 0 && !error && <span className="ws-pago__titulo">{avisoSinCompras}</span>}
      {filas.length > 0 && (
        <>
          <span className="ws-pago__titulo">Compras pendientes de {nombreProveedor}</span>
          <div className="table-responsive">
            <table className="table align-middle mb-0 ws-pago__compras">
              <thead>
                <tr>
                  <th scope="col" className="ws-pago__casilla">
                    <span className="visually-hidden">Aplicar</span>
                  </th>
                  <EncabezadoOrdenable columna="compra" orden={orden} onAlternar={alternar}>
                    Compra
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="fecha" orden={orden} onAlternar={alternar}>
                    Fecha
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="saldo" orden={orden} onAlternar={alternar} className="text-end">
                    Saldo
                  </EncabezadoOrdenable>
                  <th scope="col" className="text-end ws-pago__aplicar">
                    Aplicar
                  </th>
                </tr>
              </thead>
              <tbody>
                {filas.map(({ compra, perdida }) => {
                  const numero = numeroDeCompraPendiente(compra)
                  const marcada = seleccion[compra.id] !== undefined
                  const importe = marcada && !perdida ? (reparto.importes[compra.id] ?? null) : null
                  return (
                    <tr key={compra.id}>
                      <td className="ws-pago__casilla">
                        <input
                          type="checkbox"
                          className="form-check-input"
                          aria-label={`Aplicar a la compra ${numero}`}
                          checked={marcada}
                          disabled={!marcada && compra.saldoPendiente <= 0}
                          onChange={(e) => marcar(compra.id, e.target.checked)}
                        />
                      </td>
                      <td className="fw-semibold text-nowrap">{numero}</td>
                      <td className="text-nowrap">{fechaDeCompraPendiente(compra)}</td>
                      <td className={perdida ? 'text-end text-nowrap text-danger' : 'text-end text-nowrap'}>
                        {perdida ? 'Ya no está pendiente' : formatearImporte(compra.saldoPendiente, { simbolo: true })}
                      </td>
                      <td className="ws-pago__aplicar">
                        <CampoImporte
                          aria-label={`Importe a aplicar a ${numero}`}
                          className="form-control"
                          disabled={!marcada || perdida}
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
