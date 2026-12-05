import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clienteDePerfil } from './perfil'

const getMock = vi.fn()
const putMock = vi.fn()
const postMock = vi.fn()

vi.mock('./cliente', () => ({
  api: {
    get: (...args: unknown[]) => getMock(...args),
    put: (...args: unknown[]) => putMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}))

beforeEach(() => {
  getMock.mockReset()
  putMock.mockReset()
  postMock.mockReset()
})

describe('clienteDePerfil', () => {
  it('obtener pide el perfil de la sesión, sin id', () => {
    clienteDePerfil.obtener()
    expect(getMock).toHaveBeenCalledWith('/auth/perfil')
  })

  it('actualizar manda usuario y mail por PUT', () => {
    clienteDePerfil.actualizar({ usuario: 'ana', mail: 'ana@x.com' })
    expect(putMock).toHaveBeenCalledWith('/auth/perfil', { usuario: 'ana', mail: 'ana@x.com' })
  })

  it('cambiarPassword manda la actual y la nueva por POST', () => {
    clienteDePerfil.cambiarPassword({ passwordActual: 'vieja-clave', passwordNueva: 'nueva-clave' })
    expect(postMock).toHaveBeenCalledWith('/auth/cambiar-password', {
      passwordActual: 'vieja-clave',
      passwordNueva: 'nueva-clave',
    })
  })
})
