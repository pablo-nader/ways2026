import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizarFilas, type LineaDeCompraFormulario } from '../../api/lineaDeCompra'
import type { AlicuotaIvaListado, ArticuloListado } from '../../api/tipos'
import { reiniciarToasts } from '../../toasts/toasts'
import { celdaDeItems, filaDeItems } from './ayudasDePruebaDeGrilla'
import { GrillaDeItemsDeCompra } from './GrillaDeItemsDeCompra'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../../api/cliente', () => ({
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

const { ErrorApi } = await import('../../api/cliente')

const ALICUOTAS: AlicuotaIvaListado[] = [
  { id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true },
  { id: 4, nombre: '10,5%', porcentaje: 10.5, codigoAfip: null, activo: true },
]

function articuloCreado(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    id: 77,
    codigoInterno: 'ART-77',
    nombre: 'Yerba nueva',
    descripcion: null,
    idArea: 4,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: 1,
    idAlicuotaIva: 3,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: 250,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: 0,
    costoNominal: 250,
    disponibleParaTodas: true,
    idsEmpresas: [],
    activo: true,
    controlaLote: false,
    acumulaEnVenta: true,
    idFamilia: null,
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    ...sobrescribir,
  } as ArticuloListado
}

/** Arnés con el mismo manejo de estado que la pantalla: cambios y bajas pasan por `normalizarFilas`. */
function Arnes({ puedeCrearArticulos = true, captura }: { puedeCrearArticulos?: boolean; captura: { lineas: LineaDeCompraFormulario[] } }) {
  const claveRef = useRef(100)
  const [lineas, setLineas] = useState(() => normalizarFilas([], 0))
  captura.lineas = lineas
  return (
    <GrillaDeItemsDeCompra
      lineas={lineas}
      alicuotas={ALICUOTAS}
      disabled={false}
      discriminaIva={false}
      preciosFinales={false}
      porcentajePorAlicuota={{ 3: 21, 4: 10.5 }}
      idProveedor={1}
      puedeCrearArticulos={puedeCrearArticulos}
      marcarFaltantes={false}
      cambiosDeProveedor={0}
      onCambio={(clave, cambios) => {
        const nueva = claveRef.current++
        setLineas((prev) => normalizarFilas(prev.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)), nueva))
      }}
      onQuitar={() => {}}
    />
  )
}

type Usuario = ReturnType<typeof userEvent.setup>

const botonMas = () => within(filaDeItems(0)).getByRole('button', { name: /^Crear artículo, línea \d+$/ })

async function abrirAltaRapida(usuario: Usuario) {
  await usuario.click(botonMas())
  const dialogo = await screen.findByRole('dialog', { name: 'Nuevo artículo' })
  await within(dialogo).findByRole('option', { name: 'Almacén' })
  await within(dialogo).findByRole('option', { name: '21%' })
  return dialogo
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  reiniciarToasts()
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos?busqueda=')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 25 })
    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([{ id: 4, nombre: 'Almacén', activo: true, orden: 1 }])
    if (/^\/catalogos\/(categorias|marcas|grupos)/.test(ruta)) return Promise.resolve([])
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve(ALICUOTAS)
    if (ruta === '/empresas' || ruta === '/catalogos/listas-precio' || ruta === '/familias') return Promise.resolve([])
    if (/^\/(articulos-base|catalogos\/(productos|variantes|presentaciones|unidades-medida))/.test(ruta)) return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
})

