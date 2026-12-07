/**
 * Cliente HTTP + reglas puras de compras (stage-8-compras-transferencias-inventario, Slice 5):
 * CRUD de borrador, confirmar/anular/aplicar precio sugerido, y un mirror **no autoritativo** de
 * `CalculadorDeCompra` (Ways.Domain.Compras) para feedback instantáneo en pantalla — el servidor
 * vuelve a derivar todo (`dto-contract-honesty`): ningún endpoint acepta `cantidad`, un total de
 * línea ni un total de header, solo los inputs (`unidades`/`bultos`/`unidadesPorBulto`/
 * `costoUnitario`/`descuento`/`idAlicuotaIva`).
 */
import { api } from './cliente'
import { agregarOrdenAlQuery, type OrdenDeServidor } from './reportes'
import { aLineasDeSolicitud, errorDeLineasDePago, type LineaDePagoEditable } from './lineasDePago'
import {
  brutoDeLinea,
  cantidadDeLinea,
  impuestoInternoDeLinea,
  lineaCompletaParaEnvio,
  aLineaSolicitada,
  valoresParaApi,
  type LineaDeCompraFormulario,
  type ModoDePreciosDeCompra,
} from './lineaDeCompra'
import { formatearImporte, redondearImporte } from '../formato/importes'
import type {
  CompraDetalle,
  CompraListada,
  CompraDuplicada,
  EstadoCompra,
  OrigenCompra,
  EstadoPago,
  PaginaDeCompras,
  PagoAplicable,
  PagosAplicables,
  PagosAplicadosALaCompra,
  ResultadoDeRedondeoDeCompra,
  PercepcionSolicitada,
  ResultadoAnulacion,
  ResultadoAplicarPrecio,
  ResultadoDePagoDeCompra,
  SaldoDeProveedor,
  AplicacionDePagoSolicitada,
  AplicacionDeNotaDeCreditoSolicitada,
  EstadoDeNotaDeCreditoDeCompra,
  NotasDeCreditoAplicadas,
  NotasDeCreditoDisponibles,
  SolicitudDeAplicarNotaDeCredito,
  SolicitudDeAplicarPrecios,
  SolicitudDeCompra,
  SolicitudDePagoDeCompra,
  TipoComprobanteListado,
  TipoDePercepcion,
} from './tipos'

function redondear(valor: number, decimales: number): number {
  const factor = 10 ** decimales
  return Math.round((valor + Number.EPSILON) * factor) / factor
}

// ---- Offset local para el filtro desde/hasta (mismo criterio que cuentaCorriente.ts: el
// servidor corre en UTC, `fecha_recepcion` es `timestamptz` y un `<input type="date">` sin
// offset se interpretaría como UTC, perdiendo actividad nocturna en ART). Duplicado a propósito
// (sibling helper, mismo criterio que los statements crudos de `ServicioDeCompras`): no hay un
// módulo compartido de utilidades de fecha en esta web todavía. -----------------------------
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

export type FiltrosDeCompras = {
  idProveedor: number | null
  estado: EstadoCompra | null
  origen: OrigenCompra | null
  desde: string
  hasta: string
  /** stage-tesoreria-por-empresa (PR5): filtro opcional por la empresa del punto de venta de la
   * compra — usado por el picker "Vincular a compra" de Pagos para no ofrecer compras de otra
   * empresa que la del pago. */
  idEmpresa: number | null
  /** Contiene, sin distinguir mayúsculas, sobre el número externo; vacío = sin filtro. */
  numero: string
  idTipoComprobante: number | null
  estadoPago: FiltroDeEstadoPagoDeCompras | null
  /** `yyyy-MM-dd` inclusivos sobre la fecha del comprobante (fecha de calendario, sin offset). */
  fechaComprobanteDesde: string
  fechaComprobanteHasta: string
  pagina: number
  tamanio: number
}

export type FiltroDeEstadoPagoDeCompras = 'pagada' | 'pendiente'

export function filtrosDeComprasVacios(): FiltrosDeCompras {
  return {
    idProveedor: null,
    estado: null,
    origen: null,
    desde: '',
    hasta: '',
    idEmpresa: null,
    numero: '',
    idTipoComprobante: null,
    estadoPago: null,
    fechaComprobanteDesde: '',
    fechaComprobanteHasta: '',
    pagina: 1,
    tamanio: 25,
  }
}

/** Claves de `orden` que acepta `GET /api/compras`: una por cada columna de datos de la grilla (la de acciones no ordena)
 * más `fechaRecepcion`, que el servidor sigue aceptando aunque la grilla ya no la muestre. */
export const COLUMNAS_ORDENABLES_DE_COMPRAS = [
  'numero',
  'proveedor',
  'tipo',
  'estado',
  'estadoPago',
  'fechaComprobante',
  'fechaRecepcion',
  'total',
  'pendiente',
] as const

/** Es el orden de siempre del servidor (la fecha del comprobante, la más nueva primero), pedido de forma explícita. */
export const ORDEN_POR_DEFECTO_DE_COMPRAS = { columna: 'fechaComprobante', direccion: 'descendente' } as const

export type ColumnaOrdenableDeCompras = (typeof COLUMNAS_ORDENABLES_DE_COMPRAS)[number]

export type OrdenDeCompras = OrdenDeServidor<ColumnaOrdenableDeCompras>

export function esColumnaOrdenableDeCompras(columna: string): columna is ColumnaOrdenableDeCompras {
  return (COLUMNAS_ORDENABLES_DE_COMPRAS as readonly string[]).includes(columna)
}

/**
 * Clic en un encabezado: ascendente → descendente → orden por defecto. La grilla siempre tiene un orden visible, así que
 * "volver" no es quedarse sin orden sino volver a Fecha descendente; en la propia columna Fecha, que ya parte de ahí, el
 * clic alterna entre las dos direcciones.
 */
