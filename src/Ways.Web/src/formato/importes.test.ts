import { describe, expect, it } from 'vitest'
import {
  estaEnRangoSoportado,
  formatearImporte,
  formatearImporteConSigno,
  parsearImporte,
  productoAlPesoHaciaArriba,
  productoAPeso,
  productoDeDiferenciaAPeso,
  productoDeDiferenciasAPeso,
  diferenciaDeProductoAPeso,
  productoRedondeado,
  redondearAPeso,
  redondearImporte,
} from './importes'

describe('formatearImporte', () => {
  const casos: Array<[number, string]> = [
    [0, '0,00'],
    [5.5, '5,50'],
    [1234, '1.234,00'],
    [1234.5, '1.234,50'],
    [10000, '10.000,00'],
    [1234567.891, '1.234.567,89'],
    [-1234.5, '-1.234,50'],
    [100000000, '100.000.000,00'],
  ]

  it.each(casos)('formatea %s como "%s"', (valor, esperado) => {
    expect(formatearImporte(valor)).toBe(esperado)
  })

  it('el separador de miles queda visible incluso con 4 dígitos (nunca "1234,00")', () => {
    expect(formatearImporte(1234)).toBe('1.234,00')
    expect(formatearImporte(9999)).toBe('9.999,00')
  })

  it('con simbolo: true antepone "$ "', () => {
    expect(formatearImporte(1234.56, { simbolo: true })).toBe('$ 1.234,56')
    expect(formatearImporte(10000, { simbolo: true })).toBe('$ 10.000,00')
    expect(formatearImporte(5.5, { simbolo: true })).toBe('$ 5,50')
  })

  it('el signo negativo va antes del símbolo, nunca "$ -"', () => {
    expect(formatearImporte(-1234.5, { simbolo: true })).toBe('-$ 1.234,50')
  })

  it('sin simbolo no antepone nada', () => {
    expect(formatearImporte(1234.56)).toBe('1.234,56')
  })

  it('decimales permite otra cantidad de dígitos', () => {
    expect(formatearImporte(1234.5, { decimales: 0 })).toBe('1.235')
    expect(formatearImporte(1234.5678, { decimales: 3 })).toBe('1.234,568')
  })

  it('null, undefined y NaN devuelven "—"', () => {
    expect(formatearImporte(null)).toBe('—')
    expect(formatearImporte(undefined)).toBe('—')
    expect(formatearImporte(Number.NaN)).toBe('—')
  })

  it('un cero genuino no es tratado como "sin dato"', () => {
    expect(formatearImporte(0)).toBe('0,00')
  })

  it('un valor que redondea a cero no muestra signo negativo ("-0,00")', () => {
    expect(formatearImporte(-0.001)).toBe('0,00')
    expect(formatearImporte(-0)).toBe('0,00')
  })

  describe('redondeo half-away-from-zero (evita el bug de punto flotante de toFixed)', () => {
    const casosDeRedondeo: Array<[number, string]> = [
      [1.005, '1,01'],
      [1.015, '1,02'],
      [1.025, '1,03'],
      [0.005, '0,01'],
      [-0.005, '-0,01'],
      [2.675, '2,68'],
      [1234.005, '1.234,01'],
      [9999.995, '10.000,00'],
    ]

    it.each(casosDeRedondeo)('%s redondea a "%s"', (valor, esperado) => {
      expect(formatearImporte(valor)).toBe(esperado)
    })
  })

  it('mutation evidence: sin agrupado determinístico, un número de 4 dígitos perdería el "." — ver nota', () => {
    // Esta prueba documenta la mutación ejecutada manualmente (no se automatiza en CI
    // porque requeriría dos implementaciones paralelas): al reemplazar `agruparMiles`
    // por `Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })`
    // (sin `useGrouping: 'always''), `formatearImporte(1234)` pasa a devolver "1234,00" en
    // motores ICU cuya locale es-AR define `minimumGroupingDigits >= 2` — este test falla
    // en ese escenario y vuelve a pasar al revertir a `agruparMiles`.
    expect(formatearImporte(1234)).toBe('1.234,00')
  })

  describe('magnitudes grandes (regresión: el epsilon multiplicativo desbordaba acá)', () => {
    // `Math.round(abs * factor * (1 + Number.EPSILON))` corregía el ruido de `1.005 * 100` pero
    // con `valor = 1e14` el mismo truco agregaba un error de +2 (`100.000.000.000.000,02` en vez
    // de `,00`) — el error crece con la magnitud porque el epsilon se aplica MULTIPLICADO por
    // `valor * factor`, no de forma acotada. El redondeo actual opera sobre la representación
    // decimal exacta (`toString()` + BigInt), así que es correcto en cualquier magnitud por
    // debajo del corte a notación exponencial (~1e21), muy por encima de lo que este archivo
    // documenta como soportado (`LIMITE_IMPORTE_SOPORTADO`).
    const casosDeMagnitud: Array<[number, string]> = [
      [1e14, '100.000.000.000.000,00'],
      [9e13 + 0.01, '90.000.000.000.000,02'],
      [123456789012.345, '123.456.789.012,35'],
    ]

    it.each(casosDeMagnitud)('%s formatea exacto, sin ruido de punto flotante: "%s"', (valor, esperado) => {
      expect(formatearImporte(valor)).toBe(esperado)
    })

    it('mutation evidence: con el epsilon multiplicativo, 1e14 dejaba de dar ",00" — ver nota', () => {
      // Documenta la mutación ejecutada manualmente: al reemplazar el redondeo actual por
      // `Math.round(Math.abs(valor) * factor * (1 + Number.EPSILON))`, `formatearImporte(1e14)`
      // pasa a devolver "100.000.000.000.000,02" (el epsilon multiplicado por un valor de esa
      // magnitud ya no es despreciable) — este test falla en ese escenario y vuelve a pasar al
      // revertir al redondeo basado en la representación decimal exacta.
      expect(formatearImporte(1e14)).toBe('100.000.000.000.000,00')
    })
  })
})

