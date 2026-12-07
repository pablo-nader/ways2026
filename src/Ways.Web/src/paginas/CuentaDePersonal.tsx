import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ErrorApi } from '../api/cliente'
import { clienteDeCatalogo } from '../api/catalogos'
import { clienteDeClientes } from '../api/clientes'
import { fechaDeHoyParaPago } from '../api/compras'
import {
  ampliarRangoParaFecha,
  clienteDeCuentaDePersonal,
  conElRangoEfectivo,
  esColumnaOrdenableDeCuentaDePersonal,
  filtrosDeCuentaDePersonalIniciales,
  type FiltrosDeCuentaDePersonal,
  type OrdenDeCuentaDePersonal,
} from '../api/cuentaDePersonal'
import { clienteDeOrganizacion } from '../api/organizacion'
import { puedeGestionarCatalogos } from '../api/tipos'
import type { LineaDePagoEditable } from '../api/lineasDePago'
import type {
  EmpresaListado,
  MedioPagoAlta,
  MedioPagoListado,
  MovimientoDePersonal,
  OrigenFondosPago,
  PaginaDeCuentaDePersonal,
  PersonalListado,
} from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { Box } from '../componentes/Box'
import { CampoFecha } from '../componentes/CampoFecha'
import { Cargando } from '../componentes/Cargando'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { EncabezadoOrdenable } from '../componentes/grilla'
import { siguienteOrden } from '../componentes/grilla/ordenamiento'
import { formatearImporte, formatearImporteConSigno } from '../formato/importes'
import { isoATexto } from '../formato/fechas'
import { usePuntoVenta } from '../puntoVenta/usePuntoVenta'
import { toast } from '../toasts/toasts'
import { ModalDeAjuste, ModalDeCorreccionDeMedios, ModalDeHoras, ModalDePago } from './CuentaDePersonalModales'
import { desactualizaLaDeuda, errorDeEscritura, esRechazoCierto, type Escritura } from './cuentaDePersonalErrores'
import {
  aSolicitudDeAjuste,
  aSolicitudDeCorreccionDeMedios,
  aSolicitudDeHoras,
  aSolicitudDePago,
  avisoDeResultadoIncierto,
  descripcionDeAjuste,
  descripcionDeCorreccion,
  descripcionDeHoras,
  descripcionDePago,
  deudaDeCliente,
  etiquetaDeTipo,
  lineasEditablesDelPago,
  mediosEditables,
  mediosOfrecidos,
  pagoCorregible,
  pagosDelMovimiento,
  textoDeLineaDeDesglose,
  textoDeSaldo,
  totalRequeridoDelPago,
  validarAjuste,
  validarCorreccionDeMedios,
  validarHoras,
  validarPago,
  type ContextoDePago,
  type ErrorDeCuenta,
  type FormularioDeAjuste,
  type FormularioDeHoras,
  type FormularioDePago,
} from './cuentaDePersonalFormularios'
import { pluralizar } from '../formato/pluralizar'
import { avisoDelEnvio } from './pagos/avisosDelAlta'
import { enviarConClave } from './pagos/claveDeAlta'

const clienteMediosPago = clienteDeCatalogo<MedioPagoListado, MedioPagoAlta>('medios-pago')

const AVISO_REFRESCO_FALLIDO = 'No se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_SIN_MEDIOS = 'No se pudieron cargar todos los datos del pago: no se pueden agregar líneas de dinero.'
const AVISO_SIN_EMPRESAS =
  'No se pudieron cargar las empresas: no se puede pagar desde la caja general. El pago desde la caja del turno y el descuento siguen disponibles.'

function moneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

const notaDeRangoAmpliado = (fecha: string) => `Se amplió el rango del estado de cuenta para incluir el ${isoATexto(fecha)}.`

type ModalAbierta = 'horas' | 'ajuste' | 'pago' | 'corregirMedios' | 'anularPago' | null

/** Una escritura en curso: lo que la identifica ante el usuario y lo que la pantalla necesita saber de ella. */
type Operacion = {
  escritura: Escritura
  /** Día del movimiento: el rango del estado de cuenta tiene que incluirlo para que la fila se vea. Una anulación
   * lo reemplaza por el día del ajuste que devolvió el servidor. */
  fecha: string
  /** Cómo se nombra si no se puede confirmar si quedó registrada. */
  descripcion: string
  mensajeOk: string
  /** Origen de fondos enviado, o `null` si la escritura no lleva dinero. */
  origenDelPago: OrigenFondosPago | null
  /** Lo completa el pago cuando el servidor respondió sin crearlo: reemplaza al toast de éxito. */
  avisoSinPago?: string
}

