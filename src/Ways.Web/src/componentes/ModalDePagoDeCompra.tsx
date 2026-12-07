import { useEffect, useRef, useState, type RefObject } from 'react'
import { clienteDeCatalogo } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import {
  aplicadoCubreElSaldo,
  clienteDeCompras,
  diferenciaDelPago,
  etiquetaDeNotaDeCredito,
  fechaDeHoyParaPago,
  MENSAJE_APLICADO_CUBRE_EL_SALDO,
  notasDeCreditoSolicitadas,
  pagosAplicablesVisibles,
  prepararPagoDeCompra,
  primerCreditoExcedido,
  sePuedeCerrarEnCero,
} from '../api/compras'
import { lineaDePagoVacia, totalDeLineasDePago, type LineaDePagoEditable } from '../api/lineasDePago'
import type {
  MedioPagoAlta,
  MedioPagoListado,
  NotaDeCreditoDisponible,
  PagoAplicable,
  ResultadoDePagoDeCompra,
} from '../api/tipos'
import { formatearImporte, redondearImporte } from '../formato/importes'
import { CampoImporte } from './CampoImporte'
import { EditorDeLineasDePago } from './EditorDeLineasDePago'
import { Modal } from './Modal'
import { CampoFecha } from './CampoFecha'
import {
  CLAVE_DE_LA_LINEA_PRECARGADA,
  importeSugeridoAAplicar,
  lineasDeDineroNuevo,
  minimoDeLineasDelPago,
  restantePorPagar,
  textoDeCerrarEnCero,
  textoDeLaDiferencia,
  totalAplicadoDe,
  type SeleccionDePagos,
} from './reglasDelPagoDeCompra'

const clienteMediosPago = clienteDeCatalogo<MedioPagoListado, MedioPagoAlta>('medios-pago')

const PLACEHOLDER_DE_LA_REFERENCIA = 'N.º de transferencia, cheque…'

const ROTULOS_DE_LAS_LINEAS = { medio: 'Medio', importe: 'Importe', referencia: 'Referencia' }

/** La fecha del comprobante es una fecha de calendario (`yyyy-MM-dd`): se reordena sin pasar por `Date`, que la correría por la zona horaria. */
function fechaDeCalendario(iso: string): string {
  const [anio, mes, dia] = iso.split('-')
  return `${dia}/${mes}/${anio}`
}

type Props = {
  idCompra: number
  /** Cómo se nombra la compra en pantalla: su número externo o `#id`. */
  etiquetaDeLaCompra: string
  saldoPendiente: number
  /** Destino del foco al cerrar cuando quien lo abrió ya no es operable (se abrió desde otro modal que se cerró). */
  focoDeReserva?: RefObject<HTMLElement | null>
  onCerrar: () => void
  /** Se llama una sola vez con el pago ya registrado; quien abrió el modal lo cierra y refresca. */
  onPagado: (resultado: ResultadoDePagoDeCompra) => void
}

function Dato({ rotulo, valor, enfasis = false }: { rotulo: string; valor: string; enfasis?: boolean }) {
  return (
    <div className="col-4">
      <div className={`rounded px-3 py-2 h-100 ${enfasis ? 'bg-warning-subtle text-warning-emphasis' : 'bg-body-tertiary'}`}>
        <div className="small">{rotulo}</div>
        <div className={enfasis ? 'fw-bold' : 'fw-semibold'}>{valor}</div>
      </div>
    </div>
  )
}

function claseDelChip(diferencia: number): string {
  if (diferencia > 0) return 'text-bg-warning'
  if (diferencia < 0) return 'text-bg-info'
  return 'text-bg-success'
}

