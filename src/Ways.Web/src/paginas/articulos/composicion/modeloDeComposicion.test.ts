import { describe, expect, it } from 'vitest'
import type { ComposicionDeArticulo } from '../../../api/composicion'
import {
  alcanzaDeFila,
  alcanzaTotal,
  borradorDesde,
  cantidadDeFila,
  costoDeFila,
  costoTotal,
  costoUnitarioDeFila,
  filaDeCandidato,
  filaDeConceptoNuevo,
  formatearCantidad,
  motivoDeComposicionNoAdmitida,
  motivoDeRecetaNoGuardable,
  solicitudDeComposicion,
  type FilaDeComponente,
  type FilaDeConcepto,
} from './modeloDeComposicion'

function componente(sobrescribir: Partial<FilaDeComponente> = {}): FilaDeComponente {
  return {
    clave: 'componente-1',
    tipo: 'componente',
    idArticulo: 1,
    codigoInterno: '2301',
    nombre: 'Pebete',
    unidadVenta: 'Unidad',
    cantidad: '1',
    costoUnitario: 320,
    stock: 38,
    ...sobrescribir,
  }
}

function concepto(sobrescribir: Partial<FilaDeConcepto> = {}): FilaDeConcepto {
  return { clave: 'c', tipo: 'concepto', nombre: 'Film', cantidad: '1', costoUnitario: '45', ...sobrescribir }
}

const RECETA = [
  componente(),
  componente({ clave: 'componente-2', idArticulo: 2, nombre: 'Jamón', unidadVenta: 'Peso', cantidad: '0,100', costoUnitario: 12400, stock: 2.35 }),
  componente({ clave: 'componente-3', idArticulo: 3, nombre: 'Mayonesa', cantidad: '2', costoUnitario: 95, stock: 140 }),
  concepto(),
]

const ARTICULO = { unidadVenta: 'Unidad' as const, controlaLote: false, enFamilia: false }

describe('cantidades y costos de la receta', () => {
  it('por unidad solo admite enteros y por peso hasta tres decimales, siempre mayor a cero', () => {
    expect(cantidadDeFila(componente({ cantidad: '2' }))).toBe(2)
    expect(cantidadDeFila(componente({ cantidad: '1,5' }))).toBeNull()
    expect(cantidadDeFila(componente({ cantidad: '0' }))).toBeNull()
    expect(cantidadDeFila(componente({ unidadVenta: 'Peso', cantidad: '0.125' }))).toBe(0.125)
    expect(cantidadDeFila(componente({ unidadVenta: 'Peso', cantidad: '0,1255' }))).toBeNull()
    expect(cantidadDeFila(concepto({ cantidad: '0,5' }))).toBe(0.5)
  })

  it('el costo de un concepto no es negativo y tiene hasta dos decimales', () => {
    expect(costoUnitarioDeFila(concepto({ costoUnitario: '45,50' }))).toBe(45.5)
    expect(costoUnitarioDeFila(concepto({ costoUnitario: '45,505' }))).toBeNull()
    expect(costoUnitarioDeFila(concepto({ costoUnitario: '-1' }))).toBeNull()
    expect(costoUnitarioDeFila(concepto({ costoUnitario: '' }))).toBeNull()
  })

  it('el costo de la fila es cantidad por costo unitario y el total su suma', () => {
    expect(costoDeFila(RECETA[1])).toBe(1240)
    expect(costoTotal(RECETA)).toBe(320 + 1240 + 190 + 45)
  })

  it('el total se redondea sobre la suma, no renglón por renglón', () => {
    const medio = { unidadVenta: 'Peso' as const, cantidad: '0,005', costoUnitario: 1 }
    expect(costoTotal([componente(medio), componente({ ...medio, clave: 'b' })])).toBe(0.01)
  })

  it('sin algún costo, con una cantidad inválida o sin renglones no hay total parcial', () => {
    expect(costoTotal([])).toBeNull()
    expect(costoTotal([componente(), componente({ clave: 'b', costoUnitario: null })])).toBeNull()
    expect(costoTotal([componente(), componente({ clave: 'b', cantidad: '' })])).toBeNull()
  })
})

describe('alcanza para', () => {
  it('es el mínimo entero entre los componentes; los conceptos no cuentan', () => {
    expect(alcanzaDeFila(RECETA[0])).toBe(38)
    expect(alcanzaDeFila(RECETA[1])).toBe(23)
    expect(alcanzaDeFila(RECETA[3])).toBeNull()
    expect(alcanzaTotal(RECETA)).toBe(23)
  })

  it('una división exacta no pierde una unidad por el ruido binario', () => {
    expect(alcanzaDeFila(componente({ unidadVenta: 'Peso', cantidad: '0,1', stock: 0.3 }))).toBe(3)
  })

  it('con stock negativo es cero y sin stock conocido no hay dato', () => {
    expect(alcanzaDeFila(componente({ stock: -4 }))).toBe(0)
    expect(alcanzaDeFila(componente({ stock: null }))).toBeNull()
    expect(alcanzaTotal([componente({ stock: null })])).toBeNull()
  })
})

