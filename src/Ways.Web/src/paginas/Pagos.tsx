import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  advertenciasDePagoDeAdministracion,
  aSolicitudDePagoDeAdministracion,
  clienteDePagos,
  clienteDePagosDeAdministracion,
  esColumnaOrdenableDePagos,
  filtrosDePagosDeAdministracionVacios,
  formularioDePagoDeAdministracionCompleto,
  formularioDePagoDeAdministracionVacio,
  categoriaAlElegirProveedorAdministracion,
  copiaDeFalloDeEdicion,
  esPagoOriginadoEnPersonal,
  MOTIVO_PAGO_ORIGINADO_EN_PERSONAL,
  type FiltrosDePagosDeAdministracion,
  type FormularioDePagoDeAdministracion,
  type OrdenDePagos,
} from '../api/registroDePagos'
import { clienteDeCatalogo } from '../api/catalogos'
import { clienteDeCompras, filtrosDeComprasVacios } from '../api/compras'
import { clienteDeOrganizacion } from '../api/organizacion'
import { clienteDeProveedores } from '../api/proveedores'
import { clienteDePersonal, FILTROS_DE_PERSONAL_VACIOS, TAMANIO_MAXIMO_DE_PAGINA } from '../api/personal'
import { clienteDeCuentaDePersonal } from '../api/cuentaDePersonal'
import { errorDeEscritura, esRechazoCierto } from './cuentaDePersonalErrores'
import {
  aSolicitudDePagoDePersonalDesdeAdministracion,
  elegiblesComoPersonal,
  esPagoAPersonal,
} from '../api/sueldoConPersonal'
import { ErrorApi } from '../api/cliente'
import { esResultadoIncierto } from '../api/cuentasTesoreria'
import { COPIA_RESULTADO_INCIERTO } from '../api/bajas'
import { toast } from '../toasts/toasts'
import type {
  AreaListado,
  AreaAlta,
  CompraListada,
  EmpresaListado,
  PagoDeAdministracionListado,
  MedioPagoAlta,
  MedioPagoListado,
  OpcionDeProveedor,
  PaginaDePagosDeAdministracion,
  PersonalListado,
  PuntoVentaListado,
  SolicitudDeEdicionDePagoConLineas,
} from '../api/tipos'
import { Box } from '../componentes/Box'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { Cargando } from '../componentes/Cargando'
import { PaginadorDeServidor } from '../componentes/grilla/PaginadorDeServidor'
import { useGrillaDeServidor } from '../componentes/grilla/useGrillaDeServidor'
import { ordenarProveedoresPorEtiqueta } from './articulos/helpers'
import { formatearImporte } from '../formato/importes'
import { ModalDeEdicionDePago } from './ModalDeEdicionDePago'
import { ModalDeAltaDePago } from './pagos/ModalDeAltaDePago'
import { ModalDeReasignacionDePago } from './pagos/ModalDeReasignacionDePago'
import { areaPorDefecto, origenEditableDelPago } from './utilidadesPagosDelTurno'
import { errorDeLineasDePago } from '../api/lineasDePago'
import { GrillaDePagos } from './pagos/GrillaDePagos'
import { ModalDeComprasDelPago } from './pagos/ModalDeComprasDelPago'
import { ModalDeDetalleDePago } from './pagos/ModalDeDetalleDePago'
import {
  accionesDelPago,
  destinatarioDelPago,
  efectosDeEliminarPago,
  hayFiltrosDeColumna,
  motivoDeBloqueoDelPago,
} from './pagos/utilidadesGrillaDePagos'

const clienteMediosPago = clienteDeCatalogo<MedioPagoListado, MedioPagoAlta>('medios-pago')
const clienteAreas = clienteDeCatalogo<AreaListado, AreaAlta>('areas')

const CLAVES_DE_BORRADOR = ['concepto'] as const satisfies readonly (keyof FiltrosDePagosDeAdministracion)[]

function consultarPagos(filtros: FiltrosDePagosDeAdministracion, orden: OrdenDePagos) {
  return clienteDePagosDeAdministracion.listar(filtros, orden)
}

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

