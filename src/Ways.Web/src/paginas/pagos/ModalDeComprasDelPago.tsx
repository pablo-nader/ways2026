import { useRef, useState } from 'react'
import { BotonIcono, EnlaceIcono } from '../../componentes/BotonIcono'
import { CampoImporte } from '../../componentes/CampoImporte'
import { ConfirmacionDeBaja } from '../../componentes/ConfirmacionDeBaja'
import { EncabezadoOrdenable } from '../../componentes/grilla/EncabezadoOrdenable'
import type { ColumnasOrdenables } from '../../componentes/grilla/ordenamiento'
import { useOrdenamiento } from '../../componentes/grilla/useOrdenamiento'
import { Modal } from '../../componentes/Modal'
import { isoATexto } from '../../formato/fechas'
import { formatearImporte, redondearImporte } from '../../formato/importes'
import { ErrorApi } from '../../api/cliente'
import { clienteDeCompras } from '../../api/compras'
import { clienteDePagosDeAdministracion } from '../../api/registroDePagos'
import type { AplicacionDePagoListada, PagoDeAdministracionListado } from '../../api/tipos'
import { toast } from '../../toasts/toasts'
import { esRechazoCierto } from '../cuentaDePersonalErrores'
import {
  borradoresVigentes,
  elPagoCambio,
  numeroDeAplicacion,
  planearCambios,
  type Escritos,
  type PlanDeCambios,
} from './edicionDeAplicaciones'
import { useDatosDeComprasDelPago } from './useDatosDeComprasDelPago'
import { motivoDeBloqueoDelPago } from './utilidadesGrillaDePagos'

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

type Fila = { aplicacion: AplicacionDePagoListada; fecha: string | null; saldo: number | null }

// El orden usa lo guardado, no lo que se está escribiendo: una fila no salta mientras se edita.
const COLUMNAS: ColumnasOrdenables<Fila> = {
  compra: { valor: (f) => numeroDeAplicacion(f.aplicacion) },
  fecha: { valor: (f) => f.fecha },
  pendiente: { valor: (f) => f.saldo },
  aplicado: { valor: (f) => f.aplicacion.importe },
}

function motivoDelRechazo(e: unknown): string {
  return e instanceof ErrorApi && e.message.trim() ? e.message : 'No se pudo guardar.'
}

type Paso = { nombre: string; guardado: string; enviar: () => Promise<unknown> }

function pasosDelPlan(idPago: number, plan: PlanDeCambios, perdonar: boolean): Paso[] {
  const pasos: Paso[] = plan.cambios.map(({ aplicacion, importe }) => {
    const nombre = `la compra ${numeroDeAplicacion(aplicacion)}`
    return {
      nombre,
      guardado: `compra ${numeroDeAplicacion(aplicacion)} ${formatearMoneda(importe)}`,
      enviar: () => clienteDePagosDeAdministracion.actualizarAplicacion(idPago, aplicacion.idAplicacion, importe),
    }
  })
  if (perdonar) {
    pasos.push({ nombre: 'el cierre en cero', guardado: 'cierre en cero', enviar: () => clienteDePagosDeAdministracion.cerrarEnCero(idPago) })
  }
  return pasos
}

