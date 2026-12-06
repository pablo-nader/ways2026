import { describe, expect, it } from 'vitest'
import { estadoDeSincronizacion, formatearHaceCuanto, pendientesSinSincronizar, UMBRAL_DE_ATRASO_EN_MS } from './estadoDeSincronizacion'

const AHORA = new Date('2026-12-06T12:00:00.000Z')
const haceMs = (ms: number) => new Date(AHORA.getTime() - ms).toISOString()
const MIN = 60_000

describe('formatearHaceCuanto', () => {
  it.each([
    [0, 'hace menos de 1 min'],
    [59_999, 'hace menos de 1 min'],
    [MIN, 'hace 1 min'],
    [5 * MIN, 'hace 5 min'],
    [59 * MIN + 59_000, 'hace 59 min'],
    [60 * MIN, 'hace 1 h'],
    [150 * MIN, 'hace 2 h'],
    [-5 * MIN, 'hace menos de 1 min'],
  ])('%i ms atrás -> %s', (ms, esperado) => {
    expect(formatearHaceCuanto(haceMs(ms), AHORA)).toBe(esperado)
  })
})

describe('estadoDeSincronizacion', () => {
  const calcular = (ultimaMs: number | null, pendientes: number, enLinea: boolean) =>
    estadoDeSincronizacion({ ultimaEn: ultimaMs === null ? null : haceMs(ultimaMs), pendientes, enLinea, ahora: AHORA })

  it('al día: reciente, sin pendientes y en línea', () => {
    expect(calcular(2 * MIN, 0, true)).toEqual({ tipo: 'ok', pendientes: 0, descripcion: 'Última sincronización hace 2 min' })
  })

  it('el límite de 5 minutos sigue al día y un milisegundo más es atrasado', () => {
    expect(calcular(UMBRAL_DE_ATRASO_EN_MS, 0, true).tipo).toBe('ok')
    expect(calcular(UMBRAL_DE_ATRASO_EN_MS + 1, 0, true).tipo).toBe('atrasado')
  })

  it('atrasado: más de 5 minutos, sin sufijo de ventas', () => {
    expect(calcular(12 * MIN, 0, true)).toEqual({ tipo: 'atrasado', pendientes: 0, descripcion: 'Última sincronización hace 12 min' })
    expect(calcular(3 * 60 * MIN, 0, true).descripcion).toBe('Última sincronización hace 3 h')
  })

  it('pendientes: gana sobre el atraso y suma la cantidad, aun con sincronización reciente', () => {
    expect(calcular(7 * MIN, 3, true)).toEqual({
      tipo: 'pendientes',
      pendientes: 3,
      descripcion: 'Última sincronización hace 7 min · 3 ventas sin sincronizar',
    })
    expect(calcular(MIN, 1, true)).toEqual({
      tipo: 'pendientes',
      pendientes: 1,
      descripcion: 'Última sincronización hace 1 min · 1 venta sin sincronizar',
    })
  })

  it('sin conexión: gana sobre pendientes y atraso', () => {
    expect(calcular(25 * MIN, 3, false)).toEqual({
      tipo: 'offline',
      pendientes: 3,
      descripcion: 'Sin conexión · última sincronización hace 25 min · 3 ventas sin sincronizar',
    })
    expect(calcular(MIN, 0, false)).toEqual({ tipo: 'offline', pendientes: 0, descripcion: 'Sin conexión · última sincronización hace 1 min' })
  })

  it('nunca sincronizó: atrasado en línea, pendientes con ventas, offline sin conexión', () => {
    expect(calcular(null, 0, true)).toEqual({ tipo: 'atrasado', pendientes: 0, descripcion: 'Sin sincronizar todavía' })
    expect(calcular(null, 2, true)).toEqual({ tipo: 'pendientes', pendientes: 2, descripcion: 'Sin sincronizar todavía · 2 ventas sin sincronizar' })
    expect(calcular(null, 0, false)).toEqual({ tipo: 'offline', pendientes: 0, descripcion: 'Sin conexión · sin sincronizar todavía' })
  })

  it('una cantidad negativa o fraccionaria se normaliza', () => {
    expect(calcular(MIN, -4, true).tipo).toBe('ok')
    expect(calcular(MIN, 2.9, true).pendientes).toBe(2)
  })

  it('un reloj atrasado (última sincronización en el futuro) cuenta como al día', () => {
    expect(calcular(-10 * MIN, 0, true)).toEqual({ tipo: 'ok', pendientes: 0, descripcion: 'Última sincronización hace menos de 1 min' })
  })
})

describe('pendientesSinSincronizar', () => {
  it('suma la cola de salida y las ventas rechazadas, sin contar dos veces', () => {
    expect(pendientesSinSincronizar(0, 0)).toBe(0)
    expect(pendientesSinSincronizar(3, 0)).toBe(3)
    expect(pendientesSinSincronizar(0, 2)).toBe(2)
    expect(pendientesSinSincronizar(3, 2)).toBe(5)
  })
})
