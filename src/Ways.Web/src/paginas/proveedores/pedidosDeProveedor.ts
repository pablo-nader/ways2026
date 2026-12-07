import type { DiaDePedido, PedidosDeProveedor } from '../../api/proveedores'

/** Días ISO, igual que en el servidor: 1 = lunes … 7 = domingo. */
export const DIAS_DE_LA_SEMANA = [
  { valor: 1, nombre: 'Lunes' },
  { valor: 2, nombre: 'Martes' },
  { valor: 3, nombre: 'Miércoles' },
  { valor: 4, nombre: 'Jueves' },
  { valor: 5, nombre: 'Viernes' },
  { valor: 6, nombre: 'Sábado' },
  { valor: 7, nombre: 'Domingo' },
] as const

export const DEMORAS_ADMITIDAS = [0, 1, 2, 3, 5, 7] as const

export const PEDIDOS_INICIALES: PedidosDeProveedor = { cualquierDia: true, demoraDias: 1, dias: [] }

function renglon(diaPedido: number): DiaDePedido {
  return { diaPedido, diaEntrega: (diaPedido % 7) + 1 }
}

export function alternarCualquierDia(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const cualquierDia = !pedidos.cualquierDia
  const dias = !cualquierDia && pedidos.dias.length === 0 ? [renglon(1)] : pedidos.dias

  return { ...pedidos, cualquierDia, dias }
}

export const MAXIMO_DE_RENGLONES = DIAS_DE_LA_SEMANA.length * DIAS_DE_LA_SEMANA.length

const mismoPar = (a: DiaDePedido, b: DiaDePedido) => a.diaPedido === b.diaPedido && a.diaEntrega === b.diaEntrega

/** Propone el primer día de pedido sin usar; con los siete cargados, la primera entrega sin usar de cada día (la del
 * día siguiente primero). Con los 49 pares cargados no cambia nada. */
export function agregarDiaDePedido(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const libre = DIAS_DE_LA_SEMANA.find((d) => pedidos.dias.every((r) => r.diaPedido !== d.valor))
  if (libre) return { ...pedidos, dias: [...pedidos.dias, renglon(libre.valor)] }

  for (const { valor: diaPedido } of DIAS_DE_LA_SEMANA) {
    for (let desplazamiento = 1; desplazamiento <= DIAS_DE_LA_SEMANA.length; desplazamiento++) {
      const candidato = { diaPedido, diaEntrega: ((diaPedido + desplazamiento - 1) % 7) + 1 }
      if (!pedidos.dias.some((r) => mismoPar(r, candidato))) return { ...pedidos, dias: [...pedidos.dias, candidato] }
    }
  }

  return pedidos
}

/** Si el renglón `indice` repite el pedido y la entrega de otro. */
export function esRenglonRepetido(dias: DiaDePedido[], indice: number): boolean {
  return dias.some((otro, j) => j !== indice && mismoPar(otro, dias[indice]))
}

/** Elegir el día de pedido propone la entrega al día siguiente. */
export function cambiarDiaDePedido(pedidos: PedidosDeProveedor, indice: number, diaPedido: number): PedidosDeProveedor {
  return { ...pedidos, dias: pedidos.dias.map((r, i) => (i === indice ? renglon(diaPedido) : r)) }
}

export function cambiarDiaDeEntrega(pedidos: PedidosDeProveedor, indice: number, diaEntrega: number): PedidosDeProveedor {
  return { ...pedidos, dias: pedidos.dias.map((r, i) => (i === indice ? { ...r, diaEntrega } : r)) }
}

export function quitarDiaDePedido(pedidos: PedidosDeProveedor, indice: number): PedidosDeProveedor {
  return { ...pedidos, dias: pedidos.dias.filter((_, i) => i !== indice) }
}

export function errorDePedidos({ cualquierDia, dias }: PedidosDeProveedor): string | null {
  if (cualquierDia) return null
  if (dias.length === 0) return 'Indicá al menos un día de pedido o marcá cualquier día.'
  if (dias.some((_, i) => esRenglonRepetido(dias, i))) return 'Un pedido y entrega no puede figurar dos veces.'

  return null
}

/** Si guardar `a` o `b` deja lo mismo: no cuentan el orden de los renglones ni los que no viajan. */
export function mismosPedidos(a: PedidosDeProveedor, b: PedidosDeProveedor): boolean {
  const clave = (pedidos: PedidosDeProveedor) => {
    const { cualquierDia, demoraDias, dias } = pedidosParaGuardar(pedidos)

    return JSON.stringify([cualquierDia, demoraDias, dias.map((r) => `${r.diaPedido}-${r.diaEntrega}`).sort()])
  }

  return clave(a) === clave(b)
}

/** Con cualquier día, los renglones que queden en el formulario no viajan. */
export function pedidosParaGuardar(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  return { ...pedidos, dias: pedidos.cualquierDia ? [] : pedidos.dias }
}
