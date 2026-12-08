import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellPos } from './ShellPos'
import { ErrorApi } from '../api/cliente'
import { establecerTokenDeSesionBearer, tokenDeSesionBearerActual } from '../api/entornoTauri'
import { ROL } from '../api/tipos'
import { CLAVE_DE_TEMA } from '../tema/tema'
import { cierreDeTurno, facturaDeVenta, notaDeCreditoDeVenta, pulsoDeCajon, ticketDePagoACuenta, ticketDeVenta } from '../impresion/plantillas'
import type {
  ArticuloEscaneado,
  ClienteListado,
  ComprobanteEmitido,
  DatosDeFacturaFiscal,
  FiscalDeVenta,
  MedioPagoListado,
  PaginaDe,
  ParametroResuelto,
  PuntoVentaListado,
  ResumenDeCierrePorRetiro,
  TurnoResumen,
  UsuarioAutenticado,
  VentaDeTurnoListado,
} from '../api/tipos'
import type { DispositivoActual } from '../api/dispositivos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

/** Simula una venta en espera sin pasar por el almacén: lo que se prueba acá es cómo la ve el header, no la persistencia. */
const controlDeEspera = vi.hoisted(() => ({ conUnaVentaEnEspera: false }))
vi.mock('./useVentasEnEspera', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('./useVentasEnEspera')>()
  return {
    ...real,
    useVentasEnEspera: (...args: Parameters<typeof real.useVentasEnEspera>) => {
      const resultado = real.useVentasEnEspera(...args)
      if (!controlDeEspera.conUnaVentaEnEspera) return resultado
      const venta = { id: 'e1', puestaEn: '2026-12-06T12:00:00.000Z', lineas: [], cliente: null, conEnvio: null, total: 100 }
      return { ...resultado, cargadas: true, ventas: [venta] }
    },
  }
})

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: vi.fn(),
    delete: vi.fn(),
  },
  alPerderLaSesion: () => () => {},
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
    get esNoAutenticado() {
      return this.estado === 401
    }
  },
  // stage-pos-venta-offline-web: este árbol monta `Pos.tsx` (vía la ruta `/vender`), que ahora
  // hace `instanceof ErrorDeRed` (`useSincronizacionOffline`) — sin este mock el símbolo importado
  // queda `undefined` bajo este `vi.mock` y ese `instanceof` tira `TypeError`.
  ErrorDeRed: class ErrorDeRedMock extends Error {
    causa: unknown
    constructor(causa: unknown) {
      super('No se pudo contactar al servidor. Revisá tu conexión.')
      this.causa = causa
    }
  },
}))

const obtenerPerfilMock = vi.fn()
const actualizarPerfilMock = vi.fn()
vi.mock('../api/perfil', () => ({
  clienteDePerfil: {
    obtener: () => obtenerPerfilMock(),
    actualizar: (datos: unknown) => actualizarPerfilMock(datos),
    cambiarPassword: vi.fn(),
  },
}))

const terminarSesionLocalDelPosMock = vi.fn(() => Promise.resolve())
vi.mock('./finDeSesionLocal', () => ({
  terminarSesionLocalDelPos: () => terminarSesionLocalDelPosMock(),
}))

const abrirConfiguracionMock = vi.fn()
const imprimirMock = vi.fn()
let escritorioMock = false
vi.mock('../impresion/impresora', () => ({
  enEscritorio: () => escritorioMock,
  abrirConfiguracion: (...args: unknown[]) => abrirConfiguracionMock(...args),
  imprimir: (...args: unknown[]) => imprimirMock(...args),
}))

const DISPOSITIVO: DispositivoActual = {
  id: 1,
  nombre: 'Caja 1',
  idPuntoVenta: 7,
  puntoVenta: { numero: 1, nombre: 'Local Centro' },
  empresa: { nombre: 'Almacén Demo' },
}

/** Mismo `ContextoDeImpresion` que arma `ShellPos` internamente a partir de `DISPOSITIVO`/la
 * sesión — se usa para reconstruir los bytes esperados (`reporteZ`/`ticketDeVenta`) y verificar
 * el ORDEN real en que la cola FIFO del shell los manda (Fix judgment-day R2-1). */
const CONTEXTO_DE_IMPRESION_SHELL = {
  empresa: DISPOSITIVO.empresa.nombre,
  puntoVenta: `PV ${DISPOSITIVO.puntoVenta.numero} — ${DISPOSITIVO.puntoVenta.nombre}`,
  cajero: 'jperez',
}

function usuarioFixture(): UsuarioAutenticado {
  return {
    id: 4,
    usuario: 'jperez',
    mail: 'jperez@ways.test',
    rolId: ROL.Vendedor,
    rol: 'Vendedor',
    ultimaConexion: null,
    idTenant: 1,
  }
}

function puntoVentaFixture(): PuntoVentaListado {
  return {
    id: 7,
    idTenant: 1,
    idEmpresa: 3,
    nombre: 'Local Centro',
    domicilio: null,
    horario: null,
    whatsapp: null,
    instagram: null,
    facebook: null,
    web: null,
    nombreTenant: 'Tenant Demo',
    razonSocialEmpresa: 'Empresa Demo',
    modo: 'Web',
  }
}

const consumidorFinal: ClienteListado = {
  id: 1,
  numero: 1,
  nombre: 'Consumidor Final',
  apellido: null,
  razonSocial: null,
  tipoDocumento: null,
  numeroDocumento: null,
  idCondicionFiscal: 1,
  nacimiento: null,
  domicilio: null,
  telefono: null,
  celular: null,
  email: null,
  observaciones: null,
  idListaPrecio: 1,
  limiteCredito: 0,
  creditoIlimitado: true,
  saldo: 0,
  activo: true,
  idEmpresa: null,
  esConsumidorFinal: true,
}

const medioEfectivo: MedioPagoListado = {
  id: 1,
  nombre: 'Efectivo',
  activo: true,
  idEmpresa: null,
  orden: 1,
  comportamiento: 'Efectivo',
  admiteVuelto: true,
  requiereReferencia: false,
  recargoPorcentaje: null,
  porcentajeFacturacion: 0,
}

function turnoAbiertoFixture(sobrescribir: Partial<TurnoResumen> = {}): TurnoResumen {
  return {
    id: 501,
    idPuntoVenta: 7,
    idEmpleadoApertura: 4,
    idEmpleadoCierre: null,
    fechaApertura: '2026-09-16T12:00:00Z',
    fechaCierre: null,
    fondoInicial: 500,
    estado: 'Abierto',
    observaciones: null,
    ...sobrescribir,
  }
}

/** `ResumenDeCierrePorRetiro` — respuesta de `POST cierre-por-retiro` (stage-pos-retiros-y-
 * cierre-por-retiro, etapa 5). Se usa para reconstruir los bytes esperados del comprobante de
 * cierre (`cierreDeTurno`) y verificar el ORDEN real en que la cola FIFO del shell los manda. */
function resumenCierreFixture(sobrescribir: Partial<ResumenDeCierrePorRetiro> = {}): ResumenDeCierrePorRetiro {
  return {
    idTurnoCaja: 501,
    puntoVenta: { id: 7, numero: 7, nombre: 'Local Centro' },
    fechaApertura: '2026-09-16T12:00:00-03:00',
    fechaCierre: '2026-09-16T20:00:00-03:00',
    vendedor: 'jperez',
    empleadoCierre: 'jperez',
    fondoInicial: 500,
    ventasPorMedio: [{ idMedioPago: 1, nombre: 'Efectivo', comportamiento: 'Efectivo', importe: 640 }],
    totalVentas: 640,
    totalDigitales: 0,
    totalEfectivo: 640,
    ventasACuentaCorriente: 0,
    retiros: [],
    totalRetiros: 0,
    ventasEnEfectivoNetas: 640,
    gastosEnEfectivo: 0,
    refuerzos: 0,
    diferencia: 0,
    ...sobrescribir,
  }
}

const RUTA_MOVIMIENTOS = '/caja/turnos/501/movimientos'
const RUTA_CIERRE_POR_RETIRO = '/caja/turnos/501/cierre-por-retiro'

/** Echo mínimo de `MovimientoRegistrado` — alcanza para las auditorías (`AperturaCajon`,
 * `Retiro`) del nuevo flujo: ninguna pantalla lee más que el `tipo`/`importe` que ya mandó. */
function movimientoRegistradoFixture(cuerpo: unknown) {
  return { id: 1, idTurnoCaja: 501, ...(cuerpo as object), idEmpleado: 4, creadoEl: '2026-09-16T18:00:00Z' }
}

