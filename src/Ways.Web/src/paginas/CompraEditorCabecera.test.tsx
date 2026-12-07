import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CompraEditor } from './CompraEditor'
import { cargarFila, celdaDeItems } from './compras/ayudasDePruebaDeGrilla'
import { ErrorApi } from '../api/cliente'
import { fechaDeHoyParaPago } from '../api/compras'
import { ROL } from '../api/tipos'
import { PuntoVentaContext } from '../puntoVenta/PuntoVentaContext'
import type {
  AlicuotaIvaListado,
  CompraDetalle,
  ItemDeCompra,
  PuntoVentaListado,
  TipoComprobanteListado,
  UsuarioAutenticado,
} from '../api/tipos'

// Encabezado del editor de compras: punto de venta de la sesión, fecha de hoy, selector de proveedores con lo que
// percibe, total mayor a 0, datos fiscales del proveedor y cabecera de una compra confirmada.

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown?])),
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

vi.mock('../componentes/ModalDePagoDeCompra', () => ({
  ModalDePagoDeCompra: (props: { saldoPendiente: number; onCerrar: () => void; onPagado: (r: unknown) => void }) => (
    <div role="dialog" aria-label="Pagar compra">
      <span>{`Saldo a pagar ${props.saldoPendiente}`}</span>
      <button type="button" onClick={() => props.onPagado({ pago: null, pagado: 1000, saldoPendiente: 210, aplicaciones: [], disponibleDelPago: null })}>
        Pago simulado
      </button>
      <button type="button" onClick={props.onCerrar}>
        Cerrar pago simulado
      </button>
    </div>
  ),
}))

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioAdmin, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

type Opcion = {
  id: number
  etiqueta: string
  razonSocial: string
  nombreFantasia: string | null
  activo: boolean
  percibeIva: boolean
  percibeIibb: boolean
  preciosIncluyenIva: boolean
  tieneDatosFiscales: boolean
  alicuotaPercepcionIvaPorDefecto: number | null
  alicuotaPercepcionIibbPorDefecto: number | null
}

function opcion(sobrescribir: Partial<Opcion> = {}): Opcion {
  return {
    id: 1,
    etiqueta: 'Proveedor Uno',
    razonSocial: 'Proveedor Uno SA',
    nombreFantasia: 'Proveedor Uno',
    activo: true,
    percibeIva: false,
    percibeIibb: false,
    preciosIncluyenIva: false,
    tieneDatosFiscales: true,
    alicuotaPercepcionIvaPorDefecto: null,
    alicuotaPercepcionIibbPorDefecto: null,
    ...sobrescribir,
  }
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

function puntoVenta(id: number, nombre: string, idEmpresa = 1): PuntoVentaListado {
  return {
    id,
    idTenant: 1,
    idEmpresa,
    nombre,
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
}

const item: ItemDeCompra = {
  orden: 1,
  idArticulo: 10,
  descripcion: 'Fideos 500g',
  cantidad: 10,
  bultos: null,
  unidadesPorBulto: null,
  costoUnitario: 100,
  descuento: 0,
  idAlicuotaIva: 3,
  porcentajeIva: 21,
  total: 1000,
  impuestoInterno: 0,
  actualizaCosto: true,
  precioSugerido: null,
  codigoLote: null,
  fechaVencimiento: null,
  idLote: null,
  codigoProveedor: null,
}

function compraDetalle(sobrescribir: Partial<CompraDetalle> = {}): CompraDetalle {
  return {
    id: 1,
    idProveedor: 1,
    idTipoComprobante: 5,
    idPuntoVenta: 2,
    numeroExterno: '0003-00012345',
    fechaComprobante: '2026-08-01',
    fechaRecepcion: null,
    subtotal: 1000,
    descuentoTotal: 0,
    ivaTotal: 210,
    impuestosInternos: 0,
    total: 1210,
    observaciones: null,
    estado: 'Borrador',
    origen: 'Manual',
    items: [item],
    idOrdenCompra: null,
    discriminaIva: true,
    alicuotas: [{ idAlicuotaIva: 3, porcentaje: 21, neto: 1000, iva: 210 }],
    preciosIncluyenIva: false,
    percepciones: [],
    pagado: 0,
    saldoPendiente: 0,
    ...sobrescribir,
  }
}

let proveedores: Opcion[] = []
let puntosVenta: PuntoVentaListado[] = []
let rutasPropias: (ruta: string) => Promise<unknown> | undefined = () => undefined

function mockearReferencia() {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = rutasPropias(ruta)
    if (propia) return propia
    if (ruta.startsWith('/proveedores/opciones-de-compra')) {
      return Promise.resolve({ items: proveedores, alicuotaPercepcionIvaDeLaEmpresa: null, alicuotaPercepcionIibbDeLaEmpresa: null })
    }
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFactura, tipoRemito])
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([alicuota21])
    if (ruta === '/puntos-venta') return Promise.resolve(puntosVenta)
    if (ruta === '/catalogos/listas-precio') return Promise.resolve([])
    if (ruta === '/empresas') return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function renderEditor(ruta: string, idPuntoVentaDeSesion: number | null = null) {
  const vista = (
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/compras/:id" element={<CompraEditor />} />
        <Route path="/compras" element={<div>Listado de compras</div>} />
      </Routes>
    </MemoryRouter>
  )
  if (idPuntoVentaDeSesion === null) return render(vista)
  const lista = puntosVenta
  return render(
    <PuntoVentaContext.Provider
      value={{
        puntosVenta: lista,
        puntoVenta: lista.find((pv) => pv.id === idPuntoVentaDeSesion) ?? null,
        elegir: () => undefined,
        recargar: () => Promise.resolve(),
      }}
    >
      {vista}
    </PuntoVentaContext.Provider>,
  )
}

async function esperarReferencia() {
  await screen.findByRole('option', { name: 'Proveedor Uno' })
  await screen.findByRole('option', { name: /Factura A/ })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  proveedores = [opcion()]
  puntosVenta = [puntoVenta(2, 'Casa Central')]
  rutasPropias = () => undefined
})

