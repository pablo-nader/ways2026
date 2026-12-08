import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clienteDePedidosDelDia } from './pedidosDelDia'

const apiGetMock = vi.fn()

vi.mock('./cliente', () => ({
  api: { get: (...args: unknown[]) => apiGetMock(...args) },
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
})
