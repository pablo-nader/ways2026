/**
 * Estado, validación y pedido de guardado del editor de EDICIÓN de artículos. Módulo puro, sin React ni fetch
 * (web-descriptor-tests): reutiliza el estado del alta (`EstadoDelEditor`) y le suma lo que solo existe al editar: el precio
 * vigente contra el que se decide qué precios cambiaron, los precios programados y la lista completa de códigos.
 */
import type {
  AlcanceDeFamilia,
  CodigoBarraListado,
  CodigoProveedorListado,
  ArticuloListado,
  EdicionArticulo,
  FilaDeGrillaDeArticulos,
  GuardadoDeEdicionDeArticulo,
  ListaPrecioListado,
  MarcaListado,
  MiembroDeFamilia,
  PrecioDelGuardado,
  PrecioVigente,
  ResumenDeArticulo,
} from '../../../api/tipos'
import { ErrorApi } from '../../../api/cliente'
import { isoATexto } from '../../../formato/fechas'
import { formatearImporte } from '../../../formato/importes'
import { camposCompartidosModificados } from '../familia'
import { aEdicion, aFormulario, type Formulario } from '../FormularioArticulo'
import { parsearNumeroDecimal } from '../../../formato/numeros'
import {
  codigosDeBarraLlenos,
  codigosDeProveedorLlenos,
  mensajeDeGuardadoRechazado,
  motivosDeBloqueo,
  pestanasConCambios,
  type EntornoDeValidacion,
  type EstadoDelEditor,
  type MotivoDeBloqueo,
  type PestanaDelEditor,
} from './estadoDelEditor'

export type PestanaDeEdicion = PestanaDelEditor | 'ofertas' | 'familia'

export type MotivoDeBloqueoDeEdicion = MotivoDeBloqueo | 'programar_sin_fecha'

/** El precio vigente de cada lista; `null` cuando la lista todavía no tiene ninguno. */
export type PreciosVigentes = Record<number, number | null>

export function vigentesPorLista(vigentes: readonly PrecioVigente[]): PreciosVigentes {
  const porLista: PreciosVigentes = {}
  for (const vigente of vigentes) porLista[vigente.idListaPrecio] = vigente.precio
  return porLista
}

/** El estado con el que abre la edición: el artículo tal como está guardado. `precios` guarda solo lo que se tipea como precio
 * nuevo, así que arranca vacío. */
export function estadoDeEdicion(
  detalle: ArticuloListado,
  codigosDeBarra: readonly CodigoBarraListado[],
  codigosDeProveedor: readonly CodigoProveedorListado[],
): EstadoDelEditor {
  return {
    formulario: aFormulario(detalle),
    disponibleVenta: detalle.disponibleVenta,
    disponibleOnline: detalle.disponibleOnline,
    codigosBarra: codigosDeBarra.filter((c) => c.activo !== false).map((c) => c.codigo),
    codigosProveedor: codigosDeProveedor.map((c) => ({ idProveedor: c.idProveedor, codigo: c.codigo })),
    precios: {},
    imagen: null,
    programados: {},
    cancelarProgramados: [],
    quitarImagen: false,
  }
}

const CAMPOS_DE_COSTO_DEL_SERVIDOR = ['costoNominal', 'costoGuardado', 'costosOcultos'] as const

/**
 * El estado y la base de la edición con el costo que el servidor tiene ahora (`leido`). Sirve cuando una escritura de la receta
 * lo cambió por su cuenta: lo tipeado se conserva y lo que no se tocó toma el del servidor, para que un guardado posterior no
 * mande un costo vacío sobre el que quedó. Con un costo de lista tipeado vale la carga entera del usuario.
 */
