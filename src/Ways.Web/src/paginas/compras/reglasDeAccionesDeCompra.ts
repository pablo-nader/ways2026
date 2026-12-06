import { esNotaDeCredito } from '../../api/compras'
import type { CompraListada, TipoComprobanteListado } from '../../api/tipos'
import { formatearImporte } from '../../formato/importes'

export type TipoDeAccionDeCompra = 'editar' | 'ver' | 'pagar' | 'aplicar' | 'verPagos' | 'anular'

export type AccionDeCompra = {
  tipo: TipoDeAccionDeCompra
  /** Nombre accesible; una acción no disponible lo lleva con el motivo entre paréntesis. */
  etiqueta: string
  /** Tooltip: el nombre corto de la acción, o el motivo cuando no está disponible. */
  tooltip: string
  deshabilitada: boolean
  /** Solo editar y ver: se abren en una pestaña nueva. */
  href: string | null
}

export function etiquetaDeCompra(compra: Pick<CompraListada, 'id' | 'numeroExterno'>): string {
  return compra.numeroExterno ?? `#${compra.id}`
}

/** Se edita un borrador o una confirmada que no es nota de crédito, y solo quien escribe; el resto, solo se ve. */
export function sePuedeEditarLaCompra(
  compra: Pick<CompraListada, 'estado'>,
  notaDeCredito: boolean,
  puedeEscribir: boolean,
): boolean {
  if (!puedeEscribir) return false
  return compra.estado === 'Borrador' || (compra.estado === 'Confirmada' && !notaDeCredito)
}

/** `true` si la compra se puede pagar con ese saldo: confirmada, no es nota de crédito y queda algo por pagar. */
export function sePuedePagarConSaldo(compra: CompraListada, notaDeCredito: boolean, saldoPendiente: number): boolean {
  return motivoDeQueNoSePaga({ ...compra, saldoPendiente }, notaDeCredito) === null
}

function motivoDeQueNoSePaga(compra: Pick<CompraListada, 'estado' | 'saldoPendiente'>, notaDeCredito: boolean): string | null {
  if (compra.estado === 'Anulada') return 'No se puede pagar: está anulada'
  if (compra.estado === 'Borrador') return 'Confirmá la compra para pagarla'
  if (notaDeCredito) return 'Una nota de crédito no se paga'
  if (compra.saldoPendiente <= 0) return 'No tiene saldo pendiente'
  return null
}

function motivoDeQueNoSeAnula(compra: Pick<CompraListada, 'estado'>): string | null {
  if (compra.estado === 'Anulada') return 'Ya está anulada'
  if (compra.estado === 'Borrador') return 'Un borrador no se anula: se descarta desde el detalle'
  return null
}

function accion(
  tipo: TipoDeAccionDeCompra,
  tooltip: string,
  etiqueta: string,
  motivo: string | null,
  href: string | null = null,
): AccionDeCompra {
  return {
    tipo,
    tooltip: motivo ?? tooltip,
    etiqueta: motivo === null ? etiqueta : `${etiqueta} (${motivo})`,
    deshabilitada: motivo !== null,
    href,
  }
}

/**
 * Acciones de una fila de la grilla de compras, en el orden en que se muestran. Quien no escribe solo ve la compra: el
 * listado de pagos y las escrituras son de `GestionDeCatalogo` en el servidor. "Ver pagos" se habilita si la compra
 * tiene alguna aplicación viva de pago (`cantidadDePagos`), que es lo que lista `GET /api/compras/{id}/pagos`.
 */
export function accionesDeCompra(
  compra: CompraListada,
  tipoDeLaCompra: TipoComprobanteListado | null,
  puedeEscribir: boolean,
): AccionDeCompra[] {
  const numero = etiquetaDeCompra(compra)
  const notaDeCredito = esNotaDeCredito(tipoDeLaCompra)
  const href = `/compras/${compra.id}`

  const abrir = sePuedeEditarLaCompra(compra, notaDeCredito, puedeEscribir)
    ? accion('editar', 'Editar', `Editar compra ${numero} en una pestaña nueva`, null, href)
    : accion('ver', 'Ver detalle', `Ver compra ${numero} en una pestaña nueva`, null, href)
  if (!puedeEscribir) return [abrir]

  // Solo una nota de crédito confirmada aplica su crédito a facturas del proveedor.
  const aplicar =
    notaDeCredito && compra.estado === 'Confirmada'
      ? [accion('aplicar', 'Aplicar a facturas', `Aplicar a facturas la nota de crédito ${numero}`, null)]
      : []

  return [
    abrir,
    accion('pagar', 'Pagar', `Pagar compra ${numero}`, motivoDeQueNoSePaga(compra, notaDeCredito)),
    ...aplicar,
    accion(
      'verPagos',
      'Ver pagos',
      `Ver pagos de la compra ${numero}`,
      compra.cantidadDePagos > 0 ? null : 'Todavía no tiene pagos',
    ),
    accion('anular', 'Anular', `Anular compra ${numero}`, motivoDeQueNoSeAnula(compra)),
  ]
}