afterEach(cleanup)

describe('CompraEditor — encabezado de una compra nueva', () => {
  it('preselecciona el punto de venta de la sesión entre varios', async () => {
    puntosVenta = [puntoVenta(2, 'Casa Central'), puntoVenta(3, 'Sucursal Norte')]
    mockearReferencia()

    renderEditor('/compras/nueva', 3)
    await esperarReferencia()

    await waitFor(() => expect(screen.getByLabelText('Punto de venta')).toHaveValue('3'))
  })

  it('con varios puntos de venta y ninguno en la sesión no elige uno por su cuenta, y sin él no se ofrecen proveedores', async () => {
    puntosVenta = [puntoVenta(2, 'Casa Central', 1), puntoVenta(3, 'Sucursal Norte', 2)]
    mockearReferencia()

    renderEditor('/compras/nueva')
    await screen.findByRole('option', { name: 'Sucursal Norte' })

    expect(screen.getByLabelText('Punto de venta')).toHaveValue('')
    expect(screen.getByLabelText('Proveedor')).toBeDisabled()
    expect(apiGetMock.mock.calls.some((c) => String(c[0]).startsWith('/proveedores/opciones-de-compra'))).toBe(false)
  })

  it('la fecha del comprobante arranca en hoy y el calendario no deja pasar de hoy', async () => {
    mockearReferencia()

    renderEditor('/compras/nueva')
    await esperarReferencia()

    const hoy = fechaDeHoyParaPago()
    const [dia, mes, anio] = [hoy.slice(8, 10), hoy.slice(5, 7), hoy.slice(0, 4)]
    expect(screen.getByLabelText('Fecha')).toHaveValue(`${dia}/${mes}/${anio}`)
    expect(document.querySelector<HTMLInputElement>('input[type="date"]')).toHaveAttribute('max', hoy)
  })

  it('una pantalla abierta de un día para el otro acepta la fecha del día nuevo: hoy no queda fijo al montar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 6, 12, 0, 0))
      mockearReferencia()
      apiPostMock.mockResolvedValue(compraDetalle({ id: 99 }))
      const usuario = userEvent.setup()

      renderEditor('/compras/nueva')
      await esperarReferencia()
      await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
      await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')
      vi.setSystemTime(new Date(2026, 11, 7, 12, 0, 0))
      await cargarFila(usuario, 0, { detalle: 'Flete', cantidad: '1', importe: '100', iva: '3' })
      const fecha = screen.getByLabelText('Fecha')
      await usuario.clear(fecha)
      await usuario.type(fecha, '07/12/2026')
      await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

      await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
      const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
      expect(cuerpo.fechaComprobante).toBe('2026-12-07')
    } finally {
      vi.useRealTimers()
    }
  })

  it('una compra nueva con la fecha de hoy y nada más cargado se cancela sin preguntar', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()

    renderEditor('/compras/nueva')
    await esperarReferencia()
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(await screen.findByText('Listado de compras')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('un borrador cargado con fecha futura se guarda sin tocarla', async () => {
    rutasPropias = (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraDetalle({ fechaComprobante: '2999-01-01' })) : undefined)
    apiPutMock.mockResolvedValue(compraDetalle({ fechaComprobante: '2999-01-01' }))
    mockearReferencia()
    const usuario = userEvent.setup()

    renderEditor('/compras/1')
    await screen.findByDisplayValue('00012345')
    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('La fecha del comprobante no puede ser futura.')).not.toBeInTheDocument()
  })

  it('no tiene la leyenda explicativa bajo el encabezado', async () => {
    mockearReferencia()

    renderEditor('/compras/nueva')
    await esperarReferencia()

    expect(screen.queryByText(/irreversible/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Para dejarla pendiente/)).not.toBeInTheDocument()
  })
})

