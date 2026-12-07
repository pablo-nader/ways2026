import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import { claveDelProximoEnvio, enviarConClave, reiniciarClaveDeAlta, retirarClave, type DestinoDelAlta } from './claveDeAlta'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const destino: DestinoDelAlta = { idTenant: 1, idUsuario: 9, idProveedor: 4 }
const ALMACEN = 'ways.pagos.claveDeAlta:1:9:4'

beforeEach(() => reiniciarClaveDeAlta())
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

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

describe('clave de idempotencia del pago de personal', () => {
  const empleado: DestinoDelAlta = { idTenant: 1, idUsuario: 9, rutaDePersonal: 'personal', idPersonal: 4 }

  it.each<[string, DestinoDelAlta]>([
    ['el proveedor del mismo id', destino],
    ['la ruta del POS para el mismo empleado', { ...empleado, rutaDePersonal: 'pos-personal' }],
    ['otro empleado', { ...empleado, idPersonal: 5 }],
    ['otro tenant', { ...empleado, idTenant: 2 }],
    ['otro usuario', { ...empleado, idUsuario: 10 }],
  ])('no comparte la clave con %s', (_caso, otro) => {
    const primera = claveDelProximoEnvio(empleado)

    const segunda = claveDelProximoEnvio(otro)

    expect(segunda).not.toBe(primera)
    retirarClave(otro, segunda)
    expect(claveDelProximoEnvio(empleado)).toBe(primera)
  })

  it('sin crypto.randomUUID ni almacenamiento sigue siendo un GUID que se repite', () => {
    vi.stubGlobal('crypto', {})
    vi.stubGlobal('sessionStorage', undefined)

    const primera = claveDelProximoEnvio(empleado)

    expect(primera).toMatch(GUID)
    expect(claveDelProximoEnvio(empleado)).toBe(primera)
  })
})

describe('enviarConClave', () => {
  const delPos: DestinoDelAlta = { idTenant: 1, idUsuario: 9, rutaDePersonal: 'pos-personal', idPersonal: 4 }

  it('entrega el turno en que se creó la clave, y no el de los reintentos, también tras recargar', async () => {
    const turnos: (number | null)[] = []
    const perdido = (_clave: string, idTurnoDeOrigen: number | null) => {
      turnos.push(idTurnoDeOrigen)
      return Promise.reject(new Error('red'))
    }

    await expect(enviarConClave(delPos, perdido, 55)).rejects.toThrow('red')
    await expect(enviarConClave(delPos, perdido, 56)).rejects.toThrow('red')
    const guardada = sessionStorage.getItem('ways.pagos.claveDeAlta:1:9:pos-personal:4')!
    reiniciarClaveDeAlta()
    sessionStorage.setItem('ways.pagos.claveDeAlta:1:9:pos-personal:4', guardada)
    await expect(enviarConClave(delPos, perdido, 57)).rejects.toThrow('red')

    expect(turnos).toEqual([55, 55, 55])
  })

  it.each<[string, () => Promise<{ repetido?: boolean }>, string]>([
    ['un pago creado', () => Promise.resolve({ repetido: false }), 'creado'],
    ['un 200 repetido', () => Promise.resolve({ repetido: true }), 'repetido'],
    ['un 409 de clave reutilizada', () => Promise.reject(new ErrorApi(409, 'clave_de_idempotencia_reutilizada', 'x')), 'claveUsada'],
  ])('%s suelta la clave', async (_caso, respuesta, esperado) => {
    let enviada = ''

    await expect(
      enviarConClave(destino, (clave) => {
        enviada = clave
        return respuesta()
      }),
    ).resolves.toBe(esperado)

    expect(enviada).toMatch(GUID)
    expect(claveDelProximoEnvio(destino)).not.toBe(enviada)
  })

  it.each([
    ['un fallo de red', new Error('red')],
    ['un 503', new ErrorApi(503, 'resultado_incierto', 'x')],
    ['otro 409', new ErrorApi(409, 'periodo_conciliado', 'x')],
  ])('%s se propaga y conserva la clave', async (_caso, fallo) => {
    let enviada = ''

    await expect(
      enviarConClave(destino, (clave) => {
        enviada = clave
        return Promise.reject(fallo)
      }),
    ).rejects.toBe(fallo)

    expect(claveDelProximoEnvio(destino)).toBe(enviada)
  })
})
