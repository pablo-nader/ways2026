const PESOS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const
const CANTIDAD_DE_DIGITOS = 11

const soloDigitos = (texto: string) => texto.replace(/[^0-9]/g, '')

/** Espejo de `ValidadorDeCuit` del servidor: once dígitos (el resto se ignora) y el último es el verificador. */
export function esCuitValido(texto: string): boolean {
  const digitos = soloDigitos(texto)
  if (digitos.length !== CANTIDAD_DE_DIGITOS) return false

  const suma = PESOS.reduce((total, peso, i) => total + peso * Number(digitos[i]), 0)
  const resto = 11 - (suma % 11)
  const verificador = resto === 11 ? 0 : resto === 10 ? 9 : resto

  return Number(digitos[10]) === verificador
}

/** El error a mostrar bajo el campo, o `null`. Un CUIT vacío es válido (es opcional) y el que ya estaba guardado no se
 * revalida mientras no cambie, igual que en el servidor. */
export function errorDeCuit(texto: string, guardado: string | null): string | null {
  const limpio = texto.trim()
  if (limpio === '' || limpio === guardado || esCuitValido(limpio)) return null

  const cargados = soloDigitos(limpio).length

  return cargados === CANTIDAD_DE_DIGITOS
    ? 'El dígito verificador no coincide: revisá el número.'
    : `Tiene que tener 11 dígitos (${cargados} cargados).`
}
