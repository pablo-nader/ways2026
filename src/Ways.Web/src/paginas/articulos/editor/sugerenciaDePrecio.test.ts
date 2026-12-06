import { describe, expect, it } from 'vitest'
import { calcularSugerenciaDePrecio, MULTIPLO_DE_REDONDEO_POR_DEFECTO, multiploDeRedondeoDelParametro } from './sugerenciaDePrecio'

const base = { costoNominal: 1000, margenDelGrupo: 50, margenDelProveedor: 30, multiplo: 100 }

describe('calcularSugerenciaDePrecio', () => {
  it('sin costo o sin ningún margen no hay sugerencia', () => {
    expect(calcularSugerenciaDePrecio({ ...base, costoNominal: null })).toBeNull()
    expect(calcularSugerenciaDePrecio({ ...base, costoNominal: 0 })).toBeNull()
    expect(calcularSugerenciaDePrecio({ ...base, margenDelGrupo: null, margenDelProveedor: null })).toBeNull()
  })

  it('el margen del grupo gana sobre el del proveedor, aunque sea 0', () => {
    expect(calcularSugerenciaDePrecio(base)).toMatchObject({ margen: 50, origenDelMargen: 'grupo' })
    expect(calcularSugerenciaDePrecio({ ...base, margenDelGrupo: 0 })).toMatchObject({ margen: 0, origenDelMargen: 'grupo' })
    expect(calcularSugerenciaDePrecio({ ...base, margenDelGrupo: null })).toMatchObject({ margen: 30, origenDelMargen: 'proveedor' })
  })

  it('la sugerencia SIEMPRE sube al múltiplo: 2801 con múltiplo 100 es 2900', () => {
    const r = calcularSugerenciaDePrecio({ costoNominal: 2801, margenDelGrupo: 0, margenDelProveedor: null, multiplo: 100 })
    expect(r).toMatchObject({ exacto: 2801, sugerido: 2900 })
  })

  it('un exacto que ya es múltiplo queda igual', () => {
    expect(calcularSugerenciaDePrecio({ ...base, costoNominal: 2000, margenDelGrupo: 50 })).toMatchObject({ exacto: 3000, sugerido: 3000 })
  })

  it('el exacto se redondea a 2 decimales con empate hacia afuera', () => {
    // 0,7 × 1,15 es 0,805 exacto: sube a 0,81 aunque en punto flotante dé 0,8049999
    expect(calcularSugerenciaDePrecio({ costoNominal: 0.7, margenDelGrupo: 15, margenDelProveedor: null, multiplo: 0 })?.exacto).toBe(0.81)
  })

  it('con un múltiplo no positivo la sugerencia es el exacto', () => {
    expect(calcularSugerenciaDePrecio({ ...base, costoNominal: 1234.56, multiplo: 0 })).toMatchObject({ exacto: 1851.84, sugerido: 1851.84 })
  })

  it('admite múltiplos con decimales sin errores de punto flotante', () => {
    expect(calcularSugerenciaDePrecio({ costoNominal: 1000, margenDelGrupo: 0.5, margenDelProveedor: null, multiplo: 0.5 })?.sugerido).toBe(1005)
    expect(calcularSugerenciaDePrecio({ costoNominal: 1001.1, margenDelGrupo: 0, margenDelProveedor: null, multiplo: 0.1 })?.sugerido).toBe(1001.1)
  })

  it('el default declarado del múltiplo es 100', () => {
    expect(MULTIPLO_DE_REDONDEO_POR_DEFECTO).toBe(100)
  })
})

describe('multiploDeRedondeoDelParametro', () => {
  it.each([
    [null, MULTIPLO_DE_REDONDEO_POR_DEFECTO],
    [undefined, MULTIPLO_DE_REDONDEO_POR_DEFECTO],
    ['', MULTIPLO_DE_REDONDEO_POR_DEFECTO],
    ['   ', MULTIPLO_DE_REDONDEO_POR_DEFECTO],
    ['abc', MULTIPLO_DE_REDONDEO_POR_DEFECTO],
    ['-5', MULTIPLO_DE_REDONDEO_POR_DEFECTO],
    ['100', 100],
    ['100,00', 100],
    ['0', 0],
  ])('%j -> %j', (valor, esperado) => {
    expect(multiploDeRedondeoDelParametro(valor)).toBe(esperado)
  })
})
