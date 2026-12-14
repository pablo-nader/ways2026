import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { fechaDeHoyParaPago } from '../api/compras'
import { ErrorApi } from '../api/cliente'
import { completarConArticulo, normalizarFilas, type LineaDeCompraFormulario } from '../api/lineaDeCompra'
import {
  aSolicitudDeOrdenDeCompra,
  claseDeBadgeDeEstadoOc,
  clienteDeOrdenesDeCompra,
  encabezadoDeOrdenVacio,
  estadoDePrecargaDeFaltantes,
  itemDeOrdenAFormulario,
  porcentajesConAlicuotasDeItems,
  lineaDeOrdenDesdePrecarga,
  lineaDePrecargaAFinal,
  MODO_DE_PRECIOS_DE_ORDEN,
  totalesDeOrdenEnPantalla,
  type EncabezadoDeOrdenFormulario,
} from '../api/ordenesDeCompra'
import { clienteDeOrganizacion } from '../api/organizacion'
import { clienteDeProveedores, type OpcionDeProveedorDeCompra } from '../api/proveedores'
import { ROL } from '../api/tipos'
import type {
  AlcanceDeEdicionDeOrden,
  AlicuotaIvaListado,
  OrdenDeCompraDetalle,
  OrdenVinculadaACompras,
  PropagacionDeLote,
  PuntoVentaListado,
} from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { Box } from '../componentes/Box'
import { CampoFecha } from '../componentes/CampoFecha'
import { Cargando } from '../componentes/Cargando'
import { pluralizar } from '../formato/pluralizar'
import { useIdDePuntoVentaDeSesion } from '../puntoVenta/useIdDePuntoVentaDeSesion'
import { toast } from '../toasts/toasts'
import { formatearImporte } from '../formato/importes'
import { DesgloseDeIvaDeCompra } from './DesgloseDeIvaDeCompra'
import { useUnidadesDeVentaDeLineas } from './useUnidadesDeVentaDeLineas'
import { useMontado } from './familias/useMontado'
import { BloqueDeImpuestos, BloqueDeTotales, claseDeImporteConSigno, ImpuestosYTotales } from './compras/BloquesDeImpuestosYTotales'
import { GrillaDeItemsDeCompra } from './compras/GrillaDeItemsDeCompra'
import { proveedoresOfrecidos } from './compras/proveedorDeCompra'
import { fechaDeCalendarioATexto } from './compras/reglasDePagosDeCompra'
import { BloqueDeTotalesDeOrden } from './ordenesDeCompra/BloqueDeTotalesDeOrden'
import { DialogoDeAlcanceDeEdicion } from './ordenesDeCompra/DialogoDeAlcanceDeEdicion'
import { ModalDeAnulacionDeOrden } from './ordenesDeCompra/ModalDeAnulacionDeOrden'
import { ModalDeComprasDeLaOrden } from './ordenesDeCompra/ModalDeComprasDeLaOrden'
import { ModalDeVincularCompras } from './ordenesDeCompra/ModalDeVincularCompras'
import { fechaEsperadaDePrecarga, precargaDeOrdenDesdeEstado, type PrecargaDeOrden } from './ordenesDeCompra/precargaDeOrden'
import { ordenCambioDeEstado, textoDeErrorDeGuardadoDeOrden } from './ordenesDeCompra/erroresDeOrden'
import {
  accionesDeOrden,
  etiquetaDeOrden,
  textoDeComprasVinculadas,
  textoDeErrorDeFaltantes,
  type AccionDeOrden,
  type TipoDeAccionDeOrden,
} from './ordenesDeCompra/reglasDeAccionesDeOrden'
import { useAnulacionDeOrden } from './ordenesDeCompra/useAnulacionDeOrden'
import { TablaDeLineasDeOrden } from './ordenesDeCompra/TablaDeLineasDeOrden'
import { mensajeDeLoQueImpideGuardarOrden } from './ordenesDeCompra/validacionDeOrden'
import { conRecepcion, filasDeOrden } from './ordenesDeCompra/vistaDeOrden'

type AccionDeLaPantalla = Exclude<TipoDeAccionDeOrden, 'editar' | 'ver'>

// Las mismas acciones de la grilla, en el orden de la barra. Las que escriben o abren otra pantalla piden la orden guardada.
const BOTON_DE_ACCION: Record<AccionDeLaPantalla, { posicion: number; clase: string; pideGuardar: boolean }> = {
  recepcion: { posicion: 0, clase: 'btn-primary', pideGuardar: true },
  vincular: { posicion: 1, clase: 'btn-outline-secondary', pideGuardar: true },
  repetir: { posicion: 2, clase: 'btn-outline-secondary', pideGuardar: false },
  verCompras: { posicion: 3, clase: 'btn-outline-secondary', pideGuardar: false },
  anular: { posicion: 4, clase: 'btn-outline-danger', pideGuardar: true },
}

