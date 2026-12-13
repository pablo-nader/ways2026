import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrdenesDeCompra } from './OrdenesDeCompra'
import { RutaProtegida } from '../auth/RutaProtegida'
import { Toaster } from '../toasts/Toaster'
import { reiniciarToasts } from '../toasts/toasts'
import { ROL } from '../api/tipos'
import type {
  CompraLigadaAOrden,
  LoteRecurrenteCreado,
  OrdenDeCompraListada,
  PaginaDeOrdenesDeCompra,
  PrecargaDeOrdenFaltante,
  ProveedorListado,
  PuntoVentaListado,
  UsuarioAutenticado,
} from '../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string])),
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

vi.mock('./articulos/AltaRapidaProveedor', () => ({
  AltaRapidaProveedor: ({ onCreado, onCancelar }: { onCreado: (p: ProveedorListado) => void; onCancelar: () => void }) => (
    <div role="dialog" aria-label="Alta de proveedor">
      <button type="button" onClick={() => onCreado({ ...proveedorFixture(), id: 99, razonSocial: 'Proveedor Nuevo SRL' })}>
        Crear proveedor de prueba
      </button>
      <button type="button" onClick={onCancelar}>
        Cancelar alta
      </button>
    </div>
  ),
}))

vi.mock('./ordenesDeCompra/ModalDeOrdenRecurrente', () => ({
  ModalDeOrdenRecurrente: ({ onCerrar, onCreado }: { onCerrar: () => void; onCreado: (lote: LoteRecurrenteCreado) => void }) => (
    <div role="dialog" aria-label="Orden recurrente (prueba)">
      <button
        type="button"
        onClick={() =>
          onCreado({
            idLote: 5,
            idProveedor: 1,
            idPuntoVenta: 7,
            desde: '2026-12-07',
            hasta: '2026-12-20',
            dias: [1, 3],
            observaciones: null,
            repetido: false,
            ordenes: [
              { id: 21, numero: 31, fechaEsperada: '2026-12-07', totalEstimado: null },
              { id: 22, numero: 32, fechaEsperada: '2026-12-09', totalEstimado: null },
            ],
          })
        }
      >
        Crear lote de prueba
      </button>
      <button type="button" onClick={onCerrar}>
        Cerrar lote de prueba
      </button>
    </div>
  ),
}))

async function errorDeApi(estado: number, codigo: string, mensaje: string): Promise<Error> {
  const { ErrorApi } = await import('../api/cliente')
  return new ErrorApi(estado, codigo, mensaje)
}

function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return {
    id: 1,
    usuario: 'admin',
    mail: 'admin@ways.test',
    rolId: ROL.Admin,
    rol: 'Admin',
    ultimaConexion: null,
    idTenant: 1,
    ...sobrescribir,
  }
}

let usuarioActual: UsuarioAutenticado | null = usuarioFixture()

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioActual, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

function proveedorFixture(sobrescribir: Partial<ProveedorListado> = {}): ProveedorListado {
  return {
    id: 1,
    razonSocial: 'Proveedor Uno SA',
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
    ...sobrescribir,
  }
}

function puntoVentaFixture(sobrescribir: Partial<PuntoVentaListado> = {}): PuntoVentaListado {
  return {
    id: 7,
    idTenant: 1,
    idEmpresa: 1,
    nombre: 'Local Centro',
    domicilio: null,
    horario: null,
    whatsapp: null,
    instagram: null,
    facebook: null,
    web: null,
    nombreTenant: 'Tenant Demo',
    razonSocialEmpresa: 'Empresa Demo',
    modo: 'Web',
    ...sobrescribir,
  }
}

function ordenFixture(sobrescribir: Partial<OrdenDeCompraListada> = {}): OrdenDeCompraListada {
  return {
    id: 1,
    idProveedor: 1,
    idPuntoVenta: 7,
    numero: 12,
    fechaEmision: '2026-08-01T12:00:00Z',
    fechaEsperada: '2026-08-15',
    estadoOc: 'Pendiente',
    nombreProveedor: 'Proveedor Uno SA',
    nombrePuntoVenta: 'Local Centro',
    totalEstimado: 1500.5,
    sinRecibir: 1500.5,
    sinRecibirUnidades: 3,
    atrasada: false,
    cantidadDeCompras: 0,
    ...sobrescribir,
  }
}

function paginaFixture(sobrescribir: Partial<PaginaDeOrdenesDeCompra> = {}): PaginaDeOrdenesDeCompra {
  return {
    items: [ordenFixture()],
    total: 1,
    pagina: 1,
    tamanio: 25,
    totales: { totalEstimado: 123456.5, sinRecibir: 7890.25, sinRecibirUnidades: 9 },
    ...sobrescribir,
  }
}

/** Cada columna ordena distinto: número 1-2-3, fecha 3-1-2, estado 2-3-1 y total 1-3-2, así un encabezado mal cableado falla. */
function comprasConOrdenesDistintas(): CompraLigadaAOrden[] {
  return [
    { id: 71, numeroExterno: 'A-0001', fechaComprobante: '2026-08-09', fechaRecepcion: null, estado: 'Confirmada', total: 100 },
    { id: 72, numeroExterno: 'A-0002', fechaComprobante: '2026-08-10', fechaRecepcion: null, estado: 'Anulada', total: 300 },
    { id: 73, numeroExterno: 'A-0003', fechaComprobante: '2026-08-08', fechaRecepcion: null, estado: 'Borrador', total: 200 },
  ]
}

function comprasFixture(): CompraLigadaAOrden[] {
  return [
    { id: 70, numeroExterno: 'A-0002', fechaComprobante: '2026-08-10', fechaRecepcion: null, estado: 'Confirmada', total: 900 },
    { id: 71, numeroExterno: 'A-0001', fechaComprobante: '2026-08-09', fechaRecepcion: null, estado: 'Anulada', total: 1200 },
  ]
}

function faltantesFixture(): PrecargaDeOrdenFaltante {
  return {
    idOrdenOrigen: 2,
    numeroOrdenOrigen: 13,
    idProveedor: 1,
    idPuntoVenta: 7,
    items: [
      { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: 10, descuentoPorcentaje: null, idAlicuotaIva: 2 },
      { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: null, descuentoPorcentaje: 5, idAlicuotaIva: 2 },
    ],
  }
}

