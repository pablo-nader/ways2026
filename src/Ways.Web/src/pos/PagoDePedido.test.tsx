import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import { reiniciarClavesDePagoDePedido, type OrdenDelDia, type PedidoDelDia } from '../api/pedidosDelDia'
import type { MedioPagoListado } from '../api/tipos'
import { PagoDePedido } from './PagoDePedido'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/cliente')>()),
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}))

function medio(id: number, nombre: string, comportamiento: MedioPagoListado['comportamiento']): MedioPagoListado {
  return { id, nombre, comportamiento, activo: true, orden: id } as MedioPagoListado
}

const MEDIOS = [
  medio(2, 'Transferencia', 'Electronico'),
  medio(1, 'Efectivo', 'Efectivo'),
  medio(3, 'Cuenta corriente', 'CuentaCorriente'),
]

const ORDEN: OrdenDelDia = {
  id: 9,
  numero: 142,
  estado: 'Pendiente',
  recibidaManual: false,
  fechaEsperada: '2026-12-08',
  total: 3968.8,
  lineas: [],
  pagado: null,
}

const PEDIDO: PedidoDelDia = {
  idProveedor: 1,
  proveedor: 'Bebidas Oeste',
  fechaEntrega: '2026-12-08',
  seCompraPersonalmente: false,
  sinPedido: false,
  orden: ORDEN,
}

const alVolver = vi.fn()
const alCerrar = vi.fn()
const alPagar = vi.fn()
const alConflicto = vi.fn()

async function abrir(orden: OrdenDelDia = ORDEN) {
  render(<PagoDePedido pedido={{ ...PEDIDO, orden }} orden={orden} alVolver={alVolver} alCerrar={alCerrar} alPagar={alPagar} alConflicto={alConflicto} />)
  const modal = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
  // Esperar el dato, no el elemento: la línea nace con el importe de la orden y el medio llega con el catálogo.
  await waitFor(() => expect(within(modal).getByLabelText('Medio de la línea 1')).toHaveValue('1'))
  return modal
}

function claveDelUltimoEnvio(): string {
  const cuerpo = apiPostMock.mock.calls.at(-1)?.[1] as { claveDeIdempotencia: string }
  return cuerpo.claveDeIdempotencia
}

