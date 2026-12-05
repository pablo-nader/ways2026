import type { FiltrosDePagosDeAdministracion } from '../../api/registroDePagos'
import { esPagoOriginadoEnPersonal } from '../../api/registroDePagos'
import type { CategoriaPago, OrigenFondosPago, PagoDeAdministracionListado } from '../../api/tipos'

export const MOTIVO_SE_CORRIGE_DESDE_PERSONAL = 'Se corrige desde Personal'
export const MOTIVO_PERIODO_CONCILIADO = 'Período conciliado'
export const MOTIVO_NO_ES_PAGO_A_PROVEEDOR = 'No es un pago a proveedor'
export const MOTIVO_NADA_SIN_APLICAR = 'No le queda nada sin aplicar'
export const MOTIVO_SIN_COMPRAS = 'No está aplicado a compras'

export const ETIQUETA_DE_CATEGORIA: Record<CategoriaPago, string> = {
  Proveedor: 'Proveedor',
  Sueldos: 'Sueldos',
  Viaticos: 'Viáticos',
  Impuestos: 'Impuestos',
  Servicios: 'Servicios',
  Otros: 'Otros',
}

export const ETIQUETA_DE_ORIGEN: Record<OrigenFondosPago, string> = {
  CajaTurno: 'Caja del turno',
  Tesoreria: 'Caja general',
}

/** Clase de la insignia de cada categoría; sus colores son los tokens `--ws-*` de `.badge` en `componentes.css`. */
export function claseDeChipDeCategoria(categoria: CategoriaPago): string {
  switch (categoria) {
    case 'Proveedor':
      return 'text-bg-primary'
    case 'Sueldos':
      return 'text-bg-success'
    case 'Servicios':
      return 'text-bg-info'
    case 'Impuestos':
      return 'text-bg-warning'
    case 'Viaticos':
    case 'Otros':
      return 'text-bg-secondary'
  }
}

/** Por qué el pago no se corrige desde esta grilla: el de personal se corrige desde Personal y el de un período
 * conciliado no se toca. `null` = se puede editar, aplicar y eliminar. */
export function motivoDeBloqueoDelPago(pago: Pick<PagoDeAdministracionListado, 'idMovimientoPersonal' | 'conciliado'>): string | null {
  if (esPagoOriginadoEnPersonal(pago)) return MOTIVO_SE_CORRIGE_DESDE_PERSONAL
  if (pago.conciliado === true) return MOTIVO_PERIODO_CONCILIADO

  return null
}

export type DestinatarioDelPago = {
  /** `null` cuando el pago no tiene a quién nombrar. */
  texto: string | null
  esPersonal: boolean
}

/** A quién se le pagó: el proveedor, el empleado de un pago de personal o nadie. El nombre de un registro dado de baja
 * llega `null` y se muestra "(no disponible)", la fila nunca desaparece. */
export function destinatarioDelPago(
  pago: Pick<PagoDeAdministracionListado, 'idProveedor' | 'nombreProveedor' | 'idMovimientoPersonal' | 'nombrePersonal'>,
  razonSocialDeProveedor: (idProveedor: number) => string | undefined,
): DestinatarioDelPago {
  if (pago.idProveedor !== null) {
    return { texto: pago.nombreProveedor ?? razonSocialDeProveedor(pago.idProveedor) ?? '(no disponible)', esPersonal: false }
  }
  if (esPagoOriginadoEnPersonal(pago)) {
    return { texto: pago.nombrePersonal ?? '(no disponible)', esPersonal: true }
  }

  return { texto: null, esPersonal: false }
}

/** Línea gris bajo el concepto: a qué compra o a cuántas se aplicó el pago. Vacío si no se aplicó a ninguna. */
export function textoDeAplicacionDelPago(
  pago: Pick<PagoDeAdministracionListado, 'cantidadDeCompras' | 'numeroDeCompraAplicada'>,
): string | null {
  const cantidad = pago.cantidadDeCompras ?? 0
  if (cantidad <= 0) return null
  if (cantidad === 1) return pago.numeroDeCompraAplicada ? `Aplicado a ${pago.numeroDeCompraAplicada}` : 'Aplicado a 1 compra'

  return `Aplicado a ${cantidad} compras`
}

export type EstadoDeAccion = { habilitada: boolean; motivo: string | null }

