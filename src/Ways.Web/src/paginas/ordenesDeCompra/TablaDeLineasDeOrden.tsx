import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { formatearCantidadNullable, formatearDesvio, formatearMonedaNullable } from '../../api/ordenesDeCompra'
import { claseDeDesvio, type FilaDeOrden } from './vistaDeOrden'

type Props = {
  filas: FilaDeOrden[]
  /** La orden ya tuvo su recepción: se muestran lo recibido, el faltante, el costo real y el desvío. */
  conRecepcion: boolean
  /** El rol ve importes: sin él no hay costos, descuento ni total. */
  veCostos: boolean
}

const COLUMNAS: ColumnasOrdenables<FilaDeOrden> = {
  detalle: { valor: (f) => f.descripcion },
  pedida: { valor: (f) => f.pedida },
  recibida: { valor: (f) => f.recibida },
  faltante: { valor: (f) => f.faltante },
  costoEstimado: { valor: (f) => f.costoEstimado },
  costoReal: { valor: (f) => f.costoReal },
  desvio: { valor: (f) => f.desvio },
  descuento: { valor: (f) => f.descuentoPorcentaje },
  iva: { valor: (f) => f.porcentajeIva },
  total: { valor: (f) => f.total },
}

/** Líneas de una orden que ya no se edita: lo pedido y, con recepción, lo recibido contra lo estimado. Sin campos de edición. */
export function TablaDeLineasDeOrden({ filas, conRecepcion, veCostos }: Props) {
  const { filas: ordenadas, orden, alternar } = useOrdenamiento(filas, COLUMNAS)
  const encabezado = (columna: keyof typeof COLUMNAS, texto: string, numerica = true) => (
    <EncabezadoOrdenable columna={columna} orden={orden} onAlternar={alternar} className={numerica ? 'text-end' : undefined}>
      {texto}
    </EncabezadoOrdenable>
  )
  const columnas = 3 + (conRecepcion ? 2 : 0) + (veCostos ? 4 + (conRecepcion ? 2 : 0) : 0)

  return (
    <div className="table-responsive">
      <table className="table table-sm table-striped table-bordered align-middle" aria-label="Items de la orden de compra, solo lectura">
        <thead>
          <tr>
            {encabezado('detalle', 'Detalle', false)}
            {encabezado('pedida', 'Pedida')}
            {conRecepcion && encabezado('recibida', 'Recibida')}
            {conRecepcion && encabezado('faltante', 'Faltante')}
            {veCostos && encabezado('costoEstimado', 'Costo estimado')}
            {veCostos && conRecepcion && encabezado('costoReal', 'Costo real')}
            {veCostos && conRecepcion && encabezado('desvio', 'Desvío %')}
            {veCostos && encabezado('descuento', 'Desc. %')}
            {encabezado('iva', 'IVA %')}
            {veCostos && encabezado('total', 'Total')}
          </tr>
        </thead>
        <tbody>
          {ordenadas.map((fila) => (
            <tr key={fila.orden} data-linea={fila.orden}>
              <td>
                {fila.esConcepto && <span className="badge text-bg-secondary me-1">Concepto</span>}
                {fila.descripcion}
              </td>
              <td className="text-end">
                {fila.textoDeBultos !== null && <span className="small text-muted me-2">{fila.textoDeBultos}</span>}
                {formatearCantidadNullable(fila.pedida)}
              </td>
              {conRecepcion && <td className="text-end">{formatearCantidadNullable(fila.recibida)}</td>}
              {conRecepcion && <td className="text-end">{formatearCantidadNullable(fila.faltante)}</td>}
              {veCostos && <td className="text-end">{formatearMonedaNullable(fila.costoEstimado)}</td>}
              {veCostos && conRecepcion && <td className="text-end">{formatearMonedaNullable(fila.costoReal)}</td>}
              {veCostos && conRecepcion && (
                <td className={`text-end ${claseDeDesvio(fila.desvio)}`.trim()} data-celda="desvio">
                  {formatearDesvio(fila.desvio)}
                </td>
              )}
              {veCostos && <td className="text-end">{fila.descuentoPorcentaje === null ? '—' : `${fila.descuentoPorcentaje}%`}</td>}
              <td className="text-end">{fila.porcentajeIva}%</td>
              {veCostos && <td className="text-end">{formatearMonedaNullable(fila.total)}</td>}
            </tr>
          ))}
          {filas.length === 0 && (
            <tr>
              <td colSpan={columnas} className="text-center text-muted py-3">
                La orden no tiene líneas.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
