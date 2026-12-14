import { useCallback, useEffect, useRef, useState } from 'react'
import { clienteDeOrdenesDeCompra } from '../../api/ordenesDeCompra'
import { ErrorApi } from '../../api/cliente'
import { etiquetaDeEstadoCompra } from '../../api/compras'
import type { CompraLigadaAOrden } from '../../api/tipos'
import { BotonIcono, EnlaceIcono } from '../../componentes/BotonIcono'
import { Cargando } from '../../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { Modal } from '../../componentes/Modal'
import { toast } from '../../toasts/toasts'
import { formatearImporte } from '../../formato/importes'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'
import { ConfirmacionDeDesvincular } from './ConfirmacionDeDesvincular'

type Props = {
  idOrden: number
  /** Número de la orden, ya resuelto por la pantalla. */
  numero: string
  /** El rol ve importes: si no, la columna de total no se muestra. */
  veCostos: boolean
  puedeEscribir: boolean
  /** Por qué no se puede desvincular ahora; `null` cuando se puede. */
  motivoDeBloqueo?: string | null
  /** Las compras de la orden cambiaron: la pantalla de atrás relee lo suyo. */
  onCambio: () => void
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

/** Compras ligadas a una orden: número, fecha, estado y total, con el enlace a cada compra en una pestaña nueva y, para quien escribe, desvincularla. */
export function ModalDeComprasDeLaOrden({ idOrden, numero, veCostos, puedeEscribir, motivoDeBloqueo = null, onCambio, onCerrar }: Props) {
  const [compras, setCompras] = useState<CompraLigadaAOrden[] | null>(null)
  const [error, setError] = useState('')
  const [aDesvincular, setADesvincular] = useState<{ compra: CompraLigadaAOrden; disparador: HTMLElement } | null>(null)
  const tokenRef = useRef(0)
  const cerrarRef = useRef<HTMLButtonElement>(null)

  const cargar = useCallback(() => {
    const token = (tokenRef.current += 1)
    clienteDeOrdenesDeCompra
      .compras(idOrden)
      .then((lista) => {
        if (tokenRef.current === token) setCompras(lista)
      })
      .catch((e) => {
        if (tokenRef.current === token) setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras de la orden.')
      })
  }, [idOrden])

  useEffect(() => {
    cargar()
    return () => {
      tokenRef.current += 1
    }
  }, [cargar])

  function alDesvincular(idCompra: number) {
    setADesvincular(null)
    // Una relectura en vuelo, pedida antes de esta escritura, traería la compra de vuelta.
    tokenRef.current += 1
    setCompras((prev) => prev?.filter((c) => c.id !== idCompra) ?? null)
    toast.exito('Compra desvinculada')
    onCambio()
  }

  const { filas, orden, alternar } = useOrdenamiento(compras ?? SIN_COMPRAS, COLUMNAS)
  const columnas = veCostos ? 5 : 4

  return (
    <Modal
      titulo={`Compras de la orden ${numero}`}
      etiquetaCerrar="Cerrar las compras"
      tamano="lg"
      onCerrar={onCerrar}
      pie={
        <button type="button" ref={cerrarRef} className="btn btn-outline-secondary" onClick={onCerrar}>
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
                    <td className="text-end text-nowrap">
                      <EnlaceIcono
                        icono="detalle"
                        etiqueta={`Ver compra ${etiqueta} en una pestaña nueva`}
                        title="Ver compra"
                        to={`/compras/${c.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                      {puedeEscribir && c.estado !== 'Anulada' && (
                        <BotonIcono
                          icono="desaplicar"
                          etiqueta={`Desvincular compra ${etiqueta}`}
                          title={motivoDeBloqueo ?? 'Desvincular'}
                          disabled={motivoDeBloqueo !== null}
                          onClick={(e) => setADesvincular({ compra: c, disparador: e.currentTarget })}
                        />
                      )}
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
      {aDesvincular && (
        <ConfirmacionDeDesvincular
          idOrden={idOrden}
          idCompra={aDesvincular.compra.id}
          etiquetaDeCompra={etiquetaDeCompra(aDesvincular.compra)}
          disparador={aDesvincular.disparador}
          regreso={cerrarRef}
          onDesvinculada={() => alDesvincular(aDesvincular.compra.id)}
          onRechazada={() => {
            cargar()
            onCambio()
          }}
          onCancelar={() => setADesvincular(null)}
        />
      )}
    </Modal>
  )
}
