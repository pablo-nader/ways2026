import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import {
  clienteDeCalendarioDePedidos,
  type CalendarioDePedidosSemanal,
  type DiaDelCalendario,
  type EntregaDelCalendario,
  type PedidoDelCalendario,
} from '../api/calendarioDePedidos'
import { ErrorApi } from '../api/cliente'
import { puedeGestionarCatalogos } from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { Icono } from '../componentes/BotonIcono'
import { Cargando } from '../componentes/Cargando'
import { useRevisionAlVolver } from '../componentes/useRevisionAlVolver'
import { useIdDePuntoVentaDeSesion } from '../puntoVenta/useIdDePuntoVentaDeSesion'
import {
  agruparPorProveedor,
  diaDeLaSemana,
  estadoDeEntrega,
  estadoDePedido,
  etiquetaDeOrdenDelCalendario,
  importeDelCalendario,
  nombreCortoDeDia,
  nombreLargoDeDia,
  numeroDeDia,
  sugeridosDelDia,
  sumarDias,
  textoDeLaEntrega,
  textoDeLaMarca,
  textoDelPedido,
  textoDeRango,
} from './calendario/vistaDelCalendario'

/** El editor descarta una fecha de entrega pasada: la orden no contaría para ese pedido y se podría crear repetida. */
function seOfreceCrear(puedeCrear: boolean, fechaEntrega: string, hoy: string): boolean {
  return puedeCrear && fechaEntrega >= hoy
}

/** La orden nueva toma proveedor, fecha de entrega y día de pedido de `location.state` (ver `precargaDeOrden`). */
function ordenNueva(idProveedor: number, fechaEsperada: string, fechaPedido: string) {
  return { to: '/ordenes-compra/nueva', state: { idProveedor, fechaEsperada, fechaPedido } }
}

function ContenidoDeChip({ icono, titulo, detalle }: { icono: ReactNode; titulo: string; detalle: string }) {
  return (
    <>
      <span className="ws-chip-titulo">
        {icono}
        {titulo}
      </span>
      <span className="ws-chip-detalle">{detalle}</span>
    </>
  )
}

function ChipDePedido({ pedido, fecha, hoy, puedeCrear }: { pedido: PedidoDelCalendario; fecha: string; hoy: string; puedeCrear: boolean }) {
  const estado = estadoDePedido(pedido, fecha, hoy)
  const entrega = textoDelPedido(pedido)
  const verbo = pedido.seCompraPersonalmente ? 'Comprar a' : 'Pedir a'

  if (pedido.orden !== null) {
    const numero = etiquetaDeOrdenDelCalendario(pedido.orden)
    return (
      <Link className="ws-chip ws-chip-hecho" to={`/ordenes-compra/${pedido.orden.id}`} aria-label={`Pedido a ${pedido.proveedor} hecho: ${numero}, ${entrega}`}>
        <ContenidoDeChip icono={<Icono icono="listo" />} titulo={pedido.proveedor} detalle={`${numero} · ${entrega}`} />
      </Link>
    )
  }

  if (pedido.sinPedido !== null) {
    return (
      <div className="ws-chip ws-chip-hecho ws-cal-sin-pedido" title={textoDeLaMarca(pedido.sinPedido)}>
        <ContenidoDeChip icono={null} titulo={pedido.proveedor} detalle="sin pedido" />
      </div>
    )
  }

  const vencido = estado === 'vencido'
  const clase = `ws-chip ${vencido ? 'ws-chip-vencido' : 'ws-chip-porhacer'}`
  const contenido = <ContenidoDeChip icono={<Icono icono="agregar" />} titulo={pedido.proveedor} detalle={vencido ? `${entrega} · vencido` : entrega} />

  if (!seOfreceCrear(puedeCrear, pedido.fechaEntrega, hoy)) return <div className={clase}>{contenido}</div>

  return (
    <Link className={clase} {...ordenNueva(pedido.idProveedor, pedido.fechaEntrega, fecha)} aria-label={`${verbo} ${pedido.proveedor}, ${entrega}${vencido ? ', vencido' : ''}`}>
      {contenido}
    </Link>
  )
}

