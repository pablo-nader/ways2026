import { useEffect, useRef, useState } from 'react'
import { clienteDePedidosDelDia } from '../api/pedidosDelDia'
import type { EstadoDeOrdenDePedido, LineaDeOrdenDelDia, OrdenDelDia, PedidoDelDia, PedidosDelDia } from '../api/pedidosDelDia'
import { formatearCantidadNullable } from '../api/ordenesDeCompra'
import { ErrorApi } from '../api/cliente'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../componentes/grilla'
import { Modal } from '../componentes/Modal'
import { PagoDePedido } from './PagoDePedido'
import { formatearImporte } from '../formato/importes'
import { fechaLarga, sumarDias, textoDeArticulos, textoDeOrdenDelPedido } from '../paginas/calendario/vistaDelCalendario'

const CLASE_DE_ESTADO: Record<EstadoDeOrdenDePedido, string> = {
  Pendiente: 'ws-badge--info',
  Parcial: 'ws-badge--warn',
  Recibida: 'ws-badge--ok',
  Anulada: 'ws-badge--danger',
}

type Carga = { tipo: 'cargando' } | { tipo: 'error' } | { tipo: 'lista'; datos: PedidosDelDia }

function dinero(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

function InsigniaDeEstado({ estado }: { estado: EstadoDeOrdenDePedido }) {
  return <span className={`ws-badge ${CLASE_DE_ESTADO[estado]}`}>{estado}</span>
}

function FilaDeProveedor({ pedido, alAbrir }: { pedido: PedidoDelDia; alAbrir: (pedido: PedidoDelDia) => void }) {
  const { orden } = pedido

  if (orden === null) {
    return (
      <li className="ws-pedido ws-pedido--sin-orden">
        <span className="fw-semibold flex-grow-1">{pedido.proveedor}</span>
        <span className="ws-badge">{pedido.sinPedido ? 'Sin pedido' : 'Por hacer'}</span>
        <span className="ws-pedido__relleno" aria-hidden="true" />
      </li>
    )
  }

  return (
    <li>
      <button type="button" className="ws-pedido" onClick={() => alAbrir(pedido)}>
        <span className="flex-grow-1">
          <span className="d-block fw-semibold">{pedido.proveedor}</span>
          <small className="d-block text-body-secondary">
            {textoDeOrdenDelPedido(pedido, orden)} · {textoDeArticulos(orden.lineas.length)}
          </small>
        </span>
        {orden.pagado !== null && <span className="ws-badge ws-badge--brand">Pagado</span>}
        <InsigniaDeEstado estado={orden.estado} />
        <span className="ws-pedido__total">{dinero(orden.total)}</span>
        <svg
          className="ws-pedido__chevron"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>
    </li>
  )
}

const COLUMNAS_DE_LINEAS: ColumnasOrdenables<LineaDeOrdenDelDia> = {
  articulo: { valor: (l) => l.descripcion },
  bultos: { valor: (l) => (l.unidadesPorBulto === null ? null : l.bultos) },
  unidades: { valor: (l) => l.unidades },
  costoFinal: { valor: (l) => l.costoFinal },
  subtotal: { valor: (l) => l.subtotal },
}

function mensajeDeErrorDeMarca(error: unknown): string {
  return error instanceof ErrorApi ? error.message : 'Sin conexión con el servidor.'
}

const CODIGOS_DE_CONFLICTO_DE_MARCA = ['orden_anulada', 'orden_ya_recibida', 'orden_no_marcada']

function textoDelBotonDeMarca(ocupado: boolean, desmarca: boolean): string {
  if (ocupado) return desmarca ? 'Desmarcando…' : 'Marcando…'
  return desmarca ? 'Desmarcar recibido' : 'Marcar recibido'
}

function ModalDeOrden({
  pedido,
  orden,
  alCerrar,
  alActualizar,
  alConflicto,
}: {
  pedido: PedidoDelDia
  orden: OrdenDelDia
  alCerrar: () => void
  alActualizar: (orden: OrdenDelDia) => void
  /** Otro cajero o el admin cambió la orden: la pantalla relee el día y trae la orden vigente. */
  alConflicto: (idOrden: number, mensaje: string) => void
}) {
  const { filas, orden: ordenDeLineas, alternar } = useOrdenamiento(orden.lineas, COLUMNAS_DE_LINEAS)
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pagando, setPagando] = useState(false)
  const enVueloRef = useRef(false)

  const desmarca = orden.recibidaManual
  const ofrecerMarca = desmarca || (orden.estado !== 'Recibida' && orden.estado !== 'Anulada')

  const escribirMarca = async () => {
    if (enVueloRef.current) return
    enVueloRef.current = true
    setOcupado(true)
    setError(null)
    try {
      const actualizada = desmarca
        ? await clienteDePedidosDelDia.desmarcarRecibida(orden.id)
        : await clienteDePedidosDelDia.marcarRecibida(orden.id)
      alActualizar(actualizada)
    } catch (e) {
      setError(mensajeDeErrorDeMarca(e))
      if (e instanceof ErrorApi && e.estado === 409 && CODIGOS_DE_CONFLICTO_DE_MARCA.includes(e.codigo)) alConflicto(orden.id, e.message)
    } finally {
      enVueloRef.current = false
      setOcupado(false)
    }
  }

  if (pagando) {
    return (
      <PagoDePedido
        pedido={pedido}
        orden={orden}
        alVolver={() => setPagando(false)}
        alCerrar={alCerrar}
        alPagar={(pagada) => {
          alActualizar(pagada)
          setPagando(false)
        }}
        alConflicto={(mensaje) => {
          setError(mensaje)
          setPagando(false)
          alConflicto(orden.id, mensaje)
        }}
      />
    )
  }

  const ofrecerPago = orden.pagado === null && orden.estado !== 'Anulada'

  return (
    <Modal
      titulo={pedido.proveedor}
      subtitulo={
        <span className="d-inline-flex align-items-center gap-2">
          {textoDeOrdenDelPedido(pedido, orden)}
          <InsigniaDeEstado estado={orden.estado} />
          {orden.pagado !== null && <span className="ws-badge ws-badge--brand">Pagado {dinero(orden.pagado)}</span>}
        </span>
      }
      tamano="lg"
      clase="ws-pedidos-modal"
      desplazable
      ocupado={ocupado}
      etiquetaCerrar="Cerrar ventana"
      onCerrar={alCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary btn-lg" disabled={ocupado} onClick={alCerrar}>
            Cerrar
          </button>
          {ofrecerMarca && (
            <button type="button" className="btn btn-outline-secondary btn-lg" disabled={ocupado} onClick={escribirMarca}>
              {textoDelBotonDeMarca(ocupado, desmarca)}
            </button>
          )}
          {ofrecerPago && (
            <button type="button" className="btn btn-primary btn-lg" disabled={ocupado} onClick={() => setPagando(true)}>
              Pagar
            </button>
          )}
        </>
      }
    >
      {error !== null && (
        <div className="alert alert-danger" role="alert">
          {error}
        </div>
      )}
      <div className="table-responsive">
        <table className="table align-middle mb-0">
          <thead>
            <tr>
              <EncabezadoOrdenable columna="articulo" orden={ordenDeLineas} onAlternar={alternar}>
                Artículo
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="bultos" orden={ordenDeLineas} onAlternar={alternar} className="text-end">
                Bultos
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="unidades" orden={ordenDeLineas} onAlternar={alternar} className="text-end">
                Unidades
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="costoFinal" orden={ordenDeLineas} onAlternar={alternar} className="text-end">
                Costo final
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="subtotal" orden={ordenDeLineas} onAlternar={alternar} className="text-end">
                Subtotal
              </EncabezadoOrdenable>
            </tr>
          </thead>
          <tbody>
            {filas.map((linea, indice) => (
              <tr key={indice}>
                <td>
                  <span className="d-block">{linea.descripcion}</span>
                  {linea.codigo !== null && <small className="d-block text-body-secondary">{linea.codigo}</small>}
                </td>
                <td className="text-end text-nowrap">
                  {linea.bultos === null || linea.unidadesPorBulto === null
                    ? '—'
                    : `${formatearCantidadNullable(linea.bultos)} × ${formatearCantidadNullable(linea.unidadesPorBulto)}`}
                </td>
                <td className="text-end">{formatearCantidadNullable(linea.unidades)}</td>
                <td className="text-end text-nowrap">{dinero(linea.costoFinal)}</td>
                <td className="text-end text-nowrap">{dinero(linea.subtotal)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={4}>
                Total
              </th>
              <td className="text-end fw-semibold text-nowrap">{dinero(orden.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Modal>
  )
}

/** Los proveedores cuyo día de pedido es el elegido, con su orden de compra a costo final. Solo lectura y con conexión. */
export function PantallaDePedidos() {
  // `null`: hoy según el servidor, que es quien conoce la zona del punto de venta.
  const [fecha, setFecha] = useState<string | null>(null)
  const [hoy, setHoy] = useState<string | null>(null)
  const [carga, setCarga] = useState<Carga>({ tipo: 'cargando' })
  const [version, setVersion] = useState(0)
  const [abierto, setAbierto] = useState<PedidoDelDia | null>(null)
  // Generación de lecturas: cambiar de día, reintentar, desmontar y cada lectura nueva invalidan la anterior.
  const generacionRef = useRef(0)
  // Mensaje del servidor cuando la orden abierta desapareció del día (anulada) y el modal ya no puede mostrarlo.
  const [aviso, setAviso] = useState<string | null>(null)
  // Espejo de `abierto` para que una relectura tardía sepa qué orden muestra el modal en el momento en que aterriza.
  const abiertoRef = useRef<PedidoDelDia | null>(null)
  useEffect(() => {
    abiertoRef.current = abierto
  }, [abierto])

  useEffect(() => {
    const token = ++generacionRef.current
    clienteDePedidosDelDia.obtener(fecha).then(
      (datos) => {
        if (generacionRef.current !== token) return
        setHoy(datos.hoy)
        setCarga({ tipo: 'lista', datos })
      },
      () => {
        if (generacionRef.current !== token) return
        setCarga({ tipo: 'error' })
      },
    )
    return () => {
      generacionRef.current++
    }
  }, [fecha, version])

  // Relee el día tras un 409 por un cambio ajeno. Si la orden ya no está (anulada), cierra el modal y deja el mensaje en pantalla;
  // si la relectura falla, cierra el modal y muestra el error de lectura para no ofrecer acciones sobre una orden vieja.
  const refrescarDia = (idOrden: number, mensaje: string) => {
    const token = ++generacionRef.current
    clienteDePedidosDelDia.obtener(fecha).then(
      (datos) => {
        if (generacionRef.current !== token) return
        setHoy(datos.hoy)
        setCarga({ tipo: 'lista', datos })
        const vigente = datos.proveedores.find((p) => p.orden !== null && p.orden.id === idOrden)
        if (vigente === undefined && abiertoRef.current?.orden?.id === idOrden) setAviso(mensaje)
        setAbierto((actual) => (actual?.orden?.id === idOrden ? (vigente ?? null) : actual))
      },
      () => {
        if (generacionRef.current !== token) return
        setAbierto(null)
        setCarga({ tipo: 'error' })
      },
    )
  }

  const irA = (nueva: string | null) => {
    generacionRef.current++
    setAbierto(null)
    setAviso(null)
    setCarga({ tipo: 'cargando' })
    if (nueva === fecha) setVersion((v) => v + 1)
    else setFecha(nueva)
  }

  const reintentar = () => {
    setCarga({ tipo: 'cargando' })
    setVersion((v) => v + 1)
  }

  // Reemplaza la orden por id en la lista y en el modal abierto; si el día cambió mientras tanto no coincide con nada y no escribe.
  const actualizarOrden = (actualizada: OrdenDelDia) => {
    // Una escritura exitosa es más nueva que cualquier relectura en vuelo: se descarta su instantánea.
    generacionRef.current++
    setCarga((actual) =>
      actual.tipo === 'lista'
        ? {
            tipo: 'lista',
            datos: {
              ...actual.datos,
              proveedores: actual.datos.proveedores.map((p) => (p.orden?.id === actualizada.id ? { ...p, orden: actualizada } : p)),
            },
          }
        : actual,
    )
    setAbierto((actual) => (actual?.orden?.id === actualizada.id ? { ...actual, orden: actualizada } : actual))
  }

  const mostrada = fecha ?? (carga.tipo === 'lista' ? carga.datos.fecha : hoy)
  const base = fecha ?? hoy

  return (
    <div className="container-fluid py-4 ws-pedidos">
      <div className="d-flex align-items-center flex-wrap gap-3 mb-3">
        <h1 className="ws-pedidos__titulo">Pedidos</h1>
        {mostrada !== null && <span className="text-body-secondary">{fechaLarga(mostrada)}</span>}
        <div className="d-flex gap-2 ms-auto" role="group" aria-label="Día">
          <button
            type="button"
            className="btn btn-outline-secondary ws-pedidos__boton"
            aria-label="Día anterior"
            disabled={base === null}
            onClick={() => base !== null && irA(sumarDias(base, -1))}
          >
            ‹
          </button>
          <button type="button" className="btn btn-outline-secondary ws-pedidos__boton" onClick={() => irA(null)}>
            Hoy
          </button>
          <button
            type="button"
            className="btn btn-outline-secondary ws-pedidos__boton"
            aria-label="Día siguiente"
            disabled={base === null}
            onClick={() => base !== null && irA(sumarDias(base, 1))}
          >
            ›
          </button>
        </div>
      </div>

      {aviso !== null && (
        <div className="alert alert-danger alert-dismissible" role="alert">
          {aviso}
          <button type="button" className="btn-close" aria-label="Cerrar aviso" onClick={() => setAviso(null)} />
        </div>
      )}

      {carga.tipo === 'cargando' && <Cargando />}

      {carga.tipo === 'error' && (
        <div className="alert alert-danger d-flex align-items-center justify-content-between gap-3" role="alert">
          No se pudieron cargar los pedidos.
          <button type="button" className="btn btn-outline-danger" onClick={reintentar}>
            Reintentar
          </button>
        </div>
      )}

      {carga.tipo === 'lista' &&
        (carga.datos.proveedores.length === 0 ? (
          <Box>
            <p className="text-center text-body-secondary mb-0">Sin proveedores</p>
          </Box>
        ) : (
          <ul className="list-unstyled d-grid gap-2 mb-0" aria-label="Proveedores">
            {carga.datos.proveedores.map((pedido) => (
              <FilaDeProveedor
                key={`${pedido.idProveedor}-${pedido.fechaEntrega}`}
                pedido={pedido}
                alAbrir={(p) => {
                  setAviso(null)
                  setAbierto(p)
                }}
              />
            ))}
          </ul>
        ))}

      {abierto?.orden && (
        <ModalDeOrden
          pedido={abierto}
          orden={abierto.orden}
          alCerrar={() => setAbierto(null)}
          alActualizar={actualizarOrden}
          alConflicto={refrescarDia}
        />
      )}
    </div>
  )
}
