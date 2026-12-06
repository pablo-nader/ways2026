import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MenuDeUsuario } from './MenuDeUsuario'
import { ROL } from '../api/tipos'
import type { UsuarioAutenticado } from '../api/tipos'
import { CLAVE_DE_TEMA } from '../tema/tema'

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ actualizarDatosDePerfil: vi.fn() }),
}))

vi.mock('../api/perfil', () => ({
  clienteDePerfil: {
    obtener: vi.fn(() => new Promise(() => undefined)),
    actualizar: vi.fn(),
    cambiarPassword: vi.fn(),
  },
}))

const admin: UsuarioAutenticado = {
  id: 9,
  usuario: 'pablo',
  mail: 'pablo@ways.test',
  rolId: ROL.Admin,
  rol: 'Admin',
  ultimaConexion: null,
  idTenant: 1,
}

function renderizar(alSalir = vi.fn()) {
  render(<MenuDeUsuario usuario={admin} alSalir={alSalir} />)
  return { alSalir, disparador: screen.getByRole('button', { name: 'Menú de pablo' }) }
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.dataset.bsTheme = 'dark'
})

afterEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.bsTheme
})

describe('MenuDeUsuario', () => {
  it('cerrado solo muestra el usuario; abierto lista cabecera, Mi perfil, Cambiar contraseña, Tema y Salir', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()

    expect(disparador).toHaveTextContent('pablo')
    expect(disparador).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await usuario.click(disparador)

    const menu = screen.getByRole('menu')
    expect(menu).toHaveTextContent('pablo')
    expect(menu).toHaveTextContent('Admin')
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Mi perfil', 'Cambiar contraseña', 'Salir'])
    expect(screen.getByRole('group', { name: 'Tema' })).toBeInTheDocument()
    expect(disparador).toHaveAttribute('aria-expanded', 'true')
  })

  it('el foco entra al menú al abrirlo', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()

    await usuario.click(disparador)

    expect(screen.getByRole('menuitem', { name: 'Mi perfil' })).toHaveFocus()
  })

  it('Escape cierra el menú y devuelve el foco al disparador', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()
    await usuario.click(disparador)

    await usuario.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(disparador).toHaveFocus()
  })

  it('un clic afuera cierra el menú', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()
    await usuario.click(disparador)

    await usuario.click(document.body)

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('las flechas recorren los controles del menú en círculo', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()
    await usuario.click(disparador)

    await usuario.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Cambiar contraseña' })).toHaveFocus()

    await usuario.keyboard('{End}')
    expect(screen.getByRole('menuitem', { name: 'Salir' })).toHaveFocus()

    await usuario.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Mi perfil' })).toHaveFocus()

    await usuario.keyboard('{ArrowUp}')
    expect(screen.getByRole('menuitem', { name: 'Salir' })).toHaveFocus()
  })

  it('Tema marca el tema vigente y cambiarlo lo aplica y lo guarda sin cerrar el menú', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()
    await usuario.click(disparador)

    expect(screen.getByRole('button', { name: 'Oscuro' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Claro' })).toHaveAttribute('aria-pressed', 'false')

    await usuario.click(screen.getByRole('button', { name: 'Claro' }))

    expect(screen.getByRole('button', { name: 'Claro' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Oscuro' })).toHaveAttribute('aria-pressed', 'false')
    expect(document.documentElement.dataset.bsTheme).toBe('light')
    expect(localStorage.getItem(CLAVE_DE_TEMA)).toBe('claro')
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('Salir cierra el menú y llama a alSalir', async () => {
    const usuario = userEvent.setup()
    const { disparador, alSalir } = renderizar()
    await usuario.click(disparador)

    await usuario.click(screen.getByRole('menuitem', { name: 'Salir' }))

    expect(alSalir).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('Mi perfil abre el modal y, al cerrarlo, el foco vuelve al disparador', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()
    await usuario.click(disparador)

    await usuario.click(screen.getByRole('menuitem', { name: 'Mi perfil' }))

    expect(screen.getByRole('dialog', { name: 'Mi perfil' })).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(disparador).toHaveFocus()
  })

  it('Cambiar contraseña abre su modal', async () => {
    const usuario = userEvent.setup()
    const { disparador } = renderizar()
    await usuario.click(disparador)

    await usuario.click(screen.getByRole('menuitem', { name: 'Cambiar contraseña' }))

    expect(screen.getByRole('dialog', { name: 'Cambiar contraseña' })).toBeInTheDocument()
  })
})
