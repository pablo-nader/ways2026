import { describe, expect, it } from 'vitest'
import {
  diferenciaDelPago,
  importeInicialDeAplicacion,
  notasDeCreditoSolicitadas,
  prepararAplicacionDeNotaDeCredito,
  primerCreditoExcedido,
  totalDeSeleccion,
  fechaDeHoyParaPago,
  pagosAplicablesVisibles,
  prepararPagoDeCompra,
  sePuedeAjustarElRedondeo,
  sePuedeCerrarEnCero,
  sePuedePagarLaCompra,
  textoDePagoRegistrado,
  textoDeRedondeo,
  type PagoDeCompraFormulario,
} from './compras'
import type { ResultadoDePagoDeCompra } from './tipos'
import type { LineaDePagoEditable } from './lineasDePago'

const HOY = '2026-10-03'

function linea(sobrescribir: Partial<LineaDePagoEditable> = {}): LineaDePagoEditable {
  return { clave: 1, idMedioPago: 7, importe: 400, referencia: '', ...sobrescribir }
}

function formulario(sobrescribir: Partial<PagoDeCompraFormulario> = {}): PagoDeCompraFormulario {
  return { lineas: [linea()], fecha: HOY, concepto: '', ...sobrescribir }
}

function error(f: PagoDeCompraFormulario, saldo = 1000): string | null {
  const resultado = prepararPagoDeCompra(f, saldo, HOY)
  return 'error' in resultado ? resultado.error : null
}

