import { useEffect, useId, useRef } from 'react'
import { Modal } from '../componentes/Modal'

type Props = {
  titulo: string
  mensaje: string
  /** `false` cuando el llamador es dueño del foco al cerrar (el POS lo devuelve al input de código). */
  restaurarFoco?: boolean
  onCerrar: () => void
}

function esTeclaImprimible(evento: KeyboardEvent): boolean {
  return evento.key.length === 1 && !evento.ctrlKey && !evento.altKey && !evento.metaKey
}

/** Aviso que exige una respuesta del cajero: un código que no cargó nada. Un lector de códigos teclea los caracteres y un
 * Enter final; si el aviso se abre justo antes de que termine una lectura, ese Enter no debe descartarlo. Mientras está
 * montado se tragan las teclas imprimibles y el Enter que las cierra, y también un Enter sostenido. Escape, Tab y un
 * Enter suelto siguen su camino normal. */
export function ModalAvisoDeCodigo({ titulo, mensaje, restaurarFoco = false, onCerrar }: Props) {
  const idDescripcion = useId()
  const botonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    botonRef.current?.focus()
  }, [])

  useEffect(() => {
    let lecturaPendiente = false

    function alTeclear(evento: KeyboardEvent) {
      if (esTeclaImprimible(evento)) {
        evento.preventDefault()
        evento.stopPropagation()
        lecturaPendiente = true
        return
      }

      if (evento.key !== 'Enter') return

      if (lecturaPendiente || evento.repeat) {
        evento.preventDefault()
        evento.stopPropagation()
        lecturaPendiente = false
      }
    }

    // El espacio activa un botón al soltarlo: sin esto una lectura con espacios podría aceptar el aviso.
    function alSoltar(evento: KeyboardEvent) {
      if (evento.key !== ' ') return
      evento.preventDefault()
      evento.stopPropagation()
    }

    document.addEventListener('keydown', alTeclear, true)
    document.addEventListener('keyup', alSoltar, true)
    return () => {
      document.removeEventListener('keydown', alTeclear, true)
      document.removeEventListener('keyup', alSoltar, true)
    }
  }, [])

  return (
    <Modal
      titulo={titulo}
      tamano="sm"
      rol="alertdialog"
      idDescripcion={idDescripcion}
      restaurarFoco={restaurarFoco}
      onCerrar={onCerrar}
      pie={
        <button type="button" className="btn btn-primary" ref={botonRef} onClick={onCerrar}>
          Aceptar
        </button>
      }
    >
      <p id={idDescripcion} className="mb-2">
        {mensaje}
      </p>
      <p className="text-body-secondary small mb-0">Lo que se escanee con este aviso abierto no se agrega.</p>
    </Modal>
  )
}
