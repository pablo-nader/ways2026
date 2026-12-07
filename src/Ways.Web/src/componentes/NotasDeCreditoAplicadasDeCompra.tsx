import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ErrorApi } from '../api/cliente'
import { clienteDeCompras } from '../api/compras'
import type { NotasDeCreditoAplicadas } from '../api/tipos'
import { formatearImporte } from '../formato/importes'

type Props = {
  idCompra: number
  /** Cambia cuando el pago o el saldo de la factura cambian en pantalla: la lista se vuelve a pedir. */
  versionDelSaldo: number
}

/**
 * Notas de crédito aplicadas a una factura, junto a lo pagado: cada una con su número, fecha, origen e importe. Lectura con flag de
 * vigencia (una respuesta vieja no pisa a la de otra factura o de otro saldo). Sin aplicaciones no ocupa lugar; si la lectura falla
 * lo dice en una línea, porque callar haría creer que la factura no tiene notas.
 */
export function NotasDeCreditoAplicadasDeCompra({ idCompra, versionDelSaldo }: Props) {
  const [aplicadas, setAplicadas] = useState<NotasDeCreditoAplicadas | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let vigente = true

    clienteDeCompras
      .obtenerNotasDeCreditoAplicadas(idCompra)
      .then((respuesta) => {
        if (!vigente) return
        setAplicadas(respuesta)
        setError('')
      })
      .catch((e) => {
        if (!vigente) return
        setAplicadas(null)
        setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las notas de crédito aplicadas.')
      })

    return () => {
      vigente = false
    }
  }, [idCompra, versionDelSaldo])

  if (error) return <div className="alert alert-warning py-1 px-2 small">{error}</div>
  if (aplicadas === null || aplicadas.aplicaciones.length === 0) return null

  return (
    <div className="mb-3">
      <div className="fw-semibold mb-1">
        Notas de crédito aplicadas: {formatearImporte(aplicadas.totalAplicado, { simbolo: true })}
        <span className="small fw-normal text-muted ms-2">(incluidas en lo pagado)</span>
      </div>
      <div className="table-responsive border rounded">
        <table className="table table-sm align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">Nota de crédito</th>
              <th scope="col">Fecha</th>
              <th scope="col">Origen</th>
              <th scope="col" className="text-end">
                Importe
              </th>
            </tr>
          </thead>
          <tbody>
            {aplicadas.aplicaciones.map((a) => (
              <tr key={a.idAplicacion}>
                <td>
                  <Link to={`/compras/${a.idNotaDeCredito}`}>{a.numeroExterno ?? `#${a.idNotaDeCredito}`}</Link>
                </td>
                <td className="text-nowrap">{new Date(a.fecha).toLocaleDateString('es-AR')}</td>
                <td>{a.origen === 'Automatica' ? 'Automática' : 'Manual'}</td>
                <td className="text-end text-nowrap">{formatearImporte(a.importe, { simbolo: true })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
