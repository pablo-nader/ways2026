import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrdenDeCompra } from './OrdenDeCompra'
import { ErrorApi } from '../api/cliente'
import { fechaDeHoyParaPago } from '../api/compras'
import { ROL } from '../api/tipos'
import { PuntoVentaContext } from '../puntoVenta/PuntoVentaContext'
import { Toaster } from '../toasts/Toaster'
import type {
  AlicuotaIvaListado,
  ArticuloListado,
  ItemDeOrden,
  LineaDeOrdenDetalle,
  OrdenDeCompraBorrador,
  OrdenDeCompraDetalle,
  PrecargaDeOrdenFaltante,
  PuntoVentaListado,
  UsuarioAutenticado,
} from '../api/tipos'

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

function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return { id: 1, usuario: 'admin', mail: 'admin@ways.test', rolId: ROL.Admin, rol: 'Admin', ultimaConexion: null, idTenant: 1, ...sobrescribir }
}

let usuarioActual: UsuarioAutenticado | null = usuarioFixture()

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioActual, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

const ALICUOTAS: AlicuotaIvaListado[] = [
  { id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true },
  { id: 4, nombre: '10,5%', porcentaje: 10.5, codigoAfip: null, activo: true },
]

function puntoVentaFixture(id: number, nombre: string, idEmpresa = 1): PuntoVentaListado {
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

function opcionDeProveedor(id: number, etiqueta: string) {
  return {
    id,
    etiqueta,
    razonSocial: `${etiqueta} SA`,
    nombreFantasia: null,
    activo: true,
    percibeIva: false,
    percibeIibb: false,
    preciosIncluyenIva: false,
    tieneDatosFiscales: true,
    alicuotaPercepcionIvaPorDefecto: null,
    alicuotaPercepcionIibbPorDefecto: null,
  }
}

function articuloFixture(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 10,
    codigoInterno: 'ART-10',
    nombre: 'Yerba 1kg',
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
    costoLista: null,
    costoListaPor: null,
    costoListaIncluyeIva: null,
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

function itemFixture(sobrescribir: Partial<ItemDeOrden> = {}): ItemDeOrden {
  return {
    orden: 1,
    idArticulo: 10,
    descripcion: 'Yerba 1kg',
    cantidadPedida: 36,
    costoUnitarioEstimado: 100,
    unidades: 0,
    bultos: 3,
    unidadesPorBulto: 12,
    descuentoPorcentaje: 10,
    idAlicuotaIva: 3,
    porcentajeIva: 21,
    total: 3240,
    totalConIva: 3920.4,
    ...sobrescribir,
  }
}

function lineaFixture(sobrescribir: Partial<LineaDeOrdenDetalle> = {}): LineaDeOrdenDetalle {
  return {
    orden: 1,
    idArticulo: 10,
    descripcion: 'Yerba 1kg',
    pedida: 36,
    recibida: null,
    faltante: null,
    costoEstimado: 100,
    costoReal: null,
    desvio: null,
    ...sobrescribir,
  }
}

function detalleFixture(sobrescribir: Partial<OrdenDeCompraDetalle> = {}): OrdenDeCompraDetalle {
  return {
    id: 30,
    idProveedor: 4,
    idPuntoVenta: 9,
    numero: 55,
    fechaEmision: '2026-08-19T12:00:00Z',
    fechaEsperada: '2099-09-01',
    observaciones: 'Entrega por la mañana',
    estadoOc: 'Pendiente',
    items: [itemFixture()],
    cobertura: [],
    comprobantesLigados: [],
    lineas: [lineaFixture()],
    totales: { neto: 3240, iva: 680.4, totalEstimado: 3920.4, recibido: null, faltante: 3920.4, faltanteUnidades: 36, desvio: null },
    atrasada: false,
    ...sobrescribir,
  }
}

function escritaFixture(sobrescribir: Partial<OrdenDeCompraBorrador> = {}): OrdenDeCompraBorrador {
  return {
    id: 30,
    idProveedor: 4,
    idPuntoVenta: 9,
    numero: 77,
    fechaEmision: '2026-08-19T12:00:00Z',
    fechaEsperada: null,
    observaciones: null,
    estadoOc: 'Pendiente',
    items: [],
    ...sobrescribir,
  }
}

let puntosVenta: PuntoVentaListado[] = []
let proveedores: ReturnType<typeof opcionDeProveedor>[] = []
let rutasPropias: (ruta: string) => Promise<unknown> | undefined = () => undefined
let resultadosDeBusqueda: Record<string, ArticuloListado[]> = {}

function mockearReferencia() {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = rutasPropias(ruta)
    if (propia) return propia
    const busqueda = /^\/articulos\?busqueda=([^&]+)/.exec(ruta)
    if (busqueda) {
      const items = resultadosDeBusqueda[decodeURIComponent(busqueda[1])] ?? []
      return Promise.resolve({ items, total: items.length, pagina: 1, tamanio: 25 })
    }
    const articulo = /^\/articulos\/(\d+)$/.exec(ruta)
    if (articulo) return Promise.resolve(articuloFixture({ id: Number(articulo[1]) }))
    if (ruta.startsWith('/proveedores/opciones-de-compra')) {
      return Promise.resolve({ items: proveedores, alicuotaPercepcionIvaDeLaEmpresa: null, alicuotaPercepcionIibbDeLaEmpresa: null })
    }
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve(ALICUOTAS)
    if (ruta === '/puntos-venta') return Promise.resolve(puntosVenta)
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function UbicacionActual() {
  const ubicacion = useLocation()
  return <div data-testid="ubicacion">{ubicacion.pathname + ubicacion.search}</div>
}

function renderPantalla(ruta: string, state?: unknown, idPuntoVentaDeSesion: number | null = null) {
  const vista = (
    <MemoryRouter initialEntries={[{ pathname: ruta, state }]}>
      <Routes>
        <Route path="/ordenes-compra/:id" element={<OrdenDeCompra />} />
        <Route path="/ordenes-compra" element={<div>Listado de órdenes</div>} />
      </Routes>
      <UbicacionActual />
      <Toaster />
    </MemoryRouter>
  )
  if (idPuntoVentaDeSesion === null) return render(vista)
  return render(
    <PuntoVentaContext.Provider
      value={{
        puntosVenta,
        puntoVenta: puntosVenta.find((pv) => pv.id === idPuntoVentaDeSesion) ?? null,
        elegir: () => undefined,
        recargar: () => Promise.resolve(),
      }}
    >
      {vista}
    </PuntoVentaContext.Provider>,
  )
}

type Usuario = ReturnType<typeof userEvent.setup>

const tablaDeItems = () => screen.getByRole('table', { name: 'Items de la orden de compra' })
const filasDeItems = () => Array.from(tablaDeItems().querySelectorAll<HTMLElement>('tr[data-fila]'))
const celda = (fila: number, etiqueta: string) => within(filasDeItems()[fila]).getByLabelText(`${etiqueta}, línea ${fila + 1}`)

/** Espera los DATOS de la referencia (proveedores y alícuotas), no el elemento que se pinta antes. */
async function esperarReferencia() {
  await screen.findByRole('option', { name: 'Proveedor Cuatro' })
  await within(celda(0, 'IVA')).findByRole('option', { name: '21%' })
}

async function cargarFilaDeConcepto(usuario: Usuario, fila: number, valores: { detalle: string; cantidad: string; costo: string; iva: string }) {
  await usuario.type(celda(fila, 'Detalle'), valores.detalle)
  await usuario.type(celda(fila, 'Cantidad'), valores.cantidad)
  await usuario.type(celda(fila, 'Costo estimado'), valores.costo)
  await usuario.selectOptions(celda(fila, 'IVA'), valores.iva)
}

const hoy = () => fechaDeHoyParaPago()
const textoDeFecha = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

function deferida<T>() {
  let resolver!: (valor: T) => void
  let rechazar!: (motivo: unknown) => void
  const promesa = new Promise<T>((res, rej) => {
    resolver = res
    rechazar = rej
  })
  return { promesa, resolver, rechazar }
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  usuarioActual = usuarioFixture()
  puntosVenta = [puntoVentaFixture(9, 'Depósito Norte')]
  proveedores = [opcionDeProveedor(4, 'Proveedor Cuatro'), opcionDeProveedor(5, 'Proveedor Cinco')]
  rutasPropias = () => undefined
  resultadosDeBusqueda = {}
})

afterEach(cleanup)

describe('OrdenDeCompra — encabezado de una orden nueva', () => {
  it('arranca con el punto de venta de la sesión, sin fecha esperada, con Cancelar y Crear orden', async () => {
    puntosVenta = [puntoVentaFixture(9, 'Depósito Norte'), puntoVentaFixture(10, 'Sucursal Sur')]
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', undefined, 10)
    await esperarReferencia()

    expect(screen.getByRole('heading', { name: 'Nueva orden de compra' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Punto de venta')).toHaveValue('10'))
    expect(screen.getByLabelText('Fecha esperada')).toHaveValue('')
    expect(screen.getByLabelText('Observaciones')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear orden' })).toBeInTheDocument()
  })

  it('los proveedores se piden por la empresa del punto de venta y se ofrecen en el orden del servidor', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()

    expect(apiGetMock).toHaveBeenCalledWith('/proveedores/opciones-de-compra?idEmpresa=1')
    const opciones = within(screen.getByLabelText('Proveedor')).getAllByRole('option').map((o) => o.textContent)
    expect(opciones).toEqual(['Elegir…', 'Proveedor Cuatro', 'Proveedor Cinco'])
  })

  it('la fecha esperada no deja elegir un día anterior a hoy', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()

    expect(document.querySelector<HTMLInputElement>('input[type="date"]')).toHaveAttribute('min', hoy())
  })

  it('no tiene percepciones ni impuestos internos, y cierra con Impuestos y "Total estimado"', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()

    const encabezados = within(tablaDeItems()).getAllByRole('columnheader').map((c) => c.textContent)
    expect(encabezados.slice(0, 9)).toEqual(['Código', 'Detalle', 'UM', 'Cantidad', 'Costo estimado', 'Desc. %', 'IVA', 'Total', 'Quitar'])
    expect(screen.queryByText(/percepci/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Imp(uestos|\.) internos/i)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Impuestos' })).toBeInTheDocument()
    expect(screen.getByText('Total estimado')).toBeInTheDocument()
    expect(filasDeItems()).toHaveLength(1)
  })

  it('Cancelar vuelve al listado sin guardar nada', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })
})

describe('OrdenDeCompra — precarga desde el calendario de Proveedores', () => {
  it('toma el proveedor y la fecha esperada de location.state', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, fechaEsperada: '2099-01-15' })
    await esperarReferencia()

    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(screen.getByLabelText('Fecha esperada')).toHaveValue(textoDeFecha('2099-01-15'))
  })

  it('una fecha que ya pasó no se precarga, pero el proveedor sí', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, fechaEsperada: '2020-01-15' })
    await esperarReferencia()

    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(screen.getByLabelText('Fecha esperada')).toHaveValue('')
  })

  it('un estado con otra forma se ignora y la orden abre vacía', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 'cuatro', items: 7 })
    await esperarReferencia()

    expect(screen.getByLabelText('Proveedor')).toHaveValue('')
    expect(filasDeItems()).toHaveLength(1)
  })

  it('crear la orden envía el proveedor y la fecha precargados', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, fechaEsperada: '2099-01-15' })
    await esperarReferencia()
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    await cargarFilaDeConcepto(usuario, 0, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '3' })
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ idProveedor: 4, idPuntoVenta: 9, fechaEsperada: '2099-01-15' })
  })
  it('crear la orden envía el día de pedido del calendario, aunque ya haya pasado', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, fechaEsperada: '2099-01-15', fechaPedido: '2020-01-02' })
    await esperarReferencia()
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    await cargarFilaDeConcepto(usuario, 0, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '3' })
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ fechaEsperada: '2099-01-15', fechaPedido: '2020-01-02' })
  })

  it('si se cambia el proveedor del calendario, la orden no envía el día de pedido', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, fechaEsperada: '2099-01-15', fechaPedido: '2020-01-02' })
    await esperarReferencia()
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '5')
    await cargarFilaDeConcepto(usuario, 0, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '3' })
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ idProveedor: 5 })
    expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('fechaPedido')
  })

  it('una orden creada sin día de pedido no lo envía', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, fechaEsperada: '2099-01-15' })
    await esperarReferencia()
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    await cargarFilaDeConcepto(usuario, 0, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '3' })
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('fechaPedido')
  })

  it('el proveedor del calendario que la empresa del punto de venta no ofrece se quita y se avisa', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 99 })
    await esperarReferencia()

    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue(''))
    expect(screen.getByText('El proveedor no pertenece a la empresa del punto de venta')).toBeInTheDocument()
  })

  it('el proveedor del calendario que la empresa ofrece se conserva sin aviso', async () => {
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4 })
    await esperarReferencia()

    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(screen.queryByText('El proveedor no pertenece a la empresa del punto de venta')).not.toBeInTheDocument()
  })

  it('avisa cuántas líneas inválidas del estado no se cargaron', async () => {
    mockearReferencia()
    const valida = { idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 6, costoUnitarioEstimado: 100, descuentoPorcentaje: null, idAlicuotaIva: 3 }

    renderPantalla('/ordenes-compra/nueva', { idProveedor: 4, items: [valida, { ...valida, cantidadPedida: 0 }, { ...valida, descripcion: 7 }] })
    await esperarReferencia()

    expect(screen.getByRole('alert')).toHaveTextContent('No se cargaron 2 líneas inválidas')
    expect(celda(0, 'Detalle')).toHaveValue('Yerba 1kg')
  })

  it('una sola línea inválida se avisa en singular y sin descartes no hay aviso', async () => {
    mockearReferencia()
    const valida = { idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 6, costoUnitarioEstimado: 100, descuentoPorcentaje: null, idAlicuotaIva: 3 }

    const primera = renderPantalla('/ordenes-compra/nueva', { items: [valida, { ...valida, cantidadPedida: -1 }] })
    await esperarReferencia()
    expect(screen.getByRole('alert')).toHaveTextContent('No se cargó 1 línea inválida')
    primera.unmount()

    renderPantalla('/ordenes-compra/nueva', { items: [valida] })
    await esperarReferencia()
    expect(screen.queryByText(/inválida/)).not.toBeInTheDocument()
  })
})

