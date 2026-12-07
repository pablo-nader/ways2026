import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Proveedores } from './Proveedores'
import { PuntoVentaContext } from '../puntoVenta/PuntoVentaContext'
import { Toaster } from '../toasts/Toaster'
import type { PuntoVentaListado } from '../api/tipos'
import type { PaginaDeProveedores, ProveedorDeGrilla } from '../api/proveedores'

const apiGetMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: vi.fn(),
    put: vi.fn(),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
  },
  ErrorApi: class ErrorApiMock extends Error {},
}))

function proveedorFixture(sobrescribir: Partial<ProveedorDeGrilla> = {}): ProveedorDeGrilla {
  return {
    id: 1,
    razonSocial: 'Proveedor Uno SA',
    nombreFantasia: null,
    cuit: null,
    idCondicionFiscal: 1,
    domicilio: null,
    telefono: null,
    email: null,
    vendedor: null,
    celularVendedor: null,
    supervisor: null,
    celularSupervisor: null,
    margen: null,
    observaciones: null,
    activo: true,
    idEmpresa: null,
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
    saldo: 0,
    pedidos: { cualquierDia: true, demoraDias: 1, dias: [] },
    enUso: false,
    ...sobrescribir,
  }
}

/** El listado con el que abre la grilla: solo los activos. */
const LISTADO = '/proveedores?activo=true'
const RAZON = 'Filtrar por razón social o nombre de fantasía'

function paginaDeLaRuta(ruta: string, items: ProveedorDeGrilla[], total: number): PaginaDeProveedores {
  const parametros = new URLSearchParams(ruta.split('?')[1] ?? '')

  return {
    items,
    total,
    pagina: Number(parametros.get('pagina') ?? 1),
    tamanio: Number(parametros.get('tamanio') ?? 25),
    totalDebo: 0,
    totalAFavor: 0,
  }
}

type Pendiente = { ruta: string; resolver: (pagina: PaginaDeProveedores) => void; rechazar: (e: Error) => void }

function lecturasBase(ruta: string) {
  if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([])

  return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
}

function responder(total = 1, items: ProveedorDeGrilla[] = [proveedorFixture()]) {
  apiGetMock.mockImplementation((ruta: string) =>
    ruta.startsWith('/proveedores') ? Promise.resolve(paginaDeLaRuta(ruta, items, total)) : lecturasBase(ruta),
  )
}

/** Listado cuyas respuestas, salvo la primera, se resuelven a mano por pedido para ordenar las llegadas. */
function responderADemanda(inicial: ProveedorDeGrilla[]) {
  const pendientes: Pendiente[] = []
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === LISTADO) return Promise.resolve(paginaDeLaRuta(ruta, inicial, inicial.length))
    if (ruta.startsWith('/proveedores')) {
      return new Promise<PaginaDeProveedores>((resolver, rechazar) => pendientes.push({ ruta, resolver, rechazar }))
    }

    return lecturasBase(ruta)
  })

  return pendientes
}

function rutasDelListado() {
  return apiGetMock.mock.calls.map(([ruta]) => String(ruta)).filter((r) => r.startsWith('/proveedores'))
}

function pantalla(idPuntoVenta: number | null) {
  const sesion =
    idPuntoVenta === null
      ? null
      : { puntosVenta: [], puntoVenta: { id: idPuntoVenta } as PuntoVentaListado, elegir: () => {}, recargar: async () => {} }

  return (
    <MemoryRouter>
      <PuntoVentaContext.Provider value={sesion}>
        <Proveedores />
        <Toaster />
      </PuntoVentaContext.Provider>
    </MemoryRouter>
  )
}

function renderProveedores(idPuntoVenta: number | null = null) {
  return render(pantalla(idPuntoVenta))
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiDeleteMock.mockReset()
})

