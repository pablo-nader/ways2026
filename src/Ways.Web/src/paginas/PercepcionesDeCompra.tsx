import type { PercepcionFormulario } from '../api/compras'
import type { TipoDePercepcion } from '../api/tipos'
import { CampoImporte } from '../componentes/CampoImporte'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../componentes/grilla'
import { formatearImporte } from '../formato/importes'

const ETIQUETA_DE_PERCEPCION: Record<TipoDePercepcion, string> = {
  iibb: 'Percepción IIBB',
  iva: 'Percepción IVA',
}

const COLUMNAS: ColumnasOrdenables<PercepcionFormulario> = {
  percepcion: { valor: (f) => ETIQUETA_DE_PERCEPCION[f.tipo] },
  base: { valor: (f) => f.baseImponible },
  alicuota: { valor: (f) => f.alicuota },
  importe: { valor: (f) => f.importe },
}

type Props = {
  filas: PercepcionFormulario[]
  /** Con `onCambiar` las filas son editables; sin él, de solo lectura. */
  onCambiar?: (tipo: TipoDePercepcion, cambios: Partial<Pick<PercepcionFormulario, 'baseImponible' | 'alicuota' | 'importe'>>) => void
  /** Devuelve una fila "A mano" al cálculo automático. */
  onRecalcular?: (tipo: TipoDePercepcion) => void
  disabled?: boolean
}

function moneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

const peligro = (valor: number | null) => (valor !== null && valor < 0 ? ' text-danger' : '')

/** Percepciones del comprobante: base imponible, alícuota e importe por impuesto. Mientras la fila es automática
 * (`automatica`) la base y el importe se derivan en vivo de las líneas y de la alícuota; si el operador tipea la base o el
 * importe (el que imprimió el proveedor) la fila queda "A mano" y nada la vuelve a pisar hasta "Recalcular". */
export function PercepcionesDeCompra({ filas, onCambiar, onRecalcular, disabled = false }: Props) {
  const { filas: ordenadas, orden, alternar } = useOrdenamiento(filas, COLUMNAS)
  const editable = onCambiar !== undefined
  // En el editor las filas son las dos fijas, en su orden: los encabezados no ordenan.
  const ordenable = !editable
  if (filas.length === 0) return null

  return (
    <div className="mb-3">
      <div className="table-responsive">
        <table className="table table-sm table-bordered align-middle w-auto mb-1" aria-label="Percepciones">
          <thead>
            <tr>
              {ordenable ? (
                <>
                  <EncabezadoOrdenable columna="percepcion" orden={orden} onAlternar={alternar}>
                    Percepción
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="base" orden={orden} onAlternar={alternar} className="text-end">
                    Base imponible
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="alicuota" orden={orden} onAlternar={alternar} className="text-end">
                    Alícuota %
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="importe" orden={orden} onAlternar={alternar} className="text-end">
                    Importe
                  </EncabezadoOrdenable>
                </>
              ) : (
                <>
                  <th>Percepción</th>
                  <th className="text-end">Base imponible</th>
                  <th className="text-end">Alícuota %</th>
                  <th className="text-end">Importe</th>
                </>
              )}
              {editable && <th></th>}
            </tr>
          </thead>
          <tbody>
            {(ordenable ? ordenadas : filas).map((fila) => {
              const etiqueta = ETIQUETA_DE_PERCEPCION[fila.tipo]
              return (
                <tr key={fila.tipo}>
                  <td>{etiqueta}</td>
                  {editable ? (
                    <>
                      <td>
                        <CampoImporte
                          aria-label={`Base imponible ${etiqueta}`}
                          className={`form-control form-control-sm text-end${peligro(fila.baseImponible)}`}
                          valor={fila.baseImponible}
                          disabled={disabled}
                          onChange={(valor) => onCambiar(fila.tipo, { baseImponible: valor })}
                        />
                      </td>
                      <td>
                        <CampoImporte
                          aria-label={`Alícuota ${etiqueta}`}
                          className="form-control form-control-sm text-end"
                          decimales={3}
                          valor={fila.alicuota}
                          disabled={disabled}
                          onChange={(valor) => onCambiar(fila.tipo, { alicuota: valor })}
                        />
                      </td>
                      <td>
                        <CampoImporte
                          aria-label={`Importe ${etiqueta}`}
                          className={`form-control form-control-sm text-end${peligro(fila.importe)}`}
                          valor={fila.importe}
                          disabled={disabled}
                          onChange={(valor) => onCambiar(fila.tipo, { importe: valor })}
                        />
                      </td>
                      <td className="text-nowrap">
                        {!fila.automatica && (
                          <>
                            <span className="small text-muted">A mano</span>
                            <span className="small text-muted"> · </span>
                            <button
                              type="button"
                              className="btn btn-link btn-sm p-0 align-baseline"
                              aria-label={`Recalcular ${etiqueta}`}
                              disabled={disabled}
                              onClick={() => onRecalcular?.(fila.tipo)}
                            >
                              Recalcular
                            </button>
                          </>
                        )}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className={`text-end${peligro(fila.baseImponible)}`}>{moneda(fila.baseImponible)}</td>
                      <td className="text-end">{fila.alicuota === null ? '—' : `${fila.alicuota}%`}</td>
                      <td className={`text-end${peligro(fila.importe)}`}>{moneda(fila.importe)}</td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
