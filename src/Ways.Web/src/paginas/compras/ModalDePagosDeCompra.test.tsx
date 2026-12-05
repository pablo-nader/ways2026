import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ModalDePagosDeCompra } from './ModalDePagosDeCompra'
import type { CompraListada, PagoAplicadoALaCompra, PagosAplicadosALaCompra } from '../../api/tipos'

const apiGetMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
    post: vi.fn(),
    put: vi.fn(),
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

const compra: CompraListada = {
  id: 1,
  idProveedor: 1,
  idTipoComprobante: 5,
  numeroExterno: 'FC-0003',
  estado: 'Confirmada',
  fechaRecepcion: '2026-08-05T12:00:00Z',
  total: 1000,
  saldoPendiente: 400,
  origen: 'Manual',
  nombreProveedor: 'Proveedor Uno SA',
  fechaComprobante: '2026-08-01',
  estadoPago: 'Pendiente',
  cantidadDePagos: 2,
  importePagado: 600,
  tieneArticulos: true,
}

function pago(cambios: Partial<PagoAplicadoALaCompra> = {}): PagoAplicadoALaCompra {
  return {
    idAplicacion: 11,
    idPago: 70,
    fecha: '2026-08-10T12:00:00Z',
    concepto: 'Seña',
    medios: ['Efectivo'],
    origen: 'Tesorería',
    importeAplicado: 400,
    conciliado: false,
    saldoTrasQuitarlo: 800,
    ...cambios,
  }
}

const DOS_PAGOS: PagosAplicadosALaCompra = {
  total: 1000,
  pagado: 600,
  saldoPendiente: 400,
  pagos: [
    pago(),
    pago({ idAplicacion: 12, idPago: 71, concepto: 'Anticipo', medios: ['Transferencia', 'Cheque'], origen: 'Pago a cuenta', importeAplicado: 200, conciliado: true, saldoTrasQuitarlo: 600 }),
  ],
}

type Callbacks = {
  onCerrar: () => void
  onPagarSaldo: (saldo: number) => void
  onPagoQuitado: () => Promise<boolean>
}

function montar(cambios: { compra?: CompraListada; notaDeCredito?: boolean } & Partial<Callbacks> = {}) {
  const callbacks: Callbacks = {
    onCerrar: cambios.onCerrar ?? vi.fn(),
    onPagarSaldo: cambios.onPagarSaldo ?? vi.fn(),
    onPagoQuitado: cambios.onPagoQuitado ?? vi.fn(() => Promise.resolve(true)),
  }
  render(
    <ModalDePagosDeCompra compra={cambios.compra ?? compra} notaDeCredito={cambios.notaDeCredito ?? false} {...callbacks} />,
    { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> },
  )
  return callbacks
}

const lecturas = () => apiGetMock.mock.calls.filter((c: unknown[]) => c[0] === '/compras/1/pagos').length

/** Espera al dato (la fila), no al diálogo: el modal se monta antes de que llegue la lista. */
async function modalConPagos() {
  const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra FC-0003' })
  await within(dialogo).findByText('· Seña')
  return dialogo
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiDeleteMock.mockReset()
  apiGetMock.mockResolvedValue(DOS_PAGOS)
})