/** Una de cada estado: la 12 pendiente atrasada, la 13 parcial, la 14 recibida y la 15 anulada. */
function paginaConUnaDeCadaEstado(): PaginaDeOrdenesDeCompra {
  return paginaFixture({
    items: [
      ordenFixture({ id: 1, numero: 12, atrasada: true }),
      ordenFixture({ id: 2, numero: 13, estadoOc: 'Parcial', sinRecibir: 500, cantidadDeCompras: 1 }),
      ordenFixture({ id: 3, numero: 14, estadoOc: 'Recibida', sinRecibir: 0, cantidadDeCompras: 1 }),
      ordenFixture({ id: 4, numero: 15, estadoOc: 'Anulada', sinRecibir: 0 }),
    ],
    total: 4,
  })
}

function mockearRutasBase(sobrescribirGet?: (ruta: string) => Promise<unknown> | undefined) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [proveedorFixture()], total: 1, pagina: 1, tamanio: 200 })
    if (ruta === '/puntos-venta') return Promise.resolve([puntoVentaFixture()])
    const propia = sobrescribirGet?.(ruta)
    if (propia) return propia
    if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(paginaFixture())
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function SondaDeUbicacion({ nombre }: { nombre: string }) {
  const ubicacion = useLocation()
  return (
    <div data-testid={`sonda-${nombre}`}>
      {ubicacion.pathname}
      {ubicacion.search}|{JSON.stringify(ubicacion.state)}
    </div>
  )
}

function renderPantalla() {
  return render(
    <MemoryRouter initialEntries={['/ordenes-compra']}>
      <Routes>
        <Route path="/ordenes-compra" element={<OrdenesDeCompra />} />
        <Route path="/ordenes-compra/nueva" element={<SondaDeUbicacion nombre="nueva" />} />
        <Route path="/compras/nueva" element={<SondaDeUbicacion nombre="compra" />} />
      </Routes>
    </MemoryRouter>,
  )
}

function renderPantallaProtegida() {
  return render(
    <MemoryRouter initialEntries={['/ordenes-compra']}>
      <Routes>
        <Route
          path="/ordenes-compra"
          element={
            <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
              <OrdenesDeCompra />
            </RutaProtegida>
          }
        />
        <Route path="/" element={<div>Inicio (redirigido)</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

function fila(numero: string): HTMLElement {
  const encontrada = screen.getAllByRole('row').find((f) => within(f).queryAllByRole('cell')[0]?.textContent === numero)
  if (!encontrada) throw new Error(`no hay una fila con el número ${numero}`)
  return encontrada
}

const llamadasAlListado = () =>
  apiGetMock.mock.calls.map((c: unknown[]) => c[0] as string).filter((ruta) => ruta.startsWith('/ordenes-compra?'))

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  reiniciarToasts()
  usuarioActual = usuarioFixture()
})

describe('OrdenesDeCompra — listado', () => {
  it('muestra las columnas Número, Proveedor, PV, Estado, Emitida, Esperada, Total estimado y Sin recibir', async () => {
    mockearRutasBase()
    renderPantalla()

    await screen.findByText('12')
    const encabezados = screen.getAllByRole('columnheader').map((c) => c.textContent?.trim())
    expect(encabezados).toEqual(['Número', 'Proveedor', 'PV', 'Estado', 'Emitida', 'Esperada', 'Total estimado', 'Sin recibir', 'Acciones'])
  })

  it('la fila muestra proveedor, punto de venta, fechas e importes', async () => {
    mockearRutasBase()
    renderPantalla()

    await screen.findByText('12')
    const celdas = within(fila('12')).getAllByRole('cell').map((c) => c.textContent)
    expect(celdas.slice(0, 8)).toEqual([
      '12',
      'Proveedor Uno SA',
      'Local Centro',
      'Pendiente',
      '01/08/2026',
      '15/08/2026',
      '$ 1.500,50',
      '$ 1.500,50',
    ])
  })

  it('Emitida muestra el día de calendario que trae el ISO, sin pasar por la zona horaria del navegador', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(
            paginaFixture({
              items: [
                ordenFixture({ id: 1, numero: 12, fechaEmision: '2026-08-01T23:30:00-03:00', fechaEsperada: '2026-08-01' }),
                ordenFixture({ id: 2, numero: 13, fechaEmision: '2026-08-02T00:30:00+09:00', fechaEsperada: '2026-08-02' }),
              ],
              total: 2,
            }),
          )
        : undefined,
    )
    renderPantalla()

    await screen.findByText('12')
    expect(within(fila('12')).getAllByRole('cell')[4]).toHaveTextContent('01/08/2026')
    expect(within(fila('13')).getAllByRole('cell')[4]).toHaveTextContent('02/08/2026')
  })

  it('un proveedor fuera de la lista de referencia igual muestra el nombre que manda el servidor', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(
            paginaFixture({
              items: [
                ordenFixture({ id: 2, idProveedor: 777, numero: 31, nombreProveedor: 'Proveedor Remoto SRL' }),
                ordenFixture({ id: 3, idProveedor: 778, numero: 32, nombreProveedor: null }),
              ],
              total: 2,
            }),
          )
        : undefined,
    )
    renderPantalla()

    await screen.findByText('31')
    expect(within(fila('31')).getByText('Proveedor Remoto SRL')).toBeInTheDocument()
    expect(within(fila('32')).getByText('Proveedor #778')).toBeInTheDocument()
  })

  it('una orden sin número muestra #id', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaFixture({ items: [ordenFixture({ numero: null })] })) : undefined))
    renderPantalla()

    expect(await screen.findByText('#1')).toBeInTheDocument()
  })

  it('sin resultados muestra el estado vacío', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaFixture({ items: [], total: 0 })) : undefined))
    renderPantalla()

    expect(await screen.findByText('No hay órdenes de compra que coincidan con los filtros.')).toBeInTheDocument()
  })

  it('el pie "Totales" muestra la suma del servidor sobre todo el conjunto filtrado, no la de la página', async () => {
    mockearRutasBase()
    renderPantalla()

    await screen.findByText('12')
    const pie = screen.getAllByRole('row').at(-1)!
    expect(within(pie).getByRole('rowheader', { name: 'Totales' })).toBeInTheDocument()
    expect(within(pie).getAllByRole('cell').map((c) => c.textContent)).toEqual(['$ 123.456,50', '$ 7.890,25', ''])
  })

  it('un importe sin dato o sin nada por recibir se muestra como guion, nunca como cero', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(
            paginaFixture({
              items: [ordenFixture({ numero: 20, estadoOc: 'Recibida', totalEstimado: null, sinRecibir: 0 })],
              totales: { totalEstimado: null, sinRecibir: 0, sinRecibirUnidades: 0 },
            }),
          )
        : undefined,
    )
    renderPantalla()

    await screen.findByText('20')
    const celdas = within(fila('20')).getAllByRole('cell').map((c) => c.textContent)
    expect(celdas.slice(6, 8)).toEqual(['—', '—'])
  })
})

