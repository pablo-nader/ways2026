import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lineaDeCompraVacia, normalizarFilas, type LineaDeCompraFormulario } from '../../api/lineaDeCompra'
import type { AlicuotaIvaListado } from '../../api/tipos'
import { GrillaDeItemsDeCompra } from './GrillaDeItemsDeCompra'

// La variante "orden" de la grilla: el importe es el costo estimado sin IVA, sin lote ni impuestos internos.

const apiGetMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: { get: (...args: unknown[]) => apiGetMock(...(args as [string])), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  ErrorApi: class ErrorApiMock extends Error {},
}))

const ALICUOTAS: AlicuotaIvaListado[] = [{ id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true }]

function Arnes({ inicial, variante }: { inicial: LineaDeCompraFormulario[]; variante?: 'orden' }) {
  const [lineas, setLineas] = useState(() => normalizarFilas(inicial, 99))
  return (
    <GrillaDeItemsDeCompra
      variante={variante}
      lineas={lineas}
      alicuotas={ALICUOTAS}
      disabled={false}
      discriminaIva
      preciosFinales={false}
      porcentajePorAlicuota={{ 3: 21 }}
      idProveedor={4}
      puedeCrearArticulos
      marcarFaltantes
      cambiosDeProveedor={0}
      onCambio={(clave, cambios) => setLineas((prev) => normalizarFilas(prev.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)), 100))}
      onQuitar={(clave) => setLineas((prev) => normalizarFilas(prev.filter((l) => l.clave !== clave), 100))}
    />
  )
}

const conLote: LineaDeCompraFormulario = {
  ...lineaDeCompraVacia(1),
  idArticulo: 10,
  descripcion: 'Leche',
  cantidad: '2',
  importe: null,
  idAlicuotaIva: 3,
  controlaLote: true,
  actualizaCosto: false,
}

beforeEach(() => apiGetMock.mockReset())
afterEach(cleanup)

describe('GrillaDeItemsDeCompra — variante orden', () => {
  it('nombra la tabla y las columnas de la orden, sin impuestos internos', () => {
    render(<Arnes inicial={[]} variante="orden" />)

    const tabla = screen.getByRole('table', { name: 'Items de la orden de compra' })
    const encabezados = within(tabla).getAllByRole('columnheader').map((c) => c.textContent)
    expect(encabezados).toEqual(['Código', 'Detalle', 'UM', 'Cantidad', 'Costo estimado', 'Desc. %', 'IVA', 'Total', 'Quitar'])
    expect(within(tabla).getByLabelText('Costo estimado, línea 1')).toBeInTheDocument()
    expect(within(tabla).queryByLabelText(/Imp\. internos/)).not.toBeInTheDocument()
  })

  it('un artículo que controla lote no pide lote ni vencimiento, ni avisa que no actualiza el costo', () => {
    render(<Arnes inicial={[conLote]} variante="orden" />)

    expect(screen.queryByLabelText(/Código de lote/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Fecha de vencimiento/)).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'No actualiza el costo del artículo' })).not.toBeInTheDocument()
  })

  it('una fila sin costo no se marca incompleta ni muestra total', () => {
    render(<Arnes inicial={[conLote]} variante="orden" />)

    const fila = screen.getByRole('table').querySelector('tr[data-fila="1"]') as HTMLElement
    expect(fila).not.toHaveClass('table-warning')
    expect(within(fila).getByLabelText('Costo estimado, línea 1')).not.toBeInvalid()
    expect(fila.querySelector('[data-celda="total"]')).toHaveTextContent('')
  })

  it('una fila con cantidad negativa se marca inválida', async () => {
    render(<Arnes inicial={[{ ...conLote, cantidad: '-2' }]} variante="orden" />)

    const fila = screen.getByRole('table').querySelector('tr[data-fila="1"]') as HTMLElement
    expect(fila).toHaveClass('table-warning')
    expect(within(fila).getByLabelText('Cantidad, línea 1')).toBeInvalid()
  })

  it('un concepto con descripción lleva su chip y el "+"; un artículo no', async () => {
    const usuario = userEvent.setup()
    render(<Arnes inicial={[conLote]} variante="orden" />)

    const filas = () => Array.from(screen.getByRole('table').querySelectorAll<HTMLElement>('tr[data-fila]'))
    expect(within(filas()[0]).queryByText('Concepto')).not.toBeInTheDocument()
    await usuario.type(within(filas()[1]).getByLabelText('Detalle, línea 2'), 'Flete')
    expect(within(filas()[1]).getByText('Concepto')).toBeInTheDocument()
    expect(within(filas()[1]).getByRole('button', { name: 'Crear artículo, línea 2' })).toBeInTheDocument()
  })
})

describe('GrillaDeItemsDeCompra — sin variante (compra)', () => {
  it('conserva su tabla, sus columnas y el aviso del lote', () => {
    render(<Arnes inicial={[conLote]} />)

    const tabla = screen.getByRole('table', { name: 'Items de la compra' })
    expect(within(tabla).getAllByRole('columnheader').map((c) => c.textContent)).toContain('Imp. internos')
    expect(within(tabla).getByLabelText('Código de lote, línea 1')).toBeInTheDocument()
    expect(within(tabla).getByLabelText('Importe, línea 1')).toBeInTheDocument()
  })
})