describe('redondearImporte', () => {
  it.each([
    [1.005, 1.01],
    [2.675, 2.68],
    [1.255, 1.26],
    [-1.005, -1.01],
    [0.0049, 0],
    [9999.995, 10000],
    [1e14, 1e14],
    [9e13 + 0.01, 9e13 + 0.01],
    [123456789012.345, 123456789012.35],
  ])('redondea %s a %s', (valor, esperado) => {
    expect(redondearImporte(valor)).toBe(esperado)
  })

  it('es la MISMA fuente que usa formatearImporte — nunca puede divergir de lo que se muestra', () => {
    for (const valor of [1.005, 2.675, 9999.995, 123456789012.345]) {
      const redondeado = redondearImporte(valor)
      expect(formatearImporte(redondeado)).toBe(formatearImporte(valor))
    }
  })

  it('NaN y no finitos devuelven NaN', () => {
    expect(Number.isNaN(redondearImporte(Number.NaN))).toBe(true)
    expect(Number.isNaN(redondearImporte(Number.POSITIVE_INFINITY))).toBe(true)
  })

  it('respeta `decimales`', () => {
    expect(redondearImporte(1234.5, 0)).toBe(1235)
    expect(redondearImporte(1234.5678, 3)).toBe(1234.568)
  })
})