export function siguienteOrdenDeCompras(actual: OrdenDeCompras, columna: ColumnaOrdenableDeCompras): OrdenDeCompras {
  if (actual === null || actual.columna !== columna) return { columna, direccion: 'ascendente' }
  if (actual.direccion === 'ascendente') return { columna, direccion: 'descendente' }
  if (columna === ORDEN_POR_DEFECTO_DE_COMPRAS.columna) return { columna, direccion: 'ascendente' }

  return ORDEN_POR_DEFECTO_DE_COMPRAS
}

/** Arma el query string de `GET /api/compras` — `desde`/`hasta` filtran por `fecha_recepcion`
 * (`ServicioDeCompras.ListarAsync`) y llevan el mismo offset horario explícito que el resto de la web;
 * `fechaComprobanteDesde`/`Hasta` son fechas de calendario y viajan tal cual. */
export function construirQueryDeCompras(filtros: FiltrosDeCompras, orden: OrdenDeCompras = null): string {
  const parametros = new URLSearchParams()
  agregarOrdenAlQuery(parametros, orden)
  if (filtros.idProveedor !== null) parametros.set('idProveedor', String(filtros.idProveedor))
  if (filtros.estado !== null) parametros.set('estado', filtros.estado)
  if (filtros.origen !== null) parametros.set('origen', filtros.origen)
  if (filtros.desde) parametros.set('desde', fechaIsoConOffset(filtros.desde, '00:00:00'))
  if (filtros.hasta) parametros.set('hasta', fechaIsoConOffset(filtros.hasta, '23:59:59.999'))
  if (filtros.idEmpresa !== null) parametros.set('idEmpresa', String(filtros.idEmpresa))
  const numero = filtros.numero.trim()
  if (numero) parametros.set('numero', numero)
  if (filtros.idTipoComprobante !== null) parametros.set('idTipoComprobante', String(filtros.idTipoComprobante))
  if (filtros.estadoPago !== null) parametros.set('estadoPago', filtros.estadoPago)
  if (filtros.fechaComprobanteDesde) parametros.set('fechaComprobanteDesde', filtros.fechaComprobanteDesde)
  if (filtros.fechaComprobanteHasta) parametros.set('fechaComprobanteHasta', filtros.fechaComprobanteHasta)
  parametros.set('pagina', String(filtros.pagina))
  parametros.set('tamanio', String(filtros.tamanio))
  return `?${parametros.toString()}`
}

export type ParametrosDeDuplicados = {
  idProveedor: number
  idTipoComprobante: number
  numeroExterno: string
  /** La compra que se está editando: no cuenta como duplicado de sí misma. */
  excluirId: number | null
}

/** Arma el query string de `GET /api/compras/duplicados`. */
export function construirQueryDeDuplicados(parametros: ParametrosDeDuplicados): string {
  const query = new URLSearchParams()
  query.set('idProveedor', String(parametros.idProveedor))
  query.set('idTipoComprobante', String(parametros.idTipoComprobante))
  query.set('numeroExterno', parametros.numeroExterno)
  if (parametros.excluirId !== null) query.set('excluirId', String(parametros.excluirId))
  return `?${query.toString()}`
}

