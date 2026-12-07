import { formatearImporte } from '../../../formato/importes'
import { isoATexto } from '../../../formato/fechas'
import type { ResumenDeArticulo } from '../../../api/tipos'
import { formatearCantidadDeStock } from './edicionDelEditor'

/** Stock por sucursal y última compra bajo el nombre del artículo. Sin nada que mostrar no ocupa lugar. */
export function ResumenDeLaCabecera({ resumen }: { resumen: ResumenDeArticulo | null }) {
  if (resumen === null) return null
  const { stock, ultimaCompra } = resumen
  if (stock.length === 0 && ultimaCompra === null) return null

  const partesDeLaCompra =
    ultimaCompra === null
      ? []
      : [isoATexto(ultimaCompra.fecha), ultimaCompra.costo === null ? '' : formatearImporte(ultimaCompra.costo, { simbolo: true }), ultimaCompra.proveedor].filter(
          (parte) => parte !== '',
        )

  return (
    <div className="ws-ed-resumen" data-testid="resumen-de-cabecera">
      {stock.length > 0 && (
        <ul className="ws-ed-resumen-stock" aria-label="Stock por sucursal">
          {stock.map((fila) => (
            <li key={fila.idSucursal}>
              <span>{fila.sucursal}</span> <strong>{formatearCantidadDeStock(fila.cantidad)}</strong>
            </li>
          ))}
        </ul>
      )}
      {ultimaCompra !== null && <p className="ws-ed-resumen-compra">Última compra: {partesDeLaCompra.join(' · ')}</p>}
    </div>
  )
}