describe('CompraEditor — proveedores', () => {
  it('se ofrecen con su etiqueta en el orden que da el servidor, y la consulta lleva la empresa del punto de venta', async () => {
    proveedores = [
      opcion({ id: 3, etiqueta: 'Aguas del Sur' }),
      opcion({ id: 1, etiqueta: 'Zeta SA' }),
      opcion({ id: 2, etiqueta: 'Almacén Beta', razonSocial: 'Beta SRL', nombreFantasia: 'Almacén Beta' }),
    ]
    puntosVenta = [puntoVenta(2, 'Casa Central', 7)]
    mockearReferencia()

    renderEditor('/compras/nueva')
    await screen.findByRole('option', { name: 'Zeta SA' })

    const nombres = within(screen.getByLabelText('Proveedor')).getAllByRole('option').map((o) => o.textContent)
    expect(nombres).toEqual(['Elegir…', 'Aguas del Sur', 'Zeta SA', 'Almacén Beta'])
    expect(apiGetMock).toHaveBeenCalledWith('/proveedores/opciones-de-compra?idEmpresa=7')
  })

  it('un proveedor inactivo no se ofrece, salvo el que ya tiene la compra', async () => {
    proveedores = [opcion(), opcion({ id: 2, etiqueta: 'Inactivo SA', activo: false })]
    rutasPropias = (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraDetalle({ idProveedor: 2 })) : undefined)
    mockearReferencia()

    const { unmount } = renderEditor('/compras/nueva')
    await esperarReferencia()
    expect(screen.queryByRole('option', { name: 'Inactivo SA' })).not.toBeInTheDocument()
    unmount()

    renderEditor('/compras/1')
    await screen.findByDisplayValue('00012345')
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('2'))
  })

  it.each<[boolean, boolean, string | null]>([
    [true, true, 'Percibe IVA / Percibe IIBB'],
    [false, true, 'Percibe IIBB'],
    [false, false, null],
  ])('bajo el proveedor dice lo que percibe (IVA %s, IIBB %s)', async (percibeIva, percibeIibb, texto) => {
    proveedores = [opcion({ percibeIva, percibeIibb })]
    mockearReferencia()
    const usuario = userEvent.setup()

    renderEditor('/compras/nueva')
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')

    if (texto === null) expect(screen.queryByText(/Percibe/)).not.toBeInTheDocument()
    else expect(screen.getByText(texto)).toBeInTheDocument()
  })

  it('si la lista de proveedores falla lo avisa y no deja guardar', async () => {
    mockearReferencia()
    const base = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) =>
      ruta.startsWith('/proveedores/opciones-de-compra') ? Promise.reject(new Error('caído')) : base(ruta),
    )

    renderEditor('/compras/nueva')

    expect(await screen.findByText(/No se pudieron cargar los proveedores\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeDisabled()
  })
})

