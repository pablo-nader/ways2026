import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../../api/cliente'
import { PresentacionYNombre } from './PresentacionYNombre'
import type { CamposDeNombre, CatalogosDeNombre } from './nombreDeArticulo'

const apiPostMock = vi.fn()
const apiGetMock = vi.fn()

vi.mock('../../../api/cliente', () => ({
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

const fila = (id: number, nombre: string) => ({ id, nombre, activo: true, idEmpresa: null })

const catalogosIniciales = {
  bases: [
    {
      id: 9,
      nombre: 'Shampoo Sedal',
      idProducto: 1,
      producto: 'Shampoo',
      idMarca: 2,
      marca: 'Sedal',
      idVariante: null,
      variante: null,
      cantidadArticulos: 1,
    },
  ],
  productos: [fila(1, 'Shampoo')],
  marcas: [fila(2, 'Sedal')],
  variantes: [fila(3, 'Ceramidas')],
  presentaciones: [{ ...fila(4, 'Doypack'), abreviatura: 'DP', articulos: 0 }],
  unidadesDeMedida: [{ ...fila(5, 'Mililitro'), abreviatura: 'ml' }],
}

const vacio: CamposDeNombre = {
  nombre: '',
  nombrePersonalizado: false,
  idArticuloBase: '',
  idProducto: '',
  idMarca: '',
  idVariante: '',
  idPresentacion: '',
  tamano: '',
  idUnidadMedida: '',
}

const alCrear = {
  alCrearBase: vi.fn(),
  alCrearProducto: vi.fn(),
  alCrearMarca: vi.fn(),
  alCrearVariante: vi.fn(),
  alCrearPresentacion: vi.fn(),
  alCrearUnidadDeMedida: vi.fn(),
}

let actuales: CamposDeNombre

function Anfitrion({
  inicial,
  presentaciones = catalogosIniciales.presentaciones,
}: {
  inicial: CamposDeNombre
  presentaciones?: CatalogosDeNombre['presentaciones']
}) {
  const [campos, setCampos] = useState(inicial)
  const [variantes, setVariantes] = useState<CatalogosDeNombre['variantes']>(catalogosIniciales.variantes)
  actuales = campos
  const catalogos: CatalogosDeNombre = {
    ...catalogosIniciales,
    ...alCrear,
    presentaciones,
    variantes,
    alCrearVariante: (nueva) => setVariantes((previo) => [...previo, nueva]),
  }
  return (
    <PresentacionYNombre
      prefijo="t"
      campos={campos}
      catalogos={catalogos}
      alCambiar={(parche) => setCampos((previo) => ({ ...previo, ...parche }))}
    />
  )
}

const montar = (inicial: CamposDeNombre = vacio) => render(<Anfitrion inicial={inicial} />)
const nombre = () => screen.getByLabelText('Nombre')

beforeEach(() => {
  apiPostMock.mockReset()
  apiGetMock.mockReset()
})

describe('PresentacionYNombre', () => {
  it('el nombre automático sigue a lo elegido; escribir lo personaliza y Restablecer lo vuelve', async () => {
    montar()
    expect(screen.getByText('Automático')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restablecer' })).not.toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Producto'), '1')
    await userEvent.selectOptions(screen.getByLabelText('Presentación'), '4')
    await userEvent.type(screen.getByLabelText('Tamaño'), '1,5')
    await userEvent.selectOptions(screen.getByLabelText('Unidad de medida'), '5')
    expect(nombre()).toHaveValue('Shampoo DP 1,5ml')

    await userEvent.type(nombre(), ' extra')
    expect(screen.getByText('Personalizado')).toBeInTheDocument()
    expect(nombre()).toHaveValue('Shampoo DP 1,5ml extra')

    await userEvent.click(screen.getByRole('button', { name: 'Restablecer' }))
    expect(screen.getByText('Automático')).toBeInTheDocument()
    expect(nombre()).toHaveValue('Shampoo DP 1,5ml')
    expect(nombre()).toHaveFocus()
  })

  it('con artículo base copia producto, marca y variante y los bloquea con el eslabón', async () => {
    montar({ ...vacio, idVariante: 3 })

    await userEvent.selectOptions(screen.getByLabelText('Artículo base'), '9')

    expect(actuales).toMatchObject({ idArticuloBase: 9, idProducto: 1, idMarca: 2, idVariante: '' })
    for (const etiqueta of ['Producto', 'Marca', 'Variante']) expect(screen.getByLabelText(etiqueta)).toBeDisabled()
    for (const alta of ['Nuevo producto', 'Nueva marca', 'Nueva variante']) {
      expect(screen.getByRole('button', { name: alta })).toBeDisabled()
    }
    expect(screen.getAllByTitle('Del artículo base')).toHaveLength(3)

    await userEvent.selectOptions(screen.getByLabelText('Artículo base'), '')
    expect(screen.getByLabelText('Producto')).toBeEnabled()
    expect(screen.queryByTitle('Del artículo base')).not.toBeInTheDocument()
  })

  it('el alta rápida de variante crea y elige; un nombre repetido elige el existente sin crear', async () => {
    apiPostMock.mockResolvedValue(fila(30, 'Keratina'))
    montar()

    await userEvent.click(screen.getByRole('button', { name: 'Nueva variante' }))
    await userEvent.type(within(screen.getByRole('dialog', { name: 'Nueva variante' })).getByLabelText('Nombre'), 'Keratina')
    await userEvent.click(screen.getByRole('button', { name: 'Crear' }))

    await waitFor(() => expect(actuales.idVariante).toBe(30))
    expect(apiPostMock).toHaveBeenCalledWith('/catalogos/variantes', { nombre: 'Keratina', idEmpresa: null, activo: true })

    await userEvent.click(screen.getByRole('button', { name: 'Nueva variante' }))
    await userEvent.type(within(screen.getByRole('dialog')).getByLabelText('Nombre'), ' ceramidas ')
    await userEvent.click(screen.getByRole('button', { name: 'Crear' }))

    expect(actuales.idVariante).toBe(3)
    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })

  it('la unidad de medida pide nombre y abreviatura', async () => {
    montar()

    await userEvent.click(screen.getByRole('button', { name: 'Nueva unidad de medida' }))

    const dialogo = screen.getByRole('dialog', { name: 'Nueva unidad de medida' })
    expect(within(dialogo).getByLabelText('Abreviatura')).toBeRequired()
  })

  it('el alta de artículo base arranca con lo elegido y una combinación existente se elige', async () => {
    montar({ ...vacio, idProducto: 1, idMarca: 2 })

    await userEvent.click(screen.getByRole('button', { name: 'Nuevo artículo base' }))
    const dialogo = screen.getByRole('dialog', { name: 'Nuevo artículo base' })
    expect(within(dialogo).getByLabelText('Producto')).toHaveValue('1')
    expect(within(dialogo).getByLabelText('Marca')).toHaveValue('2')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Crear' }))

    expect(actuales.idArticuloBase).toBe(9)
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['0', true],
    ['1,2345', true],
    ['1,5', false],
    ['', false],
  ])('el tamaño "%s" muestra error: %s', (tamano, conError) => {
    montar({ ...vacio, tamano })

    const campo = screen.getByLabelText('Tamaño')
    expect(screen.queryByText('El tamaño no es válido.') !== null).toBe(conError)
    expect(campo.getAttribute('aria-invalid') === 'true').toBe(conError)
  })

  it('el artículo base ocupa las tres columnas de la sección', () => {
    montar()

    expect(screen.getByLabelText('Artículo base').closest('.ws-ed-rejilla-3 > *')).toHaveClass('ws-ed-span-3')
  })

  it.each([
    ['inactiva', { activo: false }, ''],
    ['con otra abreviatura', {}, 'XX'],
  ])('una presentación repetida pero %s no se elige sola: el servidor decide', async (_, cambio, abreviatura) => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'nombre_duplicado', 'Ya existe ese nombre.'))
    render(<Anfitrion inicial={vacio} presentaciones={[{ ...catalogosIniciales.presentaciones[0], ...cambio }]} />)

    await userEvent.click(screen.getByRole('button', { name: 'Nueva presentación' }))
    const dialogo = screen.getByRole('dialog', { name: 'Nueva presentación' })
    await userEvent.type(within(dialogo).getByLabelText('Nombre'), 'doypack')
    if (abreviatura !== '') await userEvent.type(within(dialogo).getByLabelText('Abreviatura'), abreviatura)
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Crear' }))

    expect(await within(dialogo).findByText('Ya existe ese nombre.')).toBeInTheDocument()
    expect(actuales.idPresentacion).toBe('')
  })

  it('una presentación activa con la misma abreviatura se elige sin crear', async () => {
    montar()

    await userEvent.click(screen.getByRole('button', { name: 'Nueva presentación' }))
    const dialogo = screen.getByRole('dialog', { name: 'Nueva presentación' })
    await userEvent.type(within(dialogo).getByLabelText('Nombre'), 'Doypack')
    await userEvent.type(within(dialogo).getByLabelText('Abreviatura'), 'dp')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Crear' }))

    expect(actuales.idPresentacion).toBe(4)
    expect(apiPostMock).not.toHaveBeenCalled()
  })
})
