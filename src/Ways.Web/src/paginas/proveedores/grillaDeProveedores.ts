import type { PedidosDeProveedor } from '../../api/proveedores'
import { formatearImporte } from '../../formato/importes'

const DIAS_ABREVIADOS = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'] as const

export const OPCIONES_DE_DIA_DE_PEDIDO = [
  { valor: '', etiqueta: 'Cualquier día' },
  { valor: 'hoy', etiqueta: 'Se pide hoy' },
  { valor: '1', etiqueta: 'Lunes' },
  { valor: '2', etiqueta: 'Martes' },
  { valor: '3', etiqueta: 'Miércoles' },
  { valor: '4', etiqueta: 'Jueves' },
  { valor: '5', etiqueta: 'Viernes' },
  { valor: '6', etiqueta: 'Sábado' },
] as const

export const OPCIONES_DE_SALDO = [
  { valor: '', etiqueta: 'Todos' },
  { valor: 'debo', etiqueta: 'Les debo' },
  { valor: 'a_favor', etiqueta: 'A favor' },
  { valor: 'en_cero', etiqueta: 'En cero' },
] as const

export const OPCIONES_DE_ESTADO = [
  { valor: 'true', etiqueta: 'Activos' },
  { valor: 'false', etiqueta: 'Inactivos' },
  { valor: '', etiqueta: 'Todos' },
] as const

/** Resumen de la columna "Pedido → entrega". Los días son ISO: 1 = lunes … 7 = domingo. */
export function resumenDePedidos({ cualquierDia, demoraDias, dias, seCompraPersonalmente }: PedidosDeProveedor): string {
  if (seCompraPersonalmente) {
    return cualquierDia ? 'Compra cualquier día' : `Compra ${dias.map((d) => DIAS_ABREVIADOS[d.diaPedido - 1]).join(' · ')}`
  }

  if (cualquierDia) {
    if (demoraDias === 0) return 'Cualquier día · entrega en el día'

    return `Cualquier día · entrega a ${demoraDias} ${demoraDias === 1 ? 'día' : 'días'}`
  }

  return dias.map((d) => `${DIAS_ABREVIADOS[d.diaPedido - 1]}→${DIAS_ABREVIADOS[d.diaEntrega - 1]}`).join(' · ')
}

export function textoDeMargen(margen: number | null): string {
  return margen === null ? '—' : `${margen.toLocaleString('es-AR')} %`
}

/** Importe del saldo con el signo menos tipográfico cuando es a favor. */
export function textoDeSaldo(saldo: number): string {
  return formatearImporte(saldo, { simbolo: true }).replace(/^-/, '−')
}

export function claseDeSaldo(saldo: number): string {
  if (saldo > 0) return 'text-warning-emphasis'
  if (saldo < 0) return 'text-info-emphasis'

  return 'text-success-emphasis'
}

/** Por qué no se le puede pagar, o `null` si se le debe. */
export function motivoDeNoPagar(saldo: number): string | null {
  if (saldo > 0) return null

  return saldo < 0 ? 'Tiene saldo a favor' : 'No le debés nada'
}

/** El guard de la baja mira todo lo que referencia al proveedor (no solo compras y pagos), así que el motivo no los nombra. */
export const MOTIVO_EN_USO = 'Está en uso: desactivalo'
