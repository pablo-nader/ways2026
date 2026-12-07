import { formatearImporte } from '../../formato/importes'

type Props = {
  total: number
  /** Lo que el pago deja sin aplicar a compras; `null` si no es un pago a proveedor. */
  sinAplicar: number | null
}

export function ResumenDelPago({ total, sinAplicar }: Props) {
  return (
    <div role="group" aria-label="Resumen del pago" aria-live="polite" className="ws-pago__total">
      <span className="d-flex flex-column">
        <span>Total del pago</span>
        {sinAplicar !== null && sinAplicar > 0 && <span>Queda sin aplicar: {formatearImporte(sinAplicar, { simbolo: true })}</span>}
      </span>
      <span className="ws-pago__importe">{formatearImporte(total, { simbolo: true })}</span>
    </div>
  )
}
