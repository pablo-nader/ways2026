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
const apiPutBinarioMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown])),
    putBinario: (...args: unknown[]) => apiPutBinarioMock(...(args as [string, unknown])),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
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

const CANDIDATO_PEBETE = { idArticulo: 1, codigoInterno: '2301', nombre: 'Pebete', unidadVenta: 'Unidad', activo: true, costoUnitario: 320, stock: 4 }
const CANDIDATO_POR_PESO = { idArticulo: 2, codigoInterno: '1180', nombre: 'Jamón', unidadVenta: 'Peso', activo: true, costoUnitario: 12400, stock: 2 }

let grupos: unknown[] = []
let proveedores: unknown[] = []

type Entorno = { detalle?: ArticuloListado; receta?: ComposicionDeArticulo }

/** Orden en que se escribieron el artículo y la receta. */
const escrituras: string[] = []

function mockearApi({ detalle = articulo(), receta = RECETA }: Entorno = {}) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos/grilla')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 25, nombreListaPrecio: 'General' })
    if (ruta === '/articulos/31') return Promise.resolve(detalle)
    if (ruta === '/articulos/31/resumen') return Promise.resolve({ stock: [], ultimaCompra: null, costosOcultos: false })
    if (ruta === '/articulos/31/composicion?idPuntoVenta=2') return Promise.resolve(receta)
    if (ruta === '/articulos/31/composicion/candidatos?idPuntoVenta=2') return Promise.resolve([CANDIDATO_PEBETE])
    if (ruta.startsWith('/articulos/composicion/candidatos?')) {
      const porPeso = ruta.includes('unidadVenta=Peso')
      return Promise.resolve([porPeso ? CANDIDATO_POR_PESO : CANDIDATO_PEBETE])
    }
    if (/^\/articulos\/31\/(codigos-barra|codigos-proveedor|precios)$/.test(ruta)) return Promise.resolve([])
    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([{ id: 1, nombre: 'Almacén', activo: true, idEmpresa: null, orden: 1 }])
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([{ id: 1, nombre: 'IVA 21%', porcentaje: 21, codigoAfip: 5, activo: true }])
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: proveedores, total: proveedores.length, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos/listas-precio') {
      return Promise.resolve([{ id: 1, nombre: 'Minorista', idEmpresa: null, activo: true, esDefault: true, modo: 'Fija', idListaBase: null, porcentaje: null }])
    }
    if (ruta.startsWith('/parametros/redondeo_sugerencia_precio')) return Promise.resolve({ clave: 'redondeo_sugerencia_precio', valor: '10' })
    if (ruta.startsWith('/empresas')) return Promise.resolve([{ id: 1, nombre: 'Ways', activo: true }])
    if (ruta.startsWith('/catalogos/grupos')) return Promise.resolve(grupos)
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
  apiPutBinarioMock.mockReset().mockResolvedValue({})
  apiDeleteMock.mockReset().mockResolvedValue(undefined)
  escrituras.length = 0
  grupos = []
  proveedores = []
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

const alerta = (d: HTMLElement, texto: string | RegExp) => within(d).queryByText(texto, { selector: '[role="alert"]' })
const interruptor = (d: HTMLElement) => within(d).getByRole('switch', { name: 'Artículo compuesto' })
const LOTES = 'Un artículo compuesto no controla lotes.'
const POR_PESO = 'Un artículo compuesto que se vende por peso solo admite componentes por peso.'

async function marcarControlaLote(d: HTMLElement) {
  await irA(d, /General/)
  await userEvent.click(within(d).getByRole('checkbox', { name: /lote/i }))
}

async function venderPor(d: HTMLElement, unidad: 'Unidad' | 'Peso' | 'Importe') {
  await irA(d, /General/)
  await userEvent.selectOptions(within(d).getByLabelText('Unidad de venta'), unidad)
}

