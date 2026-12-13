import type { ResumenDeArticulo } from '../../../api/tipos'
import { lineaDeLaCabecera } from './edicionDelEditor'

type Props = {
  codigoInterno: string
  stockTotal: number | null
  resumen: ResumenDeArticulo | null
  /** Solo en un compuesto, que no tiene stock propio: cuántos se pueden armar. */
  compuesto?: { alcanzaPara: number | null }
}

/** La línea bajo el nombre del artículo. */
export function ResumenDeLaCabecera({ codigoInterno, stockTotal, resumen, compuesto }: Props) {
  const linea =
    compuesto === undefined
      ? lineaDeLaCabecera(codigoInterno, stockTotal, resumen)
      : [lineaDeLaCabecera(codigoInterno, null, null), compuesto.alcanzaPara === null ? '' : `Alcanza para ${compuesto.alcanzaPara}`]
          .filter(Boolean)
          .join(' · ')
  return (
    <div className="ws-ed-datos" data-testid="resumen-de-cabecera">
      {linea}
    </div>
  )
}
