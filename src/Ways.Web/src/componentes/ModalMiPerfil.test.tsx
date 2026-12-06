import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ModalMiPerfil } from './ModalMiPerfil'
import { ErrorApi } from '../api/cliente'
import type { PerfilDeUsuario } from '../api/perfil'
import { Toaster } from '../toasts/Toaster'

const obtenerMock = vi.fn()
const actualizarMock = vi.fn()
const actualizarDatosDePerfilMock = vi.fn()

vi.mock('../api/perfil', () => ({
  clienteDePerfil: {
    obtener: () => obtenerMock(),
    actualizar: (datos: unknown) => actualizarMock(datos),
    cambiarPassword: vi.fn(),
  },
}))

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ actualizarDatosDePerfil: actualizarDatosDePerfilMock }),
}))

const perfil: PerfilDeUsuario = {
  usuario: 'pablo',
  mail: 'pablo@ways.test',
  rol: 'Admin',
  ultimaConexion: '2026-12-05T11:12:00Z',
  passwordActualizadaEl: '2026-09-14T12:00:00Z',
}

function renderizar() {
  const alCerrar = vi.fn()
  const alCambiarContrasena = vi.fn()
  render(
    <>
      <Toaster />
      <ModalMiPerfil alCerrar={alCerrar} alCambiarContrasena={alCambiarContrasena} />
    </>,
  )
  return { alCerrar, alCambiarContrasena }
}

async function esperarFormulario() {
  // El campo con valor es la señal de que el perfil ya llegó, no solo de que el formulario se montó.
  const campo = await screen.findByLabelText('Usuario')
  await waitFor(() => expect(campo).toHaveValue('pablo'))
  return { usuarioCampo: campo, mailCampo: screen.getByLabelText('Mail') }
}

beforeEach(() => {
  obtenerMock.mockReset()
  actualizarMock.mockReset()
  actualizarDatosDePerfilMock.mockReset()
  obtenerMock.mockResolvedValue(perfil)
})

