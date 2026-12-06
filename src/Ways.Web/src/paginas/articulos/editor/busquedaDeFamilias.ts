import type { FamiliaListado } from '../../../api/tipos'

export const MINIMO_DE_LETRAS = 2
export const MAXIMO_DE_COINCIDENCIAS = 10

function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/**
 * Las familias que se ofrecen para una consulta: nunca se lista todo. Con menos de dos letras no hay ninguna, y después solo las
 * activas con algún miembro vivo cuyo nombre contiene el texto (sin distinguir mayúsculas ni tildes), hasta diez.
 */
export function coincidenciasDeFamilias(familias: readonly FamiliaListado[], consulta: string): FamiliaListado[] {
  const termino = normalizar(consulta.trim())
  if (termino.length < MINIMO_DE_LETRAS) return []

  return familias
    .filter((f) => f.activo && f.cantidadArticulos > 0 && normalizar(f.nombre).includes(termino))
    .slice(0, MAXIMO_DE_COINCIDENCIAS)
}
