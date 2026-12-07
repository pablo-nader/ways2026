import { useId, type ReactNode } from 'react'
import { formatearImporte } from '../../formato/importes'

const moneda = (valor: number): string => formatearImporte(valor, { simbolo: true })

/** Un importe negativo se pinta en el color de peligro: es un descuento o una devolución, no un valor mal cargado. */
export const claseDeImporteConSigno = (valor: number): string => (valor < 0 ? 'text-danger' : '')

type PropsDeImpuestos = {
  /** IVA total del comprobante; vacío si no discrimina IVA (no hay fila). */
  ivaTotal: number | null
  /** Se muestra solo si no es cero. */
  impuestosInternos: number
  /** Desglose de IVA y percepciones: son tablas propias, el bloque las agrupa bajo su título. */
  children?: ReactNode
}

/** Bloque "Impuestos": desglose de IVA por alícuota, impuestos internos y percepciones. */
export function BloqueDeImpuestos({ ivaTotal, impuestosInternos, children }: PropsDeImpuestos) {
  const titulo = useId()
  return (
    <section aria-labelledby={titulo} className="mb-3">
      <h2 id={titulo} className="h6 border-bottom pb-1 mb-2">
        Impuestos
      </h2>
      {(ivaTotal !== null || impuestosInternos !== 0) && (
        <div className="row g-3 mb-2">
          {ivaTotal !== null && (
            <div className="col-md-3">
              <div className="small text-muted">IVA</div>
              <div className={claseDeImporteConSigno(ivaTotal)}>{moneda(ivaTotal)}</div>
            </div>
          )}
          {impuestosInternos !== 0 && (
            <div className="col-md-3">
              <div className="small text-muted">Impuestos internos</div>
              <div className={claseDeImporteConSigno(impuestosInternos)}>{moneda(impuestosInternos)}</div>
            </div>
          )}
        </div>
      )}
      {children}
    </section>
  )
}

type PropsDeTotales = {
  subtotal: number
  descuento: number
  total: number
  /** Los precios traen el IVA: el subtotal lo incluye. */
  conIva?: boolean
  esNota?: boolean
  /** Nombre del total cuando no es el de un comprobante ("Total estimado" en una orden de compra). */
  etiquetaDeTotal?: string
}

/** Bloque "Totales": subtotal, descuento y total del comprobante. */
export function BloqueDeTotales({ subtotal, descuento, total, conIva = false, esNota = false, etiquetaDeTotal }: PropsDeTotales) {
  const titulo = useId()
  return (
    <section aria-labelledby={titulo} className="mb-3">
      <h2 id={titulo} className="h6 border-bottom pb-1 mb-2">
        Totales
      </h2>
      <div className="row g-3">
        <div className="col-md-3">
          <div className="small text-muted">Subtotal{conIva ? ' con IVA' : ''}</div>
          <div className={claseDeImporteConSigno(subtotal)}>{moneda(subtotal)}</div>
        </div>
        <div className="col-md-3">
          <div className="small text-muted">Descuento</div>
          <div className={claseDeImporteConSigno(descuento)}>{moneda(descuento)}</div>
        </div>
        <div className="col-md-3">
          <div className="small text-muted">{etiquetaDeTotal ?? (esNota ? 'Total a favor (crédito)' : 'Total')}</div>
          <div className={`fs-6 ${claseDeImporteConSigno(total)}`.trim()}>{moneda(total)}</div>
        </div>
      </div>
    </section>
  )
}
