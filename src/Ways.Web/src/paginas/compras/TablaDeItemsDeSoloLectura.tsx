import { itemAFormulario, textoDeBultos } from '../../api/compras'
import type { ItemDeCompra } from '../../api/tipos'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { formatearImporte } from '../../formato/importes'
import { fechaDeCalendarioATexto } from './reglasDePagosDeCompra'

function moneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

const peligro = (valor: number | null) => (valor !== null && valor < 0 ? ' text-danger' : '')

const unidadDeMedida = (item: ItemDeCompra) => (item.idArticulo === null ? '—' : itemAFormulario(item.orden, item).unidadDeMedida)

const COLUMNAS: ColumnasOrdenables<ItemDeCompra> = {
  codigo: { valor: (i) => i.codigoProveedor },
  detalle: { valor: (i) => i.descripcion },
  um: { valor: unidadDeMedida },
  cantidad: { valor: (i) => Number(itemAFormulario(i.orden, i).cantidad) },
  importe: { valor: (i) => itemAFormulario(i.orden, i).importe },
  descuento: { valor: (i) => i.descuento },
  iva: { valor: (i) => i.porcentajeIva },
  impuestosInternos: { valor: (i) => i.impuestoInterno },
  total: { valor: (i) => i.total },
}

const ENCABEZADOS: { columna: string; titulo: string; derecha?: boolean }[] = [
  { columna: 'codigo', titulo: 'Código' },
  { columna: 'detalle', titulo: 'Detalle' },
  { columna: 'um', titulo: 'UM' },
  { columna: 'cantidad', titulo: 'Cantidad', derecha: true },
  { columna: 'importe', titulo: 'Importe', derecha: true },
  { columna: 'descuento', titulo: 'Desc.', derecha: true },
  { columna: 'iva', titulo: 'IVA', derecha: true },
  { columna: 'impuestosInternos', titulo: 'Imp. internos', derecha: true },
  { columna: 'total', titulo: 'Total', derecha: true },
]

/**
 * Items de una compra confirmada o anulada: solo texto, sin controles. El lote, el vencimiento y el precio sugerido no tienen
 * columna: si la línea los trae se dicen bajo el detalle. La cantidad y el importe son los que se cargaron (por bulto, si se
 * contó por bulto), con la cuenta de bultos al lado; lo negativo va en el color de peligro.
 */
export function TablaDeItemsDeSoloLectura({ items }: { items: ItemDeCompra[] }) {
  const { filas, orden, alternar } = useOrdenamiento(items, COLUMNAS)

  return (
    <div className="table-responsive">
      <table className="table table-sm table-striped table-bordered align-middle" aria-label="Items de la compra, solo lectura">
        <thead>
          <tr>
            {ENCABEZADOS.map(({ columna, titulo, derecha }) => (
              <EncabezadoOrdenable key={columna} columna={columna} orden={orden} onAlternar={alternar} className={derecha ? 'text-end' : undefined}>
                {titulo}
              </EncabezadoOrdenable>
            ))}
          </tr>
        </thead>
        <tbody>
          {filas.map((item) => {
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
                  {item.precioSugerido !== null && <div className="small text-muted">Precio sugerido {moneda(item.precioSugerido)}</div>}
                </td>
                <td>{unidadDeMedida(item)}</td>
                <td className={`text-end${peligro(item.cantidad)}`}>
                  {bultos !== null && <span className="small me-2">{bultos}</span>}
                  {linea.cantidad}
                </td>
                <td className="text-end">{moneda(linea.importe)}</td>
                <td className="text-end">{moneda(item.descuento)}</td>
                <td className="text-end">{item.porcentajeIva}%</td>
                <td className="text-end">{moneda(item.impuestoInterno)}</td>
                <td className={`text-end${peligro(item.total)}`}>{moneda(item.total)}</td>
              </tr>
            )
          })}
          {items.length === 0 && (
            <tr>
              <td colSpan={ENCABEZADOS.length} className="text-center text-muted py-3">
                Esta compra no tiene items.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