export type TipoDeAccionDeCabecera = 'verPagos' | 'editar' | 'anular' | 'pagar' | 'aplicar'

export type AccionDeCabeceraDeCompra = Omit<AccionDeCompra, 'tipo' | 'href'> & { tipo: TipoDeAccionDeCabecera }

type CompraDeCabecera = Pick<CompraListada, 'estado' | 'saldoPendiente' | 'cantidadDePagos'>

function accionDeCabecera(tipo: TipoDeAccionDeCabecera, tooltip: string, etiqueta: string, motivo: string | null): AccionDeCabeceraDeCompra {
  const { href: _sinEnlace, ...resto } = accion(tipo, tooltip, etiqueta, motivo)
  return { ...resto, tipo }
}

/**
 * Acciones de la cabecera del editor de una compra confirmada, con las mismas reglas y los mismos motivos que las de la
 * grilla; editar se hace en el lugar, así que no lleva enlace. Una compra que no está confirmada, o quien no escribe, no
 * tiene acciones acá (un borrador tiene las suyas en el formulario).
 */
export function accionesDeCabeceraDeCompra(
  compra: CompraDeCabecera,
  tipoDeLaCompra: TipoComprobanteListado | null,
  puedeEscribir: boolean,
): AccionDeCabeceraDeCompra[] {
  if (!puedeEscribir || compra.estado !== 'Confirmada') return []

  const notaDeCredito = esNotaDeCredito(tipoDeLaCompra)
  return [
    accionDeCabecera('verPagos', 'Ver pagos', 'Ver pagos de la compra', compra.cantidadDePagos > 0 ? null : 'Todavía no tiene pagos'),
    accionDeCabecera('editar', 'Editar', 'Editar compra', notaDeCredito ? 'Una nota de crédito no se edita' : null),
    accionDeCabecera('anular', 'Anular', 'Anular compra', motivoDeQueNoSeAnula(compra)),
    accionDeCabecera('pagar', 'Pagar', 'Pagar compra', motivoDeQueNoSePaga(compra, notaDeCredito)),
    ...(notaDeCredito ? [accionDeCabecera('aplicar', 'Aplicar a facturas', 'Aplicar a facturas', null)] : []),
  ]
}

/** Lo que se muestra en la columna "Pendiente": el importe, o un guion cuando no queda nada por pagar. */
export function textoDePendiente(saldoPendiente: number): string {
  return saldoPendiente > 0 ? formatearImporte(saldoPendiente, { simbolo: true }) : '—'
}

/** Línea del modal de anulación sobre los pagos ya aplicados: no se revierten, quedan como saldo a favor del proveedor.
 * `null` si no hay pagos. `cantidad` desconocida (el detalle de la compra no la trae) usa un texto sin cifra: su `pagado`
 * suma también lo perdonado por redondeo, así que un importe ahí diría otra cosa que el listado para la misma compra. */
export function textoDePagosDeLaAnulacion(cantidad: number | null, importe: number): string | null {
  if (cantidad === 0 || (cantidad === null && importe <= 0)) return null
  if (cantidad === null) return 'Los pagos aplicados no se revierten: quedan como saldo a favor del proveedor.'
  const monto = formatearImporte(importe, { simbolo: true })
  return cantidad === 1
    ? `El pago aplicado (${monto}) no se revierte: queda como saldo a favor del proveedor.`
    : `Los ${cantidad} pagos aplicados (${monto}) no se revierten: quedan como saldo a favor del proveedor.`
}

/** Aviso al anular: con pagos aplicados, dice que quedaron a cuenta del proveedor. */
export function avisoDeAnulacion(cantidadDePagos: number): string {
  if (cantidadDePagos === 0) return 'Compra anulada.'
  return cantidadDePagos === 1
    ? 'Compra anulada. El pago quedó a cuenta del proveedor.'
    : `Compra anulada. Los ${cantidadDePagos} pagos quedaron a cuenta del proveedor.`
}
