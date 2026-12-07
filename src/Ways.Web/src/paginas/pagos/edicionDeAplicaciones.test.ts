import { describe, expect, it } from 'vitest'

import type { AplicacionDePagoListada } from '../../api/tipos'
import { planearCambios, type PagoConAplicaciones } from './edicionDeAplicaciones'

function aplicacion(idAplicacion: number, importe: number): AplicacionDePagoListada {
  return { idAplicacion, idComprobanteCompra: idAplicacion + 10, numeroCompra: `FC-${idAplicacion}`, importe, fecha: '2026-12-01T00:00:00Z' }
}

function pago(importe: number, aplicaciones: AplicacionDePagoListada[], redondeo = 0): PagoConAplicaciones {
  const aplicado = aplicaciones.reduce((suma, a) => suma + a.importe, 0)
  return { importe, aplicado, disponible: Math.round((importe - aplicado - redondeo) * 100) / 100, aplicaciones }
}

/** Saldo pendiente de cada compra y tolerancia de su punto de venta. */
function datos(saldos: Record<number, number>, tolerancia = 500) {
  return {
    compras: Object.fromEntries(Object.entries(saldos).map(([id, saldo]) => [id, { saldo, tolerancia }])),
    toleranciaDelPago: tolerancia,
  }
}

describe('planearCambios', () => {
  it('sin borradores no hay cambios y el sin aplicar es el del servidor', () => {
    const plan = planearCambios(pago(10000, [aplicacion(1, 9999.95)]), {}, datos({ 11: 0 }))

    expect(plan.cambios).toEqual([])
    expect(plan.sinAplicar).toBe(0.05)
    expect(plan.error).toBeNull()
    expect(plan.puedePerdonar).toBe(true)
  })

  it('un borrador igual a lo aplicado no es un cambio', () => {
    expect(planearCambios(pago(100, [aplicacion(1, 80)]), { 1: 80 }, datos({ 11: 0 })).cambios).toEqual([])
  })

  it('ordena las bajas antes que las subas', () => {
    const base = pago(300, [aplicacion(1, 100), aplicacion(2, 200)])

    const plan = planearCambios(base, { 1: 150, 2: 150 }, datos({ 11: 500, 12: 0 }))

    expect(plan.cambios.map((c) => [c.aplicacion.idAplicacion, c.importe])).toEqual([
      [2, 150],
      [1, 150],
    ])
    expect(plan.error).toBeNull()
    expect(plan.sinAplicar).toBe(0)
  })

  it('bajar devuelve también lo que el pago había absorbido por redondeo', () => {
    const base = pago(100, [aplicacion(1, 99)], 1)

    expect(planearCambios(base, {}, datos({ 11: 0 })).sinAplicar).toBe(0)
    expect(planearCambios(base, { 1: 90 }, datos({ 11: 0 })).sinAplicar).toBe(10)
  })

  it('pedir más que el pendiente de la compra, dentro de la tolerancia, informa lo que se absorbe', () => {
    const plan = planearCambios(pago(10000, [aplicacion(1, 9000)]), { 1: 10000 }, datos({ 11: 999.95 }))

    expect(plan.exceso).toBe(0.05)
    expect(plan.sinAplicar).toBe(0)
    expect(plan.error).toBeNull()
    expect(plan.puedePerdonar).toBe(false)
  })

  it('la tolerancia es por pago: cuenta lo ya absorbido más el exceso nuevo', () => {
    const base = pago(2000, [aplicacion(1, 1000)], 300)

    expect(planearCambios(base, { 1: 1200 }, datos({ 11: 0 })).error).toBeNull()
    expect(planearCambios(base, { 1: 1200.01 }, datos({ 11: 0 })).error).toMatch(/^Supera el pendiente de la compra en más de/)
    expect(planearCambios(base, { 1: 1200.01 }, datos({ 11: 0 }, 501)).error).toBeNull()
  })

  it('no deja aplicar más que el importe del pago', () => {
    const plan = planearCambios(pago(100, [aplicacion(1, 80)]), { 1: 100.5 }, datos({ 11: 50 }))

    expect(plan.error).toMatch(/^Lo aplicado supera el importe del pago en \$\s0,50\.$/)
  })

  it('un importe vacío o en cero es un error que nombra la compra', () => {
    for (const borrador of [null, 0]) {
      const plan = planearCambios(pago(100, [aplicacion(1, 80)]), { 1: borrador }, datos({ 11: 50 }))
      expect(plan.error).toBe('Compra FC-1: ingresá un importe mayor a 0.')
    }
  })

  it('ofrece perdonar solo si lo que sobra entra en la tolerancia', () => {
    expect(planearCambios(pago(1000, [aplicacion(1, 500)]), {}, datos({ 11: 0 })).puedePerdonar).toBe(true)
    expect(planearCambios(pago(1000, [aplicacion(1, 499.99)]), {}, datos({ 11: 0 })).puedePerdonar).toBe(false)
    expect(planearCambios(pago(1000, [aplicacion(1, 1000)]), {}, datos({ 11: 0 })).puedePerdonar).toBe(false)
  })

  it('sin los datos de las compras no ofrece perdonar', () => {
    const plan = planearCambios(pago(100, [aplicacion(1, 99)]), {}, null)

    expect(plan.puedePerdonar).toBe(false)
    expect(plan.exceso).toBe(0)
  })
})