describe('prepararPagoDeCompra', () => {
  it('arma la solicitud con el concepto en blanco como null y la referencia en blanco como null', () => {
    expect(prepararPagoDeCompra(formulario({ concepto: '   ' }), 1000, HOY)).toEqual({
      solicitud: { fecha: HOY, lineas: [{ idMedioPago: 7, importe: 400, referencia: null }], concepto: null },
    })
  })

  it('recorta el concepto escrito', () => {
    expect(prepararPagoDeCompra(formulario({ concepto: '  Saldo final ' }), 1000, HOY)).toEqual({
      solicitud: { fecha: HOY, lineas: [{ idMedioPago: 7, importe: 400, referencia: null }], concepto: 'Saldo final' },
    })
  })

  it('manda una línea por medio, en orden, con su referencia recortada', () => {
    const f = formulario({
      lineas: [linea({ clave: 1, idMedioPago: 7, importe: 600 }), linea({ clave: 2, idMedioPago: 9, importe: 400, referencia: ' Op 55 ' })],
    })
    expect(prepararPagoDeCompra(f, 1000, HOY)).toEqual({
      solicitud: {
        fecha: HOY,
        lineas: [
          { idMedioPago: 7, importe: 600, referencia: null },
          { idMedioPago: 9, importe: 400, referencia: 'Op 55' },
        ],
        concepto: null,
      },
    })
  })

  it('acepta pagar exactamente el saldo pendiente repartido en varias líneas y una fecha retroactiva', () => {
    const f = formulario({
      lineas: [linea({ clave: 1, importe: 600.5 }), linea({ clave: 2, idMedioPago: 9, importe: 399.5 })],
      fecha: '2026-09-01',
    })
    expect(error(f)).toBeNull()
  })

  it.each([null, 0, -5])('rechaza una línea con importe que no es positivo (%s)', (importe) => {
    expect(error(formulario({ lineas: [linea({ importe })] }))).toBe('Línea 1: ingresá un importe mayor a 0.')
  })

  it('acepta un total mayor al saldo pendiente: el excedente queda a favor', () => {
    const f = formulario({ lineas: [linea({ clave: 1, importe: 600 }), linea({ clave: 2, importe: 400.01 })] })
    expect(error(f)).toBeNull()
  })

  it('con pagos a cuenta y una línea vacía manda solo las aplicaciones, sin concepto', () => {
    const f = formulario({
      lineas: [linea({ idMedioPago: '', importe: null })],
      concepto: 'Un concepto que no tiene a qué ponerse',
      aplicaciones: [{ idPago: 5, importe: 300 }],
    })
    expect(prepararPagoDeCompra(f, 1000, HOY)).toEqual({
      solicitud: { fecha: HOY, lineas: [], concepto: null, aplicaciones: [{ idPago: 5, importe: 300 }] },
    })
  })

  it('con pagos a cuenta descarta la línea vacía (sin medio y con importe 0) y conserva las demás', () => {
    const f = formulario({
      lineas: [linea({ clave: 1, idMedioPago: '', importe: 0 }), linea({ clave: 2, idMedioPago: 9, importe: 50 })],
      concepto: 'Saldo',
      aplicaciones: [{ idPago: 5, importe: 300 }],
    })
    expect(prepararPagoDeCompra(f, 1000, HOY)).toEqual({
      solicitud: {
        fecha: HOY,
        lineas: [{ idMedioPago: 9, importe: 50, referencia: null }],
        concepto: 'Saldo',
        aplicaciones: [{ idPago: 5, importe: 300 }],
      },
    })
  })

  it('con pagos a cuenta, un importe tipeado sin medio es un error y no se descarta en silencio', () => {
    const f = formulario({
      lineas: [linea({ clave: 1, idMedioPago: '', importe: null }), linea({ clave: 2, idMedioPago: '', importe: 120 })],
      aplicaciones: [{ idPago: 5, importe: 300 }],
    })
    expect(error(f)).toBe('Elegí el medio de la línea 2.')
  })

  it('con pagos a cuenta y un medio elegido manda las líneas y las aplicaciones', () => {
    const f = formulario({ aplicaciones: [{ idPago: 5, importe: 300 }] })
    expect(prepararPagoDeCompra(f, 1000, HOY)).toEqual({
      solicitud: {
        fecha: HOY,
        lineas: [{ idMedioPago: 7, importe: 400, referencia: null }],
        concepto: null,
        aplicaciones: [{ idPago: 5, importe: 300 }],
      },
    })
  })

  it('con un medio elegido y un importe vacío rechaza la línea aunque haya pagos a cuenta', () => {
    const f = formulario({ lineas: [linea({ importe: null })], aplicaciones: [{ idPago: 5, importe: 300 }] })
    expect(error(f)).toBe('Línea 1: ingresá un importe mayor a 0.')
  })

  it('rechaza aplicar más que el saldo pendiente o un importe a aplicar que no es positivo', () => {
    const sinMedio = linea({ idMedioPago: '', importe: null })
    expect(error(formulario({ lineas: [sinMedio], aplicaciones: [{ idPago: 5, importe: 1000.01 }] }))).toBe(
      'Lo aplicado de pagos a cuenta no puede superar el saldo pendiente de la compra.',
    )
    expect(error(formulario({ lineas: [sinMedio], aplicaciones: [{ idPago: 5, importe: 0 }] }))).toBe(
      'El importe de cada pago a aplicar tiene que ser mayor a 0.',
    )
  })

  describe('lo aplicado por encima del saldo con tolerancia', () => {
    const sinMedio = linea({ idMedioPago: '', importe: null })
    const aplicando = (importe: number, cerrarEnCero?: boolean) =>
      formulario({ lineas: [sinMedio], aplicaciones: [{ idPago: 5, importe }], cerrarEnCero })

    it('con «Cerrar en cero» acepta aplicar hasta justo la tolerancia y lo manda', () => {
      expect(prepararPagoDeCompra(aplicando(1500, true), 1000, HOY, 500)).toEqual({
        solicitud: { fecha: HOY, lineas: [], concepto: null, aplicaciones: [{ idPago: 5, importe: 1500 }], cerrarEnCero: true },
      })
    })

    it('un centavo más allá de la tolerancia lo rechaza aunque esté tildado', () => {
      const resultado = prepararPagoDeCompra(aplicando(1500.01, true), 1000, HOY, 500)
      expect(resultado).toEqual({ error: expect.stringMatching(/más de \$\s500,00 de tolerancia/) })
    })

    it('sin «Cerrar en cero» dentro de la tolerancia pide tildarlo', () => {
      expect(prepararPagoDeCompra(aplicando(1500), 1000, HOY, 500)).toEqual({
        error: 'Lo aplicado supera el saldo pendiente: tildá "Cerrar en cero" o bajá el importe a aplicar.',
      })
    })

    it('sin tolerancia conocida mantiene el rechazo de siempre', () => {
      expect(prepararPagoDeCompra(aplicando(1000.01, true), 1000, HOY)).toEqual({
        error: 'Lo aplicado de pagos a cuenta no puede superar el saldo pendiente de la compra.',
      })
    })

    it('aplicar exactamente el saldo no necesita tolerancia ni tilde', () => {
      expect('solicitud' in prepararPagoDeCompra(aplicando(1000), 1000, HOY, 500)).toBe(true)
    })
  })

  it('rechaza una fecha vacía y una fecha futura', () => {
    expect(error(formulario({ fecha: '' }))).toBe('Elegí la fecha del pago.')
    expect(error(formulario({ fecha: '2026-10-04' }))).toBe('La fecha del pago no puede ser futura.')
  })

  it('rechaza una línea sin medio de pago, nombrando su número', () => {
    const f = formulario({ lineas: [linea({ clave: 1 }), linea({ clave: 2, idMedioPago: '' })] })
    expect(error(f)).toBe('Línea 2: elegí el medio de pago.')
  })
})

