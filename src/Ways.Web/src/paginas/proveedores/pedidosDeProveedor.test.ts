import { describe, expect, it } from 'vitest'
import {
  agregarDiaDePedido,
  alternarCualquierDia,
  cambiarDiaDeEntrega,
  cambiarDiaDePedido,
  errorDePedidos,
  PEDIDOS_INICIALES,
  pedidosParaGuardar,
  quitarDiaDePedido,
} from './pedidosDeProveedor'

const porDias = (...dias: [number, number][]) => ({
  cualquierDia: false,
  demoraDias: 1,
  dias: dias.map(([diaPedido, diaEntrega]) => ({ diaPedido, diaEntrega })),
})

describe('pedidos de un proveedor nuevo', () => {
  it('se le puede pedir cualquier día y entrega al día siguiente', () => {
    expect(PEDIDOS_INICIALES).toEqual({ cualquierDia: true, demoraDias: 1, dias: [] })
  })
})

describe('alternarCualquierDia', () => {
  it('destildar sin renglones agrega lunes → martes', () => {
    expect(alternarCualquierDia(PEDIDOS_INICIALES)).toEqual(porDias([1, 2]))
  })

  it('destildar con renglones los conserva', () => {
    expect(alternarCualquierDia({ ...porDias([4, 5]), cualquierDia: true })).toEqual(porDias([4, 5]))
  })

  it('tildar conserva los renglones en el formulario', () => {
    expect(alternarCualquierDia(porDias([4, 5]))).toEqual({ ...porDias([4, 5]), cualquierDia: true })
  })
})

describe('renglones', () => {
  it.each([
    [1, 2],
    [3, 4],
    [6, 7],
    [7, 1],
  ])('elegir el día de pedido %i propone entrega el %i', (pedido, entrega) => {
    expect(cambiarDiaDePedido(porDias([2, 2], [5, 5]), 1, pedido).dias).toEqual([
      { diaPedido: 2, diaEntrega: 2 },
      { diaPedido: pedido, diaEntrega: entrega },
    ])
  })

  it('cambiar el día de entrega no toca el de pedido ni los otros renglones', () => {
    expect(cambiarDiaDeEntrega(porDias([1, 2], [4, 5]), 0, 6)).toEqual(porDias([1, 6], [4, 5]))
  })

  it('quitar saca solo ese renglón', () => {
    expect(quitarDiaDePedido(porDias([1, 2], [4, 5], [6, 7]), 1)).toEqual(porDias([1, 2], [6, 7]))
  })

  it('agregar propone el primer día sin usar, con entrega al día siguiente', () => {
    expect(agregarDiaDePedido(porDias())).toEqual(porDias([1, 2]))
    expect(agregarDiaDePedido(porDias([1, 2], [3, 4]))).toEqual(porDias([1, 2], [3, 4], [2, 3]))
  })

  it('con los siete días cargados propone otra entrega para el primer día, no un renglón repetido', () => {
    const semana = porDias([1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7])

    expect(agregarDiaDePedido(semana)).toEqual(porDias(...semana.dias.map((r): [number, number] => [r.diaPedido, r.diaEntrega]), [1, 2]))
  })

  it('un día con entrega ya usada propone la siguiente entrega libre de ese día', () => {
    const semana = porDias([1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 1], [1, 3])

    expect(agregarDiaDePedido(semana).dias.at(-1)).toEqual({ diaPedido: 1, diaEntrega: 4 })
  })

  it('con los 49 pares cargados no agrega nada', () => {
    const todos = [1, 2, 3, 4, 5, 6, 7].flatMap((p) => [1, 2, 3, 4, 5, 6, 7].map((e): [number, number] => [p, e]))
    const completo = porDias(...todos)

    expect(agregarDiaDePedido(completo)).toBe(completo)
  })
})

describe('errorDePedidos', () => {
  it('con cualquier día no hay error, aunque queden renglones sin usar', () => {
    expect(errorDePedidos({ ...porDias([1, 2], [1, 3]), cualquierDia: true })).toBeNull()
  })

  it('por días exige al menos un renglón', () => {
    expect(errorDePedidos(porDias())).toBe('Indicá al menos un día de pedido o marcá cualquier día.')
  })

  it('no admite el mismo pedido y entrega repetido', () => {
    expect(errorDePedidos(porDias([1, 2], [3, 4], [1, 2]))).toBe('Un pedido y entrega no puede figurar dos veces.')
  })

  it('un día de pedido admite varias entregas distintas', () => {
    expect(errorDePedidos(porDias([3, 4], [3, 5]))).toBeNull()
  })

  it('repetir solo el día de entrega está permitido', () => {
    expect(errorDePedidos(porDias([1, 3], [2, 3]))).toBeNull()
  })
})

describe('pedidosParaGuardar', () => {
  it('con cualquier día manda los días vacíos y conserva la demora', () => {
    expect(pedidosParaGuardar({ ...porDias([1, 2]), cualquierDia: true, demoraDias: 0 })).toEqual({
      cualquierDia: true,
      demoraDias: 0,
      dias: [],
    })
  })

  it('por días manda los renglones y conserva la demora guardada', () => {
    expect(pedidosParaGuardar({ ...porDias([1, 2]), demoraDias: 5 })).toEqual({ ...porDias([1, 2]), demoraDias: 5 })
  })
})
