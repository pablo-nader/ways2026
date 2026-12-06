import { Navigate } from 'react-router'
import { puedeAprovisionarTenants, puedeOperarPos, puedeVerReportes } from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { Tablero } from './Tablero'

/** El inicio depende del rol: Supervisor y Admin ven el tablero, el Vendedor va a vender y Root a
 * los tenants. */
export function Inicio() {
  const { usuario } = useAuth()

  if (!usuario) return null
  if (puedeVerReportes(usuario.rolId)) return <Tablero />
  if (puedeOperarPos(usuario.rolId)) return <Navigate to="/pos" replace />
  if (puedeAprovisionarTenants(usuario.rolId)) return <Navigate to="/organizacion/tenants" replace />

  return (
    <div className="container py-4">
      <p className="text-body-secondary mb-0">Elegí una opción del menú para empezar.</p>
    </div>
  )
}
