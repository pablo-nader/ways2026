/**
 * Cliente de proveedores (stage-2-clientes-proveedores): ABM dedicado, no la máquina genérica
 * de catálogos (design decision 1) — mismo shape que `clientes.ts`.
 */
import { api } from './cliente'
import { construirQueryDePadron, type ConsultaDePadron } from './padron'
import type { AltaProveedor, EdicionProveedor, OpcionDeProveedor, PaginaDe, ProveedorListado } from './tipos'

/** Día de pedido y día de entrega, ISO: 1 = lunes … 7 = domingo. La entrega es la próxima ocurrencia de ese día de la
 * semana después del pedido; el mismo día significa entrega el mismo día. */
export type DiaDePedido = { diaPedido: number; diaEntrega: number }

/** Pedidos y entregas. Con `cualquierDia` se le pide cualquier día, entrega a `demoraDias` (0, 1, 2, 3, 5 o 7) y `dias`
 * va vacío; sin `cualquierDia`, `dias` trae al menos un renglón (sin `diaPedido` repetido). */
export type PedidosDeProveedor = { cualquierDia: boolean; demoraDias: number; dias: DiaDePedido[] }

/** `pedidos` del cuerpo: `demoraDias` omitida = 1 (un 0 explícito es entrega el mismo día). */
export type PedidosSolicitados = Omit<PedidosDeProveedor, 'demoraDias'> & { demoraDias?: number }

/** Cuerpo del alta y de la edición: `pedidos` omitido = defaults en el alta y sin cambios en la edición. */
export type AltaProveedorConPedidos = AltaProveedor & { pedidos?: PedidosSolicitados }
export type EdicionProveedorConPedidos = EdicionProveedor & { pedidos?: PedidosSolicitados }

/** Fila del listado: el servidor agrega el saldo cacheado (positivo = se le debe, negativo = a favor) y sus pedidos. */
export type ProveedorDeGrilla = ProveedorListado & { saldo: number; pedidos: PedidosDeProveedor }

/** Página de `GET /api/proveedores`: los totales cubren todas las filas filtradas; `totalAFavor` es una magnitud >= 0. */
export type PaginaDeProveedores = Omit<PaginaDe<ProveedorListado>, 'items'> & {
  items: ProveedorDeGrilla[]
  totalDebo: number
  totalAFavor: number
}

/** Claves de `orden` que acepta `GET /api/proveedores`: una por cada columna de datos de la grilla. */
export const COLUMNAS_ORDENABLES_DE_PROVEEDORES = [
  'razonSocial',
  'cuit',
  'telefono',
  'email',
  'margen',
  'estado',
  'saldo',
  'pedido',
] as const

export type ColumnaOrdenableDeProveedores = (typeof COLUMNAS_ORDENABLES_DE_PROVEEDORES)[number]

export function esColumnaOrdenableDeProveedores(columna: string): columna is ColumnaOrdenableDeProveedores {
  return (COLUMNAS_ORDENABLES_DE_PROVEEDORES as readonly string[]).includes(columna)
}

/** Lo que muestran los controles de filtro; cada clave es un parámetro de `GET /api/proveedores`. `busqueda` es la caja
 * general; `diaPedido` (opcional) es `'hoy'` o un día ISO `'1'` a `'7'` y deja los de cualquier día y los que lo tienen; `cuitContiene` filtra por el texto de la celda (el `cuit` del servidor es la igualdad exacta por dígitos);
 * `activo` es `'true'`, `'false'` o vacío; el margen es un rango inclusivo. */
export type FiltrosDeProveedores = {
  busqueda: string
  razonSocial: string
  cuitContiene: string
  telefono: string
  email: string
  margenDesde: number | null
  margenHasta: number | null
  activo: string
  diaPedido?: string
}

export const FILTROS_DE_PROVEEDORES_VACIOS: FiltrosDeProveedores = {
  busqueda: '',
  razonSocial: '',
  cuitContiene: '',
  telefono: '',
  email: '',
  margenDesde: null,
  margenHasta: null,
  activo: '',
}

export type ConsultaDeProveedores = ConsultaDePadron<FiltrosDeProveedores, ColumnaOrdenableDeProveedores>

/** Proveedor del selector del editor de compras (`GET /api/proveedores/opciones-de-compra`): ya viene ordenado por `etiqueta`
 * y trae lo que el editor necesita para sugerir percepciones y avisar de los datos fiscales faltantes, sin CUIT ni contacto. */
export type OpcionDeProveedorDeCompra = {
  id: number
  etiqueta: string
  razonSocial: string
  nombreFantasia: string | null
  activo: boolean
  percibeIva: boolean
  percibeIibb: boolean
  preciosIncluyenIva: boolean
  /** Razón social y CUIT completos: lo que exige un comprobante que registra libro IVA. */
  tieneDatosFiscales: boolean
  alicuotaPercepcionIvaPorDefecto: number | null
  alicuotaPercepcionIibbPorDefecto: number | null
}

export type OpcionesDeProveedorParaCompra = {
  items: OpcionDeProveedorDeCompra[]
  alicuotaPercepcionIvaDeLaEmpresa: number | null
  alicuotaPercepcionIibbDeLaEmpresa: number | null
}

export const clienteDeProveedores = {
  /** `GET /api/proveedores/opciones-de-compra?idEmpresa=` — todos los proveedores vivos, en el orden del servidor. */
  opcionesDeCompra: (idEmpresa: number) =>
    api.get<OpcionesDeProveedorParaCompra>(`/proveedores/opciones-de-compra?idEmpresa=${idEmpresa}`),
  /** El padrón: filtra, ordena y pagina en el servidor. */
  listarGrilla: (consulta: ConsultaDeProveedores) =>
    api.get<PaginaDeProveedores>(`/proveedores${construirQueryDePadron(consulta)}`),
  listar: (busqueda: string, incluirEliminados: boolean) => {
    const parametros = new URLSearchParams()
    if (busqueda) parametros.set('busqueda', busqueda)
    if (incluirEliminados) parametros.set('incluirEliminados', 'true')
    const cadena = parametros.toString()
    return api.get<PaginaDeProveedores>(`/proveedores${cadena ? `?${cadena}` : ''}`)
  },
  /** `GET /api/proveedores/opciones` (JD-A1, judgment-day, `Politicas.OperacionDePos`): proyección
   * mínima para selectores fuera de la gestión de catálogo — mismo criterio de least-privilege
   * que separa `saldo` del ABM completo. Nunca usar `listar` para poblar un selector accesible a
   * un Vendedor: expone margen/cuit/datos de contacto. */
  opciones: () => api.get<OpcionDeProveedor[]>('/proveedores/opciones'),
  /** `GET /api/proveedores/{id}` — resuelve la identidad de un proveedor sin pasar por el
   * listado (stage-15-cc-proveedores-ledger, Slice 6): único camino de `CuentaCorrienteDeProveedor`
   * cuando se llega por URL directa, sin `location.state` (mismo criterio que
   * `clienteDeClientes.obtener`). */
  obtener: (id: number) => api.get<ProveedorListado>(`/proveedores/${id}`),
  crear: (datos: AltaProveedorConPedidos) => api.post<ProveedorListado>('/proveedores', datos),
  actualizar: (id: number, datos: EdicionProveedorConPedidos) => api.put<ProveedorListado>(`/proveedores/${id}`, datos),
  eliminar: (id: number) => api.delete(`/proveedores/${id}`),
}
