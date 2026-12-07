import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BloqueDeImpuestos, BloqueDeTotales, claseDeImporteConSigno } from './BloquesDeImpuestosYTotales'

afterEach(cleanup)

const valorDe = (etiqueta: string) => screen.getByText(etiqueta, { selector: 'span' }).nextElementSibling as HTMLElement

const etiquetas = () =>
  [...screen.getByRole('region', { name: 'Totales' }).querySelectorAll('div > span:first-child')].map((e) => e.textContent)

describe('claseDeImporteConSigno', () => {
  it('solo un importe negativo va en el color de peligro', () => {
    expect(claseDeImporteConSigno(-0.01)).toBe('text-danger')
    expect(claseDeImporteConSigno(0)).toBe('')
    expect(claseDeImporteConSigno(10)).toBe('')
  })
})

describe('BloqueDeImpuestos', () => {
  it('es una región "Impuestos" que solo muestra lo que recibe', () => {
    render(
      <BloqueDeImpuestos>
        <table aria-label="Desglose de IVA" />
      </BloqueDeImpuestos>,
    )

    const bloque = screen.getByRole('region', { name: 'Impuestos' })
    expect(within(bloque).getByRole('table', { name: 'Desglose de IVA' })).toBeInTheDocument()
    expect(bloque).toHaveTextContent(/^Impuestos$/)
  })
})

describe('BloqueDeTotales', () => {
  it('lista subtotal, descuentos, neto, IVA, impuestos internos, percepciones y total, en ese orden', () => {
    render(<BloqueDeTotales subtotal={1000} descuento={50} iva={199.5} impuestosInternos={10} total={1189.5} />)

    expect(etiquetas()).toEqual(['Subtotal', 'Descuentos', 'Neto', 'IVA', 'Impuestos internos', 'Percepciones', 'Total'])
    expect(valorDe('Subtotal')).toHaveTextContent('$ 1.000,00')
    expect(valorDe('Descuentos')).toHaveTextContent('-$ 50,00')
    expect(valorDe('Neto')).toHaveTextContent('$ 950,00')
    expect(valorDe('IVA')).toHaveTextContent('$ 199,50')
    expect(valorDe('Impuestos internos')).toHaveTextContent('$ 10,00')
    expect(valorDe('Percepciones')).toHaveTextContent('$ 30,00')
    expect(valorDe('Total')).toHaveTextContent('$ 1.189,50')
    expect(screen.queryByText('Pagado')).not.toBeInTheDocument()
  })

  it('sin discriminar IVA ni tener impuestos internos o percepciones esas filas no salen', () => {
    render(<BloqueDeTotales subtotal={100} descuento={0} iva={null} total={100} />)

    expect(etiquetas()).toEqual(['Subtotal', 'Descuentos', 'Neto', 'Total'])
    expect(valorDe('Descuentos')).toHaveTextContent('$ 0,00')
    expect(valorDe('Descuentos')).not.toHaveTextContent('-')
  })

  it('con precios con IVA el subtotal lo dice y el neto le quita el IVA; una nota de crédito rotula el total a favor', () => {
    render(<BloqueDeTotales subtotal={1210} descuento={0} iva={210} total={1210} conIva esNota />)

    expect(valorDe('Subtotal con IVA')).toHaveTextContent('$ 1.210,00')
    expect(valorDe('Neto')).toHaveTextContent('$ 1.000,00')
    expect(screen.queryByText('Percepciones')).not.toBeInTheDocument()
    expect(valorDe('Total a favor (crédito)')).toHaveTextContent('$ 1.210,00')
  })

  it('con etiquetaDeTotal el total lleva ese nombre y no el de comprobante ni el de nota', () => {
    render(<BloqueDeTotales subtotal={100} descuento={0} iva={21} total={121} esNota etiquetaDeTotal="Total estimado" />)

    expect(valorDe('Total estimado')).toHaveTextContent('$ 121,00')
    expect(screen.queryByText('Total a favor (crédito)')).not.toBeInTheDocument()
    expect(screen.queryByText('Total', { selector: 'span' })).not.toBeInTheDocument()
  })

  it('con pago muestra Pagado y Pendiente dentro del bloque, y el pendiente en el color de advertencia', () => {
    render(<BloqueDeTotales subtotal={100} descuento={0} iva={null} total={100} pago={{ pagado: 40, pendiente: 60 }} />)

    const bloque = screen.getByRole('region', { name: 'Totales' })
    expect(within(bloque).getByText('Pagado').nextElementSibling).toHaveTextContent('$ 40,00')
    expect(within(bloque).getByText('Pendiente').nextElementSibling).toHaveTextContent('$ 60,00')
    expect(within(bloque).getByText('Pendiente').parentElement).toHaveClass('text-warning-emphasis')
  })

  it('sin nada pendiente no usa el color de advertencia', () => {
    render(<BloqueDeTotales subtotal={100} descuento={0} iva={null} total={100} pago={{ pagado: 100, pendiente: 0 }} />)

    expect(screen.getByText('Pendiente').parentElement).not.toHaveClass('text-warning-emphasis')
  })

  it('los importes negativos van en el color de peligro y los positivos no', () => {
    render(<BloqueDeTotales subtotal={-500} descuento={0} iva={null} total={-500} />)

    expect(valorDe('Subtotal')).toHaveClass('text-danger')
    expect(valorDe('Total')).toHaveClass('text-danger')
    expect(valorDe('Descuentos')).not.toHaveClass('text-danger')
  })
})
