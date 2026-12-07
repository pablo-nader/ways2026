import { describe, expect, it } from 'vitest'
import { encabezadoDeOrdenVacio } from '../../api/ordenesDeCompra'
import { lineaDeCompraVacia, type LineaDeCompraFormulario } from '../../api/lineaDeCompra'
import { mensajeDeLoQueImpideGuardarOrden, textoDeLineasIncompletas } from './validacionDeOrden'

const encabezado = { ...encabezadoDeOrdenVacio(), idProveedor: 4, idPuntoVenta: 9 }
const completa = (clave = 1): LineaDeCompraFormulario => ({ ...lineaDeCompraVacia(clave), idArticulo: 10, descripcion: 'Yerba', cantidad: '5', idAlicuotaIva: 3 })

const impedimento = (cambios: Partial<Parameters<typeof mensajeDeLoQueImpideGuardarOrden>[0]> = {}) =>
  mensajeDeLoQueImpideGuardarOrden({ encabezado, lineas: [completa(), lineaDeCompraVacia(2)], hoy: '2026-12-06', fechaOriginal: '', ...cambios })

describe('mensajeDeLoQueImpideGuardarOrden', () => {
  it('una orden completa se puede guardar, aunque no tenga costo ni fecha', () => {
    expect(impedimento()).toBeNull()
  })

  it('pide el proveedor y el punto de venta, en ese orden', () => {
    expect(impedimento({ encabezado: { ...encabezado, idProveedor: '', idPuntoVenta: '' } })).toBe('Elegí un proveedor.')
    expect(impedimento({ encabezado: { ...encabezado, idPuntoVenta: '' } })).toBe('Elegí un punto de venta.')
  })

  it('una fecha esperada anterior a hoy se rechaza, salvo la que la orden ya traía', () => {
    expect(impedimento({ encabezado: { ...encabezado, fechaEsperada: '2026-12-05' } })).toBe('La fecha esperada no puede ser anterior a hoy.')
    expect(impedimento({ encabezado: { ...encabezado, fechaEsperada: '2026-12-05' }, fechaOriginal: '2026-12-05' })).toBeNull()
    expect(impedimento({ encabezado: { ...encabezado, fechaEsperada: '2026-12-06' } })).toBeNull()
  })

  it('una fila con datos a medio llenar bloquea, y sin ninguna línea no se guarda', () => {
    expect(impedimento({ lineas: [completa(), { ...completa(2), cantidad: '' }] })).toBe(textoDeLineasIncompletas(1))
    expect(impedimento({ lineas: [lineaDeCompraVacia(1)] })).toBe('La orden necesita al menos una línea.')
  })
})

describe('textoDeLineasIncompletas', () => {
  it('concuerda en singular y plural', () => {
    expect(textoDeLineasIncompletas(1)).toBe('1 línea incompleta — complétela o quítela para poder guardar.')
    expect(textoDeLineasIncompletas(3)).toBe('3 líneas incompletas — complételas o quítelas para poder guardar.')
  })
})
