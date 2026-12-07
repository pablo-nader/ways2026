import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ModalDeAnulacionDeOrden } from './ModalDeAnulacionDeOrden'

function renderModal(sobrescribir: Partial<Parameters<typeof ModalDeAnulacionDeOrden>[0]> = {}) {
  const onConfirmar = vi.fn()
  const onCancelar = vi.fn()
  render(
    <ModalDeAnulacionDeOrden
      numero="12"
      proveedor="Proveedor Uno SA"
      anulando={false}
      error=""
      rechazada={false}
      onConfirmar={onConfirmar}
      onCancelar={onCancelar}
      {...sobrescribir}
    />,
  )
  return { onConfirmar, onCancelar }
}

describe('ModalDeAnulacionDeOrden', () => {
  it('dos clics en el mismo instante confirman una sola vez: la guarda propia del modal, sin la de la pantalla', () => {
    const { onConfirmar } = renderModal()
    const confirmar = screen.getByRole('button', { name: 'Anular orden' })

    act(() => {
      fireEvent.click(confirmar)
      fireEvent.click(confirmar)
    })

    expect(onConfirmar).toHaveBeenCalledTimes(1)
  })

  it('una orden rechazada por el servidor no se puede volver a confirmar y se puede cancelar', () => {
    const { onConfirmar, onCancelar } = renderModal({ rechazada: true, error: 'La orden de compra ya no existe.' })

    const confirmar = screen.getByRole('button', { name: 'Anular orden' })
    expect(confirmar).toBeDisabled()
    fireEvent.click(confirmar)
    expect(onConfirmar).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onCancelar).toHaveBeenCalledTimes(1)
  })
})