/** La relectura del artículo devuelve lo que el servidor deja al quitar la receta: el costo calculado como costo de lista. */
function mockearCostoConservado({ fallos = 0 }: { fallos?: number } = {}) {
  const leer = apiGetMock.getMockImplementation()!
  let restantes = fallos
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta !== '/articulos/31' || !escrituras.includes('receta')) return leer(ruta)
    if (restantes > 0) {
      restantes -= 1
      return Promise.reject(new ErrorApi(500, 'error', 'Se cortó.'))
    }
    return Promise.resolve(articulo({ costoLista: 365, costoNominal: 365 }))
  })
}

describe('claves de los conceptos', () => {
  it('después de cambiar de pestaña, un concepto nuevo no pisa al anterior', async () => {
    const d = await abrirEdicion()
    await userEvent.click(within(d).getByRole('button', { name: 'Agregar concepto' }))
    await irA(d, /General/)
    await irA(d, /Composición/)
    await userEvent.click(within(d).getByRole('button', { name: 'Agregar concepto' }))

    await userEvent.type(within(d).getByRole('textbox', { name: 'Concepto 2' }), 'Bolsa')
    await userEvent.type(within(d).getByRole('textbox', { name: 'Concepto 3' }), 'Caja')

    expect(within(d).getByRole('textbox', { name: 'Concepto 2' })).toHaveValue('Bolsa')
    expect(within(d).getByRole('textbox', { name: 'Concepto 3' })).toHaveValue('Caja')
  })
})

describe('un compuesto que el servidor rechazaría no se guarda', () => {
  it.each([
    ['controla lotes', marcarControlaLote, LOTES],
    ['pasa a venderse por importe', (d: HTMLElement) => venderPor(d, 'Importe'), 'Un artículo compuesto no puede venderse por importe.'],
    ['pasa a venderse por peso con componentes por unidad', (d: HTMLElement) => venderPor(d, 'Peso'), POR_PESO],
  ])('al editar, si %s', async (_caso, cambiar, motivo) => {
    const d = await abrirEdicion()

    await cambiar(d)

    expect(guardar(d)).toBeDisabled()
    expect(alerta(d, `Composición: ${motivo}`)).toBeInTheDocument()
    await irA(d, /Composición/)
    expect(alerta(d, motivo)).toBeInTheDocument()
    expect(interruptor(d)).toBeEnabled()
    await userEvent.click(interruptor(d))
    expect(guardar(d)).toBeEnabled()
  })

  it('al editar, un artículo con lotes no deja prender el interruptor', async () => {
    const d = await abrirEdicion({ receta: SIN_RECETA, detalle: articulo({ controlaLote: true, costoLista: 500 }) })

    expect(interruptor(d)).toBeDisabled()
  })

  it('al editar, vaciar una cantidad dice por qué no se puede guardar', async () => {
    const d = await abrirEdicion()

    await userEvent.clear(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }))

    expect(guardar(d)).toBeDisabled()
    expect(alerta(d, 'Hay una cantidad vacía o inválida.')).toBeInTheDocument()
  })

  it.each([
    ['controla lotes', marcarControlaLote, LOTES],
    ['pasa a venderse por importe', (d: HTMLElement) => venderPor(d, 'Importe'), 'Un artículo compuesto no puede venderse por importe.'],
    ['pasa a venderse por peso con componentes por unidad', (d: HTMLElement) => venderPor(d, 'Peso'), POR_PESO],
  ])('en el alta, si %s después de armar la receta', async (_caso, cambiar, motivo) => {
    const d = await abrirAlta()
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await agregarPebete(d)
    expect(guardar(d)).toBeEnabled()

    await cambiar(d)

    expect(guardar(d)).toBeDisabled()
    expect(alerta(d, `Composición: ${motivo}`)).toBeInTheDocument()
    await irA(d, /Composición/)
    expect(alerta(d, motivo)).toBeInTheDocument()
  })
})

