/**
 * Estado, validación y pedido de guardado del editor de alta de artículos. Módulo puro, sin React ni fetch
 * (web-descriptor-tests): el formulario de los campos propios del artículo es el mismo `Formulario` de siempre, y alrededor
 * suma lo que el guardado completo escribe junto con él (disponibilidad, códigos, precios e imagen).
 */
import { ErrorApi } from '../../../api/cliente'
import type {
  AlicuotaIvaListado,
  CostoListaPor,
  FamiliaDetalle,
  FamiliaListado,
  GuardadoDeAltaDeArticulo,
  ListaPrecioListado,
} from '../../../api/tipos'
import { redondearImporte } from '../../../formato/importes'
import { parsearNumeroDecimal } from '../../../formato/numeros'
import {
  avisoDeNominalDistintoDeFamilia,
  CODIGO_NOMINAL_DISTINTO_DE_FAMILIA,
  composicionDistintaDeLaFamilia,
  rechazoDeLaFamiliaNuevaEnElAlta,
  validarNombreDeFamilia,
  valoresDeFamiliaAFormulario,
} from '../familia'
import { aAlta, formularioVacio, type Formulario } from '../FormularioArticulo'
import { sinNombreAutomatico, tamanoInvalido, tieneNombre } from '../nombre/nombreDeArticulo'
import { bultoSinUnidades, costoNominalDelFormulario } from '../costoNominal'
import { advertenciaDeCodigoBarra } from '../validacionCodigoBarra'

export type PestanaDelEditor = 'general' | 'precios' | 'codigos'

export const PESTANAS_DEL_EDITOR: readonly { clave: PestanaDelEditor; etiqueta: string }[] = [
  { clave: 'general', etiqueta: 'General' },
  { clave: 'precios', etiqueta: 'Precios y costo' },
  { clave: 'codigos', etiqueta: 'Códigos' },
]

export type FilaDeCodigoProveedor = { idProveedor: number | ''; codigo: string }

export type EstadoDelEditor = {
  formulario: Formulario
  disponibleVenta: boolean
  disponibleOnline: boolean
  codigosBarra: string[]
  codigosProveedor: FilaDeCodigoProveedor[]
  /** Precio tipeado por id de lista fija; `null` = vacío. */
  precios: Record<number, number | null>
  imagen: File | null
  /** Solo en la edición: por lista fija, si el precio nuevo se programa y desde cuándo (valor de un `datetime-local`). */
  programados?: Record<number, { activo: boolean; desde: string }>
  /** Solo en la edición: las listas cuyo precio programado se cancela al guardar. */
  cancelarProgramados?: number[]
  /** Solo en la edición: la imagen guardada se quita al guardar. */
  quitarImagen?: boolean
}

type Defaults = { idArea: number | ''; idAlicuotaIva: number | '' }

/** El alta en blanco, con el área y la alícuota por defecto. */
export function estadoInicial({ idArea, idAlicuotaIva }: Defaults): EstadoDelEditor {
  return {
    formulario: { ...formularioVacio(), idArea, idAlicuotaIva },
    disponibleVenta: true,
    disponibleOnline: true,
    codigosBarra: [],
    codigosProveedor: [],
    precios: {},
    imagen: null,
  }
}

/** El alta con una familia nueva anotada: el servidor la crea al guardar y el artículo es su referencia. */
export function estadoConFamiliaNueva(defaults: Defaults, nombre: string): EstadoDelEditor {
  const base = estadoInicial(defaults)
  return { ...base, formulario: { ...base.formulario, nombreFamiliaNueva: nombre.trim() } }
}

/** El alta dentro de una familia existente: los dieciséis campos compartidos y los precios de las listas fijas salen de la
 * referencia de la familia. */
export function estadoConFamilia(defaults: Defaults, familia: FamiliaDetalle): EstadoDelEditor {
  const base = estadoInicial(defaults)
  const precios: Record<number, number | null> = {}
  for (const { idListaPrecio, estado } of familia.precios) {
    if (estado.vigente !== null) precios[idListaPrecio] = estado.vigente
  }

  return {
    ...base,
    formulario: {
      ...base.formulario,
      ...(familia.valores === null ? {} : valoresDeFamiliaAFormulario(familia.valores)),
      idFamilia: familia.id,
    },
    precios,
  }
}

/** Completa el área y la alícuota por defecto cuando llegan después de abrir el alta, sin pisar una elección ya hecha. */
export function conDefaultsTardios(estado: EstadoDelEditor, defaults: Defaults): EstadoDelEditor {
  const { formulario } = estado
  const idArea = formulario.idArea === '' ? defaults.idArea : formulario.idArea
  const idAlicuotaIva = formulario.idAlicuotaIva === '' ? defaults.idAlicuotaIva : formulario.idAlicuotaIva
  if (idArea === formulario.idArea && idAlicuotaIva === formulario.idAlicuotaIva) return estado

  return { ...estado, formulario: { ...formulario, idArea, idAlicuotaIva } }
}

