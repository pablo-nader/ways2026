import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorDeRed } from '../api/cliente'
import type { PedidosDelDia } from '../api/pedidosDelDia'
import { PantallaDePedidos } from './PantallaDePedidos'

const apiGetMock = vi.fn()

vi.mock('../api/cliente', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/cliente')>()),
  api: { get: (...args: unknown[]) => apiGetMock(...args) },
}))

const LUNES: PedidosDelDia = {
  hoy: '2026-12-07',
  fecha: '2026-12-07',
  proveedores: [
    {
      idProveedor: 1,
      proveedor: 'Bebidas Oeste',
      fechaEntrega: '2026-12-08',
      seCompraPersonalmente: false,
      orden: {
        id: 9,
        numero: 142,
        estado: 'Pendiente',
        fechaEsperada: '2026-12-08',
        total: 3968.8,
        lineas: [
          { descripcion: 'Gaseosa cola 2 L', codigo: 'PRV-77', bultos: 4, unidadesPorBulto: 8, unidades: 32, costoFinal: 121, subtotal: 3872 },
          { descripcion: 'Flete', codigo: null, bultos: null, unidadesPorBulto: null, unidades: 1, costoFinal: 60.5, subtotal: 60.5 },
          { descripcion: 'Sin cotizar', codigo: null, bultos: null, unidadesPorBulto: null, unidades: 2, costoFinal: null, subtotal: null },
        ],
      },
    },
    { idProveedor: 2, proveedor: 'Lacteos del Sur', fechaEntrega: '2026-12-09', seCompraPersonalmente: false, orden: null },
  ],
}

const MARTES: PedidosDelDia = { hoy: '2026-12-07', fecha: '2026-12-08', proveedores: [] }

function mockearApi() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/pos/pedidos-del-dia') return Promise.resolve(LUNES)
    if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return Promise.resolve(MARTES)
    if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-06') return Promise.resolve({ ...MARTES, fecha: '2026-12-06' })
    return Promise.reject(new Error(`ruta inesperada ${ruta}`))
  })
}

async function cargada() {
  render(<PantallaDePedidos />)
  expect(await screen.findByText('Lunes 7 de diciembre')).toBeInTheDocument()
}

