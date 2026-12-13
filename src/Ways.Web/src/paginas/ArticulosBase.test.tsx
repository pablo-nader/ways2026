import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../api/cliente'
import type { ArticuloBaseDetalle, ArticuloBaseListado } from '../api/tipos'
import { Toaster } from '../toasts/Toaster'
import { ArticulosBase } from './ArticulosBase'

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

const shampoo: ArticuloBaseListado = {
  id: 1,
  nombre: 'Shampoo Sedal',
  idProducto: 10,
  producto: 'Shampoo',
  idMarca: 20,
  marca: 'Sedal',
  idVariante: null,
  variante: null,
  cantidadArticulos: 2,
}
const arroz: ArticuloBaseListado = {
  id: 2,
  nombre: 'Arroz',
  idProducto: 11,
  producto: 'Arroz',
  idMarca: null,
  marca: null,
  idVariante: null,
  variante: null,
  cantidadArticulos: 0,
}
const detalle: ArticuloBaseDetalle = {
  ...shampoo,
  articulos: [
    { id: 100, nombre: 'Shampoo Sedal 340ml', nombrePersonalizado: false },
    { id: 101, nombre: 'Promo invierno', nombrePersonalizado: true },
  ],
}

function responder(ruta: string) {
  if (ruta === '/articulos-base') return Promise.resolve([shampoo, arroz])
  if (ruta === '/articulos-base/1') return Promise.resolve(detalle)
  if (ruta.startsWith('/catalogos/productos')) {
    return Promise.resolve([
      { id: 10, nombre: 'Shampoo', activo: true, idEmpresa: null },
      { id: 11, nombre: 'Arroz', activo: true, idEmpresa: null },
    ])
  }
  if (ruta.startsWith('/catalogos/marcas')) return Promise.resolve([{ id: 20, nombre: 'Sedal', activo: true, idEmpresa: null }])
  if (ruta.startsWith('/catalogos/variantes')) return Promise.resolve([])
  return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
}

async function montar() {
  render(
    <MemoryRouter>
      <ArticulosBase />
      <Toaster />
    </MemoryRouter>,
  )
  await screen.findByRole('cell', { name: 'Shampoo Sedal' })
}

async function abrirShampoo() {
  await montar()
  await userEvent.click(screen.getByRole('button', { name: 'Editar Shampoo Sedal' }))
  const dialogo = screen.getByRole('dialog', { name: 'Shampoo Sedal' })
  await within(dialogo).findByRole('cell', { name: /Promo invierno/ })
  return dialogo
}

beforeEach(() => {
  apiGetMock.mockReset().mockImplementation(responder)
  apiPostMock.mockReset().mockResolvedValue({ ...arroz, articulos: [] })
  apiPutMock.mockReset().mockResolvedValue(detalle)
  apiDeleteMock.mockReset().mockResolvedValue(undefined)
})

