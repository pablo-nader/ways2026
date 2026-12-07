import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RefObject } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Proveedores } from './Proveedores'
import type { PaginaDeProveedores, ProveedorDeGrilla } from '../api/proveedores'
import type { CompraListada, ResultadoDePagoDeCompra } from '../api/tipos'
import { Toaster } from '../toasts/Toaster'

const apiGetMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  ErrorApi: class ErrorApiMock extends Error {},
}))

// El modal de pago tiene sus propias pruebas: acá importa con qué compra se abre y qué hace la grilla al pagar. El
// doble se monta sobre el `Modal` real, que es quien restaura el foco al cerrar.
vi.mock('../componentes/ModalDePagoDeCompra', async () => {
  const { Modal } = await import('../componentes/Modal')

  return {
    ModalDePagoDeCompra: (props: {
      idCompra: number
      etiquetaDeLaCompra: string
      saldoPendiente: number
      focoDeReserva?: RefObject<HTMLElement | null>
      onCerrar: () => void
      onPagado: (resultado: ResultadoDePagoDeCompra) => void
    }) => (
      <Modal titulo="pago de compra" focoDeReserva={props.focoDeReserva} onCerrar={props.onCerrar}>
        {`${props.idCompra} · ${props.etiquetaDeLaCompra} · ${props.saldoPendiente}`}
        <button type="button" onClick={() => props.onPagado({ pago: null } as unknown as ResultadoDePagoDeCompra)}>
          Registrar pago
        </button>
      </Modal>
    ),
  }
})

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

function responder(compras: CompraListada[] = [], items = [proveedor(), AFAVOR, EN_CERO]) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/compras?')) return Promise.resolve({ items: compras, total: compras.length, pagina: 1, tamanio: 200 })
    if (ruta.startsWith('/proveedores')) return Promise.resolve(pagina(items))

    return Promise.resolve([])
  })
}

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

describe('Proveedores — pagar desde la grilla', () => {
  const PAGAR = 'Pagar a Distribuidora Norte SRL'

  it('pide las compras confirmadas pendientes de ese proveedor y con una sola abre directo su pago', async () => {
    const usuario = userEvent.setup()
    responder([compra()])
    await renderGrilla()

    await usuario.click(screen.getByRole('button', { name: PAGAR }))

    expect(await screen.findByRole('dialog', { name: 'pago de compra' })).toHaveTextContent('40 · 0003-00000040 · 1500')
    const consulta = new URLSearchParams(rutas('/compras')[0].split('?')[1])
    expect(consulta.get('idProveedor')).toBe('1')
    expect(consulta.get('estado')).toBe('Confirmada')
    expect(consulta.get('estadoPago')).toBe('pendiente')
  })

  it('con varias compras pendientes deja elegir cuál pagar, en una grilla ordenable', async () => {
    const usuario = userEvent.setup()
    responder([compra(), compra({ id: 41, numeroExterno: '0003-00000041', saldoPendiente: 900 })])
    await renderGrilla()

    await usuario.click(screen.getByRole('button', { name: PAGAR }))
    const dialogo = within(await screen.findByRole('dialog', { name: 'Pagar a Distribuidora Norte SRL' }))
    await dialogo.findByRole('table')
    for (const th of dialogo.getAllByRole('columnheader').slice(0, -1)) {
      expect(within(th).getByRole('button')).toBeInTheDocument()
    }
    const comprobantes = () => dialogo.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)
    const pendiente = () => dialogo.getByRole('columnheader', { name: 'Pendiente' })
    expect(comprobantes()).toEqual(['0003-00000040', '0003-00000041'])

    await usuario.click(within(pendiente()).getByRole('button'))
    expect(pendiente()).toHaveAttribute('aria-sort', 'ascending')
    expect(comprobantes()).toEqual(['0003-00000041', '0003-00000040'])

    await usuario.click(within(pendiente()).getByRole('button'))
    expect(pendiente()).toHaveAttribute('aria-sort', 'descending')
    expect(comprobantes()).toEqual(['0003-00000040', '0003-00000041'])
    await usuario.click(dialogo.getByRole('button', { name: 'Pagar la compra 0003-00000041' }))

    expect(screen.getByRole('dialog', { name: 'pago de compra' })).toHaveTextContent('41 · 0003-00000041 · 900')
  })

  it('con deuda pero sin compras pendientes lo avisa en vez de abrir un pago', async () => {
    const usuario = userEvent.setup()
    responder([])
    await renderGrilla()

    await usuario.click(screen.getByRole('button', { name: PAGAR }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No tiene compras pendientes de pago.')
    expect(screen.queryByRole('dialog', { name: 'pago de compra' })).toBeNull()
  })

  it('un pago registrado cierra el modal, avisa y vuelve a pedir el listado para releer el saldo', async () => {
    const usuario = userEvent.setup()
    responder([compra()])
    await renderGrilla()
    await usuario.click(screen.getByRole('button', { name: PAGAR }))
    await screen.findByRole('dialog', { name: 'pago de compra' })
    const antes = rutas('/proveedores').length

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByRole('status')).not.toBeEmptyDOMElement()
    await waitFor(() => expect(rutas('/proveedores')).toHaveLength(antes + 1))
  })
})

