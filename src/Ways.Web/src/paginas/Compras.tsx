import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useNavigate } from 'react-router'
import {
  clienteDeCompras,
  esColumnaOrdenableDeCompras,
  esNotaDeCredito,
  ORDEN_POR_DEFECTO_DE_COMPRAS,
  siguienteOrdenDeCompras,
  claseDeBadgeDeEstadoPagoDeLista,
  etiquetaDeEstadoCompra,
  etiquetaDeEstadoPagoDeLista,
  filtrosDeComprasVacios,
  type FiltroDeEstadoPagoDeCompras,
  type FiltrosDeCompras,
  type OrdenDeCompras,
  textoDePagoRegistrado,
} from '../api/compras'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { api, ErrorApi } from '../api/cliente'
import { ROL } from '../api/tipos'
import type {
  CompraListada,
  EstadoCompra,
  OrigenCompra,
  PaginaDe,
  PaginaDeCompras,
  ProveedorListado,
  ResultadoDePagoDeCompra,
  SaldoDeProveedor,
  TipoComprobanteListado,
} from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { Icono } from '../componentes/BotonIcono'
import { EncabezadoOrdenable } from '../componentes/grilla'
import { ModalDeAplicacionDeNotaDeCredito } from '../componentes/ModalDeAplicacionDeNotaDeCredito'
import { ModalDePagoDeCompra } from '../componentes/ModalDePagoDeCompra'
import { ResumenSaldoDeProveedor } from '../componentes/ResumenSaldoDeProveedor'
import { formatearImporte } from '../formato/importes'
import { CampoFecha } from '../componentes/CampoFecha'
import { pluralizar } from '../formato/pluralizar'
import { etiquetaDeProveedor, ordenarProveedoresPorEtiqueta } from './articulos/helpers'
import { AltaRapidaProveedor } from './articulos/AltaRapidaProveedor'
import { AccionesDeCompra } from './compras/AccionesDeCompra'
import {
  accionesDeCompra,
  avisoDeAnulacion,
  etiquetaDeCompra,
  textoDePagosDeLaAnulacion,
  textoDePendiente,
} from './compras/reglasDeAccionesDeCompra'
import { ModalDeAnulacionDeCompra } from './compras/ModalDeAnulacionDeCompra'
import { ModalDePagosDeCompra } from './compras/ModalDePagosDeCompra'
import { fechaDeCalendarioATexto } from './compras/reglasDePagosDeCompra'

const DEMORA_DEBOUNCE_NUMERO_MS = 400

const OPCIONES_ESTADO: { valor: EstadoCompra | ''; etiqueta: string }[] = [
  { valor: '', etiqueta: 'Todos' },
  { valor: 'Borrador', etiqueta: 'Borrador' },
  { valor: 'Confirmada', etiqueta: 'Confirmada' },
  { valor: 'Anulada', etiqueta: 'Anulada' },
]

const OPCIONES_ORIGEN: { valor: OrigenCompra | ''; etiqueta: string }[] = [
  { valor: '', etiqueta: 'Todas' },
  { valor: 'Manual', etiqueta: 'Manual' },
  { valor: 'Asistente', etiqueta: 'Asistente' },
]

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

const OPCIONES_ESTADO_PAGO: { valor: FiltroDeEstadoPagoDeCompras | ''; etiqueta: string }[] = [
  { valor: '', etiqueta: 'Todos' },
  { valor: 'pendiente', etiqueta: 'Pendiente' },
  { valor: 'pagada', etiqueta: 'Pagada' },
]

function claseDeBadgeDeEstado(estado: EstadoCompra): string {
  switch (estado) {
    case 'Borrador':
      return 'text-bg-secondary'
    case 'Confirmada':
      return 'text-bg-success'
    case 'Anulada':
      return 'text-bg-danger'
  }
}

