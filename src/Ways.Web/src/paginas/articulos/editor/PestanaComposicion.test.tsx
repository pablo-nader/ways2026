import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../../api/cliente'
import type { CandidatoAComponente, ComposicionDeArticulo } from '../../../api/composicion'
import { useComposicion } from '../composicion/useComposicion'
import { PestanaComposicion } from './PestanaComposicion'

const apiGetMock = vi.fn()

vi.mock('../../../api/cliente', () => ({
  api: { get: (...args: unknown[]) => apiGetMock(...(args as [string])), put: vi.fn() },
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

type Componente = ComposicionDeArticulo['componentes'][number]

function componente(idArticulo: number, nombre: string, extra: Partial<Componente> = {}): Componente {
  return {
    idArticulo,
    codigoInterno: String(1000 + idArticulo),
    nombre,
    unidadVenta: 'Unidad',
    activo: true,
    cantidad: 1,
    costoUnitario: 100,
    costo: 100,
    stock: 10,
    alcanzaPara: 10,
    ...extra,
  }
}

const RECETA: ComposicionDeArticulo = {
  idArticulo: 31,
  esCompuesto: true,
  componentes: [
    componente(1, 'Pebete', { costoUnitario: 320, stock: 38 }),
    componente(2, 'Jamón cocido', { unidadVenta: 'Peso', cantidad: 0.1, costoUnitario: 12400, stock: 2.35 }),
    componente(3, 'Mayonesa sobre', { cantidad: 2, costoUnitario: 95, stock: 140 }),
  ],
  conceptos: [{ nombre: 'Film', cantidad: 1, costoUnitario: 45, costo: 45 }],
  costoTotal: 1795,
  alcanzaPara: 23,
}

const CANDIDATOS: CandidatoAComponente[] = [
  { idArticulo: 1, codigoInterno: '1001', nombre: 'Pebete', unidadVenta: 'Unidad', activo: true, costoUnitario: 320, stock: 38 },
  { idArticulo: 8, codigoInterno: '3010', nombre: 'Tomate', unidadVenta: 'Peso', activo: true, costoUnitario: 2600, stock: 7.4 },
  { idArticulo: 9, codigoInterno: '4107', nombre: 'Servilleta', unidadVenta: 'Unidad', activo: true, costoUnitario: 12, stock: 900 },
]

const buscar = vi.fn<(texto: string) => Promise<CandidatoAComponente[]>>()

function Banco({ soloLectura = false, puedeActivar = true }: { soloLectura?: boolean; puedeActivar?: boolean }) {
  const composicion = useComposicion({ idArticulo: 31, idPuntoVenta: 2 })
  return (
    <PestanaComposicion
      composicion={composicion}
      buscarCandidatos={buscar}
      soloLectura={soloLectura}
      puedeActivar={puedeActivar}
      bloqueado={false}
    />
  )
}

async function abrir(receta: ComposicionDeArticulo = RECETA, props: { soloLectura?: boolean; puedeActivar?: boolean } = {}) {
  apiGetMock.mockResolvedValue(receta)
  render(<Banco {...props} />)
  await screen.findByRole('switch', { name: 'Artículo compuesto' })
}

const filas = () => within(screen.getByRole('table')).getAllByRole('row').slice(1, -1)
const nombres = () =>
  filas().map((f) => {
    const celda = within(f).getAllByRole('cell')[0]
    return celda.querySelector('input')?.value ?? celda.textContent
  })
const total = () => within(screen.getByRole('table')).getAllByRole('row').at(-1)!
const fila = (nombre: string) => filas()[nombres().indexOf(nombre)]
const buscador = () => screen.getByRole('combobox', { name: 'Agregar componente' })

beforeEach(() => {
  apiGetMock.mockReset()
  buscar.mockReset()
  buscar.mockResolvedValue(CANDIDATOS)
})

describe('PestanaComposicion — tabla', () => {
  it('pide la receta con el punto de venta y muestra cada renglón, el total y el que limita', async () => {
    await abrir()

    expect(apiGetMock).toHaveBeenCalledWith('/articulos/31/composicion?idPuntoVenta=2')
    expect(nombres()).toEqual(['Pebete', 'Jamón cocido', 'Mayonesa sobre', 'Film'])
    const jamon = within(fila('Jamón cocido')).getAllByRole('cell')
    expect(within(jamon[1]).getByRole('textbox')).toHaveValue('0,100')
    expect(jamon.slice(2, 6).map((c) => c.textContent)).toEqual(['$ 12.400,00', '$ 1.240,00', '2,350 kg', '23'])
    expect(within(jamon[5]).getByText('23')).toHaveClass('ws-ed-pildora-aviso')
    expect(within(fila('Pebete')).getByText('38')).not.toHaveClass('ws-ed-pildora-aviso')
    expect(within(fila('Film')).getAllByRole('cell').slice(4, 6).map((c) => c.textContent)).toEqual(['—', '—'])
    expect(within(total()).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Total', '', '', '$ 1.795,00', '', '23', ''])
  })

  it('cada columna de datos ordena y la de acciones no', async () => {
    await abrir()
    const encabezados = within(screen.getByRole('table')).getAllByRole('columnheader')

    expect(encabezados.map((th) => th.textContent)).toEqual([
      'Componente', 'Cantidad', 'Costo unitario', 'Costo', 'Stock', 'Alcanza para', 'Acciones',
    ])
    expect(within(encabezados[6]).queryByRole('button')).not.toBeInTheDocument()

    const ascendente: Record<string, string[]> = {
      Componente: ['Film', 'Jamón cocido', 'Mayonesa sobre', 'Pebete'],
      Cantidad: ['Jamón cocido', 'Pebete', 'Film', 'Mayonesa sobre'],
      'Costo unitario': ['Film', 'Mayonesa sobre', 'Pebete', 'Jamón cocido'],
      Costo: ['Film', 'Mayonesa sobre', 'Pebete', 'Jamón cocido'],
      Stock: ['Jamón cocido', 'Pebete', 'Mayonesa sobre', 'Film'],
      'Alcanza para': ['Jamón cocido', 'Pebete', 'Mayonesa sobre', 'Film'],
    }
    for (const [titulo, esperado] of Object.entries(ascendente)) {
      const th = within(screen.getByRole('table')).getByRole('columnheader', { name: titulo })
      await userEvent.click(within(th).getByRole('button'))
      expect(th).toHaveAttribute('aria-sort', 'ascending')
      expect(nombres()).toEqual(esperado)
    }
  })

  it('editar una cantidad recalcula en el momento y no mueve la fila ordenada', async () => {
    await abrir()
    await userEvent.click(screen.getByRole('button', { name: 'Cantidad' }))
    const antes = nombres()

    const entrada = screen.getByRole('textbox', { name: 'Cantidad de Pebete' })
    await userEvent.clear(entrada)
    expect(entrada).toHaveAttribute('aria-invalid', 'true')
    expect(within(total()).getAllByRole('cell')[3]).toHaveTextContent('—')
    await userEvent.type(entrada, '3')

    expect(nombres()).toEqual(antes)
    expect(entrada).toHaveFocus()
    expect(within(fila('Pebete')).getAllByRole('cell')[3]).toHaveTextContent('$ 960,00')
    expect(within(total()).getAllByRole('cell')[3]).toHaveTextContent('$ 2.435,00')
    expect(within(total()).getAllByRole('cell')[5]).toHaveTextContent('12')
  })

  it('agrega un concepto con nombre y costo editables y quita renglones', async () => {
    await abrir()
    await userEvent.click(screen.getByRole('button', { name: 'Agregar concepto' }))

    const nuevo = screen.getByRole('textbox', { name: 'Concepto 2' })
    await userEvent.type(nuevo, 'Bolsa')
    await userEvent.type(screen.getByRole('textbox', { name: 'Costo unitario de Bolsa' }), '5,5')
    expect(within(total()).getAllByRole('cell')[3]).toHaveTextContent('$ 1.800,50')

    await userEvent.click(screen.getByRole('button', { name: 'Quitar Jamón cocido' }))
    expect(nombres()).toEqual(['Pebete', 'Mayonesa sobre', 'Film', 'Bolsa'])
    expect(within(total()).getAllByRole('cell')[5]).toHaveTextContent('38')
  })

  it('cada concepto tiene sus propias etiquetas y marca como inválido lo que falta', async () => {
    await abrir()
    await userEvent.click(screen.getByRole('button', { name: 'Agregar concepto' }))
    await userEvent.click(screen.getByRole('button', { name: 'Agregar concepto' }))

    const segundo = screen.getByRole('textbox', { name: 'Concepto 2' })
    expect(segundo).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('textbox', { name: 'Concepto 1' })).not.toHaveAttribute('aria-invalid')
    expect(screen.getByRole('textbox', { name: 'Costo unitario de concepto 2' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('textbox', { name: 'Costo unitario de concepto 3' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quitar concepto 3' })).toBeInTheDocument()

    await userEvent.type(segundo, 'Bolsa')
    expect(segundo).not.toHaveAttribute('aria-invalid')
  })

  it('con los costos ocultos muestra guiones en los importes', async () => {
    await abrir(
      {
        ...RECETA,
        componentes: RECETA.componentes.map((c) => ({ ...c, costoUnitario: null, costo: null })),
        conceptos: [{ nombre: 'Film', cantidad: 1, costoUnitario: null, costo: null }],
        costoTotal: null,
      },
      { soloLectura: true },
    )

    expect(within(fila('Pebete')).getAllByRole('cell').slice(2, 4).map((c) => c.textContent)).toEqual(['—', '—'])
    expect(within(total()).getAllByRole('cell')[3]).toHaveTextContent('—')
    expect(screen.getByRole('switch', { name: 'Artículo compuesto' })).toBeDisabled()
    expect(screen.queryByRole('combobox', { name: 'Agregar componente' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Quitar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Cantidad de Pebete' })).toBeDisabled()
  })

  it('el interruptor apagado oculta la receta y al volver a prenderlo la conserva', async () => {
    await abrir()
    const interruptor = screen.getByRole('switch', { name: 'Artículo compuesto' })

    await userEvent.click(interruptor)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    await userEvent.click(interruptor)
    expect(nombres()).toHaveLength(4)
  })

  it('un artículo que no puede ser compuesto no deja prender el interruptor', async () => {
    await abrir({ ...RECETA, esCompuesto: false, componentes: [], conceptos: [] }, { puedeActivar: false })

    expect(screen.getByRole('switch', { name: 'Artículo compuesto' })).toBeDisabled()
  })

  it('si la lectura falla muestra el mensaje del servidor y permite reintentar', async () => {
    apiGetMock.mockRejectedValueOnce(new ErrorApi(500, 'error', 'Se rompió la lectura.'))
    render(<Banco />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Se rompió la lectura.')
    apiGetMock.mockResolvedValue(RECETA)
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('switch', { name: 'Artículo compuesto' })).toBeChecked()
  })
})

describe('PestanaComposicion — buscador de componentes', () => {
  it('al enfocar lista los candidatos con costo, stock y el ya agregado al final sin poder elegirse', async () => {
    await abrir()
    await userEvent.click(buscador())

    const opciones = await screen.findAllByRole('option')
    expect(opciones.map((o) => o.textContent)).toEqual([
      'Tomate3010$ 2.600,00 / kgStock 7,400 kg',
      'Servilleta4107$ 12,00 / unStock 900 un',
      'Pebete1001Ya agregadoStock 38 un',
    ])
    expect(opciones[2]).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(opciones[2])
    expect(filas()).toHaveLength(4)
  })

  it('las flechas mueven la opción activa, Enter la agrega y no pasa de las disponibles', async () => {
    await abrir()
    await userEvent.click(buscador())
    await screen.findAllByRole('option')

    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('option', { name: /Servilleta/ })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{Enter}')

    expect(nombres()).toContain('Servilleta')
    expect(screen.getByRole('textbox', { name: 'Cantidad de Servilleta' })).toHaveValue('1')
    expect(buscador()).toHaveValue('')
    await waitFor(() => expect(screen.getByRole('option', { name: /Servilleta/ })).toHaveTextContent('Ya agregado'))
  })

  it('las flechas traen a la vista la opción activa', async () => {
    const desplazadas: string[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      desplazadas.push(this.textContent ?? '')
    }
    try {
      await abrir()
      await userEvent.click(buscador())
      await screen.findAllByRole('option')
      // El scroll de la opción inicial sale de un efecto que puede correr después de que la lista ya está en pantalla.
      await waitFor(() => expect(desplazadas).not.toHaveLength(0))
      desplazadas.length = 0

      await userEvent.keyboard('{ArrowDown}')
      expect(desplazadas).toHaveLength(1)
      expect(desplazadas[0]).toContain('Servilleta')

      await userEvent.keyboard('{ArrowUp}')
      expect(desplazadas).toHaveLength(2)
      expect(desplazadas[1]).toContain('Tomate')
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('manda lo tipeado, avisa sin resultados y Escape cierra la lista', async () => {
    await abrir()
    buscar.mockResolvedValue([])
    await userEvent.type(buscador(), 'zzz')

    expect(await screen.findByRole('status')).toHaveTextContent('Sin resultados')
    expect(buscar).toHaveBeenLastCalledWith('zzz')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('una respuesta superada no pisa a la del texto actual', async () => {
    await abrir()
    let soltar: (c: CandidatoAComponente[]) => void = () => {}
    buscar.mockImplementationOnce(() => new Promise((resolver) => (soltar = resolver)))
    await userEvent.type(buscador(), 'tom')
    await waitFor(() => expect(buscar).toHaveBeenCalledTimes(1))

    buscar.mockResolvedValue([CANDIDATOS[2]])
    await userEvent.type(buscador(), 'x')
    expect(await screen.findByRole('option', { name: /Servilleta/ })).toBeInTheDocument()

    await act(async () => soltar(CANDIDATOS))
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })

  it('el rechazo de la búsqueda muestra el mensaje del servidor', async () => {
    await abrir()
    buscar.mockRejectedValue(new ErrorApi(403, 'prohibido', 'No tenés permiso.'))
    await userEvent.click(buscador())

    expect(await screen.findByRole('status')).toHaveTextContent('No tenés permiso.')
  })
})
