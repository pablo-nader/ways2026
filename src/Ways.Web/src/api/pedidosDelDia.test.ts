import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clienteDePedidosDelDia } from './pedidosDelDia'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('./cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    delete: (...args: unknown[]) => apiDeleteMock(...args),
  },
}))

describe('clienteDePedidosDelDia', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
    apiGetMock.mockResolvedValue({ hoy: '2026-12-07', fecha: '2026-12-07', proveedores: [] })
  })

  it('sin fecha pide hoy sin query', async () => {
    await clienteDePedidosDelDia.obtener(null)

    expect(apiGetMock).toHaveBeenCalledWith('/pos/pedidos-del-dia')
  })

  it('con fecha la manda como query', async () => {
    const respuesta = await clienteDePedidosDelDia.obtener('2026-12-08')

    expect(apiGetMock).toHaveBeenCalledWith('/pos/pedidos-del-dia?fecha=2026-12-08')
    expect(respuesta.proveedores).toEqual([])
  })

  it('marcar recibida hace POST a la orden y devuelve la orden', async () => {
    apiPostMock.mockResolvedValue({ id: 9, estado: 'Recibida', recibidaManual: true })

    const orden = await clienteDePedidosDelDia.marcarRecibida(9)

    expect(apiPostMock).toHaveBeenCalledWith('/pos/pedidos-del-dia/ordenes/9/recibida')
    expect(orden).toEqual({ id: 9, estado: 'Recibida', recibidaManual: true })
  })

  it('desmarcar recibida hace DELETE a la orden y devuelve la orden', async () => {
    apiDeleteMock.mockResolvedValue({ id: 9, estado: 'Pendiente', recibidaManual: false })

    const orden = await clienteDePedidosDelDia.desmarcarRecibida(9)

    expect(apiDeleteMock).toHaveBeenCalledWith('/pos/pedidos-del-dia/ordenes/9/recibida')
    expect(orden.recibidaManual).toBe(false)
  })

  it('pagar hace POST al pago de la orden con la clave y las líneas, y devuelve la orden', async () => {
    apiPostMock.mockResolvedValue({ id: 9, pagado: 3500.5 })

    const orden = await clienteDePedidosDelDia.pagar(9, 'clave-1', [
      { idMedioPago: 1, importe: 2000, referencia: null },
      { idMedioPago: 2, importe: 1500.5, referencia: null },
    ])

    expect(apiPostMock).toHaveBeenCalledWith('/pos/pedidos-del-dia/ordenes/9/pago', {
      claveDeIdempotencia: 'clave-1',
      lineas: [
        { idMedioPago: 1, importe: 2000, referencia: null },
        { idMedioPago: 2, importe: 1500.5, referencia: null },
      ],
    })
    expect(orden).toEqual({ id: 9, pagado: 3500.5 })
  })
})