export const clienteDeCompras = {
  listar: (filtros: FiltrosDeCompras, orden: OrdenDeCompras = null) =>
    api.get<PaginaDeCompras>(`/compras${construirQueryDeCompras(filtros, orden)}`),
  obtener: (id: number) => api.get<CompraDetalle>(`/compras/${id}`),
  /** `GET /api/compras/duplicados` — compras no anuladas del mismo proveedor y tipo con ese número, comparado por su valor. */
  buscarDuplicados: (parametros: ParametrosDeDuplicados) =>
    api.get<CompraDuplicada[]>(`/compras/duplicados${construirQueryDeDuplicados(parametros)}`),
  crear: (solicitud: SolicitudDeCompra) => api.post<CompraDetalle>('/compras', solicitud),
  actualizar: (id: number, solicitud: SolicitudDeCompra) => api.put<CompraDetalle>(`/compras/${id}`, solicitud),
  /** `DELETE /api/compras/{id}` — borra de verdad un borrador (409 `compra_no_descartable` si ya no lo es). */
  descartar: (id: number) => api.delete<void>(`/compras/${id}`),
  confirmar: (id: number) => api.post<CompraDetalle>(`/compras/${id}/confirmar`),
  anular: (id: number) => api.post<ResultadoAnulacion>(`/compras/${id}/anular`),
  aplicarPrecios: (id: number, solicitud: SolicitudDeAplicarPrecios) =>
    api.post<ResultadoAplicarPrecio[]>(`/compras/${id}/precios`, solicitud),
  /** `GET /api/compras/{id}/pagos-aplicables` — pagos con disponible que se pueden aplicar a la compra. */
  obtenerPagosAplicables: (id: number) => api.get<PagosAplicables>(`/compras/${id}/pagos-aplicables`),
  /** `GET /api/compras/{id}/pagos` — `GestionDeCatalogo`: los pagos aplicados vivos de la compra, con su total, pagado y saldo. */
  obtenerPagosAplicados: (id: number) => api.get<PagosAplicadosALaCompra>(`/compras/${id}/pagos`),
  /** `DELETE /api/pagos/{idPago}/aplicaciones/{idAplicacion}` — `GestionDeCatalogo`: quita el pago de la compra. El pago no se
   * borra, su importe queda a cuenta del proveedor (409 `periodo_conciliado` si el pago ya está conciliado). */
  quitarPago: (idPago: number, idAplicacion: number) => api.delete<void>(`/pagos/${idPago}/aplicaciones/${idAplicacion}`),
  /** `POST /api/compras/{id}/ajuste-de-redondeo` — `GestionDeCatalogo`: perdona el saldo de una compra confirmada si no supera
   * la tolerancia de redondeo (409 `redondeo_excede_tolerancia` / `compra_sin_saldo_pendiente`). */
  ajustarRedondeo: (id: number) => api.post<ResultadoDeRedondeoDeCompra>(`/compras/${id}/ajuste-de-redondeo`),
  /** `POST /api/pagos/de-compra/{idCompra}` — `GestionDeCatalogo` del lado del servidor: crea el pago de
   * tesorería con sus líneas por medio (puede superar el saldo) y/o aplica pagos existentes a la compra, en una transacción. */
  pagar: (id: number, solicitud: SolicitudDePagoDeCompra) =>
    api.post<ResultadoDePagoDeCompra>(`/pagos/de-compra/${id}`, solicitud),
  /** `GET /api/proveedores/{id}/saldo` — top-level, no dentro de `/api/proveedores` (design: API
   * Surface). Alimenta el resumen de saldo de `Compras.tsx` (listado filtrado por un proveedor) y el panel de `Proveedores.tsx`. */
  obtenerSaldoDeProveedor: (idProveedor: number) => api.get<SaldoDeProveedor>(`/proveedores/${idProveedor}/saldo`),
  /** `GET /api/compras/{id}/notas-de-credito-aplicables` — `GestionDeCatalogo`: notas de crédito confirmadas del proveedor de la
   * factura con crédito disponible. */
  obtenerNotasDeCreditoAplicables: (id: number) =>
    api.get<NotasDeCreditoDisponibles>(`/compras/${id}/notas-de-credito-aplicables`),
  /** `GET /api/compras/{id}/notas-de-credito-aplicadas` — aplicaciones vivas de notas de crédito a una factura. */
  obtenerNotasDeCreditoAplicadas: (id: number) =>
    api.get<NotasDeCreditoAplicadas>(`/compras/${id}/notas-de-credito-aplicadas`),
  /** `GET /api/compras/{idNota}/aplicaciones-de-nota-de-credito` — total, aplicado, disponible y aplicaciones de una nota
   * (400 `compra_no_es_nota_de_credito` si la compra no lo es). */
  obtenerEstadoDeNotaDeCreditoDeCompra: (idNota: number) =>
    api.get<EstadoDeNotaDeCreditoDeCompra>(`/compras/${idNota}/aplicaciones-de-nota-de-credito`),
  /** `POST /api/compras/{idNota}/aplicaciones-de-nota-de-credito` — aplica crédito a facturas del mismo proveedor; responde el estado de la nota. */
  aplicarNotaDeCredito: (idNota: number, solicitud: SolicitudDeAplicarNotaDeCredito) =>
    api.post<EstadoDeNotaDeCreditoDeCompra>(`/compras/${idNota}/aplicaciones-de-nota-de-credito`, solicitud),
  /** `DELETE /api/compras/{idNota}/aplicaciones-de-nota-de-credito/{idAplicacion}` — libera la aplicación; responde el estado de la nota. */
  desaplicarNotaDeCredito: (idNota: number, idAplicacion: number) =>
    api.delete<EstadoDeNotaDeCreditoDeCompra>(`/compras/${idNota}/aplicaciones-de-nota-de-credito/${idAplicacion}`),
  /** `GET /api/proveedores/{id}/notas-de-credito-disponibles` — crédito de notas confirmadas que el proveedor le debe a la empresa. */
  obtenerNotasDeCreditoDisponiblesDeProveedor: (idProveedor: number) =>
    api.get<NotasDeCreditoDisponibles>(`/proveedores/${idProveedor}/notas-de-credito-disponibles`),
}

/** Aviso del editor: un borrador que cargó el asistente se confirma recién después de revisarlo contra la factura. */
export function esBorradorCargadoPorElAsistente(compra: Pick<CompraDetalle, 'estado' | 'origen'> | null): boolean {
  return compra !== null && compra.estado === 'Borrador' && compra.origen === 'Asistente'
}

export function etiquetaDeEstadoCompra(estado: EstadoCompra): string {
  switch (estado) {
    case 'Borrador':
      return 'Borrador'
    case 'Confirmada':
      return 'Confirmada'
    case 'Anulada':
      return 'Anulada'
  }
}

/** Espejo de `EstadoPago` (`ServicioDeSaldoDeProveedor`) — usado por el panel de saldo de `Proveedores.tsx`. */
export function etiquetaDeEstadoPago(estado: EstadoPago): string {
  switch (estado) {
    case 'Pagada':
      return 'Pagada'
    case 'Parcial':
      return 'Parcial'
    case 'Impaga':
      return 'Impaga'
  }
}

export function claseDeBadgeDeEstadoPago(estado: EstadoPago): string {
  switch (estado) {
    case 'Pagada':
      return 'text-bg-success'
    case 'Parcial':
      return 'text-bg-warning'
    case 'Impaga':
      return 'text-bg-secondary'
  }
}

export * from './lineaDeCompra'

/** Una percepción del formulario. Su base (neto gravado; en IIBB, neto más impuestos internos) no se edita: en toda fila
 * es la vigente, que `resolverPercepciones` calcula en cada render. Mientras `automatica` es `true` también el importe
 * (`base × alícuota / 100`) se deriva. Tipear el importe deja la fila "A mano" y "Recalcular" la devuelve al cálculo.
 * Tipear solo la alícuota no la deja "A mano", pero esa alícuota (`alicuotaPropia`) ya no la pisa la del proveedor.
 * El importe que se envía es siempre el de la factura, nunca uno recalculado por el servidor. */
export type PercepcionFormulario = {
  tipo: TipoDePercepcion
  baseImponible: number | null
  alicuota: number | null
  importe: number | null
  automatica: boolean
  alicuotaPropia?: boolean
}

