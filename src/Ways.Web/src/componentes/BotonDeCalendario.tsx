import { useEffect, useState } from 'react'
import { NavLink, useLocation } from 'react-router'
import { clienteDeCalendarioDePedidos } from '../api/calendarioDePedidos'
import { pluralizar } from '../formato/pluralizar'
import { Icono } from './BotonIcono'
import { useRevisionAlVolver } from './useRevisionAlVolver'

type Conteo = { idPuntoVenta: number | null; cantidad: number | null }

/** Acceso al calendario desde la barra, con los pedidos que hay que hacer hoy. La cantidad se vuelve a pedir al navegar,
 * al cambiar de punto de venta y al volver a la ventana; si la lectura falla, el botón queda sin ella. */
export function BotonDeCalendario({ idPuntoVenta }: { idPuntoVenta: number | null }) {
  const { pathname } = useLocation()
  const [conteo, setConteo] = useState<Conteo | null>(null)
  const revision = useRevisionAlVolver()

  useEffect(() => {
    let vigente = true
    const aplicar = (cantidad: number | null) => {
      if (vigente) setConteo({ idPuntoVenta, cantidad })
    }
    clienteDeCalendarioDePedidos.porHacerHoy(idPuntoVenta).then(
      (respuesta) => aplicar(respuesta.cantidad),
      () => aplicar(null),
    )
    return () => {
      vigente = false
    }
  }, [idPuntoVenta, pathname, revision])

  const cantidad = conteo?.idPuntoVenta === idPuntoVenta ? conteo.cantidad : null
  const etiqueta =
    cantidad === null
      ? 'Calendario de pedidos'
      : `Calendario de pedidos: ${pluralizar(cantidad, 'pedido', 'pedidos')} para hacer hoy`

  return (
    <NavLink to="/ordenes-compra/calendario" className="ws-cal-boton" aria-label={etiqueta} title="Calendario de pedidos">
      <Icono icono="calendario" />
      {cantidad !== null && cantidad > 0 && (
        <span className="ws-cal-boton-insignia" aria-hidden="true">
          {cantidad}
        </span>
      )}
    </NavLink>
  )
}