function articuloEscaneadoFixture(): ArticuloEscaneado {
  return { idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', codigoBarra: '7790001234567', cantidad: 1, acumulaEnVenta: true }
}

/** Fila de "Ventas del turno" para un `comprobante` ya emitido — mismos datos, la forma que
 * espera `GET /api/ventas/por-turno/{idTurno}` (`ServicioDeVentas.ListarPorTurnoAsync`). */
function ventaDeTurnoDesdeComprobante(comprobante: ComprobanteEmitido): VentaDeTurnoListado {
  return {
    id: comprobante.id,
    numero: comprobante.numero,
    numeroVisible: comprobante.numeroVisible,
    estado: comprobante.estado,
    fecha: comprobante.fecha,
    idCliente: comprobante.idCliente,
    nombreCliente: 'Consumidor Final',
    total: comprobante.total,
    descuentoManualTotal: comprobante.descuentoManualTotal,
    recargoManualTotal: comprobante.recargoManualTotal,
    mediosDePago: comprobante.pagos.map((p) => ({ idMedioPago: p.idMedioPago, nombre: medioEfectivo.nombre, importe: p.importe - p.vuelto })),
  }
}

function comprobanteEmitidoFixture(): ComprobanteEmitido {
  return {
    id: 900,
    numero: 1,
    numeroVisible: '0007-00000001',
    estado: 'Emitido',
    fecha: '2026-09-16T15:30:00Z',
    idPuntoVenta: 7,
    idCliente: 1,
    idComprobanteAsociado: null,
    subtotal: 100,
    descuentoTotal: 0,
    descuentoManualTotal: 0,
    recargoManualTotal: 0,
    total: 100,
    direccionEntrega: null,
    observaciones: null,
    items: [
      {
        orden: 1,
        idArticulo: 1,
        descripcion: 'Coca Cola 1L',
        codigoBarra: '7790001234567',
        idArea: 1,
        idListaPrecio: 1,
        idOferta: null,
        idAlicuotaIva: 1,
        porcentajeIva: 21,
        cantidad: 1,
        precioUnitario: 100,
        descuento: 0,
        total: 100,
        idLote: null,
        codigoLote: null,
        loteVencido: false,
        ajusteManualPorcentaje: null,
        ajusteManual: 0,
      },
    ],
    pagos: [{ idMedioPago: 1, importe: 100, referencia: null, vuelto: 0 }],
    idPresupuestoOrigen: null,
  }
}

/** Rutas que consume `Pos.tsx` una vez dentro del shell — se agregan al mock general para que la
 * pantalla de venta no se quede en un aviso de error, sin que este archivo tenga que probar de
 * nuevo el checkout (ya cubierto por `Pos.test.tsx`). Cada test de "Cerrar caja" suma encima las
 * rutas de caja que le hacen falta. */
function mockearRutasDePos(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = sobrescribir?.(ruta)
    if (propia) return propia

    if (ruta === '/clientes') {
      const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
      return Promise.resolve(pagina)
    }
    if (ruta === '/catalogos/medios-pago') return Promise.resolve<MedioPagoListado[]>([medioEfectivo])
    if (ruta.startsWith('/parametros/tolerancia_pago')) return Promise.resolve<ParametroResuelto>({ clave: 'tolerancia_pago', valor: '10' })
    if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.resolve<ArticuloEscaneado>(articuloEscaneadoFixture())
    // stage-pos-turno-y-foco: turno ABIERTO por defecto — `Pos.tsx` lo consulta apenas monta
    // (ya no es el header del shell quien lo resuelve al hacer click en "Cerrar caja"); los tests
    // dedicados al turno cerrado sobrescriben esta ruta explícitamente.
    if (ruta.startsWith('/caja/turnos/abierto')) return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

/** POST que consume una venta libre de `Pos.tsx` (resolución de precio + checkout) — separado de
 * `mockearRutasDePos` porque el aviso de impresión del shell (Fix judgment-day W1/W2) es lo único
 * que estos tests necesitan de una venta, el checkout en sí ya está cubierto por `Pos.test.tsx`. */
function mockearVentaExitosa(comprobante: ComprobanteEmitido = comprobanteEmitidoFixture()) {
  apiPostMock.mockImplementation((ruta: string) => {
    if (ruta === '/ofertas/resolver') {
      return Promise.resolve([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }])
    }
    if (ruta === '/ventas') return Promise.resolve(comprobante)
    return Promise.resolve(undefined)
  })
}

/** El cliente por defecto llegó a la caja del selector de la cabecera del carrito: espera al dato, no a la caja. */
async function esperarAlConsumidorFinal() {
  await waitFor(() => expect(screen.getByLabelText('Cliente')).toHaveValue('#1 — Consumidor Final'))
}

/** Deja una venta completa emitida en pantalla (`/vender`, medio Efectivo por el total) — punto de
 * partida de los tests de impresión del ticket de venta (Fix judgment-day W1/W2). */
async function completarVenta({ facturar = false }: { facturar?: boolean } = {}) {
  await esperarAlConsumidorFinal()
  await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
  await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  await screen.findByText('Coca Cola 1L')
  await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
  const importe = await screen.findByLabelText('Importe de Efectivo (fila 1)')
  await userEvent.type(importe, '100')
  if (facturar) await userEvent.click(screen.getByRole('checkbox', { name: 'Facturar' }))
  await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
  await screen.findByText(/Venta 0007-00000001/)
}

/** Abre un menú desplegable del header y devuelve su lista. */
async function abrirMenu(menu: string): Promise<HTMLElement> {
  const boton = await screen.findByRole('button', { name: menu })
  await userEvent.click(boton)
  return document.getElementById(boton.getAttribute('aria-controls') as string) as HTMLElement
}

/** Abre un menú desplegable del header y elige uno de sus ítems (enlace o acción). */
async function elegirDeMenu(menu: string, item: string) {
  const lista = await abrirMenu(menu)
  await userEvent.click(within(lista).getByText(item))
}

async function abrirMenuDeUsuario(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: 'Menú de jperez' }))
  return screen.getByRole('menu', { name: 'Usuario' })
}

async function cerrarSesionDesdeElMenu() {
  const menu = await abrirMenuDeUsuario()
  await userEvent.click(within(menu).getByRole('menuitem', { name: 'Cerrar sesión' }))
}

function textosDeItems(lista: HTMLElement): string[] {
  return Array.from(lista.querySelectorAll('.dropdown-item')).map((i) => i.textContent ?? '')
}

function renderShell(ruta = '/vender') {
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <ShellPos dispositivo={DISPOSITIVO} usuario={usuarioFixture()} puntoVenta={puntoVentaFixture()} alCerrarSesion={vi.fn()} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  controlDeEspera.conUnaVentaEnEspera = false
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPostMock.mockResolvedValue(undefined)
  abrirConfiguracionMock.mockReset()
  obtenerPerfilMock.mockReset()
  actualizarPerfilMock.mockReset()
  obtenerPerfilMock.mockResolvedValue({ usuario: 'jperez', mail: 'jperez@ways.test', rol: 'Vendedor', ultimaConexion: null, passwordActualizadaEl: null })
  imprimirMock.mockReset()
  imprimirMock.mockResolvedValue({ ok: true })
  escritorioMock = false
  mockearRutasDePos()
  establecerTokenDeSesionBearer(null)
})

