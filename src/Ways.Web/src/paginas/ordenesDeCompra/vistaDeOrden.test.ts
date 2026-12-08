import { describe, expect, it } from 'vitest'
import type { ItemDeOrden, LineaDeOrdenDetalle } from '../../api/tipos'
import { claseDeDesvio, conRecepcion, filasDeOrden } from './vistaDeOrden'

const linea = (sobrescribir: Partial<LineaDeOrdenDetalle> = {}): LineaDeOrdenDetalle => ({
  orden: 1,
  idArticulo: 10,
  descripcion: 'Yerba',
  pedida: 36,
  recibida: 30,
  faltante: 6,
  costoEstimado: 100,
  costoReal: 112,
  desvio: 12,
  ...sobrescribir,
})

const item = (sobrescribir: Partial<ItemDeOrden> = {}): ItemDeOrden => ({
  orden: 1,
  idArticulo: 10,
  descripcion: 'Yerba',
  cantidadPedida: 36,
  costoUnitarioEstimado: 100,
  unidades: 0,
  bultos: 3,
  unidadesPorBulto: 12,
  descuentoPorcentaje: 10,
  idAlicuotaIva: 3,
  porcentajeIva: 21,
  total: 3240,
  totalConIva: 3920.4,
  ...sobrescribir,
})

describe('claseDeDesvio', () => {
  it('sube: peligro; baja: bien; sin dato o sin diferencia: sin color', () => {
    expect(claseDeDesvio(12)).toBe('text-danger')
    expect(claseDeDesvio(-5)).toBe('text-success')
    expect(claseDeDesvio(0)).toBe('')
    expect(claseDeDesvio(null)).toBe('')
  })
})

describe('conRecepcion', () => {
  it('solo una parcial o una recibida muestra la recepción', () => {
    expect(['Pendiente', 'Parcial', 'Recibida', 'Anulada'].map((e) => conRecepcion(e as 'Pendiente'))).toEqual([false, true, true, false])
  })
})

describe('filasDeOrden', () => {
  it('une cada línea con su item por el orden: bultos, descuento, IVA y total', () => {
    const [fila] = filasDeOrden({ lineas: [linea()], items: [item()] })
    expect(fila).toEqual({
      orden: 1,
      esConcepto: false,
      descripcion: 'Yerba',
      pedida: 36,
      textoDeBultos: '3×12 = 36',
      recibida: 30,
      faltante: 6,
      costoEstimado: 121,
      costoReal: 135.52,
      desvio: 12,
      descuentoPorcentaje: 10,
      porcentajeIva: 21,
      total: 3920.4,
    })
  })

  it('el costo estimado y el real salen finales con la alícuota de la línea, y el desvío no cambia', () => {
    const [fila] = filasDeOrden({
      lineas: [linea({ costoEstimado: 82.6446, costoReal: 90, desvio: 8.9 })],
      items: [item({ porcentajeIva: 10.5, totalConIva: 100 })],
    })
    expect(fila).toMatchObject({ costoEstimado: 91.3223, costoReal: 99.45, desvio: 8.9, total: 100 })
  })

  it('una línea sin cotizar ni recibir deja los costos vacíos, nunca 0', () => {
    const [fila] = filasDeOrden({
      lineas: [linea({ costoEstimado: null, costoReal: null, desvio: null })],
      items: [item({ costoUnitarioEstimado: null, total: null, totalConIva: null })],
    })
    expect(fila).toMatchObject({ costoEstimado: null, costoReal: null, total: null })
  })

  it('el item se busca por el orden, no por la posición', () => {
    const filas = filasDeOrden({
      lineas: [linea({ orden: 2 }), linea({ orden: 1, descripcion: 'Otra' })],
      items: [item({ orden: 1, porcentajeIva: 10.5 }), item({ orden: 2, porcentajeIva: 21 })],
    })
    expect(filas.map((f) => [f.descripcion, f.porcentajeIva])).toEqual([
      ['Yerba', 21],
      ['Otra', 10.5],
    ])
  })

  it('un concepto se marca y no tiene cuenta de bultos ni recepción', () => {
    const [fila] = filasDeOrden({
      lineas: [linea({ idArticulo: null, recibida: null, faltante: null, costoReal: null, desvio: null })],
      items: [item({ idArticulo: null, bultos: null, unidadesPorBulto: null })],
    })
    expect(fila).toMatchObject({ esConcepto: true, textoDeBultos: null, recibida: null, desvio: null })
  })

  it('unidades sueltas junto a los bultos no muestra la cuenta de bultos', () => {
    const [fila] = filasDeOrden({ lineas: [linea()], items: [item({ unidades: 2 })] })
    expect(fila.textoDeBultos).toBeNull()
  })

  it('sin item (el rol no ve importes) deja vacío lo que viene de él', () => {
    const [fila] = filasDeOrden({ lineas: [linea()], items: [] })
    expect(fila).toMatchObject({ textoDeBultos: null, descuentoPorcentaje: null, porcentajeIva: 0, total: null })
  })
})
