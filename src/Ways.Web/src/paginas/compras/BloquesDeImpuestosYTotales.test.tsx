import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BloqueDeImpuestos, BloqueDeTotales, claseDeImporteConSigno } from './BloquesDeImpuestosYTotales'

afterEach(cleanup)

const valorDe = (etiqueta: string) => screen.getByText(etiqueta, { selector: 'div' }).nextElementSibling as HTMLElement

describe('claseDeImporteConSigno', () => {
  it('solo un importe negativo va en el color de peligro', () => {
    expect(claseDeImporteConSigno(-0.01)).toBe('text-danger')
    expect(claseDeImporteConSigno(0)).toBe('')
    expect(claseDeImporteConSigno(10)).toBe('')
  })
})

describe('BloqueDeImpuestos', () => {
  it('es una región "Impuestos" que agrupa lo que recibe', () => {
    render(
      <BloqueDeImpuestos ivaTotal={210} impuestosInternos={0}>
        <table aria-label="Desglose de IVA" />
      </BloqueDeImpuestos>,
    )

    const bloque = screen.getByRole('region', { name: 'Impuestos' })
    expect(within(bloque).getByRole('table', { name: 'Desglose de IVA' })).toBeInTheDocument()
    expect(valorDe('IVA')).toHaveTextContent('$ 210,00')
  })

  it('sin discriminar IVA no hay fila de IVA, y los impuestos internos solo salen si no son cero', () => {
    render(<BloqueDeImpuestos ivaTotal={null} impuestosInternos={0} />)

    expect(screen.queryByText('IVA', { selector: 'div' })).not.toBeInTheDocument()
    expect(screen.queryByText('Impuestos internos')).not.toBeInTheDocument()
  })

  it('un IVA o un impuesto interno negativos van en el color de peligro', () => {
    render(<BloqueDeImpuestos ivaTotal={-42} impuestosInternos={-10} />)

    expect(valorDe('IVA')).toHaveClass('text-danger')
    expect(valorDe('Impuestos internos')).toHaveClass('text-danger')
  })

  it('un IVA positivo no va en el color de peligro', () => {
    render(<BloqueDeImpuestos ivaTotal={42} impuestosInternos={10} />)

    expect(valorDe('IVA')).not.toHaveClass('text-danger')
    expect(valorDe('Impuestos internos')).not.toHaveClass('text-danger')
  })
})

describe('BloqueDeTotales', () => {
  it('con etiquetaDeTotal el total lleva ese nombre y no el de comprobante ni el de nota', () => {
    render(<BloqueDeTotales subtotal={100} descuento={0} total={121} esNota etiquetaDeTotal="Total estimado" />)

    expect(valorDe('Total estimado')).toHaveTextContent('$ 121,00')
    expect(screen.queryByText('Total a favor (crédito)')).not.toBeInTheDocument()
    expect(screen.queryByText('Total', { selector: 'div' })).not.toBeInTheDocument()
  })

  it('es una región "Totales" con subtotal, descuento y total', () => {
    render(<BloqueDeTotales subtotal={1000} descuento={50} total={1155} />)

    const bloque = screen.getByRole('region', { name: 'Totales' })
    expect(within(bloque).getByText('Subtotal', { selector: 'div' })).toBeInTheDocument()
    expect(valorDe('Subtotal')).toHaveTextContent('$ 1.000,00')
    expect(valorDe('Descuento')).toHaveTextContent('$ 50,00')
    expect(valorDe('Total')).toHaveTextContent('$ 1.155,00')
  })

  it('con precios con IVA el subtotal lo dice, y una nota de crédito rotula el total a favor', () => {
    render(<BloqueDeTotales subtotal={1210} descuento={0} total={1210} conIva esNota />)

    expect(valorDe('Subtotal con IVA')).toHaveTextContent('$ 1.210,00')
    expect(valorDe('Total a favor (crédito)')).toHaveTextContent('$ 1.210,00')
  })

  it('los importes negativos van en el color de peligro y los positivos no', () => {
    render(<BloqueDeTotales subtotal={-500} descuento={0} total={-605} />)

    expect(valorDe('Subtotal')).toHaveClass('text-danger')
    expect(valorDe('Total')).toHaveClass('text-danger')
    expect(valorDe('Descuento')).not.toHaveClass('text-danger')
  })
})
