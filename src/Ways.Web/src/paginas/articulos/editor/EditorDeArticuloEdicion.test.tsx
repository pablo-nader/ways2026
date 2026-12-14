import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Articulos } from '../../Articulos'
import { ErrorApi } from '../../../api/cliente'
import { AuthContext } from '../../../auth/AuthContext'
import { Toaster } from '../../../toasts/Toaster'
import { reiniciarToasts } from '../../../toasts/toasts'
import {
  ROL,
  type ArticuloListado,
  type ComboListado,
  type FamiliaDetalle,
  type FilaDeGrillaDeArticulos,
  type HistorialDePrecio,
  type ListaPrecioListado,
  type OfertaListado,
  type ResumenDeArticulo,
  type UsuarioAutenticado,
} from '../../../api/tipos'

/**
 * La edición con el editor nuevo, a través de la pantalla de artículos en `/articulos/edit/31`: cabecera, cinco pestañas, UN solo
 * Guardar (`PUT /api/articulos/{id}/guardado`) con solo lo que cambió, programar precios, historial inline y la pestaña de ofertas
 * y combos. La pregunta de alcance y la salida de la familia viven en `ArticulosFamilias.test.tsx`.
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
    datos: Record<string, unknown> | undefined
    constructor(estado: number, codigo: string, mensaje: string, datos?: Record<string, unknown>) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
      this.datos = datos
    }
  },
}))

// ---- fixtures ----------------------------------------------------------------------------------------------

function articulo(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    id: 31,
    codigoInterno: 'A0031',
    nombre: 'Coca-Cola 2,25 L',
    descripcion: null,
    idArea: 1,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: 4,
    idAlicuotaIva: 5,
    unidadVenta: 'Unidad',
    unidadesPorBulto: 8,
    esProducto: true,
    costoLista: 2100,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: 10,
    impuestoInterno: 0,
    costoNominal: 1890,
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

function lista(sobrescribir: Partial<ListaPrecioListado>): ListaPrecioListado {
  return { id: 1, nombre: 'Minorista', idEmpresa: null, activo: true, esDefault: false, modo: 'Fija', idListaBase: null, porcentaje: null, ...sobrescribir } as ListaPrecioListado
}

const LISTAS = [
  lista({ id: 1, nombre: 'Minorista', esDefault: true }),
  lista({ id: 2, nombre: 'Mayorista' }),
  lista({ id: 3, nombre: 'Online', modo: 'Derivada', idListaBase: 1, porcentaje: 5 }),
]

function filaGrilla(sobrescribir: Partial<FilaDeGrillaDeArticulos> = {}): FilaDeGrillaDeArticulos {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 31,
    codigoInterno: 'A0031',
    nombre: 'Coca-Cola 2,25 L',
    precio: 2950,
    costoNominal: 1890,
    idProveedorHabitual: 4,
    proveedor: null,
    activo: true,
    idFamilia: null,
    familia: null,
    stock: 48,
    ...sobrescribir,
  }
}

function oferta(sobrescribir: Partial<OfertaListado> = {}): OfertaListado {
  return {
    id: 5,
    nombre: '2x1 en gaseosas',
    idEmpresa: null,
    idArticulo: null,
    idGrupo: null,
    idCategoria: null,
    idFamilia: 7,
    fechaDesde: null,
    fechaHasta: null,
    horaDesde: null,
    horaHasta: null,
    diasSemana: [],
    cantidadMinima: null,
    soloMultiplos: false,
    precioUnitario: null,
    porcentaje: 15,
    importeFijo: null,
    prioridad: 1,
    acumulable: false,
    activo: true,
    disponibleOnline: true,
    idsListas: [],
    ...sobrescribir,
  }
}

function combo(sobrescribir: Partial<ComboListado> = {}): ComboListado {
  return {
    id: 9,
    codigo: 9,
    nombre: 'Fernet + Coca',
    precio: 18900,
    idEmpresa: null,
    activo: true,
    disponibleOnline: true,
    componentes: [
      { idArticulo: 10, idFamilia: null, nombre: 'Fernet', cantidad: 1, disponible: true },
      { idArticulo: 31, idFamilia: null, nombre: 'Coca-Cola 2,25 L', cantidad: 2, disponible: true },
    ],
    ...sobrescribir,
  }
}

const HISTORIAL: HistorialDePrecio[] = [
  { id: 4, precio: 3090, vigenteDesde: '2999-12-15T00:00:00Z', vigenteHasta: null },
  { id: 3, precio: 2950, vigenteDesde: '2026-12-01T08:00:00Z', vigenteHasta: null },
  { id: 2, precio: 2790, vigenteDesde: '2026-11-15T08:00:00Z', vigenteHasta: '2026-12-01T08:00:00Z' },
]

function detalleDeLaFamilia(): FamiliaDetalle {
  return {
    id: 7,
    nombre: 'Gaseosas',
    activo: true,
    articulos: [
      { id: 31, codigoInterno: 'A0031', nombre: 'Coca-Cola 2,25 L', idMarca: null, activo: true },
      { id: 32, codigoInterno: 'A0032', nombre: 'Sprite 2,25 L', idMarca: null, activo: true },
    ],
    valores: {
      idArea: 1,
      idCategoria: null,
      idGrupo: null,
      idProveedorHabitual: 4,
      idAlicuotaIva: 5,
      unidadVenta: 'Unidad',
      unidadesPorBulto: 8,
      esProducto: true,
      controlaLote: false,
      acumulaEnVenta: true,
      costoLista: 2100,
      costoListaPor: 'Unidad',
      costoListaIncluyeIva: true,
      descuentoProveedor: 10,
      impuestoInterno: 0,
      costoNominal: 1890,
    },
    precios: [],
  }
}

type Entorno = {
  detalle?: ArticuloListado
  historial?: HistorialDePrecio[]
  ofertas?: OfertaListado[]
  combos?: ComboListado[]
  familia?: FamiliaDetalle
  /** El resumen de la cabecera; `'fallo'` hace que la lectura rechace. */
  resumen?: ResumenDeArticulo | 'fallo'
}

const RESUMEN: ResumenDeArticulo = {
  stock: [
    { idSucursal: 1, sucursal: 'Casa Central', cantidad: 30 },
    { idSucursal: 2, sucursal: 'Depósito Norte', cantidad: 18.5 },
  ],
  ultimaCompra: { fecha: '2026-10-11', proveedor: 'Distribuidora Norte', costo: 1890.5 },
  costosOcultos: false,
}

