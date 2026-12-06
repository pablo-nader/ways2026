import { render, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import css from '../estilos/fondo-circuito.css?raw'
import { FondoCircuito } from './FondoCircuito'
import { generarCircuito } from './geometriaDeCircuito'

afterEach(cleanup)

describe('FondoCircuito', () => {
  it('es decorativo: aria-hidden y sin contenido accesible', () => {
    const { getByTestId } = render(<FondoCircuito />)
    const fondo = getByTestId('fondo-circuito')
    expect(fondo.getAttribute('aria-hidden')).toBe('true')
    expect(fondo.textContent).toBe('')
  })

  it('aplica la intensidad como opacidad y usa 1 por defecto', () => {
    const { getByTestId, rerender } = render(<FondoCircuito />)
    expect(getByTestId('fondo-circuito').style.opacity).toBe('1')
    rerender(<FondoCircuito intensidad={0.6} />)
    expect(getByTestId('fondo-circuito').style.opacity).toBe('0.6')
  })

  it('genera siempre la misma geometría con 54 trazas, una de cada seis caliente', () => {
    const a = generarCircuito()
    const b = generarCircuito()
    expect(b).toEqual(a)
    const trazas = (d: string) => (d.match(/M/g) ?? []).length
    expect(trazas(a.caliente) + trazas(a.frio)).toBe(54)
    expect(trazas(a.caliente)).toBe(9)
  })

  it('dibuja los cinco trazados dentro del svg', () => {
    const { container } = render(<FondoCircuito />)
    const rutas = container.querySelectorAll('svg path')
    expect(rutas).toHaveLength(5)
    rutas.forEach((r) => expect(r.getAttribute('d')).toBeTruthy())
  })

  it('apaga las animaciones con prefers-reduced-motion', () => {
    const bloque = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(bloque).toContain('.fondo-circuito--animado .fc-pulso-traza')
    expect(bloque).toContain('.fondo-circuito--animado .fc-nodo-caliente')
    expect(bloque).toContain('animation: none')
  })

  it('solo se anima cuando se pide y se oculta al imprimir', () => {
    const { getByTestId, rerender } = render(<FondoCircuito />)
    expect(getByTestId('fondo-circuito').className).not.toContain('fondo-circuito--animado')
    rerender(<FondoCircuito animado />)
    expect(getByTestId('fondo-circuito').className).toContain('fondo-circuito--animado')
    expect(css).toMatch(/@media print\s*\{\s*\.fondo-circuito\s*\{\s*display: none/)
  })
})
