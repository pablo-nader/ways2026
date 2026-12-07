/**
 * Cliente HTTP + mappers puros del ledger de proveedores (stage-15-cc-proveedores-ledger, Slice 6):
 * estado de cuenta PAGINADO (`GET /api/proveedores/{id}/cuenta-corriente`, design decisión 10) y
 * el ajuste manual (`POST …/ajustes`, `Politicas.SupervisionDeCuentaDeProveedor`). El ajuste manual
 * reusa server-side la MISMA `ReglaDeAjusteDeCuenta.Validar` que la cuenta corriente de clientes
 * (design decisión 13) — este módulo reusa por lo tanto el mirror local ya probado
 * (`validarAjusteLocal`, `saldoResultanteDeAjuste`, `LONGITUD_MINIMA_DETALLE_AJUSTE`) de
 * `./cuentaCorriente` en vez de duplicarlo: es la misma regla, no una prima de forma parecida.
 */
import { api } from './cliente'
import { LONGITUD_MINIMA_DETALLE_AJUSTE, rangoUltimoMes } from './cuentaCorriente'
import { formatearImporte } from '../formato/importes'
import { agregarOrdenAlQuery, type OrdenDeServidor } from './reportes'
import type {
  EtiquetaDeAjuste,
  MovimientoDeCuentaDeProveedor,
  PaginaDeEstadoDeCuentaDeProveedor,
  SolicitudDeAjusteDeProveedor,
} from './tipos'

export { rangoUltimoMes }

// ---- Offset local para desde/hasta (mismo criterio que cuentaCorriente.ts/compras.ts: el
// servidor corre en UTC, `fecha` es `timestamptz`, un `<input type="date">` sin offset se
// interpretaría como UTC — mutation-proof-tests regla 10). Duplicado a propósito: no hay un módulo
// compartido de utilidades de fecha en esta web todavía. -----------------------------------------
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

/** Claves de `orden` que usa la pantalla en `GET …/cuenta-corriente`: una por cada columna de datos de la tabla. El
 * servidor acepta además `importe`. */
export const COLUMNAS_ORDENABLES_DE_CUENTA_DE_PROVEEDOR = [
  'fecha',
  'tipo',
  'referencia',
  'detalle',
  'debe',
  'haber',
  'saldoResultante',
] as const

export type ColumnaOrdenableDeCuentaDeProveedor = (typeof COLUMNAS_ORDENABLES_DE_CUENTA_DE_PROVEEDOR)[number]

export type OrdenDeCuentaDeProveedor = OrdenDeServidor<ColumnaOrdenableDeCuentaDeProveedor>

export function esColumnaOrdenableDeCuentaDeProveedor(columna: string): columna is ColumnaOrdenableDeCuentaDeProveedor {
  return (COLUMNAS_ORDENABLES_DE_CUENTA_DE_PROVEEDOR as readonly string[]).includes(columna)
}

/** Las pastillas de tipo, con las claves que acepta `tipos`. La apertura no tiene pastilla: el servidor la devuelve siempre. */
export const TIPOS_DE_FILTRO = [
  { clave: 'compra', etiqueta: 'Compra', color: 'warning' },
  { clave: 'pago', etiqueta: 'Pago', color: 'success' },
  { clave: 'notaDeCredito', etiqueta: 'Nota de crédito', color: 'info' },
  { clave: 'ajuste', etiqueta: 'Ajuste', color: 'secondary' },
  { clave: 'redondeo', etiqueta: 'Redondeo', color: 'secondary' },
] as const

export type TipoDeFiltro = (typeof TIPOS_DE_FILTRO)[number]['clave']

export type FiltrosDeEstadoDeCuentaDeProveedor = {
  desde: string
  hasta: string
  historico: boolean
  /** Pastillas encendidas. Sin ninguna no hay movimientos que pedir: lo resuelve la pantalla. */
  tipos: readonly TipoDeFiltro[]
  pagina: number
  tamanio: number
}

/** Ventana por defecto de la pantalla — mismo default de último mes que
 * `ServicioDeCuentaCorrienteDeProveedor.ObtenerEstadoDeCuentaAsync` aplica del lado del servidor
 * cuando no llega ningún filtro, precargado acá para que los inputs nunca queden vacíos. */
export function filtrosDeEstadoDeCuentaDeProveedorVacios(): FiltrosDeEstadoDeCuentaDeProveedor {
  const rango = rangoUltimoMes()
  const tipos = TIPOS_DE_FILTRO.map((t) => t.clave)
  return { desde: rango.desde, hasta: rango.hasta, historico: false, tipos, pagina: 1, tamanio: 25 }
}

