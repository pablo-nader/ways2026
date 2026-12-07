import { CampoImporte } from '../componentes/CampoImporte'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../componentes/grilla'
import { formatearImporte } from '../formato/importes'

export type FilaDeDesgloseDeIva = {
  idAlicuotaIva: number
  porcentaje: number
  neto: number | null
  iva: number | null
  /** Solo en el editor: lo que sale del neto, para mostrar contra lo impreso. */
  ivaCalculado?: number
  fueraDeTolerancia?: boolean
}

const COLUMNAS: ColumnasOrdenables<FilaDeDesgloseDeIva> = {
  alicuota: { valor: (f) => f.porcentaje },
  neto: { valor: (f) => f.neto },
  iva: { valor: (f) => f.iva },
}

type Props = {
  filas: FilaDeDesgloseDeIva[]
  nombrePorAlicuota: Record<number, string>
  /** Con `onCambiarIva` el IVA de cada alícuota es editable (override de redondeo); sin él, es de
   * solo lectura. */
  onCambiarIva?: (idAlicuotaIva: number, iva: number | null) => void
  disabled?: boolean
}

const peligro = (valor: number | null) => (valor !== null && valor < 0 ? ' text-danger' : '')

function moneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

/** Desglose de IVA de una compra que discrimina IVA: neto e IVA por alícuota. En el editor el IVA
 * se puede corregir para que coincida con el impreso en el comprobante del proveedor cuando el
 * redondeo difiere; el servidor acepta una diferencia de hasta un peso. */
export function DesgloseDeIvaDeCompra({ filas, nombrePorAlicuota, onCambiarIva, disabled = false }: Props) {
  const { filas: ordenadas, orden, alternar } = useOrdenamiento(filas, COLUMNAS)
  // En el editor las filas se editan: conservan el orden de carga y los encabezados no ordenan.
  const ordenable = onCambiarIva === undefined

  if (filas.length === 0) return null

  return (
    <div className="table-responsive mb-3">
      <table className="table table-sm table-bordered align-middle w-auto mb-1" aria-label="Desglose de IVA">
        <thead>
          <tr>
            {ordenable ? (
              <>
                <EncabezadoOrdenable columna="alicuota" orden={orden} onAlternar={alternar}>
                  Alícuota
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="neto" orden={orden} onAlternar={alternar} className="text-end">
                  Neto
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="iva" orden={orden} onAlternar={alternar} className="text-end">
                  IVA
                </EncabezadoOrdenable>
              </>
            ) : (
              <>
                <th>Alícuota</th>
                <th className="text-end">Neto</th>
                <th className="text-end">IVA</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {(ordenable ? ordenadas : filas).map((fila) => {
            const nombre = nombrePorAlicuota[fila.idAlicuotaIva] ?? `${fila.porcentaje}%`
            return (
              <tr key={fila.idAlicuotaIva}>
                <td>{nombre}</td>
                <td className={`text-end${peligro(fila.neto)}`}>{moneda(fila.neto)}</td>
                <td className={`text-end${peligro(fila.iva)}`}>
                  {onCambiarIva && fila.porcentaje !== 0 && fila.iva !== null ? (
                    <>
                      <CampoImporte
                        aria-label={`IVA impreso ${nombre}`}
                        className={`form-control form-control-sm text-end${fila.fueraDeTolerancia ? ' is-invalid' : ''}`}
                        valor={fila.iva}
                        disabled={disabled}
                        onChange={(valor) => onCambiarIva(fila.idAlicuotaIva, valor)}
                      />
                      {fila.fueraDeTolerancia && (
                        <div className="small text-danger">
                          Difiere más de {moneda(1)} del calculado ({moneda(fila.ivaCalculado ?? 0)}).
                        </div>
                      )}
                      {!fila.fueraDeTolerancia && fila.ivaCalculado !== undefined && fila.iva !== fila.ivaCalculado && (
                        <div className="small text-muted">Calculado: {moneda(fila.ivaCalculado)}</div>
                      )}
                    </>
                  ) : (
                    moneda(fila.iva)
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {onCambiarIva && (
        <div className="small text-muted">Corregí el IVA si el comprobante del proveedor redondea distinto.</div>
      )}
    </div>
  )
}
