import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Layout } from './Layout'
import { ROL } from '../api/tipos'
import type { PuntoVentaListado, UsuarioAutenticado } from '../api/tipos'
import { Toaster } from '../toasts/Toaster'
import type { EstadoDePuntoVenta } from '../puntoVenta/PuntoVentaContext'

function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return {
    id: 9,
    usuario: 'admin',
    mail: 'admin@ways.test',
    rolId: ROL.Admin,
    rol: 'Admin',
    ultimaConexion: null,
    idTenant: 1,
    ...sobrescribir,
  }
}

function puntoVentaFixture(sobrescribir: Partial<PuntoVentaListado> = {}): PuntoVentaListado {
  return {
    id: 100,
    idTenant: 1,
    idEmpresa: 10,
    nombre: 'Centro',
    domicilio: null,
    horario: null,
    whatsapp: null,
    instagram: null,
    facebook: null,
    web: null,
    nombreTenant: null,
    razonSocialEmpresa: null,
    modo: 'Web',
    ...sobrescribir,
  }
}

const centro = puntoVentaFixture()
const norte = puntoVentaFixture({ id: 101, nombre: 'Norte' })

function estadoConPuntosVenta(
  puntosVenta: PuntoVentaListado[],
  puntoVenta: PuntoVentaListado | null,
): EstadoDePuntoVenta {
  return { puntosVenta, puntoVenta, elegir: vi.fn(), recargar: vi.fn(() => Promise.resolve()) }
}

let usuarioActual: UsuarioAutenticado | null = usuarioFixture()
let estadoDePuntoVenta = estadoConPuntosVenta([centro, norte], centro)
const cerrarSesionMock = vi.fn(async () => {})

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioActual, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: cerrarSesionMock, actualizarDatosDePerfil: vi.fn() }),
}))

vi.mock('../puntoVenta/usePuntoVenta', () => ({ usePuntoVenta: () => estadoDePuntoVenta }))

const porHacerHoyMock = vi.hoisted(() => vi.fn())
vi.mock('../api/calendarioDePedidos', () => ({ clienteDeCalendarioDePedidos: { porHacerHoy: porHacerHoyMock, semana: vi.fn() } }))

type EstadoDeRuta = { desde?: { pathname: string; search: string } }

function Contenido() {
  const { pathname, state } = useLocation()
  const desde = (state as EstadoDeRuta | null)?.desde

  return (
    <main>
      Contenido de {pathname}
      {desde && ` desde ${desde.pathname}${desde.search}`}
    </main>
  )
}

