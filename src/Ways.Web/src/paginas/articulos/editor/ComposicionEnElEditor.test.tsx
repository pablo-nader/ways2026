import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Articulos } from '../../Articulos'
import { ErrorApi } from '../../../api/cliente'
import type { ComposicionDeArticulo } from '../../../api/composicion'
import type { ArticuloListado, PuntoVentaListado } from '../../../api/tipos'
import { PuntoVentaContext } from '../../../puntoVenta/PuntoVentaContext'
import { Toaster } from '../../../toasts/Toaster'
import { reiniciarToasts } from '../../../toasts/toasts'

/**
 * La composición dentro del editor, a través de la pantalla de artículos: la cabecera, el costo de solo lectura en Precios y el
 * guardado, que escribe el artículo y la receta en dos pedidos.
 */

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()

vi.mock('../../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown])),
    putBinario: vi.fn(),
    delete: vi.fn(),
    descargar: vi.fn(),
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

function articulo(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    id: 31,
    codigoInterno: '2310',
    nombre: 'Pebete completo',
    descripcion: null,
    idArea: 1,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: null,
    idAlicuotaIva: 1,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: null,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: 0,
    impuestoInterno: 0,
    costoNominal: 365,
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
  }
}

const SIN_RECETA: ComposicionDeArticulo = { idArticulo: 31, esCompuesto: false, componentes: [], conceptos: [], costoTotal: null, alcanzaPara: null }

const RECETA: ComposicionDeArticulo = {
  idArticulo: 31,
  esCompuesto: true,
  componentes: [
    { idArticulo: 1, codigoInterno: '2301', nombre: 'Pebete', unidadVenta: 'Unidad', activo: true, cantidad: 1, costoUnitario: 320, costo: 320, stock: 4, alcanzaPara: 4 },
  ],
  conceptos: [{ nombre: 'Film', cantidad: 1, costoUnitario: 45, costo: 45 }],
  costoTotal: 365,
  alcanzaPara: 4,
}

const PEBETE = articulo({ id: 1, codigoInterno: '2301', nombre: 'Pebete', costoNominal: 320 })

type Entorno = { detalle?: ArticuloListado; receta?: ComposicionDeArticulo }

/** Orden en que se escribieron el artículo y la receta. */
const escrituras: string[] = []

function mockearApi({ detalle = articulo(), receta = RECETA }: Entorno = {}) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos/grilla')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 25, nombreListaPrecio: 'General' })
    if (ruta === '/articulos/31') return Promise.resolve(detalle)
    if (ruta === '/articulos/31/resumen') return Promise.resolve({ stock: [], ultimaCompra: null, costosOcultos: false })
    if (ruta === '/articulos/31/composicion?idPuntoVenta=2') return Promise.resolve(receta)
    if (ruta === '/articulos/31/composicion/candidatos?idPuntoVenta=2') {
      return Promise.resolve([{ idArticulo: 1, codigoInterno: '2301', nombre: 'Pebete', unidadVenta: 'Unidad', activo: true, costoUnitario: 320, stock: 4 }])
    }
    if (/^\/articulos\/1\/composicion$/.test(ruta)) return Promise.resolve(SIN_RECETA)
    if (/^\/articulos(\?|$)/.test(ruta)) return Promise.resolve({ items: [PEBETE], total: 1, pagina: 1, tamanio: 25 })
    if (ruta.startsWith('/stock?')) return Promise.resolve({ cantidad: 4 })
    if (/^\/articulos\/31\/(codigos-barra|codigos-proveedor|precios)$/.test(ruta)) return Promise.resolve([])
    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([{ id: 1, nombre: 'Almacén', activo: true, idEmpresa: null, orden: 1 }])
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([{ id: 1, nombre: 'IVA 21%', porcentaje: 21, codigoAfip: 5, activo: true }])
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos/listas-precio') {
      return Promise.resolve([{ id: 1, nombre: 'Minorista', idEmpresa: null, activo: true, esDefault: true, modo: 'Fija', idListaBase: null, porcentaje: null }])
    }
    if (ruta.startsWith('/parametros/redondeo_sugerencia_precio')) return Promise.resolve({ clave: 'redondeo_sugerencia_precio', valor: '10' })
    if (/^\/(catalogos|empresas|familias|ofertas|combos|articulos-base)/.test(ruta)) return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
  apiPutMock.mockImplementation((ruta: string, cuerpo: { componentes?: unknown[]; conceptos?: unknown[] }) => {
    if (ruta === '/articulos/31/guardado') {
      escrituras.push('articulo')
      return Promise.resolve(detalle)
    }
    if (/^\/articulos\/(31|55)\/composicion\?idPuntoVenta=2$/.test(ruta)) {
      escrituras.push('receta')
      return Promise.resolve((cuerpo.componentes?.length ?? 0) === 0 ? SIN_RECETA : RECETA)
    }
    return Promise.reject(new Error(`PUT no mockeado: ${ruta}`))
  })
  apiPostMock.mockImplementation((ruta: string) => {
    if (ruta === '/articulos/guardado') return Promise.resolve(articulo({ id: 55, codigoInterno: 'A0055', nombre: 'Combo nuevo' }))
    return Promise.reject(new Error(`POST no mockeado: ${ruta}`))
  })
}

