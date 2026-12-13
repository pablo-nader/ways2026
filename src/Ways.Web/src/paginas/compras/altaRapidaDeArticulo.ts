import { ErrorApi } from '../../api/cliente'
import type { AltaArticulo } from '../../api/tipos'
import { redondearImporte } from '../../formato/importes'
import { parsearNumeroDecimal } from '../../formato/numeros'
import { mensajeDeFalloDeEscritura } from '../familias/mensajes'
import { aAlta, formularioVacio } from '../articulos/FormularioArticulo'
import type { PrecargaDeAlta } from '../articulos/useFormularioDeArticulo'
import type { CifrasDePrecio } from './margenYPrecio'

export const LARGO_MAXIMO_NOMBRE = 150
export const LARGO_MAXIMO_CODIGO_BARRA = 50
/** `precios.precio` es `numeric(14,2)`: el servidor rechaza (`precio_invalido`) lo que se pase de este tope. */
export const PRECIO_MAXIMO = 999999999999.99
/** `articulos.unidades_por_bulto` es `numeric(10,2)`: el servidor rechaza (`unidades_por_bulto_invalido`) lo que se pase. */
export const UNIDADES_POR_BULTO_MAXIMO = 99999999.99

/** La unidad de venta que ofrece el alta rápida: "Por importe" necesita una tecla de atajo y queda para el formulario completo. */
export type UnidadDeAltaRapida = 'Unidad' | 'Peso'

export type FormularioDeAltaRapida = CifrasDePrecio & {
  nombre: string
  codigoBarra: string
  /** `''`: sin elegir; el modal usa entonces el valor por defecto del catálogo. */
  idArea: number | ''
  idCategoria: number | ''
  idMarca: number | ''
  idGrupo: number | ''
  idAlicuotaIva: number | ''
  unidadVenta: UnidadDeAltaRapida
  /** Texto del campo; vacío si el artículo no se compra por bulto. */
  unidadesPorBulto: string
}

export type CampoConError = 'nombre' | 'codigoBarra' | 'idArea' | 'idAlicuotaIva' | 'unidadesPorBulto' | 'costo' | 'precio'

export type ErroresDeAltaRapida = Partial<Record<CampoConError, string>>

/** Lo que el alta toma de la compra y no se tipea en el modal. */
export type ContextoDeAltaRapida = {
  idProveedor: number | null
  /** El código que la fila tipeó para el proveedor de la compra. */
  codigoProveedor: string
  /** Si el costo tipeado ya trae el IVA (lo fija el modo de precios del comprobante). */
  costoIncluyeIva: boolean
}

/** El formulario con lo que la fila adelantó (nombre, costo, alícuota), a partir de la misma precarga del alta completa. */
export function formularioInicialDeAltaRapida(precarga: PrecargaDeAlta): FormularioDeAltaRapida {
  const campos = precarga.campos ?? {}
  const costo = campos.costoLista === undefined || campos.costoLista === '' ? null : Number(campos.costoLista)

  return {
    nombre: campos.nombre ?? '',
    codigoBarra: '',
    idArea: '',
    idCategoria: '',
    idMarca: '',
    idGrupo: '',
    idAlicuotaIva: campos.idAlicuotaIva ?? '',
    unidadVenta: 'Unidad',
    unidadesPorBulto: '',
    costo: costo !== null && Number.isFinite(costo) ? costo : null,
    margen: null,
    precio: null,
  }
}

/**
 * Lo que el alta rápida lleva al formulario completo al pasar a él: todo campo que el formulario completo también
 * tiene. El código de barras, el margen y el precio de venta no tienen lugar ahí (se cargan después de crear).
 */
export function precargaDeAltaCompleta(
  f: FormularioDeAltaRapida,
  efectivos: { idArea: number | ''; idAlicuotaIva: number | '' },
  contexto: ContextoDeAltaRapida,
): PrecargaDeAlta {
  const campos: NonNullable<PrecargaDeAlta['campos']> = {
    nombre: f.nombre,
    idArea: efectivos.idArea,
    idCategoria: f.idCategoria,
    idMarca: f.idMarca,
    idGrupo: f.idGrupo,
    idAlicuotaIva: efectivos.idAlicuotaIva,
    unidadVenta: f.unidadVenta,
    unidadesPorBulto: f.unidadesPorBulto,
    costoLista: f.costo === null ? '' : String(redondearImporte(f.costo, 2)),
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: contexto.costoIncluyeIva,
  }
  if (contexto.idProveedor !== null) campos.idProveedorHabitual = contexto.idProveedor
  return { campos, codigoProveedor: contexto.codigoProveedor }
}

