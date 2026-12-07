import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Proveedores } from './Proveedores'
import { ErrorApi } from '../api/cliente'
import type { PaginaDeProveedores, ProveedorDeGrilla } from '../api/proveedores'
import type { CompraListada } from '../api/tipos'
import { Toaster } from '../toasts/Toaster'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', () => ({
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

function proveedor(sobrescribir: Partial<ProveedorDeGrilla> = {}): ProveedorDeGrilla {
  return {
    id: 1,
    razonSocial: 'Distribuidora Norte SRL',
    nombreFantasia: 'Norte',
    cuit: '30-70897654-3',
    idCondicionFiscal: 1,
    domicilio: null,
    telefono: '0230 444-1290',
    email: 'ventas@norte.test',
    vendedor: null,
    celularVendedor: null,
    supervisor: null,
    celularSupervisor: null,
    margen: 28,
    observaciones: null,
    activo: true,
    idEmpresa: null,
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
    saldo: 262380.5,
    pedidos: { cualquierDia: false, demoraDias: 1, dias: [{ diaPedido: 1, diaEntrega: 2 }, { diaPedido: 4, diaEntrega: 5 }] },
    enUso: true,
    ...sobrescribir,
  }
}

const AFAVOR = proveedor({ id: 2, razonSocial: 'Lácteos del Sur SA', nombreFantasia: null, saldo: -12500, enUso: true })
const EN_CERO = proveedor({
  id: 3,
  razonSocial: 'Limpieza Total',
  nombreFantasia: null,
  cuit: null,
  margen: null,
  saldo: 0,
  pedidos: { cualquierDia: true, demoraDias: 0, dias: [] },
  enUso: false,
})

function pagina(items: ProveedorDeGrilla[]): PaginaDeProveedores {
  // Totales de todas las páginas: a propósito no son la suma de las filas visibles.
  return { items, total: items.length, pagina: 1, tamanio: 25, totalDebo: 900000, totalAFavor: 15000 }
}

function compra(sobrescribir: Partial<CompraListada> = {}): CompraListada {
  return {
    id: 40,
    numeroExterno: '0003-00000040',
    fechaComprobante: '2026-11-02',
    saldoPendiente: 1500,
    ...sobrescribir,
  } as CompraListada
}

const EMPRESA = { id: 1, razonSocial: 'Empresa Demo SA' }

/** Catálogos del modal de pago. `opciones` imita al servidor, que solo ofrece proveedores activos. */
function catalogoDelPago(ruta: string, opciones: ProveedorDeGrilla[] = [proveedor()]): Promise<unknown> | null {
  if (ruta === '/empresas') return Promise.resolve([EMPRESA])
  if (ruta === '/puntos-venta') return Promise.resolve([{ id: 7, idEmpresa: 1, nombre: 'Local Centro' }])
  if (ruta === '/catalogos/medios-pago') {
    return Promise.resolve([{ id: 1, nombre: 'Efectivo', activo: true, comportamiento: 'Efectivo', requiereReferencia: false }])
  }
  if (ruta === '/catalogos/areas') return Promise.resolve([{ id: 3, nombre: 'General', activo: true, orden: 1 }])
  if (ruta === '/proveedores/opciones') return Promise.resolve(opciones)
  if (ruta.startsWith('/personal')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })

  return null
}

function responder(compras: CompraListada[] = [], items = [proveedor(), AFAVOR, EN_CERO], opciones?: ProveedorDeGrilla[]) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/compras?')) return Promise.resolve({ items: compras, total: compras.length, pagina: 1, tamanio: 200 })
    const catalogo = catalogoDelPago(ruta, opciones)
    if (catalogo) return catalogo
    if (ruta.startsWith('/proveedores')) return Promise.resolve(pagina(items))

    return Promise.resolve([])
  })
}

const listados = () => rutas('/proveedores?')

function rutas(prefijo: string) {
  return apiGetMock.mock.calls.map(([ruta]) => String(ruta)).filter((r) => r.startsWith(prefijo))
}

async function renderGrilla() {
  render(
    <MemoryRouter>
      <Proveedores />
      <Toaster />
    </MemoryRouter>,
  )
  await screen.findByText('Distribuidora Norte SRL')
}

function fila(razonSocial: string) {
  return within(screen.getByRole('row', { name: new RegExp(razonSocial) }))
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPostMock.mockResolvedValue({ id: 9 })
})

