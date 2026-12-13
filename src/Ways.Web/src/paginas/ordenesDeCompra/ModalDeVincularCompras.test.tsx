import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import type { CompraVinculableAOrden } from '../../api/tipos'
import { ModalDeVincularCompras } from './ModalDeVincularCompras'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../../api/cliente', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/cliente')>()),
  api: { get: (...args: unknown[]) => apiGetMock(...args), post: (...args: unknown[]) => apiPostMock(...args) },
}))

/** Cada columna ordena distinto: comprobante 1-2-3, fecha 3-1-2, estado 2-3-1 y total 1-3-2, así un encabezado mal cableado falla. */
function comprasConOrdenesDistintas(): CompraVinculableAOrden[] {
  return [
    { id: 71, numeroExterno: '0001', tipoComprobante: 'FA', fechaComprobante: '2026-08-09', estado: 'Confirmada', total: 100 },
    { id: 72, numeroExterno: '0002', tipoComprobante: 'FA', fechaComprobante: '2026-08-10', estado: 'Borrador', total: 300 },
    { id: 73, numeroExterno: '0003', tipoComprobante: 'FA', fechaComprobante: '2026-08-08', estado: 'Confirmada', total: 200 },
  ]
}

function renderModal(totalDeLaOrden: number | null = 450) {
  const onCerrar = vi.fn()
  const onVinculada = vi.fn()
  const onOrdenVieja = vi.fn()
  render(
    <ModalDeVincularCompras
      idOrden={5}
      numero="12"
      totalDeLaOrden={totalDeLaOrden}
      onCerrar={onCerrar}
      onVinculada={onVinculada}
      onOrdenVieja={onOrdenVieja}
    />,
  )
  return { onCerrar, onVinculada, onOrdenVieja }
}

const comprobantes = () =>
  within(within(screen.getByRole('dialog')).getAllByRole('rowgroup')[1])
    .getAllByRole('row')
    .map((f) => within(f).getAllByRole('cell')[0].textContent)

async function elegir(usuario: ReturnType<typeof userEvent.setup>, etiqueta: string) {
  await usuario.click(await screen.findByRole('checkbox', { name: `Elegir la compra ${etiqueta}` }))
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiGetMock.mockResolvedValue(comprasConOrdenesDistintas())
})