/** Lo que falta o sobra antes de pedir nada; vacío cuando está listo. `idArea` e `idAlicuotaIva` son los efectivos (con el valor por defecto). */
export function erroresDeAltaRapida(
  f: FormularioDeAltaRapida,
  efectivos: { idArea: number | ''; idAlicuotaIva: number | '' },
): ErroresDeAltaRapida {
  const errores: ErroresDeAltaRapida = {}
  if (f.nombre.trim() === '') errores.nombre = 'Ingresá el nombre.'
  if (f.codigoBarra.trim().length > LARGO_MAXIMO_CODIGO_BARRA) {
    errores.codigoBarra = `Hasta ${LARGO_MAXIMO_CODIGO_BARRA} caracteres.`
  }
  if (efectivos.idArea === '') errores.idArea = 'Elegí el área.'
  if (efectivos.idAlicuotaIva === '') errores.idAlicuotaIva = 'Elegí el IVA.'
  const porBulto = parsearNumeroDecimal(f.unidadesPorBulto)
  if (f.unidadesPorBulto.trim() !== '' && (porBulto === null || porBulto > UNIDADES_POR_BULTO_MAXIMO)) {
    errores.unidadesPorBulto = 'Las unidades por bulto no son válidas.'
  }
  if (f.costo !== null && f.costo < 0) errores.costo = 'El costo no puede ser negativo.'
  if (f.precio !== null && (f.precio < 0 || f.precio > PRECIO_MAXIMO)) errores.precio = 'El precio no es válido.'
  return errores
}

/**
 * El cuerpo de `POST /api/articulos`: el mismo mapeo y los mismos valores por defecto que el alta completa (`aAlta`), con
 * el proveedor de la compra como habitual. Cada campo opcional viaja solo con valor: el código de barras no vacío, el
 * precio de la lista General cuando se tipeó y el código del proveedor cuando hay proveedor.
 */
export function aAltaRapida(
  f: FormularioDeAltaRapida,
  efectivos: { idArea: number | ''; idAlicuotaIva: number | '' },
  contexto: ContextoDeAltaRapida,
): AltaArticulo {
  const base = aAlta({
    ...formularioVacio(),
    nombre: f.nombre,
    nombrePersonalizado: true,
    idArea: efectivos.idArea,
    idCategoria: f.idCategoria,
    idMarca: f.idMarca,
    idGrupo: f.idGrupo,
    idProveedorHabitual: contexto.idProveedor ?? '',
    idAlicuotaIva: efectivos.idAlicuotaIva,
    unidadVenta: f.unidadVenta,
    unidadesPorBulto: f.unidadesPorBulto,
    costoLista: f.costo === null ? '' : String(f.costo),
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: contexto.costoIncluyeIva,
  })

  const codigoBarra = f.codigoBarra.trim()
  const codigoProveedor = contexto.codigoProveedor.trim()
  return {
    ...base,
    ...(contexto.idProveedor !== null && codigoProveedor !== '' ? { codigoProveedor } : {}),
    ...(codigoBarra !== '' ? { codigoBarra } : {}),
    ...(f.precio !== null ? { precioGeneral: f.precio } : {}),
  }
}

/** El rechazo de un alta: el campo al que corresponde, si lo hay, y el texto. Lo no previsto es del formulario entero. */
export type RechazoDeAltaRapida = { campo: CampoConError | null; mensaje: string }

export function rechazoDeAltaRapida(error: unknown): RechazoDeAltaRapida {
  if (error instanceof ErrorApi) {
    switch (error.codigo) {
      case 'codigo_barra_duplicado':
        return { campo: 'codigoBarra', mensaje: 'Ya hay un artículo con ese código de barras.' }
      case 'codigo_barra_muy_largo':
        return { campo: 'codigoBarra', mensaje: `Hasta ${LARGO_MAXIMO_CODIGO_BARRA} caracteres.` }
      case 'unidades_por_bulto_invalido':
        return { campo: 'unidadesPorBulto', mensaje: 'Las unidades por bulto no son válidas.' }
      case 'precio_invalido':
        return { campo: 'precio', mensaje: 'El precio no es válido.' }
      case 'precio_general_con_familia':
        return { campo: 'precio', mensaje: 'Un artículo de una familia toma los precios de la familia.' }
      case 'lista_precio_default_inexistente':
        return { campo: null, mensaje: 'No se pudo cargar el precio: no hay una lista General. Probá de nuevo sin precio o avisá al administrador.' }
      case 'lista_no_es_fija':
        return { campo: null, mensaje: 'No se pudo cargar el precio: la lista General se deriva de otra. Probá de nuevo sin precio.' }
    }
  }
  return { campo: null, mensaje: mensajeDeFalloDeEscritura(error, 'crear el artículo') }
}

/** Nombre de la alícuota para el selector: el porcentaje solo se agrega si el nombre del catálogo no lo dice ya. */
export function etiquetaDeAlicuota(alicuota: { nombre: string; porcentaje: number }): string {
  return alicuota.nombre.includes('%') ? alicuota.nombre : `${alicuota.nombre} (${String(alicuota.porcentaje).replace('.', ',')}%)`
}
