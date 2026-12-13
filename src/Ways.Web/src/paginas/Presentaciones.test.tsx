import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../api/cliente'
import type { PresentacionListado } from '../api/tipos'
import { Toaster } from '../toasts/Toaster'
import { Presentaciones } from './Presentaciones'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown])),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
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

const sachet: PresentacionListado = { id: 2, nombre: 'Sachet', abreviatura: null, articulos: 0, activo: false, idEmpresa: 7 }
const doypack: PresentacionListado = { id: 1, nombre: 'Doypack', abreviatura: 'DP', articulos: 3, activo: true, idEmpresa: null }

const nombres = () =>
  screen
    .getAllByRole('row')
    .slice(2)
    .map((fila) => within(fila).getAllByRole('cell')[0].textContent)

async function montar() {
  render(
    <>
      <Presentaciones />
      <Toaster />
    </>,
  )
  await screen.findByRole('cell', { name: 'Doypack' })
}

beforeEach(() => {
  apiGetMock.mockReset().mockResolvedValue([sachet, doypack])
  apiPostMock.mockReset().mockResolvedValue(doypack)
  apiPutMock.mockReset().mockResolvedValue(doypack)
  apiDeleteMock.mockReset().mockResolvedValue(undefined)
})

describe('Presentaciones', () => {
  it('todas las columnas de datos ordenan, arranca por nombre y Artículos no se filtra', async () => {
    await montar()

    const [filaDeTitulos, filaDeFiltros] = screen.getAllByRole('row')
    const titulos = within(filaDeTitulos).getAllByRole('columnheader')
    expect(titulos.map((c) => c.textContent)).toEqual(['Nombre', 'Abreviatura', 'Artículos', 'Estado', 'Acciones'])
    for (const titulo of titulos.slice(0, 4)) expect(within(titulo).getByRole('button')).toBeInTheDocument()
    expect(titulos[0]).toHaveAttribute('aria-sort', 'ascending')
    expect(nombres()).toEqual(['Doypack', 'Sachet'])

    await userEvent.click(within(titulos[2]).getByRole('button'))
    expect(titulos[2]).toHaveAttribute('aria-sort', 'ascending')
    expect(nombres()).toEqual(['Sachet', 'Doypack'])

    const filtros = within(filaDeFiltros).getAllByRole('columnheader')
    expect(filtros[2]).toBeEmptyDOMElement()
    expect(filtros[4]).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: /limpiar/i })).not.toBeInTheDocument()
  })

  it('filtra por columna y muestra — sin abreviatura', async () => {
    await montar()

    expect(within(screen.getByRole('row', { name: /Sachet/ })).getByRole('cell', { name: '—' })).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Activa')

    expect(nombres()).toEqual(['Doypack'])
  })

  it('con artículos no se puede eliminar', async () => {
    await montar()

    expect(screen.getByRole('button', { name: 'Eliminar Doypack' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Eliminar Sachet' })).toBeEnabled()
  })

  it('el alta manda la abreviatura vacía como null', async () => {
    await montar()

    await userEvent.click(screen.getByRole('button', { name: 'Nueva presentación' }))
    await userEvent.type(screen.getByLabelText('Nombre'), ' Pouch ')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/catalogos/presentaciones', {
        nombre: 'Pouch',
        idEmpresa: null,
        activo: true,
        abreviatura: null,
      }),
    )
  })

  it('la edición conserva la empresa de la fila', async () => {
    await montar()

    await userEvent.click(screen.getByRole('button', { name: 'Editar Sachet' }))
    await userEvent.type(screen.getByLabelText('Abreviatura'), 'sch')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() =>
      expect(apiPutMock).toHaveBeenCalledWith('/catalogos/presentaciones/2', {
        nombre: 'Sachet',
        idEmpresa: 7,
        activo: false,
        abreviatura: 'sch',
      }),
    )
  })

  it('una baja rechazada muestra el mensaje del servidor en la confirmación', async () => {
    apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'presentacion_en_uso', 'La usa un artículo eliminado.'))
    await montar()

    await userEvent.click(screen.getByRole('button', { name: 'Eliminar Sachet' }))
    const puerta = screen.getByRole('alertdialog')
    await userEvent.click(within(puerta).getByRole('button', { name: /eliminar|confirmar|baja/i }))

    expect(await within(puerta).findByText(/La usa un artículo eliminado\./)).toBeInTheDocument()
  })
})
