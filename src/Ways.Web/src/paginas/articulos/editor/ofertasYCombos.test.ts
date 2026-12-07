import { describe, expect, it } from 'vitest'
import type { ComboListado, OfertaListado } from '../../../api/tipos'
import {
  alcanceDeOferta,
  combosDelArticulo,
  estadoDeOferta,
  filaDeCombo,
  filaDeOferta,
  formularioDeComboConArticulo,
  formularioDeComboConFamilia,
  hoyLocalISO,
} from './ofertasYCombos'

function oferta(sobrescribir: Partial<OfertaListado> = {}): OfertaListado {
  return {
    id: 1,
    nombre: '2x1',
    idEmpresa: null,
    idArticulo: null,
    idGrupo: null,
    idCategoria: null,
    idFamilia: 7,
    fechaDesde: null,
    fechaHasta: null,
    horaDesde: null,
    horaHasta: null,
    diasSemana: [],
    cantidadMinima: null,
    soloMultiplos: false,
    precioUnitario: null,
    porcentaje: 15,
    importeFijo: null,
    prioridad: 1,
    acumulable: false,
    activo: true,
    disponibleOnline: true,
    idsListas: [],
    ...sobrescribir,
  }
}

function combo(sobrescribir: Partial<ComboListado> = {}): ComboListado {
  return {
    id: 1,
    codigo: 1,
    nombre: 'Fernet + Coca',
    precio: 18900,
    idEmpresa: null,
    activo: true,
    disponibleOnline: true,
    componentes: [
      { idArticulo: 10, idFamilia: null, nombre: 'Fernet', cantidad: 1, disponible: true },
      { idArticulo: null, idFamilia: 7, nombre: 'Gaseosas', cantidad: 2, disponible: true },
    ],
    ...sobrescribir,
  }
}

describe('estadoDeOferta', () => {
  const hoy = '2026-12-06'

  it('una oferta inactiva es Inactiva aunque su fecha rija', () => {
    expect(estadoDeOferta(oferta({ activo: false }), hoy)).toBe('Inactiva')
  })

  it('sin fechas rige siempre', () => {
    expect(estadoDeOferta(oferta(), hoy)).toBe('Vigente')
  })

  it('con fecha de inicio futura está Programada', () => {
    expect(estadoDeOferta(oferta({ fechaDesde: '2026-12-13' }), hoy)).toBe('Programada')
  })

  it('con fecha de fin pasada está Vencida', () => {
    expect(estadoDeOferta(oferta({ fechaHasta: '2026-12-05' }), hoy)).toBe('Vencida')
  })

  it('el día de inicio y el de fin cuentan como vigentes', () => {
    expect(estadoDeOferta(oferta({ fechaDesde: '2026-12-06', fechaHasta: '2026-12-06' }), hoy)).toBe('Vigente')
  })

  it('una fecha con hora se compara por su día', () => {
    expect(estadoDeOferta(oferta({ fechaDesde: '2026-12-06T00:00:00' }), hoy)).toBe('Vigente')
  })
})

describe('hoyLocalISO', () => {
  it('es el día local con ceros a la izquierda', () => {
    expect(hoyLocalISO(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})

describe('alcanceDeOferta', () => {
  it('nombra el alcance de la oferta', () => {
    expect(alcanceDeOferta(oferta({ idArticulo: 3, idFamilia: null }))).toBe('Artículo')
    expect(alcanceDeOferta(oferta())).toBe('Familia')
    expect(alcanceDeOferta(oferta({ idFamilia: null, idGrupo: 4 }))).toBe('Grupo')
    expect(alcanceDeOferta(oferta({ idFamilia: null, idCategoria: 5 }))).toBe('Categoría')
  })
})

describe('filaDeOferta', () => {
  it('lleva los textos que la celda muestra', () => {
    const fila = filaDeOferta(oferta(), '2026-12-06')

    expect(fila).toMatchObject({ alcance: 'Familia', beneficio: '15% de descuento', vigencia: 'Siempre', estado: 'Vigente' })
  })
})

describe('combosDelArticulo', () => {
  const todos = [
    combo({ id: 1 }),
    combo({ id: 2, componentes: [{ idArticulo: 99, idFamilia: null, nombre: 'Otro', cantidad: 1, disponible: true }] }),
    combo({ id: 3, componentes: [{ idArticulo: 10, idFamilia: null, nombre: 'Fernet', cantidad: 1, disponible: true }] }),
  ]

  it('trae los combos donde el artículo o su familia son componente', () => {
    expect(combosDelArticulo(todos, 10, 7).map((c) => c.id)).toEqual([1, 3])
  })

  it('sin familia solo cuentan los combos del artículo', () => {
    expect(combosDelArticulo(todos, 10, null).map((c) => c.id)).toEqual([1, 3])
    expect(combosDelArticulo(todos, 55, null)).toEqual([])
  })

  it('un combo que solo lleva a la familia alcanza al miembro', () => {
    expect(combosDelArticulo(todos, 55, 7).map((c) => c.id)).toEqual([1])
  })
})

describe('filaDeCombo', () => {
  it('dice cómo entra el artículo: por sí mismo o por la familia', () => {
    expect(filaDeCombo(combo(), 10).entraComo).toBe('Artículo')
    expect(filaDeCombo(combo(), 55).entraComo).toBe('Familia')
  })

  it('resume los componentes y marca los no disponibles', () => {
    const fila = filaDeCombo(
      combo({ activo: false, componentes: [{ idArticulo: 10, idFamilia: null, nombre: 'Fernet', cantidad: 1, disponible: false }] }),
      10,
    )

    expect(fila.componentes).toContain('Fernet')
    expect(fila.estado).toBe('Inactivo')
    expect(fila.conComponentesNoDisponibles).toBe(true)
  })
})

describe('formularios de alta de un combo', () => {
  it('con el artículo como primer componente, cantidad 1, y dos filas en total', () => {
    const f = formularioDeComboConArticulo(10, 'Fernet', 'Unidad')

    expect(f.id).toBeNull()
    expect(f.componentes).toHaveLength(2)
    expect(f.componentes[0]).toMatchObject({ tipo: 'Articulo', idArticulo: 10, nombre: 'Fernet', cantidad: '1', unidadVenta: 'Unidad' })
    expect(f.componentes[1]).toMatchObject({ idArticulo: '', idFamilia: '' })
  })

  it('con la familia como primer componente', () => {
    const f = formularioDeComboConFamilia(7, 'Gaseosas')

    expect(f.componentes[0]).toMatchObject({ tipo: 'Familia', idFamilia: 7, nombre: 'Gaseosas', cantidad: '1' })
    expect(f.componentes).toHaveLength(2)
  })
})
