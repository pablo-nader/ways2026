import { describe, expect, it } from 'vitest'
import type { PedidoDelCalendario } from '../../api/calendarioDePedidos'
import {
  agruparPorProveedor,
  diaDeLaSemana,
  estadoDeEntrega,
  estadoDePedido,
  etiquetaDeOrdenDelCalendario,
  fechaLarga,
  importeDelCalendario,
  nombreCortoDeDia,
  nombreLargoDeDia,
  numeroDeDia,
  sugeridosDelDia,
  textoDelPedido,
  textoDeLaMarca,
  sumarDias,
  textoDeEntrega,
  textoDeRango,
  textoDeLaEntrega,
  textoDeArticulos,
  textoDeOrdenDelPedido,
} from './vistaDelCalendario'

const HOY = '2026-12-05'

describe('fechas de calendario', () => {
  it.each([
    ['2026-11-30', 0, 'Lun', 'lunes', 30],
    ['2026-12-02', 2, 'Mié', 'miércoles', 2],
    ['2026-12-05', 5, 'Sáb', 'sábado', 5],
    ['2026-12-06', 6, 'Dom', 'domingo', 6],
  ])('%s es el día %i de una semana que empieza el lunes', (fecha, indice, corto, largo, numero) => {
    expect(diaDeLaSemana(fecha)).toBe(indice)
    expect(nombreCortoDeDia(fecha)).toBe(corto)
    expect(nombreLargoDeDia(fecha)).toBe(largo)
    expect(numeroDeDia(fecha)).toBe(numero)
  })

  it.each([
    ['2026-11-30', 1, '2026-12-01'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-03-01', -1, '2028-02-29'],
    ['2026-11-30', -7, '2026-11-23'],
    ['2026-12-05', 0, '2026-12-05'],
  ])('sumarDias(%s, %i) da %s', (fecha, dias, esperada) => {
    expect(sumarDias(fecha, dias)).toBe(esperada)
  })

  it.each([
    ['2026-11-30', '2026-12-06', '30 nov – 6 dic'],
    ['2026-12-07', '2026-12-13', '7 dic – 13 dic'],
    ['2026-12-28', '2027-01-03', '28 dic – 3 ene'],
  ])('el rango de %s a %s se lee "%s"', (desde, hasta, texto) => {
    expect(textoDeRango(desde, hasta)).toBe(texto)
  })

  it('la entrega corta usa las tres primeras letras del día', () => {
    expect(textoDeEntrega('2026-12-01')).toBe('entrega mar 1')
    expect(textoDeEntrega('2026-12-02')).toBe('entrega mié 2')
  })
})

describe('estados de los chips', () => {
  const orden = { id: 7, numero: 39 }

  it.each([
    ['2026-12-04', null, 'vencido'],
    ['2026-12-05', null, 'porHacer'],
    ['2026-12-06', null, 'porHacer'],
    ['2026-12-04', orden, 'hecho'],
  ])('un pedido del %s con orden %j está %s (hoy 2026-12-05)', (fecha, ordenDelPedido, estado) => {
    expect(estadoDePedido({ orden: ordenDelPedido, sinPedido: null }, fecha, HOY)).toBe(estado)
  })

  it.each([
    ['2026-12-04', 'Pendiente', 'atrasada'],
    ['2026-12-05', 'Pendiente', 'pendiente'],
    ['2026-12-04', 'Parcial', 'parcial'],
    ['2026-12-06', 'Parcial', 'parcial'],
  ] as const)('una entrega del %s en estado %s se ve %s (hoy 2026-12-05)', (fecha, estado, vista) => {
    expect(estadoDeEntrega({ estado }, fecha, HOY)).toBe(vista)
  })

  it('el número de orden se completa a cuatro cifras y sin número queda el id', () => {
    expect(etiquetaDeOrdenDelCalendario({ id: 7, numero: 39 })).toBe('OC-0039')
    expect(etiquetaDeOrdenDelCalendario({ id: 7, numero: 12345 })).toBe('OC-12345')
    expect(etiquetaDeOrdenDelCalendario({ id: 7, numero: null })).toBe('OC #7')
  })

  it('los importes van sin decimales y cero es una raya', () => {
    expect(importeDelCalendario(310000)).toBe('$ 310.000')
    expect(importeDelCalendario(98500.5)).toBe('$ 98.501')
    expect(importeDelCalendario(0)).toBe('—')
  })

  it.each([
    ['2026-12-04', 'Parcial', 310000, 'OC-0039 · $ 310.000 · parcial'],
    ['2026-12-04', 'Pendiente', 98500, 'OC-0039 · $ 98.500 · atrasada'],
    ['2026-12-05', 'Pendiente', 98500, 'OC-0039 · $ 98.500'],
    ['2026-12-06', 'Pendiente', null, 'OC-0039'],
    ['2026-12-06', 'Parcial', null, 'OC-0039 · parcial'],
  ] as const)('el detalle de una entrega del %s %s de %s es "%s"', (fecha, estado, totalEstimado, texto) => {
    expect(textoDeLaEntrega({ id: 7, numero: 39, estado, totalEstimado }, fecha, HOY)).toBe(texto)
  })
})

describe('sugeridosDelDia', () => {
  const dia = {
    fecha: '2026-12-01',
    pedidos: [
      { idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-02', orden: { id: 7, numero: 39 }, seCompraPersonalmente: false, sinPedido: null },
      { idProveedor: 2, proveedor: 'Lácteos del Sur', fechaEntrega: '2026-12-04', orden: null, seCompraPersonalmente: false, sinPedido: null },
    ],
  }

  it('lista primero los de días fijos y después los de cualquier día con su entrega calculada', () => {
    expect(sugeridosDelDia(dia, [{ idProveedor: 3, proveedor: 'Distribuidora Norte', demoraDias: 2, seCompraPersonalmente: false }])).toEqual([
      { clave: 'fijo-1-2026-12-02', idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-02', detalle: 'Entrega miércoles 2', orden: { id: 7, numero: 39 }, seCompraPersonalmente: false, fijo: true, sinPedido: null },
      { clave: 'fijo-2-2026-12-04', idProveedor: 2, proveedor: 'Lácteos del Sur', fechaEntrega: '2026-12-04', detalle: 'Entrega viernes 4', orden: null, seCompraPersonalmente: false, fijo: true, sinPedido: null },
      { clave: 'libre-3', idProveedor: 3, proveedor: 'Distribuidora Norte', fechaEntrega: '2026-12-03', detalle: 'Cualquier día · entrega jueves 3', orden: null, seCompraPersonalmente: false, fijo: false, sinPedido: null },
    ])
  })

  it('un proveedor con dos entregas el mismo día tiene una clave por entrega', () => {
    const claves = sugeridosDelDia(
      {
        fecha: '2026-12-02',
        pedidos: [
          { idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-03', orden: null, seCompraPersonalmente: false, sinPedido: null },
          { idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-04', orden: null, seCompraPersonalmente: false, sinPedido: null },
        ],
      },
      [],
    ).map((s) => s.clave)

    expect(claves).toEqual(['fijo-1-2026-12-03', 'fijo-1-2026-12-04'])
    expect(new Set(claves).size).toBe(2)
  })

  it('sin pedidos ni proveedores de cualquier día queda vacío', () => {
    expect(sugeridosDelDia({ fecha: '2026-12-01', pedidos: [] }, [])).toEqual([])
  })
})

describe('compra personal en el calendario', () => {
  it('el chip dice compra en vez de la entrega', () => {
    expect(textoDelPedido({ fechaEntrega: '2026-12-02', seCompraPersonalmente: true })).toBe('compra')
    expect(textoDelPedido({ fechaEntrega: '2026-12-02', seCompraPersonalmente: false })).toBe('entrega mié 2')
  })

  it('el panel lista la compra sin entrega, también la de cualquier día', () => {
    const sugeridos = sugeridosDelDia(
      {
        fecha: '2026-12-02',
        pedidos: [{ idProveedor: 1, proveedor: 'Mayorista', fechaEntrega: '2026-12-02', orden: null, seCompraPersonalmente: true, sinPedido: null }],
      },
      [{ idProveedor: 3, proveedor: 'Cash', demoraDias: 0, seCompraPersonalmente: true }],
    )

    expect(sugeridos.map((s) => [s.detalle, s.fechaEntrega, s.seCompraPersonalmente])).toEqual([
      ['Compra', '2026-12-02', true],
      ['Cualquier día · compra', '2026-12-02', true],
    ])
  })
})

describe('textos de "Pedidos" del POS', () => {
  it.each([
    ['2026-12-07', 'Lunes 7 de diciembre'],
    ['2026-11-30', 'Lunes 30 de noviembre'],
    ['2026-12-06', 'Domingo 6 de diciembre'],
  ])('la fecha %s se lee "%s"', (fecha, texto) => {
    expect(fechaLarga(fecha)).toBe(texto)
  })

  it('cuenta los artículos en singular y plural', () => {
    expect(textoDeArticulos(1)).toBe('1 artículo')
    expect(textoDeArticulos(5)).toBe('5 artículos')
  })

  it('la orden lleva su número y la entrega, o "Compra" si es en persona', () => {
    expect(textoDeOrdenDelPedido({ fechaEntrega: '2026-12-08', seCompraPersonalmente: false }, { id: 3, numero: 142 })).toBe(
      'OC-0142 · Entrega mar 8',
    )
    expect(textoDeOrdenDelPedido({ fechaEntrega: '2026-12-07', seCompraPersonalmente: true }, { id: 3, numero: null })).toBe(
      'OC #3 · Compra',
    )
  })
})

describe('marca "sin pedido"', () => {
  const marca = { marcadoPor: 'Ana', marcadoEn: new Date(2026, 11, 7, 9, 5).toISOString() }

  function pedido(sobrescribir: Partial<PedidoDelCalendario>): PedidoDelCalendario {
    return { idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-03', orden: null, seCompraPersonalmente: false, sinPedido: null, ...sobrescribir }
  }

  it('el texto dice quién y cuándo, con día/mes y hora de dos cifras', () => {
    expect(textoDeLaMarca(marca)).toBe('Marcado por Ana, 7/12 09:05')
  })

  it('sin usuario el texto omite el nombre', () => {
    expect(textoDeLaMarca({ ...marca, marcadoPor: null })).toBe('Marcado, 7/12 09:05')
  })

  it('un pedido sin orden y marcado está sin pedido; con orden gana la orden', () => {
    expect(estadoDePedido({ orden: null, sinPedido: marca }, '2026-12-04', HOY)).toBe('sinPedido')
    expect(estadoDePedido({ orden: { id: 7, numero: 39 }, sinPedido: marca }, '2026-12-04', HOY)).toBe('hecho')
  })

  it('agrupa las entregas de un proveedor en un grupo con una sola marca', () => {
    const sugeridos = sugeridosDelDia(
      {
        fecha: '2026-12-02',
        pedidos: [
          pedido({ fechaEntrega: '2026-12-03', sinPedido: marca }),
          pedido({ fechaEntrega: '2026-12-04', sinPedido: marca }),
          pedido({ idProveedor: 2, proveedor: 'Lácteos del Sur' }),
        ],
      },
      [{ idProveedor: 3, proveedor: 'Distribuidora Norte', demoraDias: 2, seCompraPersonalmente: false }],
    )

    const grupos = agruparPorProveedor(sugeridos)

    expect(grupos.map((g) => [g.idProveedor, g.sugeridos.length, g.estado, g.marcable])).toEqual([
      [1, 2, 'sinPedido', true],
      [2, 1, 'porHacer', true],
      [3, 1, 'porHacer', false],
    ])
    expect(grupos[0].sinPedido).toEqual(marca)
  })

  it('con una orden en alguna entrega el grupo está hecho y no conserva la marca', () => {
    const grupos = agruparPorProveedor(
      sugeridosDelDia(
        {
          fecha: '2026-12-02',
          pedidos: [pedido({ fechaEntrega: '2026-12-03', orden: { id: 7, numero: 39 } }), pedido({ fechaEntrega: '2026-12-04', sinPedido: marca })],
        },
        [],
      ),
    )

    expect(grupos).toHaveLength(1)
    expect(grupos[0].estado).toBe('hecho')
    expect(grupos[0].sinPedido).toBeNull()
  })
})
