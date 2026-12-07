import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clienteDeCalendarioDePedidos } from './calendarioDePedidos'

const getMock = vi.hoisted(() => vi.fn((_ruta: string) => Promise.resolve({})))

vi.mock('./cliente', () => ({ api: { get: getMock } }))

beforeEach(() => getMock.mockClear())

describe('clienteDeCalendarioDePedidos', () => {
  it.each([
    [null, 100, '/ordenes-compra/calendario?idPuntoVenta=100'],
    ['2026-11-30', 100, '/ordenes-compra/calendario?fecha=2026-11-30&idPuntoVenta=100'],
    ['2026-11-30', null, '/ordenes-compra/calendario?fecha=2026-11-30'],
    [null, null, '/ordenes-compra/calendario'],
  ])('la semana de fecha %s y punto de venta %s pide %s', async (fecha, idPuntoVenta, ruta) => {
    await clienteDeCalendarioDePedidos.semana(fecha, idPuntoVenta)

    expect(getMock).toHaveBeenCalledWith(ruta)
  })

  it.each([
    [100, '/ordenes-compra/calendario/por-hacer-hoy?idPuntoVenta=100'],
    [null, '/ordenes-compra/calendario/por-hacer-hoy'],
  ])('los pedidos de hoy del punto de venta %s piden %s', async (idPuntoVenta, ruta) => {
    await clienteDeCalendarioDePedidos.porHacerHoy(idPuntoVenta)

    expect(getMock).toHaveBeenCalledWith(ruta)
  })
})
