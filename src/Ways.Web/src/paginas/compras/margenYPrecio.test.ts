import { describe, expect, it } from 'vitest'
import {
  aplicarCifraDePrecio,
  costoBaseDelMargen,
  margenDesdePrecio,
  precioDesdeMargen,
  recalcularPorCambioDeBase,
  type CifrasDePrecio,
  type ContextoDePrecio,
} from './margenYPrecio'

const CON_IVA: ContextoDePrecio = { costoIncluyeIva: true, porcentajeIva: 21 }
const SIN_IVA: ContextoDePrecio = { costoIncluyeIva: false, porcentajeIva: 21 }
const vacias: CifrasDePrecio = { costo: null, margen: null, precio: null }

describe('costoBaseDelMargen', () => {
  it('con el costo ya con IVA es el costo tal cual', () => {
    expect(costoBaseDelMargen(100, CON_IVA)).toBe(100)
  })

  it('con el costo sin IVA le suma la alícuota', () => {
    expect(costoBaseDelMargen(100, SIN_IVA)).toBe(121)
  })

  it('sin costo, o con un costo sin IVA y sin alícuota, no hay base', () => {
    expect(costoBaseDelMargen(null, CON_IVA)).toBeNull()
    expect(costoBaseDelMargen(100, { costoIncluyeIva: false, porcentajeIva: null })).toBeNull()
  })
})

describe('precioDesdeMargen y margenDesdePrecio', () => {
  it('el precio es costo × (1 + margen / 100) a 2 decimales, mitad lejos de cero', () => {
    expect(precioDesdeMargen(100, 30)).toBe(130)
    expect(precioDesdeMargen(80.5, 10)).toBe(88.55)
    // 0,7 × 1,15 es 0,805 exacto: sube a 0,81 aunque el flotante diga 0,8049999…
    expect(precioDesdeMargen(0.7, 15)).toBe(0.81)
  })

  it('el margen es la inversa, a 2 decimales', () => {
    expect(margenDesdePrecio(100, 130)).toBe(30)
    expect(margenDesdePrecio(80.5, 88.55)).toBe(10)
    expect(margenDesdePrecio(3, 4)).toBe(33.33)
  })

  it('un precio por debajo del costo da un margen negativo', () => {
    expect(margenDesdePrecio(100, 80)).toBe(-20)
  })
})

describe('aplicarCifraDePrecio', () => {
  it('editar el costo con margen recalcula el precio', () => {
    const r = aplicarCifraDePrecio({ costo: 100, margen: 30, precio: 130 }, 'costo', 200, CON_IVA)
    expect(r).toEqual({ costo: 200, margen: 30, precio: 260 })
  })

  it('editar el margen recalcula el precio sobre la base con IVA', () => {
    const r = aplicarCifraDePrecio({ costo: 100, margen: null, precio: null }, 'margen', 50, SIN_IVA)
    expect(r).toEqual({ costo: 100, margen: 50, precio: 181.5, tipeada: 'margen' })
  })

  it('editar el precio recalcula el margen y deja el precio tipeado intacto', () => {
    const r = aplicarCifraDePrecio({ costo: 3, margen: null, precio: null }, 'precio', 4, CON_IVA)
    expect(r).toEqual({ costo: 3, margen: 33.33, precio: 4, tipeada: 'precio' })
  })

  it('editar el costo sin margen pero con precio deriva el margen del precio', () => {
    const r = aplicarCifraDePrecio({ costo: null, margen: null, precio: 150 }, 'costo', 100, CON_IVA)
    expect(r).toEqual({ costo: 100, margen: 50, precio: 150 })
  })

  it('un valor repetido no cambia nada: el campo vuelve a emitir al perder el foco y no debe pisar el precio tipeado', () => {
    const costoOtro: CifrasDePrecio = { costo: 7, margen: 33.33, precio: 9.33 }
    expect(aplicarCifraDePrecio(costoOtro, 'precio', 9.33, CON_IVA)).toBe(costoOtro)
    expect(aplicarCifraDePrecio(costoOtro, 'margen', 33.33, CON_IVA)).toBe(costoOtro)
    expect(aplicarCifraDePrecio(costoOtro, 'costo', 7, CON_IVA)).toBe(costoOtro)
  })

  it('vaciar el precio vacía el margen; vaciar el margen o el costo no borra el precio', () => {
    expect(aplicarCifraDePrecio({ costo: 100, margen: 30, precio: 130 }, 'precio', null, CON_IVA)).toEqual({
      costo: 100,
      margen: null,
      precio: null,
    })
    expect(aplicarCifraDePrecio({ costo: 100, margen: 30, precio: 130 }, 'margen', null, CON_IVA)).toEqual({
      costo: 100,
      margen: null,
      precio: 130,
    })
    expect(aplicarCifraDePrecio({ costo: 100, margen: 30, precio: 130 }, 'costo', null, CON_IVA)).toEqual({
      costo: null,
      margen: 30,
      precio: 130,
    })
  })

  it('sin base (costo sin IVA y sin alícuota) cada cifra queda como se tipeó', () => {
    const sinAlicuota: ContextoDePrecio = { costoIncluyeIva: false, porcentajeIva: null }
    expect(aplicarCifraDePrecio({ costo: 100, margen: null, precio: null }, 'margen', 30, sinAlicuota)).toEqual({
      costo: 100,
      margen: 30,
      precio: null,
      tipeada: 'margen',
    })
    expect(aplicarCifraDePrecio({ costo: 100, margen: null, precio: null }, 'precio', 150, sinAlicuota)).toEqual({
      costo: 100,
      margen: null,
      precio: 150,
      tipeada: 'precio',
    })
  })

  it('con costo 0 no hay margen que calcular y el precio no se divide por cero', () => {
    expect(aplicarCifraDePrecio({ costo: 0, margen: null, precio: null }, 'precio', 10, CON_IVA)).toEqual({
      costo: 0,
      margen: null,
      precio: 10,
      tipeada: 'precio',
    })
  })

  it('arrancar sin nada y tipear el costo no inventa margen ni precio', () => {
    expect(aplicarCifraDePrecio(vacias, 'costo', 100, CON_IVA)).toEqual({ costo: 100, margen: null, precio: null })
  })
})

