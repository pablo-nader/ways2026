import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { aSolicitudDeCierre, conteosCompletos, conteoValido, diferenciaPrevia } from '../api/arqueo'
import { clienteDeCaja } from '../api/caja'
import { clienteDeCatalogo } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import { puedeForzarCierreSinRendicion } from '../api/tipos'
import type { MedioPagoAlta, MedioPagoListado, ResumenDeTurno, SolicitudDeCierre, TurnoConArqueos } from '../api/tipos'
import { useAuth } from '../auth/useAuth'
import { Box } from '../componentes/Box'
import { CampoImporte } from '../componentes/CampoImporte'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../componentes/grilla'
import { InsigniaDeRecalculo } from '../componentes/InsigniaDeRecalculo'
import { formatearImporte } from '../formato/importes'
import { hayVentasEnEsperaDelTurno } from '../pos/almacenDeVentasEnEspera'
import { crearAlmacenIndexedDb } from '../pos/almacenPos'
import { leerOutbox, leerRechazadas } from '../pos/outboxOffline'
import { olvidarTurnoConfirmadoLocal } from '../pos/turnoConfirmadoLocal'
import { fechaHoraATexto } from '../formato/fechas'

const clienteMediosPago = clienteDeCatalogo<MedioPagoListado, MedioPagoAlta>('medios-pago')

/** Relectura del outbox/rechazadas locales — independiente del intervalo de sincronización con
 * el servidor (configurable en minutos): leer el almacén local es barato y esta pantalla no debe
 * tardar minutos en reflejar una venta que drenó o se encoló mientras está abierta. */
const INTERVALO_DE_RELECTURA_DE_COLA_MS = 20_000

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

function formatearFechaHora(iso: string): string {
  return fechaHoraATexto(iso)
}

/**
 * Pantalla de cierre de turno (stage-6-turnos-caja, Slice 7, design: Web Composition —
 * `CierreDeCaja.tsx`): resumen del turno a cerrar, un conteo declarado por medio arqueable,
 * confirmación de irreversibilidad y el comprobante Z al terminar. El turno lo trae la ruta
 * (`?idTurno=`), nunca un selector propio — se navega acá desde el panel del turno abierto en
 * `Caja.tsx`.
 *
 * Es la pantalla con más obligaciones de `react-async-state` de toda la etapa (reglas 1, 4, 5, 6,
 * 7, 9): un cierre es irreversible, así que un doble submit es el peor defecto que puede tener.
 *
 * Guarda de rendición de cola de dispositivos: un `409 rendicion_de_dispositivo_pendiente` del
 * servidor se muestra tal cual (nombra qué dispositivo bloquea) y recién ahí aparece el override
 * supervisado (`forzarSinRendicion` + motivo obligatorio). El gate local del outbox
 * (`outboxBloqueaCierre`) sigue intacto y es independiente: el override no lo levanta.
 *
 * stage-desktop-pos: dos seams opcionales para el shell del POS de escritorio, ninguno cambia el
 * comportamiento de la app web (quedan `undefined`/el default). `rutaVolver` reemplaza el destino
 * fijo `/caja` — el shell de escritorio no tiene esa ruta, la suya es `/vender`. `alCerrarExitosamente`
 * avisa al llamador el `TurnoConArqueos` recién cerrado — el shell de escritorio lo usa para
 * navegar a la Caja Z (`CajaZ.tsx`, la vista completa con tickets/pagos) en vez de dejar al
 * cajero en el resumen mínimo de acá; la app web normal no lo pasa y esta pantalla sigue mostrando
 * su propio resumen con los links "Volver a caja"/"Ver Caja Z" de siempre.
 *
 * Fix judgment-day R2-3: esta pantalla NO imprime — el reporte Z auto-impreso y su "Reimprimir"
 * viven en `ShellPos.tsx` (el único dueño de la impresión de escritorio, con su cola FIFO y sus
 * avisos por trabajo). Un seam `contextoDeImpresion` vivió acá hasta la ronda 1, pero quedó
 * inalcanzable en producción apenas `ShellPos` dejó de pasarlo (evitar la doble impresión) — se
 * quitó entero en vez de mantener código muerto.
 */
