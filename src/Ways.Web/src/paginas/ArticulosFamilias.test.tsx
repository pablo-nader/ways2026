import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Articulos } from './Articulos'
import { ErrorApi } from '../api/cliente'
import { Toaster } from '../toasts/Toaster'
import { reiniciarToasts } from '../toasts/toasts'
import type {
  AlicuotaIvaListado,
  ArticuloListado,
  AreaListado,
  CategoriaListado,
  FamiliaDetalle,
  FamiliaListado,
  FilaDeGrillaDeArticulos,
  GrupoListado,
  ListaPrecioListado,
  PaginaDeGrillaDeArticulos,
  PrevisualizacionDeAgrupacion,
  PrecioVigente,
  ProveedorListado,
  ValoresCompartidosDeLaFamilia,
} from '../api/tipos'

/**
 * Familias de artículos en la edición de la pantalla de artículos (doc 10 §3): la pregunta de alcance de un miembro y sacar un
 * artículo de su familia. El alta dentro de una familia vive en `articulos/editor/EditorDeArticuloNuevo.test.tsx`; el resto de
 * la edición, en `articulos/editor/EditorDeArticuloEdicion.test.tsx`; las pruebas de la pantalla, en `Articulos.test.tsx`.
 */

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

/** Los valores de la referencia de "Sabores": todos distintos de los que un alta en blanco trae por defecto. Los ids son los
 * de los catálogos de `mockearApi`. */
const referencia: ValoresCompartidosDeLaFamilia = {
  idArea: 1,
  idCategoria: 2,
  idGrupo: 3,
  idProveedorHabitual: 4,
  idAlicuotaIva: 5,
  unidadVenta: 'Peso',
  unidadesPorBulto: 12,
  esProducto: true,
  controlaLote: true,
  acumulaEnVenta: false,
  costoLista: 150,
  costoListaPor: 'Unidad',
  costoListaIncluyeIva: true,
  descuentoProveedor: 5,
  impuestoInterno: 0,
  costoNominal: 120,
}

function miembros(cantidad: number) {
  const nombres = ['Vainilla', 'Frutilla', 'Chocolate', 'Limón', 'Menta']
  return Array.from({ length: cantidad }, (_, i) => ({
    id: 31 + i,
    codigoInterno: `A00${31 + i}`,
    nombre: nombres[i] ?? `Sabor ${i}`,
    idMarca: null,
    activo: true,
  }))
}

function detalleSabores(sobrescribir: Partial<FamiliaDetalle> = {}): FamiliaDetalle {
  return {
    id: 7,
    nombre: 'Sabores',
    activo: true,
    articulos: miembros(3),
    valores: referencia,
    precios: [
      { idListaPrecio: 2, estado: { vigente: 1200, pendiente: null } },
      { idListaPrecio: 3, estado: { vigente: null, pendiente: null } },
    ],
    ...sobrescribir,
  }
}

function familiaListado(sobrescribir: Partial<FamiliaListado> = {}): FamiliaListado {
  return { id: 7, nombre: 'Sabores', activo: true, cantidadArticulos: 3, ...sobrescribir }
}

function articuloFixture(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 1,
    codigoInterno: 'A0001',
    nombre: 'Articulo Uno',
    descripcion: null,
    idArea: 1,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: null,
    idAlicuotaIva: 5,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: 100,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: null,
    costoNominal: null,
    disponibleParaTodas: true,
    idsEmpresas: [],
    activo: true,
    controlaLote: false,
    acumulaEnVenta: true,
    idFamilia: null,
    ...sobrescribir,
  }
}

/** Vainilla, el miembro que se edita: sus dieciséis campos compartidos son los de la referencia. */
function miembro(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return articuloFixture({
    id: 31,
    codigoInterno: 'A0031',
    nombre: 'Vainilla',
    idFamilia: 7,
    ...referencia,
    idArea: 1,
    idCategoria: referencia.idCategoria,
    ...sobrescribir,
  })
}

function filaGrilla(sobrescribir: Partial<FilaDeGrillaDeArticulos> = {}): FilaDeGrillaDeArticulos {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 1,
    codigoInterno: 'A0001',
    nombre: 'Articulo Uno',
    precio: 100,
    costoNominal: 60,
    idProveedorHabitual: null,
    proveedor: null,
    activo: true,
    idFamilia: null,
    familia: null,
    stock: 0,
    ...sobrescribir,
  }
}

const listaGeneral: ListaPrecioListado = {
  id: 2,
  nombre: 'General',
  activo: true,
  idEmpresa: null,
  esDefault: true,
  modo: 'Fija',
  idListaBase: null,
  porcentaje: null,
}
const listaMayorista: ListaPrecioListado = { ...listaGeneral, id: 3, nombre: 'Mayorista', esDefault: false }

const areaAlmacen: AreaListado = { id: 1, nombre: 'Almacén', activo: true, idEmpresa: null, orden: 1 }
const categoriaBebidas: CategoriaListado = { id: 2, nombre: 'Bebidas', activo: true, idEmpresa: null, orden: 1, idCategoriaPadre: null }
const grupoLacteos: GrupoListado = { id: 3, nombre: 'Lácteos', activo: true, idEmpresa: null, margen: null }
const alicuota21: AlicuotaIvaListado = { id: 5, nombre: 'IVA 21%', porcentaje: 21, codigoAfip: 5, activo: true }

function proveedorAlfa(): ProveedorListado {
  return {
    id: 4,
    razonSocial: 'Alfa SA',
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
    idEmpresa: null,
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
  }
}

function vigente(idArticulo: number, idListaPrecio: number, precio: number | null): PrecioVigente {
  return { idArticulo, idListaPrecio, precio, fecha: '2026-12-01T00:00:00Z' }
}

// ---- API simulada ------------------------------------------------------------------------------------------

type Escenario = {
  /** Detalle de cada artículo por id (`GET /api/articulos/{id}`); con `articuloImpl` gana esta, que recibe el
   * número de lectura de ese artículo (1 para la primera). */
  articulos?: Record<number, ArticuloListado>
  articuloImpl?: (id: number, llamada: number) => ArticuloListado | Promise<ArticuloListado>
  /** Respuesta de `GET /api/familias`. */
  familias?: FamiliaListado[]
  /** Detalle de cada familia por id. */
  detalles?: Record<number, FamiliaDetalle>
  /** Los artículos de la grilla: por defecto, solo "Articulo Uno". */
  grilla?: PaginaDeGrillaDeArticulos
}

