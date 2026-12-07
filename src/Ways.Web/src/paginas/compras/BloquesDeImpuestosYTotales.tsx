import { useId, type ReactNode } from 'react'
import { formatearImporte, redondearImporte } from '../../formato/importes'
import '../../estilos/compra-editor.css'

const moneda = (valor: number): string => formatearImporte(valor, { simbolo: true })

/** Un importe negativo se pinta en el color de peligro: es un descuento o una devolución, no un valor mal cargado. */
export const claseDeImporteConSigno = (valor: number): string => (valor < 0 ? 'text-danger' : '')

/** Dos columnas (impuestos a la izquierda, totales a la derecha) que se apilan en pantallas angostas. */
export function ImpuestosYTotales({ children }: { children: ReactNode }) {
  return <div className="compra-impuestos-totales">{children}</div>
}

/** Bloque "Impuestos": la tarjeta que agrupa bajo su título el desglose de IVA y las percepciones. */
export function BloqueDeImpuestos({ children }: { children?: ReactNode }) {
  const titulo = useId()
  return (
    <section aria-labelledby={titulo} className="compra-tarjeta mb-0">
      <h2 id={titulo} className="h6 mb-2">
        Impuestos
      </h2>
      {children}
    </section>
  )
}

type PropsDeTotales = {
  subtotal: number
  descuento: number
  /** `null` si el comprobante no discrimina IVA: no hay fila. */
  iva: number | null
  impuestosInternos?: number
  total: number
  /** Los precios traen el IVA: el subtotal lo incluye. */
  conIva?: boolean
  esNota?: boolean
  /** Nombre del total cuando no es el de un comprobante ("Total estimado" en una orden de compra). */
  etiquetaDeTotal?: string
  /** Lo pagado y lo que falta de una compra confirmada. */
  pago?: { pagado: number; pendiente: number }
}

function Fila({ etiqueta, valor, clase }: { etiqueta: string; valor: number; clase?: string }) {
  return (
    <div className="compra-total-fila">
      <span className="text-muted">{etiqueta}</span>
      <span className={clase ?? claseDeImporteConSigno(valor)}>{moneda(valor)}</span>
    </div>
  )
}

/**
 * Bloque "Totales". El neto y las percepciones salen de los datos del encabezado
 * (total = neto + IVA + impuestos internos + percepciones), que ve cualquier rol.
 */
export function BloqueDeTotales({
  subtotal,
  descuento,
  iva,
  impuestosInternos = 0,
  total,
  conIva = false,
  esNota = false,
  etiquetaDeTotal,
  pago,
}: PropsDeTotales) {
  const titulo = useId()
  const neto = redondearImporte(subtotal - descuento - (conIva ? (iva ?? 0) : 0), 2)
  const percepciones = redondearImporte(total - neto - (iva ?? 0) - impuestosInternos, 2)
  return (
    <section aria-labelledby={titulo} className="compra-tarjeta compra-totales">
      <h2 id={titulo} className="h6 mb-1">
        Totales
      </h2>
      <Fila etiqueta={conIva ? 'Subtotal con IVA' : 'Subtotal'} valor={subtotal} />
      <Fila etiqueta="Descuentos" valor={descuento === 0 ? 0 : -descuento} clase="" />
      <Fila etiqueta="Neto" valor={neto} />
      {iva !== null && <Fila etiqueta="IVA" valor={iva} />}
      {impuestosInternos !== 0 && <Fila etiqueta="Impuestos internos" valor={impuestosInternos} />}
      {percepciones !== 0 && <Fila etiqueta="Percepciones" valor={percepciones} />}
      <div className="compra-total-final">
        <span>{etiquetaDeTotal ?? (esNota ? 'Total a favor (crédito)' : 'Total')}</span>
        <span className={`compra-total-importe ${claseDeImporteConSigno(total)}`.trim()}>{moneda(total)}</span>
      </div>
      {pago && (
        <>
          <Fila etiqueta="Pagado" valor={pago.pagado} />
          <div className={`compra-total-fila${pago.pendiente > 0 ? ' text-warning-emphasis fw-semibold' : ''}`}>
            <span>Pendiente</span>
            <span>{moneda(pago.pendiente)}</span>
          </div>
        </>
      )}
    </section>
  )
}
