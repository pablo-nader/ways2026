import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Articulos } from '../../Articulos'
import { ErrorApi } from '../../../api/cliente'
import { Toaster } from '../../../toasts/Toaster'
import { reiniciarToasts } from '../../../toasts/toasts'
import type {
  ArticuloListado,
  FamiliaDetalle,
  FamiliaListado,
  GuardadoDeAltaDeArticulo,
  ListaPrecioListado,
  ProveedorListado,
  ValoresCompartidosDeLaFamilia,
} from '../../../api/tipos'

/**
 * El alta con el editor nuevo, a través de la pantalla de artículos en `/articulos/create`: la familia primero, las tres
 * pestañas y UN solo guardado. Mismo mock de `api` que `Articulos.test.tsx`, que despacha por ruta.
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

const referencia: ValoresCompartidosDeLaFamilia = {
  idArea: 1,
  idCategoria: null,
  idGrupo: 1,
  idProveedorHabitual: 2,
  idAlicuotaIva: 1,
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
  costoNominal: 142.5,
}

function detalleSabores(permiteDesglosarCosto = false): FamiliaDetalle {
  return {
    id: 7,
    nombre: 'Sabores',
    activo: true,
    permiteDesglosarCosto,
    articulos: [{ id: 31, codigoInterno: 'A0031', nombre: 'Vainilla', idMarca: null, activo: true }],
    valores: referencia,
    precios: [
      { idListaPrecio: 1, estado: { vigente: 1200, pendiente: null } },
      { idListaPrecio: 2, estado: { vigente: null, pendiente: null } },
    ],
  }
}

const FAMILIAS: FamiliaListado[] = [
  { id: 7, nombre: 'Sabores', activo: true, cantidadArticulos: 3 },
  { id: 8, nombre: 'Tomates', activo: true, cantidadArticulos: 2 },
  { id: 9, nombre: 'Saladitos vacíos', activo: true, cantidadArticulos: 0 },
]

function lista(sobrescribir: Partial<ListaPrecioListado>): ListaPrecioListado {
  return { id: 1, nombre: 'Minorista', idEmpresa: null, activo: true, esDefault: false, modo: 'Fija', idListaBase: null, porcentaje: null, ...sobrescribir } as ListaPrecioListado
}

const LISTAS = [
  lista({ id: 1, nombre: 'Minorista', esDefault: true }),
  lista({ id: 2, nombre: 'Mayorista' }),
  lista({ id: 3, nombre: 'Online', modo: 'Derivada', idListaBase: 1, porcentaje: 5 }),
]

function proveedor(id: number, razonSocial: string): ProveedorListado {
  return {
    id,
    razonSocial,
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

function articuloCreado(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 55,
    codigoInterno: 'A0055',
    nombre: 'Coca',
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

type Entorno = {
  /** Resolver a mano `GET /api/familias` para saber cuándo llegaron los datos. */
  familias?: Promise<FamiliaListado[]>
  /** Una lectura por vez: la primera devuelve las del entorno y las siguientes, las que este paso dé. */
  familiasImpl?: () => Promise<FamiliaListado[]>
  detalle?: FamiliaDetalle
  /** Respuesta de `GET /api/familias/{id}` por id; por defecto, `detalle` para el 7. */
  detalleImpl?: (id: number) => Promise<FamiliaDetalle>
  margenDelGrupo?: number | null
  alicuotas?: { id: number; nombre: string; porcentaje: number; codigoAfip: number; activo: boolean }[]
}

function mockearApi(entorno: Entorno = {}) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos/grilla')) {
      return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 25, nombreListaPrecio: 'General' })
    }
    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([{ id: 1, nombre: 'Almacén', activo: true, idEmpresa: null, orden: 1 }])
    if (ruta.startsWith('/catalogos/categorias')) return Promise.resolve([])
    if (ruta.startsWith('/catalogos/marcas')) return Promise.resolve([{ id: 1, nombre: 'Alfa', activo: true, idEmpresa: null }])
    if (ruta.startsWith('/catalogos/grupos')) {
      return Promise.resolve([{ id: 1, nombre: 'Bebidas', activo: true, idEmpresa: null, margen: entorno.margenDelGrupo ?? null }])
    }
    if (ruta.startsWith('/proveedores')) {
      const items = [proveedor(1, 'Alfa SA'), proveedor(2, 'Beta SRL')]
      return Promise.resolve({ items, total: items.length, pagina: 1, tamanio: 200 })
    }
    if (ruta === '/catalogos-fiscales/alicuotas-iva') {
      return Promise.resolve(entorno.alicuotas ?? [{ id: 1, nombre: 'IVA 21%', porcentaje: 21, codigoAfip: 5, activo: true }])
    }
    if (ruta === '/empresas') {
      return Promise.resolve([
        { id: 1, idTenant: 1, razonSocial: 'Empresa Uno SA', nombreFantasia: null, cuit: null, nombreTenant: null, alicuotaPercepcionIibb: null, alicuotaPercepcionIva: null },
        { id: 2, idTenant: 1, razonSocial: 'Empresa Dos SA', nombreFantasia: 'Dos', cuit: null, nombreTenant: null, alicuotaPercepcionIibb: null, alicuotaPercepcionIva: null },
      ])
    }
    if (ruta === '/catalogos/listas-precio') return Promise.resolve(LISTAS)
    if (ruta === '/familias') return entorno.familiasImpl?.() ?? entorno.familias ?? Promise.resolve(FAMILIAS)
    if (/^\/familias\/\d+$/.test(ruta)) {
      const id = Number(ruta.split('/')[2])
      if (entorno.detalleImpl) return entorno.detalleImpl(id)
      if (id === 7) return Promise.resolve(entorno.detalle ?? detalleSabores())
    }
    if (ruta.startsWith('/parametros/redondeo_sugerencia_precio')) {
      return Promise.resolve({ clave: 'redondeo_sugerencia_precio', valor: '100' })
    }
    if (/^\/(articulos-base|catalogos\/(productos|variantes|presentaciones|unidades-medida))/.test(ruta)) return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
  apiPostMock.mockImplementation((ruta: string) => {
    if (ruta === '/articulos/guardado') return Promise.resolve(articuloCreado())
    return Promise.reject(new Error(`POST no mockeado: ${ruta}`))
  })
}

function renderAlta({ estricto = false } = {}) {
  return render(
    <MemoryRouter initialEntries={['/articulos/create']}>
      <Routes>
        <Route path="/articulos/*" element={<Articulos />} />
      </Routes>
      <Toaster />
    </MemoryRouter>,
    { reactStrictMode: estricto },
  )
}