describe('ArticulosBase', () => {
  it('todas las columnas de datos ordenan, arranca por nombre y Artículos no se filtra', async () => {
    await montar()

    const [filaDeTitulos, filaDeFiltros] = screen.getAllByRole('row')
    const titulos = within(filaDeTitulos).getAllByRole('columnheader')
    expect(titulos.map((c) => c.textContent)).toEqual(['Nombre', 'Producto', 'Marca', 'Variante', 'Artículos', 'Acciones'])
    for (const titulo of titulos.slice(0, 5)) expect(within(titulo).getByRole('button')).toBeInTheDocument()
    expect(titulos[0]).toHaveAttribute('aria-sort', 'ascending')

    const filtros = within(filaDeFiltros).getAllByRole('columnheader')
    expect(filtros[4]).toBeEmptyDOMElement()
    expect(filtros[5]).toBeEmptyDOMElement()

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por marca'), 'Sedal')
    expect(screen.getByRole('button', { name: 'Editar Shampoo Sedal' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar Arroz' })).not.toBeInTheDocument()
  })

  it('activar un encabezado de la grilla la ordena y lo anuncia', async () => {
    await montar()
    const nombres = () =>
      screen
        .getAllByRole('row')
        .slice(2)
        .map((fila) => within(fila).getAllByRole('cell')[0].textContent)
    const [filaDeTitulos] = screen.getAllByRole('row')
    const titulo = (i: number) => within(filaDeTitulos).getAllByRole('columnheader')[i]
    const activar = (i: number) => userEvent.click(within(titulo(i)).getByRole('button'))

    expect(nombres()).toEqual(['Arroz', 'Shampoo Sedal'])
    await activar(0)
    expect(titulo(0)).toHaveAttribute('aria-sort', 'descending')
    expect(nombres()).toEqual(['Shampoo Sedal', 'Arroz'])

    await activar(4)
    expect(titulo(4)).toHaveAttribute('aria-sort', 'ascending')
    expect(titulo(0)).toHaveAttribute('aria-sort', 'none')
    expect(nombres()).toEqual(['Arroz', 'Shampoo Sedal'])

    await activar(1)
    expect(titulo(1)).toHaveAttribute('aria-sort', 'ascending')
    await activar(1)
    expect(titulo(1)).toHaveAttribute('aria-sort', 'descending')
    expect(nombres()).toEqual(['Shampoo Sedal', 'Arroz'])
  })

  it('el encabezado de la grilla de artículos del modal ordena en los dos sentidos', async () => {
    const dialogo = await abrirShampoo()
    const celdas = () =>
      within(dialogo)
        .getAllByRole('row')
        .slice(2)
        .map((fila) => within(fila).getAllByRole('cell')[0].textContent)
    const titulo = () => within(within(dialogo).getAllByRole('row')[0]).getAllByRole('columnheader')[0]

    expect(celdas()).toEqual(['Shampoo Sedal 340ml', 'Promo inviernoPersonalizado'])
    await userEvent.click(within(titulo()).getByRole('button'))
    expect(titulo()).toHaveAttribute('aria-sort', 'ascending')
    expect(celdas()).toEqual(['Promo inviernoPersonalizado', 'Shampoo Sedal 340ml'])
    await userEvent.click(within(titulo()).getByRole('button'))
    expect(titulo()).toHaveAttribute('aria-sort', 'descending')
    expect(celdas()).toEqual(['Shampoo Sedal 340ml', 'Promo inviernoPersonalizado'])
  })

  it('la grilla de artículos del modal filtra por artículo', async () => {
    const dialogo = await abrirShampoo()

    await userEvent.type(within(dialogo).getByLabelText('Filtrar por artículo'), 'invierno')

    expect(within(dialogo).getByRole('cell', { name: /Promo invierno/ })).toBeInTheDocument()
    expect(within(dialogo).queryByRole('cell', { name: /340ml/ })).not.toBeInTheDocument()
  })

  it('el modal se siembra con la base recién leída, no con la fila, y espera para dejar editar', async () => {
    let entregar: (leida: ArticuloBaseDetalle) => void = () => {}
    apiGetMock.mockImplementation((ruta: string) =>
      ruta === '/articulos-base/1' ? new Promise<ArticuloBaseDetalle>((resolver) => (entregar = resolver)) : responder(ruta),
    )
    await montar()
    await userEvent.click(screen.getByRole('button', { name: 'Editar Shampoo Sedal' }))
    const dialogo = screen.getByRole('dialog')
    await within(dialogo).findByRole('option', { name: 'Arroz' })

    for (const etiqueta of ['Producto', 'Marca', 'Variante']) expect(within(dialogo).getByLabelText(etiqueta)).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Guardar' })).toBeDisabled()

    entregar({ ...detalle, idProducto: 11, producto: 'Arroz' })

    await waitFor(() => expect(within(dialogo).getByLabelText('Producto')).toHaveValue('11'))
    expect(within(dialogo).getByLabelText('Producto')).toBeEnabled()
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(apiPutMock).toHaveBeenCalledWith('/articulos-base/1', { idProducto: 11, idMarca: 20, idVariante: null }))
  })

  it.each([
    ['una quita pendiente', (d: HTMLElement) => userEvent.click(within(d).getAllByRole('button', { name: 'Quitar de la base' })[0])],
    ['un selector cambiado', (d: HTMLElement) => userEvent.selectOptions(within(d).getByLabelText('Producto'), '11')],
  ])('con %s no se puede salir a editar un artículo', async (_, cambiar) => {
    const dialogo = await abrirShampoo()
    await within(dialogo).findByRole('option', { name: 'Arroz' })

    await cambiar(dialogo)

    expect(within(dialogo).queryByRole('link', { name: 'Editar artículo' })).not.toBeInTheDocument()
    for (const boton of within(dialogo).getAllByRole('button', { name: 'Editar artículo' })) expect(boton).toBeDisabled()
  })

  it('mientras guarda tampoco se puede salir a editar un artículo', async () => {
    apiPutMock.mockReturnValue(new Promise(() => {}))
    const dialogo = await abrirShampoo()

    await userEvent.click(within(dialogo).getByRole('button', { name: 'Guardar' }))

    expect(within(dialogo).queryByRole('link', { name: 'Editar artículo' })).not.toBeInTheDocument()
    expect(within(dialogo).getAllByRole('button', { name: 'Editar artículo' })[0]).toBeDisabled()
  })

  it('solo se elimina una base sin artículos, y el rechazo del servidor se muestra', async () => {
    apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'articulo_base_en_uso', 'La usa un artículo eliminado.'))
    await montar()

    expect(screen.getByRole('button', { name: 'Eliminar Shampoo Sedal' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Eliminar Arroz' }))
    const puerta = screen.getByRole('alertdialog')
    await userEvent.click(within(puerta).getByRole('button', { name: /eliminar|confirmar|baja/i }))

    expect(await within(puerta).findByText(/La usa un artículo eliminado\./)).toBeInTheDocument()
  })

  it('el detalle lista los artículos, marca los personalizados y quita al guardar', async () => {
    const dialogo = await abrirShampoo()

    expect(within(dialogo).getByText('Personalizado')).toBeInTheDocument()
    expect(within(dialogo).getAllByRole('link', { name: 'Editar artículo' })[0]).toHaveAttribute('href', '/articulos/edit/100')
    const columnas = within(within(dialogo).getAllByRole('row')[0]).getAllByRole('columnheader')
    expect(within(columnas[0]).getByRole('button')).toBeInTheDocument()

    await userEvent.click(within(dialogo).getAllByRole('button', { name: 'Quitar de la base' })[1])
    expect(within(dialogo).queryByRole('cell', { name: /Promo invierno/ })).not.toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Guardar' }))

    await waitFor(() =>
      expect(apiPutMock).toHaveBeenCalledWith('/articulos-base/1', {
        idProducto: 10,
        idMarca: 20,
        idVariante: null,
        idsArticulosAQuitar: [101],
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('el alta nueva exige algún dato y muestra el rechazo por duplicado', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'articulo_base_duplicado', 'Ya existe esa combinación.'))
    await montar()

    await userEvent.click(screen.getByRole('button', { name: 'Nuevo artículo base' }))
    const dialogo = screen.getByRole('dialog', { name: 'Nuevo artículo base' })
    expect(within(dialogo).getByRole('button', { name: 'Guardar' })).toBeDisabled()

    await within(dialogo).findByRole('option', { name: 'Arroz' })
    await userEvent.selectOptions(within(dialogo).getByLabelText('Producto'), '11')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Guardar' }))

    expect(await within(dialogo).findByText('Ya existe esa combinación.')).toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledWith('/articulos-base', { idProducto: 11, idMarca: null, idVariante: null })
  })
})
