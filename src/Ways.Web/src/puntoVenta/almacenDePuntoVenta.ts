/**
 * Último punto de venta elegido por cada usuario en este navegador, persistido en `localStorage`:
 * sobrevive al refresco, al cierre de sesión y al inicio siguiente. Cada usuario tiene su clave,
 * así otra cuenta en el mismo navegador ni hereda ni pisa la elección.
 */

export const CLAVE_PUNTO_VENTA_DE_SESION = 'ways.sesion.puntoVenta'

export function claveDePuntoVenta(idUsuario: number): string {
  return `${CLAVE_PUNTO_VENTA_DE_SESION}.${idUsuario}`
}

function leerJson(clave: string): unknown {
  const crudo = localStorage.getItem(clave)

  return crudo ? (JSON.parse(crudo) as unknown) : null
}

/** Formato anterior (una sola clave `{ idUsuario, idPuntoVenta }`): se lee para que las sesiones
 * abiertas al momento del despliegue no pierdan su elección. */
function leerFormatoAnterior(idUsuario: number): unknown {
  const guardado = leerJson(CLAVE_PUNTO_VENTA_DE_SESION) as { idUsuario?: unknown; idPuntoVenta?: unknown } | null

  return guardado?.idUsuario === idUsuario ? guardado.idPuntoVenta : null
}

export function leerPuntoVentaDeSesion(idUsuario: number): number | null {
  try {
    const guardado = leerJson(claveDePuntoVenta(idUsuario)) ?? leerFormatoAnterior(idUsuario)

    return typeof guardado === 'number' && Number.isFinite(guardado) ? guardado : null
  } catch {
    return null
  }
}

export function guardarPuntoVentaDeSesion(idUsuario: number, idPuntoVenta: number): void {
  try {
    localStorage.setItem(claveDePuntoVenta(idUsuario), JSON.stringify(idPuntoVenta))
  } catch {
    // Sin almacenamiento (modo privado, cuota agotada) la elección no sobrevive al refresco;
    // la sesión sigue funcionando igual.
  }
}

export function olvidarPuntoVentaDeSesion(idUsuario: number): void {
  try {
    localStorage.removeItem(claveDePuntoVenta(idUsuario))
    if (leerFormatoAnterior(idUsuario) !== null) localStorage.removeItem(CLAVE_PUNTO_VENTA_DE_SESION)
  } catch {
    // Mismo criterio que al guardar: no hay nada que olvidar si el almacenamiento no existe.
  }
}
