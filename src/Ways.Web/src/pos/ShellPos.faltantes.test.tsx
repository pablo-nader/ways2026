import 'fake-indexeddb/auto'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { ErrorDeRed } from '../api/cliente'
import type { PuntoVentaListado, UsuarioAutenticado } from '../api/tipos'
import { encolarFaltante } from './faltantesOffline'
import { ShellPos } from './ShellPos'

vi.mock('../api/cliente', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('../api/cliente')>()
  const sinRed = () => Promise.reject(new real.ErrorDeRed(new TypeError('Failed to fetch')))
  return { ...real, api: { get: sinRed, post: sinRed } }
})

describe('ShellPos — Faltantes', () => {
  it('el link del header cuenta lo que espera envío y la ruta /faltantes muestra la pantalla', async () => {
    expect(ErrorDeRed).toBeDefined()
    await encolarFaltante({
      idLocal: 'f1',
      idPuntoVenta: 7,
      fecha: '2026-12-07T10:00:00.000Z',
      idArticulo: null,
      codigo: null,
      descripcion: 'Hielo',
      observacion: null,
      cargo: 'jperez',
    })

    render(
      <MemoryRouter initialEntries={['/faltantes']}>
        <ShellPos
          dispositivo={{ id: 1, nombre: 'Caja 1', idPuntoVenta: 7, puntoVenta: { numero: 1, nombre: 'Centro' }, empresa: { nombre: 'Demo' } }}
          usuario={{ id: 4, usuario: 'jperez', rolId: 3 } as UsuarioAutenticado}
          puntoVenta={{ id: 7, nombre: 'Centro', idEmpresa: 3 } as PuntoVentaListado}
          alCerrarSesion={vi.fn()}
        />
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: /^Faltantes/ })
    expect(link).toHaveAttribute('href', '/faltantes')
    await waitFor(() => expect(link).toHaveTextContent('Faltantes1'))
    expect(await screen.findByRole('heading', { name: 'Faltantes' })).toBeInTheDocument()
    expect(await screen.findByText('Hielo')).toBeInTheDocument()
  })
})
