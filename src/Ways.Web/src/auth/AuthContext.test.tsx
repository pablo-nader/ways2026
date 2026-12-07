import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from './AuthContext'
import { useAuth } from './useAuth'
import { ErrorApi } from '../api/cliente'
import { ROL } from '../api/tipos'
import type { UsuarioAutenticado } from '../api/tipos'
import { guardarPuntoVentaDeSesion, leerPuntoVentaDeSesion } from '../puntoVenta/almacenDePuntoVenta'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown])),
    put: vi.fn(),
    delete: vi.fn(),
  },
  alPerderLaSesion: () => () => undefined,
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
    get esNoAutenticado() {
      return this.estado === 401
    }
  },
}))

const ana: UsuarioAutenticado = {
  id: 9,
  usuario: 'ana',
  mail: 'ana@ways.test',
  rolId: ROL.Vendedor,
  rol: 'Vendedor',
  ultimaConexion: null,
  idTenant: 2,
}

function Sonda() {
  const { usuario, cargando, iniciarSesion, cerrarSesion, actualizarDatosDePerfil } = useAuth()

  if (cargando) return <p>cargando</p>

  return (
    <div>
      <p>{`Usuario: ${usuario?.usuario ?? 'nadie'}`}</p>
      <button type="button" onClick={() => void iniciarSesion({ mail: ana.mail }, 'secreto').catch(() => undefined)}>
        Ingresar
      </button>
      <button type="button" onClick={() => void cerrarSesion().catch(() => undefined)}>
        Salir
      </button>
      <button type="button" onClick={() => actualizarDatosDePerfil?.({ usuario: 'ana2', mail: 'ana2@ways.test' })}>
        Guardar perfil
      </button>
    </div>
  )
}

function montar() {
  return render(
    <AuthProvider>
      <Sonda />
    </AuthProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  apiGetMock.mockReset()
  apiPostMock.mockReset()
})

describe('AuthProvider — datos de perfil', () => {
  it('actualizarDatosDePerfil cambia usuario y mail y conserva el resto de la sesión', async () => {
    apiGetMock.mockResolvedValue(ana)
    montar()
    await screen.findByText('Usuario: ana')

    await userEvent.click(screen.getByRole('button', { name: 'Guardar perfil' }))

    expect(await screen.findByText('Usuario: ana2')).toBeInTheDocument()
  })

  it('sin sesión no inventa un usuario', async () => {
    apiGetMock.mockRejectedValue(new ErrorApi(401, 'no_autenticado', 'Tu sesión expiró.'))
    montar()
    await screen.findByText('Usuario: nadie')

    await userEvent.click(screen.getByRole('button', { name: 'Guardar perfil' }))

    expect(screen.getByText('Usuario: nadie')).toBeInTheDocument()
  })
})

describe('AuthProvider — el punto de venta de sesión sobrevive a la sesión', () => {
  it('iniciar sesión conserva el punto de venta que el usuario había elegido', async () => {
    apiGetMock.mockRejectedValue(new ErrorApi(401, 'no_autenticado', 'Tu sesión expiró.'))
    apiPostMock.mockResolvedValue(ana)
    guardarPuntoVentaDeSesion(ana.id, 100)
    montar()
    await screen.findByText('Usuario: nadie')

    await userEvent.click(screen.getByRole('button', { name: 'Ingresar' }))

    expect(await screen.findByText('Usuario: ana')).toBeInTheDocument()
    expect(leerPuntoVentaDeSesion(ana.id)).toBe(100)
  })

  it.each([
    ['responde bien', () => apiPostMock.mockResolvedValue(undefined)],
    ['falla', () => apiPostMock.mockRejectedValue(new ErrorApi(500, 'error', 'Falló el logout'))],
  ])('cerrar sesión lo conserva cuando el logout %s', async (_caso, prepararLogout) => {
    apiGetMock.mockResolvedValue(ana)
    prepararLogout()
    guardarPuntoVentaDeSesion(ana.id, 100)
    montar()
    await screen.findByText('Usuario: ana')

    await userEvent.click(screen.getByRole('button', { name: 'Salir' }))

    expect(await screen.findByText('Usuario: nadie')).toBeInTheDocument()
    expect(leerPuntoVentaDeSesion(ana.id)).toBe(100)
  })
})