export function conCostosConfirmados(
  estado: EstadoDelEditor,
  base: EstadoDelEditor,
  leido: ArticuloListado,
): { estado: EstadoDelEditor; base: EstadoDelEditor } {
  const servidor = aFormulario(leido)
  const delServidor = Object.fromEntries(CAMPOS_DE_COSTO_DEL_SERVIDOR.map((c) => [c, servidor[c]])) as Pick<
    Formulario,
    (typeof CAMPOS_DE_COSTO_DEL_SERVIDOR)[number]
  >
  const actual = estado.formulario
  const anterior = base.formulario
  const elegir = (campo: 'descuentoProveedor' | 'impuestoInterno') =>
    actual[campo] === anterior[campo] ? servidor[campo] : actual[campo]
  const cargaDeCosto = {
    costoLista: servidor.costoLista,
    costoListaPor: servidor.costoListaPor,
    costoListaIncluyeIva: servidor.costoListaIncluyeIva,
  }
  const sinTipear = actual.costoLista === anterior.costoLista

  return {
    estado: {
      ...estado,
      formulario: {
        ...actual,
        ...delServidor,
        ...(sinTipear
          ? { ...cargaDeCosto, descuentoProveedor: elegir('descuentoProveedor'), impuestoInterno: elegir('impuestoInterno') }
          : {}),
      },
    },
    base: {
      ...base,
      formulario: {
        ...anterior,
        ...delServidor,
        ...cargaDeCosto,
        descuentoProveedor: servidor.descuentoProveedor,
        impuestoInterno: servidor.impuestoInterno,
      },
    },
  }
}

/** Los datos de una conversión a compuesto cuando lo cargado es por bulto sin unidades y el servidor lo rechazaría: viaja el
 * costo guardado por unidad, que la receta reemplaza y que queda igual si la receta no llega a guardarse. */
export function conCostoGuardadoPorUnidad(datos: EdicionArticulo, base: EstadoDelEditor): EdicionArticulo {
  return {
    ...datos,
    costoLista: parsearNumeroDecimal(base.formulario.costoNominal),
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: 0,
    impuestoInterno: 0,
  }
}

/** Los precios que viajan: los tipeados que cambian el vigente o que se programan. Un precio igual al vigente abriría una fila
 * nueva sin cambiar nada, así que no viaja. Las listas derivadas nunca viajan. */
export function preciosDelGuardado(
  estado: EstadoDelEditor,
  listas: readonly ListaPrecioListado[],
  vigentes: PreciosVigentes,
  confirmarReemplazo = false,
): PrecioDelGuardado[] {
  const resultado: PrecioDelGuardado[] = []

  for (const lista of listas) {
    if (lista.modo !== 'Fija' || !lista.activo) continue
    const precio = estado.precios[lista.id]
    if (precio === undefined || precio === null) continue

    const programado = estado.programados?.[lista.id]
    const entrada: PrecioDelGuardado = { idListaPrecio: lista.id, precio }
    if (programado?.activo === true) {
      if (programado.desde !== '') entrada.vigenteDesde = new Date(programado.desde).toISOString()
    } else if (precio === (vigentes[lista.id] ?? null)) {
      continue
    }
    if (confirmarReemplazo) entrada.confirmarReemplazo = true
    resultado.push(entrada)
  }

  return resultado
}

/** Las pestañas con cambios sin guardar, las de datos: lleva el punto naranja. Ofertas y Familia son acciones propias. */
export function pestanasConCambiosDeEdicion(
  actual: EstadoDelEditor,
  base: EstadoDelEditor,
  listas: readonly ListaPrecioListado[],
  vigentes: PreciosVigentes,
): ReadonlySet<PestanaDeEdicion> {
  const sucias = new Set<PestanaDeEdicion>(pestanasConCambios({ ...actual, precios: {} }, { ...base, precios: {} }))

  if (preciosDelGuardado(actual, listas, vigentes).length > 0 || (actual.cancelarProgramados?.length ?? 0) > 0) sucias.add('precios')
  if (actual.quitarImagen === true) sucias.add('general')

  return sucias
}

/** Lo que impide guardar: lo de siempre y, en edición, un precio programado sin fecha. */
export function motivosDeBloqueoDeEdicion(estado: EstadoDelEditor, entorno: EntornoDeValidacion): MotivoDeBloqueoDeEdicion[] {
  const motivos: MotivoDeBloqueoDeEdicion[] = motivosDeBloqueo(estado, entorno)

  const sinFecha = Object.entries(estado.programados ?? {}).some(
    ([id, programado]) => programado.activo && programado.desde === '' && estado.precios[Number(id)] != null,
  )
  if (sinFecha) motivos.push('programar_sin_fecha')

  return motivos
}

/** Los campos compartidos (y los precios) que el cambio le tocaría al resto de la familia; vacío si el artículo no es miembro o
 * solo cambió lo propio. */
