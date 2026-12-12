import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useNavigate } from 'react-router'
import { api, ErrorApi } from '../api/cliente'
import {
  claseDeBadgeDeEstadoOc,
  clienteDeOrdenesDeCompra,
  esColumnaOrdenableDeOrdenesDeCompra,
  ESTADOS_OC,
  estadoDePrecargaDeFaltantes,
  filtrosDeOrdenesDeCompraVacios,
  type FiltrosDeOrdenesDeCompra,
  type OrdenDeOrdenesDeCompra,
} from '../api/ordenesDeCompra'
import { ROL } from '../api/tipos'
import type { EstadoOc, LoteRecurrenteCreado, OrdenDeCompraListada, PaginaDe, PaginaDeOrdenesDeCompra, ProveedorListado, PuntoVentaListado } from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { toast } from '../toasts/toasts'
import { Box } from '../componentes/Box'
import { Icono } from '../componentes/BotonIcono'
import { Cargando } from '../componentes/Cargando'
import { EncabezadoOrdenable } from '../componentes/grilla'
import { siguienteOrden } from '../componentes/grilla/ordenamiento'
import { CampoFecha } from '../componentes/CampoFecha'
import { formatearImporte } from '../formato/importes'
import { pluralizar } from '../formato/pluralizar'
import { etiquetaDeProveedor, ordenarProveedoresPorEtiqueta } from './articulos/helpers'
import { AltaRapidaProveedor } from './articulos/AltaRapidaProveedor'
import { fechaDeCalendarioATexto } from './compras/reglasDePagosDeCompra'
import { AccionesDeOrdenDeCompra } from './ordenesDeCompra/AccionesDeOrdenDeCompra'
import { ModalDeAnulacionDeOrden } from './ordenesDeCompra/ModalDeAnulacionDeOrden'
import { ModalDeComprasDeLaOrden } from './ordenesDeCompra/ModalDeComprasDeLaOrden'
import { ModalDeVincularCompra } from './ordenesDeCompra/ModalDeVincularCompra'
import { ModalDeOrdenRecurrente } from './ordenesDeCompra/ModalDeOrdenRecurrente'
import { textoDeRecurrencia } from './ordenesDeCompra/loteRecurrente'
import {
  accionesDeOrden,
  etiquetaDeOrden,
  mostrarComoAtrasada,
  textoDeErrorDeAnulacion,
  textoDeErrorDeFaltantes,
  textoDeSinRecibir,
} from './ordenesDeCompra/reglasDeAccionesDeOrden'

// Día de calendario con el que se emitió la orden (la parte de fecha del ISO), no el del huso horario del navegador.
function formatearFecha(iso: string): string {
  return fechaDeCalendarioATexto(iso.slice(0, 10))
}

function formatearMoneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

/**
 * Listado de órdenes de compra: filtros proveedor/punto de venta/estado/fecha, columnas ordenadas en el servidor, pie con
 * los totales del conjunto filtrado y las acciones de cada fila. La ruta sigue `Politicas.OperacionDePos` (la lectura
 * queda abierta a los tres roles operativos); escribir y ver importes son decisiones aparte: `puedeEscribir` es del Admin
 * (en el servidor, `GestionDeCatalogo`) y los importes los ve el Admin y el Supervisor, que es lo que el servidor devuelve.
 */
