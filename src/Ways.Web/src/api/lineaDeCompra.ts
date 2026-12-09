/**
 * Línea del formulario de compras tal como la ve la grilla (Código, Detalle, UM, Cantidad, Importe,
 * Descuento %, IVA, Imp. internos) y su traducción a lo que la API guarda (`unidades`/`bultos`/`unidadesPorBulto`/
 * `costoUnitario`/`descuento` en monto). Todo puro y sin DOM: `valoresParaApi` es la única fuente
 * que comparten lo que se envía (`aLineaSolicitada`) y lo que se calcula en pantalla
 * (`lineaFormularioACalculo`), así ninguno puede divergir del otro. La cuenta usa aritmética
 * decimal exacta (`productoRedondeado`), como el servidor.
 */
import { productoRedondeado, redondearImporte } from '../formato/importes'
import { respetaGranularidad } from './cantidadPorUnidad'
import type {
  AlicuotaIvaListado,
  ArticuloListado,
  CoberturaDeArticulo,
  ItemDeCompra,
  ItemDeOrden,
  LineaDeCompraSolicitada,
  UnidadVenta,
} from './tipos'
import { parsearNumeroDecimal } from '../formato/numeros'

export type UnidadDeMedidaDeLinea = 'Unidad' | 'Bulto'

/** Alícuota que se ofrece cuando un artículo no trae una válida. */
export const PORCENTAJE_DE_IVA_POR_DEFECTO = 21

type VistaDeLinea = {
  cantidad: string
  unidadDeMedida: UnidadDeMedidaDeLinea
  importe: number | null
  descuentoPorcentaje: number | null
}

/**
 * Lo que la API devolvió para una línea ya persistida, junto con lo que la grilla mostró de ella al
 * cargarla. Mientras el operador no toque ninguno de esos cuatro valores visibles, la línea vuelve
 * a viajar con los números guardados: el porcentaje y el precio por bulto que se muestran son una
 * derivación redondeada y reconstruir el monto desde ellos podría correr centavos.
 */
export type LineaGuardada = {
  unidades: number
  bultos: number | null
  unidadesPorBulto: number | null
  costoUnitario: number
  descuento: number
  vista: VistaDeLinea
}

/** Lo que hace falta del artículo para volver a precargar el importe de una fila cuando cambia el modo de precios del
 * comprobante (con o sin IVA incluido): sus datos de costo y la alícuota con la que se guardó su costo de lista. */
export type PrecargaDeCosto = {
  articulo: Pick<ArticuloListado, 'costoLista' | 'descuentoProveedor' | 'costoNominal'> &
    Partial<Pick<ArticuloListado, 'costoListaPor' | 'costoListaIncluyeIva' | 'unidadesPorBulto' | 'impuestoInterno'>>
  porcentajeDelArticulo: number | null
}

export type LineaDeCompraFormulario = {
  /** Clave solo de React — el `PUT` es un replace-set completo (design decisión 2), ningún id de
   * línea persistido viaja en el request ni sobrevive entre saves. */
  clave: number
  /** `''` = sin artículo: la línea es un concepto (importe libre con descripción, sin stock, costo
   * ni lote). */
  idArticulo: number | ''
  /** Detalle: nombre del artículo elegido o descripción libre del concepto. */
  descripcion: string
  /** Código que el proveedor imprimió para la línea; `''` = sin código. Viaja en la línea aunque no
   * se haya podido asociar: el servidor lo asocia al confirmar. */
  codigoProveedor: string
  /** El artículo salió de buscar `codigoProveedor` entre los códigos del proveedor: el Detalle queda
   * de solo lectura hasta que se edite el código. */
  resueltaPorCodigo: boolean
  /** Último código que se consultó (o que ya venía guardado): evita volver a consultar al pasar por
   * la celda sin cambiarlo. */
  codigoConsultado: string
  unidadDeMedida: UnidadDeMedidaDeLinea
  /** Con UM `Unidad` son unidades; con `Bulto`, la cantidad de bultos. */
  cantidad: string
  /** Precio por UM: por unidad o por bulto. `null` = vacío. */
  importe: number | null
  /** El importe es el costo que precargó el artículo y nadie lo tocó: al cambiar el modo de precios se vuelve a precargar
   * desde acá. `null` = tipeado a mano (o de un comprobante ya guardado): se convierte conservando el costo neto. */
  precargaDeCosto: PrecargaDeCosto | null
  /** Porcentaje del bruto de la línea (0–100); `null` = sin descuento. */
  descuentoPorcentaje: number | null
  idAlicuotaIva: number | ''
  /** Capturado del artículo elegido: decide si `fechaVencimiento` entra a la validación. Al reabrir
   * un borrador se infiere de si la línea YA trae dato de lote (`itemAFormulario`): una línea
   * lote-efectiva todavía no tocada no se detecta hasta que el operador la edite — el servidor
   * sigue siendo la autoridad final al confirmar. */
  controlaLote: boolean
  codigoLote: string
  fechaVencimiento: string
  /** Unidad de venta del artículo elegido (`cantidadPorUnidad.ts`): decide el paso de `cantidad`
   * con UM `Unidad`. Ausente se trata como `Peso` (permisivo). */
  unidadVenta?: UnidadVenta
  /** Unidades por bulto del artículo (o de la línea guardada): habilita la UM `Bulto`. */
  unidadesPorBulto: number | null
  /** El `actualizaCosto` que tenía la línea guardada: se reenvía mientras la fila conserve el mismo
   * artículo. Un artículo elegido, creado o resuelto por código en la grilla lo deja en `true`. Un
   * concepto no lo usa: el servidor exige `false`. */
  actualizaCosto: boolean
  /** Impuestos internos impresos para TODA la línea. `null` = automático: rige `impuestoInternoSugerido` y sigue a la
   * cantidad y al costo; cualquier valor tipeado (también 0) es el impreso y gana sobre el sugerido. Se ignora en un
   * concepto y en un comprobante que no discrimina IVA. */
  impuestoInterno: number | null
  /** Impuestos internos por UNIDAD del artículo elegido (su importe dividido entre las unidades por bulto cuando el costo de
   * lista es por bulto), con el que se sugiere el importe de la línea; 0 en un concepto. */
  impuestoInternoPorUnidad: number
  /** Solo una línea que salió de una orden de compra: su importe es el neto de la orden, que no trae el impuesto interno del
   * artículo. Cuando llegan los datos del artículo se suma una sola vez si el comprobante no discrimina IVA. */
  internoDeOrdenPendiente?: boolean
  guardada: LineaGuardada | null
  /** Solo orden de compra de un lote: el costo unitario estimado que el servidor devolvió para esta línea, para reenviarlo al guardar.
   * Ausente en una línea que se creó en esta edición. */
  costoEstimadoCargado?: number | null
  /** Solo orden de compra: el servidor marcó el costo de la línea como manual (ya no sigue al costo del artículo). */
  costoEstimadoManual?: boolean
}

