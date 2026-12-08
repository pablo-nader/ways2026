import { describe, expect, it } from 'vitest'
import { ErrorApi } from '../api/cliente'
import type { ProveedorConPedidos } from '../api/proveedores'
import { aAlta, aFormulario, errorAlGuardarProveedor, formularioVacio } from './proveedorFormulario'

function proveedor(sobrescribir: Partial<ProveedorConPedidos> = {}): ProveedorConPedidos {
  return {
    id: 4,
    razonSocial: 'Distribuidora SA',
    nombreFantasia: null,
    cuit: null,
    idCondicionFiscal: 1,
    domicilio: null,
    telefono: null,
    email: null,
    vendedor: null,
    celularVendedor: null,
    supervisor: null,
    celularSupervisor: null,
    margen: null,
    observaciones: null,
    activo: true,
    idEmpresa: null,
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
    pedidos: { cualquierDia: true, demoraDias: 1, dias: [] },
    ...sobrescribir,
  }
}

describe('formularioVacio', () => {
  it('un proveedor nuevo arranca sin percepciones ni precios con IVA incluido', () => {
    expect(formularioVacio()).toMatchObject({ percibeIibb: false, percibeIva: false, preciosIncluyenIva: false })
  })
})

describe('aFormulario', () => {
  it('copia los tres flags del proveedor', () => {
    expect(aFormulario(proveedor({ percibeIibb: true, percibeIva: false, preciosIncluyenIva: true }))).toMatchObject({
      percibeIibb: true,
      percibeIva: false,
      preciosIncluyenIva: true,
    })
  })
})

describe('aAlta', () => {
  it('una edición devuelve la empresa de la fila y un alta o una fila de todo el tenant mandan null', () => {
    expect(aAlta(aFormulario(proveedor({ idEmpresa: 5 }))).idEmpresa).toBe(5)
    expect(aAlta(aFormulario(proveedor({ idEmpresa: null }))).idEmpresa).toBeNull()
    expect(aAlta(formularioVacio()).idEmpresa).toBeNull()
  })

  it('manda los tres flags tal cual salen del formulario', () => {
    const alta = aAlta({ ...aFormulario(proveedor()), percibeIibb: true, percibeIva: true, preciosIncluyenIva: true })

    expect(alta).toMatchObject({ percibeIibb: true, percibeIva: true, preciosIncluyenIva: true })
  })

  it('un flag apagado viaja como false, nunca ausente', () => {
    const alta = aAlta(aFormulario(proveedor({ percibeIibb: true })))
    const apagada = aAlta({ ...aFormulario(proveedor({ percibeIibb: true })), percibeIibb: false })

    expect(alta.percibeIibb).toBe(true)
    expect(apagada.percibeIibb).toBe(false)
    expect(Object.keys(apagada)).toEqual(expect.arrayContaining(['percibeIibb', 'percibeIva', 'preciosIncluyenIva']))
  })

  it('conserva el resto del mapeo: vacío a null, condición fiscal requerida, margen numérico', () => {
    const alta = aAlta({ ...aFormulario(proveedor()), nombreFantasia: '  ', margen: '12.5', idCondicionFiscal: '' })

    expect(alta.nombreFantasia).toBeNull()
    expect(alta.margen).toBe(12.5)
    expect(aAlta({ ...aFormulario(proveedor()), margen: '12,5' }).margen).toBe(12.5)
    expect(alta.idCondicionFiscal).toBe(0)
  })
})