describe('ModalDePagosDeCompra — lectura', () => {
  it('muestra el resumen Total / Pagado / Saldo pendiente y una fila por pago con el copy del prototipo', async () => {
    montar()
    const dialogo = await modalConPagos()

    expect(within(dialogo).getByText('Proveedor Uno SA · 01/08/2026')).toBeInTheDocument()
    expect(within(dialogo).getByText('Total').nextElementSibling).toHaveTextContent(/\$\s1\.000,00/)
    expect(within(dialogo).getByText('Pagado').nextElementSibling).toHaveTextContent(/\$\s600,00/)
    expect(within(dialogo).getByText('Saldo pendiente').nextElementSibling).toHaveTextContent(/\$\s400,00/)
    for (const encabezado of ['Fecha', 'Pago', 'Medios', 'Origen', 'Aplicado', 'Acciones'])
      expect(within(dialogo).getByRole('columnheader', { name: encabezado })).toBeInTheDocument()

    const primera = within(within(dialogo).getByRole('row', { name: /#70/ }))
    expect(primera.getByText('#70')).toBeInTheDocument()
    expect(primera.getByText('· Seña')).toBeInTheDocument()
    expect(primera.getByText('Efectivo')).toBeInTheDocument()
    expect(primera.getByText('Tesorería')).toBeInTheDocument()
    expect(primera.getByText(/\$\s400,00/)).toBeInTheDocument()
    const segunda = within(within(dialogo).getByRole('row', { name: /#71/ }))
    expect(segunda.getByText('Transferencia, Cheque')).toBeInTheDocument()
    expect(segunda.getByText('Pago a cuenta')).toBeInTheDocument()
  })

  it('todas las columnas de datos son ordenables (la de acciones no) y el clic reordena las filas', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()

    const encabezados = within(dialogo).getAllByRole('columnheader')
    expect(encabezados).toHaveLength(6)
    for (const th of encabezados.filter((th) => th.textContent !== 'Acciones')) expect(within(th).getByRole('button')).toBeInTheDocument()
    expect(within(encabezados.at(-1)!).queryByRole('button')).not.toBeInTheDocument()

    const ids = () =>
      within(dialogo)
        .getAllByRole('row')
        .slice(1)
        .map((fila) => (/#(\d+)/.exec(fila.textContent ?? '') ?? [])[1])
    expect(ids()).toEqual(['70', '71'])
    const aplicado = within(dialogo).getByRole('columnheader', { name: 'Aplicado' })
    await usuario.click(within(aplicado).getByRole('button'))
    expect(aplicado).toHaveAttribute('aria-sort', 'ascending')
    expect(ids()).toEqual(['71', '70'])
    await usuario.click(within(aplicado).getByRole('button'))
    expect(aplicado).toHaveAttribute('aria-sort', 'descending')
    expect(ids()).toEqual(['70', '71'])
    await usuario.click(within(within(dialogo).getByRole('columnheader', { name: 'Origen' })).getByRole('button'))
    expect(ids()).toEqual(['71', '70'])
  })

  it('el orden inicial es fecha descendente (el más reciente primero) y el encabezado Fecha lo muestra activo', async () => {
    apiGetMock.mockResolvedValue({
      ...DOS_PAGOS,
      pagos: [pago(), pago({ idAplicacion: 12, idPago: 71, fecha: '2026-08-20T12:00:00Z', concepto: 'Anticipo' })],
    })
    montar()
    const dialogo = await modalConPagos()

    const fecha = within(dialogo).getByRole('columnheader', { name: 'Fecha' })
    expect(fecha).toHaveAttribute('aria-sort', 'descending')
    const ids = within(dialogo)
      .getAllByRole('row')
      .slice(1)
      .map((fila) => (/#(\d+)/.exec(fila.textContent ?? '') ?? [])[1])
    expect(ids).toEqual(['71', '70'])
  })

  it('Editar si el pago no está conciliado y Ver si lo está: los dos abren /pagos?id=N en una pestaña nueva', async () => {
    montar()
    const dialogo = await modalConPagos()

    const editar = within(dialogo).getByRole('link', { name: 'Editar el pago #70 en una pestaña nueva' })
    expect(editar).toHaveAttribute('href', '/pagos?id=70')
    expect(editar).toHaveAttribute('target', '_blank')
    expect(editar).toHaveAttribute('rel', 'noopener')
    expect(editar).toHaveAttribute('title', 'Editar pago')
    const ver = within(dialogo).getByRole('link', { name: 'Ver el pago #71 en una pestaña nueva' })
    expect(ver).toHaveAttribute('href', '/pagos?id=71')
    expect(ver).toHaveAttribute('target', '_blank')
    expect(ver).toHaveAttribute('rel', 'noopener')
    expect(ver).toHaveAttribute('title', 'Ver pago · conciliado, no se puede editar')
  })

  it('un error de lectura se dice en el modal y Reintentar vuelve a pedir la lista', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiGetMock.mockRejectedValueOnce(new ErrorApi(500, 'error', 'No anduvo la lectura.'))
    const usuario = userEvent.setup()
    montar()

    expect(await screen.findByText('No anduvo la lectura.')).toBeInTheDocument()
    await usuario.click(screen.getByRole('button', { name: 'Reintentar' }))

    await within(await screen.findByRole('dialog', { name: 'Pagos de la compra FC-0003' })).findByText('· Seña')
    expect(screen.queryByText('No anduvo la lectura.')).not.toBeInTheDocument()
  })

  it('una lista que llega con el modal ya cerrado no toca el estado ni queja', async () => {
    let resolver: (v: PagosAplicadosALaCompra) => void = () => {}
    apiGetMock.mockImplementationOnce(() => new Promise((r) => (resolver = r)))
    const errores = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = render(
      <ModalDePagosDeCompra compra={compra} notaDeCredito={false} onCerrar={vi.fn()} onPagarSaldo={vi.fn()} onPagoQuitado={vi.fn()} />,
      { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> },
    )
    await screen.findByRole('dialog', { name: 'Pagos de la compra FC-0003' })
    unmount()

    await act(async () => resolver(DOS_PAGOS))

    expect(errores).not.toHaveBeenCalled()
    errores.mockRestore()
  })
})

describe('ModalDePagosDeCompra — quitar un pago de la compra', () => {
  it('el botón del pago conciliado es aria-disabled, sigue enfocable, dice el motivo y no abre la confirmación', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()

    const boton = within(dialogo).getByRole('button', { name: 'Quitar el pago #71 (conciliado: no se puede quitar)' })
    expect(boton).toHaveAttribute('aria-disabled', 'true')
    expect(boton).not.toBeDisabled()
    expect(boton).toHaveAttribute('title', 'Conciliado: no se puede quitar')
    boton.focus()
    expect(boton).toHaveFocus()
    await usuario.click(boton)

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiDeleteMock).not.toHaveBeenCalled()
  })

  it('abre una confirmación apilada con el copy del prototipo y el foco en Cancelar', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    const alerta = await screen.findByRole('alertdialog', { name: 'Quitar pago de la compra' })
    expect(alerta).toHaveTextContent(/Vas a quitar el pago #70 por \$\s400,00 de la compra FC-0003\./)
    expect(alerta).toHaveTextContent('El pago no se borra: su importe queda a cuenta de Proveedor Uno SA para aplicarlo a otra compra.')
    expect(alerta).toHaveTextContent(/La compra vuelve a tener \$\s800,00 de saldo pendiente\./)
    expect(within(alerta).getByRole('note')).toHaveTextContent('Se puede volver a aplicar desde Pagar.')
    expect(within(alerta).getByRole('button', { name: 'Cancelar' })).toHaveFocus()
    // El modal de pagos sigue abierto debajo: la confirmación está apilada, no lo reemplaza.
    expect(screen.getByRole('dialog', { name: 'Pagos de la compra FC-0003' })).toBeInTheDocument()
  })

  it('la confirmación dice el saldo real que deja quitar un pago: la compra parcialmente pagada (saldo 400, pago 400) vuelve a $800', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    const alerta = await screen.findByRole('alertdialog')
    expect(alerta).toHaveTextContent(/La compra vuelve a tener \$\s800,00 de saldo pendiente\./)
    expect(alerta).not.toHaveTextContent(/vuelve a tener \$\s400,00/)
  })

  it('con redondeo perdonado, el saldo que vuelve es el que informa el servidor y no el importe del pago', async () => {
    apiGetMock.mockResolvedValue({
      total: 1000,
      pagado: 1000,
      saldoPendiente: 0,
      pagos: [pago({ importeAplicado: 996.5, saldoTrasQuitarlo: 1000 })],
    })
    const usuario = userEvent.setup()
    montar({ compra: { ...compra, saldoPendiente: 0 } })
    const dialogo = await modalConPagos()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    const alerta = await screen.findByRole('alertdialog')
    expect(alerta).toHaveTextContent(/Vas a quitar el pago #70 por \$\s996,50/)
    expect(alerta).toHaveTextContent(/La compra vuelve a tener \$\s1\.000,00 de saldo pendiente\./)
  })

  it('Cancelar cierra solo la confirmación, sin pedir nada, y devuelve el foco al botón del pago', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()
    const disparador = within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' })
    await usuario.click(disparador)

    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiDeleteMock).not.toHaveBeenCalled()
    expect(disparador).toHaveFocus()
  })

  it('Escape cierra solo la confirmación y deja abierto el modal de pagos', async () => {
    const onCerrar = vi.fn()
    const usuario = userEvent.setup()
    montar({ onCerrar })
    const dialogo = await modalConPagos()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    await screen.findByRole('alertdialog')

    await usuario.keyboard('{Escape}')

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(onCerrar).not.toHaveBeenCalled()
  })

  it('confirmar quita la aplicación, refresca la grilla y la lista, cierra la confirmación y avisa', async () => {
    const onPagoQuitado = vi.fn(() => Promise.resolve(true))
    apiDeleteMock.mockResolvedValue(undefined)
    const usuario = userEvent.setup()
    montar({ onPagoQuitado })
    const dialogo = await modalConPagos()
    const antes = lecturas()
    // Tras quitar el #70 el servidor devuelve solo el #71 y el saldo recuperado.
    apiGetMock.mockResolvedValue({ ...DOS_PAGOS, pagado: 200, saldoPendiente: 800, pagos: [DOS_PAGOS.pagos[1]] })

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(apiDeleteMock).toHaveBeenCalledTimes(1)
    expect(apiDeleteMock).toHaveBeenCalledWith('/pagos/70/aplicaciones/11')
    expect(onPagoQuitado).toHaveBeenCalledTimes(1)
    expect(lecturas()).toBe(antes + 1)
    expect(within(dialogo).queryByText('· Seña')).not.toBeInTheDocument()
    expect(within(dialogo).getByText('Saldo pendiente').nextElementSibling).toHaveTextContent(/\$\s800,00/)
    expect(within(dialogo).getByRole('status')).toHaveTextContent(/Pago #70 quitado de la compra: \$\s400,00 quedan a cuenta del proveedor\./)
    // La fila del disparador ya no existe: el foco cae en "Cerrar", no en <body>.
    expect(document.activeElement).toBe(within(dialogo).getAllByRole('button', { name: 'Cerrar' }).at(-1))
  })

  it('un 409 se muestra dentro de la confirmación, que sigue abierta, y no se refresca la grilla', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'periodo_conciliado', 'El período del pago ya está conciliado.'))
    const onPagoQuitado = vi.fn(() => Promise.resolve(true))
    const usuario = userEvent.setup()
    montar({ onPagoQuitado })
    const dialogo = await modalConPagos()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    const alerta = await screen.findByRole('alertdialog')
    expect(await within(alerta).findByRole('alert')).toHaveTextContent('El período del pago ya está conciliado.')
    expect(onPagoQuitado).not.toHaveBeenCalled()
    expect(within(alerta).getByRole('button', { name: 'Quitar pago' })).toBeEnabled()
  })

  it('un 404 se muestra dentro de la confirmación y la lista se vuelve a leer: el pago ya no está', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiDeleteMock.mockRejectedValue(new ErrorApi(404, 'aplicacion_no_encontrada', 'El pago ya no está aplicado a la compra.'))
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()
    const antes = lecturas()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    expect(await within(await screen.findByRole('alertdialog')).findByRole('alert')).toHaveTextContent('El pago ya no está aplicado a la compra.')
    await waitFor(() => expect(lecturas()).toBe(antes + 1))
  })

  it('dos clics en el mismo tick sobre "Quitar pago" emiten un solo DELETE y todo queda inerte hasta que termina', async () => {
    let resolverDelete: () => void = () => {}
    apiDeleteMock.mockImplementation(() => new Promise<void>((r) => (resolverDelete = r)))
    const onCerrar = vi.fn()
    const usuario = userEvent.setup()
    montar({ onCerrar })
    const dialogo = await modalConPagos()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    const alerta = await screen.findByRole('alertdialog')
    const confirmar = within(alerta).getByRole('button', { name: 'Quitar pago' })

    act(() => {
      confirmar.click()
      confirmar.click()
    })

    expect(apiDeleteMock).toHaveBeenCalledTimes(1)
    expect(within(alerta).getByRole('button', { name: 'Quitando…' })).toBeDisabled()
    expect(within(alerta).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    for (const cerrar of within(dialogo).getAllByRole('button', { name: 'Cerrar', hidden: true })) expect(cerrar).toBeDisabled()
    await usuario.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(onCerrar).not.toHaveBeenCalled()
    await act(async () => resolverDelete())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('si el pago se quitó pero la lista no se pudo releer, no deja a la vista un pago que ya no está aplicado', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiDeleteMock.mockResolvedValue(undefined)
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()
    apiGetMock.mockRejectedValue(new ErrorApi(500, 'error', 'Se cayó la lectura.'))
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    const aviso = 'El pago se quitó de la compra, pero no se pudo actualizar la lista. Cerrá y volvé a abrir los pagos.'
    expect(within(dialogo).getAllByText(aviso)).toHaveLength(1)
    expect(within(dialogo).getByRole('alert')).toHaveTextContent(aviso)
    expect(within(dialogo).getByRole('status')).toBeEmptyDOMElement()
    expect(within(dialogo).queryByText('· Seña')).not.toBeInTheDocument()

    // Reintentar con éxito: el aviso desaparece y no queda ningún texto de éxito viejo.
    apiGetMock.mockResolvedValue({ ...DOS_PAGOS, pagado: 200, saldoPendiente: 800, pagos: [DOS_PAGOS.pagos[1]] })
    await usuario.click(within(dialogo).getByRole('button', { name: 'Reintentar' }))
    await within(dialogo).findByText('· Anticipo')
    expect(within(dialogo).queryByText(aviso)).not.toBeInTheDocument()
    expect(within(dialogo).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(dialogo).getByRole('status')).toBeEmptyDOMElement()
  })

  it('si el pago se quitó pero la grilla no se pudo actualizar, lo dice una sola vez como error y no anuncia el éxito', async () => {
    apiDeleteMock.mockResolvedValue(undefined)
    const usuario = userEvent.setup()
    montar({ onPagoQuitado: vi.fn(() => Promise.resolve(false)) })
    const dialogo = await modalConPagos()
    apiGetMock.mockResolvedValue({ ...DOS_PAGOS, pagado: 200, saldoPendiente: 800, pagos: [DOS_PAGOS.pagos[1]] })
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))

    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    const aviso = 'El pago se quitó de la compra, pero no se pudo actualizar la grilla de compras. Recargá la pantalla para ver los saldos al día.'
    expect(within(dialogo).getAllByText(aviso)).toHaveLength(1)
    expect(within(dialogo).getByRole('alert')).toHaveTextContent(aviso)
    expect(within(dialogo).getByRole('status')).toBeEmptyDOMElement()
    expect(within(dialogo).queryByText('· Seña')).not.toBeInTheDocument()
  })

  it('"Pagar saldo" queda deshabilitado mientras se relee la lista tras un rechazo, para no entregar un saldo viejo', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiDeleteMock.mockRejectedValue(new ErrorApi(404, 'no_encontrado', 'El pago ya no está aplicado.'))
    const usuario = userEvent.setup()
    montar()
    const dialogo = await modalConPagos()
    let resolverLectura: (v: PagosAplicadosALaCompra) => void = () => {}
    apiGetMock.mockImplementation(() => new Promise<PagosAplicadosALaCompra>((r) => (resolverLectura = r)))
    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await waitFor(() => expect(lecturas()).toBeGreaterThan(1))
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' })).toBeEnabled()
    expect(within(dialogo).getByRole('button', { name: 'Pagar saldo' })).toBeDisabled()
    await act(async () => resolverLectura({ ...DOS_PAGOS, pagado: 200, saldoPendiente: 800, pagos: [DOS_PAGOS.pagos[1]] }))
    await waitFor(() => expect(within(dialogo).getByRole('button', { name: 'Pagar saldo' })).toBeEnabled())
  })
})