describe('PagoDePedido', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
    apiPostMock.mockReset()
    alVolver.mockReset()
    alCerrar.mockReset()
    alPagar.mockReset()
    alConflicto.mockReset()
    reiniciarClavesDePagoDePedido()
    apiGetMock.mockImplementation((ruta: string) =>
      ruta === '/catalogos/medios-pago' ? Promise.resolve(MEDIOS) : Promise.reject(new Error(`ruta inesperada ${ruta}`)),
    )
  })

  it('abre con el pedido, una línea en Efectivo por el total de la orden y sin diferencia', async () => {
    const modal = await abrir()

    expect(within(modal).getByText('Pedido')).toBeInTheDocument()
    expect(within(modal).getByLabelText('Importe de la línea 1')).toHaveValue('3.968,80')
    expect(within(modal).getByTestId('pedido-total')).toHaveTextContent('$ 3.968,80')
    expect(within(modal).getByTestId('a-pagar')).toHaveTextContent('$ 3.968,80')
    expect(within(modal).queryByText('Diferencia')).not.toBeInTheDocument()
    expect(within(modal).getByRole('button', { name: 'Confirmar pago' })).toBeEnabled()
  })

  it('ofrece los medios sin la cuenta corriente', async () => {
    const modal = await abrir()

    const opciones = within(within(modal).getByLabelText('Medio de la línea 1')).getAllByRole('option').map((o) => o.textContent)

    expect(opciones).toEqual(['Elegir…', 'Transferencia', 'Efectivo'])
  })

  it('Agregar medio suma una línea y se puede quitar solo cuando hay más de una', async () => {
    const modal = await abrir()
    expect(within(modal).queryByRole('button', { name: 'Quitar línea 1' })).not.toBeInTheDocument()

    await userEvent.click(within(modal).getByRole('button', { name: 'Agregar medio' }))

    expect(within(modal).getByLabelText('Medio de la línea 2')).toHaveValue('')
    expect(within(modal).getByRole('button', { name: 'Quitar línea 2' })).toBeEnabled()

    await userEvent.click(within(modal).getByRole('button', { name: 'Quitar línea 2' }))

    expect(within(modal).queryByLabelText('Medio de la línea 2')).not.toBeInTheDocument()
  })

  it('muestra la diferencia con signo: menos en peligro si paga de menos, más si paga de más', async () => {
    const modal = await abrir()
    const importe = within(modal).getByLabelText('Importe de la línea 1')

    await userEvent.clear(importe)
    await userEvent.type(importe, '3000')

    expect(within(modal).getByText('Diferencia')).toBeInTheDocument()
    const diferencia = within(modal).getByTestId('diferencia')
    expect(diferencia).toHaveTextContent('− $ 968,80')
    expect(diferencia).toHaveClass('ws-pago-pedido__diferencia--menos')
    expect(within(modal).getByTestId('a-pagar')).toHaveTextContent('$ 3.000,00')

    await userEvent.clear(importe)
    await userEvent.type(importe, '4000,5')

    expect(within(modal).getByTestId('diferencia')).toHaveTextContent('+ $ 31,70')
    expect(within(modal).getByTestId('diferencia')).not.toHaveClass('ws-pago-pedido__diferencia--menos')
  })

  it('el importe acepta punto o coma como separador decimal', async () => {
    const modal = await abrir()
    const importe = within(modal).getByLabelText('Importe de la línea 1')

    await userEvent.clear(importe)
    await userEvent.type(importe, '1.5')

    expect(within(modal).getByTestId('a-pagar')).toHaveTextContent('$ 1,50')
  })

  it('Confirmar pago queda deshabilitado con la suma en cero o con una línea sin medio', async () => {
    const modal = await abrir()
    const confirmar = within(modal).getByRole('button', { name: 'Confirmar pago' })

    await userEvent.clear(within(modal).getByLabelText('Importe de la línea 1'))
    expect(confirmar).toBeDisabled()

    await userEvent.type(within(modal).getByLabelText('Importe de la línea 1'), '100')
    expect(confirmar).toBeEnabled()

    await userEvent.click(within(modal).getByRole('button', { name: 'Agregar medio' }))
    expect(confirmar).toBeDisabled()
  })

  it('confirmar manda la clave y las líneas, y entrega la orden actualizada', async () => {
    const pagada = { ...ORDEN, pagado: 3500.5 }
    apiPostMock.mockResolvedValue(pagada)
    const modal = await abrir()
    const importe = within(modal).getByLabelText('Importe de la línea 1')
    await userEvent.clear(importe)
    await userEvent.type(importe, '2000')
    await userEvent.click(within(modal).getByRole('button', { name: 'Agregar medio' }))
    await userEvent.selectOptions(within(modal).getByLabelText('Medio de la línea 2'), '2')
    await userEvent.type(within(modal).getByLabelText('Importe de la línea 2'), '1500,5')

    await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar pago' }))

    await waitFor(() => expect(alPagar).toHaveBeenCalledWith(pagada))
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(apiPostMock).toHaveBeenCalledWith('/pos/pedidos-del-dia/ordenes/9/pago', {
      claveDeIdempotencia: expect.stringMatching(/^[0-9a-f-]{36}$/),
      lineas: [
        { idMedioPago: 1, importe: 2000, referencia: null },
        { idMedioPago: 2, importe: 1500.5, referencia: null },
      ],
    })
  })

  it('mientras paga, el modal queda inerte, dice Pagando… y un segundo clic no repite el pedido', async () => {
    let resolver: (orden: OrdenDelDia) => void = () => undefined
    apiPostMock.mockImplementation(() => new Promise<OrdenDelDia>((r) => (resolver = r)))
    const modal = await abrir()

    const confirmar = within(modal).getByRole('button', { name: 'Confirmar pago' })
    await userEvent.click(confirmar)
    await userEvent.click(confirmar)

    const pagando = await within(modal).findByRole('button', { name: 'Pagando…' })
    expect(pagando).toBeDisabled()
    expect(within(modal).getByRole('button', { name: 'Volver' })).toBeDisabled()
    expect(within(modal).getByRole('button', { name: 'Cerrar ventana' })).toBeDisabled()
    expect(within(modal).getByLabelText('Importe de la línea 1')).toBeDisabled()
    expect(apiPostMock).toHaveBeenCalledTimes(1)

    resolver({ ...ORDEN, pagado: 3968.8 })
    await waitFor(() => expect(alPagar).toHaveBeenCalledTimes(1))
  })

  it('si el servidor rechaza, muestra su mensaje en una alerta y deja corregir y reintentar', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
    const modal = await abrir()

    await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar pago' }))

    expect(await within(modal).findByRole('alert')).toHaveTextContent('No hay un turno abierto en este punto de venta.')
    expect(within(modal).getByRole('button', { name: 'Confirmar pago' })).toBeEnabled()
    expect(within(modal).getByRole('button', { name: 'Volver' })).toBeEnabled()
    expect(alPagar).not.toHaveBeenCalled()
  })

  it.each(['orden_ya_pagada', 'orden_anulada'])('un 409 %s avisa al detalle con el mensaje y no deja la alerta en el pago', async (codigo) => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, codigo, 'La orden cambió.'))
    const modal = await abrir()

    await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar pago' }))

    await waitFor(() => expect(alConflicto).toHaveBeenCalledWith('La orden cambió.'))
    expect(alPagar).not.toHaveBeenCalled()
  })

  it('tras un resultado incierto reintenta con la misma clave, y con otras líneas usa una clave nueva', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorDeRed(new TypeError('Failed to fetch')))
    apiPostMock.mockRejectedValueOnce(new ErrorDeRed(new TypeError('Failed to fetch')))
    apiPostMock.mockResolvedValueOnce({ ...ORDEN, pagado: 100 })
    const modal = await abrir()
    const confirmar = within(modal).getByRole('button', { name: 'Confirmar pago' })

    await userEvent.click(confirmar)
    expect(await within(modal).findByRole('alert')).toHaveTextContent('No se pudo confirmar el pago. Reintentá ahora con los mismos datos.')
    const primera = claveDelUltimoEnvio()

    await userEvent.click(confirmar)
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))
    expect(claveDelUltimoEnvio()).toBe(primera)

    const importe = within(modal).getByLabelText('Importe de la línea 1')
    await userEvent.clear(importe)
    await userEvent.type(importe, '100')
    await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar pago' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(3))
    expect(claveDelUltimoEnvio()).not.toBe(primera)
  })

  it('una clave ya usada por otro pago avisa que se revise y se descarta con Ya lo revisé', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'clave_de_idempotencia_reutilizada', 'Esa clave ya se usó.'))
    const modal = await abrir()

    await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar pago' }))

    expect(await within(modal).findByText(/un intento anterior se había guardado/)).toBeInTheDocument()
    await userEvent.click(within(modal).getByRole('button', { name: 'Ya lo revisé' }))
    expect(within(modal).queryByText(/un intento anterior se había guardado/)).not.toBeInTheDocument()
  })

  it('Volver deja el pago sin enviar', async () => {
    const modal = await abrir()

    await userEvent.click(within(modal).getByRole('button', { name: 'Volver' }))

    expect(alVolver).toHaveBeenCalledTimes(1)
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('si no cargan los medios avisa y no deja confirmar', async () => {
    apiGetMock.mockImplementation(() => Promise.reject(new ErrorApi(500, 'error', 'Falla')))
    render(<PagoDePedido pedido={PEDIDO} orden={ORDEN} alVolver={alVolver} alCerrar={alCerrar} alPagar={alPagar} alConflicto={alConflicto} />)

    const modal = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })

    expect(await within(modal).findByRole('alert')).toHaveTextContent('No se pudieron cargar los medios de pago.')
    expect(within(modal).getByRole('button', { name: 'Confirmar pago' })).toBeDisabled()
  })

  it('una orden sin total cotizado abre sin importe y sin diferencia', async () => {
    const modal = await abrir({ ...ORDEN, total: null })

    expect(within(modal).getByLabelText('Importe de la línea 1')).toHaveValue('')
    expect(within(modal).getByTestId('pedido-total')).toHaveTextContent('—')
    expect(within(modal).queryByText('Diferencia')).not.toBeInTheDocument()
    expect(within(modal).getByRole('button', { name: 'Confirmar pago' })).toBeDisabled()
  })
})
