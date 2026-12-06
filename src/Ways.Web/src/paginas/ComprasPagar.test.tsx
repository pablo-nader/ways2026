import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Compras } from './Compras'
import { ROL } from '../api/tipos'
import type { CompraListada, PaginaDeCompras, UsuarioAutenticado } from '../api/tipos'

// Lo cubre con el modal de pago REAL: la grilla de Compras es uno de los tres llamadores del modal compartido.
const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: vi.fn(),
    delete: vi.fn(),
  },
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

const usuarioAdmin: UsuarioAutenticado = {
  id: 1,
  usuario: 'admin',
  mail: 'admin@ways.test',
  rolId: ROL.Admin,
  rol: 'Admin',
  ultimaConexion: null,
  idTenant: 1,
}

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioAdmin, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

const compra: CompraListada = {
  id: 1,
  idProveedor: 1,
  idTipoComprobante: 5,
  numeroExterno: 'a-pagar',
  estado: 'Confirmada',
  fechaRecepcion: '2026-08-05T12:00:00Z',
  total: 1000,
  saldoPendiente: 400,
  origen: 'Manual',
  nombreProveedor: 'Proveedor Uno SA',
  fechaComprobante: '2026-08-01',
  estadoPago: 'Pendiente',
  cantidadDePagos: 1,
  importePagado: 600,
  tieneArticulos: true,
}

const efectivo = {
  id: 1,
  nombre: 'Efectivo',
  activo: true,
  idEmpresa: null,
  orden: 1,
  comportamiento: 'Efectivo',
  admiteVuelto: true,
  requiereReferencia: false,
  recargoPorcentaje: null,
  porcentajeFacturacion: 0,
}

function mockearRutas() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([])
    if (ruta === '/catalogos/medios-pago') return Promise.resolve([efectivo])
    if (ruta === '/compras/1/pagos-aplicables') {
      return Promise.resolve({
        pagos: [{ idPago: 70, fecha: '2026-09-01T03:00:00Z', concepto: 'Seña', importe: 600, disponible: 600, idProveedor: 1 }],
        toleranciaRedondeo: 500,
        total: 1000,
        pagado: 600,
        conceptoPorDefecto: 'Pago Factura A a-pagar',
      })
    }
    if (ruta.startsWith('/compras?')) {
      const pagina: PaginaDeCompras = { items: [compra], total: 1, pagina: 1, tamanio: 25, totalImporte: 1000, totalPendiente: 400 }
      return Promise.resolve(pagina)
    }
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
})

describe('Compras — Pagar con el modal compartido', () => {
  it('abre el modal nuevo con el saldo de la fila, permite aplicar por encima del saldo con «Cerrar en cero» y refresca la lista', async () => {
    mockearRutas()
    apiPostMock.mockResolvedValue({ pago: null, pagado: 1000, saldoPendiente: 0, aplicaciones: [], disponibleDelPago: null, redondeo: -100 })
    const usuario = userEvent.setup()
    render(<Compras onVerPagos={() => {}} />, { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> })
    await screen.findByText('a-pagar')
    const consultas = () => apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/compras?')).length

    await usuario.click(within(screen.getByRole('row', { name: /a-pagar/ })).getByRole('button', { name: 'Pagar compra a-pagar' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Pagar compra a-pagar' })
    await within(dialogo).findByRole('checkbox', { name: 'Aplicar el pago #70' })

    expect(within(dialogo).getByText('Saldo pendiente').nextElementSibling).toHaveTextContent(/\$\s400,00/)
    expect(within(dialogo).getByText('Ya pagado').nextElementSibling).toHaveTextContent(/\$\s600,00/)
    await usuario.click(within(dialogo).getByRole('checkbox', { name: 'Aplicar el pago #70' }))
    const aplicar = within(dialogo).getByLabelText('Importe a aplicar del pago #70')
    expect(aplicar).toHaveValue('400,00')
    await usuario.clear(aplicar)
    await usuario.type(aplicar, '500')
    await usuario.click(await within(dialogo).findByRole('checkbox', { name: /Cerrar en cero \(Se absorben/ }))
    const antes = consultas()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith(
        '/pagos/de-compra/1',
        expect.objectContaining({ lineas: [], aplicaciones: [{ idPago: 70, importe: 500 }], cerrarEnCero: true }),
      ),
    )
    await waitFor(() => expect(consultas()).toBe(antes + 1))
    expect(screen.queryByRole('dialog', { name: 'Pagar compra a-pagar' })).not.toBeInTheDocument()
  })

  it('un 409 del servidor se muestra dentro del modal y el modal sigue abierto', async () => {
    mockearRutas()
    const { ErrorApi } = await import('../api/cliente')
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'aplicacion_excede_saldo', 'La aplicación excede el saldo de la compra.'))
    const usuario = userEvent.setup()
    render(<Compras onVerPagos={() => {}} />, { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> })
    await screen.findByText('a-pagar')

    await usuario.click(within(screen.getByRole('row', { name: /a-pagar/ })).getByRole('button', { name: 'Pagar compra a-pagar' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Pagar compra a-pagar' })
    await within(dialogo).findByRole('option', { name: 'Efectivo' })
    await usuario.selectOptions(within(dialogo).getByLabelText('Medio de la línea 1'), 'Efectivo')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('La aplicación excede el saldo de la compra.')
    expect(screen.getByRole('dialog', { name: 'Pagar compra a-pagar' })).toBeInTheDocument()
  })
})
