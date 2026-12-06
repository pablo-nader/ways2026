import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Compras } from './Compras'
import { ROL } from '../api/tipos'
import type { CompraListada, PaginaDeCompras, PagosAplicadosALaCompra, UsuarioAutenticado } from '../api/tipos'

// Cubre la acción "Ver pagos" con el modal REAL: el cableado entre la grilla y el modal (qué se abre, qué se refresca).
const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
    put: vi.fn(),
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

const conUnPago: CompraListada = {
  id: 1,
  idProveedor: 1,
  idTipoComprobante: 5,
  numeroExterno: 'con-pago',
  estado: 'Confirmada',
  fechaRecepcion: '2026-08-05T12:00:00Z',
  total: 1000,
  saldoPendiente: 0,
  origen: 'Manual',
  nombreProveedor: 'Proveedor Uno SA',
  fechaComprobante: '2026-08-01',
  estadoPago: 'Pagada',
  cantidadDePagos: 1,
  importePagado: 1000,
  tieneArticulos: true,
}

const sinPago: CompraListada = { ...conUnPago, saldoPendiente: 1000, estadoPago: 'Pendiente', cantidadDePagos: 0, importePagado: 0 }

const pagosDeLaCompra: PagosAplicadosALaCompra = {
  total: 1000,
  pagado: 1000,
  saldoPendiente: 0,
  pagos: [
    {
      idAplicacion: 11,
      idPago: 70,
      fecha: '2026-08-10T12:00:00Z',
      concepto: 'Seña',
      medios: ['Efectivo'],
      origen: 'Tesorería',
      importeAplicado: 1000,
      conciliado: false,
      saldoTrasQuitarlo: 1000,
    },
  ],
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

let filaActual: CompraListada

function mockearRutas() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([])
    if (ruta === '/catalogos/medios-pago') return Promise.resolve([efectivo])
    if (ruta === '/compras/1/pagos') return Promise.resolve(pagosDeLaCompra)
    if (ruta === '/compras/1/pagos-aplicables')
      return Promise.resolve({ pagos: [], toleranciaRedondeo: 500, total: 1000, pagado: 0, conceptoPorDefecto: 'Pago' })
    if (ruta.startsWith('/compras?')) {
      const pagina: PaginaDeCompras = {
        items: [filaActual],
        total: 1,
        pagina: 1,
        tamanio: 25,
        totalImporte: 1000,
        totalPendiente: filaActual.saldoPendiente,
      }
      return Promise.resolve(pagina)
    }
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

const consultasDeLaGrilla = () => apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/compras?')).length

function montar() {
  render(<Compras />, { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiDeleteMock.mockReset()
  filaActual = conUnPago
})

describe('Compras — Ver pagos con el modal compartido', () => {
  it('abre el modal de esa compra, lo cierra con Cerrar y devuelve el foco al botón de la fila', async () => {
    mockearRutas()
    const usuario = userEvent.setup()
    montar()
    await screen.findByText('con-pago')
    const boton = within(screen.getByRole('row', { name: /con-pago/ })).getByRole('button', { name: 'Ver pagos de la compra con-pago' })
    expect(boton).not.toHaveAttribute('aria-disabled')

    await usuario.click(boton)
    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra con-pago' })
    await within(dialogo).findByText('· Seña')
    await usuario.click(within(dialogo).getAllByRole('button', { name: 'Cerrar' }).at(-1)!)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(boton).toHaveFocus()
  })

  it('quitar el pago refresca la grilla: el saldo vuelve a la fila y "Ver pagos" queda deshabilitado con su motivo', async () => {
    mockearRutas()
    apiDeleteMock.mockImplementation(() => {
      // Desde acá el servidor ya no lista el pago y la fila vuelve a tener saldo.
      filaActual = sinPago
      apiGetMock.mockImplementation(((previo) => (ruta: string) =>
        ruta === '/compras/1/pagos'
          ? Promise.resolve({ total: 1000, pagado: 0, saldoPendiente: 1000, pagos: [] })
          : previo(ruta))(apiGetMock.getMockImplementation()!))
      return Promise.resolve()
    })
    const usuario = userEvent.setup()
    montar()
    await screen.findByText('con-pago')
    const fila = () => within(screen.getByRole('row', { name: /con-pago/ }))
    await usuario.click(fila().getByRole('button', { name: 'Ver pagos de la compra con-pago' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra con-pago' })
    await within(dialogo).findByText('· Seña')
    const antes = consultasDeLaGrilla()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(apiDeleteMock).toHaveBeenCalledWith('/pagos/70/aplicaciones/11')
    expect(consultasDeLaGrilla()).toBe(antes + 1)
    await within(dialogo).findByText('Esta compra no tiene pagos aplicados.')
    expect(within(screen.getByRole('row', { name: /con-pago/ })).getAllByRole('cell')[7]).toHaveTextContent(/\$\s1\.000,00/)
    expect(fila().getByRole('button', { name: 'Ver pagos de la compra con-pago (Todavía no tiene pagos)' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    // El disparador quedó inerte con la fila refrescada, así que al cerrar el modal el foco va al destino de reserva.
    await usuario.click(within(dialogo).getAllByRole('button', { name: 'Cerrar' }).at(-1)!)
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toHaveFocus()
  })

  it('si el pago se quitó pero la grilla no se pudo recargar, el modal lo dice y no anuncia el éxito', async () => {
    mockearRutas()
    const previo = apiGetMock.getMockImplementation()!
    apiDeleteMock.mockImplementation(() => {
      apiGetMock.mockImplementation((ruta: string) => {
        if (ruta.startsWith('/compras?')) return Promise.reject(new Error('sin red'))
        if (ruta === '/compras/1/pagos') return Promise.resolve({ total: 1000, pagado: 0, saldoPendiente: 1000, pagos: [] })
        return previo(ruta)
      })
      return Promise.resolve()
    })
    const usuario = userEvent.setup()
    montar()
    await screen.findByText('con-pago')
    await usuario.click(
      within(screen.getByRole('row', { name: /con-pago/ })).getByRole('button', { name: 'Ver pagos de la compra con-pago' }),
    )
    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra con-pago' })
    await within(dialogo).findByText('· Seña')

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(
      await within(dialogo).findByText(/no se pudo actualizar la grilla de compras/),
    ).toBeInTheDocument()
    expect(within(dialogo).getByRole('status')).toBeEmptyDOMElement()
  })

  it('"Pagar saldo" cierra los pagos y abre el modal de pago de esa compra con el saldo recién leído', async () => {
    mockearRutas()
    apiGetMock.mockImplementation(((previo) => (ruta: string) =>
      ruta === '/compras/1/pagos'
        ? Promise.resolve({ ...pagosDeLaCompra, pagado: 600, saldoPendiente: 400 })
        : previo(ruta))(apiGetMock.getMockImplementation()!))
    const usuario = userEvent.setup()
    montar()
    await screen.findByText('con-pago')

    await usuario.click(
      within(screen.getByRole('row', { name: /con-pago/ })).getByRole('button', { name: 'Ver pagos de la compra con-pago' }),
    )
    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra con-pago' })
    await within(dialogo).findByText('· Seña')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Pagar saldo' }))

    expect(screen.queryByRole('dialog', { name: 'Pagos de la compra con-pago' })).not.toBeInTheDocument()
    const pago = await screen.findByRole('dialog', { name: 'Pagar compra con-pago' })
    expect(within(pago).getByText('Saldo pendiente').nextElementSibling).toHaveTextContent(/\$\s400,00/)
  })
})