export function lineaDeCompraVacia(clave: number): LineaDeCompraFormulario {
  return {
    clave,
    idArticulo: '',
    descripcion: '',
    codigoProveedor: '',
    resueltaPorCodigo: false,
    codigoConsultado: '',
    unidadDeMedida: 'Unidad',
    cantidad: '',
    importe: null,
    precargaDeCosto: null,
    descuentoPorcentaje: null,
    idAlicuotaIva: '',
    controlaLote: false,
    codigoLote: '',
    fechaVencimiento: '',
    unidadesPorBulto: null,
    actualizaCosto: true,
    impuestoInterno: null,
    impuestoInternoPorUnidad: 0,
    guardada: null,
  }
}

export function tipoDeLinea(l: LineaDeCompraFormulario): 'articulo' | 'concepto' {
  return l.idArticulo === '' ? 'concepto' : 'articulo'
}

/** Una fila sin ningún dato cargado se ignora al guardar y es la que cierra la grilla. */
export function lineaTieneDatos(l: LineaDeCompraFormulario): boolean {
  return (
    l.codigoProveedor.trim() !== '' ||
    l.descripcion.trim() !== '' ||
    l.idArticulo !== '' ||
    l.cantidad.trim() !== '' ||
    l.importe !== null ||
    l.descuentoPorcentaje !== null ||
    l.idAlicuotaIva !== ''
  )
}

/** Mantiene exactamente una fila vacía al final: conserva las filas hasta la última con datos y
 * deja de las vacías finales solo la primera (así no se desmonta la que tiene el foco), o suma una
 * nueva con `claveNueva` si no había ninguna. */
export function normalizarFilas(lineas: LineaDeCompraFormulario[], claveNueva: number): LineaDeCompraFormulario[] {
  let fin = lineas.length
  while (fin > 0 && !lineaTieneDatos(lineas[fin - 1])) fin -= 1
  return [...lineas.slice(0, fin), lineas[fin] ?? lineaDeCompraVacia(claveNueva)]
}

function numero(valor: string): number {
  return parsearNumeroDecimal(valor, { permitirNegativo: true }) ?? 0
}

/** Una línea con cantidad negativa descuenta stock: no admite descuento ni impuestos internos. */
export function esLineaDeCantidadNegativa(l: Pick<LineaDeCompraFormulario, 'cantidad'>): boolean {
  return numero(l.cantidad) < 0
}

/** Cambios al tipear la cantidad: pasar a negativa deja sin descuento ni impuestos internos propios, que el servidor rechaza. */
export function cambiosAlCambiarCantidad(texto: string): Partial<LineaDeCompraFormulario> {
  return esLineaDeCantidadNegativa({ cantidad: texto })
    ? { cantidad: texto, descuentoPorcentaje: null, impuestoInterno: null }
    : { cantidad: texto }
}

/** Decimales que admite la columna `bultos` (`numeric(10,2)`): con más, la base redondea en silencio
 * y la cantidad registrada deja de coincidir con bultos × unidades por bulto. */
const DECIMALES_DE_BULTOS = 2

export const MENSAJE_DE_BULTOS_CON_DECIMALES_DE_MAS = 'Los bultos admiten hasta 2 decimales.'

export type CampoDeLinea = 'detalle' | 'cantidad' | 'importe' | 'descuento' | 'iva' | 'vencimiento'

function tieneBulto(l: LineaDeCompraFormulario): boolean {
  return l.unidadesPorBulto !== null && l.unidadesPorBulto > 0
}

/** Qué tiene mal la cantidad de bultos de una fila con UM `Bulto` (`null` = nada): más decimales de
 * los que guarda la base. */
export function mensajeDeCantidadDeBultos(l: LineaDeCompraFormulario): string | null {
  if (tipoDeLinea(l) !== 'articulo' || l.unidadDeMedida !== 'Bulto' || !tieneBulto(l)) return null
  const bultos = parsearNumeroDecimal(l.cantidad, { permitirNegativo: true })
  if (bultos === null || bultos === 0) return null

  const escalada = bultos * 10 ** DECIMALES_DE_BULTOS
  return Math.abs(escalada - Math.round(escalada)) >= 1e-6 ? MENSAJE_DE_BULTOS_CON_DECIMALES_DE_MAS : null
}

/** Qué le falta o tiene mal una fila (vacía si está completa). Una fila sin datos tampoco devuelve
 * nada: no se guarda y no es un error. Espejo de las validaciones del servidor, que sigue siendo la
 * autoridad (`lote_requerido` exige el vencimiento; el código del lote se deriva si se omite). */
export function camposInvalidosDeLinea(l: LineaDeCompraFormulario): CampoDeLinea[] {
  if (!lineaTieneDatos(l)) return []

  const invalidos: CampoDeLinea[] = []
  const esConcepto = tipoDeLinea(l) === 'concepto'
  const esBulto = !esConcepto && l.unidadDeMedida === 'Bulto'

  if (esConcepto && l.descripcion.trim() === '') invalidos.push('detalle')

  const cantidad = parsearNumeroDecimal(l.cantidad, { permitirNegativo: true }) ?? Number.NaN
  const granularidad = esBulto
    ? mensajeDeCantidadDeBultos(l) === null
    : respetaGranularidad(esConcepto ? undefined : l.unidadVenta, cantidad)
  if (!Number.isFinite(cantidad) || cantidad === 0 || !granularidad || (esBulto && !tieneBulto(l))) invalidos.push('cantidad')

  if (l.importe === null || l.importe < 0) invalidos.push('importe')
  if (l.descuentoPorcentaje !== null && (l.descuentoPorcentaje < 0 || l.descuentoPorcentaje > 100)) invalidos.push('descuento')
  if (l.idAlicuotaIva === '') invalidos.push('iva')
  if (!esConcepto && l.controlaLote && l.fechaVencimiento.trim() === '') invalidos.push('vencimiento')

  return invalidos
}

export function lineaCompletaParaEnvio(l: LineaDeCompraFormulario): boolean {
  return lineaTieneDatos(l) && camposInvalidosDeLinea(l).length === 0
}

// ---- Cuenta exacta de la línea -----------------------------------------------------------------

/** `unidades + bultos × unidadesPorBulto`, a 3 decimales (espejo de `CalculadorDeCompra`). */
export function cantidadDeLinea(unidades: number, bultos: number | null, unidadesPorBulto: number | null): number {
  return redondearImporte(unidades + productoRedondeado([bultos ?? 0, unidadesPorBulto ?? 0], 3), 3)
}

/** Bruto de la línea (`cantidad × costoUnitario`, a 2 decimales): la base del descuento. */
export function brutoDeLinea(
  unidades: number,
  bultos: number | null,
  unidadesPorBulto: number | null,
  costoUnitario: number,
): number {
  return productoRedondeado([cantidadDeLinea(unidades, bultos, unidadesPorBulto), costoUnitario], 2)
}