describe('Proveedores — filas y totales', () => {
  it('cada fila muestra razón y fantasía, CUIT, pedido, margen, saldo y estado; sin teléfono ni email', async () => {
    responder()
    await renderGrilla()

    const celdas = (razon: string) => fila(razon).getAllByRole('cell').slice(0, 6).map((c) => c.textContent)

    expect(celdas('Distribuidora')).toEqual(
      ['Distribuidora Norte SRLNorte', '30-70897654-3', 'Lu→Ma · Ju→Vi', '28 %', '$ 262.380,50', 'Activo'],
    )
    expect(celdas('Limpieza')).toEqual(
      ['Limpieza Total', '—', 'Cualquier día · entrega en el día', '—', '$ 0,00', 'Activo'],
    )
    expect(fila('Lácteos').getByRole('cell', { name: '−$ 12.500,00' })).toHaveClass('text-info-emphasis')
    expect(fila('Distribuidora').getByRole('cell', { name: '$ 262.380,50' })).toHaveClass('text-warning-emphasis')
    expect(screen.queryByText('0230 444-1290')).toBeNull()
    expect(screen.queryByText('ventas@norte.test')).toBeNull()
  })

  it('sin saldos a favor, la fila de totales no muestra un cero con signo menos', async () => {
    apiGetMock.mockImplementation((ruta: string) =>
      Promise.resolve(ruta.startsWith('/proveedores?') ? { ...pagina([proveedor()]), totalAFavor: 0 } : []),
    )
    await renderGrilla()

    expect(screen.getByRole('row', { name: /^Totales/ })).not.toHaveTextContent('−')
  })

  it('la fila de totales muestra lo que se debe y lo a favor que manda el servidor', async () => {
    responder()
    await renderGrilla()

    const totales = within(screen.getByRole('row', { name: /^Totales/ }))

    expect(totales.getByText('$ 900.000,00')).toHaveClass('text-warning-emphasis')
    expect(totales.getByText('−$ 15.000,00')).toHaveClass('text-info-emphasis')
  })
})

describe('Proveedores — acciones de fila', () => {
  it('la cuenta corriente se abre en una pestaña nueva', async () => {
    responder()
    await renderGrilla()

    const enlace = screen.getByRole('link', { name: 'Cuenta corriente de Distribuidora Norte SRL' })

    expect(enlace).toHaveAttribute('href', '/proveedores/1/cuenta-corriente')
    expect(enlace).toHaveAttribute('target', '_blank')
  })

  it.each([
    ['Lácteos del Sur SA', 'Tiene saldo a favor'],
    ['Limpieza Total', 'No le debés nada'],
  ])('a %s no se le puede pagar: %s', async (razon, motivo) => {
    const usuario = userEvent.setup()
    responder([compra()])
    await renderGrilla()
    const boton = screen.getByRole('button', { name: `Pagar a ${razon} (${motivo})` })

    await usuario.click(boton)

    expect(boton).toHaveAttribute('aria-disabled', 'true')
    expect(boton).toHaveAttribute('title', motivo)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(rutas('/compras')).toEqual([])
  })

  it('un proveedor en uso no se puede eliminar y dice por qué', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const boton = screen.getByRole('button', { name: 'Eliminar Distribuidora Norte SRL (Está en uso: desactivalo)' })

    await usuario.click(boton)

    expect(boton).toHaveAttribute('aria-disabled', 'true')
    expect(boton).toHaveAttribute('title', 'Está en uso: desactivalo')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Eliminar Limpieza Total' })).not.toHaveAttribute('aria-disabled')
  })
})

const PAGAR = 'Pagar a Distribuidora Norte SRL'

/** Abre el pago y espera a los datos del modal: el modal se ve antes de que lleguen sus catálogos. */
async function abrirPago(usuario: ReturnType<typeof userEvent.setup>) {
  await usuario.click(screen.getByRole('button', { name: PAGAR }))
  const dialogo = await screen.findByRole('dialog', { name: 'Nuevo pago' })
  await within(dialogo).findByRole('option', { name: 'Efectivo' })

  return dialogo
}

async function registrar(usuario: ReturnType<typeof userEvent.setup>, dialogo: HTMLElement) {
  await usuario.selectOptions(within(dialogo).getByLabelText('Medio de la línea 1'), 'Efectivo')
  await usuario.type(within(dialogo).getByLabelText('Importe de la línea 1'), '100')
  await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))
}