describe('Proveedores — foco y pantalla inerte del pago', () => {
  const PAGAR = 'Pagar a Distribuidora Norte SRL'
  const dos = () => [compra(), compra({ id: 41, numeroExterno: '0003-00000041', saldoPendiente: 900 })]

  async function abrirPago(usuario: ReturnType<typeof userEvent.setup>) {
    await usuario.click(screen.getByRole('button', { name: PAGAR }))
  }

  it.each([
    ['el selector con la ×', dos, 'Pagar a Distribuidora Norte SRL', 'cerrar'],
    ['el selector con Escape', dos, 'Pagar a Distribuidora Norte SRL', 'escape'],
    ['el pago con la ×', () => [compra()], 'pago de compra', 'cerrar'],
    ['el pago con Escape', () => [compra()], 'pago de compra', 'escape'],
  ])('cerrar %s devuelve el foco al botón Pagar', async (_caso, compras, titulo, forma) => {
    const usuario = userEvent.setup()
    responder(compras())
    await renderGrilla()
    await abrirPago(usuario)
    const dialogo = await screen.findByRole('dialog', { name: titulo })

    if (forma === 'escape') await usuario.keyboard('{Escape}')
    else await usuario.click(within(dialogo).getByRole('button', { name: 'Cerrar' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: PAGAR })).toHaveFocus()
  })

  it('tras pagar, la pantalla queda inerte hasta que llega el saldo releído y el foco no se pierde', async () => {
    const usuario = userEvent.setup()
    responder([compra()])
    await renderGrilla()
    await abrirPago(usuario)
    await screen.findByRole('dialog', { name: 'pago de compra' })
    let liberar!: (p: PaginaDeProveedores) => void
    apiGetMock.mockImplementation(() => new Promise<PaginaDeProveedores>((resolver) => (liberar = resolver)))
    const antes = rutas('/proveedores').length

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    const pagar = screen.getByRole('button', { name: PAGAR })
    expect(pagar).toHaveFocus()
    expect(pagar).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeDisabled()
    expect(screen.getByLabelText('Filtrar por saldo')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Editar Distribuidora Norte SRL' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Margen' }))
    expect(rutas('/proveedores')).toHaveLength(antes + 1)

    await act(async () => liberar(pagina([proveedor()])))

    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
    expect(screen.getByRole('button', { name: PAGAR })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('button', { name: PAGAR })).toHaveFocus()
  })

  it('si la relectura tras pagar falla, lo avisa y libera la pantalla', async () => {
    const usuario = userEvent.setup()
    responder([compra()])
    await renderGrilla()
    await abrirPago(usuario)
    await screen.findByRole('dialog', { name: 'pago de compra' })
    apiGetMock.mockImplementation(() => Promise.reject(new Error('caído')))

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    expect(
      await screen.findByText('El pago se registró, pero no se pudo actualizar la vista. Recargá la pantalla.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
  })

  it('si el pago saca la fila de la grilla, el foco queda en la pantalla y no en <body>', async () => {
    const usuario = userEvent.setup()
    responder([compra()])
    await renderGrilla()
    await abrirPago(usuario)
    await screen.findByRole('dialog', { name: 'pago de compra' })
    responder([], [EN_CERO])

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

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
      if (ruta.startsWith('/compras?')) return Promise.resolve({ items: [compra()], total: 1, pagina: 1, tamanio: 200 })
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
    await usuario.click(screen.getByRole('button', { name: 'Pagar a Distribuidora Norte SRL' }))
    await screen.findByRole('dialog', { name: 'pago de compra' })
    pagado = true

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))
    await waitFor(() => expect(liberar).toBeDefined())
    await act(async () => {})

    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Pagar a Distribuidora Norte SRL' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Editar Distribuidora Norte SRL' })).toBeDisabled()

    await act(async () => liberar({ ...pagina([otro]), total: 25 }))

    expect(screen.queryByText('Distribuidora Norte SRL')).toBeNull()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
    expect(document.activeElement).not.toBe(document.body)
  })
})