describe('ModalDeVincularCompras', () => {
  it('lista las vinculables de la orden con comprobante, fecha, estado y total', async () => {
    renderModal()

    await screen.findByText('FA 0001')
    expect(apiGetMock).toHaveBeenCalledWith('/ordenes-compra/5/compras-vinculables')
    const celdas = within(screen.getAllByRole('row')[1]).getAllByRole('cell').map((c) => c.textContent)
    expect(celdas.slice(0, 4)).toEqual(['FA 0001', '09/08/2026', 'Confirmada', '$ 100,00'])
  })

  it('todo encabezado de dato es ordenable y solo la columna de acciones queda afuera', async () => {
    renderModal()
    await screen.findByText('FA 0001')

    const encabezados = screen.getAllByRole('columnheader').filter((th) => th.textContent !== 'Acciones')
    expect(encabezados.map((th) => th.textContent)).toEqual(['Comprobante', 'Fecha', 'Estado', 'Total'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()
  })

  it.each([
    ['Comprobante', ['FA 0001', 'FA 0002', 'FA 0003'], ['FA 0003', 'FA 0002', 'FA 0001']],
    ['Fecha', ['FA 0003', 'FA 0001', 'FA 0002'], ['FA 0002', 'FA 0001', 'FA 0003']],
    // Solo hay dos estados: las dos confirmadas empatan y conservan el orden de la lista.
    ['Estado', ['FA 0002', 'FA 0001', 'FA 0003'], ['FA 0001', 'FA 0003', 'FA 0002']],
    ['Total', ['FA 0001', 'FA 0003', 'FA 0002'], ['FA 0002', 'FA 0003', 'FA 0001']],
  ])('cada columna ordena con su propio criterio: %s', async (titulo, esperadoAscendente, esperadoDescendente) => {
    const usuario = userEvent.setup()
    renderModal()
    await screen.findByText('FA 0001')

    const encabezado = within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(`^${titulo}`) })
    await usuario.click(encabezado)
    expect(comprobantes()).toEqual(esperadoAscendente)
    expect(encabezado.closest('th')).toHaveAttribute('aria-sort', 'ascending')
    await usuario.click(encabezado)
    expect(comprobantes()).toEqual(esperadoDescendente)
  })

  it('"Vincular" espera a que se elija una compra y manda las elegidas, ordenadas por id, en idsCompra', async () => {
    apiPostMock.mockResolvedValue({ idOrdenCompra: 5, idsCompra: [71, 72], estadoDeLaOrden: 'pendiente' })
    const usuario = userEvent.setup()
    const { onVinculada } = renderModal()
    await screen.findByText('FA 0002')
    expect(screen.getByRole('button', { name: 'Vincular' })).toBeDisabled()

    await elegir(usuario, 'FA 0002')
    await elegir(usuario, 'FA 0001')
    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    await waitFor(() => expect(onVinculada).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/ordenes-compra/5/vincular-compras', { idsCompra: [71, 72] })
    expect(onVinculada).toHaveBeenCalledWith({ idOrdenCompra: 5, idsCompra: [71, 72], estadoDeLaOrden: 'pendiente' })
  })

  it('el título nombra la orden y cada fila tiene su casilla', async () => {
    renderModal()

    expect(await screen.findByRole('dialog', { name: 'Vincular compras a la orden 12' })).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  })

  it('el pie suma las elegidas en decimales exactos y muestra el total de la orden', async () => {
    apiGetMock.mockResolvedValue([
      { id: 71, numeroExterno: '0001', tipoComprobante: 'FA', fechaComprobante: '2026-08-09', estado: 'Confirmada', total: 0.1 },
      { id: 72, numeroExterno: '0002', tipoComprobante: 'FA', fechaComprobante: '2026-08-10', estado: 'Confirmada', total: 0.2 },
      { id: 73, numeroExterno: '0003', tipoComprobante: 'FA', fechaComprobante: '2026-08-08', estado: 'Confirmada', total: 450 },
    ])
    const usuario = userEvent.setup()
    renderModal(450.3)
    await screen.findByText('FA 0001')
    const pie = () => within(screen.getByRole('dialog')).getAllByRole('row').slice(-2)
    expect(within(pie()[0]).getByText('Elegidas')).toBeInTheDocument()
    expect(within(pie()[0]).getAllByRole('cell')[0]).toHaveTextContent('$ 0,00')

    await elegir(usuario, 'FA 0001')
    await elegir(usuario, 'FA 0002')
    expect(within(pie()[0]).getAllByRole('cell')[0]).toHaveTextContent('$ 0,30')
    await elegir(usuario, 'FA 0003')
    expect(within(pie()[0]).getAllByRole('cell')[0]).toHaveTextContent('$ 450,30')
    expect(within(pie()[1]).getByText('Total de la orden')).toBeInTheDocument()
    expect(within(pie()[1]).getAllByRole('cell')[0]).toHaveTextContent('$ 450,30')
  })

  it('sin total de la orden el pie solo muestra lo elegido', async () => {
    renderModal(null)
    await screen.findByText('FA 0001')

    expect(screen.getByText('Elegidas')).toBeInTheDocument()
    expect(screen.queryByText('Total de la orden')).not.toBeInTheDocument()
  })

  it('un clic en cualquier parte de la fila alterna la compra una sola vez, también sobre la casilla', async () => {
    const usuario = userEvent.setup()
    renderModal()
    await screen.findByText('FA 0002')
    const casilla = screen.getByRole('checkbox', { name: 'Elegir la compra FA 0002' })

    await usuario.click(screen.getByText('FA 0002'))
    expect(casilla).toBeChecked()
    await usuario.click(casilla)
    expect(casilla).not.toBeChecked()
    await usuario.click(casilla)
    expect(casilla).toBeChecked()
    await usuario.click(screen.getByText('Borrador'))
    expect(casilla).not.toBeChecked()
  })

  it('una relectura conserva solo las elegidas que siguen en la lista y manda esas', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'compra_ya_vinculada', 'La compra ya está ligada a otra orden.'))
    apiPostMock.mockResolvedValueOnce({ idOrdenCompra: 5, idsCompra: [71], estadoDeLaOrden: 'parcial' })
    const usuario = userEvent.setup()
    renderModal()
    await screen.findByText('FA 0002')
    await elegir(usuario, 'FA 0001')
    await elegir(usuario, 'FA 0002')
    apiGetMock.mockResolvedValue(comprasConOrdenesDistintas().filter((c) => c.id !== 72))

    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))
    await waitFor(() => expect(screen.queryByText('FA 0002')).not.toBeInTheDocument())

    expect(screen.getByRole('checkbox', { name: 'Elegir la compra FA 0001' })).toBeChecked()
    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))
    expect(apiPostMock).toHaveBeenLastCalledWith('/ordenes-compra/5/vincular-compras', { idsCompra: [71] })
  })

  it('mientras vincula, un clic en la fila no cambia lo elegido', async () => {
    apiPostMock.mockImplementation(() => new Promise(() => {}))
    const usuario = userEvent.setup()
    renderModal()
    await screen.findByText('FA 0002')
    await elegir(usuario, 'FA 0002')
    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    await usuario.click(screen.getByText('FA 0001'))

    expect(screen.getByRole('checkbox', { name: 'Elegir la compra FA 0001' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Elegir la compra FA 0002' })).toBeChecked()
  })

  it('un rechazo muestra el mensaje del servidor, relee la lista y deja el modal abierto', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'compra_ya_vinculada', 'La compra ya está ligada a otra orden.'))
    const usuario = userEvent.setup()
    const { onVinculada, onCerrar } = renderModal()
    await screen.findByText('FA 0002')
    await elegir(usuario, 'FA 0002')
    apiGetMock.mockResolvedValue(comprasConOrdenesDistintas().filter((c) => c.id !== 72))

    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    expect(await screen.findByText('La compra ya está ligada a otra orden.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('FA 0002')).not.toBeInTheDocument())
    expect(apiGetMock).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Vincular' })).toBeDisabled()
    expect(onVinculada).not.toHaveBeenCalled()
    expect(onCerrar).not.toHaveBeenCalled()
  })

  it('un rechazo que envejece la orden avisa a la pantalla para que relea su listado', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'orden_compra_anulada', 'La orden está anulada.'))
    const usuario = userEvent.setup()
    const { onOrdenVieja } = renderModal()
    await elegir(usuario, 'FA 0002')

    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    await screen.findByText('La orden está anulada.')
    expect(onOrdenVieja).toHaveBeenCalledTimes(1)
  })

  it('si la relectura tras un rechazo falla, las filas viejas desaparecen y no se puede volver a vincular', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'compra_ya_vinculada', 'La compra ya está ligada a otra orden.'))
    const usuario = userEvent.setup()
    renderModal()
    await elegir(usuario, 'FA 0002')
    apiGetMock.mockRejectedValue(new Error('caída'))

    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    await screen.findByText('No se pudieron cargar las compras para vincular.')
    expect(screen.queryByText('FA 0002')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Vincular' })).toBeDisabled()
  })

  it('un 400 de validación muestra el mensaje y no relee la lista', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'proveedor_no_coincide_con_la_orden', 'El proveedor no coincide con la orden.'))
    const usuario = userEvent.setup()
    renderModal()
    await screen.findByText('FA 0002')
    await elegir(usuario, 'FA 0002')

    await usuario.click(screen.getByRole('button', { name: 'Vincular' }))

    expect(await screen.findByText('El proveedor no coincide con la orden.')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenCalledTimes(1)
  })

  it('dos clics en el mismo instante vinculan una sola vez y el modal queda inerte mientras tanto', async () => {
    let resolver: (v: unknown) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolver = resolve)))
    const usuario = userEvent.setup()
    const { onVinculada } = renderModal()
    await screen.findByText('FA 0002')
    await elegir(usuario, 'FA 0002')
    const vincular = screen.getByRole('button', { name: 'Vincular' })

    act(() => {
      fireEvent.click(vincular)
      fireEvent.click(vincular)
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Vinculando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    for (const casilla of screen.getAllByRole('checkbox')) expect(casilla).toBeDisabled()
    await act(async () => {
      resolver({ idOrdenCompra: 5, idsCompra: [72], estadoDeLaOrden: 'recibida' })
    })
    expect(onVinculada).toHaveBeenCalledTimes(1)
  })

  it('sin compras vinculables muestra el estado vacío', async () => {
    apiGetMock.mockResolvedValue([])
    renderModal()

    expect(await screen.findByText('No hay compras para vincular.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Vincular' })).toBeDisabled()
  })

  it('un fallo de lectura se muestra dentro del modal', async () => {
    apiGetMock.mockRejectedValue(new Error('caída'))
    renderModal()

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar las compras para vincular.')
  })

  it('una lectura vieja no pisa a la más nueva', async () => {
    let resolverViejo: (v: unknown) => void = () => {}
    apiGetMock.mockReturnValueOnce(new Promise((resolve) => (resolverViejo = resolve)))
    const { rerender } = render(<ModalDeVincularCompras idOrden={5} numero="12" totalDeLaOrden={null} onCerrar={vi.fn()} onVinculada={vi.fn()} />)
    apiGetMock.mockResolvedValue([comprasConOrdenesDistintas()[2]])
    rerender(<ModalDeVincularCompras idOrden={6} numero="13" totalDeLaOrden={null} onCerrar={vi.fn()} onVinculada={vi.fn()} />)
    await screen.findByText('FA 0003')

    await act(async () => {
      resolverViejo(comprasConOrdenesDistintas())
    })

    expect(screen.getByText('FA 0003')).toBeInTheDocument()
    expect(screen.queryByText('FA 0001')).not.toBeInTheDocument()
  })
})
