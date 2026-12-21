import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../api/cliente'
import { COLUMNAS_ORDENABLES_DE_PROPUESTAS, type PropuestaDeAsistente } from '../api/propuestasAsistente'
import { Toaster } from '../toasts/Toaster'
import { PropuestasAsistente } from './PropuestasAsistente'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/cliente')>()),
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}))

function propuesta(sobrescribir: Partial<PropuestaDeAsistente> = {}): PropuestaDeAsistente {
  return {
    id: 5,
    tipo: 'ajuste_de_stock',
    resumen: 'Ajustar +3 de Cola 2L',
    estado: 'pendiente',
    idUsuarioAutor: 4,
    nombreAutor: 'conector',
    creadaEl: '2026-12-20T15:00:00Z',
    venceEl: '2026-12-27T15:00:00Z',
    idUsuarioResolvio: null,
    resueltaEl: null,
    idEntidadResultante: null,
    payload: { idPuntoVenta: 1, idArticulo: 9, cantidad: 3, observaciones: 'Rotura' },
    ...sobrescribir,
  }
}

const confirmada = propuesta({ id: 6, resumen: 'Ajustar -1 de Yerba', estado: 'confirmada', resueltaEl: '2026-12-20T16:00:00Z' })

let items: PropuestaDeAsistente[]
let detalles: Record<number, PropuestaDeAsistente | ErrorApi>

function Ubicacion() {
  const { search } = useLocation()

  return <output data-testid="busqueda">{search}</output>
}

async function renderizar(ruta = '/asistente/propuestas') {
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route
          path="/asistente/propuestas"
          element={
            <>
              <PropuestasAsistente />
              <Toaster />
              <Ubicacion />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findAllByText('Ajustar +3 de Cola 2L')
}

function consultas(): URLSearchParams[] {
  return apiGetMock.mock.calls
    .map((c) => c[0] as string)
    .filter((ruta) => ruta.startsWith('/propuestas-asistente?'))
    .map((ruta) => new URLSearchParams(ruta.split('?')[1]))
}

function ultimaConsulta() {
  return consultas().at(-1) as URLSearchParams
}

function filaDe(texto: string) {
  return screen.getByText(texto).closest('tr') as HTMLElement
}

beforeEach(() => {
  items = [propuesta(), confirmada]
  detalles = {}
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPostMock.mockResolvedValue(propuesta({ estado: 'confirmada' }))
  apiGetMock.mockImplementation((ruta: string) => {
    const detalle = /^\/propuestas-asistente\/(\d+)$/.exec(ruta)
    if (detalle) {
      const valor = detalles[Number(detalle[1])] ?? items.find((p) => p.id === Number(detalle[1]))
      return valor instanceof ErrorApi || valor === undefined ? Promise.reject(valor) : Promise.resolve(valor)
    }
    return Promise.resolve({ items, total: items.length, pagina: 1, limite: 25 })
  })
})

describe('PropuestasAsistente: grilla', () => {
  it('arranca filtrando las pendientes y pide la página con limite', async () => {
    await renderizar()

    const consulta = consultas()[0]
    expect(consulta.get('estado')).toBe('pendiente')
    expect(consulta.get('pagina')).toBe('1')
    expect(consulta.get('limite')).toBe('25')
    expect(consulta.has('tamanio')).toBe(false)
  })

  it('muestra fecha, tipo, resumen, autor, estado y vencimiento de cada fila', async () => {
    await renderizar()

    const celdas = within(filaDe('Ajustar +3 de Cola 2L')).getAllByRole('cell')
    expect(celdas[1]).toHaveTextContent('Ajuste de stock')
    expect(celdas[3]).toHaveTextContent('conector')
    expect(celdas[4]).toHaveTextContent('Pendiente')
  })

  it('Confirmar y Descartar solo aparecen en las pendientes', async () => {
    await renderizar()

    expect(within(filaDe('Ajustar +3 de Cola 2L')).getByRole('button', { name: 'Confirmar la propuesta 5' })).toBeInTheDocument()
    expect(within(filaDe('Ajustar +3 de Cola 2L')).getByRole('button', { name: 'Descartar la propuesta 5' })).toBeInTheDocument()
    expect(within(filaDe('Ajustar -1 de Yerba')).queryByRole('button', { name: /Confirmar|Descartar/ })).toBeNull()
  })

  it('las columnas que el servidor ordena tienen botón; Autor (sin orden en el servidor) y Acciones no', async () => {
    await renderizar()

    const encabezados = within(screen.getAllByRole('row')[0]).getAllByRole('columnheader')
    const conBoton = encabezados.filter((th) => within(th).queryByRole('button') !== null).map((th) => th.textContent)
    const sinBoton = encabezados.filter((th) => within(th).queryByRole('button') === null).map((th) => th.textContent)

    expect(conBoton).toEqual(['Fecha', 'Tipo', 'Resumen', 'Estado', 'Vence'])
    expect(sinBoton).toEqual(['Autor', 'Acciones'])
  })

  const columnas: [string, string][] = [
    ['creada', 'Fecha'],
    ['tipo', 'Tipo'],
    ['resumen', 'Resumen'],
    ['estado', 'Estado'],
    ['vence', 'Vence'],
  ]

  it('las columnas ordenables cubren las claves que el servidor sabe ordenar', () => {
    expect(columnas.map(([clave]) => clave).sort()).toEqual([...COLUMNAS_ORDENABLES_DE_PROPUESTAS].sort())
  })

  it.each(columnas)('%s: cada encabezado ordena por su propio dato, descendente y luego sin orden', async (clave, titulo) => {
    await renderizar()
    const boton = () => screen.getByRole('button', { name: titulo })

    await userEvent.click(boton())
    await waitFor(() => expect(ultimaConsulta().get('orden')).toBe(clave))
    expect(ultimaConsulta().get('direccion')).toBe('ascendente')

    await userEvent.click(boton())
    await waitFor(() => expect(ultimaConsulta().get('direccion')).toBe('descendente'))
    expect(ultimaConsulta().get('orden')).toBe(clave)

    await userEvent.click(boton())
    await waitFor(() => expect(ultimaConsulta().has('orden')).toBe(false))
  })

  it('el filtro de tipo y el de estado viajan al servidor; "Todos" quita el estado', async () => {
    await renderizar()

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por tipo'), 'ajuste_de_stock')
    await waitFor(() => expect(ultimaConsulta().get('tipo')).toBe('ajuste_de_stock'))

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'vencida')
    await waitFor(() => expect(ultimaConsulta().get('estado')).toBe('vencida'))

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), '')
    await waitFor(() => expect(ultimaConsulta().has('estado')).toBe(false))
  })

  it('el filtro de resumen viaja al servidor después de la demora', async () => {
    await renderizar()

    await userEvent.type(screen.getByLabelText('Filtrar por resumen'), 'cola')

    await waitFor(() => expect(ultimaConsulta().get('resumen')).toBe('cola'))
  })

  it('Limpiar vuelve a las pendientes sin tipo ni resumen', async () => {
    await renderizar()
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'descartada')
    await waitFor(() => expect(ultimaConsulta().get('estado')).toBe('descartada'))

    await userEvent.click(within(screen.getAllByRole('row')[1]).getByRole('button'))

    await waitFor(() => expect(ultimaConsulta().get('estado')).toBe('pendiente'))
  })
})

