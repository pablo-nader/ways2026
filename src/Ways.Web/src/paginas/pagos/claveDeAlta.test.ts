import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claveDelProximoEnvio, reiniciarClaveDeAlta, retirarClave, type DestinoDelAlta } from './claveDeAlta'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const destino: DestinoDelAlta = { idTenant: 1, idUsuario: 9, idProveedor: 4 }
const ALMACEN = 'ways.pagos.claveDeAlta:1:9:4'

beforeEach(() => reiniciarClaveDeAlta())
afterEach(() => vi.restoreAllMocks())

describe('clave de idempotencia del alta de pago', () => {
  it('es un GUID y se repite hasta que se la retira', () => {
    const primera = claveDelProximoEnvio(destino)

    expect(primera).toMatch(GUID)
    expect(claveDelProximoEnvio({ ...destino })).toBe(primera)

    retirarClave(destino, primera)

    expect(claveDelProximoEnvio(destino)).not.toBe(primera)
  })

  it('retirar una clave anterior no se lleva la que está en uso', () => {
    const vieja = claveDelProximoEnvio(destino)
    retirarClave(destino, vieja)
    const nueva = claveDelProximoEnvio(destino)

    retirarClave(destino, vieja)

    expect(claveDelProximoEnvio(destino)).toBe(nueva)
  })

  it.each([
    ['otro proveedor', { idProveedor: 5 }],
    ['ningún proveedor', { idProveedor: null }],
    ['otro tenant', { idTenant: 2 }],
    ['otro usuario', { idUsuario: 10 }],
  ])('%s tiene su propia clave, y retirarla no suelta la primera', (_caso, cambio) => {
    const primera = claveDelProximoEnvio(destino)
    const otro = { ...destino, ...cambio }

    const segunda = claveDelProximoEnvio(otro)

    expect(segunda).not.toBe(primera)
    expect(claveDelProximoEnvio(destino)).toBe(primera)
    retirarClave(otro, segunda)
    expect(claveDelProximoEnvio(destino)).toBe(primera)
    expect(claveDelProximoEnvio(otro)).not.toBe(segunda)
  })

  it('queda guardada en la pestaña y se borra al retirarla', () => {
    const clave = claveDelProximoEnvio(destino)

    expect(sessionStorage.getItem(ALMACEN)).toBe(clave)
    retirarClave(destino, clave)
    expect(sessionStorage.getItem(ALMACEN)).toBeNull()
  })

  it('tras recargar la página toma la que estaba guardada', () => {
    sessionStorage.setItem(ALMACEN, '11111111-2222-4333-8444-555555555555')

    expect(claveDelProximoEnvio(destino)).toBe('11111111-2222-4333-8444-555555555555')
  })

  it('sin almacenamiento disponible se conserva en memoria', () => {
    const falla = () => {
      throw new Error('bloqueado')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(falla)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(falla)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(falla)

    const primera = claveDelProximoEnvio(destino)

    expect(claveDelProximoEnvio(destino)).toBe(primera)
    retirarClave(destino, primera)
    expect(claveDelProximoEnvio(destino)).not.toBe(primera)
  })
})
