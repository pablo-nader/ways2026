import { fechaEsperadaVencida, type LineaDePrecargaDeOrden } from '../../api/ordenesDeCompra'

/**
 * Lo que una orden nueva toma del `location.state` con el que se llega a `/ordenes-compra/nueva`: el calendario de Proveedores
 * (`{ idProveedor, fechaEsperada, fechaPedido }`), Reposición (`{ idProveedor, idPuntoVenta, items }`) y "Volver a pedir faltantes" (lo de
 * Reposición más `idOrdenOrigen`/`numeroOrdenOrigen`, con líneas con descuento, IVA y conceptos). El estado llega de afuera de la
 * pantalla: cada campo se valida y lo que no tiene la forma esperada se descarta, nunca se confía en el tipo.
 */
export type PrecargaDeOrden = {
  idProveedor: number | null
  idPuntoVenta: number | null
  fechaEsperada: string
  /** El día de pedido del calendario del que sale la orden; vacío si la precarga no viene de uno. Se conserva aunque sea pasado. */
  fechaPedido: string
  origen: { idOrden: number; numero: number | null } | null
  items: LineaDePrecargaDeOrden[]
  /** Líneas del estado que no tenían la forma esperada y no se cargaron. */
  lineasDescartadas: number
}

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/

function entero(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isInteger(valor) && valor > 0 ? valor : null
}

function numeroONulo(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null
}

function lineaDePrecarga(valor: unknown): LineaDePrecargaDeOrden | null {
  if (typeof valor !== 'object' || valor === null) return null
  const l = valor as Record<string, unknown>
  const cantidad = numeroONulo(l.cantidadPedida)
  if (typeof l.descripcion !== 'string' || cantidad === null || cantidad <= 0) return null
  if (l.idArticulo !== null && entero(l.idArticulo) === null) return null
  return {
    idArticulo: l.idArticulo === null ? null : (l.idArticulo as number),
    descripcion: l.descripcion,
    cantidadPedida: cantidad,
    costoUnitarioEstimado: numeroONulo(l.costoUnitarioEstimado),
    descuentoPorcentaje: numeroONulo(l.descuentoPorcentaje),
    idAlicuotaIva: entero(l.idAlicuotaIva),
  }
}

/** `null` si el estado no trae nada que precargar. */
export function precargaDeOrdenDesdeEstado(estado: unknown): PrecargaDeOrden | null {
  if (typeof estado !== 'object' || estado === null) return null
  const e = estado as Record<string, unknown>

  const recibidas = Array.isArray(e.items) ? e.items : []
  const items = recibidas.map(lineaDePrecarga).filter((l): l is LineaDePrecargaDeOrden => l !== null)
  const idOrden = entero(e.idOrdenOrigen)
  const precarga: PrecargaDeOrden = {
    idProveedor: entero(e.idProveedor),
    idPuntoVenta: entero(e.idPuntoVenta),
    fechaEsperada: typeof e.fechaEsperada === 'string' && FECHA_ISO.test(e.fechaEsperada) ? e.fechaEsperada : '',
    fechaPedido: typeof e.fechaPedido === 'string' && FECHA_ISO.test(e.fechaPedido) ? e.fechaPedido : '',
    origen: idOrden === null ? null : { idOrden, numero: numeroONulo(e.numeroOrdenOrigen) },
    items,
    lineasDescartadas: recibidas.length - items.length,
  }

  const vacia =
    precarga.idProveedor === null &&
    precarga.idPuntoVenta === null &&
    precarga.fechaEsperada === '' &&
    precarga.fechaPedido === '' &&
    precarga.origen === null &&
    precarga.lineasDescartadas === 0 &&
    items.length === 0
  return vacia ? null : precarga
}

/** La fecha que llega del calendario ya vencida no se precarga: una orden nueva no se pide para un día anterior a hoy. */
export function fechaEsperadaDePrecarga(precarga: PrecargaDeOrden | null, hoy: string): string {
  if (precarga === null || fechaEsperadaVencida(precarga.fechaEsperada, hoy)) return ''
  return precarga.fechaEsperada
}
