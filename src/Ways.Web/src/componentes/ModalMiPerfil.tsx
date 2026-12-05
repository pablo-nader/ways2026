import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ErrorApi } from '../api/cliente'
import { clienteDePerfil } from '../api/perfil'
import type { PerfilDeUsuario } from '../api/perfil'
import { useAuth } from '../auth/useAuth'
import { fechaHoraATexto } from '../formato/fechas'
import { useMontado } from '../paginas/familias/useMontado'
import { toast } from '../toasts/toasts'
import { Modal } from './Modal'

type Props = {
  focoDeReserva?: React.RefObject<HTMLElement | null>
  alCerrar: () => void
  alCambiarContrasena: () => void
}

type Lectura =
  | { fase: 'cargando' }
  | { fase: 'error'; mensaje: string }
  | { fase: 'lista'; perfil: PerfilDeUsuario }

type Errores = { usuario?: string; mail?: string; general?: string }

const MAXIMO_USUARIO = 40
const MAXIMO_MAIL = 255

function validar(usuario: string, mail: string): Errores {
  const errores: Errores = {}
  if (usuario === '') errores.usuario = 'Ingresá un usuario.'
  else if (usuario.length > MAXIMO_USUARIO) errores.usuario = `El usuario admite hasta ${MAXIMO_USUARIO} caracteres.`
  if (mail === '') errores.mail = 'Ingresá un mail.'
  else if (mail.length > MAXIMO_MAIL) errores.mail = `El mail admite hasta ${MAXIMO_MAIL} caracteres.`
  else if (!mail.includes('@')) errores.mail = 'Ingresá un mail válido.'
  return errores
}

