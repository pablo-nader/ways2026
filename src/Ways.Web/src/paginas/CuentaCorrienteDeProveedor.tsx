import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import { clienteDeCompras, textoDePagoRegistrado } from '../api/compras'
import {
  avisoDeMovimiento,
  claseDeTipoDeMovimiento,
  clienteDeCuentaCorrienteDeProveedor,
  compraPagableDelMovimiento,
  destinoDelComprobante,
  esColumnaOrdenableDeCuentaDeProveedor,
  etiquetaDeTipoDeMovimiento,
  filtrosDeEstadoDeCuentaDeProveedorVacios,
  referenciaDeMovimiento,
  TIPOS_DE_FILTRO,
  type ColumnaOrdenableDeCuentaDeProveedor,
  type FiltrosDeEstadoDeCuentaDeProveedor,
  type OrdenDeCuentaDeProveedor,
  type TipoDeFiltro,
} from '../api/cuentaCorrienteDeProveedor'
import { clienteDeOrganizacion } from '../api/organizacion'
import { clienteDeProveedores } from '../api/proveedores'
import type {
  CondicionFiscalListado,
  PaginaDeEstadoDeCuentaDeProveedor,
  ProveedorListado,
  PuntoVentaListado,
  ResultadoDePagoDeCompra,
} from '../api/tipos'
import { puedeGestionarCatalogos, puedeSupervisarCuentaDeProveedor } from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { BotonIcono, Icono } from '../componentes/BotonIcono'
import { Box } from '../componentes/Box'
import { CampoFecha } from '../componentes/CampoFecha'
import { Cargando } from '../componentes/Cargando'
import { EncabezadoOrdenable } from '../componentes/grilla'
import { siguienteOrden } from '../componentes/grilla/ordenamiento'
import { ModalDePagoDeCompra } from '../componentes/ModalDePagoDeCompra'
import { fechaHoraATexto } from '../formato/fechas'
import { formatearImporte } from '../formato/importes'
import { toast } from '../toasts/toasts'
import { AltaDePagoAProveedor } from './pagos/AltaDePagoAProveedor'
import { AvisoDePagoIncierto } from './pagos/AvisoDePagoIncierto'
import { avisoTrasElAlta } from './pagos/avisosDelAlta'
import type { ResultadoDelAlta } from './pagos/useAltaDePago'
import { motivoDeNoPagar, textoDeSaldo } from './proveedores/grillaDeProveedores'
import { ModalDeAjusteDeProveedor } from './proveedores/ModalDeAjusteDeProveedor'

const COLUMNAS: readonly { clave: ColumnaOrdenableDeCuentaDeProveedor; titulo: string; numerica?: boolean }[] = [
  { clave: 'fecha', titulo: 'Fecha' },
  { clave: 'tipo', titulo: 'Tipo' },
  { clave: 'referencia', titulo: 'Comprobante' },
  { clave: 'detalle', titulo: 'Detalle' },
  { clave: 'debe', titulo: 'Debe', numerica: true },
  { clave: 'haber', titulo: 'Haber', numerica: true },
  { clave: 'saldoResultante', titulo: 'Saldo', numerica: true },
]

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