function mockearApi(entorno: Entorno = {}) {
  const detalle = entorno.detalle ?? articulo()
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos/grilla')) {
      return Promise.resolve({ items: [filaGrilla()], total: 1, pagina: 1, tamanio: 25, nombreListaPrecio: 'Minorista' })
    }
    if (ruta === '/articulos/31') return Promise.resolve(detalle)
    if (ruta === '/articulos/31/resumen') {
      return entorno.resumen === 'fallo' ? Promise.reject(new Error('resumen caído')) : Promise.resolve(entorno.resumen ?? RESUMEN)
    }
    if (ruta === '/articulos/31/codigos-barra') {
      return Promise.resolve([
        { id: 1, idArticulo: 31, codigo: '7790895000997', activo: true },
        { id: 2, idArticulo: 31, codigo: '7790895000998', activo: true },
      ])
    }
    if (ruta === '/articulos/31/codigos-proveedor') return Promise.resolve([{ idCodigoProveedor: 9, idArticulo: 31, idProveedor: 4, codigo: 'CC225' }])
    if (ruta === '/articulos/31/precios') {
      return Promise.resolve([
        { idArticulo: 31, idListaPrecio: 1, precio: 2950, fecha: '2026-12-01T08:00:00Z' },
        { idArticulo: 31, idListaPrecio: 2, precio: 2551.5, fecha: '2026-12-01T08:00:00Z' },
      ])
    }
    if (/^\/articulos\/31\/precios\/\d+\/historial$/.test(ruta)) return Promise.resolve(entorno.historial ?? HISTORIAL)
    if (ruta.startsWith('/ofertas?')) return Promise.resolve(entorno.ofertas ?? [oferta()])
    if (/^\/ofertas\/\d+$/.test(ruta)) return Promise.resolve((entorno.ofertas ?? [oferta()])[0])
    if (ruta === '/combos') return Promise.resolve(entorno.combos ?? [combo(), combo({ id: 10, nombre: 'Picada', activo: false })])
    if (ruta === '/familias') return Promise.resolve([{ id: 7, nombre: 'Gaseosas', activo: true, cantidadArticulos: 2 }])
    if (ruta === '/familias/7') return Promise.resolve(entorno.familia ?? detalleDeLaFamilia())
    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([{ id: 1, nombre: 'Bebidas', activo: true, idEmpresa: null, orden: 1 }])
    if (ruta.startsWith('/catalogos/categorias')) return Promise.resolve([])
    if (ruta.startsWith('/catalogos/marcas')) return Promise.resolve([])
    if (ruta.startsWith('/catalogos/grupos')) return Promise.resolve([])
    if (ruta.startsWith('/proveedores')) {
      return Promise.resolve({
        items: [{ id: 4, razonSocial: 'Bebidas del Oeste', nombreFantasia: null, activo: true, margen: 32 }],
        total: 1,
        pagina: 1,
        tamanio: 200,
      })
    }
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([{ id: 5, nombre: 'IVA 21%', porcentaje: 21, codigoAfip: 5, activo: true }])
    if (ruta === '/empresas') {
      return Promise.resolve([{ id: 1, idTenant: 1, razonSocial: 'Empresa Uno SA', nombreFantasia: null, cuit: null, nombreTenant: null, alicuotaPercepcionIibb: null, alicuotaPercepcionIva: null }])
    }
    if (ruta === '/catalogos/listas-precio') return Promise.resolve(LISTAS)
    if (ruta.startsWith('/parametros/redondeo_sugerencia_precio')) return Promise.resolve({ clave: 'redondeo_sugerencia_precio', valor: '10' })
    if (/^\/(articulos-base|catalogos\/(productos|variantes|presentaciones|unidades-medida))/.test(ruta)) return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
  apiPutMock.mockImplementation((ruta: string) => (ruta === '/articulos/31/guardado' ? Promise.resolve(detalle) : Promise.reject(new Error(`PUT no mockeado: ${ruta}`))))
  apiPostMock.mockImplementation((ruta: string) => Promise.reject(new Error(`POST no mockeado: ${ruta}`)))
  apiDeleteMock.mockResolvedValue(undefined)
  apiPutBinarioMock.mockResolvedValue({ idArticulo: 31, tieneImagen: true, imagenVersion: 1 })
}

function usuario(rolId: number): UsuarioAutenticado {
  return { id: 1, usuario: 'ana', mail: 'ana@comercio.test', rolId, rol: 'Rol', ultimaConexion: null, idTenant: 1 }
}

function renderEdicion(rolId: number = ROL.Admin, { estricto = false } = {}) {
  return render(
    <AuthContext.Provider value={{ usuario: usuario(rolId), cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }}>
      <MemoryRouter initialEntries={['/articulos/edit/31']}>
        <Routes>
          <Route path="/articulos/*" element={<Articulos />} />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </AuthContext.Provider>,
    { reactStrictMode: estricto },
  )
}

/** Abre la edición y espera a que lleguen el detalle y los catálogos de los que depende guardar. */
async function abrirEdicion(entorno: Entorno = {}, rolId: number = ROL.Admin) {
  mockearApi(entorno)
  renderEdicion(rolId)
  const dialogo = await screen.findByRole('dialog', { name: 'Coca-Cola 2,25 L' })
  await waitFor(() => expect(within(dialogo).getByLabelText('Nombre')).toHaveValue('Coca-Cola 2,25 L'))
  await waitFor(() => expect(within(dialogo).getByLabelText('Área')).toHaveValue('1'))
  return dialogo
}

function dialogo() {
  return screen.getByRole('dialog', { name: 'Coca-Cola 2,25 L' })
}

async function irA(pestana: 'General' | 'Precios' | 'Códigos' | 'Ofertas' | 'Familia') {
  await userEvent.click(within(dialogo()).getByRole('tab', { name: new RegExp(pestana) }))
}

function botonGuardar() {
  return within(dialogo()).getByRole('button', { name: /^Guardar|Guardando/ })
}

type CuerpoDeEdicion = {
  datos: Record<string, unknown>
  precios?: unknown[]
  codigosBarra?: string[]
  codigosProveedor?: unknown[]
  cancelarProgramados?: number[]
  disponibleVenta?: boolean
  disponibleOnline?: boolean
}

function pedidosDeEdicion() {
  return apiPutMock.mock.calls.filter((c) => c[0] === '/articulos/31/guardado') as [string, CuerpoDeEdicion][]
}

function lecturasDeOfertas() {
  return apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/ofertas?')).length
}

function lecturasDe(ruta: string) {
  return apiGetMock.mock.calls.filter((c) => c[0] === ruta).length
}

/** El "Cancelar" del precio programado, dentro de su historial: el pie del editor tiene otro con el mismo nombre. */
async function cancelarProgramado(d: HTMLElement) {
  const programado = (await within(d).findByText('Programado')).closest('.ws-ed-programado') as HTMLElement
  return within(programado).getByRole('button', { name: 'Cancelar' })
}

