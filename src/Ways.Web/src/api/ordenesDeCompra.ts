/**
 * Cliente HTTP + mappers puros de órdenes de compra: listado, detalle, alta y edición de una orden pendiente, anulación,
 * compras ligadas y faltantes — espejo del contrato de `Ways.Application.Compras.ContratosDeOrdenDeCompra`/`OrdenesDeCompraEndpoints`.
 * La línea del editor es la misma del editor de compras (`LineaDeCompraFormulario`): el importe es el costo estimado CON IVA (el servidor guarda el neto).
 */
import { api } from './cliente'
import { agregarOrdenAlQuery, type OrdenDeServidor } from './reportes'
import { formatearImporte, productoRedondeado } from '../formato/importes'
import { parsearNumeroDecimal } from '../formato/numeros'
import { calcularTotalesDeCompra, lineaFormularioACalculo, type TotalesDeCompra } from './compras'
import {
  camposInvalidosDeLinea,
  importeConIvaDesdeNeto,
  importeSegunModoDePrecios,
  lineaDeCompraVacia,
  lineaTieneDatos,
  tipoDeLinea,
  valoresParaApi,
  type CampoDeLinea,
  type LineaDeCompraFormulario,
  type ModoDePreciosDeCompra,
} from './lineaDeCompra'
import type {
  AlcanceDeEdicionDeOrden,
  CompraDesvinculadaDeOrden,
  CompraLigadaAOrden,
  CompraVinculableAOrden,
  EstadoOc,
  ItemDeOrden,
  LineaDeOrdenFaltante,
  LineaDeOrdenSolicitada,
  LoteRecurrenteCreado,
  OrdenDeCompraBorrador,
  OrdenDeCompraDetalle,
  OrdenVinculadaACompras,
  PaginaDeOrdenesDeCompra,
  PrecargaDeOrdenFaltante,
  SolicitudDeLoteRecurrente,
  SolicitudDeOrdenDeCompra,
} from './tipos'

// ---- Offset local para desde/hasta — mismo criterio que compras.ts/cuentaCorriente.ts: el
// servidor corre en UTC, `fecha_emision` es `timestamptz` y un `<input type="date">` sin offset
// se interpretaría como UTC (mutation-proof-tests regla 10). Duplicado a propósito: no hay un
// módulo compartido de utilidades de fecha en esta web todavía. -----------------------------------
function desplazamientoUtcLocal(anio: number, mes: number, dia: number): string {
  const minutos = new Date(anio, mes - 1, dia).getTimezoneOffset()
  const signo = minutos > 0 ? '-' : '+'
  const minutosAbsolutos = Math.abs(minutos)
  const horas = String(Math.floor(minutosAbsolutos / 60)).padStart(2, '0')
  const restoMinutos = String(minutosAbsolutos % 60).padStart(2, '0')
  return `${signo}${horas}:${restoMinutos}`
}

function fechaIsoConOffset(fechaIso: string, horaLimite: string): string {
  const [anio, mes, dia] = fechaIso.split('-').map(Number)
  return `${fechaIso}T${horaLimite}${desplazamientoUtcLocal(anio, mes, dia)}`
}

export type FiltrosDeOrdenesDeCompra = {
  idProveedor: number | null
  idPuntoVenta: number | null
  estado: EstadoOc | null
  desde: string
  hasta: string
  pagina: number
  tamanio: number
}

export function filtrosDeOrdenesDeCompraVacios(): FiltrosDeOrdenesDeCompra {
  return { idProveedor: null, idPuntoVenta: null, estado: null, desde: '', hasta: '', pagina: 1, tamanio: 25 }
}

/** Claves de `orden` que acepta `GET /api/ordenes-compra`: una por cada columna de datos de la grilla. */
export const COLUMNAS_ORDENABLES_DE_ORDENES_DE_COMPRA = [
  'numero',
  'proveedor',
  'puntoVenta',
  'estado',
  'fechaEmision',
  'fechaEsperada',
  'totalEstimado',
  'sinRecibir',
] as const

export type ColumnaOrdenableDeOrdenesDeCompra = (typeof COLUMNAS_ORDENABLES_DE_ORDENES_DE_COMPRA)[number]

export type OrdenDeOrdenesDeCompra = OrdenDeServidor<ColumnaOrdenableDeOrdenesDeCompra>

export function esColumnaOrdenableDeOrdenesDeCompra(columna: string): columna is ColumnaOrdenableDeOrdenesDeCompra {
  return (COLUMNAS_ORDENABLES_DE_ORDENES_DE_COMPRA as readonly string[]).includes(columna)
}