/**
 * Pago de una compra confirmada, compartido por el detalle de la compra, la cuenta corriente del proveedor y la grilla de
 * Compras. El modal es dueño de su escritura: quien lo abre solo lo cierra y refresca su pantalla con el pago ya registrado.
 *
 * `react-async-state`: guard de reentrancia de primera línea (ref, cubre el doble click del mismo tick) más ventana completa
 * deshabilitada y cierre bloqueado mientras `pagando`; las lecturas (medios, pagos aplicables) llevan un flag de vigencia y
 * el botón queda inerte hasta que llegan; un pago que resuelve con el modal ya desmontado no llama a `onPagado` ni toca
 * estado. Un pago nunca se reintenta solo: ante un error (incluido el resultado incierto) el operador decide.
 *
 * Se paga con crédito que ya existe (pagos ya realizados tildados, cada uno con su importe a aplicar) y/o con dinero nuevo
 * (las líneas por medio, que pueden superar el saldo: el excedente queda a favor). Con pagos tildados se pueden quitar todas
 * las líneas, y las que no tienen medio ni un importe puesto por quien paga se descartan; un importe tipeado sin medio es un
 * error, nunca se descarta en silencio. El importe de la línea precargada sigue a lo que resta de pagar mientras quien paga
 * no lo edite. La lista de pagos aplicables trae también el total, lo ya pagado, el concepto por defecto y la tolerancia
 * de redondeo; si falla, el modal sigue sirviendo para pagar solo con líneas.
 *
 * Las notas de crédito confirmadas del proveedor con crédito disponible se tildan igual que los pagos a cuenta y comparten con
 * ellos el tope del saldo: cada importe propuesto es el menor entre el disponible de la nota y lo que falta una vez descontado todo lo
 * ya tildado. Un pedido solo con crédito (sin líneas) es válido y responde `pago: null`. La lectura de las notas es igual de
 * tolerante a fallas que la de los pagos: si falla, se avisa y el modal sigue sirviendo para pagar sin ellas.
 *
 * «Cerrar en cero»: se ofrece solo cuando la diferencia (saldo − créditos aplicados − dinero nuevo) no es cero y no supera la
 * tolerancia; cuando está tildado, lo aplicado puede pasar del saldo hasta esa tolerancia. Si el usuario cambia los importes
 * y deja de entrar, el tilde queda sin efecto y no se envía. La última palabra es del servidor.
 */
