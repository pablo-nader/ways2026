import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AltaDeArticuloDesdeCompra } from './AltaDeArticuloDesdeCompra'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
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

function responder(ruta: string): Promise<unknown> {
  if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [], total: 0 })
  if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([{ id: 1, nombre: 'Almacén', activo: true, idEmpresa: null }])
  if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([{ id: 4, nombre: '21%', porcentaje: 21 }])
  return Promise.resolve([])
}

function montar() {
  render(
    <MemoryRouter>
      <AltaDeArticuloDesdeCompra
        precarga={{ campos: { nombre: 'Yerba', idArea: 1, idAlicuotaIva: 4 } }}
        idProveedor={null}
        onCreado={vi.fn()}
        onCancelar={vi.fn()}
      />
    </MemoryRouter>,
  )
  return screen.getByRole('dialog')
}

const guardar = (dialogo: HTMLElement) => within(dialogo).getByRole('button', { name: 'Guardar' })

beforeEach(() => {
  apiGetMock.mockReset().mockImplementation(responder)
  apiPostMock.mockReset().mockReturnValue(new Promise(() => {}))
})

describe('alta de artículo desde una compra — tamaño', () => {
  it.each(['0', '1,2345'])('con el tamaño "%s" no se guarda, ni con el envío del teclado', async (tamano) => {
    const dialogo = montar()

    await userEvent.type(within(dialogo).getByLabelText('Tamaño'), tamano)

    expect(within(dialogo).getByText('El tamaño no es válido.')).toBeInTheDocument()
    expect(guardar(dialogo)).toBeDisabled()
    fireEvent.submit(guardar(dialogo).closest('form') as HTMLFormElement)
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('con un tamaño válido se guarda con él', async () => {
    const dialogo = montar()

    await within(dialogo).findByRole('option', { name: 'Almacén' })
    await within(dialogo).findByRole('option', { name: /21%/ })
    await userEvent.type(within(dialogo).getByLabelText('Tamaño'), '1,5')
    await userEvent.click(guardar(dialogo))

    expect(apiPostMock).toHaveBeenCalledWith(
      '/articulos',
      expect.objectContaining({ caracteristicas: expect.objectContaining({ tamano: 1.5 }) }),
    )
  })
})

describe('alta de artículo desde una compra — catálogos de las partes del nombre', () => {
  it.each([
    ['/articulos-base', 'los artículos base'],
    ['/catalogos/productos', 'los productos'],
    ['/catalogos/variantes', 'las variantes'],
    ['/catalogos/presentaciones', 'las presentaciones'],
    ['/catalogos/unidades-medida', 'las unidades de medida'],
  ])('si %s no carga, se avisa y el guardado queda bloqueado', async (prefijo, catalogo) => {
    apiGetMock.mockImplementation((ruta: string) =>
      ruta.startsWith(prefijo) ? Promise.reject(new Error('sin red')) : responder(ruta),
    )

    const dialogo = montar()

    expect(await within(dialogo).findByText(new RegExp(`No se pudieron cargar ${catalogo}\\.`))).toBeInTheDocument()
    expect(guardar(dialogo)).toBeDisabled()
  })
})
