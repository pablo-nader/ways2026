/**
 * Cliente de artículos (stage-3-articulos-y-precios): ABM dedicado, no la máquina genérica de
 * catálogos (design decision 1) — mismo shape que `clientes.ts`/`proveedores.ts`, con dos
 * sub-colecciones propias (códigos de barra, sugerencia de precio).
 */
import { api } from './cliente'
import type {
  AltaArticulo,
  AltaCodigoBarra,
  AltaCodigoProveedor,
  ArticuloEscaneado,
  ArticuloListado,
  AtajoDeImporte,
  CodigoBarraListado,
  CodigoProveedorListado,
  EdicionArticulo,
  FiltrosDeGrillaDeArticulos,
  GuardadoDeAltaDeArticulo,
  GuardadoDeEdicionDeArticulo,
  PaginaDe,
  PaginaDeGrillaDeArticulos,
  ResumenDeArticulo,
  SugerenciaDePrecio,
} from './tipos'

export function filtrosDeGrillaDeArticulosVacios(): FiltrosDeGrillaDeArticulos {
  return {
    codigo: '',
    nombre: '',
    idProveedor: null,
    sinProveedor: false,
    idFamilia: null,
    sinFamilia: false,
    stock: null,
    // La grilla arranca en Activos; "Todos" es un filtro explícito (`activo: null`).
    activo: true,
    pagina: 1,
    tamanio: 50,
  }
}

/** Claves de `orden` que acepta `GET /api/articulos/grilla`: una por cada columna de datos de la grilla. */
export const COLUMNAS_ORDENABLES_DE_ARTICULOS = [
  'codigo',
  'nombre',
  'familia',
  'costo',
  'precio',
  'proveedor',
  'stock',
  'disponibilidad',
  'estado',
] as const

export type ColumnaOrdenableDeArticulos = (typeof COLUMNAS_ORDENABLES_DE_ARTICULOS)[number]

/** `null` = orden de siempre del servidor (nombre y luego id). Las direcciones son las del servidor. */
export type OrdenDeGrillaDeArticulos = {
  columna: ColumnaOrdenableDeArticulos
  direccion: 'ascendente' | 'descendente'
} | null

export function esColumnaOrdenableDeArticulos(columna: string): columna is ColumnaOrdenableDeArticulos {
  return (COLUMNAS_ORDENABLES_DE_ARTICULOS as readonly string[]).includes(columna)
}

function parametrosDeFiltrosYOrden(filtros: FiltrosDeGrillaDeArticulos, orden: OrdenDeGrillaDeArticulos): URLSearchParams {
  const parametros = new URLSearchParams()
  if (filtros.codigo.trim()) parametros.set('codigo', filtros.codigo.trim())
  if (filtros.nombre.trim()) parametros.set('nombre', filtros.nombre.trim())
  if (filtros.precioDesde != null) parametros.set('precioDesde', String(filtros.precioDesde))
  if (filtros.precioHasta != null) parametros.set('precioHasta', String(filtros.precioHasta))
  if (filtros.sinProveedor) {
    parametros.set('sinProveedor', 'true')
  } else if (filtros.idProveedor !== null) {
    parametros.set('idProveedor', String(filtros.idProveedor))
  }
  // Mismo criterio que el proveedor: `sinFamilia` gana, el servidor rechaza los dos juntos.
  if (filtros.sinFamilia) {
    parametros.set('sinFamilia', 'true')
  } else if (filtros.idFamilia !== null) {
    parametros.set('idFamilia', String(filtros.idFamilia))
  }
  if (filtros.stock !== null) parametros.set('stock', filtros.stock)
  if (filtros.activo !== null) parametros.set('activo', String(filtros.activo))
  if (filtros.ofertaVigente) {
    parametros.set('conOfertaVigente', 'true')
    parametros.set('idPuntoVenta', String(filtros.ofertaVigente.idPuntoVenta))
    parametros.set('idListaPrecio', String(filtros.ofertaVigente.idListaPrecio))
  }
  if (orden !== null) {
    parametros.set('orden', orden.columna)
    parametros.set('direccion', orden.direccion)
  }
  return parametros
}

/** Query de `GET /api/articulos/grilla` (feat: articulos-grilla-web): omite cada filtro vacío/no
 * aplicado — nunca manda `codigo`/`nombre` en blanco ni un precio `null`. `idProveedor` y
 * `sinProveedor` son mutuamente excluyentes en el servidor (400 `filtro_proveedor_ambiguo` si
 * viajan los dos): acá `sinProveedor` gana cuando el llamador seteó ambos, para que esta capa
 * nunca sea la que dispare esa ambigüedad. `orden` viaja como `orden` + `direccion` y se omite
 * por completo sin orden: el servidor ordena todo el conjunto filtrado antes de paginar. */
