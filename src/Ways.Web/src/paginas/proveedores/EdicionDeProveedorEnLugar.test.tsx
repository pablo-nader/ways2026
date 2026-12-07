import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EdicionDeProveedorEnLugar } from './EdicionDeProveedorEnLugar'
import type { ProveedorListado } from '../../api/tipos'

const obtenerMock = vi.fn()
const condicionesMock = vi.fn()

vi.mock('../../api/proveedores', () => ({
  clienteDeProveedores: {
    obtener: (...args: unknown[]) => obtenerMock(...args),
    actualizar: vi.fn(),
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
} as unknown as ProveedorListado

function montar() {
  return render(<EdicionDeProveedorEnLugar idProveedor={4} focoDeReserva={createRef()} onGuardado={vi.fn()} onCancelar={vi.fn()} />)
}

beforeEach(() => {
  obtenerMock.mockReset()
  condicionesMock.mockReset()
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
})
