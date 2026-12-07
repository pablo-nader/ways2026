import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrdenesDeCompra } from './OrdenesDeCompra'
import { ROL } from '../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: { get: (...args: unknown[]) => apiGetMock(...args), post: (...args: unknown[]) => apiPostMock(...args) },
  ErrorApi: class ErrorApiMock extends Error {},
}))

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: { id: 1, rolId: ROL.Admin }, cargando: false }),
}))

// El modal real tiene su propia guarda; este doble no la tiene, así que solo la de la pantalla puede detener la segunda llamada.
vi.mock('./ordenesDeCompra/ModalDeAnulacionDeOrden', () => ({
  ModalDeAnulacionDeOrden: ({ onConfirmar }: { onConfirmar: () => void }) => (
    <button
      type="button"
      onClick={() => {
        onConfirmar()
        onConfirmar()
      }}
    >
      Confirmar sin guarda
    </button>
  ),
}))

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta === '/puntos-venta') return Promise.resolve([])
    return Promise.resolve({
      items: [
        {
          id: 1,
          idProveedor: 1,
          idPuntoVenta: 7,
          numero: 12,
          fechaEmision: '2026-08-01T12:00:00Z',
          fechaEsperada: '2026-08-15',
          estado: 'Enviada',
          estadoOc: 'Pendiente',
          nombreProveedor: 'Proveedor Uno SA',
          nombrePuntoVenta: 'Local Centro',
          totalEstimado: 10,
          sinRecibir: 10,
          sinRecibirUnidades: 1,
          atrasada: false,
          cantidadDeCompras: 0,
        },
      ],
      total: 1,
      pagina: 1,
      tamanio: 25,
      totales: { totalEstimado: 10, sinRecibir: 10, sinRecibirUnidades: 1 },
    })
  })
})

describe('OrdenesDeCompra — reentrada de la anulación', () => {
  it('dos confirmaciones síncronas anulan una sola vez: la guarda anulandoRef de la pantalla', async () => {
    apiPostMock.mockImplementation(() => new Promise(() => {}))
    render(
      <MemoryRouter>
        <OrdenesDeCompra />
      </MemoryRouter>,
    )
    await screen.findByText('12')
    fireEvent.click(within(screen.getByText('12').closest('tr')!).getByRole('button', { name: 'Anular orden 12' }))

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar sin guarda' }))
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })
})