describe('PantallaDePedidos', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
    mockearApi()
  })

  it('lista los proveedores del día: con orden es un botón con su detalle, estado y total; sin orden no es un botón', async () => {
    await cargada()

    expect(screen.getByRole('heading', { name: 'Pedidos' })).toBeInTheDocument()
    const fila = screen.getByRole('button', { name: /Bebidas Oeste/ })
    expect(fila).toHaveTextContent('OC-0142 · Entrega mar 8 · 3 artículos')
    expect(fila).toHaveTextContent('Pendiente')
    expect(fila).toHaveTextContent('$ 3.968,80')

    expect(screen.queryByRole('button', { name: /Lacteos del Sur/ })).not.toBeInTheDocument()
    const sinOrden = screen.getByText('Lacteos del Sur').closest('li') as HTMLElement
    expect(within(sinOrden).getByText('Sin pedido')).toBeInTheDocument()
  })

  it('la orden se abre en un modal con las líneas, sus importes y el total, y se cierra con Cerrar', async () => {
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: /Bebidas Oeste/ }))

    const modal = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
    expect(modal).toHaveTextContent('OC-0142 · Entrega mar 8')
    const filas = within(modal).getAllByRole('row')
    expect(within(filas[1]).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Gaseosa cola 2 LPRV-77',
      '4 × 8',
      '32',
      '$ 121,00',
      '$ 3.872,00',
    ])
    expect(within(filas[2]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Flete', '—', '1', '$ 60,50', '$ 60,50'])
    expect(within(filas[3]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Sin cotizar', '—', '2', '—', '—'])
    expect(within(filas[4]).getByRole('rowheader')).toHaveTextContent('Total')
    expect(filas[4]).toHaveTextContent('$ 3.968,80')

    await userEvent.click(within(modal).getByRole('button', { name: 'Cerrar' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('las líneas del modal se ordenan por cada columna de datos, con las vacías al final', async () => {
    await cargada()
    await userEvent.click(screen.getByRole('button', { name: /Bebidas Oeste/ }))
    const modal = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })

    const encabezados = within(modal).getAllByRole('columnheader')
    expect(encabezados.map((th) => th.textContent)).toEqual(['Artículo', 'Bultos', 'Unidades', 'Costo final', 'Subtotal'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()

    const articulos = () =>
      within(modal)
        .getAllByRole('row')
        .slice(1, 4)
        .map((fila) => within(fila).getAllByRole('cell')[0].textContent)

    expect(articulos()).toEqual(['Gaseosa cola 2 LPRV-77', 'Flete', 'Sin cotizar'])

    const subtotal = encabezados[4]
    await userEvent.click(within(subtotal).getByRole('button'))
    expect(subtotal).toHaveAttribute('aria-sort', 'ascending')
    expect(articulos()).toEqual(['Flete', 'Gaseosa cola 2 LPRV-77', 'Sin cotizar'])

    await userEvent.click(within(subtotal).getByRole('button'))
    expect(subtotal).toHaveAttribute('aria-sort', 'descending')
    expect(articulos()).toEqual(['Gaseosa cola 2 LPRV-77', 'Flete', 'Sin cotizar'])

    await userEvent.click(within(encabezados[0]).getByRole('button'))
    expect(encabezados[0]).toHaveAttribute('aria-sort', 'ascending')
    expect(subtotal).toHaveAttribute('aria-sort', 'none')
    expect(articulos()).toEqual(['Flete', 'Gaseosa cola 2 LPRV-77', 'Sin cotizar'])

    await userEvent.click(within(encabezados[1]).getByRole('button'))
    expect(articulos()).toEqual(['Gaseosa cola 2 LPRV-77', 'Flete', 'Sin cotizar'])

    await userEvent.click(within(encabezados[3]).getByRole('button'))
    expect(articulos()).toEqual(['Flete', 'Gaseosa cola 2 LPRV-77', 'Sin cotizar'])

    await userEvent.click(within(encabezados[2]).getByRole('button'))
    expect(articulos()).toEqual(['Flete', 'Sin cotizar', 'Gaseosa cola 2 LPRV-77'])
    expect(within(modal).getByRole('rowheader')).toHaveTextContent('Total')
  })

  it('los botones de día piden la fecha vecina y "Hoy" vuelve a pedir sin fecha', async () => {
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: 'Día siguiente' }))

    expect(await screen.findByText('Martes 8 de diciembre')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia?fecha=2026-12-08')
    expect(await screen.findByText('Sin proveedores')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Hoy' }))

    expect(await screen.findByText('Lunes 7 de diciembre')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia')
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
  })

  it('"Hoy" estando ya en hoy vuelve a leer el día y no deja la pantalla cargando', async () => {
    await cargada()
    expect(apiGetMock).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('button', { name: 'Hoy' }))

    await waitFor(() => expect(apiGetMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia')
  })

  it('el día anterior pide la fecha del día previo', async () => {
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: 'Día anterior' }))

    expect(await screen.findByText('Domingo 6 de diciembre')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia?fecha=2026-12-06')
  })

  it('una respuesta vieja no pisa el día elegido después', async () => {
    let resolverMartes: (valor: PedidosDelDia) => void = () => undefined
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/pedidos-del-dia') return Promise.resolve(LUNES)
      if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return new Promise<PedidosDelDia>((r) => (resolverMartes = r))
      return Promise.resolve(LUNES)
    })
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: 'Día siguiente' }))
    await waitFor(() => expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia?fecha=2026-12-08'))
    await userEvent.click(screen.getByRole('button', { name: 'Día anterior' }))
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()

    resolverMartes(MARTES)
    await new Promise((r) => setTimeout(r, 0))

    expect(screen.getByText('Lunes 7 de diciembre')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
    expect(screen.queryByText('Sin proveedores')).not.toBeInTheDocument()
  })

  it('mientras no se conoce hoy los botones de día esperan', async () => {
    apiGetMock.mockImplementation(() => new Promise(() => undefined))
    render(<PantallaDePedidos />)

    expect(screen.getByRole('button', { name: 'Día siguiente' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Día anterior' })).toBeDisabled()
  })

  it('si falla la lectura avisa y Reintentar la pide de nuevo', async () => {
    apiGetMock.mockImplementationOnce(() => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))))
    render(<PantallaDePedidos />)

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los pedidos.')

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(apiGetMock).toHaveBeenCalledTimes(2)
  })
})
