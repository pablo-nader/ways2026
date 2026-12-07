import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { clienteDeCompras } from '../../api/compras'
import type { CompraDetalle, TipoComprobanteListado } from '../../api/tipos'

/** La factura que corrige una nota de crédito: código del tipo y número del proveedor. Mientras no se pudo leer, o si no
 * tiene número, se muestra su id. */
export function FacturaCorregida({ id, tipos }: { id: number; tipos: TipoComprobanteListado[] }) {
  const [factura, setFactura] = useState<CompraDetalle | null>(null)

  useEffect(() => {
    let vigente = true
    clienteDeCompras.obtener(id).then(
      (detalle) => vigente && setFactura(detalle),
      () => {},
    )
    return () => {
      vigente = false
    }
  }, [id])

  const leida = factura?.id === id && factura.numeroExterno ? factura : null
  const codigo = tipos.find((t) => t.id === leida?.idTipoComprobante)?.codigo
  const texto = leida ? [codigo, leida.numeroExterno].filter(Boolean).join(' ') : `#${id}`

  return (
    <div className="small text-muted mb-3">
      Corrige <Link to={`/compras/${id}`}>{texto}</Link>
    </div>
  )
}
