import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { clienteDeCompras } from '../../api/compras'
import { ErrorApi } from '../../api/cliente'
import type { CompraListada, PagoAplicadoALaCompra, PagosAplicadosALaCompra } from '../../api/tipos'
import { BotonIcono, EnlaceIcono } from '../../componentes/BotonIcono'
import { Cargando } from '../../componentes/Cargando'
import { Modal } from '../../componentes/Modal'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables, type EstadoDeOrden } from '../../componentes/grilla'
import { formatearImporte } from '../../formato/importes'
import { ModalDeQuitarPagoDeCompra } from './ModalDeQuitarPagoDeCompra'
import { etiquetaDeCompra, sePuedePagarConSaldo } from './reglasDeAccionesDeCompra'
import {
  accionDeAbrirUnPago,
  accionDeQuitarUnPago,
  AVISO_DE_PAGO_QUITADO_SIN_ACTUALIZAR,
  AVISO_DE_PAGO_QUITADO_SIN_ACTUALIZAR_LA_GRILLA,
  avisoDePagoQuitado,
  convieneRecargarTrasElRechazo,
  etiquetaDePago,
  fechaDeCalendarioATexto,
  textoDeMedios,
  textoDeSaldoDelModal,
} from './reglasDePagosDeCompra'

type Props = {
  compra: CompraListada
  notaDeCredito: boolean
  /** Destino del foco al cerrar cuando el botón "Ver pagos" que abrió el modal ya no es operable (la fila quedó sin pagos). */
  focoDeReserva?: RefObject<HTMLElement | null>
  onCerrar: () => void
  /** Cierra este modal y abre el de pago, con el saldo que la lista de pagos acaba de leer. */
  onPagarSaldo: (saldoPendiente: number) => void
  /** Se llama con el pago ya quitado: quien abrió el modal vuelve a leer su lista. La promesa dice cuándo terminó y si la lectura llegó (`false`: falló). */
  onPagoQuitado: () => Promise<boolean>
}

const ORDEN_INICIAL: EstadoDeOrden = { columna: 'fecha', direccion: 'descendente' }

const COLUMNAS_DE_PAGOS: ColumnasOrdenables<PagoAplicadoALaCompra> = {
  fecha: { valor: (p) => new Date(p.fecha) },
  pago: { valor: (p) => `${etiquetaDePago(p.idPago)} ${p.concepto}` },
  medios: { valor: (p) => textoDeMedios(p.medios) },
  origen: { valor: (p) => p.origen },
  aplicado: { valor: (p) => p.importeAplicado },
}

function moneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

function Dato({ rotulo, valor, clase }: { rotulo: string; valor: string; clase: string }) {
  return (
    <div className="col-4">
      <div className={`rounded px-3 py-2 h-100 ${clase}`}>
        <dt className="small fw-normal">{rotulo}</dt>
        <dd className="mb-0 fw-semibold">{valor}</dd>
      </div>
    </div>
  )
}

/**
 * Pagos aplicados a una compra, abierto desde la acción "Ver pagos" de la grilla. Muestra total, pagado y saldo pendiente
 * y una fila por pago: editar o ver el pago (pestaña nueva) y quitarlo de la compra con una confirmación apilada.
 *
 * `react-async-state`: la lectura lleva un token (una respuesta vieja no pisa a la nueva, ni a un modal ya cerrado). Quitar
 * es una escritura con guarda de reentrancia en una `ref` y el modal entero inerte (cierre incluido) hasta que terminaron
 * las dos lecturas que la siguen, la de este modal y la de la grilla; por eso su respuesta va sin token: nada puede
 * reemplazar ni reabrir lo que escribe, y solo se descarta si el modal se desmontó. Quitar un pago nunca borra el pago:
 * su importe queda a cuenta del proveedor.
 */