/**
 * Despacha por ruta, igual que el mock de `Articulos.test.tsx`: los clientes son envoltorios finos sobre `api.get`, así que
 * interceptar acá alcanza para toda la pantalla.
 */
function mockearApi(escenario: Escenario = {}) {
  const llamadasDeArticulo: Record<number, number> = {}

  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos/grilla')) {
      return Promise.resolve(
        escenario.grilla ?? { items: [filaGrilla()], total: 1, pagina: 1, tamanio: 25, nombreListaPrecio: 'General' },
      )
    }

    if (/^\/articulos\/\d+$/.test(ruta)) {
      const id = Number(ruta.split('/')[2])
      llamadasDeArticulo[id] = (llamadasDeArticulo[id] ?? 0) + 1
      if (escenario.articuloImpl) return Promise.resolve(escenario.articuloImpl(id, llamadasDeArticulo[id]))
      return Promise.resolve((escenario.articulos ?? {})[id] ?? articuloFixture({ id }))
    }
    if (/^\/articulos\/\d+\/codigos-barra$/.test(ruta)) return Promise.resolve([])
    if (/^\/articulos\/\d+\/resumen$/.test(ruta)) return Promise.resolve({ stock: [], ultimaCompra: null, costosOcultos: false })
    if (/^\/articulos\/\d+\/codigos-proveedor$/.test(ruta)) return Promise.resolve([])
    if (/^\/articulos\/\d+\/precios$/.test(ruta)) {
      const id = Number(ruta.split('/')[2])
      return Promise.resolve([vigente(id, 2, 1200), vigente(id, 3, null)])
    }
    if (/^\/articulos\/\d+\/precios\/\d+\/historial$/.test(ruta)) return Promise.resolve([])

    if (ruta === '/familias') return Promise.resolve(escenario.familias ?? [])
    if (/^\/familias\/\d+$/.test(ruta)) {
      const id = Number(ruta.split('/')[2])
      const detalle = (escenario.detalles ?? {})[id]
      return detalle ? Promise.resolve(detalle) : Promise.reject(new ErrorApi(404, 'no_encontrado', `No existe la familia ${id}.`))
    }

    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([areaAlmacen])
    if (ruta.startsWith('/catalogos/categorias')) return Promise.resolve([categoriaBebidas])
    if (ruta.startsWith('/catalogos/marcas')) return Promise.resolve([])
    if (ruta.startsWith('/catalogos/grupos')) return Promise.resolve([grupoLacteos])
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [proveedorAlfa()], total: 1, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([alicuota21])
    if (ruta === '/empresas') return Promise.resolve([])
    if (ruta === '/catalogos/listas-precio') return Promise.resolve([listaGeneral, listaMayorista])
    if (/^\/(articulos-base|catalogos\/(productos|variantes|presentaciones|unidades-medida))/.test(ruta)) return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function renderArticulos(rutaInicial = '/articulos') {
  return render(
    <MemoryRouter initialEntries={[rutaInicial]}>
      <Routes>
        <Route path="/articulos/*" element={<Articulos />} />
      </Routes>
      <Toaster />
    </MemoryRouter>,
  )
}

function escenarioDelMiembro(extra: Escenario = {}) {
  mockearApi({ articulos: { 31: miembro() }, familias: [familiaListado()], detalles: { 7: detalleSabores() }, ...extra })
}

/** Abre la edición y espera a los datos: el diálogo toma el nombre del artículo recién cuando llega su detalle. */
async function abrirEdicion(id = 31, nombre = 'Vainilla') {
  renderArticulos(`/articulos/edit/${id}`)
  const dialogo = await screen.findByRole('dialog', { name: nombre })
  await waitFor(() => expect(within(dialogo).getByLabelText('Nombre')).toHaveValue(nombre))
  return dialogo
}

async function irA(pestana: 'General' | 'Precios' | 'Códigos' | 'Ofertas' | 'Familia') {
  await userEvent.click(screen.getByRole('tab', { name: new RegExp(pestana) }))
}

async function cambiarUnidadesPorBulto(texto: string) {
  const campo = screen.getByLabelText('Unidades por bulto')
  await userEvent.clear(campo)
  await userEvent.type(campo, texto)
}

async function guardar() {
  await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
}

function preguntaDeAlcance() {
  return screen.getByRole('dialog', { name: 'Cambio en la familia' })
}

async function responderAlcance(boton: 'Toda la familia' | 'Solo este (sale de la familia)' | 'Cancelar') {
  await userEvent.click(within(preguntaDeAlcance()).getByRole('button', { name: boton }))
}

type CuerpoDeEdicion = { datos: Record<string, unknown> } & Record<string, unknown>

function pedidosDeEdicion() {
  return apiPutMock.mock.calls as [string, CuerpoDeEdicion][]
}