describe('prepararPagoDeCompra — cerrar en cero', () => {
  it('manda cerrarEnCero solo cuando se pidió', () => {
    const base = { fecha: HOY, lineas: [{ idMedioPago: 7, importe: 400, referencia: null }], concepto: null }
    expect(prepararPagoDeCompra(formulario({ cerrarEnCero: true }), 1000, HOY)).toEqual({
      solicitud: { ...base, cerrarEnCero: true },
    })
    expect(prepararPagoDeCompra(formulario({ cerrarEnCero: false }), 1000, HOY)).toEqual({ solicitud: base })
    expect(prepararPagoDeCompra(formulario(), 1000, HOY)).toEqual({ solicitud: base })
  })
})

describe('diferenciaDelPago', () => {
  it('es positiva si falta pagar, negativa si se paga de más y cero si cierra justo', () => {
    expect(diferenciaDelPago(1503.5, 0, 1500)).toBe(3.5)
    expect(diferenciaDelPago(1430.25, 0, 1500)).toBe(-69.75)
    expect(diferenciaDelPago(1000, 300, 700)).toBe(0)
  })

  it('descuenta lo aplicado de pagos a cuenta y no arrastra el error binario de los decimales', () => {
    expect(diferenciaDelPago(100.1, 0.1, 100)).toBe(0)
  })
})

describe('sePuedeCerrarEnCero', () => {
  it('exige una diferencia distinta de cero que no supere la tolerancia, en cualquier sentido', () => {
    expect(sePuedeCerrarEnCero(3.5, 500)).toBe(true)
    expect(sePuedeCerrarEnCero(-69.75, 500)).toBe(true)
    expect(sePuedeCerrarEnCero(500, 500)).toBe(true)
    expect(sePuedeCerrarEnCero(-500.01, 500)).toBe(false)
    expect(sePuedeCerrarEnCero(0, 500)).toBe(false)
  })

  it('sin tolerancia conocida no se ofrece', () => {
    expect(sePuedeCerrarEnCero(3.5, null)).toBe(false)
  })

  it('con tolerancia cero nunca aplica', () => {
    expect(sePuedeCerrarEnCero(0.01, 0)).toBe(false)
  })
})