function ChipDeEntrega({ entrega, fecha, hoy }: { entrega: EntregaDelCalendario; fecha: string; hoy: string }) {
  const proveedor = entrega.proveedor ?? 'Sin proveedor'
  const detalle = textoDeLaEntrega(entrega, fecha, hoy)
  return (
    <Link className={`ws-chip ws-chip-${estadoDeEntrega(entrega, fecha, hoy)}`} to={`/ordenes-compra/${entrega.id}`} aria-label={`Entrega de ${proveedor}: ${detalle}`}>
      <ContenidoDeChip icono={<Icono icono="recepcion" />} titulo={proveedor} detalle={detalle} />
    </Link>
  )
}

type PropsDeColumna = { dia: DiaDelCalendario; hoy: string; elegido: boolean; puedeCrear: boolean; alElegir: () => void }

function ColumnaDelDia({ dia, hoy, elegido, puedeCrear, alElegir }: PropsDeColumna) {
  const nombre = `${nombreLargoDeDia(dia.fecha)} ${numeroDeDia(dia.fecha)}`
  const clases = ['ws-cal-dia', dia.fecha === hoy && 'ws-cal-dia-hoy', dia.fecha < hoy && 'ws-cal-dia-pasado', elegido && 'ws-cal-dia-elegido']

  return (
    <div className={clases.filter(Boolean).join(' ')} role="group" aria-label={nombre}>
      <button type="button" className="ws-cal-cabecera" aria-pressed={elegido} aria-current={dia.fecha === hoy ? 'date' : undefined} aria-label={`Ver pedidos del ${nombre}`} onClick={alElegir}>
        <span className="ws-cal-nombre">{nombreCortoDeDia(dia.fecha)}</span>
        <span className="ws-cal-numero">{numeroDeDia(dia.fecha)}</span>
      </button>
      <div className="ws-cal-chips">
        {dia.pedidos.map((pedido) => (
          <ChipDePedido key={`${pedido.idProveedor}-${pedido.fechaEntrega}`} pedido={pedido} fecha={dia.fecha} hoy={hoy} puedeCrear={puedeCrear} />
        ))}
        {dia.entregas.map((entrega) => (
          <ChipDeEntrega key={entrega.id} entrega={entrega} fecha={dia.fecha} hoy={hoy} />
        ))}
      </div>
      {dia.aPagar !== null && (
        <div className="ws-cal-apagar">
          <span className="ws-cal-apagar-etiqueta">A pagar</span>
          <span className={dia.aPagar === 0 ? 'ws-cal-importe' : 'ws-cal-importe ws-cal-importe-debe'}>{importeDelCalendario(dia.aPagar)}</span>
        </div>
      )}
    </div>
  )
}

type PropsDePanel = {
  semana: CalendarioDePedidosSemanal
  dia: DiaDelCalendario
  puedeCrear: boolean
  /** Marcar y desmarcar piden un punto de venta: sin uno elegido solo se ve la marca. */
  puedeMarcar: boolean
  escribiendo: boolean
  falloDeEscritura: string
  alCambiarMarca: (idProveedor: number, marcar: boolean) => void
}

