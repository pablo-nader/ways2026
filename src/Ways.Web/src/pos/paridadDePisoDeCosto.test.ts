import { describe, expect, it } from 'vitest'
import { calcularTotalesDeLinea } from '../api/ajusteManual'

// Tabla de paridad servidor/web del piso de costo: los mismos vectores y los mismos totales y ajustes por piso que
// `tests/Ways.Domain.Tests/Ventas/ParidadDePisoDeCostoConElCalculadorWebTests.cs` (`CalculadorDeTotales`). Un cambio de un número en
// una de las dos tablas exige el mismo cambio en la otra.

type Vector = {
  cantidad: number
  precio: number
  descuentoUnitario: number
  porcentaje: number | null
  piso: number | null
  total: number
  ajustePorPiso: number
}

const vectores: Vector[] = [
  { cantidad: 1, precio: 30, descuentoUnitario: 0, porcentaje: null, piso: 2750, total: 2750, ajustePorPiso: 2720 },
  { cantidad: 3, precio: 10, descuentoUnitario: 0, porcentaje: null, piso: 2750.5, total: 8252, ajustePorPiso: 8222 },
  { cantidad: 3, precio: 10, descuentoUnitario: 0, porcentaje: null, piso: 2750.1, total: 8251, ajustePorPiso: 8221 },
  { cantidad: 2, precio: 3000, descuentoUnitario: 1500, porcentaje: -50, piso: 2750, total: 5500, ajustePorPiso: 4000 },
  { cantidad: 0.25, precio: 100, descuentoUnitario: 0, porcentaje: null, piso: 2750, total: 688, ajustePorPiso: 663 },
  { cantidad: 1, precio: 3000, descuentoUnitario: 0, porcentaje: null, piso: 2750, total: 3000, ajustePorPiso: 0 },
  { cantidad: -1, precio: 30, descuentoUnitario: 0, porcentaje: null, piso: 2750, total: -30, ajustePorPiso: 0 },
  { cantidad: 1, precio: 30, descuentoUnitario: 0, porcentaje: null, piso: null, total: 30, ajustePorPiso: 0 },
  { cantidad: 1.5, precio: 1000, descuentoUnitario: 0, porcentaje: null, piso: 1333.33, total: 2000, ajustePorPiso: 500 },
  { cantidad: 3, precio: 3000, descuentoUnitario: 0, porcentaje: null, piso: 3333.34, total: 10001, ajustePorPiso: 1001 },
]

describe('paridad del piso de costo con CalculadorDeTotales', () => {
  it.each(vectores)('cantidad $cantidad × $precio con piso $piso da $total', (v) => {
    const totales = calcularTotalesDeLinea({
      cantidad: v.cantidad,
      precioOriginal: v.precio,
      descuentoUnitario: v.descuentoUnitario,
      porcentaje: v.porcentaje,
      precioMinimoUnitario: v.piso,
    })
    expect(totales.total).toBe(v.total)
    expect(totales.piso).toBe(v.ajustePorPiso)
  })
})
