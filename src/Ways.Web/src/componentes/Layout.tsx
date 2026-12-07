import { useEffect, useId, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import { puedeOperarPos } from '../api/tipos'
import type { PuntoVentaListado, UsuarioAutenticado } from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { ProveedorDeBorradoresDeTicket } from '../pos/BorradorDeTicketContext'
import { colorDePuntoVenta } from '../puntoVenta/colorDePuntoVenta'
import { usePuntoVenta } from '../puntoVenta/usePuntoVenta'
import { BotonDeCalendario } from './BotonDeCalendario'
import { FondoCircuito } from './FondoCircuito'
import { MenuDeUsuario } from './MenuDeUsuario'
import { MenuDesplegable } from './MenuDesplegable'
import { SelectorDePuntoDeVenta } from './SelectorDePuntoDeVenta'
import { construirMenu, esRutaActiva } from './menu'

type PropsDeInsignia = {
  usuario: UsuarioAutenticado
  puntoVenta: PuntoVentaListado | null
  puntosVenta: PuntoVentaListado[]
  alElegir: (id: number) => void
}

function InsigniaDePuntoVenta({ usuario, puntoVenta, puntosVenta, alElegir }: PropsDeInsignia) {
  if (!puedeOperarPos(usuario.rolId)) return null

  if (!puntoVenta) {
    return <span className="text-warning small">Sin punto de venta</span>
  }

  return <SelectorDePuntoDeVenta puntoVenta={puntoVenta} puntosVenta={puntosVenta} alElegir={alElegir} />
}

export function Layout() {
  const { usuario, cerrarSesion } = useAuth()
  const { puntoVenta, puntosVenta, elegir } = usePuntoVenta()
  const navegar = useNavigate()
  const { pathname } = useLocation()
  const idColapso = useId()
  const [colapsoAbierto, setColapsoAbierto] = useState(false)
  const [grupoAbierto, setGrupoAbierto] = useState<string | null>(null)
  const saliendoRef = useRef(false)

  function dejarBarraEnReposo() {
    setGrupoAbierto(null)
    setColapsoAbierto(false)
  }

  // Cualquier navegación deja la barra en reposo: sin grupo desplegado ni menú móvil abierto.
  useEffect(() => {
    dejarBarraEnReposo()
  }, [pathname])

  async function salir() {
    if (saliendoRef.current) return
    saliendoRef.current = true
    try {
      await cerrarSesion()
      navegar('/login', { replace: true })
    } finally {
      saliendoRef.current = false
    }
  }

  const menu = usuario ? construirMenu(usuario) : []

  return (
    <div id="wrap" className="con-fondo">
      <FondoCircuito intensidad={0.6} />
      <div id="top">
        <nav className={`ways-nav ${colorDePuntoVenta(puntoVenta, puntosVenta)}`} />

        <nav className="navbar navbar-expand-lg bg-body border-top-0 ways-navbar ways-navbar-admin">
          <div className="ways-navbar-interior">
            <div className="d-flex align-items-center me-2">
              <Link className="navbar-brand ways-brand" to="/" aria-label="Ways, ir al inicio">
                Ways
              </Link>
              {usuario && puedeOperarPos(usuario.rolId) && <BotonDeCalendario idPuntoVenta={puntoVenta?.id ?? null} />}
            </div>

            <button
              type="button"
              className="navbar-toggler"
              aria-expanded={colapsoAbierto}
              aria-controls={idColapso}
              aria-label="Abrir menú"
              onClick={() => setColapsoAbierto((previo) => !previo)}
            >
              <span className="navbar-toggler-icon" />
            </button>

            <div
              id={idColapso}
              className={colapsoAbierto ? 'collapse navbar-collapse show' : 'collapse navbar-collapse'}
            >
              <ul className="navbar-nav">
                {menu.map((entrada) => {
                  const activo = esRutaActiva(pathname, entrada)

                  if (entrada.tipo === 'grupo') {
                    return (
                      <MenuDesplegable
                        key={entrada.etiqueta}
                        grupo={entrada}
                        abierto={grupoAbierto === entrada.etiqueta}
                        activo={activo}
                        alAlternar={() =>
                          setGrupoAbierto((previo) => (previo === entrada.etiqueta ? null : entrada.etiqueta))
                        }
                        alCerrar={() => setGrupoAbierto((previo) => (previo === entrada.etiqueta ? null : previo))}
                        alElegir={dejarBarraEnReposo}
                      />
                    )
                  }

                  return (
                    <li className="nav-item" key={entrada.a}>
                      {/* Elegir la ruta ya activa no cambia `pathname`, así que el efecto no
                          alcanza para cerrar la barra: lo hace el propio clic. */}
                      <Link
                        to={entrada.a}
                        className={activo ? 'nav-link active' : 'nav-link'}
                        aria-current={activo ? 'page' : undefined}
                        onClick={dejarBarraEnReposo}
                      >
                        {entrada.etiqueta}
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>

            <div className="d-flex align-items-center gap-3">
              {usuario && (
                <InsigniaDePuntoVenta
                  usuario={usuario}
                  puntoVenta={puntoVenta}
                  puntosVenta={puntosVenta}
                  alElegir={elegir}
                />
              )}
              {usuario && <MenuDeUsuario usuario={usuario} alSalir={salir} />}
            </div>
          </div>
        </nav>
      </div>

      <div id="content">
        <div className="outer">
          <div className="inner">
            {/* stage-pos-adjustments: `Layout` es la instancia estable que React Router mantiene
                montada al navegar entre rutas hermanas (`/pos` → `/caja` → `/pos`) — el `Provider`
                acá adentro sobrevive a esa navegación, así que el borrador del ticket en curso
                también. */}
            <ProveedorDeBorradoresDeTicket>
              <Outlet />
            </ProveedorDeBorradoresDeTicket>
          </div>
        </div>
      </div>
    </div>
  )
}