describe('Proveedores — pagar desde la grilla', () => {
  it('abre el alta de pago con la categoría Proveedor, ese proveedor y sus compras pendientes', async () => {
    const usuario = userEvent.setup()
    responder([compra(), compra({ id: 41, numeroExterno: '0003-00000041', saldoPendiente: 900 })])
    await renderGrilla()

    const dialogo = await abrirPago(usuario)

    expect(within(dialogo).getByLabelText('Categoría')).toHaveValue('Proveedor')
    expect(within(dialogo).getByLabelText('Proveedor')).toHaveValue('1')
    expect(within(dialogo).getByLabelText('Empresa')).toHaveValue('1')
    expect(await within(dialogo).findByRole('checkbox', { name: 'Aplicar a la compra 0003-00000040' })).toBeInTheDocument()
    expect(within(dialogo).getByRole('checkbox', { name: 'Aplicar a la compra 0003-00000041' })).toBeInTheDocument()
    const consulta = new URLSearchParams(rutas('/compras')[0].split('?')[1])
    expect(consulta.get('idProveedor')).toBe('1')
    expect(consulta.get('estadoPago')).toBe('pendiente')
  })

  it('el modal vive fuera del contenedor de la pantalla y trae su propia clase de estilos', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const pantalla = screen.getByRole('table').closest('.ws-gestion')

    const dialogo = await abrirPago(usuario)

    expect(pantalla).not.toBeNull()
    expect(pantalla).not.toContainElement(dialogo)
    expect(dialogo).toHaveClass('ws-gestion')
  })

  it('una deuda sin compras pendientes se paga: viaja el proveedor sin aplicaciones y se relee el listado', async () => {
    const usuario = userEvent.setup()
    responder([])
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    const antes = listados().length

    await registrar(usuario, dialogo)

    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(apiPostMock).toHaveBeenCalledWith(
      '/pagos/administracion',
      expect.objectContaining({
        categoria: 'Proveedor',
        idProveedor: 1,
        idEmpresa: 1,
        idPuntoVenta: 7,
        idArea: 3,
        concepto: 'Pago a Norte',
      }),
    )
    expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('aplicaciones')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(listados()).toHaveLength(antes + 1))
  })

  it('a un proveedor inactivo, que el selector del servidor no ofrece, igual se lo puede pagar', async () => {
    const usuario = userEvent.setup()
    responder([], [proveedor({ activo: false })], [])
    await renderGrilla()
    const dialogo = await abrirPago(usuario)

    expect(within(dialogo).getByLabelText('Proveedor')).toHaveValue('1')
    await registrar(usuario, dialogo)

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith(
        '/pagos/administracion',
        expect.objectContaining({ idProveedor: 1, concepto: 'Pago a Norte' }),
      ),
    )
  })

  it('un rechazo del servidor se ve en el modal, que sigue abierto, sin releer el listado', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'gasto_fecha_futura', 'La fecha del pago no puede ser futura.'))
    const antes = listados().length

    await registrar(usuario, dialogo)

    expect(await within(dialogo).findByText('La fecha del pago no puede ser futura.')).toBeInTheDocument()
    expect(listados()).toHaveLength(antes)
  })

  it('un pago a proveedor con resultado incierto cierra el modal, avisa, relee y no deja reenviarlo', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    apiPostMock.mockRejectedValue(new Error('caído'))
    const antes = listados().length

    await registrar(usuario, dialogo)

    expect(await screen.findByText('No se pudo confirmar el resultado: verificá el listado antes de reintentar.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(listados()).toHaveLength(antes + 1))
    await waitFor(() => expect(screen.getByRole('button', { name: PAGAR })).not.toHaveAttribute('aria-disabled'))
    const reabierto = await abrirPago(usuario)
    expect(within(reabierto).getByLabelText('Importe de la línea 1')).toHaveValue('')
    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })

  it('si los catálogos no cargan, el motivo se ve dentro del modal', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    apiGetMock.mockImplementation(() => Promise.reject(new Error('caído')))

    await usuario.click(screen.getByRole('button', { name: PAGAR }))

    const dialogo = await screen.findByRole('dialog')
    expect(await within(dialogo).findByText('No se pudieron cargar los catálogos.')).toBeInTheDocument()
  })

  it('un pago de sueldo con resultado incierto cierra el modal, avisa hasta que se revisa y relee', async () => {
    const usuario = userEvent.setup()
    responder()
    const base = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) =>
      ruta.startsWith('/personal')
        ? Promise.resolve({ items: [{ id: 5, nombre: 'Ana' }], total: 1, pagina: 1, tamanio: 200 })
        : base(ruta),
    )
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    await usuario.selectOptions(within(dialogo).getByLabelText('Categoría'), 'Sueldos')
    await within(dialogo).findByRole('option', { name: 'Ana' })
    await usuario.selectOptions(within(dialogo).getByLabelText('Empleado'), '5')
    apiPostMock.mockRejectedValue(new Error('caído'))
    const antes = listados().length

    await registrar(usuario, dialogo)

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listados()).toHaveLength(antes + 1))
    await usuario.click(screen.getByRole('button', { name: 'Ya lo revisé' }))
    expect(screen.queryByRole('button', { name: 'Ya lo revisé' })).toBeNull()
  })
})

