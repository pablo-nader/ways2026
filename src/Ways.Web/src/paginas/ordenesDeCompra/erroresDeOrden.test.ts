import { describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import { ordenCambioDeEstado, textoDeErrorDeGuardadoDeOrden } from './erroresDeOrden'

vi.mock('../../api/cliente', () => ({
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

describe('textoDeErrorDeGuardadoDeOrden', () => {
  it.each([
    [409, 'orden_compra_no_editable', 'La orden ya no está pendiente: no se puede editar.'],
    [409, 'orden_compra_proveedor_con_compras_ligadas', 'La orden tiene compras ligadas: no se puede cambiar el proveedor.'],
    [400, 'orden_compra_punto_venta_inmutable', 'El punto de venta de una orden no se puede cambiar.'],
    [400, 'orden_compra_sin_items', 'La orden necesita al menos una línea.'],
    [400, 'concepto_sin_alicuota_iva', 'Una línea por concepto necesita su alícuota de IVA.'],
    [409, 'orden_lote_proveedor_inmutable', 'El proveedor de una orden recurrente no se puede cambiar.'],
    [400, 'alcance_requerido', 'Elegí si el cambio es para esta orden o para todas las pendientes del lote.'],
    [400, 'alcance_invalido', 'El alcance del cambio no es válido.'],
    [400, 'alcance_no_aplica', 'Esta orden no pertenece a un lote recurrente: el cambio es solo para ella.'],
  ])('%i %s se explica en castellano y sin el mensaje crudo', (estado, codigo, esperado) => {
    expect(textoDeErrorDeGuardadoDeOrden(new ErrorApi(estado, codigo, 'mensaje crudo del servidor'))).toBe(esperado)
  })

  it('un código sin texto propio usa el mensaje del servidor', () => {
    expect(textoDeErrorDeGuardadoDeOrden(new ErrorApi(400, 'referencia_invalida', 'No existe el artículo 9.'))).toBe('No existe el artículo 9.')
  })

  it('un fallo que no es del servidor no inventa un motivo', () => {
    expect(textoDeErrorDeGuardadoDeOrden(new Error('caído'))).toBe('No se pudo guardar la orden de compra.')
  })
})

describe('ordenCambioDeEstado', () => {
  it('una orden que ya no es editable o ya no existe pide volver a leerla; el resto de los rechazos, no', () => {
    expect(ordenCambioDeEstado(new ErrorApi(409, 'orden_compra_no_editable', ''))).toBe(true)
    expect(ordenCambioDeEstado(new ErrorApi(404, 'no_encontrado', ''))).toBe(true)
    expect(ordenCambioDeEstado(new ErrorApi(409, 'orden_compra_proveedor_con_compras_ligadas', ''))).toBe(false)
    expect(ordenCambioDeEstado(new ErrorApi(400, 'orden_compra_sin_items', ''))).toBe(false)
    expect(ordenCambioDeEstado(new Error('caído'))).toBe(false)
  })
})