/** El costo nominal que muestra el editor: en una familia sin desglose es el de su referencia; con desglose, el de la
 * referencia hasta que se toca la composición y el que daría el servidor desde entonces. */
export function costoNominalDelEditor(
  formulario: Formulario,
  alicuotas: readonly AlicuotaIvaListado[],
  familia: FamiliaDetalle | null,
): number | null {
  const enFamilia = formulario.idFamilia !== ''
  const composicionTocada =
    enFamilia && familia?.permiteDesglosarCosto === true && familia.valores !== null
      ? composicionDistintaDeLaFamilia(formulario, familia.valores).length > 0
      : false

  return costoNominalDelFormulario(formulario, alicuotas, enFamilia && !composicionTocada)
}

export type ContextoDeBloqueo = {
  /** El alta es de una familia existente: sus campos compartidos y sus precios vienen de ella. */
  deFamilia: boolean
  /** La familia ya cargó y tiene referencia (sin ella no hay con qué completar los campos compartidos). */
  familiaLista: boolean
  desglosa: boolean
}

export function contextoDeBloqueo(formulario: Formulario, familia: FamiliaDetalle | null): ContextoDeBloqueo {
  const deFamilia = formulario.idFamilia !== ''
  return {
    deFamilia,
    familiaLista: !deFamilia || (familia !== null && familia.id === formulario.idFamilia && familia.valores !== null),
    desglosa: deFamilia && familia?.permiteDesglosarCosto === true,
  }
}

/** Los campos del formulario que viven en cada pestaña, para saber cuál tiene cambios. */
const CLAVES_GENERAL = [
  'codigoInterno',
  'nombre',
  'descripcion',
  'idArea',
  'idCategoria',
  'idMarca',
  'idArticuloBase',
  'idProducto',
  'idVariante',
  'idPresentacion',
  'tamano',
  'idUnidadMedida',
  'nombrePersonalizado',
  'idGrupo',
  'idProveedorHabitual',
  'unidadVenta',
  'unidadesPorBulto',
  'esProducto',
  'disponibleParaTodas',
  'activo',
  'controlaLote',
  'acumulaEnVenta',
  'teclaAtajo',
] as const satisfies readonly (keyof Formulario)[]

const CLAVES_PRECIOS = [
  'idAlicuotaIva',
  'costoLista',
  'costoListaPor',
  'costoListaIncluyeIva',
  'descuentoProveedor',
  'impuestoInterno',
] as const satisfies readonly (keyof Formulario)[]

function iguales<K extends keyof Formulario>(a: Formulario, b: Formulario, claves: readonly K[]): boolean {
  return claves.every((clave) => a[clave] === b[clave])
}

function empresasOrdenadas(f: Formulario): number[] {
  return [...f.idsEmpresas].sort((a, b) => a - b)
}

export function codigosDeBarraLlenos(codigos: readonly string[]): string[] {
  return codigos.map((c) => c.trim()).filter((c) => c !== '')
}

export function codigosDeProveedorLlenos(filas: readonly FilaDeCodigoProveedor[]): FilaDeCodigoProveedor[] {
  return filas
    .map((f) => ({ idProveedor: f.idProveedor, codigo: f.codigo.trim() }))
    .filter((f) => f.idProveedor !== '' || f.codigo !== '')
}

function preciosCargados(precios: Record<number, number | null>): [number, number][] {
  return Object.entries(precios)
    .filter((par): par is [string, number] => par[1] !== null)
    .map(([id, precio]): [number, number] => [Number(id), precio])
    .sort((a, b) => a[0] - b[0])
}

/** Las pestañas cuyo contenido difiere de `base` (el alta tal como quedó al elegir la familia): lleva el punto naranja. */
export function pestanasConCambios(actual: EstadoDelEditor, base: EstadoDelEditor): ReadonlySet<PestanaDelEditor> {
  const sucias = new Set<PestanaDelEditor>()
  const a = sinNombreAutomatico(actual.formulario)
  const b = sinNombreAutomatico(base.formulario)

  if (
    !iguales(a, b, CLAVES_GENERAL) ||
    JSON.stringify(empresasOrdenadas(a)) !== JSON.stringify(empresasOrdenadas(b)) ||
    actual.disponibleVenta !== base.disponibleVenta ||
    actual.disponibleOnline !== base.disponibleOnline ||
    actual.imagen !== base.imagen
  ) {
    sucias.add('general')
  }

  if (!iguales(a, b, CLAVES_PRECIOS) || JSON.stringify(preciosCargados(actual.precios)) !== JSON.stringify(preciosCargados(base.precios))) {
    sucias.add('precios')
  }

  if (
    JSON.stringify(codigosDeBarraLlenos(actual.codigosBarra)) !== JSON.stringify(codigosDeBarraLlenos(base.codigosBarra)) ||
    JSON.stringify(codigosDeProveedorLlenos(actual.codigosProveedor)) !== JSON.stringify(codigosDeProveedorLlenos(base.codigosProveedor))
  ) {
    sucias.add('codigos')
  }

  return sucias
}