describe('alta con la receta rechazada', () => {
  async function conRecetaRechazada(costo: string | null) {
    const d = await abrirAlta()
    if (costo !== null) {
      await irA(d, /Precios/)
      await userEvent.type(within(d).getByLabelText('Con IVA'), costo)
    }
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await agregarPebete(d)
    const escribir = apiPutMock.getMockImplementation()!
    apiPutMock.mockImplementationOnce(() => Promise.reject(new ErrorApi(409, 'componente_compuesto', 'Un compuesto no puede ser componente de otro.')))
    apiPutMock.mockImplementation((ruta: string, cuerpo: { componentes?: unknown[] }) =>
      ruta === '/articulos/55/guardado' ? Promise.resolve(articulo({ id: 55, codigoInterno: 'A0055' })) : escribir(ruta, cuerpo),
    )
    await userEvent.click(guardar(d))
    await within(d).findByText('Un compuesto no puede ser componente de otro.')
    return d
  }

  it('apagado el interruptor, el costo cargado se guarda en el artículo ya creado', async () => {
    const d = await conRecetaRechazada('900')

    await userEvent.click(interruptor(d))
    await userEvent.click(guardar(d))

    expect(await screen.findByText(/creado con código interno A0055/)).toBeInTheDocument()
    expect(altas()).toHaveLength(1)
    expect(altas()[0][1].datos).toMatchObject({ costoLista: null })
    expect(puts(/55\/guardado/)).toHaveLength(1)
    expect(puts(/55\/guardado/)[0][1].datos).toMatchObject({ costoLista: 900, costoListaIncluyeIva: true })
    expect(puts(/55\/composicion/)).toHaveLength(1)
  })

  it('con el costo todavía sin escribir, cerrar pregunta antes', async () => {
    const d = await conRecetaRechazada('900')
    await userEvent.click(interruptor(d))

    await userEvent.click(within(d).getByRole('button', { name: 'Cancelar' }))

    expect(await screen.findByText('Hay cambios sin guardar en Precios y costo.')).toBeInTheDocument()
  })

  it('apagado el interruptor se puede cargar el costo, y sin cargarlo no se anuncia como un alta completa', async () => {
    const d = await conRecetaRechazada(null)
    await userEvent.click(interruptor(d))
    await irA(d, /General/)
    expect(within(d).getByLabelText('Nombre')).toBeEnabled()
    expect(within(d).getByLabelText('Código interno')).toHaveAttribute('readonly')

    await userEvent.click(guardar(d))

    expect(await screen.findByText('El artículo A0055 quedó creado sin composición y sin costo.')).toBeInTheDocument()
    expect(screen.queryByText(/creado con código interno/)).not.toBeInTheDocument()
  })

  it('la imagen cambiada o quitada después del alta también se escribe', async () => {
    const d = await conRecetaRechazada('900')
    await userEvent.click(interruptor(d))
    await irA(d, /General/)
    const archivo = new File(['x'], 'coca.png', { type: 'image/png' })
    await userEvent.upload(within(d).getByLabelText('Imagen del artículo'), archivo)

    await userEvent.click(guardar(d))

    await waitFor(() => expect(apiPutBinarioMock).toHaveBeenCalledWith('/articulos/55/imagen', archivo))
    expect(apiDeleteMock).not.toHaveBeenCalled()
  })

  it('quitar la imagen que ya se había subido la quita del artículo creado', async () => {
    const d = await abrirAlta()
    await userEvent.upload(within(d).getByLabelText('Imagen del artículo'), new File(['x'], 'coca.png', { type: 'image/png' }))
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await agregarPebete(d)
    const escribir = apiPutMock.getMockImplementation()!
    apiPutMock.mockImplementation((ruta: string, cuerpo: { componentes?: unknown[] }) =>
      ruta === '/articulos/55/guardado' ? Promise.resolve(articulo({ id: 55, codigoInterno: 'A0055' })) : escribir(ruta, cuerpo),
    )
    apiPutMock.mockImplementationOnce(() => Promise.reject(new ErrorApi(409, 'componente_compuesto', 'Un compuesto no puede ser componente de otro.')))
    await userEvent.click(guardar(d))
    await within(d).findByText('Un compuesto no puede ser componente de otro.')
    await userEvent.click(interruptor(d))
    await irA(d, /General/)
    await userEvent.click(within(d).getByRole('button', { name: 'Quitar imagen' }))

    await userEvent.click(guardar(d))

    await waitFor(() => expect(apiDeleteMock).toHaveBeenCalledWith('/articulos/55/imagen'))
    expect(apiPutBinarioMock).toHaveBeenCalledTimes(1)
  })

  it('un cambio del artículo hecho con el interruptor apagado viaja antes de la receta, sin costo', async () => {
    const d = await conRecetaRechazada('900')
    await userEvent.click(interruptor(d))
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))

    await userEvent.click(guardar(d))

    expect(await screen.findByText(/creado con código interno A0055/)).toBeInTheDocument()
    expect(puts(/55\/guardado/)[0][1].datos).toMatchObject({ descripcion: 'Para llevar', costoLista: null })
    const rutas = apiPutMock.mock.calls.map((c) => (c[0] as string).split('?')[0])
    expect(rutas).toEqual(['/articulos/55/composicion', '/articulos/55/guardado', '/articulos/55/composicion'])
  })
})