type PropsCierreDeCaja = {
  rutaVolver?: string
  alCerrarExitosamente?: (turno: TurnoConArqueos) => void
}

type ArqueoCerrado = TurnoConArqueos['arqueos'][number]

type PropsTablaDeArqueosCerrados = { arqueos: ArqueoCerrado[]; medioPorId: Record<number, MedioPagoListado> }

function nombreDeMedio(idMedioPago: number, medioPorId: Record<number, MedioPagoListado>): string {
  return medioPorId[idMedioPago]?.nombre ?? `Medio #${idMedioPago}`
}

/** El arqueo del turno ya cerrado: solo lectura, se ordena por cualquier columna. La grilla donde se cuenta el cierre
 * conserva el orden del resumen porque sus filas se editan. */
function TablaDeArqueosCerrados({ arqueos, medioPorId }: PropsTablaDeArqueosCerrados) {
  const columnas = useMemo<ColumnasOrdenables<ArqueoCerrado>>(
    () => ({
      medio: { valor: (a) => nombreDeMedio(a.idMedioPago, medioPorId) },
      esperado: { valor: (a) => a.importeEsperado },
      declarado: { valor: (a) => a.importeDeclarado },
      diferencia: { valor: (a) => a.diferencia },
    }),
    [medioPorId],
  )
  const { filas, orden, alternar } = useOrdenamiento(arqueos, columnas)

  return (
    <div className="table-responsive">
      <table className="table table-sm table-striped table-bordered align-middle">
        <thead>
          <tr>
            <EncabezadoOrdenable columna="medio" orden={orden} onAlternar={alternar}>
              Medio
            </EncabezadoOrdenable>
            <EncabezadoOrdenable columna="esperado" orden={orden} onAlternar={alternar} className="text-end">
              Esperado
            </EncabezadoOrdenable>
            <EncabezadoOrdenable columna="declarado" orden={orden} onAlternar={alternar} className="text-end">
              Declarado
            </EncabezadoOrdenable>
            <EncabezadoOrdenable columna="diferencia" orden={orden} onAlternar={alternar} className="text-end">
              Diferencia
            </EncabezadoOrdenable>
          </tr>
        </thead>
        <tbody>
          {filas.map((a) => (
            <tr key={a.idMedioPago}>
              <td>{nombreDeMedio(a.idMedioPago, medioPorId)}</td>
              <td className="text-end">
                {formatearMoneda(a.importeEsperado)}
                {a.importeEsperadoOriginal !== null && (
                  <div className="small text-muted">Esperado original: {formatearMoneda(a.importeEsperadoOriginal)}</div>
                )}
              </td>
              <td className="text-end">{formatearMoneda(a.importeDeclarado)}</td>
              <td className="text-end">{formatearMoneda(a.diferencia)}</td>
            </tr>
          ))}
          {arqueos.length === 0 && (
            <tr>
              <td colSpan={4} className="text-center text-muted">
                Este turno no tuvo actividad: no hay ningún medio arqueado.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export function CierreDeCaja({ rutaVolver = '/caja', alCerrarExitosamente }: PropsCierreDeCaja = {}) {
  const { usuario } = useAuth()
  const [searchParams] = useSearchParams()
  const crudo = searchParams.get('idTurno')
  const idTurno = crudo !== null && crudo.trim() !== '' ? Number(crudo) : Number.NaN
  const idTurnoValido = Number.isFinite(idTurno)

  const [medios, setMedios] = useState<MedioPagoListado[] | null>(null)
  const [errorMedios, setErrorMedios] = useState('')

  const [resumen, setResumen] = useState<ResumenDeTurno | null>(null)
  const [cargandoResumen, setCargandoResumen] = useState(true)
  const [errorResumen, setErrorResumen] = useState('')

  // regla 1: un único record mutado SIEMPRE por updater funcional — ningún helper de acá lee el
  // estado del componente para armar el próximo valor.
  const [conteos, setConteos] = useState<Record<number, number | null>>({})
  const [observaciones, setObservaciones] = useState('')
  const [confirmado, setConfirmado] = useState(false)

  const [cerrando, setCerrando] = useState(false)
  const cerrandoRef = useRef(false)
  const generacionCierreRef = useRef(0)
  const [errorCierre, setErrorCierre] = useState('')

  // Guarda de rendición de cola del servidor (`409 rendicion_de_dispositivo_pendiente`): algún
  // dispositivo de escritorio del punto de venta puede tener ventas sin drenar en SU almacén local,
  // que este navegador no puede ver. El override supervisado (`forzarSinRendicion`) se ofrece SOLO
  // después de ese rechazo — nunca es un control visible por defecto.
  const [rendicionPendiente, setRendicionPendiente] = useState(false)
  const [forzarSinRendicion, setForzarSinRendicion] = useState(false)
  const [motivoSinRendicion, setMotivoSinRendicion] = useState('')

  // El comprobante Z viene en la propia respuesta 2xx del POST de cierre (design: The Cierre
  // Transaction) — `zReporte !== null` ES la señal de "el turno ya cerró", no hace falta un
  // booleano aparte ni un GET aislado después (react-async-state regla 6: un cierre 2xx que
  // dependiera de un fetch posterior para mostrar sus propios datos podría reportarse sin datos
  // por una falla ajena al cierre en sí).
  const [zReporte, setZReporte] = useState<TurnoConArqueos | null>(null)

  // stage-pos-venta-offline-web (Parte D, regla dura: "no cerrar turno con el outbox no vacío"):
  // este es EL OTRO camino de cierre (además del choke point de `irACerrarCaja` en `Pos.tsx`) —
  // una venta encolada que drena después de que este cierre ya corrió queda huérfana, con su
  // ticket ya en la mano de un cliente. `null` mientras se lee (fail-closed: no se asume "0" sin
  // haber confirmado, mismo criterio que `bloqueadoPorTurno` en Pos.tsx).
  const [outboxCount, setOutboxCount] = useState<number | null>(null)
  // judgment-day ronda 1 (CRITICAL): una venta que el servidor rechazó de forma PERMANENTE sale
  // del outbox (para no bloquear el drenado del resto de la cola, ver
  // `useSincronizacionOffline.drenarOutbox`) pero sigue siendo una venta real con ticket
  // entregado — el mismo fail-closed de `outboxCount` aplica acá.
  const [cantidadConError, setCantidadConError] = useState<number | null>(null)
  // Ventas en espera del turno en este dispositivo: cerrar las dejaría huérfanas. `null` = sin leer (fail-closed, igual que el outbox).
  const [hayEnEspera, setHayEnEspera] = useState<boolean | null>(null)
  const idTenant = usuario?.idTenant ?? null

  // judgment-day ronda 1 (WARNING): un solo `leerOutbox`/`leerRechazadas` al montar dejaba esta
  // pantalla desactualizada en cualquiera de los dos sentidos durante toda su vida — una venta
  // encolada por OTRA pestaña (u otro drenado del mismo `useSincronizacionOffline`) DESPUÉS de
  // montar quedaba invisible (el bloqueo debería prenderse y nunca lo hacía), y una que drenó
  // mientras esta pantalla seguía abierta quedaba bloqueando de más. Re-lee el almacén local
  // periódicamente (`INTERVALO_DE_RELECTURA_DE_COLA_MS`, una lectura local sin red) y también
  // apenas la pestaña recupera el foco (backstop inmediato, mismo criterio que el evento `online`
  // de `useSincronizacionOffline` — un cajero que vuelve a esta pantalla no debería esperar el
  // intervalo completo para ver el estado real).
  useEffect(() => {
    let vigente = true
    const almacen = crearAlmacenIndexedDb()
    const releer = () => {
      if (idTurnoValido) {
        hayVentasEnEsperaDelTurno(almacen, idTenant, idTurno)
          .then((hay) => {
            if (vigente) setHayEnEspera(hay)
          })
          .catch(() => undefined)
      }
      Promise.all([leerOutbox(almacen), leerRechazadas(almacen)]).then(([outbox, rechazadas]) => {
        if (!vigente) return
        setOutboxCount(outbox.length)
        setCantidadConError(rechazadas.length)
      })
    }
    releer()
    const idIntervalo = setInterval(releer, INTERVALO_DE_RELECTURA_DE_COLA_MS)
    window.addEventListener('focus', releer)
    return () => {
      vigente = false
      clearInterval(idIntervalo)
      window.removeEventListener('focus', releer)
    }
  }, [idTenant, idTurno, idTurnoValido])

  const medioPorId = useMemo(() => {
    const indice: Record<number, MedioPagoListado> = {}
    for (const m of medios ?? []) indice[m.id] = m
    return indice
  }, [medios])

  useEffect(() => {
    if (!idTurnoValido) return
    let vigente = true

    clienteMediosPago
      .listar(false)
      .then((lista) => {
        if (!vigente) return
        setMedios(lista)
      })
      .catch((e) => {
        if (!vigente) return
        setMedios([])
        setErrorMedios(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los medios de pago.')
      })

    clienteDeCaja
      .obtenerResumen(idTurno)
      .then((datos) => {
        if (!vigente) return
        setResumen(datos)
      })
      .catch((e) => {
        if (!vigente) return
        setResumen(null)
        setErrorResumen(e instanceof ErrorApi ? e.message : 'No se pudo cargar el resumen del turno.')
      })
      .finally(() => {
        if (!vigente) return
        setCargandoResumen(false)
      })

    return () => {
      vigente = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idTurnoValido])

  function cambiarConteo(idMedioPago: number, valor: number | null) {
    if (cerrandoRef.current) return
    setConteos((prev) => ({ ...prev, [idMedioPago]: valor }))
  }

  function cambiarForzarSinRendicion(valor: boolean) {
    if (cerrandoRef.current) return
    setForzarSinRendicion(valor)
  }

  function cambiarMotivoSinRendicion(valor: string) {
    if (cerrandoRef.current) return
    setMotivoSinRendicion(valor)
  }

  const errorCarga = errorMedios || errorResumen
  const cargaLista = !cargandoResumen && resumen !== null && medios !== null
  // fail-closed (mismo criterio que `bloqueadoPorTurno` de Pos.tsx): `outboxCount`/`cantidadConError`
  // `=== null` ("todavía no se confirmó") bloquea igual que un valor realmente no vacío — nunca se
  // asume "0" sin haber leído el almacén local. `cantidadConError` (judgment-day ronda 1,
  // CRITICAL): una venta rechazada de forma permanente sigue bloqueando el cierre igual que el
  // outbox, aunque ya haya salido de él.
  const outboxBloqueaCierre = outboxCount === null || outboxCount > 0 || cantidadConError === null || cantidadConError > 0
  const esperaBloqueaCierre = idTurnoValido && hayEnEspera !== false
  // El servidor rechaza `forzarSinRendicion` sin motivo (`400 motivo_requerido`), así que el motivo
  // se exige acá antes de intentar el cierre.
  const motivoDeForzadoCompleto = motivoSinRendicion.trim() !== ''
  const esSupervisorOAdmin = usuario !== null && puedeForzarCierreSinRendicion(usuario.rolId)
  const puedeFinalizar =
    cargaLista &&
    errorCarga === '' &&
    confirmado &&
    conteosCompletos(resumen?.medios ?? [], conteos) &&
    !cerrando &&
    !outboxBloqueaCierre &&
    !esperaBloqueaCierre &&
    (!forzarSinRendicion || motivoDeForzadoCompleto)

  async function finalizarCierre() {
    // regla 9: guard de reentrancia de primera línea — un doble click en el mismo tick le gana
    // al re-render que deshabilita el botón.
    if (cerrandoRef.current) return
    if (!resumen || !puedeFinalizar) return

    const miGeneracion = (generacionCierreRef.current += 1)
    cerrandoRef.current = true
    setCerrando(true)
    setErrorCierre('')

    const base = aSolicitudDeCierre(resumen.medios, conteos, observaciones)
    // Los dos campos del override viajan juntos o no viajan: un motivo sin el flag es `400
    // motivo_sin_forzado` del lado del servidor.
    const solicitud: SolicitudDeCierre = forzarSinRendicion
      ? { ...base, forzarSinRendicion: true, motivoSinRendicion: motivoSinRendicion.trim() }
      : base

    try {
      const conArqueos = await clienteDeCaja.cerrar(idTurno, solicitud)
      // El turno ya cerró en el servidor, aunque esta respuesta haya quedado vieja: el POS de
      // escritorio no debe seguir vendiendo sin red con él.
      olvidarTurnoConfirmadoLocal(conArqueos.idPuntoVenta, conArqueos.id)
      // regla 4/6: el `finally` que libera `cerrando` está gateado por generación. El POST ya
      // devolvió 2xx con el comprobante Z completo — se usa directo, sin un GET aislado después
      // que podría fallar y dejar el cierre exitoso sin datos que el servidor ya mandó.
      if (generacionCierreRef.current !== miGeneracion) return
      setZReporte(conArqueos)
      cerrandoRef.current = false
      setCerrando(false)
      alCerrarExitosamente?.(conArqueos)
    } catch (e) {
      if (generacionCierreRef.current !== miGeneracion) return

      if (e instanceof ErrorApi && e.codigo === 'rendicion_de_dispositivo_pendiente') {
        // El mensaje del servidor nombra QUÉ dispositivo bloquea y por qué (cuántas ventas sin
        // sincronizar, qué rango de comprobantes falta) — se muestra tal cual, y recién acá se
        // ofrece el override.
        setErrorCierre(e.message)
        setRendicionPendiente(true)
        cerrandoRef.current = false
        setCerrando(false)
        return
      }

      if (e instanceof ErrorApi && e.codigo === 'prohibido' && forzarSinRendicion) {
        // Se exige el CÓDIGO de `ValidarOverrideDeRendicion` (403 `prohibido`), no un 403
        // cualquiera: otro 403 mientras se fuerza —sesión degradada, `OperacionDePos`, alcance de
        // tenant— tiene otra causa y cae al mensaje real del servidor, nunca a este.
        // El rol del cliente nunca es fuente de verdad (`puedeForzarCierreSinRendicion` solo da
        // forma a la copia): este 403 es alcanzable aunque la pantalla creyera que se podía.
        setErrorCierre('Solo un supervisor o un administrador puede cerrar el turno sin la rendición del dispositivo.')
        cerrandoRef.current = false
        setCerrando(false)
        return
      }

      if (e instanceof ErrorApi && (e.codigo === 'arqueo_incompleto' || e.codigo === 'medio_sin_actividad_en_el_turno')) {
        // El checklist en pantalla quedó desactualizado contra el servidor (otro movimiento entró
        // al turno entre que se cargó el resumen y este intento) — se refresca el resumen para
        // volver a mostrar el set real de medios arqueables. Los conteos ya tipeados sobreviven
        // tal cual están (siguen indexados por `idMedioPago`, ningún reset acá) para los medios
        // que siguen presentes.
        setErrorCierre(e.message)
        clienteDeCaja
          .obtenerResumen(idTurno)
          .then((datos) => {
            if (generacionCierreRef.current !== miGeneracion) return
            setResumen(datos)
            setErrorResumen('')
          })
          .catch(() => {
            if (generacionCierreRef.current !== miGeneracion) return
            setErrorResumen('No se pudo actualizar el resumen del turno con los datos más recientes. Actualizá la página.')
          })
          .finally(() => {
            if (generacionCierreRef.current !== miGeneracion) return
            cerrandoRef.current = false
            setCerrando(false)
          })
        return
      }

      setErrorCierre(e instanceof ErrorApi ? e.message : 'No se pudo cerrar el turno.')
      cerrandoRef.current = false
      setCerrando(false)
    }
  }

  if (!idTurnoValido) {
    return (
      <div className="container-fluid py-4">
        <div className="row g-3">
          <div className="col-12">
            <Box titulo="Cierre de turno" variante="warning">
              <p className="text-muted">No se especificó el turno a cerrar.</p>
              <Link className="btn btn-outline-secondary" to={rutaVolver}>
                Volver a caja
              </Link>
            </Box>
          </div>
        </div>
      </div>
    )
  }

  if (zReporte) {
    return (
      <div className="container-fluid py-4">
        <div className="row g-3">
          <div className="col-12">
            <Box titulo={`Turno #${idTurno} cerrado`} variante="success">
              <div className="row g-3 mb-3">
                <div className="col-md-4">
                  <div className="small text-muted">Apertura</div>
                  <div>{formatearFechaHora(zReporte.fechaApertura)}</div>
                </div>
                <div className="col-md-4">
                  <div className="small text-muted">Cierre</div>
                  <div>{zReporte.fechaCierre ? formatearFechaHora(zReporte.fechaCierre) : '—'}</div>
                </div>
                <div className="col-md-4">
                  <div className="small text-muted">Fondo inicial</div>
                  <div>{formatearMoneda(zReporte.fondoInicial)}</div>
                </div>
                {zReporte.fechaRecalculo !== null && (
                  <div className="col-12">
                    <InsigniaDeRecalculo fechaRecalculo={zReporte.fechaRecalculo} />
                  </div>
                )}
              </div>

              <TablaDeArqueosCerrados arqueos={zReporte.arqueos} medioPorId={medioPorId} />

              {/* stage-11-exportacion-reportes (Slice 6b, design: Web Composition, "link from
                  the just-closed turno to its Caja Z screen"): mismo gate OperacionDePos que
                  /caja/turnos/:id/z, el cajero recién cerró este turno. */}
              <div className="d-flex gap-2">
                <Link className="btn btn-outline-secondary" to={rutaVolver}>
                  Volver a caja
                </Link>
                <Link className="btn btn-primary" to={`/caja/turnos/${idTurno}/z`}>
                  Ver Caja Z
                </Link>
              </div>
            </Box>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="container-fluid py-4">
      <div className="row g-3">
        <div className="col-12">
          <Box titulo={`Cierre de turno #${idTurno}`}>
            {errorCarga && <div className="alert alert-warning py-1 px-2 small">{errorCarga}</div>}
            {errorCierre && <div className="alert alert-danger py-1 px-2 small">{errorCierre}</div>}

            {cargandoResumen && <p className="text-muted">Cargando el resumen del turno…</p>}

            {/* regla 7: la falla de medios/resumen deja el botón VISIBLE pero realmente
                deshabilitado (`puedeFinalizar` exige `errorCarga === ''`) — nunca lo esconde,
                para que el aviso de arriba tenga un enforcement real detrás. */}
            {!cargandoResumen && (
              <>
                {resumen && (
                  <div className="table-responsive">
                    <table className="table table-sm table-striped table-bordered align-middle">
                      <thead>
                        <tr>
                          <th>Medio</th>
                          <th className="text-end">Esperado</th>
                          <th style={{ width: 160 }}>Declarado</th>
                          <th className="text-end">Diferencia</th>
                        </tr>
                      </thead>
                      <tbody>
                        {resumen.medios.map((m) => {
                          const valor = conteos[m.idMedioPago] ?? null
                          const nombreMedio = medioPorId[m.idMedioPago]?.nombre ?? `Medio #${m.idMedioPago}`
                          return (
                            <tr key={m.idMedioPago}>
                              <td>
                                {nombreMedio}
                                {m.idMedioPago === resumen.idMedioAncla && (
                                  <span className="badge bg-secondary ms-1">efectivo</span>
                                )}
                              </td>
                              <td className="text-end">{formatearMoneda(m.importeEsperado)}</td>
                              <td>
                                <CampoImporte
                                  className="form-control form-control-sm"
                                  aria-label={`Declarado de ${nombreMedio}`}
                                  valor={valor}
                                  disabled={cerrando}
                                  onChange={(v) => cambiarConteo(m.idMedioPago, v)}
                                />
                              </td>
                              <td className="text-end">
                                {conteoValido(valor) ? formatearMoneda(diferenciaPrevia(m.importeEsperado, valor as number)) : '—'}
                              </td>
                            </tr>
                          )
                        })}
                        {resumen.medios.length === 0 && (
                          <tr>
                            <td colSpan={4} className="text-center text-muted">
                              Este turno no tuvo actividad: no hay ningún medio para arquear.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="mb-3">
                  <label className="form-label" htmlFor="cierre-observaciones">
                    Observaciones
                  </label>
                  <input
                    id="cierre-observaciones"
                    type="text"
                    className="form-control"
                    value={observaciones}
                    disabled={cerrando || !resumen}
                    onChange={(e) => setObservaciones(e.target.value)}
                  />
                </div>

                <div className="form-check mb-3">
                  <input
                    id="cierre-confirmacion"
                    type="checkbox"
                    className="form-check-input"
                    checked={confirmado}
                    disabled={cerrando || !resumen}
                    onChange={(e) => setConfirmado(e.target.checked)}
                  />
                  <label className="form-check-label" htmlFor="cierre-confirmacion">
                    Confirmo que estoy cerrando este turno de forma definitiva. El cierre es irreversible: no se puede
                    reabrir ni corregir después.
                  </label>
                </div>

                {/* Override supervisado de la guarda de rendición — visible SOLO después de un
                    `409 rendicion_de_dispositivo_pendiente`, nunca por defecto. Mismo patrón de
                    opt-in explícito que la confirmación de irreversibilidad de arriba. */}
                {rendicionPendiente && (
                  <div className="border border-danger p-2 mb-3">
                    <div className="form-check">
                      <input
                        id="cierre-forzar-sin-rendicion"
                        type="checkbox"
                        className="form-check-input"
                        checked={forzarSinRendicion}
                        disabled={cerrando || !resumen}
                        onChange={(e) => cambiarForzarSinRendicion(e.target.checked)}
                      />
                      <label className="form-check-label" htmlFor="cierre-forzar-sin-rendicion">
                        Cerrar igual, sin la rendición del dispositivo. Las ventas que ese dispositivo sincronice
                        después de este cierre no van a estar en el arqueo de este turno: van a caer en el turno
                        siguiente, y los dos arqueos van a quedar mal.
                      </label>
                    </div>

                    <div className="mt-2">
                      <label className="form-label" htmlFor="cierre-motivo-sin-rendicion">
                        Motivo del cierre forzado (obligatorio)
                      </label>
                      <input
                        id="cierre-motivo-sin-rendicion"
                        type="text"
                        className="form-control"
                        value={motivoSinRendicion}
                        disabled={cerrando || !forzarSinRendicion}
                        onChange={(e) => cambiarMotivoSinRendicion(e.target.value)}
                      />
                      <div className="form-text">Queda registrado en la auditoría del cierre.</div>
                    </div>

                    {!esSupervisorOAdmin && (
                      <div className="alert alert-warning py-1 px-2 small mt-2 mb-0">
                        Con tu rol el servidor va a rechazar el cierre forzado: pedile a un supervisor o a un
                        administrador que lo haga.
                      </div>
                    )}
                  </div>
                )}

                {esperaBloqueaCierre && (
                  <div className="alert alert-warning py-1 px-2 small mb-2">
                    {hayEnEspera === null ? 'Leyendo ventas en espera…' : 'Hay ventas en espera'}{' '}
                    <Link to="/pos">Volver a Vender</Link>
                  </div>
                )}
                <div className="d-flex gap-2">
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={!puedeFinalizar}
                    onClick={finalizarCierre}
                  >
                    {cerrando ? 'Cerrando…' : 'Finalizar cierre'}
                  </button>
                  {!cerrando && (
                    <Link className="btn btn-outline-secondary" to={rutaVolver}>
                      Cancelar
                    </Link>
                  )}
                </div>
              </>
            )}
          </Box>
        </div>
      </div>
    </div>
  )
}
