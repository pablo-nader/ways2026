import { describe, expect, it } from 'vitest'
import {
  accionDeAbrirUnPago,
  accionDeQuitarUnPago,
  avisoDePagoQuitado,
  convieneRecargarTrasElRechazo,
  etiquetaDePago,
  fechaDeCalendarioATexto,
  textoDeMedios,
  textoDeSaldoDelModal,
  urlDelPago,
} from './reglasDePagosDeCompra'

describe('urlDelPago', () => {
  it('apunta al enlace profundo ?id=N de la pantalla de pagos', () => {
    expect(urlDelPago(4821)).toBe('/pagos?id=4821')
  })
})

describe('accionDeAbrirUnPago', () => {
  it('un pago sin conciliar se edita en una pestaña nueva', () => {
    expect(accionDeAbrirUnPago({ idPago: 70, conciliado: false })).toEqual({
      tipo: 'editar',
      etiqueta: 'Editar el pago #70 en una pestaña nueva',
      tooltip: 'Editar pago (pestaña nueva)',
      href: '/pagos?id=70',
    })
  })

  it('un pago conciliado solo se ve, y el tooltip dice por qué', () => {
    expect(accionDeAbrirUnPago({ idPago: 70, conciliado: true })).toEqual({
      tipo: 'ver',
      etiqueta: 'Ver el pago #70 en una pestaña nueva',
      tooltip: 'Ver pago (pestaña nueva) · conciliado, no se puede editar',
      href: '/pagos?id=70',
    })
  })
})

describe('accionDeQuitarUnPago', () => {
  it('un pago sin conciliar se puede quitar', () => {
    expect(accionDeQuitarUnPago({ idPago: 70, conciliado: false })).toEqual({
      etiqueta: 'Quitar el pago #70 de esta compra',
      tooltip: 'Quitar de esta compra',
      deshabilitada: false,
    })
  })

  it('un pago conciliado no se puede quitar y dice el motivo en el tooltip y en el nombre', () => {
    expect(accionDeQuitarUnPago({ idPago: 70, conciliado: true })).toEqual({
      etiqueta: 'Quitar el pago #70 (conciliado: no se puede quitar)',
      tooltip: 'Conciliado: no se puede quitar',
      deshabilitada: true,
    })
  })
})

describe('textos del modal', () => {
  it('etiqueta de pago, medios y saldo', () => {
    expect(etiquetaDePago(12)).toBe('#12')
    expect(textoDeMedios(['Efectivo', 'Transferencia'])).toBe('Efectivo, Transferencia')
    expect(textoDeMedios([])).toBe('—')
    expect(textoDeSaldoDelModal(0)).toBe('—')
    expect(textoDeSaldoDelModal(-5)).toBe('—')
    expect(textoDeSaldoDelModal(500)).toMatch(/^\$\s500,00$/)
  })

  it('la fecha de calendario no pasa por Date', () => {
    expect(fechaDeCalendarioATexto('2026-12-05')).toBe('05/12/2026')
    expect(fechaDeCalendarioATexto(null)).toBe('—')
  })

  it('el aviso de pago quitado dice cuánto queda a cuenta del proveedor', () => {
    expect(avisoDePagoQuitado({ idPago: 70, importeAplicado: 600 })).toMatch(
      /^Pago #70 quitado de la compra: \$\s600,00 quedan a cuenta del proveedor\.$/,
    )
  })
})

describe('convieneRecargarTrasElRechazo', () => {
  it('solo un 404 o un 409 dejan la lista mostrando algo que ya no es cierto', () => {
    expect(convieneRecargarTrasElRechazo(404)).toBe(true)
    expect(convieneRecargarTrasElRechazo(409)).toBe(true)
    expect(convieneRecargarTrasElRechazo(500)).toBe(false)
    expect(convieneRecargarTrasElRechazo(undefined)).toBe(false)
  })
})