describe('OrdenesDeCompra — estado y atraso', () => {
  it('el badge usa el estado vigente y nunca el texto legado', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined))
    renderPantalla()

    await screen.findByText('12')
    expect(within(fila('12')).getByText('Pendiente')).toHaveClass('badge', 'text-bg-primary')
    expect(within(fila('13')).getByText('Parcial')).toHaveClass('badge', 'text-bg-warning')
    expect(within(fila('14')).getByText('Recibida')).toHaveClass('badge', 'text-bg-success')
    expect(within(fila('15')).getByText('Anulada')).toHaveClass('badge', 'text-bg-danger')
    for (const legado of ['Enviada', 'RecibidaParcial', 'Recibida parcial', 'Cerrada', 'Borrador']) {
      expect(screen.queryByText(legado)).not.toBeInTheDocument()
    }
  })

  it('el filtro de estado ofrece los cuatro estados vigentes y manda el elegido', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    const opciones = within(screen.getByLabelText('Estado')).getAllByRole('option').map((o) => o.textContent)
    expect(opciones).toEqual(['Todos', 'Pendiente', 'Parcial', 'Recibida', 'Anulada'])

    await usuario.selectOptions(screen.getByLabelText('Estado'), 'Parcial')
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('estado=Parcial'))
  })

  it('una pendiente atrasada marca la fecha esperada en rojo y suma un reloj con el tooltip "Atrasada"', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined))
    renderPantalla()

    await screen.findByText('12')
    const celdaEsperada = within(fila('12')).getAllByRole('cell')[5]
    expect(within(celdaEsperada).getByText('15/08/2026')).toHaveClass('text-danger')
    const reloj = within(celdaEsperada).getByRole('img', { name: /Atrasada/ })
    expect(reloj).toHaveAttribute('title', 'Atrasada')
    expect(reloj.getAttribute('title')).not.toMatch(/pestaña/)
  })

  it('sin atraso, o fuera de pendiente, la fecha esperada va sin color ni reloj', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(
            paginaFixture({
              items: [
                ordenFixture({ id: 1, numero: 12, atrasada: false }),
                ordenFixture({ id: 2, numero: 13, estadoOc: 'Parcial', atrasada: true }),
              ],
              total: 2,
            }),
          )
        : undefined,
    )
    renderPantalla()

    await screen.findByText('12')
    for (const numero of ['12', '13']) {
      const celdaEsperada = within(fila(numero)).getAllByRole('cell')[5]
      expect(within(celdaEsperada).getByText('15/08/2026')).not.toHaveClass('text-danger')
      expect(within(celdaEsperada).queryByRole('img')).not.toBeInTheDocument()
    }
  })
})

describe('OrdenesDeCompra — quien no ve costos', () => {
  it('un Vendedor no ve las columnas de importe ni el pie, y igual ve las órdenes', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(
            paginaFixture({
              items: [ordenFixture({ totalEstimado: null, sinRecibir: null })],
              totales: { totalEstimado: null, sinRecibir: null, sinRecibirUnidades: 3 },
            }),
          )
        : undefined,
    )
    renderPantalla()

    await screen.findByText('12')
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent?.trim())).toEqual([
      'Número',
      'Proveedor',
      'PV',
      'Estado',
      'Emitida',
      'Esperada',
      'Acciones',
    ])
    expect(screen.queryByRole('rowheader', { name: 'Totales' })).not.toBeInTheDocument()
    expect(within(fila('12')).getAllByRole('cell')).toHaveLength(7)
  })

  it('un Supervisor ve los importes pero no escribe', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearRutasBase()
    renderPantalla()

    await screen.findByText('12')
    expect(screen.getByRole('columnheader', { name: /Total estimado/ })).toBeInTheDocument()
    expect(within(fila('12')).queryByRole('button', { name: /^Anular/ })).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — filtros (react-async-state regla 2, mutation-proof-tests regla 7)', () => {
  it('una respuesta desactualizada nunca pisa la más reciente', async () => {
    let resolverPrimera: (v: PaginaDeOrdenesDeCompra) => void = () => {}
    const primeraPendiente = new Promise<PaginaDeOrdenesDeCompra>((resolve) => {
      resolverPrimera = resolve
    })
    let llamadas = 0

    mockearRutasBase((ruta) => {
      if (!ruta.startsWith('/ordenes-compra?')) return undefined
      llamadas += 1
      if (llamadas === 1) return Promise.resolve(paginaFixture())
      if (llamadas === 2) return primeraPendiente
      if (llamadas === 3) return Promise.resolve(paginaFixture({ items: [ordenFixture({ id: 3, numero: 999 })] }))
      return Promise.reject(new Error('llamada inesperada'))
    })

    renderPantalla()
    await screen.findByLabelText('Estado')
    await screen.findByText('12')

    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'Pendiente')
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'Recibida')

    await waitFor(() => expect(screen.getByText('999')).toBeInTheDocument())

    await act(async () => {
      resolverPrimera(paginaFixture({ items: [ordenFixture({ id: 2, numero: 777 })] }))
      await primeraPendiente
    })
    expect(screen.getByText('999')).toBeInTheDocument()
    expect(screen.queryByText('777')).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — pager', () => {
  it('está deshabilitado en ambos bordes cuando hay una sola página', async () => {
    mockearRutasBase()
    renderPantalla()

    await screen.findByText('12')
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
  })

  it('navega entre páginas, con "Anterior"/"Siguiente" habilitados solo del lado correcto', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?')) {
        const paginaSolicitada = ruta.includes('pagina=2') ? 2 : 1
        return Promise.resolve(paginaFixture({ total: 50, pagina: paginaSolicitada, tamanio: 25 }))
      }
      return undefined
    })
    const usuario = userEvent.setup()
    renderPantalla()

    await screen.findByText(/Página 1 de 2/)
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled()

    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
  })
})