export type EncabezadoDeCompraFormulario = {
  idProveedor: number | ''
  idTipoComprobante: number | ''
  idPuntoVenta: number | ''
  numeroExterno: string
  fechaComprobante: string
  observaciones: string
  /** stage-16-ordenes-de-compra, Slice 6: la OC que esta compra liga (pre-carga desde
   * `?idOrdenCompra=` en `CompraEditor`, design decisión — "Registrar recepción" de
   * `OrdenDeCompra.tsx`). `null` = compra sin OC, el 100% del tráfico previo a esta etapa. */
  idOrdenCompra: number | null
  /** Elección de quien carga el comprobante: solo cuenta en un tipo que no registra libro IVA
   * (remito, comprobante no fiscal). `null` = el valor del tipo. En una factura el editor la deja
   * en `null`: lo fija el tipo y mandar lo contrario es 400. */
  discriminaIva: boolean | null
  /** IVA impreso por el proveedor, por id de alícuota, cuando difiere del calculado por
   * redondeo. Solo se editan las alícuotas que el comprobante tiene; `null` = sin override. */
  ivaImpreso: Record<number, number | null>
  /** El costo unitario tipeado ya trae el IVA. Se pre-carga del proveedor y solo se envía si el
   * comprobante discrimina IVA. */
  preciosIncluyenIva: boolean
  percepciones: PercepcionFormulario[]
  /** Factura a la que corrige una nota de crédito (opcional). Solo vale con un tipo de signo negativo: el editor
   * la limpia al cambiar de proveedor o de tipo. */
  idComprobanteCompraAsociado?: number | null
}

/** Una nota de crédito de compra es un tipo de signo negativo: se carga con cantidades e importes positivos. */
export function esNotaDeCredito(tipo: Pick<TipoComprobanteListado, 'signo'> | null): boolean {
  return tipo !== null && tipo.signo < 0
}

/** Lo que una nota de crédito puede corregir: una factura (signo positivo que registra libro IVA), no un remito ni otra nota. */
export function esFacturaAsociable(tipo: Pick<TipoComprobanteListado, 'signo' | 'registraLibroIva'> | null): boolean {
  return tipo !== null && tipo.signo > 0 && tipo.registraLibroIva
}

/** Si el comprobante discrimina IVA: lo fija el tipo en una factura y lo elige quien carga un
 * remito o comprobante no fiscal (espejo de `ReglaDeDiscriminacionDeIva`). */
export function discriminaIvaEfectivo(tipo: TipoComprobanteListado | null, eleccion: boolean | null): boolean {
  if (tipo === null) return false
  return tipo.registraLibroIva ? tipo.discriminaIva : (eleccion ?? tipo.discriminaIva)
}

/** Un comprobante persistido → overrides de IVA impreso: solo las alícuotas cuyo IVA guardado difiere
 * del que el servidor calcularía en la modalidad del comprobante (las demás se recalculan al guardar
 * de nuevo, sin override). Con precios finales el neto guardado es `final − iva`, así que el IVA
 * calculado sale de `neto + iva` (el final de la alícuota), no del neto solo. */
export function ivaImpresoDesdeDetalle(compra: CompraDetalle): Record<number, number | null> {
  const overrides: Record<number, number | null> = {}
  for (const a of compra.alicuotas) {
    if (a.neto === null || a.iva === null) continue
    const calculado = compra.preciosIncluyenIva
      ? redondear(((a.neto + a.iva) * a.porcentaje) / (100 + a.porcentaje), 2)
      : redondear((a.neto * a.porcentaje) / 100, 2)
    if (calculado !== a.iva) overrides[a.idAlicuotaIva] = a.iva
  }
  return overrides
}

/** `fechaComprobante` es `date` (`DateOnly`), no `timestamptz` — viaja tal cual el
 * `<input type="date">` la entrega (`YYYY-MM-DD`), sin ningún offset horario (a diferencia de
 * `desde`/`hasta` del listado, que sí filtran contra un `timestamptz`). */
export function aSolicitudDeCompra(
  encabezado: EncabezadoDeCompraFormulario,
  lineas: LineaDeCompraFormulario[],
  discriminaEfectivo = false,
  registraLibroIva = false,
  esNota = false,
): SolicitudDeCompra {
  const completas = lineas.filter(lineaCompletaParaEnvio)
  const modo = { discriminaIva: discriminaEfectivo, preciosIncluyenIva: discriminaEfectivo && encabezado.preciosIncluyenIva }
  const idsPresentes = new Set(completas.map((l) => Number(l.idAlicuotaIva)))
  const ivaImpreso = discriminaEfectivo
    ? Object.entries(encabezado.ivaImpreso)
        .filter(([id, iva]) => iva !== null && idsPresentes.has(Number(id)))
        .map(([id, iva]) => ({ idAlicuotaIva: Number(id), iva: iva as number }))
    : []

  return {
    idProveedor: encabezado.idProveedor === '' ? 0 : encabezado.idProveedor,
    idTipoComprobante: encabezado.idTipoComprobante === '' ? 0 : encabezado.idTipoComprobante,
    idPuntoVenta: encabezado.idPuntoVenta === '' ? 0 : encabezado.idPuntoVenta,
    numeroExterno: encabezado.numeroExterno.trim() === '' ? null : encabezado.numeroExterno.trim(),
    fechaComprobante: encabezado.fechaComprobante === '' ? null : encabezado.fechaComprobante,
    observaciones: encabezado.observaciones.trim() === '' ? null : encabezado.observaciones.trim(),
    items: completas.map((l) => {
      const linea = aLineaSolicitada(l, impuestoInternoDeLinea(l, modo))
      return esNota ? { ...linea, actualizaCosto: false } : linea
    }),
    idOrdenCompra: esNota ? null : encabezado.idOrdenCompra,
    discriminaIva: encabezado.discriminaIva,
    ivaImpreso: ivaImpreso.length === 0 ? null : ivaImpreso,
    preciosIncluyenIva: discriminaEfectivo && encabezado.preciosIncluyenIva,
    percepciones: aPercepcionesSolicitadas(encabezado.percepciones, registraLibroIva, discriminaEfectivo),
    ...(esNota ? { idComprobanteCompraAsociado: encabezado.idComprobanteCompraAsociado ?? null } : {}),
  }
}

/** Percepciones con importe que corresponden al comprobante: solo un tipo que registra libro IVA las
 * admite y la de IVA además exige que discrimine IVA (espejo de `ReglaDePercepciones`). Las filas
 * ocultas por el tipo no se envían, pero tampoco suman al total que muestra el editor. */