async function abrirAlta(entorno: Entorno = {}) {
  mockearApi(entorno)
  renderAlta()
  await screen.findByRole('dialog', { name: 'Nuevo artículo' })
  // Los catálogos llegan en paralelo: sin área por defecto el alta no es válida todavía.
  await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith('/catalogos-fiscales/alicuotas-iva'))
}

function dialogo() {
  return screen.getByRole('dialog', { name: 'Nuevo artículo' })
}

async function sinFamilia() {
  await userEvent.click(within(dialogo()).getByRole('button', { name: 'Sin familia' }))
  await within(dialogo()).findByRole('tab', { name: /General/ })
}

async function irA(pestana: 'General' | 'Precios' | 'Códigos') {
  await userEvent.click(within(dialogo()).getByRole('tab', { name: new RegExp(pestana) }))
}

/** El alta ya tiene área y alícuota por defecto: los catálogos llegaron. */
async function esperarDefaults() {
  await waitFor(() => expect(within(dialogo()).getByLabelText('Área')).toHaveValue('1'))
}

async function escribirNombre(nombre = 'Coca') {
  await userEvent.type(within(dialogo()).getByLabelText('Nombre'), nombre)
}

function guardar() {
  return within(dialogo()).getByRole('button', { name: 'Guardar' })
}

function pedidosDeGuardado(): GuardadoDeAltaDeArticulo[] {
  return apiPostMock.mock.calls.filter(([ruta]) => ruta === '/articulos/guardado').map(([, cuerpo]) => cuerpo as GuardadoDeAltaDeArticulo)
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  apiPutBinarioMock.mockReset()
  apiDeleteMock.mockReset()
})

afterEach(() => {
  cleanup()
  act(() => reiniciarToasts())
})

describe('Editor de alta — paso de la familia', () => {
  it('no lista ninguna familia con menos de dos letras y después solo las que coinciden, vivas y con artículos', async () => {
    let entregar!: (f: FamiliaListado[]) => void
    mockearApi({ familias: new Promise((resolver) => (entregar = resolver)) })
    renderAlta()
    await screen.findByRole('dialog', { name: 'Nuevo artículo' })
    await act(async () => entregar(FAMILIAS))

    const busqueda = within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' })
    expect(within(dialogo()).queryByRole('button', { name: /Sabores/ })).not.toBeInTheDocument()
    expect(within(dialogo()).getByRole('button', { name: 'Sin familia' })).toBeInTheDocument()
    expect(within(dialogo()).getByRole('button', { name: 'Nueva familia' })).toBeInTheDocument()

    await userEvent.type(busqueda, 'S')
    expect(within(dialogo()).queryByRole('button', { name: /Sabores/ })).not.toBeInTheDocument()

    await userEvent.type(busqueda, 'a')
    expect(within(dialogo()).getByRole('button', { name: /Sabores/ })).toBeInTheDocument()
    expect(within(dialogo()).queryByRole('button', { name: /Tomates/ })).not.toBeInTheDocument()
    // una familia vacía no admite artículos: no se ofrece
    expect(within(dialogo()).queryByRole('button', { name: /Saladitos/ })).not.toBeInTheDocument()
  })

  it('la tarjeta muestra los artículos y, una vez leída la familia, categoría, proveedor y precio de la lista por defecto', async () => {
    await abrirAlta()
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    const tarjeta = await within(dialogo()).findByRole('button', { name: /Sabores/ })
    expect(tarjeta).toHaveTextContent('3 artículos')
    await waitFor(() => expect(tarjeta).toHaveTextContent('Beta SRL'))
    expect(tarjeta).toHaveTextContent('$ 1.200,00')
  })

  it('"Sin familia" abre las cuatro pestañas sin chip de familia', async () => {
    await abrirAlta()
    await sinFamilia()

    const pestanas = within(dialogo()).getAllByRole('tab')
    expect(pestanas.map((p) => p.textContent)).toEqual(['General', 'Composición', 'Precios y costo', 'Códigos'])
    expect(within(dialogo()).getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
    expect(within(dialogo()).queryByTitle('De la familia')).not.toBeInTheDocument()
    expect(within(dialogo()).getByRole('button', { name: 'Cambiar familia' })).toBeInTheDocument()
  })

  it('"Nueva familia" pide el nombre, lo valida contra las existentes y lo manda como nombreFamiliaNueva', async () => {
    let entregar!: (f: FamiliaListado[]) => void
    mockearApi({ familias: new Promise((resolver) => (entregar = resolver)) })
    renderAlta()
    await screen.findByRole('dialog', { name: 'Nuevo artículo' })
    await act(async () => entregar(FAMILIAS))
    expect(within(dialogo()).getByRole('button', { name: 'Nueva familia' }).querySelector('svg')).not.toBeNull()
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Nueva familia' }))
    const crear = within(dialogo()).getByRole('button', { name: 'Crear y seguir' })
    expect(crear).toBeDisabled()

    const nombre = within(dialogo()).getByLabelText('Nombre de la familia nueva')
    await userEvent.type(nombre, 'sabores')
    await userEvent.click(crear)
    expect(await within(dialogo()).findByText(/Ya existe una familia/)).toBeInTheDocument()

    await userEvent.clear(nombre)
    await userEvent.type(nombre, 'Gaseosas')
    await userEvent.click(crear)

    const filaDelTitulo = within(dialogo()).getByRole('heading', { name: 'Nuevo artículo' }).parentElement!
    expect(await within(filaDelTitulo).findByText('Gaseosas (nueva)')).toBeInTheDocument()
    expect(within(filaDelTitulo).getByRole('button', { name: 'Cambiar familia' })).toBeInTheDocument()
    await esperarDefaults()
    await escribirNombre()
    await userEvent.click(guardar())

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(pedidosDeGuardado()[0].datos).toMatchObject({ nombre: 'Coca', nombreFamiliaNueva: 'Gaseosas' })
    expect(pedidosDeGuardado()[0].datos.idFamilia ?? null).toBeNull()
  })

  it('elegir una familia prellena y bloquea los campos compartidos con el eslabón "De la familia"; la marca queda libre', async () => {
    await abrirAlta()
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))
    await within(dialogo()).findByRole('tab', { name: /General/ })

    expect(within(dialogo()).getByText('Sabores')).toBeInTheDocument()
    expect(within(dialogo()).getAllByTitle('De la familia').length).toBeGreaterThanOrEqual(8)
    const unidad = within(dialogo()).getByLabelText('Unidad de venta')
    expect(unidad).toHaveValue('Peso')
    expect(unidad).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Unidades por bulto')).toHaveValue('12')
    expect(within(dialogo()).getByLabelText('Unidades por bulto')).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Área')).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Proveedor habitual')).toHaveValue('2')
    expect(within(dialogo()).getByLabelText('Controla lote / vencimiento')).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Marca')).toBeEnabled()
    expect(within(dialogo()).getByLabelText('Nombre')).toBeEnabled()
  })

  it('sin desglose el costo y los precios quedan bloqueados; con desglose la composición sigue editable y el IVA no', async () => {
    await abrirAlta()
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))
    await irA('Precios')

    for (const campo of ['Por', 'Sin IVA', 'Con IVA', 'Imp. Int.', 'Descuento (%)']) {
      expect(within(dialogo()).getByLabelText(campo)).toBeDisabled()
    }
    expect(within(dialogo()).getByLabelText('Final')).toHaveValue('$ 142,50')
    expect(within(dialogo()).getByLabelText('Precio Minorista')).toHaveValue('1.200,00')
    expect(within(dialogo()).getByLabelText('Precio Minorista')).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Precio Mayorista')).toBeDisabled()
  })

  it('con la marca de desglose las cinco entradas de la composición se editan y el IVA sigue de la familia', async () => {
    await abrirAlta({ detalle: detalleSabores(true) })
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))
    await irA('Precios')

    for (const campo of ['Por', 'Sin IVA', 'Con IVA', 'Imp. Int.', 'Descuento (%)']) {
      expect(within(dialogo()).getByLabelText(campo)).toBeEnabled()
    }
    expect(within(dialogo()).getByLabelText('IVA')).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Precio Minorista')).toBeDisabled()
  })

  it('un alta dentro de una familia manda su id y NUNCA los precios, aunque estén prellenados', async () => {
    await abrirAlta()
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))
    await escribirNombre('Vainilla')
    await userEvent.click(guardar())

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    const pedido = pedidosDeGuardado()[0]
    expect(pedido.datos).toMatchObject({ idFamilia: 7, nombre: 'Vainilla', unidadVenta: 'Peso' })
    expect(pedido).not.toHaveProperty('precios')
  })
})

