import { useId, useRef, useState } from 'react'
import { ErrorApi } from '../../api/cliente'
import { rangoDeLosUltimosDias, saldoResultanteDeAjuste } from '../../api/cuentaCorriente'
import {
  aSolicitudDeAjusteDeProveedor,
  clienteDeCuentaCorrienteDeProveedor,
  errorDeAjusteDeProveedor,
  textoDeSaldoConSentido,
} from '../../api/cuentaCorrienteDeProveedor'
import type { MovimientoDeCuentaDeProveedor, PuntoVentaListado } from '../../api/tipos'
import { CampoFecha } from '../../componentes/CampoFecha'
import { CampoImporte } from '../../componentes/CampoImporte'
import { Modal } from '../../componentes/Modal'
import { useIdDePuntoVentaDeSesion } from '../../puntoVenta/useIdDePuntoVentaDeSesion'
import { claseDeSaldo } from './grillaDeProveedores'

function fechaDeHoy(): string {
  return rangoDeLosUltimosDias(0).hasta
}

type Props = {
  idProveedor: number
  razonSocial: string
  puntosVenta: PuntoVentaListado[]
  saldoActual: number
  onCerrar: () => void
  onAntesDeEscribir: () => void
  onRechazado: () => void
  onRegistrado: (movimiento: MovimientoDeCuentaDeProveedor) => void
}

/**
 * Ajuste manual de la cuenta corriente de un proveedor. El importe lleva signo: positivo aumenta la deuda, negativo la
 * reduce. Sin turno: el punto de venta es solo la procedencia del asiento.
 */
export function ModalDeAjusteDeProveedor({
  idProveedor,
  razonSocial,
  puntosVenta,
  saldoActual,
  onCerrar,
  onAntesDeEscribir,
  onRechazado,
  onRegistrado,
}: Props) {
  const idDeSesion = useIdDePuntoVentaDeSesion()
  const idDescripcion = useId()
  const hoy = fechaDeHoy()
  const [idPuntoVenta, setIdPuntoVenta] = useState<number>(
    () => (puntosVenta.find((p) => p.id === idDeSesion) ?? puntosVenta[0]).id,
  )
  const [importe, setImporte] = useState<number | null>(null)
  const [fecha, setFecha] = useState(fechaDeHoy)
  const [detalle, setDetalle] = useState('')

  const [registrando, setRegistrando] = useState(false)
  const registrandoRef = useRef(false)
  const [error, setError] = useState('')

  const queda = saldoResultanteDeAjuste(saldoActual, importe ?? 0)

  async function registrar() {
    if (registrandoRef.current) return

    const rechazo = errorDeAjusteDeProveedor(importe, detalle, fecha)
    if (rechazo !== null || importe === null) {
      setError(rechazo ?? '')
      return
    }

    registrandoRef.current = true
    setRegistrando(true)
    setError('')
    onAntesDeEscribir()

    let movimiento: MovimientoDeCuentaDeProveedor
    try {
      // La fecha de hoy no se manda: el servidor usa el momento actual en la zona del punto de venta. "Hoy" se calcula al
      // enviar, así una fecha que quedó en pantalla pasada la medianoche viaja.
      const solicitud = aSolicitudDeAjusteDeProveedor(
        idPuntoVenta,
        importe,
        detalle,
        fecha === fechaDeHoy() ? undefined : fecha,
      )
      movimiento = await clienteDeCuentaCorrienteDeProveedor.registrarAjuste(idProveedor, solicitud)
    } catch (e) {
      setError(e instanceof ErrorApi ? e.message : 'No se pudo registrar el ajuste.')
      onRechazado()
      return
    } finally {
      registrandoRef.current = false
      setRegistrando(false)
    }

    onRegistrado(movimiento)
  }

  return (
    <Modal
      titulo="Ajuste manual"
      subtitulo={<span id={idDescripcion}>{razonSocial}</span>}
      idDescripcion={idDescripcion}
      clase="ws-gestion"
      centrado
      ocupado={registrando}
      onCerrar={onCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={registrando} onClick={onCerrar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={registrando} onClick={registrar}>
            {registrando ? 'Registrando…' : 'Registrar ajuste'}
          </button>
        </>
      }
    >
      <div className="ws-ajuste">
        <div className="ws-ajuste-campos">
          <div>
            <label className="form-label" htmlFor="ccp-ajuste-importe">
              Importe
            </label>
            <CampoImporte
              id="ccp-ajuste-importe"
              className="form-control"
              placeholder="0,00"
              valor={importe}
              disabled={registrando}
              admiteNegativos
              onChange={setImporte}
            />
          </div>
          <div>
            <label className="form-label" htmlFor="ccp-ajuste-fecha">
              Fecha
            </label>
            <CampoFecha
              id="ccp-ajuste-fecha"
              className="form-control"
              value={fecha}
              max={hoy}
              disabled={registrando}
              onChange={setFecha}
            />
          </div>
          <div>
            <label className="form-label" htmlFor="ccp-ajuste-punto-venta">
              Punto de venta
            </label>
            <select
              id="ccp-ajuste-punto-venta"
              className="form-select"
              value={idPuntoVenta}
              disabled={registrando}
              onChange={(e) => setIdPuntoVenta(Number(e.target.value))}
            >
              {puntosVenta.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="form-label" htmlFor="ccp-ajuste-detalle">
            Motivo
          </label>
          <input
            id="ccp-ajuste-detalle"
            type="text"
            className="form-control"
            placeholder="Ej.: diferencia de lista acordada con el vendedor"
            value={detalle}
            disabled={registrando}
            onChange={(e) => setDetalle(e.target.value)}
          />
        </div>

        <div className="ws-ajuste-resumen">
          <div>
            <div className="small text-muted">Saldo actual</div>
            <div className="fw-semibold">{textoDeSaldoConSentido(saldoActual)}</div>
          </div>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
            className="text-muted"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
          <div className="text-end">
            <div className="small text-muted">Queda</div>
            <div className={`ws-ajuste-queda ${claseDeSaldo(queda)}`}>{textoDeSaldoConSentido(queda)}</div>
          </div>
        </div>

        {error && (
          <div role="alert" className="alert alert-danger mb-0">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}
