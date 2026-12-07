import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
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

  })

  it('cada columna ordena por su propio dato', async () => {
    const dia = (n: number) => new Date(2026, 11, n, 10, 0).toISOString()
    const fila = (descripcion: string, idArticulo: number, resto: Partial<GrupoDeFaltantes>) =>
      grupo({ descripcion, idArticulo, codigo: null, ...resto })
    grupos = [
      fila('Cacao', 3, { pedidos: 1, ultimoPedido: dia(2), puntosDeVenta: ['PV 2'], observaciones: ['c'] }),
      fila('Banana', 2, { pedidos: 9, ultimoPedido: dia(1), puntosDeVenta: ['PV 3'], observaciones: ['a'], pendiente: false }),
      fila('Almendras', 1, { pedidos: 5, ultimoPedido: dia(3), puntosDeVenta: ['PV 1'], observaciones: ['b'] }),
    ]
    render(<Faltantes />)
    await screen.findByText('Cacao')

    for (const [columna, esperado] of [
      ['Artículo', ['Almendras', 'Banana', 'Cacao']],
      ['Pedidos', ['Cacao', 'Almendras', 'Banana']],
      ['Último pedido', ['Banana', 'Cacao', 'Almendras']],
      ['Puntos de venta', ['Almendras', 'Cacao', 'Banana']],
      ['Observaciones', ['Banana', 'Almendras', 'Cacao']],
      ['Estado', ['Cacao', 'Almendras', 'Banana']],
    ] as const) {
      const th = screen.getByRole('columnheader', { name: new RegExp(`^${columna}`) })
      await userEvent.click(within(th).getByRole('button'))
      expect(th).toHaveAttribute('aria-sort', 'ascending')
      expect(nombres()).toEqual(esperado)
    }
  })

  function diferida() {
    let resolver: (valor: unknown) => void = () => {}
    let rechazar: (error: unknown) => void = () => {}
    const promesa = new Promise<unknown>((ok, no) => {
      resolver = ok
      rechazar = no
    })
    return { promesa, resolver, rechazar }
  }

  /** El listado de "todos" queda en manos del test; el resto sigue como siempre. */
  function retenerTodos() {
    const retenida = diferida()
    const normal = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) => (ruta.endsWith('estado=todos') ? retenida.promesa : normal(ruta)))
    return retenida
  }

  it('una lectura vieja que llega tarde no reemplaza a la vigente', async () => {
    await renderPantalla()
    const vieja = retenerTodos()

    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'todos')
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'repuestos')
    await screen.findByText('Fernet Branca 1 L')
    await act(async () => vieja.resolver({ grupos: [grupo({ descripcion: 'Vieja' })] }))

    expect(screen.getByText('Fernet Branca 1 L')).toBeInTheDocument()
    expect(screen.queryByText('Vieja')).not.toBeInTheDocument()
  })

  it('la relectura posterior a la escritura usa los filtros vigentes, no los del clic', async () => {
    const escritura = diferida()
    apiPostMock.mockReturnValue(escritura.promesa)
    await renderPantalla()

    await userEvent.click(screen.getAllByRole('button', { name: 'Marcar repuesto' })[0])
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'todos')
    await screen.findByText('Fernet Branca 1 L')
    await act(async () => escritura.resolver({ marcados: 1 }))

    expect(pedidosDeListado()).toHaveLength(3)
    expect(pedidosDeListado().at(-1)).toMatch(/estado=todos$/)
    expect(screen.getByText('Fernet Branca 1 L')).toBeInTheDocument()
  })

  it('una relectura ya reemplazada que falla no avisa nada', async () => {
    const relectura = diferida()
    await renderPantalla()
    apiGetMock.mockReturnValueOnce(relectura.promesa)

    await userEvent.click(screen.getAllByRole('button', { name: 'Marcar repuesto' })[0])
    await waitFor(() => expect(pedidosDeListado()).toHaveLength(2))
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'todos')
    await screen.findByText('Fernet Branca 1 L')
    await act(async () => relectura.rechazar(new ErrorApi(500, 'error', 'Caído.')))

    expect(screen.queryByText('Se marcó como repuesto, pero no se pudo actualizar la lista.')).not.toBeInTheDocument()
  })

  it('"Reintentar" quita el error anterior y muestra la carga mientras tanto', async () => {
    const normal = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) =>
      ruta === '/puntos-venta' ? normal(ruta) : Promise.reject(new ErrorApi(500, 'error', 'Caído.')),
    )
    render(<Faltantes />)
    await screen.findByText('Caído.')
    const reintento = diferida()
    apiGetMock.mockImplementation(() => reintento.promesa)

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(screen.queryByText('Caído.')).not.toBeInTheDocument()
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    await act(async () => reintento.resolver({ grupos }))
    expect(screen.getByText('Fernet Branca 1 L')).toBeInTheDocument()
  })

  it.each([
    ['un 404', new ErrorApi(404, 'no_encontrado', 'No hay faltantes.'), 'No hay faltantes.'],
    ['un 500', new ErrorApi(500, 'error', 'Caído.'), 'Caído.'],
    ['un fallo de red', new ErrorDeRed(new TypeError('x')), 'No se pudo marcar como repuesto.'],
  ])('ante %s al marcar avisa y relee', async (_, error, aviso) => {
    apiPostMock.mockRejectedValue(error)
    await renderPantalla()

    await userEvent.click(screen.getAllByRole('button', { name: 'Marcar repuesto' })[0])

    expect(await screen.findByText(aviso)).toBeInTheDocument()
    await waitFor(() => expect(pedidosDeListado()).toHaveLength(2))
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
