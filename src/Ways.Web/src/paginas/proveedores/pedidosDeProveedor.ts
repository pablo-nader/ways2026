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

export const PEDIDOS_INICIALES: PedidosDeProveedor = { cualquierDia: true, demoraDias: 1, dias: [], seCompraPersonalmente: false }

const DEMORA_POR_DEFECTO = 1

/** Un renglón nuevo entrega al día siguiente; el de una compra personal, el mismo día. */
function renglon(diaPedido: number, enElDia = false): DiaDePedido {
  return { diaPedido, diaEntrega: enElDia ? diaPedido : (diaPedido % 7) + 1 }
}

export function alternarCualquierDia(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const cualquierDia = !pedidos.cualquierDia
  const dias = !cualquierDia && pedidos.dias.length === 0 ? [renglon(1, pedidos.seCompraPersonalmente)] : pedidos.dias

  return { ...pedidos, cualquierDia, dias }
}

/** Al tildar, la entrega pasa al día del pedido (un día cargado varias veces queda una) y la demora a 0; al destildar
 * vuelve la entrega al día siguiente y la demora a 1. */
export function alternarCompraPersonal(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const seCompraPersonalmente = !pedidos.seCompraPersonalmente
  const vistos = new Set<number>()
  const dias = pedidos.dias
    .filter((r) => (seCompraPersonalmente ? !vistos.has(r.diaPedido) && vistos.add(r.diaPedido) : true))
    .map((r) => renglon(r.diaPedido, seCompraPersonalmente))

  return { ...pedidos, seCompraPersonalmente, demoraDias: seCompraPersonalmente ? 0 : DEMORA_POR_DEFECTO, dias }
}

export const MAXIMO_DE_RENGLONES = DIAS_DE_LA_SEMANA.length * DIAS_DE_LA_SEMANA.length

/** Con compra personal hay un renglón por día, no por par. */
export function maximoDeRenglones({ seCompraPersonalmente }: PedidosDeProveedor): number {
  return seCompraPersonalmente ? DIAS_DE_LA_SEMANA.length : MAXIMO_DE_RENGLONES
}

const mismoPar = (a: DiaDePedido, b: DiaDePedido) => a.diaPedido === b.diaPedido && a.diaEntrega === b.diaEntrega

/** Propone el primer día de pedido sin usar; con los siete cargados, la primera entrega sin usar de cada día (la del
 * día siguiente primero). Con los 49 pares cargados no cambia nada. */
export function agregarDiaDePedido(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const libre = DIAS_DE_LA_SEMANA.find((d) => pedidos.dias.every((r) => r.diaPedido !== d.valor))
  if (libre) return { ...pedidos, dias: [...pedidos.dias, renglon(libre.valor, pedidos.seCompraPersonalmente)] }
  if (pedidos.seCompraPersonalmente) return pedidos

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
  return { ...pedidos, dias: pedidos.dias.map((r, i) => (i === indice ? renglon(diaPedido, pedidos.seCompraPersonalmente) : r)) }
}

export function cambiarDiaDeEntrega(pedidos: PedidosDeProveedor, indice: number, diaEntrega: number): PedidosDeProveedor {
  return { ...pedidos, dias: pedidos.dias.map((r, i) => (i === indice ? { ...r, diaEntrega } : r)) }
}

export function quitarDiaDePedido(pedidos: PedidosDeProveedor, indice: number): PedidosDeProveedor {
  return { ...pedidos, dias: pedidos.dias.filter((_, i) => i !== indice) }
}

export function errorDePedidos({ cualquierDia, dias, seCompraPersonalmente }: PedidosDeProveedor): string | null {
  if (cualquierDia) return null
  if (dias.length === 0) return 'Indicá al menos un día de pedido o marcá cualquier día.'
  if (dias.some((_, i) => esRenglonRepetido(dias, i))) {
    return seCompraPersonalmente ? 'Un día de compra no puede figurar dos veces.' : 'Un pedido y entrega no puede figurar dos veces.'
  }

  return null
}

/** Si guardar `a` o `b` deja lo mismo: no cuentan el orden de los renglones ni los que no viajan. */
export function mismosPedidos(a: PedidosDeProveedor, b: PedidosDeProveedor): boolean {
  const clave = (pedidos: PedidosDeProveedor) => {
    const { cualquierDia, demoraDias, dias, seCompraPersonalmente } = pedidosParaGuardar(pedidos)

    return JSON.stringify([cualquierDia, demoraDias, Boolean(seCompraPersonalmente), dias.map((r) => `${r.diaPedido}-${r.diaEntrega}`).sort()])
  }

  return clave(a) === clave(b)
}

/** Con cualquier día, los renglones que queden en el formulario no viajan. Con compra personal viaja la entrega en el
 * día del pedido y la demora 0, que es lo único que el servidor acepta. */
export function pedidosParaGuardar(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const dias = pedidos.cualquierDia ? [] : pedidos.dias

  if (!pedidos.seCompraPersonalmente) return { ...pedidos, dias }

  return { ...pedidos, demoraDias: 0, dias: dias.map((r) => renglon(r.diaPedido, true)) }
}
