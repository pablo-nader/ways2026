import { Icono } from '../../componentes/BotonIcono'
import type { IconoDeAccion } from '../../componentes/BotonIcono'
import type { AccionDeCabeceraDeCompra, TipoDeAccionDeCabecera } from './reglasDeAccionesDeCompra'

type Props = {
  acciones: AccionDeCabeceraDeCompra[]
  /** Hay una escritura en vuelo: ninguna acción responde hasta que termine. */
  bloqueado: boolean
  onVerPagos: () => void
  onEditar: () => void
  onAnular: () => void
  onPagar: () => void
  onAplicar: () => void
}

const ICONO: Record<TipoDeAccionDeCabecera, IconoDeAccion> = {
  verPagos: 'verPagos',
  editar: 'editar',
  anular: 'prohibir',
  pagar: 'pagar',
  aplicar: 'pagar',
}

const CLASE: Record<TipoDeAccionDeCabecera, string> = {
  verPagos: 'btn-outline-secondary',
  editar: 'btn-outline-secondary',
  anular: 'btn-outline-danger',
  pagar: 'btn-primary',
  aplicar: 'btn-primary',
}

/**
 * Acciones de la cabecera de una compra confirmada. Una acción no disponible usa `aria-disabled` y no `disabled`: sigue en
 * el orden de tabulación y su tooltip y su nombre accesible dan el motivo, igual que en la grilla.
 */
export function AccionesDeCabeceraDeCompra({ acciones, bloqueado, onVerPagos, onEditar, onAnular, onPagar, onAplicar }: Props) {
  const alActivar: Record<TipoDeAccionDeCabecera, () => void> = { verPagos: onVerPagos, editar: onEditar, anular: onAnular, pagar: onPagar, aplicar: onAplicar }

  return (
    <>
      {acciones.map((accion) => {
        const inerte = accion.deshabilitada || bloqueado
        return (
          <button
            key={accion.tipo}
            type="button"
            className={`btn btn-sm d-inline-flex align-items-center gap-1 ${CLASE[accion.tipo]}`}
            aria-label={accion.etiqueta}
            title={accion.tooltip}
            aria-disabled={inerte ? true : undefined}
            onClick={() => {
              if (!inerte) alActivar[accion.tipo]()
            }}
          >
            <Icono icono={ICONO[accion.tipo]} />
            {TEXTO[accion.tipo]}
          </button>
        )
      })}
    </>
  )
}

const TEXTO: Record<TipoDeAccionDeCabecera, string> = { verPagos: 'Ver pagos', editar: 'Editar', anular: 'Anular', pagar: 'Pagar', aplicar: 'Aplicar a facturas' }
