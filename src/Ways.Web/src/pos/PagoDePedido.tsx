import { useEffect, useRef, useState } from 'react'
import { clienteDeCatalogo } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import {
  agregarLineaDePago,
  aLineasDeSolicitud,
  cambiarLineaDePago,
  errorDeLineasDePago,
  lineaDePagoVacia,
  quitarLineaDePago,
  totalDeLineasDePago,
  type LineaDePagoEditable,
} from '../api/lineasDePago'
import { clavesPendientes, clienteDePedidosDelDia, type OrdenDelDia, type PedidoDelDia } from '../api/pedidosDelDia'
import type { MedioPagoAlta, MedioPagoListado } from '../api/tipos'
import { CampoImporte } from '../componentes/CampoImporte'
import { Modal } from '../componentes/Modal'
import { formatearImporte, redondearImporte } from '../formato/importes'
import { textoDeOrdenDelPedido } from '../paginas/calendario/vistaDelCalendario'
import { esRechazoCierto } from '../paginas/cuentaDePersonalErrores'
import { nuevaClaveDeIdempotencia } from '../paginas/ordenesDeCompra/loteRecurrente'
import { AVISO_CLAVE_REUTILIZADA_DEL_POS, AVISO_PAGO_DEL_POS_SIN_CONFIRMAR } from '../paginas/pagos/avisosDelAlta'
import { AvisoDePagoIncierto } from '../paginas/pagos/AvisoDePagoIncierto'
import { mediosValidosParaPago } from '../paginas/utilidadesPagosDelTurno'

const clienteMediosPago = clienteDeCatalogo<MedioPagoListado, MedioPagoAlta>('medios-pago')