describe('Editor de alta — guardado único', () => {
  it('un solo Guardar manda UN pedido con datos, disponibilidad, códigos de barra y de proveedor y precios', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre('Coca 2,25 L')
    await userEvent.click(within(dialogo()).getByLabelText('Disponible a la venta'))
    await userEvent.click(within(dialogo()).getByLabelText('Disponible para todas las empresas'))
    await userEvent.click(within(dialogo()).getByLabelText('Empresa Dos SA (Dos)'))

    await irA('Precios')
    await userEvent.type(within(dialogo()).getByLabelText('Con IVA'), '1000')
    await userEvent.type(within(dialogo()).getByLabelText('Precio Minorista'), '2500')

    await irA('Códigos')
    await userEvent.type(within(dialogo()).getAllByLabelText('Código de barra')[0], '7790895000997')
    await userEvent.selectOptions(within(dialogo()).getAllByLabelText('Proveedor')[0], '2')
    await userEvent.type(within(dialogo()).getAllByLabelText('Código del proveedor')[0], 'CC225')

    await userEvent.click(guardar())

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(apiPostMock.mock.calls.map(([ruta]) => ruta)).toEqual(['/articulos/guardado'])
    const pedido = pedidosDeGuardado()[0]
    expect(pedido.datos).toMatchObject({
      nombre: 'Coca 2,25 L',
      idArea: 1,
      idAlicuotaIva: 1,
      costoLista: 1000,
      costoListaIncluyeIva: true,
      disponibleParaTodas: false,
      idsEmpresas: [2],
    })
    expect(pedido.datos).not.toHaveProperty('codigoProveedor')
    expect(pedido.disponibleVenta).toBe(false)
    expect(pedido.disponibleOnline).toBe(true)
    expect(pedido.codigosBarra).toEqual(['7790895000997'])
    expect(pedido.codigosProveedor).toEqual([{ idProveedor: 2, codigo: 'CC225' }])
    expect(pedido.precios).toEqual([{ idListaPrecio: 1, precio: 2500 }])
    // y el editor se cierra: ya no hay diálogo
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo artículo' })).not.toBeInTheDocument())
  })

  it('tras un Guardar exitoso la pantalla vuelve a estar libre: "Nuevo artículo" habilitado y el editor cerrado', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await userEvent.click(guardar())

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo artículo' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nuevo artículo' })).toBeEnabled())
  })

  it('Guardar está deshabilitado sin cambios y sin los mínimos, y se habilita con el nombre', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    expect(guardar()).toBeDisabled()
    expect(within(dialogo()).getByRole('button', { name: 'Guardar y cargar otro' })).toBeDisabled()

    await userEvent.type(within(dialogo()).getByLabelText('Nombre'), '   ')
    expect(guardar()).toBeDisabled()

    await userEvent.type(within(dialogo()).getByLabelText('Nombre'), 'Coca')
    expect(guardar()).toBeEnabled()
    expect(within(dialogo()).getByRole('button', { name: 'Guardar y cargar otro' })).toBeEnabled()
  })

  it('un código de barra repetido bloquea Guardar y lo dice junto a la fila', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await irA('Códigos')
    await userEvent.type(within(dialogo()).getAllByLabelText('Código de barra')[0], '7790895000997')
    await userEvent.type(within(dialogo()).getAllByLabelText('Código de barra')[1], '7790895000997')

    expect(await within(dialogo()).findAllByText('Código repetido.')).toHaveLength(2)
    expect(guardar()).toBeDisabled()
  })

  it('un rechazo del servidor se muestra en el editor, que sigue abierto, y deja volver a guardar', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'codigo_barra_duplicado', 'El código 779 ya lo tiene otro artículo.'))
    await userEvent.click(guardar())

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent('El código 779 ya lo tiene otro artículo.')
    expect(guardar()).toBeEnabled()
    expect(pedidosDeGuardado()).toHaveLength(1)

    await userEvent.click(guardar())
    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(2))
  })

  it('dos clics sincrónicos en Guardar emiten un solo pedido', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    const boton = guardar()
    act(() => {
      boton.click()
      boton.click()
    })
    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
  })

  it('"Guardar y cargar otro" guarda, avisa y vuelve al paso de la familia con el alta en blanco', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Guardar y cargar otro' }))

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(await screen.findByText(/Artículo "Coca" creado con código interno A0055/)).toBeInTheDocument()
    expect(await within(dialogo()).findByRole('searchbox', { name: 'Buscar familia' })).toBeInTheDocument()
    expect(within(dialogo()).queryByRole('tablist')).not.toBeInTheDocument()

    await sinFamilia()
    expect(within(dialogo()).getByLabelText('Nombre')).toHaveValue('')
    expect(guardar()).toBeDisabled()
  })

  it('sube la imagen elegida justo después de guardar; si falla, el artículo ya existe y se avisa', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    const archivo = new File(['x'], 'coca.png', { type: 'image/png' })
    await userEvent.upload(within(dialogo()).getByLabelText('Imagen del artículo'), archivo)
    apiPutBinarioMock.mockRejectedValueOnce(new ErrorApi(415, 'imagen_no_admitida', 'no'))
    await userEvent.click(guardar())

    await waitFor(() => expect(apiPutBinarioMock).toHaveBeenCalledWith('/articulos/55/imagen', archivo))
    expect(await screen.findByText(/El artículo se creó, pero la imagen no/)).toBeInTheDocument()
    expect(pedidosDeGuardado()).toHaveLength(1)
  })

  it('una imagen que no es PNG, JPG ni WebP se rechaza antes de guardar', async () => {
    await abrirAlta()
    await sinFamilia()
    await userEvent.upload(within(dialogo()).getByLabelText('Imagen del artículo'), new File(['x'], 'a.gif', { type: 'image/gif' }), { applyAccept: false })
    expect(await within(dialogo()).findByText('La imagen tiene que ser PNG, JPG o WebP.')).toBeInTheDocument()
  })
})

