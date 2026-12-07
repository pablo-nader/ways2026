import type { ItemDeOrden, LineaDeOrdenDetalle, OrdenDeCompraDetalle } from '../../api/tipos'
import { importeConIvaDesdeNeto, textoDeBultos } from '../../api/lineaDeCompra'

/** Una fila de la tabla de solo lectura: lo pedido y su recepción, ya unidas por el orden de la línea. */
export type FilaDeOrden = {
  orden: number
  esConcepto: boolean
  descripcion: string
  pedida: number
  /** "3×12 = 36" si la línea se pidió por bulto. */
  textoDeBultos: string | null
  recibida: number | null
  faltante: number | null
  /** Final (con IVA) por unidad: el servidor guarda y devuelve el neto. */
  costoEstimado: number | null
  /** Final (con IVA) por unidad, como el costo estimado. */
  costoReal: number | null
  desvio: number | null
  descuentoPorcentaje: number | null
  porcentajeIva: number
  /** Total de la línea con IVA. */
  total: number | null
}

function textoDeBultosDeItem(item: ItemDeOrden | undefined): string | null {
  if (item === undefined || item.idArticulo === null || item.bultos === null || item.unidadesPorBulto === null) return null
  if (item.unidades !== 0) return null
  return textoDeBultos({ idArticulo: item.idArticulo, unidadDeMedida: 'Bulto', cantidad: String(item.bultos), unidadesPorBulto: item.unidadesPorBulto })
}

/** Las líneas del detalle con lo que sale de sus items (bultos, descuento, IVA y total), en el orden de la orden. */
export function filasDeOrden(detalle: Pick<OrdenDeCompraDetalle, 'lineas' | 'items'>): FilaDeOrden[] {
  const itemPorOrden = new Map(detalle.items.map((i) => [i.orden, i]))
  return detalle.lineas.map((l: LineaDeOrdenDetalle) => {
    const item = itemPorOrden.get(l.orden)
    const porcentajeIva = item?.porcentajeIva ?? 0
    const conIva = (neto: number | null) => (neto === null ? null : importeConIvaDesdeNeto(neto, porcentajeIva))
    return {
      orden: l.orden,
      esConcepto: l.idArticulo === null,
      descripcion: l.descripcion,
      pedida: l.pedida,
      textoDeBultos: textoDeBultosDeItem(item),
      recibida: l.recibida,
      faltante: l.faltante,
      costoEstimado: conIva(l.costoEstimado),
      costoReal: conIva(l.costoReal),
      desvio: l.desvio,
      descuentoPorcentaje: item?.descuentoPorcentaje ?? null,
      porcentajeIva,
      total: item?.totalConIva ?? null,
    }
  })
}

/** El desvío sube (el real costó más que lo estimado): peligro; baja: bien; sin dato o sin diferencia: sin color. */
export function claseDeDesvio(desvio: number | null): string {
  if (desvio === null || desvio === 0) return ''
  return desvio > 0 ? 'text-danger' : 'text-success'
}

/** Una orden con recepción (parcial o recibida) muestra lo recibido, el faltante y el costo real. */
export function conRecepcion(estadoOc: OrdenDeCompraDetalle['estadoOc']): boolean {
  return estadoOc === 'Parcial' || estadoOc === 'Recibida'
}