/** Cada encabezado de datos de una tabla es un botón de orden; el de Acciones no. */
function encabezadosDeDatos(tabla: HTMLElement) {
  return within(tabla)
    .getAllByRole('columnheader')
    .filter((th) => th.textContent !== 'Acciones')
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  apiPutBinarioMock.mockReset()
  apiDeleteMock.mockReset()
  reiniciarToasts()
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ---- carga y cabecera --------------------------------------------------------------------------------------

describe('EditorDeArticuloEdicion — carga y cabecera', () => {
  it('el diálogo lleva el nombre del artículo y la cabecera su estado, su código y su stock total', async () => {
    const d = await abrirEdicion()

    expect(within(d).getByText('Activo', { selector: '.ws-ed-pildora' })).toBeInTheDocument()
    await waitFor(() => expect(within(d).getByTestId('resumen-de-cabecera')).toHaveTextContent('Código A0031 · Stock 48 ·'))
  })

  it('un artículo inactivo lo dice en la cabecera', async () => {
    const d = await abrirEdicion({ detalle: articulo({ activo: false }) })

    expect(within(d).getByText('Inactivo', { selector: '.ws-ed-pildora' })).toBeInTheDocument()
  })

  it('las seis pestañas, con la cantidad de códigos, de ofertas y combos y de miembros de la familia', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })

    expect(within(d).getAllByRole('tab').map((t) => t.textContent?.replace(/\d+$/, '').trim())).toEqual(['General', 'Composición', 'Precios y costo', 'Códigos', 'Ofertas y combos', 'Familia'])
    expect(within(d).getByRole('tab', { name: /Códigos/ })).toHaveTextContent('3')
    await waitFor(() => expect(within(d).getByRole('tab', { name: /Ofertas/ })).toHaveTextContent('3'))
    expect(await within(d).findByText('Gaseosas')).toBeInTheDocument()
    expect(within(d).getByRole('tab', { name: /Familia/ })).toHaveTextContent('2')
  })

  it('la píldora de estado y el chip de la familia van en la fila del título', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })

    const fila = within(d).getByRole('heading', { name: 'Coca-Cola 2,25 L' }).parentElement!
    expect(within(fila).getByText('Activo')).toHaveClass('ws-ed-pildora')
    expect(await within(fila).findByText('Gaseosas')).toHaveClass('ws-ed-chip-familia')
  })

  it('el código interno no se edita y los campos compartidos de un miembro sí', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })

    expect(within(d).getByLabelText('Código interno')).toHaveAttribute('readonly')
    expect(within(d).getByLabelText('Unidad de venta')).toBeEnabled()
  })

  it('no hay leyendas explicativas: solo etiquetas', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })

    for (const pestana of ['General', 'Precios', 'Códigos', 'Ofertas', 'Familia'] as const) {
      await irA(pestana)
      expect(d).not.toHaveTextContent(/Los campos compartidos|El costo nominal es|Se autogenera|Con "Toda la familia"/)
    }
  })

  it('quien no administra el catálogo no ve la pestaña Ofertas ni pide ofertas ni combos', async () => {
    const d = await abrirEdicion({}, ROL.Supervisor)

    expect(within(d).queryByRole('tab', { name: /Ofertas/ })).not.toBeInTheDocument()
    expect(apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/ofertas') || c[0] === '/combos')).toEqual([])
  })
})

// ---- un solo Guardar ---------------------------------------------------------------------------------------

describe('EditorDeArticuloEdicion — resumen de la cabecera', () => {
  it('en una sola línea: código, stock total y por sucursal, y la última compra sin año ni proveedor', async () => {
    const d = await abrirEdicion()

    await waitFor(() =>
      expect(within(d).getByTestId('resumen-de-cabecera').textContent).toBe(
        'Código A0031 · Stock 48 · Casa Central 30 · Depósito Norte 18,5 · Última compra 11/10 a $ 1.890,50',
      ),
    )
  })

  it('con los costos ocultos muestra el stock y ninguna compra', async () => {
    const d = await abrirEdicion({ resumen: { ...RESUMEN, ultimaCompra: null, costosOcultos: true } }, ROL.Vendedor)

    await waitFor(() => expect(within(d).getByTestId('resumen-de-cabecera')).toHaveTextContent('Casa Central 30'))
    expect(d).not.toHaveTextContent('Última compra')
  })

  it('sin compras ni stock por sucursal la línea queda con el código y el stock total', async () => {
    const d = await abrirEdicion({ resumen: { stock: [], ultimaCompra: null, costosOcultos: false } })

    await waitFor(() => expect(lecturasDe('/articulos/31/resumen')).toBe(1))
    await waitFor(() => expect(within(d).getByTestId('resumen-de-cabecera').textContent).toBe('Código A0031 · Stock 48'))
  })

  it('si la lectura falla el editor sigue usable y no muestra nada del resumen', async () => {
    const d = await abrirEdicion({ resumen: 'fallo' })

    await waitFor(() => expect(lecturasDe('/articulos/31/resumen')).toBe(1))
    await waitFor(() => expect(within(d).getByTestId('resumen-de-cabecera').textContent).toBe('Código A0031 · Stock 48'))
    await userEvent.type(within(d).getByLabelText('Descripción'), 'Retornable')
    expect(botonGuardar()).toBeEnabled()
  })

  it('tras guardar se relee y la respuesta de la lectura superada no pisa a la nueva', async () => {
    mockearApi()
    const base = apiGetMock.getMockImplementation()!
    let lecturas = 0
    let soltarLaPrimera: (r: ResumenDeArticulo) => void = () => {}
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta !== '/articulos/31/resumen') return base(ruta)
      lecturas += 1
      if (lecturas > 1) return Promise.resolve({ ...RESUMEN, stock: [{ idSucursal: 3, sucursal: 'Sucursal Nueva', cantidad: 4 }] })
      return new Promise<ResumenDeArticulo>((resolver) => {
        soltarLaPrimera = resolver
      })
    })
    renderEdicion()
    const d = await screen.findByRole('dialog', { name: 'Coca-Cola 2,25 L' })
    await waitFor(() => expect(within(d).getByLabelText('Nombre')).toHaveValue('Coca-Cola 2,25 L'))
    await waitFor(() => expect(lecturas).toBe(1))

    await userEvent.type(within(d).getByLabelText('Descripción'), 'Retornable')
    await userEvent.click(botonGuardar())
    await waitFor(() => expect(within(d).getByTestId('resumen-de-cabecera')).toHaveTextContent('Sucursal Nueva 4'))

    await act(async () => soltarLaPrimera(RESUMEN))

    expect(within(d).getByTestId('resumen-de-cabecera')).toHaveTextContent('Sucursal Nueva 4')
    expect(d).not.toHaveTextContent('Casa Central')
  })
})