/** Arma el query string de `GET /api/ordenes-compra` — `desde`/`hasta` filtran por
 * `fecha_emision` (`ServicioDeOrdenesDeCompra.ListarAsync`), con el mismo offset horario
 * explícito que el resto de la web (mutation-proof-tests regla 10). */
export function construirQueryDeOrdenesDeCompra(
  filtros: FiltrosDeOrdenesDeCompra,
  orden: OrdenDeOrdenesDeCompra = null,
): string {
  const parametros = new URLSearchParams()
  agregarOrdenAlQuery(parametros, orden)
  if (filtros.idProveedor !== null) parametros.set('idProveedor', String(filtros.idProveedor))
  if (filtros.idPuntoVenta !== null) parametros.set('idPuntoVenta', String(filtros.idPuntoVenta))
  if (filtros.estado !== null) parametros.set('estado', filtros.estado)
  if (filtros.desde) parametros.set('desde', fechaIsoConOffset(filtros.desde, '00:00:00'))
  if (filtros.hasta) parametros.set('hasta', fechaIsoConOffset(filtros.hasta, '23:59:59.999'))
  parametros.set('pagina', String(filtros.pagina))
  parametros.set('tamanio', String(filtros.tamanio))
  return `?${parametros.toString()}`
}

export const clienteDeOrdenesDeCompra = {
  listar: (filtros: FiltrosDeOrdenesDeCompra, orden: OrdenDeOrdenesDeCompra = null) =>
    api.get<PaginaDeOrdenesDeCompra>(`/ordenes-compra${construirQueryDeOrdenesDeCompra(filtros, orden)}`),
  obtener: (id: number) => api.get<OrdenDeCompraDetalle>(`/ordenes-compra/${id}`),
  crear: (solicitud: SolicitudDeOrdenDeCompra) => api.post<OrdenDeCompraBorrador>('/ordenes-compra', solicitud),
  crearLote: (solicitud: SolicitudDeLoteRecurrente) => api.post<LoteRecurrenteCreado>('/ordenes-compra/recurrentes', solicitud),
  actualizar: (id: number, solicitud: SolicitudDeOrdenDeCompra) => api.put<OrdenDeCompraBorrador>(`/ordenes-compra/${id}`, solicitud),
  anular: (id: number) => api.post<OrdenDeCompraBorrador>(`/ordenes-compra/${id}/anular`),
  compras: (id: number) => api.get<CompraLigadaAOrden[]>(`/ordenes-compra/${id}/compras`),
  comprasVinculables: (id: number) => api.get<CompraVinculableAOrden[]>(`/ordenes-compra/${id}/compras-vinculables`),
  vincularCompras: (id: number, idsCompra: number[]) =>
    api.post<OrdenVinculadaACompras>(`/ordenes-compra/${id}/vincular-compras`, { idsCompra }),
  desvincularCompra: (id: number, idCompra: number) =>
    api.post<CompraDesvinculadaDeOrden>(`/ordenes-compra/${id}/desvincular-compra`, { idCompra }),
  faltantes: (id: number) => api.get<PrecargaDeOrdenFaltante>(`/ordenes-compra/${id}/faltantes`),
}

export const ESTADOS_OC: readonly EstadoOc[] = ['Pendiente', 'Parcial', 'Recibida', 'Anulada']

export function claseDeBadgeDeEstadoOc(estado: EstadoOc): string {
  switch (estado) {
    case 'Pendiente':
      return 'text-bg-primary'
    case 'Parcial':
      return 'text-bg-warning'
    case 'Recibida':
      return 'text-bg-success'
    case 'Anulada':
      return 'text-bg-danger'
  }
}

/** `location.state` con el que "Volver a pedir faltantes" abre `/ordenes-compra/nueva`: la forma de la precarga de
 * Reposición (`idProveedor`, `idPuntoVenta`, `items`) más el origen y las líneas con descuento, IVA y concepto. */
export type EstadoDePrecargaDeFaltantes = {
  idProveedor: number
  idPuntoVenta: number
  idOrdenOrigen: number
  numeroOrdenOrigen: number | null
  items: PrecargaDeOrdenFaltante['items']
}

export function estadoDePrecargaDeFaltantes(precarga: PrecargaDeOrdenFaltante): EstadoDePrecargaDeFaltantes {
  return {
    idProveedor: precarga.idProveedor,
    idPuntoVenta: precarga.idPuntoVenta,
    idOrdenOrigen: precarga.idOrdenOrigen,
    numeroOrdenOrigen: precarga.numeroOrdenOrigen,
    items: precarga.items,
  }
}

