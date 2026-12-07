/**
 * Lo que la pestaña "Ofertas" del editor muestra de las ofertas y los combos que alcanzan al artículo. Módulo puro, sin React ni
 * fetch (web-descriptor-tests): cada fila lleva ya los textos que la celda muestra, para que la grilla ordene por lo que se ve.
 */
import { resumenDeComponentes, tieneComponentesNoDisponibles, filaDeComponenteVacia, formularioComboVacio, type FormularioCombo } from '../../../api/combosAbm'
import { textoDeBeneficio } from '../../../api/ofertas'
import type { ComboListado, OfertaListado, UnidadVenta } from '../../../api/tipos'
import { textoDeVigencia } from '../ofertasDelArticulo'

export type EstadoDeOferta = 'Vigente' | 'Programada' | 'Vencida' | 'Inactiva'

/** `hoy` es el día local en `AAAA-MM-DD`: las fechas de una oferta son días, no instantes. */
export function estadoDeOferta(oferta: Pick<OfertaListado, 'activo' | 'fechaDesde' | 'fechaHasta'>, hoy: string): EstadoDeOferta {
  if (!oferta.activo) return 'Inactiva'
  if (oferta.fechaDesde !== null && oferta.fechaDesde.slice(0, 10) > hoy) return 'Programada'
  if (oferta.fechaHasta !== null && oferta.fechaHasta.slice(0, 10) < hoy) return 'Vencida'
  return 'Vigente'
}

export function hoyLocalISO(ahora = new Date()): string {
  const mes = String(ahora.getMonth() + 1).padStart(2, '0')
  const dia = String(ahora.getDate()).padStart(2, '0')
  return `${ahora.getFullYear()}-${mes}-${dia}`
}

export function alcanceDeOferta(oferta: Pick<OfertaListado, 'idArticulo' | 'idFamilia' | 'idGrupo' | 'idCategoria'>): string {
  if (oferta.idArticulo !== null) return 'Artículo'
  if (oferta.idFamilia !== null) return 'Familia'
  if (oferta.idGrupo !== null) return 'Grupo'
  return 'Categoría'
}

export type FilaDeOferta = {
  oferta: OfertaListado
  alcance: string
  beneficio: string
  vigencia: string
  estado: EstadoDeOferta
}

export function filaDeOferta(oferta: OfertaListado, hoy: string): FilaDeOferta {
  return {
    oferta,
    alcance: alcanceDeOferta(oferta),
    beneficio: textoDeBeneficio(oferta),
    vigencia: textoDeVigencia(oferta),
    estado: estadoDeOferta(oferta, hoy),
  }
}

/** Los combos donde el artículo, o su familia, es componente. */
export function combosDelArticulo(combos: readonly ComboListado[], idArticulo: number, idFamilia: number | null): ComboListado[] {
  return combos.filter((combo) =>
    combo.componentes.some((c) => c.idArticulo === idArticulo || (idFamilia !== null && c.idFamilia === idFamilia)),
  )
}

export type FilaDeCombo = {
  combo: ComboListado
  /** Cómo entra el artículo: por sí mismo o por su familia. */
  entraComo: 'Artículo' | 'Familia'
  componentes: string
  estado: 'Activo' | 'Inactivo'
  conComponentesNoDisponibles: boolean
}

export function filaDeCombo(combo: ComboListado, idArticulo: number): FilaDeCombo {
  return {
    combo,
    entraComo: combo.componentes.some((c) => c.idArticulo === idArticulo) ? 'Artículo' : 'Familia',
    componentes: resumenDeComponentes(combo.componentes),
    estado: combo.activo ? 'Activo' : 'Inactivo',
    conComponentesNoDisponibles: tieneComponentesNoDisponibles(combo),
  }
}

/** El alta de un combo con este artículo como primer componente (cantidad 1). */
export function formularioDeComboConArticulo(idArticulo: number, nombre: string, unidadVenta: UnidadVenta): FormularioCombo {
  const vacio = formularioComboVacio()
  const primera = { ...filaDeComponenteVacia('Articulo'), idArticulo, nombre, unidadVenta }
  return { ...vacio, componentes: [primera, ...vacio.componentes.slice(1)] }
}

/** El alta de un combo con la familia como primer componente (cantidad 1). */
export function formularioDeComboConFamilia(idFamilia: number, nombre: string): FormularioCombo {
  const vacio = formularioComboVacio()
  const primera = { ...filaDeComponenteVacia('Familia'), idFamilia, nombre }
  return { ...vacio, componentes: [primera, ...vacio.componentes.slice(1)] }
}