describe('productoRedondeado', () => {
  // Cada fila es un empate exacto de medio centavo cuyo producto flotante cae por DEBAJO del
  // empate (0,7 × 1,15 = 0,8049999999999999): redondear ese flotante daría un centavo de menos.
  const empatesQueElFlotantePierde: Array<[number[], number]> = [
    [[0.7, 1.15], 0.81],
    [[0.1, 0.35], 0.04],
    [[3, 0.075], 0.23],
    [[0.3, 2.05], 0.62],
    [[0.7, 3.35], 2.35],
  ]

  it.each(empatesQueElFlotantePierde)('%j da %s: el decimal exacto sube el empate', (factores, esperado) => {
    expect(productoRedondeado(factores)).toBe(esperado)
  })

  it('los casos anteriores discriminan: con productos flotantes, redondearImporte da un centavo menos', () => {
    for (const [[a, b], esperado] of empatesQueElFlotantePierde) {
      expect(redondearImporte(a * b)).toBe(Math.round(esperado * 100 - 1) / 100)
    }
  })

  it('un porcentaje entra como factor 0.01: 4,10 × 15 × 0,01 = 0,615 sube a 0,62', () => {
    expect(productoRedondeado([4.1, 15, 0.01])).toBe(0.62)
    expect(redondearImporte((4.1 * 15) / 100)).toBe(0.61)
  })

  it('redondea half-away-from-zero: el signo del producto no cambia la dirección del empate', () => {
    expect(productoRedondeado([-0.7, 1.15])).toBe(-0.81)
    expect(productoRedondeado([0.7, -1.15])).toBe(-0.81)
    expect(productoRedondeado([-0.7, -1.15])).toBe(0.81)
  })

  it('lo que no llega a medio centavo trunca, y nunca devuelve -0', () => {
    expect(productoRedondeado([0.7, 1.14])).toBe(0.8)
    const casiCero = productoRedondeado([-0.001, 1])
    expect(casiCero).toBe(0)
    expect(Object.is(casiCero, -0)).toBe(false)
  })

  it('admite cualquier cantidad de decimales por factor, también en notación exponencial', () => {
    // 0,3333 × 3 = 0,9999; 5e-7 × 10000 = 0,005 exacto.
    expect(productoRedondeado([0.3333, 3])).toBe(1)
    expect(productoRedondeado([0.123456789, 100])).toBe(12.35)
    expect(productoRedondeado([5e-7, 10000])).toBe(0.01)
    expect(productoRedondeado([4e-7, 10000])).toBe(0)
  })

  it('un producto con menos decimales de los pedidos queda como está, y `decimales` se respeta', () => {
    expect(productoRedondeado([2, 3.5])).toBe(7)
    expect(productoRedondeado([1.5, 1.5], 0)).toBe(2)
    expect(productoRedondeado([0.5, 1], 0)).toBe(1)
    expect(productoRedondeado([1.2345, 2], 3)).toBe(2.469)
  })

  it('un factor no finito devuelve NaN', () => {
    expect(Number.isNaN(productoRedondeado([1, Number.NaN]))).toBe(true)
    expect(Number.isNaN(productoRedondeado([Number.POSITIVE_INFINITY, 2]))).toBe(true)
  })
})

describe('formatearImporteConSigno', () => {
  it('antepone "+" a un importe positivo', () => {
    expect(formatearImporteConSigno(15, { simbolo: true })).toBe('+$ 15,00')
    expect(formatearImporteConSigno(1234.5)).toBe('+1.234,50')
  })

  it('deja el "-" del importe negativo antes del símbolo, nunca "$ -"', () => {
    expect(formatearImporteConSigno(-10, { simbolo: true })).toBe('-$ 10,00')
  })

  it('el cero y lo que redondea a cero no llevan signo', () => {
    expect(formatearImporteConSigno(0, { simbolo: true })).toBe('$ 0,00')
    expect(formatearImporteConSigno(0.004, { simbolo: true })).toBe('$ 0,00')
    expect(formatearImporteConSigno(-0.004, { simbolo: true })).toBe('$ 0,00')
  })

  it('null, undefined y NaN devuelven el guion largo', () => {
    expect(formatearImporteConSigno(null)).toBe('—')
    expect(formatearImporteConSigno(undefined)).toBe('—')
    expect(formatearImporteConSigno(Number.NaN)).toBe('—')
  })
})

describe('estaEnRangoSoportado', () => {
  it('true dentro de MAX_SAFE_INTEGER / 10**decimales', () => {
    expect(estaEnRangoSoportado(Number.MAX_SAFE_INTEGER / 100)).toBe(true)
    expect(estaEnRangoSoportado(1234.56)).toBe(true)
  })

  it('false más allá de MAX_SAFE_INTEGER / 10**decimales, o para NaN/Infinity', () => {
    expect(estaEnRangoSoportado(Number.MAX_SAFE_INTEGER)).toBe(false)
    expect(estaEnRangoSoportado(Number.NaN)).toBe(false)
    expect(estaEnRangoSoportado(Number.POSITIVE_INFINITY)).toBe(false)
  })
})

