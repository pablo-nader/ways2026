import { useContext, useMemo, useRef, useState } from 'react'
import { COPIA_RESULTADO_INCIERTO } from '../../api/bajas'
import { clienteDeCuentaDePersonal } from '../../api/cuentaDePersonal'
import { errorDeLineasDePago } from '../../api/lineasDePago'
import {
  aSolicitudDePagoDeAdministracion,
  clienteDePagosDeAdministracion,
  formularioDePagoDeAdministracionCompleto,
  formularioDePagoDeAdministracionVacio,
  type FormularioDePagoDeAdministracion,
} from '../../api/registroDePagos'
import { aSolicitudDePagoDePersonalDesdeAdministracion, esPagoAPersonal } from '../../api/sueldoConPersonal'
import type { AreaListado, OpcionDeProveedor, PuntoVentaListado } from '../../api/tipos'
import { AuthContext } from '../../auth/AuthContext'
import { toast } from '../../toasts/toasts'
import { etiquetaDeProveedor } from '../articulos/helpers'
import { errorDeEscritura, esRechazoCierto } from '../cuentaDePersonalErrores'
import { areaPorDefecto } from '../utilidadesPagosDelTurno'
import { claveDelProximoEnvio, retirarClave, type DestinoDelAlta } from './claveDeAlta'
import type { AplicacionesDelAlta } from './ModalDeAltaDePago'
import type { CatalogosCargados } from './useCatalogosDePago'

function fechaDeHoy(): string {
  const ahora = new Date()
  const anio = ahora.getFullYear()
  const mes = String(ahora.getMonth() + 1).padStart(2, '0')
  const dia = String(ahora.getDate()).padStart(2, '0')
  return `${anio}-${mes}-${dia}`
}

/** Primer motivo local para no enviar el alta, o `null`. */
function motivoDeAltaIncompleta(f: FormularioDePagoDeAdministracion): string | null {
  // El servidor exige punto de venta a todo pago de categoría proveedor; el proveedor lo exige esta pantalla.
  if (f.categoria === 'Proveedor') {
    if (f.idProveedor === '') return 'Elegí el proveedor.'
    if (f.idEmpresa !== '' && f.idPuntoVenta === '') return 'Elegí el punto de venta.'
  }
  if (formularioDePagoDeAdministracionCompleto(f)) return null
  const aPersonal = esPagoAPersonal(f)
  if (f.fecha.trim() !== '' && f.idEmpresa !== '' && (aPersonal || f.concepto.trim() !== '')) {
    return errorDeLineasDePago(f.lineas) ?? 'Revisá los medios de pago.'
  }
  return aPersonal
    ? 'Completá fecha, empresa y, en cada medio de pago, el medio y un importe mayor a 0.'
    : 'Completá fecha, empresa, concepto y, en cada medio de pago, el medio y un importe mayor a 0.'
}

type Opciones = {
  puntosVenta: PuntoVentaListado[] | null
  areas: AreaListado[] | null
  proveedores: OpcionDeProveedor[]
  /** Proveedor con el que abre el formulario. */
  idProveedorInicial?: number
}

const AVISO_PAGO_REPETIDO = 'No se creó un pago nuevo: ya estaba registrado. Si es otro pago, registralo de nuevo.'
const AVISO_CLAVE_REUTILIZADA =
  'Este pago no se registró: un intento anterior ya se había guardado (puede haberse eliminado). Revisá el listado de pagos.'

/** `aviso`: lo que la pantalla deja a la vista hasta que el operador lo revisa; vacío si el pago se creó. */
export type ResultadoDelAlta = { aviso: string }

/**
 * Estado, validación y envío de un alta de pago de administración (`ModalDeAltaDePago`).
 *
 * react-async-state: el formulario entero queda inerte mientras el alta está en vuelo (regla 5) y un doble click en el
 * mismo tick lo bloquea `guardandoRef` antes de que el re-render deshabilite el botón (regla 11).
 */