/** Arma el query string de `GET …/cuenta-corriente` — `historico` gana sobre `desde`/`hasta`
 * (mismo criterio que `ObtenerEstadoDeCuentaAsync`); `pagina`/`tamanio` viajan siempre (design
 * decisión 10, la superficie PAGINADA). */
export function construirQueryEstadoDeCuentaDeProveedor(
  filtros: FiltrosDeEstadoDeCuentaDeProveedor,
  orden: OrdenDeCuentaDeProveedor = null,
): string {
  const parametros = new URLSearchParams()
  if (filtros.historico) {
    parametros.set('historico', 'true')
  } else {
    if (filtros.desde) parametros.set('desde', fechaIsoConOffset(filtros.desde, '00:00:00'))
    if (filtros.hasta) parametros.set('hasta', fechaIsoConOffset(filtros.hasta, '23:59:59.999'))
  }
  // Todos encendidos es lo mismo que omitir `tipos`.
  if (filtros.tipos.length < TIPOS_DE_FILTRO.length) {
    for (const tipo of filtros.tipos) parametros.append('tipos', tipo)
  }
  agregarOrdenAlQuery(parametros, orden)
  parametros.set('pagina', String(filtros.pagina))
  parametros.set('tamanio', String(filtros.tamanio))
  return `?${parametros.toString()}`
}

export const clienteDeCuentaCorrienteDeProveedor = {
  /** `GET /api/proveedores/{id}/cuenta-corriente` — `Politicas.OperacionDePos` (grupo, sin policy
   * apilada): 200 siempre, header + página en un único payload (design decisión 9). */
  obtenerEstado: (idProveedor: number, filtros: FiltrosDeEstadoDeCuentaDeProveedor, orden: OrdenDeCuentaDeProveedor = null) =>
    api.get<PaginaDeEstadoDeCuentaDeProveedor>(
      `/proveedores/${idProveedor}/cuenta-corriente${construirQueryEstadoDeCuentaDeProveedor(filtros, orden)}`,
    ),
  /** `POST /api/proveedores/{id}/cuenta-corriente/ajustes` — TOP-LEVEL, `Politicas.
   * SupervisionDeCuentaDeProveedor` SOLA (design decisión 12): 201 con el movimiento `Ajuste`. Sin
   * turno (design decisión 14 — "provenance, not authority"), a diferencia de un pago. */
  registrarAjuste: (idProveedor: number, solicitud: SolicitudDeAjusteDeProveedor) =>
    api.post<MovimientoDeCuentaDeProveedor>(`/proveedores/${idProveedor}/cuenta-corriente/ajustes`, solicitud),
}

/** Etiqueta de pantalla de un movimiento `Ajuste` por su origen — espejo de
 * `CalculadorDeEstadoDeCuentaDeProveedor.EtiquetarAjuste`, ya resuelto server-side en
 * `m.etiqueta` (el backend reusa el mismo enum `EtiquetaDeAjuste` que la cuenta corriente de
 * clientes, `Contratos.cs`/`ContratosDeProveedor.cs`). Mismas dos etiquetas de pantalla que
 * `etiquetaDeMovimiento` (`cuentaCorriente.ts`). */
export function etiquetarAjuste(etiqueta: EtiquetaDeAjuste | null): string {
  return etiqueta === 'AnulacionContramovimiento' ? 'Contramov. de anulación' : 'Ajuste manual'
}

/** Etiqueta de pantalla de la columna "Tipo" — espejo de `TipoMovimientoCcProveedor`, delegando en
 * `etiquetarAjuste` para distinguir un ajuste manual de un contramovimiento de anulación. Un asiento
 * `Compra` de una nota de crédito se rotula aparte. */
export function etiquetaDeTipoDeMovimiento(
  m: Pick<MovimientoDeCuentaDeProveedor, 'tipo' | 'etiqueta' | 'esNotaDeCredito'>,
): string {
  switch (m.tipo) {
    case 'Apertura':
      return 'Apertura'
    case 'Compra':
      return m.esNotaDeCredito ? 'Nota de crédito' : 'Compra'
    case 'Pago':
      return 'Pago'
    case 'Ajuste':
      return etiquetarAjuste(m.etiqueta)
    case 'Redondeo':
      return 'Redondeo'
  }
}

/** Colores de la insignia de la columna "Tipo", los mismos que su pastilla. */
export function claseDeTipoDeMovimiento(m: Pick<MovimientoDeCuentaDeProveedor, 'tipo' | 'esNotaDeCredito'>): string {
  let color = 'secondary'
  if (m.tipo === 'Compra') color = m.esNotaDeCredito ? 'info' : 'warning'
  if (m.tipo === 'Pago') color = 'success'
  return `bg-${color}-subtle text-${color}-emphasis`
}

