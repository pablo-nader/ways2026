import type { PercepcionFormulario } from '../api/compras'
import type { TipoDePercepcion } from '../api/tipos'
import { CampoImporte } from '../componentes/CampoImporte'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../componentes/grilla'
import { formatearImporte } from '../formato/importes'
import '../estilos/compra-editor.css'

const ETIQUETA_DE_PERCEPCION: Record<TipoDePercepcion, string> = {
  iibb: 'Percepción IIBB',
  iva: 'Percepción IVA',
}

const BASE_DE_PERCEPCION: Record<TipoDePercepcion, string> = {
  iibb: 'Neto + impuestos internos',
  iva: 'Neto gravado',
}

const POSICION: Record<TipoDePercepcion, number> = { iva: 0, iibb: 1 }

const COLUMNAS: ColumnasOrdenables<PercepcionFormulario> = {
  percepcion: { valor: (f) => ETIQUETA_DE_PERCEPCION[f.tipo] },
  base: { valor: (f) => f.baseImponible },
  alicuota: { valor: (f) => f.alicuota },
  importe: { valor: (f) => f.importe },
}

type Props = {
  filas: PercepcionFormulario[]
  /** Con `onCambiar` la alícuota y el importe son editables; sin él, todo es de solo lectura. */
  onCambiar?: (tipo: TipoDePercepcion, cambios: Partial<Pick<PercepcionFormulario, 'alicuota' | 'importe'>>) => void
  /** Devuelve una fila "A mano" al cálculo automático. */
  onRecalcular?: (tipo: TipoDePercepcion) => void
  disabled?: boolean
}

function moneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

function porcentaje(valor: number | null): string {
  return valor === null ? '—' : `${String(valor).replace('.', ',')} %`
}

const peligro = (valor: number | null) => (valor !== null && valor < 0 ? ' text-danger' : '')

/** Percepciones del comprobante, IVA primero. La base no se edita. Mientras la fila es automática (`automatica`) la base y el
 * importe se derivan en vivo de las líneas y de la alícuota; si el operador tipea el importe (el que imprimió el proveedor) la
 * fila queda "A mano" y nada la vuelve a pisar hasta "Recalcular". */
export function PercepcionesDeCompra({ filas, onCambiar, onRecalcular, disabled = false }: Props) {
  const fijas = [...filas].sort((a, b) => POSICION[a.tipo] - POSICION[b.tipo])
  const { filas: ordenadas, orden, alternar } = useOrdenamiento(fijas, COLUMNAS)
  const editable = onCambiar !== undefined
  // En el editor las filas son las dos fijas, en su orden: los encabezados no ordenan.
  const ordenable = !editable
  if (filas.length === 0) return null

  return (
    <div className="table-responsive mt-3">
      <table className="table table-sm align-middle mb-0" aria-label="Percepciones">
        <thead>
          <tr>
            {ordenable ? (
              <>
                <EncabezadoOrdenable columna="percepcion" orden={orden} onAlternar={alternar}>
                  Percepción
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="base" orden={orden} onAlternar={alternar} className="text-end">
                  Base
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="alicuota" orden={orden} onAlternar={alternar} className="text-end">
                  Alícuota
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="importe" orden={orden} onAlternar={alternar} className="text-end">
                  Importe
                </EncabezadoOrdenable>
              </>
            ) : (
              <>
                <th>Percepción</th>
                <th className="text-end">Base</th>
                <th className="text-end">Alícuota</th>
                <th className="text-end">Importe</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {(ordenable ? ordenadas : fijas).map((fila) => {
            const etiqueta = ETIQUETA_DE_PERCEPCION[fila.tipo]
            return (
              <tr key={fila.tipo}>
                <td>
                  <span>{etiqueta}</span>
                  <div className="small text-muted">{BASE_DE_PERCEPCION[fila.tipo]}</div>
                </td>
                <td className={`text-end${peligro(fila.baseImponible)}`}>{moneda(fila.baseImponible)}</td>
                {editable ? (
                  <>
                    <td>
                      <div className="input-group input-group-sm flex-nowrap ms-auto compra-celda-alicuota">
                        <CampoImporte
                          aria-label={`Alícuota ${etiqueta}`}
                          className="form-control text-end"
                          decimales={3}
                          decimalesMinimos={0}
                          valor={fila.alicuota}
                          disabled={disabled}
                          onChange={(valor) => onCambiar(fila.tipo, { alicuota: valor })}
                        />
                        <span className="input-group-text" aria-hidden="true">
                          %
                        </span>
                      </div>
                    </td>
                    <td>
                      <CampoImporte
                        aria-label={`Importe ${etiqueta}`}
                        className={`form-control form-control-sm text-end ms-auto compra-celda-importe${peligro(fila.importe)}`}
                        valor={fila.importe}
                        disabled={disabled}
                        onChange={(valor) => onCambiar(fila.tipo, { importe: valor })}
                      />
                      {!fila.automatica && (
                        <div className="text-end text-nowrap">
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
                        </div>
                      )}
                    </td>
                  </>
                ) : (
                  <>
                    <td className="text-end">{porcentaje(fila.alicuota)}</td>
                    <td className={`text-end${peligro(fila.importe)}`}>{moneda(fila.importe)}</td>
                  </>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