describe('quitar la receta al editar', () => {
  it.each([
    ['controlar lotes', marcarControlaLote, { controlaLote: true }],
    ['venderse por importe', (d: HTMLElement) => venderPor(d, 'Importe'), { unidadVenta: 'Importe' }],
    ['venderse por peso', (d: HTMLElement) => venderPor(d, 'Peso'), { unidadVenta: 'Peso' }],
  ])('en el mismo guardado que pasa a %s: primero la receta y después el artículo con el costo conservado', async (_caso, cambiar, esperado) => {
    const d = await abrirEdicion()
    mockearCostoConservado()
    await userEvent.click(interruptor(d))
    await cambiar(d)

    await userEvent.click(guardar(d))

    await waitFor(() => expect(escrituras).toEqual(['receta', 'articulo']))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ ...esperado, costoLista: 365, costoListaPor: 'Unidad', costoListaIncluyeIva: true })
  })

  it('con solo un descuento tipeado viaja el costo conservado más ese descuento', async () => {
    const d = await abrirEdicion()
    mockearCostoConservado()
    await userEvent.click(interruptor(d))
    await irA(d, /Precios/)
    await userEvent.clear(within(d).getByLabelText('Descuento (%)'))
    await userEvent.type(within(d).getByLabelText('Descuento (%)'), '10')

    await userEvent.click(guardar(d))

    await waitFor(() => expect(escrituras).toEqual(['receta', 'articulo']))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoLista: 365, descuentoProveedor: 10 })
  })

  it('si el artículo falla después, el reintento sigue mandando el costo conservado', async () => {
    const d = await abrirEdicion()
    mockearCostoConservado()
    await userEvent.click(interruptor(d))
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')
    const escribir = apiPutMock.getMockImplementation()!
    apiPutMock.mockImplementationOnce(escribir)
    apiPutMock.mockImplementationOnce(() => Promise.reject(new ErrorApi(400, 'datos_requeridos', 'Faltan datos.')))

    await userEvent.click(guardar(d))
    expect(await within(d).findByText('Faltan datos del artículo.')).toBeInTheDocument()
    await userEvent.click(guardar(d))

    await waitFor(() => expect(puts(/guardado/)).toHaveLength(2))
    expect(puts(/guardado/)[1][1].datos).toMatchObject({ costoLista: 365, descripcion: 'Para llevar' })
    expect(puts(/composicion/)).toHaveLength(1)
  })

  it('si la relectura falla no manda el artículo, y el reintento lo manda recién con el costo leído', async () => {
    const d = await abrirEdicion()
    mockearCostoConservado({ fallos: 1 })
    await userEvent.click(interruptor(d))
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')

    await userEvent.click(guardar(d))

    expect(await within(d).findByText('La composición se guardó, pero no se pudieron actualizar los datos del artículo.')).toBeInTheDocument()
    expect(puts(/guardado/)).toHaveLength(0)
    expect(screen.queryByText('Artículo guardado.')).not.toBeInTheDocument()

    await userEvent.click(guardar(d))

    await waitFor(() => expect(puts(/guardado/)).toHaveLength(1))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoLista: 365, descripcion: 'Para llevar' })
  })

  it('si la relectura posterior a escribir artículo y receta falla, se avisa y el guardado siguiente relee antes de mandar', async () => {
    const d = await abrirEdicion({ receta: SIN_RECETA, detalle: articulo({ costoLista: 500, costoNominal: 500 }) })
    mockearCostoConservado({ fallos: 1 })
    await userEvent.click(interruptor(d))
    await agregarPebete(d)
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')

    await userEvent.click(guardar(d))

    expect(await within(d).findByText('La composición se guardó, pero no se pudieron actualizar los datos del artículo.')).toBeInTheDocument()
    expect(screen.queryByText('Artículo guardado.')).not.toBeInTheDocument()
    expect(escrituras).toEqual(['articulo', 'receta'])
    const lecturas = () => apiGetMock.mock.calls.filter((c) => c[0] === '/articulos/31').length
    const antes = lecturas()
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Otra')

    await userEvent.click(guardar(d))

    await waitFor(() => expect(puts(/guardado/)).toHaveLength(2))
    expect(lecturas()).toBeGreaterThan(antes)
    expect(puts(/guardado/)[1][1].datos).toMatchObject({ costoLista: null })
  })

  it('un compuesto que cambia la receta y pasa a venderse por peso escribe primero la receta', async () => {
    const d = await abrirEdicion()
    await userEvent.click(within(d).getByRole('button', { name: 'Quitar Pebete' }))
    await venderPor(d, 'Peso')
    await irA(d, /Composición/)
    apiGetMock.mockImplementationOnce(() => Promise.resolve([CANDIDATO_POR_PESO]))
    await userEvent.click(within(d).getByRole('combobox', { name: 'Agregar componente' }))
    await userEvent.click(await within(d).findByRole('option', { name: /Jamón/ }))

    await userEvent.click(guardar(d))

    await waitFor(() => expect(escrituras).toEqual(['receta', 'articulo']))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ unidadVenta: 'Peso', costoLista: null })
  })
})