describe('Proveedores — orden en el servidor', () => {
  it('un clic en un encabezado pide el listado ordenado desde la página 1; el tercero vuelve al orden de siempre', async () => {
    const usuario = userEvent.setup()
    responder(60)
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe('/proveedores?activo=true&pagina=2'))

    await usuario.click(screen.getByRole('button', { name: 'Margen' }))

    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=margen&direccion=ascendente`))
    expect(screen.getByRole('columnheader', { name: 'Margen' })).toHaveAttribute('aria-sort', 'ascending')

    await usuario.click(screen.getByRole('button', { name: 'Margen' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=margen&direccion=descendente`))
    expect(screen.getByRole('columnheader', { name: 'Margen' })).toHaveAttribute('aria-sort', 'descending')

    await usuario.click(screen.getByRole('button', { name: 'Margen' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(LISTADO))
    expect(screen.getByRole('columnheader', { name: 'Margen' })).toHaveAttribute('aria-sort', 'none')
    expect(screen.getByRole('columnheader', { name: 'Proveedor' })).toHaveAttribute('aria-sort', 'ascending')
  })

  it('al entrar marca Proveedor ascendente sin pedir orden, y es la única columna activa', async () => {
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    expect(rutasDelListado()).toEqual([LISTADO])
    expect(screen.getAllByRole('columnheader').map((th) => th.getAttribute('aria-sort'))).toEqual(
      ['ascending', 'none', 'none', 'none', 'none', 'none', null],
    )
  })

  it('desde el orden de siempre, Proveedor pasa a descendente y el segundo clic vuelve a él', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    const encabezado = () => screen.getByRole('columnheader', { name: 'Proveedor' })

    await usuario.click(screen.getByRole('button', { name: 'Proveedor' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=razonSocial&direccion=descendente`))
    expect(encabezado()).toHaveAttribute('aria-sort', 'descending')

    await usuario.click(screen.getByRole('button', { name: 'Proveedor' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(LISTADO))
    expect(encabezado()).toHaveAttribute('aria-sort', 'ascending')
  })

  it.each([
    ['Proveedor', 'razonSocial', 'descendente', 'descending'],
    ['CUIT', 'cuit', 'ascendente', 'ascending'],
    ['Pedido → entrega', 'pedido', 'ascendente', 'ascending'],
    ['Margen', 'margen', 'ascendente', 'ascending'],
    ['Saldo', 'saldo', 'ascendente', 'ascending'],
    ['Estado', 'estado', 'ascendente', 'ascending'],
  ])('el encabezado %s ordena por la clave %s del servidor', async (titulo, clave, direccion, ariaSort) => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(screen.getByRole('button', { name: titulo }))

    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=${clave}&direccion=${direccion}`))
    expect(screen.getByRole('columnheader', { name: titulo })).toHaveAttribute('aria-sort', ariaSort)
  })

  it('todas las columnas menos Acciones son ordenables, y son las del prototipo', async () => {
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    const encabezados = screen.getAllByRole('columnheader')

    expect(encabezados.map((th) => th.textContent)).toEqual(
      ['Proveedor', 'CUIT', 'Pedido → entrega', 'Margen', 'Saldo', 'Estado', 'Acciones'],
    )
    for (const th of encabezados.slice(0, -1)) expect(within(th).getByRole('button')).toBeInTheDocument()
    expect(within(encabezados[6]).queryByRole('button')).toBeNull()
  })

  /** El servidor ordena Estado por su etiqueta (`OrdenDeProveedores`: Activo antes que Inactivo en ascendente): si la
   * pantalla cambiara los textos, el orden que dice mostrar dejaría de ser el que ve. */
  it('las etiquetas de estado de las filas son Activo e Inactivo', async () => {
    responder(2, [proveedorFixture(), proveedorFixture({ id: 2, razonSocial: 'Proveedor Dos SA', activo: false })])
    renderProveedores()
    await screen.findByText('Proveedor Dos SA')

    expect(screen.getAllByText(/^(Activo|Inactivo)$/, { selector: '.badge' }).map((b) => b.textContent)).toEqual([
      'Activo',
      'Inactivo',
    ])
  })

  it('una consulta que falla deja la tabla sin filas bajo el encabezado que pidió, y los filtros montados', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    const filtro = screen.getByLabelText(RAZON)
    apiGetMock.mockImplementation((ruta: string) =>
      ruta.startsWith('/proveedores') ? Promise.reject(new Error('caído')) : Promise.resolve([]),
    )

    await usuario.click(screen.getByRole('button', { name: 'Proveedor' }))

    expect(await screen.findByText('No se pudieron cargar los proveedores.')).toBeInTheDocument()
    expect(screen.queryByText('Proveedor Uno SA')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Siguiente' })).toBeNull()
    expect(screen.getByRole('columnheader', { name: 'Proveedor' })).toHaveAttribute('aria-sort', 'descending')
    expect(screen.getByLabelText(RAZON)).toBe(filtro)
  })
})

