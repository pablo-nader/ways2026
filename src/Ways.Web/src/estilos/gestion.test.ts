import { describe, expect, it } from 'vitest'

import gestionCss from './gestion.css?raw'

/** Lee `gestion.css` como texto: prueba que ninguna regla se escape de las pantallas que la piden; no dibuja nada. */

const css = gestionCss.replace(/\/\*[\s\S]*?\*\//g, '')

/** Cada selector de cada regla, cortando las listas por las comas que no están dentro de un paréntesis. */
const selectores = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(/,(?![^(]*\))/).map((s) => s.trim()))

describe('gestion.css', () => {
  it('todas sus reglas cuelgan de .ws-gestion', () => {
    expect(selectores.length).toBeGreaterThan(0)
    expect(selectores.filter((s) => !s.startsWith('.ws-gestion '))).toEqual([])
  })

  it('el modal ancho nunca ocupa más que la pantalla menos sus márgenes', () => {
    expect(css).toMatch(/\.ws-gestion \.modal-xl \{\s*--bs-modal-width: min\(1140px, calc\(100vw - 2 \* var\(--ws-space-6\)\)\);/)
  })

  it('el relleno derecho propio no pisa el del ícono de un campo inválido', () => {
    expect(css).toMatch(/\.form-control:not\(\.is-invalid\) \{\s*padding-right: 0\.625rem;/)
    expect(css).not.toMatch(/\.modal-body \.form-control \{\s*padding-right/)
  })

  it('no declara colores literales', () => {
    expect([...css.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(/g)].map((m) => m[0])).toEqual([])
  })
})