describe('EditorDeArticuloEdicion — un solo Guardar', () => {
  it('sin cambios Guardar está deshabilitado y ninguna pestaña tiene el punto de cambios', async () => {
    const d = await abrirEdicion()

    expect(botonGuardar()).toBeDisabled()
    expect(within(d).queryByRole('img', { name: 'con cambios' })).not.toBeInTheDocument()
  })

  it('un cambio habilita Guardar y marca con el punto solo la pestaña que cambió', async () => {
    const d = await abrirEdicion()

    await userEvent.type(within(d).getByLabelText('Descripción'), 'Retornable')

    expect(botonGuardar()).toBeEnabled()
    expect(within(within(d).getByRole('tab', { name: /General/ })).getByRole('img', { name: 'con cambios' })).toBeInTheDocument()
    expect(within(within(d).getByRole('tab', { name: /Precios/ })).queryByRole('img', { name: 'con cambios' })).not.toBeInTheDocument()
  })

  it('manda UN solo pedido con solo lo que cambió: los datos y el precio nuevo, nada de códigos ni de disponibilidad', async () => {
    const d = await abrirEdicion()

    await userEvent.type(within(d).getByLabelText('Descripción'), 'Retornable')
    await irA('Precios')
    await userEvent.type(within(d).getByLabelText('Precio Minorista'), '3000')
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    expect(apiPutMock).toHaveBeenCalledTimes(1)
    const cuerpo = pedidosDeEdicion()[0][1]
    expect(Object.keys(cuerpo).sort()).toEqual(['datos', 'precios'])
    expect(cuerpo.datos).toMatchObject({ descripcion: 'Retornable' })
    expect(cuerpo.precios).toEqual([{ idListaPrecio: 1, precio: 3000 }])
  })

  it('un precio tipeado igual al vigente no viaja y no habilita Guardar', async () => {
    const d = await abrirEdicion()

    await irA('Precios')
    await userEvent.type(within(d).getByLabelText('Precio Minorista'), '2950')

    expect(botonGuardar()).toBeDisabled()
  })

  it('tras guardar avisa, deja el editor abierto sobre lo guardado y sin cambios, y la grilla se vuelve a pedir', async () => {
    const d = await abrirEdicion()
    const grillasAntes = apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/articulos/grilla')).length
    const lecturasDelArticulo = lecturasDe('/articulos/31')

    await userEvent.type(within(d).getByLabelText('Descripción'), 'Retornable')
    await userEvent.click(botonGuardar())

    expect(await screen.findByText('Artículo guardado.')).toBeInTheDocument()
    await waitFor(() => expect(botonGuardar()).toBeDisabled())
    expect(within(d).queryByRole('img', { name: 'con cambios' })).not.toBeInTheDocument()
    expect(dialogo()).toBeInTheDocument()
    await waitFor(() => expect(apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/articulos/grilla')).length).toBeGreaterThan(grillasAntes))
    // El detalle sale de la respuesta del guardado: no se vuelve a pedir.
    expect(lecturasDe('/articulos/31')).toBe(lecturasDelArticulo)
  })

  it('con la escritura en vuelo la ventana queda inerte y dos clics emiten un solo pedido', async () => {
    const d = await abrirEdicion()
    apiPutMock.mockReturnValue(new Promise(() => {}))

    await userEvent.type(within(d).getByLabelText('Descripción'), 'x')
    // Dos clics en el mismo tick: el estado recién se actualiza en el próximo render, así que solo la guarda síncrona frena el segundo.
    const guardar = botonGuardar()
    await act(async () => {
      guardar.click()
      guardar.click()
    })

    expect(pedidosDeEdicion()).toHaveLength(1)
    expect(within(d).getByLabelText('Descripción')).toBeDisabled()
    expect(within(d).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('un rechazo del servidor se muestra arriba y deja lo tipeado', async () => {
    const d = await abrirEdicion()
    apiPutMock.mockRejectedValue(new ErrorApi(409, 'codigo_barra_duplicado', 'El código 123 ya lo tiene otro artículo.'))

    await userEvent.type(within(d).getByLabelText('Descripción'), 'x')
    await userEvent.click(botonGuardar())

    expect(await within(d).findByRole('alert')).toHaveTextContent('El código 123 ya lo tiene otro artículo.')
    expect(within(d).getByLabelText('Descripción')).toHaveValue('x')
    expect(botonGuardar()).toBeEnabled()
  })

  it('traduce la fecha de vigencia en el pasado', async () => {
    const d = await abrirEdicion()
    apiPutMock.mockRejectedValue(new ErrorApi(400, 'vigente_desde_en_el_pasado', 'x'))

    await userEvent.type(within(d).getByLabelText('Descripción'), 'x')
    await userEvent.click(botonGuardar())

    expect(await within(d).findByText('La fecha de vigencia no puede estar en el pasado.')).toBeInTheDocument()
  })

  it('cerrar con cambios sin guardar nombra las pestañas con cambios, y descartar cierra', async () => {
    const d = await abrirEdicion()

    await userEvent.type(within(d).getByLabelText('Descripción'), 'x')
    await irA('Códigos')
    await userEvent.type(within(d).getAllByLabelText('Código de barra')[2], '7790895001000')
    await userEvent.click(within(d).getByRole('button', { name: 'Cancelar' }))

    const pregunta = await screen.findByRole('alertdialog', { name: 'Descartar cambios' })
    expect(within(pregunta).getByText('Hay cambios sin guardar en General, Códigos.')).toBeInTheDocument()
    expect(pregunta).not.toHaveTextContent('Cancelar vuelve a la edición')
    expect(within(pregunta).getAllByRole('button').map((b) => b.textContent).filter(Boolean)).toEqual(['Seguir editando', 'Descartar'])
    expect(apiPutMock).not.toHaveBeenCalled()
    await userEvent.click(within(pregunta).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('cerrar sin cambios no pregunta nada', async () => {
    const d = await abrirEdicion()

    await userEvent.click(within(d).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('cambiar la disponibilidad viaja sola, sin los demás campos de disponibilidad', async () => {
    const d = await abrirEdicion()

    await userEvent.click(within(d).getByRole('switch', { name: 'Disponible online' }))
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    const cuerpo = pedidosDeEdicion()[0][1]
    expect(cuerpo.disponibleOnline).toBe(false)
    expect(cuerpo).not.toHaveProperty('disponibleVenta')
  })
})

// ---- precios -----------------------------------------------------------------------------------------------

describe('EditorDeArticuloEdicion — precios', () => {
  it('muestra el precio vigente de cada lista, el costo y las derivadas con su porcentaje', async () => {
    const d = await abrirEdicion()

    await irA('Precios')

    expect(within(d).getByRole('columnheader', { name: 'Precio vigente' })).toBeInTheDocument()
    expect(within(d).getByRole('columnheader', { name: 'Precio nuevo' })).toBeInTheDocument()
    const minorista = within(d).getByRole('row', { name: /^Minorista/ })
    expect(minorista).toHaveTextContent('$ 2.950,00')
    expect(within(d).getByRole('row', { name: /Online/ })).toHaveTextContent('Minorista +5 %')
    expect(within(d).getByLabelText('Final')).toHaveValue('$ 1.890,00')
  })

  it('la derivada se recalcula con el precio nuevo de su base y no se edita', async () => {
    const d = await abrirEdicion()
    await irA('Precios')

    expect(within(within(d).getByRole('row', { name: /Online/ })).getAllByText('$ 3.097,50')).toHaveLength(2)
    await userEvent.type(within(d).getByLabelText('Precio Minorista'), '3000')

    expect(within(within(d).getByRole('row', { name: /Online/ })).getByText('$ 3.150,00')).toBeInTheDocument()
    expect(within(within(d).getByRole('row', { name: /Online/ })).queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('la sugerencia se ve siempre que hay costo y margen, y se usa en la lista por defecto', async () => {
    const d = await abrirEdicion()
    await irA('Precios')

    expect(await within(d).findByText('Sugerido')).toBeInTheDocument()
    await userEvent.click(within(d).getByRole('button', { name: /Usar en Minorista/ }))

    expect(within(d).getByLabelText('Precio Minorista')).not.toHaveValue('')
    expect(botonGuardar()).toBeEnabled()
  })

  it('"Programar" muestra la fecha de vigencia y el precio viaja con ella; sin fecha no se puede guardar', async () => {
    const d = await abrirEdicion()
    await irA('Precios')

    expect(within(d).queryByLabelText('Vigente desde Minorista')).not.toBeInTheDocument()
    await userEvent.type(within(d).getByLabelText('Precio Minorista'), '3090')
    await userEvent.click(within(within(d).getByRole('row', { name: /^Minorista/ })).getByLabelText('Programar'))
    const fecha = within(d).getByLabelText('Vigente desde Minorista')

    expect(botonGuardar()).toBeDisabled()
    await userEvent.type(fecha, '2999-12-15T00:00')
    expect(botonGuardar()).toBeEnabled()
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    expect(pedidosDeEdicion()[0][1].precios).toEqual([
      { idListaPrecio: 1, precio: 3090, vigenteDesde: new Date('2999-12-15T00:00').toISOString() },
    ])
  })

  it('el reloj abre el historial debajo de la fila, sin modal: el programado y la tabla de lo que rigió', async () => {
    const d = await abrirEdicion()
    await irA('Precios')

    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))

    expect(await within(d).findByText('Programado')).toBeInTheDocument()
    expect(within(d).getByText(/\$ 3\.090,00 desde/)).toBeInTheDocument()
    expect(within(d).getByText('Vigente')).toBeInTheDocument()
    expect(within(d).getByText('$ 2.790,00')).toBeInTheDocument()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(lecturasDe('/articulos/31/precios/1/historial')).toBe(1)
  })

  it('cancelar el programado no escribe nada: se anota y viaja con el Guardar', async () => {
    const d = await abrirEdicion()
    await irA('Precios')
    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))
    await userEvent.click(await cancelarProgramado(d))

    expect(await within(d).findByText('Se cancela al guardar')).toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(apiDeleteMock).not.toHaveBeenCalled()
    expect(within(within(d).getByRole('tab', { name: /Precios/ })).getByRole('img', { name: 'con cambios' })).toBeInTheDocument()

    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    const cuerpo = pedidosDeEdicion()[0][1]
    expect(cuerpo.cancelarProgramados).toEqual([1])
    expect(cuerpo).not.toHaveProperty('precios')
  })

  it('un miembro de familia que solo cancela un programado recibe la pregunta de alcance con texto; uno sin familia guarda directo', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })
    await irA('Precios')
    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))
    await userEvent.click(await cancelarProgramado(d))
    await userEvent.click(botonGuardar())

    const pregunta = await screen.findByRole('dialog', { name: 'Cambio en la familia' })
    expect(within(pregunta).getByText(/^Cambiaste Precios/)).toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('un artículo sin familia que cancela un programado guarda sin preguntar el alcance', async () => {
    const d = await abrirEdicion()
    await irA('Precios')
    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))
    await userEvent.click(await cancelarProgramado(d))
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument()
  })

  it('"No cancelar" deshace la anotación y deja el editor sin cambios', async () => {
    const d = await abrirEdicion()
    await irA('Precios')
    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))
    await userEvent.click(await cancelarProgramado(d))

    await userEvent.click(within(d).getByRole('button', { name: 'No cancelar' }))

    expect(botonGuardar()).toBeDisabled()
  })

  it('un historial sin precio programado no ofrece cancelar', async () => {
    const d = await abrirEdicion({ historial: HISTORIAL.slice(1) })
    await irA('Precios')

    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))

    expect(await within(d).findByText('$ 2.790,00')).toBeInTheDocument()
    expect(within(d).queryByText('Programado')).not.toBeInTheDocument()
    expect(d.querySelector('.ws-ed-programado')).toBeNull()
  })

  it('las columnas de la tabla del historial se ordenan', async () => {
    const d = await abrirEdicion()
    await irA('Precios')
    await userEvent.click(within(d).getByRole('button', { name: 'Historial de Minorista' }))
    const tabla = (await within(d).findByText('$ 2.790,00')).closest('table') as HTMLElement

    const encabezados = encabezadosDeDatos(tabla)
    expect(encabezados.map((th) => th.textContent)).toEqual(['Precio', 'Desde', 'Hasta'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()
    await userEvent.click(within(encabezados[0]).getByRole('button'))
    expect(encabezados[0]).toHaveAttribute('aria-sort', 'ascending')
    expect(within(tabla).getAllByRole('row')[1]).toHaveTextContent('$ 2.790,00')
  })

  it('un 409 precio_pendiente_existe ofrece reemplazar y reenvía con el reemplazo confirmado', async () => {
    const d = await abrirEdicion()
    apiPutMock.mockRejectedValueOnce(new ErrorApi(409, 'precio_pendiente_existe', 'Ya existe un precio programado.')).mockResolvedValue(articulo())
    await irA('Precios')

    await userEvent.type(within(d).getByLabelText('Precio Minorista'), '3000')
    await userEvent.click(botonGuardar())
    const confirmacion = await screen.findByRole('alertdialog', { name: 'Reemplazar' })
    expect(confirmacion).toHaveTextContent('Ya existe un precio programado.')

    await userEvent.click(within(confirmacion).getByRole('button', { name: 'Reemplazar' }))

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(2))
    expect(pedidosDeEdicion()[1][1].precios).toEqual([{ idListaPrecio: 1, precio: 3000, confirmarReemplazo: true }])
  })
})

// ---- códigos -----------------------------------------------------------------------------------------------

describe('EditorDeArticuloEdicion — relectura posterior al guardado', () => {
  it('si la relectura falla tras un guardado confirmado, el editor sigue abierto con la respuesta y avisa sin error fatal', async () => {
    const d = await abrirEdicion()
    apiPutMock.mockResolvedValue(articulo({ nombre: 'Coca-Cola 3 L' }))
    const lectura = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) => (ruta === '/articulos/31/precios' ? Promise.reject(new Error('sin red')) : lectura(ruta)))

    await userEvent.type(within(d).getByLabelText('Nombre'), ' x')
    await userEvent.click(botonGuardar())

    expect(await screen.findByText('No se pudieron actualizar los datos del artículo.')).toBeInTheDocument()
    expect(screen.queryByText('No se pudo abrir el artículo.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Volver al listado' })).not.toBeInTheDocument()
    const abierto = screen.getByRole('dialog', { name: 'Coca-Cola 3 L' })
    expect(within(abierto).getByLabelText('Nombre')).toHaveValue('Coca-Cola 3 L')
    expect(within(abierto).getByRole('button', { name: 'Guardar' })).toBeDisabled()
  })

  it('tras ese fallo los vigentes quedan desconocidos: el precio viejo tipeado viaja y no se ofrece cancelar un programado ya resuelto', async () => {
    const d = await abrirEdicion()
    apiPutMock.mockResolvedValue(articulo({ nombre: 'Coca-Cola 3 L' }))
    const lectura = apiGetMock.getMockImplementation()!
    let guardado = false
    apiGetMock.mockImplementation((ruta: string) => {
      if (guardado && ruta === '/articulos/31/precios') return Promise.reject(new Error('sin red'))
      if (guardado && /^\/articulos\/31\/precios\/\d+\/historial$/.test(ruta)) return Promise.resolve(HISTORIAL.slice(1))
      return lectura(ruta)
    })

    await userEvent.type(within(d).getByLabelText('Nombre'), ' x')
    guardado = true
    await userEvent.click(botonGuardar())
    expect(await screen.findByText('No se pudieron actualizar los datos del artículo.')).toBeInTheDocument()

    const abierto = screen.getByRole('dialog', { name: 'Coca-Cola 3 L' })
    await userEvent.click(within(abierto).getByRole('tab', { name: /Precios/ }))
    await userEvent.click(within(abierto).getByRole('button', { name: 'Historial de Minorista' }))
    await within(abierto).findByText('Vigente')
    expect(within(abierto).queryByText('Programado')).not.toBeInTheDocument()
    expect(abierto.querySelector('.ws-ed-programado')).toBeNull()

    await userEvent.type(within(abierto).getByLabelText('Precio Minorista'), '2950')
    await userEvent.click(within(abierto).getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(2))
    expect(pedidosDeEdicion()[1][1].precios).toEqual([{ idListaPrecio: 1, precio: 2950 }])
  })
})

