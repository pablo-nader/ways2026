/**
 * El borrador de la receta de un artículo compuesto y sus cálculos (espejo de `ReglaDeComposicion` para mostrarlos antes de
 * guardar; el servidor es la autoridad). Funciones puras, sin React ni fetch (web-descriptor-tests).
 */
import { DECIMALES_DE_PESO, esTextoDeCantidadValido } from '../../../api/cantidadPorUnidad'
import type { CandidatoAComponente, ComposicionDeArticulo, GuardadoDeComposicion } from '../../../api/composicion'
import type { UnidadVenta } from '../../../api/tipos'
import type { ColumnasOrdenables } from '../../../componentes/grilla/ordenamiento'
import { parsearImporte, productoRedondeado, redondearImporte } from '../../../formato/importes'
import { formatearNumeroDecimal, parsearNumeroDecimal } from '../../../formato/numeros'

export type FilaDeComponente = {
  clave: string
  tipo: 'componente'
  idArticulo: number
  codigoInterno: string
  nombre: string
  unidadVenta: UnidadVenta
  cantidad: string
  costoUnitario: number | null
  stock: number | null
}

export type FilaDeConcepto = { clave: string; tipo: 'concepto'; nombre: string; cantidad: string; costoUnitario: string }

export type FilaDeReceta = FilaDeComponente | FilaDeConcepto

/** Con `compuesto` apagado las filas se conservan para volver a prenderlo, pero no se guardan. */
export type BorradorDeComposicion = { compuesto: boolean; filas: FilaDeReceta[] }

export const LARGO_MAXIMO_DE_CONCEPTO = 150

/** Decimales con los que se acumulan los renglones antes de redondear el total, como hace el servidor. */
const DECIMALES_INTERMEDIOS = 8

export function borradorVacio(): BorradorDeComposicion {
  return { compuesto: false, filas: [] }
}

export function formatearCantidad(cantidad: number, unidadVenta: UnidadVenta): string {
  const decimales = unidadVenta === 'Peso' ? DECIMALES_DE_PESO : 0
  return cantidad.toLocaleString('es-AR', { minimumFractionDigits: decimales, maximumFractionDigits: DECIMALES_DE_PESO })
}

export function unidadCorta(unidadVenta: UnidadVenta): string {
  return unidadVenta === 'Peso' ? 'kg' : 'un'
}

function cantidadInicial(cantidad: number, unidadVenta: UnidadVenta): string {
  return unidadVenta === 'Peso' ? cantidad.toFixed(DECIMALES_DE_PESO).replace('.', ',') : formatearNumeroDecimal(cantidad)
}

export function claveDeComponente(idArticulo: number): string {
  return `componente-${idArticulo}`
}

export function filaDeCandidato(candidato: CandidatoAComponente): FilaDeComponente {
  return {
    clave: claveDeComponente(candidato.idArticulo),
    tipo: 'componente',
    idArticulo: candidato.idArticulo,
    codigoInterno: candidato.codigoInterno,
    nombre: candidato.nombre,
    unidadVenta: candidato.unidadVenta,
    cantidad: cantidadInicial(1, candidato.unidadVenta),
    costoUnitario: candidato.costoUnitario,
    stock: candidato.stock,
  }
}

export function filaDeConceptoNuevo(clave: string): FilaDeConcepto {
  return { clave, tipo: 'concepto', nombre: '', cantidad: '1', costoUnitario: '' }
}

export function borradorDesde(composicion: ComposicionDeArticulo): BorradorDeComposicion {
  return {
    compuesto: composicion.esCompuesto,
    filas: [
      ...composicion.componentes.map(
        (c): FilaDeReceta => ({
          clave: claveDeComponente(c.idArticulo),
          tipo: 'componente',
          idArticulo: c.idArticulo,
          codigoInterno: c.codigoInterno,
          nombre: c.nombre,
          unidadVenta: c.unidadVenta,
          cantidad: cantidadInicial(c.cantidad, c.unidadVenta),
          costoUnitario: c.costoUnitario,
          stock: c.stock,
        }),
      ),
      ...composicion.conceptos.map(
        (c, indice): FilaDeReceta => ({
          clave: `concepto-guardado-${indice}`,
          tipo: 'concepto',
          nombre: c.nombre,
          cantidad: formatearNumeroDecimal(c.cantidad),
          costoUnitario: c.costoUnitario === null ? '' : formatearNumeroDecimal(c.costoUnitario),
        }),
      ),
    ],
  }
}

/** La cantidad tipeada si es admitida para la fila; `null` si no. Un concepto admite hasta 3 decimales. */
export function cantidadDeFila(fila: FilaDeReceta): number | null {
  const unidad = fila.tipo === 'componente' ? fila.unidadVenta : 'Peso'
  return esTextoDeCantidadValido(unidad, fila.cantidad) ? parsearNumeroDecimal(fila.cantidad) : null
}

export function costoUnitarioDeFila(fila: FilaDeReceta): number | null {
  if (fila.tipo === 'componente') return fila.costoUnitario
  const costo = parsearImporte(fila.costoUnitario)
  return costo !== null && costo >= 0 && redondearImporte(costo) === costo ? costo : null
}