export function percepcionesAplicables(
  percepciones: PercepcionFormulario[],
  registraLibroIva: boolean,
  discriminaIva: boolean,
): PercepcionFormulario[] {
  if (!registraLibroIva) return []
  return percepciones.filter((p) => p.tipo !== 'iva' || discriminaIva)
}

function aPercepcionesSolicitadas(
  percepciones: PercepcionFormulario[],
  registraLibroIva: boolean,
  discriminaIva: boolean,
): PercepcionSolicitada[] | null {
  // Una automática en cero (base o alícuota cero) no es una percepción de la factura: no se
  // persiste. Una fila que el operador tocó o agregó viaja aunque sea cero.
  const enviables = percepcionesAplicables(percepciones, registraLibroIva, discriminaIva)
    .filter((p) => p.importe !== null && !(p.automatica && p.importe === 0))
    .map((p) => ({
      tipo: p.tipo,
      baseImponible: p.baseImponible ?? 0,
      alicuota: p.alicuota ?? 0,
      importe: p.importe as number,
    }))
  return enviables.length === 0 ? null : enviables
}

// ---- Mirror no autoritativo de CalculadorDeCompra (design: "Compra Arithmetic") --------------

export type LineaDeCalculo = {
  idAlicuotaIva: number
  unidades: number
  bultos: number
  unidadesPorBulto: number
  costoUnitario: number
  descuento: number
  porcentajeIva: number
  /** Impuestos internos impresos de TODA la línea; fuera de la base del IVA. */
  impuestoInterno: number
}

export type ItemCalculado = { cantidad: number; bruto: number; total: number; costoEfectivo: number | null }

/** Una alícuota del desglose: `ivaCalculado` es lo que sale del neto; `iva` lo que se guarda (el
 * impreso, si se informó). `fueraDeTolerancia` anticipa el 400 del servidor. */
export type AlicuotaDelDesglose = {
  idAlicuotaIva: number
  porcentaje: number
  neto: number
  ivaCalculado: number
  iva: number
  fueraDeTolerancia: boolean
}

export type TotalesDeCompra = {
  items: ItemCalculado[]
  subtotal: number
  descuentoTotal: number
  ivaTotal: number | null
  total: number
  alicuotas: AlicuotaDelDesglose[]
  /** Suma de los importes de percepción, que ya están dentro de `total`. */
  percepcionesTotal: number
  /** Suma de los impuestos internos de las líneas, ya dentro de `total` y fuera de la base del IVA (0 sin discriminar IVA). */
  impuestosInternos: number
}

/** Diferencia máxima, en pesos, entre el IVA calculado y el impreso (espejo de
 * `CalculadorDeCompra.ToleranciaDeIvaImpreso`). */
export const TOLERANCIA_DE_IVA_IMPRESO = 1

/** Fila de formulario → `LineaDeCalculo`, resolviendo `porcentajeIva` desde el catálogo de
 * alícuotas (el formulario solo guarda el id, nunca el porcentaje). */
export function lineaFormularioACalculo(
  l: LineaDeCompraFormulario,
  porcentajePorAlicuota: Record<number, number>,
  modo?: ModoDePreciosDeCompra,
): LineaDeCalculo {
  const v = valoresParaApi(l)
  return {
    idAlicuotaIva: l.idAlicuotaIva === '' ? 0 : l.idAlicuotaIva,
    unidades: v.unidades,
    bultos: v.bultos ?? 0,
    unidadesPorBulto: v.unidadesPorBulto ?? 0,
    costoUnitario: v.costoUnitario,
    descuento: v.descuento,
    porcentajeIva: l.idAlicuotaIva === '' ? 0 : (porcentajePorAlicuota[l.idAlicuotaIva] ?? 0),
    impuestoInterno: modo === undefined ? 0 : impuestoInternoDeLinea(l, modo),
  }
}

/** `true` si el costo unitario tipeado en una línea ya trae el IVA. Solo es neto de IVA cuando el comprobante discrimina
 * IVA y los precios no son finales (`preciosFinales`: discrimina y sus precios incluyen IVA). */
export function costoDeLineaIncluyeIva(discriminaIva: boolean, preciosFinales: boolean): boolean {
  return !(discriminaIva && !preciosFinales)
}

function calcularItem(l: LineaDeCalculo, discriminaIva: boolean, preciosIncluyenIva: boolean): ItemCalculado {
  const cantidad = cantidadDeLinea(l.unidades, l.bultos, l.unidadesPorBulto)
  const bruto = brutoDeLinea(l.unidades, l.bultos, l.unidadesPorBulto, l.costoUnitario)
  const total = redondearImporte(bruto - l.descuento, 2)
  const impuestoInterno = discriminaIva ? l.impuestoInterno : 0
  const costoEfectivo =
    cantidad <= 0
      ? null
      : !costoDeLineaIncluyeIva(discriminaIva, preciosIncluyenIva)
        ? redondear((total * (1 + l.porcentajeIva / 100) + impuestoInterno) / cantidad, 2)
        : redondear((total + impuestoInterno) / cantidad, 2)
  return { cantidad, bruto, total, costoEfectivo }
}

/** Espejo de `CalculadorDeCompra.Calcular` (design: "Compra Arithmetic") — puramente informativo,
 * el servidor recalcula todo desde cero al guardar (`dto-contract-honesty`). `ivaImpreso` es el
 * override por alícuota del IVA que imprimió el proveedor: `null` o ausente = el calculado.
 * Con `preciosIncluyenIva` (solo si discrimina) el costo tipeado ya trae el IVA: el total de cada
 * línea es el precio final, el IVA se extrae del final de cada alícuota y el neto es el resto.
 * `percepciones` (ya filtradas con `percepcionesAplicables`) suman a `total` con el importe de la
 * factura. */
