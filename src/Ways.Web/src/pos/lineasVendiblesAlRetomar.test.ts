import { describe, expect, it, vi } from 'vitest'
import type { LineaCarrito } from '../api/carrito'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import { articulosNoVendibles } from './lineasVendiblesAlRetomar'

const linea = (idArticulo: number, codigoInterno = `A000${idArticulo}`): LineaCarrito => ({
  idLinea: `l${idArticulo}`, idArticulo, codigoInterno, nombre: `Art ${idArticulo}`, codigoBarra: null, acumulaEnVenta: true, cantidad: 1,
})
const instantanea = (...ids: number[]) => ({ articulos: ids.map((idArticulo) => ({ idArticulo })) as never })

describe('articulosNoVendibles', () => {
  it('un artículo que está en la instantánea es vendible y no se consulta al servidor', async () => {
    const escanear = vi.fn()

    const resultado = await articulosNoVendibles({ lineas: [linea(1)], instantanea: instantanea(1), escanearEnElServidor: escanear })

    expect(resultado.size).toBe(0)
    expect(escanear).not.toHaveBeenCalled()
  })

  it('uno que falta en la instantánea y el servidor no encuentra (404) deja de ser vendible', async () => {
    const escanear = vi.fn().mockRejectedValue(new ErrorApi(404, 'articulo_dado_de_baja', 'baja'))

    const resultado = await articulosNoVendibles({ lineas: [linea(1), linea(2)], instantanea: instantanea(1), escanearEnElServidor: escanear })

    expect([...resultado]).toEqual([2])
    expect(escanear).toHaveBeenCalledWith('A0002')
  })

  it('uno que falta en la instantánea y el servidor sí conoce sigue vendible', async () => {
    const resultado = await articulosNoVendibles({ lineas: [linea(2)], instantanea: instantanea(1), escanearEnElServidor: vi.fn().mockResolvedValue({}) })

    expect(resultado.size).toBe(0)
  })

  it('con instantánea y sin red, un artículo que no está en ella no se puede vender (como al escanearlo)', async () => {
    const resultado = await articulosNoVendibles({ lineas: [linea(2)], instantanea: instantanea(1), escanearEnElServidor: vi.fn().mockRejectedValue(new ErrorDeRed(new Error("sin red"))) })

    expect([...resultado]).toEqual([2])
  })

  it('sin instantánea y sin red no se puede afirmar nada: la línea se queda', async () => {
    const resultado = await articulosNoVendibles({ lineas: [linea(2)], instantanea: null, escanearEnElServidor: vi.fn().mockRejectedValue(new ErrorDeRed(new Error("sin red"))) })

    expect(resultado.size).toBe(0)
  })

  it('un error del servidor que no es "no encontrado" tampoco quita la línea', async () => {
    const resultado = await articulosNoVendibles({ lineas: [linea(2)], instantanea: null, escanearEnElServidor: vi.fn().mockRejectedValue(new ErrorApi(500, 'x', 'falla')) })

    expect(resultado.size).toBe(0)
  })

  it('consulta una sola vez por artículo aunque tenga varias líneas', async () => {
    const escanear = vi.fn().mockResolvedValue({})

    await articulosNoVendibles({ lineas: [linea(2), { ...linea(2), idLinea: 'otra' }], instantanea: null, escanearEnElServidor: escanear })

    expect(escanear).toHaveBeenCalledTimes(1)
  })
})
