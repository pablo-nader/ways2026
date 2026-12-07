import { Modal } from '../../componentes/Modal'
import type { AlcanceDeEdicionDeOrden } from '../../api/tipos'

type Props = {
  numero: string
  onElegir: (alcance: AlcanceDeEdicionDeOrden) => void
  onCancelar: () => void
}

/** Pregunta, al guardar una orden de un lote recurrente, a qué órdenes del lote alcanza el cambio. `alertdialog` con el foco inicial en "Cancelar". */
export function DialogoDeAlcanceDeEdicion({ numero, onElegir, onCancelar }: Props) {
  return (
    <Modal
      titulo="¿Aplicar los cambios a…?"
      rol="alertdialog"
      tamano="sm"
      onCerrar={onCancelar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" autoFocus onClick={onCancelar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-outline-primary" onClick={() => onElegir('SoloEsta')}>
            Solo esta orden
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onElegir('TodasLasPendientesDelLote')}>
            Todas las pendientes del lote
          </button>
        </>
      }
    >
      <p className="mb-0">Orden {numero}</p>
    </Modal>
  )
}