describe('relectura fallida sin escritura del artículo', () => {
  it('avisa y no anuncia un guardado completo', async () => {
    const d = await abrirEdicion()
    mockearCostoConservado({ fallos: 1 })
    await userEvent.clear(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }))
    await userEvent.type(within(d).getByRole('textbox', { name: 'Cantidad de Pebete' }), '2')

    await userEvent.click(guardar(d))

    expect(await within(d).findByText('La composición se guardó, pero no se pudieron actualizar los datos del artículo.')).toBeInTheDocument()
    expect(screen.queryByText('Artículo guardado.')).not.toBeInTheDocument()
    expect(escrituras).toEqual(['receta'])
  })
})

describe('un costo por bulto sin unidades', () => {
  async function porBultoSinUnidades(d: HTMLElement) {
    await irA(d, /Precios/)
    await userEvent.selectOptions(within(d).getByLabelText('Por'), 'Bulto')
  }

  it('no bloquea el alta de un compuesto ni viaja como base', async () => {
    const d = await abrirAlta()
    await porBultoSinUnidades(d)
    expect(guardar(d)).toBeDisabled()
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await agregarPebete(d)

    await userEvent.click(guardar(d))

    await waitFor(() => expect(altas()).toHaveLength(1))
    expect(altas()[0][1].datos).toMatchObject({ costoListaPor: 'Unidad', costoLista: null })
  })

  it('al convertir viaja el costo guardado por unidad', async () => {
    const d = await abrirEdicion({ receta: SIN_RECETA, detalle: articulo({ costoLista: 500, costoNominal: 500 }) })
    await porBultoSinUnidades(d)
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await agregarPebete(d)

    await userEvent.click(guardar(d))

    await waitFor(() => expect(puts(/guardado/)).toHaveLength(1))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoListaPor: 'Unidad', costoLista: 500, costoListaIncluyeIva: true })
  })

  it('no bloquea un compuesto guardado que arrastra esa base', async () => {
    const d = await abrirEdicion({ detalle: articulo({ costoListaPor: 'Bulto' }) })
    await irA(d, /General/)
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Para llevar')

    await userEvent.click(guardar(d))

    await waitFor(() => expect(puts(/guardado/)).toHaveLength(1))
    expect(puts(/guardado/)[0][1].datos).toMatchObject({ costoListaPor: 'Unidad', costoLista: null })
  })
})

