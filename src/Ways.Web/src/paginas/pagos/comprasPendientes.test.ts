import { describe, expect, it } from 'vitest'
import type { CompraListada } from '../../api/tipos'
import {
  crecimientoDeLaCompraLigada,
  disponibleDeLaEdicion,
  fechaDeCompraPendiente,
  numeroDeCompraPendiente,
  prepararAplicaciones,
  repartirEntreCompras,
} from './comprasPendientes'

function compra(sobrescribir: Partial<CompraListada> = {}): CompraListada {
  return {
    id: 9,
    numeroExterno: '0003-00000009',
    fechaComprobante: '2026-12-05',
    fechaRecepcion: null,
    saldoPendiente: 300,
    ...sobrescribir,
  } as CompraListada
}

const compras = [compra({ id: 1, numeroExterno: 'A', saldoPendiente: 300 }), compra({ id: 2, numeroExterno: 'B', saldoPendiente: 500 })]

describe('repartirEntreCompras', () => {
  it('reparte el pago en el orden de la lista, hasta el saldo de cada compra marcada', () => {
    const reparto = repartirEntreCompras(600, compras, { 1: { manual: false }, 2: { manual: false } })

    expect(reparto.importes).toEqual({ 1: 300, 2: 300 })
    expect(reparto.sinAplicar).toBe(0)
  })

  it('lo que no se marca queda sin aplicar', () => {
    expect(repartirEntreCompras(600, compras, { 1: { manual: false } })).toEqual({ importes: { 1: 300 }, sinAplicar: 300 })
  })

  it('un importe escrito a mano se reserva antes de repartir los automáticos', () => {
    const reparto = repartirEntreCompras(600, compras, { 1: { manual: false }, 2: { manual: true, importe: 500 } })

    expect(reparto.importes).toEqual({ 1: 100, 2: 500 })
  })

  it('sin resto el automático queda en 0, y con lo aplicado de más lo sin aplicar es negativo', () => {
    expect(repartirEntreCompras(0, compras, { 1: { manual: false } }).importes).toEqual({ 1: 0 })
    expect(repartirEntreCompras(100, compras, { 1: { manual: true, importe: 150 } }).sinAplicar).toBe(-50)
  })

  it('redondea a centavos: 10.000 contra 9.999,95 deja 0,05 sin aplicar', () => {
    const una = [compra({ id: 3, saldoPendiente: 9999.95 })]

    expect(repartirEntreCompras(10000, una, { 3: { manual: false } })).toEqual({ importes: { 3: 9999.95 }, sinAplicar: 0.05 })
  })
})

describe('prepararAplicaciones', () => {
  it('devuelve una aplicación por compra marcada y ninguna sin marcas', () => {
    expect(prepararAplicaciones(600, compras, {})).toEqual({ aplicaciones: [] })
    expect(prepararAplicaciones(600, compras, { 2: { manual: false } })).toEqual({
      aplicaciones: [{ idComprobanteCompra: 2, importe: 500 }],
    })
  })

  it('una compra marcada sin importe se rechaza nombrándola, no se descarta', () => {
    expect(prepararAplicaciones(0, compras, { 1: { manual: false } })).toEqual({ error: 'Compra A: ingresá un importe mayor a 0.' })
    expect(prepararAplicaciones(600, compras, { 2: { manual: true, importe: null } })).toEqual({
      error: 'Compra B: ingresá un importe mayor a 0.',
    })
  })

  it('aplicar más que el pago se rechaza con lo que sobra', () => {
    const resultado = prepararAplicaciones(100, compras, { 1: { manual: true, importe: 100.05 } })

    expect(resultado).toEqual({ error: expect.stringMatching(/^Lo aplicado supera el importe del pago en \$\s0,05\.$/) })
  })

  it('admite hasta 20 compras', () => {
    const muchas = Array.from({ length: 21 }, (_, i) => compra({ id: i + 1, saldoPendiente: 1 }))
    const todas = Object.fromEntries(muchas.map((c) => [c.id, { manual: false as const }]))

    expect(prepararAplicaciones(100, muchas, todas)).toEqual({ error: 'Se pueden aplicar hasta 20 compras por pago.' })
  })
})

describe('disponibleDeLaEdicion', () => {
  const pago = { categoria: 'Proveedor' as const, idProveedor: 1, importe: 1000, aplicado: 600, disponible: 399 }

  it('sin cambiar importe ni proveedor es el sin aplicar que informa el servidor', () => {
    expect(disponibleDeLaEdicion(pago, { total: 1000, idProveedor: 1 })).toBe(399)
  })

  it('con otro importe es el total nuevo menos lo aplicado, nunca negativo', () => {
    expect(disponibleDeLaEdicion(pago, { total: 1200, idProveedor: 1 })).toBe(600)
    expect(disponibleDeLaEdicion(pago, { total: 500, idProveedor: 1 })).toBe(0)
  })

  it('un pago que no era de proveedor tiene disponible todo lo no aplicado', () => {
    const otro = { categoria: 'Otros' as const, idProveedor: null, importe: 800, disponible: null }

    expect(disponibleDeLaEdicion(otro, { total: 800, idProveedor: 1 })).toBe(800)
  })
})

describe('rótulos de una compra pendiente', () => {
  it('usa el número externo o el id, y la fecha del comprobante sin correrse de día', () => {
    expect(numeroDeCompraPendiente(compra())).toBe('0003-00000009')
    expect(numeroDeCompraPendiente(compra({ numeroExterno: null }))).toBe('#9')
    expect(fechaDeCompraPendiente(compra())).toBe('05/12/2026')
    expect(fechaDeCompraPendiente(compra({ fechaComprobante: null }))).toBe('—')
  })
})

describe('crecimientoDeLaCompraLigada', () => {
  const pago = { importe: 1000, aplicado: 600, idComprobanteCompra: 1, aplicaciones: [{ idComprobanteCompra: 1 }] }
  const lectura = { compras, completa: true }

  it('es el menor entre el aumento, lo que queda libre y el saldo de la compra ligada', () => {
    expect(crecimientoDeLaCompraLigada(pago, 1100, lectura)).toBe(100)
    expect(crecimientoDeLaCompraLigada(pago, 2000, lectura)).toBe(300)
    expect(crecimientoDeLaCompraLigada({ ...pago, aplicado: 1050 }, 1100, lectura)).toBe(50)
  })

  it('no crece sin aumento, sin vínculo, sin aplicación viva o con la compra ya saldada', () => {
    expect(crecimientoDeLaCompraLigada(pago, 1000, lectura)).toBe(0)
    expect(crecimientoDeLaCompraLigada({ ...pago, idComprobanteCompra: null }, 1500, lectura)).toBe(0)
    expect(crecimientoDeLaCompraLigada({ ...pago, aplicaciones: [] }, 1500, lectura)).toBe(0)
    expect(crecimientoDeLaCompraLigada({ ...pago, idComprobanteCompra: 9, aplicaciones: [{ idComprobanteCompra: 9 }] }, 1500, lectura)).toBe(0)
  })

  it('si no se conoce el saldo de la compra ligada, no ofrece el aumento', () => {
    expect(crecimientoDeLaCompraLigada(pago, 1500, { compras: [], completa: false })).toBe(500)
  })
})