describe('PropuestasAsistente: confirmar y descartar', () => {
  it('Confirmar pide confirmación, confirma una vez y recarga la grilla', async () => {
    await renderizar()
    const antes = consultas().length

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    expect(apiPostMock).not.toHaveBeenCalled()
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/propuestas-asistente/5/confirmacion'))
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Propuesta confirmada.')).toBeInTheDocument()
    await waitFor(() => expect(consultas().length).toBeGreaterThan(antes))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('Descartar usa la ruta de descarte', async () => {
    await renderizar()

    await userEvent.click(screen.getByRole('button', { name: 'Descartar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Descartar' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/propuestas-asistente/5/descarte'))
    expect(await screen.findByText('Propuesta descartada.')).toBeInTheDocument()
  })

  it('Cancelar la confirmación no escribe nada', async () => {
    await renderizar()

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(apiPostMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('un doble clic en Confirmar escribe una sola vez', async () => {
    await renderizar()

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.dblClick(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalled())
    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })

  it('mientras la escritura está en vuelo queda inerte toda la pantalla', async () => {
    let resolver: (valor: PropuestaDeAsistente) => void = () => {}
    apiPostMock.mockReturnValue(new Promise<PropuestaDeAsistente>((r) => (resolver = r)))
    await renderizar()

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(within(dialogo).getByRole('button', { name: 'Confirmando…' })).toBeDisabled())
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar la propuesta 5' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Ver la propuesta 5' })).toBeDisabled()
    expect(screen.getByLabelText('Filtrar por estado')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()

    resolver(propuesta({ estado: 'confirmada' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('un 409 muestra el mensaje del servidor, deja abierta la confirmación y recarga la grilla', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'propuesta_no_pendiente', 'La propuesta ya fue resuelta por otra persona.'))
    await renderizar()
    const antes = consultas().length

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    expect(await within(dialogo).findByText('La propuesta ya fue resuelta por otra persona.')).toBeInTheDocument()
    await waitFor(() => expect(consultas().length).toBeGreaterThan(antes))
    expect(within(dialogo).getByRole('button', { name: 'Confirmar' })).toBeEnabled()
  })

  it('un 404 muestra el mensaje del servidor', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(404, 'no_encontrado', 'No existe la propuesta 5.'))
    await renderizar()

    await userEvent.click(screen.getByRole('button', { name: 'Descartar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Descartar' }))

    expect(await within(dialogo).findByText('No existe la propuesta 5.')).toBeInTheDocument()
  })

  it('un rechazo de validación no recarga la grilla: la propuesta sigue pendiente', async () => {
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'stock_insuficiente', 'No hay stock suficiente.'))
    await renderizar()
    const antes = consultas().length

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    expect(await within(dialogo).findByText('No hay stock suficiente.')).toBeInTheDocument()
    expect(consultas()).toHaveLength(antes)
  })
})

describe('PropuestasAsistente: detalle por ?id=', () => {
  it('?id=5 abre el detalle con el resumen y el payload como pares etiqueta/valor', async () => {
    await renderizar('/asistente/propuestas?id=5')

    const detalle = await screen.findByRole('dialog', { name: 'Propuesta 5' })
    expect(apiGetMock).toHaveBeenCalledWith('/propuestas-asistente/5')
    await within(detalle).findByText('Id articulo')
    const datos = within(detalle).getByLabelText('Datos de la propuesta')
    expect(within(datos).getByText('Id punto venta').nextElementSibling).toHaveTextContent('1')
    expect(within(datos).getByText('Cantidad').nextElementSibling).toHaveTextContent('3')
    expect(within(datos).getByText('Observaciones').nextElementSibling).toHaveTextContent('Rotura')
    expect(within(detalle).getByText('Autor').nextElementSibling).toHaveTextContent('conector')
  })

  it('Ver abre el detalle y cerrarlo saca el parámetro de la URL', async () => {
    await renderizar()

    await userEvent.click(screen.getByRole('button', { name: 'Ver la propuesta 5' }))
    const detalle = await screen.findByRole('dialog', { name: 'Propuesta 5' })
    expect(screen.getByTestId('busqueda')).toHaveTextContent('?id=5')

    await userEvent.click(within(detalle).getAllByRole('button', { name: 'Cerrar' }).at(-1) as HTMLElement)

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Propuesta 5' })).toBeNull())
    expect(screen.getByTestId('busqueda').textContent).toBe('')
  })

  it('un id que el servidor no encuentra muestra su mensaje', async () => {
    detalles[99] = new ErrorApi(404, 'no_encontrado', 'No existe la propuesta 99.')
    await renderizar('/asistente/propuestas?id=99')

    expect(await screen.findByText('No existe la propuesta 99.')).toBeInTheDocument()
  })

  it('un id que no es un número no abre el detalle ni lo pide', async () => {
    await renderizar('/asistente/propuestas?id=abc')

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(apiGetMock.mock.calls.some((c) => /^\/propuestas-asistente\/\d+$/.test(c[0] as string))).toBe(false)
  })

  it('una propuesta ya resuelta no ofrece Confirmar ni Descartar en el detalle', async () => {
    await renderizar('/asistente/propuestas?id=6')

    const detalle = await screen.findByRole('dialog', { name: 'Propuesta 6' })
    await within(detalle).findByText('Confirmada')
    expect(within(detalle).queryByRole('button', { name: /Confirmar|Descartar/ })).toBeNull()
  })

  it('confirmar desde el detalle usa la misma confirmación y vuelve a leer el detalle', async () => {
    await renderizar('/asistente/propuestas?id=5')
    const detalle = await screen.findByRole('dialog', { name: 'Propuesta 5' })
    await within(detalle).findByText('Id articulo')
    const lecturasDelDetalle = () => apiGetMock.mock.calls.filter((c) => c[0] === '/propuestas-asistente/5').length
    const antes = lecturasDelDetalle()

    await userEvent.click(within(detalle).getByRole('button', { name: 'Confirmar la propuesta 5' }))
    const dialogo = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/propuestas-asistente/5/confirmacion'))
    await waitFor(() => expect(lecturasDelDetalle()).toBeGreaterThan(antes))
  })
})
