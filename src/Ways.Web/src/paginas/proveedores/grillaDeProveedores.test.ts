import { describe, expect, it } from 'vitest'
import {
  claseDeSaldo,
  motivoDeNoPagar,
  OPCIONES_DE_DIA_DE_PEDIDO,
  resumenDePedidos,
  textoDeMargen,
  textoDeSaldo,
} from './grillaDeProveedores'

describe('resumenDePedidos', () => {
  it.each([
    [0, 'Cualquier día · entrega en el día'],
    [1, 'Cualquier día · entrega a 1 día'],
    [3, 'Cualquier día · entrega a 3 días'],
  ])('con cualquier día y demora %i', (demoraDias, esperado) => {
    expect(resumenDePedidos({ cualquierDia: true, demoraDias, dias: [] })).toBe(esperado)
  })

  it('una compra personal dice "Compra" con los días, sin par pedido→entrega', () => {
    const dias = [3, 5].map((dia) => ({ diaPedido: dia, diaEntrega: dia }))

    expect(resumenDePedidos({ cualquierDia: false, demoraDias: 0, dias, seCompraPersonalmente: true })).toBe('Compra Mi · Vi')
    expect(resumenDePedidos({ cualquierDia: true, demoraDias: 0, dias: [], seCompraPersonalmente: true })).toBe(
      'Compra cualquier día',
    )
  })

  it('con días fijos lista cada par pedido→entrega, de lunes (1) a domingo (7)', () => {
    const dias = [1, 2, 3, 4, 5, 6, 7].map((diaPedido) => ({ diaPedido, diaEntrega: (diaPedido % 7) + 1 }))

    expect(resumenDePedidos({ cualquierDia: false, demoraDias: 1, dias })).toBe(
      'Lu→Ma · Ma→Mi · Mi→Ju · Ju→Vi · Vi→Sá · Sá→Do · Do→Lu',
    )
  })
})

describe('saldo', () => {
  it.each([
    [262380.5, '$ 262.380,50', 'text-warning-emphasis', null],
    [-12500, '−$ 12.500,00', 'text-info-emphasis', 'Tiene saldo a favor'],
    [0, '$ 0,00', 'text-success-emphasis', 'No le debés nada'],
  ])('%d se muestra, se colorea y habilita o no el pago', (saldo, texto, clase, motivo) => {
    expect(textoDeSaldo(saldo)).toBe(texto)
    expect(claseDeSaldo(saldo)).toBe(clase)
    expect(motivoDeNoPagar(saldo)).toBe(motivo)
  })
})

it('el margen vacío es un guion y el decimal usa coma', () => {
  expect(textoDeMargen(null)).toBe('—')
  expect(textoDeMargen(0)).toBe('0 %')
  expect(textoDeMargen(12.5)).toBe('12,5 %')
})

it('el filtro de día ofrece sin filtro, hoy y de lunes a sábado con su número ISO', () => {
  expect(OPCIONES_DE_DIA_DE_PEDIDO.map((o) => o.valor)).toEqual(['', 'hoy', '1', '2', '3', '4', '5', '6'])
})