describe('OrdenDeCompra — precarga de "Volver a pedir faltantes"', () => {
  const faltantes = {
    idProveedor: 4,
    idPuntoVenta: 9,
    idOrdenOrigen: 31,
    numeroOrdenOrigen: 31,
    items: [
      { idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 6, costoUnitarioEstimado: 100, descuentoPorcentaje: null, idAlicuotaIva: 3 },
      { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: 500, descuentoPorcentaje: 5, idAlicuotaIva: 4 },
    ],
  }

  it('precarga proveedor, punto de venta y todas las líneas, con el concepto, el descuento, el IVA y el costo final', async () => {
    puntosVenta = [puntoVentaFixture(9, 'Depósito Norte'), puntoVentaFixture(10, 'Sucursal Sur')]
    mockearReferencia()

    renderPantalla('/ordenes-compra/nueva', faltantes, 10)
    await esperarReferencia()

    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(screen.getByLabelText('Punto de venta')).toHaveValue('9')
    expect(filasDeItems()).toHaveLength(3)

    expect(celda(0, 'Detalle')).toHaveValue('Yerba 1kg')
    expect(celda(0, 'Cantidad')).toHaveValue('6')
    expect(celda(0, 'Costo estimado')).toHaveValue('121,00')
    expect(celda(0, 'IVA')).toHaveValue('3')
    expect(celda(0, 'Descuento (%)')).toHaveValue('')
    expect(celda(1, 'Detalle')).toHaveValue('Flete')
    expect(within(filasDeItems()[1]).getByText('Concepto')).toBeInTheDocument()
    expect(celda(1, 'Costo estimado')).toHaveValue('552,50')
    expect(celda(1, 'Descuento (%)')).toHaveValue('5,00')
    expect(celda(1, 'IVA')).toHaveValue('4')
    expect(screen.getByText('Faltantes de la orden 31')).toBeInTheDocument()
  })

  it('crear la orden envía las líneas tal como se precargaron', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva', faltantes)
    await esperarReferencia()
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][0]).toBe('/ordenes-compra')
    expect(apiPostMock.mock.calls[0][1]).toEqual({
      idProveedor: 4,
      idPuntoVenta: 9,
      fechaEsperada: null,
      observaciones: null,
      items: [
        { idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 6, costoUnitarioEstimado: 100, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: null, idAlicuotaIva: 3 },
        { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: 500, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: 5, idAlicuotaIva: 4 },
      ],
    })
  })
})