describe('parsearImporte', () => {
  it.each([
    ['1.234,56', 1234.56],
    ['1234,56', 1234.56],
    ['1234', 1234],
    ['-1.234,56', -1234.56],
    ['12.345.678,9', 12345678.9],
    ['1,5', 1.5],
    ['1.5', 1.5],
    ['1.500', 1.5],
    ['1,500', 1.5],
    ['1234.56', 1234.56],
    ['1.23', 1.23],
    ['1.234', 1.234],
    ['12.3456', 12.3456],
    ['0', 0],
    ['0,00', 0],
    ['$ 1.234,56', 1234.56],
    ['  1.234,56  ', 1234.56],
  ])('parsea "%s" como %s', (texto, esperado) => {
    expect(parsearImporte(texto)).toBe(esperado)
  })

  it('con un solo separador, "." y "," son el decimal aunque queden tres dígitos detrás', () => {
    expect(parsearImporte('1.500')).toBe(1.5)
    expect(parsearImporte('1,500')).toBe(1.5)
  })

  it('rechaza el mismo separador repetido (ni "." ni "," pueden ser miles sin el otro)', () => {
    expect(parsearImporte('1.234.567')).toBeNull()
    expect(parsearImporte('12.345.678')).toBeNull()
    expect(parsearImporte('1,2,3')).toBeNull()
  })

  it('con "." y "," juntos, el formato es-AR exige miles en grupos de 3 y una sola coma', () => {
    expect(parsearImporte('1.234,56')).toBe(1234.56)
    expect(parsearImporte('1.23,5')).toBeNull()
    expect(parsearImporte('1,234.56')).toBeNull()
    expect(parsearImporte('1.234,5,6')).toBeNull()
  })

  it('rechaza un punto sin dígitos detrás o sin dígitos delante', () => {
    expect(parsearImporte('1234.')).toBeNull()
    expect(parsearImporte('.5')).toBeNull()
  })

  it('rechaza entrada vacía, solo espacios, o no numérica', () => {
    expect(parsearImporte('')).toBeNull()
    expect(parsearImporte('   ')).toBeNull()
    expect(parsearImporte('abc')).toBeNull()
    expect(parsearImporte(null)).toBeNull()
    expect(parsearImporte(undefined)).toBeNull()
  })

  it('rechaza una coma sin dígitos detrás (entrada incompleta)', () => {
    expect(parsearImporte('1234,')).toBeNull()
  })

  it('rechaza más de una coma', () => {
    expect(parsearImporte('1,234,56')).toBeNull()
  })

  it('"-0,00" normaliza a 0 (nunca -0)', () => {
    const resultado = parsearImporte('-0,00')
    expect(resultado).toBe(0)
    expect(Object.is(resultado, -0)).toBe(false)
  })

  it('formatearImporte(parsearImporte(texto)) es estable para entradas válidas', () => {
    expect(formatearImporte(parsearImporte('1.234,56'))).toBe('1.234,56')
    expect(formatearImporte(parsearImporte('10000'))).toBe('10.000,00')
  })
})

describe('redondearAPeso', () => {
  it.each([
    [3499.98, 3500],
    [3500.49, 3500],
    [3500.5, 3501],
    [0.5, 1],
    [2.5, 3],
    [-0.5, -1],
    [-2.5, -3],
    [-3499.98, -3500],
  ])('%s se redondea a %s (el medio se aleja de cero)', (valor, esperado) => {
    expect(redondearAPeso(valor)).toBe(esperado)
  })

  it('lo que redondea a cero devuelve 0 y nunca -0', () => {
    expect(Object.is(redondearAPeso(-0.4), -0)).toBe(false)
  })
})

describe('productoAPeso', () => {
  it('es el producto decimal exacto redondeado al peso: un empate que el flotante pierde sube', () => {
    // 0,7 × 45 = 31,5 exacto; el producto flotante da 31.499999999999996.
    expect(0.7 * 45).toBeLessThan(31.5)
    expect(productoAPeso([0.7, 45])).toBe(32)
    expect(productoAPeso([-0.7, 45])).toBe(-32)
  })

  it('una cantidad pesada de 3 decimales se redondea una sola vez', () => {
    expect(productoAPeso([0.375, 1999.99])).toBe(750)
  })
})

