import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { LineaCarrito } from '../api/carrito'
import { crearAlmacenIndexedDb } from './almacenPos'
import { claveDeVentasEnEspera, guardarVentasEnEspera, leerVentasEnEspera } from './almacenDeVentasEnEspera'
import type { VentaEnEspera } from './ventasEnEspera'

const linea: LineaCarrito = { idLinea: 'l1', idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca', codigoBarra: null, acumulaEnVenta: true, cantidad: 2, ajusteManualPorcentaje: -10 }
const venta = (id: string): VentaEnEspera => ({ id, puestaEn: '2026-12-06T12:00:00.000Z', lineas: [linea], cliente: null, conEnvio: true, total: 180 })

function borrarBase(): Promise<void> {
  return new Promise((resolver) => {
    const solicitud = indexedDB.deleteDatabase('ways-pos-offline')
    solicitud.onsuccess = solicitud.onerror = solicitud.onblocked = () => resolver()
  })
}

beforeEach(borrarBase)

describe('almacenDeVentasEnEspera', () => {
  const clave = claveDeVentasEnEspera(1, 7)

  it('guarda y lee las ventas del mismo turno sin perder líneas, ajustes ni envío', async () => {
    const almacen = crearAlmacenIndexedDb()
    await guardarVentasEnEspera(almacen, clave, 900, [venta('a'), venta('b')])

    expect(await leerVentasEnEspera(crearAlmacenIndexedDb(), clave, 900)).toEqual([venta('a'), venta('b')])
  })

  it('un turno distinto (el anterior cerró) no ve nada y el registro viejo se borra', async () => {
    const almacen = crearAlmacenIndexedDb()
    await guardarVentasEnEspera(almacen, clave, 900, [venta('a')])

    expect(await leerVentasEnEspera(almacen, clave, 901)).toEqual([])
    expect(await almacen.leer(clave)).toBeNull()
  })

  it('guardar una lista vacía borra el registro', async () => {
    const almacen = crearAlmacenIndexedDb()
    await guardarVentasEnEspera(almacen, clave, 900, [venta('a')])
    await guardarVentasEnEspera(almacen, clave, 900, [])

    expect(await almacen.leer(clave)).toBeNull()
  })

  it('cada punto de venta y cada tenant tiene su propio registro', async () => {
    const almacen = crearAlmacenIndexedDb()
    await guardarVentasEnEspera(almacen, claveDeVentasEnEspera(1, 7), 900, [venta('a')])

    expect(await leerVentasEnEspera(almacen, claveDeVentasEnEspera(1, 8), 900)).toEqual([])
    expect(await leerVentasEnEspera(almacen, claveDeVentasEnEspera(2, 7), 900)).toEqual([])
    expect(claveDeVentasEnEspera(null, 7)).toBe('ventas-en-espera:sin-tenant:7')
  })

  it('un registro con otra forma se ignora y se descarta', async () => {
    const almacen = crearAlmacenIndexedDb()
    await almacen.escribir(clave, { version: 99, idTurno: 900, ventas: [venta('a')] })

    expect(await leerVentasEnEspera(almacen, clave, 900)).toEqual([])
    expect(await almacen.leer(clave)).toBeNull()
  })

  it('sin registro lee vacío', async () => {
    expect(await leerVentasEnEspera(crearAlmacenIndexedDb(), clave, 900)).toEqual([])
  })
})