function renderLayout(ruta = '/') {
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <Toaster />
      <Routes>
        <Route path="/login" element={<div>Pantalla de login</div>} />
        <Route element={<Layout />}>
          <Route path="*" element={<Contenido />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

/** La lista de primer nivel de la barra, ubicada por el elemento que el alternador móvil controla. */
function barra() {
  const alternador = screen.getByRole('button', { name: 'Abrir menú' })
  const colapso = document.getElementById(alternador.getAttribute('aria-controls') ?? '')
  if (!colapso) throw new Error('el alternador móvil no controla ningún elemento')
  return within(colapso)
}

/** La franja de color que antecede a la barra. */
function franja() {
  const elemento = document.querySelector('nav.ways-nav')
  if (!elemento) throw new Error('no hay franja de color')
  return elemento
}

const nombres = (elementos: HTMLElement[]) => elementos.map((elemento) => elemento.textContent)

/** Entradas de primer nivel alcanzables (los ítems de un grupo cerrado quedan afuera por `hidden`)
 * marcadas como activas, sea por `aria-current` en un link o por la clase del botón del grupo. */
function entradasActivas() {
  const lista = barra()
  return [...lista.queryAllByRole('link'), ...lista.queryAllByRole('button')].filter(
    (elemento) => elemento.hasAttribute('aria-current') || elemento.classList.contains('active'),
  )
}

beforeEach(() => {
  usuarioActual = usuarioFixture()
  estadoDePuntoVenta = estadoConPuntosVenta([centro, norte], centro)
  cerrarSesionMock.mockClear()
  porHacerHoyMock.mockReset()
  porHacerHoyMock.mockImplementation(() => new Promise(() => {}))
})

describe('Layout — barra de navegación agrupada', () => {
  it('Admin: las entradas de primer nivel son solo los grupos del menú por rol, sin links sueltos', () => {
    renderLayout()

    expect(barra().queryAllByRole('link')).toEqual([])
    expect(nombres(barra().getAllByRole('button'))).toEqual(['Comercial', 'Mercadería', 'Reportes', 'Administración'])
  })

  it('el logo del back-office lleva a "/" y la barra ocupa todo el ancho, sin .container', () => {
    renderLayout('/pos')

    expect(screen.getByRole('link', { name: 'Ways, ir al inicio' })).toHaveAttribute('href', '/')
    expect(document.querySelector('nav.ways-navbar .container')).toBeNull()
  })

  it('no hay ninguna entrada "Inicio": el logo es el link al inicio', () => {
    renderLayout('/pos')

    expect(screen.queryByRole('link', { name: 'Inicio' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ways, ir al inicio' })).toHaveAttribute('href', '/')
  })

  it('Vendedor: solo Comercial, sin Mercadería, Reportes ni Administración', () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    renderLayout()

    expect(nombres(barra().getAllByRole('button'))).toEqual(['Comercial'])
  })

  it('Root: solo el desplegable Administración, sin Comercial', () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Root, rol: 'Root', idTenant: null })
    renderLayout()

    expect(barra().queryAllByRole('link')).toEqual([])
    expect(nombres(barra().getAllByRole('button'))).toEqual(['Administración'])
  })

  it.each([
    ['/caja/historico', ['Reportes']],
    ['/caja/tesoreria', ['Reportes']],
    ['/pos', ['Comercial']],
    ['/caja/turnos/7/z', ['Comercial']],
    ['/catalogos/marcas', ['Mercadería']],
    ['/', []],
  ])('en %s las entradas activas de la barra son %j', (ruta, esperadas) => {
    renderLayout(ruta)

    expect(nombres(entradasActivas())).toEqual(esperadas)
  })

  it('en /caja/historico la entrada activa es Reportes y Comercial no se marca', () => {
    renderLayout('/caja/historico')

    const [activa] = entradasActivas()
    expect(activa).toBe(screen.getByRole('button', { name: 'Reportes' }))
    expect(screen.getByRole('button', { name: 'Comercial' })).not.toHaveClass('active')
  })

  it('en /caja el botón Comercial queda activo y su ítem Caja anuncia la página con aria-current', async () => {
    const usuario = userEvent.setup()
    renderLayout('/caja')

    expect(screen.getByRole('button', { name: 'Comercial' })).toHaveClass('active')
    await usuario.click(screen.getByRole('button', { name: 'Comercial' }))

    expect(screen.getByRole('link', { name: 'Caja' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Vender' })).not.toHaveAttribute('aria-current')
  })

  it('Comercial lista Vender y Caja como ítems en sus secciones, con Vender hacia /pos', async () => {
    const usuario = userEvent.setup()
    renderLayout()

    await usuario.click(screen.getByRole('button', { name: 'Comercial' }))

    expect(nombres(screen.getAllByRole('heading', { level: 6 }))).toEqual(['Ventas', 'Compras'])
    expect(screen.getByRole('link', { name: 'Vender' })).toHaveAttribute('href', '/pos')
  })

  it('abrir Administración muestra las secciones del Admin con sus encabezados', async () => {
    const usuario = userEvent.setup()
    renderLayout()

    await usuario.click(screen.getByRole('button', { name: 'Administración' }))

    expect(nombres(screen.getAllByRole('heading', { level: 6 }))).toEqual(['Personal', 'Configuración', 'Organización'])
    expect(screen.getByRole('link', { name: 'Medios de pago' })).toHaveAttribute('href', '/catalogos/medios-pago')
  })

  it('Mercadería muestra Artículos, Precios y Stock en columnas', async () => {
    const usuario = userEvent.setup()
    renderLayout()

    await usuario.click(screen.getByRole('button', { name: 'Mercadería' }))

    expect(nombres(screen.getAllByRole('heading', { level: 6 }))).toEqual(['Artículos', 'Precios', 'Stock'])
    expect(screen.getByRole('link', { name: 'Artículos' })).toHaveAttribute('href', '/articulos')
  })

  it('hay un solo grupo abierto a la vez', async () => {
    const usuario = userEvent.setup()
    renderLayout()

    await usuario.click(screen.getByRole('button', { name: 'Comercial' }))
    expect(screen.getByRole('link', { name: 'Vender' })).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Reportes' }))

    expect(screen.getByRole('button', { name: 'Comercial' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'Vender' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reportes' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: 'Tesorería' })).toBeInTheDocument()
  })

  it('elegir un ítem del desplegable navega y cierra el grupo', async () => {
    const usuario = userEvent.setup()
    renderLayout()

    await usuario.click(screen.getByRole('button', { name: 'Reportes' }))
    await usuario.click(screen.getByRole('link', { name: 'Tesorería' }))

    expect(screen.getByText('Contenido de /caja/tesoreria')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reportes' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'Tesorería' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reportes' })).toHaveClass('active')
  })

  it('el alternador móvil abre y cierra el menú que controla', async () => {
    const usuario = userEvent.setup()
    renderLayout()
    const alternador = screen.getByRole('button', { name: 'Abrir menú' })
    const colapso = document.getElementById(alternador.getAttribute('aria-controls') ?? '')

    expect(alternador).toHaveAttribute('aria-expanded', 'false')
    expect(colapso).not.toHaveClass('show')

    await usuario.click(alternador)
    expect(alternador).toHaveAttribute('aria-expanded', 'true')
    expect(colapso).toHaveClass('show')

    await usuario.click(alternador)
    expect(alternador).toHaveAttribute('aria-expanded', 'false')
    expect(colapso).not.toHaveClass('show')
  })

  it('navegar desde el menú móvil abierto lo cierra', async () => {
    const usuario = userEvent.setup()
    renderLayout()

    await usuario.click(screen.getByRole('button', { name: 'Abrir menú' }))
    await usuario.click(screen.getByRole('button', { name: 'Comercial' }))
    await usuario.click(screen.getByRole('link', { name: 'Caja' }))

    expect(screen.getByText('Contenido de /caja')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir menú' })).toHaveAttribute('aria-expanded', 'false')
  })

  // Cláusula bajo prueba: el `onClick` de los links de primer nivel. Acá `pathname` no cambia,
  // así que el efecto que cierra la barra al navegar no corre.
  // Evidencia de mutación: sin el `onClick` el alternador queda con aria-expanded="true".
  it('tocar el link de la ruta ya activa cierra el menú móvil abierto', async () => {
    const usuario = userEvent.setup()
    renderLayout('/caja')
    const alternador = screen.getByRole('button', { name: 'Abrir menú' })

    await usuario.click(alternador)
    expect(alternador).toHaveAttribute('aria-expanded', 'true')

    await usuario.click(screen.getByRole('button', { name: 'Comercial' }))
    await usuario.click(screen.getByRole('link', { name: 'Caja' }))

    expect(screen.getByText('Contenido de /caja')).toBeInTheDocument()
    expect(alternador).toHaveAttribute('aria-expanded', 'false')
  })

  it('Salir cierra la sesión y lleva a /login', async () => {
    const usuario = userEvent.setup()
    renderLayout('/pos')

    await usuario.click(screen.getByRole('button', { name: 'Menú de admin' }))
    await usuario.click(screen.getByRole('menuitem', { name: 'Salir' }))

    expect(cerrarSesionMock).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Pantalla de login')).toBeInTheDocument()
  })

  // Cláusula bajo prueba: la guarda de reentrancia por ref de `salir` (react-async-state, regla 11).
  // Evidencia de mutación: sin el `if (saliendoRef.current) return` este caso falla con dos llamadas.
  it('dos clics en Salir en el mismo tick disparan un solo cierre de sesión', async () => {
    const usuario = userEvent.setup()
    renderLayout('/pos')
    await usuario.click(screen.getByRole('button', { name: 'Menú de admin' }))
    const salir = screen.getByRole('menuitem', { name: 'Salir' })

    await act(async () => {
      salir.click()
      salir.click()
    })

    expect(cerrarSesionMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Pantalla de login')).toBeInTheDocument()
  })
})

describe('Layout — lado derecho de la barra', () => {
  it('muestra el menú del usuario y ya no el texto usuario · rol, el botón de tema ni Salir sueltos', () => {
    renderLayout()

    expect(screen.getByRole('button', { name: 'Menú de admin' })).toHaveTextContent('admin')
    expect(screen.queryByText(/· Admin/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Cambiar a tema/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Salir' })).not.toBeInTheDocument()
  })

  it('el selector de punto de venta queda a la izquierda del menú del usuario', () => {
    renderLayout()

    const pastilla = screen.getByRole('button', { name: /Punto de venta actual/ })
    const menu = screen.getByRole('button', { name: 'Menú de admin' })
    expect(pastilla.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('sin sesión no hay menú del usuario', () => {
    usuarioActual = null
    renderLayout()

    expect(screen.queryByRole('button', { name: /Menú de/ })).not.toBeInTheDocument()
  })
})

describe('Layout — punto de venta en la cabecera', () => {
  it('con más de un punto de venta muestra una pastilla con el nombre, sin link a ninguna página de cambio', () => {
    renderLayout('/caja?turno=3')

    const pastilla = screen.getByRole('button', { name: 'Punto de venta actual: Centro. Cambiar' })
    expect(pastilla).toHaveAttribute('aria-haspopup', 'listbox')
    expect(pastilla).toHaveTextContent('Centro')
    expect(screen.queryByRole('link', { name: /Punto de venta/ })).not.toBeInTheDocument()
  })

  it('elegir otro punto de venta lo cambia en el momento, sin navegar, y avisa con un toast', async () => {
    const usuario = userEvent.setup()
    renderLayout('/caja?turno=3')

    await usuario.click(screen.getByRole('button', { name: /Punto de venta actual/ }))
    await usuario.click(screen.getByRole('option', { name: /Norte/ }))

    expect(estadoDePuntoVenta.elegir).toHaveBeenCalledExactlyOnceWith(101)
    expect(screen.getByText('Contenido de /caja')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Ahora estás en Norte')
  })

  it('sin punto de venta activo avisa a quien opera el POS', () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    estadoDePuntoVenta = estadoConPuntosVenta([], null)
    renderLayout()

    expect(screen.getByText('Sin punto de venta')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Punto de venta/ })).not.toBeInTheDocument()
  })

  it('Root no ve nada del punto de venta', () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Root, rol: 'Root', idTenant: null })
    estadoDePuntoVenta = estadoConPuntosVenta([], null)
    renderLayout()

    expect(screen.queryByText('Sin punto de venta')).not.toBeInTheDocument()
    expect(screen.queryByText(/Punto de venta/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Punto de venta/ })).not.toBeInTheDocument()
  })

  it.each([
    { puntoVenta: centro, color: 'color_1' },
    { puntoVenta: norte, color: 'color_2' },
  ])('con $puntoVenta.nombre activo la franja lleva la clase $color', ({ puntoVenta, color }) => {
    estadoDePuntoVenta = estadoConPuntosVenta([centro, norte], puntoVenta)
    renderLayout()

    expect(franja().className).toBe(`ways-nav ${color}`)
  })
})

describe('Layout — botón del calendario de pedidos', () => {
  const hoy = (cantidad: number) => Promise.resolve({ hoy: '2026-12-03', cantidad })
  const boton = () => screen.getByTitle('Calendario de pedidos')
  const insignia = () => boton().querySelector('.ws-cal-boton-insignia')

  it.each([
    ['Admin', ROL.Admin],
    ['Supervisor', ROL.Supervisor],
    ['Vendedor', ROL.Vendedor],
  ])('%s lo ve junto a la marca, con la cantidad de hoy del punto de venta de la sesión', async (_nombre, rolId) => {
    usuarioActual = usuarioFixture({ rolId })
    porHacerHoyMock.mockImplementation(() => hoy(2))
    renderLayout()

    const enlace = await screen.findByRole('link', { name: 'Calendario de pedidos: 2 pedidos para hacer hoy' })
    expect(enlace).toHaveAttribute('href', '/ordenes-compra/calendario')
    expect(enlace).toBe(boton())
    expect(insignia()).toHaveTextContent('2')
    expect(screen.getByRole('link', { name: 'Ways, ir al inicio' }).nextElementSibling).toBe(enlace)
    expect(porHacerHoyMock).toHaveBeenCalledWith(100)
  })

  it('Root no lo ve ni pide nada', () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Root, idTenant: null })
    estadoDePuntoVenta = estadoConPuntosVenta([], null)
    renderLayout()

    expect(screen.queryByTitle('Calendario de pedidos')).not.toBeInTheDocument()
    expect(porHacerHoyMock).not.toHaveBeenCalled()
  })

  it.each([
    [0, 'Calendario de pedidos: 0 pedidos para hacer hoy'],
    [1, 'Calendario de pedidos: 1 pedido para hacer hoy'],
  ])('con %i la etiqueta es "%s" y la insignia solo aparece si hay alguno', async (cantidad, etiqueta) => {
    porHacerHoyMock.mockImplementation(() => hoy(cantidad))
    renderLayout()

    await screen.findByRole('link', { name: etiqueta })
    expect(insignia() === null).toBe(cantidad === 0)
  })

  it('si la lectura falla queda el botón sin cantidad ni aviso', async () => {
    porHacerHoyMock.mockImplementation(() => Promise.reject(new Error('sin red')))
    await act(async () => {
      renderLayout()
    })

    expect(screen.getByRole('link', { name: 'Calendario de pedidos' })).toBeInTheDocument()
    expect(insignia()).toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('vuelve a pedir la cantidad al navegar', async () => {
    const usuario = userEvent.setup()
    porHacerHoyMock.mockImplementationOnce(() => hoy(2)).mockImplementation(() => hoy(1))
    renderLayout()
    await screen.findByRole('link', { name: 'Calendario de pedidos: 2 pedidos para hacer hoy' })

    await usuario.click(boton())

    await screen.findByRole('link', { name: 'Calendario de pedidos: 1 pedido para hacer hoy' })
    expect(porHacerHoyMock).toHaveBeenCalledTimes(2)
    expect(boton()).toHaveAttribute('aria-current', 'page')
  })

  it.each([
    ['al recuperar el foco', () => window.dispatchEvent(new Event('focus'))],
    ['al volver a estar visible', () => document.dispatchEvent(new Event('visibilitychange'))],
  ])('%s vuelve a pedir la cantidad', async (_caso, disparar) => {
    porHacerHoyMock.mockImplementationOnce(() => hoy(2)).mockImplementation(() => hoy(1))
    renderLayout()
    await screen.findByRole('link', { name: 'Calendario de pedidos: 2 pedidos para hacer hoy' })

    await act(async () => void disparar())

    expect(boton()).toHaveAccessibleName('Calendario de pedidos: 1 pedido para hacer hoy')
    expect(porHacerHoyMock).toHaveBeenCalledTimes(2)
  })

  it('al cambiar de punto de venta no arrastra la cantidad ni una respuesta atrasada del anterior', async () => {
    let resolverViejo: (valor: { hoy: string; cantidad: number }) => void = () => {}
    porHacerHoyMock.mockImplementationOnce(() => new Promise((resolver) => (resolverViejo = resolver)))
    porHacerHoyMock.mockImplementationOnce(() => hoy(3))
    porHacerHoyMock.mockImplementation(() => new Promise(() => {}))
    const arbol = () => (
      <MemoryRouter>
        <Routes>
          <Route path="*" element={<Layout />} />
        </Routes>
      </MemoryRouter>
    )
    const vista = render(arbol())

    estadoDePuntoVenta = estadoConPuntosVenta([centro, norte], norte)
    vista.rerender(arbol())
    await screen.findByRole('link', { name: 'Calendario de pedidos: 3 pedidos para hacer hoy' })
    expect(porHacerHoyMock).toHaveBeenLastCalledWith(101)

    await act(async () => resolverViejo({ hoy: '2026-12-03', cantidad: 9 }))
    expect(boton()).toHaveAccessibleName('Calendario de pedidos: 3 pedidos para hacer hoy')

    estadoDePuntoVenta = estadoConPuntosVenta([centro, norte], centro)
    vista.rerender(arbol())
    expect(boton()).toHaveAccessibleName('Calendario de pedidos')
  })
})