describe('el buscador dentro del editor', () => {
  it('Escape sobre la lista abierta la cierra y no el editor', async () => {
    const d = await abrirEdicion()
    await userEvent.click(within(d).getByRole('combobox', { name: 'Agregar componente' }))
    await within(d).findByRole('option', { name: /Pebete/ })

    await userEvent.keyboard('{Escape}')

    expect(within(d).queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Pebete completo' })).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pebete completo' })).not.toBeInTheDocument())
  })

  it('en el alta pide los candidatos al servidor según la unidad de venta', async () => {
    const d = await abrirAlta()
    await venderPor(d, 'Peso')
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await userEvent.click(within(d).getByRole('combobox', { name: 'Agregar componente' }))

    expect(await within(d).findByRole('option', { name: /Jamón/ })).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenCalledWith('/articulos/composicion/candidatos?unidadVenta=Peso&idPuntoVenta=2')
  })
})

describe('sugerencia de precio de un compuesto', () => {
  const sugerencia = (d: HTMLElement) => d.querySelector('.ws-ed-sugerencia')?.textContent

  it.each([
    ['del grupo', { idGrupo: 4 }, '50 % del grupo', '$ 550,00', '$ 547,50'],
    ['del proveedor', { idProveedorHabitual: 6 }, '20 % del proveedor', '$ 440,00', '$ 438,00'],
  ])('al editar usa el costo de la receta y el margen %s', async (_origen, asignacion, margen, sugerido, exacto) => {
    grupos = [{ id: 4, nombre: 'Panadería', margen: 50, activo: true, idEmpresa: null }]
    proveedores = [{ id: 6, razonSocial: 'La Espiga', nombre: 'La Espiga', margen: 20, activo: true }]
    const d = await abrirEdicion({ detalle: articulo({ ...asignacion, costoNominal: 999 }) })

    await irA(d, /Precios/)

    await waitFor(() => expect(sugerencia(d)).toBe(`Sugerido${sugerido}Exacto${exacto}Margen${margen}RedondeoHacia arriba, a $ 10Usar en Minorista`))
  })

  it.each([
    ['del grupo', 'Grupo', '4', '50 % del grupo', '$ 480,00', '$ 480,00'],
    ['del proveedor', 'Proveedor habitual', '6', '20 % del proveedor', '$ 390,00', '$ 384,00'],
  ])('en el alta usa el costo de la receta y el margen %s', async (_origen, campo, id, margen, sugerido, exacto) => {
    grupos = [{ id: 4, nombre: 'Panadería', margen: 50, activo: true, idEmpresa: null }]
    proveedores = [{ id: 6, razonSocial: 'La Espiga', nombre: 'La Espiga', margen: 20, activo: true }]
    const d = await abrirAlta()
    await irA(d, /General/)
    await userEvent.selectOptions(within(d).getByLabelText(campo), id)
    await irA(d, /Composición/)
    await userEvent.click(interruptor(d))
    await agregarPebete(d)

    await irA(d, /Precios/)

    await waitFor(() => expect(sugerencia(d)).toBe(`Sugerido${sugerido}Exacto${exacto}Margen${margen}RedondeoHacia arriba, a $ 10Usar en Minorista`))
  })
})
