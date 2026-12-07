import type { OpcionDeProveedorDeCompra } from '../../api/proveedores'
import type { TipoComprobanteListado } from '../../api/tipos'

export const MENSAJE_PROVEEDOR_SIN_DATOS_FISCALES =
  'Este comprobante necesita la razón social y el CUIT del proveedor, y todavía no están completos.'

/** "Percibe IVA", "Percibe IIBB" o "Percibe IVA / Percibe IIBB"; `null` si no percibe ninguno. */
export function textoDePercepcionesDelProveedor(
  proveedor: Pick<OpcionDeProveedorDeCompra, 'percibeIva' | 'percibeIibb'> | null,
): string | null {
  if (proveedor === null) return null
  const partes = [proveedor.percibeIva ? 'Percibe IVA' : null, proveedor.percibeIibb ? 'Percibe IIBB' : null].filter(
    (p): p is string => p !== null,
  )
  return partes.length === 0 ? null : partes.join(' / ')
}

/** Lo que ofrece el selector: los activos y, aunque esté inactivo, el proveedor ya elegido (una compra existente lo conserva). */
export function proveedoresOfrecidos(
  opciones: OpcionDeProveedorDeCompra[],
  idElegido: number | '',
): OpcionDeProveedorDeCompra[] {
  return opciones.filter((p) => p.activo || p.id === idElegido)
}

/** Un comprobante que registra libro IVA (factura y nota de crédito) exige los datos fiscales del proveedor; un remito, no. */
export function faltanDatosFiscalesDelProveedor(
  tipo: Pick<TipoComprobanteListado, 'registraLibroIva'> | null,
  proveedor: Pick<OpcionDeProveedorDeCompra, 'tieneDatosFiscales'> | null,
): boolean {
  return tipo !== null && tipo.registraLibroIva && proveedor !== null && !proveedor.tieneDatosFiscales
}
