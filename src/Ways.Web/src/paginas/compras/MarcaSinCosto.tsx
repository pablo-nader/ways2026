import { Icono } from '../../componentes/BotonIcono'

const TEXTO = 'No actualiza el costo del artículo'

/** Marca de una línea de artículo cuyo costo no se traslada al artículo. */
export function MarcaSinCosto() {
  return (
    <span role="img" aria-label={TEXTO} title={TEXTO} className="d-inline-block align-middle text-warning-emphasis me-1">
      <Icono icono="sinCosto" />
    </span>
  )
}