/** Identificador del pago de `?id=N`, o `null` si falta o no es un entero positivo. */
function idDePagoDeLaUrl(valor: string | null): number | null {
  if (valor === null || !/^\d+$/.test(valor)) return null
  const id = Number(valor)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

function formatearFecha(iso: string): string {
  return new Date(iso).toLocaleDateString('es-AR')
}

function fechaDeHoy(): string {
  const ahora = new Date()
  const anio = ahora.getFullYear()
  const mes = String(ahora.getMonth() + 1).padStart(2, '0')
  const dia = String(ahora.getDate()).padStart(2, '0')
  return `${anio}-${mes}-${dia}`
}

/** Medio de pago excluye `CuentaCorriente`, mismo criterio y mismo motivo que
 * `utilidadesPagosDelTurno.mediosValidosParaPago` (POS): la cuenta corriente es el crédito del
 * CLIENTE en una venta, nunca una salida real de dinero de una caja/tesorería. Duplicado acá
 * (sibling helper) porque esa función vive en un módulo nombrado para el POS. */
function mediosValidosParaPagoDeAdministracion(medios: MedioPagoListado[]): MedioPagoListado[] {
  return medios.filter((m) => m.comportamiento !== 'CuentaCorriente')
}

/**
 * "Pagos" (administración) — stage-gastos-admin-retroactivos, PR3, owner's use case 2: el admin
 * registra en cualquier momento un pago SIN turno, pagado directo de la tesorería (caja general)
 * de la empresa, incluida una fecha RETROACTIVA. Ruta admin-only (`GestionDeCatalogo` del lado
 * del servidor y `RutaProtegida rolesPermitidos={[ROL.Admin]}` acá) — a diferencia de "Pagos del
 * turno" (POS), esta pantalla no depende del punto de venta de sesión: empresa es el filtro/campo
 * ancla, punto de venta es opcional.
 *
 * react-async-state: el listado lo carga `useGrillaDeServidor`, cuya generación descarta la respuesta de toda
 * consulta que ya no es la última (regla 3; cada escritura termina con un `recargar` que la supera); el
 * formulario entero queda inerte mientras un alta está en vuelo (regla 5); un doble click en el
 * mismo tick lo bloquea `guardandoRef` antes de que el re-render deshabilite el botón (regla 11).
 *
 * Edición y baja de un pago (modal / `ConfirmacionDeBaja`): comparten `escribiendoRef` y un
 * `bloqueado` que deja inerte la pantalla entera desde el click hasta que el refresco posterior
 * aterrizó (reglas 5, 9 y 13) — se bloquea el supersede en vez de reconciliarlo con tokens. Si el
 * pago es de caja de un turno cerrado, ambos avisan que el servidor recalcula el arqueo.
 */
export function Pagos() {
  const [parametros, setParametros] = useSearchParams()
  const idDeLaUrl = idDePagoDeLaUrl(parametros.get('id'))
  const [errorDelEnlace, setErrorDelEnlace] = useState('')
  const [avisoIncierto, setAvisoIncierto] = useState('')
  const [empresas, setEmpresas] = useState<EmpresaListado[] | null>(null)
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [medios, setMedios] = useState<MedioPagoListado[] | null>(null)
  const [areas, setAreas] = useState<AreaListado[] | null>(null)
  const [proveedores, setProveedores] = useState<OpcionDeProveedor[] | null>(null)
  const [errorCatalogos, setErrorCatalogos] = useState('')
  const [personal, setPersonal] = useState<PersonalListado[] | null>(null)
  const [errorDePersonal, setErrorDePersonal] = useState('')

  const grilla = useGrillaDeServidor({
    filtrosVacios: filtrosDePagosDeAdministracionVacios,
    clavesDeBorrador: CLAVES_DE_BORRADOR,
    consultar: consultarPagos,
    esColumna: esColumnaOrdenableDePagos,
    mensajeDeError: 'No se pudieron cargar los pagos.',
  })
  const { filtros, borrador, orden, pagina, cargando, cargaInicialHecha, error } = grilla
  const cambiarFiltroRef = useRef(grilla.cambiarFiltro)
  useEffect(() => {
    cambiarFiltroRef.current = grilla.cambiarFiltro
  })

  const [mostrarFormulario, setMostrarFormulario] = useState(false)
  const [formulario, setFormulario] = useState<FormularioDePagoDeAdministracion>(() =>
    formularioDePagoDeAdministracionVacio(fechaDeHoy()),
  )
  const [guardando, setGuardando] = useState(false)
  const guardandoRef = useRef(false)
  const [errorGuardar, setErrorGuardar] = useState('')
  /** Cambia en cada rechazo: el mismo mensaje repetido igual se vuelve a anunciar y a traer a la vista. */
  const [disparoDeError, setDisparoDeError] = useState(0)

  /** Destino de foco si el disparador ya no es alcanzable al cerrar un modal. */
  const contenedorRef = useRef<HTMLDivElement>(null)
  /** Botón de fila que abrió el modal, capturado sincrónicamente en su `onClick` (regla 12 de react-async-state). */
  const disparadorDeFilaRef = useRef<HTMLElement | null>(null)
  /** Una escritura salió bien y su refresco todavía deja inertes las filas: el foco se devuelve cuando se rehabilitan. */
  const focoPendienteRef = useRef(false)
  /** Espejo de `bloqueado` para el enlace profundo, que decide después de un `await`. */
  const bloqueadoRef = useRef(false)

  const [edicion, setEdicion] = useState<PagoDeAdministracionListado | null>(null)
  const [guardandoEdicion, setGuardandoEdicion] = useState(false)
  const [errorEdicion, setErrorEdicion] = useState('')
  const [baja, setBaja] = useState<PagoDeAdministracionListado | null>(null)
  const [disparadorDeLaBaja, setDisparadorDeLaBaja] = useState<HTMLElement | null>(null)
  const [eliminando, setEliminando] = useState(false)
  const [errorBaja, setErrorBaja] = useState('')
  const escribiendoRef = useRef(false)
  const [detalle, setDetalle] = useState<PagoDeAdministracionListado | null>(null)
  const [comprasDelPago, setComprasDelPago] = useState<PagoDeAdministracionListado | null>(null)
  const [reasignacion, setReasignacion] = useState<PagoDeAdministracionListado | null>(null)
  const [reasignando, setReasignando] = useState(false)
  const [errorReasignacion, setErrorReasignacion] = useState('')

  // ---- stage-gasto-a-compra (PR4): picker "Vincular a compra" para un pago sin compra ligada --
  const [pickerPagoId, setPickerPagoId] = useState<number | null>(null)
  const [pickerCompras, setPickerCompras] = useState<CompraListada[] | null>(null)
  const [pickerError, setPickerError] = useState('')
  const [vinculando, setVinculando] = useState(false)
  const vinculandoRef = useRef(false)
  const generacionPickerRef = useRef(0)
  // regla 10 (react-async-state): guard AISLADO de la escritura de vínculo — a diferencia del
  // `generacionRef` compartido con el listado (que `vincularACompra` usaba antes), este token es
  // propio, mismo criterio que `vinculandoPagoRef` de CompraEditor.tsx: un refresco del listado
  // en vuelo nunca puede pisar/invalidar la finalización de este vínculo puntual.
  const generacionVinculoRef = useRef(0)

  function abrirPicker(pago: PaginaDePagosDeAdministracion['items'][number]) {
    setPickerPagoId(pago.id)
    setPickerCompras(null)
    setPickerError('')

    const miGeneracion = (generacionPickerRef.current += 1)
    clienteDeCompras
      .listar({ ...filtrosDeComprasVacios(), idProveedor: pago.idProveedor, idEmpresa: pago.idEmpresa, estado: 'Confirmada', tamanio: 50 })
      .then((datos) => {
        if (generacionPickerRef.current !== miGeneracion) return
        setPickerCompras(datos.items)
      })
      .catch((e) => {
        if (generacionPickerRef.current !== miGeneracion) return
        setPickerCompras([])
        setPickerError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras confirmadas.')
      })
  }

  function cerrarPicker() {
    // regla 3 (react-async-state): bumpea la generación al cerrar — una respuesta del fetch en
    // vuelo (u otro vínculo en curso) nunca reabre/repuebla el picker después de cerrado.
    generacionPickerRef.current += 1
    setPickerPagoId(null)
    setPickerCompras(null)
    setPickerError('')
  }

  async function vincularACompra(idComprobanteCompra: number) {
    if (vinculandoRef.current || pickerPagoId === null) return
    vinculandoRef.current = true
    setVinculando(true)
    setPickerError('')

    const idGasto = pickerPagoId
    const miGeneracion = (generacionVinculoRef.current += 1)

    try {
      await clienteDePagos.vincularCompra(idGasto, idComprobanteCompra)
      if (generacionVinculoRef.current !== miGeneracion) return
      cerrarPicker()
      toast.exito('Pago vinculado a la compra.')
    } catch (e) {
      if (generacionVinculoRef.current !== miGeneracion) return
      setPickerError(e instanceof ErrorApi ? e.message : 'No se pudo vincular el pago a la compra.')
      return
    } finally {
      vinculandoRef.current = false
      setVinculando(false)
    }

    void grilla.recargar()
  }

  // Carga inicial: catálogos de tenant, independientes del filtro/formulario.
  useEffect(() => {
    let vigente = true

    Promise.all([
      clienteDeOrganizacion.listarEmpresas(),
      clienteDeOrganizacion.listarPuntosVenta(),
      clienteMediosPago.listar(false),
      clienteAreas.listar(false),
      clienteDeProveedores.opciones(),
    ])
      .then(([empresasCargadas, puntosVentaCargados, mediosCargados, areasCargadas, proveedoresCargados]) => {
        if (!vigente) return
        setEmpresas(empresasCargadas)
        setPuntosVenta(puntosVentaCargados)
        setMedios(mediosCargados)
        setAreas(areasCargadas)
        setProveedores(proveedoresCargados)
        setFormulario((prev) => (prev.idArea === '' ? { ...prev, idArea: areaPorDefecto(areasCargadas) } : prev))
        // Empresa única: se preselecciona tanto el filtro como el formulario de alta.
        if (empresasCargadas.length === 1) {
          const unica = empresasCargadas[0].id
          cambiarFiltroRef.current({ idEmpresa: unica })
          setFormulario((prev) => ({ ...prev, idEmpresa: unica }))
        }
      })
      .catch((e) => {
        if (!vigente) return
        setEmpresas([])
        setPuntosVenta([])
        setMedios([])
        setAreas([])
        setProveedores([])
        setErrorCatalogos(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los catálogos.')
      })

    return () => {
      vigente = false
    }
  }, [])

  // El personal es de solo lectura y lo usan el alta de sueldos y la edición de un pago: si falla no frena el resto de la pantalla.
  useEffect(() => {
    let vigente = true

    clienteDePersonal
      .listarGrilla({ filtros: FILTROS_DE_PERSONAL_VACIOS, orden: null, pagina: 1, tamanio: TAMANIO_MAXIMO_DE_PAGINA })
      .then((respuesta) => {
        if (!vigente) return
        setPersonal(elegiblesComoPersonal(respuesta.items))
      })
      .catch(() => {
        if (!vigente) return
        setPersonal([])
        setErrorDePersonal('No se pudo cargar el personal.')
      })

    return () => {
      vigente = false
    }
  }, [])

  function alCambiarProveedorDelFormulario(valorCrudo: string) {
    const nuevoIdProveedor = valorCrudo === '' ? null : Number(valorCrudo)
    setFormulario((prev) => ({
      ...prev,
      idProveedor: nuevoIdProveedor ?? '',
      // regla 1 (react-async-state): construye desde `prev`, nunca desde un `categoria` de
      // closure — dos cambios de proveedor en el mismo tick no pueden pisarse entre sí.
      categoria: categoriaAlElegirProveedorAdministracion(nuevoIdProveedor, prev.categoria),
    }))
  }

  function limpiarFormulario() {
    setFormulario((prev) => ({
      ...formularioDePagoDeAdministracionVacio(fechaDeHoy(), prev.idEmpresa),
      idArea: areaPorDefecto(areas ?? []),
    }))
  }

  async function registrarPago() {
    // regla 11: guard de reentrancia de primera línea.
    if (guardandoRef.current) return

    const aPersonal = esPagoAPersonal(formulario)

    if (!formularioDePagoDeAdministracionCompleto(formulario)) {
      setErrorGuardar(
        formulario.fecha.trim() !== '' && formulario.idEmpresa !== '' && (aPersonal || formulario.concepto.trim() !== '')
          ? (errorDeLineasDePago(formulario.lineas) ?? 'Revisá los medios de pago.')
          : aPersonal
            ? 'Completá fecha, empresa y, en cada medio de pago, el medio y un importe mayor a 0.'
            : 'Completá fecha, empresa, concepto y, en cada medio de pago, el medio y un importe mayor a 0.',
      )
      setDisparoDeError((n) => n + 1)
      return
    }

    guardandoRef.current = true
    setGuardando(true)
    setErrorGuardar('')

    // La respuesta de la escritura no se gatea por la generación del listado: el modal queda inerte
    // mientras dura y nada puede reabrirlo ni reemplazarlo, así que siempre se aplica y siempre libera
    // `guardando`. Gatearla dejaba el modal trabado si otra lectura acuñaba una generación en el medio.
    try {
      if (aPersonal) {
        await clienteDeCuentaDePersonal.pagar(
          Number(formulario.idPersonal),
          aSolicitudDePagoDePersonalDesdeAdministracion(formulario),
        )
      } else {
        await clienteDePagosDeAdministracion.registrar(aSolicitudDePagoDeAdministracion(formulario))
      }
      limpiarFormulario()
      toast.exito('Pago registrado.')
      setMostrarFormulario(false)
    } catch (e) {
      if (aPersonal && !esRechazoCierto(e)) {
        // Un pago de personal no lleva clave de idempotencia: ante un fallo incierto no se deja reintentar a ciegas.
        limpiarFormulario()
        setAvisoIncierto(COPIA_RESULTADO_INCIERTO)
        setMostrarFormulario(false)
      } else {
        setErrorGuardar(
          aPersonal && esRechazoCierto(e)
            ? errorDeEscritura(e, 'pago', 'Tesoreria').mensaje
            : e instanceof ErrorApi
              ? e.message
              : 'No se pudo registrar el pago.',
        )
        setDisparoDeError((n) => n + 1)
        return
      }
    } finally {
      guardandoRef.current = false
      setGuardando(false)
    }

    void grilla.recargar()
  }

  function abrirAlta() {
    setErrorGuardar('')
    setMostrarFormulario(true)
  }

  /** El modal no ofrece cancelar con un alta en vuelo (`ocupado`), así que cerrar no supersede nada.
   * Cancelar descarta lo escrito: el próximo alta abre con los valores por defecto. */
  function cancelarAlta() {
    limpiarFormulario()
    setErrorGuardar('')
    setMostrarFormulario(false)
  }

  const quitarIdDeLaUrl = useCallback(() => {
    setParametros(
      (previos) => {
        const siguientes = new URLSearchParams(previos)
        siguientes.delete('id')
        return siguientes
      },
      { replace: true },
    )
  }, [setParametros])

  const catalogosListos = medios !== null

  // Enlace profundo `?id=N` (libro de tesorería): espera a los catálogos que el modal necesita y abre la edición de ese pago.
  useEffect(() => {
    if (idDeLaUrl === null || !catalogosListos) return

    let vigente = true
    setErrorDelEnlace('')

    clienteDePagosDeAdministracion
      .obtener(idDeLaUrl)
      .then((pago) => {
        if (!vigente) return
        if (esPagoOriginadoEnPersonal(pago)) {
          setErrorDelEnlace(MOTIVO_PAGO_ORIGINADO_EN_PERSONAL)
          quitarIdDeLaUrl()
        } else if (bloqueadoRef.current || escribiendoRef.current || guardandoRef.current || vinculandoRef.current) {
          setErrorDelEnlace('Hay una operación en curso: volvé a abrir el pago cuando termine.')
          quitarIdDeLaUrl()
        } else if (motivoDeBloqueoDelPago(pago) !== null) {
          // Igual que la grilla: un pago conciliado se ve, no se edita.
          setErrorEdicion('')
          disparadorDeFilaRef.current = null
          setDetalle(pago)
        } else {
          setErrorEdicion('')
          disparadorDeFilaRef.current = null
          setEdicion(pago)
        }
      })
      .catch((e) => {
        if (!vigente) return
        setErrorDelEnlace(e instanceof ErrorApi ? e.message : 'No se pudo cargar el pago.')
        quitarIdDeLaUrl()
      })

    return () => {
      vigente = false
    }
  }, [idDeLaUrl, catalogosListos, quitarIdDeLaUrl])

  function ocupadoEscribiendo() {
    return escribiendoRef.current || guardandoRef.current || vinculandoRef.current
  }

  function abrirEdicion(pago: PagoDeAdministracionListado) {
    if (ocupadoEscribiendo()) return
    setErrorEdicion('')
    setEdicion(pago)
  }

  function cancelarEdicion() {
    if (escribiendoRef.current) return
    setEdicion(null)
    setErrorEdicion('')
    quitarIdDeLaUrl()
  }

  async function guardarEdicion(solicitud: SolicitudDeEdicionDePagoConLineas) {
    if (!edicion || ocupadoEscribiendo()) return

    const idGasto = edicion.id
    escribiendoRef.current = true
    setGuardandoEdicion(true)
    setErrorEdicion('')

    try {
      try {
        await clienteDePagosDeAdministracion.actualizar(idGasto, solicitud)
      } catch (e) {
        setErrorEdicion(copiaDeFalloDeEdicion(e))
        return
      }

      setEdicion(null)
      focoPendienteRef.current = true
      quitarIdDeLaUrl()
      toast.exito('Pago actualizado.')
      // regla 6: el refresco está aislado de la escritura; si falla, `error` lo dice aparte y el
      // toast de éxito se mantiene.
      await grilla.recargar()
    } finally {
      // Sin gate de token a propósito: la guarda de ref impide otra escritura en vuelo.
      escribiendoRef.current = false
      setGuardandoEdicion(false)
    }
  }

  function abrirReasignacion(pago: PagoDeAdministracionListado) {
    if (ocupadoEscribiendo()) return
    setErrorReasignacion('')
    setReasignacion(pago)
  }

  function cancelarReasignacion() {
    if (escribiendoRef.current) return
    setReasignacion(null)
    setErrorReasignacion('')
  }

  async function confirmarReasignacion(idPersonal: number) {
    if (!reasignacion || ocupadoEscribiendo()) return

    const idPago = reasignacion.id
    escribiendoRef.current = true
    setReasignando(true)
    setErrorReasignacion('')

    try {
      try {
        const respuesta = await clienteDePagosDeAdministracion.reasignarPersonal(idPago, idPersonal)
        toast.exito(`Pago reasignado: ${respuesta.concepto}.`)
      } catch (e) {
        if (!esResultadoIncierto(e)) {
          setErrorReasignacion(e instanceof ErrorApi && e.message.trim() ? e.message : 'No se pudo reasignar el pago.')
          return
        }
        setAvisoIncierto(COPIA_RESULTADO_INCIERTO)
      }

      setReasignacion(null)
      focoPendienteRef.current = true
      await grilla.recargar()
    } finally {
      escribiendoRef.current = false
      setReasignando(false)
    }
  }

  function pedirBaja(pago: PagoDeAdministracionListado, disparador: HTMLElement | null) {
    if (ocupadoEscribiendo()) return
    setDisparadorDeLaBaja(disparador)
    setBaja(pago)
    setErrorBaja('')
  }

  function cancelarBaja() {
    if (escribiendoRef.current) return
    setDisparadorDeLaBaja(null)
    setBaja(null)
    setErrorBaja('')
  }

  async function confirmarBaja() {
    if (!baja || ocupadoEscribiendo()) return

    const idGasto = baja.id
    escribiendoRef.current = true
    setEliminando(true)
    setErrorBaja('')

    try {
      try {
        await clienteDePagosDeAdministracion.eliminar(idGasto)
      } catch (e) {
        setErrorBaja(copiaDeFalloDeEdicion(e, 'eliminar'))
        return
      }

      setBaja(null)
      setDisparadorDeLaBaja(null)
      focoPendienteRef.current = true
      toast.exito('Pago eliminado.')
      await grilla.recargar()
    } finally {
      escribiendoRef.current = false
      setEliminando(false)
    }
  }

  const puntosVentaDeLaEmpresaDelFiltro = useMemo(
    () => (puntosVenta ?? []).filter((pv) => filtros.idEmpresa === null || pv.idEmpresa === filtros.idEmpresa),
    [puntosVenta, filtros.idEmpresa],
  )
  const puntosVentaDeLaEmpresaDelFormulario = useMemo(
    () => (puntosVenta ?? []).filter((pv) => formulario.idEmpresa === '' || pv.idEmpresa === formulario.idEmpresa),
    [puntosVenta, formulario.idEmpresa],
  )
  const mediosParaPago = mediosValidosParaPagoDeAdministracion(medios ?? [])
  const proveedoresOrdenados = ordenarProveedoresPorEtiqueta(proveedores ?? [])
  const proveedorPorId = useMemo(() => {
    const indice: Record<number, OpcionDeProveedor> = {}
    for (const p of proveedores ?? []) indice[p.id] = p
    return indice
  }, [proveedores])

  function razonSocialDeProveedor(idProveedor: number): string | undefined {
    return proveedorPorId[idProveedor]?.razonSocial
  }

  function nombreDePuntoVenta(idPuntoVenta: number): string {
    return puntosVenta?.find((pv) => pv.id === idPuntoVenta)?.nombre ?? `PV #${idPuntoVenta}`
  }

  /** La edición, la baja, el detalle o las compras abiertos, o cualquier escritura (y su refresco) en vuelo, dejan inerte
   * la pantalla entera: ver el comentario del componente. */
  const bloqueado =
    guardando ||
    vinculando ||
    pickerPagoId !== null ||
    guardandoEdicion ||
    reasignando ||
    reasignacion !== null ||
    eliminando ||
    edicion !== null ||
    baja !== null ||
    detalle !== null ||
    comprasDelPago !== null ||
    mostrarFormulario
  /** Las acciones de fila además esperan al refresco posterior a una escritura. */
  const filasBloqueadas = bloqueado || cargando

  useEffect(() => {
    bloqueadoRef.current = bloqueado
  })

  // Tras una escritura exitosa el disparador sigue `disabled` hasta que el refresco aterriza, así que el modal no pudo
  // devolverle el foco y este cayó en `<body>`. Al rehabilitarse las filas se lo devuelve (solo si nadie lo movió): al
  // disparador si sigue en pantalla y, si se fue con la baja, al contenedor de la pantalla.
  useEffect(() => {
    if (filasBloqueadas || !focoPendienteRef.current) return
    focoPendienteRef.current = false
    const activo = document.activeElement
    if (activo !== null && activo !== document.body) return
    const disparador = disparadorDeFilaRef.current
    if (disparador?.isConnected && !disparador.matches(':disabled')) disparador.focus()
    else contenedorRef.current?.focus()
  }, [filasBloqueadas])

  const hayFiltros = hayFiltrosDeColumna(filtros, borrador.concepto)

  /** Limpiar vacía los filtros de columna; la empresa es de la cabecera y se conserva. */
  function limpiarFiltros() {
    const idEmpresa = filtros.idEmpresa
    grilla.limpiar()
    grilla.cambiarFiltro({ idEmpresa })
  }

  function alAccionarFila(accion: 'ver' | 'editar' | 'aplicar' | 'compras' | 'eliminar', pago: PagoDeAdministracionListado, disparador: HTMLElement) {
    if (ocupadoEscribiendo()) return
    disparadorDeFilaRef.current = disparador
    switch (accion) {
      case 'editar':
        abrirEdicion(pago)
        break
      case 'ver':
        setDetalle(pago)
        break
      case 'aplicar':
        abrirPicker(pago)
        break
      case 'compras':
        setComprasDelPago(pago)
        break
      case 'eliminar':
        pedirBaja(pago, disparador)
        break
    }
  }

  const herramientas = (
    <nav className="p-2 d-flex gap-2 align-items-center">
      <label className="d-inline-flex align-items-center gap-2 small text-nowrap mb-0" htmlFor="pagos-admin-filtro-empresa">
        Empresa
        <select
          id="pagos-admin-filtro-empresa"
          className="form-select form-select-sm w-auto"
          value={filtros.idEmpresa ?? ''}
          disabled={bloqueado}
          onChange={(e) => grilla.cambiarFiltro({ idEmpresa: e.target.value === '' ? null : Number(e.target.value), idPuntoVenta: null })}
        >
          <option value="">Todas</option>
          {(empresas ?? []).map((emp) => (
            <option key={emp.id} value={emp.id}>
              {emp.razonSocial}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn-sm btn-success text-nowrap" disabled={bloqueado} onClick={abrirAlta}>
        Nuevo pago
      </button>
    </nav>
  )

  const destinatarioDe = (pago: PagoDeAdministracionListado) => destinatarioDelPago(pago, razonSocialDeProveedor).texto
  const efectosDeLaBaja = baja ? efectosDeEliminarPago(baja) : null

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4">
      <Box titulo="Pagos" variante="inverse" herramientas={herramientas}>
        {errorCatalogos && <div className="alert alert-warning py-1 px-2 small">{errorCatalogos}</div>}
        {avisoIncierto && (
          <div className="alert alert-warning py-2 px-3 small d-flex justify-content-between align-items-center">
            <span>{avisoIncierto}</span>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setAvisoIncierto('')}>
              Ya lo revisé
            </button>
          </div>
        )}
        {errorDelEnlace && <div className="alert alert-danger">{errorDelEnlace}</div>}

        {baja && efectosDeLaBaja && (
          <ConfirmacionDeBaja
            titulo={`el pago "${baja.concepto}"`}
            pregunta="Eliminar"
            cuerpo={
              <>
                <p className="mb-2">
                  Vas a eliminar el pago <strong>{baja.concepto}</strong>
                  {destinatarioDe(baja) ? ` a ${destinatarioDe(baja)}` : ''} por <strong>{formatearMoneda(baja.importe)}</strong>.
                </p>
                <ul className="ps-3 text-body-secondary">
                  <li>{efectosDeLaBaja.cajaYArqueo}</li>
                  {efectosDeLaBaja.recuperaSaldoLaCompra && <li className="text-body">{efectosDeLaBaja.recuperaSaldoLaCompra}</li>}
                </ul>
                <div role="note" className="alert alert-danger py-2 px-3 mb-0 fw-semibold">
                  No se puede deshacer.
                </div>
              </>
            }
            etiquetaConfirmar="Eliminar pago"
            etiquetaEnCurso="Eliminando…"
            ocupado={eliminando}
            disparador={disparadorDeLaBaja}
            error={errorBaja}
            onConfirmar={() => void confirmarBaja()}
            onCancelar={cancelarBaja}
          />
        )}

        {mostrarFormulario && (
          <ModalDeAltaDePago
            valor={formulario}
            onCambio={setFormulario}
            onProveedorCambio={alCambiarProveedorDelFormulario}
            empresas={empresas ?? []}
            puntosVenta={puntosVentaDeLaEmpresaDelFormulario}
            medios={mediosParaPago}
            areas={areas ?? []}
            proveedores={proveedoresOrdenados}
            personal={personal}
            errorDePersonal={errorDePersonal}
            fechaMaxima={fechaDeHoy()}
            error={errorGuardar}
            disparoDeError={disparoDeError}
            guardando={guardando}
            focoDeReserva={contenedorRef}
            onRegistrar={() => void registrarPago()}
            onCancelar={cancelarAlta}
          />
        )}

        {error && (
          <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => void grilla.recargar()}>
              Reintentar
            </button>
          </div>
        )}
        {cargando && !cargaInicialHecha && <Cargando />}

        {cargaInicialHecha && (
          <>
            <GrillaDePagos
              pagina={pagina}
              orden={orden}
              onAlternarOrden={grilla.alternarOrden}
              filtros={filtros}
              borrador={borrador}
              onFiltro={grilla.cambiarFiltro}
              onBorrador={grilla.cambiarBorrador}
              onLimpiar={limpiarFiltros}
              hayFiltros={hayFiltros}
              proveedores={proveedoresOrdenados}
              personal={personal}
              medios={mediosParaPago}
              puntosVentaDelFiltro={puntosVentaDeLaEmpresaDelFiltro}
              nombreDePuntoVenta={nombreDePuntoVenta}
              razonSocialDeProveedor={razonSocialDeProveedor}
              cargando={cargando}
              bloqueado={bloqueado}
              filasInertes={filasBloqueadas}
              onAccion={alAccionarFila}
            />
            {pagina && (
              <PaginadorDeServidor
                pagina={pagina.pagina}
                tamanio={pagina.tamanio}
                total={pagina.total}
                sustantivo="pago"
                etiquetaDeTamanio="Pagos por página"
                inerte={filasBloqueadas}
                onTamanio={grilla.cambiarTamanio}
                onPagina={grilla.cambiarPagina}
              />
            )}
          </>
        )}

        {pickerPagoId !== null && (
          <div
            className="position-fixed top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center"
            style={{ background: 'rgba(0,0,0,0.5)', zIndex: 1050 }}
          >
            <div className="bg-body p-3 border" style={{ minWidth: 420, maxWidth: 600 }}>
              <div className="d-flex justify-content-between align-items-center mb-2">
                <h5 className="m-0">Vincular a compra</h5>
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={cerrarPicker} disabled={vinculando}>
                  Cerrar
                </button>
              </div>

              {pickerError && <div className="alert alert-danger py-1 px-2 small">{pickerError}</div>}

              {pickerCompras === null && <Cargando />}

              {pickerCompras !== null && pickerCompras.length === 0 && (
                <p className="text-muted mb-0">No hay compras confirmadas para este proveedor.</p>
              )}

              {pickerCompras !== null && pickerCompras.length > 0 && (
                <fieldset disabled={vinculando} className="table-responsive">
                  <table className="table table-sm table-striped">
                    <thead>
                      <tr>
                        <th>N° externo</th>
                        <th>Fecha</th>
                        <th className="text-end">Total</th>
                        <th className="text-end">Saldo pendiente</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {pickerCompras.map((c) => (
                        <tr key={c.id}>
                          <td>{c.numeroExterno ?? `#${c.id}`}</td>
                          <td>{c.fechaRecepcion ? formatearFecha(c.fechaRecepcion) : '—'}</td>
                          <td className="text-end">{formatearMoneda(c.total)}</td>
                          <td className="text-end">{formatearMoneda(c.saldoPendiente)}</td>
                          <td>
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => void vincularACompra(c.id)}>
                              {vinculando ? 'Vinculando…' : 'Elegir'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </fieldset>
              )}
            </div>
          </div>
        )}
      </Box>

      {detalle && (
        <ModalDeDetalleDePago
          key={detalle.id}
          pago={detalle}
          destinatario={destinatarioDe(detalle)}
          nombreDePuntoVenta={detalle.idPuntoVenta === null ? null : nombreDePuntoVenta(detalle.idPuntoVenta)}
          motivoDeBloqueo={accionesDelPago(detalle).motivoDeBloqueo}
          onReasignar={
            esPagoOriginadoEnPersonal(detalle)
              ? () => {
                  const pago = detalle
                  setDetalle(null)
                  abrirReasignacion(pago)
                }
              : null
          }
          onCerrar={() => {
            setDetalle(null)
            quitarIdDeLaUrl()
          }}
        />
      )}

      {comprasDelPago && (
        <ModalDeComprasDelPago
          key={comprasDelPago.id}
          pago={comprasDelPago}
          destinatario={destinatarioDe(comprasDelPago) ?? 'Sin destinatario'}
          onCerrar={() => setComprasDelPago(null)}
        />
      )}

      {reasignacion && (
        <ModalDeReasignacionDePago
          key={reasignacion.id}
          pago={reasignacion}
          guardando={reasignando}
          error={errorReasignacion}
          onConfirmar={(idPersonal) => void confirmarReasignacion(idPersonal)}
          onCancelar={cancelarReasignacion}
        />
      )}

      {edicion && (
        <ModalDeEdicionDePago
          key={edicion.id}
          pago={edicion}
          medios={mediosParaPago}
          proveedores={proveedores ?? []}
          areas={areas ?? []}
          ligadoACompra={edicion.idComprobanteCompra !== null}
          personal={personal ?? []}
          errorDePersonal={errorDePersonal}
          advertencias={advertenciasDePagoDeAdministracion(edicion)}
          origenEditable={origenEditableDelPago(edicion)}
          guardando={guardandoEdicion}
          error={errorEdicion}
          onGuardarConLineas={(solicitud) => void guardarEdicion(solicitud)}
          onCancelar={cancelarEdicion}
        />
      )}
    </div>
  )
}