function SinEmpleado() {
  return (
    <div className="container-fluid py-4">
      <Box titulo="Cuenta del personal" variante="warning">
        <p className="text-muted">No se encontró al empleado. Puede haberse dado de baja.</p>
        <Link className="btn btn-outline-secondary" to="/personal">
          Volver al personal
        </Link>
      </Box>
    </div>
  )
}

/**
 * Cuenta de un empleado: saldo, estado de cuenta paginado y las tres escrituras del libro (cargar horas,
 * ajuste y pago). La remonta `key={id}`: ningún estado sobrevive a un cambio de empleado.
 *
 * `react-async-state`: cada lectura tiene su propia generación (empleado, estado de cuenta, deuda del
 * cliente) y una respuesta tardía de una anterior se descarta. Las tres escrituras pasan por `escribir`, cuya
 * guarda de reentrancia es `ocupadoRef` (un doble clic en el mismo tick emite una sola request). `bloqueado`
 * deja inerte la pantalla entera —botones, filtros, paginación y el enlace de vuelta— desde el clic hasta que
 * el refresco posterior aterrizó, y la modal no se puede cerrar mientras tanto; por eso la respuesta propia de
 * la escritura no lleva generación: nada puede reemplazar ni reabrir lo que escribe y no navega. Un refresco
 * fallido nunca convierte en error una escritura ya confirmada.
 *
 * Solo el pago lleva clave de idempotencia (`enviarConClave`); en las demás escrituras reintentar a ciegas una
 * que quizá se hizo puede registrarla dos veces. En todas, un resultado incierto (red cortada, cualquier 5xx)
 * cierra la modal y descarta el formulario, relee la cuenta, el saldo y la deuda, y agrega una entrada a `avisos`
 * que manda a revisar los movimientos antes de volver a cargarla. Ninguna otra escritura, refresco, paginado ni
 * filtro la borra: solo la quita su "Ya lo revisé", inerte mientras hay una escritura en vuelo. Solo un rechazo
 * cierto (4xx) deja la modal abierta con el error en su campo.
 *
 * Un pago que el servidor respondió sin crear (`repetido` o clave ya usada) también cierra la modal y deja su
 * aviso en `avisos`, con `sinPago`: además del "Ya lo revisé", lo quita un pago posterior que sí se crea.
 */