describe('recalcularPorCambioDeBase', () => {
  it('al cambiar la alícuota con un costo sin IVA, el precio sigue al margen sobre la base nueva', () => {
    const antes: CifrasDePrecio = { costo: 100, margen: 50, precio: 181.5 }
    expect(recalcularPorCambioDeBase(antes, { costoIncluyeIva: false, porcentajeIva: 10.5 })).toEqual({
      costo: 100,
      margen: 50,
      precio: 165.75,
    })
  })

  it('sin margen pero con precio, el margen sigue al precio', () => {
    expect(recalcularPorCambioDeBase({ costo: 100, margen: null, precio: 121 }, SIN_IVA)).toEqual({
      costo: 100,
      margen: 0,
      precio: 121,
    })
  })

  it('sin base devuelve las cifras tal cual', () => {
    const cifras: CifrasDePrecio = { costo: 100, margen: 30, precio: 130 }
    expect(recalcularPorCambioDeBase(cifras, { costoIncluyeIva: false, porcentajeIva: null })).toBe(cifras)
  })
})

describe('la última cifra tipeada manda en cada recálculo', () => {
  const sinIva = (porcentajeIva: number): ContextoDePrecio => ({ costoIncluyeIva: false, porcentajeIva })

  it('un precio tipeado no cambia al cambiar el IVA: el margen se rehace desde el precio, no al revés', () => {
    const tipeado = aplicarCifraDePrecio({ costo: 10000, margen: null, precio: null }, 'precio', 13333.33, sinIva(21))
    expect(tipeado.precio).toBe(13333.33)

    const conOtroIva = recalcularPorCambioDeBase(tipeado, sinIva(10.5), sinIva(21))

    expect(conOtroIva.precio).toBe(13333.33)
    expect(conOtroIva.margen).toBe(margenDesdePrecio(11050, 13333.33))
  })

  it('un precio tipeado no cambia al cambiar el costo: el margen se rehace desde el precio', () => {
    const tipeado = aplicarCifraDePrecio({ costo: 3, margen: null, precio: null }, 'precio', 4, CON_IVA)

    const conOtroCosto = aplicarCifraDePrecio(tipeado, 'costo', 3.01, CON_IVA)

    expect(conOtroCosto).toMatchObject({ costo: 3.01, precio: 4, margen: margenDesdePrecio(3.01, 4) })
  })

  it('un margen tipeado sigue siendo el que manda: cambiar el costo mueve el precio y deja el margen', () => {
    const tipeado = aplicarCifraDePrecio({ costo: 100, margen: null, precio: null }, 'margen', 33.33, CON_IVA)

    const conOtroCosto = aplicarCifraDePrecio(tipeado, 'costo', 300, CON_IVA)

    expect(conOtroCosto).toMatchObject({ costo: 300, margen: 33.33, precio: precioDesdeMargen(300, 33.33) })
  })

  it('tipear el margen después del precio vuelve a mandar al margen', () => {
    const conPrecio = aplicarCifraDePrecio({ costo: 100, margen: null, precio: null }, 'precio', 133.33, CON_IVA)
    const conMargen = aplicarCifraDePrecio(conPrecio, 'margen', 20, CON_IVA)

    expect(aplicarCifraDePrecio(conMargen, 'costo', 200, CON_IVA)).toMatchObject({ margen: 20, precio: 240 })
  })

  it('si la base no cambió no se recalcula nada: el IVA no entra en un costo que ya lo trae', () => {
    const tipeado = aplicarCifraDePrecio({ costo: 10000, margen: null, precio: null }, 'precio', 13333.33, CON_IVA)

    const conOtroIva = recalcularPorCambioDeBase(tipeado, { costoIncluyeIva: true, porcentajeIva: 10.5 }, CON_IVA)

    expect(conOtroIva).toBe(tipeado)
  })
})
