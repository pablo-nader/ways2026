import { BotonIcono, EnlaceIcono, type IconoDeAccion } from '../../componentes/BotonIcono'
import type { AccionDeOrden } from './reglasDeAccionesDeOrden'

type AccionConBoton = Exclude<AccionDeOrden['tipo'], 'editar' | 'ver'>

type Props = {
  acciones: AccionDeOrden[]
  /** Hay una escritura o una lectura de navegación en vuelo: ninguna acción responde hasta que termine. */
  bloqueado: boolean
  onRecepcion: () => void
  onVincular: () => void
  onRepetir: () => void
  onVerCompras: () => void
  onAnular: () => void
}

const ICONO: Record<AccionConBoton, IconoDeAccion> = {
  recepcion: 'recepcion',
  vincular: 'aplicar',
  repetir: 'repetir',
  verCompras: 'compras',
  anular: 'anular',
}

/**
 * Botones de ícono de la última columna. Editar y ver son enlaces a una pestaña nueva. Una acción no disponible usa
 * `aria-disabled` y no `disabled`: sigue en el orden de tabulación y su tooltip y su nombre accesible dan el motivo.
 */
export function AccionesDeOrdenDeCompra({ acciones, bloqueado, onRecepcion, onVincular, onRepetir, onVerCompras, onAnular }: Props) {
  const alActivar: Record<AccionConBoton, () => void> = {
    recepcion: onRecepcion,
    vincular: onVincular,
    repetir: onRepetir,
    verCompras: onVerCompras,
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
              to={accion.href ?? '/ordenes-compra'}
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
            icono={ICONO[tipo]}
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
