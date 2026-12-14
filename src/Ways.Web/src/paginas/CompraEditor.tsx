import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import {
  aSolicitudDeCompra,
  calcularTotalesDeCompra,
  clienteDeCompras,
  discriminaIvaEfectivo,
  esNotaDeCredito,
  esBorradorCargadoPorElAsistente,
  etiquetaDeEstadoCompra,
  itemAFormulario,
  ivaImpresoDesdeDetalle,
  lineaCompletaParaEnvio,
  lineaDeCompraVacia,
  lineaDesdeCoberturaDeOrden,
  lineasDeOrdenEnModo,
  lineaFormularioACalculo,
  normalizarFilas,
  completarConArticulo,
  percepcionesAplicables,
  reconvertirImportesPorModo,
  claseDeBadgeDeEstadoPagoDeLista,
  etiquetaDeEstadoPagoDeLista,
  fechaDeHoyParaPago,
  sePuedeAjustarElRedondeo,
  textoDePagoRegistrado,
  type EncabezadoDeCompraFormulario,
  type LineaDeCompraFormulario,
  type ModoDePreciosDeCompra,
} from '../api/compras'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import { clienteDePagos, clienteDePagosDeAdministracion } from '../api/registroDePagos'
import { clienteDeOrdenesDeCompra, porcentajesConAlicuotasDeItems } from '../api/ordenesDeCompra'
import { clienteDeOrganizacion } from '../api/organizacion'
import { clienteDePrecios } from '../api/precios'
import { clienteDeProveedores, type OpcionDeProveedorDeCompra } from '../api/proveedores'
import { ROL } from '../api/tipos'
import type {
  AlicuotaIvaListado,
  CompraDetalle,
  PagoDeAdministracionListado,
  ListaPrecioListado,
  OrdenDeCompraDetalle,
  PuntoVentaListado,
  ResultadoAnulacion,
  ResultadoAplicarPrecio,
  ResultadoDePagoDeCompra,
  TipoComprobanteListado,
  TipoDePercepcion,
} from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { useIdDePuntoVentaDeSesion } from '../puntoVenta/useIdDePuntoVentaDeSesion'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { ModalDeAplicacionDeNotaDeCredito } from '../componentes/ModalDeAplicacionDeNotaDeCredito'
import { ModalDePagoDeCompra } from '../componentes/ModalDePagoDeCompra'
import { NotasDeCreditoAplicadasDeCompra } from '../componentes/NotasDeCreditoAplicadasDeCompra'
import { Icono } from '../componentes/BotonIcono'
import { formatearImporte } from '../formato/importes'
import { DesgloseDeIvaDeCompra } from './DesgloseDeIvaDeCompra'
import { useMontado } from './familias/useMontado'
import {
  alElegirProveedor,
  basesDePercepcion,
  conSugerenciasDePercepcion,
  editarPercepcion,
  percepcionesDesdeDetalle,
  percepcionesRecalculadas,
  recalcularPercepcion,
  resolverPercepciones,
  type ReferenciaDePercepciones,
} from './sugerenciasDePercepcion'
import { PercepcionesDeCompra } from './PercepcionesDeCompra'
import { useUnidadesDeVentaDeLineas } from './useUnidadesDeVentaDeLineas'
import { AccionesDeCabeceraDeCompra } from './compras/AccionesDeCabeceraDeCompra'
import { ModalDePagosDeCompra } from './compras/ModalDePagosDeCompra'
import { TablaDeItemsDeSoloLectura } from './compras/TablaDeItemsDeSoloLectura'
import { EdicionDeProveedorEnLugar } from './proveedores/EdicionDeProveedorEnLugar'
import {
  faltanDatosFiscalesDelProveedor,
  MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES,
  proveedoresOfrecidos,
  textoDePercepcionesDelProveedor,
} from './compras/proveedorDeCompra'
import { mensajeDeErrorDeCompra } from './compras/erroresDeCompra'
import { AvisoDeNumeroDuplicado } from './compras/AvisoDeNumeroDuplicado'
import { AVISO_DE_EDICION_DE_COMPRA, mensajeDeErrorDeEdicion } from './compras/errorDeEdicionDeCompra'
import { CampoNumeroDeComprobante } from './compras/CampoNumeroDeComprobante'
import { useDuplicadosDeCompra } from './compras/useDuplicadosDeCompra'
import { SelectorDeFacturaAsociada } from './compras/SelectorDeFacturaAsociada'
import { FacturaCorregida } from './compras/FacturaCorregida'
import { GrillaDeItemsDeCompra } from './compras/GrillaDeItemsDeCompra'
import { BloqueDeImpuestos, BloqueDeTotales, ImpuestosYTotales } from './compras/BloquesDeImpuestosYTotales'
import { fechaDeCalendarioATexto } from './compras/reglasDePagosDeCompra'
import { accionesDeCabeceraDeCompra, textoDePagosDeLaAnulacion } from './compras/reglasDeAccionesDeCompra'
import { ModalDeAnulacionDeCompra } from './compras/ModalDeAnulacionDeCompra'
import { ConfirmacionDeDesvincular } from './ordenesDeCompra/ConfirmacionDeDesvincular'
import {
  hayCambiosSinGuardar,
  huellaDeFormulario,
  lineasIncompletas,
  mensajeDeLoQueImpideGuardar,
} from './compras/validacionDeCompra'
import { CampoFecha } from '../componentes/CampoFecha'
import { fechaHoraATexto } from '../formato/fechas'
import { toast } from '../toasts/toasts'