describe('CompraEditor — proveedores y empresa del punto de venta', () => {
  function porEmpresa(ruta: string) {
    const respuesta = (items: Opcion[]) =>
      Promise.resolve({ items, alicuotaPercepcionIvaDeLaEmpresa: null, alicuotaPercepcionIibbDeLaEmpresa: null })
    if (ruta === '/proveedores/opciones-de-compra?idEmpresa=1') return respuesta([opcion()])
    if (ruta === '/proveedores/opciones-de-compra?idEmpresa=2') return respuesta([opcion({ id: 2, etiqueta: 'Proveedor Dos' })])
    return undefined
  }

  it('al pasar a un punto de venta de otra empresa se quita el proveedor que su lista no ofrece', async () => {
    puntosVenta = [puntoVenta(2, 'Casa Central', 1), puntoVenta(3, 'Sucursal Norte', 2)]
    rutasPropias = porEmpresa
    mockearReferencia()
    const usuario = userEvent.setup()

    renderEditor('/compras/nueva', 2)
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')
    expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeEnabled()

    await usuario.selectOptions(screen.getByLabelText('Punto de venta'), '3')
    await screen.findByRole('option', { name: 'Proveedor Dos' })

    expect(screen.queryByRole('option', { name: 'Proveedor Uno' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeDisabled()
  })

  it('al pasar a otra empresa conserva el proveedor que la lista nueva también ofrece', async () => {
    puntosVenta = [puntoVenta(2, 'Casa Central', 1), puntoVenta(3, 'Sucursal Norte', 2)]
    rutasPropias = (ruta) =>
      ruta === '/proveedores/opciones-de-compra?idEmpresa=2'
        ? Promise.resolve({ items: [opcion(), opcion({ id: 2, etiqueta: 'Proveedor Dos' })], alicuotaPercepcionIvaDeLaEmpresa: null, alicuotaPercepcionIibbDeLaEmpresa: null })
        : porEmpresa(ruta)
    mockearReferencia()
    const usuario = userEvent.setup()

    renderEditor('/compras/nueva', 2)
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
    await usuario.selectOptions(screen.getByLabelText('Punto de venta'), '3')
    await screen.findByRole('option', { name: 'Proveedor Dos' })

    expect(screen.getByLabelText('Proveedor')).toHaveValue('1')
  })

  it('al pasar a otra empresa que ofrece el mismo proveedor las líneas resueltas por código no se vuelven a consultar', async () => {
    puntosVenta = [puntoVenta(2, 'Casa Central', 1), puntoVenta(3, 'Sucursal Norte', 2)]
    let busquedasPorCodigo = 0
    const articulo = {
      id: 20,
      codigoInterno: 'ART-20',
      nombre: 'Del uno',
      codigoProveedor: 'AB-1',
      idAlicuotaIva: 3,
      unidadVenta: 'Unidad',
      unidadesPorBulto: null,
      costoLista: 242,
      costoListaPor: 'Unidad',
      costoListaIncluyeIva: true,
      descuentoProveedor: null,
      costoNominal: null,
      controlaLote: false,
      activo: true,
    }
    rutasPropias = (ruta) => {
      if (ruta.startsWith('/articulos?busqueda=')) {
        busquedasPorCodigo += 1
        return Promise.resolve({ items: [articulo], total: 1, pagina: 1, tamanio: 25 })
      }
      return ruta === '/proveedores/opciones-de-compra?idEmpresa=2'
        ? Promise.resolve({ items: [opcion(), opcion({ id: 2, etiqueta: 'Proveedor Dos' })], alicuotaPercepcionIvaDeLaEmpresa: null, alicuotaPercepcionIibbDeLaEmpresa: null })
        : porEmpresa(ruta)
    }
    mockearReferencia()
    const usuario = userEvent.setup()

    renderEditor('/compras/nueva', 2)
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')
    await usuario.type(celdaDeItems(0, 'Código'), 'AB-1')
    await usuario.tab()
    await waitFor(() => expect(celdaDeItems(0, 'Detalle')).toHaveValue('Del uno'))
    expect(busquedasPorCodigo).toBe(1)

    await usuario.selectOptions(screen.getByLabelText('Punto de venta'), '3')
    await screen.findByRole('option', { name: 'Proveedor Dos' })

    expect(screen.getByLabelText('Proveedor')).toHaveValue('1')
    expect(busquedasPorCodigo).toBe(1)
    expect(celdaDeItems(0, 'Detalle')).toHaveValue('Del uno')
  })

  it('con varias empresas y sin punto de venta el selector dice qué falta', async () => {
    puntosVenta = [puntoVenta(2, 'Casa Central', 1), puntoVenta(3, 'Sucursal Norte', 2)]
    mockearReferencia()

    renderEditor('/compras/nueva')
    await screen.findByRole('option', { name: 'Sucursal Norte' })

    expect(within(screen.getByLabelText('Proveedor')).getByRole('option', { name: 'Elegí un punto de venta' })).toBeInTheDocument()
  })

  it('si la lista de proveedores falla se puede reintentar sin recargar la pantalla', async () => {
    mockearReferencia()
    const base = apiGetMock.getMockImplementation()!
    let fallar = true
    apiGetMock.mockImplementation((ruta: string) =>
      ruta.startsWith('/proveedores/opciones-de-compra') && fallar ? Promise.reject(new Error('caído')) : base(ruta),
    )
    const usuario = userEvent.setup()

    renderEditor('/compras/nueva')
    await screen.findByText(/No se pudieron cargar los proveedores\./)
    fallar = false
    await usuario.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('option', { name: 'Proveedor Uno' })).toBeInTheDocument()
    expect(screen.queryByText(/No se pudieron cargar los proveedores\./)).not.toBeInTheDocument()
  })
})

describe('CompraEditor — el total tiene que ser mayor a 0', () => {
  async function montarConLineaNegativa(usuario: ReturnType<typeof userEvent.setup>) {
    mockearReferencia()
    renderEditor('/compras/nueva')
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')
    await waitFor(() => expect(celdaDeItems(0, 'Cantidad')).toBeEnabled())
    await usuario.type(screen.getByLabelText('Punto de venta del comprobante'), '3')
    await usuario.type(screen.getByLabelText('Número del comprobante'), '12345')
    await cargarFila(usuario, 0, { detalle: 'Devolución de envases', cantidad: '-12', importe: '350', iva: '3' })
  }

  it('con el total negativo, Guardar y Guardar borrador no llaman a la API y sugieren la nota de crédito', async () => {
    const usuario = userEvent.setup()
    await montarConLineaNegativa(usuario)
    expect(celdaDeItems(0, 'Cantidad')).toHaveClass('text-danger')

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('El total debe ser mayor a 0. Para devoluciones cargá una nota de crédito.')).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('el aviso desaparece solo cuando otra línea hace positivo el total y entonces sí se guarda', async () => {
    const usuario = userEvent.setup()
    apiPostMock.mockResolvedValue(compraDetalle({ id: 99 }))
    await montarConLineaNegativa(usuario)
    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    await screen.findByText(/El total debe ser mayor a 0/)

    await cargarFila(usuario, 1, { detalle: 'Mercadería', cantidad: '100', importe: '350', iva: '3' })

    await waitFor(() => expect(screen.queryByText(/El total debe ser mayor a 0/)).not.toBeInTheDocument())
    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, { items: Record<string, unknown>[] }]
    expect(cuerpo.items[0]).toMatchObject({ unidades: -12, descuento: 0 })
  })

  it.each([
    ['total_de_compra_no_positivo', 'El total debe ser mayor a 0. Para devoluciones cargá una nota de crédito.'],
    ['compra_stock_negativo', 'Leche en polvo quedaría con stock negativo.'],
  ])('un rechazo del servidor con el código %s se muestra con su texto', async (codigo, texto) => {
    rutasPropias = (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraDetalle()) : undefined)
    mockearReferencia()
    apiPutMock.mockResolvedValue(compraDetalle())
    apiPostMock.mockRejectedValue(new ErrorApi(409, codigo, 'Leche en polvo quedaría con stock negativo.'))
    const usuario = userEvent.setup()

    renderEditor('/compras/1')
    await screen.findByDisplayValue('00012345')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findAllByText(texto)).not.toHaveLength(0)
  })
})