describe('Editor de alta — cambios sin guardar', () => {
  it('el punto naranja marca solo la pestaña con cambios', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    expect(within(dialogo()).queryByRole('img', { name: 'con cambios' })).not.toBeInTheDocument()

    await escribirNombre()
    expect(within(dialogo()).getByRole('tab', { name: /General/ })).toContainElement(within(dialogo()).getByRole('img', { name: 'con cambios' }))
    expect(within(dialogo()).getAllByRole('img', { name: 'con cambios' })).toHaveLength(1)

    await irA('Precios')
    await userEvent.type(within(dialogo()).getByLabelText('Descuento (%)'), '5')
    expect(within(dialogo()).getByRole('tab', { name: /Precios/ })).toContainElement(within(dialogo()).getAllByRole('img', { name: 'con cambios' })[1])
    expect(within(dialogo()).getAllByRole('img', { name: 'con cambios' })).toHaveLength(2)
  })

  it('cerrar sin cambios no pregunta nada', async () => {
    await abrirAlta()
    await sinFamilia()
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo artículo' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('cerrar con cambios pide "Descartar cambios"; seguir editando conserva lo tipeado y descartar cierra', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()

    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Cerrar' }))
    const pregunta = await screen.findByRole('alertdialog', { name: 'Descartar cambios' })
    expect(within(pregunta).getByText('Hay cambios sin guardar en General.')).toBeInTheDocument()
    await userEvent.click(within(pregunta).getByRole('button', { name: 'Seguir editando' }))
    expect(within(dialogo()).getByLabelText('Nombre')).toHaveValue('Coca')

    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Cancelar' }))
    await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Descartar cambios' })).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo artículo' })).not.toBeInTheDocument())
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('avisa al recargar la pestaña solo mientras hay cambios', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    const sinCambios = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(sinCambios)
    expect(sinCambios.defaultPrevented).toBe(false)

    await escribirNombre()
    const conCambios = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(conCambios)
    expect(conCambios.defaultPrevented).toBe(true)
  })
})

describe('Editor de alta — General', () => {
  it('Identificación, Clasificación y Disponibilidad con sus controles y sin leyendas', async () => {
    await abrirAlta()
    await sinFamilia()
    const d = within(dialogo())

    expect(d.getByRole('group', { name: 'Identificación' })).toBeInTheDocument()
    expect(d.getByRole('group', { name: 'Clasificación' })).toBeInTheDocument()
    expect(d.getByRole('group', { name: 'Disponibilidad' })).toBeInTheDocument()
    expect(d.getByLabelText('Código interno')).toHaveAttribute('placeholder', 'Se autogenera')
    for (const etiqueta of ['Nombre', 'Unidad de venta', 'Unidades por bulto', 'Es producto', 'Descripción', 'Área', 'Categoría', 'Marca', 'Grupo', 'Proveedor habitual']) {
      expect(d.getByLabelText(etiqueta)).toBeInTheDocument()
    }
    // sin código del proveedor ni alícuota en esta pestaña
    expect(d.queryByLabelText('Código del proveedor')).not.toBeInTheDocument()
    expect(d.queryByLabelText('IVA')).not.toBeInTheDocument()
    for (const alta of ['Nueva categoría', 'Nueva marca', 'Nuevo grupo', 'Nuevo proveedor']) {
      const boton = d.getByRole('button', { name: alta })
      expect(boton.querySelector('svg')).not.toBeNull()
      expect(boton).toHaveTextContent(/^$/)
    }
    expect(d.queryByRole('button', { name: 'Nueva área' })).not.toBeInTheDocument()
    expect(dialogo().querySelectorAll('.form-text')).toHaveLength(0)
  })

  it('las empresas aparecen solo cuando no es para todas', async () => {
    await abrirAlta()
    await sinFamilia()
    const d = within(dialogo())
    await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith('/empresas'))
    expect(d.queryByLabelText('Empresa Uno SA')).not.toBeInTheDocument()
    await userEvent.click(d.getByLabelText('Disponible para todas las empresas'))
    expect(await d.findByLabelText('Empresa Uno SA')).toBeInTheDocument()
    expect(d.getByLabelText('Empresa Dos SA (Dos)')).toBeInTheDocument()
  })

  it('con unidad por importe: online apagado y deshabilitado, no acumula, aparece la tecla y online nunca viaja encendido', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    const d = within(dialogo())
    await userEvent.selectOptions(d.getByLabelText('Unidad de venta'), 'Importe')

    expect(d.getByLabelText('Disponible online')).not.toBeChecked()
    expect(d.getByLabelText('Disponible online')).toBeDisabled()
    expect(d.getByLabelText('Acumula en una sola línea al vender')).toBeDisabled()
    await userEvent.selectOptions(d.getByLabelText('Tecla de atajo del POS'), 'F6')

    await escribirNombre('Pan por monto')
    await userEvent.click(guardar())
    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(pedidosDeGuardado()[0]).toMatchObject({ disponibleOnline: false, datos: { unidadVenta: 'Importe', acumulaEnVenta: false, teclaAtajo: 'F6' } })
  })

  it('una tecla ya tomada se avisa junto al selector', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    const d = within(dialogo())
    await userEvent.selectOptions(d.getByLabelText('Unidad de venta'), 'Importe')
    await userEvent.selectOptions(d.getByLabelText('Tecla de atajo del POS'), 'F5')
    await escribirNombre('Pan por monto')
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'tecla_atajo_duplicada', 'tomada'))
    await userEvent.click(guardar())

    expect(await d.findByText('La tecla F5 ya la usa otro artículo. Elegí otra o dejá este sin atajo.')).toBeInTheDocument()
  })
})