function formatearMoneda(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

function formatearFechaHora(iso: string | null): string {
  return iso ? fechaHoraATexto(iso) : '—'
}

/** `pago.fecha` es un `timestamptz` (instante) — el `<input type="date">` de
 * `fechaComprobante` necesita el día LOCAL, mismo criterio que el resto de esta web (nunca el día
 * UTC, que puede desplazarse un día en ART). */
function fechaLocalDesdeIso(iso: string): string {
  const d = new Date(iso)
  const anio = d.getFullYear()
  const mes = String(d.getMonth() + 1).padStart(2, '0')
  const dia = String(d.getDate()).padStart(2, '0')
  return `${anio}-${mes}-${dia}`
}

/** Día de la recepción que propone una orden: la fecha esperada, sin pasar de hoy (un comprobante no se fecha a futuro). */
function fechaDeComprobanteDesdeOrden(fechaEsperada: string | null, fechaDeHoy: string): string {
  if (!fechaEsperada) return fechaDeHoy
  const dia = fechaEsperada.slice(0, 10)
  return dia < fechaDeHoy ? dia : fechaDeHoy
}

function encabezadoVacio(fechaDeHoy: string): EncabezadoDeCompraFormulario {
  return {
    idProveedor: '',
    idTipoComprobante: '',
    idPuntoVenta: '',
    numeroExterno: '',
    fechaComprobante: fechaDeHoy,
    observaciones: '',
    idOrdenCompra: null,
    idComprobanteCompraAsociado: null,
    discriminaIva: null,
    ivaImpreso: {},
    preciosIncluyenIva: false,
    percepciones: [],
  }
}

function encabezadoDesdeDetalle(c: CompraDetalle): EncabezadoDeCompraFormulario {
  return {
    idProveedor: c.idProveedor,
    idTipoComprobante: c.idTipoComprobante,
    idPuntoVenta: c.idPuntoVenta,
    numeroExterno: c.numeroExterno ?? '',
    fechaComprobante: c.fechaComprobante ?? '',
    observaciones: c.observaciones ?? '',
    idOrdenCompra: c.idOrdenCompra,
    idComprobanteCompraAsociado: c.idComprobanteCompraAsociado ?? null,
    discriminaIva: c.discriminaIva,
    ivaImpreso: ivaImpresoDesdeDetalle(c),
    preciosIncluyenIva: c.preciosIncluyenIva,
    percepciones: percepcionesDesdeDetalle(c.percepciones),
  }
}

// ---- Panel de aplicar precio sugerido ----------------------------------------------------------

type PropsPanelAplicarPrecios = {
  idCompra: number
  listas: ListaPrecioListado[]
  disabled: boolean
  onAntesDeEscribir: () => void
  onAplicado: (resultados: ResultadoAplicarPrecio[]) => void
  onError: () => void
}

function PanelAplicarPrecios({ idCompra, listas, disabled, onAntesDeEscribir, onAplicado, onError }: PropsPanelAplicarPrecios) {
  const [idListaPrecio, setIdListaPrecio] = useState<number | ''>(listas[0]?.id ?? '')
  const [confirmarReemplazo, setConfirmarReemplazo] = useState(false)
  const [aplicando, setAplicando] = useState(false)
  const aplicandoRef = useRef(false)
  const [error, setError] = useState('')
  const [resultados, setResultados] = useState<ResultadoAplicarPrecio[] | null>(null)

  async function aplicar() {
    // regla 9: guard de reentrancia de primera línea.
    if (aplicandoRef.current) return
    if (idListaPrecio === '') {
      setError('Elegí una lista de precios.')
      return
    }

    aplicandoRef.current = true
    setAplicando(true)
    setError('')
    // El flag de "en vuelo" también se levanta en el padre (`aplicandoPrecios`, plegado en
    // `ocupado`): mientras esta escritura está en curso, anular (y cualquier otra acción que la
    // pudiera supersedear) queda bloqueado — regla 9, gate simétrico con anulando.
    onAntesDeEscribir()

    try {
      const resultado = await clienteDeCompras.aplicarPrecios(idCompra, { idListaPrecio, confirmarReemplazo })
      aplicandoRef.current = false
      setAplicando(false)
      setResultados(resultado)
      // regla 6: un 2xx nunca se reporta como fallo — incluso si alguna línea individual vino con
      // `aplicado: false`, la respuesta 2xx en sí es un éxito de la operación (partial success es
      // el contrato honesto, design decisión 8).
      onAplicado(resultado)
    } catch (e) {
      aplicandoRef.current = false
      setAplicando(false)
      setError(e instanceof ErrorApi ? e.message : 'No se pudo aplicar el precio sugerido.')
      onError()
    }
  }

  return (
    <div className="border rounded-3 p-3 mt-3">
      <strong>Aplicar precio sugerido</strong>
      {error && <div className="alert alert-danger py-1 px-2 small mt-2">{error}</div>}
      <div className="row g-2 align-items-end mt-1">
        <div className="col-md-4">
          <label className="form-label" htmlFor="compra-lista-precio">
            Lista de precios
          </label>
          <select
            id="compra-lista-precio"
            className="form-select"
            value={idListaPrecio}
            disabled={disabled || aplicando}
            onChange={(e) => setIdListaPrecio(e.target.value === '' ? '' : Number(e.target.value))}
          >
            <option value="">Elegir…</option>
            {listas.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md-5">
          <div className="form-check">
            <input
              id="compra-confirmar-reemplazo"
              type="checkbox"
              className="form-check-input"
              checked={confirmarReemplazo}
              disabled={disabled || aplicando}
              onChange={(e) => setConfirmarReemplazo(e.target.checked)}
            />
            <label className="form-check-label" htmlFor="compra-confirmar-reemplazo">
              Confirmar reemplazo de un precio pendiente existente
            </label>
          </div>
        </div>
        <div className="col-md-3 text-md-end">
          <button type="button" className="btn btn-outline-secondary" disabled={disabled || aplicando} onClick={aplicar}>
            {aplicando ? 'Aplicando…' : 'Aplicar'}
          </button>
        </div>
      </div>

      {resultados && (
        <table className="table table-sm table-bordered mt-3 mb-0">
          <thead>
            <tr>
              <th>Línea</th>
              <th>Artículo</th>
              <th>Resultado</th>
              <th className="text-end">Precio</th>
            </tr>
          </thead>
          <tbody>
            {resultados.map((r) => (
              <tr key={r.orden}>
                <td>{r.orden}</td>
                <td>#{r.idArticulo}</td>
                <td>{r.aplicado ? 'Aplicado' : (r.error ?? 'No aplicado')}</td>
                <td className="text-end">{r.precio === null ? '—' : formatearMoneda(r.precio)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

// ---- Pantalla principal -------------------------------------------------------------------------

type PropsPantalla = { idCompra: number | null; idOrdenCompra: number | null; idDesdePago: number | null }

/** Lo que `guardar` deja en el estado de la navegación al aterrizar en el borrador recién creado:
 * la pantalla de destino arranca con el resultado de la acción a la vista. */
type EstadoDeNavegacion = {
  aviso?: string
  advertencia?: string
  error?: string
  pagoVinculado?: boolean
  errorVincularPago?: string
}

/** Remontada por `key={idCompra ?? 'nuevo-' + (idOrdenCompra ?? 's')}` (react-async-state regla 8)
 * — ningún estado de acá (borrador en edición, paneles de confirmar/anular) sobrevive a un cambio
 * de compra. */
function PantallaCompraEditor({ idCompra, idOrdenCompra, idDesdePago }: PropsPantalla) {
  const navigate = useNavigate()
  const { usuario } = useAuth()
  const puedeEscribir = usuario !== null && usuario.rolId === ROL.Admin
  // Crear artículos es del Admin (`/articulos` es admin-only): se pide aparte de escribir compras para que ampliar una no abra la otra.
  const puedeCrearArticulos = usuario !== null && usuario.rolId === ROL.Admin

  const esNuevo = idCompra === null

  // ---- referencia (proveedores/tipos/alícuotas/puntos de venta/listas) ------------------------
  // Los proveedores dependen de la empresa del punto de venta elegido: se leen en un efecto propio, más abajo.
  const [proveedores, setProveedores] = useState<OpcionDeProveedorDeCompra[] | null>(null)
  const [errorProveedores, setErrorProveedores] = useState('')
  const [versionDeProveedores, setVersionDeProveedores] = useState(0)
  const [tipos, setTipos] = useState<TipoComprobanteListado[] | null>(null)
  const [alicuotas, setAlicuotas] = useState<AlicuotaIvaListado[] | null>(null)
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [listasPrecio, setListasPrecio] = useState<ListaPrecioListado[] | null>(null)
  const [errorReferencia, setErrorReferencia] = useState('')

  useEffect(() => {
    let vigente = true
    const marcarError = (mensaje: string) => {
      if (vigente) setErrorReferencia((prev) => (prev ? `${prev} ${mensaje}` : mensaje))
    }

    clienteDeCatalogosFiscales
      .tiposComprobante()
      .then((lista) => vigente && setTipos(lista.filter((t) => t.clase === 'Compra' && t.activo)))
      .catch(() => {
        setTipos([])
        marcarError('No se pudieron cargar los tipos de comprobante.')
      })

    clienteDeCatalogosFiscales
      .alicuotasIva()
      .then((lista) => vigente && setAlicuotas(lista))
      .catch(() => {
        setAlicuotas([])
        marcarError('No se pudieron cargar las alícuotas de IVA.')
      })

    clienteDeOrganizacion
      .listarPuntosVenta()
      .then((lista) => vigente && setPuntosVenta(lista))
      .catch(() => {
        setPuntosVenta([])
        marcarError('No se pudieron cargar los puntos de venta.')
      })

    clienteDePrecios
      .listasDePrecio()
      .then((lista) => vigente && setListasPrecio(lista.filter((l) => l.activo)))
      .catch(() => {
        setListasPrecio([])
        // La lista de precios solo hace falta para "aplicar precio sugerido" — no bloquea el
        // resto de la pantalla, a diferencia de proveedores/tipos/alícuotas/puntos de venta.
      })

    return () => {
      vigente = false
    }
  }, [])

  const referenciaLista = tipos !== null && alicuotas !== null && puntosVenta !== null
  const referenciaOk = referenciaLista && errorReferencia === '' && errorProveedores === ''

  const porcentajePorAlicuota = useMemo(() => {
    const indice: Record<number, number> = {}
    for (const a of alicuotas ?? []) indice[a.id] = a.porcentaje
    return indice
  }, [alicuotas])

  // ---- carga de la compra existente (edición) --------------------------------------------------
  const [compra, setCompra] = useState<CompraDetalle | null>(null)
  const [cargandoCompra, setCargandoCompra] = useState(!esNuevo)
  const [errorCompra, setErrorCompra] = useState('')
  const generacionRef = useRef(0)
  // Edición de una compra CONFIRMADA (E6): el formulario del borrador se habilita sobre el mismo detalle.
  const [editando, setEditando] = useState(false)

  useEffect(() => {
    if (esNuevo || idCompra === null) return
    let vigente = true
    const miGeneracion = (generacionRef.current += 1)
    setCargandoCompra(true)
    setErrorCompra('')

    clienteDeCompras
      .obtener(idCompra)
      .then((detalle) => {
        if (!vigente || generacionRef.current !== miGeneracion) return
        setCompra(detalle)
      })
      .catch((e) => {
        if (!vigente || generacionRef.current !== miGeneracion) return
        setCompra(null)
        setErrorCompra(e instanceof ErrorApi ? e.message : 'No se pudo cargar la compra.')
      })
      .finally(() => {
        if (!vigente || generacionRef.current !== miGeneracion) return
        setCargandoCompra(false)
      })

    return () => {
      vigente = false
    }
  }, [esNuevo, idCompra])

  // ---- pre-carga desde una orden de compra (stage-16-ordenes-de-compra, Slice 6): "Registrar
  // recepción" de OrdenDeCompra.tsx navega acá con `?idOrdenCompra=`; se resuelve UNA vez, solo
  // para un borrador NUEVO (una compra existente ya trae su propio idOrdenCompra, decisión
  // congelada al confirmar) — design: "pre-fills idProveedor, idPuntoVenta, idOrdenCompra and one
  // line per artículo with Pendiente > 0". -----------------------------------------------------
  const [ordenParaPrecargar, setOrdenParaPrecargar] = useState<OrdenDeCompraDetalle | null>(null)
  const [errorOrdenParaPrecargar, setErrorOrdenParaPrecargar] = useState('')

  useEffect(() => {
    if (!esNuevo || idOrdenCompra === null) return
    let vigente = true

    clienteDeOrdenesDeCompra
      .obtener(idOrdenCompra)
      .then((detalle) => {
        if (!vigente) return
        setOrdenParaPrecargar(detalle)
      })
      .catch((e) => {
        if (!vigente) return
        setErrorOrdenParaPrecargar(e instanceof ErrorApi ? e.message : 'No se pudo cargar la orden de compra a recepcionar.')
      })

    return () => {
      vigente = false
    }
  }, [esNuevo, idOrdenCompra])

  // ---- pre-carga desde un pago (stage-gasto-a-compra, PR4): "Crear compra" de Pagos.tsx navega
  // acá con `?desdePago=` — se resuelve UNA vez, para un borrador NUEVO, y el vínculo se re-arma
  // automáticamente al confirmar (ver `confirmar` más abajo). El id sobrevive al remontaje
  // nuevo→existente porque `guardarBorrador` lo reenvía en el `navigate` de creación. ------------
  const [pagoOrigen, setPagoOrigen] = useState<PagoDeAdministracionListado | null>(null)
  const [errorPagoOrigen, setErrorPagoOrigen] = useState('')

  useEffect(() => {
    if (idDesdePago === null) return
    let vigente = true

    clienteDePagosDeAdministracion
      .obtener(idDesdePago)
      .then((pago) => {
        if (!vigente) return
        setPagoOrigen(pago)
      })
      .catch((e) => {
        if (!vigente) return
        setErrorPagoOrigen(e instanceof ErrorApi ? e.message : 'No se pudo cargar el pago de origen.')
      })

    return () => {
      vigente = false
    }
  }, [idDesdePago])

  // ---- formulario editable (nuevo o borrador existente) ------------------------------------------
  // Un comprobante nuevo arranca con la fecha de hoy: no cuenta como algo cargado por el operador.
  const [fechaDeHoy] = useState(() => fechaDeHoyParaPago())
  const [encabezado, setEncabezado] = useState<EncabezadoDeCompraFormulario>(() => encabezadoVacio(fechaDeHoy))
  const proximaClaveRef = useRef(1)
  const [lineas, setLineas] = useState<LineaDeCompraFormulario[]>(() => [lineaDeCompraVacia(0)])
  const modoDePreciosRef = useRef<ModoDePreciosDeCompra>({ discriminaIva: false, preciosIncluyenIva: false })
  useUnidadesDeVentaDeLineas(lineas, setLineas, esNuevo || compra?.estado === 'Borrador' || editando, (l, articulo) =>
    completarConArticulo(l, articulo, modoDePreciosRef.current),
  )

  useEffect(() => {
    if (ordenParaPrecargar === null) return
    setEncabezado((prev) => ({
      ...prev,
      idProveedor: ordenParaPrecargar.idProveedor,
      idPuntoVenta: ordenParaPrecargar.idPuntoVenta,
      idOrdenCompra: ordenParaPrecargar.id,
      fechaComprobante: fechaDeComprobanteDesdeOrden(ordenParaPrecargar.fechaEsperada, fechaDeHoy),
    }))
    const pendientes = ordenParaPrecargar.cobertura.filter((c) => c.pendiente > 0)
    const netas = pendientes.map((c) => lineaDesdeCoberturaDeOrden(proximaClaveRef.current++, c, ordenParaPrecargar.items))
    // Las tasas vienen con los items de la orden: no dependen de que el catálogo de alícuotas ya haya llegado.
    const filas = lineasDeOrdenEnModo(netas, modoDePreciosRef.current, porcentajesConAlicuotasDeItems({}, ordenParaPrecargar.items))
    setLineas(normalizarFilas(filas, proximaClaveRef.current++))
  }, [ordenParaPrecargar, fechaDeHoy])

  // Prefill desde el pago de origen: SOLO para un borrador nuevo (una compra ya creada/en edición
  // no vuelve a pisar lo que el operador ya tocó — mismo criterio que ordenParaPrecargar arriba).
  useEffect(() => {
    if (!esNuevo || pagoOrigen === null) return
    setEncabezado((prev) => ({
      ...prev,
      idProveedor: pagoOrigen.idProveedor ?? prev.idProveedor,
      idPuntoVenta: pagoOrigen.idPuntoVenta ?? prev.idPuntoVenta,
      numeroExterno: pagoOrigen.numeroFactura ?? prev.numeroExterno,
      fechaComprobante: fechaLocalDesdeIso(pagoOrigen.fecha),
      observaciones: pagoOrigen.concepto,
    }))
  }, [esNuevo, pagoOrigen])

  useEffect(() => {
    if (compra === null) return
    setEncabezado(encabezadoDesdeDetalle(compra))
    const filas = compra.items.map((item) => itemAFormulario(proximaClaveRef.current++, item))
    setLineas(normalizarFilas(filas, proximaClaveRef.current++))
  }, [compra])

  const tipoSeleccionado = (tipos ?? []).find((t) => t.id === encabezado.idTipoComprobante) ?? null
  const esNota = esNotaDeCredito(tipoSeleccionado)
  const discriminaIva = discriminaIvaEfectivo(tipoSeleccionado, encabezado.discriminaIva)
  const registraLibroIva = tipoSeleccionado?.registraLibroIva ?? false
  const referenciaDePercepciones = useMemo<ReferenciaDePercepciones>(
    () => ({ proveedores: proveedores ?? [], tipos: tipos ?? [] }),
    [proveedores, tipos],
  )
  // Lo vigente al llegar la lista de otra empresa: el efecto que la pide no se vuelve a armar por cada cambio de esto.
  const idProveedorElegidoRef = useRef<number | ''>('')
  const tiposRef = useRef<TipoComprobanteListado[]>([])
  useEffect(() => {
    idProveedorElegidoRef.current = encabezado.idProveedor
    tiposRef.current = tipos ?? []
  })

  // La lista de proveedores sale con la empresa del punto de venta elegido; sin uno elegido, solo si todos los puntos de
  // venta son de la misma empresa. Una respuesta de otra consulta (otra empresa, o anterior a guardar un proveedor) no pisa a la vigente.
  const idEmpresaDeProveedores = useMemo(() => {
    const lista = puntosVenta ?? []
    const elegido = lista.find((pv) => pv.id === encabezado.idPuntoVenta)
    if (elegido) return elegido.idEmpresa
    const empresasDeLosPuntos = new Set(lista.map((pv) => pv.idEmpresa))
    return empresasDeLosPuntos.size === 1 ? [...empresasDeLosPuntos][0] : null
  }, [puntosVenta, encabezado.idPuntoVenta])

  // Al pasar a otra empresa la lista anterior deja de valer: se descarta y, cuando llega la nueva, un proveedor elegido que
  // ella no ofrece se quita (nunca se envía uno que el selector no muestra). Una relectura de la misma empresa no toca la elección.
  const empresaDeProveedoresRef = useRef<number | null>(null)
  const podarProveedorAlLlegarRef = useRef(false)
  useEffect(() => {
    if (idEmpresaDeProveedores === null) return
    if (empresaDeProveedoresRef.current !== null && empresaDeProveedoresRef.current !== idEmpresaDeProveedores) {
      setProveedores(null)
      podarProveedorAlLlegarRef.current = true
    }
    empresaDeProveedoresRef.current = idEmpresaDeProveedores
    let vigente = true

    clienteDeProveedores
      .opcionesDeCompra(idEmpresaDeProveedores)
      .then((respuesta) => {
        if (!vigente) return
        setProveedores(respuesta.items)
        setErrorProveedores('')
        if (podarProveedorAlLlegarRef.current) {
          podarProveedorAlLlegarRef.current = false
          const elegido = idProveedorElegidoRef.current
          if (elegido !== '' && !respuesta.items.some((p) => p.id === elegido)) {
            setEncabezado((prev) => ({
              ...alElegirProveedor(prev, '', { proveedores: respuesta.items, tipos: tiposRef.current }, true),
              idComprobanteCompraAsociado: null,
            }))
            setCambiosDeProveedor((n) => n + 1)
          }
        }
      })
      .catch(() => {
        if (!vigente) return
        setProveedores((previos) => previos ?? [])
        setErrorProveedores('No se pudieron cargar los proveedores.')
      })

    return () => {
      vigente = false
    }
  }, [idEmpresaDeProveedores, versionDeProveedores])

  // Un borrador NUEVO que viene de una orden de compra o de un pago fija proveedor y punto de venta
  // por efecto, antes de que la referencia termine de cargar: el modo de precios del proveedor se
  // aplica UNA vez, cuando su lista llega, por el mismo camino que elegirlo a mano. Si la orden ya
  // trae costos estimados, el modo actual se conserva.
  const origenAplicadoRef = useRef(false)
  useEffect(() => {
    if (!esNuevo || origenAplicadoRef.current || proveedores === null) return
    if (ordenParaPrecargar === null && pagoOrigen === null) return
    origenAplicadoRef.current = true
    const conservarModo = ordenParaPrecargar?.cobertura.some((c) => c.pendiente > 0 && c.costoEstimado !== null) ?? false
    setEncabezado((prev) => alElegirProveedor(prev, prev.idProveedor, referenciaDePercepciones, conservarModo))
  }, [esNuevo, proveedores, ordenParaPrecargar, pagoOrigen, referenciaDePercepciones])

  // El punto de venta de la sesión (o el único que haya) se preselecciona UNA vez, cuando llega la lista, y solo si el
  // borrador nuevo todavía no tiene uno (orden de compra o pago de origen).
  const idPuntoVentaDeSesion = useIdDePuntoVentaDeSesion()
  const puntoVentaPreseleccionadoRef = useRef(false)
  useEffect(() => {
    if (!esNuevo || puntoVentaPreseleccionadoRef.current || puntosVenta === null) return
    puntoVentaPreseleccionadoRef.current = true
    const deLaSesion = puntosVenta.find((pv) => pv.id === idPuntoVentaDeSesion)
    const elegido = deLaSesion ?? (puntosVenta.length === 1 ? puntosVenta[0] : null)
    if (elegido === null) return
    setEncabezado((prev) =>
      prev.idPuntoVenta === ''
        ? conSugerenciasDePercepcion({ ...prev, idPuntoVenta: elegido.id }, referenciaDePercepciones)
        : prev,
    )
  }, [esNuevo, puntosVenta, idPuntoVentaDeSesion, referenciaDePercepciones])

  // Las dos filas de percepciones dependen de datos que llegan por separado (proveedores, tipos): cada vez que cambia la
  // referencia, o se carga la compra, de un comprobante editable se completan. Las filas que el operador tocó se respetan.
  const percepcionesEditables = esNuevo || compra?.estado === 'Borrador' || editando
  useEffect(() => {
    if (!percepcionesEditables) return
    setEncabezado((prev) => conSugerenciasDePercepcion(prev, referenciaDePercepciones))
  }, [percepcionesEditables, compra, referenciaDePercepciones])
  const nombrePorAlicuota = useMemo(
    () => Object.fromEntries((alicuotas ?? []).map((a) => [a.id, a.nombre])) as Record<number, string>,
    [alicuotas],
  )

  // El mirror de totales se calcula SOLO sobre las líneas completas (`lineaCompletaParaEnvio`):
  // es la misma fuente de verdad que decide qué líneas viajan en `aSolicitudDeCompra` — una fila a
  // medio llenar nunca debe sumar al Subtotal en pantalla, porque no se guarda: bloquea el guardado.
  const lineasCompletas = useMemo(() => lineas.filter(lineaCompletaParaEnvio), [lineas])
  const cantidadDeIncompletas = useMemo(() => lineasIncompletas(lineas).length, [lineas])
  const preciosFinales = discriminaIva && encabezado.preciosIncluyenIva
  modoDePreciosRef.current = { discriminaIva, preciosIncluyenIva: preciosFinales }
  const calculo = useMemo(
    () => lineasCompletas.map((l) => lineaFormularioACalculo(l, porcentajePorAlicuota, { discriminaIva, preciosIncluyenIva: preciosFinales })),
    [lineasCompletas, porcentajePorAlicuota, discriminaIva, preciosFinales],
  )
  // La base de las percepciones automáticas sale de los totales SIN percepciones; recién con las
  // filas ya resueltas se calcula el total del comprobante.
  const basesPercepcion = useMemo(
    () => basesDePercepcion(calcularTotalesDeCompra(calculo, discriminaIva, encabezado.ivaImpreso, preciosFinales), discriminaIva),
    [calculo, discriminaIva, encabezado.ivaImpreso, preciosFinales],
  )
  const percepcionesResueltas = useMemo(
    () => resolverPercepciones(encabezado.percepciones, basesPercepcion),
    [encabezado.percepciones, basesPercepcion],
  )
  const percepcionesVisibles = useMemo(
    () => percepcionesAplicables(percepcionesResueltas, registraLibroIva, discriminaIva),
    [percepcionesResueltas, registraLibroIva, discriminaIva],
  )
  const totales = useMemo(
    () => calcularTotalesDeCompra(calculo, discriminaIva, encabezado.ivaImpreso, preciosFinales, percepcionesVisibles),
    [calculo, discriminaIva, encabezado.ivaImpreso, preciosFinales, percepcionesVisibles],
  )
  // Lo guardado se lleva por el mismo camino que el formulario vivo (sugerencias, bases, filas visibles): abrir sin tocar nada
  // no puede dar un cambio solo porque la pantalla completó filas fijas.
  const huellaGuardada = useMemo(() => {
    if (compra === null) return null
    const guardado = encabezadoDesdeDetalle(compra)
    const lineasGuardadas = compra.items.map((i) => itemAFormulario(0, i))
    const abierto = percepcionesEditables
      ? conSugerenciasDePercepcion(
          editando ? { ...guardado, percepciones: percepcionesRecalculadas(guardado.percepciones) } : guardado,
          referenciaDePercepciones,
        )
      : guardado
    const tipo = (tipos ?? []).find((t) => t.id === abierto.idTipoComprobante) ?? null
    const discrimina = discriminaIvaEfectivo(tipo, abierto.discriminaIva)
    const preciosFinalesGuardados = discrimina && abierto.preciosIncluyenIva
    const calculoGuardado = lineasGuardadas
      .filter(lineaCompletaParaEnvio)
      .map((l) => lineaFormularioACalculo(l, porcentajePorAlicuota, { discriminaIva: discrimina, preciosIncluyenIva: preciosFinalesGuardados }))
    const bases = basesDePercepcion(calcularTotalesDeCompra(calculoGuardado, discrimina, abierto.ivaImpreso, preciosFinalesGuardados), discrimina)
    const visibles = percepcionesAplicables(resolverPercepciones(abierto.percepciones, bases), tipo?.registraLibroIva ?? false, discrimina)
    return huellaDeFormulario({ ...abierto, percepciones: visibles }, lineasGuardadas)
  }, [compra, editando, percepcionesEditables, referenciaDePercepciones, tipos, porcentajePorAlicuota])
  const encabezadoParaValidar = { ...encabezado, percepciones: percepcionesVisibles }
  const proveedorElegido = proveedores?.find((p) => p.id === encabezado.idProveedor) ?? null
  const faltanDatosFiscales = faltanDatosFiscalesDelProveedor(tipoSeleccionado, proveedorElegido)
  // El día de hoy no va acá: se toma al validar, así una pantalla abierta de un día para otro no usa el de cuando se montó.
  const contextoDeValidacion = {
    total: totales.total,
    faltanDatosFiscales,
    fechaCargada: esNuevo ? undefined : (compra?.fechaComprobante ?? undefined),
  }

  const montado = useMontado()
  const ubicacion = useLocation()
  // Lo que dejó la pantalla anterior al navegar a este borrador recién guardado (confirmación
  // lograda, o guardado sin confirmar): se lee una sola vez y se limpia del historial.
  const [estadoInicial] = useState<EstadoDeNavegacion>(() => (ubicacion.state as EstadoDeNavegacion | null) ?? {})

  const [guardando, setGuardando] = useState(false)
  const [accion, setAccion] = useState<'guardar' | 'borrador' | 'cambios' | null>(null)
  const guardandoRef = useRef(false)
  // Códigos de proveedor que la grilla está consultando: guardar espera a que terminen, así una fila
  // nunca se guarda como concepto y después la muta una respuesta tardía.
  const consultandoCodigosRef = useRef(false)
  const [esperandoCodigos, setEsperandoCodigos] = useState(false)
  // Sube cuando el operador cambia el proveedor (no cuando lo fija una orden o un borrador al cargar).
  const [cambiosDeProveedor, setCambiosDeProveedor] = useState(0)

  const alCambiarConsultasEnVuelo = useCallback((hay: boolean) => {
    consultandoCodigosRef.current = hay
    if (!hay) setEsperandoCodigos(false)
  }, [])
  // El alta de un artículo desde una fila deja inerte la pantalla de atrás: mientras está abierta no se guarda la compra.
  const creandoArticuloRef = useRef(false)
  const [creandoArticulo, setCreandoArticulo] = useState(false)
  const alCambiarAltaDeArticulo = useCallback((abierta: boolean) => {
    creandoArticuloRef.current = abierta
    setCreandoArticulo(abierta)
  }, [])
  const [error, setError] = useState(estadoInicial.error ?? '')
  const [advertencia, setAdvertencia] = useState(estadoInicial.advertencia ?? '')
  // Acción con la que se intentó guardar y faltaba algo: el mensaje y las celdas marcadas se recalculan
  // en vivo, así desaparecen solos cuando el operador completa o quita lo que faltaba.
  const [intentoFallido, setIntentoFallido] = useState<'guardar' | 'borrador' | null>(null)
  const [descartarAbierto, setDescartarAbierto] = useState(false)
  const [disparadorDeDescartar, setDisparadorDeDescartar] = useState<HTMLElement | null>(null)
  // Proveedor elegido que espera confirmación porque hay filas resueltas por código que se van a perder.
  const [proveedorPendiente, setProveedorPendiente] = useState<string | null>(null)
  const [disparadorDeProveedor, setDisparadorDeProveedor] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (estadoInicial.aviso) toast.exito(estadoInicial.aviso)
    if (ubicacion.state !== null) navigate(`${ubicacion.pathname}${ubicacion.search}`, { replace: true, state: null })
    // Solo al montar: el estado ya quedó copiado arriba y el aviso de llegada sale como toast.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- vínculo automático con el pago de origen, DESPUÉS de confirmar (stage-gasto-a-compra,
  // PR4): un fallo acá NUNCA revierte la confirmación — la compra queda confirmada igual, con un
  // botón para reintentar el vínculo solo. --------------------------------------------------------
  const [pagoVinculado, setPagoVinculado] = useState(estadoInicial.pagoVinculado ?? false)
  const [vinculandoPago, setVinculandoPago] = useState(false)
  const vinculandoPagoRef = useRef(false)
  const [errorVincularPago, setErrorVincularPago] = useState(estadoInicial.errorVincularPago ?? '')

  async function vincularPago(idCompraConfirmada: number): Promise<string | null> {
    if (idDesdePago === null) return null
    try {
      await clienteDePagos.vincularCompra(idDesdePago, idCompraConfirmada)
      return null
    } catch (e) {
      return e instanceof ErrorApi ? e.message : 'No se pudo vincular el pago de origen a esta compra.'
    }
  }

  async function reintentarVinculoConPago(idCompraConfirmada: number) {
    if (vinculandoPagoRef.current) return
    vinculandoPagoRef.current = true
    setVinculandoPago(true)
    setErrorVincularPago('')

    try {
      const errorDelVinculo = await vincularPago(idCompraConfirmada)
      if (errorDelVinculo === null) setPagoVinculado(true)
      else setErrorVincularPago(errorDelVinculo)
    } finally {
      vinculandoPagoRef.current = false
      setVinculandoPago(false)
    }
  }

  const [anulando, setAnulando] = useState(false)
  const anulandoRef = useRef(false)
  const [panelAnularAbierto, setPanelAnularAbierto] = useState(false)
  const [errorAnular, setErrorAnular] = useState('')
  const [resultadoAnulacion, setResultadoAnulacion] = useState<ResultadoAnulacion | null>(null)

  // Descartar el borrador (borrado físico): puerta de confirmación + escritura propia. La puerta sigue abierta durante
  // todo el DELETE, así que `ocupado` deja inerte el resto de la pantalla hasta que la respuesta llega y nada puede
  // reemplazar lo que ella escribe; la respuesta navega, por eso pregunta si la pantalla sigue montada. Su rechazo se muestra en el `error` de la
  // pantalla, que ningún otro flujo escribe mientras éste está en curso.
  const [descartandoBorrador, setDescartandoBorrador] = useState(false)
  const descartandoBorradorRef = useRef(false)
  const [descartarBorradorAbierto, setDescartarBorradorAbierto] = useState(false)
  const [disparadorDeDescartarBorrador, setDisparadorDeDescartarBorrador] = useState<HTMLElement | null>(null)

  const [pagoAbierto, setPagoAbierto] = useState(false)
  // "Pagar saldo" desde la lista de pagos abre el pago con el saldo que esa lista acaba de leer.
  const [saldoParaPagar, setSaldoParaPagar] = useState<number | null>(null)
  const [verPagosAbierto, setVerPagosAbierto] = useState(false)
  const [editandoProveedor, setEditandoProveedor] = useState(false)
  const contenedorRef = useRef<HTMLDivElement>(null)

  // Cuántos pagos vivos tiene la compra confirmada: de eso depende que "Ver pagos" esté disponible. La lectura lleva su
  // vigencia (una respuesta de otra compra o de otro saldo no pisa a la vigente); si falla, se usa lo pagado como indicio.
  const [cantidadDePagos, setCantidadDePagos] = useState<number | null>(null)
  const idCompraConPagos = puedeEscribir && compra?.estado === 'Confirmada' ? compra.id : null
  const pagadoDeLaCompra = compra?.pagado ?? 0

  useEffect(() => {
    setCantidadDePagos(null)
    if (idCompraConPagos === null) return
    let vigente = true

    clienteDeCompras
      .obtenerPagosAplicados(idCompraConPagos)
      .then((respuesta) => {
        if (vigente) setCantidadDePagos(respuesta.pagos.length)
      })
      .catch(() => {
        if (vigente) setCantidadDePagos(null)
      })

    return () => {
      vigente = false
    }
  }, [idCompraConPagos, pagadoDeLaCompra])
  const [aplicacionDeNotaAbierta, setAplicacionDeNotaAbierta] = useState(false)

  // Ajuste por redondeo (E4): la tolerancia vigente se lee con la lista de pagos aplicables solo mientras la compra
  // confirmada tenga saldo (flag de vigencia: una respuesta vieja no pisa a la de otro saldo). La escritura tiene su guard de
  // reentrancia, deja la pantalla inerte (`ocupado`) hasta responder y no se reintenta sola.
  const [toleranciaRedondeo, setToleranciaRedondeo] = useState<number | null>(null)
  const necesitaTolerancia = puedeEscribir && compra?.estado === 'Confirmada' && compra.saldoPendiente > 0
  const idCompraConSaldo = necesitaTolerancia ? compra.id : null
  const saldoConTolerancia = necesitaTolerancia ? compra.saldoPendiente : 0

  useEffect(() => {
    if (idCompraConSaldo === null) {
      setToleranciaRedondeo(null)
      return
    }
    let vigente = true

    clienteDeCompras
      .obtenerPagosAplicables(idCompraConSaldo)
      .then((respuesta) => {
        if (vigente) setToleranciaRedondeo(respuesta.toleranciaRedondeo ?? null)
      })
      .catch(() => {
        // Sin la tolerancia el botón no se ofrece; pagar la compra no depende de esta lectura.
        if (vigente) setToleranciaRedondeo(null)
      })

    return () => {
      vigente = false
    }
  }, [idCompraConSaldo, saldoConTolerancia])

  const [ajustandoRedondeo, setAjustandoRedondeo] = useState(false)
  const ajustandoRedondeoRef = useRef(false)
  const [errorRedondeo, setErrorRedondeo] = useState('')

  // El pago ya trae el pagado y el saldo pendiente leídos bajo el lock de la compra: se vuelcan al
  // detalle en pantalla sin volver a pedirlo, así no hay una segunda lectura que pueda fallar o
  // llegar vieja después de un pago que sí se registró.
  function alPagar(resultado: ResultadoDePagoDeCompra) {
    setPagoAbierto(false)
    setSaldoParaPagar(null)
    toast.exito(textoDePagoRegistrado(resultado, formatearMoneda))
    setCompra((prev) =>
      prev === null ? prev : { ...prev, pagado: resultado.pagado, saldoPendiente: resultado.saldoPendiente },
    )
  }

  // El panel de aplicar precio sugerido es local a `PanelAplicarPrecios`, pero su "en vuelo" se
  // levanta acá (regla 9): sin esto, `ocupado` no lo ve y anular puede dispararse con un aplicar
  // todavía en curso — el gate queda asimétrico.
  const [aplicandoPrecios, setAplicandoPrecios] = useState(false)

  // Cancelar la edición vuelve a pedir la compra al servidor: mientras esa lectura está en vuelo la pantalla queda inerte
  // (nada la puede reemplazar ni se puede volver a entrar en edición), así su respuesta no pisa un formulario nuevo.
  const [recargando, setRecargando] = useState(false)
  const recargandoRef = useRef(false)
  const [errorRecarga, setErrorRecarga] = useState('')

  const [disparadorDeDesvincular, setDisparadorDeDesvincular] = useState<HTMLElement | null>(null)
  const desvinculacionRechazadaRef = useRef(false)

  // Las puertas de "descartar cambios", "cambiar el proveedor" y "desvincular de la orden" dejan inerte el resto de la
  // pantalla mientras están abiertas.
  const ocupado =
    guardando ||
    anulando ||
    aplicandoPrecios ||
    ajustandoRedondeo ||
    recargando ||
    vinculandoPago ||
    descartarBorradorAbierto ||
    descartarAbierto ||
    disparadorDeDesvincular !== null ||
    proveedorPendiente !== null

  /** Cambiar cómo se leen los precios (si el comprobante discrimina IVA, si vienen con IVA incluido) no cambia lo que cuestan:
   * los importes de las líneas se reinterpretan al nuevo modo. */
  function reinterpretarImportes(discriminaAhora: boolean, preciosIncluyenAhora: boolean) {
    const antes = { discriminaIva, preciosIncluyenIva: preciosFinales }
    const ahora = { discriminaIva: discriminaAhora, preciosIncluyenIva: discriminaAhora && preciosIncluyenAhora }
    setLineas((prev) => reconvertirImportesPorModo(prev, antes, ahora, porcentajePorAlicuota))
  }

  function cambiarTipo(valor: string) {
    if (ocupado) return
    const idTipo = valor === '' ? '' : Number(valor)
    const tipo = (tipos ?? []).find((t) => t.id === idTipo) ?? null
    const anterior = (tipos ?? []).find((t) => t.id === encabezado.idTipoComprobante) ?? null
    // Una factura fija si discrimina IVA (el tipo manda); un remito o comprobante no fiscal lo
    // elige quien carga y arranca en lo que dice el tipo. Solo se conserva una elección ya hecha
    // sobre otro tipo libre: la de una factura no era una elección. Los IVA impresos pertenecen a
    // un desglose concreto, así que un cambio de tipo los descarta.
    const conservaEleccion = tipo !== null && !tipo.registraLibroIva && anterior !== null && !anterior.registraLibroIva
    reinterpretarImportes(discriminaIvaEfectivo(tipo, conservaEleccion ? encabezado.discriminaIva : null), encabezado.preciosIncluyenIva)
    setEncabezado((prev) =>
      conSugerenciasDePercepcion(
        {
          ...prev,
          idTipoComprobante: idTipo,
          // La asociación es de una nota de crédito concreta: cambiar el tipo la descarta.
          idComprobanteCompraAsociado: null,
          discriminaIva: conservaEleccion ? prev.discriminaIva : null,
          ivaImpreso: {},
        },
        referenciaDePercepciones,
      ),
    )
  }

  function cambiarDiscriminaIva(valor: boolean) {
    if (ocupado) return
    reinterpretarImportes(valor, encabezado.preciosIncluyenIva)
    setEncabezado((prev) =>
      conSugerenciasDePercepcion({ ...prev, discriminaIva: valor, ivaImpreso: {} }, referenciaDePercepciones),
    )
  }

  function cambiarProveedor(valor: string, disparador: HTMLElement) {
    if (ocupado) return
    if (lineas.some((l) => l.resueltaPorCodigo)) {
      setDisparadorDeProveedor(disparador)
      setProveedorPendiente(valor)
      return
    }
    aplicarProveedor(valor)
  }

  function aplicarProveedor(valor: string) {
    const hayCostoTipeado = lineas.some((l) => !l.resueltaPorCodigo && l.importe !== null)
    setEncabezado((prev) =>
      ({
        ...alElegirProveedor(prev, valor === '' ? '' : Number(valor), referenciaDePercepciones, hayCostoTipeado),
        idComprobanteCompraAsociado: null,
      }),
    )
    setCambiosDeProveedor((n) => n + 1)
  }

  function cambiarPuntoVenta(valor: string) {
    if (ocupado) return
    setEncabezado((prev) =>
      conSugerenciasDePercepcion(
        // La factura asociada tiene que ser de la empresa del punto de venta: cambiarlo la descarta.
        { ...prev, idPuntoVenta: valor === '' ? '' : Number(valor), idComprobanteCompraAsociado: null },
        referenciaDePercepciones,
      ),
    )
  }

  function cambiarPreciosIncluyenIva(valor: boolean) {
    if (ocupado) return
    reinterpretarImportes(discriminaIva, valor)
    // Los IVA impresos pertenecen a un desglose concreto: cambiar la modalidad los invalida.
    setEncabezado((prev) => ({ ...prev, preciosIncluyenIva: valor, ivaImpreso: {} }))
  }

  function cambiarPercepcion(
    tipo: TipoDePercepcion,
    cambios: Parameters<typeof editarPercepcion>[1],
  ) {
    if (ocupado) return
    // Parte de la fila RESUELTA (lo que el operador ve) para congelar sus valores al primer cambio.
    const resuelta = percepcionesResueltas.find((p) => p.tipo === tipo)
    if (!resuelta) return
    const editada = editarPercepcion(resuelta, cambios)
    if (editada === resuelta) return
    setEncabezado((prev) => ({ ...prev, percepciones: prev.percepciones.map((p) => (p.tipo === tipo ? editada : p)) }))
  }

  function recalcularPercepcionDeFila(tipo: TipoDePercepcion) {
    if (ocupado) return
    setEncabezado((prev) => ({
      ...prev,
      percepciones: prev.percepciones.map((p) => (p.tipo === tipo ? recalcularPercepcion(tipo, prev, referenciaDePercepciones) : p)),
    }))
  }

  function cambiarIvaImpreso(idAlicuotaIva: number, valor: number | null) {
    if (ocupado) return
    const calculada = totales.alicuotas.find((a) => a.idAlicuotaIva === idAlicuotaIva)?.ivaCalculado
    // Tipear el mismo importe que sale del neto no es un override: si no, quedaría fijo un valor
    // que el próximo cambio de líneas dejaría desactualizado.
    const override = valor === null || valor === calculada ? null : valor
    setEncabezado((prev) => ({ ...prev, ivaImpreso: { ...prev.ivaImpreso, [idAlicuotaIva]: override } }))
  }

  function cambiarLinea(clave: number, cambios: Partial<LineaDeCompraFormulario>) {
    if (ocupado) return
    // regla 1: updater funcional, nunca lee `lineas` del cierre. La clave de la fila vacía que
    // `normalizarFilas` puede necesitar se toma acá: el updater tiene que ser puro.
    const claveNueva = proximaClaveRef.current++
    setLineas((prev) => normalizarFilas(prev.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)), claveNueva))
  }

  function quitarLinea(clave: number) {
    if (ocupado) return
    const claveNueva = proximaClaveRef.current++
    setLineas((prev) => normalizarFilas(prev.filter((l) => l.clave !== clave), claveNueva))
  }

  const encabezadoCompleto = encabezado.idProveedor !== '' && encabezado.idTipoComprobante !== '' && encabezado.idPuntoVenta !== ''
  const puedeGuardar = referenciaOk && puedeEscribir && encabezadoCompleto && !ocupado && !creandoArticulo
  const impedimentoParaGuardar =
    intentoFallido === null
      ? null
      : mensajeDeLoQueImpideGuardar(encabezadoParaValidar, lineas, intentoFallido === 'guardar', contextoDeValidacion)
  const hayCambios = hayCambiosSinGuardar({ esNuevo, encabezado: { ...encabezado, percepciones: percepcionesVisibles }, lineas, huellaGuardada, fechaPorDefecto: fechaDeHoy })
  const duplicados = useDuplicadosDeCompra({
    idProveedor: encabezado.idProveedor,
    idTipoComprobante: encabezado.idTipoComprobante,
    numeroExterno: encabezado.numeroExterno,
    excluirId: idCompra,
    activo: puedeEscribir && (esNuevo || compra?.estado === 'Borrador' || editando),
  })

  const cantidadPorCodigo = lineas.filter((l) => l.resueltaPorCodigo).length
  const hayPorCodigoEnBultos = lineas.some((l) => l.resueltaPorCodigo && l.unidadDeMedida === 'Bulto')

  function pedirCancelar(evento: MouseEvent<HTMLButtonElement>) {
    if (!hayCambios) {
      navigate('/compras')
      return
    }
    // Se captura acá, sincrónicamente: para cuando corra un efecto el botón ya está deshabilitado.
    setDisparadorDeDescartar(evento.currentTarget)
    setDescartarAbierto(true)
  }

  /**
   * Guarda el borrador (POST si es nuevo, PUT si ya existe) y, con `confirmar`, lo confirma a
   * continuación en la misma acción. El borrador queda guardado aunque la confirmación falle: se
   * aterriza en él con el error a la vista, y reintentar actualiza ESE borrador — nunca crea otro.
   */
  async function guardar(confirmar: boolean) {
    // regla 11: la guarda de reentrancia es el ref; el `disabled` de los botones cubre el estado.
    if (guardandoRef.current || creandoArticuloRef.current) return
    if (consultandoCodigosRef.current) {
      setEsperandoCodigos(true)
      return
    }
    setEsperandoCodigos(false)
    if (mensajeDeLoQueImpideGuardar(encabezadoParaValidar, lineas, confirmar, contextoDeValidacion) !== null) {
      setAdvertencia('')
      setError('')
      setIntentoFallido(confirmar ? 'guardar' : 'borrador')
      return
    }

    guardandoRef.current = true
    setGuardando(true)
    setAccion(confirmar ? 'guardar' : 'borrador')
    setError('')
    setAdvertencia('')
    setIntentoFallido(null)
    // regla 3: bumpear la generación de carga ANTES de la escritura — invalida cualquier GET en
    // vuelo de la compra que este guardado está a punto de reemplazar.
    generacionRef.current += 1
    const liberar = () => {
      guardandoRef.current = false
      setGuardando(false)
      setAccion(null)
    }
    // `desdePago` viaja en la URL de la compra recién guardada: sin esto, el remontaje (nuevo →
    // existente) perdería el vínculo pendiente.
    const rutaDeLaCompra = (id: number) => `/compras/${id}${idDesdePago !== null ? `?desdePago=${idDesdePago}` : ''}`

    let guardada: CompraDetalle
    try {
      const solicitud = aSolicitudDeCompra({ ...encabezado, percepciones: percepcionesResueltas }, lineas, discriminaIva, registraLibroIva, esNota)
      guardada = esNuevo || idCompra === null ? await clienteDeCompras.crear(solicitud) : await clienteDeCompras.actualizar(idCompra, solicitud)
    } catch (e) {
      liberar()
      setError(mensajeDeErrorDeCompra(e, 'No se pudo guardar el borrador.'))
      releerProveedoresSiFaltabanDatos(e)
      return
    }

    if (!confirmar) {
      if (esNuevo) {
        // Remontaje completo vía cambio de `key` (regla 8): navega a la ruta real de la compra
        // recién creada, nunca reutiliza este estado de "nuevo" para simular la edición. No se
        // libera la pantalla: queda inerte hasta que la navegación la reemplace, así un clic en
        // esa ventana no puede crear una segunda compra.
        if (montado.current) navigate(rutaDeLaCompra(guardada.id), { replace: true })
        else liberar()
        return
      }
      liberar()
      setCompra(guardada)
      toast.exito('Borrador guardado.')
      return
    }

    let confirmada: CompraDetalle
    try {
      confirmada = await clienteDeCompras.confirmar(guardada.id)
    } catch (e) {
      // El 409 compra_no_es_borrador del perdedor de una carrera de doble confirmación se muestra
      // tal cual, como el resto de esta pantalla.
      const falla = mensajeDeErrorDeCompra(e, 'No se pudo confirmar la compra.')
      releerProveedoresSiFaltabanDatos(e)
      const nota = 'El borrador quedó guardado, pero la compra NO se confirmó.'
      if (esNuevo) {
        // Sin liberar: la pantalla queda inerte hasta que la navegación la reemplace.
        if (montado.current) navigate(rutaDeLaCompra(guardada.id), { replace: true, state: { advertencia: nota, error: falla } satisfies EstadoDeNavegacion })
        else liberar()
      } else {
        liberar()
        setCompra(guardada)
        setAdvertencia(nota)
        setError(falla)
      }
      return
    }

    // El vínculo con el pago de origen corre DESPUÉS de que la confirmación ya comiteó — un
    // fallo acá se muestra aparte (errorVincularPago) y nunca deshace la confirmación.
    const errorDelVinculo = await vincularPago(confirmada.id)
    const avisoDeConfirmacion = confirmada.items.some((i) => i.idArticulo !== null)
      ? 'Compra confirmada: el stock y el costo ya se actualizaron.'
      : 'Compra confirmada.'
    const vinculo = {
      pagoVinculado: idDesdePago !== null && errorDelVinculo === null,
      errorVincularPago: errorDelVinculo ?? undefined,
    }
    if (esNuevo) {
      // Sin liberar: la pantalla queda inerte hasta que la navegación la reemplace.
      if (montado.current) navigate(rutaDeLaCompra(confirmada.id), { replace: true, state: { aviso: avisoDeConfirmacion, ...vinculo } satisfies EstadoDeNavegacion })
      else liberar()
      return
    }
    liberar()
    // regla 6: un 2xx de confirmar nunca se reporta como fallo — la respuesta ES el resultado.
    setCompra(confirmada)
    toast.exito(avisoDeConfirmacion)
    setPagoVinculado(vinculo.pagoVinculado)
    setErrorVincularPago(errorDelVinculo ?? '')
  }

  /** El servidor dijo que al proveedor le faltan datos fiscales: la lista del editor estaba vieja, se lee de nuevo. */
  function releerProveedoresSiFaltabanDatos(e: unknown) {
    if (e instanceof ErrorApi && e.codigo === 'proveedor_sin_datos_fiscales') setVersionDeProveedores((v) => v + 1)
  }

  function iniciarEdicion() {
    // Cada acción que empieza borra lo que dijo la anterior (react-async-state, regla 16).
    setError('')
    setAdvertencia('')
    setErrorRedondeo('')
    setErrorRecarga('')
    setIntentoFallido(null)
    setEncabezado((prev) =>
      conSugerenciasDePercepcion({ ...prev, percepciones: percepcionesRecalculadas(prev.percepciones) }, referenciaDePercepciones),
    )
    setEditando(true)
  }

  /**
   * Descarta lo tipeado: el formulario vuelve a lo último que trajo el servidor y se pide la compra de nuevo. Si la
   * lectura falla se conserva lo último conocido y se avisa, nunca se deja a medias.
   */
  async function cancelarEdicion() {
    if (recargandoRef.current || idCompra === null) return
    setError('')
    setAdvertencia('')
    setIntentoFallido(null)
    setEditando(false)
    setCompra((prev) => (prev === null ? prev : { ...prev }))
    await recargarCompra()
  }

  /** Vuelve a leer la compra con la pantalla inerte: la respuesta rehidrata el formulario. */
  async function recargarCompra() {
    if (recargandoRef.current || idCompra === null) return
    recargandoRef.current = true
    setRecargando(true)
    setErrorRecarga('')
    const miGeneracion = (generacionRef.current += 1)

    try {
      const detalle = await clienteDeCompras.obtener(idCompra)
      if (generacionRef.current === miGeneracion) setCompra(detalle)
    } catch {
      if (generacionRef.current === miGeneracion) {
        setErrorRecarga('No se pudo recargar la compra: se muestran los últimos datos conocidos.')
      }
    } finally {
      recargandoRef.current = false
      setRecargando(false)
    }
  }

  /** Guarda los cambios de una compra confirmada (`PUT /api/compras/{id}`): no hay paso de confirmar. */
  async function guardarCambios() {
    if (guardandoRef.current || creandoArticuloRef.current || idCompra === null) return
    if (consultandoCodigosRef.current) {
      setEsperandoCodigos(true)
      return
    }
    setEsperandoCodigos(false)
    if (mensajeDeLoQueImpideGuardar(encabezadoParaValidar, lineas, true, contextoDeValidacion) !== null) {
      setAdvertencia('')
      setError('')
      setIntentoFallido('guardar')
      return
    }

    guardandoRef.current = true
    setGuardando(true)
    setAccion('cambios')
    setError('')
    setAdvertencia('')
    setIntentoFallido(null)
    generacionRef.current += 1

    try {
      const solicitud = aSolicitudDeCompra({ ...encabezado, percepciones: percepcionesResueltas }, lineas, discriminaIva, registraLibroIva, esNota)
      const guardada = await clienteDeCompras.actualizar(idCompra, solicitud)
      // La respuesta es el detalle ya recalculado (pagado y saldo incluidos): es el refresco, no hace falta pedirlo de nuevo.
      setCompra(guardada)
      setEditando(false)
      toast.exito('Cambios guardados: el stock, la cuenta del proveedor y los costos ya se ajustaron.')
    } catch (e) {
      setError(mensajeDeErrorDeEdicion(e))
      releerProveedoresSiFaltabanDatos(e)
    } finally {
      guardandoRef.current = false
      setGuardando(false)
      setAccion(null)
    }
  }

  function pedirDescartarBorrador(evento: MouseEvent<HTMLButtonElement>) {
    // Se captura acá, sincrónicamente: para cuando corra un efecto el botón ya está deshabilitado.
    setDisparadorDeDescartarBorrador(evento.currentTarget)
    setError('')
    setDescartarBorradorAbierto(true)
  }

  async function descartarBorrador() {
    if (descartandoBorradorRef.current) return
    if (idCompra === null) return

    descartandoBorradorRef.current = true
    setDescartandoBorrador(true)

    try {
      await clienteDeCompras.descartar(idCompra)
      if (montado.current) navigate('/compras')
    } catch (e) {
      setDescartarBorradorAbierto(false)
      setError(e instanceof ErrorApi ? e.message : 'No se pudo descartar el borrador.')
    } finally {
      descartandoBorradorRef.current = false
      setDescartandoBorrador(false)
    }
  }

  async function anular() {
    // regla 9: guard de reentrancia de primera línea.
    if (ocupado || anulandoRef.current || idCompra === null) return

    anulandoRef.current = true
    setAnulando(true)
    setErrorAnular('')
    generacionRef.current += 1

    try {
      const resultado = await clienteDeCompras.anular(idCompra)
      anulandoRef.current = false
      setAnulando(false)
      // regla 6: un 2xx de anular nunca se reporta como fallo. El stock refusal (409
      // compra_anulacion_stock_negativo) cae en el catch de abajo, nunca acá.
      setCompra(resultado.compra)
      setResultadoAnulacion(resultado)
      setPanelAnularAbierto(false)
    } catch (e) {
      anulandoRef.current = false
      setAnulando(false)
      // El refusal por stock negativo (compra_anulacion_stock_negativo) nombra el artículo
      // ofensivo en `e.message` — se muestra tal cual, sin envolver el mensaje del servidor
      // (stage-8, Slice 6, react-async-state regla 10: misma copia de recuperación replicada en
      // Transferencias.tsx para stock_insuficiente_para_transferencia — sibling surfaces, mismo
      // criterio de "nombra el artículo, nunca lo envuelvas").
      setErrorAnular(e instanceof ErrorApi ? e.message : 'No se pudo anular la compra.')
    }
  }

  async function ajustarRedondeo() {
    // regla 9: guard de reentrancia de primera línea.
    if (ocupado || ajustandoRedondeoRef.current || idCompra === null) return

    ajustandoRedondeoRef.current = true
    setAjustandoRedondeo(true)
    setErrorRedondeo('')
    generacionRef.current += 1

    try {
      const resultado = await clienteDeCompras.ajustarRedondeo(idCompra)
      setCompra((prev) =>
        prev === null ? prev : { ...prev, pagado: resultado.pagado, saldoPendiente: resultado.saldoPendiente },
      )
      toast.exito(`Redondeo aplicado: se perdonaron ${formatearMoneda(resultado.redondeo)} y la compra quedó paga.`)
    } catch (e) {
      setErrorRedondeo(e instanceof ErrorApi ? e.message : 'No se pudo ajustar el redondeo.')
    } finally {
      ajustandoRedondeoRef.current = false
      setAjustandoRedondeo(false)
    }
  }

  /** Quitar un pago cambia lo pagado y el saldo: se vuelven a leer del detalle y la lista de pagos espera a que termine. */
  async function alQuitarUnPago(): Promise<boolean> {
    if (compra === null) return false
    const miGeneracion = (generacionRef.current += 1)
    try {
      const detalle = await clienteDeCompras.obtener(compra.id)
      if (generacionRef.current === miGeneracion) {
        setCompra((prev) => (prev === null ? prev : { ...prev, pagado: detalle.pagado, saldoPendiente: detalle.saldoPendiente }))
      }
      return true
    } catch {
      return false
    }
  }

  if (!esNuevo && cargandoCompra) {
    return (
      <div className="container-fluid py-4">
        <Cargando />
      </div>
    )
  }

  if (!esNuevo && errorCompra) {
    return (
      <div className="container-fluid py-4">
        <Box titulo="Compra" variante="danger">
          <p className="text-muted">{errorCompra}</p>
          <Link className="btn btn-outline-secondary" to="/compras">
            Volver a compras
          </Link>
        </Box>
      </div>
    )
  }

  const esBorrador = esNuevo || compra?.estado === 'Borrador'
  const esEditable = esBorrador || editando
  const esConfirmada = compra?.estado === 'Confirmada'
  const proveedorDeLaCompra = proveedores?.find((p) => p.id === compra?.idProveedor)
  const etiquetaDelProveedorDeLaCompra = proveedorDeLaCompra?.etiqueta ?? `Proveedor #${compra?.idProveedor}`
  const tienePreciosSugeridos = compra?.items.some((i) => i.precioSugerido !== null) ?? false
  const tieneArticulos = compra?.items.some((i) => i.idArticulo !== null) ?? false
  // Un rol sin escritura ve el borrador existente en la tabla de solo lectura: el formulario
  // recalcula los totales desde los costos de cada línea, que el vendedor no recibe.
  const mostrarFormulario = esEditable && (puedeEscribir || compra === null)

  const accionesDeCabecera =
    compra === null || editando
      ? []
      : accionesDeCabeceraDeCompra(
          { estado: compra.estado, saldoPendiente: compra.saldoPendiente, cantidadDePagos: cantidadDePagos ?? (compra.pagado > 0 ? 1 : 0) },
          tipoSeleccionado,
          puedeEscribir,
        )
  const estadoDePago =
    esConfirmada && !esNota ? (compra.saldoPendiente > 0 ? 'Pendiente' : 'Pagada') : null
  const accionesBloqueadas = ocupado || pagoAbierto || panelAnularAbierto || verPagosAbierto

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4 compra-pantalla">
      <Box
        titulo={esNuevo ? 'Nueva compra' : `Compra ${compra?.numeroExterno ?? `#${idCompra}`}`}
        variante="inverse"
        encabezado={
          !esNuevo && compra ? (
            <span className="d-inline-flex gap-2">
              <span className={`badge ${esBorrador ? 'text-bg-secondary' : esConfirmada ? 'text-bg-success' : 'text-bg-danger'}`}>
                {etiquetaDeEstadoCompra(compra.estado)}
              </span>
              {estadoDePago !== null && (
                <span className={`badge ${claseDeBadgeDeEstadoPagoDeLista(estadoDePago)}`}>{etiquetaDeEstadoPagoDeLista(estadoDePago)}</span>
              )}
              {esBorradorCargadoPorElAsistente(compra) && (
                <span role="img" aria-label="Cargada por el asistente" title="Cargada por el asistente" className="text-warning-emphasis">
                  <Icono icono="asistente" />
                </span>
              )}
            </span>
          ) : undefined
        }
        herramientas={
          <div className="compra-herramientas">
            <AccionesDeCabeceraDeCompra
              acciones={accionesDeCabecera}
              bloqueado={accionesBloqueadas}
              onVerPagos={() => setVerPagosAbierto(true)}
              onEditar={iniciarEdicion}
              onAnular={() => {
                setErrorAnular('')
                setPanelAnularAbierto(true)
              }}
              onPagar={() => setPagoAbierto(true)}
              onAplicar={() => setAplicacionDeNotaAbierta(true)}
            />
            {esConfirmada && puedeEscribir && !editando && sePuedeAjustarElRedondeo(compra, toleranciaRedondeo) && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary d-inline-flex align-items-center gap-1"
                disabled={ocupado}
                onClick={() => void ajustarRedondeo()}
              >
                <Icono icono="ajuste" />
                {ajustandoRedondeo ? 'Ajustando…' : 'Ajustar redondeo'}
              </button>
            )}
            <Link className="btn btn-sm btn-outline-secondary" to="/compras">
              Volver a compras
            </Link>
          </div>
        }
      >
        {(errorReferencia || errorProveedores) && (
          <div className="alert alert-warning py-1 px-2 small">
            {[errorReferencia, errorProveedores].filter(Boolean).join(' ')} No se pueden registrar operaciones de compra hasta que esto se resuelva.
            {errorProveedores && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary ms-2"
                onClick={() => {
                  setErrorProveedores('')
                  setVersionDeProveedores((v) => v + 1)
                }}
              >
                Reintentar
              </button>
            )}
          </div>
        )}
        {errorOrdenParaPrecargar && <div className="alert alert-warning py-1 px-2 small">{errorOrdenParaPrecargar}</div>}
        {errorPagoOrigen && <div className="alert alert-warning py-1 px-2 small">{errorPagoOrigen}</div>}
        {!esNota && encabezado.idOrdenCompra !== null && (
          <div className="small text-muted mb-2">
            Vinculada a OC <Link to={`/ordenes-compra/${encabezado.idOrdenCompra}`}>#{encabezado.idOrdenCompra}</Link>
            {puedeEscribir && !editando && compra !== null && compra.idOrdenCompra !== null && compra.estado !== 'Anulada' && (
              <button
                type="button"
                className="btn btn-sm btn-link py-0"
                disabled={accionesBloqueadas || hayCambios}
                title={hayCambios ? 'Guardá los cambios primero' : undefined}
                onClick={(e) => setDisparadorDeDesvincular(e.currentTarget)}
              >
                Desvincular
              </button>
            )}
          </div>
        )}
        {disparadorDeDesvincular !== null && compra !== null && compra.idOrdenCompra !== null && (
          <ConfirmacionDeDesvincular
            idOrden={compra.idOrdenCompra}
            idCompra={compra.id}
            etiquetaDeCompra={compra.numeroExterno ?? `#${compra.id}`}
            disparador={disparadorDeDesvincular}
            regreso={contenedorRef}
            onDesvinculada={() => {
              // El formulario se rehidrata desde la compra: no hay nada sin guardar que pisar, el botón lo exige.
              generacionRef.current += 1
              setCompra((prev) => (prev === null ? prev : { ...prev, idOrdenCompra: null }))
              setDisparadorDeDesvincular(null)
              toast.exito('Compra desvinculada')
            }}
            onRechazada={() => {
              desvinculacionRechazadaRef.current = true
            }}
            onCancelar={() => {
              setDisparadorDeDesvincular(null)
              // Se relee al cerrar y no antes: el motivo del rechazo se lee con el diálogo abierto.
              if (desvinculacionRechazadaRef.current) void recargarCompra()
              desvinculacionRechazadaRef.current = false
            }}
          />
        )}
        {idDesdePago !== null && !pagoVinculado && (
          <div className="alert alert-info py-1 px-2 small">
            Se vinculará al pago #{idDesdePago} al confirmar.
          </div>
        )}
        {pagoVinculado && (
          <div className="alert alert-success py-1 px-2 small">Vinculada al pago #{idDesdePago}.</div>
        )}
        {errorVincularPago && (
          <div className="alert alert-danger py-1 px-2 small d-flex justify-content-between align-items-center">
            <span>{errorVincularPago}</span>
            <button
              type="button"
              className="btn btn-sm btn-outline-danger"
              disabled={vinculandoPago}
              onClick={() => compra && void reintentarVinculoConPago(compra.id)}
            >
              {vinculandoPago ? 'Reintentando…' : 'Reintentar vínculo'}
            </button>
          </div>
        )}

        {!esNuevo && compra?.fechaRecepcion && (
          <div className="small text-muted mb-3">Recibida: {formatearFechaHora(compra.fechaRecepcion)}</div>
        )}

        {!mostrarFormulario && compra ? (
          <>
            <dl className="compra-datos mb-3">
              <div>
                <dt>Proveedor</dt>
                <dd>
                  {etiquetaDelProveedorDeLaCompra}
                  {textoDePercepcionesDelProveedor(proveedorElegido) && (
                    <div className="small text-muted fw-normal">{textoDePercepcionesDelProveedor(proveedorElegido)}</div>
                  )}
                </dd>
              </div>
              <div>
                <dt>Tipo</dt>
                <dd>
                  {tipoSeleccionado?.nombre ?? `Tipo #${compra.idTipoComprobante}`}
                  {esNota && <div className="badge text-bg-warning d-table mt-1">Nota de crédito</div>}
                </dd>
              </div>
              <div>
                <dt>Punto de venta</dt>
                <dd>{puntosVenta?.find((pv) => pv.id === compra.idPuntoVenta)?.nombre ?? `#${compra.idPuntoVenta}`}</dd>
              </div>
              <div>
                <dt>Número</dt>
                <dd>{compra.numeroExterno ?? '—'}</dd>
              </div>
              <div>
                <dt>Fecha</dt>
                <dd>{compra.fechaComprobante ? fechaDeCalendarioATexto(compra.fechaComprobante) : '—'}</dd>
              </div>
              {compra.observaciones && (
                <div>
                  <dt>Observaciones</dt>
                  <dd>{compra.observaciones}</dd>
                </div>
              )}
            </dl>
            {faltanDatosFiscales && (
              <div className="alert alert-danger py-1 px-2 small" role="alert">
                {MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES}
              </div>
            )}
          </>
        ) : (
          <div className="row g-2 mb-3">
            <div className="col-md-6 col-xl-3">
              <label className="form-label" htmlFor="compra-proveedor">
                Proveedor
              </label>
              <select
                id="compra-proveedor"
                className="form-select"
                value={encabezado.idProveedor}
                disabled={!esEditable || ocupado || !referenciaOk || !puedeEscribir || proveedores === null}
                onChange={(e) => cambiarProveedor(e.target.value, e.currentTarget)}
              >
                <option value="">{idEmpresaDeProveedores === null && puntosVenta !== null ? 'Elegí un punto de venta' : 'Elegir…'}</option>
                {proveedoresOfrecidos(proveedores ?? [], encabezado.idProveedor).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.etiqueta}
                  </option>
                ))}
              </select>
              {textoDePercepcionesDelProveedor(proveedorElegido) && (
                <div className="small text-muted mt-1">{textoDePercepcionesDelProveedor(proveedorElegido)}</div>
              )}
              {faltanDatosFiscales && (
                <div className="alert alert-danger py-1 px-2 small mt-1 mb-0" role="alert">
                  <div>{MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES}</div>
                  {puedeEscribir && esEditable && (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-danger mt-1"
                      disabled={ocupado || editandoProveedor}
                      onClick={() => setEditandoProveedor(true)}
                    >
                      Completar datos del proveedor
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="col-md-3 col-xl-2">
              <label className="form-label" htmlFor="compra-tipo">
                Tipo
              </label>
              <select
                id="compra-tipo"
                className="form-select"
                value={encabezado.idTipoComprobante}
                disabled={!esEditable || ocupado || !referenciaOk || !puedeEscribir}
                onChange={(e) => cambiarTipo(e.target.value)}
              >
                <option value="">Elegir…</option>
                {(tipos ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nombre}
                  </option>
                ))}
              </select>
              {esNota && <div className="badge text-bg-warning mt-1">Nota de crédito</div>}
              {tipoSeleccionado !== null && !tipoSeleccionado.registraLibroIva && (
                <div className="form-check mt-1">
                  <input
                    id="compra-discrimina-iva"
                    type="checkbox"
                    className="form-check-input"
                    checked={discriminaIva}
                    disabled={!esEditable || ocupado || !referenciaOk || !puedeEscribir}
                    onChange={(e) => cambiarDiscriminaIva(e.target.checked)}
                  />
                  <label className="form-check-label small" htmlFor="compra-discrimina-iva">
                    Discrimina IVA
                  </label>
                </div>
              )}
              {discriminaIva && (
                <div className="form-check mt-1">
                  <input
                    id="compra-precios-incluyen-iva"
                    type="checkbox"
                    className="form-check-input"
                    checked={encabezado.preciosIncluyenIva}
                    disabled={!esEditable || ocupado || !referenciaOk || !puedeEscribir}
                    onChange={(e) => cambiarPreciosIncluyenIva(e.target.checked)}
                  />
                  <label className="form-check-label small" htmlFor="compra-precios-incluyen-iva">
                    Precios con IVA incluido
                  </label>
                </div>
              )}
            </div>
            <div className="col-md-3 col-xl-2">
              <label className="form-label" htmlFor="compra-punto-venta">
                Punto de venta
              </label>
              <select
                id="compra-punto-venta"
                className="form-select"
                value={encabezado.idPuntoVenta}
                disabled={!esEditable || ocupado || !referenciaOk || !puedeEscribir}
                onChange={(e) => cambiarPuntoVenta(e.target.value)}
              >
                <option value="">Elegir…</option>
                {(puntosVenta ?? []).map((pv) => (
                  <option key={pv.id} value={pv.id}>
                    {pv.nombre}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-md-6 col-xl-3">
              <span className="form-label d-inline-block" id="compra-numero-externo-etiqueta">
                Número de comprobante
              </span>
              <CampoNumeroDeComprobante
                idBase="compra-numero-externo"
                valor={encabezado.numeroExterno}
                disabled={!esEditable || ocupado || !puedeEscribir}
                onChange={(numeroExterno) => setEncabezado((prev) => ({ ...prev, numeroExterno }))}
              />
            </div>
            <div className="col-md-4 col-xl-2">
              <label className="form-label" htmlFor="compra-fecha-comprobante">
                Fecha
              </label>
              <CampoFecha
                id="compra-fecha-comprobante"
                className="form-control"
                value={encabezado.fechaComprobante}
                max={fechaDeHoyParaPago()}
                disabled={!esEditable || ocupado || !puedeEscribir}
                onChange={(valor) => setEncabezado((prev) => ({ ...prev, fechaComprobante: valor }))}
              />
            </div>
            {esNota && (
              <div className="col-md-4">
                <SelectorDeFacturaAsociada
                  idProveedor={encabezado.idProveedor}
                  idEmpresa={(puntosVenta ?? []).find((pv) => pv.id === encabezado.idPuntoVenta)?.idEmpresa ?? null}
                  tipos={tipos ?? []}
                  valor={encabezado.idComprobanteCompraAsociado ?? null}
                  disabled={!esEditable || ocupado || !puedeEscribir}
                  onChange={(id) => setEncabezado((prev) => ({ ...prev, idComprobanteCompraAsociado: id }))}
                />
              </div>
            )}
            {duplicados.length > 0 && (
              <div className="col-12">
                <AvisoDeNumeroDuplicado duplicados={duplicados} />
              </div>
            )}
            <div className="col-12">
              <label className="form-label" htmlFor="compra-observaciones">
                Observaciones
              </label>
              <input
                id="compra-observaciones"
                type="text"
                className="form-control"
                placeholder="Opcional"
                value={encabezado.observaciones}
                disabled={!esEditable || ocupado || !puedeEscribir}
                onChange={(e) => setEncabezado((prev) => ({ ...prev, observaciones: e.target.value }))}
              />
            </div>
          </div>
        )}

        {mostrarFormulario ? (
          <>
            {editando && (
              <div className="alert alert-warning py-1 px-2 small" role="status">
                {AVISO_DE_EDICION_DE_COMPRA}
              </div>
            )}
            <GrillaDeItemsDeCompra
              lineas={lineas}
              alicuotas={alicuotas ?? []}
              disabled={ocupado || !referenciaOk || !puedeEscribir}
              discriminaIva={discriminaIva}
              preciosFinales={preciosFinales}
              porcentajePorAlicuota={porcentajePorAlicuota}
              idProveedor={encabezado.idProveedor === '' ? null : encabezado.idProveedor}
              puedeCrearArticulos={puedeCrearArticulos}
              marcarFaltantes={intentoFallido !== null}
              cambiosDeProveedor={cambiosDeProveedor}
              onConsultando={alCambiarConsultasEnVuelo}
              onCreandoArticulo={alCambiarAltaDeArticulo}
              onCambio={cambiarLinea}
              onQuitar={quitarLinea}
            />

            <ImpuestosYTotales>
              {(discriminaIva || percepcionesVisibles.length > 0) && (
                <BloqueDeImpuestos>
                  {discriminaIva && (
                    <DesgloseDeIvaDeCompra
                      filas={totales.alicuotas}
                      nombrePorAlicuota={nombrePorAlicuota}
                      onCambiarIva={cambiarIvaImpreso}
                      disabled={ocupado || !puedeEscribir}
                    />
                  )}

                  {registraLibroIva && (
                    <PercepcionesDeCompra
                      filas={percepcionesVisibles}
                      onCambiar={cambiarPercepcion}
                      onRecalcular={recalcularPercepcionDeFila}
                      disabled={ocupado || !referenciaOk || !puedeEscribir}
                    />
                  )}
                </BloqueDeImpuestos>
              )}

              <BloqueDeTotales
                subtotal={totales.subtotal}
                descuento={totales.descuentoTotal}
                iva={totales.ivaTotal}
                impuestosInternos={totales.impuestosInternos}
                total={totales.total}
                conIva={preciosFinales}
                esNota={esNota}
              />
            </ImpuestosYTotales>

            {cantidadDeIncompletas > 0 && (
              <div className="alert alert-warning py-1 px-2 small mb-3">
                {cantidadDeIncompletas === 1
                  ? '1 línea incompleta — complétela o quítela para poder guardar.'
                  : `${cantidadDeIncompletas} líneas incompletas — complételas o quítelas para poder guardar.`}
              </div>
            )}

            {advertencia && (
              <div className="alert alert-warning py-1 px-2 small" role="alert">
                {advertencia}
              </div>
            )}
            {esperandoCodigos && (
              <div className="alert alert-info py-1 px-2 small" role="alert">
                Se están buscando códigos de proveedor: espere a que terminen y vuelva a guardar.
              </div>
            )}
            {(impedimentoParaGuardar ?? (descartarBorradorAbierto ? '' : error)) && (
              <div className="alert alert-danger py-1 px-2 small" role="alert">
                {impedimentoParaGuardar ?? error}
              </div>
            )}

            {puedeEscribir && editando && (
              <div className="compra-pie justify-content-end">
                <button type="button" className="btn btn-outline-secondary" disabled={ocupado} onClick={() => void cancelarEdicion()}>
                  Cancelar
                </button>
                <button type="button" className="btn btn-primary" disabled={!puedeGuardar} onClick={() => void guardarCambios()}>
                  {accion === 'cambios' ? 'Guardando…' : 'Guardar cambios'}
                </button>
              </div>
            )}

            {puedeEscribir && !editando && (
              <div className="compra-pie justify-content-end">
                {!esNuevo && (
                  <button type="button" className="btn btn-outline-danger me-auto" disabled={ocupado} onClick={pedirDescartarBorrador}>
                    Descartar borrador
                  </button>
                )}
                <button type="button" className="btn btn-outline-secondary" disabled={ocupado} onClick={pedirCancelar}>
                  Cancelar
                </button>
                <button type="button" className="btn btn-outline-secondary" disabled={!puedeGuardar} onClick={() => void guardar(false)}>
                  {accion === 'borrador' ? 'Guardando…' : 'Guardar borrador'}
                </button>
                <button type="button" className="btn btn-primary" disabled={!puedeGuardar} onClick={() => void guardar(true)}>
                  {accion === 'guardar' ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
            )}

            {proveedorPendiente !== null && (
              <ConfirmacionDeBaja
                titulo="el proveedor"
                pregunta="Cambiar"
                nota={`Cambiar el proveedor vuelve a buscar ${cantidadPorCodigo} ${cantidadPorCodigo === 1 ? 'línea' : 'líneas'} por su código y borra sus precios.${hayPorCodigoEnBultos ? ' Las líneas cargadas por bulto también pierden la cantidad.' : ''}`}
                etiquetaConfirmar="Cambiar proveedor"
                ocupado={false}
                disparador={disparadorDeProveedor}
                onConfirmar={() => {
                  aplicarProveedor(proveedorPendiente)
                  setProveedorPendiente(null)
                }}
                onCancelar={() => setProveedorPendiente(null)}
              />
            )}

            {descartarBorradorAbierto && (
              <ConfirmacionDeBaja
                titulo="este borrador"
                pregunta="Descartar"
                nota="Se borra con todas sus líneas y no se puede recuperar. El número de comprobante del proveedor queda libre para cargarlo de nuevo."
                etiquetaConfirmar="Confirmar descarte"
                etiquetaEnCurso="Descartando…"
                ocupado={descartandoBorrador}
                disparador={disparadorDeDescartarBorrador}
                error={error}
                onConfirmar={() => void descartarBorrador()}
                onCancelar={() => setDescartarBorradorAbierto(false)}
              />
            )}

            {descartarAbierto && (
              <ConfirmacionDeBaja
                titulo="los cambios sin guardar de esta compra"
                pregunta="Descartar"
                nota="Lo que no se guardó se pierde."
                etiquetaConfirmar="Descartar cambios"
                ocupado={false}
                disparador={disparadorDeDescartar}
                onConfirmar={() => navigate('/compras')}
                onCancelar={() => setDescartarAbierto(false)}
              />
            )}
          </>
        ) : (
          compra && (
            <>
              <TablaDeItemsDeSoloLectura items={compra.items} />

              <ImpuestosYTotales>
                {(compra.discriminaIva || compra.percepciones.length > 0) && (
                  <BloqueDeImpuestos>
                    {compra.discriminaIva && (
                      <DesgloseDeIvaDeCompra filas={compra.alicuotas} nombrePorAlicuota={nombrePorAlicuota} />
                    )}

                    <PercepcionesDeCompra filas={percepcionesDesdeDetalle(compra.percepciones)} />
                  </BloqueDeImpuestos>
                )}

                <BloqueDeTotales
                  subtotal={compra.subtotal}
                  descuento={compra.descuentoTotal}
                  iva={compra.ivaTotal}
                  impuestosInternos={compra.impuestosInternos}
                  total={compra.total}
                  conIva={compra.discriminaIva && compra.preciosIncluyenIva}
                  esNota={esNota}
                  pago={esConfirmada && !esNota ? { pagado: compra.pagado, pendiente: compra.saldoPendiente } : undefined}
                />
              </ImpuestosYTotales>

              {esNota && compra.idComprobanteCompraAsociado != null && (
                <FacturaCorregida id={compra.idComprobanteCompraAsociado} tipos={tipos ?? []} />
              )}

              {esConfirmada && !esNota && puedeEscribir && (
                <NotasDeCreditoAplicadasDeCompra idCompra={compra.id} versionDelSaldo={compra.saldoPendiente} />
              )}

              {resultadoAnulacion && (
                <div className="alert alert-warning">
                  Compra anulada. {resultadoAnulacion.gastosLigados > 0
                    ? resultadoAnulacion.gastosLigados === 1
                      ? 'Queda 1 pago ligado a esta compra sin desvincular — la anulación no lo revierte, queda como historial de lo ya pagado.'
                      : `Quedan ${resultadoAnulacion.gastosLigados} pagos ligados a esta compra sin desvincular — la anulación no los revierte, quedan como historial de lo ya pagado.`
                    : 'No había ningún pago ligado a esta compra.'}
                </div>
              )}

              {errorRecarga && <div className="alert alert-warning py-1 px-2 small">{errorRecarga}</div>}

              {esConfirmada && puedeEscribir && (
                <>
                  {errorRedondeo && <div className="alert alert-danger py-2 px-3 small">{errorRedondeo}</div>}

                  {pagoAbierto && (
                    <ModalDePagoDeCompra
                      idCompra={compra.id}
                      etiquetaDeLaCompra={compra.numeroExterno ?? `#${compra.id}`}
                      saldoPendiente={saldoParaPagar ?? compra.saldoPendiente}
                      focoDeReserva={contenedorRef}
                      onCerrar={() => {
                        setPagoAbierto(false)
                        setSaldoParaPagar(null)
                      }}
                      onPagado={alPagar}
                    />
                  )}

                  {verPagosAbierto && (
                    <ModalDePagosDeCompra
                      compra={{
                        id: compra.id,
                        idProveedor: compra.idProveedor,
                        idTipoComprobante: compra.idTipoComprobante,
                        numeroExterno: compra.numeroExterno,
                        estado: compra.estado,
                        fechaRecepcion: compra.fechaRecepcion,
                        total: compra.total,
                        saldoPendiente: compra.saldoPendiente,
                        origen: compra.origen,
                        nombreProveedor: etiquetaDelProveedorDeLaCompra,
                        fechaComprobante: compra.fechaComprobante,
                        estadoPago: estadoDePago,
                        cantidadDePagos: cantidadDePagos ?? 0,
                        importePagado: compra.pagado,
                        tieneArticulos,
                      }}
                      notaDeCredito={esNota}
                      focoDeReserva={contenedorRef}
                      onCerrar={() => setVerPagosAbierto(false)}
                      onPagarSaldo={(saldo) => {
                        setVerPagosAbierto(false)
                        setSaldoParaPagar(saldo)
                        setPagoAbierto(true)
                      }}
                      onPagoQuitado={alQuitarUnPago}
                    />
                  )}

                  {aplicacionDeNotaAbierta && esNota && (
                    <ModalDeAplicacionDeNotaDeCredito
                      idNota={compra.id}
                      etiquetaDeLaNota={compra.numeroExterno ?? `#${compra.id}`}
                      idProveedor={compra.idProveedor}
                      onCerrar={() => setAplicacionDeNotaAbierta(false)}
                    />
                  )}

                  {panelAnularAbierto && (
                    <ModalDeAnulacionDeCompra
                      numero={compra.numeroExterno ?? `#${compra.id}`}
                      proveedor={etiquetaDelProveedorDeLaCompra}
                      total={compra.total}
                      textoDePagos={textoDePagosDeLaAnulacion(null, compra.pagado)}
                      revierteStock={tieneArticulos}
                      anulando={anulando}
                      bloqueado={ocupado}
                      error={errorAnular}
                      onConfirmar={anular}
                      onCancelar={() => {
                        setPanelAnularAbierto(false)
                        setErrorAnular('')
                      }}
                    />
                  )}

                  {tienePreciosSugeridos && listasPrecio && listasPrecio.length > 0 && (
                    <PanelAplicarPrecios
                      idCompra={compra.id}
                      listas={listasPrecio}
                      disabled={ocupado}
                      onAntesDeEscribir={() => {
                        generacionRef.current += 1
                        setAplicandoPrecios(true)
                      }}
                      onAplicado={() => {
                        setAplicandoPrecios(false)
                        toast.exito('Precios aplicados — revisá el detalle por línea abajo.')
                      }}
                      onError={() => setAplicandoPrecios(false)}
                    />
                  )}
                </>
              )}
            </>
          )
        )}
      </Box>

      {editandoProveedor && encabezado.idProveedor !== '' && (
        <EdicionDeProveedorEnLugar
          idProveedor={encabezado.idProveedor}
          focoDeReserva={contenedorRef}
          onGuardado={() => {
            setEditandoProveedor(false)
            setVersionDeProveedores((v) => v + 1)
          }}
          onCancelar={() => setEditandoProveedor(false)}
        />
      )}
    </div>
  )
}

/**
 * Editor de un comprobante de compra (stage-8-compras-transferencias-inventario, Slice 5, design:
 * Web Composition): `/compras/nueva` crea un borrador desde cero; `/compras/:id` lo edita
 * (borrador), lo confirma/anula (confirmada) o solo lo muestra (anulada). La ruta sigue
 * `Politicas.OperacionDePos` (decisión 11: la lectura queda abierta a Vendedor/Supervisor/Admin,
 * igual que `/clientes/:id/cuenta-corriente`) — `puedeEscribir` oculta las acciones de escritura,
 * `GestionDeCatalogo` es la autoridad real del lado del servidor.
 */
export function CompraEditor() {
  const { id } = useParams<{ id: string }>()
  const [searchParams] = useSearchParams()
  const esNuevo = id === undefined || id === 'nueva'
  const idNumerico = esNuevo ? null : Number(id)
  const idValido = esNuevo || Number.isFinite(idNumerico)

  // stage-16-ordenes-de-compra, Slice 6: solo aplica a un borrador NUEVO — una compra existente
  // ya tiene su propio `idOrdenCompra` congelado (design: "reads idOrdenCompra from
  // useSearchParams").
  const idOrdenCompraParam = esNuevo ? searchParams.get('idOrdenCompra') : null
  const idOrdenCompra =
    idOrdenCompraParam !== null && Number.isFinite(Number(idOrdenCompraParam)) ? Number(idOrdenCompraParam) : null

  // stage-gasto-a-compra (PR4): a diferencia de `idOrdenCompra` (solo aplica a un borrador nuevo),
  // `desdePago` se lee SIEMPRE — sobrevive al remontaje nuevo→existente (`guardarBorrador` lo
  // reenvía en el `navigate` de creación) porque el vínculo real recién se dispara al CONFIRMAR,
  // no al crear el borrador. `desdeGasto` es el nombre anterior del parámetro: un borrador abierto
  // antes del renombre lo trae en su URL y no debe perder el vínculo.
  const idDesdePagoParam = searchParams.get('desdePago') ?? searchParams.get('desdeGasto')
  const idDesdePago =
    idDesdePagoParam !== null && Number.isFinite(Number(idDesdePagoParam)) ? Number(idDesdePagoParam) : null

  if (!idValido) {
    return (
      <div className="container-fluid py-4">
        <Box titulo="Compra" variante="warning">
          <p className="text-muted">No se especificó una compra válida.</p>
          <Link className="btn btn-outline-secondary" to="/compras">
            Volver a compras
          </Link>
        </Box>
      </div>
    )
  }

  return (
    <PantallaCompraEditor
      key={idNumerico ?? `nuevo-${idOrdenCompra ?? 's'}-${idDesdePago ?? 'g'}`}
      idCompra={idNumerico}
      idOrdenCompra={idOrdenCompra}
      idDesdePago={idDesdePago}
    />
  )
}