/** `Pendiente`/`Desvio`/`CostoEstimado`/`CostoReal` renderizan `—`, NUNCA `0` — la celda que un
 * operador leería como "nada pendiente"/"sin desvío" cuando el dato en realidad no existe (spec
 * ordenes-de-compra: "no comparable, never zero"; design decisión 13: `Pendiente` sí puede ser
 * un `0` genuino — ESE caso pasa por acá con normalidad, el guard es solo contra `null`). */
export function formatearCantidadNullable(valor: number | null): string {
  return valor === null ? '—' : valor.toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
}

/** `Desvio`/`DesvioTotal` ya vienen como PORCENTAJE redondeado (`design.md` decisión 14) — renderiza
 * con signo explícito (`+12%`/`-5%`) y `—` cuando no es comparable, nunca `0%`. */
export function formatearDesvio(valorPorcentaje: number | null): string {
  if (valorPorcentaje === null) return '—'
  const signo = valorPorcentaje > 0 ? '+' : ''
  return `${signo}${valorPorcentaje.toLocaleString('es-AR', { maximumFractionDigits: 2 })}%`
}

/** Porcentaje sin signo con coma decimal (es-AR): `10,5%`. */
export function formatearPorcentaje(valor: number): string {
  return `${valor.toLocaleString('es-AR', { maximumFractionDigits: 2 })}%`
}

