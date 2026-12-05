import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AltaRapidaProveedor } from './AltaRapidaProveedor'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown])),
  },
  ErrorApi: class ErrorApiMock extends Error {},
}))

function montar(variante?: 'rapida' | 'completa') {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiGetMock.mockResolvedValue([{ id: 3, nombre: 'Monotributista' }])
  apiPostMock.mockImplementation((_ruta: string, cuerpo: Record<string, unknown>) => Promise.resolve({ id: 11, ...cuerpo }))
  const onCreado = vi.fn()
  render(<AltaRapidaProveedor variante={variante} onCreado={onCreado} onCancelar={vi.fn()} />)
  return onCreado
}

describe('AltaRapidaProveedor', () => {
  it('la variante rápida pide razón social, nombre de fantasía y condición fiscal, y manda CUIT, teléfono y email vacíos', async () => {
    const onCreado = montar()
    const usuario = userEvent.setup()
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo proveedor' })
    await within(dialogo).findByRole('option', { name: 'Monotributista' })

    expect(within(dialogo).getByLabelText('Nombre de fantasía')).toBeInTheDocument()
    expect(within(dialogo).getByLabelText('Condición fiscal')).toBeInTheDocument()
    expect(within(dialogo).queryByLabelText('CUIT')).not.toBeInTheDocument()

    await usuario.type(within(dialogo).getByLabelText('Razón social'), 'Rápido SA')
    await usuario.selectOptions(within(dialogo).getByLabelText('Condición fiscal'), '3')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear' }))

    await vi.waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ razonSocial: 'Rápido SA', cuit: null, telefono: null, email: null })
  })

  it('la variante completa cambia el nombre de fantasía por CUIT, teléfono y email, con texto en blanco como null', async () => {
    const onCreado = montar('completa')
    const usuario = userEvent.setup()
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo proveedor' })
    await within(dialogo).findByRole('option', { name: 'Monotributista' })

    expect(within(dialogo).queryByLabelText('Nombre de fantasía')).not.toBeInTheDocument()
    await usuario.type(within(dialogo).getByLabelText('Razón social'), 'Completo SA')
    await usuario.selectOptions(within(dialogo).getByLabelText('Condición frente al IVA'), '3')
    await usuario.type(within(dialogo).getByLabelText('Email'), 'a@b.com')
    await usuario.type(within(dialogo).getByLabelText('Teléfono'), '   ')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear proveedor' }))

    await vi.waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ razonSocial: 'Completo SA', cuit: null, telefono: null, email: 'a@b.com' })
  })
})
