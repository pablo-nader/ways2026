import { ErrorApi } from '../api/cliente'
import type { AltaProveedorConPedidos, PedidosDeProveedor, ProveedorConPedidos } from '../api/proveedores'
import { parsearNumeroDecimal } from '../formato/numeros'
import { mismosPedidos, PEDIDOS_INICIALES, pedidosParaGuardar } from './proveedores/pedidosDeProveedor'

/** Estado del formulario del ABM de proveedores: texto para los campos libres, `''` para los
 * numéricos vacíos. `aAlta` lo convierte al cuerpo del request (vacío → `null`). */
export type Formulario = {
  id: number | null
  razonSocial: string
  nombreFantasia: string
  cuit: string
  idCondicionFiscal: number | ''
  domicilio: string
  telefono: string
  email: string
  vendedor: string
  celularVendedor: string
  supervisor: string
  celularSupervisor: string
  margen: string
  observaciones: string
  activo: boolean
  percibeIibb: boolean
  percibeIva: boolean
  preciosIncluyenIva: boolean
  /** Empresa de la fila que se edita; null en un alta y en un proveedor de todo el tenant. */
  idEmpresa: number | null
  /** CUIT con el que se abrió la edición: mientras no cambie, no se valida. */
  cuitGuardado: string | null
  pedidos: PedidosDeProveedor
  /** Pedidos con los que se abrió la edición; `null` en un alta. */
  pedidosGuardados: PedidosDeProveedor | null
}

export function formularioVacio(): Formulario {
  return {
    id: null,
    razonSocial: '',
    nombreFantasia: '',
    cuit: '',
    idCondicionFiscal: '',
    domicilio: '',
    telefono: '',
    email: '',
    vendedor: '',
    celularVendedor: '',
    supervisor: '',
    celularSupervisor: '',
    margen: '',
    observaciones: '',
    activo: true,
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
    idEmpresa: null,
    cuitGuardado: null,
    pedidos: PEDIDOS_INICIALES,
    pedidosGuardados: null,
  }
}

export function aFormulario(p: ProveedorConPedidos): Formulario {
  return {
    id: p.id,
    razonSocial: p.razonSocial,
    nombreFantasia: p.nombreFantasia ?? '',
    cuit: p.cuit ?? '',
    idCondicionFiscal: p.idCondicionFiscal,
    domicilio: p.domicilio ?? '',
    telefono: p.telefono ?? '',
    email: p.email ?? '',
    vendedor: p.vendedor ?? '',
    celularVendedor: p.celularVendedor ?? '',
    supervisor: p.supervisor ?? '',
    celularSupervisor: p.celularSupervisor ?? '',
    margen: p.margen === null ? '' : String(p.margen),
    observaciones: p.observaciones ?? '',
    activo: p.activo,
    percibeIibb: p.percibeIibb,
    percibeIva: p.percibeIva,
    preciosIncluyenIva: p.preciosIncluyenIva,
    idEmpresa: p.idEmpresa,
    cuitGuardado: p.cuit,
    pedidos: p.pedidos,
    pedidosGuardados: p.pedidos,
  }
}

function aVacioNulo(valor: string): string | null {
  const limpio = valor.trim()
  return limpio === '' ? null : limpio
}

/** En una edición que no tocó los pedidos, `pedidos` se omite: el servidor conserva los guardados, que pueden ser más
 * nuevos que la fila con la que se abrió el formulario. */
export function aAlta(f: Formulario): AltaProveedorConPedidos {
  const sinCambiosEnPedidos = f.pedidosGuardados !== null && mismosPedidos(f.pedidos, f.pedidosGuardados)

  return {
    razonSocial: f.razonSocial.trim(),
    nombreFantasia: aVacioNulo(f.nombreFantasia),
    cuit: aVacioNulo(f.cuit),
    idCondicionFiscal: f.idCondicionFiscal === '' ? 0 : f.idCondicionFiscal,
    domicilio: aVacioNulo(f.domicilio),
    telefono: aVacioNulo(f.telefono),
    email: aVacioNulo(f.email),
    vendedor: aVacioNulo(f.vendedor),
    celularVendedor: aVacioNulo(f.celularVendedor),
    supervisor: aVacioNulo(f.supervisor),
    celularSupervisor: aVacioNulo(f.celularSupervisor),
    margen: parsearNumeroDecimal(f.margen),
    observaciones: aVacioNulo(f.observaciones),
    idEmpresa: f.idEmpresa,
    activo: f.activo,
    percibeIibb: f.percibeIibb,
    percibeIva: f.percibeIva,
    preciosIncluyenIva: f.preciosIncluyenIva,
    ...(sinCambiosEnPedidos ? {} : { pedidos: pedidosParaGuardar(f.pedidos) }),
  }
}

/** Rechazo de un guardado y la parte del formulario junto a la que se muestra (`null`: arriba de todo). */
export type ErrorDeProveedor = { campo: 'cuit' | 'pedidos' | null; mensaje: string }

const CAMPO_POR_CODIGO: Record<string, ErrorDeProveedor['campo']> = {
  cuit_invalido: 'cuit',
  cuit_duplicado: 'cuit',
  cuit_muy_largo: 'cuit',
  dias_pedido_requeridos: 'pedidos',
  dias_pedido_no_corresponden: 'pedidos',
  dia_pedido_repetido: 'pedidos',
  dia_invalido: 'pedidos',
  demora_entrega_invalida: 'pedidos',
  entrega_en_compra_personal: 'pedidos',
}

export function errorAlGuardarProveedor(e: unknown): ErrorDeProveedor {
  if (!(e instanceof ErrorApi)) return { campo: null, mensaje: 'No se pudo guardar.' }

  return { campo: CAMPO_POR_CODIGO[e.codigo] ?? null, mensaje: e.message }
}
