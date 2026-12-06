import { describe, expect, it } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import { mensajeDeCodigoDeCompra, mensajeDeErrorDeCompra, MENSAJE_DE_TOTAL_NO_POSITIVO } from './erroresDeCompra'
import { mensajeDeErrorDeEdicion } from './errorDeEdicionDeCompra'
import { MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES } from './proveedorDeCompra'

describe('mensajeDeCodigoDeCompra', () => {
  it('el total no positivo se dice con la sugerencia de la nota de crédito', () => {
    expect(mensajeDeCodigoDeCompra(new ErrorApi(400, 'total_de_compra_no_positivo', 'x'))).toBe(MENSAJE_DE_TOTAL_NO_POSITIVO)
  })

  it('los datos fiscales faltantes se dicen igual que el aviso del editor', () => {
    expect(mensajeDeCodigoDeCompra(new ErrorApi(409, 'proveedor_sin_datos_fiscales', 'Falta el CUIT'))).toBe(MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES)
  })

  it('el stock negativo conserva el motivo del servidor, que nombra el artículo, y tiene copia propia si no lo trae', () => {
    expect(mensajeDeCodigoDeCompra(new ErrorApi(409, 'compra_stock_negativo', 'Leche quedaría en -3'))).toBe('Leche quedaría en -3')
    expect(mensajeDeCodigoDeCompra(new ErrorApi(409, 'compra_stock_negativo', ''))).toBe('Las líneas con cantidad negativa dejarían el stock en negativo.')
  })

  it('un código sin copia propia, o un error que no es del servidor, devuelven null', () => {
    expect(mensajeDeCodigoDeCompra(new ErrorApi(409, 'compra_duplicada', 'Ya existe'))).toBeNull()
    expect(mensajeDeCodigoDeCompra(new Error('red'))).toBeNull()
  })
})

describe('mensajeDeErrorDeCompra', () => {
  it('usa la copia del código, luego el mensaje del servidor y por último el texto por defecto', () => {
    expect(mensajeDeErrorDeCompra(new ErrorApi(400, 'total_de_compra_no_positivo', 'x'), 'defecto')).toBe(MENSAJE_DE_TOTAL_NO_POSITIVO)
    expect(mensajeDeErrorDeCompra(new ErrorApi(409, 'compra_duplicada', 'Ya existe'), 'defecto')).toBe('Ya existe')
    expect(mensajeDeErrorDeCompra(new Error('red'), 'defecto')).toBe('defecto')
  })

  it('la edición de una confirmada usa las mismas copias', () => {
    expect(mensajeDeErrorDeEdicion(new ErrorApi(400, 'total_de_compra_no_positivo', 'x'))).toBe(MENSAJE_DE_TOTAL_NO_POSITIVO)
    expect(mensajeDeErrorDeEdicion(new ErrorApi(409, 'proveedor_sin_datos_fiscales', 'x'))).toBe(MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES)
  })
})