export function costoDeFila(fila: FilaDeReceta): number | null {
  const cantidad = cantidadDeFila(fila)
  const unitario = costoUnitarioDeFila(fila)
  return cantidad === null || unitario === null ? null : productoRedondeado([cantidad, unitario])
}

/** Suma de cantidad por costo unitario, a 2 decimales; `null` sin renglones o si a alguno le falta un dato (nunca una suma parcial). */
export function costoTotal(filas: readonly FilaDeReceta[]): number | null {
  if (filas.length === 0) return null
  let suma = 0
  for (const fila of filas) {
    const cantidad = cantidadDeFila(fila)
    const unitario = costoUnitarioDeFila(fila)
    if (cantidad === null || unitario === null) return null
    suma += productoRedondeado([cantidad, unitario], DECIMALES_INTERMEDIOS)
  }
  return redondearImporte(suma)
}

/** Cuántas unidades del compuesto alcanza a armar el stock de un componente; los conceptos no tienen stock. */
export function alcanzaDeFila(fila: FilaDeReceta): number | null {
  const cantidad = cantidadDeFila(fila)
  if (fila.tipo === 'concepto' || fila.stock === null || cantidad === null) return null
  // La tolerancia absorbe el ruido binario de divisiones exactas como 0,3 / 0,1.
  return Math.max(0, Math.floor(fila.stock / cantidad + 1e-9))
}

export function alcanzaTotal(filas: readonly FilaDeReceta[]): number | null {
  const valores = filas.map(alcanzaDeFila).filter((v): v is number => v !== null)
  return valores.length === 0 ? null : Math.min(...valores)
}

export function solicitudDeComposicion(borrador: BorradorDeComposicion): GuardadoDeComposicion {
  const solicitud: GuardadoDeComposicion = { componentes: [], conceptos: [] }
  if (!borrador.compuesto) return solicitud

  for (const fila of borrador.filas) {
    const cantidad = parsearNumeroDecimal(fila.cantidad) ?? 0
    if (fila.tipo === 'componente') solicitud.componentes.push({ idArticulo: fila.idArticulo, cantidad })
    else solicitud.conceptos.push({ nombre: fila.nombre.trim(), cantidad, costoUnitario: parsearImporte(fila.costoUnitario) ?? 0 })
  }
  return solicitud
}

export function nombreDeConceptoValido(nombre: string): boolean {
  const limpio = nombre.trim()
  return limpio !== '' && limpio.length <= LARGO_MAXIMO_DE_CONCEPTO
}

/** Lo que del artículo decide si puede ser compuesto, tal como está en el formulario. */
export type ArticuloDeLaReceta = { unidadVenta: UnidadVenta; controlaLote: boolean; enFamilia: boolean }

/** Por qué el artículo no admite ser compuesto; `null` si lo admite. */
export function motivoDeComposicionNoAdmitida({ unidadVenta, controlaLote, enFamilia }: ArticuloDeLaReceta): string | null {
  if (enFamilia) return 'Un artículo de una familia no puede ser compuesto.'
  if (unidadVenta === 'Importe') return 'Un artículo compuesto no puede venderse por importe.'
  if (controlaLote) return 'Un artículo compuesto no controla lotes.'
  return null
}

/** Lo que impide guardar un compuesto porque el servidor lo rechazaría; `null` si nada lo impide o no es compuesto. */
export function motivoDeRecetaNoGuardable(borrador: BorradorDeComposicion, articulo: ArticuloDeLaReceta): string | null {
  if (!borrador.compuesto) return null

  const noAdmitida = motivoDeComposicionNoAdmitida(articulo)
  if (noAdmitida !== null) return noAdmitida

  const { filas } = borrador
  if (!filas.some((f) => f.tipo === 'componente')) return 'Falta un artículo componente.'
  if (articulo.unidadVenta === 'Peso' && filas.some((f) => f.tipo === 'componente' && f.unidadVenta !== 'Peso')) {
    return 'Un artículo compuesto que se vende por peso solo admite componentes por peso.'
  }
  if (filas.some((f) => cantidadDeFila(f) === null)) return 'Hay una cantidad vacía o inválida.'
  if (filas.some((f) => f.tipo === 'concepto' && !nombreDeConceptoValido(f.nombre))) return 'Hay un concepto sin nombre.'
  if (filas.some((f) => f.tipo === 'concepto' && costoUnitarioDeFila(f) === null)) {
    return 'Hay un concepto con el costo vacío o inválido.'
  }
  return null
}

export const COLUMNAS_DE_LA_RECETA: ColumnasOrdenables<FilaDeReceta> = {
  componente: { valor: (f) => f.nombre },
  cantidad: { valor: cantidadDeFila },
  costoUnitario: { valor: costoUnitarioDeFila },
  costo: { valor: costoDeFila },
  stock: { valor: (f) => (f.tipo === 'componente' ? f.stock : null) },
  alcanza: { valor: alcanzaDeFila },
}