/** Monto del descuento: `bruto × porcentaje / 100` redondeado half-away-from-zero a 2 decimales. */
export function descuentoDesdePorcentaje(bruto: number, porcentaje: number | null): number {
  return porcentaje === null ? 0 : productoRedondeado([bruto, porcentaje, 0.01], 2)
}

/** Porcentaje que representa un descuento guardado sobre su bruto, a 2 decimales para mostrarlo;
 * `null` si no hay descuento o no hay bruto sobre el cual expresarlo. */
export function porcentajeDeDescuento(descuento: number | null, bruto: number): number | null {
  if (descuento === null || descuento === 0 || bruto <= 0) return null
  return redondearImporte((descuento * 100) / bruto, 2)
}

export type ValoresDeApi = {
  unidades: number
  bultos: number | null
  unidadesPorBulto: number | null
  costoUnitario: number
  descuento: number
}

function vistaDe(l: LineaDeCompraFormulario): VistaDeLinea {
  return {
    cantidad: l.cantidad,
    unidadDeMedida: l.unidadDeMedida,
    importe: l.importe,
    descuentoPorcentaje: l.descuentoPorcentaje,
  }
}

function mismaVista(a: VistaDeLinea, b: VistaDeLinea): boolean {
  return (
    a.cantidad === b.cantidad &&
    a.unidadDeMedida === b.unidadDeMedida &&
    a.importe === b.importe &&
    a.descuentoPorcentaje === b.descuentoPorcentaje
  )
}

/**
 * Lo que la API recibe de la fila. Con UM `Bulto` la cantidad son bultos y el importe es el precio
 * por bulto: viaja `bultos = cantidad`, `unidadesPorBulto` del artículo, `unidades = 0` y
 * `costoUnitario = importe / unidadesPorBulto` a 4 decimales (la precisión de la columna). El
 * descuento se arma sobre el MISMO bruto que va a calcular el servidor, así nunca lo supera.
 * Una línea guardada que no se tocó devuelve exactamente lo guardado.
 */
export function valoresParaApi(l: LineaDeCompraFormulario): ValoresDeApi {
  if (l.guardada !== null && mismaVista(l.guardada.vista, vistaDe(l))) {
    const { unidades, bultos, unidadesPorBulto, costoUnitario, descuento } = l.guardada
    return { unidades, bultos, unidadesPorBulto, costoUnitario, descuento }
  }

  const cantidad = numero(l.cantidad)
  const importe = l.importe ?? 0
  const porBulto = tipoDeLinea(l) === 'articulo' && l.unidadDeMedida === 'Bulto' && tieneBulto(l)
  const unidadesPorBulto = porBulto ? l.unidadesPorBulto : null
  const unidades = porBulto ? 0 : cantidad
  const bultos = porBulto ? cantidad : null
  const costoUnitario = porBulto ? redondearImporte(importe / (unidadesPorBulto as number), 4) : importe
  const bruto = brutoDeLinea(unidades, bultos, unidadesPorBulto, costoUnitario)

  return {
    unidades,
    bultos,
    unidadesPorBulto,
    costoUnitario,
    descuento: cantidad < 0 ? 0 : descuentoDesdePorcentaje(bruto, l.descuentoPorcentaje),
  }
}

// ---- Impuestos internos de la línea ------------------------------------------------------------

/** Decimales del importe de impuestos internos de una línea y del importe del artículo (límites del servidor). */
export const DECIMALES_DE_IMPUESTO_INTERNO = 2

/** Si la línea admite impuestos internos: solo un artículo en un comprobante que discrimina IVA (lo demás es 400). */
export function admiteImpuestoInterno(l: LineaDeCompraFormulario, modo: ModoDePreciosDeCompra): boolean {
  return modo.discriminaIva && tipoDeLinea(l) === 'articulo'
}

/** Impuestos internos del artículo por unidad: su importe, dividido entre las unidades por bulto si el costo de lista es
 * por bulto. Sin unidades por bulto válidas en un costo por bulto no hay base para dividir y queda en 0. */
export function impuestoInternoPorUnidadDelArticulo(
  articulo: Partial<Pick<ArticuloListado, 'impuestoInterno' | 'costoListaPor' | 'unidadesPorBulto'>>,
): number {
  const importe = articulo.impuestoInterno ?? 0
  if (!(importe > 0)) return 0
  if (articulo.costoListaPor !== 'Bulto') return importe
  const unidades = articulo.unidadesPorBulto ?? 0
  return unidades > 0 ? importe / unidades : 0
}

/** Importe sugerido: impuestos internos por unidad del artículo × unidades de la línea, a 2 decimales (mitad lejos de cero). */
export function impuestoInternoSugerido(l: LineaDeCompraFormulario): number {
  if (!(l.impuestoInternoPorUnidad > 0)) return 0
  const v = valoresParaApi(l)
  return productoRedondeado([l.impuestoInternoPorUnidad, cantidadDeLinea(v.unidades, v.bultos, v.unidadesPorBulto)], DECIMALES_DE_IMPUESTO_INTERNO)
}

/** El importe de impuestos internos que rige para la línea: 0 si no lo admite, el tipeado si lo hay y, si no, el sugerido. */
export function impuestoInternoDeLinea(l: LineaDeCompraFormulario, modo: ModoDePreciosDeCompra): number {
  if (!admiteImpuestoInterno(l, modo) || esLineaDeCantidadNegativa(l)) return 0
  return l.impuestoInterno ?? impuestoInternoSugerido(l)
}

export type DiferenciaDePrecioPorBulto = {
  /** Bruto que se va a registrar: el que calcula el servidor con el costo por unidad enviado. */
  registrado: number
  /** `cantidad × importe` menos lo registrado: positivo = se registra de menos. */
  diferencia: number
  unidadesPorBulto: number
}

/**
 * Con UM `Bulto` el precio por bulto se divide entre las unidades del bulto y se redondea a los 4
 * decimales de la columna, así que el servidor puede registrar un bruto distinto de
 * `bultos × precio por bulto` (1000 bultos de 3 unidades a $ 100,00 dan $ 99.999,90). Devuelve esa
 * diferencia, comparada con aritmética decimal exacta, o `null` si no hay ninguna (o la fila no
 * viaja por bultos).
 */
export function diferenciaDePrecioPorBulto(l: LineaDeCompraFormulario): DiferenciaDePrecioPorBulto | null {
  if (tipoDeLinea(l) !== 'articulo' || l.unidadDeMedida !== 'Bulto' || !tieneBulto(l)) return null
  const v = valoresParaApi(l)
  if (v.bultos === null || v.unidadesPorBulto === null) return null

  const esperado = productoRedondeado([numero(l.cantidad), l.importe ?? 0], 2)
  const registrado = brutoDeLinea(v.unidades, v.bultos, v.unidadesPorBulto, v.costoUnitario)
  const diferencia = redondearImporte(esperado - registrado, 2)
  return diferencia === 0 ? null : { registrado, diferencia, unidadesPorBulto: v.unidadesPorBulto }
}

