const MINUTO_EN_MS = 60_000
const HORA_EN_MS = 60 * MINUTO_EN_MS

/** Pasado este tiempo sin sincronizar, el indicador avisa que los datos están atrasados. */
export const UMBRAL_DE_ATRASO_EN_MS = 5 * MINUTO_EN_MS

export type TipoDeEstadoDeSincronizacion = 'ok' | 'atrasado' | 'pendientes' | 'offline'

export type EntradaDeEstadoDeSincronizacion = {
  /** Instante (ISO) de la última sincronización exitosa; `null` si todavía no hubo ninguna. */
  ultimaEn: string | null
  pendientes: number
  enLinea: boolean
  ahora: Date
}

export type EstadoDeSincronizacion = {
  tipo: TipoDeEstadoDeSincronizacion
  pendientes: number
  descripcion: string
}

/** "hace menos de 1 min", "hace N min", "hace N h". Un reloj atrasado cuenta como "ahora". */
export function formatearHaceCuanto(momento: string, ahora: Date): string {
  const diferenciaMs = Math.max(0, ahora.getTime() - new Date(momento).getTime())
  if (diferenciaMs < MINUTO_EN_MS) return 'hace menos de 1 min'
  if (diferenciaMs < HORA_EN_MS) return `hace ${Math.floor(diferenciaMs / MINUTO_EN_MS)} min`
  return `hace ${Math.floor(diferenciaMs / HORA_EN_MS)} h`
}

function frasePendientes(pendientes: number): string {
  return `${pendientes} ${pendientes === 1 ? 'venta sin sincronizar' : 'ventas sin sincronizar'}`
}

function capitalizar(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1)
}

/**
 * Estado del indicador de sincronización del header. Prioridad: sin conexión, ventas pendientes,
 * datos atrasados, al día. Sin una sincronización previa los datos cuentan como atrasados.
 */
export function estadoDeSincronizacion({ ultimaEn, pendientes, enLinea, ahora }: EntradaDeEstadoDeSincronizacion): EstadoDeSincronizacion {
  const cantidad = Math.max(0, Math.trunc(pendientes))
  const ultima = ultimaEn === null ? 'sin sincronizar todavía' : `última sincronización ${formatearHaceCuanto(ultimaEn, ahora)}`
  const sufijo = cantidad > 0 ? [frasePendientes(cantidad)] : []

  if (!enLinea) {
    return { tipo: 'offline', pendientes: cantidad, descripcion: ['Sin conexión', ultima, ...sufijo].join(' · ') }
  }
  if (cantidad > 0) {
    return { tipo: 'pendientes', pendientes: cantidad, descripcion: [capitalizar(ultima), ...sufijo].join(' · ') }
  }
  const atrasado = ultimaEn === null || ahora.getTime() - new Date(ultimaEn).getTime() > UMBRAL_DE_ATRASO_EN_MS
  return { tipo: atrasado ? 'atrasado' : 'ok', pendientes: 0, descripcion: capitalizar(ultima) }
}

/** Ventas locales sin sincronizar: la cola de salida más las rechazadas por el servidor (que siguen
 * sin sincronizar y bloquean el cierre de caja). Los cobros de Mercado Pago apartados no son
 * ventas y no se cuentan. */
export function pendientesSinSincronizar(enCola: number, conError: number): number {
  return enCola + conError
}