describe('ModalMiPerfil', () => {
  it('muestra "cargando" y luego usuario y mail editables con rol y fechas de solo lectura', async () => {
    let resolver: (p: PerfilDeUsuario) => void = () => undefined
    obtenerMock.mockReturnValue(new Promise<PerfilDeUsuario>((r) => (resolver = r)))
    renderizar()

    expect(screen.getByText('Cargando tu perfil…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()

    await act(async () => resolver(perfil))
    const { usuarioCampo, mailCampo } = await esperarFormulario()

    expect(mailCampo).toHaveValue('pablo@ways.test')
    expect(usuarioCampo).toBeEnabled()
    expect(screen.getByText('Admin').tagName).toBe('DD')
    expect(screen.getByText('Última conexión').nextElementSibling).toHaveTextContent(/2026/)
    expect(screen.getByText('Contraseña cambiada').nextElementSibling).toHaveTextContent(/2026/)
    expect(screen.queryByLabelText('Rol')).not.toBeInTheDocument()
  })

  it('sin última conexión lo dice en vez de mostrar una fecha vacía', async () => {
    obtenerMock.mockResolvedValue({ ...perfil, ultimaConexion: null })
    renderizar()
    await esperarFormulario()

    expect(screen.getByText('Última conexión').nextElementSibling).toHaveTextContent('Sin registro')
  })

  it('un error de lectura muestra el mensaje y Reintentar vuelve a pedir el perfil', async () => {
    const usuario = userEvent.setup()
    obtenerMock.mockRejectedValueOnce(new ErrorApi(500, 'error_interno', 'Falló la lectura.'))
    renderizar()

    expect(await screen.findByText('Falló la lectura.')).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Reintentar' }))

    await esperarFormulario()
    expect(obtenerMock).toHaveBeenCalledTimes(2)
  })

  it('valida usuario y mail antes de llamar al servidor', async () => {
    const usuario = userEvent.setup()
    renderizar()
    const { usuarioCampo, mailCampo } = await esperarFormulario()

    await usuario.clear(usuarioCampo)
    await usuario.clear(mailCampo)
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(screen.getByText('Ingresá un usuario.')).toBeInTheDocument()
    expect(screen.getByText('Ingresá un mail.')).toBeInTheDocument()

    await usuario.type(usuarioCampo, 'x'.repeat(41))
    await usuario.type(mailCampo, 'sin-arroba')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(screen.getByText('El usuario admite hasta 40 caracteres.')).toBeInTheDocument()
    expect(screen.getByText('Ingresá un mail válido.')).toBeInTheDocument()
    expect(actualizarMock).not.toHaveBeenCalled()
  })

  it('guardar envía los valores sin espacios sobrantes, actualiza la sesión, avisa y cierra', async () => {
    const usuario = userEvent.setup()
    actualizarMock.mockResolvedValue({ ...perfil, usuario: 'pablo2', mail: 'nuevo@ways.test' })
    const { alCerrar } = renderizar()
    const { usuarioCampo, mailCampo } = await esperarFormulario()

    await usuario.clear(usuarioCampo)
    await usuario.type(usuarioCampo, '  pablo2  ')
    await usuario.clear(mailCampo)
    await usuario.type(mailCampo, ' nuevo@ways.test ')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(actualizarMock).toHaveBeenCalledExactlyOnceWith({ usuario: 'pablo2', mail: 'nuevo@ways.test' })
    expect(actualizarDatosDePerfilMock).toHaveBeenCalledExactlyOnceWith({ usuario: 'pablo2', mail: 'nuevo@ways.test' })
    expect(await screen.findByText('Perfil actualizado')).toBeInTheDocument()
    expect(alCerrar).toHaveBeenCalledTimes(1)
  })

  it('usuario_duplicado marca el campo Usuario y deja el modal abierto', async () => {
    const usuario = userEvent.setup()
    actualizarMock.mockRejectedValue(new ErrorApi(409, 'usuario_duplicado', ''))
    const { alCerrar } = renderizar()
    await esperarFormulario()

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('Ese usuario ya existe.')).toBeInTheDocument()
    expect(screen.getByLabelText('Usuario')).toHaveAttribute('aria-invalid', 'true')
    expect(alCerrar).not.toHaveBeenCalled()
    expect(actualizarDatosDePerfilMock).not.toHaveBeenCalled()
  })

  it('mail_duplicado marca el campo Mail y conserva el mensaje del servidor si lo trae', async () => {
    const usuario = userEvent.setup()
    actualizarMock.mockRejectedValue(new ErrorApi(409, 'mail_duplicado', 'Ese mail ya está registrado en otra cuenta.'))
    renderizar()
    await esperarFormulario()

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('Ese mail ya está registrado en otra cuenta.')).toBeInTheDocument()
    expect(screen.getByLabelText('Mail')).toHaveAttribute('aria-invalid', 'true')
  })

  it('editar el campo con error limpia su mensaje', async () => {
    const usuario = userEvent.setup()
    actualizarMock.mockRejectedValue(new ErrorApi(409, 'mail_duplicado', 'Ese mail ya está registrado en otra cuenta.'))
    renderizar()
    await esperarFormulario()
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findByText('Ese mail ya está registrado en otra cuenta.')

    await usuario.type(screen.getByLabelText('Mail'), 'x')

    expect(screen.queryByText('Ese mail ya está registrado en otra cuenta.')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Mail')).not.toHaveAttribute('aria-invalid')
  })

  it('otro error del servidor se muestra como alerta general', async () => {
    const usuario = userEvent.setup()
    actualizarMock.mockRejectedValue(new ErrorApi(400, 'solicitud_invalida', 'Datos inválidos.'))
    renderizar()
    await esperarFormulario()

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Datos inválidos.')
  })

  // Cláusula bajo prueba: la guarda de reentrancia por ref de `guardar`.
  it('dos envíos en el mismo tick emiten una sola escritura', async () => {
    let resolver: (p: PerfilDeUsuario) => void = () => undefined
    actualizarMock.mockReturnValue(new Promise<PerfilDeUsuario>((r) => (resolver = r)))
    renderizar()
    await esperarFormulario()
    const guardar = screen.getByRole('button', { name: 'Guardar' })

    await act(async () => {
      guardar.click()
      guardar.click()
    })

    expect(actualizarMock).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Usuario')).toBeDisabled()
    expect(guardar).toBeDisabled()

    await act(async () => resolver(perfil))
  })

  it('el enlace Cambiar contraseña avisa al padre para pasar al otro modal', async () => {
    const usuario = userEvent.setup()
    const { alCambiarContrasena } = renderizar()
    await esperarFormulario()

    await usuario.click(screen.getByRole('button', { name: 'Cambiar contraseña' }))

    expect(alCambiarContrasena).toHaveBeenCalledTimes(1)
  })
})
