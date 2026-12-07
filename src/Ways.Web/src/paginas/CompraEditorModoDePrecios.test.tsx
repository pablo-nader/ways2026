import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CompraEditor } from './CompraEditor'
import { cargarFila, celdaDeItems, filaDeItems } from './compras/ayudasDePruebaDeGrilla'
import { ROL } from '../api/tipos'
import type {
  AlicuotaIvaListado,
  ArticuloListado,
  PuntoVentaListado,
  TipoComprobanteListado,
  UsuarioAutenticado,
} from '../api/tipos'

// Cambiar "Precios con IVA incluido" o "Discrimina IVA" reinterpreta el importe de las líneas: una
// línea que sigue con el costo precargado del artículo lo vuelve a precargar en el modo nuevo; una
// línea con importe tipeado lo convierte conservando el costo neto. Totales y desglose siguen vivos.

const apiGetMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: vi.fn(),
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

const usuarioAdmin: UsuarioAutenticado = {
  id: 1,
  usuario: 'admin',
  mail: 'admin@ways.test',
  rolId: ROL.Admin,
  rol: 'Admin',
  ultimaConexion: null,
  idTenant: 1,
}

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioAdmin, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

const proveedor = {
  id: 1,
  etiqueta: 'Proveedor Uno SA',
  razonSocial: 'Proveedor Uno SA',
  nombreFantasia: null,
  cuit: null,
  idCondicionFiscal: 1,
  activo: true,
  idEmpresa: null,
  percibeIibb: false,
  percibeIva: false,
  preciosIncluyenIva: false,
  tieneDatosFiscales: true,
  alicuotaPercepcionIvaPorDefecto: null,
  alicuotaPercepcionIibbPorDefecto: null,
}

const tipoFactura: TipoComprobanteListado = {
  id: 5,
  clase: 'Compra',
  codigo: 'C-FA',
  nombre: 'Factura A',
  letra: 'A',
  signo: 1,
  discriminaIva: true,
  esFiscal: false,
  afectaStock: true,
  codigoAfip: null,
  activo: true,
  registraLibroIva: true,
}

const tipoRemito: TipoComprobanteListado = {
  ...tipoFactura,
  id: 7,
  codigo: 'C-RM',
  nombre: 'Remito',
  letra: 'X',
  discriminaIva: false,
  registraLibroIva: false,
}

const alicuota21: AlicuotaIvaListado = { id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true }

const puntoVenta: PuntoVentaListado = {
  id: 2,
  idTenant: 1,
  idEmpresa: 1,
  nombre: 'Casa Central',
  domicilio: null,
  horario: null,
  whatsapp: null,
  instagram: null,
  facebook: null,
  web: null,
  nombreTenant: 'Tenant Demo',
  razonSocialEmpresa: 'Empresa Demo',
  modo: 'Web',
}

// Costo de lista de $ 121 con IVA incluido y alícuota del 21 %: neto $ 100.
const articulo = {
  disponibleOnline: true,
  disponibleVenta: true,
  tieneImagen: false,
  id: 20,
  codigoInterno: 'ART-20',
  nombre: 'Leche en polvo 800g',
  descripcion: null,
  idArea: 1,
  idCategoria: null,
  idMarca: null,
  idGrupo: null,
  idProveedorHabitual: null,
  idAlicuotaIva: 3,
  unidadVenta: 'Unidad',
  unidadesPorBulto: null,
  esProducto: true,
  costoLista: 121,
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
} as unknown as ArticuloListado

function mockearReferencia() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [proveedor], total: 1, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFactura, tipoRemito])
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([alicuota21])
    if (ruta === '/puntos-venta') return Promise.resolve([puntoVenta])
    if (ruta === '/catalogos/listas-precio') return Promise.resolve([])
    if (ruta === '/empresas') return Promise.resolve([])
    if (ruta.startsWith('/articulos?busqueda=')) return Promise.resolve({ items: [articulo], total: 1, pagina: 1, tamanio: 25 })
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

