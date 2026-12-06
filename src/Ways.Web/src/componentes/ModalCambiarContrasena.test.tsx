import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ModalCambiarContrasena } from './ModalCambiarContrasena'
import { ErrorApi } from '../api/cliente'
import { Toaster } from '../toasts/Toaster'

const cambiarPasswordMock = vi.fn()

vi.mock('../api/perfil', () => ({
  clienteDePerfil: {
    obtener: vi.fn(),
    actualizar: vi.fn(),
    cambiarPassword: (datos: unknown) => cambiarPasswordMock(datos),
  },
}))

function renderizar() {
  const alCerrar = vi.fn()
  render(
    <>
      <Toaster />
      <ModalCambiarContrasena alCerrar={alCerrar} />
    </>,
  )
  return {
    alCerrar,
    actual: screen.getByLabelText('Contraseña actual'),
    nueva: screen.getByLabelText('Contraseña nueva'),
    repetir: screen.getByLabelText('Repetir contraseña nueva'),
    enviar: screen.getByRole('button', { name: 'Cambiar contraseña' }),
  }
}

beforeEach(() => {
  cambiarPasswordMock.mockReset()
})

describe('ModalCambiarContrasena', () => {
  it('los tres campos son de contraseña con los autocomplete correctos', () => {
    const { actual, nueva, repetir } = renderizar()

    for (const campo of [actual, nueva, repetir]) expect(campo).toHaveAttribute('type', 'password')
    expect(actual).toHaveAttribute('autocomplete', 'current-password')
    expect(nueva).toHaveAttribute('autocomplete', 'new-password')
    expect(repetir).toHaveAttribute('autocomplete', 'new-password')
  })

  it('"Mostrar contraseñas" alterna los tres campos entre password y text', async () => {
    const usuario = userEvent.setup()
    const { actual, nueva, repetir } = renderizar()

    await usuario.click(screen.getByLabelText('Mostrar contraseñas'))
    for (const campo of [actual, nueva, repetir]) expect(campo).toHaveAttribute('type', 'text')

    await usuario.click(screen.getByLabelText('Mostrar contraseñas'))
    for (const campo of [actual, nueva, repetir]) expect(campo).toHaveAttribute('type', 'password')
  })

  it('la regla de 8 caracteres se marca solo con una nueva no vacía y corta', async () => {
    const usuario = userEvent.setup()
    const { nueva } = renderizar()
    const regla = screen.getByText('Al menos 8 caracteres.')

    expect(regla).not.toHaveClass('ws-usuario-regla-incumplida')

    await usuario.type(nueva, 'corta')
    expect(regla).toHaveClass('ws-usuario-regla-incumplida')

    await usuario.type(nueva, '1234')
    expect(regla).not.toHaveClass('ws-usuario-regla-incumplida')
  })

  it('avisa que no coincide solo con "repetir" no vacío y distinto', async () => {
    const usuario = userEvent.setup()
    const { nueva, repetir } = renderizar()
    await usuario.type(nueva, 'abcdefgh')

    expect(screen.queryByText('No coincide con la nueva.')).not.toBeInTheDocument()

    await usuario.type(repetir, 'abcdefg')
    expect(screen.getByRole('alert')).toHaveTextContent('No coincide con la nueva.')

    await usuario.type(repetir, 'h')
    expect(screen.queryByText('No coincide con la nueva.')).not.toBeInTheDocument()
  })

  it.each([
    ['actual vacía', '', 'abcdefgh', 'abcdefgh', 'Ingresá tu contraseña actual.'],
    ['nueva corta', 'vieja123', 'abc', 'abc', 'La nueva tiene que tener al menos 8 caracteres.'],
    ['no coinciden', 'vieja123', 'abcdefgh', 'abcdefgX', 'Las contraseñas nuevas no coinciden.'],
  ])('rechaza sin llamar al servidor: %s', async (_caso, vieja, nuevaTxt, repetirTxt, mensaje) => {
    const usuario = userEvent.setup()
    const { actual, nueva, repetir, enviar } = renderizar()
    if (vieja) await usuario.type(actual, vieja)
    await usuario.type(nueva, nuevaTxt)
    await usuario.type(repetir, repetirTxt)

    await usuario.click(enviar)

    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain(mensaje)
    expect(cambiarPasswordMock).not.toHaveBeenCalled()
  })

  it('éxito: envía actual y nueva, avisa y cierra', async () => {
    const usuario = userEvent.setup()
    cambiarPasswordMock.mockResolvedValue(undefined)
    const { alCerrar, actual, nueva, repetir, enviar } = renderizar()
    await usuario.type(actual, 'vieja123')
    await usuario.type(nueva, 'nueva-clave')
    await usuario.type(repetir, 'nueva-clave')

    await usuario.click(enviar)

    expect(cambiarPasswordMock).toHaveBeenCalledExactlyOnceWith({ passwordActual: 'vieja123', passwordNueva: 'nueva-clave' })
    expect(await screen.findByText('Contraseña cambiada')).toBeInTheDocument()
    expect(alCerrar).toHaveBeenCalledTimes(1)
  })

  it('422 credenciales_invalidas muestra el error en el modal, que queda abierto', async () => {
    const usuario = userEvent.setup()
    cambiarPasswordMock.mockRejectedValue(new ErrorApi(422, 'credenciales_invalidas', 'Credenciales inválidas.'))
    const { alCerrar, actual, nueva, repetir, enviar } = renderizar()
    await usuario.type(actual, 'equivocada')
    await usuario.type(nueva, 'nueva-clave')
    await usuario.type(repetir, 'nueva-clave')

    await usuario.click(enviar)

    expect(await screen.findByText('La contraseña actual es incorrecta.')).toBeInTheDocument()
    expect(alCerrar).not.toHaveBeenCalled()
    expect(actual).toBeEnabled()
  })

  it('otro error muestra el mensaje del servidor', async () => {
    const usuario = userEvent.setup()
    cambiarPasswordMock.mockRejectedValue(new ErrorApi(400, 'password_debil', 'La contraseña es demasiado débil.'))
    const { actual, nueva, repetir, enviar } = renderizar()
    await usuario.type(actual, 'vieja123')
    await usuario.type(nueva, 'nueva-clave')
    await usuario.type(repetir, 'nueva-clave')

    await usuario.click(enviar)

    expect(await screen.findByText('La contraseña es demasiado débil.')).toBeInTheDocument()
  })

  // Cláusula bajo prueba: la guarda de reentrancia por ref de `guardar`.
  it('dos envíos en el mismo tick emiten una sola escritura y los campos quedan inertes', async () => {
    const usuario = userEvent.setup()
    let resolver: () => void = () => undefined
    cambiarPasswordMock.mockReturnValue(new Promise<void>((r) => (resolver = r)))
    const { actual, nueva, repetir, enviar } = renderizar()
    await usuario.type(actual, 'vieja123')
    await usuario.type(nueva, 'nueva-clave')
    await usuario.type(repetir, 'nueva-clave')

    await act(async () => {
      enviar.click()
      enviar.click()
    })

    expect(cambiarPasswordMock).toHaveBeenCalledTimes(1)
    expect(actual).toBeDisabled()
    expect(enviar).toBeDisabled()

    await act(async () => resolver())
  })
})