function codigoProveedorONulo(l: LineaDeCompraFormulario): string | null {
  const codigo = l.codigoProveedor.trim()
  return codigo === '' ? null : codigo
}

/** Fila de formulario → `LineaDeCompraSolicitada`. Un artículo reenvía su `actualizaCosto` (`true`
 * si lo eligió la grilla); un concepto nunca lo actualiza —el servidor lo exige— y no lleva bultos
 * ni lote. */
export function aLineaSolicitada(l: LineaDeCompraFormulario, impuestoInterno = 0): LineaDeCompraSolicitada {
  const v = valoresParaApi(l)

  if (tipoDeLinea(l) === 'concepto') {
    return {
      idArticulo: null,
      descripcion: l.descripcion.trim(),
      unidades: v.unidades,
      bultos: null,
      unidadesPorBulto: null,
      costoUnitario: v.costoUnitario,
      descuento: v.descuento,
      idAlicuotaIva: Number(l.idAlicuotaIva),
      impuestoInterno: 0,
      actualizaCosto: false,
      codigoLote: null,
      fechaVencimiento: null,
      codigoProveedor: codigoProveedorONulo(l),
    }
  }

  return {
    idArticulo: Number(l.idArticulo),
    descripcion: l.descripcion.trim(),
    unidades: v.unidades,
    bultos: v.bultos,
    unidadesPorBulto: v.unidadesPorBulto,
    costoUnitario: v.costoUnitario,
    descuento: v.descuento,
    idAlicuotaIva: Number(l.idAlicuotaIva),
    impuestoInterno,
    actualizaCosto: l.actualizaCosto,
    codigoLote: l.codigoLote.trim() === '' ? null : l.codigoLote.trim(),
    fechaVencimiento: l.fechaVencimiento === '' ? null : l.fechaVencimiento,
    codigoProveedor: codigoProveedorONulo(l),
  }
}

// ---- Líneas persistidas y precargas -------------------------------------------------------------

/** Un item ya persistido → fila de la grilla. Con bultos y sin unidades sueltas se muestra como UM
 * `Bulto` con el precio por bulto; una línea que mezcla unidades sueltas y bultos (posible desde el
 * editor anterior) se muestra como UM `Unidad` con la cantidad total y, mientras no se toque, se
 * reenvía tal cual está guardada. */
export function itemAFormulario(clave: number, item: ItemDeCompra): LineaDeCompraFormulario {
  const { bultos, unidadesPorBulto, costoUnitario, descuento } = item
  const hayBultos = bultos !== null && bultos > 0 && unidadesPorBulto !== null && unidadesPorBulto > 0
  const unidadesSueltas = hayBultos
    ? redondearImporte(item.cantidad - productoRedondeado([bultos as number, unidadesPorBulto as number], 3), 3)
    : item.cantidad
  const soloBultos = hayBultos && unidadesSueltas === 0

  const vista: VistaDeLinea = {
    cantidad: String(soloBultos ? bultos : item.cantidad),
    unidadDeMedida: soloBultos ? 'Bulto' : 'Unidad',
    importe:
      costoUnitario === null
        ? null
        : soloBultos
          ? productoRedondeado([costoUnitario, unidadesPorBulto as number], 4)
          : costoUnitario,
    descuentoPorcentaje:
      costoUnitario === null
        ? null
        : porcentajeDeDescuento(descuento, brutoDeLinea(unidadesSueltas, bultos, unidadesPorBulto, costoUnitario)),
  }

  return {
    ...lineaDeCompraVacia(clave),
    idArticulo: item.idArticulo ?? '',
    descripcion: item.descripcion,
    codigoProveedor: item.codigoProveedor ?? '',
    codigoConsultado: item.codigoProveedor ?? '',
    ...vista,
    idAlicuotaIva: item.idAlicuotaIva,
    // Heurística documentada arriba (`LineaDeCompraFormulario.controlaLote`): un dato de lote ya
    // persistido prueba que el artículo controla lote; su ausencia no prueba lo contrario.
    controlaLote: item.idLote !== null || item.codigoLote !== null || item.fechaVencimiento !== null,
    codigoLote: item.codigoLote ?? '',
    fechaVencimiento: item.fechaVencimiento ?? '',
    unidadesPorBulto: unidadesPorBulto !== null && unidadesPorBulto > 0 ? unidadesPorBulto : null,
    actualizaCosto: item.actualizaCosto,
    // El importe guardado es el impreso: se reabre como tipeado (el servidor no guarda si salió del sugerido).
    impuestoInterno: item.impuestoInterno,
    guardada:
      costoUnitario === null || descuento === null
        ? null
        : { unidades: unidadesSueltas, bultos, unidadesPorBulto, costoUnitario, descuento, vista },
  }
}

/** Descuento de un artículo en la orden: el de sus líneas cotizadas si es uno solo; si difieren, el efectivo
 * (descuento total / bruto total, con la aritmética de `CalculadorDeOrdenDeCompra`) a 2 decimales. */
function descuentoHeredadoDeOrden(idArticulo: number, itemsDeOrden: ItemDeOrden[]): number | null {
  const cotizados = itemsDeOrden.filter((i) => i.idArticulo === idArticulo && i.costoUnitarioEstimado !== null)
  const porcentajes = new Set(cotizados.map((i) => i.descuentoPorcentaje ?? 0))
  if (porcentajes.size === 0) return null
  const [unico] = [...porcentajes]
  if (porcentajes.size === 1) return unico > 0 ? unico : null

  let bruto = 0
  let descuento = 0
  for (const i of cotizados) {
    const brutoDeItem = productoRedondeado([i.cantidadPedida, i.costoUnitarioEstimado as number], 2)
    bruto += brutoDeItem
    descuento += descuentoDesdePorcentaje(brutoDeItem, i.descuentoPorcentaje ?? 0)
  }
  const efectivo = bruto > 0 ? redondearImporte((descuento * 100) / bruto, 2) : 0
  return efectivo > 0 ? efectivo : null
}

/** stage-16-ordenes-de-compra, Slice 6: una fila de `CoberturaDeArticulo` (`Pendiente > 0`) de una
 * orden de compra → una fila de la grilla de recepción. La cantidad arranca en el pendiente; el
 * importe, en el `costoEstimado` de la OC (vacío — nunca 0 — cuando nunca se cotizó, para que el
 * operador lo confirme). La descripción, la alícuota y el código del proveedor salen de la línea original de la orden,
 * nunca inventados: sin la alícuota en la fila, cambiar el modo de precios no puede convertir el importe neto.
 * El descuento de la orden se hereda: el importe queda antes del descuento y el porcentaje reproduce el neto de la orden. */
