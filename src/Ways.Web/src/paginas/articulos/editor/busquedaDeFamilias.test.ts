import { describe, expect, it } from 'vitest'
import type { FamiliaListado } from '../../../api/tipos'
import { coincidenciasDeFamilias, MAXIMO_DE_COINCIDENCIAS } from './busquedaDeFamilias'

function familia(id: number, nombre: string, sobrescribir: Partial<FamiliaListado> = {}): FamiliaListado {
  return { id, nombre, activo: true, cantidadArticulos: 2, ...sobrescribir }
}

describe('coincidenciasDeFamilias', () => {
  const familias = [familia(1, 'Gaseosas'), familia(2, 'Galletitas'), familia(3, 'Lácteos'), familia(4, 'Gaseosas viejas', { activo: false })]

  it('con menos de dos letras no ofrece ninguna', () => {
    expect(coincidenciasDeFamilias(familias, '')).toEqual([])
    expect(coincidenciasDeFamilias(familias, ' g ')).toEqual([])
  })

  it('filtra por contenido sin distinguir mayúsculas ni tildes', () => {
    expect(coincidenciasDeFamilias(familias, 'GAS').map((f) => f.id)).toEqual([1])
    expect(coincidenciasDeFamilias(familias, 'lacteos').map((f) => f.id)).toEqual([3])
  })

  it('omite las inactivas y las vacías', () => {
    expect(coincidenciasDeFamilias([familia(5, 'Vacía', { cantidadArticulos: 0 }), familia(6, 'Vacía dos')], 'vac').map((f) => f.id)).toEqual([6])
  })

  it('devuelve como mucho diez', () => {
    const muchas = Array.from({ length: 15 }, (_, i) => familia(i + 1, `Sabor ${i}`))
    expect(coincidenciasDeFamilias(muchas, 'sabor')).toHaveLength(MAXIMO_DE_COINCIDENCIAS)
  })
})