/** Qué quedó guardado, qué falló (o quedó en duda) y qué no llegó a enviarse. */
function avisoDeFallo(pasos: readonly Paso[], indice: number, error: unknown): string {
  const guardados = pasos.slice(0, indice).map((p) => p.guardado)
  const sinEnviar = pasos.slice(indice + 1).map((p) => p.nombre)
  const { nombre } = pasos[indice]

  return [
    guardados.length > 0 ? `Se guardó: ${guardados.join(', ')}.` : '',
    esRechazoCierto(error)
      ? `No se guardó ${nombre}: ${motivoDelRechazo(error)}`
      : `No se sabe si se guardó ${nombre}: revisá los importes antes de volver a guardar.`,
    sinEnviar.length > 0 ? `Sin enviar: ${sinEnviar.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

type Props = {
  pago: PagoDeAdministracionListado
  /** A quién se pagó, ya resuelto por la pantalla. */
  destinatario: string
  /** `huboEscrituras`: se intentó guardar algo, así que el listado de atrás puede haber cambiado. */
  onCerrar: (huboEscrituras: boolean) => void
}

/**
 * Compras a las que está aplicado un pago, con el importe de cada una editable, la opción de quitarlo y la de cerrar en cero lo
 * que queda sin aplicar. Un pago conciliado o de personal queda en solo lectura.
 *
 * Guardar son varios pedidos, en el orden de `planearCambios` y el cierre en cero al final. Antes del primero se relee el pago:
 * si cambiaron sus aplicaciones, lo disponible o la conciliación, no se envía nada. Ante el primer fallo se corta, se dice qué
 * quedó guardado y se relee: lo escrito se descarta, así que ningún pedido se repite sin una edición nueva (reenviar un importe
 * que el servidor ya recortó sería un aumento nuevo). Quitar una compra, en cambio, conserva lo escrito en las demás.
 */
export function ModalDeComprasDelPago({ pago: inicial, destinatario, onCerrar }: Props) {
  const [escritos, setEscritos] = useState<Escritos>({})
  /** Sobrante que se tildó para cerrar en cero: si el sobrante pasa a ser otro, la casilla queda sin tildar. */
  const [perdonado, setPerdonado] = useState<number | null>(null)
  const [aviso, setAviso] = useState('')
  const [ocupado, setOcupado] = useState<'guardando' | 'quitando' | null>(null)
  const [aQuitar, setAQuitar] = useState<{ aplicacion: AplicacionDePagoListada; disparador: HTMLElement } | null>(null)
  const [errorAlQuitar, setErrorAlQuitar] = useState('')
  const escribiendoRef = useRef(false)
  const huboEscriturasRef = useRef(false)
  const cuerpoRef = useRef<HTMLDivElement>(null)

  const { pago, datos, error: errorDeLectura, desactualizado, releer } = useDatosDeComprasDelPago(inicial)

  const aplicaciones = pago.aplicaciones ?? []
  const bloqueo = motivoDeBloqueoDelPago(pago)
  const borradores = borradoresVigentes(aplicaciones, escritos)
  const plan = planearCambios(pago, borradores, datos)
  const perdonarElegido = plan.puedePerdonar && perdonado === plan.sinAplicar
  // Sin `datos` todavía no llegó la lectura de apertura: lo que se ve es la fila de la grilla.
  const inerte = ocupado !== null || desactualizado || datos === null
  const hayQueGuardar = bloqueo === null && !desactualizado && plan.error === null && (plan.cambios.length > 0 || perdonarElegido)

  const { filas, orden, alternar } = useOrdenamiento<Fila>(
    aplicaciones.map((aplicacion) => ({
      aplicacion,
      fecha: datos?.fechas[aplicacion.idComprobanteCompra] ?? null,
      saldo: datos?.compras[aplicacion.idComprobanteCompra]?.saldo ?? null,
    })),
    COLUMNAS,
  )

  function escribir(aplicacion: AplicacionDePagoListada, valor: number | null) {
    const actual = borradores[aplicacion.idAplicacion]
    // El blur reenvía el mismo número: no cuenta como una edición.
    if (valor === (actual === undefined ? aplicacion.importe : actual)) return
    setAviso('')
    setPerdonado(null)
    setEscritos((prev) => ({ ...prev, [aplicacion.idAplicacion]: { base: aplicacion.importe, valor } }))
  }

  function descartarEdicion() {
    setEscritos({})
    setPerdonado(null)
  }

  // El botón que se usó queda deshabilitado o desaparece: sin un destino explícito el foco cae fuera del diálogo.
  function enfocarElCuerpo() {
    cuerpoRef.current?.focus()
  }

  async function guardar() {
    if (escribiendoRef.current) return
    escribiendoRef.current = true
    setOcupado('guardando')
    setAviso('')

    const pasos = pasosDelPlan(pago.id, plan, perdonarElegido)
    try {
      let actual: PagoDeAdministracionListado
      try {
        actual = await clienteDePagosDeAdministracion.obtener(pago.id)
      } catch {
        setAviso('No se pudo comprobar el pago: no se guardó nada.')
        enfocarElCuerpo()
        return
      }
      huboEscriturasRef.current = true
      if (elPagoCambio(pago, actual)) {
        descartarEdicion()
        setAviso('El pago cambió: no se guardó nada.')
        await releer()
        enfocarElCuerpo()
        return
      }

      for (const [indice, paso] of pasos.entries()) {
        try {
          await paso.enviar()
        } catch (e) {
          setAviso(avisoDeFallo(pasos, indice, e))
          descartarEdicion()
          await releer()
          enfocarElCuerpo()
          return
        }
      }
      toast.exito('Aplicaciones actualizadas.')
      onCerrar(true)
    } finally {
      escribiendoRef.current = false
      setOcupado(null)
    }
  }

  async function quitar() {
    if (!aQuitar || escribiendoRef.current) return
    const { aplicacion } = aQuitar
    escribiendoRef.current = true
    huboEscriturasRef.current = true
    setOcupado('quitando')
    setErrorAlQuitar('')
    setAviso('')

    try {
      try {
        await clienteDeCompras.quitarPago(pago.id, aplicacion.idAplicacion)
        setAQuitar(null)
        toast.exito('Pago quitado de la compra.')
      } catch (e) {
        if (esRechazoCierto(e)) {
          setErrorAlQuitar(motivoDelRechazo(e))
        } else {
          setAQuitar(null)
          setAviso(`No se sabe si se quitó el pago de la compra ${numeroDeAplicacion(aplicacion)}: revisalo antes de repetirlo.`)
        }
      }
      await releer()
    } finally {
      escribiendoRef.current = false
      setOcupado(null)
    }
  }

  const sinAplicar = pago.disponible ?? null

  return (
    <>
      <Modal
        titulo="Compras de este pago"
        subtitulo={`${destinatario} · ${formatearMoneda(pago.importe)}`}
        etiquetaCerrar="Cerrar las compras"
        tamano="lg"
        centrado
        clase="ws-gestion"
        ocupado={ocupado !== null}
        onCerrar={() => onCerrar(huboEscriturasRef.current)}
        pie={
          <>
            <button
              type="button"
              className="btn btn-outline-secondary"
              disabled={ocupado !== null}
              onClick={() => onCerrar(huboEscriturasRef.current)}
            >
              Cerrar
            </button>
            {(hayQueGuardar || ocupado === 'guardando') && (
              <button type="button" className="btn btn-primary" disabled={ocupado !== null} onClick={() => void guardar()}>
                {ocupado === 'guardando' ? 'Guardando…' : 'Guardar cambios'}
              </button>
            )}
          </>
        }
      >
        <div ref={cuerpoRef} tabIndex={-1} className="ws-compras-del-pago">
          <div className="table-responsive">
            <table className="table align-middle mb-0 ws-pago__compras">
              <thead>
                <tr>
                  <EncabezadoOrdenable columna="compra" orden={orden} onAlternar={alternar}>
                    Compra
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="fecha" orden={orden} onAlternar={alternar}>
                    Fecha
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="pendiente" orden={orden} onAlternar={alternar} className="text-end">
                    Pendiente de la compra
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="aplicado" orden={orden} onAlternar={alternar} className="text-end ws-pago__aplicar">
                    Aplicado
                  </EncabezadoOrdenable>
                  <th scope="col" className="text-end">
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filas.map(({ aplicacion, fecha, saldo }) => {
                  const numero = numeroDeAplicacion(aplicacion)
                  const escrito = borradores[aplicacion.idAplicacion]
                  const importe = escrito === undefined ? aplicacion.importe : escrito
                  const pendiente = saldo === null ? null : redondearImporte(saldo - ((importe ?? 0) - aplicacion.importe))

                  return (
                    <tr key={aplicacion.idAplicacion}>
                      <td className="fw-semibold text-nowrap">{numero}</td>
                      <td className="text-nowrap">{isoATexto(fecha ?? '') || '—'}</td>
                      <td
                        className={`text-end text-nowrap ${pendiente !== null && pendiente > 0 ? 'text-warning-emphasis fw-semibold' : 'text-body-secondary'}`}
                      >
                        {pendiente === null || pendiente === 0
                          ? '—'
                          : pendiente > 0
                            ? formatearMoneda(pendiente)
                            : `Sobra ${formatearMoneda(-pendiente)}`}
                      </td>
                      <td className="text-end text-nowrap ws-pago__aplicar">
                        {bloqueo === null ? (
                          <CampoImporte
                            aria-label={`Importe aplicado a ${numero}`}
                            className="form-control"
                            disabled={inerte}
                            valor={importe}
                            onChange={(valor) => escribir(aplicacion, valor)}
                          />
                        ) : (
                          formatearMoneda(aplicacion.importe)
                        )}
                      </td>
                      <td className="text-end text-nowrap ws-compras-del-pago__acciones">
                        <EnlaceIcono
                          icono="detalle"
                          etiqueta={`Ver compra ${numero} en una pestaña nueva`}
                          title="Ver compra"
                          to={`/compras/${aplicacion.idComprobanteCompra}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        />
                        <BotonIcono
                          icono="desaplicar"
                          etiqueta={`Quitar el pago de la compra ${numero}`}
                          title={bloqueo ?? 'Quitar el pago de esta compra'}
                          disabled={bloqueo !== null || inerte}
                          onClick={(e) => {
                            setErrorAlQuitar('')
                            setAviso('')
                            setAQuitar({ aplicacion, disparador: e.currentTarget })
                          }}
                        />
                      </td>
                    </tr>
                  )
                })}
                {filas.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-body-secondary">
                      Sin compras aplicadas.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="d-flex flex-column gap-2 mt-3">
            {sinAplicar !== null && (
              <div className="ws-compras-del-pago__resumen">
                <span className="text-body-secondary">Sin aplicar del pago</span>
                {plan.error !== null ? (
                  <span className="badge text-bg-danger">{formatearMoneda(Math.max(0, plan.sinAplicar))}</span>
                ) : plan.sinAplicar > 0 && !perdonarElegido ? (
                  <span className="badge text-bg-info">{formatearMoneda(plan.sinAplicar)}</span>
                ) : (
                  <span className="badge text-bg-success">Sin diferencia</span>
                )}
              </div>
            )}
            {bloqueo === null && plan.error === null && plan.exceso > 0 && (
              <span className="small text-body-secondary">Se absorben {formatearMoneda(plan.exceso)} de más en la compra.</span>
            )}
            {bloqueo === null && plan.puedePerdonar && (
              <label className="d-inline-flex align-items-center gap-2 flex-wrap">
                <input
                  type="checkbox"
                  className="form-check-input m-0"
                  checked={perdonarElegido}
                  disabled={inerte}
                  onChange={(e) => {
                    setAviso('')
                    setPerdonado(e.target.checked ? plan.sinAplicar : null)
                  }}
                />
                Cerrar en cero{' '}
                <span className="small text-body-secondary">(se perdonan {formatearMoneda(plan.sinAplicar)} sin aplicar)</span>
              </label>
            )}
            {plan.error !== null && (
              <div role="alert" className="alert alert-danger py-2 px-3 mb-0 fw-semibold">
                {plan.error}
              </div>
            )}
            {aviso && (
              <div role="alert" className="alert alert-warning py-2 px-3 mb-0">
                {aviso}
              </div>
            )}
            {errorDeLectura && (
              <div role="alert" className="alert alert-danger d-flex justify-content-between align-items-center gap-2 py-2 px-3 mb-0">
                <span>{errorDeLectura}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-danger"
                  disabled={ocupado !== null}
                  onClick={() =>
                    void releer().then((leido) => {
                      if (leido) enfocarElCuerpo()
                    })
                  }
                >
                  Reintentar
                </button>
              </div>
            )}
          </div>
        </div>
      </Modal>

      {aQuitar && (
        <ConfirmacionDeBaja
          titulo={`el pago de la compra ${numeroDeAplicacion(aQuitar.aplicacion)}`}
          encabezado="Quitar el pago de la compra"
          cuerpo={
            <p className="mb-0">
              Al quitarlo de la compra <strong>{numeroDeAplicacion(aQuitar.aplicacion)}</strong>,{' '}
              <strong>{formatearMoneda(aQuitar.aplicacion.importe)}</strong> quedan sin aplicar.
            </p>
          }
          etiquetaConfirmar="Quitar"
          etiquetaEnCurso="Quitando…"
          centrado
          clase="ws-gestion"
          cancelarPrimero
          ocupado={ocupado === 'quitando'}
          disparador={aQuitar.disparador}
          regreso={cuerpoRef}
          error={errorAlQuitar}
          onConfirmar={() => void quitar()}
          onCancelar={() => setAQuitar(null)}
        />
      )}
    </>
  )
}