const puntoVenta = { id: 2 } as PuntoVentaListado

function renderPantalla(ruta: string) {
  return render(
    <PuntoVentaContext.Provider value={{ puntosVenta: [puntoVenta], puntoVenta, elegir: vi.fn(), recargar: vi.fn() }}>
      <MemoryRouter initialEntries={[ruta]}>
        <Routes>
          <Route path="/articulos/*" element={<Articulos />} />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </PuntoVentaContext.Provider>,
  )
}

async function abrirEdicion(entorno: Entorno = {}) {
  mockearApi(entorno)
  renderPantalla('/articulos/edit/31')
  const d = await screen.findByRole('dialog', { name: 'Pebete completo' })
  await waitFor(() => expect(within(d).getByLabelText('Área')).toHaveValue('1'))
  await userEvent.click(within(d).getByRole('tab', { name: /Composición/ }))
  await within(d).findByRole('switch', { name: 'Artículo compuesto' })
  return d
}

async function abrirAlta() {
  mockearApi()
  renderPantalla('/articulos/create')
  const d = await screen.findByRole('dialog', { name: 'Nuevo artículo' })
  await userEvent.click(within(d).getByRole('button', { name: 'Sin familia' }))
  await within(d).findByRole('tab', { name: /General/ })
  await waitFor(() => expect(within(d).getByLabelText('Área')).toHaveValue('1'))
  await userEvent.type(within(d).getByLabelText('Nombre'), 'Combo nuevo')
  return d
}

async function irA(d: HTMLElement, pestana: RegExp) {
  await userEvent.click(within(d).getByRole('tab', { name: pestana }))
}

async function agregarPebete(d: HTMLElement) {
  await userEvent.click(within(d).getByRole('combobox', { name: 'Agregar componente' }))
  await userEvent.click(await within(d).findByRole('option', { name: /Pebete/ }))
}

const guardar = (d: HTMLElement) => within(d).getByRole('button', { name: /^Guardar$|Guardando/ })
const puts = (ruta: RegExp) => apiPutMock.mock.calls.filter((c) => ruta.test(c[0] as string)) as [string, Record<string, unknown>][]
const altas = () => apiPostMock.mock.calls.filter((c) => c[0] === '/articulos/guardado') as [string, { datos: Record<string, unknown> }][]

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  escrituras.length = 0
  reiniciarToasts()
})