export function formatearMonedaNullable(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

// ---- Formulario del editor: una línea por fila de la grilla de compras -----------------------------------------

/** El costo estimado de una orden se carga y se muestra final (con IVA, antes del descuento): el modo de un comprobante que discrimina IVA
 * con precios finales. El servidor guarda siempre el costo NETO por unidad; la conversión se hace acá, al abrir y al guardar. */
export const MODO_DE_PRECIOS_DE_ORDEN: ModoDePreciosDeCompra = { discriminaIva: true, preciosIncluyenIva: true }

const MODO_DE_COSTO_GUARDADO: ModoDePreciosDeCompra = { discriminaIva: true, preciosIncluyenIva: false }

function porcentajeDeLinea(l: Pick<LineaDeCompraFormulario, 'idAlicuotaIva'>, porcentajePorAlicuota: Record<number, number>): number {
  return l.idAlicuotaIva === '' ? 0 : (porcentajePorAlicuota[l.idAlicuotaIva] ?? 0)
}

/** Catálogo de alícuotas más la tasa que el servidor devolvió con cada línea guardada: una alícuota dada de baja ya no está en el
 * catálogo, pero la línea que la usa tiene que seguir convirtiendo su costo con su tasa real. El catálogo prevalece. */
export function porcentajesConAlicuotasDeItems(catalogo: Record<number, number>, items: readonly ItemDeOrden[]): Record<number, number> {
  const indice: Record<number, number> = {}
  for (const item of items) if (item.idAlicuotaIva > 0) indice[item.idAlicuotaIva] = item.porcentajeIva
  return { ...indice, ...catalogo }
}

/** Costo neto por unidad (lo que guarda el servidor) → importe final de la fila: por unidad, o por bulto si la fila cuenta por bulto. */
function importeFinalDeFila(costoNeto: number, porBulto: number | null, porcentajeIva: number): number {
  const porUnidad = importeConIvaDesdeNeto(costoNeto, porcentajeIva)
  return porBulto === null ? porUnidad : productoRedondeado([porUnidad, porBulto], 4)
}

/** Qué le falta o tiene mal una fila de la orden. Como en una compra salvo tres cosas: el costo puede quedar vacío (no cotizado),
 * una orden no pide cantidades negativas y no hay lote. Una fila sin datos no devuelve nada. */
export function camposInvalidosDeLineaDeOrden(l: LineaDeCompraFormulario): CampoDeLinea[] {
  const invalidos = camposInvalidosDeLinea(l).filter((campo) => campo !== 'vencimiento' && !(campo === 'importe' && l.importe === null))
  const cantidad = parsearNumeroDecimal(l.cantidad, { permitirNegativo: true })
  if (lineaTieneDatos(l) && cantidad !== null && cantidad < 0 && !invalidos.includes('cantidad')) invalidos.push('cantidad')
  return invalidos
}

export function lineaDeOrdenCompleta(l: LineaDeCompraFormulario): boolean {
  return lineaTieneDatos(l) && camposInvalidosDeLineaDeOrden(l).length === 0
}

/** Filas con datos a las que todavía les falta algo: no se guardan, así que bloquean el guardado. */
export function lineasDeOrdenIncompletas(lineas: LineaDeCompraFormulario[]): LineaDeCompraFormulario[] {
  return lineas.filter((l) => lineaTieneDatos(l) && !lineaDeOrdenCompleta(l))
}

/** Costo neto por unidad que viaja: el final tipeado sin su IVA, a los 4 decimales de la columna. Una fila que conserva el costo que
 * vino del servidor (su final es el que se derivó de él al abrirla) lo devuelve tal cual: reconvertir podría moverlo una diezmilésima y
 * el servidor lo tomaría por un costo tocado a mano. */
function costoNetoDeLinea(l: LineaDeCompraFormulario, finalPorUnidad: number, porcentajePorAlicuota: Record<number, number>): number {
  const porcentaje = porcentajeDeLinea(l, porcentajePorAlicuota)
  const cargado = l.costoEstimadoCargado
  if (cargado != null && importeConIvaDesdeNeto(cargado, porcentaje) === finalPorUnidad) return cargado
  return importeSegunModoDePrecios(finalPorUnidad, porcentaje, MODO_DE_COSTO_GUARDADO)
}

/** Fila de formulario → línea de la solicitud: `cantidadPedida` son las unidades sueltas (0 con UM Bulto), el costo es por unidad
 * y sin IVA (la fila lo muestra con IVA), y un concepto viaja sin artículo ni bultos. Una fila sin costo viaja sin cotizar. Con `reenviaCostoCargado` (edición de
 * una orden de un lote) la línea que vino del servidor devuelve su costo cargado; una creada en la edición no manda nada. */
export function aLineaDeOrdenSolicitada(
  l: LineaDeCompraFormulario,
  reenviaCostoCargado: boolean,
  porcentajePorAlicuota: Record<number, number>,
): LineaDeOrdenSolicitada {
  const v = valoresParaApi(l)
  const esConcepto = tipoDeLinea(l) === 'concepto'
  const cargado = reenviaCostoCargado ? l.costoEstimadoCargado : undefined
  return {
    ...(cargado === undefined || cargado === null ? {} : { costoEstimadoCargado: cargado }),
    idArticulo: esConcepto ? null : Number(l.idArticulo),
    descripcion: l.descripcion.trim(),
    cantidadPedida: v.unidades,
    costoUnitarioEstimado: l.importe === null ? null : costoNetoDeLinea(l, v.costoUnitario, porcentajePorAlicuota),
    bultos: esConcepto ? null : v.bultos,
    unidadesPorBulto: esConcepto ? null : v.unidadesPorBulto,
    descuentoPorcentaje: l.descuentoPorcentaje,
    idAlicuotaIva: Number(l.idAlicuotaIva),
  }
}

/** Una línea ya persistida → fila de la grilla. Solo bultos se reabre como UM Bulto con el precio por bulto; una que mezcla bultos y
 * unidades sueltas (posible desde el editor anterior) se muestra por su cantidad total en UM Unidad. */
export function itemDeOrdenAFormulario(clave: number, item: ItemDeOrden): LineaDeCompraFormulario {
  const porBulto = item.unidadesPorBulto !== null && item.unidadesPorBulto > 0 ? item.unidadesPorBulto : null
  const soloBultos = porBulto !== null && item.bultos !== null && item.bultos > 0 && item.unidades === 0
  const costo = item.costoUnitarioEstimado

  return {
    ...lineaDeCompraVacia(clave),
    idArticulo: item.idArticulo ?? '',
    descripcion: item.descripcion,
    unidadDeMedida: soloBultos ? 'Bulto' : 'Unidad',
    cantidad: String(soloBultos ? item.bultos : item.cantidadPedida),
    importe: costo === null ? null : importeFinalDeFila(costo, soloBultos ? porBulto : null, item.porcentajeIva),
    descuentoPorcentaje: item.descuentoPorcentaje !== null && item.descuentoPorcentaje > 0 ? item.descuentoPorcentaje : null,
    idAlicuotaIva: item.idAlicuotaIva > 0 ? item.idAlicuotaIva : '',
    unidadesPorBulto: porBulto,
    costoEstimadoCargado: costo,
    costoEstimadoManual: item.costoEstimadoManual === true,
  }
}

/** Lo que precargan Reposición y "Volver a pedir faltantes": la cantidad ya está en unidades y el costo, sin IVA. */
export type LineaDePrecargaDeOrden = Pick<LineaDeOrdenFaltante, 'idArticulo' | 'descripcion' | 'cantidadPedida' | 'costoUnitarioEstimado'> &
  { descuentoPorcentaje?: number | null; idAlicuotaIva?: number | null }

/** Una línea precargada → fila de la grilla, con el costo todavía neto: la alícuota se resuelve contra el catálogo, que puede no haber
 * llegado (`lineaDePrecargaAFinal`). Sin alícuota (Reposición) la completa el artículo al leerlo. */
export function lineaDeOrdenDesdePrecarga(clave: number, l: LineaDePrecargaDeOrden): LineaDeCompraFormulario {
  return {
    ...lineaDeCompraVacia(clave),
    idArticulo: l.idArticulo ?? '',
    descripcion: l.descripcion,
    cantidad: String(l.cantidadPedida),
    importe: l.costoUnitarioEstimado,
    descuentoPorcentaje: l.descuentoPorcentaje != null && l.descuentoPorcentaje > 0 ? l.descuentoPorcentaje : null,
    idAlicuotaIva: l.idAlicuotaIva != null && l.idAlicuotaIva > 0 ? l.idAlicuotaIva : '',
  }
}

/** La fila precargada con su costo neto → la misma con el costo final. Sin costo, sin alícuota o con una que el catálogo no conoce no cambia. */
export function lineaDePrecargaAFinal(l: LineaDeCompraFormulario, porcentajePorAlicuota: Record<number, number>): LineaDeCompraFormulario {
  const porcentaje = l.idAlicuotaIva === '' ? undefined : porcentajePorAlicuota[l.idAlicuotaIva]
  if (l.importe === null || porcentaje === undefined) return l
  return { ...l, importe: importeConIvaDesdeNeto(l.importe, porcentaje) }
}

/** Totales en pantalla de las filas completas y cotizadas (una sin costo no suma: no se sabe lo que cuesta). */
export function totalesDeOrdenEnPantalla(lineas: LineaDeCompraFormulario[], porcentajePorAlicuota: Record<number, number>): TotalesDeCompra {
  const cotizadas = lineas.filter((l) => lineaDeOrdenCompleta(l) && l.importe !== null)
  return calcularTotalesDeCompra(
    cotizadas.map((l) => lineaFormularioACalculo(l, porcentajePorAlicuota)),
    MODO_DE_PRECIOS_DE_ORDEN.discriminaIva,
    {},
    MODO_DE_PRECIOS_DE_ORDEN.preciosIncluyenIva,
  )
}

export type EncabezadoDeOrdenFormulario = {
  idProveedor: number | ''
  idPuntoVenta: number | ''
  fechaEsperada: string
  observaciones: string
}

export function encabezadoDeOrdenVacio(): EncabezadoDeOrdenFormulario {
  return { idProveedor: '', idPuntoVenta: '', fechaEsperada: '', observaciones: '' }
}

/** `fechaEsperada` es `date` (`DateOnly`): viaja tal cual la entrega el campo de fecha, sin offset horario. Solo viajan las filas completas.
 * `alcance` solo se pasa al editar una orden de un lote: con él viaja también el costo cargado de cada línea; sin él, ninguno de los dos.
 * `fechaPedido` es el día de pedido del calendario del que sale una orden nueva: vacía u omitida no viaja, y al editar no se pasa. */
export function aSolicitudDeOrdenDeCompra(
  encabezado: EncabezadoDeOrdenFormulario,
  lineas: LineaDeCompraFormulario[],
  porcentajePorAlicuota: Record<number, number>,
  alcance?: AlcanceDeEdicionDeOrden,
  fechaPedido?: string,
): SolicitudDeOrdenDeCompra {
  return {
    idProveedor: encabezado.idProveedor === '' ? 0 : encabezado.idProveedor,
    idPuntoVenta: encabezado.idPuntoVenta === '' ? 0 : encabezado.idPuntoVenta,
    fechaEsperada: encabezado.fechaEsperada === '' ? null : encabezado.fechaEsperada,
    observaciones: encabezado.observaciones.trim() === '' ? null : encabezado.observaciones.trim(),
    items: lineas.filter(lineaDeOrdenCompleta).map((l) => aLineaDeOrdenSolicitada(l, alcance !== undefined, porcentajePorAlicuota)),
    ...(alcance === undefined ? {} : { alcance }),
    ...(fechaPedido === undefined || fechaPedido === '' ? {} : { fechaPedido }),
  }
}

/** `true` si la fecha esperada ya pasó: una orden nueva no se pide para un día anterior a hoy. */
export function fechaEsperadaVencida(fechaEsperada: string, hoy: string): boolean {
  return fechaEsperada !== '' && fechaEsperada < hoy
}
