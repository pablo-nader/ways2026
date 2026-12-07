import { useEffect, useState } from 'react'
import { Icono } from '../componentes/BotonIcono'
import { resumirVentaEnEspera, type VentaEnEspera } from './ventasEnEspera'

const REFRESCO_DEL_HACE_MS = 30_000

type Props = {
  ventas: readonly VentaEnEspera[]
  /** La pantalla de venta no admite acciones ahora (cobro en curso, modal abierto, turno sin confirmar). */
  inerte: boolean
  alRetomar: (id: string) => void
  alDescartar: (id: string) => void
}

function IconoDePausa() {
  return (
    <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M9 5v14M15 5v14" />
    </svg>
  )
}

/** Ventas apartadas, una ficha por venta sobre la fila de código; clic retoma, la cruz descarta (con una confirmación en la propia ficha). */
export function ChipsDeVentasEnEspera({ ventas, inerte, alRetomar, alDescartar }: Props) {
  const [ahora, setAhora] = useState(() => new Date())
  const [porDescartar, setPorDescartar] = useState<string | null>(null)

  useEffect(() => {
    if (ventas.length === 0) return
    setAhora(new Date())
    const id = setInterval(() => setAhora(new Date()), REFRESCO_DEL_HACE_MS)
    return () => clearInterval(id)
  }, [ventas.length])

  if (ventas.length === 0) return null

  return (
    <div role="group" aria-label="Ventas en espera" className="d-flex flex-wrap gap-2 mb-2">
      {ventas.map((venta) => {
        const resumen = resumirVentaEnEspera(venta, ahora)
        const confirmando = porDescartar === venta.id
        return (
          <span
            key={venta.id}
            className="d-inline-flex align-items-center rounded-2 small fw-semibold"
            style={{ background: 'var(--ws-info-soft)', color: 'var(--ws-info)' }}
          >
            <button
              type="button"
              className="btn btn-sm border-0 d-inline-flex align-items-center gap-2 fw-semibold"
              style={{ color: 'inherit' }}
              title="Retomar"
              aria-label={`Retomar venta en espera de ${resumen.cliente}${resumen.total === '' ? '' : `, ${resumen.total}`}`}
              disabled={inerte}
              onClick={() => alRetomar(venta.id)}
            >
              <IconoDePausa />
              <span>{[resumen.cliente, resumen.articulos, resumen.total].filter((p) => p !== '').join(' · ')}</span>
              <span className="fw-normal opacity-75">{resumen.hace}</span>
            </button>
            {confirmando ? (
              <span className="d-inline-flex align-items-center gap-1 pe-2">
                <span>¿Descartar?</span>
                <button
                  type="button"
                  className="btn btn-sm btn-danger py-0"
                  disabled={inerte}
                  onClick={() => {
                    setPorDescartar(null)
                    alDescartar(venta.id)
                  }}
                >
                  Sí
                </button>
                <button type="button" className="btn btn-sm btn-outline-secondary py-0" onClick={() => setPorDescartar(null)}>
                  No
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="btn btn-sm border-0 px-2"
                style={{ color: 'inherit' }}
                title="Descartar"
                aria-label={`Descartar venta en espera de ${resumen.cliente}`}
                disabled={inerte}
                onClick={() => setPorDescartar(venta.id)}
              >
                <Icono icono="cerrar" />
              </button>
            )}
          </span>
        )
      })}
    </div>
  )
}