function PanelDelDia({ semana, dia, puedeCrear, puedeMarcar, escribiendo, falloDeEscritura, alCambiarMarca }: PropsDePanel) {
  const grupos = agruparPorProveedor(sugeridosDelDia(dia, semana.proveedoresDeCualquierDia))

  return (
    <aside className="ws-cal-panel" aria-labelledby="ws-cal-panel-titulo">
      <h2 id="ws-cal-panel-titulo">
        Pedidos del {nombreLargoDeDia(dia.fecha)} {numeroDeDia(dia.fecha)}
      </h2>
      {falloDeEscritura && (
        <div className="alert alert-danger py-1 px-2 mb-0" role="alert">
          {falloDeEscritura}
        </div>
      )}
      {grupos.map((grupo) => (
        <div className="d-flex flex-column gap-1" key={grupo.sugeridos[0].clave}>
          {grupo.sugeridos.map((sugerido) => (
            <div className={grupo.estado === 'sinPedido' ? 'ws-cal-sugerido ws-cal-sin-pedido' : 'ws-cal-sugerido'} key={sugerido.clave}>
              <span className="ws-cal-sugerido-datos">
                <span className="ws-cal-sugerido-proveedor">{sugerido.proveedor}</span>
                <span className="ws-cal-sugerido-detalle">{sugerido.detalle}</span>
              </span>
              {sugerido.orden !== null ? (
                <Link className="ws-cal-sugerido-orden" to={`/ordenes-compra/${sugerido.orden.id}`}>
                  <Icono icono="listo" />
                  {etiquetaDeOrdenDelCalendario(sugerido.orden)}
                </Link>
              ) : (
                grupo.estado !== 'sinPedido' &&
                seOfreceCrear(puedeCrear, sugerido.fechaEntrega, semana.hoy) && (
                  <Link className="btn btn-sm btn-primary flex-shrink-0" {...ordenNueva(sugerido.idProveedor, sugerido.fechaEntrega, dia.fecha)} aria-label={`Crear orden para ${sugerido.proveedor}`}>
                    Crear orden
                  </Link>
                )
              )}
            </div>
          ))}
          {grupo.marcable && grupo.sinPedido !== null && (
            <div className="d-flex align-items-center justify-content-end gap-2">
              <span className="badge text-bg-secondary" title={textoDeLaMarca(grupo.sinPedido)}>
                Sin pedido
              </span>
              {puedeMarcar && (
                <button type="button" className="btn btn-sm btn-outline-secondary" disabled={escribiendo} aria-label={`Desmarcar sin pedido de ${grupo.proveedor}`} onClick={() => alCambiarMarca(grupo.idProveedor, false)}>
                  Desmarcar
                </button>
              )}
            </div>
          )}
          {grupo.marcable && grupo.estado === 'porHacer' && puedeMarcar && (
            <div className="d-flex justify-content-end">
              <button type="button" className="btn btn-sm btn-outline-secondary" disabled={escribiendo} aria-label={`Marcar sin pedido a ${grupo.proveedor}`} onClick={() => alCambiarMarca(grupo.idProveedor, true)}>
                Sin pedido
              </button>
            </div>
          )}
        </div>
      ))}
      {grupos.length === 0 && <span className="text-muted">Sin pedidos para este día.</span>}
    </aside>
  )
}

type Lectura = { clave: string; semana: CalendarioDePedidosSemanal | null; error: string }

