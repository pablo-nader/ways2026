import type { ResumenDeArticulo } from '../../../api/tipos'
import { lineaDeLaCabecera } from './edicionDelEditor'

/** La línea bajo el nombre del artículo. */
export function ResumenDeLaCabecera({ codigoInterno, stockTotal, resumen }: { codigoInterno: string; stockTotal: number | null; resumen: ResumenDeArticulo | null }) {
  return (
    <div className="ws-ed-datos" data-testid="resumen-de-cabecera">
      {lineaDeLaCabecera(codigoInterno, stockTotal, resumen)}
    </div>
  )
}
