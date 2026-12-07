import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAVE_PUNTO_VENTA_DE_SESION,
  claveDePuntoVenta,
  guardarPuntoVentaDeSesion,
  leerPuntoVentaDeSesion,
  olvidarPuntoVentaDeSesion,
} from './almacenDePuntoVenta'

describe('almacenDePuntoVenta', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('guarda el punto de venta en la clave del usuario y lo recupera', () => {
    guardarPuntoVentaDeSesion(9, 100)

    expect(localStorage.getItem(claveDePuntoVenta(9))).toBe('100')
    expect(leerPuntoVentaDeSesion(9)).toBe(100)
  })

  it('cada usuario conserva su propia elección', () => {
    guardarPuntoVentaDeSesion(9, 100)
    guardarPuntoVentaDeSesion(10, 101)

    expect(leerPuntoVentaDeSesion(9)).toBe(100)
    expect(leerPuntoVentaDeSesion(10)).toBe(101)
  })

  it('recupera la elección guardada con el formato anterior, solo para su usuario', () => {
    localStorage.setItem(CLAVE_PUNTO_VENTA_DE_SESION, JSON.stringify({ idUsuario: 9, idPuntoVenta: 100 }))

    expect(leerPuntoVentaDeSesion(9)).toBe(100)
    expect(leerPuntoVentaDeSesion(10)).toBeNull()
  })

  it('la clave del usuario manda sobre el formato anterior', () => {
    localStorage.setItem(CLAVE_PUNTO_VENTA_DE_SESION, JSON.stringify({ idUsuario: 9, idPuntoVenta: 100 }))
    guardarPuntoVentaDeSesion(9, 101)

    expect(leerPuntoVentaDeSesion(9)).toBe(101)
  })

  it('otro usuario no hereda la elección', () => {
    guardarPuntoVentaDeSesion(9, 100)

    expect(leerPuntoVentaDeSesion(10)).toBeNull()
  })

  it('devuelve null cuando no hay nada guardado', () => {
    expect(leerPuntoVentaDeSesion(9)).toBeNull()
  })

  it('devuelve null ante un JSON ilegible', () => {
    localStorage.setItem(CLAVE_PUNTO_VENTA_DE_SESION, '{no es json')

    expect(leerPuntoVentaDeSesion(9)).toBeNull()
  })

  it('devuelve null cuando lo guardado no es un objeto', () => {
    localStorage.setItem(CLAVE_PUNTO_VENTA_DE_SESION, 'null')

    expect(leerPuntoVentaDeSesion(9)).toBeNull()
  })

  it('devuelve null cuando la clave del usuario no guarda un número', () => {
    localStorage.setItem(claveDePuntoVenta(9), '"100"')

    expect(leerPuntoVentaDeSesion(9)).toBeNull()
  })

  it('devuelve null cuando el id guardado no es numérico', () => {
    localStorage.setItem(CLAVE_PUNTO_VENTA_DE_SESION, JSON.stringify({ idUsuario: 9, idPuntoVenta: '100' }))

    expect(leerPuntoVentaDeSesion(9)).toBeNull()
  })

  it('olvidar borra solo la elección de ese usuario', () => {
    guardarPuntoVentaDeSesion(9, 100)
    guardarPuntoVentaDeSesion(10, 101)
    olvidarPuntoVentaDeSesion(9)

    expect(leerPuntoVentaDeSesion(9)).toBeNull()
    expect(leerPuntoVentaDeSesion(10)).toBe(101)
  })

  it.each([
    [9, null],
    [10, 100],
  ])('olvidar borra el formato anterior solo si es del usuario %s', (idUsuario, esperado) => {
    localStorage.setItem(CLAVE_PUNTO_VENTA_DE_SESION, JSON.stringify({ idUsuario: 9, idPuntoVenta: 100 }))

    olvidarPuntoVentaDeSesion(idUsuario)

    expect(leerPuntoVentaDeSesion(9)).toBe(esperado)
  })

  it('no propaga cuando el almacenamiento no está disponible', () => {
    const sinAlmacenamiento = () => {
      throw new Error('sin almacenamiento')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(sinAlmacenamiento)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(sinAlmacenamiento)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(sinAlmacenamiento)

    expect(() => guardarPuntoVentaDeSesion(9, 100)).not.toThrow()
    expect(leerPuntoVentaDeSesion(9)).toBeNull()
    expect(() => olvidarPuntoVentaDeSesion(9)).not.toThrow()
  })
})
