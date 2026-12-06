import { describe, expect, it } from 'vitest'
import { sePuedeCerrarEnCero } from '../api/compras'
import type { LineaDePagoEditable } from '../api/lineasDePago'
import {
  CLAVE_DE_LA_LINEA_PRECARGADA,
  importeSugeridoAAplicar,
  lineasDeDineroNuevo,
  minimoDeLineasDelPago,
  restantePorPagar,
  textoDeCerrarEnCero,
  textoDeLaDiferencia,
  totalAplicadoDe,
} from './reglasDelPagoDeCompra'

function linea(sobrescribir: Partial<LineaDePagoEditable> = {}): LineaDePagoEditable {
  return { clave: 2, idMedioPago: '', importe: null, referencia: '', ...sobrescribir }
}

describe('totalAplicadoDe / restantePorPagar', () => {
  it('suma lo aplicado a centavos y trata un importe vacío como cero', () => {
    expect(totalAplicadoDe({ 1: 0.1, 2: 0.2, 3: null })).toBe(0.3)
    expect(totalAplicadoDe({})).toBe(0)
  })

  it('lo que resta nunca es negativo', () => {
    expect(restantePorPagar(320, 100)).toBe(220)
    expect(restantePorPagar(320, 320)).toBe(0)
    expect(restantePorPagar(320, 420)).toBe(0)
  })
})

describe('importeSugeridoAAplicar', () => {
  it('es el menor entre el disponible y lo que resta del saldo', () => {
    expect(importeSugeridoAAplicar(500, 320, 0)).toBe(320)
    expect(importeSugeridoAAplicar(100, 320, 0)).toBe(100)
    expect(importeSugeridoAAplicar(500, 320, 100)).toBe(220)
  })

  it('en el borde: disponible igual a lo que resta se sugiere entero, y sin resto sugiere cero', () => {
    expect(importeSugeridoAAplicar(220, 320, 100)).toBe(220)
    expect(importeSugeridoAAplicar(500, 320, 320)).toBe(0)
    expect(importeSugeridoAAplicar(500, 320, 400)).toBe(0)
  })
})

describe('textoDeLaDiferencia', () => {
  it('dice Falta, Sobra o Sin diferencia y nada más', () => {
    expect(textoDeLaDiferencia(3.5)).toMatch(/^Falta \$\s3,50$/)
    expect(textoDeLaDiferencia(-69.75)).toMatch(/^Sobra \$\s69,75$/)
    expect(textoDeLaDiferencia(0)).toBe('Sin diferencia')
  })
})

describe('textoDeCerrarEnCero', () => {
  it('lo que falta se perdona y lo que sobra se absorbe', () => {
    expect(textoDeCerrarEnCero(3.5)).toMatch(/^Se perdonan \$\s3,50$/)
    expect(textoDeCerrarEnCero(-69.75)).toMatch(/^Se absorben \$\s69,75$/)
    expect(textoDeCerrarEnCero(0)).toBe('')
  })
})

describe('elegibilidad de «Cerrar en cero» (sePuedeCerrarEnCero) en el borde de la tolerancia', () => {
  it('entra justo en la tolerancia, de un lado y del otro, y no un centavo más allá', () => {
    expect(sePuedeCerrarEnCero(500, 500)).toBe(true)
    expect(sePuedeCerrarEnCero(-500, 500)).toBe(true)
    expect(sePuedeCerrarEnCero(500.01, 500)).toBe(false)
    expect(sePuedeCerrarEnCero(-500.01, 500)).toBe(false)
  })

  it('sin diferencia o sin tolerancia no se ofrece', () => {
    expect(sePuedeCerrarEnCero(0, 500)).toBe(false)
    expect(sePuedeCerrarEnCero(1, null)).toBe(false)
  })
})

describe('minimoDeLineasDelPago', () => {
  it('con algo aplicado se pueden quitar todas las líneas; sin nada aplicado queda una', () => {
    expect(minimoDeLineasDelPago(0)).toBe(1)
    expect(minimoDeLineasDelPago(0.01)).toBe(0)
    expect(minimoDeLineasDelPago(100)).toBe(0)
  })
})

describe('lineasDeDineroNuevo', () => {
  const precargada = linea({ clave: CLAVE_DE_LA_LINEA_PRECARGADA, importe: 220 })
  const conMedio = linea({ clave: 3, idMedioPago: 1, importe: 50 })

  it('sin pagos tildados cuentan todas, también la precargada sin medio', () => {
    expect(lineasDeDineroNuevo([precargada, conMedio], false, false)).toEqual([precargada, conMedio])
  })

  it('con pagos tildados descarta la precargada que nadie tocó y las vacías, y conserva las que tienen medio', () => {
    const vacia = linea({ clave: 4 })
    expect(lineasDeDineroNuevo([precargada, conMedio, vacia], true, false)).toEqual([conMedio])
  })

  it('un importe que quien paga tipeó sin medio se conserva para que el envío lo marque', () => {
    expect(lineasDeDineroNuevo([precargada], true, true)).toEqual([precargada])
    expect(lineasDeDineroNuevo([linea({ clave: 4, importe: 10 })], true, false)).toHaveLength(1)
  })
})