export type MotivoDeBloqueo =
  | 'nombre'
  | 'tamano'
  | 'area'
  | 'alicuota'
  | 'bulto'
  | 'empresas'
  | 'familia'
  | 'familia_nueva'
  | 'codigo_barra_repetido'
  | 'codigo_proveedor_incompleto'
  | 'codigo_proveedor_repetido'
  | 'catalogos'

export type EntornoDeValidacion = {
  familias: readonly FamiliaListado[]
  contexto: ContextoDeBloqueo
  /** Alguno de los catálogos que el alta exige no cargó. */
  catalogosFallidos: boolean
  /** El costo no sale del formulario (lo calcula la receta): lo que solo sirve para cargarlo no bloquea. */
  sinCostoPropio?: boolean
}

function hayRepetidos(valores: readonly string[]): boolean {
  return new Set(valores).size !== valores.length
}

/** Lo que impide guardar, en el orden de las pestañas. Espeja las exigencias del formulario de siempre: el servidor sigue
 * siendo la autoridad. */
export function motivosDeBloqueo(estado: EstadoDelEditor, entorno: EntornoDeValidacion): MotivoDeBloqueo[] {
  const motivos: MotivoDeBloqueo[] = []
  const f = estado.formulario

  if (entorno.catalogosFallidos) motivos.push('catalogos')
  if (!tieneNombre(f)) motivos.push('nombre')
  if (tamanoInvalido(f.tamano)) motivos.push('tamano')
  if (f.idArea === '') motivos.push('area')
  if (f.idAlicuotaIva === '') motivos.push('alicuota')
  if (entorno.sinCostoPropio !== true && bultoSinUnidades(f.costoListaPor, parsearNumeroDecimal(f.unidadesPorBulto))) motivos.push('bulto')
  if (!f.disponibleParaTodas && f.idsEmpresas.length === 0) motivos.push('empresas')
  if (!entorno.contexto.familiaLista) motivos.push('familia')
  if (f.idFamilia === '' && f.nombreFamiliaNueva !== '' && validarNombreDeFamilia(f.nombreFamiliaNueva, entorno.familias) !== '') {
    motivos.push('familia_nueva')
  }

  const barras = codigosDeBarraLlenos(estado.codigosBarra)
  if (hayRepetidos(barras)) motivos.push('codigo_barra_repetido')

  const filas = codigosDeProveedorLlenos(estado.codigosProveedor)
  if (filas.some((fila) => fila.idProveedor === '' && fila.codigo !== '')) motivos.push('codigo_proveedor_incompleto')
  if (hayRepetidos(filas.filter((fila) => fila.idProveedor !== '' && fila.codigo !== '').map((fila) => `${fila.idProveedor}|${fila.codigo}`))) {
    motivos.push('codigo_proveedor_repetido')
  }

  return motivos
}

type DatosConCosto = {
  costoLista?: number | null
  costoListaPor?: CostoListaPor | null
  descuentoProveedor?: number | null
  impuestoInterno?: number | null
  unidadesPorBulto?: number | null
}

/** El costo de un compuesto es el de su receta: no viaja uno cargado, ni una base por bulto que el servidor rechazaría. */
export function sinCostoCargado<T extends DatosConCosto>(datos: T): T {
  const porBultoSinUnidades = datos.costoListaPor === 'Bulto' && bultoSinUnidades('Bulto', datos.unidadesPorBulto ?? null)
  return {
    ...datos,
    costoLista: null,
    descuentoProveedor: 0,
    impuestoInterno: 0,
    ...(porBultoSinUnidades ? { costoListaPor: 'Unidad' as const } : {}),
  }
}

/** El pedido de `POST /api/articulos/guardado`. Las filas vacías que el editor deja al final para el próximo código no viajan,
 * los precios solo si el alta no es de una familia existente (los hereda y el servidor rechaza los demás) y un artículo por
 * importe nunca viaja como online. */