describe('ModalDePagosDeCompra — pie', () => {
  it('"Pagar saldo" aparece con saldo y entrega el saldo recién leído; "Cerrar" cierra', async () => {
    const onPagarSaldo = vi.fn()
    const onCerrar = vi.fn()
    const usuario = userEvent.setup()
    montar({ onPagarSaldo, onCerrar })
    const dialogo = await modalConPagos()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Pagar saldo' }))
    expect(onPagarSaldo).toHaveBeenCalledWith(400)

    await usuario.click(within(dialogo).getAllByRole('button', { name: 'Cerrar' }).at(-1)!)
    expect(onCerrar).toHaveBeenCalledTimes(1)
  })

  it('sin saldo no hay "Pagar saldo" y el saldo se muestra con un guion', async () => {
    apiGetMock.mockResolvedValue({ ...DOS_PAGOS, pagado: 1000, saldoPendiente: 0 })
    montar({ compra: { ...compra, saldoPendiente: 0 } })
    const dialogo = await modalConPagos()

    expect(within(dialogo).queryByRole('button', { name: 'Pagar saldo' })).not.toBeInTheDocument()
    expect(within(dialogo).getByText('Saldo pendiente').nextElementSibling).toHaveTextContent('—')
  })

  it('quitar el último pago devuelve el saldo y ofrece "Pagar saldo" con ese saldo', async () => {
    apiGetMock.mockResolvedValue({ total: 1000, pagado: 1000, saldoPendiente: 0, pagos: [DOS_PAGOS.pagos[0]] })
    apiDeleteMock.mockResolvedValue(undefined)
    const onPagarSaldo = vi.fn()
    const usuario = userEvent.setup()
    montar({ compra: { ...compra, saldoPendiente: 0 }, onPagarSaldo })
    const dialogo = await modalConPagos()
    expect(within(dialogo).queryByRole('button', { name: 'Pagar saldo' })).not.toBeInTheDocument()
    apiGetMock.mockResolvedValue({ total: 1000, pagado: 0, saldoPendiente: 1000, pagos: [] })

    await usuario.click(within(dialogo).getByRole('button', { name: 'Quitar el pago #70 de esta compra' }))
    await usuario.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitar pago' }))

    await within(dialogo).findByText('Esta compra no tiene pagos aplicados.')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Pagar saldo' }))
    expect(onPagarSaldo).toHaveBeenCalledWith(1000)
  })

  it.each([
    ['una nota de crédito', { notaDeCredito: true }],
    ['una compra anulada', { compra: { ...compra, estado: 'Anulada' as const } }],
  ])('%s no ofrece "Pagar saldo" aunque tenga saldo', async (_nombre, cambios) => {
    montar(cambios)
    const dialogo = await modalConPagos()

    expect(within(dialogo).queryByRole('button', { name: 'Pagar saldo' })).not.toBeInTheDocument()
  })
})