describe('OrdenesDeCompra — orden en el servidor', () => {
  it('el clic en un encabezado pide el orden al servidor, recorre ascendente, descendente y el orden de siempre', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    expect(llamadasAlListado().every((ruta) => !ruta.includes('orden='))).toBe(true)

    await usuario.click(screen.getByRole('button', { name: /^Esperada/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=fechaEsperada&direccion=ascendente'))
    expect(screen.getByRole('columnheader', { name: /Esperada/ })).toHaveAttribute('aria-sort', 'ascending')

    await usuario.click(screen.getByRole('button', { name: /^Esperada/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=fechaEsperada&direccion=descendente'))

    await usuario.click(screen.getByRole('button', { name: /^Esperada/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).not.toContain('orden='))
  })

  it.each([
    ['Número', 'numero'],
    ['Proveedor', 'proveedor'],
    ['PV', 'puntoVenta'],
    ['Estado', 'estado'],
    ['Emitida', 'fechaEmision'],
    ['Esperada', 'fechaEsperada'],
    ['Total estimado', 'totalEstimado'],
    ['Sin recibir', 'sinRecibir'],
  ])('la columna %s ordena por la clave %s', async (titulo, clave) => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(screen.getByRole('button', { name: new RegExp(`^${titulo}`) }))

    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain(`orden=${clave}&direccion=ascendente`))
  })

  it('todo encabezado de dato es ordenable y solo la columna de acciones queda afuera', async () => {
    mockearRutasBase()
    renderPantalla()
    await screen.findByText('12')

    for (const encabezado of screen.getAllByRole('columnheader')) {
      const esAcciones = encabezado.textContent?.trim() === 'Acciones'
      expect(within(encabezado).queryByRole('button') !== null).toBe(!esAcciones)
    }
  })

  it('cambiar el orden desde la página 2 vuelve a la página 1 y conserva los filtros', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(paginaFixture({ total: 50, pagina: ruta.includes('pagina=2') ? 2 : 1, tamanio: 25 }))
        : undefined,
    )
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText(/Página 1 de 2/)
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'Recibida')
    await screen.findByText(/Página 1 de 2/)
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)

    await usuario.click(screen.getByRole('button', { name: /^Estado/ }))

    await waitFor(() => {
      const ultima = llamadasAlListado().at(-1)!
      expect(ultima).toContain('orden=estado&direccion=ascendente')
      expect(ultima).toContain('pagina=1')
      expect(ultima).toContain('estado=Recibida')
    })
    await screen.findByText(/Página 1 de 2/)
  })

  it('una respuesta stale de un orden anterior no pisa la del orden más nuevo', async () => {
    let resolverPorNumero: (v: PaginaDeOrdenesDeCompra) => void = () => {}
    let promesaPorNumero: Promise<PaginaDeOrdenesDeCompra> = Promise.resolve(paginaFixture())
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?') && ruta.includes('orden=numero')) {
        promesaPorNumero = new Promise((resolve) => (resolverPorNumero = resolve))
        return promesaPorNumero
      }
      if (ruta.startsWith('/ordenes-compra?') && ruta.includes('orden=estado')) {
        return Promise.resolve(paginaFixture({ items: [ordenFixture({ id: 2, numero: 99 })] }))
      }
      return undefined
    })
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(screen.getByRole('button', { name: /^Número/ }))
    await usuario.click(screen.getByRole('button', { name: /^Estado/ }))
    await screen.findByText('99')

    await act(async () => {
      resolverPorNumero(paginaFixture({ items: [ordenFixture({ id: 3, numero: 199 })] }))
      await promesaPorNumero
    })

    expect(screen.getByText('99')).toBeInTheDocument()
    expect(screen.queryByText('199')).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /Estado/ })).toHaveAttribute('aria-sort', 'ascending')
  })

  it('si la consulta con orden falla, la tabla y su encabezado desaparecen: nunca queda un orden que las filas no tienen', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?') && ruta.includes('orden=numero') ? Promise.reject(new Error('caída')) : undefined,
    )
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(screen.getByRole('button', { name: /^Número/ }))

    await screen.findByText('No se pudieron cargar las órdenes de compra.')
    expect(screen.queryByRole('columnheader', { name: /Número/ })).not.toBeInTheDocument()
    expect(screen.queryByText('12')).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — acciones de cabecera (Admin)', () => {
  it('"Nueva orden de compra" lleva a /ordenes-compra/nueva y un Vendedor no la ve', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()

    await usuario.click(await screen.findByRole('button', { name: 'Nueva orden de compra' }))
    expect(await screen.findByTestId('sonda-nueva')).toHaveTextContent('/ordenes-compra/nueva|null')
  })

  it('un Vendedor no ve "Nueva orden de compra" ni "Nuevo proveedor"', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase()
    renderPantalla()

    await screen.findByText('12')
    expect(screen.queryByRole('button', { name: 'Nueva orden de compra' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Nuevo proveedor' })).not.toBeInTheDocument()
  })

  it('"Nuevo proveedor" abre el alta y el proveedor creado queda ofrecido en el filtro', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    await usuario.click(screen.getByRole('button', { name: 'Crear proveedor de prueba' }))

    expect(screen.queryByRole('dialog', { name: 'Alta de proveedor' })).not.toBeInTheDocument()
    expect(within(screen.getByLabelText('Proveedor')).getByRole('option', { name: 'Proveedor Nuevo SRL' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Proveedor creado.')
  })
})

describe('OrdenesDeCompra — acciones de fila', () => {
  const nombresDeAcciones = (numero: string) =>
    [...within(fila(numero)).queryAllByRole('link'), ...within(fila(numero)).queryAllByRole('button')].map((e) => e.getAttribute('aria-label'))

  it('cada estado ofrece sus acciones, y las que no corresponden quedan con aria-disabled y su motivo', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined))
    renderPantalla()
    await screen.findByText('12')

    expect(nombresDeAcciones('12')).toEqual([
      'Editar orden 12 en una pestaña nueva',
      'Registrar recepción de la orden 12',
      'Vincular compras a la orden 12',
      'Ver compras de la orden 12 (Todavía no tiene compras)',
      'Anular orden 12',
    ])
    expect(nombresDeAcciones('13')).toEqual([
      'Ver orden 13 en una pestaña nueva',
      'Registrar recepción de la orden 13',
      'Volver a pedir los faltantes de la orden 13',
      'Vincular compras a la orden 13',
      'Ver compras de la orden 13',
      'Anular orden 13 (Solo se anula una orden pendiente)',
    ])
    expect(nombresDeAcciones('14')).toEqual([
      'Ver orden 14 en una pestaña nueva',
      'Registrar recepción de la orden 14 (Ya fue recibida)',
      'Vincular compras a la orden 14',
      'Ver compras de la orden 14',
      'Anular orden 14 (Solo se anula una orden pendiente)',
    ])
    expect(nombresDeAcciones('15')).toEqual([
      'Ver orden 15 en una pestaña nueva',
      'Registrar recepción de la orden 15 (Está anulada)',
      'Vincular compras a la orden 15 (Está anulada)',
      'Ver compras de la orden 15 (Todavía no tiene compras)',
      'Anular orden 15 (Ya está anulada)',
    ])

    expect(within(fila('13')).getByRole('button', { name: /^Anular orden 13/ })).toHaveAttribute('aria-disabled', 'true')
    expect(within(fila('13')).getByRole('button', { name: /^Volver a pedir/ })).not.toHaveAttribute('aria-disabled')
    expect(within(fila('12')).getByRole('button', { name: 'Registrar recepción de la orden 12' })).not.toHaveAttribute('aria-disabled')
  })

  it('editar y ver abren /ordenes-compra/{id} en una pestaña nueva, y el tooltip no menciona la pestaña', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined))
    renderPantalla()
    await screen.findByText('12')

    const editar = within(fila('12')).getByRole('link', { name: /^Editar orden 12/ })
    expect(editar).toHaveAttribute('href', '/ordenes-compra/1')
    expect(editar).toHaveAttribute('target', '_blank')
    expect(editar).toHaveAttribute('title', 'Editar')
    const ver = within(fila('13')).getByRole('link', { name: /^Ver orden 13/ })
    expect(ver).toHaveAttribute('href', '/ordenes-compra/2')
    expect(ver).toHaveAttribute('title', 'Ver detalle')
  })

  it('quien no escribe solo ve la orden y sus compras', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined))
    renderPantalla()
    await screen.findByText('12')

    expect(nombresDeAcciones('12')).toEqual(['Ver orden 12 en una pestaña nueva', 'Ver compras de la orden 12 (Todavía no tiene compras)'])
    expect(nombresDeAcciones('13')).toEqual(['Ver orden 13 en una pestaña nueva', 'Ver compras de la orden 13'])
  })

  it('una acción inerte no hace nada', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined))
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('13')).getByRole('button', { name: /^Anular orden 13/ }))
    await usuario.click(within(fila('14')).getByRole('button', { name: /^Registrar recepción/ }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sonda-compra')).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — registrar recepción', () => {
  it('abre el alta de compra con la orden de origen en el query', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('12')).getByRole('button', { name: 'Registrar recepción de la orden 12' }))

    expect(await screen.findByTestId('sonda-compra')).toHaveTextContent('/compras/nueva?idOrdenCompra=1|null')
  })
})