describe('Proveedores — filtros por columna en el servidor', () => {
  it('un texto espera la demora y se pide una sola vez por ráfaga', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    const antes = rutasDelListado().length

    await usuario.type(screen.getByLabelText(RAZON), 'uno')

    expect(rutasDelListado()).toHaveLength(antes)
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe('/proveedores?razonSocial=uno&activo=true'))
    expect(rutasDelListado()).toHaveLength(antes + 1)
  })

  it('un selector se aplica en el acto, sin pasar por la demora', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Inactivos')

    expect(rutasDelListado().at(-1)).toBe('/proveedores?activo=false')
  })

  it.each([
    [RAZON, 'uno', 'razonSocial=uno&activo=true'],
    ['Filtrar por CUIT', '30-7', 'cuitContiene=30-7&activo=true'],
  ])('el texto de "%s" manda su parámetro', async (etiqueta, texto, esperado) => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.type(screen.getByLabelText(etiqueta), texto)

    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`/proveedores?${esperado}`))
  })

  it.each([
    ['Filtrar por día de pedido', 'Miércoles', 'diaPedido=3&activo=true'],
    ['Filtrar por saldo', 'Les debo', 'saldo=debo&activo=true'],
    ['Filtrar por saldo', 'A favor', 'saldo=a_favor&activo=true'],
    ['Filtrar por saldo', 'En cero', 'saldo=en_cero&activo=true'],
  ])('%s = %s manda su parámetro en el acto', async (etiqueta, opcion, esperado) => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.selectOptions(screen.getByLabelText(etiqueta), opcion)

    expect(rutasDelListado().at(-1)).toBe(`/proveedores?${esperado}`)
  })

  it('el estado abre en Activos y "Todos" saca el parámetro', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    expect(screen.getByLabelText('Filtrar por estado')).toHaveDisplayValue('Activos')
    expect(rutasDelListado()).toEqual([LISTADO])

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Todos')

    expect(rutasDelListado().at(-1)).toBe('/proveedores')
  })

  it.each([
    ['Se pide hoy', '/proveedores?diaPedido=hoy&activo=true&idPuntoVenta=11'],
    ['Lunes', '/proveedores?diaPedido=1&activo=true'],
  ])('con punto de venta de sesión, "%s" lo manda solo si hace falta para saber qué día es', async (opcion, esperada) => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores(11)
    await screen.findByText('Proveedor Uno SA')

    await usuario.selectOptions(screen.getByLabelText('Filtrar por día de pedido'), opcion)

    expect(rutasDelListado().at(-1)).toBe(esperada)
  })

  it('cambiar de punto de venta vuelve a pedir solo con "Se pide hoy"', async () => {
    const usuario = userEvent.setup()
    responder()
    const { rerender } = renderProveedores(11)
    await screen.findByText('Proveedor Uno SA')

    rerender(pantalla(12))
    expect(rutasDelListado()).toEqual([LISTADO])

    await usuario.selectOptions(screen.getByLabelText('Filtrar por día de pedido'), 'Se pide hoy')
    rerender(pantalla(13))

    await waitFor(() => expect(rutasDelListado().at(-1)).toBe('/proveedores?diaPedido=hoy&activo=true&idPuntoVenta=13'))
  })

  it('cambiar un filtro vuelve a la página 1 y conserva el orden', async () => {
    const usuario = userEvent.setup()
    responder(60)
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Margen' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=margen&direccion=ascendente`))
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=margen&direccion=ascendente&pagina=2`))

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Todos')

    expect(rutasDelListado().at(-1)).toBe('/proveedores?orden=margen&direccion=ascendente')
  })

  it('el filtro conserva el foco y lo escrito cuando llega el listado', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    const filtro = screen.getByLabelText(RAZON)

    await usuario.type(filtro, 'un')
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe('/proveedores?razonSocial=un&activo=true'))
    await screen.findByText('Proveedor Uno SA')

    expect(screen.getByLabelText(RAZON)).toBe(filtro)
    expect(filtro).toHaveFocus()
    expect(filtro).toHaveValue('un')
  })

  it('Limpiar vuelve a los filtros iniciales (solo activos), conserva el orden y vuelve a pedir', async () => {
    const usuario = userEvent.setup()
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Proveedor' }))
    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Inactivos')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por saldo'), 'Les debo')

    await usuario.click(screen.getByRole('button', { name: 'Limpiar' }))

    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&orden=razonSocial&direccion=descendente`))
    expect(screen.getByLabelText('Filtrar por estado')).toHaveDisplayValue('Activos')
    expect(screen.getByLabelText('Filtrar por saldo')).toHaveDisplayValue('Todos')
  })

  it('una respuesta tardía de una consulta anterior no pisa a la vigente ni apaga su estado de carga', async () => {
    const usuario = userEvent.setup()
    const pendientes = responderADemanda([proveedorFixture()])
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Todos')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Inactivos')
    expect(pendientes.map((p) => p.ruta)).toEqual(['/proveedores', '/proveedores?activo=false'])
    const cuerpo = screen.getAllByRole('rowgroup')[1]

    await act(async () =>
      pendientes[0].resolver(paginaDeLaRuta(pendientes[0].ruta, [proveedorFixture({ id: 8, razonSocial: 'Primero' })], 1)),
    )

    expect(cuerpo).toHaveStyle({ opacity: '0.6' })
    expect(screen.queryByText('Primero')).toBeNull()

    await act(async () =>
      pendientes[1].resolver(paginaDeLaRuta(pendientes[1].ruta, [proveedorFixture({ id: 9, razonSocial: 'Segundo' })], 1)),
    )

    expect(screen.getByText('Segundo')).toBeInTheDocument()
    expect(cuerpo).not.toHaveStyle({ opacity: '0.6' })
  })

  it('una lectura que falla después de otra más nueva no deja su error', async () => {
    const usuario = userEvent.setup()
    const pendientes = responderADemanda([proveedorFixture()])
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Todos')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Inactivos')

    await act(async () =>
      pendientes[1].resolver(paginaDeLaRuta(pendientes[1].ruta, [proveedorFixture({ id: 9, razonSocial: 'Segundo' })], 1)),
    )
    await act(async () => pendientes[0].rechazar(new Error('tarde')))

    expect(screen.queryByText('No se pudieron cargar los proveedores.')).toBeNull()
    expect(screen.getByText('Segundo')).toBeInTheDocument()
  })
})

