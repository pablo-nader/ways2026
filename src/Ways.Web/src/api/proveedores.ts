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
 * va vacío; sin `cualquierDia`, `dias` trae al menos un renglón (un `diaPedido` admite varias entregas, sin repetir el par).
 * Con `seCompraPersonalmente` no hay entrega aparte: cada `diaEntrega` es su `diaPedido` y, con `cualquierDia`, la demora es 0
 * (otra cosa responde 400 `entrega_en_compra_personal`). El servidor siempre lo devuelve; ausente vale `false`. */
export type PedidosDeProveedor = {
  cualquierDia: boolean
  demoraDias: number
  dias: DiaDePedido[]
  seCompraPersonalmente?: boolean
}

/** `pedidos` del cuerpo: `demoraDias` omitida = 1, o 0 con `seCompraPersonalmente` (un 0 explícito es entrega el mismo día). */
export type PedidosSolicitados = Omit<PedidosDeProveedor, 'demoraDias'> & { demoraDias?: number }

/** Cuerpo del alta y de la edición: `pedidos` omitido = defaults en el alta y sin cambios en la edición. */
export type AltaProveedorConPedidos = AltaProveedor & { pedidos?: PedidosSolicitados }
export type EdicionProveedorConPedidos = EdicionProveedor & { pedidos?: PedidosSolicitados }

/** El proveedor como lo devuelven `GET /api/proveedores/{id}` y el listado: con sus pedidos y entregas. */
export type ProveedorConPedidos = ProveedorListado & { pedidos: PedidosDeProveedor }

/** Fila del listado: el servidor agrega el saldo cacheado (positivo = se le debe, negativo = a favor), sus pedidos y
 * `enUso` (`true` cuando algo lo referencia y su baja respondería `proveedor_en_uso`). */
export type ProveedorDeGrilla = ProveedorConPedidos & { saldo: number; enUso: boolean }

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

/** Lo que muestran los controles de filtro; cada clave es un parámetro de `GET /api/proveedores`. `razonSocial` también
 * mira el nombre de fantasía; `cuitContiene` filtra por el texto de la celda (el `cuit` del servidor es la igualdad exacta
 * por dígitos); `diaPedido` es `'hoy'` o un día ISO `'1'` a `'7'` y deja los de cualquier día y los que lo tienen; `saldo`
 * es `'debo'`, `'a_favor'` o `'en_cero'`; `activo` es `'true'` o `'false'`. Un valor vacío no filtra. */
export type FiltrosDeProveedores = {
  razonSocial: string
  cuitContiene: string
  diaPedido: string
  saldo: string
  activo: string
}

/** Con lo que abre la grilla y a lo que vuelve "Limpiar": solo los activos. */
export const FILTROS_DE_PROVEEDORES_INICIALES: FiltrosDeProveedores = {
  razonSocial: '',
  cuitContiene: '',
  diaPedido: '',
  saldo: '',
  activo: 'true',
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
  /** El padrón: filtra, ordena y pagina en el servidor. Con `diaPedido=hoy` manda además el punto de venta, que fija la
   * zona horaria con la que el servidor resuelve qué día es. */
  listarGrilla: (consulta: ConsultaDeProveedores, idPuntoVenta: number | null) => {
    const filtros =
      consulta.filtros.diaPedido === 'hoy' && idPuntoVenta !== null
        ? { ...consulta.filtros, idPuntoVenta }
        : consulta.filtros

    return api.get<PaginaDeProveedores>(`/proveedores${construirQueryDePadron({ ...consulta, filtros })}`)
  },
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
  obtener: (id: number) => api.get<ProveedorConPedidos>(`/proveedores/${id}`),
  crear: (datos: AltaProveedorConPedidos) => api.post<ProveedorListado>('/proveedores', datos),
  actualizar: (id: number, datos: EdicionProveedorConPedidos) => api.put<ProveedorListado>(`/proveedores/${id}`, datos),
  eliminar: (id: number) => api.delete(`/proveedores/${id}`),
}
