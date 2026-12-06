import type { LineaDePagoEditable } from '../api/lineasDePago'
import { formatearImporte, redondearImporte } from '../formato/importes'

/** Clave de la línea que arranca precargada con lo que resta de pagar. */
export const CLAVE_DE_LA_LINEA_PRECARGADA = 1

/** idPago -> importe a aplicar; la presencia de la clave es el tilde. */
export type SeleccionDePagos = Record<number, number | null>

/** Suma de lo que se aplica de pagos ya realizados, a centavos. */
export function totalAplicadoDe(seleccion: SeleccionDePagos): number {
  return redondearImporte(Object.values(seleccion).reduce<number>((suma, importe) => suma + (importe ?? 0), 0))
}

/** Lo que falta pagar con dinero nuevo después de aplicar pagos ya realizados; nunca negativo. */
export function restantePorPagar(saldoPendiente: number, totalAplicado: number): number {
  return Math.max(0, redondearImporte(saldoPendiente - totalAplicado))
}

/** Importe que se sugiere al tildar un pago: lo que tiene disponible, sin pasar de lo que resta del saldo. */
export function importeSugeridoAAplicar(disponible: number, saldoPendiente: number, yaAplicado: number): number {
  return Math.min(disponible, restantePorPagar(saldoPendiente, yaAplicado))
}

/** Texto del chip de diferencia. `diferencia` es saldo − aplicado − dinero nuevo: positiva si falta, negativa si sobra. */
export function textoDeLaDiferencia(diferencia: number): string {
  if (diferencia > 0) return `Falta ${formatearImporte(diferencia, { simbolo: true })}`
  if (diferencia < 0) return `Sobra ${formatearImporte(-diferencia, { simbolo: true })}`
  return 'Sin diferencia'
}

/** Aclaración de «Cerrar en cero»: lo que falta se perdona, lo que sobra se absorbe. Vacía si no hay diferencia. */
export function textoDeCerrarEnCero(diferencia: number): string {
  if (diferencia > 0) return `Se perdonan ${formatearImporte(diferencia, { simbolo: true })}`
  if (diferencia < 0) return `Se absorben ${formatearImporte(-diferencia, { simbolo: true })}`
  return ''
}

/** Cuántas líneas de dinero nuevo tienen que quedar: un pago que aplica pagos ya realizados puede no llevar ninguna. */
export function minimoDeLineasDelPago(totalAplicado: number): 0 | 1 {
  return totalAplicado > 0 ? 0 : 1
}

/**
 * Las líneas que cuentan como dinero nuevo. Sin pagos tildados son todas. Con pagos tildados se descartan las que no
 * tienen medio y no tienen un importe puesto por quien paga: la vacía y la precargada que nadie tocó. Un importe tipeado
 * sin medio se conserva, para que el envío lo marque como error en lugar de perderlo en silencio.
 */
export function lineasDeDineroNuevo(
  lineas: readonly LineaDePagoEditable[],
  hayPagosTildados: boolean,
  importeTocado: boolean,
): LineaDePagoEditable[] {
  if (!hayPagosTildados) return [...lineas]
  return lineas.filter(
    (l) =>
      l.idMedioPago !== '' ||
      ((l.importe ?? 0) !== 0 && (l.clave !== CLAVE_DE_LA_LINEA_PRECARGADA || importeTocado)),
  )
}
