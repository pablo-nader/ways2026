import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claveDelProximoEnvio, reiniciarClaveDeAlta, retirarClave } from './claveDeAlta'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ALMACEN = 'ways.pagos.claveDeAlta'

beforeEach(() => reiniciarClaveDeAlta())
afterEach(() => vi.restoreAllMocks())

describe('clave de idempotencia del alta de pago', () => {
  it('es un GUID y se repite hasta que se la retira', () => {
    const primera = claveDelProximoEnvio()

    expect(primera).toMatch(GUID)
    expect(claveDelProximoEnvio()).toBe(primera)

    retirarClave(primera)

    expect(claveDelProximoEnvio()).not.toBe(primera)
  })

  it('retirar una clave anterior no se lleva la que está en uso', () => {
    const vieja = claveDelProximoEnvio()
    retirarClave(vieja)
    const nueva = claveDelProximoEnvio()

    retirarClave(vieja)

    expect(claveDelProximoEnvio()).toBe(nueva)
  })

  it('queda guardada en la pestaña y se borra al retirarla', () => {
    const clave = claveDelProximoEnvio()

    expect(sessionStorage.getItem(ALMACEN)).toBe(clave)
    retirarClave(clave)
    expect(sessionStorage.getItem(ALMACEN)).toBeNull()
  })

  it('tras recargar la página toma la que estaba guardada', () => {
    sessionStorage.setItem(ALMACEN, '11111111-2222-4333-8444-555555555555')

    expect(claveDelProximoEnvio()).toBe('11111111-2222-4333-8444-555555555555')
  })

  it('sin almacenamiento disponible se conserva en memoria', () => {
    const falla = () => {
      throw new Error('bloqueado')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(falla)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(falla)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(falla)

    const primera = claveDelProximoEnvio()

    expect(claveDelProximoEnvio()).toBe(primera)
    retirarClave(primera)
    expect(claveDelProximoEnvio()).not.toBe(primera)
  })
})