function dinero(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

function diferenciaConSigno(diferencia: number): string {
  return `${diferencia < 0 ? '−' : '+'} ${dinero(Math.abs(diferencia))}`
}

type Props = {
  pedido: PedidoDelDia
  orden: OrdenDelDia
  alVolver: () => void
  alCerrar: () => void
  /** Recibe la orden que devolvió el servidor, ya con `pagado`. */
  alPagar: (orden: OrdenDelDia) => void
  /** El servidor rechazó porque la orden cambió por otro lado (ya pagada o anulada): el mensaje y la orden vigente los muestra el detalle. */
  alConflicto: (mensaje: string) => void
}

const CODIGOS_DE_CONFLICTO_DE_ORDEN = ['orden_ya_pagada', 'orden_anulada']

/** El pago de la orden desde el cajón del turno: líneas por medio con la primera en Efectivo por el total de la orden. El importe
 * es libre: puede diferir del total. */
export function PagoDePedido({ pedido, orden, alVolver, alCerrar, alPagar, alConflicto }: Props) {
  const [medios, setMedios] = useState<MedioPagoListado[] | null>(null)
  const [errorMedios, setErrorMedios] = useState(false)
  const [lineas, setLineas] = useState<LineaDePagoEditable[]>(() => [lineaDePagoVacia(1, orden.total)])
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [aviso, setAviso] = useState('')
  const enVueloRef = useRef(false)
  const montadoRef = useRef(true)

  useEffect(() => {
    montadoRef.current = true
    return () => {
      montadoRef.current = false
    }
  }, [])

  useEffect(() => {
    let vigente = true
    clienteMediosPago.listar(false).then(
      (lista) => {
        if (!vigente) return
        const validos = mediosValidosParaPago(lista)
        setMedios(validos)
        const efectivo = validos.find((m) => m.comportamiento === 'Efectivo')
        if (efectivo) {
          setLineas((prev) => prev.map((l) => (l.clave === 1 && l.idMedioPago === '' ? { ...l, idMedioPago: efectivo.id } : l)))
        }
      },
      () => {
        if (!vigente) return
        setMedios([])
        setErrorMedios(true)
      },
    )
    return () => {
      vigente = false
    }
  }, [])

  const total = totalDeLineasDePago(lineas)
  const diferencia = orden.total === null ? 0 : redondearImporte(total - orden.total)
  const puedeConfirmar = medios !== null && !errorMedios && errorDeLineasDePago(lineas) === null && total > 0

  const confirmar = async () => {
    if (enVueloRef.current || !puedeConfirmar) return
    enVueloRef.current = true
    setOcupado(true)
    setError(null)
    setAviso('')

    const solicitud = aLineasDeSolicitud(lineas)
    const huella = JSON.stringify(solicitud)
    const previa = clavesPendientes.get(orden.id)
    const clave = previa?.huella === huella ? previa.clave : nuevaClaveDeIdempotencia()
    clavesPendientes.set(orden.id, { clave, huella })

    try {
      const actualizada = await clienteDePedidosDelDia.pagar(orden.id, clave, solicitud)
      clavesPendientes.delete(orden.id)
      alPagar(actualizada)
    } catch (e) {
      if (e instanceof ErrorApi && e.estado === 409 && e.codigo === 'clave_de_idempotencia_reutilizada') {
        clavesPendientes.delete(orden.id)
        if (montadoRef.current) setAviso(AVISO_CLAVE_REUTILIZADA_DEL_POS)
      } else if (e instanceof ErrorApi && e.estado === 409 && CODIGOS_DE_CONFLICTO_DE_ORDEN.includes(e.codigo)) {
        clavesPendientes.delete(orden.id)
        alConflicto(e.message)
      } else if (montadoRef.current) {
        setError(esRechazoCierto(e) ? e.message : AVISO_PAGO_DEL_POS_SIN_CONFIRMAR)
      }
    } finally {
      enVueloRef.current = false
      if (montadoRef.current) setOcupado(false)
    }
  }

  return (
    <Modal
      titulo={pedido.proveedor}
      subtitulo={textoDeOrdenDelPedido(pedido, orden)}
      tamano="lg"
      clase="ws-pedidos-modal"
      desplazable
      ocupado={ocupado}
      etiquetaCerrar="Cerrar ventana"
      onCerrar={alCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary btn-lg" disabled={ocupado} onClick={alVolver}>
            Volver
          </button>
          <button type="button" className="btn btn-primary btn-lg" disabled={ocupado || !puedeConfirmar} onClick={confirmar}>
            {ocupado ? 'Pagando…' : 'Confirmar pago'}
          </button>
        </>
      }
    >
      {errorMedios && (
        <div className="alert alert-danger" role="alert">
          No se pudieron cargar los medios de pago.
        </div>
      )}
      {error !== null && (
        <div className="alert alert-danger" role="alert">
          {error}
        </div>
      )}
      {aviso !== '' && <AvisoDePagoIncierto mensaje={aviso} onRevisado={() => setAviso('')} clase="mb-3" />}

      <fieldset className="ws-pago-pedido" disabled={ocupado}>
        <div className="ws-pago-pedido__pedido">
          <span>Pedido</span>
          <span className="ws-pago-pedido__monto" data-testid="pedido-total">
            {dinero(orden.total)}
          </span>
        </div>

        <div className="ws-pago-pedido__lineas">
          <div className="ws-pago-pedido__encabezado" aria-hidden="true">
            <span>Medio</span>
            <span>Importe</span>
            <span />
          </div>
          {lineas.map((linea, indice) => {
            const numero = indice + 1
            return (
              <div key={linea.clave} className="ws-pago-pedido__linea" role="group" aria-label={`Línea ${numero}`}>
                <select
                  aria-label={`Medio de la línea ${numero}`}
                  className="form-select"
                  value={linea.idMedioPago}
                  onChange={(e) =>
                    setLineas((prev) =>
                      cambiarLineaDePago(prev, linea.clave, { idMedioPago: e.target.value === '' ? '' : Number(e.target.value) }),
                    )
                  }
                >
                  <option value="">Elegir…</option>
                  {(medios ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nombre}
                    </option>
                  ))}
                </select>
                <CampoImporte
                  aria-label={`Importe de la línea ${numero}`}
                  className="form-control"
                  valor={linea.importe}
                  onChange={(importe) => setLineas((prev) => cambiarLineaDePago(prev, linea.clave, { importe }))}
                />
                {lineas.length > 1 ? (
                  <button
                    type="button"
                    className="btn btn-outline-danger ws-pago-pedido__quitar"
                    aria-label={`Quitar línea ${numero}`}
                    onClick={() => setLineas((prev) => quitarLineaDePago(prev, linea.clave))}
                  >
                    ×
                  </button>
                ) : (
                  <span aria-hidden="true" />
                )}
              </div>
            )
          })}
        </div>

        <button type="button" className="btn ws-pago-pedido__agregar" onClick={() => setLineas((prev) => agregarLineaDePago(prev))}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Agregar medio
        </button>

        <div className="ws-pago-pedido__resumen" aria-live="polite">
          <div className="ws-pago-pedido__fila">
            <span>A pagar</span>
            <strong className="ws-pago-pedido__a-pagar" data-testid="a-pagar">
              {dinero(total)}
            </strong>
          </div>
          {diferencia !== 0 && (
            <div className="ws-pago-pedido__fila">
              <span>Diferencia</span>
              <span
                className={`ws-pago-pedido__diferencia${diferencia < 0 ? ' ws-pago-pedido__diferencia--menos' : ''}`}
                data-testid="diferencia"
              >
                {diferenciaConSigno(diferencia)}
              </span>
            </div>
          )}
        </div>
      </fieldset>
    </Modal>
  )
}
