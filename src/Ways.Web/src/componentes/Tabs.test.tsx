import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { idDePanel } from './idsDeTabs'
import { Tabs } from './Tabs'

afterEach(cleanup)

const PESTANAS = [
  { clave: 'general', etiqueta: 'General' },
  { clave: 'precios', etiqueta: 'Precios', conCambios: true },
  { clave: 'codigos', etiqueta: 'Códigos' },
]

function montar(activa = 'general', onCambiar = vi.fn()) {
  render(<Tabs pestanas={PESTANAS} activa={activa} onCambiar={onCambiar} etiqueta="Secciones" idBase="t" />)
  return onCambiar
}

describe('Tabs', () => {
  it('expone un tablist con una pestaña seleccionada y el panel que controla', () => {
    montar('precios')
    expect(screen.getByRole('tablist', { name: 'Secciones' })).toBeInTheDocument()
    const precios = screen.getByRole('tab', { name: /Precios/ })
    expect(precios).toHaveAttribute('aria-selected', 'true')
    expect(precios).toHaveAttribute('aria-controls', idDePanel('t', 'precios'))
    expect(screen.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'false')
  })

  it('solo la pestaña seleccionada referencia su panel: las demás no apuntan a ids ausentes', () => {
    montar('precios')
    expect(screen.getByRole('tab', { name: 'General' })).not.toHaveAttribute('aria-controls')
    expect(screen.getByRole('tab', { name: 'Códigos' })).not.toHaveAttribute('aria-controls')
  })

  it('el punto de cambios aparece solo en las pestañas sucias', () => {
    montar()
    expect(screen.getAllByRole('img', { name: 'con cambios' })).toHaveLength(1)
    expect(screen.getByRole('tab', { name: /Precios/ })).toContainElement(screen.getByRole('img', { name: 'con cambios' }))
  })

  it('un clic elige la pestaña', () => {
    const onCambiar = montar()
    fireEvent.click(screen.getByRole('tab', { name: 'Códigos' }))
    expect(onCambiar).toHaveBeenCalledWith('codigos')
  })

  it('solo la seleccionada es tabulable y las flechas dan la vuelta', () => {
    const onCambiar = montar('codigos')
    expect(screen.getByRole('tab', { name: 'General' })).toHaveAttribute('tabindex', '-1')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Códigos' }), { key: 'ArrowRight' })
    expect(onCambiar).toHaveBeenCalledWith('general')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Códigos' }), { key: 'ArrowLeft' })
    expect(onCambiar).toHaveBeenCalledWith('precios')
  })
})