export function lineaDesdeCoberturaDeOrden(
  clave: number,
  cobertura: CoberturaDeArticulo,
  itemsDeOrden: ItemDeOrden[],
): LineaDeCompraFormulario {
  const itemOriginal = itemsDeOrden.find((i) => i.idArticulo === cobertura.idArticulo)
  return {
    ...lineaDeCompraVacia(clave),
    idArticulo: cobertura.idArticulo,
    descripcion: itemOriginal?.descripcion ?? `Artículo #${cobertura.idArticulo}`,
    cantidad: String(cobertura.pendiente),
    importe: cobertura.costoEstimado,
    descuentoPorcentaje: descuentoHeredadoDeOrden(cobertura.idArticulo, itemsDeOrden),
    idAlicuotaIva: itemOriginal !== undefined && itemOriginal.idAlicuotaIva > 0 ? itemOriginal.idAlicuotaIva : '',
    // Igual que al reabrir una compra guardada: un código que ya vino con la línea no se vuelve a consultar.
    codigoProveedor: itemOriginal?.codigoProveedor ?? '',
    codigoConsultado: itemOriginal?.codigoProveedor ?? '',
    internoDeOrdenPendiente: true,
  }
}

// ---- Precarga desde un artículo -----------------------------------------------------------------

export type OrigenDeArticulo = 'codigo' | 'busqueda' | 'alta'

/** La alícuota del artículo si el catálogo la conoce; si no, la del 21 %. */
export function alicuotaParaArticulo(articulo: Pick<ArticuloListado, 'idAlicuotaIva'>, alicuotas: AlicuotaIvaListado[]): number | '' {
  if (alicuotas.some((a) => a.id === articulo.idAlicuotaIva)) return articulo.idAlicuotaIva
  return alicuotas.find((a) => a.porcentaje === PORCENTAJE_DE_IVA_POR_DEFECTO)?.id ?? ''
}

/** Cómo se cargan los precios del comprobante que se está armando. */
export type ModoDePreciosDeCompra = { discriminaIva: boolean; preciosIncluyenIva: boolean }

/**
 * Recibe un costo por unidad y con IVA incluido (`costoDeArticuloParaCompra` lleva a esa base el costo
 * de lista, que se guarda tal como se cargó, y el nominal ya viene así; docs/10, compras). Un
 * comprobante que discrimina IVA con precios netos pide el Importe sin IVA: se lo extrae con la
 * alícuota de la fila, a los 4 decimales de la columna. En los demás modos
 * (precios con IVA incluido, o un comprobante que no discrimina) el importe es el costo tal cual.
 * Solo se aplica al precargar: cambiar el modo después no reescribe lo que ya está en las filas.
 */
export function importeSegunModoDePrecios(
  costoConIva: number,
  porcentajeIva: number | null,
  modo: ModoDePreciosDeCompra | undefined,
): number {
  if (!modo || !modo.discriminaIva || modo.preciosIncluyenIva || porcentajeIva === null) return costoConIva
  return redondearImporte(productoRedondeado([costoConIva, 100], 6) / (100 + porcentajeIva), 4)
}

type ArticuloConCosto = Pick<ArticuloListado, 'costoLista' | 'descuentoProveedor' | 'costoNominal'> &
  Partial<Pick<ArticuloListado, 'costoListaPor' | 'costoListaIncluyeIva' | 'unidadesPorBulto' | 'impuestoInterno'>>

/** Alícuotas con las que se normaliza el costo: la del artículo (la que usa el servidor para llevar un
 * costo sin IVA a su nominal) y la que le queda a la fila (la que decide el neteo del comprobante). */
export type AlicuotasDePrecarga = { delArticulo: number | null; deLaFila: number | null }

/**
 * Costo con el que se precarga la fila: el de lista llevado a POR UNIDAD y CON IVA —espejo de
 * `CalculadorDeCostoNominal.Calcular` hasta antes del descuento, que la grilla muestra en su propia
 * columna— con el descuento habitual del proveedor (un PORCENTAJE, `descuento_proveedor numeric(5,2)`);
 * luego se aplica el modo de precios del comprobante. El costo de lista se guarda tal como se cargó:
 * por bulto se divide entre `unidadesPorBulto`; sin IVA se le suma el de la alícuota del artículo. Sin
 * indicadores (payload viejo) se asume por unidad y con IVA, los defaults del servidor.
 *
 * Si el comprobante pide el importe neto y el costo se guardó sin IVA con la misma alícuota, se
 * precarga el costo guardado tal cual, sin sumar y volver a quitar el IVA (evita el redondeo de ida y
 * vuelta). Si la lista no se puede usar (bulto sin unidades por bulto, o sin IVA y sin alícuota
 * conocida) o el artículo no tiene lista, se usa el costo nominal (el de reposición, que ya es neto de
 * descuento y viene por unidad con IVA). El impuesto interno va en su propia columna cuando el comprobante discrimina
 * IVA, así que se quita del costo (un costo de lista con IVA ya lo trae; el nominal también); si no discrimina, la línea
 * lo fuerza a 0 y el costo lo conserva (a una lista sin IVA se le suma). `null` en ambos = el rol no ve costos o no hay ninguno.
 */
export function costoDeArticuloParaCompra(
  articulo: ArticuloConCosto,
  alicuotas: AlicuotasDePrecarga = { delArticulo: null, deLaFila: null },
  modo?: ModoDePreciosDeCompra,
): { importe: number; descuentoPorcentaje: number | null } | null {
  const lista = articulo.costoLista
  const porBulto = articulo.costoListaPor === 'Bulto'
  const incluyeIva = articulo.costoListaIncluyeIva ?? true
  const { delArticulo, deLaFila } = alicuotas
  const unidades = articulo.unidadesPorBulto ?? null
  const utilizable = lista !== null && (!porBulto || (unidades !== null && unidades > 0)) && (incluyeIva || delArticulo !== null)

  if (utilizable) {
    const porUnidad = porBulto ? redondearImporte(lista / (unidades as number), 6) : lista
    const descuentoPorcentaje = articulo.descuentoProveedor
    const netea = modo !== undefined && modo.discriminaIva && !modo.preciosIncluyenIva && deLaFila !== null

    const internoPorUnidad = impuestoInternoPorUnidadDelArticulo(articulo)
    // Un comprobante que no discrimina IVA fuerza el impuesto interno de la línea a 0: el costo conserva el que trae.
    const quitaImpuestoInterno = modo?.discriminaIva !== false

    if (incluyeIva) {
      const sinInterno = quitaImpuestoInterno ? costoSinImpuestoInterno(porUnidad, internoPorUnidad) : porUnidad
      return { importe: redondearImporte(importeSegunModoDePrecios(sinInterno, deLaFila, modo), 4), descuentoPorcentaje }
    }
    if (!netea || deLaFila === delArticulo) {
      const importe = netea
        ? porUnidad
        : productoRedondeado([porUnidad, 100 + (delArticulo as number), 0.01], 6) + (quitaImpuestoInterno ? 0 : internoPorUnidad)
      return { importe: redondearImporte(importe, 4), descuentoPorcentaje }
    }
    const importe = redondearImporte(productoRedondeado([porUnidad, 100 + (delArticulo as number)], 6) / (100 + deLaFila), 4)
    return { importe, descuentoPorcentaje }
  }

  if (articulo.costoNominal !== null) {
    const nominal = modo?.discriminaIva !== false
      ? costoSinImpuestoInterno(articulo.costoNominal, impuestoInternoPorUnidadDelArticulo(articulo))
      : articulo.costoNominal
    return { importe: redondearImporte(importeSegunModoDePrecios(nominal, deLaFila, modo), 4), descuentoPorcentaje: null }
  }
  return null
}

