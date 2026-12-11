import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../../api/cliente'
import { etiquetaDeEstadoCompra } from '../../api/compras'
import { clienteDeOrdenesDeCompra } from '../../api/ordenesDeCompra'
import type { CompraVinculableAOrden, OrdenVinculadaACompra } from '../../api/tipos'
import { Cargando } from '../../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { Modal } from '../../componentes/Modal'
import { formatearImporte } from '../../formato/importes'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'

type Props = {
  idOrden: number
  /** Número de la orden, ya resuelto por la pantalla. */
  numero: string
  onCerrar: () => void
  /** La compra quedó ligada: la pantalla cierra el modal y relee el listado. */
  onVinculada: (resultado: OrdenVinculadaACompra) => void
  /** Un rechazo dejó vieja también la orden (pudo dejar de estar pendiente): la pantalla relee su listado. */
  onOrdenVieja?: () => void
}

const SIN_COMPRAS: readonly CompraVinculableAOrden[] = []

function etiquetaDeCompraVinculable(c: Pick<CompraVinculableAOrden, 'id' | 'numeroExterno' | 'tipoComprobante'>): string {
  return `${c.tipoComprobante} ${c.numeroExterno ?? `#${c.id}`}`
}

const COLUMNAS: ColumnasOrdenables<CompraVinculableAOrden> = {
  comprobante: { valor: etiquetaDeCompraVinculable },
  fecha: { valor: (c) => c.fechaComprobante },
  estado: { valor: (c) => etiquetaDeEstadoCompra(c.estado) },
  total: { valor: (c) => c.total },
}

// Después de estos rechazos la lista que se está viendo quedó vieja: se vuelve a leer. El 503 es un resultado incierto:
// la compra pudo haber quedado ligada.
const RECHAZOS_QUE_ENVEJECEN_LA_LISTA = new Set([404, 409, 503])

/**
 * Elegir una compra ya cargada (mismo proveedor y punto de venta, sin orden) para ligarla a la orden. Mientras la
 * escritura está en vuelo el modal entero queda inerte y no se puede cerrar, así que su respuesta no necesita gate: nada
 * puede reemplazar ni reabrir lo que escribe y no navega. La lectura sí lleva su generación.
 */
export function ModalDeVincularCompra({ idOrden, numero, onCerrar, onVinculada, onOrdenVieja }: Props) {
  const [compras, setCompras] = useState<CompraVinculableAOrden[] | null>(null)
  const [errorDeLectura, setErrorDeLectura] = useState('')
  const [elegida, setElegida] = useState<number | null>(null)
  const [vinculando, setVinculando] = useState(false)
  const [errorDeEscritura, setErrorDeEscritura] = useState('')
  // Cada lectura toma una generación nueva; solo la última en empezar aplica su resultado. Desmontar la invalida.
  const generacionRef = useRef(0)
  // Reentrada síncrona: dos clics en el mismo tick leen el mismo estado del render, la ref no.
  const vinculandoRef = useRef(false)

  const cargar = useCallback(() => {
    const generacion = (generacionRef.current += 1)
    clienteDeOrdenesDeCompra
      .comprasVinculables(idOrden)
      .then((lista) => {
        if (generacionRef.current !== generacion) return
        setErrorDeLectura('')
        setCompras(lista)
        setElegida((previa) => (previa !== null && lista.some((c) => c.id === previa) ? previa : null))
      })
      .catch((e) => {
        if (generacionRef.current !== generacion) return
        // Sin lista vigente no queda nada elegible: las filas viejas no se pueden volver a mandar.
        setCompras(null)
        setElegida(null)
        setErrorDeLectura(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras para vincular.')
      })
  }, [idOrden])

  useEffect(() => {
    cargar()
    return () => {
      generacionRef.current += 1
    }
  }, [cargar])

  const { filas, orden, alternar } = useOrdenamiento(compras ?? SIN_COMPRAS, COLUMNAS)

  async function vincular() {
    if (elegida === null || vinculandoRef.current) return
    vinculandoRef.current = true
    setVinculando(true)
    setErrorDeEscritura('')
    try {
      const resultado = await clienteDeOrdenesDeCompra.vincularCompra(idOrden, elegida)
      onVinculada(resultado)
    } catch (e) {
      setErrorDeEscritura(e instanceof ErrorApi ? e.message : 'No se pudo vincular la compra.')
      if (e instanceof ErrorApi && RECHAZOS_QUE_ENVEJECEN_LA_LISTA.has(e.estado)) {
        cargar()
        onOrdenVieja?.()
      }
    } finally {
      vinculandoRef.current = false
      setVinculando(false)
    }
  }

  return (
    <Modal
      titulo={`Vincular compra a la orden ${numero}`}
      etiquetaCerrar="Cerrar vincular compra"
      tamano="lg"
      ocupado={vinculando}
      onCerrar={onCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={vinculando} onClick={onCerrar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={elegida === null || vinculando} onClick={() => void vincular()}>
            {vinculando ? 'Vinculando…' : 'Vincular'}
          </button>
        </>
      }
    >
      {errorDeLectura && (
        <div className="alert alert-danger" role="alert">
          {errorDeLectura}
        </div>
      )}
      {!errorDeLectura && compras === null && <Cargando />}
      {compras !== null && (
        <div className="table-responsive">
          <table className="table table-sm align-middle mb-0">
            <thead>
              <tr>
                <EncabezadoOrdenable columna="comprobante" orden={orden} onAlternar={alternar}>
                  Comprobante
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="fecha" orden={orden} onAlternar={alternar}>
                  Fecha
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="estado" orden={orden} onAlternar={alternar}>
                  Estado
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="total" orden={orden} onAlternar={alternar} className="text-end">
                  Total
                </EncabezadoOrdenable>
                <th scope="col" className="text-end">
                  <span className="visually-hidden">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filas.map((c) => {
                const etiqueta = etiquetaDeCompraVinculable(c)
                return (
                  <tr key={c.id}>
                    <td className="fw-semibold">{etiqueta}</td>
                    <td>{fechaDeCalendarioATexto(c.fechaComprobante)}</td>
                    <td>{etiquetaDeEstadoCompra(c.estado)}</td>
                    <td className="text-end text-nowrap">{formatearImporte(c.total, { simbolo: true })}</td>
                    <td className="text-end">
                      <input
                        type="radio"
                        className="form-check-input"
                        name="compra-a-vincular"
                        aria-label={`Elegir la compra ${etiqueta}`}
                        checked={elegida === c.id}
                        disabled={vinculando}
                        onChange={() => setElegida(c.id)}
                      />
                    </td>
                  </tr>
                )
              })}
              {compras.length === 0 && (
                <tr>
                  <td colSpan={5} className="text-center text-muted py-3">
                    No hay compras para vincular.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {errorDeEscritura && (
        <div className="alert alert-danger mt-3 mb-0" role="alert">
          {errorDeEscritura}
        </div>
      )}
    </Modal>
  )
}