describe('ShellPos', () => {
  it('el header muestra la marca y el PV, sin el nombre de la empresa ni el usuario junto al PV', async () => {
    renderShell()
    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement
    const pv = within(banner).getByText('PV 1 — Local Centro')
    expect(pv).toBeInTheDocument()
    expect(pv.textContent).not.toContain('jperez')
    expect(within(banner).queryByText('Almacén Demo')).not.toBeInTheDocument()
  })

  it('sin escritorio (enEscritorio false), no aparece el engranaje "Configuración"', async () => {
    renderShell()
    await screen.findByRole('img', { name: 'Ways' })
    expect(screen.queryByRole('button', { name: 'Configuración' })).not.toBeInTheDocument()
  })

  it('con escritorio, el engranaje "Configuración" invoca abrirConfiguracion', async () => {
    escritorioMock = true
    renderShell()
    const engranaje = await screen.findByRole('button', { name: 'Configuración' })
    expect(engranaje).toHaveAttribute('title', 'Configuración')
    await userEvent.click(engranaje)
    expect(abrirConfiguracionMock).toHaveBeenCalledTimes(1)
  })

  it('"Pagos" navega a la pantalla de pagos del turno', async () => {
    mockearRutasDePos((ruta) => {
      if (ruta === '/caja/turnos/abierto?idPuntoVenta=7') return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      if (ruta === '/proveedores/opciones') return Promise.resolve([])
      if (ruta === '/caja/turnos/501/detalle') {
        return Promise.resolve({
          resumen: {
            idTurnoCaja: 501,
            idMedioAncla: 1,
            medios: [],
            cantidadTickets: 0,
            primerTicket: null,
            ultimoTicket: null,
            ingresosPorArea: [],
            egresos: { porCategoria: [], porArea: [], retiros: 0 },
          },
          tickets: [],
          gastos: [],
        })
      }
      return undefined
    })
    renderShell()

    await elegirDeMenu('Caja', 'Pagos')

    expect(await screen.findByText('Pagos del turno')).toBeInTheDocument()
    expect(await screen.findByText('Este turno todavía no tiene pagos.')).toBeInTheDocument()
  })

  it('la ruta vieja /gastos-del-turno redirige a la pantalla de pagos del turno', async () => {
    mockearRutasDePos((ruta) => {
      if (ruta === '/caja/turnos/abierto?idPuntoVenta=7') return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      if (ruta === '/proveedores/opciones') return Promise.resolve([])
      if (ruta === '/caja/turnos/501/detalle') {
        return Promise.resolve({
          resumen: {
            idTurnoCaja: 501,
            idMedioAncla: 1,
            medios: [],
            cantidadTickets: 0,
            primerTicket: null,
            ultimoTicket: null,
            ingresosPorArea: [],
            egresos: { porCategoria: [], porArea: [], retiros: 0 },
          },
          tickets: [],
          gastos: [],
        })
      }
      return undefined
    })
    renderShell('/gastos-del-turno')

    expect(await screen.findByText('Pagos del turno')).toBeInTheDocument()
  })

  it('"Cerrar sesión" llama a POST /auth/logout y avisa alCerrarSesion', async () => {
    const alCerrarSesion = vi.fn()
    render(
      <MemoryRouter initialEntries={['/vender']}>
        <ShellPos dispositivo={DISPOSITIVO} usuario={usuarioFixture()} puntoVenta={puntoVentaFixture()} alCerrarSesion={alCerrarSesion} />
      </MemoryRouter>,
    )

    await cerrarSesionDesdeElMenu()

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/auth/logout'))
    await waitFor(() => expect(alCerrarSesion).toHaveBeenCalledTimes(1))
  })

  /**
   * judgment-day ronda 1 (FIX 2a, BLOCKER) + FIX 6: sin esta prueba, borrar la línea
   * `establecerTokenDeSesionBearer(null)` de `cerrarSesion` (`ShellPos.tsx`) no hacía fallar
   * ningún test — "Cerrar sesión" quedaba probado solo por el POST y el callback, nunca por si el
   * bearer EN MEMORIA (que `cliente.ts` sigue adjuntando a cada request bajo Tauri) de verdad se
   * soltaba.
   *
   * Mutación probada a mano: comentando esa línea en `ShellPos.tsx`, este test pasa de VERDE a
   * ROJO (`tokenDeSesionBearerActual()` sigue devolviendo `'token-de-sesion-viva'` después del
   * click) — restaurada la línea, vuelve a VERDE.
   */
  it('"Cerrar sesión" también limpia el bearer EN MEMORIA (FIX 2a) — sin esto, cliente.ts seguía adjuntándolo a cada request', async () => {
    establecerTokenDeSesionBearer('token-de-sesion-viva')
    render(
      <MemoryRouter initialEntries={['/vender']}>
        <ShellPos dispositivo={DISPOSITIVO} usuario={usuarioFixture()} puntoVenta={puntoVentaFixture()} alCerrarSesion={vi.fn()} />
      </MemoryRouter>,
    )

    await cerrarSesionDesdeElMenu()

    await waitFor(() => expect(tokenDeSesionBearerActual()).toBeNull())
  })

  it('"Cerrar sesión" termina la sesión local: sesión persistida e instantánea guardada', async () => {
    terminarSesionLocalDelPosMock.mockClear()
    render(
      <MemoryRouter initialEntries={['/vender']}>
        <ShellPos dispositivo={DISPOSITIVO} usuario={usuarioFixture()} puntoVenta={puntoVentaFixture()} alCerrarSesion={vi.fn()} />
      </MemoryRouter>,
    )

    await cerrarSesionDesdeElMenu()

    await waitFor(() => expect(terminarSesionLocalDelPosMock).toHaveBeenCalledTimes(1))
  })
})

describe('ShellPos — los controles de caja viven en el header, portaleados desde Pos.tsx (stage-pos-caja-en-cabecera)', () => {
  /**
   * stage-pos-caja-en-cabecera: la acción de caja se mueve del panel lateral de `Pos.tsx` al
   * header oscuro del shell — `ShellPos` reserva un contenedor vacío ahí y `Pos.tsx` portalea sus
   * controles (badge + "Abrir caja"/"Cerrar caja"/"Retirar", lógica de turno intacta) vía
   * `RanuraHeaderPosContext` (ver el doc-comment de `ShellPos.tsx`). Este describe reemplaza al
   * viejo "'Cerrar caja' vive en la pantalla de venta, no en el header" (etapa anterior).
   */
  it('con un turno abierto, el header muestra el chip "Caja abierta" y el menú Caja ofrece "Cerrar turno" y "Retirar efectivo" (nunca "Abrir turno")', async () => {
    mockearRutasDePos((ruta) => (ruta === '/caja/turnos/abierto?idPuntoVenta=7' ? Promise.resolve<TurnoResumen>(turnoAbiertoFixture()) : undefined))
    renderShell()

    // `Box.tsx` también renderiza su propio `<header>` (título de cada caja), así que el header
    // del shell se ubica por contenido (el nombre de la empresa, único ahí) en vez de por rol —
    // con varios `<header>` en pantalla, `getByRole('banner')` es ambiguo (`dom-accessibility-api`
    // no aplica la regla contextual de "banner solo fuera de main/article/etc.").
    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement
    expect(await within(banner).findByText('Caja abierta')).toBeInTheDocument()
    expect(within(banner).queryByRole('button', { name: 'Cerrar caja' })).not.toBeInTheDocument()
    expect(within(banner).queryByRole('button', { name: 'Retirar' })).not.toBeInTheDocument()

    const lista = await abrirMenu('Caja')
    expect(textosDeItems(lista)).toEqual(['Ventas del turno', 'Historial de turnos', 'Pagos', 'Retirar efectivo', 'Cerrar turno'])
    expect(within(lista).getByText('Cerrar turno')).toBeEnabled()
    expect(within(lista).getByText('Retirar efectivo')).toBeEnabled()
    expect(apiGetMock).toHaveBeenCalledWith('/caja/turnos/abierto?idPuntoVenta=7')
  })

  it('con ventas en espera, "Cerrar turno" del menú Caja queda deshabilitado con el motivo', async () => {
    controlDeEspera.conUnaVentaEnEspera = true
    mockearRutasDePos((ruta) => (ruta === '/caja/turnos/abierto?idPuntoVenta=7' ? Promise.resolve<TurnoResumen>(turnoAbiertoFixture()) : undefined))
    renderShell()
    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement
    await within(banner).findByText('Caja abierta')

    const lista = await abrirMenu('Caja')

    const cerrar = within(lista).getByText('Cerrar turno')
    expect(cerrar).toBeDisabled()
    expect(cerrar).toHaveAttribute('title', 'Hay ventas en espera')
    expect(within(lista).getByText('Retirar efectivo')).toBeEnabled()
  })

  it('sin turno abierto, el header muestra "Caja cerrada" y el menú Caja ofrece "Abrir turno" (nunca "Cerrar turno"); "Retirar efectivo" queda deshabilitado, no oculto', async () => {
    mockearRutasDePos((ruta) => (ruta === '/caja/turnos/abierto?idPuntoVenta=7' ? Promise.resolve(null) : undefined))
    renderShell()

    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement
    expect(await within(banner).findByText('Caja cerrada')).toBeInTheDocument()
    expect(within(banner).queryByRole('button', { name: 'Abrir caja' })).not.toBeInTheDocument()

    const lista = await abrirMenu('Caja')
    expect(textosDeItems(lista)).toEqual(['Ventas del turno', 'Historial de turnos', 'Pagos', 'Retirar efectivo', 'Abrir turno'])
    expect(within(lista).getByText('Abrir turno')).toBeEnabled()
    expect(within(lista).getByText('Retirar efectivo')).toBeDisabled()
    expect(screen.getByText('Caja cerrada: abrí la caja para vender.')).toBeInTheDocument()
  })

  it('un 409 turno_no_abierto durante el cobro apaga "Caja abierta"/"Cerrar caja"/"Retirar" del header mientras el gate está arriba (judgment-day JD-E2-1)', async () => {
    mockearRutasDePos()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ofertas/resolver') {
        return Promise.resolve([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }])
      }
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
      }
      return Promise.resolve(undefined)
    })
    renderShell()

    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement
    await within(banner).findByText('Caja abierta')

    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText('Importe de Efectivo (fila 1)')
    await userEvent.type(importe, '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await screen.findByText('No hay un turno abierto')
    // El 409 es la confirmación más autoritativa de que el turno está cerrado — el header nunca
    // puede seguir mostrando "Caja abierta"/"Cerrar caja"/"Retirar" habilitados mientras el propio
    // gate dice que no hay turno abierto.
    expect(within(banner).queryByText('Caja abierta')).not.toBeInTheDocument()
    expect(within(banner).getByText('Caja cerrada')).toBeInTheDocument()
    const lista = await abrirMenu('Caja')
    expect(within(lista).queryByText('Cerrar turno')).not.toBeInTheDocument()
    expect(within(lista).getByText('Retirar efectivo')).toBeDisabled()
  })

  /**
   * stage-pos-retiros-y-cierre-por-retiro (etapa 5): "Cerrar caja" del escritorio reemplaza a la
   * navegación clásica a `CierreDeCaja` — el cierre se resuelve íntegro en esta misma pantalla
   * (dos modales + dos trabajos de impresión), la pantalla NUNCA navega.
   */
  it('cerrar caja por retiro: header pasa a "Caja cerrada", nunca navega, imprime el pulso de cajón y el comprobante de cierre en ese orden', async () => {
    const resumen = resumenCierreFixture()
    mockearRutasDePos()
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta === RUTA_MOVIMIENTOS) return Promise.resolve(movimientoRegistradoFixture(cuerpo))
      if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumen)
      return Promise.resolve(undefined)
    })
    renderShell()

    await elegirDeMenu('Caja', 'Cerrar turno')
    const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
    await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

    const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
    await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
    await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
    await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
    // Nunca navegó — el link "Vender" del header (siempre presente en el shell) sigue siendo la
    // única prueba de que seguimos ahí; nunca aparece nada de la vieja pantalla de cierre clásica.
    expect(screen.getByRole('link', { name: 'Vender' })).toBeInTheDocument()
    expect(screen.queryByText(/Cierre de turno/)).not.toBeInTheDocument()

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(2))
    expect(imprimirMock.mock.calls[0][0]).toEqual(pulsoDeCajon())
    expect(imprimirMock.mock.calls[1][0]).toEqual(cierreDeTurno(resumen, CONTEXTO_DE_IMPRESION_SHELL))
  })
})