function fechaCorta(iso: string): string {
  return new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

function colorDeSaldo(saldo: number): string {
  if (saldo > 0) return 'warning'
  return saldo < 0 ? 'info' : 'success'
}

function CajaDeImporte({ titulo, texto, clase }: { titulo: string; texto: string; clase: string }) {
  return (
    <div className={`ws-cuenta-caja ${clase}`}>
      <span>{titulo}</span>
      <span className="ws-cuenta-importe">{texto}</span>
    </div>
  )
}

type PropsPantalla = {
  idProveedor: number
  proveedorInfo: ProveedorListado | null
  cargandoProveedor: boolean
  errorProveedor: string
  puntosVenta: PuntoVentaListado[] | null
  errorPuntosVenta: string
}

/** Remontada por `key={idProveedor}` (regla 8) — ningún estado de acá (filtros, página, modales) sobrevive a un cambio de
 * proveedor. */
function PantallaCuentaCorrienteDeProveedor({
  idProveedor,
  proveedorInfo,
  cargandoProveedor,
  errorProveedor,
  puntosVenta,
  errorPuntosVenta,
}: PropsPantalla) {
  const [filtros, setFiltros] = useState<FiltrosDeEstadoDeCuentaDeProveedor>(filtrosDeEstadoDeCuentaDeProveedorVacios)

  // El orden es opt-in: null = el del libro (fecha descendente). Ordenar nunca recalcula nada, cada fila conserva su saldo
  // resultante guardado. Si una consulta falla, la tabla desaparece junto con su encabezado.
  const [orden, setOrden] = useState<OrdenDeCuentaDeProveedor>(null)
  const [pagina, setPagina] = useState<PaginaDeEstadoDeCuentaDeProveedor | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const generacionRef = useRef(0)
  /** El ajuste en curso descartó una lectura en vuelo: si se rechaza, hay que volver a pedirla. */
  const lecturaDescartadaRef = useRef(false)
  /** Hubo una escritura y su relectura todavía no llegó: el saldo en pantalla es viejo. */
  const [refrescando, setRefrescando] = useState(false)
  /** La misma espera, para el efecto de carga, que no puede descartar esa relectura. */
  const releyendoRef = useRef(false)

  const [modalAjusteAbierto, setModalAjusteAbierto] = useState(false)
  const [pagoAbierto, setPagoAbierto] = useState(false)
  const [avisoIncierto, setAvisoIncierto] = useState('')
  const [compraAPagar, setCompraAPagar] = useState<{ idCompra: number; saldoPendiente: number } | null>(null)
  /** El botón que abrió el pago o el ajuste: destino del foco al cerrar. */
  const disparadorRef = useRef<HTMLElement | null>(null)
  const huboDialogoRef = useRef(false)
  const contenedorRef = useRef<HTMLDivElement>(null)

  const { usuario } = useAuth()
  const esSupervisorOAdmin = usuario !== null && puedeSupervisarCuentaDeProveedor(usuario.rolId)
  // Pagar crea un pago de tesorería: el servidor lo exige con `GestionDeCatalogo` (Admin).
  const puedePagar = usuario !== null && puedeGestionarCatalogos(usuario.rolId)

  // Crédito de notas de crédito confirmadas aún sin aplicar (misma política Admin que el pago). Es un enriquecimiento del
  // encabezado: si la lectura falla, el dato no se muestra y el resto de la pantalla sigue igual. Se relee tras cada pago, que
  // puede haber consumido crédito sin mover el saldo.
  const [creditoDeNotas, setCreditoDeNotas] = useState<number | null>(null)
  const [versionDelCredito, setVersionDelCredito] = useState(0)
  useEffect(() => {
    setCreditoDeNotas(null)
    if (!puedePagar) return
    let vigente = true

    clienteDeCompras
      .obtenerNotasDeCreditoDisponiblesDeProveedor(idProveedor)
      .then((respuesta) => {
        if (!vigente) return
        setCreditoDeNotas(respuesta.notas.reduce((suma, n) => suma + n.disponible, 0))
      })
      .catch(() => {
        if (vigente) setCreditoDeNotas(null)
      })

    return () => {
      vigente = false
    }
  }, [idProveedor, puedePagar, versionDelCredito])

  // La condición fiscal es parte del subtítulo: si no se puede leer, se omite.
  const [condiciones, setCondiciones] = useState<CondicionFiscalListado[]>([])
  useEffect(() => {
    let vigente = true

    clienteDeCatalogosFiscales
      .condicionesFiscales()
      .then((lista) => {
        if (vigente) setCondiciones(lista)
      })
      .catch(() => {})

    return () => {
      vigente = false
    }
  }, [])

  const sinTipos = filtros.tipos.length === 0

  // regla 2: cada cambio de filtro/página dispara una nueva consulta — una respuesta
  // desactualizada nunca puede pisar la más reciente.
  const cargar = useCallback(() => {
    const miGeneracion = (generacionRef.current += 1)
    setCargando(true)
    setError('')

    clienteDeCuentaCorrienteDeProveedor
      .obtenerEstado(idProveedor, filtros, orden)
      .then((datos) => {
        if (generacionRef.current !== miGeneracion) return
        setPagina(datos)
      })
      .catch((e) => {
        if (generacionRef.current !== miGeneracion) return
        setPagina(null)
        setError(e instanceof ErrorApi ? e.message : 'No se pudo cargar el estado de cuenta.')
      })
      .finally(() => {
        if (generacionRef.current !== miGeneracion) return
        setCargando(false)
        releyendoRef.current = false
        setRefrescando(false)
      })
  }, [idProveedor, filtros, orden])

  useEffect(() => {
    // Con todas las pastillas apagadas no hay nada que pedir: se descarta lo que estuviera en vuelo, salvo la relectura
    // posterior a una escritura, que es la única que trae el saldo nuevo.
    if (filtros.tipos.length === 0) {
      if (releyendoRef.current) return
      generacionRef.current += 1
      setCargando(false)
      return
    }
    cargar()
  }, [cargar, filtros.tipos])

  // La escritura que cierra un diálogo deja inerte su disparador, así que el foco se puede perder: se lo devuelve acá. Un
  // disparador `disabled` no lo puede recibir hasta que termina la relectura; si la relectura lo sacó, el foco va a la
  // pantalla. Solo actúa si quedó en `<body>`.
  const hayDialogo = pagoAbierto || compraAPagar !== null || modalAjusteAbierto
  useEffect(() => {
    if (hayDialogo) {
      huboDialogoRef.current = true
      return
    }
    if (!huboDialogoRef.current) return

    const disparador = disparadorRef.current
    if (refrescando && disparador?.matches(':disabled')) return
    if (!refrescando) huboDialogoRef.current = false
    if (document.activeElement !== document.body) return

    const destino = disparador?.isConnected && !disparador.matches(':disabled') ? disparador : contenedorRef.current
    destino?.focus()
  }, [hayDialogo, refrescando])

  // Ascendente → descendente → orden del libro. Cambiar el orden vuelve a la página 1 y conserva el rango; los dos
  // setState se agrupan en un solo render, es decir en una sola consulta.
  function alternarOrden(columna: string) {
    if (!esColumnaOrdenableDeCuentaDeProveedor(columna)) return
    setOrden((actual) => {
      const siguiente = siguienteOrden(actual, columna)
      return siguiente === null ? null : { columna, direccion: siguiente.direccion }
    })
    setFiltros((prev) => (prev.pagina === 1 ? prev : { ...prev, pagina: 1 }))
  }

  function cambiarFiltro(cambios: Partial<Omit<FiltrosDeEstadoDeCuentaDeProveedor, 'pagina' | 'tamanio'>>) {
    setFiltros((prev) => ({ ...prev, ...cambios, pagina: 1 }))
  }

  function alternarTipo(tipo: TipoDeFiltro) {
    setFiltros((prev) => ({
      ...prev,
      tipos: TIPOS_DE_FILTRO.map((t) => t.clave).filter((clave) => prev.tipos.includes(clave) !== (clave === tipo)),
      pagina: 1,
    }))
  }

  function cambiarPagina(delta: number) {
    setFiltros((prev) => ({ ...prev, pagina: Math.max(1, prev.pagina + delta) }))
  }

  /** La relectura va aparte de la escritura (regla 6). También corre con las pastillas apagadas, por el saldo. */
  function releerTrasEscribir() {
    releyendoRef.current = true
    setRefrescando(true)
    cargar()
  }

  /** El alta del encabezado avisa su propio éxito: acá se cierra, se actualiza el aviso a la vista y se relee. */
  function alTerminarElAlta({ aviso }: ResultadoDelAlta) {
    setPagoAbierto(false)
    setAvisoIncierto((vigente) => avisoTrasElAlta(vigente, aviso))
    setVersionDelCredito((v) => v + 1)
    releerTrasEscribir()
  }

  function alPagarLaCompra(resultado: ResultadoDePagoDeCompra) {
    setCompraAPagar(null)
    toast.exito(textoDePagoRegistrado(resultado, formatearMoneda))
    setVersionDelCredito((v) => v + 1)
    releerTrasEscribir()
  }

  const razonSocial = proveedorInfo?.razonSocial ?? `Proveedor #${idProveedor}`
  const subtitulo = [
    proveedorInfo?.cuit ? `CUIT ${proveedorInfo.cuit}` : null,
    condiciones.find((c) => c.id === proveedorInfo?.idCondicionFiscal)?.nombre,
  ]
    .filter(Boolean)
    .join(' · ')

  const movimientos = pagina && !sinTipos ? pagina.items : []
  const numeroDePagina = pagina && !sinTipos ? pagina.pagina : 1
  const totalPaginas = pagina && !sinTipos ? Math.max(1, Math.ceil(pagina.total / pagina.tamanio)) : 1
  const motivoDePago = pagina ? motivoDeNoPagar(pagina.header.saldo) : null

  // El ajuste manual no necesita medios de pago (no mueve plata física), pero sí al menos un punto de venta. El gate es
  // EXCLUSIVAMENTE rol + puntos de venta: el nombre del proveedor es cosmético y su lectura es de Admin, así que
  // acoplarlo dejaría al Supervisor sin poder ajustar.
  const puedeAjustar = esSupervisorOAdmin && puntosVenta !== null && errorPuntosVenta === '' && puntosVenta.length > 0

  let motivoBloqueoAjuste: string | undefined
  if (puntosVenta === null) {
    motivoBloqueoAjuste = 'Cargando los puntos de venta…'
  } else if (errorPuntosVenta) {
    motivoBloqueoAjuste = 'No se pudieron cargar los puntos de venta — no se puede continuar hasta que esto se resuelva.'
  } else if (!puedeAjustar) {
    motivoBloqueoAjuste = 'No se pudieron cargar los datos necesarios para registrar un ajuste.'
  }

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4 ws-gestion">
      <Box sinRelleno>
        <div className="ws-cuenta">
          <div className="ws-cuenta-cabecera">
            <div>
              <div className="small text-muted">
                Cuenta corriente ·{' '}
                <Link className="text-muted" to="/proveedores">
                  Volver a proveedores
                </Link>
              </div>
              <h1 className="ws-cuenta-titulo">{cargandoProveedor ? 'Cargando proveedor…' : razonSocial}</h1>
              {subtitulo && <div className="small text-muted">{subtitulo}</div>}
            </div>
            {pagina && (
              <div className="d-flex flex-wrap align-items-stretch ws-cuenta-resumen">
                <CajaDeImporte
                  titulo="Saldo"
                  texto={textoDeSaldo(pagina.header.saldo)}
                  clase={`ws-cuenta-saldo bg-${colorDeSaldo(pagina.header.saldo)}-subtle text-${colorDeSaldo(pagina.header.saldo)}-emphasis`}
                />
                {(pagina.header.disponibleEnPagos ?? 0) > 0 && (
                  <CajaDeImporte
                    titulo="Pagos sin aplicar"
                    texto={formatearMoneda(pagina.header.disponibleEnPagos!)}
                    clase="bg-info-subtle text-info-emphasis"
                  />
                )}
                {creditoDeNotas !== null && creditoDeNotas > 0 && (
                  <CajaDeImporte titulo="Notas de crédito sin aplicar" texto={formatearMoneda(creditoDeNotas)} clase="ws-cuenta-caja-extra" />
                )}
                <div className="d-flex align-items-center gap-2">
                  {esSupervisorOAdmin && (
                    <button
                      type="button"
                      className="btn btn-outline-secondary text-nowrap"
                      disabled={!puedeAjustar || refrescando}
                      title={motivoBloqueoAjuste}
                      onClick={(evento) => {
                        disparadorRef.current = evento.currentTarget
                        setModalAjusteAbierto(true)
                      }}
                    >
                      Ajuste manual
                    </button>
                  )}
                  {puedePagar && (
                    <button
                      type="button"
                      className={`btn btn-primary ${motivoDePago || refrescando ? 'disabled pe-auto' : ''}`}
                      title={motivoDePago ?? undefined}
                      aria-disabled={motivoDePago !== null || refrescando ? true : undefined}
                      onClick={(evento) => {
                        if (motivoDePago !== null || refrescando) return
                        disparadorRef.current = evento.currentTarget
                        setPagoAbierto(true)
                      }}
                    >
                      <Icono icono="pagar" />
                      Pagar
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {error && <div className="alert alert-danger m-3">{error}</div>}
          {avisoIncierto && (
            <AvisoDePagoIncierto mensaje={avisoIncierto} onRevisado={() => setAvisoIncierto('')} clase="mx-3 mt-3" />
          )}
          {errorProveedor && <div className="alert alert-warning py-1 px-2 small mx-3 mt-3">{errorProveedor}</div>}
          {errorPuntosVenta && (
            <div className="alert alert-warning py-1 px-2 small mx-3 mt-3">
              {errorPuntosVenta} No se puede registrar un ajuste hasta que esto se resuelva.
            </div>
          )}

          {cargando && !pagina && <Cargando />}

          {pagina && (
            <>
              <div className="ws-cuenta-filtros">
                <div role="group" aria-label="Filtrar por tipo" className="d-flex flex-wrap ws-cuenta-pastillas">
                  {TIPOS_DE_FILTRO.map((t) => {
                    const encendido = filtros.tipos.includes(t.clave)
                    return (
                      <button
                        key={t.clave}
                        type="button"
                        aria-pressed={encendido}
                        className={`badge rounded-pill ${
                          encendido
                            ? `border-0 bg-${t.color}-subtle text-${t.color}-emphasis`
                            : 'bg-transparent text-muted text-decoration-line-through'
                        }`}
                        style={encendido ? undefined : { border: '1px dashed var(--ws-line-control)' }}
                        onClick={() => alternarTipo(t.clave)}
                      >
                        {t.etiqueta}
                      </button>
                    )
                  })}
                </div>
                <div className="d-flex flex-wrap align-items-center gap-2 small text-muted ws-cuenta-fechas">
                  <div className="d-flex align-items-center gap-2">
                    <label htmlFor="ccp-filtro-desde">Desde</label>
                    <CampoFecha
                      id="ccp-filtro-desde"
                      className="form-control form-control-sm"
                      value={filtros.desde}
                      disabled={filtros.historico}
                      onChange={(valor) => cambiarFiltro({ desde: valor })}
                    />
                  </div>
                  <div className="d-flex align-items-center gap-2">
                    <label htmlFor="ccp-filtro-hasta">Hasta</label>
                    <CampoFecha
                      id="ccp-filtro-hasta"
                      className="form-control form-control-sm"
                      value={filtros.hasta}
                      disabled={filtros.historico}
                      onChange={(valor) => cambiarFiltro({ hasta: valor })}
                    />
                  </div>
                  <div className="form-check mb-0">
                    <input
                      id="ccp-filtro-historico"
                      type="checkbox"
                      className="form-check-input"
                      checked={filtros.historico}
                      onChange={(e) => cambiarFiltro({ historico: e.target.checked })}
                    />
                    <label className="form-check-label" htmlFor="ccp-filtro-historico">
                      Ver histórico completo
                    </label>
                  </div>
                </div>
              </div>

              {cargando && <p className="text-muted px-3 py-2 mb-0">Actualizando…</p>}

              <div className="table-responsive">
                <table className="table table-hover align-middle">
                  <thead>
                    <tr>
                      {COLUMNAS.map((c) => (
                        <EncabezadoOrdenable
                          key={c.clave}
                          columna={c.clave}
                          orden={orden}
                          onAlternar={alternarOrden}
                          className={c.numerica ? 'text-end' : undefined}
                        >
                          {c.titulo}
                        </EncabezadoOrdenable>
                      ))}
                      {puedePagar && (
                        <th scope="col" className="ws-cuenta-acciones">
                          <span className="visually-hidden">Acciones</span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {movimientos.map((m) => {
                      const destino = destinoDelComprobante(m, puedePagar)
                      const aviso = avisoDeMovimiento(m)
                      const pagable = compraPagableDelMovimiento(m)

                      return (
                        <tr key={m.idMovimiento}>
                          <td className="text-nowrap" title={fechaHoraATexto(m.fecha)}>
                            {fechaCorta(m.fecha)}
                          </td>
                          <td>
                            <span className={`badge rounded-pill ${claseDeTipoDeMovimiento(m)}`}>{etiquetaDeTipoDeMovimiento(m)}</span>
                          </td>
                          <td className="text-nowrap">
                            <span className="d-inline-flex align-items-center gap-2">
                              {destino ? (
                                <Link className="fw-semibold" to={destino} target="_blank" rel="noopener">
                                  {referenciaDeMovimiento(m)}
                                </Link>
                              ) : (
                                <span className="text-muted">{referenciaDeMovimiento(m)}</span>
                              )}
                              {aviso && (
                                <span role="img" aria-label={aviso.texto} title={aviso.texto} className="d-inline-flex text-warning-emphasis">
                                  <Icono icono={aviso.icono} />
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="text-muted">{m.detalle ?? '—'}</td>
                          <td className="text-end text-nowrap">{m.importe > 0 ? formatearMoneda(m.importe) : ''}</td>
                          <td className="text-end text-nowrap">{m.importe < 0 ? formatearMoneda(-m.importe) : ''}</td>
                          <td className="text-end text-nowrap fw-semibold">{textoDeSaldo(m.saldoResultante)}</td>
                          {puedePagar && (
                            <td className="ws-cuenta-acciones">
                              {pagable !== null && (
                                <BotonIcono
                                  icono="pagar"
                                  etiqueta={`Pagar ${referenciaDeMovimiento(m)}`}
                                  disabled={refrescando}
                                  onClick={(evento) => {
                                    disparadorRef.current = evento.currentTarget
                                    setCompraAPagar(pagable)
                                  }}
                                />
                              )}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                    {movimientos.length === 0 && (
                      <tr>
                        <td colSpan={COLUMNAS.length + (puedePagar ? 1 : 0)} className="text-center text-muted py-4">
                          {sinTipos ? 'No hay movimientos.' : 'No hay movimientos en el período seleccionado.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="d-flex justify-content-end align-items-center gap-2 border-top ws-pie">
                <span className="small text-muted">
                  Página {numeroDePagina} de {totalPaginas}
                </span>
                {totalPaginas > 1 && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      disabled={numeroDePagina <= 1 || cargando}
                      onClick={() => cambiarPagina(-1)}
                    >
                      Anterior
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      disabled={numeroDePagina >= totalPaginas || cargando}
                      onClick={() => cambiarPagina(1)}
                    >
                      Siguiente
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </Box>

      {pagoAbierto && (
        <AltaDePagoAProveedor
          proveedor={{ id: idProveedor, razonSocial, nombreFantasia: proveedorInfo?.nombreFantasia ?? null }}
          focoDeReserva={disparadorRef}
          onCerrar={() => setPagoAbierto(false)}
          onTerminado={alTerminarElAlta}
        />
      )}

      {compraAPagar && (
        <ModalDePagoDeCompra
          idCompra={compraAPagar.idCompra}
          etiquetaDeLaCompra={`#${compraAPagar.idCompra}`}
          saldoPendiente={compraAPagar.saldoPendiente}
          focoDeReserva={disparadorRef}
          onCerrar={() => setCompraAPagar(null)}
          onPagado={alPagarLaCompra}
        />
      )}

      {modalAjusteAbierto && pagina && puntosVenta && (
        <ModalDeAjusteDeProveedor
          idProveedor={idProveedor}
          razonSocial={razonSocial}
          puntosVenta={puntosVenta}
          saldoActual={pagina.header.saldo}
          onCerrar={() => setModalAjusteAbierto(false)}
          onAntesDeEscribir={() => {
            // regla 3: la escritura deja sin efecto la lectura en vuelo.
            lecturaDescartadaRef.current = cargando
            generacionRef.current += 1
          }}
          onRechazado={() => {
            if (lecturaDescartadaRef.current) cargar()
          }}
          onRegistrado={(movimiento) => {
            setModalAjusteAbierto(false)
            toast.exito(`Ajuste registrado: ${formatearMoneda(movimiento.importe)}.`)
            releerTrasEscribir()
          }}
        />
      )}
    </div>
  )
}

/**
 * Pantalla de estado de cuenta del proveedor (stage-15-cc-proveedores-ledger, Slice 6, design: Web
 * Composition): encabezado (saldo, ajuste y pago) + libro paginado con filtros por tipo, desde/hasta e histórico. Entrada desde la grilla de `Proveedores.tsx` (enlace a
 * una pestaña nueva, sin `location.state`) y desde `ResumenSaldoDeProveedor` (header filtrado de
 * `Compras.tsx`) — `Politicas.OperacionDePos` del lado del servidor (todo rol opera), a diferencia de
 * `/proveedores` que es admin-only: un Vendedor llega acá desde `Compras.tsx`, nunca desde
 * `Proveedores.tsx`.
 */
export function CuentaCorrienteDeProveedor() {
  const { id } = useParams<{ id: string }>()
  const idProveedor = Number(id)
  const idProveedorValido = id !== undefined && Number.isFinite(idProveedor)

  const location = useLocation()
  const proveedorDeState = (location.state as { proveedor?: ProveedorListado } | null)?.proveedor ?? null

  // Sin `location.state` (URL directa, o el link real cuando el llamador no tenía el
  // `ProveedorListado` completo a mano) se resuelve por `GET /api/proveedores/{id}` — Admin-only
  // del lado del servidor (`Politicas.GestionDeCatalogo`, fuera del alcance de esta slice: "cero
  // cambios de API"). Un Vendedor/Supervisor llegando así falla CERRADO SOLO en el nombre (regla
  // 7): el fallback "Proveedor #id" + el aviso quedan visibles, pero el ajuste NUNCA depende de
  // este fetch (judgment-day stage-15 Slice 6, hallazgo CRITICAL — acoplar `puedeAjustar` a este
  // error dejaba al Supervisor sin poder ajustar por el link real, que no pasaba `state`; ver
  // `puedeAjustar` más abajo y tasks.md desviación #44). El estado de cuenta en sí
  // (`OperacionDePos`) sigue cargando y mostrándose igual, porque es un fetch independiente.
  const [proveedorInfo, setProveedorInfo] = useState<ProveedorListado | null>(proveedorDeState)
  const [cargandoProveedor, setCargandoProveedor] = useState(proveedorDeState === null)
  const [errorProveedor, setErrorProveedor] = useState('')
  const generacionProveedorRef = useRef(0)

  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [errorPuntosVenta, setErrorPuntosVenta] = useState('')

  useEffect(() => {
    if (proveedorDeState !== null || !idProveedorValido) {
      setProveedorInfo(proveedorDeState)
      setCargandoProveedor(false)
      setErrorProveedor('')
      return
    }

    let vigente = true
    const miGeneracion = (generacionProveedorRef.current += 1)
    setCargandoProveedor(true)
    setErrorProveedor('')

    clienteDeProveedores
      .obtener(idProveedor)
      .then((proveedor) => {
        if (!vigente || generacionProveedorRef.current !== miGeneracion) return
        setProveedorInfo(proveedor)
      })
      .catch((e) => {
        if (!vigente || generacionProveedorRef.current !== miGeneracion) return
        setProveedorInfo(null)
        setErrorProveedor(e instanceof ErrorApi ? e.message : 'No se pudo confirmar el proveedor.')
      })
      .finally(() => {
        if (!vigente || generacionProveedorRef.current !== miGeneracion) return
        setCargandoProveedor(false)
      })

    return () => {
      vigente = false
    }
  }, [idProveedor, idProveedorValido, proveedorDeState])

  useEffect(() => {
    let vigente = true
    clienteDeOrganizacion
      .listarPuntosVenta()
      .then((lista) => {
        if (!vigente) return
        setPuntosVenta(lista)
      })
      .catch((e) => {
        if (!vigente) return
        setPuntosVenta([])
        setErrorPuntosVenta(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los puntos de venta.')
      })

    return () => {
      vigente = false
    }
  }, [])

  if (!idProveedorValido) {
    return (
      <div className="container-fluid py-4">
        <Box titulo="Estado de cuenta" variante="warning">
          <p className="text-muted">No se especificó el proveedor.</p>
          <Link className="btn btn-outline-secondary" to="/proveedores">
            Volver a proveedores
          </Link>
        </Box>
      </div>
    )
  }

  return (
    <PantallaCuentaCorrienteDeProveedor
      key={idProveedor}
      idProveedor={idProveedor}
      // Al cambiar de ruta, el estado todavía trae al proveedor anterior hasta que corre el efecto.
      proveedorInfo={proveedorInfo?.id === idProveedor ? proveedorInfo : null}
      cargandoProveedor={cargandoProveedor}
      errorProveedor={errorProveedor}
      puntosVenta={puntosVenta}
      errorPuntosVenta={errorPuntosVenta}
    />
  )
}
