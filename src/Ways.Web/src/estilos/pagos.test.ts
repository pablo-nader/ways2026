import { describe, expect, it } from 'vitest'

import pagosCss from './pagos.css?raw'

/** Lee `pagos.css` como texto: no dibuja nada, solo fija las reglas de la fila angosta. */
describe('pagos.css', () => {
  const angosto = pagosCss.slice(pagosCss.indexOf('@media (max-width: 575.98px)'))

  it('en pantallas angostas la referencia pasa a una segunda fila y quitar queda en la primera', () => {
    expect(angosto).toMatch(/\.ws-pago__linea > :nth-child\(3\) \{\s*grid-column: 1 \/ 3;\s*grid-row: 2;/)
    expect(angosto).toMatch(/\.ws-pago__linea > :nth-child\(4\) \{\s*grid-column: 3;\s*grid-row: 1;/)
  })

  it('en pantallas angostas el importe aplicado y las acciones de cada compra pasan a la segunda línea', () => {
    expect(pagosCss).toMatch(/\.ws-compras-del-pago tr > :nth-child\(4\) \{\s*grid-row: 2;\s*grid-column: 2;/)
    expect(pagosCss).toMatch(/\.ws-compras-del-pago tr > :nth-child\(5\) \{\s*grid-row: 2;\s*grid-column: 3;/)
  })
})