describe('ShellPos — ticket de venta de un cliente identificado', () => {
  const medioCuentaCorriente: MedioPagoListado = {
    ...medioEfectivo,
    id: 3,
    nombre: 'Cuenta corriente',
    orden: 3,
    comportamiento: 'CuentaCorriente',
    admiteVuelto: false,
  }
  const clienteIdentificado: ClienteListado = {
    ...consumidorFinal,
    id: 2,
    numero: 2,
    nombre: 'Juan',
    apellido: 'Perez',
    limiteCredito: 5000,
    creditoIlimitado: false,
    saldo: 500,
    esConsumidorFinal: false,
  }

  /** Elige el cliente identificado en la cabecera del carrito y cobra $100 con el medio dado. */
  async function venderAlClienteIdentificado(medio: MedioPagoListado) {
    await esperarAlConsumidorFinal()
    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.click(await screen.findByRole('option', { name: /Juan Perez/ }))
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medio.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medio.nombre} (fila 1)`), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText(/Venta 0007-00000001/)
  }

  function mockearClientesYMedios() {
    mockearRutasDePos((ruta) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal, clienteIdentificado], total: 2, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta === '/catalogos/medios-pago') return Promise.resolve<MedioPagoListado[]>([medioEfectivo, medioCuentaCorriente])
      return undefined
    })
  }

  it('una venta cobrada a cuenta corriente imprime el cliente con el saldo anterior de la pantalla y el nuevo con lo cobrado a cuenta', async () => {
    escritorioMock = true
    mockearClientesYMedios()
    const comprobante = { ...comprobanteEmitidoFixture(), pagos: [{ idMedioPago: 3, importe: 100, referencia: null, vuelto: 0 }] }
    mockearVentaExitosa(comprobante)
    renderShell()

    await venderAlClienteIdentificado(medioCuentaCorriente)

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(
      ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo, medioCuentaCorriente], {
        cliente: { numero: 2, nombre: 'Juan Perez', saldoAntes: 500, saldoDespues: 600, estimado: true },
      }),
    )
  })

  it('con el saldo leído del servidor al elegir el cliente y la cola vacía, los saldos salen sin marca de estimado', async () => {
    escritorioMock = true
    mockearRutasDePos((ruta) => {
      if (ruta === '/clientes/2') return Promise.resolve(clienteIdentificado)
      return undefined
    })
    mockearClientesYMedios()
    const base = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) => (ruta === '/clientes/2' ? Promise.resolve(clienteIdentificado) : base(ruta)))
    const comprobante = { ...comprobanteEmitidoFixture(), pagos: [{ idMedioPago: 3, importe: 100, referencia: null, vuelto: 0 }] }
    mockearVentaExitosa(comprobante)
    renderShell()

    await venderAlClienteIdentificado(medioCuentaCorriente)

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(
      ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo, medioCuentaCorriente], {
        cliente: { numero: 2, nombre: 'Juan Perez', saldoAntes: 500, saldoDespues: 600, estimado: false },
      }),
    )
  })

  it('una venta cobrada en efectivo imprime el mismo saldo antes y después', async () => {
    escritorioMock = true
    mockearClientesYMedios()
    const comprobante = comprobanteEmitidoFixture()
    mockearVentaExitosa(comprobante)
    renderShell()

    await venderAlClienteIdentificado(medioEfectivo)

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(
      ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo, medioCuentaCorriente], {
        cliente: { numero: 2, nombre: 'Juan Perez', saldoAntes: 500, saldoDespues: 500, estimado: true },
      }),
    )
  })

  it('una venta con envío imprime el domicilio de entrega y el teléfono del cliente (el celular si no tiene teléfono)', async () => {
    escritorioMock = true
    const clienteConDomicilio: ClienteListado = { ...clienteIdentificado, domicilio: 'Mitre 123', telefono: null, celular: '11-5555-0000' }
    mockearRutasDePos((ruta) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal, clienteConDomicilio], total: 2, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta === '/catalogos/medios-pago') return Promise.resolve<MedioPagoListado[]>([medioEfectivo, medioCuentaCorriente])
      if (ruta.startsWith('/parametros/importe_envio')) return Promise.resolve({ clave: 'importe_envio', valor: '0' })
      return undefined
    })
    const comprobante = { ...comprobanteEmitidoFixture(), direccionEntrega: 'Mitre 123' }
    mockearVentaExitosa(comprobante)
    renderShell()
    await esperarAlConsumidorFinal()
    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.click(await screen.findByRole('option', { name: /Juan Perez/ }))
    await userEvent.click(screen.getByLabelText('Con envío'))
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText(/Venta 0007-00000001/)

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(
      ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo, medioCuentaCorriente], {
        cliente: { numero: 2, nombre: 'Juan Perez', saldoAntes: 500, saldoDespues: 500, estimado: true },
        telefonoDeEntrega: '11-5555-0000',
      }),
    )
  })

  it('el Consumidor Final imprime el ticket de siempre, sin cliente ni saldos', async () => {
    escritorioMock = true
    mockearClientesYMedios()
    mockearVentaExitosa()
    renderShell()

    await completarVenta()

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(ticketDeVenta(comprobanteEmitidoFixture(), CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo, medioCuentaCorriente]))
  })
})

describe('ShellPos — factura en lugar del ticket', () => {
  const datosDeFactura: DatosDeFacturaFiscal = {
    idComprobante: 7,
    codigoTipoComprobante: 'FB',
    letra: 'B',
    puntoDeVentaFiscal: 3,
    numero: 12,
    fecha: '2026-10-14',
    cae: '70123456789012',
    caeVencimiento: '2026-10-24',
    payloadQr: null,
    observaciones: [],
  }

  function conFiscal(estado: FiscalDeVenta['estado'], comprobante: DatosDeFacturaFiscal | null): ComprobanteEmitido {
    return { ...comprobanteEmitidoFixture(), fiscal: { estado, motivo: 'forzada', idFacturacion: 4, error: null, comprobante } }
  }

  it('una venta forzada con factura aprobada imprime la factura y no el ticket', async () => {
    escritorioMock = true
    mockearRutasDePos()
    const comprobante = conFiscal('aprobado', datosDeFactura)
    mockearVentaExitosa(comprobante)
    renderShell()

    await completarVenta({ facturar: true })

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(facturaDeVenta(comprobante, datosDeFactura, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo]))
    expect(imprimirMock.mock.calls[0][0]).not.toEqual(ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo]))
  })

  it.each(['pendiente', 'rechazado', 'sin_decidir'] as const)('con la factura en estado %s imprime el ticket', async (estado) => {
    escritorioMock = true
    mockearRutasDePos()
    const comprobante = conFiscal(estado, datosDeFactura)
    mockearVentaExitosa(comprobante)
    renderShell()

    await completarVenta({ facturar: true })

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo]))
  })

  it('una venta que no seguro se factura imprime el ticket aunque el servidor ya haya aprobado la factura', async () => {
    escritorioMock = true
    mockearRutasDePos()
    const comprobante = conFiscal('aprobado', datosDeFactura)
    mockearVentaExitosa(comprobante)
    renderShell()

    await completarVenta()

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(ticketDeVenta({ ...comprobante, fiscal: undefined }, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo]))
  })
})

describe('ShellPos — recibo del pago a cuenta', () => {
  const clienteConDeuda: ClienteListado = {
    ...consumidorFinal,
    id: 2,
    numero: 2,
    nombre: 'Juan',
    apellido: 'Perez',
    limiteCredito: 5000,
    creditoIlimitado: false,
    saldo: 500,
    esConsumidorFinal: false,
  }

  async function registrarPagoDe300() {
    await esperarAlConsumidorFinal()
    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.click(await screen.findByRole('option', { name: /Juan Perez/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalle' }))
    await screen.findByText('$ 500,00', { selector: '.fs-5' })
    await userEvent.click(screen.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Ingresar pago a cuenta' })
    const pago = within(screen.getAllByRole('dialog').at(-1)!)
    await userEvent.selectOptions(pago.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(pago.getByLabelText('Importe'), '300')
    await waitFor(() => expect(pago.getByRole('button', { name: 'Registrar pago' })).toBeEnabled())
    await userEvent.click(pago.getByRole('button', { name: 'Registrar pago' }))
  }

  function prepararPago() {
    const comprobante: ComprobanteEmitido = {
      ...comprobanteEmitidoFixture(),
      numeroVisible: '0007-00000900',
      items: [],
      pagos: [{ idMedioPago: 1, importe: 300, referencia: null, vuelto: 0 }],
    }
    let consultas = 0
    mockearRutasDePos((ruta) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal, clienteConDeuda], total: 2, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes') return Promise.resolve([])
      if (ruta.startsWith('/clientes/2/cuenta-corriente')) {
        consultas += 1
        const saldo = consultas === 1 ? 500 : 200
        return Promise.resolve({
          header: { saldo, limiteCredito: 5000, creditoIlimitado: false, disponibilidad: 5000 - saldo },
          movimientos: [],
          historico: false,
          desde: null,
          hasta: null,
        })
      }
      if (ruta === '/clientes/2') return Promise.resolve(clienteConDeuda)
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/clientes/2/cuenta-corriente/pagos' ? Promise.resolve(comprobante) : Promise.resolve(undefined),
    )
    return comprobante
  }

  it('imprime el recibo por la cola del shell, con el cajón y los saldos del servidor', async () => {
    escritorioMock = true
    const comprobante = prepararPago()
    renderShell()

    await registrarPagoDe300()

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(
      ticketDePagoACuenta(
        { comprobante, cliente: { numero: 2, nombre: 'Juan Perez' }, saldoAnterior: 500, saldoNuevo: 200 },
        CONTEXTO_DE_IMPRESION_SHELL,
        [medioEfectivo],
      ),
    )
  })

  it('si la impresión falla el pago sigue registrado: queda el aviso con "Reimprimir", que reenvía los mismos bytes', async () => {
    escritorioMock = true
    prepararPago()
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()

    await registrarPagoDe300()

    expect(await screen.findByText('No se pudo imprimir el recibo del pago a cuenta: sin papel')).toBeInTheDocument()
    expect(await screen.findByText('Pago registrado: comprobante 0007-00000900.')).toBeInTheDocument()
    const bytesOriginales = imprimirMock.mock.calls[0][0]

    imprimirMock.mockResolvedValueOnce({ ok: true })
    await userEvent.click(screen.getByRole('button', { name: 'Reimprimir' }))
    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(2))
    expect(imprimirMock.mock.calls[1][0]).toEqual(bytesOriginales)
  })
})

describe('ShellPos — aviso persistente de impresión (Fix judgment-day W1/W2: el shell es el único dueño de la impresión)', () => {
  it('si falla la impresión del ticket de venta, muestra el aviso con "Reimprimir" — reimprimir reenvía los mismos bytes y el aviso se limpia solo al tener éxito', async () => {
    mockearRutasDePos()
    mockearVentaExitosa()
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'impresora desconectada' })
    renderShell()

    await completarVenta()

    expect(await screen.findByText('No se pudo imprimir el ticket de venta: impresora desconectada')).toBeInTheDocument()
    expect(imprimirMock).toHaveBeenCalledTimes(1)
    const bytesOriginales = imprimirMock.mock.calls[0][0]

    imprimirMock.mockResolvedValueOnce({ ok: true })
    await userEvent.click(screen.getByRole('button', { name: 'Reimprimir' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(2))
    expect(imprimirMock.mock.calls[1][0]).toEqual(bytesOriginales)
    await waitFor(() => expect(screen.queryByText(/No se pudo imprimir/)).not.toBeInTheDocument())
  })

  it('"Reimprimir" con reentrancia: dos clicks en el mismo tick disparan un único reintento (react-async-state regla 9)', async () => {
    mockearRutasDePos()
    mockearVentaExitosa()
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'impresora desconectada' })
    renderShell()
    await completarVenta()
    await screen.findByText('No se pudo imprimir el ticket de venta: impresora desconectada')

    let resolverReimpresion: (r: { ok: true }) => void = () => {}
    const pendiente = new Promise<{ ok: true }>((resolve) => {
      resolverReimpresion = resolve
    })
    imprimirMock.mockReturnValueOnce(pendiente)

    const boton = screen.getByRole('button', { name: 'Reimprimir' })
    fireEvent.click(boton)
    fireEvent.click(boton)

    await act(async () => {
      resolverReimpresion({ ok: true })
      await Promise.resolve()
    })

    // 1 auto-impresión fallida + 1 reintento (el segundo click del mismo tick se gateó).
    expect(imprimirMock).toHaveBeenCalledTimes(2)
  })

  it('camino feliz: una venta que imprime bien nunca muestra ningún aviso de impresión', async () => {
    mockearRutasDePos()
    mockearVentaExitosa()
    renderShell()

    await completarVenta()

    expect(screen.queryByText(/No se pudo imprimir/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reimprimir' })).not.toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: el aviso de impresión vive fuera de `<Routes>` en `ShellPos`, así que
   * sobrevive a cualquier navegación del shell (ya no hay una navegación automática al cerrar
   * caja — stage-pos-retiros-y-cierre-por-retiro, etapa 5 — así que esta prueba usa una
   * navegación manual a "Ventas del turno" como vehículo). Evidencia de mutación
   * (mutation-proof-tests regla 2): moviendo el bloque `{avisosDeImpresion.map(...)}` DENTRO del
   * `<main><Routes>` (así se desmonta al navegar a otra ruta), este test falla — no encuentra el
   * texto del aviso tras navegar. Restaurado el bloque a su lugar actual (fuera de `<Routes>`),
   * vuelve a verde.
   */
  it('si falla la impresión del comprobante de cierre, el aviso sobrevive a navegar a otra pantalla del shell', async () => {
    const resumen = resumenCierreFixture()
    mockearRutasDePos()
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta === RUTA_MOVIMIENTOS) return Promise.resolve(movimientoRegistradoFixture(cuerpo))
      if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumen)
      return Promise.resolve(undefined)
    })
    imprimirMock.mockResolvedValueOnce({ ok: true })
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()

    await elegirDeMenu('Caja', 'Cerrar turno')
    const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
    await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))
    const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
    await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
    await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
    await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

    expect(await screen.findByText('No se pudo imprimir el comprobante de cierre de turno: sin papel')).toBeInTheDocument()

    await elegirDeMenu('Caja', 'Ventas del turno')
    expect(screen.getByText('No se pudo imprimir el comprobante de cierre de turno: sin papel')).toBeInTheDocument()
  })

  it('una venta y un cierre por retiro exitosos imprimen cada uno de sus trabajos, sin duplicar', async () => {
    const resumen = resumenCierreFixture()
    mockearRutasDePos()
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta === RUTA_MOVIMIENTOS) return Promise.resolve(movimientoRegistradoFixture(cuerpo))
      if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumen)
      if (ruta === '/ofertas/resolver') {
        return Promise.resolve([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }])
      }
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture())
      return Promise.resolve(undefined)
    })
    renderShell()

    await completarVenta()
    expect(imprimirMock).toHaveBeenCalledTimes(1)

    // El cobro exitoso muestra el modal "Venta finalizada" encima de la pantalla de venta (ya
    // reseteada) — mientras está abierto, "Cerrar caja" queda inerte, así que hace falta
    // cerrarlo con "Aceptar" primero (stage-pos-modales-de-cobro).
    await userEvent.click(screen.getByRole('button', { name: 'Aceptar' }))
    await elegirDeMenu('Caja', 'Cerrar turno')
    const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
    await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))
    const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
    await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
    await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
    await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

    await screen.findByText('Caja cerrada')
    // 1 ticket de venta + pulso de cajón + comprobante de cierre = 3, ninguno duplicado.
    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(3))
  })
})

/** Rutas + POSTs de un flujo de caja de escritorio (Retirar o Cerrar caja por retiro) exitoso, con
 * las de una venta libre sumadas encima — punto de partida de los tests de la cola FIFO (Fix
 * judgment-day ronda 2: R2-1/R2-2, extendido en stage-pos-retiros-y-cierre-por-retiro etapa 5),
 * donde los trabajos de un cierre y un ticket de venta pueden convivir en la cola del mismo
 * shell. */
function mockearFlujoDeCajaDeEscritorio() {
  mockearRutasDePos()
  apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
    if (ruta === RUTA_MOVIMIENTOS) return Promise.resolve(movimientoRegistradoFixture(cuerpo))
    if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumenCierreFixture())
    if (ruta === '/ofertas/resolver') {
      return Promise.resolve([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }])
    }
    if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture())
    return Promise.resolve(undefined)
  })
}

/** Maneja el flujo "Retirar" completo (dos modales) — deja el turno abierto, a diferencia de
 * `cerrarCajaPorRetiro`. */
async function retirarHastaTicket(monto: string) {
  await elegirDeMenu('Caja', 'Retirar efectivo')
  const modalApertura = within(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' }))
  await userEvent.click(modalApertura.getByRole('button', { name: 'Sí' }))
  const modalMonto = within(await screen.findByRole('dialog', { name: 'Monto retirado' }))
  await userEvent.type(modalMonto.getByLabelText('Monto'), monto)
  await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
  await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))
}

/** Maneja el flujo "Cerrar caja" por retiro completo (dos modales) hasta que el header muestra
 * "Caja cerrada". */
async function cerrarCajaPorRetiro(monto = '0') {
  await elegirDeMenu('Caja', 'Cerrar turno')
  const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
  await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))
  const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
  await userEvent.type(modalMonto.getByLabelText('Monto'), monto)
  await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
  await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))
  await screen.findByText('Caja cerrada')
}

describe('ShellPos — cola FIFO de impresión (Fix judgment-day ronda 2: R2-1 nunca descarta un trabajo, R2-2 un aviso por trabajo)', () => {
  /**
   * Cláusula bajo prueba: `encolarImpresion` siempre empuja a `colaDeImpresionRef` — nunca hace
   * `if (procesandoColaRef.current) return` antes de encolar. Evidencia de mutación
   * (mutation-proof-tests regla 2): reintroduciendo ese `return` temprano (la forma exacta del
   * defecto de la ronda 1, R2-1: un `imprimiendoRef` compartido descartaba en silencio el trabajo
   * que llegaba mientras otro imprimía), este test falla — el ticket de venta nunca se manda.
   * Restaurado, vuelve a verde.
   *
   * Vehículo (stage-pos-retiros-y-cierre-por-retiro, etapa 5): el flujo "Retirar" (no "Cerrar
   * caja") — deja el turno abierto, así que la venta interleaved sigue siendo posible.
   */
  it('el ticket de retiro pendiente y una venta nueva imprimen todos los trabajos, en orden, sin descartar ninguno', async () => {
    mockearFlujoDeCajaDeEscritorio()
    let resolverTicketRetiro: (r: { ok: true }) => void = () => {}
    const pendiente = new Promise<{ ok: true }>((resolve) => {
      resolverTicketRetiro = resolve
    })
    imprimirMock.mockResolvedValueOnce({ ok: true }) // el pulso de cajón
    imprimirMock.mockImplementationOnce(() => pendiente) // el ticket de retiro, pendiente

    renderShell()
    await esperarAlConsumidorFinal()
    await retirarHastaTicket('5000')

    // El pulso de cajón ya se mandó; el ticket de retiro es el segundo trabajo, en vuelo.
    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(2))

    await completarVenta()

    // La venta encoló su propio trabajo: mientras el ticket de retiro siga sin resolver, la
    // impresora (recurso serial) no lo manda todavía — pero JAMÁS lo descarta.
    expect(imprimirMock).toHaveBeenCalledTimes(2)

    resolverTicketRetiro({ ok: true })
    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(3))

    expect(imprimirMock.mock.calls[0][0]).toEqual(pulsoDeCajon())
    expect(imprimirMock.mock.calls[2][0]).toEqual(
      ticketDeVenta(comprobanteEmitidoFixture(), CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo]),
    )
    expect(screen.queryByText(/No se pudo imprimir el ticket de venta/)).not.toBeInTheDocument()
  })

  it('dos trabajos que fallan (pulso de cajón y comprobante de cierre) muestran dos avisos independientes, cada uno con su propio "Reimprimir" (regla 14)', async () => {
    mockearFlujoDeCajaDeEscritorio()
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'impresora desconectada' })
    renderShell()
    await esperarAlConsumidorFinal()

    await cerrarCajaPorRetiro()

    await screen.findByText('No se pudo imprimir la apertura de cajón: sin papel')
    await screen.findByText('No se pudo imprimir el comprobante de cierre de turno: impresora desconectada')
    expect(screen.getAllByRole('button', { name: 'Reimprimir' })).toHaveLength(2)
  })

  it('reimprimir con éxito borra solo su propio aviso — el otro sigue visible', async () => {
    mockearFlujoDeCajaDeEscritorio()
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'impresora desconectada' })
    renderShell()
    await esperarAlConsumidorFinal()
    await cerrarCajaPorRetiro()
    await screen.findByText('No se pudo imprimir la apertura de cajón: sin papel')
    await screen.findByText('No se pudo imprimir el comprobante de cierre de turno: impresora desconectada')

    const avisoDeApertura = screen.getByText(/No se pudo imprimir la apertura de cajón/).closest('[role="alert"]') as HTMLElement
    imprimirMock.mockResolvedValueOnce({ ok: true })
    await userEvent.click(within(avisoDeApertura).getByRole('button', { name: 'Reimprimir' }))

    await waitFor(() => expect(screen.queryByText(/No se pudo imprimir la apertura de cajón/)).not.toBeInTheDocument())
    expect(screen.getByText('No se pudo imprimir el comprobante de cierre de turno: impresora desconectada')).toBeInTheDocument()
  })

  it('doble click en "Reimprimir" de UN aviso dispara un único reintento (gating por aviso, no global)', async () => {
    mockearFlujoDeCajaDeEscritorio()
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()
    await esperarAlConsumidorFinal()
    await cerrarCajaPorRetiro()
    await screen.findByText('No se pudo imprimir la apertura de cajón: sin papel')
    expect(imprimirMock).toHaveBeenCalledTimes(2)

    let resolverReintento: (r: { ok: true }) => void = () => {}
    const pendiente = new Promise<{ ok: true }>((resolve) => {
      resolverReintento = resolve
    })
    imprimirMock.mockReturnValueOnce(pendiente)

    const boton = screen.getByRole('button', { name: 'Reimprimir' })
    fireEvent.click(boton)
    fireEvent.click(boton)

    await act(async () => {
      resolverReintento({ ok: true })
      await Promise.resolve()
    })

    // 1 auto-impresión fallida (apertura) + el comprobante de cierre (ok) + 1 reintento (el
    // segundo click del mismo tick se gateó) = 3, nunca 4.
    expect(imprimirMock).toHaveBeenCalledTimes(3)
  })
})

describe('ShellPos — "Imprimir" de Ventas del turno pasa por la MISMA cola FIFO que el ticket de venta', () => {
  it('encola el ticket con la marca de reimpresión y la descripción "la reimpresión del ticket <numero>"', async () => {
    const comprobante = comprobanteEmitidoFixture()
    mockearRutasDePos((ruta) => {
      if (ruta.startsWith('/ventas/por-turno/')) return Promise.resolve<VentaDeTurnoListado[]>([ventaDeTurnoDesdeComprobante(comprobante)])
      if (ruta === `/ventas/${comprobante.id}`) return Promise.resolve<ComprobanteEmitido>(comprobante)
      return undefined
    })
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()

    await elegirDeMenu('Caja', 'Ventas del turno')
    await screen.findByText('0007-00000001')
    await userEvent.click(screen.getByRole('button', { name: 'Imprimir' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock).toHaveBeenCalledWith(
      ticketDeVenta(comprobante, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo], { reimpresion: true }),
    )
    expect(await screen.findByText('No se pudo imprimir la reimpresión del ticket 0007-00000001: sin papel')).toBeInTheDocument()
  })
})

describe('ShellPos — "Reimprimir factura" de Ventas del turno', () => {
  const datosDeFactura: DatosDeFacturaFiscal = {
    idComprobante: 7,
    codigoTipoComprobante: 'FB',
    letra: 'B',
    puntoDeVentaFiscal: 3,
    numero: 12,
    fecha: '2026-10-14',
    cae: '70123456789012',
    caeVencimiento: '2026-10-24',
    payloadQr: null,
    observaciones: [],
  }

  it('encola la factura del comprobante del servidor con la marca de reimpresión, por la misma cola', async () => {
    const comprobante: ComprobanteEmitido = {
      ...comprobanteEmitidoFixture(),
      fiscal: { estado: 'aprobado', motivo: 'forzada', idFacturacion: 4, error: null, comprobante: datosDeFactura },
    }
    mockearRutasDePos((ruta) => {
      if (ruta.startsWith('/ventas/por-turno/')) {
        return Promise.resolve<VentaDeTurnoListado[]>([{ ...ventaDeTurnoDesdeComprobante(comprobante), estadoFiscal: 'aprobado' }])
      }
      if (ruta === `/ventas/${comprobante.id}`) return Promise.resolve<ComprobanteEmitido>(comprobante)
      return undefined
    })
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()

    await elegirDeMenu('Caja', 'Ventas del turno')
    await screen.findByText('0007-00000001')
    await userEvent.click(screen.getByRole('button', { name: 'Reimprimir factura' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock).toHaveBeenCalledWith(
      facturaDeVenta(comprobante, datosDeFactura, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo], { reimpresion: true }),
    )
    expect(await screen.findByText('No se pudo imprimir la reimpresión de la factura 0007-00000001: sin papel')).toBeInTheDocument()
  })
})

describe('ShellPos — nota de crédito de una venta anulada', () => {
  const datosDeFactura: DatosDeFacturaFiscal = {
    idComprobante: 7,
    codigoTipoComprobante: 'FB',
    letra: 'B',
    puntoDeVentaFiscal: 3,
    numero: 12,
    fecha: '2026-10-14',
    cae: '70123456789012',
    caeVencimiento: '2026-10-24',
    payloadQr: null,
    observaciones: [],
  }
  const datosDeNota: DatosDeFacturaFiscal = { ...datosDeFactura, idComprobante: 8, codigoTipoComprobante: 'NCB', numero: 5, fecha: '2026-10-15' }
  const anulada = (): ComprobanteEmitido => ({
    ...comprobanteEmitidoFixture(),
    estado: 'Anulado',
    fiscal: {
      estado: 'aprobado',
      motivo: 'forzada',
      idFacturacion: 4,
      error: null,
      comprobante: datosDeFactura,
      notaDeCredito: { estado: 'aprobado', idFacturacion: 9, comprobante: datosDeNota },
    },
  })

  it('"Reimprimir NC" encola la nota de crédito con la factura asociada y la marca de reimpresión, por la misma cola', async () => {
    const comprobante = anulada()
    mockearRutasDePos((ruta) => {
      if (ruta.startsWith('/ventas/por-turno/')) {
        return Promise.resolve<VentaDeTurnoListado[]>([{ ...ventaDeTurnoDesdeComprobante(comprobante), estadoFiscal: 'aprobado', estadoNotaDeCredito: 'aprobado' }])
      }
      if (ruta === `/ventas/${comprobante.id}`) return Promise.resolve<ComprobanteEmitido>(comprobante)
      return undefined
    })
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()

    await elegirDeMenu('Caja', 'Ventas del turno')
    await screen.findByText('0007-00000001')
    await userEvent.click(screen.getByRole('button', { name: 'Reimprimir NC' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock).toHaveBeenCalledWith(
      notaDeCreditoDeVenta(comprobante, datosDeNota, datosDeFactura, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo], { reimpresion: true }),
    )
    expect(await screen.findByText('No se pudo imprimir la reimpresión de la nota de crédito de 0007-00000001: sin papel')).toBeInTheDocument()
  })

  it('al anular una venta facturada imprime la nota de crédito aprobada (no es una reimpresión)', async () => {
    const comprobante = anulada()
    const enVenta: ComprobanteEmitido = { ...comprobante, estado: 'Emitido', fiscal: { ...comprobante.fiscal!, notaDeCredito: null } }
    mockearRutasDePos((ruta) => {
      if (ruta.startsWith('/ventas/por-turno/')) {
        return Promise.resolve<VentaDeTurnoListado[]>([{ ...ventaDeTurnoDesdeComprobante(enVenta), estadoFiscal: 'aprobado' }])
      }
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) => Promise.resolve(ruta === `/ventas/${comprobante.id}/anulacion` ? comprobante : undefined))
    renderShell()

    await elegirDeMenu('Caja', 'Ventas del turno')
    await screen.findByText('0007-00000001')
    await userEvent.click(screen.getByRole('button', { name: 'Anular' }))
    await userEvent.click(screen.getByRole('button', { name: 'Anular venta' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock).toHaveBeenCalledWith(
      notaDeCreditoDeVenta(comprobante, datosDeNota, datosDeFactura, CONTEXTO_DE_IMPRESION_SHELL, [medioEfectivo], { reimpresion: false }),
    )
  })
})

describe('ShellPos — "Cierres" reimprime el ticket de cierre por la MISMA cola FIFO que el cierre del turno', () => {
  const RUTA_LISTA_DE_CIERRES = '/caja/turnos?idPuntoVenta=7&estado=Cerrado&pagina=1&tamanio=10'

  function mockearCierres(resumen: ResumenDeCierrePorRetiro) {
    mockearRutasDePos((ruta) => {
      if (ruta === RUTA_LISTA_DE_CIERRES) {
        return Promise.resolve({
          items: [{ id: resumen.idTurnoCaja, idPuntoVenta: 7, fechaApertura: resumen.fechaApertura, fechaCierre: resumen.fechaCierre, estado: 'Cerrado' }],
          total: 1,
          pagina: 1,
          tamanio: 10,
        })
      }
      if (ruta === `/caja/turnos/${resumen.idTurnoCaja}/resumen-de-cierre`) return Promise.resolve(resumen)
      return undefined
    })
  }

  it('lista los cierres del PV del dispositivo y encola cierreDeTurno con el contexto del shell', async () => {
    const resumen = resumenCierreFixture({ idTurnoCaja: 480 })
    mockearCierres(resumen)
    renderShell()

    await elegirDeMenu('Caja', 'Historial de turnos')
    await userEvent.click(await screen.findByRole('button', { name: 'Imprimir' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock).toHaveBeenCalledWith(cierreDeTurno(resumen, CONTEXTO_DE_IMPRESION_SHELL))
  })

  it('si la impresora falla deja el aviso persistente con la descripción del turno y "Reimprimir"', async () => {
    mockearCierres(resumenCierreFixture({ idTurnoCaja: 480 }))
    imprimirMock.mockResolvedValueOnce({ ok: false, motivo: 'error', mensaje: 'sin papel' })
    renderShell()

    await elegirDeMenu('Caja', 'Historial de turnos')
    await userEvent.click(await screen.findByRole('button', { name: 'Imprimir' }))

    expect(await screen.findByText('No se pudo imprimir el ticket de cierre del turno #480: sin papel')).toBeInTheDocument()
  })
})

describe('ShellPos — aviso de actualización del escritorio', () => {
  type GlobalConTauri = typeof globalThis & {
    __TAURI__?: { core: { invoke: ReturnType<typeof vi.fn> }; event: { listen: ReturnType<typeof vi.fn> } }
  }

  beforeEach(() => {
    const invoke = vi.fn((comando: string) =>
      Promise.resolve(comando === 'estado_actualizacion' ? { version: '0.4.0', notas: null } : undefined),
    )
    const listen = vi.fn(() => Promise.resolve(() => {}))
    ;(globalThis as GlobalConTauri).__TAURI__ = { core: { invoke }, event: { listen } }
  })

  afterEach(() => {
    delete (globalThis as GlobalConTauri).__TAURI__
  })

  it('"Instalar y reiniciar" se deshabilita mientras el carrito de "Vender" tiene ítems', async () => {
    renderShell()
    await esperarAlConsumidorFinal()
    const boton = await screen.findByRole('button', { name: 'Instalar y reiniciar' })
    expect(boton).toBeEnabled()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    expect(boton).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    await waitFor(() => expect(boton).toBeEnabled())
  })

  function mockearPagosDelTurno() {
    mockearRutasDePos((ruta) => {
      if (ruta === '/caja/turnos/abierto?idPuntoVenta=7') return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      if (ruta === '/proveedores/opciones') return Promise.resolve([])
      if (ruta === '/caja/turnos/501/detalle') {
        return Promise.resolve({
          resumen: {
            idTurnoCaja: 501,
            idMedioAncla: 1,
            medios: [],
            cantidadTickets: 0,
            primerTicket: null,
            ultimoTicket: null,
            ingresosPorArea: [],
            egresos: { porCategoria: [], porArea: [], retiros: 0 },
          },
          tickets: [],
          gastos: [],
        })
      }
      return undefined
    })
  }

  it('un pago en efectivo desde la caja, registrado en "Pagos", imprime el pulso del cajón por la cola del shell', async () => {
    mockearPagosDelTurno()
    apiPostMock.mockImplementation((ruta: string) => Promise.resolve(ruta === '/pagos' ? { id: 1 } : undefined))
    renderShell()
    await esperarAlConsumidorFinal()
    await elegirDeMenu('Caja', 'Pagos')
    await screen.findByText('Este turno todavía no tiene pagos.')

    await userEvent.type(screen.getByLabelText('Importe de la línea 1'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Medio de la línea 1'), medioEfectivo.nombre)
    await userEvent.click(screen.getByRole('button', { name: 'Registrar' }))

    await waitFor(() => expect(imprimirMock).toHaveBeenCalledTimes(1))
    expect(imprimirMock.mock.calls[0][0]).toEqual(pulsoDeCajon())
  })

  it('salir de "Vender" con ítems en el carrito mantiene bloqueada la instalación: el borrador sigue vivo', async () => {
    mockearPagosDelTurno()
    renderShell()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    await elegirDeMenu('Caja', 'Pagos')
    await screen.findByText('Pagos del turno')

    expect(screen.getByRole('button', { name: 'Instalar y reiniciar' })).toBeDisabled()
  })

  it('salir de "Vender" con el modal "Venta finalizada" abierto (estado transitorio) libera la instalación', async () => {
    mockearPagosDelTurno()
    mockearVentaExitosa()
    renderShell()
    await completarVenta()
    await waitFor(() => expect(imprimirMock).toHaveBeenCalled())

    await elegirDeMenu('Caja', 'Pagos')
    await screen.findByText('Pagos del turno')

    await waitFor(() => expect(screen.getByRole('button', { name: 'Instalar y reiniciar' })).toBeEnabled())
  })

  it('con un trabajo de impresión en vuelo la instalación queda bloqueada hasta que termina', async () => {
    mockearPagosDelTurno()
    mockearVentaExitosa()
    let terminarImpresion: (resultado: { ok: true }) => void = () => {}
    imprimirMock.mockImplementation(() => new Promise((resolver) => (terminarImpresion = resolver)))
    renderShell()
    await completarVenta()
    await elegirDeMenu('Caja', 'Pagos')
    await screen.findByText('Pagos del turno')

    expect(screen.getByText(/Esperá a que termine la impresión/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Instalar y reiniciar' })).toBeDisabled()

    await act(async () => terminarImpresion({ ok: true }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Instalar y reiniciar' })).toBeEnabled())
  })

  it('al instalar, el header y la pantalla quedan inertes', async () => {
    renderShell()
    await esperarAlConsumidorFinal()
    const invoke = (globalThis as GlobalConTauri).__TAURI__!.core.invoke
    invoke.mockImplementation((comando: string) =>
      comando === 'instalar_actualizacion'
        ? new Promise(() => {})
        : Promise.resolve(comando === 'estado_actualizacion' ? { version: '0.4.0', notas: null } : undefined),
    )

    await userEvent.click(await screen.findByRole('button', { name: 'Instalar y reiniciar' }))

    expect(await screen.findByText(/Instalando la actualización 0\.4\.0/)).toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveAttribute('inert')
    expect(document.querySelector('header')).toHaveAttribute('inert')
  })

  it('con el header inerte por la instalación, F1 no mueve el foco al escaneo', async () => {
    renderShell()
    const campo = await screen.findByLabelText('Código escaneado')
    const invoke = (globalThis as GlobalConTauri).__TAURI__!.core.invoke
    invoke.mockImplementation((comando: string) =>
      comando === 'instalar_actualizacion'
        ? new Promise(() => {})
        : Promise.resolve(comando === 'estado_actualizacion' ? { version: '0.4.0', notas: null } : undefined),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Instalar y reiniciar' }))
    await screen.findByText(/Instalando la actualización 0\.4\.0/)
    ;(document.activeElement as HTMLElement | null)?.blur()

    fireEvent.keyDown(document, { key: 'F1' })

    expect(campo).not.toHaveFocus()
  })
})

describe('ShellPos — header en una línea con menú Caja y menú de usuario', () => {
  it('ordena Vender, Caja y Faltantes en la navegación, sin menú Sistema ni botones sueltos', async () => {
    renderShell()
    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement

    const navegacion = within(banner).getByRole('navigation', { name: 'Principal' })
    expect(Array.from(navegacion.children).map((n) => n.querySelector('.dropdown-toggle')?.textContent ?? n.textContent)).toEqual([
      'Vender (F1)',
      'Caja',
      'Faltantes',
      'Pedidos',
    ])
    expect(banner).toHaveClass('flex-nowrap')
    await within(banner).findByText('Caja abierta')
    expect(within(banner).queryByRole('button', { name: 'Sistema' })).not.toBeInTheDocument()
    for (const nombre of ['Cerrar caja', 'Retirar', 'Abrir caja', 'Configuración', 'Cerrar sesión']) {
      expect(within(banner).queryByRole('button', { name: nombre })).not.toBeInTheDocument()
    }
    expect(within(banner).queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(within(banner).queryByText(/Sin sincronizar|Precios de/)).not.toBeInTheDocument()
  })

  it('el menú Caja lista, en orden, Ventas del turno, Historial de turnos, Pagos, Retirar efectivo y el estado del turno', async () => {
    renderShell()
    await esperarAlConsumidorFinal()

    const lista = await abrirMenu('Caja')

    expect(textosDeItems(lista).slice(0, 5)).toEqual(['Ventas del turno', 'Historial de turnos', 'Pagos', 'Retirar efectivo', 'Cerrar turno'])
    expect(lista.querySelector('.dropdown-divider')).toBeInTheDocument()
  })

  it('el menú de usuario muestra usuario y rol, perfil, contraseña, tema y cierre de sesión', async () => {
    renderShell()
    const menu = await abrirMenuDeUsuario()

    expect(within(menu).getByText('jperez')).toBeInTheDocument()
    expect(within(menu).getByText('Vendedor')).toBeInTheDocument()
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Mi perfil', 'Cambiar contraseña', 'Cerrar sesión'])
    expect(within(within(menu).getByRole('group', { name: 'Tema' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Claro', 'Oscuro'])
  })

  it('"Mi perfil" y "Cambiar contraseña" abren sus modales', async () => {
    renderShell()
    const menu = await abrirMenuDeUsuario()
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Mi perfil' }))
    expect(await screen.findByRole('dialog', { name: 'Mi perfil' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mi perfil' })).not.toBeInTheDocument())

    const otroMenu = await abrirMenuDeUsuario()
    await userEvent.click(within(otroMenu).getByRole('menuitem', { name: 'Cambiar contraseña' }))
    expect(await screen.findByRole('dialog', { name: 'Cambiar contraseña' })).toBeInTheDocument()
  })

  it('guardar "Mi perfil" actualiza el nombre del menú de usuario del header', async () => {
    const perfil = { usuario: 'jperez', mail: 'jperez@ways.test', rol: 'Vendedor', ultimaConexion: null, passwordActualizadaEl: null }
    obtenerPerfilMock.mockResolvedValue(perfil)
    actualizarPerfilMock.mockResolvedValue({ ...perfil, usuario: 'jperez2' })
    renderShell()
    const menu = await abrirMenuDeUsuario()
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Mi perfil' }))
    const campo = await screen.findByLabelText('Usuario')
    await waitFor(() => expect(campo).toHaveValue('jperez'))
    await userEvent.clear(campo)
    await userEvent.type(campo, 'jperez2')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByRole('button', { name: 'Menú de jperez2' })).toBeInTheDocument()
    expect(actualizarPerfilMock).toHaveBeenCalledExactlyOnceWith({ usuario: 'jperez2', mail: 'jperez@ways.test' })
  })

  it('el selector de tema del menú de usuario cambia y persiste el tema', async () => {
    localStorage.clear()
    renderShell()
    const menu = await abrirMenuDeUsuario()

    await userEvent.click(within(menu).getByRole('button', { name: 'Oscuro' }))

    expect(localStorage.getItem(CLAVE_DE_TEMA)).toBe('oscuro')
    expect(within(menu).getByRole('button', { name: 'Oscuro' })).toHaveAttribute('aria-pressed', 'true')
    localStorage.clear()
  })

  it('F1 lleva el foco al input de código sin vaciar el carrito y cancela el comportamiento por defecto', async () => {
    renderShell()
    await esperarAlConsumidorFinal()
    const campo = screen.getByLabelText('Código escaneado')
    await userEvent.type(campo, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    screen.getByRole('button', { name: 'Menú de jperez' }).focus()

    const noCancelado = fireEvent.keyDown(document.activeElement ?? document.body, { key: 'F1' })

    expect(noCancelado).toBe(false)
    expect(campo).toHaveFocus()
    expect(screen.getByText('Coca Cola 1L')).toBeInTheDocument()
  })

  it('F1 desde otra pantalla vuelve a Vender con el foco en el input de código', async () => {
    renderShell()
    await esperarAlConsumidorFinal()
    mockearRutasDePos((ruta) => (ruta.startsWith('/ventas/por-turno/') ? Promise.resolve([]) : undefined))
    await elegirDeMenu('Caja', 'Ventas del turno')
    await waitFor(() => expect(screen.queryByLabelText('Código escaneado')).not.toBeInTheDocument())

    fireEvent.keyDown(document.body, { key: 'F1' })

    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toHaveFocus())
  })

  it('F1 se ignora mientras hay un diálogo abierto, pero igual cancela el comportamiento por defecto', async () => {
    renderShell()
    await esperarAlConsumidorFinal()
    await elegirDeMenu('Caja', 'Cerrar turno')
    await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' })
    const campo = screen.getByLabelText('Código escaneado')

    const noCancelado = fireEvent.keyDown(document.body, { key: 'F1' })

    expect(noCancelado).toBe(false)
    expect(campo).not.toHaveFocus()
  })

  it('"Cerrar turno" elegido desde otra pantalla vuelve a Vender y abre la confirmación de cierre, que no reaparece al cerrarla', async () => {
    renderShell()
    await esperarAlConsumidorFinal()
    mockearRutasDePos((ruta) => (ruta.startsWith('/ventas/por-turno/') ? Promise.resolve([]) : undefined))
    await elegirDeMenu('Caja', 'Ventas del turno')
    await waitFor(() => expect(screen.queryByLabelText('Código escaneado')).not.toBeInTheDocument())

    await elegirDeMenu('Caja', 'Cerrar turno')

    const modal = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
    await userEvent.click(modal.getByRole('button', { name: 'No' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('mientras el turno es desconocido, el menú Caja no ofrece "Abrir turno": muestra un ítem neutro deshabilitado', async () => {
    mockearRutasDePos((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? new Promise<TurnoResumen | null>(() => {}) : undefined))
    renderShell()
    await screen.findByRole('img', { name: 'Ways' })

    const lista = await abrirMenu('Caja')

    expect(within(lista).queryByText('Abrir turno')).not.toBeInTheDocument()
    expect(within(lista).queryByText('Cerrar turno')).not.toBeInTheDocument()
    expect(within(lista).getByText('Consultando turno…')).toBeDisabled()
  })

  it('mientras se verifica el turno para cerrarlo, el ítem muestra "Verificando…" deshabilitado', async () => {
    let consultas = 0
    mockearRutasDePos((ruta) => {
      if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
      consultas += 1
      return consultas === 1 ? Promise.resolve<TurnoResumen>(turnoAbiertoFixture()) : new Promise<TurnoResumen | null>(() => {})
    })
    renderShell()
    await screen.findByText('Caja abierta')

    await elegirDeMenu('Caja', 'Cerrar turno')
    const lista = await abrirMenu('Caja')

    expect(within(lista).getByText('Verificando…')).toBeDisabled()
    expect(within(lista).queryByText('Cerrar turno')).not.toBeInTheDocument()
  })

  it('"Abrir turno" abre el gate de apertura del turno', async () => {
    mockearRutasDePos((ruta) => (ruta === '/caja/turnos/abierto?idPuntoVenta=7' ? Promise.resolve(null) : undefined))
    renderShell()
    await screen.findByText('Caja cerrada')

    await elegirDeMenu('Caja', 'Abrir turno')

    expect(await screen.findByText('No hay un turno abierto')).toBeInTheDocument()
  })
})
