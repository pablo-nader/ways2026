import type { AplicacionSolicitada, CategoriaPago, CompraListada } from '../../api/tipos'
import { isoATexto } from '../../formato/fechas'
import { formatearImporte, redondearImporte } from '../../formato/importes'

/** Tope de aplicaciones por pedido que valida el servidor. */
export const MAXIMO_DE_COMPRAS_POR_PAGO = 20

/** Una compra marcada: con importe automático (lo que le toca del pago) o escrito a mano (`null` = campo vacío). */
export type MarcaDeCompra = { manual: false } | { manual: true; importe: number | null }

export type SeleccionDeCompras = Readonly<Record<number, MarcaDeCompra>>

export type RepartoEntreCompras = {
  /** Importe de cada compra marcada, por id. */
  importes: Record<number, number | null>
  /** Lo disponible menos lo aplicado; negativo si se aplica de más. */
  sinAplicar: number
}

/** Los importes escritos a mano se reservan primero; el resto se reparte en el orden de la lista, hasta el saldo de cada
 * compra marcada. */
export function repartirEntreCompras(
  disponible: number,
  compras: readonly CompraListada[],
  seleccion: SeleccionDeCompras,
): RepartoEntreCompras {
  const importes: Record<number, number | null> = {}
  let resto = disponible
  for (const compra of compras) {
    const marca = seleccion[compra.id]
    if (!marca?.manual) continue
    importes[compra.id] = marca.importe
    resto = redondearImporte(resto - (marca.importe ?? 0))
  }
  for (const compra of compras) {
    const marca = seleccion[compra.id]
    if (!marca || marca.manual) continue
    const importe = redondearImporte(Math.max(0, Math.min(compra.saldoPendiente, resto)))
    importes[compra.id] = importe
    resto = redondearImporte(resto - importe)
  }
  return { importes, sinAplicar: resto }
}

export function numeroDeCompraPendiente(compra: Pick<CompraListada, 'id' | 'numeroExterno'>): string {
  return compra.numeroExterno ?? `#${compra.id}`
}

export function fechaDeCompraPendiente(compra: Pick<CompraListada, 'fechaComprobante'>): string {
  return isoATexto(compra.fechaComprobante ?? '') || '—'
}

/** Aplicaciones listas para enviar o el motivo local para no hacerlo. Que cada importe entre en el saldo de su compra (y en
 * la tolerancia de redondeo) lo decide el servidor. */
export function prepararAplicaciones(
  disponible: number,
  compras: readonly CompraListada[],
  seleccion: SeleccionDeCompras,
  opciones: {
    /** Compras marcadas que una relectura ya no trajo: bloquean el envío hasta que se desmarquen. */
    desaparecidas?: readonly CompraListada[]
    /** Compra cuyo saldo mostrado es un tope que se valida acá (la ligada, achicada por el aumento del pago). */
    idConTope?: number | null
  } = {},
): { aplicaciones: AplicacionSolicitada[] } | { error: string } {
  const [perdida] = opciones.desaparecidas ?? []
  if (perdida) return { error: `Compra ${numeroDeCompraPendiente(perdida)} ya no está pendiente: desmarcala para continuar.` }
  const { importes, sinAplicar } = repartirEntreCompras(disponible, compras, seleccion)
  const marcadas = compras.filter((c) => seleccion[c.id] !== undefined)
  if (marcadas.length > MAXIMO_DE_COMPRAS_POR_PAGO) {
    return { error: `Se pueden aplicar hasta ${MAXIMO_DE_COMPRAS_POR_PAGO} compras por pago.` }
  }
  const aplicaciones: AplicacionSolicitada[] = []
  for (const compra of marcadas) {
    const importe = importes[compra.id]
    if (importe === null || !(importe > 0)) {
      return { error: `Compra ${numeroDeCompraPendiente(compra)}: ingresá un importe mayor a 0.` }
    }
    if (compra.id === opciones.idConTope && importe > compra.saldoPendiente) {
      const saldo = formatearImporte(compra.saldoPendiente, { simbolo: true })
      return { error: `Compra ${numeroDeCompraPendiente(compra)}: supera el saldo pendiente de ${saldo}.` }
    }
    aplicaciones.push({ idComprobanteCompra: compra.id, importe })
  }
  if (aplicaciones.length > 0 && sinAplicar < 0) {
    return { error: `Lo aplicado supera el importe del pago en ${formatearImporte(-sinAplicar, { simbolo: true })}.` }
  }
  return { aplicaciones }
}

type PagoConAplicado = {
  categoria: CategoriaPago
  idProveedor: number | null
  importe: number
  aplicado?: number
  disponible?: number | null
}

/** Lo que el pago editado puede aplicar a compras nuevas. Sin cambiar importe ni proveedor vale el «sin aplicar» del
 * servidor (descuenta además lo absorbido por redondeo); si no, es el total nuevo menos lo ya aplicado. */
export function disponibleDeLaEdicion(pago: PagoConAplicado, editado: { total: number; idProveedor: number }): number {
  const sinCambios =
    pago.categoria === 'Proveedor' && pago.idProveedor === editado.idProveedor && pago.importe === editado.total
  if (sinCambios && typeof pago.disponible === 'number') return pago.disponible
  return Math.max(0, redondearImporte(editado.total - (pago.aplicado ?? 0)))
}

type PagoLigado = {
  importe: number
  aplicado?: number
  idComprobanteCompra: number | null
  aplicaciones?: readonly { idComprobanteCompra: number }[]
}

/**
 * Espejo de `ServicioDePagos.AjustarAplicacionesAlNuevoImporteAsync`: al subir el importe, el servidor agranda primero la
 * aplicación viva a la compra ligada, hasta el menor entre el aumento, lo libre del pago y el saldo de esa compra. Una
 * compra que no figura en una lista completa de pendientes no tiene lugar; si la lista no se leyó entera, el saldo no se
 * conoce y se supone que el aumento va todo a la compra ligada, para no ofrecer lo que quizás no quede.
 */
export function crecimientoDeLaCompraLigada(
  pago: PagoLigado,
  total: number,
  lectura: { compras: readonly CompraListada[]; completa: boolean },
): number {
  const idLigada = pago.idComprobanteCompra
  if (idLigada === null) return 0
  if (pago.aplicaciones !== undefined && !pago.aplicaciones.some((a) => a.idComprobanteCompra === idLigada)) return 0
  const aumento = redondearImporte(total - pago.importe)
  const libre = redondearImporte(total - (pago.aplicado ?? 0))
  const sinTope = Math.max(0, Math.min(aumento, libre))
  const ligada = lectura.compras.find((c) => c.id === idLigada)
  if (ligada) return Math.min(sinTope, ligada.saldoPendiente)
  return lectura.completa ? 0 : sinTope
}
