import { useId } from 'react'
import { ConGlobo } from '../paginas/tesoreria/ConGlobo'
import { formatearCantidadFija } from './cantidades'
import '../estilos/alcanza-de-compuesto.css'

/** El stock de un compuesto: cuántos se arman, con "Alcanza para N" en el globo y como nombre accesible. */
export function AlcanzaDeCompuesto({ alcanza }: { alcanza: number }) {
  const id = useId()
  const cantidad = formatearCantidadFija(alcanza)
  const texto = `Alcanza para ${cantidad}`
  return (
    <ConGlobo id={id} globo={texto}>
      {/* Sin aria-describedby: el nombre accesible ya es el texto del globo. */}
      {() => (
        <button type="button" className="ws-alcanza">
          <span aria-hidden="true">~{cantidad}</span>
          <span className="visually-hidden">{texto}</span>
        </button>
      )}
    </ConGlobo>
  )
}
