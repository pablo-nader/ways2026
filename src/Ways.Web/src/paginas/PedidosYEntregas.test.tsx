import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PedidosYEntregas } from './PedidosYEntregas'
import { PuntoVentaContext, type EstadoDePuntoVenta } from '../puntoVenta/PuntoVentaContext'
import type { CalendarioDePedidosSemanal, DiaDelCalendario } from '../api/calendarioDePedidos'
import { ErrorApi } from '../api/cliente'
import { ROL } from '../api/tipos'
import type { PuntoVentaListado } from '../api/tipos'
import { sumarDias } from './calendario/vistaDelCalendario'

const semanaMock = vi.hoisted(() => vi.fn())
const marcarMock = vi.hoisted(() => vi.fn())
const desmarcarMock = vi.hoisted(() => vi.fn())

vi.mock('../api/calendarioDePedidos', () => ({
  clienteDeCalendarioDePedidos: { semana: semanaMock, porHacerHoy: vi.fn(), marcarSinPedido: marcarMock, desmarcarSinPedido: desmarcarMock },
}))

let rolActual: number = ROL.Admin
vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ usuario: { id: 9, rolId: rolActual } }) }))

/** Semana del lunes 30/11 al domingo 6/12 de 2026, con "hoy" el jueves 3. */
function semanaFixture(sobrescribir: Partial<CalendarioDePedidosSemanal> = {}, desde = '2026-11-30'): CalendarioDePedidosSemanal {
  const dias: DiaDelCalendario[] = Array.from({ length: 7 }, (_, i) => ({
    fecha: sumarDias(desde, i),
    diaSemana: i + 1,
    pedidos: [],
    entregas: [],
    aPagar: 0,
  }))
  return {
    hoy: '2026-12-03',
    desde,
    hasta: sumarDias(desde, 6),
    totalAPagar: 0,
    dias,
    proveedoresDeCualquierDia: [],
    ...sobrescribir,
  }
}