type PropsPantalla = { idOrden: number | null; precarga: PrecargaDeOrden | null }

function ValorDeCabecera({ etiqueta, children }: { etiqueta: string; children: string }) {
  return (
    <div className="col-md-3">
      <div className="small text-muted">{etiqueta}</div>
      <div>{children}</div>
    </div>
  )
}

// Una línea cuyo artículo cambió ya no es la que el servidor devolvió: no hereda su costo cargado ni su marca de manual.
const SIN_COSTO_CARGADO: Partial<LineaDeCompraFormulario> = { costoEstimadoCargado: undefined, costoEstimadoManual: false }

function cambiaElArticulo(linea: LineaDeCompraFormulario, cambios: Partial<LineaDeCompraFormulario>): boolean {
  return 'idArticulo' in cambios && cambios.idArticulo !== linea.idArticulo
}

function textoDePropagacion({ actualizadas, omitidas }: PropagacionDeLote): string {
  // El estado va con el mismo texto que el badge de la grilla; el número solo, sin "N°", no se distingue de un id.
  const omitidasTexto = omitidas.map((o) => `${o.numero === null ? `#${o.id}` : `N° ${o.numero}`} (${o.estadoOc})`).join(', ')
  return `Cambios aplicados a ${pluralizar(actualizadas.length, 'orden', 'órdenes')}. No se tocaron: ${omitidasTexto}.`
}

/** Remontada por `key` (react-async-state regla 8): ningún estado de acá (formulario, avisos, modales) sobrevive a un cambio de orden
 * ni a una nueva precarga. */
function PantallaOrdenDeCompra({ idOrden, precarga }: PropsPantalla) {
  const navigate = useNavigate()
  const { usuario } = useAuth()
  const montado = useMontado()
  const puedeEscribir = usuario !== null && usuario.rolId === ROL.Admin
  const veCostos = usuario !== null && usuario.rolId !== ROL.Vendedor
  const esNuevo = idOrden === null
  const hoy = fechaDeHoyParaPago()

  // ---- referencia: alícuotas y puntos de venta; los proveedores dependen de la empresa del punto de venta ------------------------
  const [alicuotas, setAlicuotas] = useState<AlicuotaIvaListado[] | null>(null)
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [proveedores, setProveedores] = useState<OpcionDeProveedorDeCompra[] | null>(null)
  const [errorReferencia, setErrorReferencia] = useState('')
  const [errorProveedores, setErrorProveedores] = useState('')

  useEffect(() => {
    let vigente = true
    const marcarError = (mensaje: string) => {
      if (vigente) setErrorReferencia((prev) => (prev ? `${prev} ${mensaje}` : mensaje))
    }

    clienteDeCatalogosFiscales
      .alicuotasIva()
      .then((lista) => vigente && setAlicuotas(lista))
      .catch(() => {
        if (vigente) setAlicuotas([])
        marcarError('No se pudieron cargar las alícuotas de IVA.')
      })

    clienteDeOrganizacion
      .listarPuntosVenta()
      .then((lista) => vigente && setPuntosVenta(lista))
      .catch(() => {
        if (vigente) setPuntosVenta([])
        marcarError('No se pudieron cargar los puntos de venta.')
      })

    return () => {
      vigente = false
    }
  }, [])

  const referenciaOk = alicuotas !== null && puntosVenta !== null && errorReferencia === '' && errorProveedores === ''

  const nombrePorAlicuota = useMemo(
    () => Object.fromEntries((alicuotas ?? []).map((a) => [a.id, a.nombre])) as Record<number, string>,
    [alicuotas],
  )

  // ---- detalle (edición y solo lectura): GET /{id}, la única fuente de recepción, desvío y estado ----------------------------------
  const [detalle, setDetalle] = useState<OrdenDeCompraDetalle | null>(null)
  const porcentajePorAlicuota = useMemo(() => {
    const catalogo: Record<number, number> = {}
    for (const a of alicuotas ?? []) catalogo[a.id] = a.porcentaje
    return porcentajesConAlicuotasDeItems(catalogo, detalle?.items ?? [])
  }, [alicuotas, detalle])
  const [cargandoDetalle, setCargandoDetalle] = useState(!esNuevo)
  const [errorDetalle, setErrorDetalle] = useState('')
  const generacionRef = useRef(0)

  const cargarDetalle = useCallback((): Promise<void> => {
    if (idOrden === null) return Promise.resolve()
    const miGeneracion = (generacionRef.current += 1)
    setCargandoDetalle(true)
    setErrorDetalle('')

    return clienteDeOrdenesDeCompra
      .obtener(idOrden)
      .then((d) => {
        if (generacionRef.current !== miGeneracion) return
        setDetalle(d)
      })
      .catch((e) => {
        if (generacionRef.current !== miGeneracion) return
        // Un refetch posterior a una escritura nunca vacía la pantalla: `detalle` queda como estaba y solo se muestra el aviso.
        setErrorDetalle(e instanceof ErrorApi ? e.message : 'No se pudo cargar la orden de compra.')
      })
      .finally(() => {
        if (generacionRef.current !== miGeneracion) return
        setCargandoDetalle(false)
      })
  }, [idOrden])

  useEffect(() => {
    void cargarDetalle()
  }, [cargarDetalle])

  // ---- formulario: orden nueva (con o sin precarga) u orden pendiente abierta ------------------------------------------------------
  const proximaClaveRef = useRef(1)
  // El usuario tocó la cabecera o las líneas desde la última vez que el formulario se cargó del servidor.
  const [conCambios, setConCambios] = useState(false)
  const [encabezado, setEncabezado] = useState<EncabezadoDeOrdenFormulario>(() => ({
    ...encabezadoDeOrdenVacio(),
    idProveedor: precarga?.idProveedor ?? '',
    idPuntoVenta: precarga?.idPuntoVenta ?? '',
    fechaEsperada: fechaEsperadaDePrecarga(precarga, fechaDeHoyParaPago()),
  }))
  const [lineas, setLineas] = useState<LineaDeCompraFormulario[]>(() => {
    const filas = (precarga?.items ?? []).map((item) => lineaDeOrdenDesdePrecarga(proximaClaveRef.current++, item))
    return normalizarFilas(filas, proximaClaveRef.current++)
  })

  // La precarga trae el costo neto y la alícuota llega después: se lleva a final una sola vez, cuando el catálogo está.
  const clavesDePrecargaRef = useRef<Set<number> | null>(new Set(lineas.filter((l) => l.importe !== null).map((l) => l.clave)))
  useEffect(() => {
    const claves = clavesDePrecargaRef.current
    if (claves === null || alicuotas === null) return
    clavesDePrecargaRef.current = null
    if (claves.size === 0) return
    setLineas((prev) => prev.map((l) => (claves.has(l.clave) ? lineaDePrecargaAFinal(l, porcentajePorAlicuota) : l)))
  }, [alicuotas, porcentajePorAlicuota])

  const fechaOriginal = detalle?.fechaEsperada ?? ''
  const editable = puedeEscribir && (esNuevo || detalle?.estadoOc === 'Pendiente')
  // El proveedor de una orden recurrente es el de su lote, y guardar pregunta a qué órdenes del lote alcanza el cambio.
  const esDeLote = detalle?.idLoteRecurrente != null
  useUnidadesDeVentaDeLineas(lineas, setLineas, editable, completarConArticulo)

  useEffect(() => {
    if (detalle === null) return
    setConCambios(false)
    setEncabezado({
      idProveedor: detalle.idProveedor,
      idPuntoVenta: detalle.idPuntoVenta,
      fechaEsperada: detalle.fechaEsperada ?? '',
      observaciones: detalle.observaciones ?? '',
    })
    const filas = detalle.items.map((item) => itemDeOrdenAFormulario(proximaClaveRef.current++, item))
    setLineas(normalizarFilas(filas, proximaClaveRef.current++))
  }, [detalle])

  // La lista de proveedores sale con la empresa del punto de venta elegido; sin uno elegido, solo si todos son de la misma empresa.
  const idEmpresaDeProveedores = useMemo(() => {
    const lista = puntosVenta ?? []
    const elegido = lista.find((pv) => pv.id === encabezado.idPuntoVenta)
    if (elegido) return elegido.idEmpresa
    const empresas = new Set(lista.map((pv) => pv.idEmpresa))
    return empresas.size === 1 ? [...empresas][0] : null
  }, [puntosVenta, encabezado.idPuntoVenta])

  const encabezadoRef = useRef(encabezado)
  encabezadoRef.current = encabezado
  const [proveedorPrecargadoQuitado, setProveedorPrecargadoQuitado] = useState(false)
  const empresaDeProveedoresRef = useRef<number | null>(null)
  useEffect(() => {
    if (idEmpresaDeProveedores === null) return
    if (empresaDeProveedoresRef.current !== null && empresaDeProveedoresRef.current !== idEmpresaDeProveedores) setProveedores(null)
    empresaDeProveedoresRef.current = idEmpresaDeProveedores
    let vigente = true

    clienteDeProveedores
      .opcionesDeCompra(idEmpresaDeProveedores)
      .then((respuesta) => {
        if (!vigente) return
        setProveedores(respuesta.items)
        setErrorProveedores('')
        // Nunca se envía un proveedor que el selector no muestra: en una orden nueva, el que la lista de la empresa no ofrece se quita.
        if (esNuevo) {
          const actual = encabezadoRef.current.idProveedor
          const sinOferta = actual !== '' && !respuesta.items.some((p) => p.id === actual)
          setProveedorPrecargadoQuitado(sinOferta)
          if (sinOferta) setEncabezado((prev) => (prev.idProveedor === actual ? { ...prev, idProveedor: '' } : prev))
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
  }, [idEmpresaDeProveedores, esNuevo])

  // El punto de venta de la sesión (o el único que haya) se preselecciona UNA vez, si la orden nueva todavía no trae uno.
  const idPuntoVentaDeSesion = useIdDePuntoVentaDeSesion()
  const puntoVentaPreseleccionadoRef = useRef(false)
  useEffect(() => {
    if (!esNuevo || puntoVentaPreseleccionadoRef.current || puntosVenta === null) return
    puntoVentaPreseleccionadoRef.current = true
    const elegido = puntosVenta.find((pv) => pv.id === idPuntoVentaDeSesion) ?? (puntosVenta.length === 1 ? puntosVenta[0] : null)
    if (elegido === null) return
    setEncabezado((prev) => (prev.idPuntoVenta === '' ? { ...prev, idPuntoVenta: elegido.id } : prev))
  }, [esNuevo, puntosVenta, idPuntoVentaDeSesion])

  // ---- escrituras: guardar y volver a pedir faltantes, cada una con su reentrada síncrona y su propio "en vuelo" -------------------
  const [guardando, setGuardando] = useState(false)
  const guardandoRef = useRef(false)
  const [error, setError] = useState('')
  const [intentoFallido, setIntentoFallido] = useState(false)
  const [consultando, setConsultando] = useState(false)
  const [creandoArticulo, setCreandoArticulo] = useState(false)
  const [cambiosDeProveedor, setCambiosDeProveedor] = useState(0)

  const [pidiendoFaltantes, setPidiendoFaltantes] = useState(false)
  const pidiendoFaltantesRef = useRef(false)
  const [errorDeAccion, setErrorDeAccion] = useState('')
  const [verCompras, setVerCompras] = useState(false)
  const [vinculando, setVinculando] = useState(false)
  // Un contador y no un booleano: dos cambios seguidos superponen relecturas, y la primera en llegar no puede liberar la pantalla.
  const [relecturas, setRelecturas] = useState(0)
  const [eligiendoAlcance, setEligiendoAlcance] = useState(false)
  const [propagacion, setPropagacion] = useState<PropagacionDeLote | null>(null)
  const volverRef = useRef<HTMLAnchorElement>(null)

  const {
    anulacion,
    anulando,
    error: errorAnular,
    rechazada: anulacionRechazada,
    abrir: abrirAnulacion,
    cerrar: cerrarAnulacion,
    confirmar: anular,
  } = useAnulacionDeOrden<OrdenDeCompraDetalle>({
    alAnular: async () => {
      toast.exito('Orden anulada.')
      await cargarDetalle()
    },
    alRechazar: () => void cargarDetalle(),
  })

  const ocupado = guardando || pidiendoFaltantes || anulando || relecturas > 0
  // Con el diálogo de vincular abierto la pantalla de atrás tampoco responde.
  const inerte = ocupado || vinculando

  // La relectura rehidrata el formulario: queda inerte hasta que llega, o pisaría lo que se escriba mientras tanto.
  function releerTrasVincular() {
    setRelecturas((n) => n + 1)
    void cargarDetalle().finally(() => setRelecturas((n) => n - 1))
  }

  function alVincularCompras(resultado: OrdenVinculadaACompras) {
    setVinculando(false)
    setErrorDeAccion('')
    toast.exito(textoDeComprasVinculadas(resultado.idsCompra.length))
    releerTrasVincular()
  }

  function cambiarLinea(clave: number, cambios: Partial<LineaDeCompraFormulario>) {
    if (ocupado) return
    // Updater funcional: nunca lee `lineas` del cierre. La clave de la fila vacía que `normalizarFilas` puede necesitar se toma acá.
    const claveNueva = proximaClaveRef.current++
    setConCambios(true)
    setLineas((prev) =>
      normalizarFilas(
        prev.map((l) => (l.clave === clave ? { ...l, ...cambios, ...(cambiaElArticulo(l, cambios) ? SIN_COSTO_CARGADO : {}) } : l)),
        claveNueva,
      ),
    )
  }

  function quitarLinea(clave: number) {
    if (ocupado) return
    const claveNueva = proximaClaveRef.current++
    setConCambios(true)
    setLineas((prev) => normalizarFilas(prev.filter((l) => l.clave !== clave), claveNueva))
  }

  function cambiarProveedor(valor: string) {
    if (ocupado || esDeLote) return
    setConCambios(true)
    setEncabezado((prev) => ({ ...prev, idProveedor: valor === '' ? '' : Number(valor) }))
    setCambiosDeProveedor((n) => n + 1)
  }

  const filasDeLaOrden = useMemo(() => (detalle === null ? [] : filasDeOrden(detalle)), [detalle])
  const totales = useMemo(() => totalesDeOrdenEnPantalla(lineas, porcentajePorAlicuota), [lineas, porcentajePorAlicuota])
  const puedeGuardar = referenciaOk && !ocupado && !consultando && !creandoArticulo

  /** Una orden de un lote pregunta el alcance antes de guardar; el resto guarda directo. */
  function pedirGuardado() {
    if (guardandoRef.current) return
    if (idOrden === null || !esDeLote) {
      void guardar()
      return
    }
    setIntentoFallido(true)
    const impedimento = mensajeDeLoQueImpideGuardarOrden({ encabezado, lineas, hoy, fechaOriginal })
    if (impedimento !== null) {
      setError(impedimento)
      return
    }
    setEligiendoAlcance(true)
  }

  function elegirAlcance(alcance: AlcanceDeEdicionDeOrden) {
    setEligiendoAlcance(false)
    void guardar(alcance)
  }

  async function guardar(alcance?: AlcanceDeEdicionDeOrden) {
    if (guardandoRef.current) return
    setIntentoFallido(true)
    const impedimento = mensajeDeLoQueImpideGuardarOrden({ encabezado, lineas, hoy, fechaOriginal })
    if (impedimento !== null) {
      setError(impedimento)
      return
    }

    guardandoRef.current = true
    setGuardando(true)
    setError('')
    setPropagacion(null)
    // Una lectura en vuelo no puede pisar el formulario mientras se escribe.
    generacionRef.current += 1

    // La pantalla se va con la escritura confirmada, salvo que un guardado con alcance "todas" haya omitido órdenes: ahí se queda a decirlo.
    let confirmada = false
    try {
      // El día de pedido pertenece al proveedor del calendario: si se cambió el proveedor, la orden ya no cumple ese pedido.
      const fechaPedido = idOrden === null && precarga !== null && encabezado.idProveedor === precarga.idProveedor ? precarga.fechaPedido : undefined
      const solicitud = aSolicitudDeOrdenDeCompra(encabezado, lineas, porcentajePorAlicuota, alcance, fechaPedido)
      if (idOrden === null) {
        const creada = await clienteDeOrdenesDeCompra.crear(solicitud)
        confirmada = true
        toast.exito(creada.numero === null ? 'Orden creada.' : `Orden ${creada.numero} creada.`)
      } else {
        const escrita = await clienteDeOrdenesDeCompra.actualizar(idOrden, solicitud)
        const alcanzadas = escrita.propagacion
        if (alcanzadas && alcanzadas.omitidas.length > 0) {
          if (montado.current) {
            setPropagacion(alcanzadas)
            // El costo cargado de cada línea sale de lo que se acaba de escribir: no depende de que la relectura funcione.
            const filas = escrita.items.map((item) => itemDeOrdenAFormulario(proximaClaveRef.current++, item))
            setLineas(normalizarFilas(filas, proximaClaveRef.current++))
            setConCambios(false)
            void cargarDetalle()
          }
          return
        }
        confirmada = true
        toast.exito(alcanzadas ? `Cambios aplicados a ${pluralizar(alcanzadas.actualizadas.length, 'orden', 'órdenes')}.` : 'Cambios guardados.')
      }
      if (montado.current) navigate('/ordenes-compra')
    } catch (e) {
      if (!montado.current) return
      setError(textoDeErrorDeGuardadoDeOrden(e))
      // La orden cambió de estado desde que se abrió: se vuelve a leer para que la pantalla diga lo que hay.
      if (idOrden !== null && ordenCambioDeEstado(e)) void cargarDetalle()
    } finally {
      guardandoRef.current = false
      // Con la escritura confirmada la pantalla se va: queda inerte hasta que se desmonta.
      if (montado.current && !confirmada) setGuardando(false)
    }
  }

  async function volverAPedirFaltantes() {
    if (pidiendoFaltantesRef.current || idOrden === null) return
    pidiendoFaltantesRef.current = true
    setPidiendoFaltantes(true)
    setErrorDeAccion('')
    try {
      const precargaDeFaltantes = await clienteDeOrdenesDeCompra.faltantes(idOrden)
      if (!montado.current) return
      navigate('/ordenes-compra/nueva', { state: estadoDePrecargaDeFaltantes(precargaDeFaltantes) })
    } catch (e) {
      if (!montado.current) return
      setErrorDeAccion(
        e instanceof ErrorApi ? textoDeErrorDeFaltantes(e.estado, e.codigo, e.message) : 'No se pudieron leer los faltantes de la orden.',
      )
      // Un rechazo por estado o por orden inexistente quiere decir que la pantalla quedó vieja.
      if (e instanceof ErrorApi && (e.estado === 404 || e.estado === 409)) void cargarDetalle()
    } finally {
      pidiendoFaltantesRef.current = false
      if (montado.current) setPidiendoFaltantes(false)
    }
  }

  if (!esNuevo && cargandoDetalle && detalle === null) {
    return (
      <div className="container-fluid py-4">
        <Cargando />
      </div>
    )
  }

  if (!esNuevo && errorDetalle && detalle === null) {
    return (
      <div className="container-fluid py-4">
        <Box titulo="Orden de compra" variante="danger">
          <p className="text-muted">{errorDetalle}</p>
          <Link className="btn btn-outline-secondary" to="/ordenes-compra">
            Volver a órdenes de compra
          </Link>
        </Box>
      </div>
    )
  }

  const numeroDeLaOrden = detalle === null ? `#${idOrden}` : etiquetaDeOrden({ id: detalle.id, numero: detalle.numero })
  const titulo = esNuevo ? (
    'Nueva orden de compra'
  ) : (
    <>
      Orden de compra {numeroDeLaOrden}
      {detalle && <span className={`badge ms-2 ${claseDeBadgeDeEstadoOc(detalle.estadoOc)}`}>{detalle.estadoOc}</span>}
    </>
  )

  const accionesDeLaPantalla =
    esNuevo || detalle === null
      ? []
      : accionesDeOrden(
          { id: detalle.id, numero: detalle.numero, estadoOc: detalle.estadoOc, cantidadDeCompras: detalle.comprobantesLigados.length },
          puedeEscribir,
        ).filter((a): a is AccionDeOrden & { tipo: AccionDeLaPantalla } => a.tipo in BOTON_DE_ACCION && !a.deshabilitada)
  accionesDeLaPantalla.sort((a, b) => BOTON_DE_ACCION[a.tipo].posicion - BOTON_DE_ACCION[b.tipo].posicion)

  function activar(tipo: AccionDeLaPantalla) {
    if (detalle === null) return
    if (tipo === 'recepcion') navigate(`/compras/nueva?idOrdenCompra=${detalle.id}`)
    else if (tipo === 'vincular') setVinculando(true)
    else if (tipo === 'repetir') void volverAPedirFaltantes()
    else if (tipo === 'verCompras') setVerCompras(true)
    else abrirAnulacion(detalle)
  }

  const herramientas = (
    <nav className="p-2 d-flex flex-wrap gap-2">
      {accionesDeLaPantalla.map((accion) => {
        const { clase, pideGuardar } = BOTON_DE_ACCION[accion.tipo]
        const sinGuardar = pideGuardar && conCambios
        const sinResponder = inerte || sinGuardar
        return (
          <button
            key={accion.tipo}
            type="button"
            className={`btn btn-sm ${clase} text-nowrap`}
            aria-disabled={sinResponder ? true : undefined}
            title={sinGuardar ? 'Guardá los cambios primero' : undefined}
            onClick={() => {
              if (!sinResponder) activar(accion.tipo)
            }}
          >
            {accion.tooltip}
          </button>
        )
      })}
      <Link ref={volverRef} className="btn btn-sm btn-outline-secondary text-nowrap" to="/ordenes-compra" aria-disabled={inerte ? true : undefined}>
        Volver a órdenes de compra
      </Link>
    </nav>
  )

  const proveedorDeLaOrden = proveedores?.find((p) => p.id === detalle?.idProveedor)?.etiqueta ?? `Proveedor #${detalle?.idProveedor}`
  const puntoVentaDeLaOrden = puntosVenta?.find((pv) => pv.id === detalle?.idPuntoVenta)?.nombre ?? `Punto de venta #${detalle?.idPuntoVenta}`
  const conRecibido = detalle !== null && conRecepcion(detalle.estadoOc)

  return (
    <div className="container-fluid py-4 compra-pantalla">
      <Box titulo={titulo} variante="inverse" herramientas={herramientas}>
        {error && (
          <div className="alert alert-danger py-1 px-2 small" role="alert">
            {error}
          </div>
        )}
        {/* La región en vivo está siempre montada: un texto que aparece junto con su región no se anuncia. */}
        <div role="status" className={propagacion ? 'alert alert-warning py-1 px-2 small' : undefined}>
          {propagacion && textoDePropagacion(propagacion)}
        </div>
        {errorDeAccion && (
          <div className="alert alert-danger py-1 px-2 small" role="alert">
            {errorDeAccion}
          </div>
        )}
        {editable && (errorReferencia || errorProveedores) && (
          <div className="alert alert-warning py-1 px-2 small" role="alert">
            {[errorReferencia, errorProveedores].filter(Boolean).join(' ')}
          </div>
        )}
        {errorDetalle && detalle && <div className="alert alert-warning py-1 px-2 small">{errorDetalle}</div>}
        {esNuevo && precarga !== null && precarga.lineasDescartadas > 0 && (
          <div className="alert alert-warning py-1 px-2 small" role="alert">
            {precarga.lineasDescartadas === 1 ? 'No se cargó 1 línea inválida' : `No se cargaron ${precarga.lineasDescartadas} líneas inválidas`}
          </div>
        )}
        {esNuevo && precarga?.origen && <div className="small text-muted mb-2">Faltantes de la orden {precarga.origen.numero ?? `#${precarga.origen.idOrden}`}</div>}

        {esNuevo && !puedeEscribir && <p className="text-muted">Solo un administrador puede crear órdenes de compra.</p>}

        {editable ? (
          <>
            <div className="row g-2 mb-3">
              <div className="col-md-6 col-xl-4">
                <label className="form-label" htmlFor="oc-proveedor">
                  Proveedor
                </label>
                <select
                  id="oc-proveedor"
                  className="form-select"
                  value={encabezado.idProveedor}
                  disabled={ocupado || esDeLote || !referenciaOk || proveedores === null}
                  onChange={(e) => cambiarProveedor(e.target.value)}
                >
                  <option value="">{idEmpresaDeProveedores === null && puntosVenta !== null ? 'Elegí un punto de venta' : 'Elegir…'}</option>
                  {proveedoresOfrecidos(proveedores ?? [], encabezado.idProveedor).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.etiqueta}
                    </option>
                  ))}
                  {!esNuevo &&
                    encabezado.idProveedor !== '' &&
                    proveedores !== null &&
                    !proveedores.some((p) => p.id === encabezado.idProveedor) && (
                      <option value={encabezado.idProveedor}>{`Proveedor #${encabezado.idProveedor}`}</option>
                    )}
                </select>
                {proveedorPrecargadoQuitado && encabezado.idProveedor === '' && (
                  <div className="form-text text-warning">El proveedor no pertenece a la empresa del punto de venta</div>
                )}
              </div>
              <div className="col-md-6 col-xl-3">
                <label className="form-label" htmlFor="oc-punto-venta">
                  Punto de venta
                </label>
                <select
                  id="oc-punto-venta"
                  className="form-select"
                  value={encabezado.idPuntoVenta}
                  // El número de la orden es de la serie de su punto de venta: no se cambia.
                  disabled={!esNuevo || ocupado || !referenciaOk}
                  onChange={(e) => {
                    const valor = e.target.value
                    setConCambios(true)
                    setEncabezado((prev) => ({ ...prev, idPuntoVenta: valor === '' ? '' : Number(valor) }))
                  }}
                >
                  <option value="">Elegir…</option>
                  {(puntosVenta ?? []).map((pv) => (
                    <option key={pv.id} value={pv.id}>
                      {pv.nombre}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-md-4 col-xl-2">
                <label className="form-label" htmlFor="oc-fecha-esperada">
                  Fecha esperada
                </label>
                <CampoFecha
                  id="oc-fecha-esperada"
                  className="form-control"
                  value={encabezado.fechaEsperada}
                  min={fechaOriginal !== '' && fechaOriginal < hoy ? fechaOriginal : hoy}
                  disabled={ocupado}
                  onChange={(valor) => {
                    setConCambios(true)
                    setEncabezado((prev) => ({ ...prev, fechaEsperada: valor }))
                  }}
                />
              </div>
              <div className="col-md-8 col-xl-3">
                <label className="form-label" htmlFor="oc-observaciones">
                  Observaciones
                </label>
                <input
                  id="oc-observaciones"
                  type="text"
                  className="form-control"
                  value={encabezado.observaciones}
                  disabled={ocupado}
                  onChange={(e) => {
                    setConCambios(true)
                    setEncabezado((prev) => ({ ...prev, observaciones: e.target.value }))
                  }}
                />
              </div>
            </div>

            <GrillaDeItemsDeCompra
              variante="orden"
              lineas={lineas}
              alicuotas={alicuotas ?? []}
              disabled={ocupado || !referenciaOk}
              discriminaIva={MODO_DE_PRECIOS_DE_ORDEN.discriminaIva}
              preciosFinales={MODO_DE_PRECIOS_DE_ORDEN.preciosIncluyenIva}
              porcentajePorAlicuota={porcentajePorAlicuota}
              idProveedor={encabezado.idProveedor === '' ? null : encabezado.idProveedor}
              puedeCrearArticulos={puedeEscribir}
              marcarFaltantes={intentoFallido}
              cambiosDeProveedor={cambiosDeProveedor}
              onConsultando={setConsultando}
              onCreandoArticulo={setCreandoArticulo}
              onCambio={cambiarLinea}
              onQuitar={quitarLinea}
            />

            <ImpuestosYTotales>
              <BloqueDeImpuestos>
                <DesgloseDeIvaDeCompra filas={totales.alicuotas} nombrePorAlicuota={nombrePorAlicuota} />
              </BloqueDeImpuestos>

              <BloqueDeTotales
                subtotal={totales.subtotal}
                descuento={totales.descuentoTotal}
                iva={totales.ivaTotal}
                total={totales.total}
                conIva={MODO_DE_PRECIOS_DE_ORDEN.preciosIncluyenIva}
                etiquetaDeTotal="Total estimado"
              />
            </ImpuestosYTotales>

            <div className="compra-pie">
              <button type="button" className="btn btn-outline-secondary" disabled={ocupado} onClick={() => navigate('/ordenes-compra')}>
                Cancelar
              </button>
              <button type="button" className="btn btn-primary" disabled={!puedeGuardar} onClick={pedirGuardado}>
                {guardando ? (esNuevo ? 'Creando…' : 'Guardando…') : esNuevo ? 'Crear orden' : 'Guardar'}
              </button>
            </div>
          </>
        ) : (
          detalle && (
            <>
              <div className="row g-3 mb-3">
                <ValorDeCabecera etiqueta="Proveedor">{proveedorDeLaOrden}</ValorDeCabecera>
                <ValorDeCabecera etiqueta="Punto de venta">{puntoVentaDeLaOrden}</ValorDeCabecera>
                <ValorDeCabecera etiqueta="Fecha esperada">{fechaDeCalendarioATexto(detalle.fechaEsperada)}</ValorDeCabecera>
                <ValorDeCabecera etiqueta="Observaciones">{detalle.observaciones?.trim() ? detalle.observaciones : '—'}</ValorDeCabecera>
              </div>

              <TablaDeLineasDeOrden filas={filasDeLaOrden} conRecepcion={conRecibido} veCostos={veCostos} />

              {veCostos && (
                <>
                  <div className="mb-3">
                    <BloqueDeImpuestos>
                      {detalle.totales.iva !== null && (
                        <>
                          <div className="small text-muted">IVA</div>
                          <div className={claseDeImporteConSigno(detalle.totales.iva)}>{formatearImporte(detalle.totales.iva, { simbolo: true })}</div>
                        </>
                      )}
                    </BloqueDeImpuestos>
                  </div>
                  <BloqueDeTotalesDeOrden totales={detalle.totales} conRecepcion={conRecibido} />
                </>
              )}
            </>
          )
        )}
      </Box>
      {eligiendoAlcance && <DialogoDeAlcanceDeEdicion numero={numeroDeLaOrden} onElegir={elegirAlcance} onCancelar={() => setEligiendoAlcance(false)} />}
      {vinculando && detalle && (
        <ModalDeVincularCompras
          idOrden={detalle.id}
          numero={numeroDeLaOrden}
          totalDeLaOrden={detalle.totales.totalEstimado}
          onCerrar={() => setVinculando(false)}
          onVinculada={alVincularCompras}
          onOrdenVieja={releerTrasVincular}
        />
      )}
      {anulacion && (
        <ModalDeAnulacionDeOrden
          numero={numeroDeLaOrden}
          proveedor={proveedorDeLaOrden}
          anulando={anulando}
          error={errorAnular}
          rechazada={anulacionRechazada}
          focoDeReserva={volverRef}
          onConfirmar={() => void anular()}
          onCancelar={cerrarAnulacion}
        />
      )}
      {verCompras && detalle && (
        <ModalDeComprasDeLaOrden
          idOrden={detalle.id}
          numero={numeroDeLaOrden}
          veCostos={veCostos}
          puedeEscribir={puedeEscribir}
          motivoDeBloqueo={conCambios ? 'Guardá los cambios primero' : null}
          onCambio={releerTrasVincular}
          onCerrar={() => setVerCompras(false)}
        />
      )}
    </div>
  )
}

/**
 * Orden de compra: alta (`/ordenes-compra/nueva`), edición de una pendiente y vista de solo lectura del resto. El alta toma lo que
 * trae `location.state` — el proveedor y la fecha del calendario de Proveedores, la precarga de Reposición o la de "Volver a pedir
 * faltantes" — y el editor es la misma grilla de líneas de las compras, con el costo estimado final (con IVA). Escribir es del Admin
 * (`GestionDeCatalogo` en el servidor): el resto de los roles ve la orden.
 */
export function OrdenDeCompra() {
  const { id } = useParams<{ id: string }>()
  const location = useLocation()
  const esNuevo = id === undefined || id === 'nueva'
  const idNumerico = esNuevo ? null : Number(id)
  const idValido = esNuevo || Number.isFinite(idNumerico)

  const precarga = useMemo(() => (esNuevo ? precargaDeOrdenDesdeEstado(location.state) : null), [esNuevo, location.state])

  if (!idValido) {
    return (
      <div className="container-fluid py-4">
        <Box titulo="Orden de compra" variante="warning">
          <p className="text-muted">No se especificó una orden de compra válida.</p>
          <Link className="btn btn-outline-secondary" to="/ordenes-compra">
            Volver a órdenes de compra
          </Link>
        </Box>
      </div>
    )
  }

  // Cada navegación a "nueva" (con otra precarga) arranca de cero: la clave de la ubicación la distingue de la anterior.
  return <PantallaOrdenDeCompra key={idNumerico ?? `nueva-${location.key}`} idOrden={idNumerico} precarga={precarga} />
}
