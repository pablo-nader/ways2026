import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ItemDeCompra } from '../../api/tipos'
import { TablaDeItemsDeSoloLectura } from './TablaDeItemsDeSoloLectura'

afterEach(cleanup)

function item(sobrescribir: Partial<ItemDeCompra> = {}): ItemDeCompra {
  return {
    orden: 1,
    idArticulo: 10,
    descripcion: 'Fideos 500g',
    cantidad: 10,
    bultos: null,
    unidadesPorBulto: null,
    costoUnitario: 100,
    descuento: 0,
    idAlicuotaIva: 3,
    porcentajeIva: 21,
    total: 1000,
    impuestoInterno: 0,
    actualizaCosto: true,
    precioSugerido: null,
    codigoLote: null,
    fechaVencimiento: null,
    idLote: null,
    codigoProveedor: 'AB-1',
    ...sobrescribir,
  }
}

const columnas = () => screen.getAllByRole('columnheader').map((c) => c.textContent?.trim())

describe('TablaDeItemsDeSoloLectura', () => {
  it('no tiene columnas de Lote ni de Vencimiento ni ningún campo de edición', () => {
    render(<TablaDeItemsDeSoloLectura items={[item({ codigoLote: 'L-9', fechaVencimiento: '2027-03-31' })]} />)

    expect(columnas()).not.toContain('Lote')
    expect(columnas()).not.toContain('Vencimiento')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('tiene las nueve columnas del prototipo y todas ordenan', () => {
    render(<TablaDeItemsDeSoloLectura items={[item()]} />)

    expect(columnas()).toEqual(['Código', 'Detalle', 'UM', 'Cantidad', 'Importe', 'Desc.', 'IVA', 'Imp. internos', 'Total'])
    for (const th of screen.getAllByRole('columnheader')) expect(within(th).getByRole('button')).toBeInTheDocument()
  })

  it('ordenar por Total reordena las filas por su valor', () => {
    render(<TablaDeItemsDeSoloLectura items={[item({ orden: 1, descripcion: 'Caro', total: 900 }), item({ orden: 2, descripcion: 'Barato', total: 100 })]} />)
    const total = screen.getByRole('columnheader', { name: /^Total/ })

    fireEvent.click(within(total).getByRole('button'))

    expect(total).toHaveAttribute('aria-sort', 'ascending')
    expect(screen.getAllByRole('row').slice(1).map((f) => f.querySelectorAll('td')[1].textContent)).toEqual(['Barato', 'Caro'])
  })

  it('marca con un ícono, sin columna propia, solo la línea de artículo que no actualiza el costo', () => {
    render(
      <TablaDeItemsDeSoloLectura
        items={[
          item({ orden: 1, descripcion: 'Congelado', actualizaCosto: false }),
          item({ orden: 2, descripcion: 'Normal' }),
          item({ orden: 3, descripcion: 'Flete', idArticulo: null, actualizaCosto: false }),
        ]}
      />,
    )

    const marcas = screen.getAllByRole('img', { name: 'No actualiza el costo del artículo' })
    expect(marcas).toHaveLength(1)
    expect(marcas[0]).toHaveAttribute('title', 'No actualiza el costo del artículo')
    expect(marcas[0].closest('tr')).toHaveTextContent('Congelado')
    expect(columnas()).toHaveLength(9)
  })

  it('el lote y el vencimiento, si la línea los trae, se dicen bajo el detalle', () => {
    render(<TablaDeItemsDeSoloLectura items={[item({ codigoLote: 'L-9', fechaVencimiento: '2027-03-31' })]} />)

    expect(screen.getByText('Lote L-9 · Vence 31/03/2027')).toBeInTheDocument()
  })

  it('una línea por bulto muestra la UM, la cuenta de bultos y el precio del bulto', () => {
    render(
      <TablaDeItemsDeSoloLectura
        items={[item({ cantidad: 36, bultos: 3, unidadesPorBulto: 12, costoUnitario: 10, total: 360 })]}
      />,
    )

    const fila = screen.getByRole('row', { name: /Fideos 500g/ })
    expect(within(fila).getByText('Bulto')).toBeInTheDocument()
    expect(within(fila).getByText('3×12 = 36')).toBeInTheDocument()
    expect(within(fila).getAllByText('$ 120,00')).toHaveLength(1)
  })

  it('lo negativo va en el color de peligro y lo positivo no', () => {
    render(<TablaDeItemsDeSoloLectura items={[item({ orden: 1 }), item({ orden: 2, descripcion: 'Envases', cantidad: -12, total: -1200 })]} />)

    const negativa = screen.getByRole('row', { name: /Envases/ })
    expect(within(negativa).getByText('-12').closest('td')).toHaveClass('text-danger')
    expect(within(negativa).getByText(/-\$?\s?1\.200,00|\$ -1\.200,00/).closest('td')).toHaveClass('text-danger')
    const positiva = screen.getByRole('row', { name: /Fideos 500g/ })
    expect(within(positiva).getByText('10').closest('td')).not.toHaveClass('text-danger')
  })

  it('un concepto no tiene UM y una compra sin items lo dice', () => {
    const { rerender } = render(<TablaDeItemsDeSoloLectura items={[item({ idArticulo: null, descripcion: 'Flete' })]} />)
    const fila = screen.getByRole('row', { name: /Flete/ })
    expect(within(fila).getByText('Concepto')).toBeInTheDocument()
    expect(within(fila).getAllByRole('cell')[2]).toHaveTextContent('—')

    rerender(<TablaDeItemsDeSoloLectura items={[]} />)
    expect(screen.getByText('Esta compra no tiene items.')).toBeInTheDocument()
  })
})

describe('TablaDeItemsDeSoloLectura — descuento, impuestos internos e IVA', () => {
  const celdas = (nombre: RegExp) => within(screen.getByRole('row', { name: nombre })).getAllByRole('cell').map((c) => c.textContent)

  it('sin descuento ni impuestos internos muestra un guion, y el IVA con coma decimal', () => {
    render(<TablaDeItemsDeSoloLectura items={[item({ porcentajeIva: 10.5 })]} />)

    expect(celdas(/Fideos 500g/).slice(5, 8)).toEqual(['—', '10,5 %', '—'])
  })

  it('el descuento se muestra como porcentaje de la línea y los impuestos internos como importe', () => {
    render(<TablaDeItemsDeSoloLectura items={[item({ descuento: 50, total: 950, impuestoInterno: 12 })]} />)

    expect(celdas(/Fideos 500g/).slice(5, 8)).toEqual(['5 %', '21 %', '$ 12,00'])
  })
})