function PantallaDeCuentaDePersonal({ idPersonal }: { idPersonal: number }) {
  const { usuario } = useAuth()
  const esAdmin = usuario !== null && puedeGestionarCatalogos(usuario.rolId)
  const { puntoVenta } = usePuntoVenta()

  /** El día de hoy que ve la modal abierta: se toma al abrirla, no al montar la pantalla. */
  const [hoy, setHoy] = useState('')
  const [empleado, setEmpleado] = useState<PersonalListado | null>(null)
  const [errorEmpleado, setErrorEmpleado] = useState('')
  const [noEncontrado, setNoEncontrado] = useState(false)

  const [filtros, setFiltros] = useState<FiltrosDeCuentaDePersonal>(() => filtrosDeCuentaDePersonalIniciales())
  const filtrosAlMontar = useRef(filtros)
  const [cuenta, setCuenta] = useState<PaginaDeCuentaDePersonal | null>(null)
  // El orden con el que llegaron las filas que se ven: los encabezados declaran este, no el pedido, así una lectura que
  // falla nunca deja un encabezado que afirme un orden que las filas no tienen. null = el orden del libro.
  const [ordenDeLaCuenta, setOrdenDeLaCuenta] = useState<OrdenDeCuentaDePersonal>(null)
  const ordenDeLaCuentaRef = useRef<OrdenDeCuentaDePersonal>(null)
  const [cargandoCuenta, setCargandoCuenta] = useState(true)
  const [errorCuenta, setErrorCuenta] = useState('')

  const [saldoDelCliente, setSaldoDelCliente] = useState<number | null>(null)
  const [errorDeuda, setErrorDeuda] = useState(false)

  const [medios, setMedios] = useState<MedioPagoListado[] | null>(null)
  const [empresas, setEmpresas] = useState<EmpresaListado[] | null>(null)
  const [mediosFallaron, setMediosFallaron] = useState(false)
  const [empresasFallaron, setEmpresasFallaron] = useState(false)

  const [modal, setModal] = useState<ModalAbierta>(null)
  const [errorDeModal, setErrorDeModal] = useState<ErrorDeCuenta | null>(null)
  /** Pago sobre el que está abierta una corrección, y el botón que la abrió (para devolverle el foco al cerrar). */
  const [pagoEnCorreccion, setPagoEnCorreccion] = useState<MovimientoDePersonal | null>(null)
  /** Pago (gasto) cuyos medios se editan: un movimiento puede tener varios. */
  const [idGastoEnCorreccion, setIdGastoEnCorreccion] = useState<number | null>(null)
  const [disparadorDeCorreccion, setDisparadorDeCorreccion] = useState<HTMLElement | null>(null)
  /** Persistente: tras una escritura confirmada la vista pudo quedar vieja y un toast se iría antes de que se lea. */
  const [avisoDeRefrescoFallido, setAvisoDeRefrescoFallido] = useState(false)
  /** Una entrada por escritura de resultado incierto, y las de pagos no creados (`sinPago`). */
  const [avisos, setAvisos] = useState<{ id: number; texto: string; sinPago?: boolean }[]>([])
  const ultimoAviso = useRef(0)
  const [escribiendo, setEscribiendo] = useState(false)
  const contenedorRef = useRef<HTMLDivElement>(null)

  /** Contrato: una lectura nueva del estado de cuenta (filtro, página o refresco) invalida a la anterior. */
  const generacionDeLaCuenta = useRef(0)
  /** Contrato: el refresco de la deuda posterior a una escritura invalida a la lectura inicial en vuelo. */
  const generacionDeLaDeuda = useRef(0)
  /** Espejo síncrono de "hay una escritura en vuelo": la ÚNICA guarda de reentrancia válida. */
  const ocupadoRef = useRef(false)

  // El empleado se lee una vez por montaje (la ruta remonta por id) y solo se relee con "Reintentar", que
  // aparece cuando la lectura anterior ya terminó: ninguna lectura puede reemplazar a otra en vuelo.
  const cargarEmpleado = useCallback(async () => {
    setErrorEmpleado('')
    try {
      setEmpleado(await clienteDeCuentaDePersonal.obtenerPersonal(idPersonal))
    } catch (e) {
      if (e instanceof ErrorApi && e.estado === 404) setNoEncontrado(true)
      else setErrorEmpleado(e instanceof ErrorApi ? e.message : 'No se pudo cargar al empleado.')
    }
  }, [idPersonal])

  const cargarCuenta = useCallback(
    async (pedidos: FiltrosDeCuentaDePersonal, propagar = false) => {
      const token = ++generacionDeLaCuenta.current
      setCargandoCuenta(true)
      try {
        const resultado = await clienteDeCuentaDePersonal.obtener(idPersonal, pedidos)
        if (generacionDeLaCuenta.current !== token) return
        setCuenta(resultado)
        ordenDeLaCuentaRef.current = pedidos.orden ?? null
        setOrdenDeLaCuenta(ordenDeLaCuentaRef.current)
        setFiltros((previos) => conElRangoEfectivo(previos, resultado))
        setErrorCuenta('')
      } catch (e) {
        if (generacionDeLaCuenta.current !== token) return
        if (e instanceof ErrorApi && e.estado === 404) setNoEncontrado(true)
        // Un orden que no llegó no queda pedido: el próximo clic en un encabezado parte del orden que se ve.
        setFiltros((previos) => ({ ...previos, orden: ordenDeLaCuentaRef.current }))
        if (propagar) throw e
        setErrorCuenta(e instanceof ErrorApi ? e.message : 'No se pudo cargar el estado de cuenta.')
      } finally {
        if (generacionDeLaCuenta.current === token) setCargandoCuenta(false)
      }
    },
    [idPersonal],
  )

  const cargarDeuda = useCallback(async (idCliente: number, propagar = false) => {
    const token = ++generacionDeLaDeuda.current
    try {
      const cliente = await clienteDeClientes.obtener(idCliente)
      if (generacionDeLaDeuda.current !== token) return
      setSaldoDelCliente(cliente.saldo)
      setErrorDeuda(false)
    } catch (e) {
      if (generacionDeLaDeuda.current !== token) return
      if (propagar) throw e
      setErrorDeuda(true)
    }
  }, [])

  useEffect(() => {
    void cargarEmpleado()
    void cargarCuenta(filtrosAlMontar.current)
  }, [cargarEmpleado, cargarCuenta])

  // `nombreCliente` llega en `null` cuando el cliente vinculado se dio de baja: el servidor lo trata como sin vincular.
  const idCliente = empleado !== null && empleado.nombreCliente !== null ? empleado.idCliente : null
  const hayClienteVigente = idCliente !== null

  useEffect(() => {
    if (idCliente === null) return
    void cargarDeuda(idCliente)
  }, [idCliente, cargarDeuda])

  // Catálogos del pago. La empresa solo la elige el Admin (pagar de la tesorería); el Supervisor ni la pide.
  // Cada catálogo que falla tiene su propia bandera: sin medios no hay líneas de dinero; sin empresas no se
  // ofrece la tesorería, pero la caja del turno y el descuento siguen funcionando.
  useEffect(() => {
    let vigente = true

    clienteMediosPago
      .listar(false)
      .then((lista) => {
        if (vigente) setMedios(mediosOfrecidos(lista))
      })
      .catch(() => {
        if (!vigente) return
        setMedios([])
        setMediosFallaron(true)
      })

    if (esAdmin) {
      clienteDeOrganizacion
        .listarEmpresas()
        .then((lista) => {
          if (vigente) setEmpresas(lista)
        })
        .catch(() => {
          if (!vigente) return
          setEmpresas([])
          setEmpresasFallaron(true)
        })
    }

    return () => {
      vigente = false
    }
  }, [esAdmin])

  function cambiarFiltros(cambios: Partial<FiltrosDeCuentaDePersonal>, volverALaPrimera = true) {
    const siguientes = { ...filtros, ...cambios, ...(volverALaPrimera && { pagina: 1 }) }
    setFiltros(siguientes)
    void cargarCuenta(siguientes)
  }

  // Ascendente → descendente → orden del libro, a partir del último orden pedido. Cambiar el orden vuelve a la primera
  // página y conserva el rango. Con una escritura en vuelo la pantalla está inerte: el encabezado no hace nada.
  function alternarOrden(columna: string) {
    if (ocupadoRef.current || !esColumnaOrdenableDeCuentaDePersonal(columna)) return
    const siguiente = siguienteOrden(filtros.orden ?? null, columna)
    cambiarFiltros({ orden: siguiente === null ? null : { columna, direccion: siguiente.direccion } })
  }

  /** Relee el estado de cuenta desde la primera página, con el rango ensanchado hasta el día de lo escrito, y la
   * deuda del cliente. Va fuera del try/catch de la escritura y nunca lanza: `fallo` dice si alguna lectura falló. */
  async function releerTrasEscribir(fecha: string) {
    const { filtros: primera, ampliado } = ampliarRangoParaFecha({ ...filtros, pagina: 1 }, fecha)

    const lecturas = await Promise.allSettled([
      cargarCuenta(primera, true),
      idCliente === null ? Promise.resolve() : cargarDeuda(idCliente, true),
    ])
    // Los filtros solo cambian si la tabla realmente se releyó: `cargarCuenta` ya volcó en ellos el rango efectivo.
    const cuentaOk = lecturas[0].status === 'fulfilled'
    if (cuentaOk) setFiltros((previos) => ({ ...previos, pagina: 1 }))

    return { ampliado: ampliado && cuentaOk, fallo: lecturas.some((l) => l.status === 'rejected') }
  }

  /** El rechazo dejó vieja la deuda o el cliente vinculado: se releen, así el tope del formulario se corrige. */
  async function releerEmpleadoYDeuda() {
    await Promise.all([cargarEmpleado(), idCliente === null ? Promise.resolve() : cargarDeuda(idCliente)])
  }

  /** El POST no se pudo dar por hecho ni por no hecho: la modal se cierra con su formulario, la cuenta se relee
   * y queda el aviso persistente. Reabrir arranca de cero, así repetir la operación exige volver a cargarla. */
  async function resolverResultadoIncierto(operacion: Operacion) {
    const id = ++ultimoAviso.current
    setModal(null)
    setAvisos((previos) => [...previos, { id, texto: avisoDeResultadoIncierto(operacion.descripcion, true) }])

    const { ampliado, fallo } = await releerTrasEscribir(operacion.fecha)
    const nota = ampliado ? ` ${notaDeRangoAmpliado(operacion.fecha)}` : ''
    const texto = `${avisoDeResultadoIncierto(operacion.descripcion, !fallo)}${nota}`
    setAvisos((previos) => previos.map((a) => (a.id === id ? { id, texto } : a)))
  }

  async function escribir(operacion: Operacion, accion: () => Promise<unknown>) {
    if (ocupadoRef.current) return

    ocupadoRef.current = true
    setEscribiendo(true)
    setErrorDeModal(null)
    try {
      try {
        await accion()
      } catch (e) {
        if (esRechazoCierto(e)) {
          setErrorDeModal(errorDeEscritura(e, operacion.escritura, operacion.origenDelPago))
          if (desactualizaLaDeuda(e)) await releerEmpleadoYDeuda()
        } else {
          await resolverResultadoIncierto(operacion)
        }

        return
      }

      setModal(null)
      const { avisoSinPago } = operacion
      if (avisoSinPago) {
        const id = ++ultimoAviso.current
        setAvisos((previos) => [...previos.filter((a) => a.texto !== avisoSinPago), { id, texto: avisoSinPago, sinPago: true }])
      } else {
        toast.exito(operacion.mensajeOk)
        if (operacion.escritura === 'pago') setAvisos((previos) => previos.filter((a) => !a.sinPago))
      }
      const { ampliado, fallo } = await releerTrasEscribir(operacion.fecha)
      if (ampliado) toast.exito(notaDeRangoAmpliado(operacion.fecha))
      setAvisoDeRefrescoFallido(fallo)
    } finally {
      ocupadoRef.current = false
      setEscribiendo(false)
    }
  }

  function enviarHoras(f: FormularioDeHoras) {
    const rechazo = validarHoras(f)
    if (rechazo) return setErrorDeModal(rechazo)

    const operacion: Operacion = {
      escritura: 'horas',
      fecha: f.fecha,
      descripcion: descripcionDeHoras(f),
      mensajeOk: 'Horas cargadas.',
      origenDelPago: null,
    }
    void escribir(operacion, () => clienteDeCuentaDePersonal.cargarHoras(idPersonal, aSolicitudDeHoras(f)))
  }

  function enviarAjuste(f: FormularioDeAjuste) {
    const rechazo = validarAjuste(f)
    if (rechazo) return setErrorDeModal(rechazo)

    const operacion: Operacion = {
      escritura: 'ajuste',
      fecha: f.fecha,
      descripcion: descripcionDeAjuste(f),
      mensajeOk: 'Ajuste registrado.',
      origenDelPago: null,
    }
    void escribir(operacion, () => clienteDeCuentaDePersonal.registrarAjuste(idPersonal, aSolicitudDeAjuste(f)))
  }

  function enviarPago(f: FormularioDePago, ctx: ContextoDePago) {
    const rechazo = validarPago(f, ctx)
    if (rechazo) return setErrorDeModal(rechazo)

    const operacion: Operacion = {
      escritura: 'pago',
      fecha: f.fecha,
      descripcion: descripcionDePago(f),
      mensajeOk: 'Pago registrado.',
      origenDelPago: f.lineas.length > 0 && f.origen !== '' ? f.origen : null,
    }
    const destino = {
      idTenant: usuario?.idTenant ?? null,
      idUsuario: usuario?.id ?? null,
      rutaDePersonal: 'personal',
      idPersonal,
    } as const
    void escribir(operacion, async () => {
      const resultado = await enviarConClave(destino, (claveDeIdempotencia) =>
        clienteDeCuentaDePersonal.pagar(idPersonal, { ...aSolicitudDePago(f, ctx), claveDeIdempotencia }),
      )
      operacion.avisoSinPago = avisoDelEnvio(resultado, true)
    })
  }

  function enviarCorreccionDeMedios(lineas: LineaDePagoEditable[]) {
    if (pagoEnCorreccion === null) return
    const idPago = idGastoEnCorreccion
    if (idPago === null) return

    const rechazo = validarCorreccionDeMedios(totalRequeridoDelPago(pagoEnCorreccion, idPago), lineas)
    if (rechazo) return setErrorDeModal(rechazo)

    const operacion: Operacion = {
      escritura: 'corregirMedios',
      fecha: pagoEnCorreccion.fecha,
      descripcion: descripcionDeCorreccion(pagoEnCorreccion, 'medios'),
      mensajeOk: 'Medios del pago actualizados.',
      origenDelPago: null,
    }
    void escribir(operacion, () => clienteDeCuentaDePersonal.corregirMedios(idPago, aSolicitudDeCorreccionDeMedios(lineas)))
  }

  function confirmarAnulacion() {
    if (pagoEnCorreccion === null) return

    const pago = pagoEnCorreccion
    const operacion: Operacion = {
      escritura: 'anularPago',
      fecha: pago.fecha,
      descripcion: descripcionDeCorreccion(pago, 'anulacion'),
      mensajeOk: 'Pago anulado.',
      origenDelPago: null,
    }
    void escribir(operacion, async () => {
      const reversion = await clienteDeCuentaDePersonal.anularPago(idPersonal, pago.idMovimiento)
      if (typeof reversion?.fecha === 'string') operacion.fecha = reversion.fecha
    })
  }

  function abrirCorreccion(cual: 'corregirMedios' | 'anularPago', pago: MovimientoDePersonal, disparador: HTMLElement, idGasto: number | null = null) {
    setAvisoDeRefrescoFallido(false)
    setErrorDeModal(null)
    setPagoEnCorreccion(pago)
    setIdGastoEnCorreccion(idGasto)
    setDisparadorDeCorreccion(disparador)
    setModal(cual)
  }

  function abrir(cual: 'horas' | 'ajuste' | 'pago') {
    setAvisoDeRefrescoFallido(false)
    setErrorDeModal(null)
    setHoy(fechaDeHoyParaPago())
    setModal(cual)
  }

  function cerrarModal() {
    setModal(null)
    setErrorDeModal(null)
    setPagoEnCorreccion(null)
  }

  if (noEncontrado) return <SinEmpleado />

  /** La pantalla entera queda inerte mientras una escritura está en vuelo, hasta que el refresco aterrizó. */
  const bloqueado = escribiendo
  const catalogosListos = medios !== null && (!esAdmin || empresas !== null)
  const puedeEscribir = empleado !== null && cuenta !== null && !bloqueado
  const mediosListos = medios !== null && !mediosFallaron
  const totalDePaginas = cuenta ? Math.max(1, Math.ceil(cuenta.total / cuenta.tamanio)) : 1
  const deudaDelCliente = saldoDelCliente === null || errorDeuda ? null : deudaDeCliente(saldoDelCliente)
  const leyendoDeuda = hayClienteVigente && !errorDeuda && saldoDelCliente === null
  const errorDeCatalogos = mediosFallaron ? AVISO_SIN_MEDIOS : empresasFallaron ? AVISO_SIN_EMPRESAS : ''

  const volver = (
    <Link
      className={`btn btn-sm btn-outline-secondary${bloqueado ? ' disabled' : ''}`}
      to="/personal"
      aria-disabled={bloqueado}
      tabIndex={bloqueado ? -1 : undefined}
      onClick={(evento) => {
        if (bloqueado) evento.preventDefault()
      }}
    >
      Volver al personal
    </Link>
  )

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4">
      <Box titulo={`Cuenta de ${cuenta?.encabezado.nombre ?? empleado?.nombre ?? 'personal'}`} variante="inverse" herramientas={volver}>
        {avisos.map((a) => (
          <div key={a.id} role="alert" className="alert alert-warning border border-warning d-flex justify-content-between align-items-center gap-3">
            <span className="fw-semibold">{a.texto}</span>
            <button type="button" className="btn btn-sm btn-outline-secondary flex-shrink-0" disabled={bloqueado} onClick={() => setAvisos((previos) => previos.filter((x) => x.id !== a.id))}>
              Ya lo revisé
            </button>
          </div>
        ))}
        {avisoDeRefrescoFallido && (
          <div role="alert" className="alert alert-warning">
            {AVISO_REFRESCO_FALLIDO}
          </div>
        )}
        {errorEmpleado && (
          <div className="alert alert-danger d-flex justify-content-between align-items-center">
            {errorEmpleado}
            <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => void cargarEmpleado()}>
              Reintentar
            </button>
          </div>
        )}
        {errorCuenta && (
          <div className="alert alert-danger d-flex justify-content-between align-items-center">
            {errorCuenta}
            <button type="button" className="btn btn-sm btn-outline-danger" disabled={bloqueado} onClick={() => void cargarCuenta(filtros)}>
              Reintentar
            </button>
          </div>
        )}

        <div className="row g-3 mb-3 align-items-start">
          <div className="col-md-3">
            <div className="small text-muted">Saldo</div>
            <div className="fs-5">{cuenta ? textoDeSaldo(cuenta.encabezado.saldo) : '—'}</div>
            <div className="small text-muted">Saldo positivo: la empresa le debe al empleado. Saldo negativo: adelanto ya pagado al empleado.</div>
          </div>
          <div className="col-md-3">
            <div className="small text-muted">Valor hora vigente</div>
            <div className="fs-5">{empleado ? moneda(empleado.valorHora) : '—'}</div>
          </div>
          <div className="col-md-3">
            <div className="small text-muted">Cliente vinculado</div>
            {empleado && !hayClienteVigente && <div className="text-muted fst-italic">sin vincular</div>}
            {empleado && hayClienteVigente && (
              <>
                <div>{empleado.nombreCliente}</div>
                <div className="small">
                  {errorDeuda && <span className="text-danger">No se pudo leer su deuda.</span>}
                  {!errorDeuda && saldoDelCliente === null && <span className="text-muted">Leyendo su deuda…</span>}
                  {!errorDeuda && saldoDelCliente !== null && (saldoDelCliente < 0 ? `Saldo a favor: ${moneda(-saldoDelCliente)}` : `Deuda: ${moneda(saldoDelCliente)}`)}
                </div>
              </>
            )}
          </div>
          <div className="col-md-3 d-flex flex-wrap gap-2 justify-content-md-end">
            <button type="button" className="btn btn-outline-secondary" disabled={!puedeEscribir} onClick={() => abrir('horas')}>
              Cargar horas
            </button>
            <button type="button" className="btn btn-outline-secondary" disabled={!puedeEscribir} onClick={() => abrir('ajuste')}>
              Ajuste manual
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!puedeEscribir || !catalogosListos}
              title={catalogosListos ? undefined : 'Cargando los datos del pago…'}
              onClick={() => abrir('pago')}
            >
              Registrar pago
            </button>
          </div>
        </div>

        <div className="row g-2 align-items-end mb-3">
          <div className="col-md-3">
            <label className="form-label" htmlFor="cuenta-personal-desde">
              Desde
            </label>
            <CampoFecha id="cuenta-personal-desde" className="form-control" value={filtros.desde} disabled={filtros.historico || bloqueado} onChange={(desde) => cambiarFiltros({ desde })} />
          </div>
          <div className="col-md-3">
            <label className="form-label" htmlFor="cuenta-personal-hasta">
              Hasta
            </label>
            <CampoFecha id="cuenta-personal-hasta" className="form-control" value={filtros.hasta} disabled={filtros.historico || bloqueado} onChange={(hasta) => cambiarFiltros({ hasta })} />
          </div>
          <div className="col-md-3">
            <div className="form-check">
              <input id="cuenta-personal-historico" type="checkbox" className="form-check-input" checked={filtros.historico} disabled={bloqueado} onChange={(e) => cambiarFiltros({ historico: e.target.checked })} />
              <label className="form-check-label" htmlFor="cuenta-personal-historico">
                Ver histórico completo
              </label>
            </div>
          </div>
        </div>

        {cargandoCuenta && !cuenta && <Cargando />}
        {cuenta && (
          <>
            {cargandoCuenta && <p className="text-muted">Actualizando…</p>}
            <div className="table-responsive">
              <table className="table table-sm table-striped table-bordered align-middle">
                <thead>
                  <tr>
                    <EncabezadoOrdenable columna="fecha" orden={ordenDeLaCuenta} onAlternar={alternarOrden}>
                      Fecha
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="tipo" orden={ordenDeLaCuenta} onAlternar={alternarOrden}>
                      Tipo
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="horas" orden={ordenDeLaCuenta} onAlternar={alternarOrden} className="text-end">
                      Horas
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="valorHora" orden={ordenDeLaCuenta} onAlternar={alternarOrden} className="text-end">
                      Valor hora
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="importe" orden={ordenDeLaCuenta} onAlternar={alternarOrden} className="text-end">
                      Importe
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="saldoResultante" orden={ordenDeLaCuenta} onAlternar={alternarOrden} className="text-end">
                      Saldo resultante
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="detalle" orden={ordenDeLaCuenta} onAlternar={alternarOrden}>
                      Detalle
                    </EncabezadoOrdenable>
                  </tr>
                </thead>
                <tbody>
                  {cuenta.items.map((m) => (
                    <tr key={m.idMovimiento}>
                      <td>{isoATexto(m.fecha)}</td>
                      <td>{etiquetaDeTipo(m.tipo)}</td>
                      <td className="text-end">{m.horas === null ? '' : formatearImporte(m.horas)}</td>
                      <td className="text-end">{m.valorHora === null ? '' : moneda(m.valorHora)}</td>
                      <td className="text-end">{formatearImporteConSigno(m.importe, { simbolo: true })}</td>
                      <td className="text-end">{textoDeSaldo(m.saldoResultante)}</td>
                      <td>
                        {m.detalle}
                        {m.idMovimientoAnulado != null && <div className="small text-muted fst-italic">Anula el pago #{m.idMovimientoAnulado}</div>}
                        {m.tipo === 'Pago' && m.anuladoPor != null && (
                          <div>
                            <span className="badge text-bg-secondary">Anulado</span>
                          </div>
                        )}
                        {m.desglose && (
                          <ul className="list-unstyled small text-muted mb-0">
                            {m.desglose.descuentoDeCuentaCorriente !== null && (
                              <li>Descuento de cuenta corriente: {moneda(m.desglose.descuentoDeCuentaCorriente)}</li>
                            )}
                            {m.desglose.lineas.map((l) => (
                              <li key={l.idItem}>{textoDeLineaDeDesglose(l)}</li>
                            ))}
                          </ul>
                        )}
                        {esAdmin && pagoCorregible(m) && (
                          <div className="d-flex flex-wrap gap-2 mt-1">
                            {mediosEditables(m) &&
                              pagosDelMovimiento(m).map((pago, _i, pagos) => (
                                <button
                                  key={pago.idGasto}
                                  type="button"
                                  className="btn btn-sm btn-outline-secondary"
                                  disabled={!puedeEscribir || !mediosListos}
                                  title={mediosListos ? undefined : 'Cargando los medios de pago…'}
                                  onClick={(e) => abrirCorreccion('corregirMedios', m, e.currentTarget, pago.idGasto)}
                                >
                                  {pagos.length === 1 ? 'Editar medios' : `Editar medios (pago #${pago.idGasto})`}
                                </button>
                              ))}
                            <button type="button" className="btn btn-sm btn-outline-danger" disabled={!puedeEscribir} onClick={(e) => abrirCorreccion('anularPago', m, e.currentTarget)}>
                              Anular
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {cuenta.items.length === 0 && (
                    <tr>
                      <td colSpan={7} className="text-center text-muted py-4">
                        No hay movimientos en el período seleccionado.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="d-flex justify-content-between align-items-center">
              <span className="small text-muted">
                Página {cuenta.pagina} de {totalDePaginas} — {pluralizar(cuenta.total, 'movimiento')}
              </span>
              <div className="d-flex gap-2">
                <button type="button" className="btn btn-sm btn-outline-secondary" disabled={cuenta.pagina <= 1 || cargandoCuenta || bloqueado} onClick={() => cambiarFiltros({ pagina: cuenta.pagina - 1 }, false)}>
                  Anterior
                </button>
                <button type="button" className="btn btn-sm btn-outline-secondary" disabled={cuenta.pagina >= totalDePaginas || cargandoCuenta || bloqueado} onClick={() => cambiarFiltros({ pagina: cuenta.pagina + 1 }, false)}>
                  Siguiente
                </button>
              </div>
            </div>
          </>
        )}
      </Box>

      {modal === 'horas' && empleado && (
        <ModalDeHoras
          hoy={hoy}
          valorHoraInicial={empleado.valorHora}
          error={errorDeModal}
          escribiendo={escribiendo}
          focoDeReserva={contenedorRef}
          onCambio={() => setErrorDeModal(null)}
          onCerrar={cerrarModal}
          onEnviar={enviarHoras}
        />
      )}
      {modal === 'ajuste' && cuenta && (
        <ModalDeAjuste
          hoy={hoy}
          saldo={cuenta.encabezado.saldo}
          error={errorDeModal}
          escribiendo={escribiendo}
          focoDeReserva={contenedorRef}
          onCambio={() => setErrorDeModal(null)}
          onCerrar={cerrarModal}
          onEnviar={enviarAjuste}
        />
      )}
      {modal === 'pago' && cuenta && empleado && (
        <ModalDePago
          hoy={hoy}
          saldo={cuenta.encabezado.saldo}
          esAdmin={esAdmin}
          puntoVenta={puntoVenta}
          nombreCliente={hayClienteVigente ? empleado.nombreCliente : null}
          deudaDelCliente={deudaDelCliente}
          leyendoDeuda={leyendoDeuda}
          medios={medios ?? []}
          empresas={empresas ?? []}
          ofreceTesoreria={esAdmin && !empresasFallaron}
          errorDeCatalogos={errorDeCatalogos}
          error={errorDeModal}
          escribiendo={escribiendo}
          focoDeReserva={contenedorRef}
          onCambio={() => setErrorDeModal(null)}
          onCerrar={cerrarModal}
          onEnviar={enviarPago}
        />
      )}
      {modal === 'corregirMedios' && pagoEnCorreccion && idGastoEnCorreccion !== null && (
        <ModalDeCorreccionDeMedios
          fechaDelPago={isoATexto(pagoEnCorreccion.fecha)}
          lineasActuales={lineasEditablesDelPago(pagoEnCorreccion, idGastoEnCorreccion)}
          medios={medios ?? []}
          error={errorDeModal}
          escribiendo={escribiendo}
          focoDeReserva={contenedorRef}
          onCambio={() => setErrorDeModal(null)}
          onCerrar={cerrarModal}
          onEnviar={enviarCorreccionDeMedios}
        />
      )}
      {modal === 'anularPago' && pagoEnCorreccion && (
        <ConfirmacionDeBaja
          titulo={`el pago del ${isoATexto(pagoEnCorreccion.fecha)} por ${moneda(-pagoEnCorreccion.importe)}`}
          pregunta="Anular"
          nota="Se devuelve el dinero a la caja o la tesorería, se corrige el saldo del empleado con un ajuste a su favor y se revierte el descuento de cuenta corriente, si lo había. El pago queda marcado como anulado y no se puede deshacer."
          etiquetaConfirmar="Confirmar anulación"
          etiquetaEnCurso="Anulando…"
          ocupado={escribiendo}
          disparador={disparadorDeCorreccion}
          regreso={contenedorRef}
          error={errorDeModal?.mensaje ?? null}
          onConfirmar={confirmarAnulacion}
          onCancelar={cerrarModal}
        />
      )}
    </div>
  )
}

/** Ruta `/personal/:id/cuenta`. Un id que no es un entero positivo se trata como un empleado inexistente. */
export function CuentaDePersonal() {
  const { id } = useParams<{ id: string }>()
  const idPersonal = Number(id)

  if (!Number.isInteger(idPersonal) || idPersonal <= 0) return <SinEmpleado />

  return <PantallaDeCuentaDePersonal key={idPersonal} idPersonal={idPersonal} />
}
