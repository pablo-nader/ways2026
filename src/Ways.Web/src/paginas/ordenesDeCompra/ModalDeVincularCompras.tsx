import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../../api/cliente'
import { etiquetaDeEstadoCompra } from '../../api/compras'
import { clienteDeOrdenesDeCompra } from '../../api/ordenesDeCompra'
import type { CompraVinculableAOrden, OrdenVinculadaACompras } from '../../api/tipos'
import { Cargando } from '../../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { Modal } from '../../componentes/Modal'
import { formatearImporte, redondearImporte } from '../../formato/importes'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'

type Props = {
  idOrden: number
  /** Número de la orden, ya resuelto por la pantalla. */
  numero: string
  onCerrar: () => void
  /** Total estimado de la orden, para compararlo con lo elegido; `null` para quien no ve costos. */
  totalDeLaOrden: number | null
  /** Las compras quedaron ligadas: la pantalla cierra el modal y relee el listado. */
  onVinculada: (resultado: OrdenVinculadaACompras) => void
  /** Un rechazo dejó vieja también la orden (pudo anularse): la pantalla relee su listado. */
  onOrdenVieja?: () => void
}

const SIN_COMPRAS: readonly CompraVinculableAOrden[] = []
const SIN_ELEGIDAS: ReadonlySet<number> = new Set()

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
 * Elegir una o varias compras ya cargadas (mismo proveedor y punto de venta, sin orden) para ligarlas a la orden. Mientras la
 * escritura está en vuelo el modal entero queda inerte y no se puede cerrar, así que su respuesta no necesita gate: nada
 * puede reemplazar ni reabrir lo que escribe y no navega. La lectura sí lleva su generación.
 */
export function ModalDeVincularCompras({ idOrden, numero, totalDeLaOrden, onCerrar, onVinculada, onOrdenVieja }: Props) {
  const [compras, setCompras] = useState<CompraVinculableAOrden[] | null>(null)
  const [errorDeLectura, setErrorDeLectura] = useState('')
  const [elegidas, setElegidas] = useState<ReadonlySet<number>>(SIN_ELEGIDAS)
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
        setElegidas((previas) => {
          const vigentes = new Set([...previas].filter((id) => lista.some((c) => c.id === id)))
          return vigentes.size === previas.size ? previas : vigentes
        })
      })
      .catch((e) => {
        if (generacionRef.current !== generacion) return
        // Sin lista vigente no queda nada elegible: las filas viejas no se pueden volver a mandar.
        setCompras(null)
        setElegidas(SIN_ELEGIDAS)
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

  const totalElegido = redondearImporte((compras ?? SIN_COMPRAS).filter((c) => elegidas.has(c.id)).reduce((suma, c) => suma + (c.total ?? 0), 0))

  function alternarElegida(id: number) {
    if (vinculandoRef.current) return
    setElegidas((previas) => {
      const siguientes = new Set(previas)
      if (!siguientes.delete(id)) siguientes.add(id)
      return siguientes
    })
  }

  async function vincular() {
    if (elegidas.size === 0 || vinculandoRef.current) return
    vinculandoRef.current = true
    setVinculando(true)
    setErrorDeEscritura('')
    try {
      const resultado = await clienteDeOrdenesDeCompra.vincularCompras(idOrden, [...elegidas].sort((a, b) => a - b))
      onVinculada(resultado)
    } catch (e) {
      setErrorDeEscritura(e instanceof ErrorApi ? e.message : 'No se pudieron vincular las compras.')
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
      titulo={`Vincular compras a la orden ${numero}`}
      etiquetaCerrar="Cerrar vincular compras"
      tamano="lg"
      ocupado={vinculando}
      onCerrar={onCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={vinculando} onClick={onCerrar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={elegidas.size === 0 || vinculando} onClick={() => void vincular()}>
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
                  <tr key={c.id} onClick={() => alternarElegida(c.id)}>
                    <td className="fw-semibold">{etiqueta}</td>
                    <td>{fechaDeCalendarioATexto(c.fechaComprobante)}</td>
                    <td>{etiquetaDeEstadoCompra(c.estado)}</td>
                    <td className="text-end text-nowrap">{formatearImporte(c.total, { simbolo: true })}</td>
                    <td className="text-end">
                      <input
                        type="checkbox"
                        className="form-check-input"
                        aria-label={`Elegir la compra ${etiqueta}`}
                        checked={elegidas.has(c.id)}
                        disabled={vinculando}
                        // El clic ya alterna la fila entera: sin cortar la burbuja se alternaría dos veces.
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => alternarElegida(c.id)}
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
            {compras.length > 0 && (
              <tfoot>
                <tr className="fw-semibold">
                  <th scope="row" colSpan={3}>
                    Elegidas
                  </th>
                  <td className="text-end text-nowrap">{formatearImporte(totalElegido, { simbolo: true })}</td>
                  <td />
                </tr>
                {totalDeLaOrden !== null && (
                  <tr className="fw-semibold">
                    <th scope="row" colSpan={3}>
                      Total de la orden
                    </th>
                    <td className="text-end text-nowrap">{formatearImporte(totalDeLaOrden, { simbolo: true })}</td>
                    <td />
                  </tr>
                )}
              </tfoot>
            )}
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