describe('EditorDeArticuloEdicion — códigos', () => {
  it('carga las dos listas con una fila vacía al final de cada una', async () => {
    const d = await abrirEdicion()
    await irA('Códigos')

    const barras = within(d).getAllByLabelText('Código de barra')
    expect(barras.map((i) => (i as HTMLInputElement).value)).toEqual(['7790895000997', '7790895000998', ''])
    expect(within(d).getAllByLabelText('Código del proveedor').map((i) => (i as HTMLInputElement).value)).toEqual(['CC225', ''])
  })

  it('tocar los códigos de barra manda la lista completa y deja afuera la de proveedor', async () => {
    const d = await abrirEdicion()
    await irA('Códigos')

    await userEvent.type(within(d).getAllByLabelText('Código de barra')[2], '7790895001000')
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    const cuerpo = pedidosDeEdicion()[0][1]
    expect(cuerpo.codigosBarra).toEqual(['7790895000997', '7790895000998', '7790895001000'])
    expect(cuerpo).not.toHaveProperty('codigosProveedor')
  })

  it('quitar el único código de proveedor manda la lista vacía', async () => {
    const d = await abrirEdicion()
    await irA('Códigos')

    await userEvent.click(within(d).getAllByRole('button', { name: 'Quitar código' })[2])
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(pedidosDeEdicion()).toHaveLength(1))
    const cuerpo = pedidosDeEdicion()[0][1]
    expect(cuerpo.codigosProveedor).toEqual([])
    expect(cuerpo).not.toHaveProperty('codigosBarra')
  })

  it('un código que no parece un GTIN avisa junto a la fila pero no bloquea', async () => {
    const d = await abrirEdicion()
    await irA('Códigos')

    await userEvent.type(within(d).getAllByLabelText('Código de barra')[2], 'ABC-123')

    expect(await within(d).findByText(/no son dígitos/)).toBeInTheDocument()
    expect(botonGuardar()).toBeEnabled()
  })

  it('un código repetido en la lista bloquea el guardado', async () => {
    const d = await abrirEdicion()
    await irA('Códigos')

    await userEvent.type(within(d).getAllByLabelText('Código de barra')[2], '7790895000997')

    expect(await within(d).findAllByText('Código repetido.')).toHaveLength(2)
    expect(botonGuardar()).toBeDisabled()
  })
})

