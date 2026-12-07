import { nuevaClaveDeIdempotencia } from '../ordenesDeCompra/loteRecurrente'

/**
 * Clave de idempotencia del alta de pago de administración (`POST /api/pagos/administracion`). Hay una sola para todas
 * las puertas del alta y vive fuera de React: sobrevive a cerrar la ventana y cambiar de pantalla, y a recargar la
 * pestaña si `sessionStorage` está disponible.
 * Se suelta únicamente cuando el servidor muestra que ya la usó (201, 200 `repetido` o
 * `clave_de_idempotencia_reutilizada`). Tras cualquier otro rechazo se conserva: un intento fallido no la toma.
 */
const ALMACEN = 'ways.pagos.claveDeAlta'

let enMemoria: string | null = null

/** `sessionStorage` puede estar bloqueado: la copia en memoria es la que vale. */
function conAlmacen<T>(accion: (almacen: Storage) => T): T | null {
  try {
    return accion(sessionStorage)
  } catch {
    return null
  }
}

const claveVigente = () => enMemoria ?? conAlmacen((a) => a.getItem(ALMACEN))

export function claveDelProximoEnvio(): string {
  const clave = claveVigente() ?? nuevaClaveDeIdempotencia()
  enMemoria = clave
  conAlmacen((a) => a.setItem(ALMACEN, clave))
  return clave
}

/** Una respuesta tardía de una clave anterior no suelta la que está en uso. */
export function retirarClave(clave: string): void {
  if (claveVigente() !== clave) return
  reiniciarClaveDeAlta()
}

export function reiniciarClaveDeAlta(): void {
  enMemoria = null
  conAlmacen((a) => a.removeItem(ALMACEN))
}
