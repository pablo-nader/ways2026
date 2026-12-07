import { useEffect, useRef, useState } from 'react'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import {
  clienteDeCompras,
  esNotaDeCredito,
  filtrosDeComprasVacios,
  importeInicialDeAplicacion,
  prepararAplicacionDeNotaDeCredito,
  totalDeSeleccion,
} from '../api/compras'
import type { CompraListada, EstadoDeNotaDeCreditoDeCompra } from '../api/tipos'
import { formatearImporte, redondearImporte } from '../formato/importes'
import { CampoImporte } from './CampoImporte'
import { Modal } from './Modal'

const TAMANIO_DE_LA_LISTA = 200

type Props = {
  idNota: number
  /** Cómo se nombra la nota en pantalla: su número externo o `#id`. */
  etiquetaDeLaNota: string
  idProveedor: number
  onCerrar: () => void
  /** Se llama con el estado de la nota tras cada aplicación o desaplicación que el servidor confirmó; quien abrió el modal refresca su pantalla si la necesita. */
  onCambio?: (estado: EstadoDeNotaDeCreditoDeCompra) => void
}

function fechaDeCalendario(iso: string | null): string {
  if (!iso) return '—'
  const [anio, mes, dia] = iso.split('-')
  return `${dia}/${mes}/${anio}`
}

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

/** Facturas confirmadas y pendientes del proveedor (sin las notas de crédito, que también salen del listado). Lanza si falla. */
async function leerFacturasPendientes(idProveedor: number): Promise<{ lista: CompraListada[]; hayMas: boolean }> {
  const [tipos, pagina] = await Promise.all([
    clienteDeCatalogosFiscales.tiposComprobante(),
    clienteDeCompras.listar({
      ...filtrosDeComprasVacios(),
      idProveedor,
      estado: 'Confirmada',
      estadoPago: 'pendiente',
      tamanio: TAMANIO_DE_LA_LISTA,
    }),
  ])
  const tipoPorId = new Map(tipos.map((t) => [t.id, t]))
  const lista = pagina.items.filter((c) => c.saldoPendiente > 0 && !esNotaDeCredito(tipoPorId.get(c.idTipoComprobante) ?? null))
  return { lista, hayMas: pagina.total > pagina.items.length }
}

/**
 * Aplica el crédito de una nota de crédito de compra confirmada a facturas pendientes del mismo proveedor y libera aplicaciones
 * ya hechas. Aplicar no mueve dinero ni toca el saldo del proveedor: baja lo que falta pagar de cada factura.
 *
 * `react-async-state`: las tres lecturas (estado de la nota, tipos de comprobante y facturas pendientes) llevan flag de vigencia y el
 * botón de aplicar queda inerte hasta que llegan. Las dos escrituras (aplicar y quitar) comparten un guard de reentrancia por ref,
 * dejan toda la ventana deshabilitada y el modal sin cerrar hasta que termina la relectura de facturas; la respuesta no navega ni
 * puede ser reemplazada, así que solo se descarta si el modal ya se desmontó. Si la relectura de facturas falla después de una
 * escritura que sí se hizo, se dice (nunca se informa la escritura como fallida).
 */