export function cambiosQueAfectanALaFamilia(
  actual: EstadoDelEditor,
  base: EstadoDelEditor,
  listas: readonly ListaPrecioListado[],
  vigentes: PreciosVigentes,
  desglosaCosto: boolean,
): string[] {
  if (actual.formulario.idFamilia === '') return []

  const campos = camposCompartidosModificados(base.formulario, actual.formulario, desglosaCosto).map((c) => c.etiqueta)
  // Cancelar un precio programado también escribe precios: el servidor lo cuenta como cambio de la familia.
  if (preciosDelGuardado(actual, listas, vigentes).length > 0 || (actual.cancelarProgramados?.length ?? 0) > 0) campos.push('Precios')
  return campos
}

export type OpcionesDeGuardadoDeEdicion = {
  alcance?: AlcanceDeFamilia
  /** Reintento tras `precio_pendiente_existe`: el precio nuevo reemplaza al programado. */
  confirmarReemplazo?: boolean
}

/** El pedido de `PUT /api/articulos/{id}/guardado`: `datos` siempre (lleva el registro entero); lo demás solo si cambió. Los códigos
 * viajan como lista completa y solo si esa pestaña se tocó, la disponibilidad solo si cambió. */
export function construirGuardadoDeEdicion(
  actual: EstadoDelEditor,
  base: EstadoDelEditor,
  listas: readonly ListaPrecioListado[],
  vigentes: PreciosVigentes,
  { alcance, confirmarReemplazo = false }: OpcionesDeGuardadoDeEdicion = {},
): GuardadoDeEdicionDeArticulo {
  const guardado: GuardadoDeEdicionDeArticulo = { datos: aEdicion(actual.formulario, alcance) }

  if (actual.disponibleVenta !== base.disponibleVenta) guardado.disponibleVenta = actual.disponibleVenta
  // Un artículo por importe nunca es online: lo que viaja es el valor efectivo.
  const online = actual.formulario.unidadVenta === 'Importe' ? false : actual.disponibleOnline
  if (online !== base.disponibleOnline) guardado.disponibleOnline = online

  const barras = codigosDeBarraLlenos(actual.codigosBarra)
  if (JSON.stringify(barras) !== JSON.stringify(codigosDeBarraLlenos(base.codigosBarra))) guardado.codigosBarra = barras

  const filas = codigosDeProveedorLlenos(actual.codigosProveedor)
  if (JSON.stringify(filas) !== JSON.stringify(codigosDeProveedorLlenos(base.codigosProveedor))) {
    guardado.codigosProveedor = filas.flatMap((fila) =>
      fila.idProveedor === '' || fila.codigo === '' ? [] : [{ idProveedor: fila.idProveedor, codigo: fila.codigo }],
    )
  }

  const precios = preciosDelGuardado(actual, listas, vigentes, confirmarReemplazo)
  // Una lista con precio nuevo no se cancela aparte (el servidor rechaza la lista repetida): el precio nuevo reemplaza al programado.
  const conPrecioNuevo = new Set(precios.map((p) => p.idListaPrecio))
  const reemplazados = (actual.cancelarProgramados ?? []).filter((id) => conPrecioNuevo.has(id))
  const preciosAEnviar = precios.map((p) => (reemplazados.includes(p.idListaPrecio) ? { ...p, confirmarReemplazo: true } : p))
  if (preciosAEnviar.length > 0) guardado.precios = preciosAEnviar

  const cancelar = (actual.cancelarProgramados ?? []).filter((id) => !conPrecioNuevo.has(id))
  if (cancelar.length > 0) guardado.cancelarProgramados = cancelar

  return guardado
}

/** Qué dice la pregunta de alcance de los campos cambiados: `Cambiaste Área, Precios, que comparte con 2 artículos más.` */
export function textoDeCambioEnLaFamilia(campos: readonly string[], cantidadDeLaFamilia: number | null): string {
  if (campos.length === 0) return ''

  const otros = cantidadDeLaFamilia === null ? 0 : Math.max(0, cantidadDeLaFamilia - 1)
  const comparte = otros === 0 ? '' : `, que comparte con ${otros} ${otros === 1 ? 'artículo más' : 'artículos más'}`
  return `Cambiaste ${campos.join(', ')}${comparte}.`
}

const FORMATO_DE_CANTIDAD = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 3 })