describe('OrdenesDeCompra — volver a pedir faltantes', () => {
  function mockearParcial(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
    mockearRutasBase((ruta) => {
      const propia = sobrescribir?.(ruta)
      if (propia) return propia
      return ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaConUnaDeCadaEstado()) : undefined
    })
  }

  it('pide los faltantes y abre /ordenes-compra/nueva con la precarga en location.state', async () => {
    mockearParcial((ruta) => (ruta === '/ordenes-compra/2/faltantes' ? Promise.resolve(faltantesFixture()) : undefined))
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('13')).getByRole('button', { name: /^Volver a pedir/ }))

    const sonda = await screen.findByTestId('sonda-nueva')
    const [ruta, estado] = (sonda.textContent ?? '').split('|')
    expect(ruta).toBe('/ordenes-compra/nueva')
    expect(JSON.parse(estado)).toEqual({
      idProveedor: 1,
      idPuntoVenta: 7,
      idOrdenOrigen: 2,
      numeroOrdenOrigen: 13,
      items: faltantesFixture().items,
    })
  })

  it('un rechazo 409 se muestra en la pantalla, la lista se vuelve a leer y no se navega', async () => {
    const rechazo = await errorDeApi(409, 'orden_compra_no_parcial', 'mensaje técnico')
    mockearParcial((ruta) => (ruta === '/ordenes-compra/2/faltantes' ? Promise.reject(rechazo) : undefined))
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    const antes = llamadasAlListado().length

    await usuario.click(within(fila('13')).getByRole('button', { name: /^Volver a pedir/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Solo una orden parcial puede volver a pedirse por lo que le faltó.')
    await waitFor(() => expect(llamadasAlListado().length).toBeGreaterThan(antes))
    expect(screen.queryByTestId('sonda-nueva')).not.toBeInTheDocument()
  })

  describe('el error de la acción se limpia al cambiar la vista', () => {
    const MENSAJE = 'Solo una orden parcial puede volver a pedirse por lo que le faltó.'

    async function mostrarErrorDeFaltantes(paginaDelListado: PaginaDeOrdenesDeCompra = paginaConUnaDeCadaEstado()) {
      const rechazo = await errorDeApi(409, 'orden_compra_no_parcial', 'mensaje técnico')
      mockearRutasBase((ruta) => {
        if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(paginaDelListado)
        if (ruta === '/ordenes-compra/2/faltantes') return Promise.reject(rechazo)
        return undefined
      })
      const usuario = userEvent.setup()
      renderPantalla()
      await screen.findByText('12')
      await usuario.click(within(fila('13')).getByRole('button', { name: /^Volver a pedir/ }))
      expect(await screen.findByRole('alert')).toHaveTextContent(MENSAJE)
      return usuario
    }

    it('un filtro nuevo lo limpia', async () => {
      const usuario = await mostrarErrorDeFaltantes()
      await usuario.selectOptions(screen.getByLabelText('Estado'), 'Parcial')
      await waitFor(() => expect(screen.queryByText(MENSAJE)).not.toBeInTheDocument())
    })

    it('un orden nuevo lo limpia', async () => {
      const usuario = await mostrarErrorDeFaltantes()
      await usuario.click(screen.getByRole('button', { name: /^Número/ }))
      await waitFor(() => expect(screen.queryByText(MENSAJE)).not.toBeInTheDocument())
    })

    it('cambiar de página lo limpia', async () => {
      const usuario = await mostrarErrorDeFaltantes({ ...paginaConUnaDeCadaEstado(), total: 60 })
      await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
      await waitFor(() => expect(screen.queryByText(MENSAJE)).not.toBeInTheDocument())
    })
  })

  it('dos clics en el mismo instante piden los faltantes una sola vez', async () => {
    let resolver: (v: PrecargaDeOrdenFaltante) => void = () => {}
    mockearParcial((ruta) =>
      ruta === '/ordenes-compra/2/faltantes' ? new Promise<PrecargaDeOrdenFaltante>((resolve) => (resolver = resolve)) : undefined,
    )
    renderPantalla()
    await screen.findByText('12')
    const boton = within(fila('13')).getByRole('button', { name: /^Volver a pedir/ })

    // Dos activaciones antes de que React vuelva a pintar: solo la guarda síncrona puede detener la segunda.
    act(() => {
      fireEvent.click(boton)
      fireEvent.click(boton)
    })
    expect(apiGetMock.mock.calls.filter((c) => c[0] === '/ordenes-compra/2/faltantes')).toHaveLength(1)
    await act(async () => {
      resolver(faltantesFixture())
    })
    await screen.findByTestId('sonda-nueva')
  })
})

describe('OrdenesDeCompra — vincular compras', () => {
  const vinculables = [
    { id: 70, numeroExterno: '0001-00000042', tipoComprobante: 'FA', fechaComprobante: '2026-08-10', estado: 'Confirmada', total: 900 },
    { id: 71, numeroExterno: '0001-00000043', tipoComprobante: 'FA', fechaComprobante: '2026-08-11', estado: 'Confirmada', total: 600.5 },
  ]

  function mockearVinculables(pagina: PaginaDeOrdenesDeCompra = paginaConUnaDeCadaEstado()) {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(pagina)
      if (ruta === '/ordenes-compra/1/compras-vinculables') return Promise.resolve(vinculables)
      return undefined
    })
  }

  it('abre el modal de la orden, vincula las compras elegidas, avisa en plural y relee el listado', async () => {
    mockearVinculables()
    apiPostMock.mockResolvedValue({ idOrdenCompra: 1, idsCompra: [70, 71], estadoDeLaOrden: 'recibida' })
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    const lecturasAntes = llamadasAlListado().length
    render(<Toaster />)

    await usuario.click(within(fila('12')).getByRole('button', { name: 'Vincular compras a la orden 12' }))
    const modal = await screen.findByRole('dialog', { name: 'Vincular compras a la orden 12' })
    await usuario.click(await within(modal).findByRole('checkbox', { name: 'Elegir la compra FA 0001-00000042' }))
    await usuario.click(within(modal).getByRole('checkbox', { name: 'Elegir la compra FA 0001-00000043' }))
    expect(within(modal).getByText('Total de la orden').closest('tr')).toHaveTextContent('$ 1.500,50')
    await usuario.click(within(modal).getByRole('button', { name: 'Vincular' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(apiPostMock).toHaveBeenCalledWith('/ordenes-compra/1/vincular-compras', { idsCompra: [70, 71] })
    expect(await screen.findByText('2 compras vinculadas')).toBeInTheDocument()
    await waitFor(() => expect(llamadasAlListado().length).toBeGreaterThan(lecturasAntes))
  })

  it('una sola compra avisa en singular', async () => {
    mockearVinculables()
    apiPostMock.mockResolvedValue({ idOrdenCompra: 1, idsCompra: [70], estadoDeLaOrden: 'parcial' })
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    render(<Toaster />)

    await usuario.click(within(fila('12')).getByRole('button', { name: 'Vincular compras a la orden 12' }))
    const modal = await screen.findByRole('dialog', { name: 'Vincular compras a la orden 12' })
    await usuario.click(await within(modal).findByRole('checkbox', { name: 'Elegir la compra FA 0001-00000042' }))
    await usuario.click(within(modal).getByRole('button', { name: 'Vincular' }))

    expect(await screen.findByText('Compra vinculada')).toBeInTheDocument()
  })

  it('una acción inerte no abre el modal', async () => {
    mockearVinculables()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('15')).getByRole('button', { name: /^Vincular compras a la orden 15/ }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('quien no escribe no ve la acción', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearVinculables()
    renderPantalla()
    await screen.findByText('12')

    expect(screen.queryByRole('button', { name: /^Vincular compras/ })).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — ver compras', () => {
  function mockearCompras(compras: CompraLigadaAOrden[] = comprasFixture()) {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(paginaConUnaDeCadaEstado())
      if (ruta === '/ordenes-compra/2/compras') return Promise.resolve(compras)
      return undefined
    })
  }

  const numerosDelModal = () =>
    within(screen.getByRole('dialog'))
      .getAllByRole('row')
      .slice(1)
      .map((f) => within(f).getAllByRole('cell')[0].textContent)

  it('lista las compras con número, fecha, estado y total', async () => {
    mockearCompras()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('13')).getByRole('button', { name: 'Ver compras de la orden 13' }))

    const modal = await screen.findByRole('dialog', { name: 'Compras de la orden 13' })
    await within(modal).findByText('A-0002')
    const celdas = within(within(modal).getAllByRole('row')[1]).getAllByRole('cell').map((c) => c.textContent)
    expect(celdas.slice(0, 4)).toEqual(['A-0002', '10/08/2026', 'Confirmada', '$ 900,00'])
    expect(within(modal).getByRole('link', { name: 'Ver compra A-0002 en una pestaña nueva' })).toHaveAttribute('href', '/compras/70')
  })

  it.each([
    ['Número', ['A-0001', 'A-0002', 'A-0003']],
    ['Fecha', ['A-0003', 'A-0001', 'A-0002']],
    ['Estado', ['A-0002', 'A-0003', 'A-0001']],
    ['Total', ['A-0001', 'A-0003', 'A-0002']],
  ])('cada columna de datos ordena con su propio criterio: %s', async (titulo, esperadoAscendente) => {
    mockearCompras(comprasConOrdenesDistintas())
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    await usuario.click(within(fila('13')).getByRole('button', { name: 'Ver compras de la orden 13' }))
    const modal = await screen.findByRole('dialog')
    await within(modal).findByText('A-0002')

    await usuario.click(within(modal).getByRole('button', { name: new RegExp(`^${titulo}`) }))
    expect(numerosDelModal()).toEqual(esperadoAscendente)
    await usuario.click(within(modal).getByRole('button', { name: new RegExp(`^${titulo}`) }))
    expect(numerosDelModal()).toEqual([...esperadoAscendente].reverse())
  })

  it('Escape cierra el modal y el foco vuelve al botón que lo abrió', async () => {
    mockearCompras()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    const disparador = within(fila('13')).getByRole('button', { name: 'Ver compras de la orden 13' })
    await usuario.click(disparador)
    await screen.findByRole('dialog')

    await usuario.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(disparador).toHaveFocus()
  })

  it('un Vendedor ve las compras sin la columna de total', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(paginaConUnaDeCadaEstado())
      if (ruta === '/ordenes-compra/2/compras') return Promise.resolve(comprasFixture().map((c) => ({ ...c, total: null })))
      return undefined
    })
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('13')).getByRole('button', { name: 'Ver compras de la orden 13' }))

    const modal = await screen.findByRole('dialog')
    await within(modal).findByText('A-0002')
    expect(within(modal).queryByRole('button', { name: /^Total/ })).not.toBeInTheDocument()
  })

  it('un fallo de lectura se muestra dentro del modal', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(paginaConUnaDeCadaEstado())
      if (ruta === '/ordenes-compra/2/compras') return Promise.reject(new Error('caída'))
      return undefined
    })
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')

    await usuario.click(within(fila('13')).getByRole('button', { name: 'Ver compras de la orden 13' }))

    expect(await within(await screen.findByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'No se pudieron cargar las compras de la orden.',
    )
  })
})

