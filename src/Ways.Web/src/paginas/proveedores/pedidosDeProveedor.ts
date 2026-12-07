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

/** Propone el primer día de pedido sin usar; con los siete cargados no cambia nada. */
export function agregarDiaDePedido(pedidos: PedidosDeProveedor): PedidosDeProveedor {
  const libre = DIAS_DE_LA_SEMANA.find((d) => pedidos.dias.every((r) => r.diaPedido !== d.valor))

  return libre ? { ...pedidos, dias: [...pedidos.dias, renglon(libre.valor)] } : pedidos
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
  if (new Set(dias.map((r) => r.diaPedido)).size !== dias.length) return 'Un día de pedido no puede figurar dos veces.'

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