describe('OrdenDeCompra — precarga de Reposición', () => {
  it('sigue funcionando: las líneas llegan sin costo ni IVA y el IVA lo completa el artículo', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva', {
      idProveedor: 4,
      idPuntoVenta: 9,
      items: [{ idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 12, costoUnitarioEstimado: null }],
    })
    await esperarReferencia()

    await waitFor(() => expect(celda(0, 'IVA')).toHaveValue('3'))
    expect(celda(0, 'Cantidad')).toHaveValue('12')
    expect(celda(0, 'Costo estimado')).toHaveValue('')
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({
      idProveedor: 4,
      idPuntoVenta: 9,
      items: [{ idArticulo: 10, cantidadPedida: 12, costoUnitarioEstimado: null, idAlicuotaIva: 3 }],
    })
  })
})

describe('OrdenDeCompra — alta de una orden', () => {
  it('envía una línea por bulto con descuento y una por concepto con su IVA, con el costo neto', async () => {
    resultadosDeBusqueda['yerba'] = [
      articuloFixture({ unidadesPorBulto: 12, costoLista: 1452, costoListaPor: 'Bulto', costoListaIncluyeIva: true }),
    ]
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await usuario.type(celda(0, 'Detalle'), 'yerba')
    await usuario.click(await screen.findByRole('option', { name: /Yerba 1kg/ }))

    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    expect(celda(0, 'Costo estimado')).toHaveValue('1.452,00')
    await usuario.type(celda(0, 'Cantidad'), '3')
    await usuario.type(celda(0, 'Descuento (%)'), '10')
    expect(within(filasDeItems()[0]).getByText('3×12 = 36')).toBeInTheDocument()
    await cargarFilaDeConcepto(usuario, 1, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '4' })

    await waitFor(() => expect(screen.getByText('$ 4.420,40')).toBeInTheDocument())
    await usuario.type(screen.getByLabelText('Observaciones'), '  Entrega por la mañana ')
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][0]).toBe('/ordenes-compra')
    expect(apiPostMock.mock.calls[0][1]).toEqual({
      idProveedor: 4,
      idPuntoVenta: 9,
      fechaEsperada: null,
      observaciones: 'Entrega por la mañana',
      items: [
        { idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 0, costoUnitarioEstimado: 100, bultos: 3, unidadesPorBulto: 12, descuentoPorcentaje: 10, idAlicuotaIva: 3 },
        { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: 452.4887, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: null, idAlicuotaIva: 4 },
      ],
    })
    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
    expect(await screen.findByText('Orden 77 creada.')).toBeInTheDocument()
  })

  it('una línea sin cotizar viaja con el costo en null', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await usuario.type(celda(0, 'Detalle'), 'Flete')
    await usuario.type(celda(0, 'Cantidad'), '2')
    await usuario.selectOptions(celda(0, 'IVA'), '3')
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ items: [{ idArticulo: null, costoUnitarioEstimado: null }] })
  })

  it('un concepto muestra su chip y el "+" para crear el artículo', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()
    await usuario.type(celda(0, 'Detalle'), 'Flete')

    expect(within(filasDeItems()[0]).getByText('Concepto')).toBeInTheDocument()
    expect(within(filasDeItems()[0]).getByRole('button', { name: /^Crear artículo, línea 1$/ })).toBeInTheDocument()
  })

  it('sin proveedor, con una línea incompleta o sin líneas no se envía nada y se dice por qué', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()

    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    expect(await screen.findByText('Elegí un proveedor.')).toBeInTheDocument()

    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    expect(await screen.findByText('La orden necesita al menos una línea.')).toBeInTheDocument()

    await usuario.type(celda(0, 'Detalle'), 'Flete')
    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    expect(await screen.findByText('1 línea incompleta — complétela o quítela para poder guardar.')).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('los importes negativos se pintan en el color de peligro', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()
    await cargarFilaDeConcepto(usuario, 0, { detalle: 'Flete', cantidad: '-2', costo: '500', iva: '3' })

    expect(celda(0, 'Cantidad')).toHaveClass('text-danger')
    expect(celda(0, 'Cantidad')).toBeEnabled()
  })
})

describe('OrdenDeCompra — escritura: reentrada y errores', () => {
  async function prepararAlta(usuario: Usuario) {
    mockearReferencia()
    renderPantalla('/ordenes-compra/nueva')
    await esperarReferencia()
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await cargarFilaDeConcepto(usuario, 0, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '3' })
  }

  it('dos clics seguidos en "Crear orden" crean una sola orden y mientras tanto nada responde', async () => {
    const escritura = deferida<OrdenDeCompraBorrador>()
    apiPostMock.mockReturnValue(escritura.promesa)
    const usuario = userEvent.setup()
    await prepararAlta(usuario)

    // Los dos clics caen en el mismo tick: el botón todavía no se pintó deshabilitado, solo la guarda síncrona los separa.
    const boton = screen.getByRole('button', { name: 'Crear orden' })
    act(() => {
      boton.click()
      boton.click()
    })

    await waitFor(() => expect(screen.getByRole('button', { name: 'Creando…' })).toBeDisabled())
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Proveedor')).toBeDisabled()
    expect(screen.getByLabelText('Observaciones')).toBeDisabled()
    expect(celda(0, 'Cantidad')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()

    await act(async () => escritura.resolver(escritaFixture()))
    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
  })

  it('un rechazo deja el formulario como estaba, con el mensaje, y se puede reintentar', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(400, 'referencia_invalida', 'No existe el artículo 999.')).mockResolvedValueOnce(escritaFixture())
    const usuario = userEvent.setup()
    await prepararAlta(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    expect(await screen.findByText('No existe el artículo 999.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear orden' })).toBeEnabled()
    expect(celda(0, 'Detalle')).toHaveValue('Flete')

    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledTimes(2)
  })

  it('un fallo que no es del servidor dice que no se pudo guardar, sin inventar un motivo', async () => {
    apiPostMock.mockRejectedValue(new Error('caído'))
    const usuario = userEvent.setup()
    await prepararAlta(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    expect(await screen.findByText('No se pudo guardar la orden de compra.')).toBeInTheDocument()
  })

  it('si el usuario se va mientras se guarda, la respuesta no lo lleva de vuelta al listado', async () => {
    const escritura = deferida<OrdenDeCompraBorrador>()
    apiPostMock.mockReturnValue(escritura.promesa)
    const usuario = userEvent.setup()
    await prepararAlta(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear orden' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    cleanup()
    await act(async () => escritura.resolver(escritaFixture()))

    expect(screen.queryByText('Listado de órdenes')).not.toBeInTheDocument()
  })
})