export function construirGuardadoDeAlta(estado: EstadoDelEditor, listas: readonly ListaPrecioListado[]): GuardadoDeAltaDeArticulo {
  const f = estado.formulario
  const guardado: GuardadoDeAltaDeArticulo = {
    datos: aAlta(f),
    disponibleVenta: estado.disponibleVenta,
    disponibleOnline: f.unidadVenta === 'Importe' ? false : estado.disponibleOnline,
  }

  const barras = codigosDeBarraLlenos(estado.codigosBarra)
  if (barras.length > 0) guardado.codigosBarra = barras

  const proveedores = codigosDeProveedorLlenos(estado.codigosProveedor).flatMap((fila) =>
    fila.idProveedor === '' || fila.codigo === '' ? [] : [{ idProveedor: fila.idProveedor, codigo: fila.codigo }],
  )
  if (proveedores.length > 0) guardado.codigosProveedor = proveedores

  if (f.idFamilia === '') {
    const fijas = new Set(listas.filter((l) => l.modo === 'Fija').map((l) => l.id))
    const precios = preciosCargados(estado.precios)
      .filter(([id]) => fijas.has(id))
      .map(([idListaPrecio, precio]) => ({ idListaPrecio, precio }))
    if (precios.length > 0) guardado.precios = precios
  }

  return guardado
}

/** Precio de una lista derivada: el de su base con el porcentaje, a 2 decimales; `null` mientras la base no tiene precio. */
export function precioDeLaLista(
  lista: ListaPrecioListado,
  listas: readonly ListaPrecioListado[],
  precios: Record<number, number | null>,
  profundidad = 0,
): number | null {
  if (lista.modo === 'Fija') return precios[lista.id] ?? null
  if (lista.idListaBase === null || profundidad > listas.length) return null

  const base = listas.find((l) => l.id === lista.idListaBase)
  if (base === undefined) return null
  const precioBase = precioDeLaLista(base, listas, precios, profundidad + 1)
  return precioBase === null ? null : redondearImporte(precioBase * (1 + (lista.porcentaje ?? 0) / 100))
}

/** "Minorista +5 %" / "Minorista −15 %". */
export function descripcionDeLaDerivada(lista: ListaPrecioListado, listas: readonly ListaPrecioListado[]): string {
  const base = listas.find((l) => l.id === lista.idListaBase)?.nombre ?? ''
  const porcentaje = lista.porcentaje ?? 0
  const texto = String(Math.abs(porcentaje)).replace('.', ',')
  return `${base} ${porcentaje < 0 ? '−' : '+'}${texto} %`.trim()
}

export type ErrorDeGuardado = { mensaje: string }

const MENSAJES_DE_RECHAZO: Record<string, string> = {
  codigo_barra_repetido: 'Hay un código de barra repetido en la lista.',
  codigo_proveedor_repetido: 'Hay un código de proveedor repetido en la lista.',
  lista_de_precio_repetida: 'Hay una lista de precios repetida.',
  codigo_proveedor_en_datos: 'El código del proveedor se carga en la pestaña Códigos.',
  precios_de_la_familia: 'Los precios los toma de la familia: no se cargan acá.',
  articulo_por_importe_no_publicable: 'Un artículo por importe no puede estar disponible online.',
  datos_requeridos: 'Faltan datos del artículo.',
}

/** Los rechazos del servidor cuyo texto nombra el código tomado: se muestra el suyo y, sin texto, el de acá. */
const CONFLICTOS_CON_TEXTO_DEL_SERVIDOR: Record<string, string> = {
  codigo_barra_duplicado: 'Un código de barra ya lo tiene otro artículo.',
  codigo_proveedor_duplicado: 'Un código de proveedor ya lo tiene otro artículo de ese proveedor.',
}

/** El mensaje de un guardado rechazado. Los rechazos de familia conservan el camino del formulario de siempre. */
export function mensajeDeGuardadoRechazado(e: unknown, nombreDelArticulo: string, nombreDeFamiliaNueva: string): string {
  if (!(e instanceof ErrorApi)) return 'No se pudo guardar.'

  if (nombreDeFamiliaNueva !== '') {
    const rechazo = rechazoDeLaFamiliaNuevaEnElAlta(e.estado, e.codigo, nombreDelArticulo)
    if (rechazo !== null) return rechazo
  }
  if (e.estado === 409 && e.codigo === CODIGO_NOMINAL_DISTINTO_DE_FAMILIA) return avisoDeNominalDistintoDeFamilia(e.datos, e.message)

  const propio = MENSAJES_DE_RECHAZO[e.codigo]
  if (e.estado === 400 && propio !== undefined) return propio

  const delConflicto = CONFLICTOS_CON_TEXTO_DEL_SERVIDOR[e.codigo]
  if (e.estado === 409 && delConflicto !== undefined) return e.message.trim() || delConflicto

  return e.message.trim() || 'No se pudo guardar.'
}

/** Advertencia no bloqueante de un código de barra tipeado (no parece un GTIN estándar); `null` si no hay nada que avisar. */
export function advertenciaDelCodigo(codigo: string): string | null {
  return advertenciaDeCodigoBarra(codigo.trim())
}