export function calcularTotalesDeCompra(
  lineas: LineaDeCalculo[],
  discriminaIva: boolean,
  ivaImpreso: Record<number, number | null> = {},
  preciosIncluyenIva = false,
  percepciones: { importe: number | null }[] = [],
): TotalesDeCompra {
  const precioFinal = discriminaIva && preciosIncluyenIva
  const items = lineas.map((l) => calcularItem(l, discriminaIva, precioFinal))
  const subtotal = redondear(
    items.reduce((acumulado, i) => acumulado + i.bruto, 0),
    2,
  )
  const descuentoTotal = redondear(
    lineas.reduce((acumulado, l) => acumulado + l.descuento, 0),
    2,
  )

  const percepcionesTotal = redondear(
    percepciones.reduce((acumulado, p) => acumulado + (p.importe ?? 0), 0),
    2,
  )

  if (!discriminaIva) {
    return {
      items,
      subtotal,
      descuentoTotal,
      ivaTotal: null,
      total: redondear(subtotal - descuentoTotal + percepcionesTotal, 2),
      alicuotas: [],
      percepcionesTotal,
      impuestosInternos: 0,
    }
  }

  const alicuotas = desglosarIva(lineas, items, ivaImpreso, precioFinal)
  const ivaTotal = redondear(
    alicuotas.reduce((acumulado, a) => acumulado + a.iva, 0),
    2,
  )
  // Con precios finales el IVA ya está dentro de subtotal − descuento: sumarlo lo contaría dos veces.
  const sinPercepciones = precioFinal ? subtotal - descuentoTotal : subtotal - descuentoTotal + ivaTotal
  // El impuesto interno va aparte de la base del IVA: se suma entero al total, nunca entra en `alicuotas`.
  const impuestosInternos = redondear(
    lineas.reduce((acumulado, l) => acumulado + l.impuestoInterno, 0),
    2,
  )
  return {
    items,
    subtotal,
    descuentoTotal,
    ivaTotal,
    total: redondear(sinPercepciones + impuestosInternos + percepcionesTotal, 2),
    alicuotas,
    percepcionesTotal,
    impuestosInternos,
  }
}

/** Neto por alícuota (suma de totales de línea) e IVA redondeado una sola vez sobre ese neto — la
 * convención de una factura, igual que el servidor —, ordenado por id de alícuota. Con precio final
 * la suma de líneas es el final de la alícuota: el IVA sale de ahí (`final × p / (100 + p)`) y el
 * neto es el resto, así que neto + IVA suma exactamente lo tipeado aun con un IVA impreso. */
function desglosarIva(
  lineas: LineaDeCalculo[],
  items: ItemCalculado[],
  ivaImpreso: Record<number, number | null>,
  precioFinal: boolean,
): AlicuotaDelDesglose[] {
  const porAlicuota = new Map<number, { porcentaje: number; neto: number }>()
  lineas.forEach((l, indice) => {
    const acumulado = porAlicuota.get(l.idAlicuotaIva)
    porAlicuota.set(l.idAlicuotaIva, {
      porcentaje: l.porcentajeIva,
      neto: redondear((acumulado?.neto ?? 0) + items[indice].total, 2),
    })
  })

  return [...porAlicuota.entries()]
    .sort(([a], [b]) => a - b)
    .map(([idAlicuotaIva, { porcentaje, neto: monto }]) => {
      const ivaCalculado = precioFinal
        ? redondear((monto * porcentaje) / (100 + porcentaje), 2)
        : redondear((monto * porcentaje) / 100, 2)
      const impreso = ivaImpreso[idAlicuotaIva] ?? null
      const iva = impreso ?? ivaCalculado
      const neto = precioFinal ? redondear(monto - iva, 2) : monto
      const fueraDeTolerancia =
        impreso !== null &&
        (impreso < 0 || neto < 0 || redondear(Math.abs(impreso - ivaCalculado), 2) > TOLERANCIA_DE_IVA_IMPRESO)
      return { idAlicuotaIva, porcentaje, neto, ivaCalculado, iva, fueraDeTolerancia }
    })
}

// ---- Pago de una compra confirmada -----------------------------------------------------------

/** Hoy como `YYYY-MM-DD` en la zona del navegador, la misma con la que el resto de la web decide la
 * fecha de negocio por defecto (`Pagos.tsx`). */
export function fechaDeHoyParaPago(ahora: Date = new Date()): string {
  const mes = String(ahora.getMonth() + 1).padStart(2, '0')
  const dia = String(ahora.getDate()).padStart(2, '0')
  return `${ahora.getFullYear()}-${mes}-${dia}`
}

/** Una compra se puede pagar solo si está confirmada y todavía le falta pagar algo. */
export function sePuedePagarLaCompra(compra: Pick<CompraDetalle, 'estado' | 'saldoPendiente'>): boolean {
  return compra.estado === 'Confirmada' && compra.saldoPendiente > 0
}

export type PagoDeCompraFormulario = {
  lineas: LineaDePagoEditable[]
  fecha: string
  concepto: string
  /** Pagos existentes tildados con el importe a aplicar de cada uno. */
  aplicaciones?: AplicacionDePagoSolicitada[]
  /** Notas de crédito tildadas con el importe a aplicar de cada una. */
  notasDeCredito?: AplicacionDeNotaDeCreditoSolicitada[]
  /** Cerrar en cero la diferencia con el saldo (dentro de la tolerancia de redondeo). */
  cerrarEnCero?: boolean
}

/** Lo que se le propone aplicar a un crédito recién tildado (pago a cuenta o nota de crédito): el menor entre su disponible y lo que
 * todavía falta del saldo una vez descontado lo ya aplicado de los otros créditos. */
export function importeInicialDeAplicacion(disponible: number, saldoPendiente: number, yaAplicado: number): number {
  return Math.min(disponible, Math.max(0, redondearImporte(saldoPendiente - yaAplicado)))
}

