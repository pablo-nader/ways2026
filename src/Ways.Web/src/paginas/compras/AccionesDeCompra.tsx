import { BotonIcono, EnlaceIcono } from '../../componentes/BotonIcono'
import type { AccionDeCompra } from './reglasDeAccionesDeCompra'

type Props = {
  acciones: AccionDeCompra[]
  /** Hay una escritura en vuelo: ninguna acción responde hasta que termine. */
  bloqueado: boolean
  onPagar: () => void
  onAplicar: () => void
  onVerPagos: () => void
  onAnular: () => void
}

/**
 * Botones de ícono de la última columna. Editar y ver son enlaces a una pestaña nueva. Una acción no disponible usa
 * `aria-disabled` y no `disabled`: sigue en el orden de tabulación y su tooltip y su nombre accesible dan el motivo.
 */
export function AccionesDeCompra({ acciones, bloqueado, onPagar, onAplicar, onVerPagos, onAnular }: Props) {
  const alActivar: Record<'pagar' | 'aplicar' | 'verPagos' | 'anular', () => void> = {
    pagar: onPagar,
    aplicar: onAplicar,
    verPagos: onVerPagos,
    anular: onAnular,
  }

  return (
    <div className="d-inline-flex gap-1">
      {acciones.map((accion) => {
        if (accion.tipo === 'editar' || accion.tipo === 'ver') {
          return (
            <EnlaceIcono
              key={accion.tipo}
              icono={accion.tipo === 'editar' ? 'editar' : 'detalle'}
              to={accion.href ?? '/compras'}
              target="_blank"
              rel="noopener"
              etiqueta={accion.etiqueta}
              title={accion.tooltip}
            />
          )
        }

        const tipo = accion.tipo
        const inerte = accion.deshabilitada || bloqueado
        return (
          <BotonIcono
            key={tipo}
            icono={tipo}
            etiqueta={accion.etiqueta}
            title={accion.tooltip}
            aria-disabled={inerte ? true : undefined}
            onClick={() => {
              if (!inerte) alActivar[tipo]()
            }}
          />
        )
      })}
    </div>
  )
}