describe('Proveedores — paginación en el servidor', () => {
  it('muestra la página y mueve la consulta con Anterior y Siguiente', async () => {
    const usuario = userEvent.setup()
    responder(60)
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()

    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&pagina=2`))
    expect(await screen.findByText('Página 2 de 3')).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    expect(await screen.findByText('Página 3 de 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()

    await usuario.click(screen.getByRole('button', { name: 'Anterior' }))
    await waitFor(() => expect(rutasDelListado().at(-1)).toBe(`${LISTADO}&pagina=2`))
  })

  it('con una sola página no ofrece Anterior ni Siguiente', async () => {
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    expect(screen.getByText('Página 1 de 1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Anterior' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Siguiente' })).toBeNull()
  })

  it('con una página fuera de rango pide la última válida en vez de mostrar una página vacía', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === LISTADO) {
        return Promise.resolve({ items: [], total: 50, pagina: 3, tamanio: 25, totalDebo: 0, totalAFavor: 0 } satisfies PaginaDeProveedores)
      }
      if (ruta.startsWith('/proveedores')) return Promise.resolve(paginaDeLaRuta(ruta, [proveedorFixture()], 50))

      return Promise.resolve([])
    })

    renderProveedores()

    expect(await screen.findByText('Página 2 de 2')).toBeInTheDocument()
    expect(rutasDelListado()).toEqual([LISTADO, `${LISTADO}&pagina=2`])
  })

  it('tras una baja que vacía la última página recarga la última válida', async () => {
    const usuario = userEvent.setup()
    const otro = proveedorFixture({ id: 2, razonSocial: 'Proveedor Dos SA' })
    let total = 26
    apiDeleteMock.mockImplementation(() => {
      total = 25

      return Promise.resolve()
    })
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/proveedores')) return Promise.resolve([])
      const pagina = Number(new URLSearchParams(ruta.split('?')[1] ?? '').get('pagina') ?? 1)

      return Promise.resolve({
        items: pagina === 1 ? [otro] : [proveedorFixture()],
        total,
        pagina,
        tamanio: 25,
        totalDebo: 0,
        totalAFavor: 0,
      } satisfies PaginaDeProveedores)
    })
    renderProveedores()
    await screen.findByText('Proveedor Dos SA')
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(within(screen.getByRole('row', { name: /Proveedor Uno SA/ })).getByRole('button', { name: 'Eliminar Proveedor Uno SA' }))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))

    expect(await screen.findByText('Página 1 de 1')).toBeInTheDocument()
    expect(rutasDelListado().at(-1)).toBe(LISTADO)
  })
})

describe('Proveedores — los controles del padrón durante una escritura o una confirmación', () => {
  it('con la confirmación de baja abierta los filtros y el pager quedan inertes', async () => {
    const usuario = userEvent.setup()
    responder(60)
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(screen.getByRole('button', { name: 'Eliminar Proveedor Uno SA' }))
    await screen.findByRole('alertdialog')

    for (const etiqueta of [RAZON, 'Filtrar por CUIT', 'Filtrar por día de pedido', 'Filtrar por saldo', 'Filtrar por estado']) {
      expect(screen.getByLabelText(etiqueta)).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
  })

  it('un filtro tipeado antes de abrir la confirmación espera a que termine la baja y no invalida su refresco', async () => {
    const usuario = userEvent.setup()
    let terminarBaja: () => void = () => {}
    apiDeleteMock.mockReturnValue(new Promise<void>((r) => (terminarBaja = r)))
    responder()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    const antes = rutasDelListado().length

    await usuario.type(screen.getByLabelText(RAZON), 'zz')
    await usuario.click(screen.getByRole('button', { name: 'Eliminar Proveedor Uno SA' }))
    await screen.findByRole('alertdialog')
    await new Promise((r) => setTimeout(r, 450))
    expect(rutasDelListado()).toHaveLength(antes)

    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))
    await new Promise((r) => setTimeout(r, 450))
    expect(rutasDelListado()).toHaveLength(antes)

    await act(async () => terminarBaja())

    expect(await screen.findByRole('status')).toHaveTextContent('Proveedor "Proveedor Uno SA" eliminado.')
    await waitFor(() => expect(rutasDelListado().slice(antes)).toEqual([LISTADO, '/proveedores?razonSocial=zz&activo=true']))
  })
})