/** Cómo se nombra una nota de crédito en pantalla: su número externo o `#id`. */
export function etiquetaDeNotaDeCredito(nota: { idNotaDeCredito: number; numeroExterno: string | null }): string {
  return nota.numeroExterno ?? `#${nota.idNotaDeCredito}`
}

/** Máximo de facturas que admite una sola aplicación de una nota de crédito (tope del servidor). */
export const MAXIMO_DE_FACTURAS_POR_APLICACION = 20

/** Valida lo tildado para aplicar una nota de crédito con lo mismo que el servidor rechaza antes de escribir y arma la solicitud:
 * feedback instantáneo, nunca autoritativo. Un importe en blanco o en cero no se envía; cada importe no puede superar el saldo de su
 * factura y el total no puede superar el crédito disponible de la nota. */
export function prepararAplicacionDeNotaDeCredito(
  seleccion: Record<number, number | null>,
  facturas: { id: number; saldoPendiente: number }[],
  disponible: number,
): { solicitud: SolicitudDeAplicarNotaDeCredito } | { error: string } {
  const aplicaciones = Object.entries(seleccion)
    .map(([id, importe]) => ({ idComprobanteCompra: Number(id), importe: importe ?? 0 }))
    .filter((a) => a.importe !== 0)
  if (aplicaciones.length === 0) return { error: 'Elegí al menos una factura y el importe a aplicar.' }
  if (aplicaciones.some((a) => a.importe < 0)) return { error: 'El importe a aplicar de cada factura tiene que ser mayor a 0.' }
  if (aplicaciones.length > MAXIMO_DE_FACTURAS_POR_APLICACION) {
    return { error: `Se pueden aplicar hasta ${MAXIMO_DE_FACTURAS_POR_APLICACION} facturas por vez.` }
  }
  for (const a of aplicaciones) {
    const factura = facturas.find((f) => f.id === a.idComprobanteCompra)
    if (factura && a.importe > factura.saldoPendiente) {
      return { error: `La factura #${factura.id} tiene un saldo pendiente de ${formatearImporte(factura.saldoPendiente, { simbolo: true })}.` }
    }
  }
  if (totalDeSeleccion(seleccion) > disponible) {
    return { error: `La nota de crédito tiene disponible ${formatearImporte(disponible, { simbolo: true })}.` }
  }
  return { solicitud: { aplicaciones } }
}

/** Suma redondeada de los importes de una selección `id -> importe` (un importe en blanco cuenta cero). */
export function totalDeSeleccion(seleccion: Record<number, number | null>): number {
  return redondearImporte(Object.values(seleccion).reduce<number>((suma, importe) => suma + (importe ?? 0), 0))
}

/** Primer crédito de la selección cuyo importe supera su disponible, o `null` si todos entran. */
export function primerCreditoExcedido<T extends { disponible: number }>(
  creditos: T[],
  seleccion: Record<number, number | null>,
  idDe: (credito: T) => number,
): T | null {
  return creditos.find((c) => (seleccion[idDe(c)] ?? 0) > c.disponible) ?? null
}

/** Notas de crédito tildadas del pago; un importe en blanco viaja como 0 y la validación del pago lo rechaza. */
export function notasDeCreditoSolicitadas(seleccion: Record<number, number | null>): AplicacionDeNotaDeCreditoSolicitada[] {
  return Object.entries(seleccion).map(([idNotaDeCredito, importe]) => ({ idNotaDeCredito: Number(idNotaDeCredito), importe: importe ?? 0 }))
}
/** Pagos a cuenta que muestra la grilla del pago de una compra: por defecto solo los del proveedor; los sin proveedor
 * aparecen al pedirlos o si ya están tildados, para que nunca quede aplicado un pago que no se ve. */
export function pagosAplicablesVisibles(
  pagos: PagoAplicable[],
  incluirSinProveedor: boolean,
  seleccion: Record<number, unknown>,
): PagoAplicable[] {
  if (incluirSinProveedor) return pagos
  return pagos.filter((p) => p.idProveedor !== null || p.idPago in seleccion)
}

/** Texto del aviso con el que quien abrió el modal confirma el pago: sin pago nuevo solo se aplicaron pagos a cuenta,
 * y si el pago nuevo superó el saldo se dice cuánto quedó a favor. */
export function textoDePagoRegistrado(
  resultado: Pick<ResultadoDePagoDeCompra, 'pago' | 'disponibleDelPago' | 'redondeo'>,
  formatear: (importe: number) => string,
): string {
  const redondeo = textoDeRedondeo(resultado.redondeo ?? null, formatear)
  if (resultado.pago === null) return `Crédito aplicado a la compra.${redondeo}`
  const base = `Pago registrado: ${formatear(resultado.pago.importe)}.`
  const aFavor = resultado.disponibleDelPago ?? 0
  return `${aFavor > 0 ? `${base} Quedaron ${formatear(aFavor)} a favor.` : base}${redondeo}`
}

/** Frase del redondeo que cerró un pago: positivo se perdonó (faltaba pagar), negativo se absorbió (se pagó de más). Vacía
 * si no hubo. */
export function textoDeRedondeo(redondeo: number | null, formatear: (importe: number) => string): string {
  if (redondeo === null || redondeo === 0) return ''
  return redondeo > 0
    ? ` Se perdonaron ${formatear(redondeo)} de redondeo.`
    : ` Se absorbieron ${formatear(-redondeo)} de redondeo.`
}

/** Diferencia con el saldo que dejaría el pago tal como está armado: saldo − pagos a cuenta aplicados − dinero nuevo. Positiva si
 * falta pagar, negativa si se paga de más. */
export function diferenciaDelPago(saldoPendiente: number, totalAplicado: number, totalDeLineasNuevas: number): number {
  return redondearImporte(saldoPendiente - totalAplicado - totalDeLineasNuevas)
}

/** Se puede cerrar en cero cuando hay una diferencia y no supera la tolerancia de redondeo vigente. */
export function sePuedeCerrarEnCero(diferencia: number, tolerancia: number | null): boolean {
  return tolerancia !== null && diferencia !== 0 && Math.abs(diferencia) <= tolerancia
}