function lecturasDe(ruta: string) {
  return apiGetMock.mock.calls.filter((c) => c[0] === ruta).length
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  apiDeleteMock.mockReset()
  reiniciarToasts()
  mockearApi()
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ---- la pertenencia a una familia ----------------------------------------------------------------------------

describe('Articulos — edición: la pertenencia a una familia', () => {
  it('un miembro muestra el nombre de su familia y cuántos artículos tiene, y pide su detalle', async () => {
    escenarioDelMiembro()

    const dialogo = await abrirEdicion()

    expect(await within(dialogo).findByText('Sabores')).toBeInTheDocument()
    expect(within(dialogo).getByRole('tab', { name: /Familia/ })).toHaveTextContent('3')
    expect(lecturasDe('/familias/7')).toBe(1)
  })

  it('un artículo que no es miembro no pide ninguna familia y su pestaña Familia dice "Sin familia"', async () => {
    mockearApi({ articulos: { 1: articuloFixture() } })

    await abrirEdicion(1, 'Articulo Uno')
    await irA('Familia')

    expect(screen.getByRole('heading', { name: 'Sin familia' })).toBeInTheDocument()
    expect(apiGetMock.mock.calls.filter((c) => /^\/familias\/\d+$/.test(c[0] as string))).toEqual([])
  })

  it('los campos compartidos de un miembro se editan, sin ningún bloqueo', async () => {
    escenarioDelMiembro()

    const dialogo = await abrirEdicion()

    expect(within(dialogo).getByLabelText('Unidades por bulto')).toBeEnabled()
    expect(within(dialogo).getByLabelText('Unidad de venta')).toBeEnabled()
    expect(within(dialogo).getByLabelText('Área')).toBeEnabled()
  })

  it.each(['Unidad de venta', 'Unidades por bulto', 'Es producto', 'Área', 'Categoría', 'Grupo', 'Proveedor habitual', 'Controla lote / vencimiento', 'Acumula en una sola línea al vender'])(
    'en la edición de un miembro "%s" lleva el eslabón de la familia sin quedar bloqueado',
    async (campo) => {
      escenarioDelMiembro()
      const dialogo = await abrirEdicion()

      const control = within(dialogo).getByLabelText(new RegExp(`^${campo}`))
      const etiqueta = dialogo.querySelector(`label[for="${control.id}"]`) as HTMLElement
      expect(within(etiqueta).getByTitle('De la familia')).toBeInTheDocument()
      expect(control).toBeEnabled()
    },
  )

  it('la marca no es compartida: no lleva eslabón', async () => {
    escenarioDelMiembro()
    const dialogo = await abrirEdicion()

    expect(within(dialogo.querySelector('label[for="ed-marca"]') as HTMLElement).queryByTitle('De la familia')).not.toBeInTheDocument()
  })

  it('en Precios el costo, el IVA y las listas llevan el eslabón sin quedar bloqueados', async () => {
    escenarioDelMiembro()
    const dialogo = await abrirEdicion()
    await irA('Precios')

    expect(within(dialogo).getAllByTitle('De la familia')).toHaveLength(3)
    expect(within(dialogo).getByLabelText('Con IVA')).toBeEnabled()
    expect(within(dialogo).getByLabelText(/^IVA/)).toBeEnabled()
    const precios = within(dialogo).getAllByRole('textbox', { name: /^Precio / })
    expect(precios.length).toBeGreaterThan(0)
    for (const precio of precios) expect(precio).toBeEnabled()
    expect(within(dialogo.querySelector('label[for="ed-alicuota-iva"]') as HTMLElement).getByTitle('De la familia')).toBeInTheDocument()
  })

  it('si el detalle de la familia no carga, el artículo se abre igual y la pestaña lo avisa', async () => {
    escenarioDelMiembro({ detalles: {} })

    await abrirEdicion()
    await irA('Familia')

    expect(await screen.findByText('No existe la familia 7.')).toBeInTheDocument()
  })
})

// ---- el alcance de un cambio ---------------------------------------------------------------------------------

describe('Articulos — edición de un miembro: el alcance de un cambio', () => {
  it('cambiar un campo compartido pregunta el alcance con los campos que cambian, sin escribir nada todavía', async () => {
    escenarioDelMiembro()
    await abrirEdicion()

    await cambiarUnidadesPorBulto('24')
    await guardar()

    const pregunta = preguntaDeAlcance()
    expect(pregunta).toHaveTextContent('Cambiaste Unidades por bulto, que comparte con 2 artículos más.')
    expect(within(pregunta).getAllByRole('button').map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['Cancelar', 'Solo este (sale de la familia)', 'Toda la familia']),
    )
    expect(within(pregunta).getByRole('button', { name: 'Solo este (sale de la familia)' })).toHaveClass('btn-outline-secondary')
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('"Toda la familia" escribe con alcance Familia, avisa y deja el editor abierto sin cambios', async () => {
    escenarioDelMiembro()
    apiPutMock.mockResolvedValue(miembro({ unidadesPorBulto: 24 }))
    const dialogo = await abrirEdicion()

    await cambiarUnidadesPorBulto('24')
    await guardar()
    await responderAlcance('Toda la familia')

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const [ruta, cuerpo] = pedidosDeEdicion()[0]
    expect(ruta).toBe('/articulos/31/guardado')
    expect(cuerpo.datos).toMatchObject({ unidadesPorBulto: 24, alcance: 'Familia' })
    expect(await screen.findByText('Artículo guardado.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument())
    expect(within(dialogo).getByRole('button', { name: 'Guardar' })).toBeDisabled()
  })

  it('"Solo este" escribe con alcance SoloEste y vuelve a leer las familias que se ofrecen', async () => {
    escenarioDelMiembro()
    apiPutMock.mockResolvedValue(miembro({ unidadesPorBulto: 24 }))
    await abrirEdicion()
    const familiasAntes = lecturasDe('/familias')

    await cambiarUnidadesPorBulto('24')
    await guardar()
    await responderAlcance('Solo este (sale de la familia)')

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(pedidosDeEdicion()[0][1].datos).toMatchObject({ unidadesPorBulto: 24, alcance: 'SoloEste' })
    await waitFor(() => expect(lecturasDe('/familias')).toBeGreaterThan(familiasAntes))
  })

  it('"Cancelar" cierra la pregunta sin escribir y conserva lo tipeado', async () => {
    escenarioDelMiembro()
    await abrirEdicion()

    await cambiarUnidadesPorBulto('24')
    await guardar()
    await responderAlcance('Cancelar')

    expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Unidades por bulto')).toHaveValue('24')
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })

  it('un cambio que solo toca campos propios guarda directo, sin alcance', async () => {
    escenarioDelMiembro()
    apiPutMock.mockResolvedValue(miembro({ nombre: 'Vainilla 2' }))
    await abrirEdicion()

    await userEvent.type(screen.getByLabelText('Nombre'), ' 2')
    await guardar()

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument()
    expect(pedidosDeEdicion()[0][1].datos).not.toHaveProperty('alcance')
  })

  it('un precio nuevo de un miembro también pregunta el alcance y viaja con él', async () => {
    escenarioDelMiembro()
    apiPutMock.mockResolvedValue(miembro())
    await abrirEdicion()

    await irA('Precios')
    await userEvent.type(screen.getByLabelText('Precio General'), '1300')
    await guardar()

    expect(preguntaDeAlcance()).toHaveTextContent('Cambiaste Precios')
    await responderAlcance('Toda la familia')

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const cuerpo = pedidosDeEdicion()[0][1]
    expect(cuerpo.datos).toMatchObject({ alcance: 'Familia' })
    expect(cuerpo.precios).toEqual([{ idListaPrecio: 2, precio: 1300 }])
  })

  it('un artículo sin familia cambia su precio sin que se pregunte nada', async () => {
    mockearApi({ articulos: { 1: articuloFixture() } })
    apiPutMock.mockResolvedValue(articuloFixture())
    await abrirEdicion(1, 'Articulo Uno')

    await irA('Precios')
    await userEvent.type(screen.getByLabelText('Precio General'), '1300')
    await guardar()

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument()
    expect(pedidosDeEdicion()[0][1].datos).not.toHaveProperty('alcance')
  })

  it('con la escritura en vuelo la pregunta queda inerte y una segunda respuesta no emite otro pedido', async () => {
    escenarioDelMiembro()
    apiPutMock.mockReturnValue(new Promise(() => {}))
    await abrirEdicion()

    await cambiarUnidadesPorBulto('24')
    await guardar()
    await responderAlcance('Toda la familia')

    expect(within(preguntaDeAlcance()).getByRole('button', { name: 'Toda la familia' })).toBeDisabled()
    expect(within(preguntaDeAlcance()).getByRole('button', { name: 'Solo este (sale de la familia)' })).toBeDisabled()
    expect(apiPutMock).toHaveBeenCalledTimes(1)
  })
})

// ---- lo que el servidor dice de la familia -------------------------------------------------------------------

describe('Articulos — edición de un miembro: lo que el servidor dice de la familia', () => {
  it('409 alcance_requerido sin que la pantalla viera un campo compartido: pregunta una vez y reenvía con la respuesta', async () => {
    escenarioDelMiembro()
    apiPutMock.mockRejectedValueOnce(new ErrorApi(409, 'alcance_requerido', 'Falta el alcance.')).mockResolvedValue(miembro())
    await abrirEdicion()

    await userEvent.type(screen.getByLabelText('Nombre'), ' 2')
    await guardar()

    expect(await screen.findByRole('dialog', { name: 'Cambio en la familia' })).toBeInTheDocument()
    expect(within(preguntaDeAlcance()).getByText(/^Cambiaste Precios/)).toBeInTheDocument()
    expect(pedidosDeEdicion()[0][1].datos).not.toHaveProperty('alcance')

    await responderAlcance('Toda la familia')

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(2))
    expect(pedidosDeEdicion()[1][1].datos).toMatchObject({ alcance: 'Familia' })
  })

  it('un segundo 409 alcance_requerido con la respuesta ya dada se muestra como error, sin volver a preguntar', async () => {
    escenarioDelMiembro()
    apiPutMock.mockRejectedValue(new ErrorApi(409, 'alcance_requerido', 'El alcance no alcanza.'))
    await abrirEdicion()

    await cambiarUnidadesPorBulto('24')
    await guardar()
    await responderAlcance('Toda la familia')

    expect(await screen.findByText('El alcance no alcanza.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument()
  })

  it('409 familia_cambio: relee el artículo y avisa que se perdió lo tipeado', async () => {
    escenarioDelMiembro()
    apiPutMock.mockRejectedValue(new ErrorApi(409, 'familia_cambio', 'La familia cambió.'))
    await abrirEdicion()
    const lecturasAntes = lecturasDe('/articulos/31')

    await userEvent.type(screen.getByLabelText('Nombre'), ' 2')
    await guardar()

    expect(await screen.findByText(/La pertenencia del artículo a su familia cambió/)).toBeInTheDocument()
    await waitFor(() => expect(lecturasDe('/articulos/31')).toBe(lecturasAntes + 1))
    expect(screen.getByLabelText('Nombre')).toHaveValue('Vainilla')
  })
})

// ---- sacar un artículo de su familia -------------------------------------------------------------------------

describe('Articulos — edición de un miembro: sacarlo de su familia', () => {
  async function pedirSalida() {
    await irA('Familia')
    await userEvent.click(await screen.findByRole('button', { name: 'Sacar de la familia' }))
    return screen.findByRole('alertdialog', { name: 'Confirmar salida' })
  }

  it('la pestaña muestra la familia y a sus miembros con su marca, su precio y su stock', async () => {
    escenarioDelMiembro({
      grilla: {
        items: [
          filaGrilla({ id: 31, nombre: 'Vainilla', precio: 1200, stock: 48, idFamilia: 7, familia: 'Sabores' }),
          filaGrilla({ id: 32, nombre: 'Frutilla', precio: 1200, stock: 22, idFamilia: 7, familia: 'Sabores' }),
          filaGrilla({ id: 33, nombre: 'Chocolate', precio: 1200, stock: 14, idFamilia: 7, familia: 'Sabores' }),
        ],
        total: 3,
        pagina: 1,
        tamanio: 200,
        nombreListaPrecio: 'General',
      },
    })
    await abrirEdicion()

    await irA('Familia')

    const fila = await within(screen.getByRole('tabpanel')).findByRole('row', { name: /Frutilla/ })
    expect(fila).toHaveTextContent('22')
    expect(fila).toHaveTextContent('1.200,00')
  })

  it('las columnas de la tabla de miembros se ordenan', async () => {
    escenarioDelMiembro({
      grilla: {
        items: [
          filaGrilla({ id: 31, nombre: 'Vainilla', precio: 1200, stock: 48, idFamilia: 7, familia: 'Sabores' }),
          filaGrilla({ id: 32, nombre: 'Frutilla', precio: 1200, stock: 1234.5, idFamilia: 7, familia: 'Sabores' }),
          filaGrilla({ id: 33, nombre: 'Chocolate', precio: 1200, stock: 14, idFamilia: 7, familia: 'Sabores' }),
        ],
        total: 3,
        pagina: 1,
        tamanio: 200,
        nombreListaPrecio: 'General',
      },
    })
    await abrirEdicion()
    await irA('Familia')
    const tabla = await within(screen.getByRole('tabpanel')).findByRole('table')
    await within(tabla).findByText('48')
    expect(within(tabla).getByText('1.234,5')).toBeInTheDocument()

    const encabezados = within(tabla).getAllByRole('columnheader')
    expect(encabezados.map((th) => th.textContent)).toEqual(['Artículo', 'Marca', 'Precio', 'Stock'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()
    await userEvent.click(within(encabezados[3]).getByRole('button'))

    expect(encabezados[3]).toHaveAttribute('aria-sort', 'ascending')
    expect(within(tabla).getAllByRole('row')[1]).toHaveTextContent('Chocolate')
  })

  it('pedir la salida abre la confirmación y confirmarla saca al artículo, avisa y relee el artículo ya sin familia', async () => {
    escenarioDelMiembro({
      articuloImpl: (_id, llamada) => (llamada === 1 ? miembro() : miembro({ idFamilia: null })),
    })
    apiDeleteMock.mockResolvedValue(undefined)
    await abrirEdicion()
    const familiasAntes = lecturasDe('/familias')

    const confirmacion = await pedirSalida()
    expect(confirmacion).toHaveTextContent('¿Sacar "Vainilla" de la familia "Sabores"?')
    expect(confirmacion.querySelectorAll('p')).toHaveLength(1)
    expect(apiDeleteMock).not.toHaveBeenCalled()
    await userEvent.click(within(confirmacion).getByRole('button', { name: 'Confirmar salida' }))

    await waitFor(() => expect(apiDeleteMock).toHaveBeenCalledWith('/familias/7/articulos/31'))
    expect(await screen.findByText('El artículo salió de la familia.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sin familia' })).toBeInTheDocument())
    await waitFor(() => expect(lecturasDe('/familias')).toBeGreaterThan(familiasAntes))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('cancelar la confirmación no escribe nada', async () => {
    escenarioDelMiembro()
    await abrirEdicion()

    const confirmacion = await pedirSalida()
    await userEvent.click(within(confirmacion).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiDeleteMock).not.toHaveBeenCalled()
  })

  it('con cambios sin guardar la confirmación avisa que se descartan', async () => {
    escenarioDelMiembro()
    await abrirEdicion()
    await userEvent.type(screen.getByLabelText('Nombre'), ' 2')

    const confirmacion = await pedirSalida()

    expect(confirmacion).toHaveTextContent('Se descartan los cambios sin guardar.')
  })

  it('un rechazo del servidor se muestra dentro de la confirmación, que sigue abierta', async () => {
    escenarioDelMiembro()
    apiDeleteMock.mockRejectedValue(new ErrorApi(500, 'error_interno', 'Se cayó.'))
    await abrirEdicion()

    const confirmacion = await pedirSalida()
    await userEvent.click(within(confirmacion).getByRole('button', { name: 'Confirmar salida' }))

    expect(await within(screen.getByRole('alertdialog')).findByText('Se cayó.')).toBeInTheDocument()
  })

  it('409 familia_cambio al sacarlo: cierra la confirmación y relee el artículo con el aviso', async () => {
    escenarioDelMiembro()
    apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'familia_cambio', 'Ya no es de esa familia.'))
    await abrirEdicion()
    const lecturasAntes = lecturasDe('/articulos/31')

    const confirmacion = await pedirSalida()
    await userEvent.click(within(confirmacion).getByRole('button', { name: 'Confirmar salida' }))

    expect(await screen.findByText(/La pertenencia del artículo a su familia cambió/)).toBeInTheDocument()
    await waitFor(() => expect(lecturasDe('/articulos/31')).toBe(lecturasAntes + 1))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con la salida en vuelo la confirmación queda inerte y dos clics emiten un solo DELETE', async () => {
    escenarioDelMiembro()
    apiDeleteMock.mockReturnValue(new Promise(() => {}))
    await abrirEdicion()

    const confirmacion = await pedirSalida()
    const confirmar = within(confirmacion).getByRole('button', { name: 'Confirmar salida' })
    await act(async () => {
      confirmar.click()
      confirmar.click()
    })

    expect(apiDeleteMock).toHaveBeenCalledTimes(1)
  })
})

// ---- una familia que desglosa el costo -----------------------------------------------------------------------

describe('Articulos — familia que permite desglosar el costo: edición de un miembro', () => {
  function escenarioConDesglose() {
    escenarioDelMiembro({ detalles: { 7: detalleSabores({ permiteDesglosarCosto: true }) } })
  }

  it('la composición del costo es propia: cambiarla no pregunta el alcance', async () => {
    escenarioConDesglose()
    apiPutMock.mockResolvedValue(miembro())
    await abrirEdicion()

    await irA('Precios')
    const descuento = screen.getByLabelText('Descuento (%)')
    await userEvent.clear(descuento)
    await userEvent.type(descuento, '7')
    await guardar()

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog', { name: 'Cambio en la familia' })).not.toBeInTheDocument()
    expect(pedidosDeEdicion()[0][1].datos).not.toHaveProperty('alcance')
  })

  it('si el servidor dice que cambia el costo nominal de la familia, pregunta con el cambio de nominal', async () => {
    escenarioConDesglose()
    apiPutMock.mockRejectedValueOnce(
      new ErrorApi(409, 'alcance_requerido', 'Cambia el costo nominal.', { costoNominalAnterior: 120, costoNominalNuevo: 130 }),
    )
    await abrirEdicion()

    await irA('Precios')
    const descuento = screen.getByLabelText('Descuento (%)')
    await userEvent.clear(descuento)
    await userEvent.type(descuento, '7')
    await guardar()

    const pregunta = await screen.findByRole('dialog', { name: 'Cambio en la familia' })
    expect(pregunta).toHaveTextContent('El costo nominal pasa de $ 120,00 a $ 130,00.')
  })

  it('un campo compartido que no es de la composición sí pregunta', async () => {
    escenarioConDesglose()
    await abrirEdicion()

    await cambiarUnidadesPorBulto('24')
    await guardar()

    expect(preguntaDeAlcance()).toHaveTextContent('Cambiaste Unidades por bulto')
  })
})

// ---- unir un artículo sin familia a una existente, o crear una nueva -------------------------------------------

describe('Articulos — edición de un artículo sin familia: unir y crear familia', () => {
  /** Los dieciséis valores del artículo sin familia de las fixtures (`articuloFixture`). */
  const valoresDelArticulo: ValoresCompartidosDeLaFamilia = {
    idArea: 1,
    idCategoria: null,
    idGrupo: null,
    idProveedorHabitual: null,
    idAlicuotaIva: 5,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    controlaLote: false,
    acumulaEnVenta: true,
    costoLista: 100,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: null,
    impuestoInterno: 0,
    costoNominal: null,
  }

  function fotoDeUnion(sobrescribir: Partial<PrevisualizacionDeAgrupacion> = {}): PrevisualizacionDeAgrupacion {
    return {
      idArticuloReferencia: 31,
      idFamilia: 7,
      problemas: [],
      articulos: [
        {
          idArticulo: 1,
          campos: ['id_categoria', 'unidad_venta', 'costo_lista'],
          actual: valoresDelArticulo,
          nuevo: referencia,
          precios: [{ idListaPrecio: 2, actual: { vigente: 900, pendiente: null }, nuevo: { vigente: 1200, pendiente: null } }],
        },
      ],
      ...sobrescribir,
    }
  }

  const resultadoDeUnir = { idFamilia: 7, nombre: 'Sabores', idArticuloReferencia: 31, articulos: [] }
  const resultadoDeCrear = { idFamilia: 9, nombre: 'Aguas', idArticuloReferencia: 1, articulos: [] }
  const articuloUnido = articuloFixture({ idFamilia: 7, ...referencia, idArea: 1 })

  type Respuestas = Record<string, (cuerpo: Record<string, unknown>) => Promise<unknown>>
  function mockearPosts(respuestas: Respuestas) {
    apiPostMock.mockImplementation((ruta: string, cuerpo: Record<string, unknown>) => {
      const respuesta = respuestas[ruta]
      return respuesta ? respuesta(cuerpo) : Promise.reject(new Error(`POST no mockeado en el test: ${ruta}`))
    })
  }

  function pedidosA(ruta: string) {
    return apiPostMock.mock.calls.filter((c) => c[0] === ruta) as [string, Record<string, unknown>][]
  }

  /** El artículo 1 sin familia y la familia "Sabores" (referencia: el artículo 31). */
  function escenarioDeUnion(extra: Escenario = {}, respuestas: Respuestas = {}) {
    mockearApi({
      articulos: { 1: articuloFixture() },
      familias: [familiaListado(), familiaListado({ id: 8, nombre: 'Sabores viejos', activo: false }), familiaListado({ id: 9, nombre: 'Aguas', cantidadArticulos: 0 })],
      detalles: { 7: detalleSabores() },
      ...extra,
    })
    mockearPosts({
      '/familias/previsualizacion': () => Promise.resolve(fotoDeUnion()),
      '/familias/7/articulos': () => Promise.resolve(resultadoDeUnir),
      '/familias': () => Promise.resolve(resultadoDeCrear),
      ...respuestas,
    })
  }

  /** Abre la pestaña y espera a que llegue la lista de familias que se puede buscar (la pantalla lee la suya aparte). */
  async function abrirPestanaFamilia() {
    await abrirEdicion(1, 'Articulo Uno')
    const antes = lecturasDe('/familias')
    await irA('Familia')
    await screen.findByRole('heading', { name: 'Unir a una familia' })
    await waitFor(() => expect(lecturasDe('/familias')).toBe(antes + 1))
    await act(async () => {})
  }

  async function buscar(texto: string) {
    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar familia' }), texto)
  }

  async function elegirSabores() {
    await abrirPestanaFamilia()
    await buscar('sab')
    await userEvent.click(await screen.findByRole('button', { name: /Sabores/ }))
    return screen.findByRole('dialog', { name: 'Unir a la familia' })
  }

  function crearDesdeLaPestana(nombre: string) {
    return userEvent
      .type(screen.getByRole('textbox', { name: 'Nombre de la familia nueva' }), nombre)
      .then(() => userEvent.click(screen.getByRole('button', { name: 'Crear' })))
  }

  it('un artículo sin familia ofrece unir y crear, y no muestra tabla de miembros', async () => {
    escenarioDeUnion()

    await abrirPestanaFamilia()

    expect(screen.getByRole('heading', { name: 'Sin familia' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Crear una familia nueva' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear' })).toBeInTheDocument()
    expect(within(screen.getByRole('tabpanel')).queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sacar de la familia' })).not.toBeInTheDocument()
  })

  it('con menos de dos letras no se lista ninguna familia; después solo las que coinciden, con su cantidad de artículos', async () => {
    escenarioDeUnion()
    await abrirPestanaFamilia()

    await buscar('s')
    expect(screen.queryByRole('button', { name: /Sabores/ })).not.toBeInTheDocument()

    await buscar('a')
    const tarjeta = await screen.findByRole('button', { name: /Sabores/ })
    expect(tarjeta).toHaveTextContent('3 artículos')
    expect(screen.queryByRole('button', { name: /Sabores viejos/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Aguas/ })).not.toBeInTheDocument()
  })

  it('elegir una familia no escribe: previsualiza con su referencia y muestra qué cambia', async () => {
    escenarioDeUnion()

    const dialogo = await elegirSabores()

    expect(await within(dialogo).findByRole('row', { name: /Categoría.*Sin asignar.*Bebidas/ })).toBeInTheDocument()
    expect(within(dialogo).getByRole('row', { name: /General/ })).toBeInTheDocument()
    expect(pedidosA('/familias/previsualizacion')).toEqual([['/familias/previsualizacion', { idArticuloReferencia: 31, idsArticulos: [1] }]])
    expect(pedidosA('/familias/7/articulos')).toHaveLength(0)
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(within(dialogo).getByRole('button', { name: 'Unir' })).toBeEnabled()
  })

  it('"Cancelar" cierra la confirmación sin escribir', async () => {
    escenarioDeUnion()
    const dialogo = await elegirSabores()

    await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog', { name: 'Unir a la familia' })).not.toBeInTheDocument()
    expect(pedidosA('/familias/7/articulos')).toHaveLength(0)
  })

  /** Cláusula bajo prueba: "Unir" solo se habilita con una previsualización vigente y sin problemas (`puedeUnir` del modal; la guarda
   * de `unirse` repite la condición y no se alcanza desde la interfaz). Evidencia de mutación (mutation-proof-tests): reducir `puedeUnir` a `!escribiendo` habilita el botón y este test falla;
   * revertido, vuelve a verde. */
  it('si la previsualización trae problemas los muestra y no deja unir', async () => {
    escenarioDeUnion(
      {},
      {
        '/familias/previsualizacion': () =>
          Promise.resolve(
            fotoDeUnion({
              articulos: [],
              problemas: [{ codigo: 'familia_precio_inalineable', mensaje: 'La lista General no se puede alinear.', idArticulo: 1, idListaPrecio: 2 }],
            }),
          ),
      },
    )

    const dialogo = await elegirSabores()

    expect(await within(dialogo).findByText('No se puede agrupar así.')).toBeInTheDocument()
    expect(dialogo).toHaveTextContent('La lista General no se puede alinear.')
    expect(within(dialogo).getByRole('button', { name: 'Unir' })).toBeDisabled()
  })

  /** Cláusula bajo prueba: la unión no se ofrece antes de tener la previsualización (`puedeUnir` del modal).
   * Evidencia de mutación (mutation-proof-tests): reducir `puedeUnir` a `!escribiendo` habilita "Unir" mientras se calcula y este test falla;
   * revertido, vuelve a verde. */
  it('mientras la previsualización se calcula no se puede unir', async () => {
    escenarioDeUnion({}, { '/familias/previsualizacion': () => new Promise(() => {}) })

    const dialogo = await elegirSabores()

    expect(await within(dialogo).findByText('Calculando qué cambia…')).toBeInTheDocument()
    expect(within(dialogo).getByRole('button', { name: 'Unir' })).toBeDisabled()
  })

  it('una previsualización de otra familia no deja unir', async () => {
    escenarioDeUnion({}, { '/familias/previsualizacion': () => Promise.resolve(fotoDeUnion({ idFamilia: 99 })) })

    const dialogo = await elegirSabores()

    expect(await within(dialogo).findByText(/La familia cambió desde que se la eligió/)).toBeInTheDocument()
    expect(within(dialogo).getByRole('button', { name: 'Unir' })).toBeDisabled()
  })

  it('unir escribe con el artículo, avisa y relee el artículo ya miembro con su familia y sus miembros', async () => {
    escenarioDeUnion({ articuloImpl: (_id, llamada) => (llamada === 1 ? articuloFixture() : articuloUnido) })
    const dialogo = await elegirSabores()
    const familiasAntes = lecturasDe('/familias')

    await userEvent.click(await within(dialogo).findByRole('button', { name: 'Unir' }))

    await waitFor(() => expect(pedidosA('/familias/7/articulos')).toEqual([['/familias/7/articulos', { idsArticulos: [1] }]]))
    expect(await screen.findByText('El artículo se unió a la familia "Sabores".')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Sacar de la familia' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Unir a una familia' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Unir a la familia' })).not.toBeInTheDocument()
    expect(lecturasDe('/articulos/1')).toBe(2)
    await waitFor(() => expect(lecturasDe('/familias')).toBeGreaterThan(familiasAntes))
    expect(screen.getByRole('tab', { name: /Familia/ })).toHaveTextContent('3')
  })

  /** Cláusula bajo prueba: `membresiaSinRelectura` (la pestaña no vuelve a ofrecer unir ni crear si la escritura ya se confirmó y la
   * relectura falló). Evidencia de mutación (mutation-proof-tests): quitar la rama `sinRelectura` de `PestanaFamilia` vuelve a mostrar
   * los formularios y este test falla; revertido, vuelve a verde. */
  it('si la relectura falla tras unir, la pestaña no vuelve a ofrecer unir ni crear y "Reintentar" relee y muestra la familia', async () => {
    escenarioDeUnion({
      articuloImpl: (_id, llamada) => (llamada === 2 ? Promise.reject(new Error('sin red')) : llamada === 1 ? articuloFixture() : articuloUnido),
    })
    const dialogo = await elegirSabores()

    await userEvent.click(await within(dialogo).findByRole('button', { name: 'Unir' }))

    expect(await screen.findByText('No se pudieron actualizar los datos del artículo.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Unir a una familia' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Crear' })).not.toBeInTheDocument()
    expect(pedidosA('/familias/7/articulos')).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('button', { name: 'Sacar de la familia' })).toBeInTheDocument()
    expect(screen.queryByText('No se pudieron actualizar los datos del artículo.')).not.toBeInTheDocument()
    expect(lecturasDe('/articulos/1')).toBe(3)
  })

  /** Cláusula bajo prueba: `ocupadoRef` de `unirse`. Evidencia de mutación (mutation-proof-tests): quitar su guarda hace que dos
   * clics sincrónicos emitan dos POST y este test falle; revertido, vuelve a verde. */
  it('dos clics sincrónicos en "Unir" emiten un solo POST y la confirmación queda inerte', async () => {
    escenarioDeUnion({}, { '/familias/7/articulos': () => new Promise(() => {}) })
    const dialogo = await elegirSabores()

    const unir = await within(dialogo).findByRole('button', { name: 'Unir' })
    await act(async () => {
      unir.click()
      unir.click()
      await Promise.resolve()
    })

    expect(pedidosA('/familias/7/articulos')).toHaveLength(1)
    expect(within(dialogo).getByRole('button', { name: 'Uniendo…' })).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('con cambios sin guardar la confirmación avisa que se descartan', async () => {
    escenarioDeUnion()
    await abrirEdicion(1, 'Articulo Uno')
    await userEvent.type(screen.getByLabelText('Nombre'), ' 2')
    await irA('Familia')
    await buscar('sab')
    await userEvent.click(await screen.findByRole('button', { name: /Sabores/ }))

    const dialogo = await screen.findByRole('dialog', { name: 'Unir a la familia' })

    expect(await within(dialogo).findByText(/Se descartan los cambios sin guardar\./)).toBeInTheDocument()
  })

  it('un rechazo de la unión cierra la confirmación y se muestra en la pestaña', async () => {
    escenarioDeUnion(
      {},
      { '/familias/7/articulos': () => Promise.reject(new ErrorApi(422, 'familia_precio_inalineable', 'La lista General no se puede alinear.')) },
    )
    const dialogo = await elegirSabores()

    await userEvent.click(await within(dialogo).findByRole('button', { name: 'Unir' }))

    expect(await screen.findByText(/La lista General no se puede alinear\./)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Unir a la familia' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Unir a una familia' })).toBeInTheDocument()
  })

  it('una familia sin referencia no se ofrece a la unión: el motivo se muestra en la pestaña', async () => {
    escenarioDeUnion({ detalles: { 7: detalleSabores({ articulos: [], valores: null }) } })
    await abrirPestanaFamilia()
    await buscar('sab')

    await userEvent.click(await screen.findByRole('button', { name: /Sabores/ }))

    expect(await screen.findByText(/no tiene artículos vivos/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Unir a la familia' })).not.toBeInTheDocument()
    expect(pedidosA('/familias/previsualizacion')).toHaveLength(0)
  })

  it('crear una familia envía el artículo como referencia, avisa y relee el artículo ya miembro', async () => {
    escenarioDeUnion({ articuloImpl: (_id, llamada) => (llamada === 1 ? articuloFixture() : articuloFixture({ idFamilia: 9 })), detalles: { 7: detalleSabores(), 9: detalleSabores({ id: 9, nombre: 'Aguas', articulos: miembros(1) }) } })
    await abrirPestanaFamilia()

    await crearDesdeLaPestana('  Bebidas frías ')

    await waitFor(() => expect(pedidosA('/familias')).toEqual([['/familias', { nombre: 'Bebidas frías', idArticuloReferencia: 1, idsArticulos: [] }]]))
    expect(await screen.findByText('Se creó la familia "Aguas": este artículo es su referencia.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Sacar de la familia' })).toBeInTheDocument()
    expect(lecturasDe('/articulos/1')).toBe(2)
  })

  it('si la relectura falla tras crear, la pestaña no vuelve a ofrecer unir ni crear y "Reintentar" relee y muestra la familia', async () => {
    escenarioDeUnion({
      articuloImpl: (_id, llamada) => (llamada === 2 ? Promise.reject(new Error('sin red')) : llamada === 1 ? articuloFixture() : articuloFixture({ idFamilia: 9 })),
      detalles: { 7: detalleSabores(), 9: detalleSabores({ id: 9, nombre: 'Aguas', articulos: miembros(1) }) },
    })
    await abrirPestanaFamilia()

    await crearDesdeLaPestana('Bebidas frías')

    expect(await screen.findByText('No se pudieron actualizar los datos del artículo.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Crear una familia nueva' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Crear' })).not.toBeInTheDocument()
    expect(pedidosA('/familias')).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('button', { name: 'Sacar de la familia' })).toBeInTheDocument()
    expect(lecturasDe('/articulos/1')).toBe(3)
  })

  it('un nombre repetido de una familia que la lista conoce se rechaza sin pedir nada', async () => {
    escenarioDeUnion()
    await abrirPestanaFamilia()

    await crearDesdeLaPestana('sabores')

    expect(await screen.findByText(/Ya existe una familia con ese nombre/)).toBeInTheDocument()
    expect(pedidosA('/familias')).toHaveLength(0)
  })

  it('409 familia_nombre_duplicado del servidor se muestra junto al nombre y vuelve a leer las familias', async () => {
    escenarioDeUnion({}, { '/familias': () => Promise.reject(new ErrorApi(409, 'familia_nombre_duplicado', 'Ya existe la familia "Nueva".')) })
    await abrirPestanaFamilia()
    const antes = lecturasDe('/familias')

    await crearDesdeLaPestana('Nueva')

    expect(await screen.findByText(/Ya existe la familia "Nueva"\./)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Nombre de la familia nueva' })).toHaveValue('Nueva')
    await waitFor(() => expect(lecturasDe('/familias')).toBe(antes + 1))
    expect(screen.getByRole('heading', { name: 'Crear una familia nueva' })).toBeInTheDocument()
  })

  it('crear con cambios sin guardar pide confirmar y avisa que se descartan; cancelar no escribe', async () => {
    escenarioDeUnion()
    await abrirEdicion(1, 'Articulo Uno')
    await userEvent.type(screen.getByLabelText('Nombre'), ' 2')
    await irA('Familia')
    await screen.findByRole('heading', { name: 'Unir a una familia' })

    await crearDesdeLaPestana('Aguas nuevas')
    const confirmacion = await screen.findByRole('alertdialog', { name: 'Crear familia' })

    expect([...confirmacion.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['¿Crear la familia "Aguas nuevas"?', 'Se descartan los cambios sin guardar.'])
    expect(pedidosA('/familias')).toHaveLength(0)
    await userEvent.click(within(confirmacion).getByRole('button', { name: 'Cancelar' }))
    expect(pedidosA('/familias')).toHaveLength(0)

    await userEvent.click(screen.getByRole('button', { name: 'Crear' }))
    await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Crear familia' })).getByRole('button', { name: 'Crear familia' }))
    await waitFor(() => expect(pedidosA('/familias')).toHaveLength(1))
  })

  /** Cláusula bajo prueba: `ocupadoRef` de `pedirCreacion` y de `crearFamilia` (cada una sola alcanza). Evidencia de mutación (mutation-proof-tests): quitar las dos emite
   * dos POST con dos envíos sincrónicos y este test falla; revertido, vuelve a verde. */
  it('dos envíos sincrónicos de "Crear" emiten un solo POST', async () => {
    escenarioDeUnion({}, { '/familias': () => new Promise(() => {}) })
    await abrirPestanaFamilia()
    await userEvent.type(screen.getByRole('textbox', { name: 'Nombre de la familia nueva' }), 'Aguas nuevas')

    const crear = screen.getByRole('button', { name: 'Crear' })
    await act(async () => {
      crear.click()
      crear.click()
      await Promise.resolve()
    })

    expect(pedidosA('/familias')).toHaveLength(1)
  })

  it('un miembro sigue viendo "Sacar de la familia" y no ofrece unir ni crear', async () => {
    escenarioDelMiembro()
    await abrirEdicion()
    const antes = lecturasDe('/familias')
    await irA('Familia')

    expect(await screen.findByRole('button', { name: 'Sacar de la familia' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Unir a una familia' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Crear una familia nueva' })).not.toBeInTheDocument()
    expect(lecturasDe('/familias')).toBe(antes)
  })
})