/**
 * Listado de comprobantes de compra (stage-8-compras-transferencias-inventario, Slice 5-6,
 * design: Web Composition): filtros por columna, estado de pago por fila (lo manda el listado) y saldo
 * agregado del proveedor (solo cuando el listado está filtrado por un proveedor puntual — el
 * endpoint de saldo es por-proveedor) y entrada al editor de borrador. La ruta sigue
 * `Politicas.OperacionDePos` (decisión 11: la lectura queda abierta a Vendedor/Supervisor/Admin)
 * — a diferencia de `/proveedores`, que es Admin-only, esta pantalla es el punto de entrada real
 * al saldo para Vendedor/Supervisor (judgment-day stage-8 Slice 6: el saldo tiene que ser
 * alcanzable por todo rol que opera `Politicas.OperacionDePos`, no solo Admin). Reusa la misma
 * pieza presentacional (`ResumenSaldoDeProveedor`) que el panel completo de `Proveedores.tsx`.
 * `puedeEscribir` oculta el botón "Nueva compra" como defensa en profundidad cosmética, la
 * política de escritura real es `GestionDeCatalogo` del lado del servidor.
 */
export function Compras() {
  const { usuario } = useAuth()
  const puedeEscribir = usuario !== null && usuario.rolId === ROL.Admin
  const navigate = useNavigate()

  const [proveedores, setProveedores] = useState<ProveedorListado[] | null>(null)
  const [errorProveedores, setErrorProveedores] = useState('')

  const [tipos, setTipos] = useState<TipoComprobanteListado[] | null>(null)

  const [filtros, setFiltros] = useState<FiltrosDeCompras>(filtrosDeComprasVacios())

  // Parte de Fecha descendente, el orden de siempre del listado, pedido de forma explícita. Si una consulta falla, la
  // tabla desaparece junto con su encabezado: nunca queda un encabezado que declare un orden que las filas no tienen.
  const [orden, setOrden] = useState<OrdenDeCompras>(ORDEN_POR_DEFECTO_DE_COMPRAS)
  const [pagina, setPagina] = useState<PaginaDeCompras | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const generacionRef = useRef(0)

  const [numeroBorrador, setNumeroBorrador] = useState('')
  const demoraNumeroRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [saldoProveedor, setSaldoProveedor] = useState<SaldoDeProveedor | null>(null)
  // La nota de crédito cuyo crédito se está aplicando a facturas; el modal es dueño de sus escrituras y avisa cada cambio.
  const [notaAAplicar, setNotaAAplicar] = useState<CompraListada | null>(null)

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
        setErrorProveedores('')
      })
      .catch((e) => {
        if (proveedoresTokenRef.current !== token) return
        setProveedores((previos) => previos ?? [])
        setErrorProveedores(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los proveedores.')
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
    clienteDeCatalogosFiscales
      .tiposComprobante()
      .then((lista) => {
        if (!vigente) return
        setTipos(lista.filter((t) => t.clase === 'Compra'))
      })
      .catch(() => {
        if (vigente) setTipos([])
      })

    return () => {
      vigente = false
    }
  }, [])

  // regla 2: cada cambio de filtro dispara una nueva consulta — una respuesta desactualizada
  // nunca puede pisar la más reciente.
  /** Resuelve `true` si la lectura llegó (o la reemplazó otra más nueva) y `false` si falló: nunca rechaza. */
  const cargar = useCallback((): Promise<boolean> => {
    const miGeneracion = (generacionRef.current += 1)
    setCargando(true)
    setError('')

    return clienteDeCompras
      .listar(filtros, orden)
      .then((datos) => {
        if (generacionRef.current !== miGeneracion) return true
        setPagina(datos)
        return true
      })
      .catch((e) => {
        if (generacionRef.current !== miGeneracion) return true
        setPagina(null)
        setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras.')
        return false
      })
      .finally(() => {
        if (generacionRef.current !== miGeneracion) return
        setCargando(false)
      })
  }, [filtros, orden])

  // Ascendente → descendente → Fecha descendente. Cambiar el orden vuelve a la página 1 y conserva los filtros; los dos
  // setState se agrupan en un solo render, es decir en una sola consulta.
  function alternarOrden(columna: string) {
    if (!esColumnaOrdenableDeCompras(columna)) return
    setAviso('')
    setOrden((actual) => siguienteOrdenDeCompras(actual, columna))
    setFiltros((prev) => (prev.pagina === 1 ? prev : { ...prev, pagina: 1 }))
  }

  useEffect(() => {
    void cargar()
  }, [cargar])

  // Sube cuando un pago o una anulación cambia lo que debe el proveedor: el resumen de saldo se vuelve a pedir.
  const [versionDeSaldo, setVersionDeSaldo] = useState(0)

  useEffect(() => {
    setSaldoProveedor(null)
    if (filtros.idProveedor === null) return

    let vigente = true
    clienteDeCompras
      .obtenerSaldoDeProveedor(filtros.idProveedor)
      .then((saldo) => {
        if (!vigente) return
        setSaldoProveedor(saldo)
      })
      .catch(() => {
        // El saldo agregado es un enriquecimiento, no un dato crítico del listado: una falla acá no bloquea la tabla.
        if (vigente) setSaldoProveedor(null)
      })

    return () => {
      vigente = false
    }
  }, [filtros.idProveedor, versionDeSaldo])

  const proveedorPorId = useMemo(() => {
    const indice: Record<number, ProveedorListado> = {}
    for (const p of proveedores ?? []) indice[p.id] = p
    return indice
  }, [proveedores])

  const tipoPorId = useMemo(() => {
    const indice: Record<number, TipoComprobanteListado> = {}
    for (const t of tipos ?? []) indice[t.id] = t
    return indice
  }, [tipos])

  function cambiarFiltro(cambios: Partial<Omit<FiltrosDeCompras, 'pagina' | 'tamanio'>>) {
    setAviso('')
    setFiltros((prev) => ({ ...prev, ...cambios, pagina: 1 }))
  }

  useEffect(
    () => () => {
      if (demoraNumeroRef.current) clearTimeout(demoraNumeroRef.current)
    },
    [],
  )

  function aplicarNumero(numero: string) {
    if (demoraNumeroRef.current) clearTimeout(demoraNumeroRef.current)
    demoraNumeroRef.current = null
    cambiarFiltro({ numero })
  }

  function escribirNumero(texto: string) {
    setNumeroBorrador(texto)
    if (demoraNumeroRef.current) clearTimeout(demoraNumeroRef.current)
    demoraNumeroRef.current = setTimeout(() => aplicarNumero(texto), DEMORA_DEBOUNCE_NUMERO_MS)
  }

  function limpiarFiltros() {
    if (demoraNumeroRef.current) clearTimeout(demoraNumeroRef.current)
    demoraNumeroRef.current = null
    setNumeroBorrador('')
    setAviso('')
    setFiltros((prev) => ({ ...filtrosDeComprasVacios(), tamanio: prev.tamanio }))
  }

  function cambiarPagina(delta: number) {
    setAviso('')
    setFiltros((prev) => ({ ...prev, pagina: Math.max(1, prev.pagina + delta) }))
  }

  function crearBorrador() {
    navigate('/compras/nueva')
  }

  // ---- escrituras: nuevo proveedor, pagar y anular -------------------------------------------------
  const [aviso, setAviso] = useState('')
  const [proveedorNuevoAbierto, setProveedorNuevoAbierto] = useState(false)
  const [pagando, setPagando] = useState<CompraListada | null>(null)
  const [verPagos, setVerPagos] = useState<CompraListada | null>(null)
  const [anulacion, setAnulacion] = useState<CompraListada | null>(null)
  const [anulando, setAnulando] = useState(false)
  const [errorAnular, setErrorAnular] = useState('')
  // Reentrada síncrona: dos clics en el mismo tick leen el mismo `anulando` del render, la ref no.
  const anulandoRef = useRef(false)
  const botonNuevoProveedorRef = useRef<HTMLButtonElement>(null)

  // Mientras la anulación está en vuelo (refresco incluido) el diálogo queda inerte y ninguna fila responde, así que
  // nada puede reemplazar ni reabrir lo que su respuesta escribe; la pantalla no navega: la respuesta va sin token.
  const bloqueado = anulando

  function abrirAnulacion(compra: CompraListada) {
    setAviso('')
    setErrorAnular('')
    setAnulacion(compra)
  }

  function cerrarAnulacion() {
    setAnulacion(null)
    setErrorAnular('')
  }

  async function anular() {
    if (anulacion === null || anulandoRef.current) return
    anulandoRef.current = true
    setAnulando(true)
    setErrorAnular('')
    try {
      await clienteDeCompras.anular(anulacion.id)
      setAviso(avisoDeAnulacion(anulacion.cantidadDePagos))
      setVersionDeSaldo((v) => v + 1)
      // El diálogo se cierra recién con el listado ya refrescado: si la fila desapareció por los filtros, el foco vuelve
      // al destino de reserva. Este lo descarta si está inerte, y el modal lo lee en el mismo commit que lo desmonta,
      // así que `bloqueado` se levanta antes en un commit propio (nada puede ocurrir entre ambos: es síncrono).
      await cargar()
      flushSync(() => setAnulando(false))
      setAnulacion(null)
    } catch (e) {
      setErrorAnular(e instanceof ErrorApi ? e.message : 'No se pudo anular la compra.')
    } finally {
      anulandoRef.current = false
      setAnulando(false)
    }
  }

  function alPagar(resultado: ResultadoDePagoDeCompra) {
    setPagando(null)
    setAviso(textoDePagoRegistrado(resultado, formatearMoneda))
    setVersionDeSaldo((v) => v + 1)
    void cargar()
  }

  // Quitar un pago de la compra cambia su saldo y el del proveedor: la grilla y el resumen se vuelven a leer, y el modal de
  // pagos espera a que termine para cerrar su confirmación.
  async function alQuitarPago(): Promise<boolean> {
    setVersionDeSaldo((v) => v + 1)
    return cargar()
  }

  function pagarSaldoDesdeLosPagos(saldoPendiente: number) {
    if (verPagos === null) return
    setAviso('')
    setPagando({ ...verPagos, saldoPendiente })
    setVerPagos(null)
  }

  function alCrearProveedor(creado: ProveedorListado) {
    proveedoresCreadosRef.current = [...proveedoresCreadosRef.current.filter((c) => c.id !== creado.id), creado]
    setProveedores((previos) =>
      ordenarProveedoresPorEtiqueta([...(previos ?? []).filter((p) => p.id !== creado.id), creado]),
    )
    setProveedorNuevoAbierto(false)
    setAviso('Proveedor creado.')
    cargarProveedores()
  }

  const totalPaginas = pagina ? Math.max(1, Math.ceil(pagina.total / pagina.tamanio)) : 1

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
      <button type="button" className="btn btn-sm btn-success text-nowrap" onClick={crearBorrador}>
        Nueva compra
      </button>
    </nav>
  ) : undefined

  return (
    <div className="container-fluid py-4">
      <Box titulo="Compras" variante="inverse" herramientas={herramientas}>
        {error && <div className="alert alert-danger">{error}</div>}
        {errorProveedores && <div className="alert alert-warning py-1 px-2 small">{errorProveedores}</div>}
        {/* La región en vivo está siempre montada: un texto que aparece junto con su región no se anuncia. */}
        <div role="status" className={aviso ? 'alert alert-success py-2 px-3 small' : undefined}>
          {aviso}
        </div>

        {saldoProveedor && (
          <div className="border p-3 mb-3 bg-body">
            {/* stage-15-cc-proveedores-ledger (Slice 6, judgment-day hallazgo CRITICAL): `proveedorPorId`
                ya trae el listado completo (fetch de montaje) — se lo pasamos a `ResumenSaldoDeProveedor`
                para que el link real cargue con `location.state.proveedor`. Si el id todavía no está en
                el índice (listado aún cargando), el Link va sin `state` y la pantalla destino degrada
                con gracia. */}
            <ResumenSaldoDeProveedor
              saldo={saldoProveedor.saldo}
              idProveedor={saldoProveedor.idProveedor}
              proveedor={proveedorPorId[saldoProveedor.idProveedor]}
            />
          </div>
        )}

        <div className="table-responsive">
          <table className="table table-sm table-striped table-bordered align-middle">
            <thead>
              {pagina && (
                <tr>
                  <EncabezadoOrdenable columna="numero" orden={orden} onAlternar={alternarOrden}>
                    Número
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="proveedor" orden={orden} onAlternar={alternarOrden}>
                    Proveedor
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="tipo" orden={orden} onAlternar={alternarOrden}>
                    Tipo
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="estado" orden={orden} onAlternar={alternarOrden}>
                    Estado
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="estadoPago" orden={orden} onAlternar={alternarOrden}>
                    Estado de pago
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="fechaComprobante" orden={orden} onAlternar={alternarOrden}>
                    Fecha
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="total" orden={orden} onAlternar={alternarOrden} className="text-end">
                    Total
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="pendiente" orden={orden} onAlternar={alternarOrden} className="text-end">
                    Pendiente
                  </EncabezadoOrdenable>
                  <th scope="col" className="text-end">
                    Acciones
                  </th>
                </tr>
              )}
              <tr>
                <td>
                  <input
                    type="search"
                    aria-label="Filtrar por número"
                    placeholder="Número"
                    className="form-control form-control-sm mb-1"
                    value={numeroBorrador}
                    onChange={(e) => escribirNumero(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') aplicarNumero(numeroBorrador)
                    }}
                  />
                  <select
                    aria-label="Origen del comprobante"
                    className="form-select form-select-sm"
                    value={filtros.origen ?? ''}
                    onChange={(e) => cambiarFiltro({ origen: e.target.value === '' ? null : (e.target.value as OrigenCompra) })}
                  >
                    {OPCIONES_ORIGEN.map((o) => (
                      <option key={o.valor} value={o.valor}>
                        {o.etiqueta}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label="Filtrar por proveedor"
                    className="form-select form-select-sm"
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
                </td>
                <td>
                  <select
                    aria-label="Filtrar por tipo"
                    className="form-select form-select-sm"
                    value={filtros.idTipoComprobante ?? ''}
                    onChange={(e) => cambiarFiltro({ idTipoComprobante: e.target.value === '' ? null : Number(e.target.value) })}
                  >
                    <option value="">Todos</option>
                    {(tipos ?? []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.codigo}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label="Filtrar por estado"
                    className="form-select form-select-sm"
                    value={filtros.estado ?? ''}
                    onChange={(e) => cambiarFiltro({ estado: e.target.value === '' ? null : (e.target.value as EstadoCompra) })}
                  >
                    {OPCIONES_ESTADO.map((o) => (
                      <option key={o.valor} value={o.valor}>
                        {o.etiqueta}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label="Filtrar por estado de pago"
                    className="form-select form-select-sm"
                    value={filtros.estadoPago ?? ''}
                    onChange={(e) =>
                      cambiarFiltro({ estadoPago: e.target.value === '' ? null : (e.target.value as FiltroDeEstadoPagoDeCompras) })
                    }
                  >
                    {OPCIONES_ESTADO_PAGO.map((o) => (
                      <option key={o.valor} value={o.valor}>
                        {o.etiqueta}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <CampoFecha
                    aria-label="Fecha desde"
                    className="form-control form-control-sm mb-1"
                    value={filtros.fechaComprobanteDesde}
                    onChange={(valor) => cambiarFiltro({ fechaComprobanteDesde: valor })}
                  />
                  <CampoFecha
                    aria-label="Fecha hasta"
                    className="form-control form-control-sm"
                    value={filtros.fechaComprobanteHasta}
                    onChange={(valor) => cambiarFiltro({ fechaComprobanteHasta: valor })}
                  />
                </td>
                <td />
                <td />
                <td className="text-end">
                  <button type="button" className="btn btn-sm btn-outline-secondary" onClick={limpiarFiltros}>
                    Limpiar
                  </button>
                </td>
              </tr>
            </thead>
            {pagina && (
              <tbody>
                {pagina.items.map((c: CompraListada) => {
                  const tipo = tipoPorId[c.idTipoComprobante] ?? null
                  const notaDeCredito = esNotaDeCredito(tipo)
                  const numero = etiquetaDeCompra(c)
                  return (
                    <tr key={c.id}>
                      <td className="text-nowrap">
                        {numero}
                        {c.origen === 'Asistente' && (
                          <span
                            role="img"
                            aria-label="Cargada por el asistente"
                            title="Cargada por el asistente"
                            className="ms-2 text-warning-emphasis"
                          >
                            <Icono icono="asistente" />
                          </span>
                        )}
                      </td>
                      <td>{c.nombreProveedor ?? `Proveedor #${c.idProveedor}`}</td>
                      <td>
                        {tipo?.codigo ?? `#${c.idTipoComprobante}`}
                        {notaDeCredito && <span className="badge text-bg-warning ms-2">Nota de crédito</span>}
                      </td>
                      <td>
                        <span className={`badge ${claseDeBadgeDeEstado(c.estado)}`}>{etiquetaDeEstadoCompra(c.estado)}</span>
                      </td>
                      <td>
                        {etiquetaDeEstadoPagoDeLista(c.estadoPago) ? (
                          <span className={`badge ${claseDeBadgeDeEstadoPagoDeLista(c.estadoPago)}`}>
                            {etiquetaDeEstadoPagoDeLista(c.estadoPago)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="text-nowrap">{fechaDeCalendarioATexto(c.fechaComprobante)}</td>
                      <td className="text-end text-nowrap">
                        {notaDeCredito ? `−${formatearMoneda(c.total)}` : formatearMoneda(c.total)}
                      </td>
                      <td className="text-end text-nowrap">{textoDePendiente(c.saldoPendiente)}</td>
                      <td className="text-end text-nowrap">
                        <AccionesDeCompra
                          acciones={accionesDeCompra(c, tipo, puedeEscribir)}
                          bloqueado={bloqueado}
                          onPagar={() => {
                            setAviso('')
                            setPagando(c)
                          }}
                          onAplicar={() => {
                            setAviso('')
                            setNotaAAplicar(c)
                          }}
                          onVerPagos={() => {
                            setAviso('')
                            setVerPagos(c)
                          }}
                          onAnular={() => abrirAnulacion(c)}
                        />
                      </td>
                    </tr>
                  )
                })}
                {pagina.items.length === 0 && (
                  <tr>
                    <td colSpan={9} className="text-center text-muted py-4">
                      No hay compras que coincidan con los filtros.
                    </td>
                  </tr>
                )}
              </tbody>
            )}
            {pagina && (
              <tfoot>
                <tr className="fw-bold">
                  <th scope="row" colSpan={6}>
                    Totales
                  </th>
                  <td className="text-end text-nowrap">{formatearMoneda(pagina.totalImporte)}</td>
                  <td className="text-end text-nowrap">{formatearMoneda(pagina.totalPendiente)}</td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {cargando && !pagina && <Cargando />}

        {notaAAplicar && (
          <ModalDeAplicacionDeNotaDeCredito
            idNota={notaAAplicar.id}
            etiquetaDeLaNota={notaAAplicar.numeroExterno ?? `#${notaAAplicar.id}`}
            idProveedor={notaAAplicar.idProveedor}
            onCerrar={() => setNotaAAplicar(null)}
            onCambio={cargar}
          />
        )}

        {pagina && (
          <>
            <div className="d-flex justify-content-between align-items-center">
              <span className="small text-muted">
                Página {pagina.pagina} de {totalPaginas} — {pluralizar(pagina.total, 'compra')}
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

      {pagando && (
        <ModalDePagoDeCompra
          idCompra={pagando.id}
          etiquetaDeLaCompra={etiquetaDeCompra(pagando)}
          saldoPendiente={pagando.saldoPendiente}
          focoDeReserva={botonNuevoProveedorRef}
          onCerrar={() => setPagando(null)}
          onPagado={alPagar}
        />
      )}

      {verPagos && (
        <ModalDePagosDeCompra
          compra={verPagos}
          notaDeCredito={esNotaDeCredito(tipoPorId[verPagos.idTipoComprobante] ?? null)}
          focoDeReserva={botonNuevoProveedorRef}
          onCerrar={() => setVerPagos(null)}
          onPagarSaldo={pagarSaldoDesdeLosPagos}
          onPagoQuitado={alQuitarPago}
        />
      )}

      {anulacion && (
        <ModalDeAnulacionDeCompra
          numero={etiquetaDeCompra(anulacion)}
          proveedor={anulacion.nombreProveedor ?? `Proveedor #${anulacion.idProveedor}`}
          total={anulacion.total}
          textoDePagos={textoDePagosDeLaAnulacion(anulacion.cantidadDePagos, anulacion.importePagado)}
          revierteStock={anulacion.tieneArticulos}
          anulando={anulando}
          bloqueado={bloqueado}
          error={errorAnular}
          focoDeReserva={botonNuevoProveedorRef}
          onConfirmar={() => void anular()}
          onCancelar={cerrarAnulacion}
        />
      )}
    </div>
  )
}
