import { describe, expect, it } from 'vitest'
import {
  agregarDiaDePedido,
  alternarCompraPersonal,
  alternarCualquierDia,
  cambiarDiaDeEntrega,
  cambiarDiaDePedido,
  errorDePedidos,
  maximoDeRenglones,
  mismosPedidos,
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
    expect(PEDIDOS_INICIALES).toEqual({ cualquierDia: true, demoraDias: 1, dias: [], seCompraPersonalmente: false })
  })
})

describe('alternarCualquierDia', () => {
  it('destildar sin renglones agrega lunes → martes', () => {
    expect(alternarCualquierDia(PEDIDOS_INICIALES)).toEqual({ ...porDias([1, 2]), seCompraPersonalmente: false })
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

const compra = (cualquierDia: boolean, ...dias: number[]) => ({
  cualquierDia,
  demoraDias: 0,
  dias: dias.map((d) => ({ diaPedido: d, diaEntrega: d })),
  seCompraPersonalmente: true,
})

describe('alternarCompraPersonal', () => {
  it('tildar pasa la entrega al día del pedido, deja un renglón por día y la demora en 0', () => {
    expect(alternarCompraPersonal({ ...porDias([1, 2], [3, 4], [3, 5]), demoraDias: 3 })).toEqual(compra(false, 1, 3))
  })

  it('destildar vuelve la entrega al día siguiente y la demora a 1', () => {
    expect(alternarCompraPersonal(compra(false, 3, 7))).toEqual({
      ...porDias([3, 4], [7, 1]),
      seCompraPersonalmente: false,
    })
  })

  it('con cualquier día tildar pone la demora en 0 y destildar en 1', () => {
    const cualquiera = { ...PEDIDOS_INICIALES, demoraDias: 5 }

    expect(alternarCompraPersonal(cualquiera)).toEqual({ cualquierDia: true, demoraDias: 0, dias: [], seCompraPersonalmente: true })
    expect(alternarCompraPersonal(alternarCompraPersonal(cualquiera)).demoraDias).toBe(1)
  })
})

describe('con compra personal', () => {
  it('el renglón nuevo y el día elegido entregan el mismo día', () => {
    expect(alternarCualquierDia({ ...PEDIDOS_INICIALES, seCompraPersonalmente: true }).dias).toEqual([{ diaPedido: 1, diaEntrega: 1 }])
    expect(agregarDiaDePedido(compra(false, 1, 3)).dias).toEqual(compra(false, 1, 3, 2).dias)
    expect(cambiarDiaDePedido(compra(false, 1, 3), 1, 6).dias).toEqual(compra(false, 1, 6).dias)
  })

  it('con los siete días cargados no agrega nada y el tope es siete', () => {
    const semana = compra(false, 1, 2, 3, 4, 5, 6, 7)

    expect(agregarDiaDePedido(semana)).toBe(semana)
    expect(maximoDeRenglones(semana)).toBe(7)
    expect(maximoDeRenglones(porDias())).toBe(49)
  })

  it('un día repetido se avisa como día de compra', () => {
    expect(errorDePedidos(compra(false, 2, 2))).toBe('Un día de compra no puede figurar dos veces.')
    expect(errorDePedidos(compra(false, 2, 3))).toBeNull()
  })

  it('lo que se guarda lleva la entrega en el día del pedido y la demora 0', () => {
    const desprolijo = { ...compra(false, 3), demoraDias: 5, dias: [{ diaPedido: 3, diaEntrega: 4 }] }

    expect(pedidosParaGuardar(desprolijo)).toEqual(compra(false, 3))
    expect(pedidosParaGuardar({ ...compra(true, 3), demoraDias: 3 })).toEqual(compra(true))
  })

  it('tildarlo cuenta como un cambio de los pedidos', () => {
    expect(mismosPedidos(porDias([3, 3]), compra(false, 3))).toBe(false)
    expect(mismosPedidos({ ...porDias([3, 3]), demoraDias: 0 }, { ...compra(false, 3), seCompraPersonalmente: false })).toBe(true)
  })
})