describe('OrdenDeCompra — edición de una orden pendiente', () => {
  function mockearDetalle(detalle: OrdenDeCompraDetalle) {
    rutasPropias = (ruta) => (ruta === `/ordenes-compra/${detalle.id}` ? Promise.resolve(detalle) : undefined)
    mockearReferencia()
  }

  it('abre con el estado Pendiente junto al título, el formulario cargado y el punto de venta fijo', async () => {
    mockearDetalle(detalleFixture())

    renderPantalla('/ordenes-compra/30')
    const titulo = await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(within(titulo).getByText('Pendiente')).toHaveClass('text-bg-primary')

    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(screen.getByLabelText('Punto de venta')).toBeDisabled()
    expect(screen.getByLabelText('Punto de venta')).toHaveValue('9')
    expect(screen.getByLabelText('Fecha esperada')).toHaveValue(textoDeFecha('2099-09-01'))
    expect(screen.getByLabelText('Observaciones')).toHaveValue('Entrega por la mañana')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    expect(celda(0, 'Cantidad')).toHaveValue('3')
    expect(celda(0, 'Costo estimado')).toHaveValue('1.452,00')
    expect(celda(0, 'Descuento (%)')).toHaveValue('10,00')
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Crear orden' })).not.toBeInTheDocument()
  })

  it('guardar reemplaza las líneas con lo editado y vuelve al listado', async () => {
    mockearDetalle(detalleFixture())
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    await usuario.clear(celda(0, 'Cantidad'))
    await usuario.type(celda(0, 'Cantidad'), '4')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][0]).toBe('/ordenes-compra/30')
    expect(apiPutMock.mock.calls[0][1]).toEqual({
      idProveedor: 4,
      idPuntoVenta: 9,
      fechaEsperada: '2099-09-01',
      observaciones: 'Entrega por la mañana',
      items: [
        { idArticulo: 10, descripcion: 'Yerba 1kg', cantidadPedida: 0, costoUnitarioEstimado: 100, bultos: 4, unidadesPorBulto: 12, descuentoPorcentaje: 10, idAlicuotaIva: 3 },
      ],
    })
    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument()
  })

  it('abrir y guardar sin tocar nada vuelve a enviar exactamente lo guardado', async () => {
    mockearDetalle(detalleFixture({ items: [itemFixture({ idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, unidades: 1, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: 0, costoUnitarioEstimado: 500 })] }))
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'Detalle')).toHaveValue('Flete'))
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({
      items: [{ idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: 500, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: null, idAlicuotaIva: 3 }],
    })
  })

  it('abre con el costo final y, sin tocarlo, guarda el neto idéntico aunque no sea redondo', async () => {
    mockearDetalle(detalleFixture({ items: [itemFixture({ costoUnitarioEstimado: 82.6445, descuentoPorcentaje: null, bultos: null, unidadesPorBulto: null, unidades: 36 })] }))
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'Detalle')).toHaveValue('Yerba 1kg'))
    expect(celda(0, 'Costo estimado')).toHaveValue('99,9998')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({ items: [{ costoUnitarioEstimado: 82.6445 }] })
  })

  it('si la orden ya no está pendiente lo dice, vuelve a leerla y pasa a solo lectura', async () => {
    mockearDetalle(detalleFixture())
    apiPutMock.mockRejectedValue(new ErrorApi(409, 'orden_compra_no_editable', 'Solo una orden de compra pendiente puede editarse.'))
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    const lecturasAntes = apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/30').length
    rutasPropias = (ruta) => (ruta === '/ordenes-compra/30' ? Promise.resolve(detalleFixture({ estadoOc: 'Recibida' })) : undefined)
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('La orden ya no está pendiente: no se puede editar.')).toBeInTheDocument()
    await waitFor(() => expect(apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/30').length).toBe(lecturasAntes + 1))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument())
  })

  it('un cambio de proveedor con compras ligadas se rechaza con su mensaje', async () => {
    mockearDetalle(detalleFixture())
    apiPutMock.mockRejectedValue(new ErrorApi(409, 'orden_compra_proveedor_con_compras_ligadas', 'x'))
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '5')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('La orden tiene compras ligadas: no se puede cambiar el proveedor.')).toBeInTheDocument()
  })

  it('una fecha esperada ya vencida se conserva si no se toca', async () => {
    mockearDetalle(detalleFixture({ fechaEsperada: '2020-01-10', atrasada: true }))
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({ fechaEsperada: '2020-01-10' })
    expect(apiPutMock.mock.calls[0][1]).not.toHaveProperty('fechaPedido')
  })

  it('una lectura vieja no pisa lo que se está editando', async () => {
    const relectura = deferida<OrdenDeCompraDetalle>()
    let lecturas = 0
    rutasPropias = (ruta) => {
      if (ruta !== '/ordenes-compra/30') return undefined
      lecturas += 1
      return lecturas === 1 ? Promise.resolve(detalleFixture()) : relectura.promesa
    }
    mockearReferencia()
    // La primera escritura falla porque la orden cambió de estado y dispara la segunda lectura, que queda en vuelo.
    apiPutMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_compra_no_editable', 'Solo una orden de compra pendiente puede editarse.'))
    apiPutMock.mockReturnValueOnce(new Promise(() => undefined))
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(screen.getByLabelText('Observaciones')).toHaveValue('Entrega por la mañana'))
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(lecturas).toBe(2))

    await usuario.clear(screen.getByLabelText('Observaciones'))
    await usuario.type(screen.getByLabelText('Observaciones'), 'Editado a mano')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(2))
    await act(async () => relectura.resolver(detalleFixture({ observaciones: 'Lectura vieja' })))

    expect(screen.getByLabelText('Observaciones')).toHaveValue('Editado a mano')
  })

  it('una orden que no existe muestra el error y el camino de vuelta', async () => {
    rutasPropias = (ruta) => (ruta === '/ordenes-compra/30' ? Promise.reject(new ErrorApi(404, 'no_encontrado', 'No existe la orden de compra 30.')) : undefined)
    mockearReferencia()

    renderPantalla('/ordenes-compra/30')

    expect(await screen.findByText('No existe la orden de compra 30.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver a órdenes de compra' })).toHaveAttribute('href', '/ordenes-compra')
  })
})

