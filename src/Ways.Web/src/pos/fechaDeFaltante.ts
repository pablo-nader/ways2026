const HORA = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const FECHA_CORTA = new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' })

/** "Hoy 10:42", "Ayer 19:30" o la fecha corta, según el día local del equipo. */
export function fechaDeFaltante(iso: string, ahora: Date): string {
  const fecha = new Date(iso)
  const ayer = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 1)
  if (fecha.toDateString() === ahora.toDateString()) return `Hoy ${HORA.format(fecha)}`
  if (fecha.toDateString() === ayer.toDateString()) return `Ayer ${HORA.format(fecha)}`
  return FECHA_CORTA.format(fecha)
}