/**
 * El costo con IVA (el de lista con IVA o el nominal) trae el impuesto interno, pero en la línea de compra ese impuesto va en
 * su propia columna y fuera de la base del IVA: precargarlo adentro del importe lo contaría dos veces. Como el IVA no lo grava,
 * el costo con IVA sin el impuesto es el costo menos el impuesto por unidad.
 */
function costoSinImpuestoInterno(costoConIva: number, impuestoPorUnidad: number): number {
  return Math.max(0, redondearImporte(costoConIva - impuestoPorUnidad, 8))
}

function datosDeCostoDelArticulo(articulo: ArticuloListado): PrecargaDeCosto['articulo'] {
  return {
    costoLista: articulo.costoLista,
    descuentoProveedor: articulo.descuentoProveedor,
    costoNominal: articulo.costoNominal,
    costoListaPor: articulo.costoListaPor,
    costoListaIncluyeIva: articulo.costoListaIncluyeIva,
    unidadesPorBulto: articulo.unidadesPorBulto,
    impuestoInterno: articulo.impuestoInterno,
  }
}

/**
 * Cambios que deja elegir (o crear) un artículo en una fila: Detalle con su nombre, UM `Bulto` si el costo del
 * artículo está cargado por bulto (con el costo del bulto) y `Unidad` si no, importe y descuento del artículo, su alícuota y los datos que habilitan bultos y lote. La
 * cantidad no se toca. Cambiar de artículo invalida el lote ya cargado (era del anterior) y la
 * línea guardada, y el `actualizaCosto` vuelve a ser `true` (elegir el mismo artículo que la fila ya
 * tiene lo conserva). Elegir buscando deja el código sin consultar (queda por asociar al confirmar, sin importar si antes no se encontró). Un artículo recién creado desde la
 * fila (`alta`) conserva el importe y el descuento tipeados, pero toma la alícuota con la que se creó. Sin costo visible (rol sin permiso) el importe
 * tipeado se respeta. El importe se precarga según el modo de precios (`importeSegunModoDePrecios`).
 */
export function cambiosAlElegirArticulo(
  l: LineaDeCompraFormulario,
  articulo: ArticuloListado,
  alicuotas: AlicuotaIvaListado[],
  origen: OrigenDeArticulo,
  modo?: ModoDePreciosDeCompra,
  conservarIva = false,
): Partial<LineaDeCompraFormulario> {
  const conservarLoTipeado = origen === 'alta'
  const idAlicuotaIva =
    conservarIva ? l.idAlicuotaIva : alicuotaParaArticulo(articulo, alicuotas)
  const porcentajeIva = alicuotas.find((a) => a.id === idAlicuotaIva)?.porcentaje ?? null
  const porcentajeDelArticulo = alicuotas.find((a) => a.id === articulo.idAlicuotaIva)?.porcentaje ?? null
  const costo = costoDeArticuloParaCompra(articulo, { delArticulo: porcentajeDelArticulo, deLaFila: porcentajeIva }, modo)
  const importePorUnidad = conservarLoTipeado ? (l.importe ?? costo?.importe ?? null) : (costo?.importe ?? l.importe)
  const importeEsDelArticulo = costo !== null && importePorUnidad === costo.importe && (!conservarLoTipeado || l.importe === null)
  // La UM sigue a cómo se cargó el costo del artículo: por bulto solo si su costo es por bulto. Un importe que no salió del artículo se deja como está, por unidad.
  const porBulto = articulo.costoListaPor === 'Bulto' && articulo.unidadesPorBulto !== null && articulo.unidadesPorBulto > 0
  const enBultos = porBulto && (importeEsDelArticulo || importePorUnidad === null)
  const importe =
    enBultos && importePorUnidad !== null ? productoRedondeado([importePorUnidad, articulo.unidadesPorBulto as number], 4) : importePorUnidad
  // Una cantidad negativa no admite descuento: el que el artículo trae no se precarga (la celda está deshabilitada y la API manda 0).
  const descuentoPorcentaje =
    conservarLoTipeado || costo === null || esLineaDeCantidadNegativa(l) ? l.descuentoPorcentaje : costo.descuentoPorcentaje

  return {
    idArticulo: articulo.id,
    descripcion: articulo.nombre,
    resueltaPorCodigo: origen === 'codigo',
    controlaLote: articulo.controlaLote,
    unidadVenta: articulo.unidadVenta,
    unidadesPorBulto: articulo.unidadesPorBulto !== null && articulo.unidadesPorBulto > 0 ? articulo.unidadesPorBulto : null,
    unidadDeMedida: enBultos ? 'Bulto' : 'Unidad',
    importe,
    precargaDeCosto: importeEsDelArticulo ? { articulo: datosDeCostoDelArticulo(articulo), porcentajeDelArticulo } : null,
    descuentoPorcentaje,
    idAlicuotaIva,
    actualizaCosto: l.idArticulo === articulo.id ? l.actualizaCosto : true,
    impuestoInternoPorUnidad: impuestoInternoPorUnidadDelArticulo(articulo),
    // Otro artículo vuelve al cálculo automático; el mismo conserva lo que el operador tipeó.
    ...(l.idArticulo !== articulo.id ? { impuestoInterno: null } : {}),
    guardada: null,
    ...(origen === 'busqueda' ? { codigoConsultado: '' } : {}),
    ...(l.idArticulo !== articulo.id ? { codigoLote: '', fechaVencimiento: '' } : {}),
  }
}

/**
 * Lo que aplica una consulta de código que encontró un artículo, sobre la fila tal como está AHORA
 * (`actual`) y tal como estaba cuando se lanzó (`alLanzar`): lo que el operador tocó mientras la
 * consulta estaba en vuelo se respeta. Importe y Descuento son un par: si tocó uno, no se precarga
 * ninguno. Un IVA elegido en el vuelo se conserva y el importe precargado se neta con él.
 */
