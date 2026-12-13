import { beforeEach, describe, expect, it, vi } from 'vitest'
import { candidatosDeArticuloNuevo } from './candidatosDeArticuloNuevo'

const apiGetMock = vi.fn()

vi.mock('../../../api/cliente', () => ({ api: { get: (...args: unknown[]) => apiGetMock(...(args as [string])) } }))

const articulo = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  codigoInterno: `A${id}`,
  nombre: `Artículo ${id}`,
  unidadVenta: 'Unidad',
  esProducto: true,
  activo: true,
  costoNominal: 10 * id,
  ...extra,
})

beforeEach(() => {
  apiGetMock.mockReset()
  apiGetMock.mockImplementation((ruta: string) => {
    if (/^\/articulos(\?|$)/.test(ruta)) {
      return Promise.resolve({
        items: [articulo(1), articulo(2, { esProducto: false }), articulo(3, { unidadVenta: 'Importe' }), articulo(4), articulo(5, { unidadVenta: 'Peso' })],
      })
    }
    const composicion = /^\/articulos\/(\d+)\/composicion$/.exec(ruta)
    if (composicion) return Promise.resolve({ esCompuesto: composicion[1] === '4' })
    if (ruta.startsWith('/stock?')) return Promise.resolve({ cantidad: 7 })
    return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
  })
})

describe('candidatosDeArticuloNuevo', () => {
  it('ofrece productos no compuestos ni por importe, con su costo y el stock del punto de venta', async () => {
    await expect(candidatosDeArticuloNuevo(' jam ', 'Unidad', 3)).resolves.toEqual([
      { idArticulo: 1, codigoInterno: 'A1', nombre: 'Artículo 1', unidadVenta: 'Unidad', activo: true, costoUnitario: 10, stock: 7 },
      { idArticulo: 5, codigoInterno: 'A5', nombre: 'Artículo 5', unidadVenta: 'Peso', activo: true, costoUnitario: 50, stock: 7 },
    ])
    expect(apiGetMock).toHaveBeenCalledWith('/articulos?busqueda=jam')
    expect(apiGetMock).toHaveBeenCalledWith('/stock?idPuntoVenta=3&idArticulo=1')
  })

  it('un compuesto por peso solo admite componentes por peso', async () => {
    const candidatos = await candidatosDeArticuloNuevo('', 'Peso', 3)

    expect(candidatos.map((c) => c.idArticulo)).toEqual([5])
  })

  it('sin punto de venta no pide stock', async () => {
    const candidatos = await candidatosDeArticuloNuevo('', 'Unidad', null)

    expect(candidatos.map((c) => c.stock)).toEqual([null, null])
    expect(apiGetMock.mock.calls.some((c) => (c[0] as string).startsWith('/stock'))).toBe(false)
  })
})