describe('OrdenDeCompra — solo lectura', () => {
  const lineaConRecepcion = [
    lineaFixture({ orden: 1, descripcion: 'Yerba 1kg', pedida: 36, recibida: 30, faltante: 6, costoEstimado: 100, costoReal: 112, desvio: 12 }),
    lineaFixture({ orden: 2, idArticulo: 11, descripcion: 'Fideos', pedida: 10, recibida: 10, faltante: 0, costoEstimado: 50, costoReal: 47.5, desvio: -5 }),
    lineaFixture({ orden: 3, idArticulo: null, descripcion: 'Flete', pedida: 1, recibida: null, faltante: null, costoEstimado: 500, costoReal: null, desvio: null }),
  ]
  const itemsConRecepcion = [
    itemFixture({ orden: 1 }),
    itemFixture({ orden: 2, idArticulo: 11, descripcion: 'Fideos', cantidadPedida: 10, unidades: 10, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: null, costoUnitarioEstimado: 50, total: 500 }),
    itemFixture({ orden: 3, idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, unidades: 1, bultos: null, unidadesPorBulto: null, descuentoPorcentaje: 5, costoUnitarioEstimado: 500, total: 475 }),
  ]
  const parcial = () =>
    detalleFixture({
      estadoOc: 'Parcial',
      items: itemsConRecepcion,
      lineas: lineaConRecepcion,
      comprobantesLigados: [88],
      totales: { neto: 4215, iva: 0, totalEstimado: 5100, recibido: 3860, faltante: 1240, faltanteUnidades: 7, desvio: 8.3 },
    })

  function abrir(detalle: OrdenDeCompraDetalle) {
    rutasPropias = (ruta) => (ruta === `/ordenes-compra/${detalle.id}` ? Promise.resolve(detalle) : undefined)
    mockearReferencia()
    return renderPantalla(`/ordenes-compra/${detalle.id}`)
  }

  it('una parcial muestra pedida, recibida, faltante, costos y desvío, sin ningún campo de edición', async () => {
    abrir(parcial())

    const titulo = await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(within(titulo).getByText('Parcial')).toHaveClass('text-bg-warning')
    const tabla = await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    const encabezados = within(tabla).getAllByRole('columnheader').map((c) => c.textContent)
    expect(encabezados).toEqual(['Detalle', 'Pedida', 'Recibida', 'Faltante', 'Costo estimado', 'Costo real', 'Desvío %', 'Desc. %', 'IVA %', 'Total'])
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Proveedor')).not.toBeInTheDocument()
  })

  it('el desvío es peligro si subió, bien si bajó y un guion si no hay dato', async () => {
    abrir(parcial())

    const tabla = await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    const desvio = (orden: number) => tabla.querySelector(`tr[data-linea="${orden}"] [data-celda="desvio"]`) as HTMLElement
    expect(desvio(1)).toHaveTextContent('+12%')
    expect(desvio(1)).toHaveClass('text-danger')
    expect(desvio(2)).toHaveTextContent('-5%')
    expect(desvio(2)).toHaveClass('text-success')
    expect(desvio(3)).toHaveTextContent('—')
    expect(desvio(3)).not.toHaveClass('text-danger')
    expect(desvio(3)).not.toHaveClass('text-success')
  })

  it('un concepto muestra el chip y la cuenta de bultos de la línea por bulto, sin acción de convertir', async () => {
    abrir(parcial())

    const tabla = await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    expect(within(tabla.querySelector('tr[data-linea="3"]') as HTMLElement).getByText('Concepto')).toBeInTheDocument()
    expect(within(tabla.querySelector('tr[data-linea="1"]') as HTMLElement).getByText('3×12 = 36')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Convertir en artículo/ })).not.toBeInTheDocument()
  })

  it('los totales son Total estimado, Recibido (costo real), Faltante y Desvío', async () => {
    abrir(parcial())

    await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    const totales = screen.getByRole('region', { name: 'Totales' })
    expect(within(totales).getByText('Total estimado').nextSibling).toHaveTextContent('$ 5.100,00')
    expect(within(totales).getByText('Recibido (costo real)').nextSibling).toHaveTextContent('$ 3.860,00')
    expect(within(totales).getByText('Faltante').nextSibling).toHaveTextContent('$ 1.240,00')
    expect(within(totales).getByText('Desvío').nextSibling).toHaveTextContent('+8,3%')
    expect(within(totales).getByText('Desvío').nextSibling).toHaveClass('text-danger')
  })

  it('una parcial ofrece "Registrar recepción" como acción principal, y también volver a pedir y ver compras', async () => {
    abrir(parcial())

    expect(await screen.findByRole('button', { name: 'Registrar recepción' })).toHaveClass('btn-primary')
    expect(screen.getByRole('button', { name: 'Volver a pedir faltantes' })).not.toHaveClass('btn-primary')
    expect(screen.getByRole('button', { name: 'Ver compras' })).toBeEnabled()
  })

  it('"Volver a pedir faltantes" lee los faltantes y abre una orden nueva con todo precargado', async () => {
    const precarga: PrecargaDeOrdenFaltante = {
      idOrdenOrigen: 30,
      numeroOrdenOrigen: 55,
      idProveedor: 4,
      idPuntoVenta: 9,
      items: [{ idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: 500, descuentoPorcentaje: 5, idAlicuotaIva: 4 }],
    }
    const detalle = parcial()
    rutasPropias = (ruta) => {
      if (ruta === '/ordenes-compra/30') return Promise.resolve(detalle)
      if (ruta === '/ordenes-compra/30/faltantes') return Promise.resolve(precarga)
      return undefined
    }
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await usuario.click(await screen.findByRole('button', { name: 'Volver a pedir faltantes' }))

    expect(await screen.findByRole('heading', { name: 'Nueva orden de compra' })).toBeInTheDocument()
    expect(screen.getByTestId('ubicacion')).toHaveTextContent('/ordenes-compra/nueva')
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(celda(0, 'Detalle')).toHaveValue('Flete')
    expect(screen.getByText('Faltantes de la orden 55')).toBeInTheDocument()
  })

  it('dos clics en "Volver a pedir faltantes" leen los faltantes una sola vez', async () => {
    const lectura = deferida<PrecargaDeOrdenFaltante>()
    const detalle = parcial()
    rutasPropias = (ruta) => {
      if (ruta === '/ordenes-compra/30') return Promise.resolve(detalle)
      if (ruta === '/ordenes-compra/30/faltantes') return lectura.promesa
      return undefined
    }
    mockearReferencia()

    renderPantalla('/ordenes-compra/30')
    const boton = await screen.findByRole('button', { name: 'Volver a pedir faltantes' })
    act(() => {
      boton.click()
      boton.click()
    })

    expect(apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/30/faltantes')).toHaveLength(1)
    await act(async () => lectura.resolver({ idOrdenOrigen: 30, numeroOrdenOrigen: 55, idProveedor: 4, idPuntoVenta: 9, items: [] }))
  })

  it('si la orden dejó de estar parcial, lo dice y no navega', async () => {
    const detalle = parcial()
    rutasPropias = (ruta) => {
      if (ruta === '/ordenes-compra/30') return Promise.resolve(detalle)
      if (ruta === '/ordenes-compra/30/faltantes') return Promise.reject(new ErrorApi(409, 'orden_compra_no_parcial', 'x'))
      return undefined
    }
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await usuario.click(await screen.findByRole('button', { name: 'Volver a pedir faltantes' }))

    expect(await screen.findByText('Solo una orden parcial puede volver a pedirse por lo que le faltó.')).toBeInTheDocument()
    expect(screen.getByTestId('ubicacion')).toHaveTextContent('/ordenes-compra/30')
  })

  it('Ver compras abre el listado de compras ligadas', async () => {
    const detalle = parcial()
    rutasPropias = (ruta) => {
      if (ruta === '/ordenes-compra/30') return Promise.resolve(detalle)
      if (ruta === '/ordenes-compra/30/compras') {
        return Promise.resolve([{ id: 88, numeroExterno: '0001-00000088', fechaComprobante: '2026-09-02', fechaRecepcion: null, estado: 'Confirmada', total: 3860 }])
      }
      return undefined
    }
    mockearReferencia()
    const usuario = userEvent.setup()

    renderPantalla('/ordenes-compra/30')
    await usuario.click(await screen.findByRole('button', { name: 'Ver compras' }))

    const dialogo = await screen.findByRole('dialog', { name: 'Compras de la orden 55' })
    expect(await within(dialogo).findByText('0001-00000088')).toBeInTheDocument()
  })

  it('una recibida muestra la recepción pero no ofrece volver a pedir', async () => {
    abrir({ ...parcial(), estadoOc: 'Recibida' })

    const titulo = await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(within(titulo).getByText('Recibida')).toHaveClass('text-bg-success')
    expect(await screen.findByRole('columnheader', { name: 'Costo real' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Volver a pedir faltantes' })).not.toBeInTheDocument()
  })

  it('una anulada se ve sin recepción ni acciones', async () => {
    abrir(detalleFixture({ estadoOc: 'Anulada' }))

    const titulo = await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(within(titulo).getByText('Anulada')).toHaveClass('text-bg-danger')
    expect(screen.queryByRole('columnheader', { name: 'Recibida' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Volver a pedir faltantes' })).not.toBeInTheDocument()
  })

  it('quien no escribe ve una pendiente en solo lectura', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    abrir(detalleFixture())

    await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('el vendedor no ve costos, descuentos ni totales', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    abrir(parcial())

    const tabla = await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    const encabezados = within(tabla).getAllByRole('columnheader').map((c) => c.textContent)
    expect(encabezados).toEqual(['Detalle', 'Pedida', 'Recibida', 'Faltante', 'IVA %'])
    expect(screen.queryByRole('region', { name: 'Totales' })).not.toBeInTheDocument()
  })

  it('las columnas de datos se pueden ordenar', async () => {
    abrir(parcial())

    const tabla = await screen.findByRole('table', { name: 'Items de la orden de compra, solo lectura' })
    for (const th of within(tabla).getAllByRole('columnheader')) expect(within(th).getByRole('button')).toBeInTheDocument()
  })
})

describe('OrdenDeCompra — ciclo de vida anterior', () => {
  it('no ofrece Enviar, Cerrar ni Borrador y funciona con un detalle que solo trae estadoOc', async () => {
    rutasPropias = (ruta) => (ruta === '/ordenes-compra/30' ? Promise.resolve(detalleFixture()) : undefined)
    mockearReferencia()

    renderPantalla('/ordenes-compra/30')
    await screen.findByRole('heading', { name: /Orden de compra 55/ })

    for (const nombre of ['Enviar', 'Cerrar', 'Crear borrador', 'Guardar borrador']) {
      expect(screen.queryByRole('button', { name: nombre })).not.toBeInTheDocument()
    }
    expect(screen.queryByText(/Enviada|Cerrada|Borrador/)).not.toBeInTheDocument()
  })

  it('un id que no es un número muestra el aviso', () => {
    mockearReferencia()
    renderPantalla('/ordenes-compra/abc')

    expect(screen.getByText('No se especificó una orden de compra válida.')).toBeInTheDocument()
  })
})

describe('OrdenDeCompra — orden de un lote recurrente', () => {
  function mockearDetalle(detalle: OrdenDeCompraDetalle) {
    rutasPropias = (ruta) => (ruta === `/ordenes-compra/${detalle.id}` ? Promise.resolve(detalle) : undefined)
    mockearReferencia()
  }

  const detalleDeLote = (sobrescribir: Partial<OrdenDeCompraDetalle> = {}) => detalleFixture({ idLoteRecurrente: 5, ...sobrescribir })

  async function abrirOrdenDeLote(usuario: Usuario, detalle: OrdenDeCompraDetalle = detalleDeLote()) {
    mockearDetalle(detalle)
    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    return usuario
  }

  it('una orden común guarda directo, sin pregunta y sin alcance ni costo cargado en el cuerpo', async () => {
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = userEvent.setup()
    mockearDetalle(detalleFixture())
    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiPutMock.mock.calls[0][1]).not.toHaveProperty('alcance')
    expect((apiPutMock.mock.calls[0][1] as { items: object[] }).items[0]).not.toHaveProperty('costoEstimadoCargado')
  })

  it('guardar una orden de un lote pregunta el alcance y no escribe hasta que se elige', async () => {
    const usuario = await abrirOrdenDeLote(userEvent.setup())

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    const dialogo = await screen.findByRole('alertdialog', { name: '¿Aplicar los cambios a…?' })
    expect(within(dialogo).getByRole('button', { name: 'Solo esta orden' })).toBeInTheDocument()
    expect(within(dialogo).getByRole('button', { name: 'Todas las pendientes del lote' })).toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('cancelar la pregunta no escribe y devuelve el foco a Guardar', async () => {
    const usuario = await abrirOrdenDeLote(userEvent.setup())
    const guardar = screen.getByRole('button', { name: 'Guardar' })
    guardar.focus()

    await usuario.click(guardar)
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(guardar).toHaveFocus()
  })

  it('una orden de un lote con líneas incompletas dice qué falta y no pregunta nada', async () => {
    const usuario = await abrirOrdenDeLote(userEvent.setup())
    await usuario.clear(celda(0, 'Cantidad'))

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText(/línea incompleta/)).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('"Solo esta orden" manda alcance SoloEsta y el costo cargado de cada línea', async () => {
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = await abrirOrdenDeLote(userEvent.setup())

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Solo esta orden' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][0]).toBe('/ordenes-compra/30')
    expect(apiPutMock.mock.calls[0][1]).toEqual({
      idProveedor: 4,
      idPuntoVenta: 9,
      fechaEsperada: '2099-09-01',
      observaciones: 'Entrega por la mañana',
      alcance: 'SoloEsta',
      items: [
        {
          idArticulo: 10,
          descripcion: 'Yerba 1kg',
          cantidadPedida: 0,
          costoUnitarioEstimado: 100,
          costoEstimadoCargado: 100,
          bultos: 3,
          unidadesPorBulto: 12,
          descuentoPorcentaje: 10,
          idAlicuotaIva: 3,
        },
      ],
    })
    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument()
  })

  it('"Todas las pendientes del lote" manda alcance TodasLasPendientesDelLote y avisa a cuántas llegó', async () => {
    apiPutMock.mockResolvedValue(escritaFixture({ propagacion: { actualizadas: [30, 31, 32], omitidas: [] } }))
    const usuario = await abrirOrdenDeLote(userEvent.setup())

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Todas las pendientes del lote' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({ alcance: 'TodasLasPendientesDelLote' })
    expect(await screen.findByText('Listado de órdenes')).toBeInTheDocument()
    expect(await screen.findByText('Cambios aplicados a 3 órdenes.')).toBeInTheDocument()
  })

  it('si se omitieron órdenes la pantalla se queda, dice cuáles y vuelve a leer la orden', async () => {
    apiPutMock.mockResolvedValue(
      escritaFixture({
        propagacion: {
          actualizadas: [30, 31],
          omitidas: [
            { id: 32, numero: 56, estadoOc: 'Recibida' },
            { id: 33, numero: null, estadoOc: 'Anulada' },
          ],
        },
      }),
    )
    const usuario = await abrirOrdenDeLote(userEvent.setup())
    const lecturasAntes = apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/30').length

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Todas las pendientes del lote' }))

    expect(await screen.findByText('Cambios aplicados a 2 órdenes. No se tocaron: N° 56 (Recibida), #33 (Anulada).')).toHaveAttribute('role', 'status')
    expect(screen.queryByText('Listado de órdenes')).not.toBeInTheDocument()
    await waitFor(() => expect(apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/30').length).toBe(lecturasAntes + 1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled())
  })

  it('si la relectura falla tras un guardado con omitidas, el cargado sale de la respuesta y no del que se leyó antes de guardar', async () => {
    apiPutMock.mockResolvedValueOnce(
      escritaFixture({
        items: [itemFixture({ costoUnitarioEstimado: 125 })],
        propagacion: { actualizadas: [30], omitidas: [{ id: 32, numero: 56, estadoOc: 'Recibida' }] },
      }),
    )
    apiPutMock.mockResolvedValueOnce(escritaFixture())
    const usuario = await abrirOrdenDeLote(userEvent.setup())
    await usuario.clear(celda(0, 'Costo estimado'))
    await usuario.type(celda(0, 'Costo estimado'), '1500')
    rutasPropias = (ruta) => (ruta === '/ordenes-compra/30' ? Promise.reject(new ErrorApi(500, 'error', 'No se pudo leer')) : undefined)

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Todas las pendientes del lote' }))
    expect(await screen.findByText(/No se tocaron: N° 56 \(Recibida\)/)).toBeInTheDocument()
    expect(await screen.findByText('No se pudo leer')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled())

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Solo esta orden' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(2))
    const items = (apiPutMock.mock.calls[1][1] as { items: Record<string, unknown>[] }).items
    expect(items[0]).toMatchObject({ idArticulo: 10, costoUnitarioEstimado: 125, costoEstimadoCargado: 125 })
  })

  it('cambiar el artículo de una línea cargada le quita el costo cargado y la marca Manual', async () => {
    apiPutMock.mockResolvedValue(escritaFixture())
    resultadosDeBusqueda['azucar'] = [articuloFixture({ id: 11, nombre: 'Azúcar 1kg' })]
    const usuario = await abrirOrdenDeLote(userEvent.setup(), detalleDeLote({ items: [itemFixture({ costoEstimadoManual: true })] }))
    expect(within(filasDeItems()[0]).getByText('Manual')).toBeInTheDocument()

    await usuario.clear(celda(0, 'Detalle'))
    await usuario.type(celda(0, 'Detalle'), 'azucar')
    await usuario.click(await screen.findByRole('option', { name: /Azúcar 1kg/ }))
    await waitFor(() => expect(celda(0, 'Detalle')).toHaveValue('Azúcar 1kg'))

    expect(within(filasDeItems()[0]).queryByText('Manual')).not.toBeInTheDocument()
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Solo esta orden' }))
    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const items = (apiPutMock.mock.calls[0][1] as { items: Record<string, unknown>[] }).items
    expect(items[0]).toMatchObject({ idArticulo: 11 })
    expect(items[0]).not.toHaveProperty('costoEstimadoCargado')
  })

  it('el costo que cambió viaja con el cargado, y una línea nueva no manda costo cargado', async () => {
    apiPutMock.mockResolvedValue(escritaFixture())
    const usuario = await abrirOrdenDeLote(userEvent.setup())
    await usuario.clear(celda(0, 'Costo estimado'))
    await usuario.type(celda(0, 'Costo estimado'), '1500')
    await cargarFilaDeConcepto(usuario, 1, { detalle: 'Flete', cantidad: '1', costo: '500', iva: '3' })

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Solo esta orden' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const items = (apiPutMock.mock.calls[0][1] as { items: Record<string, unknown>[] }).items
    expect(items[0]).toMatchObject({ idArticulo: 10, costoUnitarioEstimado: 103.3058, costoEstimadoCargado: 100 })
    expect(items[1]).toMatchObject({ idArticulo: null, descripcion: 'Flete', costoUnitarioEstimado: 413.2231 })
    expect(items[1]).not.toHaveProperty('costoEstimadoCargado')
  })

  it('una línea de costo manual lo indica con la marca corta y su tooltip; una común, no', async () => {
    await abrirOrdenDeLote(
      userEvent.setup(),
      detalleDeLote({ items: [itemFixture({ costoEstimadoManual: true }), itemFixture({ orden: 2, idArticulo: 11, descripcion: 'Azúcar 1kg' })] }),
    )

    const marcas = within(tablaDeItems()).getAllByText('Manual')
    expect(marcas).toHaveLength(1)
    expect(marcas[0]).toHaveAttribute('title', 'Ya no sigue el costo del artículo')
    expect(within(filasDeItems()[0]).getByText('Manual')).toBeInTheDocument()
  })

  it('el proveedor de una orden de un lote no se cambia, el de una común sí', async () => {
    await abrirOrdenDeLote(userEvent.setup())
    await waitFor(() => expect(screen.getByLabelText('Proveedor')).toHaveValue('4'))
    expect(screen.getByLabelText('Proveedor')).toBeDisabled()
  })

  it('el proveedor de una orden común sigue habilitado', async () => {
    mockearDetalle(detalleFixture())
    renderPantalla('/ordenes-compra/30')
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    await screen.findByRole('option', { name: 'Proveedor Cinco' })

    expect(screen.getByLabelText('Proveedor')).toBeEnabled()
  })

  it.each([
    ['orden_lote_proveedor_inmutable', 'El proveedor de una orden recurrente no se puede cambiar.'],
    ['alcance_requerido', 'Elegí si el cambio es para esta orden o para todas las pendientes del lote.'],
    ['alcance_invalido', 'El alcance del cambio no es válido.'],
    ['alcance_no_aplica', 'Esta orden no pertenece a un lote recurrente: el cambio es solo para ella.'],
  ])('el rechazo %s se explica en castellano y deja reintentar', async (codigo, mensaje) => {
    apiPutMock.mockRejectedValue(new ErrorApi(codigo === 'orden_lote_proveedor_inmutable' ? 409 : 400, codigo, 'texto crudo'))
    const usuario = await abrirOrdenDeLote(userEvent.setup())

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Solo esta orden' }))

    expect(await screen.findByText(mensaje)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })

  it('dos activaciones de una opción en el mismo tick escriben una sola vez', async () => {
    const escritura = deferida<OrdenDeCompraBorrador>()
    apiPutMock.mockReturnValue(escritura.promesa)
    const usuario = await abrirOrdenDeLote(userEvent.setup())

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    const opcion = within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Todas las pendientes del lote' })
    act(() => {
      opcion.click()
      opcion.click()
    })

    expect(apiPutMock).toHaveBeenCalledTimes(1)
    await act(async () => escritura.resolver(escritaFixture({ propagacion: { actualizadas: [30], omitidas: [] } })))
  })
})

describe('OrdenDeCompra — acciones de la barra', () => {
  const vinculables = [
    { id: 70, numeroExterno: '0001-00000042', tipoComprobante: 'FA', fechaComprobante: '2026-08-10', estado: 'Confirmada', total: 300 },
    { id: 71, numeroExterno: '0001-00000043', tipoComprobante: 'FA', fechaComprobante: '2026-08-11', estado: 'Confirmada', total: 150 },
  ]
  let detalleActual: OrdenDeCompraDetalle

  function abrir(detalle: OrdenDeCompraDetalle, extras: (ruta: string) => Promise<unknown> | undefined = () => undefined) {
    detalleActual = detalle
    rutasPropias = (ruta) => {
      if (ruta === `/ordenes-compra/${detalle.id}`) return Promise.resolve(detalleActual)
      if (ruta === `/ordenes-compra/${detalle.id}/compras-vinculables`) return Promise.resolve(vinculables)
      return extras(ruta)
    }
    mockearReferencia()
    return renderPantalla(`/ordenes-compra/${detalle.id}`)
  }

  const barra = () => screen.getByRole('link', { name: 'Volver a órdenes de compra' }).closest('nav') as HTMLElement
  const accionesDeLaBarra = () => within(barra()).queryAllByRole('button').map((b) => b.textContent)
  const lecturasDelDetalle = () => apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/30').length
  const conCompras = (estadoOc: OrdenDeCompraDetalle['estadoOc'], ligadas: number[] = [88]) =>
    detalleFixture({ estadoOc, comprobantesLigados: ligadas })

  it.each<[string, OrdenDeCompraDetalle, string[]]>([
    ['una pendiente sin compras', detalleFixture(), ['Registrar recepción', 'Vincular compras', 'Anular']],
    ['una pendiente con compras', conCompras('Pendiente'), ['Registrar recepción', 'Vincular compras', 'Ver compras', 'Anular']],
    ['una parcial', conCompras('Parcial'), ['Registrar recepción', 'Vincular compras', 'Volver a pedir faltantes', 'Ver compras']],
    ['una recibida', conCompras('Recibida'), ['Vincular compras', 'Ver compras']],
    ['una anulada', conCompras('Anulada'), ['Ver compras']],
    ['una anulada sin compras', detalleFixture({ estadoOc: 'Anulada' }), []],
  ])('el Admin ve en %s solo las acciones disponibles, en el orden de la barra', async (_nombre, detalle, esperadas) => {
    abrir(detalle)

    await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(accionesDeLaBarra()).toEqual(esperadas)
    for (const boton of within(barra()).queryAllByRole('button')) expect(boton).not.toHaveAttribute('aria-disabled')
  })

  it.each<[string, OrdenDeCompraDetalle, string[]]>([
    ['una pendiente con compras', conCompras('Pendiente'), ['Ver compras']],
    ['una parcial', conCompras('Parcial'), ['Ver compras']],
    ['una pendiente sin compras', detalleFixture(), []],
  ])('quien no escribe solo ve Ver compras: %s', async (_nombre, detalle, esperadas) => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    abrir(detalle)

    await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(accionesDeLaBarra()).toEqual(esperadas)
  })

  it('una orden nueva no ofrece ninguna acción de orden', async () => {
    mockearReferencia()
    renderPantalla('/ordenes-compra/nueva')

    await screen.findByRole('heading', { name: 'Nueva orden de compra' })
    expect(accionesDeLaBarra()).toEqual([])
  })

  it('"Registrar recepción" abre la compra nueva ligada a la orden', async () => {
    const usuario = userEvent.setup()
    abrir(conCompras('Parcial'))

    await usuario.click(await screen.findByRole('button', { name: 'Registrar recepción' }))

    expect(screen.getByTestId('ubicacion')).toHaveTextContent('/compras/nueva?idOrdenCompra=30')
  })

  it('"Vincular compras" vincula las elegidas, avisa, cierra y relee la orden', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    apiPostMock.mockResolvedValue({ idOrdenCompra: 30, idsCompra: [70, 71], estadoDeLaOrden: 'parcial' })

    await usuario.click(await screen.findByRole('button', { name: 'Vincular compras' }))
    const modal = await screen.findByRole('dialog', { name: 'Vincular compras a la orden 55' })
    await usuario.click(await within(modal).findByRole('checkbox', { name: 'Elegir la compra FA 0001-00000042' }))
    await usuario.click(within(modal).getByRole('checkbox', { name: 'Elegir la compra FA 0001-00000043' }))
    expect(within(modal).getByText('Total de la orden').closest('tr')).toHaveTextContent('$ 3.920,40')
    const lecturasAntes = lecturasDelDetalle()
    detalleActual = { ...conCompras('Parcial', [70, 71]) }
    await usuario.click(within(modal).getByRole('button', { name: 'Vincular' }))

    expect(await screen.findByText('2 compras vinculadas')).toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledWith('/ordenes-compra/30/vincular-compras', { idsCompra: [70, 71] })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(lecturasDelDetalle()).toBe(lecturasAntes + 1))
    expect(await screen.findByRole('button', { name: 'Volver a pedir faltantes' })).toBeInTheDocument()
    expect(within(screen.getByRole('heading', { name: /Orden de compra 55/ })).getByText('Parcial')).toBeInTheDocument()
  })

  it('con el diálogo de vincular abierto la barra de atrás no responde', async () => {
    const usuario = userEvent.setup()
    abrir(conCompras('Parcial'))

    await usuario.click(await screen.findByRole('button', { name: 'Vincular compras' }))
    await screen.findByRole('dialog', { name: 'Vincular compras a la orden 55' })

    expect(within(barra()).getByRole('link', { name: 'Volver a órdenes de compra' })).toHaveAttribute('aria-disabled', 'true')
    expect(within(barra()).getByRole('button', { name: 'Ver compras', hidden: true })).toHaveAttribute('aria-disabled', 'true')
  })

  it('la barra se parte en renglones en pantallas angostas', async () => {
    abrir(conCompras('Parcial'))

    await screen.findByRole('heading', { name: /Orden de compra 55/ })
    expect(barra()).toHaveClass('flex-wrap')
  })

  it('la orden vuelve a ser editable y sin cambios tras vincular si sigue pendiente', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    apiPostMock.mockResolvedValue({ idOrdenCompra: 30, idsCompra: [70], estadoDeLaOrden: 'pendiente' })

    await usuario.click(await screen.findByRole('button', { name: 'Vincular compras' }))
    await usuario.click(await screen.findByRole('checkbox', { name: 'Elegir la compra FA 0001-00000042' }))
    detalleActual = detalleFixture({ comprobantesLigados: [70], observaciones: 'Relevida' })
    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    await waitFor(() => expect(screen.getByLabelText('Observaciones')).toHaveValue('Relevida'))
    expect(accionesDeLaBarra()).toEqual(['Registrar recepción', 'Vincular compras', 'Ver compras', 'Anular'])
    for (const boton of within(barra()).queryAllByRole('button')) expect(boton).not.toHaveAttribute('aria-disabled')
  })

  it('mientras se relee la orden tras vincular, el formulario no acepta cambios que la relectura pisaría', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    apiPostMock.mockResolvedValue({ idOrdenCompra: 30, idsCompra: [70], estadoDeLaOrden: 'pendiente' })

    await usuario.click(await screen.findByRole('button', { name: 'Vincular compras' }))
    await usuario.click(await screen.findByRole('checkbox', { name: 'Elegir la compra FA 0001-00000042' }))
    let resolver!: (d: OrdenDeCompraDetalle) => void
    const base = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) =>
      ruta === '/ordenes-compra/30' ? new Promise((r) => (resolver = r)) : base(ruta),
    )
    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByLabelText('Observaciones')).toBeDisabled()

    await act(async () => resolver(detalleFixture({ comprobantesLigados: [70] })))
    expect(screen.getByLabelText('Observaciones')).toBeEnabled()
  })

  function abrirConDosCompras() {
    abrir(conCompras('Pendiente'))
    const base = apiGetMock.getMockImplementation()!
    const compras = [88, 89].map((id) => ({ id, numeroExterno: `A-${id}`, fechaComprobante: '2026-09-02', fechaRecepcion: null, estado: 'Borrador', total: 100 }))
    apiGetMock.mockImplementation((ruta: string) => (ruta === '/ordenes-compra/30/compras' ? Promise.resolve(compras) : base(ruta)))
  }

  it('desvincular dos seguidas deja el formulario inerte hasta la última relectura', async () => {
    const usuario = userEvent.setup()
    abrirConDosCompras()
    apiPostMock.mockResolvedValue({})
    await usuario.click(await screen.findByRole('button', { name: 'Ver compras' }))
    await screen.findByRole('button', { name: 'Desvincular compra A-88' })
    const relecturas: ((d: OrdenDeCompraDetalle) => void)[] = []
    const base = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) => (ruta === '/ordenes-compra/30' ? new Promise((r) => relecturas.push(r)) : base(ruta)))

    for (const id of [88, 89]) {
      await usuario.click(screen.getByRole('button', { name: `Desvincular compra A-${id}` }))
      await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Desvincular' }))
      await waitFor(() => expect(screen.queryByText(`A-${id}`)).not.toBeInTheDocument())
    }
    await usuario.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar' }))
    expect(relecturas).toHaveLength(2)

    await act(async () => relecturas[0](detalleFixture()))
    expect(screen.getByLabelText('Observaciones')).toBeDisabled()
    await act(async () => relecturas[1](detalleFixture()))
    expect(screen.getByLabelText('Observaciones')).toBeEnabled()
  })

  it('con cambios sin guardar no se puede desvincular', async () => {
    const usuario = userEvent.setup()
    abrirConDosCompras()
    await waitFor(() => expect(screen.getByLabelText('Observaciones')).toHaveValue('Entrega por la mañana'))
    await usuario.type(screen.getByLabelText('Observaciones'), '!')
    await usuario.click(screen.getByRole('button', { name: 'Ver compras' }))

    const boton = await screen.findByRole('button', { name: 'Desvincular compra A-88' })
    expect(boton).toBeDisabled()
    expect(boton).toHaveAttribute('title', 'Guardá los cambios primero')
  })

  it('con cambios sin guardar, recepción, vincular y anular quedan inertes con su motivo y Ver compras sigue disponible', async () => {
    const usuario = userEvent.setup()
    abrir(conCompras('Pendiente'))
    await waitFor(() => expect(screen.getByLabelText('Observaciones')).toHaveValue('Entrega por la mañana'))

    await usuario.type(screen.getByLabelText('Observaciones'), '!')

    for (const nombre of ['Registrar recepción', 'Vincular compras', 'Anular']) {
      const boton = within(barra()).getByRole('button', { name: nombre })
      expect(boton).toHaveAttribute('aria-disabled', 'true')
      expect(boton).toHaveAttribute('title', 'Guardá los cambios primero')
      await usuario.click(boton)
    }
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('ubicacion')).toHaveTextContent('/ordenes-compra/30')
    expect(within(barra()).getByRole('button', { name: 'Ver compras' })).not.toHaveAttribute('aria-disabled')
  })

  it('tocar una línea o el proveedor también deja inertes las acciones', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))

    await usuario.clear(celda(0, 'Cantidad'))
    await usuario.type(celda(0, 'Cantidad'), '4')

    expect(within(barra()).getByRole('button', { name: 'Anular' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('al releer la orden tras un rechazo el formulario se rehidrata y las acciones vuelven a responder', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    apiPutMock.mockRejectedValue(new ErrorApi(409, 'orden_compra_no_editable', 'x'))
    await waitFor(() => expect(screen.getByLabelText('Observaciones')).toHaveValue('Entrega por la mañana'))
    await usuario.type(screen.getByLabelText('Observaciones'), '!')
    expect(within(barra()).getByRole('button', { name: 'Anular' })).toHaveAttribute('aria-disabled', 'true')
    detalleActual = detalleFixture({ observaciones: 'Del servidor' })

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(screen.getByLabelText('Observaciones')).toHaveValue('Del servidor'))
    expect(within(barra()).getByRole('button', { name: 'Anular' })).not.toHaveAttribute('aria-disabled')
  })

  it('"Anular" confirma, anula, avisa y la orden queda anulada sin acciones de escritura', async () => {
    const usuario = userEvent.setup()
    abrir(conCompras('Pendiente'))
    apiPostMock.mockResolvedValue(escritaFixture({ estadoOc: 'Anulada' }))

    await usuario.click(await screen.findByRole('button', { name: 'Anular' }))
    const dialogo = await screen.findByRole('alertdialog')
    detalleActual = conCompras('Anulada')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    expect(apiPostMock).toHaveBeenCalledWith('/ordenes-compra/30/anular')
    expect(await screen.findByText('Orden anulada.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    const titulo = screen.getByRole('heading', { name: /Orden de compra 55/ })
    expect(within(titulo).getByText('Anulada')).toBeInTheDocument()
    expect(accionesDeLaBarra()).toEqual(['Ver compras'])
  })

  it('si el servidor rechaza la anulación con un 409 lo dice dentro del diálogo y relee la orden', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'orden_compra_con_recepciones', 'La orden tiene un comprobante ligado todavía en borrador.'))

    await usuario.click(await screen.findByRole('button', { name: 'Anular' }))
    const dialogo = await screen.findByRole('alertdialog')
    const lecturasAntes = lecturasDelDetalle()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    expect(await within(dialogo).findByText('La orden tiene un comprobante ligado todavía en borrador.')).toBeInTheDocument()
    expect(within(dialogo).getByRole('button', { name: 'Anular orden' })).toBeDisabled()
    await waitFor(() => expect(lecturasDelDetalle()).toBe(lecturasAntes + 1))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('dos clics en confirmar anulan una sola vez y mientras tanto la barra no responde', async () => {
    const usuario = userEvent.setup()
    abrir(detalleFixture())
    const escritura = deferida<OrdenDeCompraBorrador>()
    apiPostMock.mockReturnValue(escritura.promesa)

    await usuario.click(await screen.findByRole('button', { name: 'Anular' }))
    const dialogo = await screen.findByRole('alertdialog')
    const confirmar = within(dialogo).getByRole('button', { name: 'Anular orden' })
    act(() => {
      confirmar.click()
      confirmar.click()
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(within(barra()).getByRole('link', { name: 'Volver a órdenes de compra' })).toHaveAttribute('aria-disabled', 'true')
    await act(async () => escritura.resolver(escritaFixture({ estadoOc: 'Anulada' })))
  })

  it('"Volver a pedir faltantes" de la barra no se pide dos veces y deja inerte el resto', async () => {
    const lectura = deferida<PrecargaDeOrdenFaltante>()
    abrir(conCompras('Parcial'), (ruta) => (ruta === '/ordenes-compra/30/faltantes' ? lectura.promesa : undefined))

    const boton = await screen.findByRole('button', { name: 'Volver a pedir faltantes' })
    act(() => {
      boton.click()
    })

    expect(within(barra()).getByRole('button', { name: 'Vincular compras' })).toHaveAttribute('aria-disabled', 'true')
    await act(async () => lectura.resolver({ idOrdenOrigen: 30, numeroOrdenOrigen: 55, idProveedor: 4, idPuntoVenta: 9, items: [] }))
  })
})