describe('el pedido y la validación', () => {
  it('manda números en las dos listas', () => {
    expect(solicitudDeComposicion({ compuesto: true, filas: [RECETA[1], concepto({ nombre: ' Film ', costoUnitario: '45,5' })] })).toEqual({
      componentes: [{ idArticulo: 2, cantidad: 0.1 }],
      conceptos: [{ nombre: 'Film', cantidad: 1, costoUnitario: 45.5 }],
    })
  })

  it('apagado manda las dos listas vacías aunque conserve las filas', () => {
    expect(solicitudDeComposicion({ compuesto: false, filas: RECETA })).toEqual({ componentes: [], conceptos: [] })
  })

  it('un compuesto necesita un componente y todos los datos', () => {
    const motivo = (filas: Parameters<typeof motivoDeRecetaNoGuardable>[0]['filas']) =>
      motivoDeRecetaNoGuardable({ compuesto: true, filas }, ARTICULO)

    expect(motivoDeRecetaNoGuardable({ compuesto: false, filas: [] }, { ...ARTICULO, controlaLote: true })).toBeNull()
    expect(motivo(RECETA)).toBeNull()
    expect(motivo([])).toBe('Falta un artículo componente.')
    expect(motivo([concepto()])).toBe('Falta un artículo componente.')
    expect(motivo([componente({ cantidad: '' })])).toBe('Hay una cantidad vacía o inválida.')
    expect(motivo([componente(), concepto({ nombre: '  ' })])).toBe('Hay un concepto sin nombre.')
    expect(motivo([componente(), concepto({ costoUnitario: '' })])).toBe('Hay un concepto con el costo vacío o inválido.')
  })

  it.each([
    [{ enFamilia: true }, 'Un artículo de una familia no puede ser compuesto.'],
    [{ unidadVenta: 'Importe' as const }, 'Un artículo compuesto no puede venderse por importe.'],
    [{ controlaLote: true }, 'Un artículo compuesto no controla lotes.'],
  ])('el artículo %o no admite ser compuesto', (cambio, mensaje) => {
    expect(motivoDeComposicionNoAdmitida({ ...ARTICULO, ...cambio })).toBe(mensaje)
    expect(motivoDeRecetaNoGuardable({ compuesto: true, filas: RECETA }, { ...ARTICULO, ...cambio })).toBe(mensaje)
  })

  it('vendido por peso solo admite componentes por peso', () => {
    const porPeso = { ...ARTICULO, unidadVenta: 'Peso' as const }

    expect(motivoDeComposicionNoAdmitida(porPeso)).toBeNull()
    expect(motivoDeRecetaNoGuardable({ compuesto: true, filas: RECETA }, porPeso)).toBe(
      'Un artículo compuesto que se vende por peso solo admite componentes por peso.',
    )
    expect(motivoDeRecetaNoGuardable({ compuesto: true, filas: [RECETA[1], concepto()] }, porPeso)).toBeNull()
  })

  it('una cantidad por peso se muestra con tres decimales y por unidad sin ellos', () => {
    expect(filaDeCandidato({ idArticulo: 2, codigoInterno: '1180', nombre: 'Jamón', unidadVenta: 'Peso', activo: true, costoUnitario: 1, stock: 1 }).cantidad).toBe('1,000')
    expect(formatearCantidad(2.35, 'Peso')).toBe('2,350')
    expect(formatearCantidad(1200, 'Unidad')).toBe('1.200')
    expect(filaDeConceptoNuevo('x')).toEqual({ clave: 'x', tipo: 'concepto', nombre: '', cantidad: '1', costoUnitario: '' })
  })

  it('arma el borrador desde la respuesta, con los costos ocultos vacíos', () => {
    const respuesta: ComposicionDeArticulo = {
      idArticulo: 9,
      esCompuesto: true,
      componentes: [
        { idArticulo: 2, codigoInterno: '1180', nombre: 'Jamón', unidadVenta: 'Peso', activo: true, cantidad: 0.1, costoUnitario: null, costo: null, stock: 2.35, alcanzaPara: 23 },
      ],
      conceptos: [{ nombre: 'Film', cantidad: 1, costoUnitario: null, costo: null }],
      costoTotal: null,
      alcanzaPara: 23,
    }
    const borrador = borradorDesde(respuesta)

    expect(borrador.compuesto).toBe(true)
    expect(borrador.filas.map((f) => [f.tipo, f.cantidad, f.costoUnitario])).toEqual([
      ['componente', '0,100', null],
      ['concepto', '1', ''],
    ])
    expect(costoTotal(borrador.filas)).toBeNull()
  })
})
