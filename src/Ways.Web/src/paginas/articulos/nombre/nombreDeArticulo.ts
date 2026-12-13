import type {
  ArticuloBaseListado,
  CaracteristicasDeArticulo,
  PresentacionListado,
  ProductoListado,
  UnidadMedidaListado,
  VarianteListado,
  MarcaListado,
} from '../../../api/tipos'
import { formatearNumeroDecimal, parsearNumeroDecimal } from '../../../formato/numeros'

/** Las partes del nombre dentro del formulario de artículo. `nombre` es el guardado o el tipeado; con nombre automático lo
 * que se muestra sale de `nombreVigente`. */
export type CamposDeNombre = {
  nombre: string
  nombrePersonalizado: boolean
  idArticuloBase: number | ''
  idProducto: number | ''
  idMarca: number | ''
  idVariante: number | ''
  idPresentacion: number | ''
  tamano: string
  idUnidadMedida: number | ''
}

export type CatalogosDeNombre = {
  bases: ArticuloBaseListado[]
  productos: ProductoListado[]
  marcas: MarcaListado[]
  variantes: VarianteListado[]
  presentaciones: PresentacionListado[]
  unidadesDeMedida: UnidadMedidaListado[]
  alCrearBase: (base: ArticuloBaseListado) => void
  alCrearProducto: (producto: ProductoListado) => void
  alCrearMarca: (marca: MarcaListado) => void
  alCrearVariante: (variante: VarianteListado) => void
  alCrearPresentacion: (presentacion: PresentacionListado) => void
  alCrearUnidadDeMedida: (unidad: UnidadMedidaListado) => void
}

export type PartesDelNombre = {
  producto?: string | null
  marca?: string | null
  variante?: string | null
  abreviaturaPresentacion?: string | null
  tamano?: number | null
  abreviaturaUnidad?: string | null
}

function tamanoConUnidad(tamano: number | null | undefined, abreviatura: string | null | undefined): string {
  if (tamano === null || tamano === undefined || tamano === 0) return ''
  const numero = formatearNumeroDecimal(tamano)
  const unidad = (abreviatura ?? '').trim()
  return unidad.toLowerCase() === 'un' ? `x${numero}` : `${numero}${unidad}`
}

/** La misma regla que `NombreDeArticulo.Componer` del servidor, que es la autoridad: acá solo se anticipa en pantalla. */
export function componerNombre(partes: PartesDelNombre): string {
  return [
    partes.producto,
    partes.marca,
    partes.variante,
    partes.abreviaturaPresentacion,
    tamanoConUnidad(partes.tamano, partes.abreviaturaUnidad),
  ]
    .map((parte) => (parte ?? '').trim())
    .filter((parte) => parte !== '')
    .join(' ')
}

/** El tamaño tipeado, o `null` si está vacío o no es un número mayor que cero con hasta tres decimales. */
export function tamanoDesdeTexto(texto: string): number | null {
  const valor = parsearNumeroDecimal(texto)
  return valor === null || valor <= 0 || !/^\d*([.,]\d{0,3})?$/.test(texto.trim()) ? null : valor
}

export function tamanoInvalido(texto: string): boolean {
  return texto.trim() !== '' && tamanoDesdeTexto(texto) === null
}

/** `undefined`: el id está elegido pero el catálogo todavía no lo trae. */
function buscar<T extends { id: number }>(lista: readonly T[], id: number | ''): T | null | undefined {
  return id === '' ? null : lista.find((item) => item.id === id)
}

type Catalogos = Pick<CatalogosDeNombre, 'productos' | 'marcas' | 'variantes' | 'presentaciones' | 'unidadesDeMedida'>

/** El nombre a mostrar: el tipeado si es personalizado; si es automático, el que se compone con lo elegido. Con una parte que
 * los catálogos no traen (todavía) se muestra el guardado, nunca uno incompleto. */
export function nombreVigente(campos: CamposDeNombre, catalogos: Catalogos): string {
  if (campos.nombrePersonalizado) return campos.nombre

  const producto = buscar(catalogos.productos, campos.idProducto)
  const marca = buscar(catalogos.marcas, campos.idMarca)
  const variante = buscar(catalogos.variantes, campos.idVariante)
  const presentacion = buscar(catalogos.presentaciones, campos.idPresentacion)
  const unidad = buscar(catalogos.unidadesDeMedida, campos.idUnidadMedida)

  if (producto === undefined || marca === undefined || variante === undefined || presentacion === undefined || unidad === undefined) {
    return campos.nombre
  }

  return componerNombre({
    producto: producto?.nombre,
    marca: marca?.nombre,
    variante: variante?.nombre,
    abreviaturaPresentacion: presentacion?.abreviatura,
    tamano: tamanoDesdeTexto(campos.tamano),
    abreviaturaUnidad: unidad?.abreviatura,
  })
}

/** Hay nombre que guardar: el tipeado, o al menos una parte de la que componerlo. */
export function tieneNombre(campos: CamposDeNombre): boolean {
  if (campos.nombrePersonalizado) return campos.nombre.trim() !== ''
  return (
    campos.idProducto !== '' ||
    campos.idMarca !== '' ||
    campos.idVariante !== '' ||
    campos.idPresentacion !== '' ||
    tamanoDesdeTexto(campos.tamano) !== null
  )
}

/** Para comparar contra lo guardado: con nombre automático el texto no cuenta, porque no viaja. */
export function sinNombreAutomatico<T extends Pick<CamposDeNombre, 'nombre' | 'nombrePersonalizado'>>(campos: T): T {
  return campos.nombrePersonalizado ? campos : { ...campos, nombre: '' }
}

const idONulo = (id: number | '') => (id === '' ? null : id)

/** Con artículo base el producto y la variante no viajan: el servidor copia los de la base. */
export function caracteristicasDelFormulario(campos: CamposDeNombre): CaracteristicasDeArticulo {
  const conBase = campos.idArticuloBase !== ''
  return {
    idArticuloBase: idONulo(campos.idArticuloBase),
    idProducto: conBase ? null : idONulo(campos.idProducto),
    idVariante: conBase ? null : idONulo(campos.idVariante),
    idPresentacion: idONulo(campos.idPresentacion),
    tamano: tamanoDesdeTexto(campos.tamano),
    idUnidadMedida: idONulo(campos.idUnidadMedida),
    nombrePersonalizado: campos.nombrePersonalizado,
  }
}
