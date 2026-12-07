import { describe, expect, it } from 'vitest'
import { errorDeCuit, esCuitValido } from './cuit'

// Los mismos casos que `ValidadorDeCuitTests` del dominio.
describe('esCuitValido', () => {
  it.each(['20123456786', '20-12345678-6', ' 30 71234567 1 ', '30712345689'])('%s tiene su dígito verificador', (texto) => {
    expect(esCuitValido(texto)).toBe(true)
  })

  it.each(['20000003000', '20000006009'])('%s: el resto 11 vale 0 y el resto 10 vale 9', (texto) => {
    expect(esCuitValido(texto)).toBe(true)
  })

  it.each(['20123456780', '20-12345678-9', '20000003001', '20000006000', '20000006008'])(
    '%s no coincide con su verificador',
    (texto) => {
      expect(esCuitValido(texto)).toBe(false)
    },
  )

  it.each(['', '2012345678', '201234567860', '20-12345678'])('"%s" no tiene once dígitos', (texto) => {
    expect(esCuitValido(texto)).toBe(false)
  })
})

describe('errorDeCuit', () => {
  it('un CUIT vacío no es un error: es opcional', () => {
    expect(errorDeCuit('   ', null)).toBeNull()
  })

  it('un CUIT válido no es un error', () => {
    expect(errorDeCuit('30-71234567-1', null)).toBeNull()
  })

  it('dice cuántos dígitos hay cargados cuando no son once', () => {
    expect(errorDeCuit('30-7123', null)).toBe('Tiene que tener 11 dígitos (6 cargados).')
  })

  it('avisa del dígito verificador que no coincide', () => {
    expect(errorDeCuit('30-71234567-8', null)).toBe('El dígito verificador no coincide: revisá el número.')
  })

  it('el CUIT ya guardado, sin cambios, no se revalida', () => {
    expect(errorDeCuit('30-71234567-8', '30-71234567-8')).toBeNull()
    expect(errorDeCuit(' 123 ', '123')).toBeNull()
  })

  it('cambiar el CUIT guardado vuelve a validarlo, aunque tenga los mismos dígitos con otro formato', () => {
    expect(errorDeCuit('30712345678', '30-71234567-8')).not.toBeNull()
  })
})