export function OrdenesDeCompra() {
  const { usuario } = useAuth()
  const puedeEscribir = usuario !== null && usuario.rolId === ROL.Admin
  const veCostos = usuario !== null && usuario.rolId !== ROL.Vendedor
  const navigate = useNavigate()

  const [proveedores, setProveedores] = useState<ProveedorListado[] | null>(null)
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [errorReferencia, setErrorReferencia] = useState('')

  const [filtros, setFiltros] = useState<FiltrosDeOrdenesDeCompra>(filtrosDeOrdenesDeCompraVacios())

  // `null` = el orden de siempre del listado (más nuevas primero). Si una consulta falla, la tabla desaparece junto con
  // su encabezado: nunca queda un encabezado que declare un orden que las filas no tienen.
  const [orden, setOrden] = useState<OrdenDeOrdenesDeCompra>(null)
  const [pagina, setPagina] = useState<PaginaDeOrdenesDeCompra | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const generacionRef = useRef(0)

  // Token de la lectura de proveedores: "Nuevo proveedor" la repite y una respuesta vieja no puede pisar la nueva.
  const proveedoresTokenRef = useRef(0)
  // Proveedores creados en esta pantalla: el listado de 200 puede no incluirlos, y el filtro tiene que ofrecerlos igual.
  const proveedoresCreadosRef = useRef<ProveedorListado[]>([])

  const cargarProveedores = useCallback(() => {
    const token = (proveedoresTokenRef.current += 1)
    api
      .get<PaginaDe<ProveedorListado>>('/proveedores?tamanio=200')
      .then((p) => {
        if (proveedoresTokenRef.current !== token) return
        const propios = proveedoresCreadosRef.current.filter((c) => !p.items.some((i) => i.id === c.id))
        setProveedores(ordenarProveedoresPorEtiqueta([...p.items, ...propios]))
      })
      .catch((e) => {
        if (proveedoresTokenRef.current !== token) return
        setProveedores((previos) => previos ?? [])
        setErrorReferencia((prev) => (prev ? prev : e instanceof ErrorApi ? e.message : 'No se pudieron cargar los proveedores.'))
      })
  }, [])

  useEffect(() => {
    cargarProveedores()
    return () => {
      proveedoresTokenRef.current += 1
    }
  }, [cargarProveedores])

  useEffect(() => {
    let vigente = true
    api
      .get<PuntoVentaListado[]>('/puntos-venta')
      .then((lista) => {
        if (!vigente) return
        setPuntosVenta(lista)
      })
      .catch((e) => {
        if (!vigente) return
        setPuntosVenta([])
        setErrorReferencia((prev) => (prev ? prev : e instanceof ErrorApi ? e.message : 'No se pudieron cargar los puntos de venta.'))
      })

    return () => {
      vigente = false
    }
  }, [])

  // Cada cambio de filtro, orden o página dispara una nueva consulta: una respuesta desactualizada nunca puede pisar la
  // más reciente. Resuelve `true` si la lectura llegó (o la reemplazó otra más nueva) y `false` si falló: nunca rechaza.
  const cargar = useCallback((): Promise<boolean> => {
    const miGeneracion = (generacionRef.current += 1)
    setCargando(true)
    setError('')

    return clienteDeOrdenesDeCompra
      .listar(filtros, orden)
      .then((datos) => {
        if (generacionRef.current !== miGeneracion) return true
        setPagina(datos)
        return true
      })
      .catch((e) => {
        if (generacionRef.current !== miGeneracion) return true
        setPagina(null)
        setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las órdenes de compra.')
        return false
      })
      .finally(() => {
        if (generacionRef.current !== miGeneracion) return
        setCargando(false)
      })
  }, [filtros, orden])

  useEffect(() => {
    void cargar()
  }, [cargar])

  // Ascendente → descendente → orden de siempre. Cambiar el orden vuelve a la página 1 y conserva los filtros; los dos
  // setState se agrupan en un solo render, es decir en una sola consulta.
  function alternarOrden(columna: string) {
    if (!esColumnaOrdenableDeOrdenesDeCompra(columna)) return
    setAviso('')
    setErrorDeAccion('')
    setOrden((actual) => {
      const siguiente = siguienteOrden(actual, columna)
      return siguiente === null ? null : { columna, direccion: siguiente.direccion }
    })
    setFiltros((prev) => (prev.pagina === 1 ? prev : { ...prev, pagina: 1 }))
  }

  const puntoVentaPorId = useMemo(() => {
    const indice: Record<number, PuntoVentaListado> = {}
    for (const pv of puntosVenta ?? []) indice[pv.id] = pv
    return indice
  }, [puntosVenta])

  function cambiarFiltro(cambios: Partial<Omit<FiltrosDeOrdenesDeCompra, 'pagina' | 'tamanio'>>) {
    setAviso('')
    setErrorDeAccion('')
    setFiltros((prev) => ({ ...prev, ...cambios, pagina: 1 }))
  }

  function cambiarPagina(delta: number) {
    setAviso('')
    setErrorDeAccion('')
    setFiltros((prev) => ({ ...prev, pagina: Math.max(1, prev.pagina + delta) }))
  }

  // ---- acciones: nuevo proveedor, recepción, volver a pedir, ver compras y anular ----------------------------------
  const [aviso, setAviso] = useState('')
  const [errorDeAccion, setErrorDeAccion] = useState('')
  const [proveedorNuevoAbierto, setProveedorNuevoAbierto] = useState(false)
  const [recurrenteAbierta, setRecurrenteAbierta] = useState(false)
  const [verCompras, setVerCompras] = useState<OrdenDeCompraListada | null>(null)
  const [vinculacion, setVinculacion] = useState<OrdenDeCompraListada | null>(null)
  const [anulacion, setAnulacion] = useState<OrdenDeCompraListada | null>(null)
  const [anulando, setAnulando] = useState(false)
  const [errorAnular, setErrorAnular] = useState('')
  const [anulacionRechazada, setAnulacionRechazada] = useState(false)
  const [pidiendoFaltantes, setPidiendoFaltantes] = useState(false)
  // Reentrada síncrona: dos clics en el mismo tick leen el mismo estado del render, la ref no.
  const anulandoRef = useRef(false)
  const pidiendoFaltantesRef = useRef(false)
  const montadoRef = useRef(true)
  const botonNuevoProveedorRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    montadoRef.current = true
    return () => {
      montadoRef.current = false
    }
  }, [])

  // Mientras una escritura (o la lectura que termina en otra pantalla) está en vuelo ninguna fila responde, así que nada
  // puede reemplazar ni reabrir lo que su respuesta escribe.
  const bloqueado = anulando || pidiendoFaltantes

  function alVincularCompra() {
    setVinculacion(null)
    setAviso('')
    toast.exito('Compra vinculada')
    // Refresca estado y cantidad de compras de la fila: la orden quedó parcial o recibida si la compra estaba confirmada.
    void cargar()
  }

  function abrirAnulacion(orden: OrdenDeCompraListada) {
    setAviso('')
    setErrorDeAccion('')
    setErrorAnular('')
    setAnulacionRechazada(false)
    setAnulacion(orden)
  }

  function cerrarAnulacion() {
    setAnulacion(null)
    setErrorAnular('')
    setAnulacionRechazada(false)
  }

  async function anular() {
    if (anulacion === null || anulandoRef.current) return
    anulandoRef.current = true
    setAnulando(true)
    setErrorAnular('')
    try {
      await clienteDeOrdenesDeCompra.anular(anulacion.id)
      setAviso('Orden anulada.')
      // El diálogo se cierra recién con el listado ya refrescado: si la fila desapareció por los filtros, el foco vuelve
      // al destino de reserva. Este lo descarta si está inerte, y el modal lo lee en el mismo commit que lo desmonta,
      // así que `anulando` se levanta antes en un commit propio (nada puede ocurrir entre ambos: es síncrono).
      await cargar()
      flushSync(() => setAnulando(false))
      setAnulacion(null)
    } catch (e) {
      setErrorAnular(
        e instanceof ErrorApi ? textoDeErrorDeAnulacion(e.estado, e.message) : 'No se pudo anular la orden de compra.',
      )
      // Un rechazo por estado o por orden inexistente quiere decir que el listado quedó viejo.
      if (e instanceof ErrorApi && (e.estado === 404 || e.estado === 409)) {
        setAnulacionRechazada(true)
        void cargar()
      }
    } finally {
      anulandoRef.current = false
      setAnulando(false)
    }
  }

  async function volverAPedirFaltantes(orden: OrdenDeCompraListada) {
    if (pidiendoFaltantesRef.current) return
    pidiendoFaltantesRef.current = true
    setPidiendoFaltantes(true)
    setAviso('')
    setErrorDeAccion('')
    try {
      const precarga = await clienteDeOrdenesDeCompra.faltantes(orden.id)
      if (!montadoRef.current) return
      navigate('/ordenes-compra/nueva', { state: estadoDePrecargaDeFaltantes(precarga) })
    } catch (e) {
      if (!montadoRef.current) return
      setErrorDeAccion(
        e instanceof ErrorApi ? textoDeErrorDeFaltantes(e.estado, e.codigo, e.message) : 'No se pudieron leer los faltantes de la orden.',
      )
      if (e instanceof ErrorApi && (e.estado === 404 || e.estado === 409)) void cargar()
    } finally {
      pidiendoFaltantesRef.current = false
      if (montadoRef.current) setPidiendoFaltantes(false)
    }
  }

  function alCrearLote(lote: LoteRecurrenteCreado) {
    setRecurrenteAbierta(false)
    setAviso('')
    toast.exito(lote.ordenes.length === 1 ? 'Se creó 1 orden' : `Se crearon ${lote.ordenes.length} órdenes`)
    void cargar()
  }

  function alCrearProveedor(creado: ProveedorListado) {
    proveedoresCreadosRef.current = [...proveedoresCreadosRef.current.filter((c) => c.id !== creado.id), creado]
    setProveedores((previos) => ordenarProveedoresPorEtiqueta([...(previos ?? []).filter((p) => p.id !== creado.id), creado]))
    setProveedorNuevoAbierto(false)
    setAviso('Proveedor creado.')
    cargarProveedores()
  }

  const totalPaginas = pagina ? Math.max(1, Math.ceil(pagina.total / pagina.tamanio)) : 1
  const columnasDeLaTabla = veCostos ? 9 : 7

  const herramientas = puedeEscribir ? (
    <nav className="p-2 d-flex gap-2">
      <button
        ref={botonNuevoProveedorRef}
        type="button"
        className="btn btn-sm btn-outline-secondary text-nowrap"
        disabled={bloqueado}
        onClick={() => {
          setAviso('')
          setProveedorNuevoAbierto(true)
        }}
      >
        Nuevo proveedor
      </button>
      <button type="button" className="btn btn-sm btn-outline-secondary text-nowrap" disabled={bloqueado} onClick={() => setRecurrenteAbierta(true)}>
        Orden recurrente
      </button>
      <button type="button" className="btn btn-sm btn-success text-nowrap" onClick={() => navigate('/ordenes-compra/nueva')}>
        Nueva orden de compra
      </button>
    </nav>
  ) : undefined

  return (
    <div className="container-fluid py-4">
      <Box titulo="Órdenes de compra" variante="inverse" herramientas={herramientas}>
        {error && <div className="alert alert-danger">{error}</div>}
        {errorDeAccion && (
          <div className="alert alert-danger" role="alert">
            {errorDeAccion}
          </div>
        )}
        {errorReferencia && <div className="alert alert-warning py-1 px-2 small">{errorReferencia}</div>}
        {/* La región en vivo está siempre montada: un texto que aparece junto con su región no se anuncia. */}
        <div role="status" className={aviso ? 'alert alert-success py-2 px-3 small' : undefined}>
          {aviso}
        </div>

        <div className="row g-2 align-items-end mb-3">
          <div className="col-md-3">
            <label className="form-label" htmlFor="oc-filtro-proveedor">
              Proveedor
            </label>
            <select
              id="oc-filtro-proveedor"
              className="form-select"
              value={filtros.idProveedor ?? ''}
              onChange={(e) => cambiarFiltro({ idProveedor: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">Todos</option>
              {(proveedores ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {etiquetaDeProveedor(p)}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-2">
            <label className="form-label" htmlFor="oc-filtro-punto-venta">
              Punto de venta
            </label>
            <select
              id="oc-filtro-punto-venta"
              className="form-select"
              value={filtros.idPuntoVenta ?? ''}
              onChange={(e) => cambiarFiltro({ idPuntoVenta: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">Todos</option>
              {(puntosVenta ?? []).map((pv) => (
                <option key={pv.id} value={pv.id}>
                  {pv.nombre}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-2">
            <label className="form-label" htmlFor="oc-filtro-estado">
              Estado
            </label>
            <select
              id="oc-filtro-estado"
              className="form-select"
              value={filtros.estado ?? ''}
              onChange={(e) => cambiarFiltro({ estado: e.target.value === '' ? null : (e.target.value as EstadoOc) })}
            >
              <option value="">Todos</option>
              {ESTADOS_OC.map((estado) => (
                <option key={estado} value={estado}>
                  {estado}
                </option>
              ))}
            </select>
          </div>
          <div className="col-md-2">
            <label className="form-label" htmlFor="oc-filtro-desde">
              Desde
            </label>
            <CampoFecha
              id="oc-filtro-desde"
              className="form-control"
              value={filtros.desde}
              onChange={(valor) => cambiarFiltro({ desde: valor })}
            />
          </div>
          <div className="col-md-2">
            <label className="form-label" htmlFor="oc-filtro-hasta">
              Hasta
            </label>
            <CampoFecha
              id="oc-filtro-hasta"
              className="form-control"
              value={filtros.hasta}
              onChange={(valor) => cambiarFiltro({ hasta: valor })}
            />
          </div>
        </div>

        {cargando && !pagina && <Cargando />}

        {pagina && (
          <>
            <div className="table-responsive">
              <table className="table table-sm table-striped table-bordered align-middle">
                <thead>
                  <tr>
                    <EncabezadoOrdenable columna="numero" orden={orden} onAlternar={alternarOrden}>
                      Número
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="proveedor" orden={orden} onAlternar={alternarOrden}>
                      Proveedor
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="puntoVenta" orden={orden} onAlternar={alternarOrden}>
                      PV
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="estado" orden={orden} onAlternar={alternarOrden}>
                      Estado
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="fechaEmision" orden={orden} onAlternar={alternarOrden}>
                      Emitida
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="fechaEsperada" orden={orden} onAlternar={alternarOrden}>
                      Esperada
                    </EncabezadoOrdenable>
                    {veCostos && (
                      <>
                        <EncabezadoOrdenable columna="totalEstimado" orden={orden} onAlternar={alternarOrden} className="text-end">
                          Total estimado
                        </EncabezadoOrdenable>
                        <EncabezadoOrdenable columna="sinRecibir" orden={orden} onAlternar={alternarOrden} className="text-end">
                          Sin recibir
                        </EncabezadoOrdenable>
                      </>
                    )}
                    <th scope="col" className="text-end">
                      Acciones
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pagina.items.map((o: OrdenDeCompraListada) => {
                    const atrasada = mostrarComoAtrasada(o)
                    return (
                      <tr key={o.id}>
                        <td className="text-nowrap">
                          {etiquetaDeOrden(o)}
                          {o.idLoteRecurrente != null && (
                            <span
                              role="img"
                              aria-label={o.lote ? textoDeRecurrencia(o.lote) : 'Recurrente'}
                              title={o.lote ? textoDeRecurrencia(o.lote) : 'Recurrente'}
                              className="ms-2 text-secondary"
                            >
                              <Icono icono="recurrente" />
                            </span>
                          )}
                        </td>
                        <td>{o.nombreProveedor ?? `Proveedor #${o.idProveedor}`}</td>
                        <td>{o.nombrePuntoVenta ?? puntoVentaPorId[o.idPuntoVenta]?.nombre ?? `PV #${o.idPuntoVenta}`}</td>
                        <td>
                          <span className={`badge ${claseDeBadgeDeEstadoOc(o.estadoOc)}`}>{o.estadoOc}</span>
                        </td>
                        <td className="text-nowrap">{formatearFecha(o.fechaEmision)}</td>
                        <td className="text-nowrap">
                          <span className={atrasada ? 'text-danger fw-semibold' : undefined}>
                            {fechaDeCalendarioATexto(o.fechaEsperada)}
                          </span>
                          {atrasada && (
                            <span
                              role="img"
                              aria-label={`Atrasada, esperada el ${fechaDeCalendarioATexto(o.fechaEsperada)}`}
                              title="Atrasada"
                              className="ms-2 text-danger"
                            >
                              <Icono icono="reloj" />
                            </span>
                          )}
                        </td>
                        {veCostos && (
                          <>
                            <td className="text-end text-nowrap">{formatearMoneda(o.totalEstimado)}</td>
                            <td className="text-end text-nowrap">{textoDeSinRecibir(o.sinRecibir)}</td>
                          </>
                        )}
                        <td className="text-end text-nowrap">
                          <AccionesDeOrdenDeCompra
                            acciones={accionesDeOrden(o, puedeEscribir)}
                            bloqueado={bloqueado}
                            onRecepcion={() => navigate(`/compras/nueva?idOrdenCompra=${o.id}`)}
                            onVincular={() => {
                              setAviso('')
                              setErrorDeAccion('')
                              setVinculacion(o)
                            }}
                            onRepetir={() => void volverAPedirFaltantes(o)}
                            onVerCompras={() => {
                              setAviso('')
                              setVerCompras(o)
                            }}
                            onAnular={() => abrirAnulacion(o)}
                          />
                        </td>
                      </tr>
                    )
                  })}
                  {pagina.items.length === 0 && (
                    <tr>
                      <td colSpan={columnasDeLaTabla} className="text-center text-muted py-4">
                        No hay órdenes de compra que coincidan con los filtros.
                      </td>
                    </tr>
                  )}
                </tbody>
                {veCostos && (
                  <tfoot>
                    <tr className="fw-bold">
                      <th scope="row" colSpan={6}>
                        Totales
                      </th>
                      <td className="text-end text-nowrap">{formatearMoneda(pagina.totales?.totalEstimado ?? null)}</td>
                      <td className="text-end text-nowrap">{textoDeSinRecibir(pagina.totales?.sinRecibir ?? null)}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            <div className="d-flex justify-content-between align-items-center">
              <span className="small text-muted">
                Página {pagina.pagina} de {totalPaginas} — {pluralizar(pagina.total, 'orden', 'órdenes')}
              </span>
              <div className="d-flex gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  disabled={pagina.pagina <= 1 || cargando}
                  onClick={() => cambiarPagina(-1)}
                >
                  Anterior
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  disabled={pagina.pagina >= totalPaginas || cargando}
                  onClick={() => cambiarPagina(1)}
                >
                  Siguiente
                </button>
              </div>
            </div>
          </>
        )}
      </Box>

      {proveedorNuevoAbierto && (
        <AltaRapidaProveedor variante="completa" onCreado={alCrearProveedor} onCancelar={() => setProveedorNuevoAbierto(false)} />
      )}

      {recurrenteAbierta && <ModalDeOrdenRecurrente onCerrar={() => setRecurrenteAbierta(false)} onCreado={alCrearLote} />}

      {verCompras && (
        <ModalDeComprasDeLaOrden
          idOrden={verCompras.id}
          numero={etiquetaDeOrden(verCompras)}
          veCostos={veCostos}
          onCerrar={() => setVerCompras(null)}
        />
      )}

      {vinculacion && (
        <ModalDeVincularCompra
          idOrden={vinculacion.id}
          numero={etiquetaDeOrden(vinculacion)}
          onCerrar={() => setVinculacion(null)}
          onVinculada={alVincularCompra}
          onOrdenVieja={() => void cargar()}
        />
      )}

      {anulacion && (
        <ModalDeAnulacionDeOrden
          numero={etiquetaDeOrden(anulacion)}
          proveedor={anulacion.nombreProveedor ?? `Proveedor #${anulacion.idProveedor}`}
          anulando={anulando}
          error={errorAnular}
          rechazada={anulacionRechazada}
          focoDeReserva={botonNuevoProveedorRef}
          onConfirmar={() => void anular()}
          onCancelar={cerrarAnulacion}
        />
      )}
    </div>
  )
}