describe('Editor de alta — Precios', () => {
  it('el costo sigue el orden Por, Sin IVA, IVA, Con IVA, Imp. Int., Descuento (%), Final con la alícuota por defecto', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await irA('Precios')
    const d = within(dialogo())

    const costo = d.getByRole('group', { name: 'Costo' })
    const etiquetas = Array.from(costo.querySelectorAll('label')).map((l) => l.textContent)
    expect(etiquetas).toEqual(['Por', 'Sin IVA', 'IVA', 'Con IVA', 'Imp. Int.', 'Descuento (%)', 'Final'])
    expect(d.getByLabelText('IVA')).toHaveValue('1')
    expect(d.getByLabelText('Final')).toHaveValue('—')
  })

  it('sin IVA y con IVA se derivan uno del otro y el costo final los aplica con el descuento', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await irA('Precios')
    const d = within(dialogo())

    await userEvent.type(d.getByLabelText('Sin IVA'), '1000')
    await waitFor(() => expect(d.getByLabelText('Con IVA')).toHaveValue('1.210,00'))
    await userEvent.type(d.getByLabelText('Descuento (%)'), '10')
    expect(d.getByLabelText('Final')).toHaveValue('$ 1.089,00')
  })

  it('la sugerencia sube SIEMPRE al múltiplo, muestra margen y redondeo y "Usar en Minorista" completa el precio', async () => {
    await abrirAlta({ margenDelGrupo: 50 })
    await sinFamilia()
    await esperarDefaults()
    const d = within(dialogo())
    await userEvent.selectOptions(d.getByLabelText('Grupo'), '1')
    await irA('Precios')
    expect(d.queryByText('Sugerido')).not.toBeInTheDocument()

    await userEvent.type(d.getByLabelText('Con IVA'), '1001')
    // 1001 × 1,5 = 1501,50: hacia arriba al múltiplo de 100 es 1600 (al más cercano sería 1500)
    expect(await d.findByText('$ 1.600,00')).toBeInTheDocument()
    expect(d.getByText('$ 1.501,50')).toBeInTheDocument()
    expect(d.getByText('50 % del grupo')).toBeInTheDocument()
    expect(d.getByText('Hacia arriba, a $ 100')).toBeInTheDocument()

    await userEvent.click(d.getByRole('button', { name: 'Usar en Minorista' }))
    expect(d.getByLabelText('Precio Minorista')).toHaveValue('1.600,00')
    // la lista derivada se calcula sola desde la default y no se edita
    expect(d.getByText('Minorista +5 %')).toBeInTheDocument()
    expect(d.getByText('$ 1.680,00')).toBeInTheDocument()
    expect(d.queryByLabelText('Precio Online')).not.toBeInTheDocument()
  })

  it('la lista por defecto lleva su insignia', async () => {
    await abrirAlta()
    await sinFamilia()
    await irA('Precios')
    const fila = (await within(dialogo()).findByText('Minorista')).closest('tr')!
    expect(within(fila).getByText('Default')).toBeInTheDocument()
    expect(dialogo().querySelectorAll('.form-text')).toHaveLength(0)
  })
})

describe('Editor de alta — Códigos', () => {
  it('siempre queda una fila vacía al final para el próximo código y × quita el código', async () => {
    await abrirAlta()
    await sinFamilia()
    await irA('Códigos')
    const d = within(dialogo())

    expect(d.getAllByLabelText('Código de barra')).toHaveLength(1)
    await userEvent.type(d.getAllByLabelText('Código de barra')[0], '7790895000997')
    expect(d.getAllByLabelText('Código de barra')).toHaveLength(2)
    expect(d.getAllByLabelText('Código de barra')[1]).toHaveValue('')
    expect(d.queryByRole('columnheader', { name: 'Principal' })).not.toBeInTheDocument()

    await userEvent.click(d.getByRole('button', { name: 'Quitar código' }))
    expect(d.getAllByLabelText('Código de barra')).toHaveLength(1)
    expect(d.getAllByLabelText('Código de barra')[0]).toHaveValue('')
  })

  it('un código que no parece un GTIN solo advierte y no bloquea', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await irA('Códigos')
    const d = within(dialogo())
    await userEvent.type(d.getAllByLabelText('Código de barra')[0], 'ABC-1')

    expect(await d.findByText(/no son dígitos/)).toBeInTheDocument()
    expect(guardar()).toBeEnabled()
  })

  it('un código de proveedor sin proveedor se marca y bloquea Guardar', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await irA('Códigos')
    const d = within(dialogo())
    await userEvent.type(d.getAllByLabelText('Código del proveedor')[0], 'CC225')

    expect(await d.findByText('Elegí el proveedor.')).toBeInTheDocument()
    expect(guardar()).toBeDisabled()
    await userEvent.selectOptions(d.getAllByLabelText('Proveedor')[0], '1')
    expect(guardar()).toBeEnabled()
  })
})

describe('Editor de alta — alta rápida', () => {
  it('el "+" de Marca abre el alta rápida y deja la marca nueva elegida', async () => {
    await abrirAlta()
    await sinFamilia()
    mockearAltaRapidaDeMarca()
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Nueva marca' }))
    const modal = await screen.findByRole('dialog', { name: /Nueva marca/ })
    await userEvent.type(within(modal).getByLabelText('Nombre'), 'Nueva')
    await userEvent.click(within(modal).getByRole('button', { name: /Crear|Aceptar|Guardar/ }))

    await waitFor(() => expect(within(dialogo()).getByLabelText('Marca')).toHaveValue('9'))
  })
})