export function useAltaDePago({ puntosVenta, areas, proveedores, idProveedorInicial }: Opciones) {
  const [formulario, setFormulario] = useState<FormularioDePagoDeAdministracion>(() => ({
    ...formularioDePagoDeAdministracionVacio(fechaDeHoy()),
    idProveedor: idProveedorInicial ?? '',
  }))
  // Sin proveedor de sesión (montajes sueltos) el contexto es `null` y las claves quedan en un alcance anónimo.
  const sesion = useContext(AuthContext)?.usuario
  const [guardando, setGuardando] = useState(false)
  const guardandoRef = useRef(false)
  const [error, setError] = useState('')
  /** Cambia en cada rechazo: el mismo mensaje repetido igual se vuelve a anunciar y a traer a la vista. */
  const [disparoDeError, setDisparoDeError] = useState(0)
  /** Cambia cuando el servidor rechaza un alta o una aplicación: el modal vuelve a leer las compras pendientes. */
  const [revisionDePendientes, setRevisionDePendientes] = useState(0)

  const puntosVentaDelFormulario = useMemo(
    () => (puntosVenta ?? []).filter((pv) => formulario.idEmpresa === '' || pv.idEmpresa === formulario.idEmpresa),
    [puntosVenta, formulario.idEmpresa],
  )
  // Un pago a proveedor exige punto de venta: si la empresa tiene uno solo, es ese.
  const formularioEfectivo =
    formulario.categoria === 'Proveedor' &&
    formulario.idEmpresa !== '' &&
    formulario.idPuntoVenta === '' &&
    puntosVentaDelFormulario.length === 1
      ? { ...formulario, idPuntoVenta: puntosVentaDelFormulario[0].id }
      : formulario

  /** Valores por defecto que dependen de los catálogos. */
  function aplicarCatalogos({ empresas, areas: areasCargadas }: CatalogosCargados) {
    setFormulario((prev) => (prev.idArea === '' ? { ...prev, idArea: areaPorDefecto(areasCargadas) } : prev))
    // Empresa única: queda preseleccionada.
    if (empresas.length === 1) {
      const unica = empresas[0].id
      setFormulario((prev) => ({ ...prev, idEmpresa: unica }))
    }
  }

  function limpiarFormulario() {
    setFormulario((prev) => ({
      ...formularioDePagoDeAdministracionVacio(fechaDeHoy(), prev.idEmpresa),
      idArea: areaPorDefecto(areas ?? []),
    }))
  }

  /** `null` si el pago no se envió o se rechazó: el motivo queda en `error` y el modal sigue abierto. */
  async function registrar(aplicar: AplicacionesDelAlta): Promise<ResultadoDelAlta | null> {
    // regla 11: guard de reentrancia de primera línea.
    if (guardandoRef.current) return null

    // Un pago a proveedor sin concepto toma el que el campo muestra como sugerencia.
    const proveedor =
      formularioEfectivo.categoria === 'Proveedor'
        ? proveedores.find((p) => p.id === formularioEfectivo.idProveedor)
        : undefined
    const alta =
      formularioEfectivo.concepto.trim() === '' && proveedor
        ? { ...formularioEfectivo, concepto: `Pago a ${etiquetaDeProveedor(proveedor)}` }
        : formularioEfectivo
    const aPersonal = esPagoAPersonal(alta)
    const aplicaciones = alta.categoria === 'Proveedor' && 'aplicaciones' in aplicar ? aplicar.aplicaciones : []

    const motivo = motivoDeAltaIncompleta(alta) ?? (alta.categoria === 'Proveedor' && 'error' in aplicar ? aplicar.error : null)
    if (motivo !== null) {
      setError(motivo)
      setDisparoDeError((n) => n + 1)
      return null
    }

    guardandoRef.current = true
    setGuardando(true)
    setError('')

    // La respuesta de la escritura no se gatea por la generación del listado: el modal queda inerte
    // mientras dura y nada puede reabrirlo ni reemplazarlo, así que siempre se aplica y siempre libera
    // `guardando`. Gatearla dejaba el modal trabado si otra lectura acuñaba una generación en el medio.
    // El endpoint de personal no admite clave.
    const solicitud = aPersonal ? null : aSolicitudDePagoDeAdministracion(alta, aplicaciones)
    const destino: DestinoDelAlta = {
      idTenant: sesion?.idTenant ?? null,
      idUsuario: sesion?.id ?? null,
      idProveedor: solicitud?.idProveedor ?? null,
    }
    const clave = solicitud === null ? null : claveDelProximoEnvio(destino)
    try {
      let yaEstaba = false
      if (solicitud === null || clave === null) {
        await clienteDeCuentaDePersonal.pagar(
          Number(alta.idPersonal),
          aSolicitudDePagoDePersonalDesdeAdministracion(alta),
        )
      } else {
        const respuesta = await clienteDePagosDeAdministracion.registrar({ ...solicitud, claveDeIdempotencia: clave })
        retirarClave(destino, clave)
        yaEstaba = respuesta.repetido === true
      }
      limpiarFormulario()
      if (yaEstaba) return { aviso: AVISO_PAGO_REPETIDO }
      toast.exito('Pago registrado.')
      return { aviso: '' }
    } catch (e) {
      if (!esRechazoCierto(e)) {
        // No se deja reintentar a ciegas: personal no lleva clave, y con clave igual se revisa el listado primero.
        limpiarFormulario()
        return { aviso: COPIA_RESULTADO_INCIERTO }
      }
      if (clave !== null && e.codigo === 'clave_de_idempotencia_reutilizada') {
        // Un envío anterior sí se guardó: se cierra y se relee, como ante un resultado incierto.
        retirarClave(destino, clave)
        limpiarFormulario()
        return { aviso: AVISO_CLAVE_REUTILIZADA }
      }
      setError(aPersonal ? errorDeEscritura(e, 'pago', 'Tesoreria').mensaje : e.message)
      setDisparoDeError((n) => n + 1)
      setRevisionDePendientes((n) => n + 1)
      return null
    } finally {
      guardandoRef.current = false
      setGuardando(false)
    }
  }

  return {
    formulario: formularioEfectivo,
    setFormulario,
    puntosVentaDelFormulario,
    guardando,
    guardandoRef,
    error,
    disparoDeError,
    revisionDePendientes,
    releerPendientes: () => setRevisionDePendientes((n) => n + 1),
    fechaMaxima: fechaDeHoy(),
    aplicarCatalogos,
    registrar,
    olvidarError: () => setError(''),
    descartar: () => {
      limpiarFormulario()
      setError('')
    },
  }
}
