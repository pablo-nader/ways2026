/**
 * Ventas en espera del POS: carritos que el cajero aparta para atender a otro cliente y retoma después. Lógica pura, sin
 * React ni almacenamiento (ese vive en `almacenDeVentasEnEspera.ts`). Lo que se guarda es lo que el cajero armó (líneas con
 * su cantidad y ajuste, cliente, envío): los precios y los combos se vuelven a resolver al retomar.
 */
import type { LineaCarrito } from '../api/carrito'
import { nombreCompletoDeCliente } from '../api/cuentaCorriente'
import type { ClienteListado } from '../api/tipos'
import { formatearImporte } from '../formato/importes'
import { pluralizar } from '../formato/pluralizar'
import { formatearHaceCuanto } from './estadoDeSincronizacion'

export const TOPE_DE_VENTAS_EN_ESPERA = 2

const CLIENTE_SIN_ELEGIR = 'Consumidor Final'

export type VentaEnEspera = {
  id: string
  /** Instante ISO en que se puso en espera. */
  puestaEn: string
  lineas: LineaCarrito[]
  cliente: ClienteListado | null
  /** Lo que el cajero eligió en "Con envío"; `null` = sin tocar (rige el valor del punto de venta). */
  conEnvio: boolean | null
  /** Total que mostraba la pantalla al ponerla en espera; `null` si los precios no estaban resueltos. Solo informativo. */
  total: number | null
}

export type DatosDeLaVenta = Pick<VentaEnEspera, 'lineas' | 'cliente' | 'conEnvio' | 'total'>

export function armarVentaEnEspera(datos: DatosDeLaVenta, id: string, ahora: Date): VentaEnEspera {
  return { id, puestaEn: ahora.toISOString(), ...datos }
}

export function hayLugarEnLaEspera(ventas: readonly VentaEnEspera[]): boolean {
  return ventas.length < TOPE_DE_VENTAS_EN_ESPERA
}

export type ResultadoDePoner = { ok: true; ventas: VentaEnEspera[] } | { ok: false; motivo: 'vacia' | 'llena' }

/** Agrega la venta al final: la más antigua queda primera. */
export function poner(ventas: readonly VentaEnEspera[], venta: VentaEnEspera): ResultadoDePoner {
  if (venta.lineas.length === 0) return { ok: false, motivo: 'vacia' }
  if (!hayLugarEnLaEspera(ventas)) return { ok: false, motivo: 'llena' }
  return { ok: true, ventas: [...ventas, venta] }
}

export type ResultadoDeRetomar =
  | { ok: true; retomada: VentaEnEspera; ventas: VentaEnEspera[] }
  | { ok: false; motivo: 'inexistente' | 'sin_lugar' }

/**
 * Saca de la espera la venta `id`. Si el carrito en pantalla (`actual`) tiene líneas, pasa a la espera en su lugar (canje);
 * un carrito vacío no ocupa lugar. Rechaza solo si, sacada la retomada, la espera no tiene lugar para el carrito actual:
 * con el tope respetado nunca ocurre, porque la retomada libera el lugar que el carrito ocupa.
 */
export function retomar(ventas: readonly VentaEnEspera[], id: string, actual: VentaEnEspera | null): ResultadoDeRetomar {
  const retomada = ventas.find((v) => v.id === id)
  if (!retomada) return { ok: false, motivo: 'inexistente' }
  const resto = ventas.filter((v) => v.id !== id)
  if (actual === null || actual.lineas.length === 0) return { ok: true, retomada, ventas: resto }
  if (!hayLugarEnLaEspera(resto)) return { ok: false, motivo: 'sin_lugar' }
  return { ok: true, retomada, ventas: [...resto, actual] }
}

export function descartar(ventas: readonly VentaEnEspera[], id: string): VentaEnEspera[] {
  return ventas.filter((v) => v.id !== id)
}

export function nombreDelClienteEnEspera(cliente: ClienteListado | null): string {
  if (cliente === null || cliente.esConsumidorFinal) return CLIENTE_SIN_ELEGIR
  return nombreCompletoDeCliente(cliente).trim() || CLIENTE_SIN_ELEGIR
}

export type ResumenDeVentaEnEspera = {
  cliente: string
  articulos: string
  /** Vacío cuando no se conoce el total. */
  total: string
  hace: string
  /** "{cliente} · N artículos · $ total · hace X". */
  texto: string
}

export function resumirVentaEnEspera(venta: VentaEnEspera, ahora: Date): ResumenDeVentaEnEspera {
  const cliente = nombreDelClienteEnEspera(venta.cliente)
  const articulos = pluralizar(venta.lineas.length, 'artículo')
  const total = venta.total === null ? '' : formatearImporte(venta.total, { simbolo: true })
  const hace = formatearHaceCuanto(venta.puestaEn, ahora)
  return { cliente, articulos, total, hace, texto: [cliente, articulos, total, hace].filter((parte) => parte !== '').join(' · ') }
}

/**
 * Líneas que siguen a la venta: las que `esVendible` (id de artículo) deja pasar. `quitadas` lleva las demás, en el orden
 * de la venta.
 */
export function separarLineasVendibles(
  lineas: readonly LineaCarrito[],
  esVendible: (idArticulo: number) => boolean,
): { vendibles: LineaCarrito[]; quitadas: LineaCarrito[] } {
  const vendibles: LineaCarrito[] = []
  const quitadas: LineaCarrito[] = []
  for (const linea of lineas) {
    if (esVendible(linea.idArticulo)) vendibles.push(linea)
    else quitadas.push(linea)
  }
  return { vendibles, quitadas }
}

/** Aviso corto de lo que no volvió al carrito. */
export function avisoDeLineasQuitadas(quitadas: readonly Pick<LineaCarrito, 'nombre'>[]): string {
  if (quitadas.length === 0) return ''
  const nombres = quitadas.map((l) => l.nombre)
  return nombres.length === 1
    ? `${nombres[0]} ya no está disponible a la venta y se quitó.`
    : `${nombres.join(', ')} ya no están disponibles a la venta y se quitaron.`
}

/** Ventas válidas de un valor leído del almacén (descarta lo que no tiene la forma esperada y lo que excede el tope). */
export function ventasDeUnValorLeido(valor: unknown): VentaEnEspera[] {
  if (!Array.isArray(valor)) return []
  return valor
    .filter(esVentaEnEspera)
    .map((v) => ({
      id: v.id,
      puestaEn: v.puestaEn,
      lineas: [...v.lineas],
      cliente: v.cliente ?? null,
      conEnvio: typeof v.conEnvio === 'boolean' ? v.conEnvio : null,
      total: typeof v.total === 'number' && Number.isFinite(v.total) ? v.total : null,
    }))
    .slice(0, TOPE_DE_VENTAS_EN_ESPERA)
}

function esVentaEnEspera(valor: unknown): valor is VentaEnEspera {
  if (!valor || typeof valor !== 'object') return false
  const v = valor as Partial<VentaEnEspera>
  return (
    typeof v.id === 'string' &&
    v.id !== '' &&
    typeof v.puestaEn === 'string' &&
    !Number.isNaN(new Date(v.puestaEn).getTime()) &&
    Array.isArray(v.lineas) &&
    v.lineas.length > 0 &&
    v.lineas.every((l) => l && typeof l === 'object' && typeof (l as LineaCarrito).idLinea === 'string' && typeof (l as LineaCarrito).idArticulo === 'number')
  )
}