function mockearAltaRapidaDeMarca() {
  const anterior = apiPostMock.getMockImplementation()
  apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
    if (ruta === '/catalogos/marcas') return Promise.resolve({ id: 9, nombre: 'Nueva', activo: true, idEmpresa: null })
    return anterior!(ruta, cuerpo)
  })
}

describe('Editor de alta — costo', () => {
  const dosAlicuotas = [
    { id: 1, nombre: 'IVA 21%', porcentaje: 21, codigoAfip: 5, activo: true },
    { id: 2, nombre: 'IVA 10,5%', porcentaje: 10.5, codigoAfip: 4, activo: true },
  ]

  async function abrirEnPrecios() {
    await abrirAlta({ alicuotas: dosAlicuotas })
    await sinFamilia()
    await esperarDefaults()
    await irA('Precios')
    await waitFor(() => expect(within(dialogo()).getByLabelText('IVA')).toHaveValue('1'))
  }

  async function guardarConNombre() {
    await irA('General')
    await escribirNombre('Nuevo')
    await userEvent.click(guardar())
    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    return pedidosDeGuardado()[0].datos
  }

  it('lo tipeado sin IVA deriva el costo con IVA y viaja como costo de lista sin IVA', async () => {
    await abrirEnPrecios()
    await userEvent.type(within(dialogo()).getByLabelText('Sin IVA'), '100')

    expect(within(dialogo()).getByLabelText('Con IVA')).toHaveValue('121,00')
    expect(within(dialogo()).getByLabelText('Final')).toHaveValue('$ 121,00')

    const datos = await guardarConNombre()
    expect(datos).toMatchObject({ costoLista: 100, costoListaPor: 'Unidad', costoListaIncluyeIva: false })
    expect(datos).not.toHaveProperty('costoNominal')
  })

  it('lo tipeado con IVA deriva el costo sin IVA y viaja como costo de lista con IVA', async () => {
    await abrirEnPrecios()
    await userEvent.type(within(dialogo()).getByLabelText('Con IVA'), '121')

    expect(within(dialogo()).getByLabelText('Sin IVA')).toHaveValue('100,00')
    expect(await guardarConNombre()).toMatchObject({ costoLista: 121, costoListaIncluyeIva: true })
  })

  it('pasar por el campo derivado sin tipear no lo vuelve la fuente del costo de lista', async () => {
    await abrirEnPrecios()
    await userEvent.type(within(dialogo()).getByLabelText('Sin IVA'), '100')
    await userEvent.click(within(dialogo()).getByLabelText('Con IVA'))
    await userEvent.tab()

    expect(await guardarConNombre()).toMatchObject({ costoLista: 100, costoListaIncluyeIva: false })
  })

  it('el descuento arranca en 0 y vaciarlo manda 0, nunca null', async () => {
    await abrirEnPrecios()
    expect(within(dialogo()).getByLabelText('Descuento (%)')).toHaveValue('0')
    await userEvent.clear(within(dialogo()).getByLabelText('Descuento (%)'))

    expect(await guardarConNombre()).toMatchObject({ descuentoProveedor: 0 })
  })

  it('cambiar la alícuota recalcula el campo derivado y deja intacto el que se tipeó', async () => {
    await abrirEnPrecios()
    await userEvent.type(within(dialogo()).getByLabelText('Sin IVA'), '100')
    await userEvent.selectOptions(within(dialogo()).getByLabelText('IVA'), '2')

    expect(within(dialogo()).getByLabelText('Sin IVA')).toHaveValue('100,00')
    expect(within(dialogo()).getByLabelText('Con IVA')).toHaveValue('110,50')
    expect(within(dialogo()).getByLabelText('Final')).toHaveValue('$ 110,50')
  })

  it('el costo final es de solo lectura y aplica el descuento', async () => {
    await abrirEnPrecios()
    await userEvent.type(within(dialogo()).getByLabelText('Con IVA'), '100')
    await userEvent.clear(within(dialogo()).getByLabelText('Descuento (%)'))
    await userEvent.type(within(dialogo()).getByLabelText('Descuento (%)'), '10')

    expect(within(dialogo()).getByLabelText('Final')).toHaveAttribute('readonly')
    expect(within(dialogo()).getByLabelText('Final')).toHaveValue('$ 90,00')
  })

  it('en un alta en blanco las unidades por bulto están vacías y "Por: Bulto" bloquea Guardar', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    expect(within(dialogo()).getByLabelText('Unidades por bulto')).toHaveValue('')
    expect(guardar()).toBeEnabled()

    await irA('Precios')
    await userEvent.selectOptions(within(dialogo()).getByLabelText('Por'), 'Bulto')

    expect(guardar()).toBeDisabled()
  })

  it('un costo por bulto sin unidades por bulto bloquea Guardar con un aviso junto al costo', async () => {
    await abrirEnPrecios()
    await userEvent.type(within(dialogo()).getByLabelText('Con IVA'), '300')
    await irA('General')
    await escribirNombre('Nuevo')
    await irA('Precios')
    expect(guardar()).toBeEnabled()

    await userEvent.selectOptions(within(dialogo()).getByLabelText('Por'), 'Bulto')

    expect(within(dialogo()).getByRole('alert')).toHaveTextContent('Un costo por bulto necesita las unidades por bulto')
    expect(guardar()).toBeDisabled()
    expect(within(dialogo()).getByLabelText('Final')).toHaveValue('—')

    await irA('General')
    await userEvent.type(within(dialogo()).getByLabelText('Unidades por bulto'), '12')
    await irA('Precios')
    expect(within(dialogo()).queryByText(/Un costo por bulto necesita/)).not.toBeInTheDocument()
    expect(within(dialogo()).getByLabelText('Final')).toHaveValue('$ 25,00')
    await userEvent.click(guardar())

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(pedidosDeGuardado()[0].datos).toMatchObject({ costoListaPor: 'Bulto', unidadesPorBulto: 12, costoLista: 300 })
  })

  it('la base por unidad no exige unidades por bulto', async () => {
    await abrirEnPrecios()
    expect(within(dialogo()).getByLabelText('Por')).toHaveValue('Unidad')
    expect(within(dialogo()).queryByText(/Un costo por bulto necesita/)).not.toBeInTheDocument()
  })
})