describe('GrillaDeItemsDeCompra — alta rápida desde la fila', () => {
  it('el "+" abre el alta rápida con lo que la fila ya tiene, y al crear la fila queda con el artículo, su costo y el código asociado', async () => {
    apiPostMock.mockResolvedValue(articuloCreado())
    const captura = { lineas: [] as LineaDeCompraFormulario[] }
    const usuario = userEvent.setup()
    render(<Arnes captura={captura} />)
    await usuario.type(celdaDeItems(0, 'Código'), 'AB-1')
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    await usuario.type(celdaDeItems(0, 'Cantidad'), '3')
    await usuario.type(celdaDeItems(0, 'Importe'), '100')

    const dialogo = await abrirAltaRapida(usuario)
    expect(within(dialogo).getByLabelText('Nombre')).toHaveValue('Yerba nueva')
    expect(within(dialogo).getByLabelText('Costo con IVA')).toHaveValue('100,00')

    const costo = within(dialogo).getByLabelText('Costo con IVA')
    await usuario.clear(costo)
    await usuario.type(costo, '250')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear y usar en la compra' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ nombre: 'Yerba nueva', costoLista: 250, codigoProveedor: 'AB-1' })
    const fila = captura.lineas[0]
    expect(fila).toMatchObject({ idArticulo: 77, descripcion: 'Yerba nueva', unidadDeMedida: 'Unidad', importe: 250, codigoProveedor: 'AB-1' })
    expect(celdaDeItems(0, 'Detalle')).toHaveValue('Yerba nueva')
    expect(celdaDeItems(0, 'Importe')).toHaveValue('250,00')
    // La cantidad tipeada no se toca y la grilla vuelve a tener una fila vacía al final.
    expect(celdaDeItems(0, 'Cantidad')).toHaveValue('3')
    expect(captura.lineas).toHaveLength(2)
  })

  it('con una cantidad ya tipeada la fila sigue en Unidad con el costo del modal y solo habilita el bulto', async () => {
    apiPostMock.mockResolvedValue(articuloCreado({ costoLista: 250, unidadesPorBulto: 12 }))
    const captura = { lineas: [] as LineaDeCompraFormulario[] }
    const usuario = userEvent.setup()
    render(<Arnes captura={captura} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    await usuario.type(celdaDeItems(0, 'Cantidad'), '3000')
    await usuario.type(celdaDeItems(0, 'Importe'), '0,3333')
    const dialogo = await abrirAltaRapida(usuario)
    const costo = within(dialogo).getByLabelText('Costo con IVA')
    await usuario.clear(costo)
    await usuario.type(costo, '250')

    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear y usar en la compra' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(captura.lineas[0]).toMatchObject({ importe: 250, unidadDeMedida: 'Unidad', cantidad: '3000', unidadesPorBulto: 12 })
  })

  it('sin cantidad tipeada, un alta con unidades por bulto deja la fila en Unidad con el costo por unidad y solo habilita el bulto', async () => {
    apiPostMock.mockResolvedValue(articuloCreado({ costoLista: 250, unidadesPorBulto: 12 }))
    const captura = { lineas: [] as LineaDeCompraFormulario[] }
    const usuario = userEvent.setup()
    render(<Arnes captura={captura} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    const dialogo = await abrirAltaRapida(usuario)
    await usuario.type(within(dialogo).getByLabelText('Costo con IVA'), '250')
    await usuario.type(within(dialogo).getByLabelText('Unidades por bulto'), '12')

    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear y usar en la compra' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ unidadesPorBulto: 12 })
    expect(captura.lineas[0]).toMatchObject({ unidadDeMedida: 'Unidad', unidadesPorBulto: 12, importe: 250, cantidad: '' })
  })

  it('un código de barras repetido deja el alta abierta y la fila como estaba', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'codigo_barra_duplicado', 'duplicado'))
    const captura = { lineas: [] as LineaDeCompraFormulario[] }
    const usuario = userEvent.setup()
    render(<Arnes captura={captura} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    const dialogo = await abrirAltaRapida(usuario)
    await usuario.type(within(dialogo).getByLabelText('Código de barras'), '7790001')

    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear y usar en la compra' }))

    expect(await within(dialogo).findByText('Ya hay un artículo con ese código de barras.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Nuevo artículo' })).toBeInTheDocument()
    expect(captura.lineas[0]).toMatchObject({ idArticulo: '', descripcion: 'Yerba nueva' })
  })

  it('un doble clic síncrono sobre el botón de crear emite un solo alta', async () => {
    apiPostMock.mockImplementation(() => new Promise<ArticuloListado>(() => {}))
    const usuario = userEvent.setup()
    render(<Arnes captura={{ lineas: [] }} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    const dialogo = await abrirAltaRapida(usuario)
    const boton = within(dialogo).getByRole('button', { name: 'Crear y usar en la compra' })

    await usuario.dblClick(boton)

    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })

  it('cancelar devuelve el foco al "+" y no toca la fila', async () => {
    const captura = { lineas: [] as LineaDeCompraFormulario[] }
    const usuario = userEvent.setup()
    render(<Arnes captura={captura} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    const dialogo = await abrirAltaRapida(usuario)

    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(botonMas()).toHaveFocus()
    expect(captura.lineas[0]).toMatchObject({ idArticulo: '', descripcion: 'Yerba nueva' })
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('desde el alta rápida se pasa al formulario completo, y al cancelar el foco vuelve al "+" aunque el alta rápida ya no esté', async () => {
    const usuario = userEvent.setup()
    render(<Arnes captura={{ lineas: [] }} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    const rapida = await abrirAltaRapida(usuario)

    await usuario.click(within(rapida).getByRole('button', { name: 'Formulario completo' }))
    const completo = await screen.findByRole('dialog', { name: 'Nuevo artículo' })
    expect(screen.queryByRole('button', { name: 'Formulario completo' })).not.toBeInTheDocument()
    expect(within(completo).getByLabelText('Nombre')).toHaveValue('Yerba nueva')
    await usuario.click(within(completo).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(botonMas()).toHaveFocus()
  })

  it('al pasar al formulario completo lleva lo tipeado en el alta rápida, no solo lo de la fila', async () => {
    const usuario = userEvent.setup()
    render(<Arnes captura={{ lineas: [] }} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')
    await usuario.type(celdaDeItems(0, 'Importe'), '100')
    const rapida = await abrirAltaRapida(usuario)
    const nombre = within(rapida).getByLabelText('Nombre')
    await usuario.clear(nombre)
    await usuario.type(nombre, 'Yerba corregida')
    await usuario.selectOptions(within(rapida).getByLabelText('Unidad de venta'), 'Peso')
    await usuario.selectOptions(within(rapida).getByLabelText('IVA'), '4')
    const costo = within(rapida).getByLabelText('Costo con IVA')
    await usuario.clear(costo)
    await usuario.type(costo, '250')

    await usuario.click(within(rapida).getByRole('button', { name: 'Formulario completo' }))

    const completo = await screen.findByRole('dialog', { name: 'Nuevo artículo' })
    expect(within(completo).getByLabelText('Nombre')).toHaveValue('Yerba corregida')
    expect(within(completo).getByLabelText('Unidad de venta')).toHaveValue('Peso')
    expect(within(completo).getByLabelText('Alícuota de IVA')).toHaveValue('4')
    expect(within(completo).getByLabelText('Costo de lista con IVA')).toHaveValue('250,00')
    await within(completo).findByRole('option', { name: 'Almacén' })
    expect(within(completo).getByLabelText('Área')).toHaveValue('4')
  })

  it('sin permiso para crear artículos no hay "+" ni Ctrl+Enter abre nada', async () => {
    const usuario = userEvent.setup()
    render(<Arnes captura={{ lineas: [] }} puedeCrearArticulos={false} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Yerba nueva')

    await usuario.keyboard('{Control>}{Enter}{/Control}')

    expect(within(filaDeItems(0)).queryByRole('button', { name: /^Crear artículo, línea \d+$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('Ctrl+Enter en el Detalle abre el alta rápida', async () => {
    const usuario = userEvent.setup()
    render(<Arnes captura={{ lineas: [] }} />)
    await usuario.type(celdaDeItems(0, 'Detalle'), 'Cosa')

    await usuario.keyboard('{Control>}{Enter}{/Control}')

    expect(await screen.findByRole('dialog', { name: 'Nuevo artículo' })).toBeInTheDocument()
  })
})
