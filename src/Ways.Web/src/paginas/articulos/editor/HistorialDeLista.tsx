import { useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../../../api/cliente'
import { clienteDePrecios } from '../../../api/precios'
import type { HistorialDePrecio } from '../../../api/tipos'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../../componentes/grilla'
import { fechaHoraATexto } from '../../../formato/fechas'
import { formatearImporte } from '../../../formato/importes'

const SIN_FIN = new Date('9999-12-31T00:00:00Z')

const COLUMNAS: ColumnasOrdenables<HistorialDePrecio> = {
  precio: { valor: (h) => h.precio },
  desde: { valor: (h) => new Date(h.vigenteDesde) },
  hasta: { valor: (h) => (h.vigenteHasta === null ? SIN_FIN : new Date(h.vigenteHasta)) },
}

type Props = {
  idArticulo: number
  idLista: number
  /** Cambia cuando el artículo se vuelve a leer: el historial se relee. */
  recarga: number
  /** El precio programado se cancela al guardar: no es una escritura inmediata. */
  cancelado: boolean
  onCancelar: () => void
  onDeshacer: () => void
}

/**
 * El historial de una lista fija, debajo de su fila: el precio programado pendiente (si lo hay, con "Cancelar") y la tabla de
 * lo que rigió. Cancelar el programado solo lo anota: se escribe con el Guardar del editor. La lectura lleva token: la respuesta
 * de una lista o un artículo que ya no es el que está abierto no se aplica.
 */
export function HistorialDeLista({ idArticulo, idLista, recarga, cancelado, onCancelar, onDeshacer }: Props) {
  const [historial, setHistorial] = useState<HistorialDePrecio[] | null>(null)
  const [error, setError] = useState('')
  const tokenRef = useRef(0)

  useEffect(() => {
    const token = (tokenRef.current += 1)
    setHistorial(null)
    setError('')
    clienteDePrecios
      .historial(idArticulo, idLista)
      .then((lectura) => {
        if (tokenRef.current === token) setHistorial(lectura)
      })
      .catch((e: unknown) => {
        if (tokenRef.current === token) setError(e instanceof ErrorApi ? e.message : 'No se pudo cargar el historial.')
      })
    return () => {
      tokenRef.current += 1
    }
  }, [idArticulo, idLista, recarga])

  const ahora = new Date()
  const pendiente = historial?.find((h) => h.vigenteHasta === null && new Date(h.vigenteDesde) > ahora) ?? null
  const filas = historial === null ? [] : historial.filter((h) => h !== pendiente)
  const { filas: ordenadas, orden, alternar } = useOrdenamiento(filas, COLUMNAS)

  return (
    <div className="ws-ed-historial">
      {error && (
        <div className="text-danger small" role="alert">
          {error}
        </div>
      )}
      {historial === null && !error && <div className="text-body-secondary small">Cargando historial…</div>}
      {pendiente !== null && (
        <div className="ws-ed-programado">
          <span className="ws-ed-pildora-info">Programado</span>
          <span className="fw-semibold">
            {formatearImporte(pendiente.precio, { simbolo: true })} desde {fechaHoraATexto(pendiente.vigenteDesde)}
          </span>
          {cancelado ? (
            <>
              <span className="text-body-secondary">Se cancela al guardar</span>
              <button type="button" className="btn btn-link btn-sm p-0" onClick={onDeshacer}>
                No cancelar
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-link btn-sm p-0" onClick={onCancelar}>
              Cancelar
            </button>
          )}
        </div>
      )}
      {historial !== null && (
        <table className="table table-sm ws-ed-tabla-historial mb-0">
          <thead>
            <tr>
              <EncabezadoOrdenable columna="precio" orden={orden} onAlternar={alternar}>
                Precio
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="desde" orden={orden} onAlternar={alternar}>
                Desde
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="hasta" orden={orden} onAlternar={alternar}>
                Hasta
              </EncabezadoOrdenable>
            </tr>
          </thead>
          <tbody>
            {ordenadas.map((h) => (
              <tr key={h.id}>
                <td className="fw-semibold">{formatearImporte(h.precio, { simbolo: true })}</td>
                <td className="text-body-secondary">{fechaHoraATexto(h.vigenteDesde)}</td>
                <td className="text-body-secondary">{h.vigenteHasta === null ? 'Vigente' : fechaHoraATexto(h.vigenteHasta)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