describe('Editor de alta — lo que el servidor rechaza de la familia', () => {
  async function abrirEnLaFamilia(entorno: Entorno = {}) {
    await abrirAlta(entorno)
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))
    await within(dialogo()).findByRole('tab', { name: /General/ })
    await escribirNombre('Frutilla')
  }

  function lecturasDe(ruta: string) {
    return apiGetMock.mock.calls.filter(([r]) => r === ruta).length
  }

  it('409 familia_valores_distintos: relee la familia, deja sus valores nuevos y dice qué campos diferían', async () => {
    let lecturas = 0
    await abrirEnLaFamilia({
      detalleImpl: () => Promise.resolve(++lecturas === 1 ? detalleSabores() : { ...detalleSabores(), valores: { ...referencia, unidadesPorBulto: 24 } }),
    })
    apiPostMock.mockRejectedValueOnce(
      new ErrorApi(409, 'familia_valores_distintos', 'Los campos compartidos tienen que ser idénticos: difieren unidades_por_bulto.'),
    )
    await userEvent.click(guardar())

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent(/no coinciden con los de la familia en: Unidades por bulto/)
    await waitFor(() => expect(within(dialogo()).getByLabelText('Unidades por bulto')).toHaveValue('24'))

    await userEvent.click(guardar())
    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(2))
    expect(pedidosDeGuardado()[1].datos).toMatchObject({ idFamilia: 7, unidadesPorBulto: 24 })
  })

  it.each([
    ['409', 'familia_inactiva', 'La familia "Sabores" está inactiva: no se le pueden agregar artículos.'],
    ['409', 'familia_sin_articulos', 'La familia "Sabores" no tiene artículos vivos: no hay valores de referencia ni precios que copiar.'],
    ['404', 'no_encontrado', 'No existe la familia 7.'],
  ])('%s %s: dice el motivo, saca la familia de la selección, desbloquea los campos y relee las que se ofrecen', async (estado, codigo, mensaje) => {
    await abrirEnLaFamilia()
    const antes = lecturasDe('/familias')
    apiPostMock.mockRejectedValueOnce(new ErrorApi(Number(estado), codigo, mensaje))
    await userEvent.click(guardar())

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent(`${mensaje} Elegí otra familia o creá el artículo sin familia.`)
    expect(within(dialogo()).queryByText('Sabores')).not.toBeInTheDocument()
    expect(within(dialogo()).getByLabelText('Unidad de venta')).toBeEnabled()
    await waitFor(() => expect(lecturasDe('/familias')).toBeGreaterThan(antes))
    expect(guardar()).toBeEnabled()
  })

  it('cualquier otro rechazo se muestra tal cual y la familia sigue elegida', async () => {
    await abrirEnLaFamilia()
    apiPostMock.mockRejectedValueOnce(new ErrorApi(500, 'error_interno', 'Se cayó el servidor.'))
    await userEvent.click(guardar())

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent('Se cayó el servidor.')
    expect(within(dialogo()).getByText('Sabores')).toBeInTheDocument()
    expect(within(dialogo()).getByLabelText('Unidad de venta')).toBeDisabled()
  })

  it('409 costo_nominal_distinto_de_familia dice los dos importes y conserva lo tipeado y la familia', async () => {
    await abrirEnLaFamilia({ detalle: detalleSabores(true) })
    apiPostMock.mockRejectedValueOnce(
      new ErrorApi(409, 'costo_nominal_distinto_de_familia', 'No coincide.', { costoNominalDeLaFamilia: 142.5, costoNominalDelPedido: 100 }),
    )
    await userEvent.click(guardar())

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent(
      'La composición del costo da un costo nominal de $ 100,00 y el de la familia es $ 142,50: tienen que coincidir.',
    )
    expect(within(dialogo()).getByLabelText('Nombre')).toHaveValue('Frutilla')
    expect(within(dialogo()).getByText('Sabores')).toBeInTheDocument()
  })

  it('409 familia_nombre_duplicado de una familia nueva: el artículo no se crea y se puede corregir el nombre', async () => {
    await abrirAlta()
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Nueva familia' }))
    await userEvent.type(within(dialogo()).getByLabelText('Nombre de la familia nueva'), 'Gaseosas')
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Crear y seguir' }))
    await within(dialogo()).findByText('Gaseosas (nueva)')
    await esperarDefaults()
    await escribirNombre()
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'familia_nombre_duplicado', 'Duplicada.'))
    await userEvent.click(guardar())

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent(/Ya existe una familia con ese nombre.*El artículo no se creó\./)
    expect(within(dialogo()).getByLabelText('Nombre')).toHaveValue('Coca')
  })
})

