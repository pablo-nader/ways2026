import { ErrorApi } from '../../api/cliente'
import { nuevaClaveDeIdempotencia } from '../ordenesDeCompra/loteRecurrente'

/**
 * Claves de idempotencia de las altas de pago: administración (`POST /api/pagos/administracion`) y personal
 * (`POST /api/personal/{id}/pagos` y `POST /api/pos/personal/{id}/pagos`). Hay una pendiente por tenant, usuario y
 * destino: el proveedor (o ninguno), o el empleado en cada una de sus dos rutas, porque el servidor rechaza en una la
 * clave usada en la otra. Es la misma desde todas las puertas del alta que comparten destino; ni la empresa ni el punto
 * de venta forman parte de él. Viven fuera de React: sobreviven a cerrar la ventana y cambiar de pantalla, y a recargar
 * la pestaña si `sessionStorage` está disponible.
 * Una clave se suelta únicamente cuando el servidor muestra que ya la usó (201, 200 `repetido` o
 * `clave_de_idempotencia_reutilizada`). Tras cualquier otro rechazo se conserva: un intento fallido no la toma.
 * La entrada guarda la clave sola o, si se creó dentro de un turno de caja, `clave|idTurno`: el turno es el de la
 * creación y los reintentos no lo cambian.
 */
export type DestinoDelAlta = { idTenant: number | null; idUsuario: number | null } & (
  | { idProveedor: number | null }
  | { rutaDePersonal: 'personal' | 'pos-personal'; idPersonal: number }
)

const enMemoria = new Map<string, string>()

function entradaDe(destino: DestinoDelAlta): string {
  const deQuien =
    'rutaDePersonal' in destino ? `${destino.rutaDePersonal}:${destino.idPersonal}` : `${destino.idProveedor ?? 'sin-proveedor'}`
  return `ways.pagos.claveDeAlta:${destino.idTenant ?? '-'}:${destino.idUsuario ?? '-'}:${deQuien}`
}

/** `sessionStorage` puede estar bloqueado: la copia en memoria es la que vale. */
function conAlmacen<T>(accion: (almacen: Storage) => T): T | null {
  try {
    return accion(sessionStorage)
  } catch {
    return null
  }
}

const guardadoEn = (entrada: string) => enMemoria.get(entrada) ?? conAlmacen((a) => a.getItem(entrada))

function olvidar(entrada: string): void {
  enMemoria.delete(entrada)
  conAlmacen((a) => a.removeItem(entrada))
}

function pendienteDelProximoEnvio(destino: DestinoDelAlta, idTurno?: number) {
  const entrada = entradaDe(destino)
  const nueva = () => (idTurno === undefined ? nuevaClaveDeIdempotencia() : `${nuevaClaveDeIdempotencia()}|${idTurno}`)
  const guardado = guardadoEn(entrada) ?? nueva()
  enMemoria.set(entrada, guardado)
  conAlmacen((a) => a.setItem(entrada, guardado))
  const [clave, turno] = guardado.split('|')
  return { clave, idTurnoDeOrigen: turno === undefined ? null : Number(turno) }
}

export function claveDelProximoEnvio(destino: DestinoDelAlta): string {
  return pendienteDelProximoEnvio(destino).clave
}

/** Una respuesta tardía de una clave anterior no suelta la que está en uso. */
export function retirarClave(destino: DestinoDelAlta, clave: string): void {
  const entrada = entradaDe(destino)
  if (guardadoEn(entrada)?.split('|')[0] === clave) olvidar(entrada)
}

export type ResultadoDelEnvio = 'creado' | 'repetido' | 'claveUsada'

/**
 * Envía un alta con la clave pendiente del destino y la suelta según la respuesta. Cualquier otro fallo se propaga con
 * la clave intacta. No reintenta. `enviar` recibe además el turno en que se creó la clave, o `null` si no se guardó.
 */
export async function enviarConClave(
  destino: DestinoDelAlta,
  enviar: (clave: string, idTurnoDeOrigen: number | null) => Promise<{ repetido?: boolean | null } | null | undefined>,
  idTurno?: number,
): Promise<ResultadoDelEnvio> {
  const { clave, idTurnoDeOrigen } = pendienteDelProximoEnvio(destino, idTurno)
  try {
    const respuesta = await enviar(clave, idTurnoDeOrigen)
    retirarClave(destino, clave)
    return respuesta?.repetido === true ? 'repetido' : 'creado'
  } catch (e) {
    if (!(e instanceof ErrorApi && e.estado === 409 && e.codigo === 'clave_de_idempotencia_reutilizada')) throw e
    retirarClave(destino, clave)
    return 'claveUsada'
  }
}

/** Para las pruebas: olvida las claves que pasaron por este módulo. */
export function reiniciarClaveDeAlta(): void {
  for (const entrada of [...enMemoria.keys()]) olvidar(entrada)
}