describe('productoDeDiferenciaAPeso', () => {
  it('la oferta x3 por 3500: 3 × (1500 − 333,34) da 3500', () => {
    expect(productoDeDiferenciaAPeso(3, 1500, 333.34)).toBe(3500)
  })

  it('el medio se aleja de cero con cantidad positiva y negativa', () => {
    expect(productoDeDiferenciaAPeso(1, 10, 1.5)).toBe(9)
    expect(productoDeDiferenciaAPeso(-1, 10, 1.5)).toBe(-9)
  })

  it('la resta no arrastra ruido de flotante: un empate exacto sube', () => {
    // 1 × (2,3 − 0,8) = 1,5 exacto; la resta flotante da 1.4999999999999998.
    expect(2.3 - 0.8).toBeLessThan(1.5)
    expect(productoDeDiferenciaAPeso(1, 2.3, 0.8)).toBe(2)
    expect(productoDeDiferenciaAPeso(-1, 2.3, 0.8)).toBe(-2)
  })

  it('devuelve NaN con un operando no finito y nunca -0', () => {
    expect(productoDeDiferenciaAPeso(Number.NaN, 1, 1)).toBeNaN()
    expect(Object.is(productoDeDiferenciaAPeso(-1, 1, 1), -0)).toBe(false)
  })
})

describe('productoDeDiferenciasAPeso', () => {
  it('(a − b) × (c − d) al peso con decimales exactos', () => {
    expect(productoDeDiferenciasAPeso(3, 2, 900, 0)).toBe(900)
    // (2,5 − 2) × (100,5 − 0,5) = 50
    expect(productoDeDiferenciasAPeso(2.5, 2, 100.5, 0.5)).toBe(50)
  })

  it('un empate exacto sube y la resta flotante no lo pierde', () => {
    // (2,3 − 1,8) × (1 − 0) = 0,5 exacto; la resta flotante da 0.4999999999999998.
    expect(2.3 - 1.8).toBeLessThan(0.5)
    expect(productoDeDiferenciasAPeso(2.3, 1.8, 1, 0)).toBe(1)
  })

  it('el medio se aleja de cero en negativo', () => {
    expect(productoDeDiferenciasAPeso(-2.3, -1.8, 1, 0)).toBe(-1)
  })

  it('NaN si algún operando no es finito', () => {
    expect(productoDeDiferenciasAPeso(Number.NaN, 1, 1, 1)).toBeNaN()
  })
})

describe('diferenciaDeProductoAPeso', () => {
  it('factor × precio − importe, al peso', () => {
    expect(diferenciaDeProductoAPeso(2, 1000, 800)).toBe(1200)
  })

  it('el empate exacto sube: 3 × 0,35 − 0,55 es 0,5 exacto', () => {
    expect(3 * 0.35 - 0.55).toBeLessThan(0.5)
    expect(diferenciaDeProductoAPeso(3, 0.35, 0.55)).toBe(1)
  })

  it('el medio se aleja de cero en negativo', () => {
    expect(diferenciaDeProductoAPeso(-3, 0.35, -0.55)).toBe(-1)
  })

  it('NaN si algún operando no es finito', () => {
    expect(diferenciaDeProductoAPeso(1, Number.POSITIVE_INFINITY, 0)).toBeNaN()
  })
})

describe('productoAlPesoHaciaArriba', () => {
  it('sube al peso siguiente aunque la fracción sea chica: 3 × 2750,10 = 8250,30 → 8251', () => {
    expect(productoAlPesoHaciaArriba([3, 2750.1])).toBe(8251)
  })

  it('un producto entero queda como está', () => {
    expect(productoAlPesoHaciaArriba([1, 2750])).toBe(2750)
    expect(productoAlPesoHaciaArriba([2, 1375.5])).toBe(2751)
  })

  it('usa aritmética decimal exacta: 0,7 × 1,15 no cae por ruido de punto flotante', () => {
    expect(productoAlPesoHaciaArriba([100, 0.7, 1.15])).toBe(81)
    expect(productoAlPesoHaciaArriba([10, 0.3])).toBe(3)
  })

  it('NaN si algún factor no es finito', () => {
    expect(productoAlPesoHaciaArriba([1, Number.NaN])).toBeNaN()
  })
})
