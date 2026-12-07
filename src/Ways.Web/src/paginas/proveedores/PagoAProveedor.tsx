import { useEffect, useState, type RefObject } from 'react'
import { ErrorApi } from '../../api/cliente'
import { clienteDeCompras, filtrosDeComprasVacios } from '../../api/compras'
import type { CompraListada, ResultadoDePagoDeCompra } from '../../api/tipos'
import { Cargando } from '../../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../componentes/grilla'
import { Modal } from '../../componentes/Modal'
import { ModalDePagoDeCompra } from '../../componentes/ModalDePagoDeCompra'
import { formatearImporte } from '../../formato/importes'
import { etiquetaDeCompra } from '../compras/reglasDeAccionesDeCompra'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'

const MAXIMO_DE_COMPRAS = 200

const COLUMNAS: ColumnasOrdenables<CompraListada> = {
  comprobante: { valor: (c) => etiquetaDeCompra(c) },
  fecha: { valor: (c) => c.fechaComprobante },
  pendiente: { valor: (c) => c.saldoPendiente },
}

type Props = {
  proveedor: { id: number; razonSocial: string }
  /** Destino del foco al cerrar: el botón que abrió el pago. */
  focoDeReserva: RefObject<HTMLElement | null>
  onCerrar: () => void
  onPagado: (resultado: ResultadoDePagoDeCompra) => void
}

/**
 * Pago a un proveedor desde la grilla. `ModalDePagoDeCompra` paga una compra puntual, así que primero se piden las
 * compras pendientes del proveedor: con una sola se abre directo, con varias se elige cuál.
 */
export function PagoAProveedor({ proveedor, focoDeReserva, onCerrar, onPagado }: Props) {
  const [compras, setCompras] = useState<CompraListada[] | null>(null)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')
  const [elegida, setElegida] = useState<CompraListada | null>(null)

  useEffect(() => {
    let vigente = true

    clienteDeCompras
      .listar(
        {
          ...filtrosDeComprasVacios(),
          idProveedor: proveedor.id,
          estado: 'Confirmada',
          estadoPago: 'pendiente',
          tamanio: MAXIMO_DE_COMPRAS,
        },
        { columna: 'fechaComprobante', direccion: 'ascendente' },
      )
      .then((pagina) => {
        if (!vigente) return
        setCompras(pagina.items)
        setTotal(pagina.total)
      })
      .catch((e) => {
        if (vigente) setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras pendientes.')
      })

    return () => {
      vigente = false
    }
  }, [proveedor.id])

  const orden = useOrdenamiento(compras ?? [], COLUMNAS)
  const aPagar = elegida ?? (compras?.length === 1 ? compras[0] : null)

  if (aPagar) {
    return (
      <ModalDePagoDeCompra
        idCompra={aPagar.id}
        etiquetaDeLaCompra={etiquetaDeCompra(aPagar)}
        saldoPendiente={aPagar.saldoPendiente}
        focoDeReserva={focoDeReserva}
        onCerrar={onCerrar}
        onPagado={onPagado}
      />
    )
  }

  return (
    <Modal titulo={`Pagar a ${proveedor.razonSocial}`} desplazable focoDeReserva={focoDeReserva} onCerrar={onCerrar}>
      {error && (
        <div role="alert" className="alert alert-danger mb-0">
          {error}
        </div>
      )}
      {!error && compras === null && <Cargando />}
      {compras?.length === 0 && (
        <div role="alert" className="alert alert-warning mb-0">
          No tiene compras pendientes de pago.
        </div>
      )}
      {compras && compras.length > 0 && (
        <>
          <table className="table table-sm table-hover align-middle mb-0">
            <thead>
              <tr>
                <EncabezadoOrdenable columna="comprobante" orden={orden.orden} onAlternar={orden.alternar}>
                  Comprobante
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="fecha" orden={orden.orden} onAlternar={orden.alternar}>
                  Fecha
                </EncabezadoOrdenable>
                <EncabezadoOrdenable columna="pendiente" orden={orden.orden} onAlternar={orden.alternar} className="text-end">
                  Pendiente
                </EncabezadoOrdenable>
                <th scope="col" className="text-end">
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody>
              {orden.filas.map((c) => (
                <tr key={c.id}>
                  <td>{etiquetaDeCompra(c)}</td>
                  <td className="text-nowrap">{fechaDeCalendarioATexto(c.fechaComprobante)}</td>
                  <td className="text-end text-nowrap">{formatearImporte(c.saldoPendiente, { simbolo: true })}</td>
                  <td className="text-end">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      aria-label={`Pagar la compra ${etiquetaDeCompra(c)}`}
                      onClick={() => setElegida(c)}
                    >
                      Pagar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {total > compras.length && (
            <div className="small text-warning-emphasis mt-2">
              Se muestran {compras.length} de {total} compras pendientes.
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