export type AccionesDelPago = {
  /** Un pago bloqueado se abre en modo lectura ("Ver"). */
  modoLectura: boolean
  /** El motivo del bloqueo, que también explica por qué "Editar" pasó a "Ver". */
  motivoDeBloqueo: string | null
  aplicar: EstadoDeAccion
  verCompras: EstadoDeAccion
  eliminar: EstadoDeAccion
}

const HABILITADA: EstadoDeAccion = { habilitada: true, motivo: null }

function deshabilitada(motivo: string): EstadoDeAccion {
  return { habilitada: false, motivo }
}

/** Qué se puede hacer con un pago y, cuando no, por qué. Solo un pago a proveedor con algo sin aplicar y sin bloqueo se
 * aplica a compras; con una aplicación viva al menos se ven sus compras. */
export function accionesDelPago(
  pago: Pick<
    PagoDeAdministracionListado,
    'categoria' | 'disponible' | 'cantidadDeCompras' | 'idMovimientoPersonal' | 'conciliado'
  >,
): AccionesDelPago {
  const bloqueo = motivoDeBloqueoDelPago(pago)
  const esProveedor = pago.categoria === 'Proveedor'
  const sinAplicar = pago.disponible ?? 0

  return {
    modoLectura: bloqueo !== null,
    motivoDeBloqueo: bloqueo,
    aplicar:
      !esProveedor
        ? deshabilitada(MOTIVO_NO_ES_PAGO_A_PROVEEDOR)
        : bloqueo !== null
          ? deshabilitada(bloqueo)
          : sinAplicar > 0
            ? HABILITADA
            : deshabilitada(MOTIVO_NADA_SIN_APLICAR),
    verCompras: (pago.cantidadDeCompras ?? 0) > 0 ? HABILITADA : deshabilitada(MOTIVO_SIN_COMPRAS),
    eliminar: bloqueo !== null ? deshabilitada(bloqueo) : HABILITADA,
  }
}

/** Qué le pasa a la plata (y a las compras) al eliminar el pago, tal como lo hace el servidor. */
export function efectosDeEliminarPago(
  pago: Pick<PagoDeAdministracionListado, 'origenFondos' | 'cantidadDeCompras'>,
): { cajaYArqueo: string; recuperaSaldoLaCompra: string | null } {
  return {
    cajaYArqueo:
      pago.origenFondos === 'CajaTurno'
        ? 'Vuelve el dinero a la caja del turno y se recalcula su arqueo.'
        : 'Vuelve el dinero a la caja general y se corrige el libro de tesorería.',
    recuperaSaldoLaCompra:
      (pago.cantidadDeCompras ?? 0) > 0 ? 'Las compras a las que estaba aplicado vuelven a tener saldo pendiente.' : null,
  }
}

/** Valor del selector de destinatario: un proveedor y un empleado comparten el control, así que cada uno lleva su prefijo. */
export function valorDeDestinatario(filtros: Pick<FiltrosDePagosDeAdministracion, 'idProveedor' | 'idPersonal'>): string {
  if (filtros.idProveedor !== null) return `proveedor:${filtros.idProveedor}`
  if (filtros.idPersonal !== null) return `personal:${filtros.idPersonal}`

  return ''
}

/** Filtros que corresponden al valor elegido en el selector de destinatario: elegir uno limpia el otro. */
export function filtrosDeDestinatario(valor: string): Pick<FiltrosDePagosDeAdministracion, 'idProveedor' | 'idPersonal'> {
  const [tipo, id] = valor.split(':')
  const numero = Number(id)
  if (!/^\d+$/.test(id ?? '')) return { idProveedor: null, idPersonal: null }
  if (tipo === 'proveedor') return { idProveedor: numero, idPersonal: null }
  if (tipo === 'personal') return { idProveedor: null, idPersonal: numero }

  return { idProveedor: null, idPersonal: null }
}

/** `true` si hay algún filtro de columna en uso: la empresa vive en la cabecera y no cuenta. */
export function hayFiltrosDeColumna(filtros: FiltrosDePagosDeAdministracion, conceptoEscrito: string): boolean {
  return (
    filtros.desde !== '' ||
    filtros.hasta !== '' ||
    filtros.idProveedor !== null ||
    filtros.idPersonal !== null ||
    filtros.categoria !== null ||
    filtros.idMedioPago !== null ||
    filtros.origenFondos !== null ||
    filtros.idPuntoVenta !== null ||
    filtros.concepto.trim() !== '' ||
    conceptoEscrito.trim() !== ''
  )
}
