import type { OrdenDeCompraListada } from '../../api/tipos'
import { formatearImporte } from '../../formato/importes'

export type TipoDeAccionDeOrden = 'editar' | 'ver' | 'recepcion' | 'vincular' | 'repetir' | 'verCompras' | 'anular'

export type AccionDeOrden = {
  tipo: TipoDeAccionDeOrden
  /** Nombre accesible; una acción no disponible lo lleva con el motivo entre paréntesis. */
  etiqueta: string
  /** Tooltip: el nombre corto de la acción, o el motivo cuando no está disponible. */
  tooltip: string
  deshabilitada: boolean
  /** Solo editar y ver: se abren en una pestaña nueva. */
  href: string | null
}

type OrdenParaEtiqueta = Pick<OrdenDeCompraListada, 'id' | 'numero'>

export function etiquetaDeOrden(orden: OrdenParaEtiqueta): string {
  return orden.numero === null ? `#${orden.id}` : String(orden.numero)
}

function accion(
  tipo: TipoDeAccionDeOrden,
  tooltip: string,
  etiqueta: string,
  motivo: string | null,
  href: string | null = null,
): AccionDeOrden {
  return {
    tipo,
    tooltip: motivo ?? tooltip,
    etiqueta: motivo === null ? etiqueta : `${etiqueta} (${motivo})`,
    deshabilitada: motivo !== null,
    href,
  }
}

function motivoDeQueNoSeRecibe(orden: Pick<OrdenDeCompraListada, 'estadoOc'>): string | null {
  if (orden.estadoOc === 'Anulada') return 'Está anulada'
  if (orden.estadoOc === 'Recibida') return 'Ya fue recibida'
  return null
}

// Ligar una compra ya cargada es una recepción más: el servidor la admite solo sobre una orden pendiente.
function motivoDeQueNoSeVincula(orden: Pick<OrdenDeCompraListada, 'estadoOc'>): string | null {
  return motivoDeQueNoSeRecibe(orden) ?? (orden.estadoOc === 'Pendiente' ? null : 'Solo una orden pendiente')
}

function motivoDeQueNoSeAnula(orden: Pick<OrdenDeCompraListada, 'estadoOc'>): string | null {
  if (orden.estadoOc === 'Pendiente') return null
  return orden.estadoOc === 'Anulada' ? 'Ya está anulada' : 'Solo se anula una orden pendiente'
}

/**
 * Acciones de una fila de la grilla de órdenes, en el orden en que se muestran. Se edita solo una pendiente y solo quien
 * escribe; el resto se ve. El segundo lugar es de la recepción (pendiente) o de volver a pedir lo que faltó (parcial), y
 * una orden recibida o anulada lo deja inerte con su motivo. Vincular una compra ya cargada va a continuación y solo se
 * ofrece disponible sobre una pendiente. Quien no escribe solo ve la orden y sus compras: las
 * escrituras son de `GestionDeCatalogo` en el servidor.
 */
export function accionesDeOrden(orden: OrdenDeCompraListada, puedeEscribir: boolean): AccionDeOrden[] {
  const numero = etiquetaDeOrden(orden)
  const href = `/ordenes-compra/${orden.id}`

  const abrir =
    puedeEscribir && orden.estadoOc === 'Pendiente'
      ? accion('editar', 'Editar', `Editar orden ${numero} en una pestaña nueva`, null, href)
      : accion('ver', 'Ver detalle', `Ver orden ${numero} en una pestaña nueva`, null, href)

  const verCompras = accion(
    'verCompras',
    'Ver compras',
    `Ver compras de la orden ${numero}`,
    orden.cantidadDeCompras > 0 ? null : 'Todavía no tiene compras',
  )
  if (!puedeEscribir) return [abrir, verCompras]

  const segundoLugar =
    orden.estadoOc === 'Parcial'
      ? accion('repetir', 'Volver a pedir faltantes', `Volver a pedir los faltantes de la orden ${numero}`, null)
      : accion('recepcion', 'Registrar recepción', `Registrar recepción de la orden ${numero}`, motivoDeQueNoSeRecibe(orden))

  const vincular = accion('vincular', 'Vincular compra', `Vincular compra a la orden ${numero}`, motivoDeQueNoSeVincula(orden))

  return [abrir, segundoLugar, vincular, verCompras, accion('anular', 'Anular', `Anular orden ${numero}`, motivoDeQueNoSeAnula(orden))]
}

/** El reloj junto a la fecha esperada: solo una pendiente que el servidor marca atrasada. */
export function mostrarComoAtrasada(orden: Pick<OrdenDeCompraListada, 'estadoOc' | 'atrasada'>): boolean {
  return orden.estadoOc === 'Pendiente' && orden.atrasada
}

// El servidor usa orden_compra_con_recepciones tanto para una orden que ya no está pendiente como para una pendiente con un
// comprobante en borrador: solo su mensaje distingue la causa.
export function textoDeErrorDeAnulacion(estado: number, mensaje: string): string {
  return estado === 404 ? 'La orden de compra ya no existe.' : mensaje
}

export function textoDeErrorDeFaltantes(estado: number, codigo: string, mensaje: string): string {
  if (estado === 404) return 'La orden de compra ya no existe.'
  if (codigo === 'orden_compra_no_parcial') return 'Solo una orden parcial puede volver a pedirse por lo que le faltó.'
  return mensaje
}

/** Lo que se muestra en "Sin recibir": el importe, o un guion cuando no hay dato o no queda nada por recibir. */
export function textoDeSinRecibir(sinRecibir: number | null): string {
  return sinRecibir !== null && sinRecibir > 0 ? formatearImporte(sinRecibir, { simbolo: true }) : '—'
}