describe('OrdenesDeCompra — desvincular una compra', () => {
  async function abrirCompras(usuario: ReturnType<typeof userEvent.setup>) {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/ordenes-compra?')) return Promise.resolve(paginaConUnaDeCadaEstado())
      if (ruta === '/ordenes-compra/2/compras') return Promise.resolve(comprasFixture())
      return undefined
    })
    renderPantalla()
    await screen.findByText('12')
    await usuario.click(within(fila('13')).getByRole('button', { name: 'Ver compras de la orden 13' }))
    const modal = await screen.findByRole('dialog', { name: 'Compras de la orden 13' })
    await within(modal).findByText('A-0002')
    return modal
  }
  const lecturasDelListado = () => apiGetMock.mock.calls.filter(([ruta]) => (ruta as string).startsWith('/ordenes-compra?')).length
  const lecturasDeCompras = () => apiGetMock.mock.calls.filter(([ruta]) => ruta === '/ordenes-compra/2/compras').length

  it('pide confirmación, saca la fila, avisa y refresca el listado; una anulada no ofrece desvincular', async () => {
    const usuario = userEvent.setup()
    apiPostMock.mockResolvedValue({ idOrdenCompra: 2, idCompra: 70, estadoDeLaOrden: 'Pendiente' })
    render(<Toaster />)
    const modal = await abrirCompras(usuario)
    expect(within(modal).queryByRole('button', { name: 'Desvincular compra A-0001' })).not.toBeInTheDocument()
    const antes = lecturasDelListado()

    await usuario.click(within(modal).getByRole('button', { name: 'Desvincular compra A-0002' }))
    const dialogo = await screen.findByRole('alertdialog', { name: 'Desvincular compra' })
    expect(dialogo).toHaveTextContent('¿Desvincular la compra A-0002 de la orden?')
    expect(apiPostMock).not.toHaveBeenCalled()
    await usuario.dblClick(within(dialogo).getByRole('button', { name: 'Desvincular' }))

    await waitFor(() => expect(within(modal).queryByText('A-0002')).not.toBeInTheDocument())
    expect(apiPostMock.mock.calls).toEqual([['/ordenes-compra/2/desvincular-compra', { idCompra: 70 }]])
    expect(within(modal).getByText('A-0001')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(await screen.findByText('Compra desvinculada')).toBeInTheDocument()
    expect(lecturasDelListado()).toBe(antes + 1)
  })

  it('Cancelar no desvincula', async () => {
    const usuario = userEvent.setup()
    const modal = await abrirCompras(usuario)
    await usuario.click(within(modal).getByRole('button', { name: 'Desvincular compra A-0002' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(within(modal).getByText('A-0002')).toBeInTheDocument()
  })

  it('un rechazo se muestra en el diálogo y relee las compras', async () => {
    const usuario = userEvent.setup()
    const modal = await abrirCompras(usuario)
    apiPostMock.mockRejectedValue(await errorDeApi(409, 'compra_no_vinculada', 'La compra A-0002 (#70) ya no está vinculada a esta orden de compra.'))
    const antes = lecturasDeCompras()
    await usuario.click(within(modal).getByRole('button', { name: 'Desvincular compra A-0002' }))
    const dialogo = await screen.findByRole('alertdialog')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Desvincular' }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('ya no está vinculada')
    expect(lecturasDeCompras()).toBe(antes + 1)
  })

  it('quien no escribe no ve el botón', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    const modal = await abrirCompras(userEvent.setup())
    expect(within(modal).queryByRole('button', { name: /^Desvincular/ })).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — anular', () => {
  async function abrirAnulacion(usuario: ReturnType<typeof userEvent.setup>, pagina: PaginaDeOrdenesDeCompra = paginaConUnaDeCadaEstado()) {
    mockearRutasBase((ruta) => (ruta.startsWith('/ordenes-compra?') ? Promise.resolve(pagina) : undefined))
    renderPantalla()
    await screen.findByText('12')
    await usuario.click(within(fila('12')).getByRole('button', { name: 'Anular orden 12' }))
    return screen.findByRole('alertdialog')
  }

  it('pide confirmación en un alertdialog con el foco en Cancelar, y Cancelar no anula', async () => {
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)

    expect(within(dialogo).getByText(/Vas a anular la orden/)).toHaveTextContent('Vas a anular la orden 12 de Proveedor Uno SA.')
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toHaveFocus()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('confirmar anula la orden, avisa, vuelve a leer el listado y cierra el diálogo', async () => {
    apiPostMock.mockResolvedValue({})
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)
    const antes = llamadasAlListado().length

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(apiPostMock.mock.calls[0][0]).toBe('/ordenes-compra/1/anular')
    expect(llamadasAlListado().length).toBeGreaterThan(antes)
    expect(screen.getByRole('status')).toHaveTextContent('Orden anulada.')
  })

  it('un 409 por una orden que ya no está pendiente muestra el mensaje del servidor, relee el listado y deja solo cancelar', async () => {
    apiPostMock.mockRejectedValue(await errorDeApi(409, 'orden_compra_con_recepciones', 'Solo una orden de compra pendiente puede anularse.'))
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)
    const antes = llamadasAlListado().length

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('Solo una orden de compra pendiente puede anularse.')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    await waitFor(() => expect(llamadasAlListado().length).toBeGreaterThan(antes))
    expect(within(dialogo).getByRole('button', { name: 'Anular orden' })).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toBeEnabled()
  })

  it('un 409 de una pendiente con un comprobante en borrador muestra el mensaje del servidor, no que ya no está pendiente', async () => {
    const mensaje = 'La orden de compra tiene un comprobante ligado todavía en borrador.'
    apiPostMock.mockRejectedValue(await errorDeApi(409, 'orden_compra_con_recepciones', mensaje))
    const usuario = userEvent.setup()
    const pagina = paginaFixture({ items: [ordenFixture({ id: 1, numero: 12, estadoOc: 'Pendiente', cantidadDeCompras: 1 })] })
    const dialogo = await abrirAnulacion(usuario, pagina)

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    const alerta = await within(dialogo).findByRole('alert')
    expect(alerta).toHaveTextContent(mensaje)
    expect(alerta).not.toHaveTextContent('ya no está pendiente')
  })

  it('un 404 dice que la orden ya no existe, relee el listado y deja solo cancelar', async () => {
    apiPostMock.mockRejectedValue(await errorDeApi(404, 'no_encontrado', 'No existe la orden de compra 1.'))
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)
    const antes = llamadasAlListado().length

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('La orden de compra ya no existe.')
    await waitFor(() => expect(llamadasAlListado().length).toBeGreaterThan(antes))
    expect(within(dialogo).getByRole('button', { name: 'Anular orden' })).toBeDisabled()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('un fallo que no es 404 ni 409 deja el diálogo para reintentar', async () => {
    apiPostMock.mockRejectedValue(new Error('caída'))
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('No se pudo anular la orden de compra.')
    expect(within(dialogo).getByRole('button', { name: 'Anular orden' })).toBeEnabled()
  })

  it('dos clics en el mismo instante anulan una sola vez', async () => {
    let resolver: (v: unknown) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolver = resolve)))
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)
    const confirmar = within(dialogo).getByRole('button', { name: 'Anular orden' })

    // Dos activaciones antes de que React vuelva a pintar. Cada guarda se prueba por separado: la del modal en
    // ModalDeAnulacionDeOrden.test.tsx y la de la pantalla en OrdenesDeCompra.reentrada.test.tsx.
    act(() => {
      fireEvent.click(confirmar)
      fireEvent.click(confirmar)
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(within(dialogo).getByRole('button', { name: 'Anulando…' })).toBeDisabled()
    await act(async () => {
      resolver({})
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('mientras la anulación está en vuelo ninguna acción de fila responde', async () => {
    let resolver: (v: unknown) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolver = resolve)))
    const usuario = userEvent.setup()
    const dialogo = await abrirAnulacion(usuario)

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular orden' }))

    for (const boton of within(fila('13')).getAllByRole('button')) expect(boton).toHaveAttribute('aria-disabled', 'true')
    await act(async () => {
      resolver({})
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })
})

describe('OrdenesDeCompra — role gating (mismo gate que /compras: Politicas.OperacionDePos)', () => {
  it('un Vendedor llega a /ordenes-compra', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase()
    renderPantallaProtegida()

    await screen.findByText('12')
    expect(screen.queryByText('Inicio (redirigido)')).not.toBeInTheDocument()
  })
})

describe('OrdenesDeCompra — orden recurrente', () => {
  const lote = { id: 5, desde: '2026-12-07', hasta: '2026-12-31', dias: [3, 1], nombreProveedor: 'Proveedor Uno SA' }

  it('el Admin ve "Orden recurrente" antes de "Nueva orden de compra" y un Vendedor no la ve', async () => {
    mockearRutasBase()
    renderPantalla()
    await screen.findByText('12')

    const botones = within(screen.getByRole('navigation')).getAllByRole('button').map((b) => b.textContent)
    expect(botones.indexOf('Orden recurrente')).toBeGreaterThanOrEqual(0)
    expect(botones.indexOf('Orden recurrente')).toBeLessThan(botones.indexOf('Nueva orden de compra'))
  })

  it('un Vendedor no ve "Orden recurrente"', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase()
    renderPantalla()
    await screen.findByText('12')

    expect(screen.queryByRole('button', { name: 'Orden recurrente' })).not.toBeInTheDocument()
  })

  it('abre el modal y, al crearse el lote, lo cierra, avisa con la cantidad y vuelve a pedir el listado', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/ordenes-compra']}>
        <OrdenesDeCompra />
        <Toaster />
      </MemoryRouter>,
    )
    await screen.findByText('12')
    const antes = llamadasAlListado().length

    await usuario.click(screen.getByRole('button', { name: 'Orden recurrente' }))
    await usuario.click(screen.getByRole('button', { name: 'Crear lote de prueba' }))

    expect(screen.queryByRole('dialog', { name: 'Orden recurrente (prueba)' })).not.toBeInTheDocument()
    expect(await screen.findByText('Se crearon 2 órdenes')).toBeInTheDocument()
    await waitFor(() => expect(llamadasAlListado().length).toBeGreaterThan(antes))
  })

  it('cancelar el modal no refresca ni avisa', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla()
    await screen.findByText('12')
    const antes = llamadasAlListado().length

    await usuario.click(screen.getByRole('button', { name: 'Orden recurrente' }))
    await usuario.click(screen.getByRole('button', { name: 'Cerrar lote de prueba' }))

    expect(screen.queryByRole('dialog', { name: 'Orden recurrente (prueba)' })).not.toBeInTheDocument()
    expect(llamadasAlListado()).toHaveLength(antes)
  })

  it('una orden de un lote lleva el ícono con proveedor, días en orden y fecha final', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?') ? Promise.resolve(paginaFixture({ items: [ordenFixture({ idLoteRecurrente: 5, lote })] })) : undefined,
    )
    renderPantalla()
    await screen.findByText('12')

    const icono = within(fila('12')).getByRole('img', { name: 'Recurrente · Proveedor Uno SA, lun, mié hasta 31/12/2026' })
    expect(icono).toHaveAttribute('title', 'Recurrente · Proveedor Uno SA, lun, mié hasta 31/12/2026')
    expect(icono.getAttribute('title')).not.toMatch(/pestaña nueva/i)
  })

  it('sin nombre de proveedor el tooltip lo omite', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/ordenes-compra?')
        ? Promise.resolve(paginaFixture({ items: [ordenFixture({ idLoteRecurrente: 5, lote: { ...lote, nombreProveedor: null } })] }))
        : undefined,
    )
    renderPantalla()
    await screen.findByText('12')

    expect(within(fila('12')).getByRole('img', { name: 'Recurrente · lun, mié hasta 31/12/2026' })).toBeInTheDocument()
  })

  it('una orden común no lleva el ícono', async () => {
    mockearRutasBase()
    renderPantalla()
    await screen.findByText('12')

    expect(within(fila('12')).queryByRole('img', { name: /Recurrente/ })).not.toBeInTheDocument()
  })
})
