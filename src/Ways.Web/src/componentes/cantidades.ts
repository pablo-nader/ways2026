/** Entero sin decimales, con fracción siempre 3 decimales; "." de miles y "," decimal sin depender de ICU. */
export function formatearCantidadFija(valor: number): string {
  const [parteEntera, decimales] = Math.abs(valor).toFixed(Number.isInteger(valor) ? 0 : 3).split('.')
  const miles = parteEntera.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${valor < 0 ? '-' : ''}${miles}${decimales ? `,${decimales}` : ''}`
}