async function montar(usuario: ReturnType<typeof userEvent.setup>, tipo: number) {
  mockearReferencia()
  render(
    <MemoryRouter initialEntries={['/compras/nueva']}>
      <Routes>
        <Route path="/compras/:id" element={<CompraEditor />} />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByRole('option', { name: 'Proveedor Uno SA' })
  await screen.findByRole('option', { name: /Factura A/ })
  await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
  await usuario.selectOptions(screen.getByLabelText('Tipo'), String(tipo))
  await usuario.selectOptions(screen.getByLabelText('Punto de venta'), '2')
  await waitFor(() => expect(celdaDeItems(0, 'Cantidad')).toBeEnabled())
}

async function cargarArticulo(usuario: ReturnType<typeof userEvent.setup>) {
  await usuario.type(celdaDeItems(0, 'Detalle'), 'leche')
  await usuario.click(await screen.findByRole('option', { name: 'ART-20 — Leche en polvo 800g' }))
  await usuario.type(celdaDeItems(0, 'Cantidad'), '1')
}

const dato = (etiqueta: string) => screen.getByText(etiqueta, { selector: 'span' }).nextElementSibling

beforeEach(() => {
  apiGetMock.mockReset()
})

describe('CompraEditor — cambiar el modo de precios con líneas cargadas', () => {
  it('una línea con el costo precargado del artículo se vuelve a precargar en el modo nuevo, en las dos direcciones', async () => {
    const usuario = userEvent.setup()
    await montar(usuario, 5)
    await cargarArticulo(usuario)
    expect(celdaDeItems(0, 'Importe')).toHaveValue('100,0000')

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))
    expect(celdaDeItems(0, 'Importe')).toHaveValue('121,0000')

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))
    expect(celdaDeItems(0, 'Importe')).toHaveValue('100,0000')
  })

  it('una línea con importe tipeado se convierte conservando el costo neto, en las dos direcciones', async () => {
    const usuario = userEvent.setup()
    await montar(usuario, 5)
    await cargarFila(usuario, 0, { detalle: 'Flete', cantidad: '1', importe: '100', iva: '3' })

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))
    expect(celdaDeItems(0, 'Importe')).toHaveValue('121,0000')

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))
    expect(celdaDeItems(0, 'Importe')).toHaveValue('100,0000')
  })

  it('los totales, el desglose del IVA y la columna Total siguen el cambio en vivo', async () => {
    const usuario = userEvent.setup()
    await montar(usuario, 5)
    await cargarFila(usuario, 0, { detalle: 'Flete', cantidad: '1', importe: '100', iva: '3' })
    expect(dato('Total')).toHaveTextContent('$ 121,00')
    expect(dato('IVA')).toHaveTextContent('$ 21,00')

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))

    expect(dato('Total')).toHaveTextContent('$ 121,00')
    expect(dato('IVA')).toHaveTextContent('$ 21,00')
    expect(within(filaDeItems(0)).getByText('$ 121,00')).toBeInTheDocument()
  })

  it('un importe tipeado a mano que se edita después de precargar ya no se vuelve a precargar', async () => {
    const usuario = userEvent.setup()
    await montar(usuario, 5)
    await cargarArticulo(usuario)
    await usuario.clear(celdaDeItems(0, 'Importe'))
    await usuario.type(celdaDeItems(0, 'Importe'), '200')

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))

    expect(celdaDeItems(0, 'Importe')).toHaveValue('242,0000')
  })

  it('"Discrimina IVA" en un remito reinterpreta el importe igual: precargado vuelve a precargarse y tipeado se convierte', async () => {
    const usuario = userEvent.setup()
    await montar(usuario, 7)
    await cargarArticulo(usuario)
    await cargarFila(usuario, 1, { detalle: 'Flete', cantidad: '1', importe: '121', iva: '3' })
    expect(celdaDeItems(0, 'Importe')).toHaveValue('121,0000')

    await usuario.click(screen.getByLabelText('Discrimina IVA'))
    expect(celdaDeItems(0, 'Importe')).toHaveValue('100,0000')
    expect(celdaDeItems(1, 'Importe')).toHaveValue('100,0000')

    await usuario.click(screen.getByLabelText('Discrimina IVA'))
    expect(celdaDeItems(0, 'Importe')).toHaveValue('121,0000')
    expect(celdaDeItems(1, 'Importe')).toHaveValue('121,0000')
  })
})