describe('CompraEditor — datos fiscales del proveedor', () => {
  const sinDatos = () => {
    proveedores = [opcion({ tieneDatosFiscales: false })]
  }

  async function elegirProveedorYTipo(usuario: ReturnType<typeof userEvent.setup>, tipo: string) {
    mockearReferencia()
    renderEditor('/compras/nueva')
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
    await usuario.selectOptions(screen.getByLabelText('Tipo'), tipo)
  }

  it('una factura con un proveedor sin razón social y CUIT muestra el aviso bajo el proveedor y el botón para completarlo', async () => {
    sinDatos()
    const usuario = userEvent.setup()

    await elegirProveedorYTipo(usuario, '5')

    expect(screen.getByText(/necesita la razón social y el CUIT del proveedor/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Completar datos del proveedor' })).toBeEnabled()
  })

  it('un remito no lo exige', async () => {
    sinDatos()
    const usuario = userEvent.setup()

    await elegirProveedorYTipo(usuario, '7')

    expect(screen.queryByText(/necesita la razón social y el CUIT/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Completar datos del proveedor' })).not.toBeInTheDocument()
  })

  it('bloquea confirmar pero no guardar el borrador', async () => {
    sinDatos()
    apiPostMock.mockResolvedValue(compraDetalle({ id: 99 }))
    const usuario = userEvent.setup()
    await elegirProveedorYTipo(usuario, '5')
    await waitFor(() => expect(celdaDeItems(0, 'Cantidad')).toBeEnabled())
    await usuario.type(screen.getByLabelText('Punto de venta del comprobante'), '3')
    await usuario.type(screen.getByLabelText('Número del comprobante'), '12345')
    await cargarFila(usuario, 0, { detalle: 'Flete', cantidad: '1', importe: '500', iva: '3' })

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findAllByText(/necesita la razón social y el CUIT/)).toHaveLength(2)
    expect(apiPostMock).not.toHaveBeenCalled()

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
  })

  it('el botón abre el formulario del proveedor en el lugar; al guardarlo vuelve a leer los proveedores y el aviso se va', async () => {
    sinDatos()
    let guardado = false
    rutasPropias = (ruta) => {
      if (ruta === '/proveedores/1') {
        return Promise.resolve({
          id: 1,
          razonSocial: 'Proveedor Uno SA',
          nombreFantasia: 'Proveedor Uno',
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
          pedidos: { cualquierDia: true, demoraDias: 1, dias: [] },
        })
      }
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') {
        return Promise.resolve([{ id: 1, nombre: 'Responsable Inscripto', activo: true }])
      }
      if (ruta.startsWith('/proveedores/opciones-de-compra') && guardado) {
        return Promise.resolve({ items: [opcion({ tieneDatosFiscales: true })], alicuotaPercepcionIvaDeLaEmpresa: null, alicuotaPercepcionIibbDeLaEmpresa: null })
      }
      return undefined
    }
    apiPutMock.mockImplementation(() => {
      guardado = true
      return Promise.resolve({})
    })
    const usuario = userEvent.setup()
    await elegirProveedorYTipo(usuario, '5')

    await usuario.click(screen.getByRole('button', { name: 'Completar datos del proveedor' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Editar proveedor' })
    await within(dialogo).findByDisplayValue('Proveedor Uno SA')
    await usuario.type(within(dialogo).getByLabelText('CUIT'), '30-71234567-1')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const [ruta, cuerpo] = apiPutMock.mock.calls[0] as [string, { cuit: string }]
    expect(ruta).toBe('/proveedores/1')
    expect(cuerpo.cuit).toBe('30-71234567-1')
    await waitFor(() => expect(screen.queryByText(/necesita la razón social y el CUIT/)).not.toBeInTheDocument())
    expect(screen.queryByRole('dialog', { name: 'Editar proveedor' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Proveedor')).toHaveValue('1')
  })

  it('el rechazo proveedor_sin_datos_fiscales del servidor lo dice y vuelve a leer los proveedores', async () => {
    rutasPropias = (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraDetalle()) : undefined)
    mockearReferencia()
    apiPutMock.mockResolvedValue(compraDetalle())
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'proveedor_sin_datos_fiscales', 'Falta el CUIT'))
    const usuario = userEvent.setup()

    renderEditor('/compras/1')
    await screen.findByDisplayValue('00012345')
    const lecturas = () => apiGetMock.mock.calls.filter((c) => String(c[0]).startsWith('/proveedores/opciones-de-compra')).length
    const antes = lecturas()
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText(/necesita la razón social y el CUIT del proveedor/)).toBeInTheDocument()
    await waitFor(() => expect(lecturas()).toBeGreaterThan(antes))
  })
})

describe('CompraEditor — cabecera de una compra confirmada', () => {
  const confirmada = (sobrescribir: Partial<CompraDetalle> = {}) =>
    compraDetalle({ estado: 'Confirmada', fechaRecepcion: '2026-08-02T10:00:00Z', total: 1210, pagado: 400, saldoPendiente: 810, ...sobrescribir })

  function montarConfirmada(detalle: CompraDetalle = confirmada(), pagos = 1) {
    rutasPropias = (ruta) => {
      if (ruta === '/compras/1') return Promise.resolve(detalle)
      if (ruta === '/compras/1/pagos') {
        return Promise.resolve({
          total: detalle.total,
          pagado: detalle.pagado,
          saldoPendiente: detalle.saldoPendiente,
          pagos: Array.from({ length: pagos }, (_, i) => ({
            idPago: 50 + i,
            idAplicacion: 70 + i,
            fecha: '2026-08-03T10:00:00Z',
            concepto: 'Pago',
            importeAplicado: 400,
            origen: 'Administración',
            medios: [],
            conciliado: false,
          })),
        })
      }
      if (ruta === '/compras/1/pagos-aplicables') return Promise.resolve({ pagos: [] })
      return undefined
    }
    mockearReferencia()
    renderEditor('/compras/1')
  }

  it('muestra el comprobante como datos, sin campos de formulario', async () => {
    montarConfirmada(confirmada({ observaciones: 'Entrega parcial' }))
    await screen.findByText('0003-00012345', { selector: 'dd' })
    await screen.findByText('Casa Central', { selector: 'dd' })

    const datos = [...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt')?.textContent, d.querySelector('dd')?.textContent])
    expect(datos.map(([termino]) => termino)).toEqual(['Proveedor', 'Tipo', 'Punto de venta', 'Número', 'Fecha', 'Observaciones'])
    expect(datos[1][1]).toBe('Factura A')
    expect(datos[4][1]).toBe('01/08/2026')
    expect(datos[5][1]).toBe('Entrega parcial')
    expect(screen.queryByLabelText('Proveedor')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Observaciones')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('lo pagado y lo pendiente están solo dentro del bloque Totales', async () => {
    montarConfirmada()
    await screen.findByText('0003-00012345', { selector: 'dd' })

    const totales = screen.getByRole('region', { name: 'Totales' })
    expect(within(totales).getByText('Pagado').nextElementSibling).toHaveTextContent('$ 400,00')
    expect(within(totales).getByText('Pendiente').nextElementSibling).toHaveTextContent('$ 810,00')
    expect(screen.getAllByText('Pagado')).toHaveLength(1)
    expect(screen.queryByText('Saldo pendiente')).not.toBeInTheDocument()
  })

  it('el estado y el estado de pago están junto al título, y las acciones en la cabecera con su texto', async () => {
    montarConfirmada()

    await screen.findByText('0003-00012345', { selector: 'dd' })
    const cabecera = screen.getByRole('banner')
    expect(within(cabecera).getByRole('heading', { name: 'Compra 0003-00012345' })).toBeInTheDocument()
    expect(within(cabecera).getByText('Confirmada')).toHaveClass('badge')
    expect(within(cabecera).getByText('Pendiente')).toHaveClass('badge')
    await waitFor(() => expect(within(cabecera).getByRole('button', { name: 'Ver pagos de la compra' })).not.toHaveAttribute('aria-disabled'))
    expect(within(cabecera).getAllByRole('button').map((b) => b.textContent)).toEqual(['Ver pagos', 'Editar', 'Anular', 'Pagar'])
  })

  it('una compra saldada muestra "Pagada" y Pagar queda inerte con su motivo', async () => {
    montarConfirmada(confirmada({ pagado: 1210, saldoPendiente: 0 }))

    await screen.findByText('0003-00012345', { selector: 'dd' })
    expect(within(screen.getByRole('banner')).getByText('Pagada')).toHaveClass('badge')
    expect(screen.getByRole('button', { name: 'Pagar compra (No tiene saldo pendiente)' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('un borrador no tiene acciones de confirmada ni estado de pago', async () => {
    rutasPropias = (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraDetalle()) : undefined)
    mockearReferencia()
    renderEditor('/compras/1')

    await screen.findByDisplayValue('00012345')
    const cabecera = screen.getByRole('banner')
    expect(within(cabecera).getByText('Borrador')).toBeInTheDocument()
    expect(within(cabecera).queryByText('Pendiente')).not.toBeInTheDocument()
    expect(within(cabecera).queryByRole('button', { name: /^Pagar/ })).not.toBeInTheDocument()
  })

  it('ningún tooltip de la cabecera habla de una pestaña nueva', async () => {
    montarConfirmada()

    await screen.findByText('0003-00012345', { selector: 'dd' })
    for (const boton of within(screen.getByRole('banner')).getAllByRole('button')) {
      expect(boton.getAttribute('title') ?? '').not.toMatch(/pestaña/)
    }
  })

  it('Ver pagos abre la lista de pagos de la compra con la misma ventana de la grilla', async () => {
    const usuario = userEvent.setup()
    montarConfirmada()

    await screen.findByText('0003-00012345', { selector: 'dd' })
    const boton = screen.getByRole('button', { name: 'Ver pagos de la compra' })
    await waitFor(() => expect(boton).not.toHaveAttribute('aria-disabled'))
    await usuario.click(boton)

    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra 0003-00012345' })
    expect(await within(dialogo).findByText('#50')).toBeInTheDocument()
  })

  it('una compra sin pagos deja Ver pagos inerte con su motivo', async () => {
    montarConfirmada(confirmada({ pagado: 0, saldoPendiente: 1210 }), 0)

    await screen.findByText('0003-00012345', { selector: 'dd' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Ver pagos de la compra (Todavía no tiene pagos)' })).toHaveAttribute('aria-disabled', 'true'),
    )
  })

  it('Editar entra en edición en el lugar y la cabecera deja de ofrecer las demás acciones', async () => {
    const usuario = userEvent.setup()
    montarConfirmada()

    await screen.findByText('0003-00012345', { selector: 'dd' })
    await usuario.click(screen.getByRole('button', { name: 'Editar compra' }))

    expect(await screen.findByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument()
    expect(within(screen.getByRole('banner')).queryByRole('button', { name: /^(Anular|Pagar|Ver pagos)/ })).not.toBeInTheDocument()
  })

  it('la tabla de solo lectura de una confirmada no tiene Lote ni Vencimiento ni campos', async () => {
    montarConfirmada(confirmada({ items: [{ ...item, codigoLote: 'L-9', fechaVencimiento: '2027-03-31' }] }))

    await screen.findByText('0003-00012345', { selector: 'dd' })
    const tabla = screen.getByRole('table', { name: 'Items de la compra, solo lectura' })
    expect(within(tabla).queryByRole('columnheader', { name: 'Lote' })).not.toBeInTheDocument()
    expect(within(tabla).queryByRole('columnheader', { name: 'Vencimiento' })).not.toBeInTheDocument()
    expect(within(tabla).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(tabla).getByText('Lote L-9 · Vence 31/03/2027')).toBeInTheDocument()
  })

  it('al cambiar lo pagado la cantidad de pagos vieja se descarta hasta que llega la nueva lectura', async () => {
    const usuario = userEvent.setup()
    let lecturasDePagos = 0
    const detalle = confirmada({ pagado: 0, saldoPendiente: 1210 })
    rutasPropias = (ruta) => {
      if (ruta === '/compras/1') return Promise.resolve(detalle)
      if (ruta === '/compras/1/pagos') {
        lecturasDePagos += 1
        return lecturasDePagos === 1
          ? Promise.resolve({ total: 1210, pagado: 0, saldoPendiente: 1210, pagos: [] })
          : new Promise(() => undefined)
      }
      if (ruta === '/compras/1/pagos-aplicables') return Promise.resolve({ pagos: [] })
      return undefined
    }
    mockearReferencia()
    renderEditor('/compras/1')
    await screen.findByText('0003-00012345', { selector: 'dd' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Ver pagos de la compra (Todavía no tiene pagos)' })).toHaveAttribute('aria-disabled', 'true'),
    )

    await usuario.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Pagar compra' }))
    await usuario.click(await screen.findByRole('button', { name: 'Pago simulado' }))

    await waitFor(() => expect(lecturasDePagos).toBe(2))
    expect(screen.getByRole('button', { name: 'Ver pagos de la compra' })).not.toHaveAttribute('aria-disabled')
  })

  it('un pago hecho desde Ver pagos > Pagar saldo no deja ese saldo viejo para el próximo Pagar de la cabecera', async () => {
    const usuario = userEvent.setup()
    montarConfirmada()
    await screen.findByText('0003-00012345', { selector: 'dd' })
    const boton = screen.getByRole('button', { name: 'Ver pagos de la compra' })
    await waitFor(() => expect(boton).not.toHaveAttribute('aria-disabled'))
    await usuario.click(boton)
    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra 0003-00012345' })
    await within(dialogo).findByText('#50')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Pagar saldo' }))
    expect(await screen.findByText('Saldo a pagar 810')).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Pago simulado' }))
    await usuario.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Pagar compra' }))

    expect(await screen.findByText('Saldo a pagar 210')).toBeInTheDocument()
  })
})

describe('CompraEditor — botones al pie', () => {
  it('van en el orden Cancelar, Guardar borrador y Guardar, con el primario al final', async () => {
    mockearReferencia()
    renderEditor('/compras/nueva')
    await esperarReferencia()

    const pie = screen.getByRole('button', { name: 'Guardar' }).parentElement as HTMLElement
    expect(within(pie).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancelar', 'Guardar borrador', 'Guardar'])
    expect(screen.getByRole('button', { name: 'Guardar' })).toHaveClass('btn-primary')
    expect(screen.getByLabelText('Observaciones')).toHaveAttribute('placeholder', 'Opcional')
  })
})
