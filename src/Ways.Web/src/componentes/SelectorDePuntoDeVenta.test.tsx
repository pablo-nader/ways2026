import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SelectorDePuntoDeVenta } from './SelectorDePuntoDeVenta'
import type { PuntoVentaListado } from '../api/tipos'
import { Toaster } from '../toasts/Toaster'

function pv(sobrescribir: Partial<PuntoVentaListado>): PuntoVentaListado {
  return {
    id: 100,
    idTenant: 1,
    idEmpresa: 10,
    nombre: 'Centro',
    domicilio: 'Calle 1',
    horario: null,
    whatsapp: null,
    instagram: null,
    facebook: null,
    web: null,
    nombreTenant: null,
    razonSocialEmpresa: null,
    modo: 'Web',
    ...sobrescribir,
  }
}

const centro = pv({})
const norte = pv({ id: 101, nombre: 'Norte', domicilio: 'Calle 2' })
const sur = pv({ id: 102, nombre: 'Sur', domicilio: null })

const alElegir = vi.fn()

function montar(actual = centro, lista = [centro, norte, sur]) {
  return render(
    <>
      <Toaster />
      <button type="button">afuera</button>
      <SelectorDePuntoDeVenta puntoVenta={actual} puntosVenta={lista} alElegir={alElegir} />
    </>,
  )
}

const pastilla = () => screen.getByRole('button', { name: /Punto de venta actual/ })

beforeEach(() => alElegir.mockClear())

describe('SelectorDePuntoDeVenta', () => {
  it('con un solo punto de venta es texto plano con su punto de color, sin botón ni lista', () => {
    const { container } = montar(centro, [centro])

    expect(screen.getByText('Centro')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Punto de venta/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(container.querySelector('.ws-pv-punto.color_1')).not.toBeNull()
  })

  it('la pastilla lleva el color del punto de venta activo: naranja para el primero y violeta para el segundo', () => {
    const { container, unmount } = montar(centro)
    expect(container.querySelector('.ws-pv-pastilla .ws-pv-punto')).toHaveClass('color_1')
    unmount()

    const otra = montar(norte)
    expect(otra.container.querySelector('.ws-pv-pastilla .ws-pv-punto')).toHaveClass('color_2')
  })

  it('cerrada no ofrece opciones; al abrir lista nombre y domicilio y marca solo el actual', async () => {
    const usuario = userEvent.setup()
    montar(norte)

    expect(pastilla()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()

    await usuario.click(pastilla())

    expect(pastilla()).toHaveAttribute('aria-expanded', 'true')
    const opciones = screen.getAllByRole('option')
    expect(opciones.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
    expect(opciones[0]).toHaveTextContent('CentroCalle 1')
    expect(opciones[2]).toHaveTextContent('Sur')
  })

  it('elegir otro llama a alElegir, cierra, devuelve el foco a la pastilla y avisa con un toast', async () => {
    const usuario = userEvent.setup()
    montar()

    await usuario.click(pastilla())
    await usuario.click(screen.getByRole('option', { name: /Norte/ }))

    expect(alElegir).toHaveBeenCalledExactlyOnceWith(101)
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(pastilla()).toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent('Ahora estás en Norte')
  })

  it('elegir el que ya está activo solo cierra: ni alElegir ni toast', async () => {
    const usuario = userEvent.setup()
    montar()

    await usuario.click(pastilla())
    await usuario.click(screen.getByRole('option', { name: /Centro/ }))

    expect(alElegir).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('Escape cierra la lista y devuelve el foco a la pastilla', async () => {
    const usuario = userEvent.setup()
    montar()

    await usuario.click(pastilla())
    expect(screen.getByRole('option', { name: /Centro/ })).toHaveFocus()
    await usuario.keyboard('{Escape}')

    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(pastilla()).toHaveFocus()
  })

  it('al pasar el foco fuera del selector la lista se cierra', async () => {
    const usuario = userEvent.setup()
    montar()

    await usuario.click(pastilla())
    expect(screen.getAllByRole('option')).toHaveLength(3)
    act(() => screen.getByRole('button', { name: 'afuera' }).focus())

    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('las flechas recorren las opciones y Enter elige la enfocada', async () => {
    const usuario = userEvent.setup()
    montar()

    await usuario.click(pastilla())
    await usuario.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('option', { name: /Sur/ })).toHaveFocus()
    await usuario.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: /Centro/ })).toHaveFocus()
    await usuario.keyboard('{ArrowUp}{Enter}')

    expect(alElegir).toHaveBeenCalledExactlyOnceWith(102)
  })

  it('presionar afuera cierra la lista sin elegir', async () => {
    const usuario = userEvent.setup()
    montar()

    await usuario.click(pastilla())
    await usuario.click(screen.getByRole('button', { name: 'afuera' }))

    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(alElegir).not.toHaveBeenCalled()
  })
})