// ---- imagen ------------------------------------------------------------------------------------------------

describe('EditorDeArticuloEdicion — imagen', () => {
  it('muestra la imagen guardada, y quitarla solo se escribe con el Guardar, después del pedido', async () => {
    const d = await abrirEdicion({ detalle: articulo({ tieneImagen: true }) })
    expect(within(d).getByRole('img', { name: 'Vista previa de la imagen' })).toHaveAttribute('src', expect.stringContaining('/api/articulos/31/imagen'))

    await userEvent.click(within(d).getByRole('button', { name: 'Quitar imagen' }))
    expect(apiDeleteMock).not.toHaveBeenCalled()
    expect(within(d).getByText('Subir imagen')).toBeInTheDocument()
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(apiDeleteMock).toHaveBeenCalledWith('/articulos/31/imagen'))
    expect(pedidosDeEdicion()).toHaveLength(1)
    expect(apiPutMock.mock.invocationCallOrder[0]).toBeLessThan(apiDeleteMock.mock.invocationCallOrder[0])
  })

  it('reemplazarla sube el archivo recién después de guardar', async () => {
    const d = await abrirEdicion({ detalle: articulo({ tieneImagen: true }) })
    const archivo = new File(['x'], 'foto.png', { type: 'image/png' })

    await userEvent.upload(within(d).getByLabelText('Imagen del artículo'), archivo)
    expect(apiPutBinarioMock).not.toHaveBeenCalled()
    await userEvent.click(botonGuardar())

    await waitFor(() => expect(apiPutBinarioMock).toHaveBeenCalledWith('/articulos/31/imagen', archivo))
    expect(apiPutMock.mock.invocationCallOrder[0]).toBeLessThan(apiPutBinarioMock.mock.invocationCallOrder[0])
  })

  it('un artículo sin imagen ofrece subirla y no ofrece quitarla', async () => {
    const d = await abrirEdicion()

    expect(within(d).getByText('Subir imagen')).toBeInTheDocument()
    expect(within(d).queryByRole('button', { name: 'Quitar imagen' })).not.toBeInTheDocument()
  })
})

// ---- ofertas y combos --------------------------------------------------------------------------------------

