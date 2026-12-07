/**
 * Persistencia local de las ventas en espera: un registro por punto de venta y tenant en el almacén IndexedDB del POS
 * (el mismo de la instantánea y el outbox). El registro lleva el turno en el que se pusieron en espera: un turno distinto
 * (el anterior cerró) lo descarta, así que nada de un turno viejo llega al siguiente. Nunca rechaza: un almacén caído
 * degrada a "no hay nada guardado".
 */
import type { AlmacenDeClavesMultiples } from './almacenPos'
import { ventasDeUnValorLeido, type VentaEnEspera } from './ventasEnEspera'

const PREFIJO = 'ventas-en-espera'
const VERSION = 1

type Payload = { version: typeof VERSION; idTurno: number; ventas: VentaEnEspera[] }

export type AlmacenDeVentasEnEspera = Pick<AlmacenDeClavesMultiples, 'leer' | 'escribir' | 'eliminar'>

export function prefijoDeVentasEnEspera(idTenant: number | null): string {
  return `${PREFIJO}:${idTenant ?? 'sin-tenant'}:`
}

export function claveDeVentasEnEspera(idTenant: number | null, idPuntoVenta: number): string {
  // Las ventas en espera son del turno del punto de venta del dispositivo, no de un usuario: quien releva al cajero las resuelve.
  return `${prefijoDeVentasEnEspera(idTenant)}${idPuntoVenta}`
}

// Escrituras y limpiezas de un registro viejo comparten una sola cola por almacén: una limpieza lenta nunca borra lo que se escribió después.
const colas = new WeakMap<object, Promise<unknown>>()

function enCola<T>(almacen: object, tarea: () => Promise<T>): Promise<T> {
  const resultado = (colas.get(almacen) ?? Promise.resolve()).then(tarea, tarea)
  colas.set(almacen, resultado.catch(() => undefined))
  return resultado
}

const esDeOtroTurno = (payload: Partial<Payload> | null, idTurno: number) =>
  payload !== null && typeof payload === 'object' && (payload.version !== VERSION || payload.idTurno !== idTurno)

export async function leerVentasEnEspera(almacen: AlmacenDeVentasEnEspera, clave: string, idTurno: number): Promise<VentaEnEspera[]> {
  const payload = await almacen.leer<Partial<Payload>>(clave)
  if (payload === null || typeof payload !== 'object') return []
  if (esDeOtroTurno(payload, idTurno)) {
    // Se vuelve a leer dentro de la cola: si mientras tanto se escribió un registro vigente, no se borra.
    await enCola(almacen, async () => {
      if (esDeOtroTurno(await almacen.leer<Partial<Payload>>(clave), idTurno)) await almacen.eliminar(clave)
    })
    return []
  }
  return ventasDeUnValorLeido(payload.ventas)
}

/** `true` si algún punto de venta del tenant tiene ventas en espera de ese turno. */
export async function hayVentasEnEsperaDelTurno(almacen: Pick<AlmacenDeClavesMultiples, 'leerPrefijo'>, idTenant: number | null, idTurno: number): Promise<boolean> {
  const entradas = await almacen.leerPrefijo<Partial<Payload>>(prefijoDeVentasEnEspera(idTenant))
  return entradas.some((e) => e.valor?.version === VERSION && e.valor.idTurno === idTurno && ventasDeUnValorLeido(e.valor.ventas).length > 0)
}

/** Sin ventas borra el registro. `true` si quedó guardado. */
export async function guardarVentasEnEspera(
  almacen: AlmacenDeVentasEnEspera,
  clave: string,
  idTurno: number,
  ventas: readonly VentaEnEspera[],
): Promise<boolean> {
  const payload: Payload = { version: VERSION, idTurno, ventas: [...ventas] }
  return enCola(almacen, () => (ventas.length === 0 ? almacen.eliminar(clave) : almacen.escribir(clave, payload)))
}
