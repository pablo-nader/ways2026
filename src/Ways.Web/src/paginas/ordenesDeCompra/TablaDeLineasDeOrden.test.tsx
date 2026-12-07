import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TablaDeLineasDeOrden } from './TablaDeLineasDeOrden'
import type { FilaDeOrden } from './vistaDeOrden'

afterEach(cleanup)

function fila(sobrescribir: Partial<FilaDeOrden> = {}): FilaDeOrden {
  return {
    orden: 1,
    esConcepto: false,
    descripcion: 'Yerba 1kg',
    pedida: 10,
    textoDeBultos: null,
    recibida: null,
    faltante: null,
    costoEstimado: 100,
    costoReal: null,
    desvio: null,
    descuentoPorcentaje: 10.5,
    porcentajeIva: 12.5,
    total: 895,
    ...sobrescribir,
  }
}

describe('TablaDeLineasDeOrden', () => {
  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])('el renglón vacío abarca todas las columnas del encabezado (veCostos=%s, conRecepcion=%s)', (veCostos, conRecepcion) => {
    render(<TablaDeLineasDeOrden filas={[]} conRecepcion={conRecepcion} veCostos={veCostos} />)

    const tabla = screen.getByRole('table')
    const encabezados = within(tabla).getAllByRole('columnheader')
    const vacio = within(tabla).getByText('La orden no tiene líneas.')
    expect(Number(vacio.getAttribute('colspan'))).toBe(encabezados.length)
  })

  it('el descuento y el IVA usan la coma decimal de es-AR', () => {
    render(<TablaDeLineasDeOrden filas={[fila()]} conRecepcion={false} veCostos />)

    const celdas = within(screen.getByRole('table')).getAllByRole('cell')
    expect(celdas.map((c) => c.textContent)).toEqual(expect.arrayContaining(['10,5%', '12,5%']))
  })
})
