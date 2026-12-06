import '../estilos/fondo-circuito.css'
import { ALTO, ANCHO, generarCircuito } from './geometriaDeCircuito'

const CIRCUITO = generarCircuito()

type Props = {
  intensidad?: number
  animado?: boolean
}

export function FondoCircuito({ intensidad = 1, animado = false }: Props) {
  return (
    <div className={animado ? 'fondo-circuito fondo-circuito--animado' : 'fondo-circuito'} aria-hidden="true" data-testid="fondo-circuito" style={{ opacity: intensidad }}>
      <div className="fondo-circuito-brillo" />
      <svg viewBox={`0 0 ${ANCHO} ${ALTO}`} preserveAspectRatio="xMidYMid slice" focusable="false">
        <path className="fc-frio" d={CIRCUITO.frio} />
        <path className="fc-nodo-frio" d={CIRCUITO.nodosFrios} />
        <path className="fc-caliente" d={CIRCUITO.caliente} />
        <path className="fc-pulso-traza" d={CIRCUITO.caliente} />
        <path className="fc-nodo-caliente" d={CIRCUITO.nodosCalientes} />
      </svg>
      <div className="fondo-circuito-vineta" />
    </div>
  )
}
