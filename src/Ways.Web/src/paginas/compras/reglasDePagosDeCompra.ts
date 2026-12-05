import type { PagoAplicadoALaCompra } from '../../api/tipos'
import { formatearImporte } from '../../formato/importes'

function moneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

/** La fecha de calendario (`yyyy-MM-dd`) se reordena sin pasar por `Date`, que la correría por la zona horaria. */
export function fechaDeCalendarioATexto(iso: string | null): string {
  if (!iso) return '—'
  const [anio, mes, dia] = iso.split('-')
  return `${dia}/${mes}/${anio}`
}

/** Cómo se nombra un pago en pantalla. */
export function etiquetaDePago(idPago: number): string {
  return `#${idPago}`
}

/** La pantalla de pagos abre el pago de `?id=N` en su modal de edición: es el enlace profundo que usa también el libro de tesorería. */
export function urlDelPago(idPago: number): string {
  return `/pagos?id=${idPago}`
}

export function textoDeMedios(medios: string[]): string {
  return medios.length === 0 ? '—' : medios.join(', ')
}

/** El saldo pendiente se muestra como importe, o con un guion cuando no queda nada por pagar. */
export function textoDeSaldoDelModal(saldo: number): string {
  return saldo > 0 ? moneda(saldo) : '—'
}

export type AccionDeAbrirUnPago = {
  tipo: 'editar' | 'ver'
  etiqueta: string
  tooltip: string
  href: string
}

/** Editar un pago que no está conciliado, ver el que sí lo está: ambos lo abren en una pestaña nueva. */
export function accionDeAbrirUnPago(pago: Pick<PagoAplicadoALaCompra, 'idPago' | 'conciliado'>): AccionDeAbrirUnPago {
  const nombre = etiquetaDePago(pago.idPago)
  const href = urlDelPago(pago.idPago)
  return pago.conciliado
    ? {
        tipo: 'ver',
        etiqueta: `Ver el pago ${nombre} en una pestaña nueva`,
        tooltip: 'Ver pago (pestaña nueva) · conciliado, no se puede editar',
        href,
      }
    : {
        tipo: 'editar',
        etiqueta: `Editar el pago ${nombre} en una pestaña nueva`,
        tooltip: 'Editar pago (pestaña nueva)',
        href,
      }
}

export type AccionDeQuitarUnPago = {
  etiqueta: string
  tooltip: string
  deshabilitada: boolean
}

/** Un pago conciliado no se quita de la compra: el servidor lo rechaza con `periodo_conciliado`. */
export function accionDeQuitarUnPago(pago: Pick<PagoAplicadoALaCompra, 'idPago' | 'conciliado'>): AccionDeQuitarUnPago {
  const nombre = etiquetaDePago(pago.idPago)
  return pago.conciliado
    ? {
        etiqueta: `Quitar el pago ${nombre} (conciliado: no se puede quitar)`,
        tooltip: 'Conciliado: no se puede quitar',
        deshabilitada: true,
      }
    : { etiqueta: `Quitar el pago ${nombre} de esta compra`, tooltip: 'Quitar de esta compra', deshabilitada: false }
}

/** Aviso de éxito dentro del modal, una vez quitado el pago. */
export function avisoDePagoQuitado(pago: Pick<PagoAplicadoALaCompra, 'idPago' | 'importeAplicado'>): string {
  return `Pago ${etiquetaDePago(pago.idPago)} quitado de la compra: ${moneda(pago.importeAplicado)} quedan a cuenta del proveedor.`
}

export const AVISO_DE_PAGO_QUITADO_SIN_ACTUALIZAR =
  'El pago se quitó de la compra, pero no se pudo actualizar la lista. Cerrá y volvé a abrir los pagos.'

export const AVISO_DE_PAGO_QUITADO_SIN_ACTUALIZAR_LA_GRILLA =
  'El pago se quitó de la compra, pero no se pudo actualizar la grilla de compras. Recargá la pantalla para ver los saldos al día.'

/** Los rechazos que dejan a la lista mostrando algo que ya no es cierto: el pago ya no está (404) o ahora está conciliado (409). */
export function convieneRecargarTrasElRechazo(estado: number | undefined): boolean {
  return estado === 404 || estado === 409
}