describe('sePuedeAjustarElRedondeo', () => {
  it('solo una confirmada con saldo de hasta la tolerancia', () => {
    expect(sePuedeAjustarElRedondeo({ estado: 'Confirmada', saldoPendiente: 3.5 }, 500)).toBe(true)
    expect(sePuedeAjustarElRedondeo({ estado: 'Confirmada', saldoPendiente: 500 }, 500)).toBe(true)
    expect(sePuedeAjustarElRedondeo({ estado: 'Confirmada', saldoPendiente: 500.01 }, 500)).toBe(false)
    expect(sePuedeAjustarElRedondeo({ estado: 'Confirmada', saldoPendiente: 0 }, 500)).toBe(false)
    expect(sePuedeAjustarElRedondeo({ estado: 'Confirmada', saldoPendiente: 3.5 }, null)).toBe(false)
    expect(sePuedeAjustarElRedondeo({ estado: 'Borrador', saldoPendiente: 3.5 }, 500)).toBe(false)
    expect(sePuedeAjustarElRedondeo({ estado: 'Anulada', saldoPendiente: 3.5 }, 500)).toBe(false)
  })
})

describe('textoDeRedondeo', () => {
  const formatear = (n: number) => `$${n}`

  it('positivo se perdonó, negativo se absorbió y sin redondeo no dice nada', () => {
    expect(textoDeRedondeo(3.5, formatear)).toBe(' Se perdonaron $3.5 de redondeo.')
    expect(textoDeRedondeo(-69.75, formatear)).toBe(' Se absorbieron $69.75 de redondeo.')
    expect(textoDeRedondeo(0, formatear)).toBe('')
    expect(textoDeRedondeo(null, formatear)).toBe('')
  })
})

describe('textoDePagoRegistrado', () => {
  const formatear = (n: number) => `$${n}`

  it('suma la frase del redondeo al aviso, con y sin pago nuevo', () => {
    const pago = { importe: 1500 } as ResultadoDePagoDeCompra['pago']
    expect(textoDePagoRegistrado({ pago, disponibleDelPago: 0, redondeo: 3.5 }, formatear)).toBe(
      'Pago registrado: $1500. Se perdonaron $3.5 de redondeo.',
    )
    expect(textoDePagoRegistrado({ pago, disponibleDelPago: 0, redondeo: -69.75 }, formatear)).toBe(
      'Pago registrado: $1500. Se absorbieron $69.75 de redondeo.',
    )
    expect(textoDePagoRegistrado({ pago: null, disponibleDelPago: null, redondeo: 3.5 }, formatear)).toBe(
      'Crédito aplicado a la compra. Se perdonaron $3.5 de redondeo.',
    )
  })

  it('dice cuánto quedó a favor solo cuando el pago nuevo superó el saldo', () => {
    const pago = { importe: 500 } as ResultadoDePagoDeCompra['pago']
    expect(textoDePagoRegistrado({ pago, disponibleDelPago: 0 }, formatear)).toBe('Pago registrado: $500.')
    expect(textoDePagoRegistrado({ pago, disponibleDelPago: 80 }, formatear)).toBe('Pago registrado: $500. Quedaron $80 a favor.')
  })

  it('sin pago nuevo solo se aplicaron pagos a cuenta', () => {
    expect(textoDePagoRegistrado({ pago: null, disponibleDelPago: null }, formatear)).toBe('Crédito aplicado a la compra.')
  })
})

describe('sePuedePagarLaCompra', () => {
  it('solo una compra confirmada con saldo pendiente se paga', () => {
    expect(sePuedePagarLaCompra({ estado: 'Confirmada', saldoPendiente: 10 })).toBe(true)
    expect(sePuedePagarLaCompra({ estado: 'Confirmada', saldoPendiente: 0 })).toBe(false)
    expect(sePuedePagarLaCompra({ estado: 'Borrador', saldoPendiente: 10 })).toBe(false)
    expect(sePuedePagarLaCompra({ estado: 'Anulada', saldoPendiente: 10 })).toBe(false)
  })
})

