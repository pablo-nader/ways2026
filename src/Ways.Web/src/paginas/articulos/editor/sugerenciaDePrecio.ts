/**
 * Sugerencia de precio de un artículo que todavía no existe: espejo de `SugeridorDePrecio.Detallar` del servidor (el
 * exacto a 2 decimales y la sugerencia siempre hacia arriba al múltiplo). El servidor sigue siendo la autoridad en la
 * edición, donde la sugerencia se lee del artículo guardado. Función pura, sin React ni fetch.
 */
import { productoRedondeado, redondearImporte } from '../../../formato/importes'
import { parsearNumeroDecimal } from '../../../formato/numeros'

/** Default declarado de `redondeo_sugerencia_precio` (`ParametroConocido`), el múltiplo cuando la empresa no lo pudo informar. */
export const MULTIPLO_DE_REDONDEO_POR_DEFECTO = 100

/** Valor del parámetro → múltiplo. Vacío, nulo o inválido (texto, negativo) usa el default; un "0" explícito es "sin redondeo". */
export function multiploDeRedondeoDelParametro(valor: string | null | undefined): number {
  const multiplo = parsearNumeroDecimal(valor ?? '')
  return multiplo === null ? MULTIPLO_DE_REDONDEO_POR_DEFECTO : multiplo
}

export type OrigenDelMargen = 'grupo' | 'proveedor'

export type SugerenciaCalculada = {
  exacto: number
  sugerido: number
  margen: number
  origenDelMargen: OrigenDelMargen
  multiplo: number
}

export type EntradasDeSugerencia = {
  /** Costo nominal por unidad; `null` o no positivo no da sugerencia. */
  costoNominal: number | null
  margenDelGrupo: number | null
  margenDelProveedor: number | null
  multiplo: number
}

const CENTAVOS = 100

export function calcularSugerenciaDePrecio(entradas: EntradasDeSugerencia): SugerenciaCalculada | null {
  const { costoNominal, margenDelGrupo, margenDelProveedor, multiplo } = entradas
  if (costoNominal === null || !(costoNominal > 0)) return null

  const margen = margenDelGrupo ?? margenDelProveedor
  if (margen === null) return null
  const origenDelMargen: OrigenDelMargen = margenDelGrupo !== null ? 'grupo' : 'proveedor'

  const exacto = productoRedondeado([costoNominal, 100 + margen, 0.01])
  if (!Number.isFinite(exacto)) return null

  return { exacto, sugerido: subirAlMultiplo(exacto, multiplo), margen, origenDelMargen, multiplo }
}

/** Sube `exacto` al múltiplo siguiente; uno que ya es múltiplo queda igual y con un múltiplo no positivo no se redondea.
 * Se calcula en centavos enteros para que 2800,00 / 100 no dé 28,000000001 y suba de más. */
function subirAlMultiplo(exacto: number, multiplo: number): number {
  if (!(multiplo > 0)) return exacto

  const pasoEnCentavos = Math.round(multiplo * CENTAVOS)
  if (pasoEnCentavos <= 0) return exacto

  const exactoEnCentavos = Math.round(exacto * CENTAVOS)
  const multiplos = Math.ceil(exactoEnCentavos / pasoEnCentavos)
  return multiplos === 0 ? exacto : redondearImporte((multiplos * pasoEnCentavos) / CENTAVOS)
}
