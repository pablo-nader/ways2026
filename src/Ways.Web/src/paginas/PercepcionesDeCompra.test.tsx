import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PercepcionFormulario } from '../api/compras'
import { PercepcionesDeCompra } from './PercepcionesDeCompra'

afterEach(cleanup)

const filas: PercepcionFormulario[] = [
  { tipo: 'iva', baseImponible: 20000, alicuota: 3, importe: 600, automatica: false },
  { tipo: 'iibb', baseImponible: 1000, alicuota: 2.5, importe: 25, automatica: false },
]

function percepcionesEnPantalla(): string[] {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((fila) => fila.querySelector('td span')?.textContent ?? '')
}

describe('PercepcionesDeCompra — orden por columna', () => {
  it('la base ordena por su valor numérico y el tercer clic vuelve al orden original', () => {
    render(<PercepcionesDeCompra filas={filas} />)

    const base = screen.getByRole('columnheader', { name: /Base/ })
    fireEvent.click(within(base).getByRole('button'))
    expect(base).toHaveAttribute('aria-sort', 'ascending')
    expect(percepcionesEnPantalla()).toEqual(['Percepción IIBB', 'Percepción IVA'])

    fireEvent.click(within(base).getByRole('button'))
    expect(percepcionesEnPantalla()).toEqual(['Percepción IVA', 'Percepción IIBB'])

    fireEvent.click(within(base).getByRole('button'))
    expect(percepcionesEnPantalla()).toEqual(['Percepción IVA', 'Percepción IIBB'])
  })

  it('en el editor (editable) los encabezados no ordenan y las filas conservan el orden de carga', () => {
    render(<PercepcionesDeCompra filas={filas} onCambiar={vi.fn()} onRecalcular={vi.fn()} />)

    expect(screen.getAllByRole('columnheader').filter((th) => within(th).queryByRole('button'))).toHaveLength(0)
    expect(percepcionesEnPantalla()).toEqual(['Percepción IVA', 'Percepción IIBB'])
  })
})

describe('PercepcionesDeCompra — fila automática y fila a mano', () => {
  const automatica: PercepcionFormulario = { tipo: 'iva', baseImponible: 1000, alicuota: 3, importe: 30, automatica: true }
  const aMano: PercepcionFormulario = { tipo: 'iibb', baseImponible: 1000, alicuota: 3, importe: 31, automatica: false }

  it('una fila automática no marca "A mano" ni ofrece Recalcular', () => {
    render(<PercepcionesDeCompra filas={[automatica]} onCambiar={vi.fn()} onRecalcular={vi.fn()} />)

    expect(screen.queryByText('A mano')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Recalcular/ })).not.toBeInTheDocument()
  })

  it('una fila a mano muestra "A mano" y Recalcular devuelve su tipo', () => {
    const alRecalcular = vi.fn()
    render(<PercepcionesDeCompra filas={[automatica, aMano]} onCambiar={vi.fn()} onRecalcular={alRecalcular} />)

    expect(screen.getAllByText('A mano')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Recalcular Percepción IIBB' }))

    expect(alRecalcular).toHaveBeenCalledExactlyOnceWith('iibb')
  })

  it('un importe negativo se pinta en el color de peligro y uno positivo no', () => {
    render(
      <PercepcionesDeCompra
        filas={[
          { ...automatica, importe: -30 },
          { ...aMano, importe: 31 },
        ]}
        onCambiar={vi.fn()}
        onRecalcular={vi.fn()}
      />,
    )

    expect(screen.getByLabelText('Importe Percepción IVA')).toHaveClass('text-danger')
    expect(screen.getByLabelText('Importe Percepción IIBB')).not.toHaveClass('text-danger')
  })

  it('con la fila de solo lectura los importes negativos también van en peligro y no hay controles', () => {
    render(<PercepcionesDeCompra filas={[{ ...automatica, importe: -30 }]} />)

    expect(screen.getByText('-$ 30,00')).toHaveClass('text-danger')
    expect(screen.queryByRole('button', { name: /Recalcular/ })).not.toBeInTheDocument()
  })
})

describe('PercepcionesDeCompra — presentación', () => {
  const sinOrdenar: PercepcionFormulario[] = [
    { tipo: 'iibb', baseImponible: 1010, alicuota: 2.5, importe: 25.25, automatica: true },
    { tipo: 'iva', baseImponible: 1000, alicuota: 4, importe: 40, automatica: true },
  ]

  it('va IVA y después IIBB, cada una con el texto de su base', () => {
    render(<PercepcionesDeCompra filas={sinOrdenar} onCambiar={vi.fn()} />)

    expect(percepcionesEnPantalla()).toEqual(['Percepción IVA', 'Percepción IIBB'])
    expect(screen.getByRole('row', { name: /Percepción IVA/ })).toHaveTextContent('Neto gravado')
    expect(screen.getByRole('row', { name: /Percepción IIBB/ })).toHaveTextContent('Neto + impuestos internos')
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Percepción', 'Base', 'Alícuota', 'Importe'])
  })

  it('en el editor la base es texto, y la alícuota y el importe son los únicos campos', () => {
    render(<PercepcionesDeCompra filas={sinOrdenar} onCambiar={vi.fn()} />)

    expect(screen.getByText('$ 1.010,00')).toBeInTheDocument()
    expect(screen.getAllByRole('textbox')).toHaveLength(4)
    expect(screen.queryByLabelText(/Base/)).not.toBeInTheDocument()
  })

  it('la alícuota no lleva ceros de relleno, ni en el campo ni en solo lectura', () => {
    const { rerender } = render(<PercepcionesDeCompra filas={sinOrdenar} onCambiar={vi.fn()} />)
    expect(screen.getByLabelText('Alícuota Percepción IVA')).toHaveValue('4')
    expect(screen.getByLabelText('Alícuota Percepción IIBB')).toHaveValue('2,5')

    rerender(<PercepcionesDeCompra filas={sinOrdenar} />)
    expect(screen.getByText('4 %')).toBeInTheDocument()
    expect(screen.getByText('2,5 %')).toBeInTheDocument()
  })
})