export function cambiosAlResolverPorCodigo(
  alLanzar: LineaDeCompraFormulario,
  actual: LineaDeCompraFormulario,
  articulo: ArticuloListado,
  alicuotas: AlicuotaIvaListado[],
  modo?: ModoDePreciosDeCompra,
): Partial<LineaDeCompraFormulario> {
  const parTocado =
    !Object.is(actual.importe, alLanzar.importe) || !Object.is(actual.descuentoPorcentaje, alLanzar.descuentoPorcentaje)
  const ivaTocado = !Object.is(actual.idAlicuotaIva, alLanzar.idAlicuotaIva)

  const cambios = cambiosAlElegirArticulo(actual, articulo, alicuotas, 'codigo', modo, ivaTocado)
  const umTocada = !Object.is(actual.unidadDeMedida, alLanzar.unidadDeMedida)
  if (umTocada) delete cambios.unidadDeMedida
  if (parTocado || umTocada) {
    delete cambios.unidadDeMedida
    delete cambios.importe
    delete cambios.precargaDeCosto
    delete cambios.descuentoPorcentaje
  }
  if (ivaTocado) delete cambios.idAlicuotaIva
  return cambios
}

/**
 * Cambiar la UM de una fila con Importe no cambia el costo por unidad: el Importe se convierte (por
 * unidad ↔ por bulto, a los 4 decimales de la celda). La Cantidad no se toca: el operador cambia cómo
 * cuenta y la vuelve a tipear. La fila deja de reenviar los valores guardados.
 */
export function cambiosAlCambiarUnidadDeMedida(
  l: LineaDeCompraFormulario,
  unidadDeMedida: UnidadDeMedidaDeLinea,
): Partial<LineaDeCompraFormulario> {
  if (unidadDeMedida === l.unidadDeMedida) return {}
  const cambios: Partial<LineaDeCompraFormulario> = { unidadDeMedida, guardada: null }
  if (l.importe === null || !tieneBulto(l)) return cambios

  const porBulto = l.unidadesPorBulto as number
  const importe =
    unidadDeMedida === 'Bulto' ? productoRedondeado([l.importe, porBulto], 4) : redondearImporte(l.importe / porBulto, 4)
  return { ...cambios, importe }
}

/** Escribir en el Detalle de una fila con artículo la deja sin artículo: pasa a ser un concepto con
 * el texto tipeado (se conservan importe, descuento e IVA ya cargados). */
export function cambiosAlEscribirDetalle(l: LineaDeCompraFormulario, texto: string): Partial<LineaDeCompraFormulario> {
  if (l.idArticulo === '') return { descripcion: texto }
  return {
    descripcion: texto,
    idArticulo: '',
    resueltaPorCodigo: false,
    controlaLote: false,
    codigoLote: '',
    fechaVencimiento: '',
    unidadVenta: undefined,
    unidadesPorBulto: null,
    unidadDeMedida: 'Unidad',
    impuestoInterno: null,
    impuestoInternoPorUnidad: 0,
    precargaDeCosto: null,
    guardada: null,
  }
}

/** Deja la fila sin el artículo que le dio su código: vuelve a ser un concepto con el código sin
 * consultar y sin el nombre del artículo. Importe, descuento e IVA ya cargados se conservan como
 * valores tipeados. */
export function cambiosAlDesresolver(): Partial<LineaDeCompraFormulario> {
  return {
    descripcion: '',
    idArticulo: '',
    resueltaPorCodigo: false,
    codigoConsultado: '',
    controlaLote: false,
    codigoLote: '',
    fechaVencimiento: '',
    unidadVenta: undefined,
    unidadesPorBulto: null,
    unidadDeMedida: 'Unidad',
    actualizaCosto: true,
    impuestoInterno: null,
    impuestoInternoPorUnidad: 0,
    precargaDeCosto: null,
    guardada: null,
  }
}

/** Cambio de proveedor sobre una fila resuelta por código: pierde el artículo y todo lo que su
 * precarga escribió (importe, descuento e IVA), y conserva Código y Cantidad. Si estaba en bultos
 * también pierde la Cantidad: volver a Unidad sin tocarla convertiría bultos en unidades. Queda lista
 * para una primera consulta contra el proveedor nuevo. */
export function cambiosAlCambiarDeProveedor(l: LineaDeCompraFormulario): Partial<LineaDeCompraFormulario> {
  const cambios: Partial<LineaDeCompraFormulario> = { ...cambiosAlDesresolver(), importe: null, descuentoPorcentaje: null, idAlicuotaIva: '' }
  return l.unidadDeMedida === 'Bulto' ? { ...cambios, cantidad: '' } : cambios
}

/** Editar el código de una fila resuelta por código le saca el artículo (era de OTRO código): el
 * Detalle vuelve a ser editable y la nueva consulta, al salir de la celda, la vuelve a resolver. En
 * una fila cuyo artículo se eligió buscando o se creó con "+", el código es el pendiente de asociar
 * y el artículo se conserva. */
export function cambiosAlEscribirCodigo(l: LineaDeCompraFormulario, codigo: string): Partial<LineaDeCompraFormulario> {
  return l.resueltaPorCodigo ? { ...cambiosAlDesresolver(), codigoProveedor: codigo } : { codigoProveedor: codigo }
}

/** Datos del artículo que una fila reabierta (borrador o recepción de una orden) todavía no trae:
 * las unidades por bulto que habilitan la UM `Bulto`, si controla lote y la alícuota de IVA. Una
 * línea guardada con bultos conserva las suyas, que son las que se pactaron; una alícuota ya
 * cargada, guardada o tipeada, nunca se pisa, y un lote ya inferido no se baja. */
export function completarConArticulo(
  l: LineaDeCompraFormulario,
  articulo: Pick<ArticuloListado, 'unidadesPorBulto' | 'controlaLote' | 'idAlicuotaIva'> & Partial<Pick<ArticuloListado, 'impuestoInterno' | 'costoListaPor'>>,
  modo?: ModoDePreciosDeCompra,
): Partial<LineaDeCompraFormulario> {
  const delArticulo = articulo.unidadesPorBulto !== null && articulo.unidadesPorBulto > 0 ? articulo.unidadesPorBulto : null
  const impuestoInternoPorUnidad = l.impuestoInternoPorUnidad > 0 ? l.impuestoInternoPorUnidad : impuestoInternoPorUnidadDelArticulo(articulo)
  return {
    impuestoInternoPorUnidad,
    unidadesPorBulto: l.unidadesPorBulto ?? delArticulo,
    controlaLote: l.controlaLote || articulo.controlaLote,
    idAlicuotaIva: l.idAlicuotaIva === '' ? articulo.idAlicuotaIva : l.idAlicuotaIva,
    ...cambiosDelInternoDeOrden(l, impuestoInternoPorUnidad, modo),
  }
}

/** El neto de una orden no trae el impuesto interno del artículo. Un comprobante que no discrimina IVA lleva ese impuesto adentro
 * del importe (como el costo de un artículo elegido a mano), así que al llegar el dato se suma, una sola vez. Uno que discrimina lo
 * lleva en su columna y el importe no cambia; de ahí en más `reconvertirImportesPorModo` lo suma o lo quita al cambiar de modo. */