describe('Proveedores — foco y pantalla inerte del pago', () => {
  it.each(['Cancelar', 'Cerrar', 'Escape'])('cerrar el pago con %s devuelve el foco al botón Pagar', async (forma) => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const dialogo = await abrirPago(usuario)

    if (forma === 'Escape') await usuario.keyboard('{Escape}')
    else await usuario.click(within(dialogo).getByRole('button', { name: forma }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: PAGAR })).toHaveFocus()
  })

  it('tras pagar, la pantalla queda inerte hasta que llega el saldo releído y el foco no se pierde', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    let liberar!: (p: PaginaDeProveedores) => void
    apiGetMock.mockImplementation(() => new Promise<PaginaDeProveedores>((resolver) => (liberar = resolver)))
    const antes = listados().length

    await registrar(usuario, dialogo)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const pagar = screen.getByRole('button', { name: PAGAR })
    expect(pagar).toHaveFocus()
    expect(pagar).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeDisabled()
    expect(screen.getByLabelText('Filtrar por saldo')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Editar Distribuidora Norte SRL' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Margen' }))
    expect(listados()).toHaveLength(antes + 1)

    await act(async () => liberar(pagina([proveedor()])))

    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
    expect(screen.getByRole('button', { name: PAGAR })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('button', { name: PAGAR })).toHaveFocus()
  })

  it('si la relectura tras pagar falla, lo avisa y libera la pantalla', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    apiGetMock.mockImplementation(() => Promise.reject(new Error('caído')))

    await registrar(usuario, dialogo)

    expect(
      await screen.findByText('El pago se registró, pero no se pudo actualizar la vista. Recargá la pantalla.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
  })

  it('si el pago saca la fila de la grilla, el foco queda en la pantalla y no en <body>', async () => {
    const usuario = userEvent.setup()
    responder()
    await renderGrilla()
    const dialogo = await abrirPago(usuario)
    responder([], [EN_CERO])

    await registrar(usuario, dialogo)

    await waitFor(() => expect(screen.queryByText('Distribuidora Norte SRL')).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled())
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe('Proveedores — pago que vacía la última página', () => {
  it('sigue inerte hasta que llega la página anterior, y recién ahí acomoda el foco', async () => {
    const usuario = userEvent.setup()
    const otro = proveedor({ id: 9, razonSocial: 'Proveedor De La Página Uno' })
    let pagado = false
    let liberar!: (p: PaginaDeProveedores) => void
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/compras?')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
      const catalogo = catalogoDelPago(ruta)
      if (catalogo) return catalogo
      if (!ruta.startsWith('/proveedores')) return Promise.resolve([])
      const numero = Number(new URLSearchParams(ruta.split('?')[1]).get('pagina') ?? 1)
      if (pagado && numero === 1) return new Promise<PaginaDeProveedores>((resolver) => (liberar = resolver))
      const items = pagado ? [] : [numero === 2 ? proveedor() : otro]

      return Promise.resolve({ ...pagina(items), total: pagado ? 25 : 26, pagina: numero })
    })
    render(
      <MemoryRouter>
        <Proveedores />
        <Toaster />
      </MemoryRouter>,
    )
    await screen.findByText('Proveedor De La Página Uno')
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Distribuidora Norte SRL')
    const dialogo = await abrirPago(usuario)
    pagado = true

    await registrar(usuario, dialogo)
    await waitFor(() => expect(liberar).toBeDefined())
    await act(async () => {})

    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeDisabled()
    expect(screen.getByRole('button', { name: PAGAR })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Editar Distribuidora Norte SRL' })).toBeDisabled()

    await act(async () => liberar({ ...pagina([otro]), total: 25 }))

    expect(screen.queryByText('Distribuidora Norte SRL')).toBeNull()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
    expect(document.activeElement).not.toBe(document.body)
  })
})