/** Datos propios del usuario en sesión: usuario y mail editables, el resto de solo lectura. */
export function ModalMiPerfil({ focoDeReserva, alCerrar, alCambiarContrasena }: Props) {
  const idFormulario = useId()
  const { actualizarDatosDePerfil } = useAuth()
  const [lectura, setLectura] = useState<Lectura>({ fase: 'cargando' })
  const [usuario, setUsuario] = useState('')
  const [mail, setMail] = useState('')
  const [errores, setErrores] = useState<Errores>({})
  const [guardando, setGuardando] = useState(false)
  const guardandoRef = useRef(false)
  // Cada lectura toma un número nuevo; desmontar el modal también invalida la que esté en vuelo.
  const generacionRef = useRef(0)
  const montado = useMontado()

  const leer = useCallback(async () => {
    const generacion = ++generacionRef.current
    try {
      const perfil = await clienteDePerfil.obtener()
      if (generacionRef.current !== generacion) return
      setUsuario(perfil.usuario)
      setMail(perfil.mail)
      setLectura({ fase: 'lista', perfil })
    } catch (e) {
      if (generacionRef.current !== generacion) return
      setLectura({
        fase: 'error',
        mensaje: e instanceof ErrorApi ? e.message : 'No se pudo cargar tu perfil. Revisá la conexión e intentá de nuevo.',
      })
    }
  }, [])

  useEffect(() => {
    void leer()
    return () => {
      generacionRef.current++
    }
  }, [leer])

  function reintentar() {
    setLectura({ fase: 'cargando' })
    void leer()
  }

  async function guardar() {
    if (guardandoRef.current) return
    const datos = { usuario: usuario.trim(), mail: mail.trim() }
    const invalidos = validar(datos.usuario, datos.mail)
    if (invalidos.usuario || invalidos.mail) {
      setErrores(invalidos)
      return
    }
    guardandoRef.current = true
    setGuardando(true)
    setErrores({})
    try {
      const guardado = await clienteDePerfil.actualizar(datos)
      if (!montado.current) return
      actualizarDatosDePerfil?.({ usuario: guardado.usuario, mail: guardado.mail })
      toast.exito('Perfil actualizado')
      alCerrar()
    } catch (e) {
      if (!montado.current) return
      if (e instanceof ErrorApi && e.codigo === 'usuario_duplicado') {
        setErrores({ usuario: e.message || 'Ese usuario ya existe.' })
      } else if (e instanceof ErrorApi && e.codigo === 'mail_duplicado') {
        setErrores({ mail: e.message || 'Ese mail ya está en uso.' })
      } else {
        setErrores({
          general: e instanceof ErrorApi ? e.message : 'No se pudo guardar el perfil. Revisá la conexión e intentá de nuevo.',
        })
      }
    } finally {
      guardandoRef.current = false
      if (montado.current) setGuardando(false)
    }
  }

  const lista = lectura.fase === 'lista'

  return (
    <Modal
      titulo="Mi perfil"
      tamano="sm"
      ocupado={guardando}
      focoDeReserva={focoDeReserva}
      onCerrar={alCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={alCerrar}>
            Cancelar
          </button>
          <button type="submit" form={idFormulario} className="btn btn-primary" disabled={guardando || !lista}>
            Guardar
          </button>
        </>
      }
    >
      {lectura.fase === 'cargando' && <p role="status" className="mb-0">Cargando tu perfil…</p>}
      {lectura.fase === 'error' && (
        <div className="alert alert-danger mb-0" role="alert">
          <p className="mb-2">{lectura.mensaje}</p>
          <button type="button" className="btn btn-outline-secondary btn-sm" onClick={reintentar}>
            Reintentar
          </button>
        </div>
      )}
      {lectura.fase === 'lista' && (
        <form
          id={idFormulario}
          noValidate
          onSubmit={(evento) => {
            evento.preventDefault()
            void guardar()
          }}
        >
          <div className="mb-3">
            <label htmlFor={`${idFormulario}-usuario`} className="form-label">
              Usuario
            </label>
            <input
              id={`${idFormulario}-usuario`}
              className={errores.usuario ? 'form-control is-invalid' : 'form-control'}
              autoFocus
              autoComplete="username"
              aria-invalid={errores.usuario ? true : undefined}
              aria-describedby={errores.usuario ? `${idFormulario}-usuario-error` : undefined}
              value={usuario}
              disabled={guardando}
              onChange={(e) => {
                setUsuario(e.target.value)
                setErrores((previo) => ({ ...previo, usuario: undefined }))
              }}
            />
            {errores.usuario && (
              <div id={`${idFormulario}-usuario-error`} className="invalid-feedback d-block" role="alert">
                {errores.usuario}
              </div>
            )}
          </div>
          <div className="mb-3">
            <label htmlFor={`${idFormulario}-mail`} className="form-label">
              Mail
            </label>
            <input
              id={`${idFormulario}-mail`}
              className={errores.mail ? 'form-control is-invalid' : 'form-control'}
              type="email"
              autoComplete="email"
              aria-invalid={errores.mail ? true : undefined}
              aria-describedby={errores.mail ? `${idFormulario}-mail-error` : undefined}
              value={mail}
              disabled={guardando}
              onChange={(e) => {
                setMail(e.target.value)
                setErrores((previo) => ({ ...previo, mail: undefined }))
              }}
            />
            {errores.mail && (
              <div id={`${idFormulario}-mail-error`} className="invalid-feedback d-block" role="alert">
                {errores.mail}
              </div>
            )}
          </div>
          <dl className="ws-usuario-datos">
            <div>
              <dt>Rol</dt>
              <dd>{lectura.perfil.rol}</dd>
            </div>
            <div>
              <dt>Última conexión</dt>
              <dd>{lectura.perfil.ultimaConexion ? fechaHoraATexto(lectura.perfil.ultimaConexion) : 'Sin registro'}</dd>
            </div>
            <div>
              <dt>Contraseña cambiada</dt>
              <dd>{fechaHoraATexto(lectura.perfil.passwordActualizadaEl)}</dd>
            </div>
          </dl>
          <button
            type="button"
            className="btn btn-link p-0"
            disabled={guardando}
            onClick={alCambiarContrasena}
          >
            Cambiar contraseña
          </button>
          {errores.general && (
            <div className="alert alert-danger mt-3 mb-0" role="alert">
              {errores.general}
            </div>
          )}
        </form>
      )}
    </Modal>
  )
}