export function construirQueryDeGrillaDeArticulos(
  filtros: FiltrosDeGrillaDeArticulos,
  orden: OrdenDeGrillaDeArticulos = null,
): string {
  const parametros = parametrosDeFiltrosYOrden(filtros, orden)
  parametros.set('pagina', String(filtros.pagina))
  parametros.set('tamanio', String(filtros.tamanio))
  return `?${parametros.toString()}`
}

/** Query de `GET /api/articulos/grilla/export`: los mismos filtros y orden de la grilla, sin paginar. */
export function construirQueryDeExportacionDeArticulos(
  filtros: FiltrosDeGrillaDeArticulos,
  orden: OrdenDeGrillaDeArticulos = null,
): string {
  const parametros = parametrosDeFiltrosYOrden(filtros, orden)
  parametros.set('formato', 'xlsx')
  return `?${parametros.toString()}`
}

/** Ruta (sin el prefijo `/api`) de la exportación a Excel de lo que muestra la grilla. */
export function rutaDeExportacionDeArticulos(filtros: FiltrosDeGrillaDeArticulos, orden: OrdenDeGrillaDeArticulos = null): string {
  return `/articulos/grilla/export${construirQueryDeExportacionDeArticulos(filtros, orden)}`
}

export const clienteDeArticulos = {
  /** `idProveedor` solo viaja cuando está definido: con él, el servidor prioriza los artículos
   * cuyo código de ese proveedor coincide con `busqueda` y completa `codigoProveedor`. `soloVendibles` lo piden
   * los buscadores que arman un documento de venta (POS, presupuestos, remitos): deja afuera los artículos dados
   * de baja y los de uso interno. `soloContables` lo piden el conteo de inventario y el alta de existencias: deja
   * afuera los compuestos sin saldo en la sucursal de ese punto de venta (sin punto de venta, todos). */
  listar: (
    busqueda: string,
    incluirEliminados: boolean,
    idProveedor?: number,
    opciones?: { soloVendibles?: boolean; soloContables?: { idPuntoVenta: number | null } },
  ) => {
    const parametros = new URLSearchParams()
    if (busqueda) parametros.set('busqueda', busqueda)
    if (incluirEliminados) parametros.set('incluirEliminados', 'true')
    if (idProveedor !== undefined) parametros.set('idProveedor', String(idProveedor))
    if (opciones?.soloVendibles) parametros.set('soloVendibles', 'true')
    if (opciones?.soloContables) {
      parametros.set('soloContables', 'true')
      const { idPuntoVenta } = opciones.soloContables
      if (idPuntoVenta !== null) parametros.set('idPuntoVenta', String(idPuntoVenta))
    }
    const cadena = parametros.toString()
    return api.get<PaginaDe<ArticuloListado>>(`/articulos${cadena ? `?${cadena}` : ''}`)
  },
  /** El listado paginado no completa `idsEmpresas` (evita el N+1) — antes de editar hay que
   * pedir el detalle puntual para no perder el subconjunto real de empresas. */
  obtener: (id: number) => api.get<ArticuloListado>(`/articulos/${id}`),
  /** Grilla con filtro multi-columna y paginación real (feat: articulos-grilla-web) — reemplaza
   * `listar` como fuente de `GrillaDeArticulos.tsx`; `listar` sigue viva para otras pantallas
   * (buscador del POS, alta rápida). */
  grilla: (filtros: FiltrosDeGrillaDeArticulos, orden: OrdenDeGrillaDeArticulos = null) =>
    api.get<PaginaDeGrillaDeArticulos>(`/articulos/grilla${construirQueryDeGrillaDeArticulos(filtros, orden)}`),
  /** Con `idFamilia` el artículo nace como miembro de esa familia: 409 `familia_valores_distintos`,
   * `familia_inactiva` o `familia_sin_articulos` si no puede entrar, 404 si la familia no existe. */
  crear: (datos: AltaArticulo) => api.post<ArticuloListado>('/articulos', datos),
  /** El alta completa en UNA transacción (datos, códigos de barra y de proveedor, disponibilidad y precios de listas fijas):
   * todo o nada. Responde el artículo como `obtener`. */
  guardarAlta: (guardado: GuardadoDeAltaDeArticulo) => api.post<ArticuloListado>('/articulos/guardado', guardado),
  /** La edición completa en UNA transacción (datos, precios, códigos y disponibilidad): todo o nada. Responde el artículo como
   * `obtener`. 409 `alcance_requerido` si un miembro de una familia cambia un campo compartido o un precio sin `datos.alcance`. */
  guardarEdicion: (id: number, guardado: GuardadoDeEdicionDeArticulo) =>
    api.put<ArticuloListado>(`/articulos/${id}/guardado`, guardado),
  /** `alcance` solo hace falta cuando el artículo es miembro de una familia y la edición cambia alguno de
   * sus dieciséis campos compartidos: sin él, 409 `alcance_requerido` y no se escribe nada. */
  actualizar: (id: number, datos: EdicionArticulo) => api.put<ArticuloListado>(`/articulos/${id}`, datos),
  eliminar: (id: number) => api.delete(`/articulos/${id}`),
  /** Vuelve a dar de alta un artículo dado de baja: 204, idempotente; 404 si no existe. */
  reactivar: (id: number) => api.post<void>(`/articulos/${id}/reactivar`),
  /** Stock por sucursal y última compra confirmada (solo con permiso de costos) para la cabecera del editor. */
  resumen: (id: number, idEmpresa?: number) =>
    api.get<ResumenDeArticulo>(`/articulos/${id}/resumen${idEmpresa === undefined ? '' : `?idEmpresa=${idEmpresa}`}`),
  codigosBarra: (id: number) => api.get<CodigoBarraListado[]>(`/articulos/${id}/codigos-barra`),
  agregarCodigoBarra: (id: number, datos: AltaCodigoBarra) =>
    api.post<CodigoBarraListado>(`/articulos/${id}/codigos-barra`, datos),
  /** 201 si el código es nuevo, 200 si ya estaba en este artículo; 409 `codigo_proveedor_duplicado`
   * si lo tiene otro artículo del mismo proveedor. */
  asociarCodigoProveedor: (idArticulo: number, datos: AltaCodigoProveedor) =>
    api.post<CodigoProveedorListado>(`/articulos/${idArticulo}/codigos-proveedor`, datos),
  codigosProveedor: (idArticulo: number) =>
    api.get<CodigoProveedorListado[]>(`/articulos/${idArticulo}/codigos-proveedor`),
  /** 409 `codigo_proveedor_duplicado` si otro artículo del mismo proveedor ya tiene ese código. */
  editarCodigoProveedor: (idArticulo: number, idCodigoProveedor: number, codigo: string) =>
    api.put<CodigoProveedorListado>(`/articulos/${idArticulo}/codigos-proveedor/${idCodigoProveedor}`, { codigo }),
  eliminarCodigoProveedor: (idArticulo: number, idCodigoProveedor: number) =>
    api.delete(`/articulos/${idArticulo}/codigos-proveedor/${idCodigoProveedor}`),
  eliminarCodigoBarra: (id: number, idCodigoBarra: number) =>
    api.delete(`/articulos/${id}/codigos-barra/${idCodigoBarra}`),
  /** Solo lectura: propone, nunca persiste un precio por sí sola (spec: Margin-Based Price
   * Suggestion, "Suggestion requires explicit apply").
   * `idEmpresa` opcional: el servidor redondea al múltiplo de esa empresa; sin él usa el default. */
  sugerenciaDePrecio: (id: number, idEmpresa?: number) =>
    api.get<SugerenciaDePrecio>(
      `/articulos/${id}/sugerencia-precio${idEmpresa === undefined ? '' : `?idEmpresa=${idEmpresa}`}`,
    ),
  /** Resolución de escaneo del POS (stage-5-pos-ventas, Slice 2/6): identidad únicamente, nunca
   * precio (design decisión 7). `entrada` viaja tal cual la tipeó/leyó el lector — el parseo de
   * `N*codigo` es responsabilidad del servidor (`ParserDeEscaneo`). */
  escanear: (entrada: string) => api.get<ArticuloEscaneado>(`/articulos/escaneo?entrada=${encodeURIComponent(entrada)}`),
  /** Los artículos por importe con tecla F5 a F8, ordenados por tecla. A diferencia de la instantánea no exige un dispositivo: es la
   * fuente de los atajos del POS cuando todavía no hay instantánea (web, o escritorio antes de la primera sincronización). */
  atajosDeImporte: () => api.get<AtajoDeImporte[]>('/articulos/atajos-de-importe'),
}
