import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ModalAvisoDeCodigo } from './ModalAvisoDeCodigo'

function abrir() {
  const onCerrar = vi.fn()
  render(<ModalAvisoDeCodigo titulo="Código inexistente" mensaje="El código 999 no existe." onCerrar={onCerrar} />)
  return onCerrar
}

describe('ModalAvisoDeCodigo', () => {
  it('muestra el título, el mensaje y la aclaración, y deja el foco en Aceptar', () => {
    abrir()

    expect(screen.getByRole('alertdialog', { name: 'Código inexistente' })).toHaveAccessibleDescription('El código 999 no existe.')
    expect(screen.getByText('Lo que se escanee con este aviso abierto no se agrega.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aceptar' })).toHaveFocus()
  })

  /** Cláusula bajo prueba: las teclas imprimibles y el Enter que las cierra no descartan el aviso. Mutación: quitar la
   * marca `lecturaPendiente` (o el `preventDefault` del Enter) hace que el Enter final cierre. */
  it('una lectura del escáner (caracteres + Enter) no lo cierra', async () => {
    const usuario = userEvent.setup()
    const onCerrar = abrir()

    await usuario.keyboard('7790001234567{Enter}')

    expect(onCerrar).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('después de la lectura, un Enter suelto sí lo cierra', async () => {
    const usuario = userEvent.setup()
    const onCerrar = abrir()

    await usuario.keyboard('123{Enter}')
    await usuario.keyboard('{Enter}')

    expect(onCerrar).toHaveBeenCalledTimes(1)
  })

  it('un Enter suelto lo cierra', async () => {
    const usuario = userEvent.setup()
    const onCerrar = abrir()

    await usuario.keyboard('{Enter}')

    expect(onCerrar).toHaveBeenCalledTimes(1)
  })

  it('Escape lo cierra', async () => {
    const usuario = userEvent.setup()
    const onCerrar = abrir()

    await usuario.keyboard('{Escape}')

    expect(onCerrar).toHaveBeenCalledTimes(1)
  })

  it('un clic en Aceptar lo cierra', async () => {
    const usuario = userEvent.setup()
    const onCerrar = abrir()

    await usuario.click(screen.getByRole('button', { name: 'Aceptar' }))

    expect(onCerrar).toHaveBeenCalledTimes(1)
  })

  it('la barra espaciadora no lo cierra', async () => {
    const usuario = userEvent.setup()
    const onCerrar = abrir()

    await usuario.keyboard(' ')
    // Al soltar el espacio es cuando un botón se activa: ese evento también queda cancelado.
    const seguiaSuCamino = fireEvent.keyUp(screen.getByRole('button', { name: 'Aceptar' }), { key: ' ' })

    expect(seguiaSuCamino).toBe(false)
    expect(onCerrar).not.toHaveBeenCalled()
  })

  it('un Enter sostenido que ya venía apretado al abrirse (repetido) no lo cierra', () => {
    const onCerrar = abrir()

    const seguiaSuCamino = fireEvent.keyDown(screen.getByRole('button', { name: 'Aceptar' }), { key: 'Enter', repeat: true })

    // jsdom no convierte el Enter en un clic: lo que se comprueba es que el evento quedó cancelado.
    expect(seguiaSuCamino).toBe(false)
    expect(onCerrar).not.toHaveBeenCalled()
  })

  it('al desmontarlo deja de tragarse las teclas', async () => {
    const usuario = userEvent.setup()
    const alTeclear = vi.fn()
    document.addEventListener('keydown', alTeclear)
    const { unmount } = render(<ModalAvisoDeCodigo titulo="t" mensaje="m" onCerrar={() => {}} />)
    unmount()

    await usuario.keyboard('a')

    expect(alTeclear).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', alTeclear)
  })
})