export function ModalDeAplicacionDeNotaDeCredito({ idNota, etiquetaDeLaNota, idProveedor, onCerrar, onCambio }: Props) {
  const [estado, setEstado] = useState<EstadoDeNotaDeCreditoDeCompra | null>(null)
  const [errorEstado, setErrorEstado] = useState('')
  const [facturas, setFacturas] = useState<CompraListada[] | null>(null)
  const [hayMasFacturas, setHayMasFacturas] = useState(false)
  const [errorFacturas, setErrorFacturas] = useState('')
  // idComprobanteCompra -> importe a aplicar; la presencia de la clave es el tilde.
  const [seleccion, setSeleccion] = useState<Record<number, number | null>>({})

  const [ocupado, setOcupado] = useState(false)
  const ocupadoRef = useRef(false)
  const [error, setError] = useState('')
  const vigenteRef = useRef(true)

  useEffect(() => {
    vigenteRef.current = true
    return () => {
      vigenteRef.current = false
    }
  }, [])

  useEffect(() => {
    let vigente = true

    clienteDeCompras
      .obtenerEstadoDeNotaDeCreditoDeCompra(idNota)
      .then((respuesta) => {
        if (vigente) setEstado(respuesta)
      })
      .catch((e) => {
        if (vigente) setErrorEstado(e instanceof ErrorApi ? e.message : 'No se pudo cargar la nota de crédito.')
      })

    return () => {
      vigente = false
    }
  }, [idNota])

  useEffect(() => {
    let vigente = true

    leerFacturasPendientes(idProveedor)
      .then(({ lista, hayMas }) => {
        if (!vigente) return
        setFacturas(lista)
        setHayMasFacturas(hayMas)
      })
      .catch((e) => {
        if (!vigente) return
        setFacturas([])
        setErrorFacturas(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las facturas pendientes.')
      })

    return () => {
      vigente = false
    }
  }, [idProveedor])

  const disponible = estado?.disponible ?? 0
  const totalElegido = totalDeSeleccion(seleccion)
  const restante = Math.max(0, redondearImporte(disponible - totalElegido))
  const cargando = estado === null || facturas === null

  function alternarFactura(factura: CompraListada, marcada: boolean) {
    setSeleccion((prev) => {
      const resto = { ...prev }
      delete resto[factura.id]
      if (!marcada) return resto
      // Lo que se propone es el menor entre el saldo de la factura y lo que le queda a la nota sin elegir.
      return { ...resto, [factura.id]: importeInicialDeAplicacion(factura.saldoPendiente, disponible, totalDeSeleccion(resto)) }
    })
  }

  /** Tras una escritura confirmada: vuelca el estado que respondió, vacía lo tildado y relee las facturas sin que una falla de la
   * relectura se confunda con una falla de la escritura. */
  async function alConfirmar(nuevo: EstadoDeNotaDeCreditoDeCompra) {
    setEstado(nuevo)
    setSeleccion({})
    onCambio?.(nuevo)
    try {
      const { lista, hayMas } = await leerFacturasPendientes(idProveedor)
      if (!vigenteRef.current) return
      setFacturas(lista)
      setHayMasFacturas(hayMas)
      setErrorFacturas('')
    } catch (e) {
      if (!vigenteRef.current) return
      setErrorFacturas(
        `Se guardó, pero no se pudo actualizar la lista de facturas${e instanceof ErrorApi ? `: ${e.message}` : '.'}`,
      )
    }
  }

  async function escribir(operacion: () => Promise<EstadoDeNotaDeCreditoDeCompra>, mensajeDeFalla: string) {
    if (ocupadoRef.current) return
    ocupadoRef.current = true
    setOcupado(true)
    setError('')
    try {
      let nuevo: EstadoDeNotaDeCreditoDeCompra
      try {
        nuevo = await operacion()
      } catch (e) {
        if (vigenteRef.current) setError(e instanceof ErrorApi ? e.message : mensajeDeFalla)
        return
      }
      if (vigenteRef.current) await alConfirmar(nuevo)
    } finally {
      ocupadoRef.current = false
      if (vigenteRef.current) setOcupado(false)
    }
  }

  async function aplicar() {
    if (ocupadoRef.current || estado === null || facturas === null) return
    const preparado = prepararAplicacionDeNotaDeCredito(seleccion, facturas, disponible)
    if ('error' in preparado) {
      setError(preparado.error)
      return
    }
    await escribir(() => clienteDeCompras.aplicarNotaDeCredito(idNota, preparado.solicitud), 'No se pudo aplicar la nota de crédito.')
  }

  async function quitar(idAplicacion: number) {
    await escribir(() => clienteDeCompras.desaplicarNotaDeCredito(idNota, idAplicacion), 'No se pudo quitar la aplicación.')
  }

  function etiquetaDeFactura(idFactura: number): string {
    const factura = (facturas ?? []).find((f) => f.id === idFactura)
    return factura?.numeroExterno ?? `#${idFactura}`
  }

  const pie = (
    <>
      <button type="button" className="btn btn-outline-secondary" onClick={onCerrar} disabled={ocupado}>
        Cerrar
      </button>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => void aplicar()}
        disabled={ocupado || cargando || disponible <= 0 || totalElegido <= 0}
      >
        {ocupado ? 'Aplicando…' : 'Aplicar'}
      </button>
    </>
  )

  return (
    <Modal
      titulo={`Aplicar nota de crédito ${etiquetaDeLaNota} a facturas`}
      tamano="xl"
      desplazable
      ocupado={ocupado}
      etiquetaCerrar="Cerrar ventana"
      pie={pie}
      onCerrar={onCerrar}
    >
      {(error || errorEstado) && <div className="alert alert-danger py-2 px-3 small">{error || errorEstado}</div>}
      {errorFacturas && <div className="alert alert-warning py-2 px-3 small">{errorFacturas}</div>}

      {estado === null && !errorEstado && <div className="text-muted small">Cargando…</div>}

      {estado !== null && (
        <>
          <div className="row g-3 mb-3">
            <div className="col-4">
              <div className="small text-muted">Total de la nota</div>
              <div>{formatearMoneda(estado.total)}</div>
            </div>
            <div className="col-4">
              <div className="small text-muted">Aplicado</div>
              <div>{formatearMoneda(estado.aplicado)}</div>
            </div>
            <div className="col-4">
              <div className="small text-muted">Disponible</div>
              <div className="fs-6 fw-semibold">{formatearMoneda(estado.disponible)}</div>
            </div>
          </div>

          <fieldset disabled={ocupado} className="border-0 p-0 m-0">
            <div className="fw-semibold mb-1">Aplicaciones actuales</div>
            {estado.aplicaciones.length === 0 ? (
              <div className="text-muted small mb-3">La nota todavía no se aplicó a ninguna factura.</div>
            ) : (
              <div className="table-responsive border rounded mb-3">
                <table className="table table-sm align-middle mb-0">
                  <thead>
                    <tr>
                      <th scope="col">Factura</th>
                      <th scope="col">Fecha</th>
                      <th scope="col">Origen</th>
                      <th scope="col" className="text-end">
                        Importe
                      </th>
                      <th scope="col">
                        <span className="visually-hidden">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {estado.aplicaciones.map((a) => (
                      <tr key={a.id}>
                        <td className="text-nowrap">{etiquetaDeFactura(a.idComprobanteCompra)}</td>
                        <td className="text-nowrap">{new Date(a.fecha).toLocaleDateString('es-AR')}</td>
                        <td>{a.origen === 'Automatica' ? 'Automática' : 'Manual'}</td>
                        <td className="text-end text-nowrap">{formatearMoneda(a.importe)}</td>
                        <td className="text-end">
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-danger"
                            aria-label={`Quitar la aplicación a ${etiquetaDeFactura(a.idComprobanteCompra)}`}
                            onClick={() => void quitar(a.id)}
                          >
                            Quitar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="fw-semibold mb-1">Facturas pendientes del proveedor</div>
            {facturas === null && <div className="text-muted small">Cargando facturas…</div>}
            {facturas !== null && facturas.length === 0 && (
              <div className="text-muted small">El proveedor no tiene facturas pendientes.</div>
            )}
            {facturas !== null && facturas.length > 0 && (
              <>
                <div className="table-responsive border rounded" style={{ maxHeight: 'min(18rem, 35vh)', overflowY: 'auto' }}>
                  <table className="table table-sm table-hover align-middle mb-0">
                    <thead className="sticky-top">
                      <tr>
                        <th scope="col" style={{ width: '2.5rem' }}>
                          <span className="visually-hidden">Usar</span>
                        </th>
                        <th scope="col">Factura</th>
                        <th scope="col">Fecha del comprobante</th>
                        <th scope="col" className="text-end">
                          Saldo pendiente
                        </th>
                        <th scope="col" style={{ width: '11rem' }}>
                          A aplicar
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {facturas.map((factura) => {
                        const marcada = factura.id in seleccion
                        const etiqueta = factura.numeroExterno ?? `#${factura.id}`
                        return (
                          <tr key={factura.id}>
                            <td>
                              <input
                                type="checkbox"
                                className="form-check-input"
                                aria-label={`Aplicar a la factura ${etiqueta}`}
                                checked={marcada}
                                disabled={!marcada && restante === 0}
                                onChange={(e) => alternarFactura(factura, e.target.checked)}
                              />
                            </td>
                            <td className="text-nowrap">{etiqueta}</td>
                            <td className="text-nowrap">{fechaDeCalendario(factura.fechaComprobante)}</td>
                            <td className="text-end text-nowrap">{formatearMoneda(factura.saldoPendiente)}</td>
                            <td>
                              <CampoImporte
                                aria-label={`Importe a aplicar a la factura ${etiqueta}`}
                                className="form-control form-control-sm"
                                valor={marcada ? seleccion[factura.id] : null}
                                disabled={!marcada}
                                onChange={(importe) => setSeleccion((prev) => ({ ...prev, [factura.id]: importe }))}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {hayMasFacturas && (
                  <div className="form-text">Se muestran las primeras {TAMANIO_DE_LA_LISTA} facturas pendientes.</div>
                )}
                {totalElegido > 0 && (
                  <div className="form-text">
                    Se aplican {formatearMoneda(totalElegido)}; quedan {formatearMoneda(restante)} de la nota sin aplicar.
                  </div>
                )}
              </>
            )}
          </fieldset>
        </>
      )}
    </Modal>
  )
}
