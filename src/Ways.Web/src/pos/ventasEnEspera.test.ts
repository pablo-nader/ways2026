import { describe, expect, it } from 'vitest'
import type { LineaCarrito } from '../api/carrito'
import type { ClienteListado } from '../api/tipos'
import {
  armarVentaEnEspera,
  avisoDeLineasQuitadas,
  descartar,
  nombreDelClienteEnEspera,
  poner,
  resumirVentaEnEspera,
  retomar,
  separarLineasVendibles,
  TOPE_DE_VENTAS_EN_ESPERA,
  ventasDeUnValorLeido,
  type VentaEnEspera,
} from './ventasEnEspera'

const AHORA = new Date('2026-12-06T12:00:00.000Z')

function linea(sobrescribir: Partial<LineaCarrito> = {}): LineaCarrito {
  return { idLinea: 'l1', idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', codigoBarra: null, acumulaEnVenta: true, cantidad: 1, ...sobrescribir }
}

function cliente(sobrescribir: Partial<ClienteListado> = {}): ClienteListado {
  return {
    id: 5, numero: 5, nombre: 'Juan', apellido: 'Gómez', razonSocial: null, tipoDocumento: null, numeroDocumento: null, idCondicionFiscal: 1,
    nacimiento: null, domicilio: null, telefono: null, celular: null, email: null, observaciones: null, idListaPrecio: 1, limiteCredito: 0,
    creditoIlimitado: false, saldo: 0, activo: true, idEmpresa: null, esConsumidorFinal: false, ...sobrescribir,
  }
}

function venta(id: string, sobrescribir: Partial<VentaEnEspera> = {}): VentaEnEspera {
  return { id, puestaEn: AHORA.toISOString(), lineas: [linea({ idLinea: `l-${id}` })], cliente: null, conEnvio: null, total: 100, ...sobrescribir }
}

describe('poner', () => {
  it('agrega la venta al final, así la más antigua queda primera', () => {
    const resultado = poner([venta('a')], venta('b'))

    expect(resultado).toEqual({ ok: true, ventas: [venta('a'), venta('b')] })
  })

  it('no modifica la lista que recibe', () => {
    const original = [venta('a')]
    poner(original, venta('b'))

    expect(original).toEqual([venta('a')])
  })

  it('con el tope de ventas en espera rechaza una más', () => {
    const llena = [venta('a'), venta('b')]

    expect(TOPE_DE_VENTAS_EN_ESPERA).toBe(2)
    expect(poner(llena, venta('c'))).toEqual({ ok: false, motivo: 'llena' })
  })

  it('un carrito sin líneas no se pone en espera', () => {
    expect(poner([], venta('a', { lineas: [] }))).toEqual({ ok: false, motivo: 'vacia' })
  })
})

describe('retomar', () => {
  it('con el carrito vacío saca la venta de la espera sin dejar nada a cambio', () => {
    const resultado = retomar([venta('a'), venta('b')], 'a', null)

    expect(resultado).toEqual({ ok: true, retomada: venta('a'), ventas: [venta('b')] })
  })

  it('un carrito sin líneas tampoco ocupa lugar', () => {
    const resultado = retomar([venta('a')], 'a', venta('x', { lineas: [] }))

    expect(resultado).toEqual({ ok: true, retomada: venta('a'), ventas: [] })
  })

  it('con líneas en el carrito las canjea: el carrito actual pasa a la espera y la retomada deja de estar', () => {
    const actual = venta('actual')
    const resultado = retomar([venta('a'), venta('b')], 'a', actual)

    expect(resultado).toEqual({ ok: true, retomada: venta('a'), ventas: [venta('b'), actual] })
  })

  it('el canje es posible con la espera llena: retomar libera el lugar que ocupa el carrito', () => {
    const resultado = retomar([venta('a'), venta('b')], 'b', venta('actual'))

    expect(resultado.ok).toBe(true)
    if (resultado.ok) expect(resultado.ventas).toHaveLength(TOPE_DE_VENTAS_EN_ESPERA)
  })

  it('rechaza el canje si, sacada la retomada, no queda lugar para el carrito (lista fuera del tope)', () => {
    const resultado = retomar([venta('a'), venta('b'), venta('c')], 'a', venta('actual'))

    expect(resultado).toEqual({ ok: false, motivo: 'sin_lugar' })
  })

  it('un id que no está en la espera se rechaza sin tocar nada', () => {
    expect(retomar([venta('a')], 'zzz', venta('actual'))).toEqual({ ok: false, motivo: 'inexistente' })
  })

  it('no modifica la lista que recibe', () => {
    const original = [venta('a'), venta('b')]
    retomar(original, 'a', venta('actual'))

    expect(original).toEqual([venta('a'), venta('b')])
  })
})

describe('descartar', () => {
  it('quita solo la venta indicada y conserva el orden', () => {
    expect(descartar([venta('a'), venta('b')], 'a')).toEqual([venta('b')])
  })

  it('un id inexistente no cambia nada', () => {
    expect(descartar([venta('a')], 'zzz')).toEqual([venta('a')])
  })
})

describe('resumirVentaEnEspera', () => {
  it('arma "cliente · N artículos · total · hace X"', () => {
    const resumen = resumirVentaEnEspera(
      venta('a', { cliente: cliente(), lineas: [linea({ idLinea: '1' }), linea({ idLinea: '2', idArticulo: 2 })], total: 1500, puestaEn: '2026-12-06T11:57:00.000Z' }),
      AHORA,
    )

    expect(resumen.texto).toBe('Juan Gómez · 2 artículos · $ 1.500,00 · hace 3 min')
    expect(resumen).toMatchObject({ cliente: 'Juan Gómez', articulos: '2 artículos', total: '$ 1.500,00', hace: 'hace 3 min' })
  })

  it('con una sola línea dice "1 artículo"', () => {
    expect(resumirVentaEnEspera(venta('a'), AHORA).articulos).toBe('1 artículo')
  })

  it('sin cliente o con el Consumidor Final dice "Consumidor Final"', () => {
    expect(resumirVentaEnEspera(venta('a', { cliente: null }), AHORA).cliente).toBe('Consumidor Final')
    expect(nombreDelClienteEnEspera(cliente({ esConsumidorFinal: true, nombre: 'Consumidor', apellido: 'Final' }))).toBe('Consumidor Final')
  })

  it('usa la razón social cuando el cliente la tiene', () => {
    expect(nombreDelClienteEnEspera(cliente({ razonSocial: 'Almacén Sur SRL' }))).toBe('Almacén Sur SRL')
  })

  it('sin total conocido omite el importe en vez de mostrar uno inventado', () => {
    const resumen = resumirVentaEnEspera(venta('a', { total: null }), AHORA)

    expect(resumen.total).toBe('')
    expect(resumen.texto).toBe('Consumidor Final · 1 artículo · hace menos de 1 min')
  })

  it('"hace" crece con el tiempo y pasa a horas', () => {
    const antes = venta('a', { puestaEn: '2026-12-06T09:30:00.000Z' })

    expect(resumirVentaEnEspera(antes, AHORA).hace).toBe('hace 2 h')
  })
})

describe('armarVentaEnEspera', () => {
  it('toma el id y el instante que recibe y conserva los datos de la venta', () => {
    const datos = { lineas: [linea()], cliente: cliente(), conEnvio: true, total: 50 }

    expect(armarVentaEnEspera(datos, 'x', AHORA)).toEqual({ id: 'x', puestaEn: AHORA.toISOString(), ...datos })
  })
})

describe('separarLineasVendibles', () => {
  it('separa las líneas de artículos que ya no se pueden vender y mantiene el orden', () => {
    const lineas = [linea({ idLinea: '1', idArticulo: 1, nombre: 'A' }), linea({ idLinea: '2', idArticulo: 2, nombre: 'B' }), linea({ idLinea: '3', idArticulo: 3, nombre: 'C' })]

    const { vendibles, quitadas } = separarLineasVendibles(lineas, (id) => id !== 2)

    expect(vendibles.map((l) => l.idLinea)).toEqual(['1', '3'])
    expect(quitadas.map((l) => l.idLinea)).toEqual(['2'])
  })

  it('con todo vendible no quita nada', () => {
    expect(separarLineasVendibles([linea()], () => true).quitadas).toEqual([])
  })
})

describe('avisoDeLineasQuitadas', () => {
  it('sin líneas quitadas no avisa', () => {
    expect(avisoDeLineasQuitadas([])).toBe('')
  })

  it('en singular nombra el artículo', () => {
    expect(avisoDeLineasQuitadas([{ nombre: 'Pancho' }])).toBe('Pancho ya no está disponible a la venta y se quitó.')
  })

  it('en plural los nombra a todos', () => {
    expect(avisoDeLineasQuitadas([{ nombre: 'Pancho' }, { nombre: 'Coca' }])).toBe('Pancho, Coca ya no están disponibles a la venta y se quitaron.')
  })
})

describe('ventasDeUnValorLeido', () => {
  it('devuelve las ventas válidas completando lo que falta', () => {
    const cruda = { id: 'a', puestaEn: AHORA.toISOString(), lineas: [linea()] }

    expect(ventasDeUnValorLeido([cruda])).toEqual([{ ...cruda, cliente: null, conEnvio: null, total: null }])
  })

  it('descarta lo que no es una venta (sin líneas, sin id, fecha inválida o líneas rotas)', () => {
    const valida = venta('ok')
    const basura = [null, 'texto', {}, venta('v', { lineas: [] }), { ...venta('i'), id: '' }, { ...venta('f'), puestaEn: 'no-es-fecha' }, { ...venta('r'), lineas: [{}] }]

    expect(ventasDeUnValorLeido([...basura, valida])).toEqual([valida])
  })

  it('un valor que no es lista da vacío', () => {
    expect(ventasDeUnValorLeido(undefined)).toEqual([])
    expect(ventasDeUnValorLeido({ id: 'a' })).toEqual([])
  })

  it('recorta lo que excede el tope', () => {
    expect(ventasDeUnValorLeido([venta('a'), venta('b'), venta('c')]).map((v) => v.id)).toEqual(['a', 'b'])
  })
})