describe('pedidos y CUIT guardado', () => {
  const pedidos = { cualquierDia: false, demoraDias: 3, dias: [{ diaPedido: 4, diaEntrega: 6 }] }

  it('un alta arranca con cualquier día y entrega a 1 día, sin CUIT guardado', () => {
    expect(formularioVacio()).toMatchObject({ cuitGuardado: null, pedidos: { cualquierDia: true, demoraDias: 1, dias: [] } })
    expect(aAlta(formularioVacio()).pedidos).toEqual({ cualquierDia: true, demoraDias: 1, dias: [], seCompraPersonalmente: false })
  })

  it('una edición sin cambios en los pedidos no los manda: el servidor conserva los guardados', () => {
    expect(aAlta(aFormulario(proveedor({ pedidos })))).not.toHaveProperty('pedidos')
  })

  it.each([
    ['el día de pedido', { ...pedidos, dias: [{ diaPedido: 5, diaEntrega: 6 }] }],
    ['el día de entrega', { ...pedidos, dias: [{ diaPedido: 4, diaEntrega: 5 }] }],
    ['la cantidad de renglones', { ...pedidos, dias: [...pedidos.dias, { diaPedido: 1, diaEntrega: 2 }] }],
    ['cualquier día', { ...pedidos, cualquierDia: true }],
    ['la demora', { ...pedidos, demoraDias: 5 }],
  ])('una edición que cambia %s manda los pedidos', (_, cambiados) => {
    const alta = aAlta({ ...aFormulario(proveedor({ pedidos })), pedidos: cambiados })

    expect(alta).toHaveProperty('pedidos')
  })

  it('los mismos renglones en otro orden no cuentan como cambio', () => {
    const dias = [
      { diaPedido: 1, diaEntrega: 2 },
      { diaPedido: 4, diaEntrega: 6 },
    ]
    const formulario = aFormulario(proveedor({ pedidos: { ...pedidos, dias } }))

    expect(aAlta({ ...formulario, pedidos: { ...pedidos, dias: [dias[1], dias[0]] } })).not.toHaveProperty('pedidos')
  })

  it('con cualquier día, destildar y volver a tildar no cuenta como cambio', () => {
    const formulario = aFormulario(proveedor())
    const idaYVuelta = { cualquierDia: true, demoraDias: 1, dias: [{ diaPedido: 1, diaEntrega: 2 }] }

    expect(aAlta({ ...formulario, pedidos: idaYVuelta })).not.toHaveProperty('pedidos')
  })

  it('una compra personal viaja con el tilde, la entrega en el día del pedido y la demora 0', () => {
    const formulario = aFormulario(proveedor({ pedidos }))
    const compra = { ...pedidos, seCompraPersonalmente: true }

    expect(aAlta({ ...formulario, pedidos: compra }).pedidos).toEqual({
      cualquierDia: false,
      demoraDias: 0,
      dias: [{ diaPedido: 4, diaEntrega: 4 }],
      seCompraPersonalmente: true,
    })
  })

  it('con cualquier día los renglones del formulario no viajan', () => {
    const formulario = aFormulario(proveedor({ pedidos }))

    expect(aAlta({ ...formulario, pedidos: { ...pedidos, cualquierDia: true } }).pedidos).toEqual({
      cualquierDia: true,
      demoraDias: 3,
      dias: [],
    })
  })

  it('recuerda el CUIT guardado y no lo manda en el cuerpo', () => {
    const formulario = aFormulario(proveedor({ cuit: '30-71234567-8' }))

    expect(formulario.cuitGuardado).toBe('30-71234567-8')
    expect(aAlta(formulario)).not.toHaveProperty('cuitGuardado')
  })
})

describe('errorAlGuardarProveedor', () => {
  it.each(['cuit_invalido', 'cuit_duplicado', 'cuit_muy_largo'])('%s va en el CUIT', (codigo) => {
    expect(errorAlGuardarProveedor(new ErrorApi(400, codigo, 'Mensaje'))).toEqual({ campo: 'cuit', mensaje: 'Mensaje' })
  })

  it.each([
    'dias_pedido_requeridos',
    'dias_pedido_no_corresponden',
    'dia_pedido_repetido',
    'dia_invalido',
    'demora_entrega_invalida',
    'entrega_en_compra_personal',
  ])('%s va en pedidos y entregas', (codigo) => {
    expect(errorAlGuardarProveedor(new ErrorApi(400, codigo, 'Mensaje'))).toEqual({ campo: 'pedidos', mensaje: 'Mensaje' })
  })

  it('cualquier otro código queda como error general', () => {
    expect(errorAlGuardarProveedor(new ErrorApi(400, 'margen_invalido', 'Mensaje'))).toEqual({ campo: null, mensaje: 'Mensaje' })
  })

  it('un fallo que no es de la API se informa sin detalle', () => {
    expect(errorAlGuardarProveedor(new Error('red'))).toEqual({ campo: null, mensaje: 'No se pudo guardar.' })
  })
})
