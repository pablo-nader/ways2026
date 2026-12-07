import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../api/cliente'
import { rangoDeLosUltimosSieteDias, type GrupoDeFaltantes } from '../api/faltantes'
import { Toaster } from '../toasts/Toaster'
import { Faltantes } from './Faltantes'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/cliente')>()),
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}))

function grupo(sobrescribir: Partial<GrupoDeFaltantes> = {}): GrupoDeFaltantes {
  return {
    idEmpresa: 3,
    idArticulo: 5,
    codigo: '1187',
    descripcion: 'Fernet Branca 1 L',
    pedidos: 4,
    ultimoPedido: new Date(2026, 11, 7, 10, 42).toISOString(),
    puntosDeVenta: ['PV 1', 'PV 2'],
    observaciones: ['Pidió dos', 'Para el sábado'],
    pendiente: true,
    ...sobrescribir,
  }
}

const textoLibre = grupo({
  idArticulo: null,
  codigo: null,
  descripcion: 'Almendras',
  pedidos: 2,
  observaciones: [],
  puntosDeVenta: ['PV 1'],
})

let grupos: GrupoDeFaltantes[]

function pedidosDeListado(): string[] {
  return apiGetMock.mock.calls.map((c) => c[0] as string).filter((ruta) => ruta.startsWith('/faltantes?'))
}

async function renderPantalla() {
  render(
    <>
      <Faltantes />
      <Toaster />
    </>,
  )
  await screen.findByText('Fernet Branca 1 L')
}

function nombres() {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((fila) => within(fila).getAllByRole('cell')[0].textContent)
}

beforeEach(() => {
  grupos = [grupo(), textoLibre]
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPostMock.mockResolvedValue({ marcados: 1 })
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/puntos-venta') return Promise.resolve([{ id: 7, nombre: 'Mostrador central' }])
    return Promise.resolve({ grupos })
  })
})

describe('rangoDeLosUltimosSieteDias', () => {
  it('va de siete días atrás a hoy, cruzando el mes', () => {
    expect(rangoDeLosUltimosSieteDias(new Date(2026, 11, 3, 23, 30))).toEqual({ desde: '2026-11-26', hasta: '2026-12-03' })
  })
})

describe('Faltantes (back office)', () => {
  it('pide los pendientes de los últimos siete días y arma filas y pie', async () => {
    await renderPantalla()

    const { desde, hasta } = rangoDeLosUltimosSieteDias()
    expect(pedidosDeListado()).toEqual([`/faltantes?desde=${desde}&hasta=${hasta}&estado=pendientes`])
    expect(screen.getByText('Stock')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Faltantes' })).toBeInTheDocument()
    expect(screen.getByText('Pidió dos · Para el sábado')).toBeInTheDocument()
    expect(screen.getByText('PV 1, PV 2')).toBeInTheDocument()
    expect(screen.getByText('Texto libre')).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.getAllByText('07/12 10:42')).toHaveLength(2)
    expect(screen.getByText('2 artículos pendientes · 6 pedidos')).toBeInTheDocument()
  })

  it('manda punto de venta, estado y búsqueda', async () => {
    await renderPantalla()
    await screen.findByRole('option', { name: 'Mostrador central' })

    await userEvent.selectOptions(screen.getByLabelText('Punto de venta'), '7')
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'todos')
    await userEvent.type(screen.getByLabelText('Buscar'), 'fer')

    await waitFor(() => expect(pedidosDeListado().at(-1)).toMatch(/&idPuntoVenta=7&estado=todos&buscar=fer$/))
  })

  it('todas las columnas de datos se ordenan; la de acciones no', async () => {
    await renderPantalla()

    const encabezados = screen.getAllByRole('columnheader').filter((th) => th.textContent !== 'Acciones')
    expect(encabezados.map((th) => th.textContent)).toEqual([
      'Artículo',
      'Pedidos',
      'Último pedido',
      'Puntos de venta',
      'Observaciones',
      'Estado',
    ])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()

    await userEvent.click(within(encabezados[1]).getByRole('button'))
    expect(encabezados[1]).toHaveAttribute('aria-sort', 'ascending')
    expect(nombres()).toEqual(['AlmendrasTexto libre', 'Fernet Branca 1 L1187'])
  })

  it('"Marcar repuesto" manda el artículo, o el texto si no lo tiene, y relee', async () => {
    await renderPantalla()
    const botones = screen.getAllByRole('button', { name: 'Marcar repuesto' })

    await userEvent.click(botones[0])
    expect(apiPostMock).toHaveBeenLastCalledWith('/faltantes/repuesto', { idEmpresa: 3, idArticulo: 5 })
    await waitFor(() => expect(pedidosDeListado()).toHaveLength(2))

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Marcar repuesto' })[1]).toBeEnabled())
    await userEvent.click(screen.getAllByRole('button', { name: 'Marcar repuesto' })[1])
    expect(apiPostMock).toHaveBeenLastCalledWith('/faltantes/repuesto', { idEmpresa: 3, texto: 'Almendras' })
  })

  it('dos clics en el mismo tick escriben una sola vez y bloquean todas las filas', async () => {
    apiPostMock.mockReturnValue(new Promise(() => {}))
    await renderPantalla()
    const [primero, segundo] = screen.getAllByRole('button', { name: 'Marcar repuesto' })

    act(() => {
      primero.click()
      primero.click()
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(segundo).toBeDisabled()
  })

  it('un rechazo avisa y no relee', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'error', 'No se puede.'))
    await renderPantalla()

    await userEvent.click(screen.getAllByRole('button', { name: 'Marcar repuesto' })[0])

    expect(await screen.findByText('No se puede.')).toBeInTheDocument()
    expect(pedidosDeListado()).toHaveLength(1)
  })

  it('si la relectura falla no presenta la escritura como fallida', async () => {
    await renderPantalla()
    apiGetMock.mockRejectedValue(new ErrorApi(500, 'error', 'Caído.'))

    await userEvent.click(screen.getAllByRole('button', { name: 'Marcar repuesto' })[0])

    expect(await screen.findByText('Se marcó como repuesto, pero no se pudo actualizar la lista.')).toBeInTheDocument()
  })

  it('un grupo repuesto no ofrece la acción', async () => {
    grupos = [grupo({ pendiente: false, pedidos: 1 })]
    await renderPantalla()

    expect(screen.getByText('Repuesto')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Marcar repuesto' })).not.toBeInTheDocument()
    expect(screen.getByText('0 artículos pendientes · 1 pedido')).toBeInTheDocument()
  })
})