function cambiosDelInternoDeOrden(
  l: LineaDeCompraFormulario,
  impuestoInternoPorUnidad: number,
  modo: ModoDePreciosDeCompra | undefined,
): Partial<LineaDeCompraFormulario> {
  if (!l.internoDeOrdenPendiente || modo === undefined) return {}
  if (modo.discriminaIva || l.importe === null) return { internoDeOrdenPendiente: false }
  const interno = impuestoInternoPorUnidadDeMedida({ ...l, impuestoInternoPorUnidad })
  return { internoDeOrdenPendiente: false, ...(interno > 0 ? { importe: redondearImporte(l.importe + interno, 4), guardada: null } : {}) }
}

// ---- Modo de precios del comprobante ------------------------------------------------------------

/** Importe con IVA a partir del neto, a los 4 decimales de la celda (inversa de `importeSegunModoDePrecios`). */
export function importeConIvaDesdeNeto(neto: number, porcentajeIva: number): number {
  return redondearImporte(productoRedondeado([neto, 100 + porcentajeIva, 0.01], 6), 4)
}

/** Texto de la UM Bulto: `bultos × unidades por bulto = unidades` ("3×12 = 36"); `null` si la fila no cuenta por bulto o la cantidad no es un número. */
export function textoDeBultos(l: Pick<LineaDeCompraFormulario, 'idArticulo' | 'unidadDeMedida' | 'cantidad' | 'unidadesPorBulto'>): string | null {
  if (l.idArticulo === '' || l.unidadDeMedida !== 'Bulto' || l.unidadesPorBulto === null || !(l.unidadesPorBulto > 0)) return null
  const bultos = parsearNumeroDecimal(l.cantidad, { permitirNegativo: true })
  if (bultos === null || bultos === 0) return null
  return `${bultos}×${l.unidadesPorBulto} = ${cantidadDeLinea(0, bultos, l.unidadesPorBulto)}`
}

/** `true` si el importe de la línea trae el IVA: lo trae siempre salvo en un comprobante que discrimina IVA con precios netos. */
function importeTraeIva(modo: ModoDePreciosDeCompra): boolean {
  return !modo.discriminaIva || modo.preciosIncluyenIva
}

/**
 * Cambiar el modo de precios (con IVA incluido, o si el comprobante discrimina IVA) reinterpreta el importe de cada línea sin
 * cambiar lo que cuesta: una línea que todavía tiene el costo precargado del artículo lo vuelve a precargar en el modo nuevo
 * (por bulto, si cuenta por bulto); una con importe tipeado lo convierte con la alícuota de la fila, conservando el costo neto
 * (`× (1 + alícuota)` al pasar a IVA incluido, `÷ (1 + alícuota)` al volver). Una fila sin importe o sin alícuota no cambia.
 */
export function reconvertirImportesPorModo(
  lineas: LineaDeCompraFormulario[],
  antes: ModoDePreciosDeCompra,
  ahora: ModoDePreciosDeCompra,
  porcentajePorAlicuota: Record<number, number>,
): LineaDeCompraFormulario[] {
  const traiaIva = importeTraeIva(antes)
  const traeIva = importeTraeIva(ahora)
  // Un comprobante que no discrimina IVA trae el impuesto interno adentro del importe; uno que sí discrimina lo lleva en su columna.
  if (traiaIva === traeIva && antes.discriminaIva === ahora.discriminaIva) return lineas

  const convertidas = lineas.map((l) => {
    if (l.importe === null) return l
    const cambiaIva = traiaIva !== traeIva
    const porcentaje = l.idAlicuotaIva === '' ? undefined : porcentajePorAlicuota[l.idAlicuotaIva]
    if (cambiaIva && porcentaje === undefined) return l

    if (l.precargaDeCosto !== null) {
      const costo = costoDeArticuloParaCompra(
        l.precargaDeCosto.articulo,
        { delArticulo: l.precargaDeCosto.porcentajeDelArticulo, deLaFila: porcentaje ?? null },
        ahora,
      )
      if (costo !== null) {
        const importe = l.unidadDeMedida === 'Bulto' && tieneBulto(l) ? productoRedondeado([costo.importe, l.unidadesPorBulto as number], 4) : costo.importe
        return { ...l, importe, guardada: null }
      }
    }

    // Importe tipeado: se conserva el costo neto. El impuesto interno va adentro del importe solo si el comprobante no discrimina IVA.
    const interno = impuestoInternoPorUnidadDeMedida(l)
    let importe = l.importe
    if (!antes.discriminaIva && ahora.discriminaIva) importe = redondearImporte(importe - interno, 4)
    if (cambiaIva && porcentaje !== undefined) {
      importe = traeIva ? importeConIvaDesdeNeto(importe, porcentaje) : importeSegunModoDePrecios(importe, porcentaje, ahora)
    }
    if (antes.discriminaIva && !ahora.discriminaIva) importe = redondearImporte(importe + interno, 4)
    return importe === l.importe ? l : { ...l, importe, guardada: null }
  })
  return convertidas.every((l, i) => l === lineas[i]) ? lineas : convertidas
}

/** Modo en el que el servidor guarda el costo de una orden: neto de IVA y antes del descuento. */
export const MODO_NETO_DE_ORDEN: ModoDePreciosDeCompra = { discriminaIva: true, preciosIncluyenIva: false }

/**
 * Las filas que salen de una orden traen el importe neto; el comprobante nuevo las lee en su modo vigente (sin tipo elegido, con
 * IVA incluido). Las lleva a ese modo por el mismo camino que un cambio de modo. Los impuestos internos de la fila son 0 al
 * precargar: los completa el artículo después (`completarConArticulo`), que también los suma al importe si el modo no discrimina IVA.
 */
export function lineasDeOrdenEnModo(
  lineas: LineaDeCompraFormulario[],
  modo: ModoDePreciosDeCompra,
  porcentajePorAlicuota: Record<number, number>,
): LineaDeCompraFormulario[] {
  return reconvertirImportesPorModo(lineas, MODO_NETO_DE_ORDEN, modo, porcentajePorAlicuota)
}

/** Impuestos internos de la línea por cada unidad de su UM (por bulto si cuenta por bulto), sin mirar el modo de precios: 0 si no es de artículo o es negativa. */
function impuestoInternoPorUnidadDeMedida(l: LineaDeCompraFormulario): number {
  if (tipoDeLinea(l) !== 'articulo' || esLineaDeCantidadNegativa(l)) return 0
  if (l.impuestoInterno !== null) {
    const cantidad = numero(l.cantidad)
    return cantidad > 0 ? l.impuestoInterno / cantidad : 0
  }
  return l.impuestoInternoPorUnidad * (l.unidadDeMedida === 'Bulto' && tieneBulto(l) ? (l.unidadesPorBulto as number) : 1)
}
