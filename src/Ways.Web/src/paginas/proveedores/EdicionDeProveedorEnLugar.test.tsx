import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EdicionDeProveedorEnLugar } from './EdicionDeProveedorEnLugar'
import type { ProveedorConPedidos } from '../../api/proveedores'
import { ErrorApi } from '../../api/cliente'

const obtenerMock = vi.fn()
const condicionesMock = vi.fn()
const actualizarMock = vi.fn()

vi.mock('../../api/proveedores', () => ({
  clienteDeProveedores: {
    obtener: (...args: unknown[]) => obtenerMock(...args),
    actualizar: (...args: unknown[]) => actualizarMock(...args),
  },
}))

vi.mock('../../api/catalogos', () => ({
  clienteDeCatalogosFiscales: {
    condicionesFiscales: () => condicionesMock(),
  },
}))

const proveedor = {
  id: 4,
  razonSocial: 'Proveedor Uno SA',
  nombreFantasia: null,
  cuit: null,
  idCondicionFiscal: 1,
  domicilio: null,
  telefono: null,
  email: null,
  vendedor: null,
  celularVendedor: null,
  supervisor: null,
  celularSupervisor: null,
  margen: null,
  observaciones: null,
  activo: true,
  percibeIibb: false,
  percibeIva: false,
  preciosIncluyenIva: false,
  idEmpresa: null,
  pedidos: { cualquierDia: false, demoraDias: 3, dias: [{ diaPedido: 4, diaEntrega: 6 }] },
} as unknown as ProveedorConPedidos

function montar() {
  return render(<EdicionDeProveedorEnLugar idProveedor={4} focoDeReserva={createRef()} onGuardado={vi.fn()} onCancelar={vi.fn()} />)
}

beforeEach(() => {
  obtenerMock.mockReset()
  condicionesMock.mockReset()
  actualizarMock.mockReset()
  obtenerMock.mockResolvedValue(proveedor)
})

afterEach(cleanup)

describe('EdicionDeProveedorEnLugar', () => {
  it('si las condiciones fiscales no cargan lo dice y permite reintentar, en vez de abrir un select vacío', async () => {
    condicionesMock.mockRejectedValueOnce(new Error('caído'))
    condicionesMock.mockResolvedValueOnce([{ id: 1, nombre: 'Responsable Inscripto' }])
    const usuario = userEvent.setup()

    montar()

    expect(await screen.findByText('No se pudieron cargar las condiciones fiscales.')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Proveedor Uno SA')).not.toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(screen.getByDisplayValue('Proveedor Uno SA')).toBeInTheDocument())
    expect(screen.queryByText('No se pudieron cargar las condiciones fiscales.')).not.toBeInTheDocument()
  })

  it.each([
    ['mientras carga', () => new Promise(() => {})],
    ['cuando la lectura falla', () => Promise.reject(new Error('caído'))],
  ])('el diálogo de espera lleva el mismo estilo que el formulario %s', async (_caso, condiciones) => {
    condicionesMock.mockImplementation(condiciones)

    montar()
    if (_caso === 'cuando la lectura falla') await screen.findByRole('button', { name: 'Reintentar' })

    expect(screen.getByRole('dialog', { name: 'Editar proveedor' })).toHaveClass('ws-gestion')
    expect(screen.getByRole('document')).toHaveClass('modal-dialog-centered')
  })

  it('carga los pedidos del proveedor y, sin cambios, no los manda al guardar', async () => {
    condicionesMock.mockResolvedValue([{ id: 1, nombre: 'Responsable Inscripto' }])
    actualizarMock.mockResolvedValue(proveedor)
    const usuario = userEvent.setup()

    montar()
    await screen.findByDisplayValue('Proveedor Uno SA')

    expect(screen.getByLabelText('Se le puede pedir cualquier día')).not.toBeChecked()
    expect(screen.getByLabelText('Día de pedido 1')).toHaveDisplayValue('Jueves')
    expect(screen.getByLabelText('Día de entrega 1')).toHaveDisplayValue('Sábado')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(actualizarMock).toHaveBeenCalledTimes(1))
    expect(actualizarMock.mock.calls[0][1]).not.toHaveProperty('pedidos')
  })

  it('un rechazo de los pedidos se muestra en su sección', async () => {
    condicionesMock.mockResolvedValue([{ id: 1, nombre: 'Responsable Inscripto' }])
    actualizarMock.mockRejectedValue(new ErrorApi(409, 'dia_pedido_repetido', 'Día repetido.'))
    const usuario = userEvent.setup()

    montar()
    await screen.findByDisplayValue('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    const seccion = screen.getByRole('group', { name: 'Pedidos y entregas' })
    expect(await within(seccion).findByRole('alert')).toHaveTextContent('Día repetido.')
  })
})