describe('EditorDeArticuloEdicion — ofertas y combos', () => {
  async function abrirOfertas(entorno: Entorno = {}) {
    const d = await abrirEdicion(entorno)
    await irA('Ofertas')
    await within(d).findByText('2x1 en gaseosas')
    return d
  }

  it('lista las ofertas con su alcance, beneficio, vigencia y estado, y los combos del artículo', async () => {
    const d = await abrirOfertas()

    const filaDeOferta = within(d).getByRole('row', { name: /2x1 en gaseosas/ })
    expect(filaDeOferta).toHaveTextContent('Familia')
    expect(filaDeOferta).toHaveTextContent('15% de descuento')
    expect(filaDeOferta).toHaveTextContent('Siempre')
    expect(filaDeOferta).toHaveTextContent('Vigente')
    const filaDeCombo = within(d).getByRole('row', { name: /Fernet \+ Coca/ })
    expect(filaDeCombo).toHaveTextContent('Artículo')
    expect(filaDeCombo).toHaveTextContent('$ 18.900,00')
    expect(within(d).getByRole('row', { name: /Picada/ })).toBeInTheDocument()
  })

  it('un combo que no lleva al artículo ni a su familia no se muestra', async () => {
    const otro = combo({ id: 11, nombre: 'Ajeno', componentes: [{ idArticulo: 99, idFamilia: null, nombre: 'Otro', cantidad: 2, disponible: true }] })
    const d = await abrirOfertas({ combos: [combo(), otro] })

    expect(within(d).queryByRole('row', { name: /Ajeno/ })).not.toBeInTheDocument()
  })

  it('las columnas de datos de las dos tablas se ordenan; la de acciones no', async () => {
    const d = await abrirOfertas()
    const [tablaDeOfertas, tablaDeCombos] = within(d).getAllByRole('table')

    expect(encabezadosDeDatos(tablaDeOfertas).map((th) => th.textContent)).toEqual(['Oferta', 'Alcance', 'Beneficio', 'Vigencia', 'Estado'])
    expect(encabezadosDeDatos(tablaDeCombos).map((th) => th.textContent)).toEqual(['Combo', 'Entra como', 'Componentes', 'Precio', 'Estado'])
    for (const th of [...encabezadosDeDatos(tablaDeOfertas), ...encabezadosDeDatos(tablaDeCombos)]) {
      expect(within(th).getByRole('button')).toBeInTheDocument()
    }
    expect(within(within(tablaDeCombos).getByRole('columnheader', { name: 'Acciones' })).queryByRole('button')).not.toBeInTheDocument()

    await userEvent.click(within(within(tablaDeCombos).getByRole('columnheader', { name: /Estado/ })).getByRole('button'))
    expect(within(tablaDeCombos).getAllByRole('row')[1]).toHaveTextContent('Activo')
    await userEvent.click(within(within(tablaDeCombos).getByRole('columnheader', { name: /Estado/ })).getByRole('button'))
    expect(within(tablaDeCombos).getAllByRole('row')[1]).toHaveTextContent('Inactivo')
  })

  it('"Oferta para este artículo" abre el alta apilada con el alcance Artículo y este artículo', async () => {
    const d = await abrirOfertas()

    await userEvent.click(within(d).getByRole('button', { name: 'Oferta para este artículo' }))

    const modal = await screen.findByRole('dialog', { name: 'Nueva oferta' })
    expect(within(modal).getByRole('radio', { name: 'Artículo' })).toBeChecked()
    expect(within(modal).getByText('Coca-Cola 2,25 L')).toBeInTheDocument()
  })

  it('un artículo sin familia no ofrece ofertas ni combos de la familia', async () => {
    const d = await abrirOfertas()

    expect(within(d).queryByRole('button', { name: 'Oferta para la familia' })).not.toBeInTheDocument()
    expect(within(d).queryByRole('button', { name: 'Combo con la familia' })).not.toBeInTheDocument()
  })

  it('"Oferta para la familia" abre el alta con el alcance Familia y la familia elegida', async () => {
    const d = await abrirOfertas({ detalle: articulo({ idFamilia: 7 }) })

    await userEvent.click(within(d).getByRole('button', { name: 'Oferta para la familia' }))

    const modal = await screen.findByRole('dialog', { name: 'Nueva oferta' })
    expect(within(modal).getByRole('radio', { name: 'Familia' })).toBeChecked()
    await waitFor(() => expect((modal.querySelector('#of-familia') as HTMLSelectElement).value).toBe('7'))
  })

  it('guardar una oferta es su propia escritura: va a /ofertas, vuelve a leer la lista y no toca el guardado del artículo', async () => {
    const d = await abrirOfertas({ detalle: articulo({ idFamilia: 7 }) })
    apiPostMock.mockResolvedValue(oferta({ id: 6 }))
    await userEvent.click(within(d).getByRole('button', { name: 'Oferta para la familia' }))
    const modal = await screen.findByRole('dialog', { name: 'Nueva oferta' })
    const lecturasAntes = apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/ofertas?')).length

    await userEvent.type(within(modal).getByLabelText('Nombre'), 'Nueva')
    await userEvent.type(within(modal).getByLabelText('Porcentaje (%)'), '10')
    await userEvent.click(within(modal).getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/ofertas', expect.objectContaining({ nombre: 'Nueva', idFamilia: 7 })))
    await waitFor(() => expect(apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/ofertas?')).length).toBeGreaterThan(lecturasAntes))
    expect(pedidosDeEdicion()).toHaveLength(0)
    expect(botonGuardar()).toBeDisabled()
  })

  it('el ícono de abrir edita la oferta pidiendo su detalle', async () => {
    const d = await abrirOfertas()

    await userEvent.click(within(d).getByRole('button', { name: 'Abrir oferta 2x1 en gaseosas' }))

    expect(await screen.findByRole('dialog', { name: 'Editar oferta' })).toBeInTheDocument()
    expect(lecturasDe('/ofertas/5')).toBe(1)
  })

  it('"Combo con este artículo" abre el alta con este artículo como primer componente', async () => {
    const d = await abrirOfertas()

    await userEvent.click(within(d).getByRole('button', { name: 'Combo con este artículo' }))

    const modal = await screen.findByRole('dialog', { name: 'Nuevo combo' })
    const primero = within(modal).getByRole('group', { name: 'Componente 1' })
    expect(within(primero).getByLabelText('Tipo del componente 1')).toHaveValue('Articulo')
    expect(within(primero).getByText('Coca-Cola 2,25 L')).toBeInTheDocument()
    expect(within(primero).getByLabelText('Cantidad del componente 1')).toHaveValue('1')
  })

  it('"Combo con la familia" abre el alta con la familia como primer componente', async () => {
    const d = await abrirOfertas({ detalle: articulo({ idFamilia: 7 }) })

    await userEvent.click(within(d).getByRole('button', { name: 'Combo con la familia' }))

    const modal = await screen.findByRole('dialog', { name: 'Nuevo combo' })
    const primero = within(modal).getByRole('group', { name: 'Componente 1' })
    expect(within(primero).getByLabelText('Tipo del componente 1')).toHaveValue('Familia')
    await waitFor(() => expect(within(primero).getByLabelText('Familia del componente 1')).toHaveValue('7'))
  })

  it('un artículo por importe no puede ser componente: "Combo con este artículo" queda deshabilitado', async () => {
    const d = await abrirOfertas({ detalle: articulo({ unidadVenta: 'Importe' }) })

    expect(within(d).getByRole('button', { name: 'Combo con este artículo' })).toBeDisabled()
  })

  it('con un modal de oferta abierto el editor queda inerte: no se puede cerrar con Escape', async () => {
    const d = await abrirOfertas()
    await userEvent.click(within(d).getByRole('button', { name: 'Oferta para este artículo' }))
    await screen.findByRole('dialog', { name: 'Nueva oferta' })

    await userEvent.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva oferta' })).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: 'Coca-Cola 2,25 L' })).toBeInTheDocument()
  })
  describe('baja de ofertas y combos', () => {
    it('la baja de una oferta pide confirmación, llama al DELETE, relee la lista y no toca el guardado del artículo', async () => {
      const d = await abrirOfertas()
      const lecturasAntes = lecturasDeOfertas()

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja 2x1 en gaseosas' }))
      const puerta = await screen.findByRole('alertdialog')
      expect(apiDeleteMock).not.toHaveBeenCalled()
      await userEvent.click(within(puerta).getByRole('button', { name: 'Confirmar baja' }))

      await waitFor(() => expect(apiDeleteMock).toHaveBeenCalledWith('/ofertas/5'))
      await waitFor(() => expect(lecturasDeOfertas()).toBeGreaterThan(lecturasAntes))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(pedidosDeEdicion()).toHaveLength(0)
    })

    it('cancelar la confirmación no da de baja nada', async () => {
      const d = await abrirOfertas()

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja 2x1 en gaseosas' }))
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }))

      expect(apiDeleteMock).not.toHaveBeenCalled()
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })

    it('la baja de un combo llama a DELETE /combos/{id} y relee los combos', async () => {
      const d = await abrirOfertas()
      const lecturasAntes = lecturasDe('/combos')

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja Fernet + Coca' }))
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Confirmar baja' }))

      await waitFor(() => expect(apiDeleteMock).toHaveBeenCalledWith('/combos/9'))
      await waitFor(() => expect(lecturasDe('/combos')).toBeGreaterThan(lecturasAntes))
    })

    it('si la baja de la oferta falla, la confirmación sigue abierta con el motivo', async () => {
      const d = await abrirOfertas()
      apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'oferta_en_uso', 'La oferta está en uso.'))

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja 2x1 en gaseosas' }))
      const puerta = await screen.findByRole('alertdialog')
      await userEvent.click(within(puerta).getByRole('button', { name: 'Confirmar baja' }))

      expect(await within(puerta).findByText('La oferta está en uso.')).toBeInTheDocument()
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    })

    it('si el combo ya no existe (404), se cierra la confirmación y se relee la lista', async () => {
      const d = await abrirOfertas()
      apiDeleteMock.mockRejectedValue(new ErrorApi(404, 'no_encontrado', 'No existe.'))
      const lecturasAntes = lecturasDe('/combos')

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja Fernet + Coca' }))
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Confirmar baja' }))

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      await waitFor(() => expect(lecturasDe('/combos')).toBeGreaterThan(lecturasAntes))
    })

    it('con la confirmación abierta el editor queda inerte, y vuelve a operar al cancelar', async () => {
      const d = await abrirOfertas()
      const cerrar = () => within(dialogo()).getByRole('button', { name: 'Cerrar' })
      expect(cerrar()).toBeEnabled()

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja 2x1 en gaseosas' }))
      const puerta = await screen.findByRole('alertdialog')
      expect(cerrar()).toBeDisabled()

      await userEvent.click(within(puerta).getByRole('button', { name: 'Cancelar' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(cerrar()).toBeEnabled()
    })

    it('mientras la baja está en vuelo, un segundo clic en Confirmar baja no envía otro DELETE', async () => {
      const d = await abrirOfertas()
      let liberar: () => void = () => {}
      apiDeleteMock.mockReturnValue(new Promise<void>((resolver) => (liberar = resolver)))

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja 2x1 en gaseosas' }))
      const confirmar = within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Confirmar baja' })
      await userEvent.dblClick(confirmar)

      expect(apiDeleteMock).toHaveBeenCalledTimes(1)
      liberar()
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    })

    it('si la baja del combo falla con otro error, la confirmación sigue abierta con el motivo', async () => {
      const d = await abrirOfertas()
      apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'combo_en_uso', 'El combo está en uso.'))

      await userEvent.click(within(d).getByRole('button', { name: 'Dar de baja Fernet + Coca' }))
      const puerta = await screen.findByRole('alertdialog')
      await userEvent.click(within(puerta).getByRole('button', { name: 'Confirmar baja' }))

      expect(await within(puerta).findByText('El combo está en uso.')).toBeInTheDocument()
    })
  })
})

