import { useEffect, useRef, useState } from 'react'
import { clienteDeOrdenesDeCompra } from '../../api/ordenesDeCompra'
import { ErrorApi } from '../../api/cliente'
import { etiquetaDeEstadoCompra } from '../../api/compras'
import type { CompraLigadaAOrden } from '../../api/tipos'
import { EnlaceIcono } from '../../componentes/BotonIcono'
import { Cargando } from '../../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { Modal } from '../../componentes/Modal'
import { formatearImporte } from '../../formato/importes'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'

type Props = {
  idOrden: number
  /** Número de la orden, ya resuelto por la pantalla. */
  numero: string
  /** El rol ve importes: si no, la columna de total no se muestra. */
  veCostos: boolean
  onCerrar: () => void
}

const SIN_COMPRAS: readonly CompraLigadaAOrden[] = []

function etiquetaDeCompra(c: CompraLigadaAOrden): string {
  return c.numeroExterno ?? `#${c.id}`
}

const COLUMNAS: ColumnasOrdenables<CompraLigadaAOrden> = {
  numero: { valor: etiquetaDeCompra },
  fecha: { valor: (c) => c.fechaComprobante },
  estado: { valor: (c) => etiquetaDeEstadoCompra(c.estado) },
  total: { valor: (c) => c.total },
}

/** Compras ligadas a una orden, en solo lectura: número (con enlace a la compra en una pestaña nueva), fecha, estado y total. */
export function ModalDeComprasDeLaOrden({ idOrden, numero, veCostos, onCerrar }: Props) {
  const [compras, setCompras] = useState<CompraLigadaAOrden[] | null>(null)
  const [error, setError] = useState('')
  const tokenRef = useRef(0)

  useEffect(() => {
    const token = (tokenRef.current += 1)
    clienteDeOrdenesDeCompra
      .compras(idOrden)
      .then((lista) => {
        if (tokenRef.current === token) setCompras(lista)
      })
      .catch((e) => {
        if (tokenRef.current === token) setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras de la orden.')
      })
    return () => {
      tokenRef.current += 1
    }
  }, [idOrden])

  const { filas, orden, alternar } = useOrdenamiento(compras ?? SIN_COMPRAS, COLUMNAS)
  const columnas = veCostos ? 5 : 4

  return (
    <Modal
      titulo={`Compras de la orden ${numero}`}
      etiquetaCerrar="Cerrar las compras"
      tamano="lg"
      onCerrar={onCerrar}
      pie={
        <button type="button" className="btn btn-outline-secondary" onClick={onCerrar}>
          Cerrar
        </button>
      }
    >
      {error && (
        <div className="alert alert-danger" role="alert">
          {error}
        </div>
      )}
      {!error && compras === null && <Cargando />}
      {compras !== null && (
        <div className="table-responsive">
          <table className="table table-sm align-middle mb-0">
            <thead>
              <tr>
                <EncabezadoOrdenable columna="numero" orden={orden} onAlternar={alternar}>
                  Número
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="fecha" orden={orden} onAlternar={alternar}>
                  Fecha
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="estado" orden={orden} onAlternar={alternar}>
                  Estado
                </EncabezadoOrdenable>
                {veCostos && (
                  <EncabezadoOrdenable columna="total" orden={orden} onAlternar={alternar} className="text-end">
                    Total
                  </EncabezadoOrdenable>
                )}
                <th scope="col" className="text-end">
                  <span className="visually-hidden">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filas.map((c) => {
                const etiqueta = etiquetaDeCompra(c)
                return (
                  <tr key={c.id}>
                    <td className="fw-semibold">{etiqueta}</td>
                    <td>{fechaDeCalendarioATexto(c.fechaComprobante)}</td>
                    <td>{etiquetaDeEstadoCompra(c.estado)}</td>
                    {veCostos && <td className="text-end text-nowrap">{formatearImporte(c.total, { simbolo: true })}</td>}
                    <td className="text-end">
                      <EnlaceIcono
                        icono="detalle"
                        etiqueta={`Ver compra ${etiqueta} en una pestaña nueva`}
                        title="Ver compra"
                        to={`/compras/${c.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    </td>
                  </tr>
                )
              })}
              {compras.length === 0 && (
                <tr>
                  <td colSpan={columnas} className="text-center text-muted py-3">
                    La orden no tiene compras.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
