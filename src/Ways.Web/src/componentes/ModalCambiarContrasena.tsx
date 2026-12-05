import { useId, useRef, useState } from 'react'
import { ErrorApi } from '../api/cliente'
import { clienteDePerfil } from '../api/perfil'
import { useMontado } from '../paginas/familias/useMontado'
import { toast } from '../toasts/toasts'
import { Modal } from './Modal'

type Props = {
  focoDeReserva?: React.RefObject<HTMLElement | null>
  alCerrar: () => void
}

const LARGO_MINIMO = 8

/** Primer motivo por el que el formulario no se puede enviar, o `null` si está en condiciones. */
function motivoDeRechazo(actual: string, nueva: string, repetir: string): string | null {
  if (actual === '') return 'Ingresá tu contraseña actual.'
  if (nueva.length < LARGO_MINIMO) return 'La nueva tiene que tener al menos 8 caracteres.'
  if (nueva !== repetir) return 'Las contraseñas nuevas no coinciden.'
  return null
}

/** Cambio de la contraseña propia. Las contraseñas viven solo en el estado del modal: se descartan al desmontarlo. */
export function ModalCambiarContrasena({ focoDeReserva, alCerrar }: Props) {
  const idFormulario = useId()
  const [actual, setActual] = useState('')
  const [nueva, setNueva] = useState('')
  const [repetir, setRepetir] = useState('')
  const [mostrar, setMostrar] = useState(false)
  const [error, setError] = useState('')
  const [guardando, setGuardando] = useState(false)
  const guardandoRef = useRef(false)
  const montado = useMontado()

  const tipo = mostrar ? 'text' : 'password'
  const reglaIncumplida = nueva !== '' && nueva.length < LARGO_MINIMO
  const noCoincide = repetir !== '' && repetir !== nueva

  async function guardar() {
    if (guardandoRef.current) return
    const motivo = motivoDeRechazo(actual, nueva, repetir)
    if (motivo !== null) {
      setError(motivo)
      return
    }
    guardandoRef.current = true
    setGuardando(true)
    setError('')
    try {
      await clienteDePerfil.cambiarPassword({ passwordActual: actual, passwordNueva: nueva })
      if (!montado.current) return
      toast.exito('Contraseña cambiada')
      alCerrar()
    } catch (e) {
      if (!montado.current) return
      if (e instanceof ErrorApi && e.codigo === 'credenciales_invalidas') {
        setError('La contraseña actual es incorrecta.')
      } else {
        setError(e instanceof ErrorApi ? e.message : 'No se pudo cambiar la contraseña. Revisá la conexión e intentá de nuevo.')
      }
    } finally {
      guardandoRef.current = false
      if (montado.current) setGuardando(false)
    }
  }

  return (
    <Modal
      titulo="Cambiar contraseña"
      tamano="sm"
      ocupado={guardando}
      focoDeReserva={focoDeReserva}
      onCerrar={alCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={alCerrar}>
            Cancelar
          </button>
          <button type="submit" form={idFormulario} className="btn btn-primary" disabled={guardando}>
            Cambiar contraseña
          </button>
        </>
      }
    >
      <form
        id={idFormulario}
        noValidate
        onSubmit={(evento) => {
          evento.preventDefault()
          void guardar()
        }}
      >
        <div className="mb-3">
          <label htmlFor={`${idFormulario}-actual`} className="form-label">
            Contraseña actual
          </label>
          <input
            id={`${idFormulario}-actual`}
            className="form-control"
            type={tipo}
            autoComplete="current-password"
            autoFocus
            value={actual}
            disabled={guardando}
            onChange={(e) => {
              setActual(e.target.value)
              setError('')
            }}
          />
        </div>
        <div className="mb-3">
          <label htmlFor={`${idFormulario}-nueva`} className="form-label">
            Contraseña nueva
          </label>
          <input
            id={`${idFormulario}-nueva`}
            className="form-control"
            type={tipo}
            autoComplete="new-password"
            aria-describedby={`${idFormulario}-regla`}
            value={nueva}
            disabled={guardando}
            onChange={(e) => {
              setNueva(e.target.value)
              setError('')
            }}
          />
          <div
            id={`${idFormulario}-regla`}
            className={reglaIncumplida ? 'form-text ws-usuario-regla-incumplida' : 'form-text'}
          >
            Al menos 8 caracteres.
          </div>
        </div>
        <div className="mb-3">
          <label htmlFor={`${idFormulario}-repetir`} className="form-label">
            Repetir contraseña nueva
          </label>
          <input
            id={`${idFormulario}-repetir`}
            className="form-control"
            type={tipo}
            autoComplete="new-password"
            value={repetir}
            disabled={guardando}
            onChange={(e) => {
              setRepetir(e.target.value)
              setError('')
            }}
          />
          {noCoincide && (
            <div role="alert" className="form-text ws-usuario-regla-incumplida">
              No coincide con la nueva.
            </div>
          )}
        </div>
        <div className="form-check">
          <input
            id={`${idFormulario}-mostrar`}
            className="form-check-input"
            type="checkbox"
            checked={mostrar}
            onChange={(e) => setMostrar(e.target.checked)}
          />
          <label htmlFor={`${idFormulario}-mostrar`} className="form-check-label">
            Mostrar contraseñas
          </label>
        </div>
        {error !== '' && (
          <div className="alert alert-danger mt-3 mb-0" role="alert">
            {error}
          </div>
        )}
      </form>
    </Modal>
  )
}