export function ModalDePagoDeCompra({ idCompra, etiquetaDeLaCompra, saldoPendiente, focoDeReserva, onCerrar, onPagado }: Props) {
  const [hoy] = useState(() => fechaDeHoyParaPago())
  const [medios, setMedios] = useState<MedioPagoListado[] | null>(null)
  const [errorMedios, setErrorMedios] = useState('')

  const [aplicables, setAplicables] = useState<PagoAplicable[] | null>(null)
  const [errorAplicables, setErrorAplicables] = useState('')
  const [tolerancia, setTolerancia] = useState<number | null>(null)
  const [totalDeLaCompra, setTotalDeLaCompra] = useState<number | null>(null)
  const [yaPagado, setYaPagado] = useState<number | null>(null)
  const [conceptoPorDefecto, setConceptoPorDefecto] = useState('')
  const [cerrarEnCero, setCerrarEnCero] = useState(false)
  const [seleccion, setSeleccion] = useState<SeleccionDePagos>({})
  const [notas, setNotas] = useState<NotaDeCreditoDisponible[] | null>(null)
  const [errorNotas, setErrorNotas] = useState('')
  // idNotaDeCredito -> importe a aplicar; la presencia de la clave es el tilde.
  const [seleccionNotas, setSeleccionNotas] = useState<SeleccionDePagos>({})
  const [incluirSinProveedor, setIncluirSinProveedor] = useState(false)

  const [lineas, setLineas] = useState<LineaDePagoEditable[]>(() => [
    lineaDePagoVacia(CLAVE_DE_LA_LINEA_PRECARGADA, saldoPendiente),
  ])
  // Mientras quien paga no edite el importe de la línea precargada, ese importe sigue a lo que resta de pagar.
  const [importeTocado, setImporteTocado] = useState(false)
  const [fecha, setFecha] = useState(hoy)
  const [concepto, setConcepto] = useState('')

  const [pagando, setPagando] = useState(false)
  const pagandoRef = useRef(false)
  const [error, setError] = useState('')
  const vigenteRef = useRef(true)
  const alertaRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    vigenteRef.current = true
    return () => {
      vigenteRef.current = false
    }
  }, [])

  useEffect(() => {
    let vigente = true

    clienteMediosPago
      .listar(false)
      .then((lista) => {
        if (!vigente) return
        // La cuenta corriente es el crédito del cliente en una venta, nunca una salida real de dinero.
        setMedios(lista.filter((m) => m.comportamiento !== 'CuentaCorriente'))
      })
      .catch((e) => {
        if (!vigente) return
        setMedios([])
        setErrorMedios(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los medios de pago.')
      })

    return () => {
      vigente = false
    }
  }, [])

  useEffect(() => {
    let vigente = true

    clienteDeCompras
      .obtenerPagosAplicables(idCompra)
      .then((respuesta) => {
        if (!vigente) return
        setAplicables(respuesta.pagos)
        setTolerancia(respuesta.toleranciaRedondeo ?? null)
        setTotalDeLaCompra(respuesta.total ?? null)
        setYaPagado(respuesta.pagado ?? null)
        setConceptoPorDefecto(respuesta.conceptoPorDefecto ?? '')
      })
      .catch((e) => {
        if (!vigente) return
        setAplicables([])
        setErrorAplicables(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los pagos a cuenta.')
      })

    return () => {
      vigente = false
    }
  }, [idCompra])

  useEffect(() => {
    let vigente = true

    clienteDeCompras
      .obtenerNotasDeCreditoAplicables(idCompra)
      .then((respuesta) => {
        if (!vigente) return
        setNotas(respuesta.notas)
      })
      .catch((e) => {
        if (!vigente) return
        setNotas([])
        setErrorNotas(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las notas de crédito.')
      })

    return () => {
      vigente = false
    }
  }, [idCompra])

  const hayPagosSinProveedor = (aplicables ?? []).some((p) => p.idProveedor === null)
  const visibles = pagosAplicablesVisibles(aplicables ?? [], incluirSinProveedor, seleccion)

  const totalPagosAplicado = totalAplicadoDe(seleccion)
  const totalNotasAplicado = totalAplicadoDe(seleccionNotas)
  const totalAplicado = redondearImporte(totalPagosAplicado + totalNotasAplicado)
  const restante = restantePorPagar(saldoPendiente, totalAplicado)
  const lineasVigentes = importeTocado
    ? lineas
    : lineas.map((l) =>
        l.clave === CLAVE_DE_LA_LINEA_PRECARGADA ? { ...l, importe: restante > 0 ? restante : null } : l,
      )
  const hayCreditosTildados = Object.keys(seleccion).length > 0 || Object.keys(seleccionNotas).length > 0
  // Con créditos tildados, las líneas sin medio ni importe puesto por quien paga no son dinero nuevo.
  const lineasNuevas = lineasDeDineroNuevo(lineasVigentes, hayCreditosTildados, importeTocado)
  const ingresado = totalDeLineasDePago(lineasNuevas)
  const excedente = lineasNuevas.some((l) => l.idMedioPago !== '') ? Math.max(0, ingresado - restante) : 0
  const diferencia = diferenciaDelPago(saldoPendiente, totalAplicado, ingresado)
  // El servidor rechaza dinero nuevo cuando lo aplicado ya llega al saldo: no se ofrece cerrar en cero ni crédito a cuenta.
  const dineroNuevoSinSaldo =
    aplicadoCubreElSaldo(saldoPendiente, totalAplicado) && lineasNuevas.some((l) => l.idMedioPago !== '' && (l.importe ?? 0) > 0)
  const puedeCerrarEnCero = !dineroNuevoSinSaldo && sePuedeCerrarEnCero(diferencia, tolerancia)
  const cierraEnCero = cerrarEnCero && puedeCerrarEnCero

  // Si el tilde se oculta, se destilda: no reaparece tildado cuando la diferencia vuelve a entrar en la tolerancia.
  useEffect(() => {
    if (!puedeCerrarEnCero) setCerrarEnCero(false)
  }, [puedeCerrarEnCero])

  // Con la compra sin nada aplicado el pago necesita al menos un medio: si se habían quitado todos, vuelve la línea precargada.
  const necesitaLineaPrecargada = totalAplicado === 0 && lineas.length === 0
  useEffect(() => {
    if (!necesitaLineaPrecargada) return
    setLineas([lineaDePagoVacia(CLAVE_DE_LA_LINEA_PRECARGADA, null)])
    setImporteTocado(false)
  }, [necesitaLineaPrecargada])

  useEffect(() => {
    if (error) alertaRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])

  function cambiarLineas(reductor: (prev: LineaDePagoEditable[]) => LineaDePagoEditable[]) {
    const despues = reductor(lineasVigentes)
    const importeAntes = lineasVigentes.find((l) => l.clave === CLAVE_DE_LA_LINEA_PRECARGADA)?.importe
    const importeDespues = despues.find((l) => l.clave === CLAVE_DE_LA_LINEA_PRECARGADA)?.importe
    if (importeAntes !== importeDespues) setImporteTocado(true)
    setLineas(despues)
  }

  function alternarPago(pago: PagoAplicable, marcado: boolean) {
    setSeleccion((prev) => {
      const resto = { ...prev }
      delete resto[pago.idPago]
      if (!marcado) return resto
      return { ...resto, [pago.idPago]: importeSugeridoAAplicar(pago.disponible, saldoPendiente, totalAplicadoDe(resto) + totalNotasAplicado) }
    })
  }

  function alternarNota(nota: NotaDeCreditoDisponible, marcada: boolean) {
    setSeleccionNotas((prev) => {
      const resto = { ...prev }
      delete resto[nota.idNotaDeCredito]
      if (!marcada) return resto
      return { ...resto, [nota.idNotaDeCredito]: importeSugeridoAAplicar(nota.disponible, saldoPendiente, totalAplicadoDe(resto) + totalPagosAplicado) }
    })
  }

  async function pagar() {
    if (pagandoRef.current) return

    const aplicaciones = Object.entries(seleccion).map(([idPago, importe]) => ({ idPago: Number(idPago), importe: importe ?? 0 }))
    const excedido = primerCreditoExcedido(aplicables ?? [], seleccion, (p) => p.idPago)
    if (excedido) {
      setError(`El pago #${excedido.idPago} tiene disponible ${formatearImporte(excedido.disponible, { simbolo: true })}.`)
      return
    }
    const notaExcedida = primerCreditoExcedido(notas ?? [], seleccionNotas, (n) => n.idNotaDeCredito)
    if (notaExcedida) {
      setError(
        `La nota de crédito ${etiquetaDeNotaDeCredito(notaExcedida)} tiene disponible ${formatearImporte(notaExcedida.disponible, { simbolo: true })}.`,
      )
      return
    }

    const preparado = prepararPagoDeCompra(
      { lineas: lineasNuevas, fecha, concepto, aplicaciones, notasDeCredito: notasDeCreditoSolicitadas(seleccionNotas), cerrarEnCero: cierraEnCero },
      saldoPendiente,
      hoy,
      tolerancia,
    )
    if ('error' in preparado) {
      setError(preparado.error)
      return
    }

    pagandoRef.current = true
    setPagando(true)
    setError('')

    try {
      const resultado = await clienteDeCompras.pagar(idCompra, preparado.solicitud)
      if (vigenteRef.current) onPagado(resultado)
    } catch (e) {
      pagandoRef.current = false
      if (!vigenteRef.current) return
      setPagando(false)
      setError(e instanceof ErrorApi ? e.message : 'No se pudo registrar el pago.')
    }
  }

  const cargando = medios === null || aplicables === null || notas === null
  const pie = (
    <>
      <button type="button" className="btn btn-outline-secondary" onClick={onCerrar} disabled={pagando}>
        Cancelar
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void pagar()} disabled={pagando || cargando}>
        {pagando ? 'Registrando…' : 'Registrar pago'}
      </button>
    </>
  )

  const importeOGuion = (importe: number | null) => (importe === null ? '—' : formatearImporte(importe, { simbolo: true }))
  const mostrarVacio = aplicables !== null && !errorAplicables && visibles.length === 0

  return (
    <Modal titulo={`Pagar compra ${etiquetaDeLaCompra}`} tamano="xl" desplazable ocupado={pagando} pie={pie} focoDeReserva={focoDeReserva} onCerrar={onCerrar}>
      <fieldset disabled={pagando} className="border-0 p-0 m-0 d-flex flex-column gap-3">
        <div className="row g-2 m-0">
          <Dato rotulo="Total" valor={importeOGuion(totalDeLaCompra)} />
          <Dato rotulo="Ya pagado" valor={importeOGuion(yaPagado)} />
          <Dato rotulo="Saldo pendiente" valor={formatearImporte(saldoPendiente, { simbolo: true })} enfasis />
        </div>

        <div className="row g-2">
          <div className="col-md-4">
            <label className="form-label fw-semibold" htmlFor="pago-compra-fecha">
              Fecha
            </label>
            <CampoFecha
              id="pago-compra-fecha"
              className="form-control"
              value={fecha}
              max={hoy}
              onChange={(valor) => setFecha(valor)}
            />
          </div>

          <div className="col-md-8">
            <label className="form-label fw-semibold" htmlFor="pago-compra-concepto">
              Concepto (opcional)
            </label>
            <input
              id="pago-compra-concepto"
              type="text"
              className="form-control"
              placeholder={conceptoPorDefecto}
              value={concepto}
              onChange={(e) => setConcepto(e.target.value)}
            />
          </div>
        </div>

        <section className="d-flex flex-column gap-2">
          <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
            <h3 className="h6 m-0">Pagos ya realizados para aplicar</h3>
            {hayPagosSinProveedor && (
              <div className="form-check mb-0">
                <input
                  id="pago-compra-incluir-sin-proveedor"
                  type="checkbox"
                  className="form-check-input"
                  checked={incluirSinProveedor}
                  onChange={(e) => setIncluirSinProveedor(e.target.checked)}
                />
                <label className="form-check-label small" htmlFor="pago-compra-incluir-sin-proveedor">
                  Incluir pagos sin proveedor
                </label>
              </div>
            )}
          </div>

          {errorAplicables && <div className="small text-warning">{errorAplicables}</div>}

          {visibles.length > 0 && (
            <div className="table-responsive border rounded" style={{ maxHeight: 'min(18rem, 35vh)', overflowY: 'auto' }}>
              <table className="table table-sm table-hover align-middle mb-0">
                <thead className="sticky-top">
                  <tr>
                    <th scope="col" style={{ width: '3rem' }}>
                      Usar
                    </th>
                    <th scope="col">Pago</th>
                    <th scope="col">Fecha</th>
                    <th scope="col">Concepto</th>
                    <th scope="col" className="text-end">
                      Disponible
                    </th>
                    <th scope="col" style={{ width: '11rem' }}>
                      A aplicar
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibles.map((pago) => {
                    const marcado = pago.idPago in seleccion
                    return (
                      <tr key={pago.idPago}>
                        <td>
                          <input
                            type="checkbox"
                            className="form-check-input"
                            aria-label={`Aplicar el pago #${pago.idPago}`}
                            checked={marcado}
                            disabled={!marcado && restante === 0}
                            onChange={(e) => alternarPago(pago, e.target.checked)}
                          />
                        </td>
                        <td className="text-nowrap fw-semibold">
                          #{pago.idPago}
                          {pago.idProveedor === null && <span className="small fw-normal text-muted ms-2">sin proveedor</span>}
                        </td>
                        <td className="text-nowrap">{new Date(pago.fecha).toLocaleDateString('es-AR')}</td>
                        <td className="text-muted">{pago.concepto}</td>
                        <td className="text-end text-nowrap">{formatearImporte(pago.disponible, { simbolo: true })}</td>
                        <td>
                          <CampoImporte
                            aria-label={`Importe a aplicar del pago #${pago.idPago}`}
                            className="form-control form-control-sm"
                            valor={marcado ? seleccion[pago.idPago] : null}
                            disabled={!marcado}
                            onChange={(importe) => setSeleccion((prev) => ({ ...prev, [pago.idPago]: importe }))}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {mostrarVacio && (
            <p className="small text-muted border rounded px-3 py-2 m-0" style={{ borderStyle: 'dashed' }}>
              No hay pagos a cuenta de este proveedor.
            </p>
          )}
        </section>

        {notas !== null && (errorNotas || notas.length > 0) && (
          <section className="d-flex flex-column gap-2">
            <h3 className="h6 m-0">Notas de crédito para aplicar</h3>
            {errorNotas && <div className="small text-warning">{errorNotas}</div>}
            {notas.length > 0 && (
              <div className="table-responsive border rounded" style={{ maxHeight: 'min(14rem, 30vh)', overflowY: 'auto' }}>
                <table className="table table-sm table-hover align-middle mb-0">
                  <thead className="sticky-top">
                    <tr>
                      <th scope="col" style={{ width: '3rem' }}>
                        Usar
                      </th>
                      <th scope="col">Nota de crédito</th>
                      <th scope="col">Fecha</th>
                      <th scope="col" className="text-end">
                        Disponible
                      </th>
                      <th scope="col" style={{ width: '11rem' }}>
                        A aplicar
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {notas.map((nota) => {
                      const marcada = nota.idNotaDeCredito in seleccionNotas
                      const etiqueta = etiquetaDeNotaDeCredito(nota)
                      return (
                        <tr key={nota.idNotaDeCredito}>
                          <td>
                            <input
                              type="checkbox"
                              className="form-check-input"
                              aria-label={`Usar la nota de crédito ${etiqueta}`}
                              checked={marcada}
                              disabled={!marcada && restante === 0}
                              onChange={(e) => alternarNota(nota, e.target.checked)}
                            />
                          </td>
                          <td className="text-nowrap fw-semibold">{etiqueta}</td>
                          <td className="text-nowrap">{nota.fechaComprobante ? fechaDeCalendario(nota.fechaComprobante) : '—'}</td>
                          <td className="text-end text-nowrap">{formatearImporte(nota.disponible, { simbolo: true })}</td>
                          <td>
                            <CampoImporte
                              aria-label={`Importe a aplicar de la nota de crédito ${etiqueta}`}
                              className="form-control form-control-sm"
                              valor={marcada ? seleccionNotas[nota.idNotaDeCredito] : null}
                              disabled={!marcada}
                              onChange={(importe) => setSeleccionNotas((prev) => ({ ...prev, [nota.idNotaDeCredito]: importe }))}
                            />
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        <section className="d-flex flex-column gap-2">
          <h3 className="h6 m-0">Medios de pago</h3>
          <EditorDeLineasDePago
            lineas={lineasVigentes}
            medios={medios ?? []}
            onCambio={cambiarLineas}
            objetivo={excedente > 0 ? null : restante}
            minimoDeLineas={minimoDeLineasDelPago(totalAplicado)}
            motivoDelMinimo="Sin pagos aplicados, tiene que quedar al menos un medio"
            rotulos={ROTULOS_DE_LAS_LINEAS}
            sinResumen
            placeholderDeReferencia={PLACEHOLDER_DE_LA_REFERENCIA}
          />
        </section>

        <div className="d-flex flex-wrap gap-3 align-items-center justify-content-between rounded bg-body-tertiary p-3">
          <div className="d-flex gap-4">
            <span>
              <span className="small text-muted">A pagar</span> <strong>{formatearImporte(restante, { simbolo: true })}</strong>
            </span>
            <span>
              <span className="small text-muted">Ingresado</span> <strong>{formatearImporte(ingresado, { simbolo: true })}</strong>
            </span>
          </div>
          <span role="status" className={`badge ${claseDelChip(diferencia)}`}>
            {textoDeLaDiferencia(diferencia)}
          </span>
        </div>

        {dineroNuevoSinSaldo && <div className="small text-danger">{MENSAJE_APLICADO_CUBRE_EL_SALDO}</div>}

        {excedente > 0 && !cierraEnCero && !dineroNuevoSinSaldo && (
          <div className="small text-info">Quedan {formatearImporte(excedente, { simbolo: true })} a cuenta</div>
        )}

        {puedeCerrarEnCero && (
          <div className="form-check">
            <input
              id="pago-compra-cerrar-en-cero"
              type="checkbox"
              className="form-check-input"
              checked={cerrarEnCero}
              onChange={(e) => setCerrarEnCero(e.target.checked)}
            />
            <label className="form-check-label" htmlFor="pago-compra-cerrar-en-cero">
              <strong>Cerrar en cero</strong> <span className="small text-muted">({textoDeCerrarEnCero(diferencia)})</span>
            </label>
          </div>
        )}

        {(error || errorMedios) && (
          <div ref={alertaRef} role="alert" className="alert alert-danger py-2 px-3 m-0 fw-semibold">
            {error || errorMedios}
          </div>
        )}
      </fieldset>
    </Modal>
  )
}
