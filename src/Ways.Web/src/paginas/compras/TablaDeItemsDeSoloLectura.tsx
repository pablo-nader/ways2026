import { itemAFormulario, textoDeBultos } from '../../api/compras'
import type { ItemDeCompra } from '../../api/tipos'
import { formatearImporte } from '../../formato/importes'
import { fechaDeCalendarioATexto } from './reglasDePagosDeCompra'

function moneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

const peligro = (valor: number | null) => (valor !== null && valor < 0 ? ' text-danger' : '')

/**
 * Items de una compra confirmada o anulada: solo texto, sin controles. El lote y el vencimiento no tienen columna: si la línea
 * los trae se dicen bajo el detalle. La cantidad y el importe son los que se cargaron (por bulto, si se contó por bulto), con
 * la cuenta de bultos al lado; lo negativo va en el color de peligro.
 */
export function TablaDeItemsDeSoloLectura({ items }: { items: ItemDeCompra[] }) {
  return (
    <div className="table-responsive">
      <table className="table table-sm table-striped table-bordered align-middle" aria-label="Items de la compra, solo lectura">
        <thead>
          <tr>
            <th scope="col">Código</th>
            <th scope="col">Artículo / concepto</th>
            <th scope="col">UM</th>
            <th scope="col" className="text-end">
              Cantidad
            </th>
            <th scope="col" className="text-end">
              Importe
            </th>
            <th scope="col" className="text-end">
              Descuento
            </th>
            <th scope="col" className="text-end">
              IVA %
            </th>
            <th scope="col" className="text-end">
              Imp. internos
            </th>
            <th scope="col" className="text-end">
              Total
            </th>
            <th scope="col">Actualiza costo</th>
            <th scope="col" className="text-end">
              Precio sugerido
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const linea = itemAFormulario(item.orden, item)
            const bultos = textoDeBultos(linea)
            const lote = [
              item.codigoLote ? `Lote ${item.codigoLote}` : null,
              item.fechaVencimiento ? `Vence ${fechaDeCalendarioATexto(item.fechaVencimiento)}` : null,
            ]
              .filter((p): p is string => p !== null)
              .join(' · ')

            return (
              <tr key={item.orden}>
                <td>{item.codigoProveedor ?? ''}</td>
                <td>
                  {item.idArticulo === null && <span className="badge text-bg-info me-1">Concepto</span>}
                  {item.descripcion}
                  {lote && <div className="small text-muted">{lote}</div>}
                </td>
                <td>{item.idArticulo === null ? '—' : linea.unidadDeMedida}</td>
                <td className={`text-end${peligro(item.cantidad)}`}>
                  {bultos !== null && <span className="small me-2">{bultos}</span>}
                  {linea.cantidad}
                </td>
                <td className="text-end">{moneda(linea.importe)}</td>
                <td className="text-end">{moneda(item.descuento)}</td>
                <td className="text-end">{item.porcentajeIva}%</td>
                <td className="text-end">{moneda(item.impuestoInterno)}</td>
                <td className={`text-end${peligro(item.total)}`}>{moneda(item.total)}</td>
                <td>{item.actualizaCosto ? 'Sí' : 'No'}</td>
                <td className="text-end">{moneda(item.precioSugerido)}</td>
              </tr>
            )
          })}
          {items.length === 0 && (
            <tr>
              <td colSpan={11} className="text-center text-muted py-3">
                Esta compra no tiene items.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
