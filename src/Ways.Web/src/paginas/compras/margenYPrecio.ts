import { calcularCostoNominal } from '../articulos/costoNominal'
import { productoRedondeado, redondearImporte } from '../../formato/importes'

/** Las tres cifras ligadas del alta rápida: costo, margen sobre el costo (en %) y precio de venta de la lista General. */
export type CifrasDePrecio = {
  costo: number | null
  margen: number | null
  precio: number | null
}

/** Lo que fija cómo se lee el costo: si el que se tipea ya trae el IVA y, si no, con qué porcentaje se lo agrega. */
export type ContextoDePrecio = {
  costoIncluyeIva: boolean
  /** `null`: la alícuota no está elegida o no se conoce. */
  porcentajeIva: number | null
}

export type CampoDePrecio = 'costo' | 'margen' | 'precio'

const DECIMALES_DE_PORCENTAJE = 8

/**
 * La base del margen: el costo por unidad con IVA incluido, el mismo costo nominal que guarda el servidor y sobre el
 * que sugiere precios (`SugeridorDePrecio`). `null` sin costo o, con un costo sin IVA, sin alícuota.
 */
export function costoBaseDelMargen(costo: number | null, contexto: ContextoDePrecio): number | null {
  if (costo === null) return null
  return calcularCostoNominal({
    costoLista: costo,
    por: 'Unidad',
    incluyeIva: contexto.costoIncluyeIva,
    unidadesPorBulto: null,
    porcentajeIva: contexto.porcentajeIva,
    descuentoProveedor: 0,
    impuestoInterno: 0,
  })
}

/** `base × (1 + margen / 100)` a 2 decimales, mitad lejos de cero: la fórmula de `SugeridorDePrecio.Detallar`. */
export function precioDesdeMargen(base: number, margen: number): number {
  return productoRedondeado([base, redondearImporte(100 + margen, DECIMALES_DE_PORCENTAJE), 0.01])
}

/** El margen (en %, a 2 decimales) que lleva de `base` a `precio`: la inversa de `precioDesdeMargen`. */
export function margenDesdePrecio(base: number, precio: number): number {
  return redondearImporte(productoRedondeado([precio, 100]) / base - 100, 2)
}

/**
 * Aplica la edición de una cifra y recalcula las otras:
 * - costo (o el IVA que cambia su base): con margen, el precio sale del margen; sin margen y con precio, el margen sale del precio;
 * - margen: el precio sale del margen;
 * - precio: el margen sale del precio, y el precio tipeado no se vuelve a tocar.
 * Sin base (sin costo, o sin alícuota con un costo sin IVA) no hay nada que ligar y las demás cifras quedan como estaban.
 * Un valor igual al que ya había no cambia nada: el campo de importe vuelve a emitir al perder el foco y recalcular
 * ahí pisaría con un redondeo el precio recién tipeado.
 */
export function aplicarCifraDePrecio(
  actual: CifrasDePrecio,
  campo: CampoDePrecio,
  valor: number | null,
  contexto: ContextoDePrecio,
): CifrasDePrecio {
  if (Object.is(actual[campo], valor)) return actual

  const siguiente = { ...actual, [campo]: valor }
  const base = costoBaseDelMargen(siguiente.costo, contexto)
  const hayBase = base !== null && base > 0

  if (campo === 'precio') {
    if (valor === null) return { ...siguiente, margen: null }
    return hayBase ? { ...siguiente, margen: margenDesdePrecio(base, valor) } : siguiente
  }
  if (campo === 'costo') return recalcularPorCambioDeBase(siguiente, contexto)
  if (!hayBase || siguiente.margen === null) return siguiente
  return { ...siguiente, precio: precioDesdeMargen(base, siguiente.margen) }
}

/** Vuelve a ligar las cifras tras un cambio de la base que no es una edición de ellas (el IVA elegido). */
export function recalcularPorCambioDeBase(
  actual: CifrasDePrecio,
  contexto: ContextoDePrecio,
): CifrasDePrecio {
  const base = costoBaseDelMargen(actual.costo, contexto)
  if (base === null || base <= 0) return actual
  if (actual.margen !== null) return { ...actual, precio: precioDesdeMargen(base, actual.margen) }
  if (actual.precio !== null) return { ...actual, margen: margenDesdePrecio(base, actual.precio) }
  return actual
}
