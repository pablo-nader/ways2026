import 'fake-indexeddb/auto'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { PuntoVentaListado, UsuarioAutenticado } from '../api/tipos'
import { ShellPos } from './ShellPos'

vi.mock('../api/cliente', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('../api/cliente')>()
  const sinRed = () => Promise.reject(new real.ErrorDeRed(new TypeError('Failed to fetch')))
  const get = (ruta: string) =>
    ruta === '/pos/pedidos-del-dia'
      ? Promise.resolve({
          hoy: '2026-12-07',
          fecha: '2026-12-07',
          proveedores: [{ idProveedor: 2, proveedor: 'Lacteos del Sur', fechaEntrega: '2026-12-09', seCompraPersonalmente: false, sinPedido: true, orden: null }],
        })
      : sinRed()
  return { ...real, api: { get, post: sinRed } }
})

describe('ShellPos — Pedidos', () => {
  it('el link del header lleva a /pedidos y la ruta muestra los proveedores del día', async () => {
    render(
      <MemoryRouter initialEntries={['/pedidos']}>
        <ShellPos
          dispositivo={{ id: 1, nombre: 'Caja 1', idPuntoVenta: 7, puntoVenta: { numero: 1, nombre: 'Centro' }, empresa: { nombre: 'Demo' } }}
          usuario={{ id: 4, usuario: 'jperez', rolId: 3 } as UsuarioAutenticado}
          puntoVenta={{ id: 7, nombre: 'Centro', idEmpresa: 3 } as PuntoVentaListado}
          alCerrarSesion={vi.fn()}
        />
      </MemoryRouter>,
    )

    expect(screen.getByRole('link', { name: 'Pedidos' })).toHaveAttribute('href', '/pedidos')
    expect(screen.getByRole('link', { name: 'Pedidos' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: /Faltantes/ })).not.toHaveAttribute('aria-current')
    expect(await screen.findByRole('heading', { name: 'Pedidos' })).toBeInTheDocument()
    expect(await screen.findByText('Lacteos del Sur')).toBeInTheDocument()
    expect(screen.getByText('Sin pedido')).toBeInTheDocument()
  })
})