/** Cantidad de stock con separador de miles y hasta 3 decimales. */
export function formatearCantidadDeStock(cantidad: number): string {
  return FORMATO_DE_CANTIDAD.format(cantidad)
}

/** La línea bajo el nombre: el código, el stock total, el de cada sucursal y la última compra (día y mes, y su costo), solo
 * con lo que se conoce. El servidor manda la última compra en `null` a quien no ve costos. */
export function lineaDeLaCabecera(codigoInterno: string, stockTotal: number | null, resumen: ResumenDeArticulo | null): string {
  const partes = [`Código ${codigoInterno}`]
  if (stockTotal !== null) partes.push(`Stock ${formatearCantidadDeStock(stockTotal)}`)
  for (const fila of resumen?.stock ?? []) partes.push(`${fila.sucursal} ${formatearCantidadDeStock(fila.cantidad)}`)

  const compra = resumen?.ultimaCompra ?? null
  if (compra !== null) {
    const diaYMes = isoATexto(compra.fecha).slice(0, 5)
    const costo = compra.costo === null ? '' : `a ${formatearImporte(compra.costo, { simbolo: true })}`
    partes.push(['Última compra', diaYMes, costo].filter(Boolean).join(' '))
  }
  return partes.join(' · ')
}

export type FilaDeMiembro = {
  id: number
  nombre: string
  marca: string
  precio: number | null
  stock: number | null
  esEste: boolean
}

/** Los miembros de la familia con lo que la grilla sabe de cada uno (precio de la lista por defecto y stock total); sin grilla,
 * o con un miembro que no figura en ella, esos datos quedan en `null` y no se inventan. */
export function filasDeMiembros(
  miembros: readonly MiembroDeFamilia[],
  marcas: readonly MarcaListado[],
  grilla: readonly FilaDeGrillaDeArticulos[] | null,
  idArticulo: number,
): FilaDeMiembro[] {
  return miembros.map((miembro) => {
    const fila = grilla?.find((g) => g.id === miembro.id) ?? null
    return {
      id: miembro.id,
      nombre: miembro.nombre,
      marca: marcas.find((m) => m.id === miembro.idMarca)?.nombre ?? '',
      precio: fila?.precio ?? null,
      stock: fila?.stock ?? null,
      esEste: miembro.id === idArticulo,
    }
  })
}

/** El stock total del artículo entre las filas de la grilla, o `null` si no figura. */
export function stockDelArticulo(grilla: readonly FilaDeGrillaDeArticulos[] | null, idArticulo: number): number | null {
  return grilla?.find((g) => g.id === idArticulo)?.stock ?? null
}

export const PESTANAS_DE_EDICION: readonly { clave: PestanaDeEdicion; etiqueta: string }[] = [
  { clave: 'general', etiqueta: 'General' },
  { clave: 'precios', etiqueta: 'Precios y costo' },
  { clave: 'codigos', etiqueta: 'Códigos' },
  { clave: 'ofertas', etiqueta: 'Ofertas y combos' },
  { clave: 'familia', etiqueta: 'Familia' },
]

/** Las pestañas que se ofrecen: Ofertas solo para quien administra el catálogo (las escrituras de ofertas y combos lo exigen). */
export function pestanasOfrecidas(conOfertas: boolean): readonly { clave: PestanaDeEdicion; etiqueta: string }[] {
  return PESTANAS_DE_EDICION.filter((p) => conOfertas || p.clave !== 'ofertas')
}

const MENSAJES_DE_RECHAZO_DE_EDICION: Record<string, string> = {
  lista_no_es_fija: 'Una de las listas no admite un precio propio.',
  vigente_desde_en_el_pasado: 'La fecha de vigencia no puede estar en el pasado.',
  precio_programado_inexistente: 'El precio programado ya no existe.',
  precio_pendiente_existe: 'Ya existe un precio programado para esa lista.',
}

/** El mensaje de una edición rechazada: los códigos propios de la edición y, para el resto, los del guardado de siempre. */
export function mensajeDeEdicionRechazada(e: unknown, nombreDelArticulo: string): string {
  if (e instanceof ErrorApi) {
    const propio = MENSAJES_DE_RECHAZO_DE_EDICION[e.codigo]
    if (propio !== undefined && (e.estado === 400 || e.estado === 409)) return propio
  }
  return mensajeDeGuardadoRechazado(e, nombreDelArticulo, '')
}