describe('Editor de alta — familia: elección, cambio y salida', () => {
  async function elegirSabores() {
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))
    await within(dialogo()).findByRole('tab', { name: /General/ })
  }

  it('con la marca de desglose, la composición tipeada viaja junto al id de la familia', async () => {
    await abrirAlta({ detalle: detalleSabores(true) })
    await elegirSabores()
    await escribirNombre('Frutilla')
    await irA('Precios')
    await userEvent.clear(within(dialogo()).getByLabelText('Sin IVA'))
    await userEvent.type(within(dialogo()).getByLabelText('Sin IVA'), '100')
    await userEvent.click(guardar())

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(pedidosDeGuardado()[0].datos).toMatchObject({ idFamilia: 7, costoLista: 100, costoListaIncluyeIva: false })
    expect(pedidosDeGuardado()[0]).not.toHaveProperty('precios')
  })

  it('si la familia no se puede leer muestra el motivo, sigue en el paso y "Sin familia" deja seguir', async () => {
    await abrirAlta({ detalleImpl: () => Promise.reject(new ErrorApi(500, 'error_interno', 'Se cayó la familia.')) })
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent('Se cayó la familia.')
    expect(within(dialogo()).queryByRole('tablist')).not.toBeInTheDocument()
    await sinFamilia()
    expect(within(dialogo()).getByLabelText('Nombre')).toBeEnabled()
  })

  it('una familia sin ningún miembro vivo no se puede usar: lo dice y se queda en el paso', async () => {
    await abrirAlta({ detalle: { ...detalleSabores(), valores: null, articulos: [], precios: [] } })
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))

    expect(await within(dialogo()).findByRole('alert')).toHaveTextContent(/no tiene artículos vivos/)
    expect(within(dialogo()).queryByRole('tablist')).not.toBeInTheDocument()
  })

  it('"Cambiar familia" a "Sin familia" desbloquea los campos, conserva lo prellenado, lo propio y no manda precios de la familia', async () => {
    await abrirAlta()
    await elegirSabores()
    await escribirNombre('Frutilla')
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Cambiar familia' }))
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Sin familia' }))
    await within(dialogo()).findByRole('tab', { name: /General/ })

    expect(within(dialogo()).queryByTitle('De la familia')).not.toBeInTheDocument()
    expect(within(dialogo()).getByLabelText('Unidad de venta')).toBeEnabled()
    expect(within(dialogo()).getByLabelText('Unidad de venta')).toHaveValue('Peso')
    expect(within(dialogo()).getByLabelText('Nombre')).toHaveValue('Frutilla')

    await userEvent.click(guardar())
    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    const pedido = pedidosDeGuardado()[0]
    expect(pedido.datos.idFamilia ?? null).toBeNull()
    expect(pedido.datos).toMatchObject({ unidadVenta: 'Peso', unidadesPorBulto: 12 })
    expect(pedido).not.toHaveProperty('precios')
  })

  it('elegir una familia existente después de anotar una nueva descarta el nombre', async () => {
    await abrirAlta()
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Nueva familia' }))
    await userEvent.type(within(dialogo()).getByLabelText('Nombre de la familia nueva'), 'Gaseosas')
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Crear y seguir' }))
    await within(dialogo()).findByText('Gaseosas (nueva)')
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Cambiar familia' }))
    await elegirSabores()
    await escribirNombre('Frutilla')
    await userEvent.click(guardar())

    await waitFor(() => expect(pedidosDeGuardado()).toHaveLength(1))
    expect(pedidosDeGuardado()[0].datos).toMatchObject({ idFamilia: 7 })
    expect(pedidosDeGuardado()[0].datos).not.toHaveProperty('nombreFamiliaNueva')
  })

  it('volver al paso de la familia no ensucia ni pierde lo propio ya tipeado', async () => {
    await abrirAlta()
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre('Frutilla')
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Cambiar familia' }))
    await elegirSabores()

    expect(within(dialogo()).getByLabelText('Nombre')).toHaveValue('Frutilla')
    expect(guardar()).toBeEnabled()
  })

  it('tras guardar dentro de una familia las que se ofrecen se vuelven a leer', async () => {
    await abrirAlta()
    await elegirSabores()
    await escribirNombre('Frutilla')
    const antes = apiGetMock.mock.calls.filter(([r]) => r === '/familias').length
    apiPostMock.mockResolvedValueOnce(articuloCreado({ idFamilia: 7 }))
    await userEvent.click(within(dialogo()).getByRole('button', { name: 'Guardar y cargar otro' }))

    await waitFor(() => expect(apiGetMock.mock.calls.filter(([r]) => r === '/familias').length).toBeGreaterThan(antes))
  })

  it('una lectura de la familia que llega después de cerrar el editor no se aplica', async () => {
    let entregar!: (f: FamiliaDetalle) => void
    await abrirAlta({ detalleImpl: () => new Promise((resolver) => (entregar = resolver)) })
    await userEvent.type(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' }), 'sabo')
    await userEvent.click(await within(dialogo()).findByRole('button', { name: /Sabores/ }))

    // mientras se lee la familia el editor está ocupado: no se cierra ni se elige otra cosa
    expect(within(dialogo()).getByRole('button', { name: 'Sin familia' })).toBeDisabled()
    expect(within(dialogo()).getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    await act(async () => entregar(detalleSabores()))
    expect(await within(dialogo()).findByRole('tab', { name: /General/ })).toBeInTheDocument()
  })
})

describe('Editor de alta — la URL', () => {
  function Ubicacion() {
    const { pathname } = useLocation()
    return <p>Ubicación: {pathname}</p>
  }

  function Arnes() {
    const navigate = useNavigate()
    return (
      <>
        <button type="button" onClick={() => navigate(-1)}>
          Atrás
        </button>
        <Ubicacion />
        <Articulos />
      </>
    )
  }

  function renderConHistorial() {
    return render(
      <MemoryRouter initialEntries={['/articulos', '/articulos/create']} initialIndex={1}>
        <Routes>
          <Route path="/articulos/*" element={<Arnes />} />
        </Routes>
        <Toaster />
      </MemoryRouter>,
    )
  }

  it('guardar cierra el editor reemplazando la entrada: Atrás no resucita /articulos/create ni pregunta nada', async () => {
    mockearApi()
    renderConHistorial()
    await screen.findByRole('dialog', { name: 'Nuevo artículo' })
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await userEvent.click(guardar())

    expect(await screen.findByText('Ubicación: /articulos')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Nuevo artículo' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Atrás' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('Ubicación: /articulos')).toBeInTheDocument()
  })

  it('Atrás con el alta guardándose no abre ninguna pregunta: deshace la salida y la respuesta cierra en /articulos', async () => {
    mockearApi()
    let resolver: () => void = () => {}
    apiPostMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolver = () => resolve(articuloCreado())
        }),
    )
    renderConHistorial()
    await screen.findByRole('dialog', { name: 'Nuevo artículo' })
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    await userEvent.click(guardar())
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    await userEvent.click(screen.getByRole('button', { name: 'Atrás' }))
    await act(async () => {})
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByText('Ubicación: /articulos/create')).toBeInTheDocument()

    await act(async () => resolver())
    expect(await screen.findByText('Ubicación: /articulos')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Editor de alta — filtro de familia de la grilla', () => {
  it('guardar relee las familias: la que recibe su primer artículo empieza a ofrecerse en el filtro', async () => {
    let cantidad = 0
    await abrirAlta({ familiasImpl: () => Promise.resolve([{ id: 12, nombre: 'Recien usada', activo: true, cantidadArticulos: cantidad }]) })
    await sinFamilia()
    await esperarDefaults()
    await escribirNombre()
    const ofrecida = () => screen.queryByRole('option', { name: 'Recien usada', hidden: true })
    expect(ofrecida()).not.toBeInTheDocument()
    cantidad = 1

    await userEvent.click(guardar())

    await waitFor(() => expect(ofrecida()).toBeInTheDocument())
  })
})

describe('Editor de alta — foco y tamaño', () => {
  // Cubre el comportamiento de desarrollo: StrictMode repite los efectos (en producción no) y la limpieza del modal se
  // lleva el foco afuera.
  it('el paso de la familia abre con el foco en "Buscar familia", en el modal de tamaño fijo del editor', async () => {
    mockearApi()
    renderAlta({ estricto: true })
    await screen.findByRole('dialog', { name: 'Nuevo artículo' })

    expect(within(dialogo()).getByRole('searchbox', { name: 'Buscar familia' })).toHaveFocus()
    expect(dialogo()).toHaveClass('ws-ed-modal')
  })
})