export function PedidosYEntregas() {
  const { usuario } = useAuth()
  const puedeCrear = usuario !== null && puedeGestionarCatalogos(usuario.rolId)
  const idPuntoVenta = useIdDePuntoVentaDeSesion()

  /** Lunes de la semana pedida; `null` es la actual, que la decide el servidor. */
  const [fecha, setFecha] = useState<string | null>(null)
  /** Columna elegida (0 lunes); `null` es la de hoy. */
  const [indiceElegido, setIndiceElegido] = useState<number | null>(null)
  const [intento, setIntento] = useState(0)
  const [lectura, setLectura] = useState<Lectura | null>(null)
  const revision = useRevisionAlVolver()
  /** Una sola escritura de marca a la vez: el ref cubre dos clics en el mismo tick; el estado solo deshabilita los botones. */
  const escribiendoRef = useRef(false)
  const [escribiendo, setEscribiendo] = useState(false)
  const [falloDeEscritura, setFalloDeEscritura] = useState('')

  /** Lo que se está viendo: releer la misma semana no la vacía. */
  const clave = `${fecha}|${idPuntoVenta}`

  useEffect(() => {
    let vigente = true
    clienteDeCalendarioDePedidos.semana(fecha, idPuntoVenta).then(
      (semana) => {
        if (vigente) setLectura({ clave, semana, error: '' })
      },
      (error: unknown) => {
        const mensaje = error instanceof ErrorApi ? error.message : 'No se pudo cargar el calendario.'
        // Una relectura fallida conserva la semana que ya se estaba viendo.
        if (vigente) setLectura((previa) => (previa?.clave === clave && previa.semana ? previa : { clave, semana: null, error: mensaje }))
      },
    )
    return () => {
      vigente = false
    }
  }, [clave, fecha, idPuntoVenta, intento, revision])

  const actual = lectura?.clave === clave ? lectura : null
  const semana = actual?.semana ?? null
  const desde = fecha ?? semana?.desde
  const dia = semana?.dias[indiceElegido ?? diaDeLaSemana(semana.hoy)]

  function releer() {
    if (lectura?.error) setLectura(null)
    setIntento((previo) => previo + 1)
  }

  /** La marca es del día elegido, del proveedor y del punto de venta de la sesión. La relectura va aparte del try: una marca escrita no se informa como fallo. */
  async function cambiarMarca(idProveedor: number, marcar: boolean) {
    if (escribiendoRef.current || !dia || idPuntoVenta === null) return
    escribiendoRef.current = true
    setEscribiendo(true)
    setFalloDeEscritura('')
    try {
      await (marcar
        ? clienteDeCalendarioDePedidos.marcarSinPedido(idProveedor, idPuntoVenta, dia.fecha)
        : clienteDeCalendarioDePedidos.desmarcarSinPedido(idProveedor, idPuntoVenta, dia.fecha))
    } catch (error) {
      setFalloDeEscritura(error instanceof ErrorApi ? error.message : 'No se pudo guardar el cambio.')
    } finally {
      escribiendoRef.current = false
      setEscribiendo(false)
    }
    releer()
  }

  function volverAHoy() {
    setFecha(null)
    setIndiceElegido(null)
    releer()
  }

  return (
    <div className="ws-cal">
      <section className="ws-cal-semana" aria-labelledby="ws-cal-titulo">
        <div className="ws-cal-barra">
          <div className="ws-cal-titulo">
            <h1 id="ws-cal-titulo">Pedidos y entregas</h1>
            {desde && <span className="text-muted">{textoDeRango(desde, sumarDias(desde, 6))}</span>}
          </div>
          <div className="d-flex gap-2">
            <button type="button" className="btn btn-sm btn-outline-secondary" aria-label="Semana anterior" disabled={!desde} onClick={() => desde && setFecha(sumarDias(desde, -7))}>
              ‹
            </button>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={volverAHoy}>
              Hoy
            </button>
            <button type="button" className="btn btn-sm btn-outline-secondary" aria-label="Semana siguiente" disabled={!desde} onClick={() => desde && setFecha(sumarDias(desde, 7))}>
              ›
            </button>
          </div>
        </div>

        {actual === null && <Cargando />}

        {actual?.error && (
          <div className="p-3">
            <div className="alert alert-danger" role="alert">
              {actual.error}
            </div>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={releer}>
              Reintentar
            </button>
          </div>
        )}

        {semana && (
          <>
            <div className="ws-cal-desborde">
              <div className="ws-cal-grilla">
                {semana.dias.map((columna, indice) => (
                  <ColumnaDelDia key={columna.fecha} dia={columna} hoy={semana.hoy} elegido={columna === dia} puedeCrear={puedeCrear} alElegir={() => setIndiceElegido(indice)} />
                ))}
              </div>
            </div>
            {semana.totalAPagar !== null && (
              <div className="ws-cal-total">
                <span className="fw-semibold">Semana</span>
                <span className="ws-cal-total-importe">{importeDelCalendario(semana.totalAPagar)}</span>
              </div>
            )}
          </>
        )}
      </section>

      {semana && dia && (
        <PanelDelDia semana={semana} dia={dia} puedeCrear={puedeCrear} puedeMarcar={puedeCrear && idPuntoVenta !== null} escribiendo={escribiendo} falloDeEscritura={falloDeEscritura} alCambiarMarca={cambiarMarca} />
      )}
    </div>
  )
}
