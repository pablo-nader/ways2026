import { useId } from 'react'
import { formatearDesvio, formatearMonedaNullable } from '../../api/ordenesDeCompra'
import type { TotalesDeOrden } from '../../api/tipos'
import { claseDeImporteConSigno } from '../compras/BloquesDeImpuestosYTotales'
import { claseDeDesvio } from './vistaDeOrden'

type Props = {
  totales: TotalesDeOrden
  /** La orden ya tuvo su recepción: suma lo recibido a costo real, lo que faltó y el desvío. */
  conRecepcion: boolean
}

function Dato({ etiqueta, children, clase = '' }: { etiqueta: string; children: string; clase?: string }) {
  return (
    <div className="col-md-3">
      <div className="small text-muted">{etiqueta}</div>
      <div className={clase}>{children}</div>
    </div>
  )
}

/** Totales de una orden que ya no se edita: el IVA va en el bloque de impuestos y acá los importes con IVA, `—` cuando no hay dato. */
export function BloqueDeTotalesDeOrden({ totales, conRecepcion }: Props) {
  const titulo = useId()
  return (
    <section aria-labelledby={titulo} className="mb-3">
      <h2 id={titulo} className="h6 border-bottom pb-1 mb-2">
        Totales
      </h2>
      <div className="row g-3">
        <Dato etiqueta="Total estimado" clase={`fs-6 ${claseDeImporteConSigno(totales.totalEstimado ?? 0)}`.trim()}>
          {formatearMonedaNullable(totales.totalEstimado)}
        </Dato>
        {conRecepcion && (
          <>
            <Dato etiqueta="Recibido (costo real)">{formatearMonedaNullable(totales.recibido)}</Dato>
            <Dato etiqueta="Faltante">{formatearMonedaNullable(totales.faltante)}</Dato>
            <Dato etiqueta="Desvío" clase={claseDeDesvio(totales.desvio)}>
              {formatearDesvio(totales.desvio)}
            </Dato>
          </>
        )}
      </div>
    </section>
  )
}
