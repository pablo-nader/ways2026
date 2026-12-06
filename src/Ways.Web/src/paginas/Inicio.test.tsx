import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ROL } from '../api/tipos'
import type { UsuarioAutenticado } from '../api/tipos'
import { Inicio } from './Inicio'

let usuarioActual: UsuarioAutenticado | null = null

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioActual }),
}))

vi.mock('./Tablero', () => ({ Tablero: () => <div>Contenido del tablero</div> }))

function usuarioConRol(rolId: number): UsuarioAutenticado {
  return {
    id: 9,
    usuario: 'alguien',
    mail: 'alguien@ways.test',
    rolId,
    rol: 'Rol',
    ultimaConexion: null,
    idTenant: rolId === ROL.Root ? null : 1,
  }
}

function renderInicio() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<Inicio />} />
        <Route path="/pos" element={<div>Pantalla del POS</div>} />
        <Route path="/organizacion/tenants" element={<div>Pantalla de tenants</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  usuarioActual = null
})

describe('Inicio', () => {
  it.each([
    ['Admin', ROL.Admin],
    ['Supervisor', ROL.Supervisor],
  ])('%s: muestra el tablero en "/"', (_nombre, rolId) => {
    usuarioActual = usuarioConRol(rolId)
    renderInicio()

    expect(screen.getByText('Contenido del tablero')).toBeInTheDocument()
  })

  it('Vendedor: redirige a /pos', () => {
    usuarioActual = usuarioConRol(ROL.Vendedor)
    renderInicio()

    expect(screen.getByText('Pantalla del POS')).toBeInTheDocument()
    expect(screen.queryByText('Contenido del tablero')).not.toBeInTheDocument()
  })

  it('Root: redirige a los tenants', () => {
    usuarioActual = usuarioConRol(ROL.Root)
    renderInicio()

    expect(screen.getByText('Pantalla de tenants')).toBeInTheDocument()
  })

  it('un rol desconocido ve un mensaje neutro, sin redirigir ni mostrar el tablero', () => {
    usuarioActual = usuarioConRol(99)
    renderInicio()

    expect(screen.getByText('Elegí una opción del menú para empezar.')).toBeInTheDocument()
    expect(screen.queryByText('Contenido del tablero')).not.toBeInTheDocument()
  })
})