describe('composición al editar', () => {
  it('la cabecera dice Compuesto y para cuántos alcanza, y la pestaña la cantidad de renglones', async () => {
    const d = await abrirEdicion()

    expect(within(d).getByText('Compuesto')).toHaveClass('ws-ed-pildora-info')
    expect(within(d).getByTestId('resumen-de-cabecera').textContent).toBe('Código 2310 · Alcanza para 4')
    expect(within(d).getByRole('tab', { name: /Composición/ })).toHaveTextContent('2')
    expect(within(d).getAllByRole('tab')[1]).toHaveTextContent('Composición')
  })

  it('en Precios el costo es de solo lectura: quedan IVA y Final, que sigue a la receta sin guardar', async () => {
    const d = await abrirEdicion()
    await userEvent.clear(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }))
    await userEvent.type(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }), '2')

    await irA(d, /Precios/)

    expect(within(d).getByLabelText('Final')).toHaveValue('$ 685,00')
    expect(within(d).getByLabelText('Final')).toHaveAttribute('readonly')
    expect(within(d).getByLabelText('IVA')).toBeEnabled()
    for (const campo of ['Por', 'Sin IVA', 'Con IVA', 'Imp. Int.', 'Descuento (%)']) {
      expect(within(d).queryByLabelText(campo)).not.toBeInTheDocument()
    }
  })

  it('cambiar solo la receta escribe solo la receta, con las dos listas', async () => {
    const d = await abrirEdicion()
    await userEvent.clear(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }))
    await userEvent.type(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }), '2')

    await userEvent.click(guardar(d))

    expect(await screen.findByText('Artículo guardado.')).toBeInTheDocument()
    expect(puts(/composicion/)[0][1]).toEqual({
      componentes: [{ idArticulo: 1, cantidad: 2 }],
      conceptos: [{ nombre: 'Film', cantidad: 1, costoUnitario: 45 }],
    })
    expect(escrituras).toEqual(['receta'])
  })

  it('con datos del artículo y de la receta escribe primero el artículo, sin costo cargado', async () => {
    const d = await abrirEdicion()
    // Un costo tipeado con el interruptor apagado no viaja si se vuelve a prender.
    await userEvent.click(within(d).getByRole('switch', { name: 'Artículo compuesto' }))
    await irA(d, /Precios/)
    await userEvent.type(within(d).getByLabelText('Con IVA'), '400')
    await irA(d, /Composición/)
    await userEvent.click(within(d).getByRole('switch', { name: 'Artículo compuesto' }))
    await userEvent.click(within(d).getByRole('button', { name: 'Quitar Film' }))
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')

    await userEvent.click(guardar(d))

    await waitFor(() => expect(escrituras).toEqual(['articulo', 'receta']))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoLista: null, descuentoProveedor: 0, impuestoInterno: 0 })
  })

  it('al convertir un artículo, el rechazo de la receta muestra el mensaje del servidor y conserva lo cargado', async () => {
    const d = await abrirEdicion({ receta: SIN_RECETA, detalle: articulo({ costoLista: 500, costoNominal: 500 }) })
    await userEvent.click(within(d).getByRole('switch', { name: 'Artículo compuesto' }))
    await agregarPebete(d)
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')
    apiPutMock.mockImplementationOnce(apiPutMock.getMockImplementation()!)
    apiPutMock.mockImplementationOnce(() =>
      Promise.reject(new ErrorApi(409, 'compuesto_con_stock', 'El artículo tiene stock: dejalo en cero antes de convertirlo en compuesto.')),
    )

    await userEvent.click(guardar(d))

    expect(await within(d).findByText(/dejalo en cero antes de convertirlo/)).toHaveAttribute('role', 'alert')
    expect(within(d).getByRole('tab', { name: /Composición/ })).toHaveAttribute('aria-selected', 'true')
    expect(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' })).toHaveValue('1')
    expect(await screen.findByText('El artículo se guardó, pero la composición no.')).toBeInTheDocument()
    expect(screen.queryByText('Artículo guardado.')).not.toBeInTheDocument()
    // La conversión todavía no ocurrió: el artículo viaja con el costo que tenía.
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoLista: 500 })
  })

  it('apagar el interruptor quita la receta con las dos listas vacías', async () => {
    const d = await abrirEdicion()
    await userEvent.click(within(d).getByRole('switch', { name: 'Artículo compuesto' }))

    await userEvent.click(guardar(d))

    await waitFor(() => expect(puts(/composicion/)).toHaveLength(1))
    expect(puts(/composicion/)[0][1]).toEqual({ componentes: [], conceptos: [] })
    expect(escrituras).toEqual(['receta'])
    await waitFor(() => expect(within(d).queryByText('Compuesto')).not.toBeInTheDocument())
  })

  it('si además se carga un costo, la receta se quita antes de escribir el artículo', async () => {
    const d = await abrirEdicion()
    await userEvent.click(within(d).getByRole('switch', { name: 'Artículo compuesto' }))
    await irA(d, /Precios/)
    await userEvent.type(within(d).getByLabelText('Con IVA'), '400')

    await userEvent.click(guardar(d))

    await waitFor(() => expect(escrituras).toEqual(['receta', 'articulo']))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoLista: 400 })
  })

  it('un compuesto sin artículos componentes no se puede guardar', async () => {
    const d = await abrirEdicion()

    await userEvent.click(within(d).getByRole('button', { name: 'Quitar Pebete' }))

    expect(guardar(d)).toBeDisabled()
  })
})

describe('composición en un alta', () => {
  async function prepararCompuesto() {
    const d = await abrirAlta()
    // Un costo cargado antes de volverlo compuesto no debe viajar en el alta.
    await irA(d, /Precios/)
    await userEvent.type(within(d).getByLabelText('Con IVA'), '900')
    await irA(d, /Composición/)
    await userEvent.click(within(d).getByRole('switch', { name: 'Artículo compuesto' }))
    await agregarPebete(d)
    return d
  }

  it('crea el artículo sin costo cargado y después su receta', async () => {
    const d = await prepararCompuesto()
    expect(within(d).getByText('Compuesto')).toBeInTheDocument()
    expect(within(d).getByText('Alcanza para 4')).toBeInTheDocument()

    await userEvent.click(guardar(d))

    expect(await screen.findByText(/creado con código interno A0055/)).toBeInTheDocument()
    expect(altas()[0][1].datos).toMatchObject({ costoLista: null, impuestoInterno: 0 })
    expect(puts(/55\/composicion/)[0][1]).toEqual({ componentes: [{ idArticulo: 1, cantidad: 1 }], conceptos: [] })
  })

  it('si la receta falla, reintentar no vuelve a crear el artículo', async () => {
    const d = await prepararCompuesto()
    apiPutMock.mockImplementationOnce(() => Promise.reject(new ErrorApi(409, 'componente_compuesto', 'Un compuesto no puede ser componente de otro.')))

    await userEvent.click(guardar(d))

    expect(await within(d).findByText('Un compuesto no puede ser componente de otro.')).toHaveAttribute('role', 'alert')
    expect(await screen.findByText('El artículo se creó, pero la composición no.')).toBeInTheDocument()
    expect(within(d).getByRole('button', { name: 'Cambiar familia' })).toBeDisabled()
    await irA(d, /General/)
    expect(within(d).getByLabelText('Nombre')).toBeDisabled()

    await userEvent.click(guardar(d))

    expect(await screen.findByText(/creado con código interno A0055/)).toBeInTheDocument()
    expect(altas()).toHaveLength(1)
    expect(puts(/55\/composicion/)).toHaveLength(2)
  })
})
