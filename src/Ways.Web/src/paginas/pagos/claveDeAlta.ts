import { nuevaClaveDeIdempotencia } from '../ordenesDeCompra/loteRecurrente'

/**
 * Claves de idempotencia del alta de pago de administración (`POST /api/pagos/administracion`). Hay una pendiente por
 * tenant, usuario y destino (el proveedor, o ninguno), la misma desde todas las puertas del alta. La empresa no forma
 * parte del destino. Viven fuera de React: sobreviven a cerrar la ventana y cambiar de pantalla, y a recargar la
 * pestaña si `sessionStorage` está disponible.
 * Una clave se suelta únicamente cuando el servidor muestra que ya la usó (201, 200 `repetido` o
 * `clave_de_idempotencia_reutilizada`). Tras cualquier otro rechazo se conserva: un intento fallido no la toma.
 */
export type DestinoDelAlta = { idTenant: number | null; idUsuario: number | null; idProveedor: number | null }

const enMemoria = new Map<string, string>()

const entradaDe = ({ idTenant, idUsuario, idProveedor }: DestinoDelAlta) =>
  `ways.pagos.claveDeAlta:${idTenant ?? '-'}:${idUsuario ?? '-'}:${idProveedor ?? 'sin-proveedor'}`

/** `sessionStorage` puede estar bloqueado: la copia en memoria es la que vale. */
function conAlmacen<T>(accion: (almacen: Storage) => T): T | null {
  try {
    return accion(sessionStorage)
  } catch {
    return null
  }
}

const claveVigente = (entrada: string) => enMemoria.get(entrada) ?? conAlmacen((a) => a.getItem(entrada))

function olvidar(entrada: string): void {
  enMemoria.delete(entrada)
  conAlmacen((a) => a.removeItem(entrada))
}

export function claveDelProximoEnvio(destino: DestinoDelAlta): string {
  const entrada = entradaDe(destino)
  const clave = claveVigente(entrada) ?? nuevaClaveDeIdempotencia()
  enMemoria.set(entrada, clave)
  conAlmacen((a) => a.setItem(entrada, clave))
  return clave
}

/** Una respuesta tardía de una clave anterior no suelta la que está en uso. */
export function retirarClave(destino: DestinoDelAlta, clave: string): void {
  const entrada = entradaDe(destino)
  if (claveVigente(entrada) === clave) olvidar(entrada)
}

/** Para las pruebas: olvida las claves que pasaron por este módulo. */
export function reiniciarClaveDeAlta(): void {
  for (const entrada of [...enMemoria.keys()]) olvidar(entrada)
}