describe('EditorDeArticuloEdicion — foco inicial de las preguntas', () => {
  // Cubre el comportamiento de desarrollo: StrictMode repite los efectos (en producción no) y ahí un `autoFocus` solo se pierde.
  async function abrirEstricto(entorno: Entorno = {}) {
    mockearApi(entorno)
    renderEdicion(ROL.Admin, { estricto: true })
    const d = await screen.findByRole('dialog', { name: 'Coca-Cola 2,25 L' })
    await waitFor(() => expect(within(d).getByLabelText('Nombre')).toHaveValue('Coca-Cola 2,25 L'))
    await waitFor(() => expect(within(d).getByRole('option', { name: 'Bebidas' })).toBeInTheDocument())
    return d
  }

  it('el descarte abre con el foco en "Seguir editando"', async () => {
    const d = await abrirEstricto()
    await userEvent.type(within(d).getByLabelText('Descripción'), 'x')

    await userEvent.click(within(d).getByRole('button', { name: 'Cancelar' }))

    const pregunta = await screen.findByRole('alertdialog', { name: 'Descartar cambios' })
    expect(within(pregunta).getByRole('button', { name: 'Seguir editando' })).toHaveFocus()
  })

  it('"Cambio en la familia" abre con el foco en "Toda la familia", en su modal más ancho', async () => {
    const d = await abrirEstricto({ detalle: articulo({ idFamilia: 7 }) })
    const unidades = within(d).getByLabelText(/^Unidades por bulto/)
    await userEvent.clear(unidades)
    await userEvent.type(unidades, '24')

    await userEvent.click(botonGuardar())

    const pregunta = await screen.findByRole('dialog', { name: 'Cambio en la familia' })
    expect(within(pregunta).getByRole('button', { name: 'Toda la familia' })).toHaveFocus()
    expect(pregunta).toHaveClass('ws-ed-pregunta')
  })

  it('los botones para crear ofertas y combos llevan el ícono de agregar', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })
    await irA('Ofertas')

    for (const nombre of ['Oferta para este artículo', 'Oferta para la familia', 'Combo con este artículo', 'Combo con la familia']) {
      expect((await within(d).findByRole('button', { name: nombre })).querySelector('svg')).not.toBeNull()
    }
  })
})

describe('EditorDeArticuloEdicion — eslabón de la familia', () => {
  it('un artículo sin familia no lleva ningún eslabón en General ni en Precios', async () => {
    const d = await abrirEdicion()

    expect(within(d).queryByTitle('De la familia')).not.toBeInTheDocument()
    await irA('Precios')
    expect(within(d).queryByTitle('De la familia')).not.toBeInTheDocument()
  })
})

describe('EditorDeArticuloEdicion — costo de un miembro de familia', () => {
  it('"Final" y el precio sugerido siguen a la composición que se edita, y el guardado no manda ningún costo nominal', async () => {
    const d = await abrirEdicion({ detalle: articulo({ idFamilia: 7 }) })
    await irA('Precios')
    expect(within(d).getByLabelText('Final')).toHaveValue('$ 1.890,00')

    const descuento = within(d).getByLabelText('Descuento (%)')
    await userEvent.clear(descuento)
    await userEvent.type(descuento, '50')

    expect(within(d).getByLabelText('Final')).toHaveValue('$ 1.050,00')
    // 1050 + 32 % del proveedor = 1386, que sube al múltiplo de 10.
    await waitFor(() => expect(d.querySelector('.ws-ed-sugerencia')).toHaveTextContent('1.390,00'))

    await userEvent.click(botonGuardar())
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Cambio en la familia' })).getByRole('button', { name: 'Toda la familia' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalled())
    const enviado = apiPutMock.mock.calls[0][1] as { datos: Record<string, unknown> }
    expect(enviado.datos).toMatchObject({ costoLista: 2100, descuentoProveedor: 50, alcance: 'Familia' })
    expect(enviado.datos).not.toHaveProperty('costoNominal')
  })
})