describe('fechaDeHoyParaPago', () => {
  it('formatea el día local con mes y día de dos dígitos', () => {
    expect(fechaDeHoyParaPago(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
    expect(fechaDeHoyParaPago(new Date(2026, 9, 3, 0, 1))).toBe('2026-10-03')
  })
})

describe('pagosAplicablesVisibles', () => {
  const delProveedor = { idPago: 1, fecha: '2026-10-01T03:00:00Z', concepto: 'A', importe: 10, disponible: 10, idProveedor: 4 }
  const sinProveedor = { idPago: 2, fecha: '2026-10-02T03:00:00Z', concepto: 'B', importe: 10, disponible: 10, idProveedor: null }

  it('por defecto muestra solo los pagos del proveedor', () => {
    expect(pagosAplicablesVisibles([delProveedor, sinProveedor], false, {})).toEqual([delProveedor])
  })

  it('con incluir sin proveedor muestra todos', () => {
    expect(pagosAplicablesVisibles([delProveedor, sinProveedor], true, {})).toEqual([delProveedor, sinProveedor])
  })

  it('un pago sin proveedor ya tildado sigue visible aunque se oculten los demás', () => {
    expect(pagosAplicablesVisibles([delProveedor, sinProveedor], false, { 2: 5 })).toEqual([delProveedor, sinProveedor])
  })
})

describe('créditos de notas de crédito en el pago de una compra', () => {
  it('importeInicialDeAplicacion propone el menor entre el disponible y lo que falta del saldo', () => {
    expect(importeInicialDeAplicacion(500, 320, 0)).toBe(320)
    expect(importeInicialDeAplicacion(100, 320, 0)).toBe(100)
    expect(importeInicialDeAplicacion(500, 320, 300)).toBe(20)
    expect(importeInicialDeAplicacion(500, 320, 320)).toBe(0)
    expect(importeInicialDeAplicacion(500, 320, 400)).toBe(0)
  })

  it('totalDeSeleccion suma sin arrastrar error de coma flotante y cuenta un importe en blanco como cero', () => {
    expect(totalDeSeleccion({ 1: 0.1, 2: 0.2, 3: null })).toBe(0.3)
    expect(totalDeSeleccion({})).toBe(0)
  })

  it('primerCreditoExcedido encuentra el crédito cuyo importe supera su disponible', () => {
    const notas = [
      { idNotaDeCredito: 1, disponible: 100 },
      { idNotaDeCredito: 2, disponible: 50 },
    ]
    expect(primerCreditoExcedido(notas, { 1: 100, 2: 50 }, (n) => n.idNotaDeCredito)).toBeNull()
    expect(primerCreditoExcedido(notas, { 1: 100, 2: 50.01 }, (n) => n.idNotaDeCredito)).toBe(notas[1])
  })

  it('notasDeCreditoSolicitadas arma la lista del pedido y cuenta cero un importe en blanco', () => {
    expect(notasDeCreditoSolicitadas({ 7: 120, 9: null })).toEqual([
      { idNotaDeCredito: 7, importe: 120 },
      { idNotaDeCredito: 9, importe: 0 },
    ])
  })

  const sinMedio = linea({ idMedioPago: '', importe: null })

  it('un pedido solo con crédito de notas es válido: sin líneas ni concepto', () => {
    const f = formulario({ lineas: [sinMedio], concepto: 'No viaja', notasDeCredito: [{ idNotaDeCredito: 7, importe: 600 }] })
    expect(prepararPagoDeCompra(f, 1000, HOY)).toEqual({
      solicitud: { fecha: HOY, lineas: [], concepto: null, notasDeCredito: [{ idNotaDeCredito: 7, importe: 600 }] },
    })
  })

  it('con notas de crédito, un importe tipeado sin medio es un error y no se descarta', () => {
    const f = formulario({
      lineas: [linea({ idMedioPago: '', importe: 50 })],
      notasDeCredito: [{ idNotaDeCredito: 7, importe: 600 }],
    })
    expect(error(f)).toBe('Elegí el medio de la línea 1.')
  })

  it('combina pagos a cuenta, notas y dinero nuevo en la misma solicitud', () => {
    const f = formulario({
      lineas: [linea({ importe: 100 })],
      aplicaciones: [{ idPago: 5, importe: 300 }],
      notasDeCredito: [{ idNotaDeCredito: 7, importe: 600 }],
    })
    expect(prepararPagoDeCompra(f, 1000, HOY)).toEqual({
      solicitud: {
        fecha: HOY,
        lineas: [{ idMedioPago: 7, importe: 100, referencia: null }],
        concepto: null,
        aplicaciones: [{ idPago: 5, importe: 300 }],
        notasDeCredito: [{ idNotaDeCredito: 7, importe: 600 }],
      },
    })
  })

  it('lo aplicado entre pagos y notas no puede superar el saldo, y cada nota debe ser positiva', () => {
    expect(
      error(
        formulario({
          lineas: [sinMedio],
          aplicaciones: [{ idPago: 5, importe: 600 }],
          notasDeCredito: [{ idNotaDeCredito: 7, importe: 400.01 }],
        }),
      ),
    ).toBe('Lo aplicado de pagos a cuenta y notas de crédito no puede superar el saldo pendiente de la compra.')
    expect(error(formulario({ lineas: [sinMedio], notasDeCredito: [{ idNotaDeCredito: 7, importe: 0 }] }))).toBe(
      'El importe de cada nota de crédito a aplicar tiene que ser mayor a 0.',
    )
  })

  it('un pedido sin notas no lleva la clave notasDeCredito', () => {
    const resultado = prepararPagoDeCompra(formulario({ notasDeCredito: [] }), 1000, HOY)
    expect(resultado).not.toHaveProperty('solicitud.notasDeCredito')
  })
})

describe('prepararAplicacionDeNotaDeCredito', () => {
  const facturas = [
    { id: 10, saldoPendiente: 500 },
    { id: 11, saldoPendiente: 200 },
  ]

  it('arma la solicitud descartando los importes en blanco o cero', () => {
    expect(prepararAplicacionDeNotaDeCredito({ 10: 300, 11: null }, facturas, 400)).toEqual({
      solicitud: { aplicaciones: [{ idComprobanteCompra: 10, importe: 300 }] },
    })
  })

  it('sin ningún importe pide elegir una factura', () => {
    expect(prepararAplicacionDeNotaDeCredito({ 10: null }, facturas, 400)).toEqual({
      error: 'Elegí al menos una factura y el importe a aplicar.',
    })
  })

  it('rechaza un importe que supera el saldo de su factura', () => {
    const resultado = prepararAplicacionDeNotaDeCredito({ 11: 200.01 }, facturas, 1000)
    expect('error' in resultado && resultado.error).toMatch(/La factura #11 tiene un saldo pendiente de \$\s200,00/)
  })

  it('rechaza un total que supera el disponible de la nota y acepta el justo', () => {
    const excede = prepararAplicacionDeNotaDeCredito({ 10: 300, 11: 100.01 }, facturas, 400)
    expect('error' in excede && excede.error).toMatch(/La nota de crédito tiene disponible \$\s400,00/)
    expect(prepararAplicacionDeNotaDeCredito({ 10: 300, 11: 100 }, facturas, 400)).toHaveProperty('solicitud')
  })

  it('rechaza más facturas que el tope del servidor', () => {
    const muchas = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, saldoPendiente: 10 }))
    const seleccion = Object.fromEntries(muchas.map((f) => [f.id, 1]))
    expect(prepararAplicacionDeNotaDeCredito(seleccion, muchas, 1000)).toEqual({ error: 'Se pueden aplicar hasta 20 facturas por vez.' })
  })
})
