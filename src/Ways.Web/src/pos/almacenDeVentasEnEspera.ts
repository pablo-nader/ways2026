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

export function claveDeVentasEnEspera(idTenant: number | null, idPuntoVenta: number): string {
  return `${PREFIJO}:${idTenant ?? 'sin-tenant'}:${idPuntoVenta}`
}

export async function leerVentasEnEspera(almacen: AlmacenDeVentasEnEspera, clave: string, idTurno: number): Promise<VentaEnEspera[]> {
  const payload = await almacen.leer<Partial<Payload>>(clave)
  if (payload === null || typeof payload !== 'object') return []
  if (payload.version !== VERSION || payload.idTurno !== idTurno) {
    await almacen.eliminar(clave)
    return []
  }
  return ventasDeUnValorLeido(payload.ventas)
}

/** Sin ventas borra el registro. `true` si quedó guardado. */
export async function guardarVentasEnEspera(
  almacen: AlmacenDeVentasEnEspera,
  clave: string,
  idTurno: number,
  ventas: readonly VentaEnEspera[],
): Promise<boolean> {
  if (ventas.length === 0) return almacen.eliminar(clave)
  const payload: Payload = { version: VERSION, idTurno, ventas: [...ventas] }
  return almacen.escribir(clave, payload)
}
