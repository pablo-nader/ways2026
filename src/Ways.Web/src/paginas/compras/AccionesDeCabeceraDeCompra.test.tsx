import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccionesDeCabeceraDeCompra } from './AccionesDeCabeceraDeCompra'
import type { AccionDeCabeceraDeCompra } from './reglasDeAccionesDeCompra'

afterEach(cleanup)

const accion = (tipo: AccionDeCabeceraDeCompra['tipo'], sobrescribir: Partial<AccionDeCabeceraDeCompra> = {}): AccionDeCabeceraDeCompra => ({
  tipo,
  etiqueta: `Etiqueta ${tipo}`,
  tooltip: `Tooltip ${tipo}`,
  deshabilitada: false,
  ...sobrescribir,
})

function montar(acciones: AccionDeCabeceraDeCompra[], bloqueado = false) {
  const manejadores = { onVerPagos: vi.fn(), onEditar: vi.fn(), onAnular: vi.fn(), onPagar: vi.fn(), onAplicar: vi.fn() }
  render(<AccionesDeCabeceraDeCompra acciones={acciones} bloqueado={bloqueado} {...manejadores} />)
  return manejadores
}

describe('AccionesDeCabeceraDeCompra', () => {
  it('cada botón dice su acción en texto, lleva el tooltip de la regla y avisa a su manejador', async () => {
    const usuario = userEvent.setup()
    const m = montar([accion('verPagos'), accion('editar'), accion('anular'), accion('pagar')])

    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Ver pagos', 'Editar', 'Anular', 'Pagar'])
    expect(screen.getByRole('button', { name: 'Etiqueta editar' })).toHaveAttribute('title', 'Tooltip editar')

    await usuario.click(screen.getByRole('button', { name: 'Etiqueta verPagos' }))
    await usuario.click(screen.getByRole('button', { name: 'Etiqueta editar' }))
    await usuario.click(screen.getByRole('button', { name: 'Etiqueta anular' }))
    await usuario.click(screen.getByRole('button', { name: 'Etiqueta pagar' }))
    expect([m.onVerPagos, m.onEditar, m.onAnular, m.onPagar].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1])
  })

  it('cada botón lleva ícono, Anular va en contorno de peligro y Pagar es el primario', () => {
    montar([accion('anular'), accion('pagar')])

    for (const boton of screen.getAllByRole('button')) expect(boton.querySelector('svg')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Etiqueta anular' })).toHaveClass('btn-outline-danger')
    expect(screen.getByRole('button', { name: 'Etiqueta pagar' })).toHaveClass('btn-primary')
  })

  it('una acción no disponible sigue en el orden de tabulación con aria-disabled y no responde', async () => {
    const usuario = userEvent.setup()
    const m = montar([accion('pagar', { deshabilitada: true, etiqueta: 'Pagar compra (No tiene saldo pendiente)' })])

    const boton = screen.getByRole('button', { name: 'Pagar compra (No tiene saldo pendiente)' })
    expect(boton).toHaveAttribute('aria-disabled', 'true')
    expect(boton).not.toBeDisabled()
    await usuario.click(boton)
    expect(m.onPagar).not.toHaveBeenCalled()
  })

  it('con una escritura en vuelo ninguna acción responde', async () => {
    const usuario = userEvent.setup()
    const m = montar([accion('editar'), accion('anular')], true)

    await usuario.click(screen.getByRole('button', { name: 'Etiqueta editar' }))
    await usuario.click(screen.getByRole('button', { name: 'Etiqueta anular' }))
    expect(m.onEditar).not.toHaveBeenCalled()
    expect(m.onAnular).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Etiqueta editar' })).toHaveAttribute('aria-disabled', 'true')
  })
})
