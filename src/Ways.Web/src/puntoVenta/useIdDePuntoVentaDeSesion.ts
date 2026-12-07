import { useContext } from 'react'
import { PuntoVentaContext } from './PuntoVentaContext'

/** Id del punto de venta de la sesión, o `null` si no hay (o la pantalla está fuera de una `PuertaDePuntoVenta`): para preseleccionar, nunca para exigir. */
export function useIdDePuntoVentaDeSesion(): number | null {
  return useContext(PuntoVentaContext)?.puntoVenta?.id ?? null
}