/** Una compra confirmada con saldo de hasta la tolerancia se puede ajustar por redondeo desde su pantalla. */
export function sePuedeAjustarElRedondeo(
  compra: Pick<CompraDetalle, 'estado' | 'saldoPendiente'>,
  tolerancia: number | null,
): boolean {
  return compra.estado === 'Confirmada' && compra.saldoPendiente > 0 && tolerancia !== null && compra.saldoPendiente <= tolerancia
}

export const MENSAJE_APLICADO_CUBRE_EL_SALDO = 'Con lo aplicado ya se cubre el saldo: quitá los medios o bajá lo aplicado.'

/** El servidor no admite dinero nuevo cuando lo aplicado de pagos ya realizados llega o pasa el saldo. */
export function aplicadoCubreElSaldo(saldoPendiente: number, totalAplicado: number): boolean {
  return totalAplicado > 0 && redondearImporte(totalAplicado - saldoPendiente) >= 0
}

/** Valida el formulario con lo mismo que el servidor rechaza antes de escribir y, si pasa, arma la
 * `SolicitudDePagoDeCompra`: feedback instantáneo, nunca autoritativo. Las líneas pueden sumar más que el saldo (el
 * excedente queda a favor). Si hay pagos a aplicar, solo se descartan las líneas vacías (sin medio y sin importe): un
 * importe tipeado sin medio es un error, nunca se pierde en silencio. Sin líneas el pedido solo aplica pagos y no lleva
 * concepto (es del pago nuevo). Lo aplicado no puede superar el saldo, salvo hasta la `tolerancia` de redondeo si se cierra en cero. Un concepto en blanco viaja como `null`. */
export function prepararPagoDeCompra(
  formulario: PagoDeCompraFormulario,
  saldoPendiente: number,
  hoy: string,
  tolerancia: number | null = null,
): { solicitud: SolicitudDePagoDeCompra } | { error: string } {
  const aplicaciones = formulario.aplicaciones ?? []
  const notasDeCredito = formulario.notasDeCredito ?? []
  const hayCreditos = aplicaciones.length > 0 || notasDeCredito.length > 0

  if (hayCreditos) {
    const sinMedio = formulario.lineas.findIndex((l) => l.idMedioPago === '' && (l.importe ?? 0) !== 0)
    if (sinMedio >= 0) return { error: `Elegí el medio de la línea ${sinMedio + 1}.` }
  }
  const lineas = hayCreditos ? formulario.lineas.filter((l) => l.idMedioPago !== '') : formulario.lineas
  const hayDineroNuevo = lineas.length > 0

  if (!hayCreditos || hayDineroNuevo) {
    const errorDeLineas = errorDeLineasDePago(lineas)
    if (errorDeLineas !== null) return { error: errorDeLineas }
  }
  if (aplicaciones.some((a) => !(a.importe > 0))) return { error: 'El importe de cada pago a aplicar tiene que ser mayor a 0.' }
  if (notasDeCredito.some((n) => !(n.importe > 0))) return { error: 'El importe de cada nota de crédito a aplicar tiene que ser mayor a 0.' }
  const totalNotas = redondearImporte(notasDeCredito.reduce((suma, n) => suma + n.importe, 0))
  if (totalNotas > saldoPendiente) return { error: 'Lo aplicado de notas de crédito no puede superar el saldo pendiente de la compra.' }
  const totalAplicado = redondearImporte(aplicaciones.reduce((suma, a) => suma + a.importe, 0) + totalNotas)
  if (hayDineroNuevo && aplicadoCubreElSaldo(saldoPendiente, totalAplicado)) return { error: MENSAJE_APLICADO_CUBRE_EL_SALDO }
  const excede = redondearImporte(totalAplicado - saldoPendiente)
  if (excede > 0) {
    if (tolerancia === null) {
      return {
        error:
          notasDeCredito.length > 0
            ? 'Lo aplicado de pagos a cuenta y notas de crédito no puede superar el saldo pendiente de la compra.'
            : 'Lo aplicado de pagos a cuenta no puede superar el saldo pendiente de la compra.',
      }
    }
    if (excede > tolerancia) {
      return {
        error: `Lo aplicado de pagos ya realizados supera el saldo pendiente en más de ${formatearImporte(tolerancia, { simbolo: true })} de tolerancia.`,
      }
    }
    if (!formulario.cerrarEnCero) {
      return { error: 'Lo aplicado supera el saldo pendiente: tildá "Cerrar en cero" o bajá el importe a aplicar.' }
    }
  }
  if (!formulario.fecha) return { error: 'Elegí la fecha del pago.' }
  if (formulario.fecha > hoy) return { error: 'La fecha del pago no puede ser futura.' }

  const concepto = formulario.concepto.trim()
  return {
    solicitud: {
      fecha: formulario.fecha,
      lineas: hayDineroNuevo ? aLineasDeSolicitud(lineas) : [],
      concepto: !hayDineroNuevo || concepto === '' ? null : concepto,
      ...(aplicaciones.length > 0 ? { aplicaciones } : {}),
      ...(notasDeCredito.length > 0 ? { notasDeCredito } : {}),
      ...(formulario.cerrarEnCero ? { cerrarEnCero: true } : {}),
    },
  }
}

/** Chip de la columna "Estado de pago" de la lista de compras: la API manda `Pagada`/`Pendiente` y la pantalla dice lo
 * mismo. `null` (compra no confirmada) no tiene chip. */
export function etiquetaDeEstadoPagoDeLista(estado: CompraListada['estadoPago']): string | null {
  switch (estado) {
    case 'Pagada':
      return 'Pagada'
    case 'Pendiente':
      return 'Pendiente'
    default:
      return null
  }
}

export function claseDeBadgeDeEstadoPagoDeLista(estado: CompraListada['estadoPago']): string {
  return estado === 'Pagada' ? 'text-bg-success' : 'text-bg-warning'
}