export function ModalDePagosDeCompra({ compra, notaDeCredito, focoDeReserva, onCerrar, onPagarSaldo, onPagoQuitado }: Props) {
  const numero = etiquetaDeCompra(compra)
  const proveedor = compra.nombreProveedor ?? `Proveedor #${compra.idProveedor}`

  const [datos, setDatos] = useState<PagosAplicadosALaCompra | null>(null)
  const [errorDeLectura, setErrorDeLectura] = useState('')
  const [leyendo, setLeyendo] = useState(true)
  const [aviso, setAviso] = useState('')
  const [fallaDeLaGrilla, setFallaDeLaGrilla] = useState('')

  const [porQuitar, setPorQuitar] = useState<PagoAplicadoALaCompra | null>(null)
  const [quitando, setQuitando] = useState(false)
  const [errorAlQuitar, setErrorAlQuitar] = useState('')

  const { filas: pagosOrdenados, orden, alternar } = useOrdenamiento(datos?.pagos ?? [], COLUMNAS_DE_PAGOS, ORDEN_INICIAL)

  // Cada lectura toma un token nuevo; el desmontaje también lo invalida, así que una respuesta tardía no toca nada.
  const tokenRef = useRef(0)
  // Reentrada síncrona: dos clics en el mismo tick leen el mismo `quitando` del render, la ref no.
  const quitandoRef = useRef(false)
  const vigenteRef = useRef(true)
  const botonCerrarRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    vigenteRef.current = true
    return () => {
      vigenteRef.current = false
      tokenRef.current += 1
    }
  }, [])

  /** Lee la lista. `true` si llegó (o si otra lectura más nueva la reemplazó); `false` si falló. */
  const leer = useCallback(
    async (alFallar: 'mensaje' | 'aviso'): Promise<boolean> => {
      const token = (tokenRef.current += 1)
      setLeyendo(true)
      try {
        const respuesta = await clienteDeCompras.obtenerPagosAplicados(compra.id)
        if (tokenRef.current !== token) return true
        setDatos(respuesta)
        setErrorDeLectura('')
        setLeyendo(false)
        return true
      } catch (e) {
        if (tokenRef.current !== token) return true
        // Una lista que no se pudo actualizar no se deja a la vista: mostraría un pago que ya no está aplicado.
        setDatos(null)
        setErrorDeLectura(
          alFallar === 'aviso'
            ? AVISO_DE_PAGO_QUITADO_SIN_ACTUALIZAR
            : e instanceof ErrorApi
              ? e.message
              : 'No se pudieron cargar los pagos de la compra.',
        )
        setLeyendo(false)
        return false
      }
    },
    [compra.id],
  )

  useEffect(() => {
    void leer('mensaje')
  }, [leer])

  function pedirQuitar(pago: PagoAplicadoALaCompra) {
    setAviso('')
    setFallaDeLaGrilla('')
    setErrorAlQuitar('')
    setPorQuitar(pago)
  }

  function cancelarQuitar() {
    setPorQuitar(null)
    setErrorAlQuitar('')
  }

  async function confirmarQuitar() {
    if (porQuitar === null || quitandoRef.current) return
    quitandoRef.current = true
    setQuitando(true)
    setErrorAlQuitar('')
    const pago = porQuitar
    try {
      try {
        await clienteDeCompras.quitarPago(pago.idPago, pago.idAplicacion)
      } catch (e) {
        if (!vigenteRef.current) return
        setErrorAlQuitar(e instanceof ErrorApi ? e.message : 'No se pudo quitar el pago de la compra.')
        if (e instanceof ErrorApi && convieneRecargarTrasElRechazo(e.estado)) void leer('mensaje')
        return
      }
      if (!vigenteRef.current) return

      // Ya está escrito: lo que falle de acá en adelante no es un fallo de quitar. Las dos lecturas corren juntas.
      const [grillaOk, listaOk] = await Promise.all([onPagoQuitado().catch(() => false), leer('aviso')])
      if (!vigenteRef.current) return
      // Cada fallo se muestra una sola vez y como error: la lista que no llegó ya lleva su propio aviso con "Reintentar".
      setAviso(listaOk && grillaOk ? avisoDePagoQuitado(pago) : '')
      setFallaDeLaGrilla(grillaOk ? '' : AVISO_DE_PAGO_QUITADO_SIN_ACTUALIZAR_LA_GRILLA)
      // El diálogo se cierra con las lecturas ya terminadas, y el foco de reserva se lee en el mismo commit que lo
      // desmonta: `quitando` se levanta antes en un commit propio para que ese destino esté operable.
      flushSync(() => setQuitando(false))
      setPorQuitar(null)
    } finally {
      quitandoRef.current = false
      if (vigenteRef.current) setQuitando(false)
    }
  }

  const puedePagar = datos !== null && sePuedePagarConSaldo(compra, notaDeCredito, datos.saldoPendiente)
  const subtitulo = [proveedor, compra.fechaComprobante ? fechaDeCalendarioATexto(compra.fechaComprobante) : null]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <Modal
        titulo={`Pagos de la compra ${numero}`}
        tamano="xl"
        desplazable
        ocupado={quitando}
        focoDeReserva={focoDeReserva}
        onCerrar={onCerrar}
        pie={
          <>
            <button ref={botonCerrarRef} type="button" className="btn btn-outline-secondary" disabled={quitando} onClick={onCerrar}>
              Cerrar
            </button>
            {puedePagar && datos !== null && (
              <button type="button" className="btn btn-primary" disabled={quitando || leyendo} onClick={() => onPagarSaldo(datos.saldoPendiente)}>
                Pagar saldo
              </button>
            )}
          </>
        }
      >
        <p className="text-muted">{subtitulo}</p>
        {/* La región en vivo está siempre montada: un texto que aparece junto con su región no se anuncia. */}
        <div role="status" className={aviso ? 'alert alert-success py-2 px-3 small' : undefined}>
          {aviso}
        </div>
        {errorDeLectura && (
          <div className="alert alert-danger d-flex justify-content-between align-items-center" role="alert">
            <span>{errorDeLectura}</span>
            <button type="button" className="btn btn-sm btn-outline-danger" disabled={leyendo} onClick={() => void leer('mensaje')}>
              Reintentar
            </button>
          </div>
        )}
        {fallaDeLaGrilla && (
          <div className="alert alert-warning" role="alert">
            {fallaDeLaGrilla}
          </div>
        )}
        {leyendo && datos === null && !errorDeLectura && <Cargando />}
        {datos !== null && (
          <>
            <dl className="row g-2 mb-3">
              <Dato rotulo="Total" valor={moneda(datos.total)} clase="bg-body-tertiary" />
              <Dato rotulo="Pagado" valor={moneda(datos.pagado)} clase="bg-success-subtle text-success-emphasis" />
              <Dato
                rotulo="Saldo pendiente"
                valor={textoDeSaldoDelModal(datos.saldoPendiente)}
                clase={datos.saldoPendiente > 0 ? 'bg-warning-subtle text-warning-emphasis' : 'bg-body-tertiary text-muted'}
              />
            </dl>
            <div className="table-responsive">
              <table className="table table-sm table-striped table-bordered align-middle mb-0" aria-label="Pagos aplicados">
                <thead>
                  <tr>
                    <EncabezadoOrdenable columna="fecha" orden={orden} onAlternar={alternar}>
                      Fecha
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="pago" orden={orden} onAlternar={alternar}>
                      Pago
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="medios" orden={orden} onAlternar={alternar}>
                      Medios
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="origen" orden={orden} onAlternar={alternar}>
                      Origen
                    </EncabezadoOrdenable>
                    <EncabezadoOrdenable columna="aplicado" orden={orden} onAlternar={alternar} className="text-end">
                      Aplicado
                    </EncabezadoOrdenable>
                    <th scope="col" className="text-end">
                      Acciones
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pagosOrdenados.map((pago) => {
                    const abrir = accionDeAbrirUnPago(pago)
                    const quitar = accionDeQuitarUnPago(pago)
                    const inerteAlQuitar = quitar.deshabilitada || quitando
                    return (
                      <tr key={pago.idAplicacion}>
                        <td className="text-nowrap">{new Date(pago.fecha).toLocaleDateString('es-AR')}</td>
                        <td>
                          <span className="fw-semibold">{etiquetaDePago(pago.idPago)}</span>
                          <span className="text-muted"> · {pago.concepto}</span>
                        </td>
                        <td>{textoDeMedios(pago.medios)}</td>
                        <td className="text-muted">{pago.origen}</td>
                        <td className="text-end text-nowrap fw-semibold">{moneda(pago.importeAplicado)}</td>
                        <td className="text-end text-nowrap">
                          <div className="d-inline-flex gap-1">
                            <EnlaceIcono
                              icono={abrir.tipo === 'editar' ? 'editar' : 'detalle'}
                              to={abrir.href}
                              target="_blank"
                              rel="noopener"
                              etiqueta={abrir.etiqueta}
                              title={abrir.tooltip}
                            />
                            <BotonIcono
                              icono="eliminar"
                              etiqueta={quitar.etiqueta}
                              title={quitar.tooltip}
                              aria-disabled={inerteAlQuitar ? true : undefined}
                              onClick={() => {
                                if (!inerteAlQuitar) pedirQuitar(pago)
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                  {datos.pagos.length === 0 && (
                    <tr>
                      <td colSpan={6} className="text-center text-muted py-4">
                        Esta compra no tiene pagos aplicados.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Modal>

      {porQuitar && (
        <ModalDeQuitarPagoDeCompra
          pago={porQuitar}
          numeroDeLaCompra={numero}
          proveedor={proveedor}
          quitando={quitando}
          error={errorAlQuitar}
          focoDeReserva={botonCerrarRef}
          onConfirmar={() => void confirmarQuitar()}
          onCancelar={cancelarQuitar}
        />
      )}
    </>
  )
}
