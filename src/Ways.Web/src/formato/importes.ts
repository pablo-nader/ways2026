/**
 * Formateo y parseo de importes (dinero). La salida de `formatearImporte` es es-AR: "." separador
 * de miles (SIEMPRE visible, incluso con 4 dígitos: "1.234", nunca "1234"), "," separador decimal.
 * Al tipear, en cambio, "." y "," valen igual como decimal (ver `parsearImporte`).
 *
 * Implementación propia (sin depender de `Intl.NumberFormat`): distintos motores ICU
 * (Node/jsdom en los tests vs. WebView2 en el instalador de escritorio) difieren en si
 * agrupan un número de 4 dígitos (`minimumGroupingDigits` de la locale `es`/`es-AR`), así
 * que el agrupado se arma con un regex determinístico en vez de `useGrouping: 'always'`.
 */

const PATRON_IMPORTE_UN_SEPARADOR = /^-?\d+([.,]\d+)?$/
const PATRON_IMPORTE_FORMATEADO = /^-?\d{1,3}(\.\d{3})+,\d+$/

/** Inserta "." cada 3 dígitos desde la derecha. Determinístico, no depende de ICU. */
function agruparMiles(digitos: string): string {
  return digitos.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/**
 * Importes con magnitud mayor a esto NO están soportados: más allá de este límite el propio
 * `number` de JS ya puede haber perdido precisión en su representación binaria antes de llegar
 * acá (no hay redondeo que reconstruya un dígito que el `double` nunca guardó). El límite es
 * `Number.MAX_SAFE_INTEGER` en la unidad de `decimales` (ej. con 2 decimales, ~9×10^13).
 */
export const LIMITE_IMPORTE_SOPORTADO = Number.MAX_SAFE_INTEGER

/** `true` si `valor` cae dentro del rango en el que `redondearImporte`/`formatearImporte`
 * garantizan precisión exacta (ver `LIMITE_IMPORTE_SOPORTADO`). */
export function estaEnRangoSoportado(valor: number, decimales = 2): boolean {
  return Number.isFinite(valor) && Math.abs(valor) <= LIMITE_IMPORTE_SOPORTADO / 10 ** decimales
}

/**
 * Redondea "half away from zero" a `decimales` dígitos operando sobre la representación
 * decimal EXACTA de `valor` (`Math.abs(valor).toString()` — JS garantiza que es la cadena más
 * corta que hace round-trip al mismo `double`, sin notación exponencial por debajo de 1e21,
 * rango muy por encima de `LIMITE_IMPORTE_SOPORTADO`), en vez de escalar multiplicando por
 * `10**decimales`: un factor multiplicativo (ej. el `(1 + Number.EPSILON)` de una versión
 * anterior) corrige el ruido de `1.005 * 100` pero DESBORDA en magnitudes grandes — con
 * `valor = 1e14`, `1e14 * 100 * (1 + Number.EPSILON)` ya no es `1e16` sino `1e16 + 2`, un error
 * que crece con la magnitud en vez de quedar acotado. Al decidir el redondeo mirando un único
 * dígito decimal (el primero descartado: `>=5` redondea afuera, `<5` trunca — para
 * "half away from zero" los dígitos siguientes nunca cambian esa decisión) el resultado es
 * exacto para cualquier magnitud representable sin notación exponencial.
 * Devuelve la magnitud ya escalada a entero (unidad = 10^-decimales) y su signo.
 */
function redondearAUnidadEntera(valor: number, decimales: number): { signo: -1 | 1; escalado: number } {
  const signo: -1 | 1 = valor < 0 ? -1 : 1
  const absoluto = Math.abs(valor)
  const factor = 10 ** decimales

  if (!Number.isFinite(absoluto)) {
    return { signo, escalado: Number.NaN }
  }

  const texto = absoluto.toString()
  if (texto.includes('e') || texto.includes('E')) {
    // Fuera del rango donde `toString` da notación decimal plana (|valor| >= 1e21): muy por
    // encima de `LIMITE_IMPORTE_SOPORTADO` para cualquier `decimales` razonable — no hay
    // representación exacta posible, se devuelve el mejor esfuerzo sin desbordar.
    return { signo, escalado: Math.round(absoluto * factor) }
  }

  const [enteroTexto, fraccionCruda = ''] = texto.split('.')
  const fraccionTexto = fraccionCruda.padEnd(decimales + 1, '0')
  const digitoDecisor = fraccionTexto.charCodeAt(decimales) - 48 // '0'.charCodeAt(0) === 48

  let entero = BigInt(enteroTexto)
  let decimalesBig = decimales === 0 ? 0n : BigInt(fraccionTexto.slice(0, decimales))

  if (digitoDecisor >= 5) {
    decimalesBig += 1n
    const factorBig = BigInt(factor)
    if (decimalesBig >= factorBig) {
      decimalesBig -= factorBig
      entero += 1n
    }
  }

  const escalado = Number(entero) * factor + Number(decimalesBig)
  return { signo, escalado }
}

/**
 * Redondea un importe "half away from zero" a `decimales` dígitos y devuelve el NÚMERO final
 * (no un texto) — es la única fuente de verdad de qué valor "final" representa un importe: la
 * usan tanto `formatearImporte` (para lo que se muestra) como `CampoImporte` (para lo que emite
 * por `onChange`), así ninguno de los dos puede quedar desincronizado del otro. `NaN`/valores no
 * finitos devuelven `NaN`.
 */
export function redondearImporte(valor: number, decimales = 2): number {
  if (Number.isNaN(valor)) return Number.NaN
  const { signo, escalado } = redondearAUnidadEntera(valor, decimales)
  if (Number.isNaN(escalado)) return Number.NaN
  const factor = 10 ** decimales
  return escalado === 0 ? 0 : (signo * escalado) / factor
}

const PATRON_DE_NUMERO_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i

/**
 * Valor decimal EXACTO de un `number` (`mantisa × 10^-escala`), tomado de su cadena más corta
 * que hace round-trip: la misma que `JSON.stringify` manda al servidor y que este lee como
 * `decimal`. Cubre la notación exponencial (`5e-7`), que `toString` usa por debajo de 1e-6.
 */
function aDecimalExacto(valor: number): { mantisa: bigint; escala: number } {
  // El único llamador descarta los no finitos, y `String` de un finito siempre encaja en el patrón.
  const [, signo, enteros, fraccion = '', exponente = '0'] = PATRON_DE_NUMERO_DECIMAL.exec(String(valor))!
  return { mantisa: BigInt(`${signo}${enteros}${fraccion}`), escala: fraccion.length - Number(exponente) }
}

/**
 * Producto de `factores` calculado con aritmética decimal exacta y redondeado "half away from
 * zero" a `decimales` dígitos, como hace el servidor con `decimal`. Multiplicar `number`s y
 * recién después redondear pierde los empates: `0,7 × 1,15` es 0,805 exacto (sube a 0,81) pero
 * en punto flotante da `0.8049999999999999` y redondea a 0,80. Cada factor entra por su
 * representación decimal más corta (cualquier cantidad de decimales) y se multiplica en
 * enteros, así que un porcentaje se pasa como factor (`neto × porcentaje × 0.01`), no dividido.
 * `NaN` si algún factor no es finito. Nunca devuelve `-0`.
 */
export function productoRedondeado(factores: readonly number[], decimales = 2): number {
  if (!factores.every(Number.isFinite)) return Number.NaN
  let mantisa = 1n
  let escala = 0
  for (const factor of factores) {
    const decimal = aDecimalExacto(factor)
    mantisa *= decimal.mantisa
    escala += decimal.escala
  }

  return redondearMantisa(mantisa, escala, decimales)
}

/** Redondea half-away-from-zero el decimal exacto `mantisa × 10^-escala` a `decimales` dígitos. */
function redondearMantisa(mantisa: bigint, escala: number, decimales: number): number {
  const exceso = escala - decimales
  if (exceso <= 0) return Number(mantisa * 10n ** BigInt(-exceso)) / 10 ** decimales

  const divisor = 10n ** BigInt(exceso)
  const magnitud = mantisa < 0n ? -mantisa : mantisa
  let cociente = magnitud / divisor
  if ((magnitud % divisor) * 2n >= divisor) cociente += 1n
  return Number(mantisa < 0n ? -cociente : cociente) / 10 ** decimales
}

/**
 * Los importes de venta calculados (líneas, ajustes, totales) son pesos enteros, igual que en el
 * servidor (`RedondeoDePeso`): half-away-from-zero al peso. Las tres funciones son la forma de
 * pedir ese redondeo; compras, costos y el desglose fiscal siguen usando centavos.
 */
export function redondearAPeso(valor: number): number {
  return redondearImporte(valor, 0)
}

export function productoAPeso(factores: readonly number[]): number {
  return productoRedondeado(factores, 0)
}

/**
 * `factor × (minuendo − sustraendo)` con aritmética decimal exacta, redondeado al peso. Es el neto
 * de una línea (`cantidad × (precio − descuento unitario)`): la resta en punto flotante
 * (`1166.66` menos algo) mete ruido de último dígito que, sobre un empate exacto, decide el
 * redondeo para el lado equivocado. `NaN` si algún operando no es finito.
 */
export function productoDeDiferenciaAPeso(factor: number, minuendo: number, sustraendo: number): number {
  if (![factor, minuendo, sustraendo].every(Number.isFinite)) return Number.NaN
  const a = aDecimalExacto(minuendo)
  const b = aDecimalExacto(sustraendo)
  const escalaComun = Math.max(a.escala, b.escala)
  const diferencia = a.mantisa * 10n ** BigInt(escalaComun - a.escala) - b.mantisa * 10n ** BigInt(escalaComun - b.escala)
  const multiplicador = aDecimalExacto(factor)
  return redondearMantisa(diferencia * multiplicador.mantisa, escalaComun + multiplicador.escala, 0)
}

/**
 * `(a − b) × (c − d)` con aritmética decimal exacta, redondeado al peso: el neto de las unidades
 * que un combo no consumió (`(cantidad − consumidas) × (precio − descuento unitario)`). `NaN` si
 * algún operando no es finito.
 */
export function productoDeDiferenciasAPeso(a: number, b: number, c: number, d: number): number {
  if (![a, b, c, d].every(Number.isFinite)) return Number.NaN
  const primera = diferenciaExacta(a, b)
  const segunda = diferenciaExacta(c, d)
  return redondearMantisa(primera.mantisa * segunda.mantisa, primera.escala + segunda.escala, 0)
}

/**
 * `factor × precio − importe` con aritmética decimal exacta, redondeado al peso: la parte de un
 * combo (importe de lista de las unidades consumidas menos su ahorro). `NaN` si algún operando no
 * es finito.
 */
export function diferenciaDeProductoAPeso(factor: number, precio: number, importe: number): number {
  if (![factor, precio, importe].every(Number.isFinite)) return Number.NaN
  const f = aDecimalExacto(factor)
  const p = aDecimalExacto(precio)
  const i = aDecimalExacto(importe)
  const escalaDelProducto = f.escala + p.escala
  const escala = Math.max(escalaDelProducto, i.escala)
  const producto = f.mantisa * p.mantisa * 10n ** BigInt(escala - escalaDelProducto)
  return redondearMantisa(producto - i.mantisa * 10n ** BigInt(escala - i.escala), escala, 0)
}

/**
 * Producto de `factores` con aritmética decimal exacta, redondeado HACIA ARRIBA al peso entero: el piso de costo de una
 * línea (`cantidad × precio mínimo`), que el servidor redondea con `Math.Ceiling` para que el redondeo nunca deje el total
 * por debajo. `NaN` si algún factor no es finito.
 */
export function productoAlPesoHaciaArriba(factores: readonly number[]): number {
  if (!factores.every(Number.isFinite)) return Number.NaN
  let mantisa = 1n
  let escala = 0
  for (const factor of factores) {
    const decimal = aDecimalExacto(factor)
    mantisa *= decimal.mantisa
    escala += decimal.escala
  }
  if (escala <= 0) return Number(mantisa * 10n ** BigInt(-escala))

  const divisor = 10n ** BigInt(escala)
  const cociente = mantisa / divisor
  return Number(mantisa > 0n && mantisa % divisor !== 0n ? cociente + 1n : cociente)
}

function diferenciaExacta(minuendo: number, sustraendo: number): { mantisa: bigint; escala: number } {
  const a = aDecimalExacto(minuendo)
  const b = aDecimalExacto(sustraendo)
  const escala = Math.max(a.escala, b.escala)
  return { mantisa: a.mantisa * 10n ** BigInt(escala - a.escala) - b.mantisa * 10n ** BigInt(escala - b.escala), escala }
}

export interface OpcionesFormatearImporte {
  /** Antepone "$ " al resultado. Default `false`. */
  simbolo?: boolean
  /** Cantidad de decimales. Default `2`. */
  decimales?: number
}

/**
 * Formatea un importe. `null`/`undefined`/`NaN` devuelven `—` (convención del resto de la
 * app para "sin dato"). El signo se omite si el valor redondeado da exactamente cero
 * (evita mostrar "-0,00").
 */
export function formatearImporte(valor: number | null | undefined, opciones: OpcionesFormatearImporte = {}): string {
  const { simbolo = false, decimales = 2 } = opciones
  if (valor === null || valor === undefined || !Number.isFinite(valor)) {
    return '—'
  }

  const { signo, escalado } = redondearAUnidadEntera(valor, decimales)
  const factor = 10 ** decimales
  const parteEntera = Math.floor(escalado / factor)
  const parteDecimal = escalado - parteEntera * factor

  const enteros = agruparMiles(String(parteEntera))
  const decimalesTexto = decimales > 0 ? ',' + String(parteDecimal).padStart(decimales, '0') : ''
  const signoTexto = signo === -1 && escalado !== 0 ? '-' : ''
  const numero = `${enteros}${decimalesTexto}`

  return `${signoTexto}${simbolo ? '$ ' : ''}${numero}`
}

/**
 * Igual que `formatearImporte`, pero un importe positivo lleva "+" delante ("+$ 15,00") para
 * mostrar un ajuste con signo; el negativo ya lleva "-" y el cero (o lo que redondea a cero) no
 * lleva ninguno. `null`/`undefined`/`NaN` devuelven `—`.
 */
export function formatearImporteConSigno(valor: number | null | undefined, opciones: OpcionesFormatearImporte = {}): string {
  const texto = formatearImporte(valor, opciones)
  if (valor === null || valor === undefined || !Number.isFinite(valor)) return texto
  return redondearImporte(valor, opciones.decimales ?? 2) > 0 ? `+${texto}` : texto
}

/**
 * Parsea un texto de importe. Con un solo tipo de separador, que aparece una única vez, ese
 * separador es el decimal, sea "." o "," ("1.5", "1,5" y "1.500" valen 1,5). Con "." y ","
 * juntos rige el formato es-AR que produce `formatearImporte`: "." de miles en grupos completos
 * de 3 dígitos y una única "," decimal ("1.234,56"). El mismo separador repetido ("1.234.567",
 * "1,2,3") es inválido. Tolera un símbolo "$" y espacios, que se descartan antes de validar.
 * Devuelve `null` ante cualquier entrada inválida o vacía.
 */
export function parsearImporte(texto: string | null | undefined): number | null {
  if (texto === null || texto === undefined) {
    return null
  }

  const limpio = texto.trim().replace(/\$/g, '').replace(/\s/g, '')
  if (limpio === '') {
    return null
  }

  let normalizado: string
  if (PATRON_IMPORTE_UN_SEPARADOR.test(limpio)) {
    normalizado = limpio.replace(',', '.')
  } else if (PATRON_IMPORTE_FORMATEADO.test(limpio)) {
    normalizado = limpio.replace(/\./g, '').replace(',', '.')
  } else {
    return null
  }

  const valor = Number.parseFloat(normalizado)
  if (Number.isNaN(valor)) {
    return null
  }

  return valor === 0 ? 0 : valor
}