/** A dónde lleva el comprobante de una fila: al pago si el movimiento tiene uno (la pantalla de pagos es de Admin), si no
 * a la compra. `null` = sin enlace. */
export function destinoDelComprobante(
  m: Pick<MovimientoDeCuentaDeProveedor, 'comprobante' | 'idGasto' | 'idComprobanteCompra'>,
  puedeAbrirPagos: boolean,
): string | null {
  if (m.comprobante === null) return null
  if (m.idGasto !== null) return puedeAbrirPagos ? `/pagos?id=${m.idGasto}` : null
  return m.idComprobanteCompra === null ? null : `/compras/${m.idComprobanteCompra}`
}

export type AvisoDeMovimiento = { icono: 'reloj' | 'sinAplicar'; texto: string }

/** Lo que queda abierto de una fila: una compra con saldo pendiente o un pago con saldo sin aplicar. */
export function avisoDeMovimiento(
  m: Pick<MovimientoDeCuentaDeProveedor, 'saldoPendienteDeLaCompra' | 'pagoParcialDeLaCompra' | 'disponibleDelPago'>,
): AvisoDeMovimiento | null {
  const moneda = (valor: number) => formatearImporte(valor, { simbolo: true })
  const pendiente = m.saldoPendienteDeLaCompra ?? 0
  if (pendiente > 0) {
    return { icono: 'reloj', texto: m.pagoParcialDeLaCompra ? `Pago parcial · falta ${moneda(pendiente)}` : 'Sin pagar' }
  }
  const disponible = m.disponibleDelPago ?? 0
  return disponible > 0 ? { icono: 'sinAplicar', texto: `Sin aplicar · ${moneda(disponible)}` } : null
}

/** Saldo dicho con su sentido en lugar del signo. */
export function textoDeSaldoConSentido(saldo: number): string {
  if (saldo === 0) return 'En cero'
  return `${formatearImporte(Math.abs(saldo), { simbolo: true })} ${saldo > 0 ? 'a pagar' : 'a favor'}`
}

/** Primer motivo por el que el ajuste no se puede enviar, o `null`. El servidor vuelve a validar. */
export function errorDeAjusteDeProveedor(importe: number | null, detalle: string, fecha: string): string | null {
  if (importe === null || !Number.isFinite(importe) || importe === 0) return 'Ingresá un importe.'
  if (fecha === '') return 'Elegí una fecha de hoy o anterior.'
  if (detalle.trim().length < LONGITUD_MINIMA_DETALLE_AJUSTE) {
    return `Contá el motivo del ajuste (al menos ${LONGITUD_MINIMA_DETALLE_AJUSTE} caracteres).`
  }
  return null
}

/** Columna "Comprobante": el texto que arma el servidor, que es también por el que ordena. */
export function referenciaDeMovimiento(m: Pick<MovimientoDeCuentaDeProveedor, 'comprobante'>): string {
  return m.comprobante ?? '—'
}

/** Un saldo negativo es "saldo a favor" (spec: Anulación decisión — "MAY be negative... MUST NOT
 * be clamped to zero") — nunca un valor recortado a cero. Compartido por la tabla de movimientos y
 * el header de esta pantalla. */
export function esSaldoAFavor(valor: number): boolean {
  return valor < 0
}

/** Importe/detalle → `SolicitudDeAjusteDeProveedor` — recorta el detalle (mismo criterio que
 * `aSolicitudDeAjuste`, `cuentaCorriente.ts`; el servidor también lo recorta, esto es solo para
 * que el `POST` viaje ya prolijo). */
export function aSolicitudDeAjusteDeProveedor(
  idPuntoVenta: number,
  importe: number,
  detalle: string,
  fecha?: string,
): SolicitudDeAjusteDeProveedor {
  return { idPuntoVenta, importe, detalle: detalle.trim(), ...(fecha ? { fecha } : {}) }
}

/** La compra que se puede pagar desde una fila del ledger: solo una fila de tipo `compra` cuya
 * compra todavía tiene saldo pendiente. El resto de las filas (pagos, ajustes, apertura, o una compra
 * ya saldada o anulada) no ofrecen pago. */
export function compraPagableDelMovimiento(
  m: Pick<MovimientoDeCuentaDeProveedor, 'tipo' | 'idComprobanteCompra' | 'saldoPendienteDeLaCompra'>,
): { idCompra: number; saldoPendiente: number } | null {
  if (m.tipo !== 'Compra' || m.idComprobanteCompra === null || m.saldoPendienteDeLaCompra === null) return null
  return m.saldoPendienteDeLaCompra > 0
    ? { idCompra: m.idComprobanteCompra, saldoPendiente: m.saldoPendienteDeLaCompra }
    : null
}
