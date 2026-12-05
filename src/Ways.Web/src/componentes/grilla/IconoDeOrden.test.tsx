import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { IconoDeOrden } from './IconoDeOrden'
import type { DireccionDeOrden } from './ordenamiento'

function trazos(direccion: DireccionDeOrden | null) {
  const { container } = render(<IconoDeOrden direccion={direccion} />)
  const svg = container.querySelector('svg')!
  return { svg, paths: [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d')) }
}

describe('IconoDeOrden', () => {
  it('es un svg decorativo de 14px con trazo en currentColor', () => {
    const { svg } = trazos(null)

    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('width', '14')
    expect(svg).toHaveAttribute('height', '14')
    expect(svg).toHaveAttribute('viewBox', '0 0 24 24')
    expect(svg).toHaveAttribute('fill', 'none')
    expect(svg).toHaveAttribute('stroke', 'currentColor')
    expect(svg).toHaveAttribute('stroke-linecap', 'round')
    expect(svg).toHaveAttribute('stroke-linejoin', 'round')
  })

  it('ascendente dibuja la flecha hacia arriba con trazo 2.4', () => {
    const { svg, paths } = trazos('ascendente')

    expect(paths).toEqual(['M12 19V5', 'M6 11l6-6 6 6'])
    expect(svg).toHaveAttribute('stroke-width', '2.4')
    expect(svg.style.opacity).toBe('')
  })

  it('descendente dibuja la flecha hacia abajo con trazo 2.4', () => {
    const { svg, paths } = trazos('descendente')

    expect(paths).toEqual(['M12 5v14', 'M6 13l6 6 6-6'])
    expect(svg).toHaveAttribute('stroke-width', '2.4')
    expect(svg.style.opacity).toBe('')
  })

  it('sin orden dibuja el par de chevrones atenuado con trazo 2', () => {
    const { svg, paths } = trazos(null)

    expect(paths).toEqual(['M8 9l4-4 4 4M8 15l4 4 4-4'])
    expect(svg).toHaveAttribute('stroke-width', '2')
    expect(svg.style.opacity).toBe('0.45')
  })
})