function semanaConDatos(): CalendarioDePedidosSemanal {
  const semana = semanaFixture({
    totalAPagar: 510500,
    proveedoresDeCualquierDia: [{ idProveedor: 3, proveedor: 'Distribuidora Norte', demoraDias: 2, seCompraPersonalmente: false }],
  })
  semana.dias[0].pedidos = [{ idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-01', orden: { id: 39, numero: 39 }, seCompraPersonalmente: false, sinPedido: null }]
  semana.dias[1].entregas = [{ id: 39, numero: 39, idProveedor: 1, proveedor: 'Bebidas Oeste', estado: 'Parcial', totalEstimado: 310000 }]
  semana.dias[2].pedidos = [{ idProveedor: 2, proveedor: 'Lácteos del Sur', fechaEntrega: '2026-12-04', orden: null, seCompraPersonalmente: false, sinPedido: null }]
  semana.dias[2].entregas = [{ id: 40, numero: 40, idProveedor: 4, proveedor: null, estado: 'Pendiente', totalEstimado: 98500 }]
  semana.dias[2].aPagar = 98500
  semana.dias[3].pedidos = [{ idProveedor: 5, proveedor: 'Panadero', fechaEntrega: '2026-12-05', orden: null, seCompraPersonalmente: false, sinPedido: null }]
  semana.dias[4].entregas = [{ id: 42, numero: 42, idProveedor: 1, proveedor: 'Bebidas Oeste', estado: 'Pendiente', totalEstimado: 412000 }]
  semana.dias[4].aPagar = 412000
  return semana
}

const centro = { id: 100, nombre: 'Centro' } as PuntoVentaListado

function estadoDePuntoVenta(puntoVenta: PuntoVentaListado): EstadoDePuntoVenta {
  return { puntosVenta: [puntoVenta], puntoVenta, elegir: vi.fn(), recargar: vi.fn() }
}

function Destino() {
  const { pathname, state } = useLocation()
  return <output>{`${pathname} ${JSON.stringify(state)}`}</output>
}

function arbol(puntoVenta: PuntoVentaListado) {
  return (
    <MemoryRouter initialEntries={['/ordenes-compra/calendario']}>
      <PuntoVentaContext.Provider value={estadoDePuntoVenta(puntoVenta)}>
        <Routes>
          <Route path="/ordenes-compra/calendario" element={<PedidosYEntregas />} />
          <Route path="/ordenes-compra/:id" element={<Destino />} />
        </Routes>
      </PuntoVentaContext.Provider>
    </MemoryRouter>
  )
}

const columna = (nombre: string) => within(screen.getByRole('group', { name: nombre }))
const panel = () => within(screen.getByRole('complementary'))
const cargada = () => screen.findByRole('group', { name: 'lunes 30' })

beforeEach(() => {
  rolActual = ROL.Admin
  marcarMock.mockReset()
  marcarMock.mockResolvedValue({})
  desmarcarMock.mockReset()
  desmarcarMock.mockResolvedValue(undefined)
  semanaMock.mockReset()
  semanaMock.mockImplementation((fecha: string | null) => Promise.resolve(fecha === null ? semanaConDatos() : semanaFixture({}, fecha)))
})

describe('PedidosYEntregas — la semana', () => {
  it('pide la semana actual con el punto de venta de la sesión y muestra título, rango y siete columnas', async () => {
    render(arbol(centro))
    await cargada()

    expect(semanaMock).toHaveBeenCalledWith(null, 100)
    expect(screen.getByRole('heading', { level: 1, name: 'Pedidos y entregas' })).toBeInTheDocument()
    expect(screen.getByText('30 nov – 6 dic')).toBeInTheDocument()
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
      'lunes 30',
      'martes 1',
      'miércoles 2',
      'jueves 3',
      'viernes 4',
      'sábado 5',
      'domingo 6',
    ])
  })

  it('marca hoy, atenúa solo los días pasados y elige hoy por defecto', async () => {
    render(arbol(centro))
    await cargada()

    const grupos = screen.getAllByRole('group')
    expect(grupos.map((g) => g.classList.contains('ws-cal-dia-pasado'))).toEqual([true, true, true, false, false, false, false])
    expect(grupos.map((g) => g.classList.contains('ws-cal-dia-hoy'))).toEqual([false, false, false, true, false, false, false])
    expect(grupos.map((g) => g.classList.contains('ws-cal-dia-elegido'))).toEqual([false, false, false, true, false, false, false])
    expect(screen.getByRole('button', { name: 'Ver pedidos del jueves 3' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { level: 2, name: 'Pedidos del jueves 3' })).toBeInTheDocument()
  })

  it('anterior, siguiente y Hoy piden la semana que corresponde', async () => {
    const usuario = userEvent.setup()
    render(arbol(centro))
    await cargada()

    await usuario.click(screen.getByRole('button', { name: 'Semana siguiente' }))
    expect(semanaMock).toHaveBeenLastCalledWith('2026-12-07', 100)
    await screen.findByRole('group', { name: 'lunes 7' })
    expect(screen.getByText('7 dic – 13 dic')).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Semana anterior' }))
    await usuario.click(screen.getByRole('button', { name: 'Semana anterior' }))
    expect(semanaMock).toHaveBeenLastCalledWith('2026-11-23', 100)

    await usuario.click(screen.getByRole('button', { name: 'Hoy' }))
    expect(semanaMock).toHaveBeenLastCalledWith(null, 100)
    await cargada()
  })

  it('Hoy vuelve a elegir el día de hoy', async () => {
    const usuario = userEvent.setup()
    render(arbol(centro))
    await cargada()

    await usuario.click(screen.getByRole('button', { name: 'Ver pedidos del lunes 30' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Pedidos del lunes 30' })).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Hoy' }))

    expect(screen.getByRole('heading', { level: 2, name: 'Pedidos del jueves 3' })).toBeInTheDocument()
  })

  it('una respuesta atrasada de la semana anterior no pisa la semana pedida después', async () => {
    const usuario = userEvent.setup()
    render(arbol(centro))
    await cargada()

    let resolverLenta: (semana: CalendarioDePedidosSemanal) => void = () => {}
    semanaMock.mockImplementationOnce(() => new Promise<CalendarioDePedidosSemanal>((resolver) => (resolverLenta = resolver)))
    await usuario.click(screen.getByRole('button', { name: 'Semana siguiente' }))
    await usuario.click(screen.getByRole('button', { name: 'Semana siguiente' }))
    await screen.findByRole('group', { name: 'lunes 14' })

    await act(async () => resolverLenta(semanaFixture({}, '2026-12-07')))

    expect(screen.getByRole('group', { name: 'lunes 14' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'lunes 7' })).not.toBeInTheDocument()
  })

  it('al cambiar el punto de venta pide la semana del nuevo y no deja las columnas del anterior', async () => {
    const vista = render(arbol(centro))
    await cargada()

    semanaMock.mockImplementation(() => new Promise(() => {}))
    vista.rerender(arbol({ ...centro, id: 101 }))

    await waitFor(() => expect(semanaMock).toHaveBeenLastCalledWith(null, 101))
    expect(screen.queryAllByRole('group')).toEqual([])
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  it('si la lectura falla avisa y permite reintentar', async () => {
    const usuario = userEvent.setup()
    semanaMock.mockImplementationOnce(() => Promise.reject(new Error('sin red')))
    render(arbol(centro))

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar el calendario.')
    await usuario.click(screen.getByRole('button', { name: 'Reintentar' }))

    await cargada()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('PedidosYEntregas — chips e importes', () => {
  it('un pedido hecho abre su orden y uno por hacer abre una nueva con proveedor y fecha', async () => {
    const usuario = userEvent.setup()
    render(arbol(centro))
    await cargada()

    const hecho = columna('lunes 30').getByRole('link', { name: 'Pedido a Bebidas Oeste hecho: OC-0039, entrega mar 1' })
    expect(hecho).toHaveAttribute('href', '/ordenes-compra/39')
    expect(hecho).toHaveTextContent('OC-0039 · entrega mar 1')
    expect(hecho).toHaveClass('ws-chip-hecho')

    expect(columna('jueves 3').getByRole('link', { name: 'Pedir a Panadero, entrega sáb 5' })).toHaveClass('ws-chip-porhacer')
    await usuario.click(columna('jueves 3').getByRole('link', { name: 'Pedir a Panadero, entrega sáb 5' }))

    expect(screen.getByRole('status')).toHaveTextContent('/ordenes-compra/nueva {"idProveedor":5,"fechaEsperada":"2026-12-05","fechaPedido":"2026-12-03"}')
  })

  it('un pedido sin hacer de un día pasado se marca vencido', async () => {
    render(arbol(centro))
    await cargada()

    const vencido = columna('miércoles 2').getByRole('link', { name: 'Pedir a Lácteos del Sur, entrega vie 4, vencido' })
    expect(vencido).toHaveClass('ws-chip-vencido')
    expect(vencido).toHaveTextContent('entrega vie 4 · vencido')
  })

  it('las entregas abren su orden y se distinguen parcial, atrasada y pendiente', async () => {
    render(arbol(centro))
    await cargada()

    const parcial = columna('martes 1').getByRole('link', { name: 'Entrega de Bebidas Oeste: OC-0039 · $ 310.000 · parcial' })
    expect(parcial).toHaveAttribute('href', '/ordenes-compra/39')
    expect(parcial).toHaveClass('ws-chip-parcial')

    expect(columna('miércoles 2').getByRole('link', { name: 'Entrega de Sin proveedor: OC-0040 · $ 98.500 · atrasada' })).toHaveClass('ws-chip-atrasada')
    expect(columna('viernes 4').getByRole('link', { name: 'Entrega de Bebidas Oeste: OC-0042 · $ 412.000' })).toHaveClass('ws-chip-pendiente')
  })

  it('muestra lo que hay que pagar por día, con una raya en cero, y el total de la semana', async () => {
    render(arbol(centro))
    await cargada()

    expect(columna('lunes 30').getByText('A pagar').parentElement).toHaveTextContent('A pagar—')
    expect(columna('miércoles 2').getByText('A pagar').parentElement).toHaveTextContent('A pagar$ 98.500')
    expect(columna('viernes 4').getByText('A pagar').parentElement).toHaveTextContent('A pagar$ 412.000')
    expect(screen.getByText('Semana').parentElement).toHaveTextContent('Semana$ 510.500')
  })

  it('sin importes (Vendedor) no hay "A pagar" ni "Semana"', async () => {
    rolActual = ROL.Vendedor
    const semana = semanaConDatos()
    semana.totalAPagar = null
    for (const dia of semana.dias) {
      dia.aPagar = null
      for (const entrega of dia.entregas) entrega.totalEstimado = null
    }
    semanaMock.mockImplementation(() => Promise.resolve(semana))
    render(arbol(centro))
    await cargada()

    expect(screen.queryByText('A pagar')).not.toBeInTheDocument()
    expect(screen.queryByText('Semana')).not.toBeInTheDocument()
    expect(columna('viernes 4').getByRole('link', { name: 'Entrega de Bebidas Oeste: OC-0042' })).toBeInTheDocument()
  })
})

describe('PedidosYEntregas — panel del día', () => {
  it('lista los pedidos fijos del día elegido y los de cualquier día', async () => {
    const usuario = userEvent.setup()
    render(arbol(centro))
    await cargada()

    await usuario.click(screen.getByRole('button', { name: 'Ver pedidos del lunes 30' }))

    expect(panel().getByText('Entrega martes 1')).toBeInTheDocument()
    expect(panel().getByRole('link', { name: 'OC-0039' })).toHaveAttribute('href', '/ordenes-compra/39')
    expect(panel().getByText('Cualquier día · entrega miércoles 2')).toBeInTheDocument()
  })

  it('"Crear orden" de un proveedor de cualquier día abre la orden con su fecha de entrega', async () => {
    const usuario = userEvent.setup()
    render(arbol(centro))
    await cargada()

    await usuario.click(panel().getByRole('link', { name: 'Crear orden para Distribuidora Norte' }))

    expect(screen.getByRole('status')).toHaveTextContent('/ordenes-compra/nueva {"idProveedor":3,"fechaEsperada":"2026-12-05","fechaPedido":"2026-12-03"}')
  })

  it('sin nada para el día lo dice', async () => {
    semanaMock.mockImplementation(() => Promise.resolve(semanaFixture()))
    render(arbol(centro))
    await cargada()

    expect(panel().getByText('Sin pedidos para este día.')).toBeInTheDocument()
  })

  it.each([
    ['Supervisor', ROL.Supervisor],
    ['Vendedor', ROL.Vendedor],
  ])('%s ve los pedidos por hacer pero no puede crear la orden', async (_nombre, rol) => {
    rolActual = rol
    render(arbol(centro))
    await cargada()

    expect(columna('jueves 3').getByText('Panadero')).toBeInTheDocument()
    expect(columna('jueves 3').queryByRole('link')).not.toBeInTheDocument()
    expect(panel().getByText('Distribuidora Norte')).toBeInTheDocument()
    expect(panel().queryByRole('link', { name: /^Crear orden/ })).not.toBeInTheDocument()
  })
})

describe('PedidosYEntregas — compra personal', () => {
  it('el chip se rotula como compra y el aria-label pide comprar', async () => {
    const semana = semanaFixture()
    semana.dias[3].pedidos = [{ idProveedor: 9, proveedor: 'Mayorista', fechaEntrega: '2026-12-03', orden: null, seCompraPersonalmente: true, sinPedido: null }]
    semanaMock.mockImplementation(() => Promise.resolve(semana))
    render(arbol(centro))
    await cargada()

    const enlace = columna('jueves 3').getByRole('link', { name: 'Comprar a Mayorista, compra' })

    expect(enlace).toHaveTextContent('compra')
    expect(enlace).not.toHaveTextContent('entrega')
  })
})

describe('PedidosYEntregas — entregas que ya pasaron', () => {
  /** Hoy es jueves 3: el lunes hay un pedido que se entregaba el martes y otro que se entrega hoy. */
  function semanaConEntregaPasada() {
    const semana = semanaFixture({
      proveedoresDeCualquierDia: [
        { idProveedor: 3, proveedor: 'Distribuidora Norte', demoraDias: 2, seCompraPersonalmente: false },
        { idProveedor: 4, proveedor: 'Sorrentinos', demoraDias: 3, seCompraPersonalmente: false },
      ],
    })
    semana.dias[0].pedidos = [
      { idProveedor: 1, proveedor: 'Bebidas Oeste', fechaEntrega: '2026-12-02', orden: null, seCompraPersonalmente: false, sinPedido: null },
      { idProveedor: 2, proveedor: 'Lácteos del Sur', fechaEntrega: '2026-12-03', orden: null, seCompraPersonalmente: false, sinPedido: null },
    ]
    return semana
  }

  async function elegirLunes() {
    semanaMock.mockImplementation(() => Promise.resolve(semanaConEntregaPasada()))
    render(arbol(centro))
    await cargada()
    await userEvent.click(screen.getByRole('button', { name: 'Ver pedidos del lunes 30' }))
  }

  it('el chip de un pedido con entrega pasada no ofrece crear la orden; con entrega hoy sí', async () => {
    await elegirLunes()

    expect(columna('lunes 30').getByText('Bebidas Oeste')).toBeInTheDocument()
    expect(columna('lunes 30').getAllByRole('link').map((enlace) => enlace.getAttribute('aria-label'))).toEqual([
      'Pedir a Lácteos del Sur, entrega jue 3, vencido',
    ])
  })

  it('el panel lista los fijos y los de cualquier día, con "Crear orden" solo si la entrega no pasó', async () => {
    await elegirLunes()

    for (const proveedor of ['Bebidas Oeste', 'Lácteos del Sur', 'Distribuidora Norte', 'Sorrentinos']) {
      expect(panel().getByText(proveedor)).toBeInTheDocument()
    }
    expect(panel().getAllByRole('link').map((enlace) => enlace.getAttribute('aria-label'))).toEqual([
      'Crear orden para Lácteos del Sur',
      'Crear orden para Sorrentinos',
    ])
  })
})

describe('PedidosYEntregas — un proveedor con dos entregas el mismo día', () => {
  it('muestra una tarjeta por entrega, cada una con su fecha, sin repetir la clave', async () => {
    const semana = semanaFixture()
    semana.dias[3].pedidos = [
      { idProveedor: 6, proveedor: 'Fiambres', fechaEntrega: '2026-12-04', orden: { id: 50, numero: 50 }, seCompraPersonalmente: false, sinPedido: null },
      { idProveedor: 6, proveedor: 'Fiambres', fechaEntrega: '2026-12-05', orden: null, seCompraPersonalmente: false, sinPedido: null },
    ]
    semanaMock.mockResolvedValue(semana)
    const errores = vi.spyOn(console, 'error').mockImplementation(() => {})

    render(arbol(centro))
    await cargada()

    expect(columna('jueves 3').getAllByText('Fiambres')).toHaveLength(2)
    expect(columna('jueves 3').getByRole('link', { name: /^Pedido a Fiambres hecho: .*vie 4/ })).toBeInTheDocument()
    expect(columna('jueves 3').getByRole('link', { name: /^Pedir a Fiambres, .*sáb 5/ })).toBeInTheDocument()
    expect(panel().getAllByText('Fiambres')).toHaveLength(2)
    expect(errores).not.toHaveBeenCalled()
    errores.mockRestore()
  })
})

describe('PedidosYEntregas — relectura', () => {
  const volverALaVentana = () => act(async () => void window.dispatchEvent(new Event('focus')))
  const cambiarVisibilidad = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')))

  function semanaConOtroPedido() {
    const semana = semanaFixture()
    semana.dias[3].pedidos = [{ idProveedor: 8, proveedor: 'Quesos', fechaEntrega: '2026-12-04', orden: null, seCompraPersonalmente: false, sinPedido: null }]
    return semana
  }

  it.each([
    ['al recuperar el foco', volverALaVentana],
    ['al volver a estar visible', cambiarVisibilidad],
    ['con Hoy en la semana actual', async () => userEvent.click(screen.getByRole('button', { name: 'Hoy' }))],
  ])('%s vuelve a leer la semana sin vaciar la grilla mientras tanto', async (_caso, disparar) => {
    render(arbol(centro))
    await cargada()
    let resolver: (semana: CalendarioDePedidosSemanal) => void = () => {}
    semanaMock.mockImplementation(() => new Promise<CalendarioDePedidosSemanal>((r) => (resolver = r)))

    await disparar()

    expect(semanaMock).toHaveBeenCalledTimes(2)
    expect(columna('jueves 3').getByText('Panadero')).toBeInTheDocument()
    await act(async () => resolver(semanaConOtroPedido()))
    expect(columna('jueves 3').getByText('Quesos')).toBeInTheDocument()
  })

  it('al ocultarse la ventana no lee nada', async () => {
    render(arbol(centro))
    await cargada()
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')

    await cambiarVisibilidad()

    expect(semanaMock).toHaveBeenCalledTimes(1)
    visibilidad.mockRestore()
  })

  it('si la relectura falla conserva la semana que se estaba viendo', async () => {
    render(arbol(centro))
    await cargada()
    semanaMock.mockImplementation(() => Promise.reject(new Error('sin red')))

    await volverALaVentana()

    expect(columna('jueves 3').getByText('Panadero')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Hoy borra el aviso de la lectura fallida mientras vuelve a leer', async () => {
    const usuario = userEvent.setup()
    semanaMock.mockImplementationOnce(() => Promise.reject(new Error('sin red')))
    render(arbol(centro))
    await screen.findByRole('alert')
    semanaMock.mockImplementation(() => new Promise(() => {}))

    await usuario.click(screen.getByRole('button', { name: 'Hoy' }))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
  })
})

describe('PedidosYEntregas — sin pedido', () => {
  const marca = { marcadoPor: 'Ana', marcadoEn: new Date(2026, 11, 3, 10, 32).toISOString() }
  const tituloDeLaMarca = 'Marcado por Ana, 3/12 10:32'

  /** Hoy es jueves 3: el proveedor 5 tiene dos entregas ese día y el 6 una; ninguno tiene orden. */
  function semanaConPendientes(sinPedido: typeof marca | null = null): CalendarioDePedidosSemanal {
    const semana = semanaFixture()
    semana.dias[3].pedidos = [
      { idProveedor: 5, proveedor: 'Panadero', fechaEntrega: '2026-12-04', orden: null, seCompraPersonalmente: false, sinPedido },
      { idProveedor: 5, proveedor: 'Panadero', fechaEntrega: '2026-12-05', orden: null, seCompraPersonalmente: false, sinPedido },
      { idProveedor: 6, proveedor: 'Mayorista', fechaEntrega: '2026-12-03', orden: null, seCompraPersonalmente: true, sinPedido: null },
    ]
    return semana
  }

  const cargarSemana = (semana: CalendarioDePedidosSemanal) => semanaMock.mockImplementation(() => Promise.resolve(semana))

  it('"Sin pedido" marca el proveedor en el día elegido y relee la semana', async () => {
    const usuario = userEvent.setup()
    cargarSemana(semanaConPendientes())
    render(arbol(centro))
    await cargada()
    const lecturas = semanaMock.mock.calls.length

    await usuario.click(panel().getByRole('button', { name: 'Marcar sin pedido a Panadero' }))

    expect(marcarMock).toHaveBeenCalledExactlyOnceWith(5, 100, '2026-12-03')
    await waitFor(() => expect(semanaMock.mock.calls.length).toBeGreaterThan(lecturas))
    expect(panel().getAllByRole('button', { name: /^Marcar sin pedido a / })).toHaveLength(2)
  })

  it('un proveedor marcado se ve silenciado: badge con quién y cuándo, sin crear orden, y chips sin enlace', async () => {
    cargarSemana(semanaConPendientes(marca))
    render(arbol(centro))
    await cargada()

    expect(panel().getByText('Sin pedido', { selector: '.badge' })).toHaveAttribute('title', tituloDeLaMarca)
    expect(panel().queryByRole('link', { name: 'Crear orden para Panadero' })).not.toBeInTheDocument()
    expect(panel().queryByRole('button', { name: 'Marcar sin pedido a Panadero' })).not.toBeInTheDocument()
    expect(panel().getByRole('button', { name: 'Marcar sin pedido a Mayorista' })).toBeInTheDocument()
    const chips = columna('jueves 3').getAllByText('sin pedido')
    expect(chips).toHaveLength(2)
    expect(chips[0].closest('.ws-chip')).toHaveAttribute('title', tituloDeLaMarca)
    expect(columna('jueves 3').queryByRole('link', { name: /Panadero/ })).not.toBeInTheDocument()
  })

  it('"Desmarcar" quita la marca del proveedor y relee', async () => {
    const usuario = userEvent.setup()
    cargarSemana(semanaConPendientes(marca))
    render(arbol(centro))
    await cargada()
    const lecturas = semanaMock.mock.calls.length

    await usuario.click(panel().getByRole('button', { name: 'Desmarcar sin pedido de Panadero' }))

    expect(desmarcarMock).toHaveBeenCalledExactlyOnceWith(5, 100, '2026-12-03')
    await waitFor(() => expect(semanaMock.mock.calls.length).toBeGreaterThan(lecturas))
  })

  it('una orden en alguna entrega gana: sin marca ni botón, la orden figura hecha', async () => {
    const semana = semanaConPendientes()
    semana.dias[3].pedidos[0] = { ...semana.dias[3].pedidos[0], orden: { id: 39, numero: 39 } }
    cargarSemana(semana)
    render(arbol(centro))
    await cargada()

    expect(panel().getByRole('link', { name: 'OC-0039' })).toBeInTheDocument()
    expect(panel().queryByRole('button', { name: /Panadero/ })).not.toBeInTheDocument()
    expect(panel().queryByText('Sin pedido', { selector: '.badge' })).not.toBeInTheDocument()
  })

  it.each([
    ['Supervisor', ROL.Supervisor],
    ['Vendedor', ROL.Vendedor],
  ])('%s ve la marca pero no puede marcar ni desmarcar', async (_nombre, rol) => {
    rolActual = rol
    cargarSemana(semanaConPendientes(marca))
    render(arbol(centro))
    await cargada()

    expect(panel().getByText('Sin pedido')).toBeInTheDocument()
    expect(panel().queryByRole('button')).not.toBeInTheDocument()
  })

  it('un doble clic escribe una sola vez y los botones quedan inertes hasta que termina', async () => {
    const usuario = userEvent.setup()
    cargarSemana(semanaConPendientes())
    let terminar: () => void = () => {}
    marcarMock.mockImplementationOnce(() => new Promise<void>((resolver) => (terminar = resolver)))
    render(arbol(centro))
    await cargada()

    const boton = panel().getByRole('button', { name: 'Marcar sin pedido a Panadero' })
    await usuario.dblClick(boton)

    expect(marcarMock).toHaveBeenCalledTimes(1)
    for (const otro of panel().getAllByRole('button')) expect(otro).toBeDisabled()

    await act(async () => terminar())
    await waitFor(() => expect(panel().getByRole('button', { name: 'Marcar sin pedido a Panadero' })).toBeEnabled())
  })

  it('si la escritura falla muestra el motivo, vuelve a habilitar y relee', async () => {
    const usuario = userEvent.setup()
    cargarSemana(semanaConPendientes())
    marcarMock.mockRejectedValueOnce(new ErrorApi(409, 'proveedor_inactivo', 'El proveedor está inactivo.'))
    render(arbol(centro))
    await cargada()
    const lecturas = semanaMock.mock.calls.length

    await usuario.click(panel().getByRole('button', { name: 'Marcar sin pedido a Panadero' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('El proveedor está inactivo.')
    await waitFor(() => expect(semanaMock.mock.calls.length).toBeGreaterThan(lecturas))
    expect(panel().getByRole('button', { name: 'Marcar sin pedido a Panadero' })).toBeEnabled()
  })
})
