import 'fake-indexeddb/auto'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes, useSearchParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MENSAJE_PAGOS_CAMBIARON_AL_APROBAR_A_MANO } from '../pos/cobroMercadoPago'
import { TIEMPO_LIMITE_DE_RED_MS } from '../pos/tiempoLimite'
import { reiniciarLotesDeFacturacionParaTests } from '../pos/loteDeFacturacion'
import { Pos } from './Pos'
import type { CajaDeEscritorio } from './Pos'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import { Toaster } from '../toasts/Toaster'
import {
  MENSAJE_DE_ATAJO_SIN_DATOS,
  MENSAJE_DE_IMPORTE_INVALIDO,
  mensajeDeAtajoSinArticulo,
  mensajeDeAtajoSinImporte,
  mensajeDeImporteRequerido,
  mensajeDeLineaPorImporteObsoleta,
} from '../api/importeDeVenta'
import { establecerTokenDeSesionBearer, tokenDeSesionBearerActual } from '../api/entornoTauri'
import { ROL } from '../api/tipos'
import { cierreDeTurno, pulsoDeCajon, ticketDePagoACuenta } from '../impresion/plantillas'
import type { CobroMercadoPago } from '../api/cobrosMercadoPago'
import type {
  ArticuloDeInstantanea,
  ArticuloEscaneado,
  ArticuloListado,
  ClienteDeInstantanea,
  ClienteListado,
  ComboCargableDeApi,
  ComboListado,
  ComprobanteEmitido,
  DatosDeFacturaFiscal,
  EstadoDeCuenta,
  FiscalDeVenta,
  InstantaneaDePos,
  MedioPagoListado,
  MovimientoDeCuentaCorriente,
  PaginaDe,
  PrecioDeListaDeInstantanea,
  ParametroResuelto,
  PresupuestoParaVenta,
  PuntoVentaListado,
  ResolucionConCombos,
  ResultadoDeResolucion,
  ResumenDeCierrePorRetiro,
  TurnoResumen,
  UsuarioAutenticado,
} from '../api/tipos'
import { AuthContext } from '../auth/AuthContext'
import { crearAlmacenIndexedDb, type AlmacenClaveValor } from '../pos/almacenPos'
import { claveIndexedDbDeBorrador, ProveedorDeBorradoresDeTicket } from '../pos/BorradorDeTicketContext'
import { ProveedorDeAccionesDePos, useAccionesDePos } from '../pos/AccionesDePosContext'
import { guardarInstantaneaLocal } from '../pos/instantaneaOffline'
import { guardarTurnoConfirmadoLocal, leerTurnoConfirmadoLocal } from '../pos/turnoConfirmadoLocal'
import { claveDeVentasEnEspera } from '../pos/almacenDeVentasEnEspera'
import { agregarAOutbox, agregarARechazada, guardarBloque, leerBloque, leerOutbox } from '../pos/outboxOffline'
import { guardarReservaDeCobro, leerCobrosSinVenta, leerReservaDeCobro } from '../pos/reservaDeCobro'
import type { EstadoDePuntoVenta } from '../puntoVenta/PuntoVentaContext'

/** `Pos()` (stage-17-presupuestos-y-remitos, Slice 7) lee `useSearchParams` — necesita un Router
 * para montar, mismo criterio que `OrdenDeCompra.test.tsx`/`CompraEditor.test.tsx`. `ruta` por
 * defecto es la libre (`/pos`, sin `?idPresupuesto=`) para que los tests preexistentes no
 * cambien de comportamiento. El árbol se expone aparte para poder `rerender` el mismo árbol
 * después de mutar el punto de venta de la sesión. */
/** Placeholder de `/caja/cierre` — solo para verificar QUE `Pos.tsx` navegó ahí con el `idTurno`
 * correcto en el query string (el propio `CierreDeCaja` ya tiene sus tests en
 * `CierreDeCaja.test.tsx`). */
function PlaceholderDeCierreDeCaja() {
  const [searchParams] = useSearchParams()
  return <div>Cierre de turno {searchParams.get('idTurno')}</div>
}

function arbolDePos(ruta = '/pos', props: ComponentProps<typeof Pos> = {}) {
  return (
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/pos" element={<Pos {...props} />} />
        <Route path="/presupuestos" element={<div>Presupuestos</div>} />
        <Route path="/caja/cierre" element={<PlaceholderDeCierreDeCaja />} />
      </Routes>
      <Toaster />
    </MemoryRouter>
  )
}

/** Misma etiqueta que arma la pantalla para un cliente: "#numero — nombre". */
function etiquetaDeClienteDePrueba(c: ClienteListado): string {
  return `#${c.numero} — ${c.razonSocial ?? [c.nombre, c.apellido].filter(Boolean).join(' ')}`
}

/** El cliente por defecto llegó a la caja del selector de la cabecera del carrito: espera al dato, no a la caja. */
async function esperarAlConsumidorFinal() {
  await waitFor(() => expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal)))
}

/** El botón nace deshabilitado hasta que se leen las ventas en espera: se espera el dato, no el nodo. */
async function botonCerrarCajaHabilitado() {
  const boton = await screen.findByRole('button', { name: 'Cerrar caja' })
  await waitFor(() => expect(boton).toBeEnabled())
  return boton
}

/** Abre el selector de cliente y elige la opción que ya está en la lista, sin tipear. */
async function elegirCliente(nombre: string | RegExp) {
  await userEvent.click(screen.getByLabelText('Cliente'))
  await userEvent.click(await screen.findByRole('option', { name: nombre }))
}

/** Tipea `texto` en el selector de cliente y elige la opción que coincide con `nombre`. */
async function buscarYElegirCliente(texto: string, nombre: string | RegExp) {
  await userEvent.click(screen.getByLabelText('Cliente'))
  await userEvent.keyboard(texto)
  await userEvent.click(await screen.findByRole('option', { name: nombre }))
}

function renderPos(ruta = '/pos', props: ComponentProps<typeof Pos> = {}) {
  return render(arbolDePos(ruta, props))
}

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const procesarLoteMock = vi.fn()

// El lote de facturación tiene su propio cliente: se reemplaza para que no entre en la cuenta de `apiPostMock`.
vi.mock('../api/facturacionFiscal', () => ({
  clienteDeFacturacionFiscal: { procesarLote: (...args: unknown[]) => procesarLoteMock(...args) },
}))

/** El carrito pide los precios a la ruta con combos; las búsquedas de artículo siguen en `/ofertas/resolver`. */
const RUTA_RESOLVER_DEL_CARRITO = '/ofertas/resolver-con-combos'

function resolucion(lineas: ResultadoDeResolucion[], combos: ResolucionConCombos['combos'] = []): ResolucionConCombos {
  return { lineas, combos }
}

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    // La instantánea se pide con `getCondicional('/pos/instantanea?version=2', etag)`: se enruta por
    // `apiGetMock` como `/pos/instantanea` (con la etiqueta como segundo argumento) y una respuesta
    // plana se adapta a un `200`; un test que necesite un `304` devuelve `{ modificada: false }`.
    getCondicional: (ruta: string, etag: string | null) =>
      Promise.resolve(apiGetMock(ruta.replace('?version=2', ''), etag)).then((r: unknown) =>
        typeof r === 'object' && r !== null && 'modificada' in r ? r : { modificada: true, cuerpo: r, etag: null },
      ),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: vi.fn(),
    delete: vi.fn(),
  },
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
  },
  // stage-pos-venta-offline-web: `Pos.tsx` (vía `useSincronizacionOffline`/`escanear`/`cobrar`)
  // ahora hace `instanceof ErrorDeRed` — sin este mock, el símbolo importado por el módulo real
  // queda `undefined` bajo este `vi.mock`, y ese `instanceof` tira `TypeError` en CUALQUIER test
  // que dispare un catch, no solo los nuevos de offline.
  ErrorDeRed: class ErrorDeRedMock extends Error {
    causa: unknown
    constructor(causa: unknown) {
      super('No se pudo contactar al servidor. Revisá tu conexión.')
      this.causa = causa
    }
  },
}))

/** `Pos.tsx` lee `useAuth` SOLO para dar forma a la copia de rol del override de rendición del
 * cierre por retiro — en producción el contexto lo provee `AuthProvider` (app web, `App.tsx`) o el
 * `AuthContext.Provider` propio de `ShellPos.tsx` (escritorio). `usuarioActual` es mutable a
 * propósito (reset en `beforeEach`): los tests del override lo sobrescriben para probar esa copia
 * sin remockear el módulo entero, mismo patrón que `CierreDeCaja.test.tsx`. */
function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return {
    id: 9,
    usuario: 'supervisor',
    mail: 'supervisor@ways.test',
    rolId: ROL.Supervisor,
    rol: 'Supervisor',
    ultimaConexion: null,
    idTenant: 1,
    ...sobrescribir,
  }
}

let usuarioActual: UsuarioAutenticado | null = usuarioFixture()

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioActual, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

function puntoVentaFixture(sobrescribir: Partial<PuntoVentaListado> = {}): PuntoVentaListado {
  return {
    id: 7,
    idTenant: 1,
    idEmpresa: 1,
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
    ...sobrescribir,
  }
}

function clienteFixture(sobrescribir: Partial<ClienteListado> = {}): ClienteListado {
  return {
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
    ...sobrescribir,
  }
}

function articuloEscaneadoFixture(sobrescribir: Partial<ArticuloEscaneado> = {}): ArticuloEscaneado {
  return { idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', codigoBarra: '7790001234567', cantidad: 1, acumulaEnVenta: true, ...sobrescribir }
}

function articuloListadoFixture(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 9,
    codigoInterno: 'A0009',
    nombre: 'Fanta 1.5L',
    descripcion: null,
    idArea: 1,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: null,
    idAlicuotaIva: 1,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: null,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: null,
    costoNominal: null,
    disponibleParaTodas: true,
    idsEmpresas: [],
    activo: true,
    controlaLote: false,
    acumulaEnVenta: true,
    idFamilia: null,
    ...sobrescribir,
  }
}

function medioFixture(sobrescribir: Partial<MedioPagoListado> = {}): MedioPagoListado {
  return {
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
    ...sobrescribir,
  }
}

const medioEfectivo = medioFixture()
const medioTarjeta = medioFixture({ id: 2, nombre: 'Tarjeta', comportamiento: 'Electronico', admiteVuelto: false, requiereReferencia: true })
const medioCuentaCorriente = medioFixture({ id: 3, nombre: 'Cuenta corriente', comportamiento: 'CuentaCorriente', admiteVuelto: false })

function comprobanteEmitidoFixture(sobrescribir: Partial<ComprobanteEmitido> = {}): ComprobanteEmitido {
  return {
    id: 501,
    numero: 1,
    numeroVisible: '0007-00000001',
    estado: 'Emitido',
    fecha: '2026-08-04T15:30:00Z',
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
    ...sobrescribir,
  }
}

function movimientoCcFixture(sobrescribir: Partial<MovimientoDeCuentaCorriente> = {}): MovimientoDeCuentaCorriente {
  return {
    id: 1,
    fecha: '2026-09-10T15:00:00Z',
    tipo: 'Consumo',
    importe: 500,
    saldoResultante: 500,
    detalle: null,
    idComprobanteVenta: 30,
    etiqueta: null,
    ...sobrescribir,
  }
}

function estadoDeCuentaFixture(sobrescribir: Partial<EstadoDeCuenta> = {}): EstadoDeCuenta {
  return {
    header: { saldo: 500, limiteCredito: 5000, creditoIlimitado: false, disponibilidad: 4500 },
    movimientos: [movimientoCcFixture()],
    historico: false,
    desde: '2026-08-10T00:00:00Z',
    hasta: null,
    ...sobrescribir,
  }
}

/** Artículo con UN precio, en la lista 1 (la del Consumidor Final de `clienteFixture`) salvo que se
 * pida otra: los campos de precio se pasan planos. */
type ArticuloConPrecio = Omit<ArticuloDeInstantanea, 'preciosPorLista'> & Omit<PrecioDeListaDeInstantanea, 'idListaPrecio'> & { idListaPrecio: number }

function articuloDeInstantaneaFixture(sobrescribir: Partial<ArticuloConPrecio> = {}): ArticuloDeInstantanea {
  const { precioOriginal = 100, precioFinal = 100, descuentoUnitario = 0, aplicadas = [], escalones, idListaPrecio = 1, ...resto } = sobrescribir
  return {
    idArticulo: 1,
    codigoInterno: 'A0001',
    nombre: 'Coca Cola 1L',
    codigosBarra: ['7790001234567'],
    idAlicuotaIva: 1,
    porcentajeIva: 21,
    ...resto,
    preciosPorLista: [{ idListaPrecio, precioOriginal, precioFinal, descuentoUnitario, aplicadas, escalones }],
  }
}

/** Cliente de la instantánea con los mismos datos que `clienteFixture`. */
function clienteDeInstantaneaFixture(sobrescribir: Partial<ClienteDeInstantanea> = {}): ClienteDeInstantanea {
  return {
    idCliente: 1,
    numero: 1,
    nombre: 'Consumidor Final',
    apellido: null,
    razonSocial: null,
    tipoDocumento: null,
    numeroDocumento: null,
    idCondicionFiscal: 1,
    idEmpresa: null,
    idListaPrecio: 1,
    esConsumidorFinal: true,
    saldo: 0,
    limiteCredito: 0,
    creditoIlimitado: true,
    ...sobrescribir,
  }
}

function instantaneaFixture(sobrescribir: Partial<InstantaneaDePos> = {}): InstantaneaDePos {
  return {
    momento: '2026-09-20T09:00:00.000Z',
    idPuntoVenta: 7,
    articulos: [articuloDeInstantaneaFixture()],
    clientes: [clienteDeInstantaneaFixture()],
    mediosDePago: [],
    toleranciaPago: 0,
    listas: [{ idListaPrecio: 1, modo: 'Fija', porcentaje: null }],
    ...sobrescribir,
  }
}

function guardarLocal(almacen: AlmacenClaveValor, instantanea: InstantaneaDePos, verificadaEn = instantanea.momento) {
  return guardarInstantaneaLocal(almacen, { instantanea, etag: null, verificadaEn })
}

/** Deja el almacén offline listo ANTES de montar `Pos` — mismo criterio que goal A ("sobrevive
 * un restart"): el hook lee del almacén al montar, sin esperar ningún fetch. */
async function prepararAlmacenOffline(params: { instantanea?: InstantaneaDePos; bloque?: { desde: number; hasta: number; proximo: number } } = {}) {
  const almacen = crearAlmacenIndexedDb()
  await guardarLocal(almacen, params.instantanea ?? instantaneaFixture())
  if (params.bloque) {
    await guardarBloque(almacen, { idPuntoVenta: 7, codigoTipoComprobante: 'TX', ...params.bloque })
  }
}

function turnoAbiertoFixture(sobrescribir: Partial<TurnoResumen> = {}): TurnoResumen {
  return {
    id: 900,
    idPuntoVenta: 7,
    idEmpleadoApertura: 3,
    idEmpleadoCierre: null,
    fechaApertura: '2026-08-04T12:00:00Z',
    fechaCierre: null,
    fondoInicial: 500,
    estado: 'Abierto',
    observaciones: null,
    ...sobrescribir,
  }
}

/**
 * jsdom sanea el `value` de un `<input type="number">` a `""` apenas se le asigna un número
 * incompleto (ej. "1."), a diferencia de un navegador real que preserva el texto tipeado
 * mientras el usuario sigue escribiendo. Este helper sobrescribe la propiedad `value` de la
 * instancia (que blindea al getter del prototipo) antes de disparar el evento, para poder
 * reproducir en el test el mismo estado intermedio que ve un navegador real.
 */
function escribirValorCrudo(input: HTMLInputElement, valor: string) {
  Object.defineProperty(input, 'value', { value: valor, configurable: true })
  act(() => {
    input.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }))
  })
}

/** Simula un código leído por pistola (o tipeado a mano) con el modal "Venta finalizada" abierto
 * — ningún input de texto tiene foco ahí (el foco está en "Aceptar"), así que el buffer del modal
 * (`Pos.tsx`, `VentaFinalizada`) es lo único que puede juntar estos caracteres. Un `keydown` por
 * carácter, sin `Enter` — el llamador lo agrega aparte para poder afirmar el estado justo antes. */
function tipearEnDialogo(dialogo: HTMLElement, texto: string) {
  for (const caracter of texto) {
    fireEvent.keyDown(dialogo, { key: caracter })
  }
}

const consumidorFinal = clienteFixture()
const otroCliente = clienteFixture({ id: 2, numero: 2, nombre: 'Juan', apellido: 'Pérez', esConsumidorFinal: false })
const puntoVentaCentro = puntoVentaFixture()

/** El punto de venta viene de la sesión (`PuertaDePuntoVenta`), no de un fetch de esta pantalla:
 * el hook se mockea con un estado mutable que cada test puede reemplazar antes de montar (o
 * mutar y `rerender` para simular un cambio de punto de venta). */
function estadoDePuntoVentaPorDefecto(): EstadoDePuntoVenta {
  return {
    puntosVenta: [puntoVentaCentro],
    puntoVenta: puntoVentaCentro,
    elegir: vi.fn(),
    recargar: vi.fn(() => Promise.resolve()),
  }
}

let estadoDePuntoVenta = estadoDePuntoVentaPorDefecto()

/** Mock PARCIAL de `outboxOffline`: todo real salvo `leerOutbox`, que un test puede hacer fallar
 * (`controlDeOutbox.fallarLectura`) para simular un almacén caído a mitad de un drenado — el
 * almacén real (`almacenPos.ts`) nunca rechaza, así que no hay otra forma de llegar a ese camino. */
/** El tope de espera de la factura se maneja por test: por defecto es larguísimo, así que cualquier espera que no
 * debía existir cuelga el test en vez de pasar. El de 5 s lo prueba `facturacionAlCobrar.test.ts`. */
const controlDeFactura = vi.hoisted(() => ({ esperaMs: 60_000 }))
vi.mock('../pos/facturacionAlCobrar', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('../pos/facturacionAlCobrar')>()
  return {
    ...real,
    get ESPERA_DE_LA_FACTURA_MS() {
      return controlDeFactura.esperaMs
    },
  }
})

const controlDeOutbox = vi.hoisted(() => ({ fallarLectura: false, colgarLectura: false, fallarQuitarDeRechazada: false }))
vi.mock('../pos/outboxOffline', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('../pos/outboxOffline')>()
  return {
    ...real,
    leerOutbox: (almacen: Parameters<typeof real.leerOutbox>[0]) =>
      controlDeOutbox.colgarLectura
        ? new Promise<never>(() => {})
        : controlDeOutbox.fallarLectura
          ? Promise.reject(new Error('almacén caído'))
          : real.leerOutbox(almacen),
    quitarDeRechazada: (almacen: Parameters<typeof real.quitarDeRechazada>[0], idLocal: string) =>
      controlDeOutbox.fallarQuitarDeRechazada ? Promise.reject(new Error('almacén caído')) : real.quitarDeRechazada(almacen, idLocal),
  }
})

/** Simula el POS de escritorio (`corriendoEnTauri()`) para un test puntual. */
type GlobalConTauri = typeof globalThis & { __TAURI__?: { core: { invoke: ReturnType<typeof vi.fn> } } }
async function comoPosDeEscritorio(prueba: () => Promise<void>) {
  ;(globalThis as GlobalConTauri).__TAURI__ = { core: { invoke: vi.fn(() => Promise.resolve(undefined)) } }
  try {
    await prueba()
  } finally {
    delete (globalThis as GlobalConTauri).__TAURI__
  }
}

/** El tope de espera del turno se acorta para que los tests de red lenta no esperen 3 s reales;
 * lo que se prueba es que el turno guardado no rige antes del tope. */
vi.mock('../pos/turnoConfirmadoLocal', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../pos/turnoConfirmadoLocal')>()),
  LIMITE_DE_ESPERA_DEL_TURNO_MS: 300,
}))

/** La consulta del cobro con QR espera 2 s entre lecturas: en los tests se acorta para esperar al dato y no al reloj. */
vi.mock('../pos/cobroMercadoPago', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../pos/cobroMercadoPago')>()),
  esperaHastaLaProximaConsulta: () => 15,
}))

vi.mock('../puntoVenta/usePuntoVenta', () => ({
  usePuntoVenta: () => estadoDePuntoVenta,
}))

/** Rutas GET comunes a casi todos los tests — devuelve `undefined` (no `Promise`) para una ruta
 * que no reconoce, así un test puede extender la tabla sin duplicarla entera (mismo criterio que
 * `mockearReferencia` en CompraEditor.test.tsx). */
function rutaBaseDePos(ruta: string): Promise<unknown> | undefined {
  if (ruta === '/clientes') {
    const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
    return Promise.resolve(pagina)
  }
  if (ruta.startsWith('/clientes?busqueda=')) {
    const pagina: PaginaDe<ClienteListado> = { items: [otroCliente], total: 1, pagina: 1, tamanio: 25 }
    return Promise.resolve(pagina)
  }
  if (ruta.startsWith('/articulos/escaneo?entrada=')) {
    return Promise.resolve(articuloEscaneadoFixture())
  }
  if (ruta === '/catalogos/medios-pago') {
    return Promise.resolve<MedioPagoListado[]>([medioEfectivo, medioTarjeta, medioCuentaCorriente])
  }
  if (ruta.startsWith('/parametros/tolerancia_pago')) {
    return Promise.resolve<ParametroResuelto>({ clave: 'tolerancia_pago', valor: '10' })
  }
  // stage-pos-turno-y-foco: turno ABIERTO por defecto — así ningún test preexistente (que nunca
  // pensó en el turno) se ve afectado por el nuevo bloqueo de venta libre; los tests dedicados al
  // turno cerrado sobrescriben esta ruta explícitamente.
  if (ruta.startsWith('/caja/turnos/abierto')) {
    return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
  }
  return undefined
}

function mockearApiGet(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = sobrescribir?.(ruta) ?? rutaBaseDePos(ruta)
    if (propia) return propia
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

/** Borra la base fake entre tests — sin esto, un outbox/instantánea persistido por un test
 * filtraría al siguiente (el mismo `fake-indexeddb` vive para todo el archivo). Mismo criterio
 * que `CierreDeCaja.test.tsx`. */
function borrarAlmacenOffline(): Promise<void> {
  return new Promise((resolve) => {
    const solicitud = indexedDB.deleteDatabase('ways-pos-offline')
    solicitud.onsuccess = () => resolve()
    solicitud.onerror = () => resolve()
    solicitud.onblocked = () => resolve()
  })
}

beforeEach(async () => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  reiniciarLotesDeFacturacionParaTests()
  procesarLoteMock.mockReset()
  procesarLoteMock.mockResolvedValue({})
  usuarioActual = usuarioFixture()
  estadoDePuntoVenta = estadoDePuntoVentaPorDefecto()
  mockearApiGet()
  apiPostMock.mockImplementation((ruta: string) => {
    if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
      const resultados: ResultadoDeResolucion[] = [
        { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
      ]
      return Promise.resolve(resolucion(resultados))
    }
    if (ruta === '/ventas') {
      return Promise.resolve(comprobanteEmitidoFixture())
    }
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
  await borrarAlmacenOffline()
  establecerTokenDeSesionBearer(null)
  controlDeOutbox.fallarLectura = false
  controlDeOutbox.colgarLectura = false
  controlDeOutbox.fallarQuitarDeRechazada = false
  controlDeFactura.esperaMs = 60_000
})

/** Deja el carrito con una línea de Coca Cola ($ 100, sin descuento) y el panel de pagos listo:
 * medio Efectivo elegido, importe = total. Punto de partida de los tests de checkout. */
async function armarVentaLista(props: ComponentProps<typeof Pos> = {}) {
  renderPos('/pos', props)
  await esperarAlConsumidorFinal()

  await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
  await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  await screen.findByText('Coca Cola 1L')
  await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

  await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
  const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
  await userEvent.type(importe, '100')

  await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
}

/** Deja el carrito con una sola línea de Coca Cola, sin pasar por el panel de pagos — punto de
 * partida de los tests de remount por punto de venta. */
async function armarCarritoConUnaLinea() {
  const resultado = renderPos()
  await esperarAlConsumidorFinal()
  await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
  await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  await screen.findByText('Coca Cola 1L')
  return resultado
}

describe('Pos — formato de moneda negativa (regresión, INFO recurrente desde slice 6)', () => {
  it('un total negativo en el ticket antepone el signo al símbolo ($): "-$ 50,00", nunca "$ -50,00"', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') {
        return Promise.resolve(
          comprobanteEmitidoFixture({ subtotal: -50, descuentoTotal: 0, total: -50 }),
        )
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(modal.getByText(/Total: -\$ 50,00/)).toBeInTheDocument()
  })
})

describe('Pos — carga inicial', () => {
  it('selecciona el Consumidor Final por defecto', async () => {
    renderPos()

    await esperarAlConsumidorFinal()
    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal))
    expect(screen.queryByLabelText('Punto de venta')).not.toBeInTheDocument()
  })
})

describe('Pos — franja de caja en la app web (stage-pos-caja-en-cabecera)', () => {
  it('la franja (arriba del carrito) muestra el estado de caja; "Datos de la venta" ya no tiene la línea de punto de venta ni el bloque de turno', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')

    expect(screen.queryByText('Punto de venta:')).not.toBeInTheDocument()

    const panelDatos = screen.getByText('Datos de la venta').closest('.box') as HTMLElement
    expect(within(panelDatos).queryByText('Caja abierta')).not.toBeInTheDocument()
    expect(within(panelDatos).queryByRole('button', { name: 'Cerrar caja' })).not.toBeInTheDocument()

    // La franja vive en un contenedor propio, antes del carrito ("Datos de la venta" no la tiene).
    const franja = screen.getByText('Caja abierta').closest('.container-fluid') as HTMLElement
    expect(within(franja).getByRole('button', { name: 'Cerrar caja' })).toBeInTheDocument()
    expect(franja).not.toBe(panelDatos)
  })

  it('con la caja cerrada, la franja muestra "Abrir caja" y el aviso del carrito sigue apareciendo', async () => {
    mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
    renderPos()
    await esperarAlConsumidorFinal()

    expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir caja' })).toBeInTheDocument()
    expect(screen.getByText('Caja cerrada: abrí la caja para vender.')).toBeInTheDocument()
  })
})

describe('Pos — punto de venta de sesión (react-async-state regla 8)', () => {
  /**
   * Cláusula bajo prueba: la mitad `:${puntoVenta?.id}` del `key` de `PantallaPos` en `Pos()`.
   * El nombre nuevo se pintaría igual sin ella (la pantalla lee el contexto directo), así que la
   * aserción discriminante es el carrito vacío. Evidencia de mutación (mutation-proof-tests regla
   * 2): con el `key` reducido a `idPresupuesto ?? 'libre'`, este test falla ("Coca Cola 1L" sigue
   * en el carrito); restaurado, vuelve a verde.
   */
  it('un cambio del punto de venta de sesión remonta la pantalla: el carrito se vacía', async () => {
    const puntoVentaNorte = puntoVentaFixture({ id: 8, nombre: 'Sucursal Norte' })
    estadoDePuntoVenta.puntosVenta = [puntoVentaCentro, puntoVentaNorte]
    const { rerender } = await armarCarritoConUnaLinea()
    expect(screen.getByText('Coca Cola 1L')).toBeInTheDocument()

    estadoDePuntoVenta.puntoVenta = puntoVentaNorte
    rerender(arbolDePos())

    expect(screen.queryByText('Coca Cola 1L')).not.toBeInTheDocument()
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()

    // La instancia nueva vuelve a cargar clientes y parámetros contra el punto de venta 8.
    await esperarAlConsumidorFinal()
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith('/parametros/tolerancia_pago?idEmpresa=1&idPuntoVenta=8'),
    )
  })

  it('sin punto de venta en la sesión muestra el aviso y Cobrar queda deshabilitado', async () => {
    estadoDePuntoVenta.puntosVenta = []
    estadoDePuntoVenta.puntoVenta = null
    renderPos()
    await esperarAlConsumidorFinal()

    expect(screen.getByText('Sin puntos de venta disponibles')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Elegir lote' })).not.toBeInTheDocument()
    expect(apiGetMock).not.toHaveBeenCalledWith(expect.stringContaining('/parametros/'))
  })
})

describe('Pos — escaneo', () => {
  it('escanear un código agrega una línea al carrito', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
    expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('1')
  })

  it('re-escanear el mismo código suma la cantidad en la misma línea, no duplica', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)

    await waitFor(() => expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('2'))
    expect(screen.getAllByText('Coca Cola 1L')).toHaveLength(1)
  })

  /** Un artículo con `acumulaEnVenta: false` abre una línea por escaneo, y cada línea tiene su
   * propio precio (resuelto por posición, según SU cantidad), su propia cantidad, su propio ajuste
   * manual y su propio "Quitar". El mock de `/ofertas/resolver` responde por línea: 3 o más unidades a $ 80. */
  it('escanear dos veces un artículo que no acumula deja dos filas independientes', async () => {
    mockearApiGet((ruta) =>
      ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.resolve(articuloEscaneadoFixture({ acumulaEnVenta: false })) : undefined,
    )
    apiPostMock.mockImplementation((ruta: string, cuerpo: { lineas: { idArticulo: number; cantidad: number }[] }) => {
      if (ruta !== RUTA_RESOLVER_DEL_CARRITO) return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      const resultados: ResultadoDeResolucion[] = cuerpo.lineas.map((l) => ({
        idArticulo: l.idArticulo,
        idListaPrecio: 1,
        precioOriginal: 100,
        precioFinal: l.cantidad >= 3 ? 80 : 100,
        descuentoUnitario: l.cantidad >= 3 ? 20 : 0,
        aplicadas: [],
      }))
      return Promise.resolve(resolucion(resultados))
    })
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)

    await waitFor(() => expect(screen.getAllByLabelText('Cantidad de Coca Cola 1L')).toHaveLength(2))
    const cantidades = () => screen.getAllByLabelText('Cantidad de Coca Cola 1L').map((input) => (input as HTMLInputElement).value)
    expect(cantidades()).toEqual(['1', '1'])

    const segunda = screen.getAllByLabelText('Cantidad de Coca Cola 1L')[1]
    await userEvent.clear(segunda)
    await userEvent.type(segunda, '3')
    await userEvent.tab()
    expect(cantidades()).toEqual(['1', '3'])

    const filas = () => screen.getAllByLabelText('Cantidad de Coca Cola 1L').map((input) => input.closest('tr') as HTMLElement)
    await waitFor(() => expect(within(filas()[1]).getByText('$ 240,00')).toBeInTheDocument())
    expect(within(filas()[1]).getByText('$ 80,00')).toBeInTheDocument()
    expect(within(filas()[0]).getAllByText('$ 100,00')).toHaveLength(2)
    expect(screen.getByText('$ 340,00', { selector: 'strong' })).toBeInTheDocument()

    expect(screen.getAllByRole('textbox', { name: 'Ajuste % de Coca Cola 1L' })).toHaveLength(2)
    await userEvent.type(within(filas()[1]).getByRole('textbox', { name: 'Ajuste % de Coca Cola 1L' }), '-10')
    await userEvent.tab()

    await waitFor(() => expect(within(filas()[1]).getByText('Desc. manual 10% -$ 24,00')).toBeInTheDocument())
    expect(within(filas()[0]).queryByText(/Desc\. manual/)).not.toBeInTheDocument()

    await userEvent.click(within(filas()[0]).getByRole('button', { name: 'Quitar' }))

    await waitFor(() => expect(cantidades()).toEqual(['3']))
    expect(within(filas()[0]).getByText('Desc. manual 10% -$ 24,00')).toBeInTheDocument()
  })

  it('el input de escaneo se limpia después de un escaneo exitoso', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    await screen.findByText('Coca Cola 1L')
    expect(entrada).toHaveValue('')
  })

  /**
   * Cláusula bajo prueba: un 404 del escaneo abre el aviso modal y limpia el input (no queda banner). Mutación: volver al
   * `setErrorEscaneo(e.message)` para el 404 deja el texto en el banner y sin diálogo.
   */
  it('un código no encontrado abre el aviso, limpia el input y no agrega ninguna línea', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) {
        return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No se encontró un artículo activo para el código 999.'))
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '999')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
    expect(within(aviso).getByText('El código 999 no existe.')).toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveValue('')
    expect(screen.queryByText('No se encontró un artículo activo para el código 999.')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
  })

  it('con un prefijo de cantidad el aviso nombra solo el código (3*999 dice 999)', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) {
        return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No se encontró un artículo vendible para el código 999.'))
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '3*999')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
    expect(within(aviso).getByText('El código 999 no existe.')).toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveValue('')
  })

  it('un artículo dado de baja abre el aviso con el mensaje del servidor, limpia el input y no agrega ninguna línea', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) {
        return Promise.reject(new ErrorApi(404, 'articulo_dado_de_baja', 'El artículo Descontinuado (99) está dado de baja.'))
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '99')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    const aviso = await screen.findByRole('alertdialog', { name: 'Artículo dado de baja' })
    expect(within(aviso).getByText('El artículo Descontinuado (99) está dado de baja.')).toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
  })

  it('al aceptar el aviso el foco vuelve al input de código y un escaneo siguiente se agrega', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=999')) {
        return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No se encontró un artículo vendible para el código 999.'))
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.resolve(articuloEscaneadoFixture())
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '999')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
    await userEvent.click(within(aviso).getByRole('button', { name: 'Aceptar' }))

    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toHaveFocus())
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
  })

  it('con el aviso abierto F2 no abre el buscador; una lectura del escáner no lo cierra ni agrega nada', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) {
        return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No se encontró un artículo vendible para el código 999.'))
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '999')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByRole('alertdialog', { name: 'Código inexistente' })

    fireEvent.keyDown(document, { key: 'F2' })
    await userEvent.keyboard('7790001234567{Enter}')

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
    expect(screen.getByRole('alertdialog', { name: 'Código inexistente' })).toBeInTheDocument()
    expect(apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/articulos/escaneo'))).toHaveLength(1)
    expect(screen.getByLabelText('Código escaneado')).toHaveValue('')
  })

  it('un 500 del escaneo sigue siendo un banner con el texto del servidor y deja el código en el input', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.reject(new ErrorApi(500, 'error_interno', 'Falló el servidor.'))
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '999')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    expect(await screen.findByText('Falló el servidor.')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveValue('999')
  })
})

describe('Pos — selector de cliente', () => {
  it('buscar y elegir otro cliente lo deja seleccionado', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)

    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))
  })

  it('al elegir un cliente se trae su registro fresco, aunque la lista ya lo tuviera; elegir al que ya está elegido no pisa sus datos', async () => {
    const enLista = clienteFixture({ id: 2, numero: 2, nombre: 'Juan', apellido: 'Pérez', esConsumidorFinal: false, saldo: 5000, limiteCredito: 80000, creditoIlimitado: false })
    mockearApiGet((ruta) => {
      if (ruta === '/clientes') return Promise.resolve<PaginaDe<ClienteListado>>({ items: [consumidorFinal, enLista], total: 2, pagina: 1, tamanio: 25 })
      if (ruta === '/clientes/2') return Promise.resolve({ ...enLista, saldo: 7000 })
      return undefined
    })
    renderPos()
    await esperarAlConsumidorFinal()

    await elegirCliente(/Juan Pérez/)
    await waitFor(() => expect(screen.getByTestId('chip-de-saldo')).toHaveTextContent('$ 7.000,00 / $ 80.000,00'))
    expect(apiGetMock.mock.calls.filter((c) => c[0] === '/clientes/2')).toHaveLength(1)

    await elegirCliente(/Juan Pérez/)

    expect(screen.getByTestId('chip-de-saldo')).toHaveTextContent('$ 7.000,00 / $ 80.000,00')
    expect(apiGetMock.mock.calls.filter((c) => c[0] === '/clientes/2')).toHaveLength(1)
    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toHaveFocus())
  })

  it('el selector vive en la cabecera del carrito, con "Ver detalle" al lado, y "Datos de la venta" ya no tiene el cliente ni su buscador', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const carrito = within(screen.getByRole('region', { name: 'Carrito' }))
    expect(carrito.getByLabelText('Cliente')).toBeInTheDocument()
    expect(carrito.getByRole('button', { name: 'Ver detalle' })).toBeInTheDocument()

    const datos = within(panelDatosDeLaVenta())
    expect(datos.queryByLabelText('Cliente')).not.toBeInTheDocument()
    expect(datos.queryByPlaceholderText('Buscar otro cliente…')).not.toBeInTheDocument()
    expect(datos.queryByRole('button', { name: /Cuenta corriente|Ver detalle|Buscar/ })).not.toBeInTheDocument()
  })

  it('elegir un cliente devuelve el foco al input de código', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)

    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toHaveFocus())
  })

  it('Escape sin elegir deja el cliente como estaba y devuelve el foco al input de código', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.keyboard('perez')
    await userEvent.keyboard('{Escape}')

    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toHaveFocus())
  })

  it('perder el foco sin elegir deja el cliente como estaba y no le quita el foco al control al que fue el cajero', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByLabelText('Medio de pago')

    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.keyboard('perez')
    await userEvent.click(screen.getByLabelText('Medio de pago'))

    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal))
    expect(screen.getByLabelText('Medio de pago')).toHaveFocus()
  })

  it('mientras se tipea en el selector, los resultados no le quitan el foco al selector', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.keyboard('perez')
    await screen.findByRole('option', { name: /Juan Pérez/ })

    expect(screen.getByLabelText('Cliente')).toHaveFocus()
  })
})

describe('Pos — panel "Datos de la venta": total, pagos y Falta/Vuelto', () => {
  async function conUnaLineaDe100() {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(await screen.findByLabelText('Medio de pago'), medioEfectivo.nombre)
    return screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
  }

  const lineaDeResto = () => within(panelDatosDeLaVenta()).getByText(/^(Falta|Vuelto)$/).parentElement as HTMLElement

  it('el total va primero, grande, y después los pagos y el botón Cobrar, en ese orden', async () => {
    await conUnaLineaDe100()

    const panel = panelDatosDeLaVenta()
    const total = within(panel).getByText('$ 100,00', { selector: 'strong' })
    const pagos = within(panel).getByRole('heading', { name: 'Pagos' })
    const agregarMedio = within(panel).getByRole('button', { name: '+ Agregar medio de pago' })
    const resto = lineaDeResto()
    const cobrar = within(panel).getByRole('button', { name: /Cobrar/ })

    const precede = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(precede(total, pagos)).toBe(true)
    expect(precede(pagos, agregarMedio)).toBe(true)
    expect(precede(agregarMedio, resto)).toBe(true)
    expect(precede(resto, cobrar)).toBe(true)
    expect(within(panel).getByText('Total previo')).toBeInTheDocument()
    expect(total).toHaveClass('display-5')
  })

  it('el total sigue siendo lo primero del panel aunque haya un aviso de carga de clientes', async () => {
    mockearApiGet((ruta) => (ruta === '/clientes' ? Promise.reject(new Error('boom')) : undefined))
    renderPos()
    const aviso = await screen.findByText('No se pudieron cargar los clientes.')

    const total = within(panelDatosDeLaVenta()).getByText('Total previo')
    expect(total.compareDocumentPosition(aviso) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('con el pago incompleto dice "Falta" con el importe en rojo, y no muestra "Vuelto"', async () => {
    const importe = await conUnaLineaDe100()
    await userEvent.type(importe, '50')

    const linea = within(lineaDeResto())
    await waitFor(() => expect(linea.getByText('$ 50,00')).toHaveClass('text-danger'))
    expect(within(panelDatosDeLaVenta()).getByText('Falta')).toBeInTheDocument()
    expect(within(panelDatosDeLaVenta()).queryByText('Vuelto')).not.toBeInTheDocument()
  })

  it('con el pago completo dice "Vuelto" con el importe en verde, y no muestra "Falta"', async () => {
    const importe = await conUnaLineaDe100()
    await userEvent.type(importe, '150')

    await waitFor(() => expect(within(panelDatosDeLaVenta()).getByText('Vuelto')).toBeInTheDocument())
    expect(within(lineaDeResto()).getByText('$ 50,00')).toHaveClass('text-success')
    expect(within(panelDatosDeLaVenta()).queryByText('Falta')).not.toBeInTheDocument()
  })

  it('un faltante dentro de la tolerancia de pago ($ 10) ya no es "Falta": es el mismo criterio con el que se habilita Cobrar', async () => {
    const importe = await conUnaLineaDe100()
    await userEvent.type(importe, '95')

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    expect(within(panelDatosDeLaVenta()).getByText('Vuelto')).toBeInTheDocument()
    expect(within(lineaDeResto()).getByText('$ 0,00')).toHaveClass('text-success')
  })

  it('un faltante justo por encima de la tolerancia sigue siendo "Falta" y Cobrar sigue deshabilitado', async () => {
    const importe = await conUnaLineaDe100()
    await userEvent.type(importe, '89')

    await waitFor(() => expect(within(lineaDeResto()).getByText('$ 11,00')).toHaveClass('text-danger'))
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })
})

describe('Pos — regresión: carga inicial de clientes vs. selección del usuario', () => {
  it('una respuesta tardía del fetch de montaje no pisa una selección hecha durante una búsqueda posterior', async () => {
    let resolverMontaje: (pagina: PaginaDe<ClienteListado>) => void = () => {}
    const montajePendiente = new Promise<PaginaDe<ClienteListado>>((resolve) => {
      resolverMontaje = resolve
    })

    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') return montajePendiente
      if (ruta.startsWith('/clientes?busqueda=')) {
        const pagina: PaginaDe<ClienteListado> = { items: [otroCliente], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()

    // `/clientes` (montaje) queda pendiente a propósito — se espera al turno (independiente)
    // en vez de la opción "Consumidor Final" para saber que el input ya está habilitado.
    await waitFor(() => expect(screen.getByLabelText('Cliente')).toBeEnabled())
    await buscarYElegirCliente('perez', /Juan Pérez/)
    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))

    await act(async () => {
      resolverMontaje({ items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))
  })
})

describe('Pos — vista previa de precios', () => {
  it('una resolución exitosa muestra el precio unitario, el original tachado, el total de línea y el subtotal previo', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          {
            idArticulo: 1,
            idListaPrecio: 1,
            precioOriginal: 120,
            precioFinal: 100,
            descuentoUnitario: 20,
            aplicadas: [{ idOferta: 9, nombre: '2x1 Gaseosas', descuentoUnitario: 20 }],
          },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await waitFor(() => expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('2'))

    const fila = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
    await waitFor(() => expect(within(fila).getByText('$ 120,00')).toBeInTheDocument())
    expect(within(fila).getByText('$ 100,00')).toBeInTheDocument()
    expect(within(fila).getByText('$ 200,00')).toBeInTheDocument()
    expect(within(fila).getByText('2x1 Gaseosas')).toBeInTheDocument()

    await waitFor(() => expect(screen.getByText('$ 200,00', { selector: 'strong' })).toBeInTheDocument())
  })

  it('una resolución rechazada muestra el aviso no bloqueante y el carrito sigue usable', async () => {
    let cantidadDeResoluciones = 0
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        cantidadDeResoluciones += 1
        return Promise.reject(new Error('falló la resolución'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    expect(
      await screen.findByText('No se pudo calcular la vista previa de precios. El total se confirma recién al cobrar.'),
    ).toBeInTheDocument()

    // decisión de diseño 3: el servidor es la autoridad final del total — una vista previa
    // fallida no bloquea el checkout (solo la resolución en vuelo lo hace), alcanza con la
    // sanidad mínima de tener una fila de pago con importe.
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 1)'), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    const llamadasPrevias = cantidadDeResoluciones
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(cantidadDeResoluciones).toBe(llamadasPrevias + 1))

    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
  })

  it('con la vista previa fallida, Cobrar envía el importe tipeado y vuelto 0 (nunca el importe tendido, judgment-day R3 CRITICAL)', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) return Promise.reject(new Error('falló la resolución'))
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture())
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    await screen.findByText('No se pudo calcular la vista previa de precios. El total se confirma recién al cobrar.')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 1)'), '500')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(apiPostMock.mock.calls.some((llamada) => llamada[0] === '/ventas')).toBe(true))
    const llamadaVentas = apiPostMock.mock.calls.find((llamada) => llamada[0] === '/ventas')
    const solicitud = llamadaVentas?.[1] as {
      lineas: { idArticulo: number; cantidad: number; codigoBarra: string | null; idLote: number | null }[]
      pagos: { idMedioPago: number; importe: number; referencia: string | null; vuelto: number }[]
    }

    expect(solicitud.lineas).toEqual([{ idArticulo: 1, cantidad: 1, codigoBarra: '7790001234567', idLote: null }])
    expect(solicitud.pagos).toEqual([{ idMedioPago: medioEfectivo.id, importe: 500, referencia: null, vuelto: 0 }])
  })

  it('regresión: una resolución exitosa seguida de una que rechaza no deja precios stale en el subtotal (judgment-day R4, purga de `precios` en el catch)', async () => {
    let cantidadDeResoluciones = 0
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        cantidadDeResoluciones += 1
        if (cantidadDeResoluciones === 1) {
          const resultados: ResultadoDeResolucion[] = [
            { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
          ]
          return Promise.resolve(resolucion(resultados))
        }
        return Promise.reject(new Error('falló la resolución'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    // Segunda mutación (re-escaneo, suma cantidad sobre la misma línea): dispara una segunda
    // resolución que esta vez rechaza.
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await waitFor(() => expect(cantidadDeResoluciones).toBe(2))

    expect(
      await screen.findByText('No se pudo calcular la vista previa de precios. El total se confirma recién al cobrar.'),
    ).toBeInTheDocument()

    const filaTotalPrevio = screen.getByText('Total previo').closest('div') as HTMLElement
    await waitFor(() => expect(within(filaTotalPrevio).getByText('—')).toBeInTheDocument())
    expect(screen.queryByText('$ 200,00', { selector: 'strong' })).not.toBeInTheDocument()
    expect(screen.getAllByText('se confirma al cobrar')).toHaveLength(1)
    // Con la vista previa caída no se sabe si falta o sobra: ni rojo ni verde.
    expect(screen.getByText('se confirma al cobrar')).toHaveClass('text-muted')
  })

  it('regresión: una respuesta desactualizada del resolver no pisa una más reciente (fuera de orden)', async () => {
    let resolverPrimera: (resultados: ResultadoDeResolucion[]) => void = () => {}
    const primeraPendiente = new Promise<ResolucionConCombos>((resolve) => {
      resolverPrimera = (resultados) => resolve(resolucion(resultados))
    })

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta !== RUTA_RESOLVER_DEL_CARRITO) return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      if (apiPostMock.mock.calls.filter((llamada) => llamada[0] === RUTA_RESOLVER_DEL_CARRITO).length === 1) {
        return primeraPendiente
      }
      const resultados: ResultadoDeResolucion[] = [
        { idArticulo: 1, idListaPrecio: 1, precioOriginal: 90, precioFinal: 90, descuentoUnitario: 0, aplicadas: [] },
      ]
      return Promise.resolve(resolucion(resultados))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await waitFor(() => expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('2'))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))

    const fila = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
    await waitFor(() => expect(within(fila).getByText('$ 90,00')).toBeInTheDocument())

    await act(async () => {
      resolverPrimera([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }])
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(within(fila).getByText('$ 90,00')).toBeInTheDocument()
  })
})

describe('Pos — panel de pagos: precondiciones', () => {
  it('Cobrar está deshabilitado con el carrito vacío', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })

  it('medios de pago o parámetros que fallan al cargar dejan Cobrar deshabilitado con un aviso legible', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.resolve(articuloEscaneadoFixture())
      if (ruta === '/catalogos/medios-pago') {
        return Promise.reject(new ErrorApi(500, 'error', 'No se pudieron cargar los medios de pago.'))
      }
      if (ruta.startsWith('/parametros/')) return Promise.resolve<ParametroResuelto>({ clave: 'x', valor: '10' })
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    expect(await screen.findByText('No se pudieron cargar los medios de pago.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })

  it('Cobrar permanece deshabilitado mientras la primera resolución de precios está pendiente, aunque el resto de las precondiciones ya esté listo', async () => {
    let resolverPrimera: (resultados: ResultadoDeResolucion[]) => void = () => {}
    const primeraPendiente = new Promise<ResolucionConCombos>((resolve) => {
      resolverPrimera = (resultados) => resolve(resolucion(resultados))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) return primeraPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 1)'), '100')

    expect(screen.getByText('Calculando…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()

    await act(async () => {
      resolverPrimera([
        { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
      ])
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  })
})

describe('Pos — regresión: "resolviendo" no queda huérfano en `true`', () => {
  it('vaciar el carrito mientras una resolución de precios está en vuelo no deja "Calculando…" para siempre, ni aunque la fetch huérfana se asiente después', async () => {
    let resolverPrimera: (resultados: ResultadoDeResolucion[]) => void = () => {}
    const primeraPendiente = new Promise<ResolucionConCombos>((resolve) => {
      resolverPrimera = (resultados) => resolve(resolucion(resultados))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) return primeraPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    expect(screen.getByText('Calculando…')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
    expect(screen.queryByText('Calculando…')).not.toBeInTheDocument()

    await act(async () => {
      resolverPrimera([
        { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
      ])
      await Promise.resolve()
    })

    expect(screen.queryByText('Calculando…')).not.toBeInTheDocument()
  })
})

describe('Pos — panel de pagos: cuenta corriente y vuelto', () => {
  it('cuenta corriente no aparece como opción para el Consumidor Final', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByRole('option', { name: medioEfectivo.nombre })

    expect(screen.queryByRole('option', { name: medioCuentaCorriente.nombre })).not.toBeInTheDocument()
  })

  it('cuenta corriente aparece como opción para un cliente que no es Consumidor Final', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)

    expect(await screen.findByRole('option', { name: medioCuentaCorriente.nombre })).toBeInTheDocument()
  })

  it('no hay ningún input de vuelto en el panel de pagos (etapa 2: se saca el override manual)', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByRole('option', { name: medioEfectivo.nombre })

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)

    expect(screen.queryByLabelText(/^Vuelto de/)).not.toBeInTheDocument()
  })
})

describe('Pos — panel de pagos: referencia solo para el medio que la requiere', () => {
  it('la referencia queda oculta para un medio que no la requiere (Efectivo)', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByRole('option', { name: medioEfectivo.nombre })

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)

    expect(screen.queryByLabelText(`Referencia de ${medioEfectivo.nombre} (fila 1)`)).not.toBeInTheDocument()
  })

  it('la referencia aparece para el medio que la requiere (Tarjeta), con el placeholder "requerida", y el checkout la envía', async () => {
    await armarCarritoConUnaLinea()
    await screen.findByRole('option', { name: medioTarjeta.nombre })

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioTarjeta.nombre)
    expect(screen.queryByLabelText(`Referencia de ${medioEfectivo.nombre} (fila 1)`)).not.toBeInTheDocument()

    const referencia = await screen.findByLabelText(`Referencia de ${medioTarjeta.nombre} (fila 1)`)
    expect(referencia).toHaveAttribute('placeholder', 'Referencia (requerida)')
    await userEvent.type(referencia, 'auth-999')

    await userEvent.type(await screen.findByLabelText(`Importe de ${medioTarjeta.nombre} (fila 1)`), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(apiPostMock.mock.calls.some((llamada) => llamada[0] === '/ventas')).toBe(true))
    const llamadaVentas = apiPostMock.mock.calls.find((llamada) => llamada[0] === '/ventas')
    const solicitud = llamadaVentas?.[1] as {
      pagos: { idMedioPago: number; importe: number; referencia: string | null; vuelto: number }[]
    }

    expect(solicitud.pagos).toEqual([{ idMedioPago: medioTarjeta.id, importe: 100, referencia: 'auth-999', vuelto: 0 }])
  })

  it('sin cargar la referencia requerida, la validación local rechaza el cobro (Cobrar sigue deshabilitado)', async () => {
    await armarCarritoConUnaLinea()
    await screen.findByRole('option', { name: medioTarjeta.nombre })

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioTarjeta.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioTarjeta.nombre} (fila 1)`), '100')

    await waitFor(() =>
      expect(screen.getByText('Este medio de pago requiere una referencia.')).toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })
})

describe('Pos — venta en curso (bloquea la actualización del escritorio)', () => {
  it('informa venta en curso con ítems en el carrito y deja de hacerlo al quitarlos', async () => {
    const alCambiarVentaEnCurso = vi.fn()
    renderPos('/pos', { alCambiarVentaEnCurso })
    await esperarAlConsumidorFinal()
    expect(alCambiarVentaEnCurso).toHaveBeenLastCalledWith(false)

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    expect(alCambiarVentaEnCurso).toHaveBeenLastCalledWith(true)

    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    await waitFor(() => expect(alCambiarVentaEnCurso).toHaveBeenLastCalledWith(false))
  })

  it('el modal "Venta finalizada" sigue contando como venta en curso hasta que el cajero lo cierra', async () => {
    const alCambiarVentaEnCurso = vi.fn()
    await armarVentaLista({ alCambiarVentaEnCurso })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
    expect(alCambiarVentaEnCurso).toHaveBeenLastCalledWith(true)

    await userEvent.click(modal.getByRole('button', { name: 'Aceptar' }))
    expect(alCambiarVentaEnCurso).toHaveBeenLastCalledWith(false)
  })
})

describe('Pos — checkout', () => {
  it('un cobro exitoso resetea el carrito de inmediato y muestra el modal "Venta finalizada" con el total — sin esperar ningún click', async () => {
    await armarVentaLista()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(modal.getByText('Venta 0007-00000001')).toBeInTheDocument()
    expect(modal.getByText('Total: $ 100,00')).toBeInTheDocument()

    // El carrito ya se reseteó ANTES de que el cajero cierre el modal — a diferencia de la vieja
    // pantalla de resumen, no hace falta ningún "Nueva venta" para volver a vender.
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()

    await userEvent.click(modal.getByRole('button', { name: 'Aceptar' }))
    expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
  })

  it('el modal "Venta finalizada" muestra cada medio de pago aplicado con su importe y el vuelto a entregar — desde la respuesta del servidor, nunca de lo que el cajero tipeó localmente', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') {
        // A propósito, distinto de lo que arma `armarVentaLista()` en el panel de pagos local
        // (una sola fila de Efectivo por $ 100) — si el modal leyera de `pagosConVuelto` local en
        // vez de `emitido.pagos`, este test lo detectaría.
        return Promise.resolve(
          comprobanteEmitidoFixture({
            total: 150,
            pagos: [
              { idMedioPago: medioEfectivo.id, importe: 100, referencia: null, vuelto: 20 },
              { idMedioPago: medioTarjeta.id, importe: 70, referencia: 'AUT123', vuelto: 0 },
            ],
          }),
        )
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(modal.getByText('Total: $ 150,00')).toBeInTheDocument()
    expect(modal.getByText('Efectivo: $ 100,00')).toBeInTheDocument()
    expect(modal.getByText('Tarjeta: $ 70,00')).toBeInTheDocument()
    expect(modal.getByText('Vuelto: $ 20,00')).toBeInTheDocument()
  })

  it('el modal "Venta finalizada" cierra con F9 y devuelve el foco al input de código', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    fireEvent.keyDown(document, { key: 'F9' })

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
  })

  it('un cobro exitoso en venta libre vuelve a dejar seleccionado a Consumidor Final, aunque el cajero haya elegido otro cliente', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)
    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    await waitFor(() => expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal)))
  })

  /**
   * Cláusula bajo prueba: `evento.repeat` en la rama de `ventaFinalizada` del listener de F9 — un
   * F9 sostenido desde la propia confirmación de cobro (F9 que abrió "¿Finalizar venta?" y sigue
   * físicamente apretado) no debe cerrar este modal por accidente apenas aparece. Mutación
   * aplicada manualmente: sacar el `if (evento.repeat) return` de esa rama en `Pos.tsx` → este
   * test pasa a rojo (el modal se cierra con el keydown repetido). Revertido, vuelve a verde —
   * evidencia registrada en el informe de la tarea.
   */
  it('un F9 con repeat:true no cierra el modal "Venta finalizada"', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    fireEvent.keyDown(document, { key: 'F9', repeat: true })

    expect(screen.getByRole('dialog', { name: 'Venta finalizada' })).toBeInTheDocument()
  })

  it('mientras el modal "Venta finalizada" está abierto, F2 no abre el buscador y los controles de venta quedan deshabilitados', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    fireEvent.keyDown(document, { key: 'F2' })
    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()

    expect(screen.getByLabelText('Código escaneado')).toBeDisabled()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })

  it('mientras el modal "Venta finalizada" está abierto, Tab no escapa del botón "Aceptar" (trampa de foco)', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })
    const aceptar = within(dialogo).getByRole('button', { name: 'Aceptar' })

    expect(aceptar).toHaveFocus()
    fireEvent.keyDown(dialogo, { key: 'Tab' })
    expect(aceptar).toHaveFocus()
  })

  describe('buffer de escaneo mientras el modal "Venta finalizada" está abierto (judgment-day ronda 0)', () => {
    it('Enter con el buffer vacío simplemente cierra el modal y devuelve el foco al input de código — sin disparar ningún escaneo', async () => {
      await armarVentaLista()
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })
      // `armarVentaLista()` ya disparó su propio `GET /articulos/escaneo` para armar el carrito —
      // se limpia acá para que la aserción de abajo mida solo lo que pasa DESPUÉS de este punto.
      apiGetMock.mockClear()

      fireEvent.keyDown(dialogo, { key: 'Enter' })

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
      expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
      expect(apiGetMock.mock.calls.some(([ruta]) => String(ruta).startsWith('/articulos/escaneo'))).toBe(false)
    })

    /**
     * Cláusula bajo prueba: `if (!modoPresupuesto && codigo) onEscanearCodigo(codigo)` en la rama
     * de Enter de `manejarTeclado` (`Pos.tsx`, `VentaFinalizada`) — un código tipeado/escaneado
     * con el modal abierto debe terminar escaneado a la venta nueva, nunca perdido. Mutación
     * aplicada manualmente: comentar ese `if` (dejar solo `onCerrar()`) → este test pasa a rojo
     * (cierra el modal pero no llega ningún `GET /articulos/escaneo`, "Coca Cola 1L" nunca
     * aparece en el carrito). Revertido, vuelve a verde — evidencia registrada en el informe de
     * la tarea.
     */
    it('tipear/escanear un código con el modal abierto y apretar Enter cierra el modal y escanea ese código en la venta nueva — una sola request', async () => {
      await armarVentaLista()
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })
      apiGetMock.mockClear()

      tipearEnDialogo(dialogo, '7790001234567')
      fireEvent.keyDown(dialogo, { key: 'Enter' })

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
      await screen.findByText('Coca Cola 1L')
      expect(apiGetMock).toHaveBeenCalledWith('/articulos/escaneo?entrada=7790001234567')
      expect(apiGetMock.mock.calls.filter(([ruta]) => String(ruta).startsWith('/articulos/escaneo'))).toHaveLength(1)
    })

    it('un código con formato N*codigo tipeado en el buffer viaja tal cual (sin interpretarlo acá)', async () => {
      await armarVentaLista()
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })

      tipearEnDialogo(dialogo, '3*7790001234567')
      fireEvent.keyDown(dialogo, { key: 'Enter' })

      await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith('/articulos/escaneo?entrada=3*7790001234567'))
    })

    it('F9 con un código a medio tipear cierra el modal SIN escanearlo — el texto queda esperando en el input de código', async () => {
      await armarVentaLista()
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })
      apiGetMock.mockClear()

      tipearEnDialogo(dialogo, '77900')
      fireEvent.keyDown(dialogo, { key: 'F9' })

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
      expect(screen.getByLabelText('Código escaneado')).toHaveValue('77900')
      expect(apiGetMock.mock.calls.some(([ruta]) => String(ruta).startsWith('/articulos/escaneo'))).toBe(false)
    })

    it('clic en "Aceptar" con un código a medio tipear también lo deja esperando en el input de código, sin escanearlo', async () => {
      await armarVentaLista()
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })
      apiGetMock.mockClear()

      tipearEnDialogo(dialogo, '123')
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Aceptar' }))

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
      expect(screen.getByLabelText('Código escaneado')).toHaveValue('123')
      expect(apiGetMock.mock.calls.some(([ruta]) => String(ruta).startsWith('/articulos/escaneo'))).toBe(false)
    })
  })

  /**
   * Cubre el guard `confirmandoCobro && !ventaFinalizada` de `Pos.tsx` (judgment-day ronda 0: sin
   * él, `confirmarYcobrar` deja una ventana — entre que `cobrar()` setea `ventaFinalizada` y que
   * la propia continuación de `confirmarYcobrar` vuelve `confirmandoCobro` a `false` — en la que
   * ambos estados están en `true` a la vez). Intentado (mutation-proof-tests regla 2): sacar el
   * `!ventaFinalizada` del guard NO tiñe este test de rojo — el batching automático de React 18
   * colapsa ambas actualizaciones de estado en un único commit antes de cualquier punto
   * observable en jsdom, así que la ventana transitoria que el guard previene no llega a
   * manifestarse acá (confound, regla 3: no hay forma encontrada de esquivarlo con un test
   * montado). Se conserva como cobertura estructural real del invariante (nunca coexisten en
   * ningún punto observado) en vez de una prueba de mutación — mismo criterio que el test de
   * `/para-venta` más abajo, que documenta explícitamente qué SÍ prueba.
   */
  it('la confirmación "¿Finalizar venta?" nunca coexiste en pantalla con el modal "Venta finalizada" (judgment-day ronda 0)', async () => {
    let resolverCheckout: (comprobante: ComprobanteEmitido) => void = () => {}
    const checkoutPendiente = new Promise<ComprobanteEmitido>((resolve) => {
      resolverCheckout = resolve
    })

    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return checkoutPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    fireEvent.keyDown(document, { key: 'F9' })
    await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })
    fireEvent.keyDown(document, { key: 'F9' })

    await act(async () => {
      resolverCheckout(comprobanteEmitidoFixture())
    })

    const hayConfirmacion = screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' }) !== null
    const hayVentaFinalizada = screen.queryByRole('dialog', { name: 'Venta finalizada' }) !== null
    // Nunca los dos a la vez, sea cual sea el estado en el que quedó esta corrida.
    expect(hayConfirmacion && hayVentaFinalizada).toBe(false)

    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Venta finalizada' })).toBeInTheDocument())
    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('el diálogo "¿Finalizar venta?" (F9) es un modal fuera del panel "Datos de la venta", no un bloque inline que lo agranda', async () => {
    await armarVentaLista()
    const panelDatosDeLaVenta = screen.getByText('Datos de la venta').closest('.box') as HTMLElement

    fireEvent.keyDown(document, { key: 'F9' })
    const dialogo = await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

    expect(panelDatosDeLaVenta.contains(dialogo)).toBe(false)
    expect(within(panelDatosDeLaVenta).queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('un texto de escaneo sin confirmar no sobrevive al cobro — el carrito se resetea de inmediato, sin esperar el cierre del modal', async () => {
    await armarVentaLista()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '111222333')

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(screen.getByLabelText('Código escaneado')).toHaveValue('')
  })

  it('un cobro exitoso limpia el error de escaneo que haya quedado de antes de cobrar', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') {
        const pagina: PaginaDe<ClienteListado> = { items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=999')) {
        return Promise.reject(new ErrorApi(500, 'error_interno', 'Falló el servidor.'))
      }
      if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.resolve(articuloEscaneadoFixture())
      if (ruta === '/catalogos/medios-pago') return Promise.resolve<MedioPagoListado[]>([medioEfectivo, medioTarjeta, medioCuentaCorriente])
      if (ruta.startsWith('/parametros/tolerancia_pago')) return Promise.resolve<ParametroResuelto>({ clave: 'tolerancia_pago', valor: '10' })
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '999')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    expect(await screen.findByText('Falló el servidor.')).toBeInTheDocument()

    await userEvent.clear(screen.getByLabelText('Código escaneado'))
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 1)'), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(screen.queryByText('Falló el servidor.')).not.toBeInTheDocument()
  })

  it('doble click en Cobrar dispara exactamente un POST', async () => {
    let resolverCheckout: (comprobante: ComprobanteEmitido) => void = () => {}
    const checkoutPendiente = new Promise<ComprobanteEmitido>((resolve) => {
      resolverCheckout = resolve
    })

    await armarVentaLista()

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return checkoutPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const boton = screen.getByRole('button', { name: /Cobrar/ })
    await userEvent.click(boton)
    await userEvent.click(boton)
    fireEvent.click(boton)

    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Cobrando…' })).toBeDisabled()

    await act(async () => {
      resolverCheckout(comprobanteEmitidoFixture())
      await Promise.resolve()
    })
    expect(await screen.findByText('Venta 0007-00000001')).toBeInTheDocument()
  })

  it('mientras el cobro está en curso, el escaneo y la edición del carrito quedan inertes', async () => {
    let resolverCheckout: (comprobante: ComprobanteEmitido) => void = () => {}
    const checkoutPendiente = new Promise<ComprobanteEmitido>((resolve) => {
      resolverCheckout = resolve
    })

    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return checkoutPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(screen.getByLabelText('Código escaneado')).toBeDisabled()
    expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Quitar' })).toBeDisabled()
    expect(screen.getByLabelText('Cliente')).toBeDisabled()
    expect(screen.getByLabelText('Medio de pago')).toBeDisabled()

    await act(async () => {
      resolverCheckout(comprobanteEmitidoFixture())
      await Promise.resolve()
    })
  })

  it('un checkout rechazado muestra el mensaje del servidor y no resetea el carrito ni el panel de pagos', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(
          new ErrorApi(400, 'tolerancia_de_pago_superada', 'El pago ingresado no cubre el total, ni siquiera con la tolerancia.'),
        )
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByText('El pago ingresado no cubre el total, ni siquiera con la tolerancia.')).toBeInTheDocument()
    expect(screen.getByText('Coca Cola 1L')).toBeInTheDocument()
    expect(screen.queryByText(/^Venta /)).not.toBeInTheDocument()
  })
})

describe('Pos — borrador del ticket sobrevive a navegar afuera y volver (stage-pos-adjustments)', () => {
  /** Mismo criterio que `arbolDePos` pero con `ProveedorDeBorradoresDeTicket` envolviendo TODO el
   * router (como en `Layout.tsx`/`ShellPos.tsx`) — una navegación real a otra ruta y de vuelta,
   * nunca solo un desmontaje/remontaje de `Pos` sin salir del árbol del `Provider`. */
  function arbolDePosConBorrador(ruta = '/pos') {
    return (
      <MemoryRouter initialEntries={[ruta]}>
        <ProveedorDeBorradoresDeTicket>
          <nav>
            <Link to="/pos">Vender</Link>
            <Link to="/otra-pantalla">Otra pantalla</Link>
          </nav>
          <Routes>
            <Route path="/pos" element={<Pos />} />
            <Route path="/otra-pantalla" element={<div>Acá no hay nada de Pos</div>} />
          </Routes>
        </ProveedorDeBorradoresDeTicket>
      </MemoryRouter>
    )
  }

  it('una línea agregada al carrito sigue ahí después de navegar a otra pantalla y volver', async () => {
    render(arbolDePosConBorrador())
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    await userEvent.click(screen.getByRole('link', { name: 'Otra pantalla' }))
    await screen.findByText('Acá no hay nada de Pos')

    await userEvent.click(screen.getByRole('link', { name: 'Vender' }))

    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
  })

  it('el ajuste manual de una línea sigue ahí, con su monto y en el total, después de navegar a otra pantalla y volver', async () => {
    render(arbolDePosConBorrador())
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await aplicarAjusteManual('15')
    await waitFor(() => expect(screen.getByText('$ 115,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.click(screen.getByRole('link', { name: 'Otra pantalla' }))
    await screen.findByText('Acá no hay nada de Pos')
    await userEvent.click(screen.getByRole('link', { name: 'Vender' }))

    expect(await screen.findByText('Recargo 15% +$ 15,00')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('$ 115,00', { selector: 'strong' })).toBeInTheDocument())
  })

  it('después de un cobro exitoso, navegar afuera y volver no resucita el carrito ya vendido', async () => {
    render(arbolDePosConBorrador())
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })
    await userEvent.click(screen.getByRole('button', { name: 'Aceptar' }))

    await userEvent.click(screen.getByRole('link', { name: 'Otra pantalla' }))
    await screen.findByText('Acá no hay nada de Pos')
    await userEvent.click(screen.getByRole('link', { name: 'Vender' }))
    await esperarAlConsumidorFinal()

    expect(screen.queryByText('Coca Cola 1L')).not.toBeInTheDocument()
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
  })

  it('JD-2: un cliente restaurado del borrador se refetchea — el chequeo local de crédito usa el saldo del servidor, no el cacheado en el borrador', async () => {
    const clienteEnBorrador = { ...otroCliente, limiteCredito: 400, creditoIlimitado: false, saldo: 100 }
    const clienteActualizado = { ...clienteEnBorrador, saldo: 500 }
    let llamadasClienteId = 0
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/clientes?busqueda=')) {
        const pagina: PaginaDe<ClienteListado> = { items: [clienteEnBorrador], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta === '/clientes/2') {
        llamadasClienteId += 1
        // La primera consulta es la de elegir al cliente (el servidor aún lo tiene como en el borrador).
        return Promise.resolve<ClienteListado>(llamadasClienteId === 1 ? clienteEnBorrador : clienteActualizado)
      }
      return undefined
    })

    render(arbolDePosConBorrador())
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)

    await userEvent.click(screen.getByRole('link', { name: 'Otra pantalla' }))
    await screen.findByText('Acá no hay nada de Pos')
    await userEvent.click(screen.getByRole('link', { name: 'Vender' }))

    await waitFor(() => expect(llamadasClienteId).toBe(2))
    expect(await screen.findByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioCuentaCorriente.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioCuentaCorriente.nombre} (fila 1)`)
    await userEvent.type(importe, '100')

    // Con el saldo cacheado (100) el pago de $100 quedaría dentro del límite de $400 — solo el
    // saldo refrescado del servidor (500) hace que esta fila supere el límite.
    expect(await screen.findByText('El pago supera el límite de crédito del cliente.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })
})

describe('Pos — el borrador sobrevive a un restart entero (stage-pos-borrador-persistente)', () => {
  const usuarioDeSesion: UsuarioAutenticado = {
    id: 10,
    usuario: 'cajera1',
    mail: 'cajera1@ways.test',
    rolId: 3,
    rol: 'Vendedor',
    ultimaConexion: null,
    idTenant: 1,
  }

  /** Mismo anidado que `ShellPos`/`Layout` en producción: `AuthContext` YA resuelto por encima
   * de `ProveedorDeBorradoresDeTicket` (ver su doc-comment) — acá `ProveedorDeBorradoresDeTicket`
   * usa su almacén REAL por defecto (`crearAlmacenIndexedDb`), nunca inyectado, así que lee de la
   * MISMA base fake que `prepararAlmacenOffline`/`borrarAlmacenOffline` — la única forma de
   * simular "la app se cerró y volvió a abrir" es un `Provider` nuevo (montaje fresco) leyendo lo
   * que un montaje anterior (o, acá, el propio test) ya dejó escrito ahí. */
  function arbolDePosConAuthYBorrador(ruta = '/pos') {
    return (
      <MemoryRouter initialEntries={[ruta]}>
        <AuthContext.Provider
          value={{
            usuario: usuarioDeSesion,
            cargando: false,
            iniciarSesion: () => Promise.reject(new Error('no usado en este test')),
            cerrarSesion: () => Promise.resolve(),
          }}
        >
          <ProveedorDeBorradoresDeTicket>
            <Routes>
              <Route path="/pos" element={<Pos />} />
            </Routes>
          </ProveedorDeBorradoresDeTicket>
        </AuthContext.Provider>
      </MemoryRouter>
    )
  }

  async function persistirBorrador(borrador: {
    lineas: unknown[]
    cantidadesEnEdicion: Record<number, string>
    filasPago: unknown[]
    proximoIdFilaPago: number
    clienteSeleccionado: ClienteListado | null
  }) {
    const almacen = crearAlmacenIndexedDb()
    await almacen.escribir(claveIndexedDbDeBorrador(usuarioDeSesion, 'libre:7'), {
      version: 1,
      borrador,
    })
  }

  it('restaura las líneas de un borrador persistido y la pantalla vuelve a pedir el precio al servidor contra esas líneas', async () => {
    // El chequeo mutation-proof de que el `Provider` DESCARTA cualquier `precios` persistido (en
    // vez de heredarlo) vive en `BorradorDeTicketContext.test.tsx` — acá el efecto de resolución
    // de `Pos.tsx` (`useEffect` de precios, no depende de `precios` en sus deps) volvería a pedir
    // el precio igual aunque el discard no existiera, así que esto no puede matar esa mutación por
    // sí solo; corrobora la integración real: el carrito restaurado dispara la MISMA resolución
    // que un carrito armado a mano, y el precio que termina en pantalla es el de la respuesta del
    // servidor (mock de `/ofertas/resolver`, $ 100), no uno "heredado" del borrador.
    await persistirBorrador({
      lineas: [{ idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', codigoBarra: '7790001234567', cantidad: 1 }],
      cantidadesEnEdicion: {},
      filasPago: [{ id: 1, idMedioPago: '', importe: null, referencia: '', vueltoManual: null }],
      proximoIdFilaPago: 2,
      clienteSeleccionado: consumidorFinal,
    })

    render(arbolDePosConAuthYBorrador())

    // La línea restaurada aparece SIN que el cajero vuelva a escanear nada.
    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith(RUTA_RESOLVER_DEL_CARRITO, expect.anything()))
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
  })

  it('una línea restaurada de un borrador anterior, sin unidad de venta, conserva el paso de 0.001 y admite fracciones; una con unidad por unidad pide enteros', async () => {
    await persistirBorrador({
      lineas: [
        { idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', codigoBarra: '7790001234567', cantidad: 1.5 },
        { idArticulo: 2, codigoInterno: 'A0002', nombre: 'Fanta 1.5L', codigoBarra: null, cantidad: 2, unidadVenta: 'Unidad' },
      ],
      cantidadesEnEdicion: {},
      filasPago: [{ id: 1, idMedioPago: '', importe: null, referencia: '', vueltoManual: null }],
      proximoIdFilaPago: 2,
      clienteSeleccionado: consumidorFinal,
    })

    render(arbolDePosConAuthYBorrador())

    const sinUnidad = await screen.findByLabelText('Cantidad de Coca Cola 1L')
    expect(sinUnidad).toHaveValue('1,5')
    expect(sinUnidad).toHaveAttribute('inputmode', 'decimal')
    const porUnidad = screen.getByLabelText('Cantidad de Fanta 1.5L')
    expect(porUnidad).toHaveAttribute('inputmode', 'numeric')
  })

  it('una fila de pago restaurada con un medio que ya no existe monta sin romper y el panel queda usable', async () => {
    // El chequeo real de que ESTA fila se resetea a `idMedioPago: ''` (en vez de quedar con el id
    // huérfano 999) vive en `pagos.test.ts` (`filasConMedioInvalidoReseteado`, mutation-proof) —
    // el `<select>` controlado de React ya muestra "" para cualquier `value` sin `<option>` que lo
    // respalde (confound de DOM verificado: el mismo assert de acá abajo pasa igual con el reset
    // BORRADO), así que esto solo corrobora la integración end to end: la pantalla monta, no
    // rompe, y el panel de pagos sigue operable con la fila restaurada.
    await persistirBorrador({
      lineas: [{ idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', codigoBarra: '7790001234567', cantidad: 1 }],
      cantidadesEnEdicion: {},
      // 999: ningún medio con ese id existe en el mock de `/catalogos/medios-pago` — simula un
      // medio dado de baja mientras la app estaba cerrada.
      filasPago: [{ id: 1, idMedioPago: 999, importe: 100, referencia: '', vueltoManual: null }],
      proximoIdFilaPago: 2,
      clienteSeleccionado: consumidorFinal,
    })

    render(arbolDePosConAuthYBorrador())

    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
    const selectorDeMedio = await screen.findByLabelText('Medio de pago')
    await waitFor(() => expect(selectorDeMedio).toBeEnabled())
    expect(selectorDeMedio).toHaveValue('')
  })
})

describe('Pos — modal de cuenta corriente (stage-pos-adjustments)', () => {
  /** Deja `otroCliente` (no Consumidor Final) elegido en la venta y abre el modal de cuenta
   * corriente — mismo camino de búsqueda que "Pos — selector de cliente". */
  async function abrirModalCuentaCorriente() {
    renderPos()
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)

    await userEvent.click(screen.getByRole('button', { name: 'Ver detalle' }))
    await screen.findByRole('heading', { name: 'Cuenta corriente' })
  }

  it('al abrir con un cliente ya elegido (no Consumidor Final), muestra su saldo sin pedir que se busque de nuevo', async () => {
    mockearApiGet((ruta) => {
      if (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes') return Promise.resolve([])
      if (ruta.startsWith('/clientes/2/cuenta-corriente')) {
        return Promise.resolve<EstadoDeCuenta>(estadoDeCuentaFixture())
      }
      return undefined
    })

    await abrirModalCuentaCorriente()

    const modal = within(screen.getAllByRole('dialog').at(-1)!)
    expect(modal.getByText('#2 — Juan Pérez')).toBeInTheDocument()
    expect(await modal.findByText('$ 500,00', { selector: '.fs-5' })).toBeInTheDocument()
    expect(modal.getByText('$ 4.500,00')).toBeInTheDocument()
    expect(modal.queryByLabelText('Buscar cliente de cuenta corriente')).not.toBeInTheDocument()
  })

  it('registra un pago con dos medios y refresca el saldo mostrado con la respuesta más reciente', async () => {
    let llamadasEstado = 0
    mockearApiGet((ruta) => {
      if (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes') return Promise.resolve([])
      if (ruta.startsWith('/clientes/2/cuenta-corriente')) {
        llamadasEstado += 1
        // Primera carga: saldo 500. Después del pago, el refetch trae el saldo ya actualizado —
        // nunca un recálculo local del importe aplicado.
        return Promise.resolve<EstadoDeCuenta>(estadoDeCuentaFixture(llamadasEstado === 1 ? {} : { header: { saldo: 0, limiteCredito: 5000, creditoIlimitado: false, disponibilidad: 5000 } }))
      }
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes/2/cuenta-corriente/pagos') {
        return Promise.resolve<ComprobanteEmitido>(comprobanteEmitidoFixture({ id: 900, numeroVisible: '0007-00000900', idCliente: 2 }))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await abrirModalCuentaCorriente()
    await screen.findByText('$ 500,00', { selector: '.fs-5' })

    await userEvent.click(screen.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Ingresar pago a cuenta' })
    const modalDePago = within(screen.getAllByRole('dialog').at(-1)!)

    await userEvent.selectOptions(modalDePago.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(modalDePago.getByLabelText('Importe'), '300')

    await userEvent.click(modalDePago.getByRole('button', { name: '+ Agregar otro medio' }))
    const selectsDeMedio = modalDePago.getAllByLabelText('Medio de pago')
    const camposDeImporte = modalDePago.getAllByLabelText('Importe')
    const camposDeReferencia = modalDePago.getAllByLabelText(/Referencia/)
    await userEvent.selectOptions(selectsDeMedio[1], medioTarjeta.nombre)
    await userEvent.type(camposDeImporte[1], '200')
    await userEvent.type(camposDeReferencia[1], 'AUT999')

    await waitFor(() => expect(modalDePago.getByRole('button', { name: 'Registrar pago' })).toBeEnabled())
    await userEvent.click(modalDePago.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => {
      const llamada = apiPostMock.mock.calls.find((c) => c[0] === '/clientes/2/cuenta-corriente/pagos')
      expect(llamada?.[1]).toEqual({
        idPuntoVenta: 7,
        pagos: [
          { idMedioPago: medioEfectivo.id, importe: 300, referencia: null, vuelto: 0 },
          { idMedioPago: medioTarjeta.id, importe: 200, referencia: 'AUT999', vuelto: 0 },
        ],
        observaciones: null,
      })
    })

    // Vuelve al panel de saldo (el modal de pago se cierra solo) con el saldo ya refrescado.
    await screen.findByRole('heading', { name: 'Cuenta corriente' })
    expect(await screen.findByText('$ 0,00', { selector: '.fs-5' })).toBeInTheDocument()
  })

  it('JD-1: pagar la cuenta corriente del cliente de la venta desde el modal refresca `clienteSeleccionado` — el chequeo local de crédito del ticket usa el saldo nuevo', async () => {
    const clienteAlLimite = { ...otroCliente, limiteCredito: 400, creditoIlimitado: false, saldo: 400 }
    let clienteRefrescado: ClienteListado | null = null
    let pagoRegistrado = false
    let llamadasEstado = 0
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/clientes?busqueda=')) {
        const pagina: PaginaDe<ClienteListado> = { items: [clienteAlLimite], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      if (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes') return Promise.resolve([])
      if (ruta.startsWith('/clientes/2/cuenta-corriente')) {
        llamadasEstado += 1
        return Promise.resolve<EstadoDeCuenta>(
          estadoDeCuentaFixture(
            llamadasEstado === 1
              ? { header: { saldo: 400, limiteCredito: 400, creditoIlimitado: false, disponibilidad: 0 } }
              : { header: { saldo: 200, limiteCredito: 400, creditoIlimitado: false, disponibilidad: 200 } },
          ),
        )
      }
      if (ruta === '/clientes/2') {
        // Antes del pago el servidor lo tiene al límite; después, con el saldo nuevo.
        clienteRefrescado = pagoRegistrado ? { ...clienteAlLimite, saldo: 200 } : clienteAlLimite
        return Promise.resolve<ClienteListado>(clienteRefrescado)
      }
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/clientes/2/cuenta-corriente/pagos') {
        pagoRegistrado = true
        return Promise.resolve<ComprobanteEmitido>(comprobanteEmitidoFixture({ id: 901, numeroVisible: '0007-00000901', idCliente: 2 }))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()

    await buscarYElegirCliente('perez', /Juan Pérez/)

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioCuentaCorriente.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioCuentaCorriente.nombre} (fila 1)`)
    await userEvent.type(importe, '100')

    // Con el saldo al límite (400/400), esta fila de cuenta corriente queda rechazada.
    expect(await screen.findByText('El pago supera el límite de crédito del cliente.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Ver detalle' }))
    await screen.findByRole('heading', { name: 'Cuenta corriente' })

    await userEvent.click(screen.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Ingresar pago a cuenta' })
    const modalDePago = within(screen.getAllByRole('dialog').at(-1)!)
    await userEvent.selectOptions(modalDePago.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(modalDePago.getByLabelText('Importe'), '200')
    await waitFor(() => expect(modalDePago.getByRole('button', { name: 'Registrar pago' })).toBeEnabled())
    await userEvent.click(modalDePago.getByRole('button', { name: 'Registrar pago' }))

    await screen.findByRole('heading', { name: 'Cuenta corriente' })
    await waitFor(() => expect(clienteRefrescado?.saldo).toBe(200))

    const dialogoCc = screen.getAllByRole('dialog').at(-1)!
    await userEvent.click(within(dialogoCc).getAllByRole('button', { name: 'Cerrar' })[0])

    // El nuevo saldo (200) deja lugar bajo el límite (400) para la fila de $100 ya cargada.
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    expect(screen.queryByText('El pago supera el límite de crédito del cliente.')).not.toBeInTheDocument()
  })
})

describe('Pos — saldo confirmado de la venta a un cliente identificado', () => {
  const juan = { ...otroCliente, saldo: 500, limiteCredito: 5000, creditoIlimitado: false }
  const RECHAZO_DE_RED = () => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))

  function mockearJuan(lecturas: (() => Promise<unknown>)[] = [], sinConsumidorFinal = false) {
    let n = 0
    mockearApiGet((ruta) => {
      if (ruta === '/clientes/2') return (lecturas[n++] ?? (() => Promise.resolve(juan)))()
      if (sinConsumidorFinal && ruta === '/clientes') return Promise.resolve<PaginaDe<ClienteListado>>({ items: [], total: 0, pagina: 1, tamanio: 25 })
      if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve<PaginaDe<ClienteListado>>({ items: [juan], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
  }

  const lecturasDeJuan = () => apiGetMock.mock.calls.filter((c) => c[0] === '/clientes/2')
  const dejarCorrerLoPendiente = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

  async function elegirAJuan() {
    await buscarYElegirCliente('perez', /Juan Pérez/)
    await waitFor(() => expect(lecturasDeJuan()).toHaveLength(1))
    await dejarCorrerLoPendiente()
  }

  async function armarLaVenta() {
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  }

  const cobrar = () => userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
  const saldoDeLaVenta = (alEmitir: ReturnType<typeof vi.fn>, n = 0) => ({
    saldoEnPantalla: (alEmitir.mock.calls[n][1] as ClienteListado).saldo,
    ...alEmitir.mock.calls[n][3],
  })

  it('un cliente leído del servidor, con la cola vacía, se informa confirmado', async () => {
    mockearJuan()
    const alEmitir = vi.fn()
    renderPos('/pos', { alEmitir })
    await esperarAlConsumidorFinal()
    await elegirAJuan()
    await armarLaVenta()

    await cobrar()

    await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1))
    expect(saldoDeLaVenta(alEmitir)).toEqual({ saldoEnPantalla: 500, consumoPendiente: 0, saldoConfirmado: true })
  })

  it('retomar una venta en espera invalida una lectura del cliente anterior en vuelo: al llegar tarde no toca al cliente de la venta retomada', async () => {
    let liberarLectura!: (c: ClienteListado) => void
    mockearJuan([() => new Promise<ClienteListado>((resolver) => (liberarLectura = resolver))])
    renderPos('/pos')
    await esperarAlConsumidorFinal()
    const agregarCoca = async () => {
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
    }
    await agregarCoca()
    await userEvent.click(screen.getByRole('button', { name: 'Poner en espera' }))
    await elegirAJuan()
    await agregarCoca()

    await userEvent.click(within(screen.getByRole('group', { name: 'Ventas en espera' })).getByRole('button', { name: /^Retomar venta en espera de Consumidor Final/ }))
    await act(async () => liberarLectura({ ...juan, saldo: 777 }))
    await dejarCorrerLoPendiente()

    expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal))
  })

  describe('el drenado de la cola entre la lectura y el cobro', () => {
    async function conUnaVentaDeJuanEnLaCola(lecturasPosteriores: (() => Promise<unknown>)[]) {
      mockearJuan([() => Promise.resolve(juan), ...lecturasPosteriores])
      await guardarLocal(crearAlmacenIndexedDb(), instantaneaFixture())
      await agregarAOutbox(crearAlmacenIndexedDb(), {
        idLocal: 'pendiente-de-juan',
        numeroPreasignado: 400,
        idPuntoVenta: 7,
        creadoEn: '2026-09-20T09:00:00.000Z',
        solicitud: { idPuntoVenta: 7, idCliente: 2, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
        consumoCuentaCorriente: 100,
      })
      let liberarEnvio!: (c: ComprobanteEmitido) => void
      const envio = new Promise<ComprobanteEmitido>((resolver) => (liberarEnvio = resolver))
      const postBase = apiPostMock.getMockImplementation()!
      let enviadas = 0
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => (ruta === '/ventas' && enviadas++ === 0 ? envio : postBase(ruta, cuerpo)))
      const alEmitir = vi.fn()
      renderPos('/pos', { alEmitir })
      await esperarAlConsumidorFinal()
      await elegirAJuan()
      await armarLaVenta()
      liberarEnvio(comprobanteEmitidoFixture())
      await waitFor(async () => expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([]))
      await dejarCorrerLoPendiente()
      return alEmitir
    }

    it('con señal vuelve a leer al cliente: el saldo del servidor ya incluye la venta enviada (600) y se informa confirmado', async () => {
      const alEmitir = await conUnaVentaDeJuanEnLaCola([() => Promise.resolve({ ...juan, saldo: 600 })])
      await waitFor(() => expect(lecturasDeJuan()).toHaveLength(2))
      await dejarCorrerLoPendiente()
      await cobrar()

      await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1))
      expect(saldoDeLaVenta(alEmitir)).toEqual({ saldoEnPantalla: 600, consumoPendiente: 0, saldoConfirmado: true })
    })

    it('si esa lectura nueva falla, el saldo de pantalla (500) ya no es dato: se informa no confirmado', async () => {
      const alEmitir = await conUnaVentaDeJuanEnLaCola([RECHAZO_DE_RED])
      await waitFor(() => expect(lecturasDeJuan()).toHaveLength(2))
      await dejarCorrerLoPendiente()
      await cobrar()

      await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1))
      expect(saldoDeLaVenta(alEmitir)).toEqual({ saldoEnPantalla: 500, consumoPendiente: 0, saldoConfirmado: false })
    })
  })

  it('un cobro de resultado incierto (la venta pudo registrarse) quita la confirmación: la venta que sí sale después va no confirmada', async () => {
    mockearJuan()
    const postBase = apiPostMock.getMockImplementation()!
    let ventas = 0
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => (ruta === '/ventas' && ventas++ === 0 ? RECHAZO_DE_RED() : postBase(ruta, cuerpo)))
    const alEmitir = vi.fn()
    renderPos('/pos', { alEmitir })
    await esperarAlConsumidorFinal()
    await elegirAJuan()
    await armarLaVenta()

    await cobrar()
    expect(await screen.findByText(TEXTO_DE_COBRO_INCIERTO)).toBeInTheDocument()
    expect(alEmitir).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await cobrar()

    await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1))
    expect(saldoDeLaVenta(alEmitir)).toMatchObject({ saldoConfirmado: false })
  })

  it('tras registrar un pago, si la lectura posterior falla, la venta siguiente va no confirmada', async () => {
    const comprobante = comprobanteEmitidoFixture({
      id: 900,
      numeroVisible: '0007-00000900',
      idCliente: 2,
      items: [],
      subtotal: 0,
      total: 0,
      pagos: [{ idMedioPago: medioEfectivo.id, importe: 300, referencia: null, vuelto: 0 }],
    })
    let lecturas = 0
    mockearApiGet((ruta) => {
      if (ruta === '/clientes/2') return lecturas++ === 0 ? Promise.resolve(juan) : RECHAZO_DE_RED()
      if (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes') return Promise.resolve([])
      if (ruta.startsWith('/clientes/2/cuenta-corriente')) return Promise.resolve<EstadoDeCuenta>(estadoDeCuentaFixture())
      if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve<PaginaDe<ClienteListado>>({ items: [juan], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
    const postBase = apiPostMock.getMockImplementation()!
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) =>
      ruta === '/clientes/2/cuenta-corriente/pagos' ? Promise.resolve(comprobante) : postBase(ruta, cuerpo),
    )
    const alEmitir = vi.fn()
    renderPos('/pos', { alEmitir })
    await esperarAlConsumidorFinal()
    await elegirAJuan()
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalle' }))
    await screen.findByText('$ 500,00', { selector: '.fs-5' })
    await userEvent.click(screen.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Ingresar pago a cuenta' })
    const modalDePago = within(screen.getAllByRole('dialog').at(-1)!)
    await userEvent.selectOptions(modalDePago.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(modalDePago.getByLabelText('Importe'), '300')
    await userEvent.click(modalDePago.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Cuenta corriente' })
    await waitFor(() => expect(lecturasDeJuan()).toHaveLength(2))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Cuenta corriente' })).not.toBeInTheDocument())
    await armarLaVenta()

    await cobrar()

    await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1))
    expect(saldoDeLaVenta(alEmitir)).toMatchObject({ saldoEnPantalla: 500, saldoConfirmado: false })
  })

  it('si el cliente sigue elegido después de una venta (sin Consumidor Final), la segunda va no confirmada', async () => {
    mockearJuan([], true)
    const alEmitir = vi.fn()
    renderPos('/pos', { alEmitir })
    await waitFor(() => expect(screen.getByLabelText('Cliente')).toBeEnabled())
    await elegirAJuan()
    await armarLaVenta()
    await cobrar()
    await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1))
    expect(saldoDeLaVenta(alEmitir)).toMatchObject({ saldoConfirmado: true })
    await userEvent.click(await screen.findByRole('button', { name: /Aceptar/ }))

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(/Importe de Efectivo/), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await cobrar()

    await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(2))
    expect(saldoDeLaVenta(alEmitir, 1)).toMatchObject({ saldoConfirmado: false })
    expect(lecturasDeJuan()).toHaveLength(1)
  })

  it('si la lectura de la cola no responde, la venta se completa y el ticket recibe la cola como desconocida al vencer el tope', async () => {
    mockearJuan()
    const alEmitir = vi.fn()
    renderPos('/pos', { alEmitir })
    await esperarAlConsumidorFinal()
    await elegirAJuan()
    await armarLaVenta()
    controlDeOutbox.colgarLectura = true

    await cobrar()

    expect(await screen.findByRole('dialog', { name: 'Venta finalizada' })).toBeInTheDocument()
    expect(alEmitir).not.toHaveBeenCalled()
    await waitFor(() => expect(alEmitir).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(saldoDeLaVenta(alEmitir)).toEqual({ saldoEnPantalla: 500, consumoPendiente: null, saldoConfirmado: true })
  }, 15_000)
})

describe('Pos — recibo del pago a cuenta en el escritorio', () => {
  const CONTEXTO = { empresa: 'Almacén Demo', puntoVenta: 'PV 7 — Local Centro', cajero: 'jperez' }
  const MEDIOS_DEL_POS = [medioEfectivo, medioTarjeta, medioCuentaCorriente]

  /** Cliente de la venta con saldo 500; el servidor informa `saldoTrasElPago` en la segunda consulta
   * (o rechaza esa consulta si es `null`). */
  function prepararPago(saldoTrasElPago: number | null | Promise<number>, comprobante: ComprobanteEmitido) {
    let llamadasEstado = 0
    mockearApiGet((ruta) => {
      if (ruta === '/clientes/2') return Promise.resolve({ ...otroCliente, saldo: 500 })
      if (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes') return Promise.resolve([])
      if (ruta.startsWith('/clientes/2/cuenta-corriente')) {
        llamadasEstado += 1
        if (llamadasEstado === 1) return Promise.resolve<EstadoDeCuenta>(estadoDeCuentaFixture())
        if (saldoTrasElPago === null) return Promise.reject(new Error('sin red'))
        const aEstado = (saldo: number) =>
          estadoDeCuentaFixture({ header: { saldo, limiteCredito: 5000, creditoIlimitado: false, disponibilidad: 5000 - saldo } })
        return saldoTrasElPago instanceof Promise ? saldoTrasElPago.then(aEstado) : Promise.resolve<EstadoDeCuenta>(aEstado(saldoTrasElPago))
      }
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes/2/cuenta-corriente/pagos') return Promise.resolve<ComprobanteEmitido>(comprobante)
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  }

  async function pagar(props: ComponentProps<typeof Pos> = {}) {
    renderPos('/pos', props)
    await esperarAlConsumidorFinal()
    await buscarYElegirCliente('perez', /Juan Pérez/)
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalle' }))
    await screen.findByRole('heading', { name: 'Cuenta corriente' })
    await screen.findByText('$ 500,00', { selector: '.fs-5' })
    await userEvent.click(screen.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Ingresar pago a cuenta' })
    const modalDePago = within(screen.getAllByRole('dialog').at(-1)!)
    await userEvent.selectOptions(modalDePago.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(modalDePago.getByLabelText('Importe'), '300')
    await waitFor(() => expect(modalDePago.getByRole('button', { name: 'Registrar pago' })).toBeEnabled())
    await userEvent.click(modalDePago.getByRole('button', { name: 'Registrar pago' }))
    await screen.findByRole('heading', { name: 'Cuenta corriente' })
  }

  const comprobanteDePago = comprobanteEmitidoFixture({
    id: 900,
    numeroVisible: '0007-00000900',
    idCliente: 2,
    items: [],
    subtotal: 0,
    total: 0,
    pagos: [{ idMedioPago: medioEfectivo.id, importe: 300, referencia: null, vuelto: 0 }],
  })
  const clienteDelRecibo = { numero: 2, nombre: 'Juan Pérez' }

  it('encola un único recibo con el saldo posterior que informó el servidor y el anterior reconstruido, con el pulso del cajón', async () => {
    prepararPago(150, comprobanteDePago)
    const caja: CajaDeEscritorio = { contexto: CONTEXTO, encolarImpresion: vi.fn() }

    await pagar({ cajaDeEscritorio: caja })

    await waitFor(() => expect(caja.encolarImpresion).toHaveBeenCalledTimes(1))
    const [descripcion, bytes] = vi.mocked(caja.encolarImpresion).mock.calls[0]
    expect(descripcion).toBe('el recibo del pago a cuenta')
    expect(bytes).toEqual(
      ticketDePagoACuenta({ comprobante: comprobanteDePago, cliente: clienteDelRecibo, saldoAnterior: 450, saldoNuevo: 150 }, CONTEXTO, MEDIOS_DEL_POS),
    )
    expect(Array.from(bytes.slice(-11, -6))).toEqual([0x1b, 0x70, 0x00, 25, 250])
  })

  it('si la consulta posterior falla, imprime con el saldo de la pantalla como anterior y le resta lo aplicado', async () => {
    prepararPago(null, comprobanteDePago)
    const caja: CajaDeEscritorio = { contexto: CONTEXTO, encolarImpresion: vi.fn() }

    await pagar({ cajaDeEscritorio: caja })

    await waitFor(() => expect(caja.encolarImpresion).toHaveBeenCalledTimes(1))
    expect(vi.mocked(caja.encolarImpresion).mock.calls[0][1]).toEqual(
      ticketDePagoACuenta({ comprobante: comprobanteDePago, cliente: clienteDelRecibo, saldoAnterior: 500, saldoNuevo: 200, estimado: true }, CONTEXTO, MEDIOS_DEL_POS),
    )
  })

  it('con una venta del cliente (100) todavía en la cola, el recibo desplaza ambos saldos y los marca estimados: nuevo 250 = 150 + 100, anterior 550', async () => {
    prepararPago(150, comprobanteDePago)
    // El envío de la venta en cola queda colgado: sigue en el outbox mientras se imprime el recibo.
    const postBase = apiPostMock.getMockImplementation()!
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => (ruta === '/ventas' ? new Promise(() => {}) : postBase(ruta, cuerpo)))
    await agregarAOutbox(crearAlmacenIndexedDb(), {
      idLocal: 'pendiente-del-cliente',
      numeroPreasignado: 400,
      idPuntoVenta: 7,
      creadoEn: '2026-09-20T09:00:00.000Z',
      solicitud: { idPuntoVenta: 7, idCliente: 2, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
      consumoCuentaCorriente: 100,
    })
    const caja: CajaDeEscritorio = { contexto: CONTEXTO, encolarImpresion: vi.fn() }

    await pagar({ cajaDeEscritorio: caja })

    await waitFor(() => expect(caja.encolarImpresion).toHaveBeenCalledTimes(1))
    expect(vi.mocked(caja.encolarImpresion).mock.calls[0][1]).toEqual(
      ticketDePagoACuenta(
        { comprobante: comprobanteDePago, cliente: clienteDelRecibo, saldoAnterior: 550, saldoNuevo: 250, estimado: true },
        CONTEXTO,
        MEDIOS_DEL_POS,
      ),
    )
  })

  it('si el drenado saca una venta de la cola entre el pago y la lectura del saldo posterior, el recibo sale estimado: posterior 150, anterior 450', async () => {
    let leerSaldoPosterior!: (saldo: number) => void
    prepararPago(new Promise<number>((resolver) => (leerSaldoPosterior = resolver)), comprobanteDePago)
    let liberarEnvio!: (c: ComprobanteEmitido) => void
    const envio = new Promise<ComprobanteEmitido>((resolver) => (liberarEnvio = resolver))
    const postBase = apiPostMock.getMockImplementation()!
    let ventasEnviadas = 0
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => (ruta === '/ventas' && ventasEnviadas++ === 0 ? envio : postBase(ruta, cuerpo)))
    await guardarLocal(crearAlmacenIndexedDb(), instantaneaFixture())
    await agregarAOutbox(crearAlmacenIndexedDb(), {
      idLocal: 'pendiente-del-cliente',
      numeroPreasignado: 400,
      idPuntoVenta: 7,
      creadoEn: '2026-09-20T09:00:00.000Z',
      solicitud: { idPuntoVenta: 7, idCliente: 2, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
      consumoCuentaCorriente: 100,
    })
    const caja: CajaDeEscritorio = { contexto: CONTEXTO, encolarImpresion: vi.fn() }

    await pagar({ cajaDeEscritorio: caja })
    liberarEnvio(comprobanteEmitidoFixture())
    await waitFor(async () => expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([]))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    leerSaldoPosterior(150)

    await waitFor(() => expect(caja.encolarImpresion).toHaveBeenCalledTimes(1))
    expect(vi.mocked(caja.encolarImpresion).mock.calls[0][1]).toEqual(
      ticketDePagoACuenta({ comprobante: comprobanteDePago, cliente: clienteDelRecibo, saldoAnterior: 450, saldoNuevo: 150, estimado: true }, CONTEXTO, MEDIOS_DEL_POS),
    )
  })

  it('si la lectura de la cola no responde, el recibo sale al vencer el tope con la cola como desconocida: 450 → 150, estimado', async () => {
    prepararPago(150, comprobanteDePago)
    controlDeOutbox.colgarLectura = true
    const caja: CajaDeEscritorio = { contexto: CONTEXTO, encolarImpresion: vi.fn() }

    await pagar({ cajaDeEscritorio: caja })

    await waitFor(() => expect(caja.encolarImpresion).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(vi.mocked(caja.encolarImpresion).mock.calls[0][1]).toEqual(
      ticketDePagoACuenta({ comprobante: comprobanteDePago, cliente: clienteDelRecibo, saldoAnterior: 450, saldoNuevo: 150, estimado: true }, CONTEXTO, MEDIOS_DEL_POS),
    )
  }, 15_000)

  it('fuera del escritorio registra el pago sin imprimir nada', async () => {
    prepararPago(200, comprobanteDePago)

    await pagar()

    const aviso = await screen.findByText('Pago registrado: comprobante 0007-00000900.')
    expect(aviso.closest('[role="status"]')).not.toBeNull()
    expect(document.body.querySelector('.alert-success')).toBeNull()
    expect(await screen.findByText('$ 200,00', { selector: '.fs-5' })).toBeInTheDocument()
  })
})

describe('Pos — gate seam de turno de caja (stage-6-turnos-caja, Slice 7)', () => {
  it('un 409 turno_no_abierto reemplaza el panel de cobro por la oferta de abrir turno, y tras abrirlo la venta NO se reintenta sola', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByText('No hay un turno abierto')).toBeInTheDocument()
    expect(screen.queryByText('No hay un turno abierto en este punto de venta.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Cobrar/ })).not.toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1)

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/caja/turnos') {
        return Promise.resolve({
          id: 900,
          idPuntoVenta: 7,
          idEmpleadoApertura: 3,
          idEmpleadoCierre: null,
          fechaApertura: '2026-08-04T12:00:00Z',
          fechaCierre: null,
          fondoInicial: 500,
          estado: 'Abierto',
          observaciones: null,
        })
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.type(screen.getByLabelText('Fondo inicial'), '500')
    await userEvent.click(screen.getByRole('button', { name: 'Abrir turno' }))

    // El carrito y el panel de pagos quedan tal cual: el cajero vuelve a apretar "Cobrar" a
    // mano, ningún checkout NUEVO se dispara automáticamente al volver (sigue habiendo un único
    // POST /ventas acumulado, el del intento original que rebotó con el 409).
    await screen.findByRole('button', { name: /Cobrar/ })
    expect(screen.getByText('Coca Cola 1L')).toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1)
  })

  it('un fondo inicial negativo en el panel del gate es inalcanzable — CampoImporte descarta el signo "-" sin admiteNegativos', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('No hay un turno abierto')

    await userEvent.type(screen.getByLabelText('Fondo inicial'), '-10')
    expect(screen.getByLabelText('Fondo inicial')).toHaveValue('10')
  })

  it('un fondo inicial vacío en el panel del gate se rechaza localmente, sin disparar el POST de apertura', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('No hay un turno abierto')

    await userEvent.click(screen.getByRole('button', { name: 'Abrir turno' }))

    expect(await screen.findByText('El fondo inicial es obligatorio.')).toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((c) => c[0] === '/caja/turnos')).toHaveLength(0)
  })

  it('un 409 con otro código sigue mostrando el error normal, sin activar el gate', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'stock_insuficiente', 'No hay stock suficiente.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByText('No hay stock suficiente.')).toBeInTheDocument()
    expect(screen.queryByText('No hay un turno abierto')).not.toBeInTheDocument()
  })

  it('un 409 articulo_no_vendible muestra el mensaje del servidor con qué hacer, sin activar el gate de turno', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'articulo_no_vendible', 'El artículo A0001 no está disponible a la venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByText('El artículo A0001 no está disponible a la venta. Sacalo para poder continuar.')).toBeInTheDocument()
    expect(screen.queryByText('No hay un turno abierto')).not.toBeInTheDocument()
  })

  it('el panel del gate se autocura si la apertura rechaza con turno_ya_abierto (otra pestaña/cajero ganó la carrera): el gate se cierra, el carrito queda intacto y "Cobrar" no se reintenta solo', async () => {
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('No hay un turno abierto')
    expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1)

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/caja/turnos') {
        return Promise.reject(new ErrorApi(409, 'turno_ya_abierto', 'Ya hay un turno abierto en este punto de venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.type(screen.getByLabelText('Fondo inicial'), '500')
    await userEvent.click(screen.getByRole('button', { name: 'Abrir turno' }))

    // El gate se cierra igual que en el camino feliz (mismo `onAbierto`): el carrito sigue
    // intacto y NINGÚN checkout nuevo se dispara solo — sigue habiendo un único POST /ventas
    // acumulado, el del intento original que rebotó con el 409.
    await screen.findByRole('button', { name: /Cobrar/ })
    expect(screen.getByText('Coca Cola 1L')).toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1)
  })

  it('el 409 también refresca el badge de caja de la franja/header (deja de mostrar "Caja abierta" y vuelve a mostrarlo tras reabrir)', async () => {
    await armarVentaLista()
    expect(screen.getByText('Caja abierta')).toBeInTheDocument()

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') {
        return Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('No hay un turno abierto')

    // judgment-day JD-E2-1 (CRITICAL): mientras el gate está arriba, la franja/header nunca puede
    // seguir mostrando "Caja abierta" ni un "Cerrar caja" habilitado — contradiría al propio gate
    // ("No hay un turno abierto"). El 409 es la confirmación más autoritativa de que el turno está
    // cerrado, así que acá tiene que verse "Caja cerrada".
    expect(screen.queryByText('Caja abierta')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cerrar caja' })).not.toBeInTheDocument()
    expect(screen.getByText('Caja cerrada')).toBeInTheDocument()

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/caja/turnos') return Promise.resolve(turnoAbiertoFixture({ id: 999 }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await userEvent.type(screen.getByLabelText('Fondo inicial'), '500')
    await userEvent.click(screen.getByRole('button', { name: 'Abrir turno' }))

    await screen.findByRole('button', { name: /Cobrar/ })
    expect(screen.getByText('Caja abierta')).toBeInTheDocument()
  })
})

describe('Pos — estado del turno del punto de venta (stage-pos-turno-y-foco)', () => {
  function mockearTurnoCerrado(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/caja/turnos/abierto')) return Promise.resolve(null)
      return sobrescribir?.(ruta)
    })
  }

  it('turno confirmado abierto: badge "Caja abierta" y acción "Cerrar caja"', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    expect(await screen.findByText('Caja abierta')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeInTheDocument()
    expect(screen.queryByText('Caja cerrada: abrí la caja para vender.')).not.toBeInTheDocument()
  })

  it('"Cerrar caja" navega a /caja/cierre con el idTurno real', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')

    await userEvent.click(await botonCerrarCajaHabilitado())

    // `Pos()` no expone el router acá: se verifica indirectamente por la ausencia de la pantalla
    // de venta y la aparición de la ruta declarada en `arbolDePos` para `/caja/cierre`.
    expect(await screen.findByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).toBeInTheDocument()
  })

  it('turno confirmado cerrado: badge "Caja cerrada", aviso claro y solo la búsqueda de artículos queda operable', async () => {
    mockearTurnoCerrado()
    renderPos()
    await esperarAlConsumidorFinal()

    expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
    expect(screen.getByText('Caja cerrada: abrí la caja para vender.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir caja' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cerrar caja' })).not.toBeInTheDocument()

    // Escaneo/agregar y edición de carrito: deshabilitados.
    expect(screen.getByLabelText('Código escaneado')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Agregar' })).toBeDisabled()
    // Búsqueda de artículos: sigue operable (spec: "solo búsqueda/consulta de precio").
    expect(screen.getByRole('button', { name: 'Buscar artículo' })).toBeEnabled()
    // Cliente: deshabilitado.
    expect(screen.getByLabelText('Cliente')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Ver detalle' })).toBeDisabled()
    // Pagos: deshabilitados.
    expect(screen.getByLabelText('Medio de pago')).toBeDisabled()
    expect(screen.getByRole('button', { name: '+ Agregar medio de pago' })).toBeDisabled()
    // Cobrar: deshabilitado (ya lo estaría por precondiciones, pero el gate lo hace explícito).
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })

  it('con turno cerrado, el buscador de artículos sigue abriendo y mostrando precio, pero "Agregar" queda deshabilitado por fila', async () => {
    const fanta = articuloListadoFixture()
    mockearTurnoCerrado((ruta) => {
      if (ruta.startsWith('/articulos?busqueda=fa')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [fanta], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta)
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ofertas/resolver') {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 9, idListaPrecio: 1, precioOriginal: 250, precioFinal: 200, descuentoUnitario: 50, aplicadas: [] },
        ]
        return Promise.resolve(resultados)
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')

    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))
    const dialogo = within(await screen.findByRole('dialog', { name: 'Buscar artículo' }))
    fireEvent.change(dialogo.getByLabelText('Buscar artículo por nombre'), { target: { value: 'fa' } })
    fireEvent.keyDown(dialogo.getByLabelText('Buscar artículo por nombre'), { key: 'Enter' })

    expect(await dialogo.findByText('$ 200,00')).toBeInTheDocument()
    const botonAgregar = dialogo.getByRole('button', { name: 'Agregar' })
    expect(botonAgregar).toBeDisabled()

    fireEvent.click(botonAgregar)
    // El click en un botón deshabilitado no dispara el handler: el carrito sigue vacío (el modal
    // sigue mostrando "Fanta 1.5L" en su propia tabla de resultados, eso es esperado) y el modal
    // sigue abierto (nunca se cierra como sí pasaría con un "Agregar" real).
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Buscar artículo' })).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: `restaurarFoco={false}` de `ModalDeBusquedaDeArticulos` sobre `Modal`.
   * Con el input de código deshabilitado, el pedido de foco de `cerrarBuscador` queda pendiente;
   * mientras tanto el foco no debe estacionarse en "Buscar artículo", donde el Enter de una pistola
   * reabriría el buscador. Mutation-proof-tests: sin esa prop (`Modal` devolviendo el foco
   * previo), el último `expect` falla con el foco de vuelta en "Buscar artículo".
   */
  it('con caja cerrada, cerrar el buscador no devuelve el foco a "Buscar artículo" (el foco de vuelta es de Pos)', async () => {
    mockearTurnoCerrado()
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')
    const botonBuscar = screen.getByRole('button', { name: 'Buscar artículo' })

    await userEvent.click(botonBuscar)
    await screen.findByRole('dialog', { name: 'Buscar artículo' })
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
    expect(botonBuscar).not.toHaveFocus()
  })

  it('"Abrir caja" (reutiliza PanelGateTurno) abre el turno y habilita todo sin recargar la página, con el input de código enfocado', async () => {
    mockearTurnoCerrado()
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')
    expect(screen.getByLabelText('Código escaneado')).toBeDisabled()

    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/caja/turnos') return Promise.resolve(turnoAbiertoFixture())
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: 'Abrir caja' }))
    await userEvent.type(screen.getByLabelText('Fondo inicial'), '500')
    await userEvent.click(screen.getByRole('button', { name: 'Abrir turno' }))

    await screen.findByText('Caja abierta')
    expect(screen.queryByText('Caja cerrada: abrí la caja para vender.')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toBeEnabled())
    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Agregar' })).toBeEnabled()
    expect(screen.getByLabelText('Cliente')).toBeEnabled()
    expect(screen.getByLabelText('Medio de pago')).toBeEnabled()
  })

  /**
   * Cláusula bajo prueba: el conjunct `bloqueadoPorTurno` del guard del efecto de foco pendiente
   * (`if (escaneando || cobrando || buscadorAbierto || bloqueadoPorTurno) return`). Encontrado
   * reproduciendo en un navegador real (no en este test): la consulta de turno resuelve casi al
   * instante tras el mount, así que sin este conjunct el efecto consumía el pedido de foco inicial
   * (`focoPendienteRef.current = false`) contra un input TODAVÍA deshabilitado (turno recién
   * arrancando su consulta) — un `.focus()` sobre un elemento deshabilitado es un no-op, y como el
   * pedido ya se había marcado consumido, nunca se reintentaba cuando el turno terminaba de
   * resolver. Evidencia de mutación (mutation-proof-tests regla 2): sacando `bloqueadoPorTurno` de
   * esa condición (y de las dependencias del efecto), este test falla — el input queda habilitado
   * pero SIN foco; restaurado, vuelve a verde.
   */
  it('el turno resuelto en vuelo no deja perdido el pedido de foco inicial: el input de código se enfoca apenas se habilita', async () => {
    let resolverTurno: (t: TurnoResumen | null) => void = () => {}
    const turnoPendiente = new Promise<TurnoResumen | null>((resolve) => {
      resolverTurno = resolve
    })
    mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? turnoPendiente : undefined))

    renderPos()
    await esperarAlConsumidorFinal()
    expect(screen.getByLabelText('Código escaneado')).toBeDisabled()
    expect(screen.getByLabelText('Código escaneado')).not.toHaveFocus()

    await act(async () => {
      resolverTurno(turnoAbiertoFixture())
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByLabelText('Código escaneado')).toBeEnabled()
    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
  })

  /**
   * Cláusula bajo prueba: el conjunct `bloqueadoPorTurno` del `disabled` del input de código
   * (spec: "mientras el turno está cerrado, solo búsqueda/consulta de precio"). Evidencia de
   * mutación (mutation-proof-tests regla 2): sacando `bloqueadoPorTurno` de ese `disabled`, este
   * test falla (el input queda habilitado con el turno confirmado cerrado); restaurado, vuelve a
   * verde.
   */
  it('con el turno confirmado cerrado, el input de código queda deshabilitado (nunca solo por escaneando/cobrando)', async () => {
    mockearTurnoCerrado()
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')

    expect(screen.getByLabelText('Código escaneado')).toBeDisabled()
  })

  /**
   * judgment-day ronda 1 — T3 (WARNING). Cláusula bajo prueba: el guard de
   * `document.activeElement` en el efecto de "foco neutral" — solo enfoca el input de código si
   * el foco actual es neutral (`body`/`null`) o ya es el propio input, nunca le saca el foco a un
   * control que el cajero eligió a propósito mientras el turno todavía cargaba. Evidencia de
   * mutación (mutation-proof-tests regla 2): sacando ese guard (dejando el efecto enfocar
   * incondicionalmente cuando se desbloquea), este test falla — el foco se mueve al input de
   * código en vez de quedarse en "Buscar artículo"; restaurado, vuelve a verde.
   */
  it('si el cajero ya enfocó otro control (ej. "Buscar artículo") mientras el turno cargaba, el desbloqueo NO le saca el foco', async () => {
    let resolverTurno: (t: TurnoResumen | null) => void = () => {}
    const turnoPendiente = new Promise<TurnoResumen | null>((resolve) => {
      resolverTurno = resolve
    })
    mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? turnoPendiente : undefined))

    renderPos()
    await esperarAlConsumidorFinal()
    const botonBuscar = screen.getByRole('button', { name: 'Buscar artículo' })
    botonBuscar.focus()
    expect(botonBuscar).toHaveFocus()

    await act(async () => {
      resolverTurno(turnoAbiertoFixture())
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByLabelText('Código escaneado')).toBeEnabled()
    expect(botonBuscar).toHaveFocus()
    expect(screen.getByLabelText('Código escaneado')).not.toHaveFocus()
  })

  it('una respuesta desactualizada de /caja/turnos/abierto no pisa una más reciente (generación, react-async-state regla 2)', async () => {
    let resolverPrimera: (t: TurnoResumen | null) => void = () => {}
    const primeraPendiente = new Promise<TurnoResumen | null>((resolve) => {
      resolverPrimera = resolve
    })
    let cantidadDeConsultas = 0
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/caja/turnos/abierto')) {
        cantidadDeConsultas += 1
        if (cantidadDeConsultas === 1) return primeraPendiente
        return Promise.resolve(turnoAbiertoFixture({ id: 777 }))
      }
      return undefined
    })

    const { rerender } = renderPos()
    await esperarAlConsumidorFinal()
    await waitFor(() => expect(cantidadDeConsultas).toBe(1))

    // Un `recargar()` de punto de venta produce un objeto NUEVO con el mismo id — el efecto de
    // turno vuelve a correr (su dependencia es la referencia del punto de venta, no solo el id)
    // sin que `Pos()` remonte la pantalla (la key sigue siendo la misma, id 7).
    estadoDePuntoVenta.puntoVenta = puntoVentaFixture()
    rerender(arbolDePos())
    await waitFor(() => expect(cantidadDeConsultas).toBe(2))
    await screen.findByText('Caja abierta')

    await act(async () => {
      resolverPrimera(null)
      await Promise.resolve()
      await Promise.resolve()
    })

    // La respuesta vieja ("turno cerrado") no debe pisar el turno ya confirmado por la corrida
    // más reciente.
    expect(screen.getByText('Caja abierta')).toBeInTheDocument()
    expect(screen.queryByText('Caja cerrada: abrí la caja para vender.')).not.toBeInTheDocument()
  })

  describe('judgment-day ronda 1 — T1 (CRITICAL): "Reintentar" cuando falla la consulta del turno', () => {
    it('un error al consultar el turno muestra "Reintentar" junto al aviso (nunca deja la venta bloqueada sin salida)', async () => {
      mockearApiGet((ruta) =>
        ruta.startsWith('/caja/turnos/abierto') ? Promise.reject(new Error('network error')) : undefined,
      )
      renderPos()
      await esperarAlConsumidorFinal()

      expect(await screen.findByText('No se pudo consultar el turno abierto de este punto de venta.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
      // Sin esto, ni "Abrir caja" ni "Cerrar caja" existen y `bloqueadoPorTurno` queda en `true`
      // para siempre — el propio ternario del badge solo renderiza el aviso de error.
      expect(screen.queryByRole('button', { name: 'Abrir caja' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Cerrar caja' })).not.toBeInTheDocument()
      expect(screen.getByLabelText('Código escaneado')).toBeDisabled()
    })

    it('"Reintentar" con éxito habilita la venta (badge "Caja abierta", input de código habilitado)', async () => {
      let cantidadDeConsultas = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        if (cantidadDeConsultas === 1) return Promise.reject(new Error('network error'))
        return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: 'Reintentar' })

      await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

      await screen.findByText('Caja abierta')
      expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
      await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toBeEnabled())
    })

    /**
     * Cláusula bajo prueba: la guarda de reentrancia por `ref` de `reintentarTurno`
     * (`reintentandoTurnoRef`), regla 11 de react-async-state. Evidencia de mutación
     * (mutation-proof-tests regla 2): reemplazando esa guarda por `if (cargandoTurno) return`
     * (leer el estado en vez del ref), este test falla — dos clicks sincrónicos en el mismo tick
     * disparan dos consultas; restaurada la guarda por ref, vuelve a verde.
     */
    it('doble click en "Reintentar" en el mismo tick dispara una única consulta nueva', async () => {
      let cantidadDeConsultas = 0
      let resolverSegunda: (t: TurnoResumen | null) => void = () => {}
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        if (cantidadDeConsultas === 1) return Promise.reject(new Error('network error'))
        return new Promise<TurnoResumen | null>((resolve) => {
          resolverSegunda = resolve
        })
      })
      renderPos()
      await esperarAlConsumidorFinal()
      const boton = await screen.findByRole('button', { name: 'Reintentar' })

      // Dos `.click()` sincrónicos dentro de un mismo `act`: React todavía no re-renderizó entre
      // uno y otro, así que ambas invocaciones del handler leen el MISMO `cargandoTurno` (todavía
      // `false`) de la clausura vieja — un guard basado en ese estado dejaría pasar los dos
      // (mutation-proof-tests regla 2: `fireEvent.click` por separado no discrimina esto, cada
      // llamada flushea su propio `act()` y ya ve el estado actualizado).
      act(() => {
        boton.click()
        boton.click()
      })

      await waitFor(() => expect(cantidadDeConsultas).toBe(2))
      await act(async () => {
        resolverSegunda(turnoAbiertoFixture())
        await Promise.resolve()
      })
      await screen.findByText('Caja abierta')
      // Un solo reintento nuevo además de la consulta original del mount (que fue la que falló).
      expect(cantidadDeConsultas).toBe(2)
    })
  })

  describe('judgment-day ronda 1 — T2 (WARNING): "Cerrar caja" vuelve a consultar el turno antes de navegar', () => {
    it('navega con el idTurno FRESCO de la consulta del click, no con el que ya tenía el estado', async () => {
      let cantidadDeConsultas = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        // El mount trae el turno 900 (fixture default); el click trae uno FRESCO con otro id —
        // simula que el turno original se cerró y se abrió uno nuevo entre medio.
        return Promise.resolve<TurnoResumen>(cantidadDeConsultas === 1 ? turnoAbiertoFixture() : turnoAbiertoFixture({ id: 4242 }))
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText('Cierre de turno 4242')).toBeInTheDocument()
      expect(cantidadDeConsultas).toBe(2)
    })

    it('el botón queda "Verificando…" y deshabilitado mientras la consulta fresca está en vuelo', async () => {
      let resolverClick: (t: TurnoResumen | null) => void = () => {}
      let cantidadDeConsultas = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        if (cantidadDeConsultas === 1) return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
        return new Promise<TurnoResumen | null>((resolve) => {
          resolverClick = resolve
        })
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByRole('button', { name: 'Verificando…' })).toBeDisabled()

      await act(async () => {
        resolverClick(turnoAbiertoFixture())
        await Promise.resolve()
      })
    })

    it('si el turno ya no está abierto (cerrado por otra pestaña/cajero), actualiza el badge a "Turno cerrado" con el aviso y NO navega', async () => {
      let cantidadDeConsultas = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        return cantidadDeConsultas === 1 ? Promise.resolve<TurnoResumen>(turnoAbiertoFixture()) : Promise.resolve(null)
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText('El turno ya fue cerrado.')).toBeInTheDocument()
      expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Abrir caja' })).toBeInTheDocument()
      expect(screen.queryByText(/Cierre de turno/)).not.toBeInTheDocument()
    })

    it('si falla la consulta fresca, muestra un aviso propio sin tocar el badge ni navegar', async () => {
      let cantidadDeConsultas = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        return cantidadDeConsultas === 1
          ? Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
          : Promise.reject(new Error('network error'))
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText('No se pudo verificar el turno abierto.')).toBeInTheDocument()
      // El badge de turno sigue "abierto" (esta consulta es propia del click, no del mount/reintentar).
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
      expect(screen.queryByText(/Cierre de turno/)).not.toBeInTheDocument()
    })

    it('doble click en "Cerrar caja" en el mismo tick dispara una única consulta fresca', async () => {
      let cantidadDeConsultas = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        cantidadDeConsultas += 1
        return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')
      const boton = await botonCerrarCajaHabilitado()

      fireEvent.click(boton)
      fireEvent.click(boton)

      await screen.findByText(`Cierre de turno ${turnoAbiertoFixture().id}`)
      // 1 consulta del mount + 1 sola consulta del click (nunca 2, aunque hubo dos clicks).
      expect(cantidadDeConsultas).toBe(2)
    })
  })

  describe('re-judgment ronda 2 — warnings', () => {
    it('"El turno ya fue cerrado." desaparece apenas se abre un turno de nuevo (Abrir caja)', async () => {
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      // "Cerrar caja" encuentra que ya no hay turno (cerrado por otra pestaña mientras tanto).
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
      await userEvent.click(await botonCerrarCajaHabilitado())
      expect(await screen.findByText('El turno ya fue cerrado.')).toBeInTheDocument()
      await screen.findByText('Caja cerrada')

      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === '/caja/turnos') return Promise.resolve(turnoAbiertoFixture({ id: 8080 }))
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      await userEvent.click(screen.getByRole('button', { name: 'Abrir caja' }))
      await userEvent.type(screen.getByLabelText('Fondo inicial'), '500')
      await userEvent.click(screen.getByRole('button', { name: 'Abrir turno' }))

      await screen.findByText('Caja abierta')
      expect(screen.queryByText('El turno ya fue cerrado.')).not.toBeInTheDocument()
    })

    /**
     * Mismo aviso, camino distinto: en vez de "Abrir turno" (test de arriba), una consulta
     * exitosa posterior de MONTAJE (ej. el punto de venta se recarga con el mismo id — mismo
     * disparador que el test de "generación" más arriba, sin remontar `PantallaPos`) confirma el
     * turno abierto de nuevo y debe limpiar igual el aviso viejo de "Cerrar caja".
     */
    it('"El turno ya fue cerrado." también desaparece con una consulta exitosa posterior del mount', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(turnoAbiertoFixture()) : undefined))
      const { rerender } = renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
      await userEvent.click(await botonCerrarCajaHabilitado())
      expect(await screen.findByText('El turno ya fue cerrado.')).toBeInTheDocument()

      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(turnoAbiertoFixture({ id: 321 })) : undefined))
      estadoDePuntoVenta.puntoVenta = puntoVentaFixture()
      rerender(arbolDePos())

      await waitFor(() => expect(screen.queryByText('El turno ya fue cerrado.')).not.toBeInTheDocument())
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
    })

    /**
     * Cláusula bajo prueba: el guard `montadoRef.current` de `irACerrarCaja`, chequeado
     * INMEDIATAMENTE después del `await` — antes de tocar el turno/navegar. Sin él, un cajero que
     * navega fuera de la pantalla de venta mientras la consulta fresca de "Cerrar caja" sigue en
     * vuelo terminaría navegando IGUAL cuando esa respuesta llegara tarde, contra una pantalla que
     * ya no está.
     */
    it('si la pantalla se desmonta mientras "Cerrar caja" está verificando el turno, no navega al resolver', async () => {
      let resolverConsulta: (t: TurnoResumen | null) => void = () => {}
      const consultaPendiente = new Promise<TurnoResumen | null>((resolve) => {
        resolverConsulta = resolve
      })
      const alIrACerrarCaja = vi.fn()
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(turnoAbiertoFixture()) : undefined))

      const { unmount } = render(
        <MemoryRouter initialEntries={['/pos']}>
          <Routes>
            <Route path="/pos" element={<Pos alIrACerrarCaja={alIrACerrarCaja} />} />
          </Routes>
        </MemoryRouter>,
      )
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? consultaPendiente : undefined))
      await userEvent.click(await botonCerrarCajaHabilitado())

      unmount()

      await act(async () => {
        resolverConsulta(turnoAbiertoFixture())
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(alIrACerrarCaja).not.toHaveBeenCalled()
    })
  })
})

describe('Pos — medio de pago por defecto: Efectivo (stage-pos-turno-y-foco)', () => {
  it('la fila inicial de pago preselecciona Efectivo apenas cargan los medios', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await waitFor(() => expect(screen.getByLabelText('Medio de pago')).toHaveValue(String(medioEfectivo.id)))
  })

  it('tras completar una venta, la fila de pago vuelve a preseleccionar Efectivo de inmediato (sin esperar el cierre del modal)', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    await waitFor(() => expect(screen.getByLabelText('Medio de pago')).toHaveValue(String(medioEfectivo.id)))
  })

  it('sin ningún medio Efectivo configurado, la fila queda sin preseleccionar (comportamiento sin cambios)', async () => {
    mockearApiGet((ruta) => (ruta === '/catalogos/medios-pago' ? Promise.resolve([medioTarjeta]) : undefined))
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByRole('option', { name: medioTarjeta.nombre })

    expect(screen.getByLabelText('Medio de pago')).toHaveValue('')
  })
})

describe('Pos — checkout: split de pago con el mismo medio', () => {
  it('dos filas de Efectivo (split de pago) no colapsan: cada una envía su propio importe, el vuelto auto-calculado se lo lleva la primera', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 1)'), '60')

    await userEvent.click(screen.getByRole('button', { name: '+ Agregar medio de pago' }))
    await userEvent.selectOptions(screen.getAllByLabelText('Medio de pago')[1], medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 2)'), '50')

    // Con ambos importes cargados (60 + 50 = 110 sobre un total de 100), el excedente es 10 — sin
    // ningún override manual (la etapa 2 sacó ese input), el sugerido se lo lleva íntegro la fila
    // 1 (la primera que admite vuelto, `calcularPagosConVuelto`), nunca la fila 2.
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(apiPostMock.mock.calls.some((llamada) => llamada[0] === '/ventas')).toBe(true))
    const llamadaVentas = apiPostMock.mock.calls.find((llamada) => llamada[0] === '/ventas')
    const solicitud = llamadaVentas?.[1] as {
      pagos: { idMedioPago: number; importe: number; referencia: string | null; vuelto: number }[]
    }

    expect(solicitud.pagos).toEqual([
      { idMedioPago: medioEfectivo.id, importe: 60, referencia: null, vuelto: 10 },
      { idMedioPago: medioEfectivo.id, importe: 50, referencia: null, vuelto: 0 },
    ])
  })
})

describe('Pos — CampoImporte en el panel de pagos: separador de miles y decimales con coma', () => {
  it('tipear "10000" en el importe se muestra como "10.000,00" — la vista se actualiza y el checkout envía el número correcto', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText('Importe de Efectivo (fila 1)')
    await userEvent.type(importe, '10000')
    importe.blur()

    await waitFor(() => expect(importe).toHaveValue('10.000,00'))
    // Excedente = 10000 − 100 = 9900, con separador de miles en la vista previa de "Vuelto".
    await waitFor(() => expect(screen.getByText('$ 9.900,00')).toBeInTheDocument())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(apiPostMock.mock.calls.some((llamada) => llamada[0] === '/ventas')).toBe(true))
    const llamadaVentas = apiPostMock.mock.calls.find((llamada) => llamada[0] === '/ventas')
    const solicitud = llamadaVentas?.[1] as { pagos: { importe: number; vuelto: number }[] }
    expect(solicitud.pagos[0].importe).toBe(10000)
    expect(typeof solicitud.pagos[0].importe).toBe('number')
  })

  it('tipear "10000" (sin puntos) y "10000,5" (con decimales) en el importe también se interpretan correctamente', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText('Importe de Efectivo (fila 1)')

    await userEvent.type(importe, '10000')
    importe.blur()
    await waitFor(() => expect(importe).toHaveValue('10.000,00'))

    await userEvent.clear(importe)
    await userEvent.type(importe, '10000,5')
    importe.blur()
    await waitFor(() => expect(importe).toHaveValue('10.000,50'))
  })
})

describe('Pos — badge de ofertas apiladas', () => {
  it('con dos ofertas aplicadas muestra el primer nombre y un contador de las restantes', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          {
            idArticulo: 1,
            idListaPrecio: 1,
            precioOriginal: 150,
            precioFinal: 100,
            descuentoUnitario: 50,
            aplicadas: [
              { idOferta: 9, nombre: '2x1 Gaseosas', descuentoUnitario: 30 },
              { idOferta: 10, nombre: 'Descuento Efectivo', descuentoUnitario: 20 },
            ],
          },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    const fila = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
    const badge = await within(fila).findByText('2x1 Gaseosas +1')
    expect(badge).toHaveAttribute('title', '2x1 Gaseosas, Descuento Efectivo')
  })
})

describe('Pos — edición de cantidad', () => {
  async function agregarLineaCocaCola() {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    return screen.getByLabelText('Cantidad de Coca Cola 1L') as HTMLInputElement
  }

  it('tipear "1." sobre una línea con cantidad 1 conserva el punto decimal visible y no dispara una resolución redundante (mismo valor comprometido), pero completar a "1.5" sí dispara una resolución', async () => {
    const input = await agregarLineaCocaCola()
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    vi.useFakeTimers()
    try {
      escribirValorCrudo(input, '1.')
      expect(input.value).toBe('1.')
      await vi.advanceTimersByTimeAsync(300)
      expect(apiPostMock).toHaveBeenCalledTimes(1)
      expect(input.value).toBe('1.')

      escribirValorCrudo(input, '1.5')
      await vi.advanceTimersByTimeAsync(300)
      expect(apiPostMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('poner la cantidad en "0" y perder el foco hace que el input vuelva a mostrar la cantidad confirmada', async () => {
    const input = await agregarLineaCocaCola()

    fireEvent.change(input, { target: { value: '0' } })
    expect(input.value).toBe('0')

    fireEvent.blur(input)

    expect(input.value).toBe('1')
  })

  it('el guard de cantidad mínima rechaza valores por debajo de 0.001, el mismo piso declarado en min/step', async () => {
    const input = await agregarLineaCocaCola()
    expect(input).toHaveAttribute('inputmode', 'decimal')

    fireEvent.change(input, { target: { value: '0.0001' } })
    expect(input.value).toBe('0.0001')

    fireEvent.blur(input)

    expect(input.value).toBe('1')
  })
})

describe('Pos — cantidad según la unidad de venta', () => {
  function mockearEscaneo(sobrescribir: Partial<ArticuloEscaneado>) {
    mockearApiGet((ruta) =>
      ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.resolve(articuloEscaneadoFixture(sobrescribir)) : undefined,
    )
  }

  async function escanearCocaCola() {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  }

  it('una línea de un artículo por unidad declara paso y mínimo 1, y ignora una fracción tipeada o pegada', async () => {
    mockearEscaneo({ unidadVenta: 'Unidad' })
    await escanearCocaCola()
    const input = (await screen.findByLabelText('Cantidad de Coca Cola 1L')) as HTMLInputElement
    expect(input).toHaveAttribute('inputmode', 'numeric')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    fireEvent.change(input, { target: { value: '1.5' } })
    expect(input.value).toBe('1.5')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('title', 'Este artículo se vende por unidad: la cantidad tiene que ser entera.')
    await new Promise((resolver) => setTimeout(resolver, 350))
    expect(apiPostMock).toHaveBeenCalledTimes(1)

    fireEvent.blur(input)
    expect(input.value).toBe('1')
    expect(input).not.toHaveAttribute('aria-invalid')

    fireEvent.change(input, { target: { value: '3' } })
    expect(input).not.toHaveAttribute('aria-invalid')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))
    fireEvent.blur(input)
    expect(input.value).toBe('3')
  })

  it('una línea de un artículo por peso conserva el paso y el mínimo de 0.001 y admite fracciones', async () => {
    mockearEscaneo({ unidadVenta: 'Peso' })
    await escanearCocaCola()
    const input = (await screen.findByLabelText('Cantidad de Coca Cola 1L')) as HTMLInputElement
    expect(input).toHaveAttribute('inputmode', 'decimal')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    fireEvent.change(input, { target: { value: '1.5' } })
    expect(input).not.toHaveAttribute('aria-invalid')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))
    fireEvent.blur(input)
    expect(input.value).toBe('1,5')
  })

  it('una línea de un artículo por peso acepta la coma como separador decimal: "1,5" y "1.5" comprometen 1,5', async () => {
    mockearEscaneo({ unidadVenta: 'Peso' })
    await escanearCocaCola()
    const input = (await screen.findByLabelText('Cantidad de Coca Cola 1L')) as HTMLInputElement
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    fireEvent.change(input, { target: { value: '1,5' } })
    expect(input).not.toHaveAttribute('aria-invalid')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))
    fireEvent.blur(input)
    expect(input.value).toBe('1,5')

    fireEvent.change(input, { target: { value: '2.5' } })
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(3))
    fireEvent.blur(input)
    expect(input.value).toBe('2,5')
  })

  it('un escaneo sin unidad de venta (servidor o instantánea anteriores) no bloquea una cantidad fraccionaria', async () => {
    mockearEscaneo({ cantidad: 1.5 })
    await escanearCocaCola()

    const input = (await screen.findByLabelText('Cantidad de Coca Cola 1L')) as HTMLInputElement
    expect(input).toHaveValue('1,5')
    expect(input).toHaveAttribute('inputmode', 'decimal')
    expect(screen.queryByText(/se vende por unidad/)).not.toBeInTheDocument()
  })

  it('una línea con cantidad fraccionaria a la que un reescaneo le completa la unidad "por unidad" queda inválida y no se puede cobrar', async () => {
    await armarVentaLista()
    const input = screen.getByLabelText('Cantidad de Coca Cola 1L') as HTMLInputElement
    fireEvent.change(input, { target: { value: '1.5' } })
    fireEvent.blur(input)
    await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
    expect(input).not.toHaveClass('is-invalid')

    mockearEscaneo({ unidadVenta: 'Unidad' })
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    await waitFor(() => expect(input).toHaveValue('2,5'))
    expect(input).toHaveClass('is-invalid')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    await waitFor(() => expect(screen.getByText('$ 250,00', { selector: 'strong' })).toBeInTheDocument())
    const importe = screen.getByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.clear(importe)
    await userEvent.type(importe, '250')

    // Con la línea válida este mismo estado habilita "Cobrar" una vez que asienta la vista previa:
    // se espera más que ese asiento para que el botón inerte no sea solo una carrera.
    await expect(
      waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled(), { timeout: 1500 }),
    ).rejects.toThrow()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()

    fireEvent.change(input, { target: { value: '3' } })
    await waitFor(() => expect(input).not.toHaveClass('is-invalid'))
    await waitFor(() => expect(screen.getByText('$ 300,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.clear(importe)
    await userEvent.type(importe, '300')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  })

  it('un artículo por unidad que no acumula abre una línea por escaneo y cada una valida su propia cantidad', async () => {
    mockearEscaneo({ unidadVenta: 'Unidad', acumulaEnVenta: false })
    renderPos()
    await esperarAlConsumidorFinal()
    for (let i = 0; i < 2; i++) {
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(screen.getAllByLabelText('Cantidad de Coca Cola 1L')).toHaveLength(i + 1))
    }
    const [primera, segunda] = screen.getAllByLabelText('Cantidad de Coca Cola 1L') as HTMLInputElement[]
    expect(primera).toHaveAttribute('inputmode', 'numeric')
    expect(segunda).toHaveAttribute('inputmode', 'numeric')

    fireEvent.change(segunda, { target: { value: '1.5' } })

    expect(segunda).toHaveClass('is-invalid')
    expect(primera).not.toHaveClass('is-invalid')
    fireEvent.blur(segunda)
    expect(segunda.value).toBe('1')
    expect(primera.value).toBe('1')
  })

  it('escanear una fracción de un artículo por unidad no agrega la línea y avisa en el error del escaneo', async () => {
    mockearEscaneo({ unidadVenta: 'Unidad', cantidad: 1.5 })
    await escanearCocaCola()

    expect(await screen.findByText('Este artículo se vende por unidad: la cantidad tiene que ser entera.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Cantidad de Coca Cola 1L')).not.toBeInTheDocument()
  })
})

describe('Pos — debounce de la resolución de precios', () => {
  it('una edición debounce ~250ms y una segunda edición dentro de la ventana reemplaza a la primera; un escaneo resuelve sin demora', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    vi.useFakeTimers()
    try {
      const input = screen.getByLabelText('Cantidad de Coca Cola 1L')

      fireEvent.change(input, { target: { value: '2' } })
      await vi.advanceTimersByTimeAsync(100)
      expect(apiPostMock).toHaveBeenCalledTimes(1)

      fireEvent.change(input, { target: { value: '3' } })
      await vi.advanceTimersByTimeAsync(200)
      expect(apiPostMock).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(100)
      expect(apiPostMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('un cambio de cliente inmediatamente después de una edición de cantidad no hereda la demora de esa edición', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))

    await userEvent.click(screen.getByLabelText('Cliente'))
    await userEvent.keyboard('perez')
    const opcionJuan = await screen.findByRole('option', { name: /Juan Pérez/ })

    vi.useFakeTimers()
    try {
      const input = screen.getByLabelText('Cantidad de Coca Cola 1L')
      fireEvent.change(input, { target: { value: '2' } })

      fireEvent.click(opcionJuan)
      await vi.advanceTimersByTimeAsync(50)

      expect(apiPostMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('una edición hecha mientras el cliente todavía carga no queda pendiente: cuando el cliente carga, la corrida no relacionada resuelve sin heredar la demora de esa edición', async () => {
    let resolverClientes: (pagina: PaginaDe<ClienteListado>) => void = () => {}
    const clientesPendientes = new Promise<PaginaDe<ClienteListado>>((resolve) => {
      resolverClientes = resolve
    })

    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/clientes') return clientesPendientes
      if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.resolve(articuloEscaneadoFixture())
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()

    const entrada = screen.getByLabelText('Código escaneado')
    // `/clientes` queda pendiente a propósito (nunca resuelve en este test) — no se puede esperar
    // la opción "Consumidor Final" como en el resto de los tests; se espera en cambio a que el
    // turno (independiente de clientes) resuelva y habilite el input.
    await waitFor(() => expect(entrada).toBeEnabled())
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    expect(apiPostMock).not.toHaveBeenCalled()

    vi.useFakeTimers()
    try {
      const input = screen.getByLabelText('Cantidad de Coca Cola 1L')
      fireEvent.change(input, { target: { value: '2' } })
      expect(apiPostMock).not.toHaveBeenCalled()

      await act(async () => {
        resolverClientes({ items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 })
        await Promise.resolve()
        await Promise.resolve()
      })

      await vi.advanceTimersByTimeAsync(50)
      expect(apiPostMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Pos — limpieza de ediciones en curso', () => {
  it('quitar una línea con una edición pendiente no deja un override fantasma para un artículo agregado de nuevo', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')

    const input = screen.getByLabelText('Cantidad de Coca Cola 1L') as HTMLInputElement
    fireEvent.change(input, { target: { value: '0.0001' } })
    expect(input.value).toBe('0.0001')

    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')

    expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('1')
  })

  it('vaciar el carrito con una edición pendiente no deja overrides fantasma para las líneas siguientes', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')

    const input = screen.getByLabelText('Cantidad de Coca Cola 1L') as HTMLInputElement
    fireEvent.change(input, { target: { value: '0.0001' } })
    expect(input.value).toBe('0.0001')

    await userEvent.click(screen.getByRole('button', { name: 'Vaciar carrito' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Vaciar carrito' })).getByRole('button', { name: 'Sí' }))
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')

    expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('1')
  })

  it('un escaneo que suma sobre una línea existente descarta el override de edición pendiente de esa fila', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const entrada = screen.getByLabelText('Código escaneado')
    const boton = screen.getByRole('button', { name: 'Agregar' })
    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)
    await screen.findByText('Coca Cola 1L')

    const input = screen.getByLabelText('Cantidad de Coca Cola 1L') as HTMLInputElement
    fireEvent.change(input, { target: { value: '0.0001' } })
    expect(input.value).toBe('0.0001')

    await userEvent.type(entrada, '7790001234567')
    await userEvent.click(boton)

    await waitFor(() => expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('2'))
  })
})

describe('Pos — sin selector de lote en el detalle del carrito (stage-pos-buscador-articulos)', () => {
  /**
   * Cláusula bajo prueba: el picker de lote inline ya no se renderiza en las líneas del carrito.
   * Nunca fue exigido acá para que el checkout se acepte (`ServicioDeVentas` solo rechaza un
   * `idLote` ausente en una línea de DEVOLUCIÓN, tipo NCX, signo -1 — esta pantalla emite
   * siempre `codigoTipoComprobante: 'TX'`, signo +1, así que el camino feliz de FEFO automático
   * de design decisión 19 cubre el 100% de sus ventas): quitar la columna nunca puede romper un
   * checkout real. `SelectorDeLote` (y su columna "Lote") siguen existiendo — los usa
   * `Remito.tsx` — este test prueba que `Pos.tsx` dejó de montarlo, no que el componente
   * desapareció del repo.
   */
  it('la fila del carrito no muestra "Lote" ni el botón "Elegir lote", y el checkout igual se acepta', async () => {
    await armarVentaLista()

    expect(screen.queryByText('Lote')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Elegir lote' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/^Lote de /)).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByText(/Venta 0007-00000001/)).toBeInTheDocument()
    const solicitud = apiPostMock.mock.calls.find((call: unknown[]) => call[0] === '/ventas')?.[1] as
      | { lineas: { idLote: number | null }[] }
      | undefined
    expect(solicitud?.lineas.every((l) => l.idLote === null)).toBe(true)
  })
})

describe('Pos — modal "Venta finalizada": aviso de lote vencido (design decisión 12: "Expired Lot Sale Warns, Never Blocks")', () => {
  /**
   * Cláusula bajo prueba: el predicado `item.loteVencido` en el `.filter()` que arma
   * `itemsVencidos` (`Pos.tsx`, dentro de `cobrar()`). Mutación aplicada manualmente: cambiar el
   * filtro a `.filter(() => false)` → este test pasa a rojo (el aviso no aparece con un item
   * vencido en la respuesta). Revertido, vuelve a verde — evidencia registrada en el informe de
   * la tarea.
   */
  it('un item emitido con loteVencido: true muestra el aviso "⚠ Se vendió un lote vencido" en el modal "Venta finalizada", con la descripción y el código de lote', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') {
        return Promise.resolve(
          comprobanteEmitidoFixture({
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
                idLote: 2,
                codigoLote: '2026-01-01',
                loteVencido: true,
                ajusteManualPorcentaje: null,
                ajusteManual: 0,
              },
            ],
          }),
        )
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(modal.getByText('⚠ Se vendió un lote vencido')).toBeInTheDocument()
    expect(modal.getByText(/Coca Cola 1L.*Lote 2026-01-01/)).toBeInTheDocument()
  })

  it('con todos los items sin loteVencido, el modal "Venta finalizada" no muestra ningún aviso de lote vencido', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(modal.queryByText('⚠ Se vendió un lote vencido')).not.toBeInTheDocument()
  })
})

describe('Pos — conversión de presupuesto (stage-17-presupuestos-y-remitos, Slice 7, design: Web composition)', () => {
  function presupuestoParaVentaFixture(sobrescribir: Partial<PresupuestoParaVenta> = {}): PresupuestoParaVenta {
    return {
      idPresupuesto: 1,
      numero: 1,
      idPuntoVenta: 7,
      idCliente: 2,
      vencimiento: '2026-09-30',
      vencido: false,
      convertible: true,
      subtotal: 200,
      descuentoTotal: 0,
      total: 200,
      items: [
        {
          orden: 1,
          idArticulo: 1,
          descripcion: 'Coca Cola 1L',
          cantidad: 2,
          precioUnitario: 100,
          descuento: 0,
          total: 200,
          idListaPrecio: 1,
          idOferta: null,
          idAlicuotaIva: 1,
          porcentajeIva: 21,
        },
      ],
      ...sobrescribir,
    }
  }

  const puntoVentaDelPresupuesto = puntoVentaFixture({ id: 7 })
  const puntoVentaDeLaSesion = puntoVentaFixture({ id: 8, nombre: 'Sucursal Norte' })

  /** El presupuesto fija el punto de venta 7; la sesión está parada en otro (8) a propósito, así
   * que "Local Centro" en pantalla solo puede salir del presupuesto, nunca de la sesión. */
  beforeEach(() => {
    estadoDePuntoVenta.puntosVenta = [puntoVentaDelPresupuesto, puntoVentaDeLaSesion]
    estadoDePuntoVenta.puntoVenta = puntoVentaDeLaSesion
  })

  function mockearApiGetPresupuesto(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/presupuestos/1/para-venta') return Promise.resolve(presupuestoParaVentaFixture())
      if (ruta === '/clientes/2') return Promise.resolve(otroCliente)
      const propia = sobrescribir?.(ruta) ?? rutaBaseDePos(ruta)
      if (propia) return propia
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  }

  it('renderiza el banner, hidrata el carrito congelado de solo lectura, fija punto de venta/cliente y NUNCA dispara la resolución de precio (tarea 7.7)', async () => {
    mockearApiGetPresupuesto()
    renderPos('/pos?idPresupuesto=1')

    expect(await screen.findByText(/Esta venta viene del presupuesto N° 1/)).toBeInTheDocument()
    expect(screen.getByText(/vence el/)).toBeInTheDocument()
    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()

    // El input de escaneo y "Quitar" NUNCA se renderizan bajo este modo — el carrito congelado
    // no admite mutación (design: "disable scan/quantity/removal").
    expect(screen.queryByLabelText('Código escaneado')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Quitar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Vaciar carrito' })).not.toBeInTheDocument()

    // El cliente lo trae el presupuesto por id, queda deshabilitado (solo lectura).
    await waitFor(() => expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente)))
    expect(screen.getByLabelText('Cliente')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Ver detalle' })).not.toBeInTheDocument()

    // El total mostrado es el del presupuesto congelado, nunca uno recalculado por resolución.
    expect(screen.getByText('$ 200,00', { selector: 'strong' })).toBeInTheDocument()

    // Regla central de la tarea: ninguna resolución de precio bajo este modo.
    expect(apiPostMock).not.toHaveBeenCalledWith(RUTA_RESOLVER_DEL_CARRITO, expect.anything())
  })

  it('bajo ?idPresupuesto= las filas del presupuesto no ofrecen el control de ajuste manual', async () => {
    mockearApiGetPresupuesto()
    renderPos('/pos?idPresupuesto=1')
    await screen.findByText(/Esta venta viene del presupuesto N° 1/)
    expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()

    expect(screen.queryByRole('textbox', { name: /^Ajuste % de/ })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Ajuste %' })).toBeInTheDocument()
  })

  it('cobrar postea la SolicitudDeVenta con idPresupuestoOrigen, sin idCliente ni lineas (dto-contract-honesty)', async () => {
    mockearApiGetPresupuesto()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ idPresupuestoOrigen: 1, total: 200, subtotal: 200 }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos('/pos?idPresupuesto=1')
    await screen.findByText('Coca Cola 1L')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '200')

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/ventas', expect.objectContaining({ idPresupuestoOrigen: 1 })))
    const llamada = apiPostMock.mock.calls.find(([ruta]) => ruta === '/ventas') as [string, Record<string, unknown>]
    expect(llamada[1]).not.toHaveProperty('idCliente')
    expect(llamada[1]).not.toHaveProperty('lineas')
  })

  it('bajo ?idPresupuesto= no ofrece "Facturar" y la solicitud nunca lleva forzarFactura', async () => {
    mockearApiGetPresupuesto()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ idPresupuestoOrigen: 1, total: 200, subtotal: 200 }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderPos('/pos?idPresupuesto=1')
    await screen.findByText('Coca Cola 1L')
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '200')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    expect(screen.queryByRole('checkbox', { name: 'Facturar' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledWith('/ventas', expect.anything()))
    const llamada = apiPostMock.mock.calls.find(([ruta]) => ruta === '/ventas') as [string, Record<string, unknown>]
    expect(llamada[1]).not.toHaveProperty('forzarFactura')
  })

  it('"Aceptar" del modal "Venta finalizada" bajo `?idPresupuesto=` navega a `/pos` y remonta la pantalla entera: el ticket de la venta convertida NO queda pegado (judgment-day slice-7 ronda 1 juez B, MAJOR)', async () => {
    mockearApiGetPresupuesto()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ idPresupuestoOrigen: 1, total: 200, subtotal: 200 }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos('/pos?idPresupuesto=1')
    await screen.findByText('Coca Cola 1L')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '200')

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const modal = within(await screen.findByRole('dialog', { name: 'Venta finalizada' }))
    expect(modal.getByText('Venta 0007-00000001')).toBeInTheDocument()

    await userEvent.click(modal.getByRole('button', { name: 'Aceptar' }))

    // `cerrarVentaFinalizada()` bajo `modoPresupuesto` navega a `/pos` en vez de volver
    // `ventaFinalizada` a `null` localmente (react-async-state regla 8): la ruta pierde
    // `?idPresupuesto=`, el `key` de `Pos()` pasa de `1` a `'libre'` y `PantallaPos` se remonta
    // entera — sin ese remount, el ticket de la venta ya convertida quedaría pegado en pantalla
    // para siempre.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
    expect(await screen.findByLabelText('Código escaneado')).toBeInTheDocument()
  })

  it('bajo `?idPresupuesto=`, un código tipeado con el modal "Venta finalizada" abierto se descarta al cerrar — la pantalla ya navegó afuera, nunca se escanea', async () => {
    mockearApiGetPresupuesto()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ idPresupuestoOrigen: 1, total: 200, subtotal: 200 }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos('/pos?idPresupuesto=1')
    await screen.findByText('Coca Cola 1L')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '200')

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    const dialogo = await screen.findByRole('dialog', { name: 'Venta finalizada' })
    tipearEnDialogo(dialogo, '7790001234567')
    fireEvent.keyDown(dialogo, { key: 'Enter' })

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument())
    expect(await screen.findByLabelText('Código escaneado')).toHaveValue('')
    expect(apiGetMock.mock.calls.some(([ruta]) => String(ruta).startsWith('/articulos/escaneo'))).toBe(false)
  })

  /**
   * CORRECCIÓN REGISTRADA (judgment-day slice-7 ronda 1 juez B, WARNING — mutation-proof-tests
   * regla 2/3): este test se documentaba como prueba del guard `tokenPresupuestoRef.current !==
   * miToken` del `.then()`/`.catch()`/`.finally()` de la carga de `/para-venta` — no lo es.
   * React 19 volvió a un `setState` post-desmontaje un no-op silencioso (sin el warning de
   * `console.error` que React ≤18 emitía), así que `expect(errorSpy).not.toHaveBeenCalled()` da
   * verde exista o no CUALQUIERA de los dos guards (`vigente` o el token) — no discrimina nada
   * bajo esta versión de React.
   *
   * El chequeo de `vigente` sigue siendo necesario y observable en otro sentido (evita el
   * `setState` en sí, no solo su warning), pero el chequeo de TOKEN específicamente resultó, tras
   * intentarlo, estructuralmente imposible de discriminar con un test montado: el efecto que lo
   * usa depende solo de `[modoPresupuesto, idPresupuesto]`, y `Pos()` remonta `PantallaPos`
   * entera por `key={idPresupuesto ?? 'libre'}` en cuanto ese id cambia (react-async-state regla
   * 8) — dentro de la vida de UNA instancia montada, `idPresupuesto` nunca cambia, así que este
   * efecto corre exactamente una vez (la única excepción real, el doble-invoke de `StrictMode` en
   * desarrollo, tampoco sirve: la limpieza del primer run se ejecuta de forma síncrona, antes de
   * que CUALQUIER promesa tenga oportunidad de resolver, así que `vigente` ya blinda ese caso por
   * sí solo). No existe una re-carga real de `/para-venta` con la MISMA instancia montada que
   * compita contra un token distinto — cualquier "segunda carga" observable en producción es, en
   * los hechos, una instancia nueva (mismo patrón que el confound del `40P01` en la tarea 1.32:
   * confirmado empíricamente, no razonado, y registrado como tal en vez de inflar la cobertura
   * reclamada). El test se conserva sin cambios (prueba real, aunque no discriminante, de que un
   * resolve tardío post-desmontaje no revienta el proceso) — solo se corrige la afirmación de qué
   * prueba.
   */
  it('una respuesta tardía de /para-venta tras desmontar la pantalla no dispara ningún error (mutation-proof-tests regla 7: resuelta dentro de act — NO discrimina el guard de token, ver comentario arriba)', async () => {
    let resolverParaVenta: (p: PresupuestoParaVenta) => void = () => {}
    const pendiente = new Promise<PresupuestoParaVenta>((resolve) => {
      resolverParaVenta = resolve
    })

    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/presupuestos/1/para-venta') return pendiente
      if (ruta === '/clientes/2') return Promise.resolve(otroCliente)
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const { unmount } = renderPos('/pos?idPresupuesto=1')
    await screen.findByText('Cargando…')

    unmount()

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => {
      resolverParaVenta(presupuestoParaVentaFixture())
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})

describe('Pos — seam alEmitir (stage-desktop-pos)', () => {
  function renderPosConAlEmitir(alEmitir: (comprobante: ComprobanteEmitido, cliente: ClienteListado, medios: MedioPagoListado[]) => void) {
    return render(
      <MemoryRouter initialEntries={['/pos']}>
        <Routes>
          <Route path="/pos" element={<Pos alEmitir={alEmitir} />} />
          <Route path="/presupuestos" element={<div>Presupuestos</div>} />
        </Routes>
      </MemoryRouter>,
    )
  }

  async function completarVentaLista() {
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  }

  it('una venta exitosa invoca alEmitir con el comprobante, el cliente y la lista de medios de pago', async () => {
    const alEmitir = vi.fn()
    renderPosConAlEmitir(alEmitir)
    await completarVentaLista()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('Venta 0007-00000001')

    expect(alEmitir).toHaveBeenCalledTimes(1)
    expect(alEmitir).toHaveBeenCalledWith(comprobanteEmitidoFixture(), consumidorFinal, [medioEfectivo, medioTarjeta, medioCuentaCorriente])
  })

  it('sin alEmitir (app web normal) la venta funciona exactamente igual, sin lanzar', async () => {
    renderPos()
    await completarVentaLista()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    expect(await screen.findByText('Venta 0007-00000001')).toBeInTheDocument()
  })

  it('un checkout que falla no invoca alEmitir', async () => {
    mockearApiGet()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') return Promise.reject(new ErrorApi(400, 'error', 'No se pudo registrar la venta.'))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    const alEmitir = vi.fn()
    renderPosConAlEmitir(alEmitir)
    await completarVentaLista()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('No se pudo registrar la venta.')

    expect(alEmitir).not.toHaveBeenCalled()
  })
})

const facturaAprobadaFixture: DatosDeFacturaFiscal = {
  idComprobante: 12,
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

function fiscalFixture(estado: FiscalDeVenta['estado']): FiscalDeVenta {
  return { estado, motivo: 'forzada', idFacturacion: 3, error: null, comprobante: estado === 'aprobado' ? facturaAprobadaFixture : null }
}

describe('Pos — botón "Facturar" (T6b, camino directo sin copia local)', () => {
  function responderVentaCon(comprobante: ComprobanteEmitido) {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
      }
      if (ruta === '/ventas') return Promise.resolve(comprobante)
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  }

  function mediosConPorcentaje(porcentajeFacturacion: number) {
    mockearApiGet((ruta) =>
      ruta === '/catalogos/medios-pago' ? Promise.resolve<MedioPagoListado[]>([{ ...medioEfectivo, porcentajeFacturacion }, medioTarjeta, medioCuentaCorriente]) : undefined,
    )
  }

  function solicitudPosteada(): Record<string, unknown> {
    const llamada = apiPostMock.mock.calls.find(([ruta]) => ruta === '/ventas') as [string, Record<string, unknown>]
    return llamada[1]
  }

  it('arranca apagado y la solicitud no lleva forzarFactura', async () => {
    await armarVentaLista()

    expect(screen.getByRole('checkbox', { name: 'Facturar' })).not.toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(solicitudPosteada()).not.toHaveProperty('forzarFactura')
  })

  it('encendido, la solicitud lleva forzarFactura: true', async () => {
    await armarVentaLista()

    await userEvent.click(screen.getByRole('checkbox', { name: 'Facturar' }))
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(solicitudPosteada()).toMatchObject({ forzarFactura: true })
  })

  it('se apaga solo después de cada venta', async () => {
    await armarVentaLista()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Facturar' }))
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })
    await userEvent.click(screen.getByRole('button', { name: /Aceptar/ }))

    expect(screen.getByRole('checkbox', { name: 'Facturar' })).not.toBeChecked()
  })

  it('queda inerte mientras el cobro está en vuelo', async () => {
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === RUTA_RESOLVER_DEL_CARRITO
        ? Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
        : new Promise(() => {}),
    )
    await armarVentaLista()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Facturar' })).toBeDisabled())
  })

  it('forzado y con la factura aprobada en la respuesta, alEmitir recibe el estado fiscal para imprimir la factura', async () => {
    responderVentaCon(comprobanteEmitidoFixture({ fiscal: fiscalFixture('aprobado') }))
    const alEmitir = vi.fn()
    await armarVentaLista({ alEmitir })

    await userEvent.click(screen.getByRole('checkbox', { name: 'Facturar' }))
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).fiscal).toEqual(fiscalFixture('aprobado'))
  })

  it('un medio al 100 % factura sin tocar Facturar: la factura aprobada llega a alEmitir', async () => {
    mediosConPorcentaje(100)
    responderVentaCon(comprobanteEmitidoFixture({ fiscal: fiscalFixture('aprobado') }))
    const alEmitir = vi.fn()
    await armarVentaLista({ alEmitir })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(solicitudPosteada()).not.toHaveProperty('forzarFactura')
    expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).fiscal?.estado).toBe('aprobado')
  })

  it('con un porcentaje parcial la factura aprobada nunca llega a alEmitir: se imprime el ticket', async () => {
    mediosConPorcentaje(40)
    responderVentaCon(comprobanteEmitidoFixture({ fiscal: fiscalFixture('aprobado') }))
    const alEmitir = vi.fn()
    await armarVentaLista({ alEmitir })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).fiscal).toBeUndefined()
  })

  it('forzado pero con la factura todavía pendiente, alEmitir no recibe una factura aprobada', async () => {
    responderVentaCon(comprobanteEmitidoFixture({ fiscal: fiscalFixture('pendiente') }))
    const alEmitir = vi.fn()
    await armarVentaLista({ alEmitir })

    await userEvent.click(screen.getByRole('checkbox', { name: 'Facturar' }))
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).fiscal).toBeUndefined()
  })
})

describe('Pos — foco del input de código (stage-pos-buscador-articulos)', () => {
  it('el input de código tiene autofocus al entrar a la pantalla', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
  })

  it('el foco vuelve al input de código después de agregar por código', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    const inputCodigo = screen.getByLabelText('Código escaneado')

    await userEvent.type(inputCodigo, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')

    expect(inputCodigo).toHaveFocus()
  })

  /**
   * Cláusula bajo prueba: el conjunct `cobrando` del guard del efecto de foco pendiente (`if
   * (escaneando || cobrando || buscadorAbierto) return`). Un click en "Cobrar" mientras un
   * escaneo sigue en vuelo (regla 9 de react-async-state: nada puede quedar operable mientras el
   * checkout está en curso) no debe dejar el input habilitado ni enfocado — recién cuando el
   * checkout termina (acá, falla) el efecto vuelve a correr y recién ahí consume el pedido de
   * foco pendiente. Evidencia de mutación (mutation-proof-tests regla 2): sacando `cobrando` de
   * esa condición, el efecto consume el pedido de foco apenas el escaneo resuelve (con el
   * checkout todavía en vuelo) — la aserción final falla, porque ya no queda ningún pedido
   * pendiente para cuando el checkout realmente termina. Restaurada, vuelve a verde.
   */
  it('un escaneo en vuelo + click en "Cobrar": el input queda deshabilitado y sin foco durante el checkout, y recupera el foco recién cuando termina', async () => {
    let resolverEscaneo: (articulo: ArticuloEscaneado) => void = () => {}
    const escaneoPendiente = new Promise<ArticuloEscaneado>((resolve) => {
      resolverEscaneo = resolve
    })
    let rechazarVenta: (error: unknown) => void = () => {}
    const ventaPendiente = new Promise((_resolve, reject) => {
      rechazarVenta = reject
    })

    await armarVentaLista()

    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos/escaneo?entrada=')) return escaneoPendiente
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') return ventaPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const inputCodigo = screen.getByLabelText('Código escaneado')
    await userEvent.type(inputCodigo, '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrando/ })).toBeInTheDocument())

    await act(async () => {
      resolverEscaneo(articuloEscaneadoFixture())
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(inputCodigo).toBeDisabled()
    expect(inputCodigo).not.toHaveFocus()

    await act(async () => {
      rechazarVenta(new ErrorApi(400, 'error', 'No se pudo registrar la venta.'))
      await Promise.resolve()
      await Promise.resolve()
    })
    await screen.findByText('No se pudo registrar la venta.')

    expect(inputCodigo).not.toBeDisabled()
    expect(inputCodigo).toHaveFocus()
  })
})

describe('Pos — abrir/cerrar el buscador de artículos (stage-pos-buscador-articulos)', () => {
  it('el botón "Buscar artículo" abre el modal', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))

    expect(await screen.findByRole('dialog', { name: 'Buscar artículo' })).toBeInTheDocument()
  })

  it('F2 abre el modal mientras la venta libre está activa', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    fireEvent.keyDown(document, { key: 'F2' })

    expect(await screen.findByRole('dialog', { name: 'Buscar artículo' })).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: el conjunct `cobrando` del guard de F2 (`if (modoPresupuesto ||
   * cobrando || buscadorAbierto || gateTurno || ventaFinalizada) return`). Con el checkout en
   * vuelo, F2 no debe abrir nada — reabrir el buscador ahí violaría la regla 9 de
   * react-async-state (todo lo que podría superponerse al checkout queda inerte).
   */
  it('F2 no abre el modal mientras el checkout está en vuelo', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') return new Promise(() => {})
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await armarVentaLista()
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrando/ })).toBeInTheDocument())

    fireEvent.keyDown(document, { key: 'F2' })

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
  })

  it('Escape cierra el modal y devuelve el foco al input de código', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    const inputCodigo = screen.getByLabelText('Código escaneado')

    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))
    await screen.findByRole('dialog', { name: 'Buscar artículo' })

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
    expect(inputCodigo).toHaveFocus()
  })

  it('el botón "Cerrar" (X) cierra el modal y devuelve el foco al input de código', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    const inputCodigo = screen.getByLabelText('Código escaneado')

    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))
    const dialogo = within(await screen.findByRole('dialog', { name: 'Buscar artículo' }))

    await userEvent.click(dialogo.getByRole('button', { name: 'Cerrar' }))

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
    expect(inputCodigo).toHaveFocus()
  })
})

describe('Pos — búsqueda de artículos por nombre en el modal (stage-pos-buscador-articulos)', () => {
  async function abrirBuscador() {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))
    return within(await screen.findByRole('dialog', { name: 'Buscar artículo' }))
  }

  it('con menos de 2 caracteres no dispara ninguna búsqueda', async () => {
    const dialogo = await abrirBuscador()

    fireEvent.change(dialogo.getByLabelText('Buscar artículo por nombre'), { target: { value: 'f' } })
    fireEvent.keyDown(dialogo.getByLabelText('Buscar artículo por nombre'), { key: 'Enter' })
    await Promise.resolve()

    expect(apiGetMock).not.toHaveBeenCalledWith(expect.stringContaining('/articulos?busqueda='))
  })

  it('tipear 2+ caracteres busca por nombre tras el debounce (~300ms) y renderiza Código/Nombre/Precio', async () => {
    const fanta = articuloListadoFixture()
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos?busqueda=fa')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [fanta], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ofertas/resolver') {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 9, idListaPrecio: 1, precioOriginal: 250, precioFinal: 200, descuentoUnitario: 50, aplicadas: [] },
        ]
        return Promise.resolve(resultados)
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const dialogo = await abrirBuscador()
    const input = dialogo.getByLabelText('Buscar artículo por nombre')

    vi.useFakeTimers()
    try {
      fireEvent.change(input, { target: { value: 'fa' } })
      expect(apiGetMock).not.toHaveBeenCalledWith(expect.stringContaining('/articulos?busqueda=fa'))
      await vi.advanceTimersByTimeAsync(300)
    } finally {
      vi.useRealTimers()
    }

    expect(apiGetMock).toHaveBeenCalledWith(expect.stringContaining('/articulos?busqueda=fa'))
    expect(await dialogo.findByText('A0009')).toBeInTheDocument()
    expect(dialogo.getByText('Fanta 1.5L')).toBeInTheDocument()
    expect(dialogo.getByText('$ 200,00')).toBeInTheDocument()
  })

  it('Enter dispara la búsqueda de inmediato, sin esperar el debounce', async () => {
    const fanta = articuloListadoFixture()
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos?busqueda=fa')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [fanta], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ofertas/resolver') return Promise.resolve<ResultadoDeResolucion[]>([])
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const dialogo = await abrirBuscador()
    const input = dialogo.getByLabelText('Buscar artículo por nombre')
    fireEvent.change(input, { target: { value: 'fa' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await dialogo.findByText('Fanta 1.5L')).toBeInTheDocument()
  })

  it('un artículo por importe elegido en el buscador no agrega nada y pide tipear el importe antes del código', async () => {
    const verduleria = articuloListadoFixture({ id: 501, codigoInterno: '501', nombre: 'Verdulería', unidadVenta: 'Importe' })
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos?busqueda=ve')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [verduleria], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/ofertas/resolver' ? Promise.resolve<ResultadoDeResolucion[]>([]) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )
    const dialogo = await abrirBuscador()
    fireEvent.change(dialogo.getByLabelText('Buscar artículo por nombre'), { target: { value: 've' } })
    fireEvent.keyDown(dialogo.getByLabelText('Buscar artículo por nombre'), { key: 'Enter' })

    fireEvent.click(await dialogo.findByRole('button', { name: 'Agregar' }))

    expect(await screen.findByText(mensajeDeImporteRequerido('501'))).toBeInTheDocument()
    expect(screen.queryByLabelText('Cantidad de Verdulería')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
  })

  it('sin resultados muestra "Sin resultados"', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos?busqueda=')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [], total: 0, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const dialogo = await abrirBuscador()
    const input = dialogo.getByLabelText('Buscar artículo por nombre')
    fireEvent.change(input, { target: { value: 'zzz' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await dialogo.findByText('Sin resultados')).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: el guard `generacionRef.current !== generacion` que sigue a CADA
   * `await` de `buscar()` (mutation-proof-tests regla 7). La primera búsqueda ("co") queda
   * pendiente adrede; la segunda ("sp") resuelve antes y se muestra; recién ahí se libera la
   * respuesta vieja — si el guard no existiera, pisaría los resultados ya mostrados. Evidencia de
   * mutación: con el guard comentado, este test falla ("Fanta" aparece encima de "Sprite");
   * restaurado, vuelve a verde — ver el reporte de la tarea.
   */
  it('una respuesta tardía de una búsqueda anterior no pisa los resultados de una búsqueda posterior (stale-response gating)', async () => {
    let resolverPrimera: (pagina: PaginaDe<ArticuloListado>) => void = () => {}
    const primeraPendiente = new Promise<PaginaDe<ArticuloListado>>((resolve) => {
      resolverPrimera = resolve
    })
    const fanta = articuloListadoFixture({ id: 9, codigoInterno: 'A0009', nombre: 'Fanta 1.5L' })
    const sprite = articuloListadoFixture({ id: 10, codigoInterno: 'A0010', nombre: 'Sprite 1.5L' })

    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos?busqueda=co')) return primeraPendiente
      if (ruta.startsWith('/articulos?busqueda=sp')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [sprite], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ofertas/resolver') return Promise.resolve<ResultadoDeResolucion[]>([])
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const dialogo = await abrirBuscador()
    const input = dialogo.getByLabelText('Buscar artículo por nombre')

    fireEvent.change(input, { target: { value: 'co' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: 'sp' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await dialogo.findByText('Sprite 1.5L')).toBeInTheDocument()

    await act(async () => {
      resolverPrimera({ items: [fanta], total: 1, pagina: 1, tamanio: 25 })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(dialogo.getByText('Sprite 1.5L')).toBeInTheDocument()
    expect(dialogo.queryByText('Fanta 1.5L')).not.toBeInTheDocument()
  })

  it('"Agregar" de una fila agrega la línea al carrito una sola vez, cierra el modal y devuelve el foco al input de código', async () => {
    const fanta = articuloListadoFixture()
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos?busqueda=fa')) {
        const pagina: PaginaDe<ArticuloListado> = { items: [fanta], total: 1, pagina: 1, tamanio: 25 }
        return Promise.resolve(pagina)
      }
      return rutaBaseDePos(ruta) ?? Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ofertas/resolver') {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 9, idListaPrecio: 1, precioOriginal: 250, precioFinal: 200, descuentoUnitario: 50, aplicadas: [] },
        ]
        return Promise.resolve(resultados)
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    const inputCodigo = screen.getByLabelText('Código escaneado')

    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))
    const dialogo = within(await screen.findByRole('dialog', { name: 'Buscar artículo' }))
    fireEvent.change(dialogo.getByLabelText('Buscar artículo por nombre'), { target: { value: 'fa' } })
    fireEvent.keyDown(dialogo.getByLabelText('Buscar artículo por nombre'), { key: 'Enter' })
    const filaAgregar = await dialogo.findByRole('button', { name: 'Agregar' })

    // react-async-state regla 11 (reentrancia por ref, no por estado): dos clicks sincrónicos en
    // el mismo tick — el segundo no debe agregar una segunda línea antes de que React desmonte
    // el modal.
    fireEvent.click(filaAgregar)
    fireEvent.click(filaAgregar)

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
    expect(await screen.findByText('Fanta 1.5L')).toBeInTheDocument()
    expect(screen.getByLabelText('Cantidad de Fanta 1.5L')).toHaveValue('1')
    expect(inputCodigo).toHaveFocus()
  })
})

describe('Pos — lote de facturación tras la venta (T6c, camino directo sin copia local)', () => {
  /** El ciclo de arranque también drena y pide su lote: se espera ese pedido (el dato) y se parte de cero antes de cobrar. */
  async function armarVentaConElArranqueAsentado() {
    await armarVentaLista()
    await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())
    procesarLoteMock.mockClear()
  }

  it('una venta emitida directo pide el lote del punto de venta', async () => {
    await armarVentaConElArranqueAsentado()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())
    expect(procesarLoteMock.mock.calls[0][0]).toBe(7)
    expect(apiPostMock.mock.calls.some(([ruta]) => ruta === '/ventas')).toBe(true)
  })

  function responderVentaConFiscal(estado: FiscalDeVenta['estado'] | undefined) {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
      }
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture(estado ? { fiscal: fiscalFixture(estado) } : {}))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  }

  it.each(['aprobado', 'rechazado', 'no_corresponde', 'cancelado'] as const)('una venta emitida directo con estado fiscal %s no pide el lote', async (estado) => {
    await armarVentaConElArranqueAsentado()
    responderVentaConFiscal(estado)

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })
    await new Promise((r) => setTimeout(r, 30))

    expect(procesarLoteMock).not.toHaveBeenCalled()
  })

  it.each(['pendiente', 'sin_decidir'] as const)('una venta emitida directo con estado fiscal %s pide el lote', async (estado) => {
    await armarVentaConElArranqueAsentado()
    responderVentaConFiscal(estado)

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    await waitFor(() => expect(procesarLoteMock).toHaveBeenCalledTimes(1))
    expect(procesarLoteMock.mock.calls[0][0]).toBe(7)
  })

  it('el lote sale después de que la venta se emitió en el servidor', async () => {
    await armarVentaConElArranqueAsentado()

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())

    const ordenDeLaVenta = apiPostMock.mock.invocationCallOrder[apiPostMock.mock.calls.findIndex(([ruta]) => ruta === '/ventas')]
    expect(ordenDeLaVenta).toBeLessThan(procesarLoteMock.mock.invocationCallOrder[0])
  })

  it('si la emisión falla no pide el lote', async () => {
    await armarVentaConElArranqueAsentado()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
      }
      return Promise.reject(new Error('falló la emisión'))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await screen.findByText('No se pudo registrar la venta.')

    expect(procesarLoteMock).not.toHaveBeenCalled()
  })

  it('un fallo del lote no cambia el resultado de la venta: el modal de venta finalizada aparece igual', async () => {
    await armarVentaConElArranqueAsentado()
    procesarLoteMock.mockRejectedValue(new Error('lote caído'))

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByRole('dialog', { name: 'Venta finalizada' })).toBeInTheDocument()
    await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())
    expect(screen.queryByText('No se pudo registrar la venta.')).not.toBeInTheDocument()
  })

  it('con la bandera de conexión en falso, una venta que el servidor sí aceptó igual pide el lote: la respuesta prueba que hay conexión', async () => {
    const enLinea = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      await armarVentaLista()
      procesarLoteMock.mockClear()

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await screen.findByRole('dialog', { name: 'Venta finalizada' })

      await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())
      expect(procesarLoteMock.mock.calls[0][0]).toBe(7)
    } finally {
      enLinea.mockRestore()
    }
  })

  it('si la venta online falla, ni siquiera con la bandera en falso se pide el lote', async () => {
    const enLinea = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      await armarVentaLista()
      procesarLoteMock.mockClear()
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
          return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
        }
        return Promise.reject(new Error('falló la emisión'))
      })

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await screen.findByText('No se pudo registrar la venta.')

      expect(procesarLoteMock).not.toHaveBeenCalled()
    } finally {
      enLinea.mockRestore()
    }
  })
})

describe('Pos — atajo de teclado F9 para cobrar (stage-pos-atajos-cobro)', () => {
  it('"Cobrar" muestra (F9) como superíndice decorativo y expone el atajo con aria-keyshortcuts, sin tocar el nombre accesible', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const boton = screen.getByRole('button', { name: 'Cobrar' })
    expect(boton).toHaveAttribute('aria-keyshortcuts', 'F9')
    expect(boton).toHaveTextContent('(F9)')
  })

  it('"Buscar artículo" muestra (F2) como superíndice decorativo y expone el atajo con aria-keyshortcuts, sin tocar el nombre accesible', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    const boton = screen.getByRole('button', { name: 'Buscar artículo' })
    expect(boton).toHaveAttribute('aria-keyshortcuts', 'F2')
    expect(boton).toHaveTextContent('(F2)')
  })

  it('F9 con el importe de la primera fila vaciado a mano lo enfoca, sin abrir el diálogo', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.clear(importe)

    fireEvent.keyDown(document, { key: 'F9' })

    expect(importe).toHaveFocus()
    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: `pagosCubrenElTotal` (`faltante <= toleranciaPago`) — con
   * `tolerancia_pago = 10` (mock base) y un importe de $ 50 contra un total de $ 100, falta $ 50,
   * muy por encima de la tolerancia. Mutación aplicada manualmente: forzar la rama de "cubre el
   * total" a tomarse siempre (saltear el chequeo) → este test pasa a rojo (abre el diálogo en vez
   * de enfocar). Revertido, vuelve a verde — evidencia registrada en el informe de la tarea.
   */
  it('F9 con importe insuficiente (por debajo de la tolerancia) enfoca el importe, sin abrir el diálogo', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '50')
    // Saca el foco del importe ANTES del F9 (mutation-proof-tests regla 3: sin esto, el propio
    // `userEvent.type` ya lo habría dejado enfocado y la aserción de foco de abajo no probaría
    // nada — pasaría igual aunque `enfocarPrimeraFilaDePagoPendiente` nunca se llamara).
    screen.getByLabelText('Código escaneado').focus()

    fireEvent.keyDown(document, { key: 'F9' })

    expect(importe).toHaveFocus()
    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('F9 con el pago cubriendo el total abre "¿Finalizar venta?" con total, pagado y vuelto', async () => {
    await armarVentaLista()

    fireEvent.keyDown(document, { key: 'F9' })

    const dialogo = within(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' }))
    expect(dialogo.getByText('Total: $ 100,00')).toBeInTheDocument()
    expect(dialogo.getByText('Pagado: $ 100,00')).toBeInTheDocument()
    expect(dialogo.getByText('Vuelto: $ 0,00')).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: la guarda de reentrancia de `cobrar()` (`cobrandoRef`), que es la que
   * hace segura una segunda F9 mientras el diálogo sigue abierto (el propio `confirmarYcobrar`
   * repite la misma guarda de primera línea, pero la protección real contra un segundo POST real
   * es esta). Mutación aplicada manualmente: comentar el `if (cobrandoRef.current) return` al
   * inicio de `cobrar()` → este test pasa a rojo (dos POSTs a `/ventas`). Revertido, vuelve a
   * verde — evidencia registrada en el informe de la tarea.
   */
  it('una segunda F9 con el diálogo ya abierto confirma la venta exactamente una vez', async () => {
    let resolverCheckout: (comprobante: ComprobanteEmitido) => void = () => {}
    const checkoutPendiente = new Promise<ComprobanteEmitido>((resolve) => {
      resolverCheckout = resolve
    })

    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return checkoutPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    fireEvent.keyDown(document, { key: 'F9' })
    await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

    // react-async-state regla 11 (reentrancia por ref, no por estado): las DOS F9 se disparan
    // dentro del MISMO `act` síncrono a propósito — envueltas por separado, cada `fireEvent`
    // fuerza su propio flush y la segunda ya vería `cobrando` actualizado por estado; acá adentro
    // ninguna de las dos ve un re-render intermedio, así que solo el `ref` (mutado de forma
    // síncrona, ANTES del primer `await` de `cobrar()`) puede evitar el segundo POST.
    act(() => {
      fireEvent.keyDown(document, { key: 'F9' })
      fireEvent.keyDown(document, { key: 'F9' })
    })

    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(1)

    // K2 (judgment-day ronda 1, CRITICAL): la invocación redundante de `confirmarYcobrar` no debe
    // alcanzar a cerrar el diálogo antes de que el POST real (todavía pendiente acá) resuelva —
    // sin `finalizandoDesdeDialogoRef`, el llamado redundante corría `setConfirmandoCobro(false)`
    // de inmediato (su propio `await cobrar()` resuelve rápido, sin llegar a la red, así que su
    // continuación queda lista en la cola de microtasks). Se le da chance de correr ANTES de
    // afirmar — sin este `await` a un microtask, la aserción corre en el mismo tick síncrono y
    // "pasaría" igual aunque el cierre prematuro estuviera en camino (falso negativo).
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('alertdialog', { name: '¿Finalizar venta?' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Finalizando…' })).toBeInTheDocument()

    await act(async () => {
      resolverCheckout(comprobanteEmitidoFixture())
      await Promise.resolve()
    })
    expect(await screen.findByText('Venta 0007-00000001')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('clic en "Finalizar (F9)" del diálogo cobra exactamente una vez', async () => {
    await armarVentaLista()

    fireEvent.keyDown(document, { key: 'F9' })
    const dialogo = within(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' }))

    await userEvent.click(dialogo.getByRole('button', { name: /Finalizar/ }))

    expect(await screen.findByText('Venta 0007-00000001')).toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(1)
  })

  it('F10 cierra el diálogo sin cobrar y devuelve el foco al importe', async () => {
    await armarVentaLista()
    const importe = screen.getByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    importe.focus()

    fireEvent.keyDown(document, { key: 'F9' })
    await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

    fireEvent.keyDown(document, { key: 'F10' })

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(0)
    expect(importe).toHaveFocus()
  })

  it('Escape cierra el diálogo sin cobrar y devuelve el foco al importe', async () => {
    await armarVentaLista()
    const importe = screen.getByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    importe.focus()

    fireEvent.keyDown(document, { key: 'F9' })
    await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(0)
    expect(importe).toHaveFocus()
  })

  it('clic en "Cancelar (F10)" cierra el diálogo sin cobrar y devuelve el foco al importe', async () => {
    await armarVentaLista()
    const importe = screen.getByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    importe.focus()

    fireEvent.keyDown(document, { key: 'F9' })
    const dialogo = within(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' }))

    await userEvent.click(dialogo.getByRole('button', { name: /Cancelar/ }))

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(0)
    expect(importe).toHaveFocus()
  })

  it('clic directo en "Cobrar" cobra de inmediato, sin pasar por el diálogo de confirmación', async () => {
    await armarVentaLista()

    await userEvent.click(screen.getByRole('button', { name: 'Cobrar' }))

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
    expect(await screen.findByText('Venta 0007-00000001')).toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(1)
  })

  it('F9 no hace nada con el carrito vacío (Cobrar deshabilitado por otro motivo)', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    fireEvent.keyDown(document, { key: 'F9' })

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('F9 no hace nada con el turno cerrado', async () => {
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/caja/turnos/abierto')) return Promise.resolve(null)
      return undefined
    })
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')

    fireEvent.keyDown(document, { key: 'F9' })

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('F9 no hace nada mientras el cobro ya está en curso', async () => {
    let resolverCheckout: (comprobante: ComprobanteEmitido) => void = () => {}
    const checkoutPendiente = new Promise<ComprobanteEmitido>((resolve) => {
      resolverCheckout = resolve
    })
    await armarVentaLista()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas') return checkoutPendiente
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cobrando…' })).toBeInTheDocument())

    fireEvent.keyDown(document, { key: 'F9' })

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
    expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(1)

    await act(async () => {
      resolverCheckout(comprobanteEmitidoFixture())
      await Promise.resolve()
    })
  })

  it('F9 no abre nada mientras el buscador de artículos está abierto', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.click(screen.getByRole('button', { name: 'Buscar artículo' }))
    await screen.findByRole('dialog', { name: 'Buscar artículo' })

    fireEvent.keyDown(document, { key: 'F9' })

    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Buscar artículo' })).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba (K1, judgment-day ronda 1, CRITICAL): el listener de F9 lee sus valores
   * SIEMPRE frescos vía `f9Ref` — no una closure vieja capturada la última vez que el efecto se
   * re-suscribió. Mutación aplicada manualmente: volver a cerrar el listener sobre `filasPago`
   * directamente (deps `[..., puedeCobrar]`, sin `f9Ref`) → este test pasa a rojo (enfoca la fila 1
   * vieja en vez de la fila 2 recién agregada). Revertido, vuelve a verde.
   */
  it('K1: agregar una fila de pago vacía después de que el listener de F9 quedó registrado — F9 sigue enfocando la fila correcta', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '50')

    // La fila 2 aparece con la propuesta de lo que falta, así que cubre el total; al vaciarla vuelve a no cubrirlo
    // y F9 tiene que apuntar a ella, no a la fila 1 con la que se registró el listener.
    await userEvent.click(screen.getByRole('button', { name: '+ Agregar medio de pago' }))
    const importeFila2 = document.getElementById('pos-fila-pago-importe-2')
    expect(importeFila2).not.toBeNull()
    // La fila nueva propone lo que falta ($ 50): se vacía para que siga sin cubrir el total.
    await userEvent.clear(importeFila2 as HTMLElement)

    fireEvent.keyDown(document, { key: 'F9' })

    expect(importeFila2).toHaveFocus()
    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('la primera fila propone el total y ese importe es el que se cobra (F9 abre el diálogo sin tipear)', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)

    expect(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)).toHaveValue('100,00')

    fireEvent.keyDown(document, { key: 'F9' })

    expect(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })).toBeInTheDocument()
  })

  it('una fila agregada con la anterior ya cargada propone lo que falta', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.clear(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`))
    await userEvent.type(screen.getByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '40')

    await userEvent.click(screen.getByRole('button', { name: '+ Agregar medio de pago' }))

    expect(document.getElementById('pos-fila-pago-importe-2')).toHaveValue('60,00')
  })

  it('K1: quitar una fila de pago no deja a F9 apuntando a una fila que ya no existe', async () => {
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '50')
    await userEvent.click(screen.getByRole('button', { name: '+ Agregar medio de pago' }))

    const botonesQuitar = screen.getAllByRole('button', { name: 'Quitar medio de pago' })
    await userEvent.click(botonesQuitar[botonesQuitar.length - 1])
    expect(document.getElementById('pos-fila-pago-importe-2')).toBeNull()

    fireEvent.keyDown(document, { key: 'F9' })

    expect(screen.getByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)).toHaveFocus()
    expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
  })

  it('K3: mientras el diálogo está abierto, Tab/Shift+Tab quedan atrapados entre sus dos botones', async () => {
    await armarVentaLista()
    fireEvent.keyDown(document, { key: 'F9' })
    const dialogo = await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })
    const finalizar = within(dialogo).getByRole('button', { name: /Finalizar/ })
    const cancelar = within(dialogo).getByRole('button', { name: /Cancelar/ })

    expect(cancelar).toHaveFocus()

    fireEvent.keyDown(dialogo, { key: 'Tab' })
    expect(finalizar).toHaveFocus()

    fireEvent.keyDown(dialogo, { key: 'Tab' })
    expect(cancelar).toHaveFocus()

    fireEvent.keyDown(dialogo, { key: 'Tab', shiftKey: true })
    expect(finalizar).toHaveFocus()
  })

  it('K3: mientras el diálogo está abierto, "Cerrar caja" queda inerte', async () => {
    await armarVentaLista()
    fireEvent.keyDown(document, { key: 'F9' })
    await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

    expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeDisabled()
  })

  it('K4: con la vista previa de precios fallida, el diálogo no inventa "$ 0,00" — muestra el aviso de total no disponible', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) return Promise.reject(new Error('falló la resolución'))
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture())
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await screen.findByText('No se pudo calcular la vista previa de precios. El total se confirma recién al cobrar.')

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText('Importe de Efectivo (fila 1)'), '500')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    fireEvent.keyDown(document, { key: 'F9' })

    const dialogo = within(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' }))
    expect(dialogo.getByText(/Total no disponible/)).toBeInTheDocument()
    expect(dialogo.queryByText(/^Total: /)).not.toBeInTheDocument()
    expect(dialogo.queryByText('$ 0,00')).not.toBeInTheDocument()
  })

  it('K5: los botones del diálogo exponen su atajo con aria-keyshortcuts', async () => {
    await armarVentaLista()
    fireEvent.keyDown(document, { key: 'F9' })
    const dialogo = within(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' }))

    expect(dialogo.getByRole('button', { name: /Finalizar/ })).toHaveAttribute('aria-keyshortcuts', 'F9')
    expect(dialogo.getByRole('button', { name: /Cancelar/ })).toHaveAttribute('aria-keyshortcuts', 'F10')
  })
})

describe('Pos — seam cajaDeEscritorio: Retirar y Cerrar caja por retiro (stage-pos-retiros-y-cierre-por-retiro, etapa 5)', () => {
  function cajaDeEscritorioFixture(): CajaDeEscritorio {
    return {
      contexto: { empresa: 'Almacén Demo', puntoVenta: 'PV 7 — Local Centro', cajero: 'jperez' },
      encolarImpresion: vi.fn(),
    }
  }

  function renderPosDeEscritorio(cajaDeEscritorio: CajaDeEscritorio) {
    return render(
      <MemoryRouter initialEntries={['/pos']}>
        <Routes>
          <Route path="/pos" element={<Pos cajaDeEscritorio={cajaDeEscritorio} />} />
        </Routes>
        <Toaster />
      </MemoryRouter>,
    )
  }

  async function entrarConTurnoAbierto(cajaDeEscritorio: CajaDeEscritorio) {
    renderPosDeEscritorio(cajaDeEscritorio)
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')
    await botonCerrarCajaHabilitado()
  }

  function resumenCierreFixture(sobrescribir: Partial<ResumenDeCierrePorRetiro> = {}): ResumenDeCierrePorRetiro {
    return {
      idTurnoCaja: turnoAbiertoFixture().id,
      puntoVenta: { id: 7, numero: 7, nombre: 'Local Centro' },
      fechaApertura: '2026-09-19T09:00:00-03:00',
      fechaCierre: '2026-09-19T18:00:00-03:00',
      vendedor: 'jperez',
      empleadoCierre: 'jperez',
      fondoInicial: 500,
      ventasPorMedio: [{ idMedioPago: 1, nombre: 'Efectivo', comportamiento: 'Efectivo', importe: 1000 }],
      totalVentas: 1000,
      totalDigitales: 0,
      totalEfectivo: 1000,
      ventasACuentaCorriente: 0,
      retiros: [],
      totalRetiros: 0,
      ventasEnEfectivoNetas: 1000,
      gastosEnEfectivo: 0,
      refuerzos: 0,
      diferencia: 0,
      ...sobrescribir,
    }
  }

  const RUTA_MOVIMIENTOS = `/caja/turnos/${turnoAbiertoFixture().id}/movimientos`
  const RUTA_CIERRE_POR_RETIRO = `/caja/turnos/${turnoAbiertoFixture().id}/cierre-por-retiro`
  const RUTA_RESUMEN_DE_CIERRE = `/caja/turnos/${turnoAbiertoFixture().id}/resumen-de-cierre`

  /** Mensaje real del servidor en el `409` (nombra qué dispositivo bloquea y por qué) y la copia
   * completa que la pantalla muestra: el mensaje tal cual + las TRES salidas reales (esperar la
   * rendición, revocar el dispositivo, o forzar acá con un supervisor). */
  const MENSAJE_DE_RENDICION_PENDIENTE = "No se puede cerrar el turno: el dispositivo 'Caja 2' tiene 3 venta(s) sin sincronizar (TX)."
  const COPIA_DE_RENDICION_PENDIENTE = `${MENSAJE_DE_RENDICION_PENDIENTE} Se destraba solo en cuanto ese dispositivo vuelva a rendir su cola; si no va a volver, un administrador puede revocarlo. Un supervisor también puede cerrar igual acá, con el motivo.`
  const NOMBRE_OVERRIDE = /Cerrar igual, sin la rendición del dispositivo/
  const ETIQUETA_MOTIVO = 'Motivo del cierre forzado (obligatorio)'

  describe('Retirar', () => {
    it('web (sin cajaDeEscritorio): "Retirar" no existe aunque el turno esté abierto', async () => {
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja abierta')

      expect(screen.queryByRole('button', { name: 'Retirar' })).not.toBeInTheDocument()
    })

    it('con el turno cerrado, "Retirar" tampoco aparece', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
      renderPosDeEscritorio(cajaDeEscritorioFixture())
      await esperarAlConsumidorFinal()
      await screen.findByText('Caja cerrada')

      expect(screen.queryByRole('button', { name: 'Retirar' })).not.toBeInTheDocument()
    })

    it('feliz: orden exacto — POST de auditoría → pulso de cajón → modal de monto → POST de retiro → ticket', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      const eventos: string[] = []
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          const { tipo } = cuerpo as { tipo: string }
          eventos.push(`POST movimientos:${tipo}`)
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      vi.mocked(cajaDeEscritorio.encolarImpresion).mockImplementation((descripcion) => {
        eventos.push(`imprime:${descripcion}`)
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(screen.getByRole('button', { name: 'Retirar' }))

      const modalApertura = within(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' }))
      await userEvent.click(modalApertura.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Monto retirado' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '5000')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

      expect(eventos).toEqual([
        'POST movimientos:AperturaCajon',
        'imprime:la apertura de cajón',
        'POST movimientos:Retiro',
        'imprime:el ticket de retiro',
      ])

      const cuerpoApertura = apiPostMock.mock.calls.find((c) => c[0] === RUTA_MOVIMIENTOS)?.[1] as {
        tipo: string
        importe: number
        motivo: string
      }
      expect(cuerpoApertura).toEqual({ tipo: 'AperturaCajon', importe: 0, motivo: 'Apertura de cajón para retiro' })

      const cuerpoRetiro = apiPostMock.mock.calls.filter((c) => c[0] === RUTA_MOVIMIENTOS)[1][1] as {
        tipo: string
        importe: number
        motivo: string
      }
      expect(cuerpoRetiro).toEqual({ tipo: 'Retiro', importe: 5000, motivo: 'Retiro de efectivo' })

      expect(vi.mocked(cajaDeEscritorio.encolarImpresion).mock.calls[0][1]).toEqual(pulsoDeCajon())

      const aviso = await screen.findByText('Retiro registrado.')
      expect(aviso.closest('.ws-toaster [role="status"]')).not.toBeNull()
      expect(document.body.querySelector('.alert-success')).toBeNull()
    })

    it('el POST de auditoría falla: NUNCA pulsa el cajón, muestra el error y no abre el modal de monto', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_MOVIMIENTOS) return Promise.reject(new ErrorApi(500, 'error', 'No se pudo registrar el movimiento.'))
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(screen.getByRole('button', { name: 'Retirar' }))
      const modalApertura = within(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' }))
      await userEvent.click(modalApertura.getByRole('button', { name: 'Sí' }))

      expect(await modalApertura.findByText('No se pudo registrar el movimiento.')).toBeInTheDocument()
      expect(cajaDeEscritorio.encolarImpresion).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog', { name: 'Monto retirado' })).not.toBeInTheDocument()
    })

    it('"No" del primer modal: no hace ningún POST ni encola nada', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(screen.getByRole('button', { name: 'Retirar' }))
      const modalApertura = within(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' }))
      await userEvent.click(modalApertura.getByRole('button', { name: 'No' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(apiPostMock.mock.calls.some((c) => c[0] === RUTA_MOVIMIENTOS)).toBe(false)
      expect(cajaDeEscritorio.encolarImpresion).not.toHaveBeenCalled()
    })

    describe('modal de monto (cajón ya abierto): no descartable', () => {
      function aperturaOk(extra?: (ruta: string, cuerpo: unknown) => Promise<unknown> | undefined) {
        apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
          if (ruta === RUTA_MOVIMIENTOS) {
            const propio = extra?.(ruta, cuerpo)
            if (propio) return propio
            return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
          }
          return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
        })
      }

      async function abrirModalDeMonto(cajaDeEscritorio: CajaDeEscritorio) {
        await entrarConTurnoAbierto(cajaDeEscritorio)
        await userEvent.click(screen.getByRole('button', { name: 'Retirar' }))
        const modalApertura = within(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' }))
        await userEvent.click(modalApertura.getByRole('button', { name: 'Sí' }))
        return within(await screen.findByRole('dialog', { name: 'Monto retirado' }))
      }

      it('no tiene × ni "Cancelar"; Escape y el click en el fondo no lo cierran y no se registra ningún Retiro', async () => {
        const cajaDeEscritorio = cajaDeEscritorioFixture()
        aperturaOk()

        const modalMonto = await abrirModalDeMonto(cajaDeEscritorio)

        expect(modalMonto.queryByRole('button', { name: 'Cerrar' })).not.toBeInTheDocument()
        expect(modalMonto.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument()

        fireEvent.keyDown(document, { key: 'Escape' })
        fireEvent.click(screen.getByRole('dialog', { name: 'Monto retirado' }))

        expect(screen.getByRole('dialog', { name: 'Monto retirado' })).toBeInTheDocument()
        expect(apiPostMock.mock.calls.filter((c) => c[0] === RUTA_MOVIMIENTOS)).toHaveLength(1)
        expect(cajaDeEscritorio.encolarImpresion).toHaveBeenCalledTimes(1)
      })

      it('se cierra recién cuando el Retiro se registra con éxito', async () => {
        const cajaDeEscritorio = cajaDeEscritorioFixture()
        aperturaOk()

        const modalMonto = await abrirModalDeMonto(cajaDeEscritorio)
        await userEvent.type(modalMonto.getByLabelText('Monto'), '1500')
        await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
        await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        expect(apiPostMock.mock.calls.filter((c) => c[0] === RUTA_MOVIMIENTOS)).toHaveLength(2)
      })

      it('si el POST del Retiro falla, el modal sigue abierto con el error, sigue sin poder descartarse y permite reintentar', async () => {
        const cajaDeEscritorio = cajaDeEscritorioFixture()
        let intentosDeRetiro = 0
        aperturaOk((_ruta, cuerpo) => {
          if ((cuerpo as { tipo: string }).tipo !== 'Retiro') return undefined
          intentosDeRetiro += 1
          return intentosDeRetiro === 1
            ? Promise.reject(new ErrorApi(500, 'error', 'No se pudo registrar el retiro.'))
            : undefined
        })

        const modalMonto = await abrirModalDeMonto(cajaDeEscritorio)
        await userEvent.type(modalMonto.getByLabelText('Monto'), '1500')
        await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
        await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

        expect(await modalMonto.findByText('No se pudo registrar el retiro.')).toBeInTheDocument()
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.getByRole('dialog', { name: 'Monto retirado' })).toBeInTheDocument()
        expect(modalMonto.queryByRole('button', { name: 'Cerrar' })).not.toBeInTheDocument()

        await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        expect(intentosDeRetiro).toBe(2)
      })
    })

    it('validación: "Confirmar" queda deshabilitado con el monto vacío o en 0', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockResolvedValue({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, tipo: 'AperturaCajon', importe: 0, motivo: 'x', idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(screen.getByRole('button', { name: 'Retirar' }))
      const modalApertura = within(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' }))
      await userEvent.click(modalApertura.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Monto retirado' }))
      expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeDisabled()

      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeDisabled()
    })

    /** react-async-state regla 9/11: guarda de reentrancia por `ref`, no por el estado del render —
     * dos clicks sincrónicos en "Sí" en el mismo tick no deben duplicar el POST de auditoría. */
    it('doble click en "Sí" en el mismo tick dispara un único POST de auditoría', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      let cantidadDePosts = 0
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          cantidadDePosts += 1
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, tipo: 'AperturaCajon', importe: 0, motivo: 'x', idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(screen.getByRole('button', { name: 'Retirar' }))
      const boton = (await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' })).querySelector(
        'button.btn-primary',
      ) as HTMLButtonElement

      fireEvent.click(boton)
      fireEvent.click(boton)

      await screen.findByRole('dialog', { name: 'Monto retirado' })
      expect(cantidadDePosts).toBe(1)
    })
  })

  describe('Cerrar caja por retiro', () => {
    it('feliz: header pasa a "Caja cerrada", nunca navega (sigue en la pantalla de venta), encola apertura + ticket de cierre', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      const resumen = resumenCierreFixture()
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumen)
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())

      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
      // Nunca navegó — sigue siendo la pantalla de venta (nunca "Cierre de turno …", el placeholder
      // de la ruta `/caja/cierre` clásica).
      expect(screen.queryByText(/Cierre de turno/)).not.toBeInTheDocument()

      expect(cajaDeEscritorio.encolarImpresion).toHaveBeenCalledTimes(2)
      expect(cajaDeEscritorio.encolarImpresion).toHaveBeenNthCalledWith(1, 'la apertura de cajón', pulsoDeCajon())
      expect(cajaDeEscritorio.encolarImpresion).toHaveBeenNthCalledWith(
        2,
        'el comprobante de cierre de turno',
        cierreDeTurno(resumen, cajaDeEscritorio.contexto),
      )

      const cuerpoCierre = apiPostMock.mock.calls.find((c) => c[0] === RUTA_CIERRE_POR_RETIRO)?.[1]
      expect(cuerpoCierre).toEqual({ importeRetirado: 0, observaciones: null })

      // judgment-day ronda 1 (FIX 2a, BLOCKER): el cierre de turno exitoso también tiene que
      // soltar el bearer EN MEMORIA (`entornoTauri.ts`) — sin esto, el próximo cajero heredaría
      // la sesión de éste (ver `cierreConfirmado`, `Pos.tsx`).
      expect(tokenDeSesionBearerActual()).toBeNull()
    })

    /**
     * judgment-day ronda 1 (FIX 2a, BLOCKER) + FIX 6: prueba dedicada (independiente del test
     * "feliz" de arriba) para dejar la mutación clara y aislada.
     *
     * Mutación probada a mano: comentando la línea `establecerTokenDeSesionBearer(null)` de
     * `cierreConfirmado` (`Pos.tsx`), este test pasa de VERDE a ROJO
     * (`tokenDeSesionBearerActual()` sigue devolviendo `'token-de-cajero-vivo'` después del
     * cierre) — restaurada la línea, vuelve a VERDE.
     */
    it('cerrar caja por retiro limpia el bearer EN MEMORIA del cajero que cerró, no solo la sesión persistida en disco', async () => {
      establecerTokenDeSesionBearer('token-de-cajero-vivo')
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumenCierreFixture())
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))
      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      await screen.findByText('Caja cerrada')
      expect(tokenDeSesionBearerActual()).toBeNull()
    })

    it('cancelar el modal de monto: el turno sigue abierto', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) =>
        ruta === RUTA_MOVIMIENTOS
          ? Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
          : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.click(modalMonto.getByRole('button', { name: 'Cancelar' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
      expect(apiPostMock.mock.calls.some((c) => c[0] === RUTA_CIERRE_POR_RETIRO)).toBe(false)
    })

    it('doble click en "Confirmar" dispara un único POST de cierre por retiro', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      let cantidadDeCierres = 0
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          cantidadDeCierres += 1
          return Promise.resolve(resumenCierreFixture())
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      const boton = modalMonto.getByRole('button', { name: 'Confirmar' })
      fireEvent.click(boton)
      fireEvent.click(boton)

      await waitFor(() => expect(screen.getByText('Caja cerrada')).toBeInTheDocument())
      expect(cantidadDeCierres).toBe(1)
    })

    /**
     * Cláusula bajo prueba: un `409 rendicion_de_dispositivo_pendiente` NO es un resultado
     * incierto. La guarda del servidor mira TODOS los dispositivos del punto de venta (no solo el
     * de esta máquina, que `irACerrarCaja` ya chequeó contra su propio almacén local), así que su
     * mensaje —que nombra cuál bloquea— se muestra tal cual, el turno sigue abierto y "Confirmar"
     * sigue disponible para reintentar cuando el otro dispositivo sincronice.
     */
    it('409 rendicion_de_dispositivo_pendiente: muestra el mensaje del servidor, deja el turno abierto y no entra en modo incierto', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          return Promise.reject(new ErrorApi(409, 'rendicion_de_dispositivo_pendiente', MENSAJE_DE_RENDICION_PENDIENTE))
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      expect(await modalMonto.findByText(COPIA_DE_RENDICION_PENDIENTE)).toBeInTheDocument()
      // Nunca el camino del 503: no hay "Reintentar", y "Confirmar" vuelve a estar disponible.
      expect(modalMonto.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
      expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled()
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
      // El cierre no sucedió: nunca se encoló el comprobante de cierre.
      expect(vi.mocked(cajaDeEscritorio.encolarImpresion).mock.calls.map((c) => c[0])).not.toContain(
        'el comprobante de cierre de turno',
      )
    })

    /**
     * Cláusula bajo prueba: un 503 `resultado_incierto` (o una falla de red) NUNCA vuelve a
     * postear `cerrarPorRetiro` — "Reintentar" solo consulta `obtenerResumenDeCierre`
     * (idempotente). Con un resumen disponible, el cierre SÍ sucedió: se completa igual que un
     * 2xx directo.
     */
    it('503 resultado_incierto: "Reintentar" consulta el resumen — si existe, completa el cierre SIN volver a postear', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      const resumen = resumenCierreFixture()
      let cantidadDeCierres = 0
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          cantidadDeCierres += 1
          return Promise.reject(new ErrorApi(503, 'resultado_incierto', 'No se pudo confirmar el resultado.'))
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/caja/turnos/abierto')) return Promise.resolve(turnoAbiertoFixture())
        if (ruta === RUTA_RESUMEN_DE_CIERRE) return Promise.resolve(resumen)
        return undefined
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      const dialogoIncierto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.click(await dialogoIncierto.findByRole('button', { name: 'Reintentar' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
      expect(cantidadDeCierres).toBe(1)
      expect(cajaDeEscritorio.encolarImpresion).toHaveBeenCalledWith(
        'el comprobante de cierre de turno',
        cierreDeTurno(resumen, cajaDeEscritorio.contexto),
      )
    })

    it('503 resultado_incierto seguido de 409 turno_no_cerrado: el cierre NO sucedió — sale del modo incierto y permite reintentar', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      let cantidadDeCierres = 0
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          cantidadDeCierres += 1
          return Promise.reject(new ErrorApi(503, 'resultado_incierto', 'No se pudo confirmar el resultado.'))
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/caja/turnos/abierto')) return Promise.resolve(turnoAbiertoFixture())
        if (ruta === RUTA_RESUMEN_DE_CIERRE) return Promise.reject(new ErrorApi(409, 'turno_no_cerrado', 'El turno sigue abierto.'))
        return undefined
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      const dialogoIncierto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.click(await dialogoIncierto.findByRole('button', { name: 'Reintentar' }))

      // Vuelve a mostrar el campo de monto y "Confirmar" (salió del modo incierto) — el turno
      // sigue abierto, nunca se completó el cierre.
      const dialogoRecuperado = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await screen.findByText('El cierre no se confirmó — el turno sigue abierto. Podés reintentar.')
      expect(dialogoRecuperado.getByRole('button', { name: 'Confirmar' })).toBeInTheDocument()
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
      expect(cantidadDeCierres).toBe(1)

      // Un reintento explícito desde acá SÍ puede volver a postear — es una confirmación nueva.
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.resolve(resumenCierreFixture())
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      await userEvent.type(dialogoRecuperado.getByLabelText('Monto'), '0')
      await waitFor(() => expect(dialogoRecuperado.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(dialogoRecuperado.getByRole('button', { name: 'Confirmar' }))

      expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
    })

    /**
     * judgment-day ronda 0 (JD-E5b-1, CRITICAL): mientras el resultado del cierre es incierto
     * (503 `resultado_incierto`), el modal "Efectivo a retirar" es la ÚNICA fuente de verdad
     * pendiente de resolver — descartarlo con Escape, un click en el fondo o la "×" saltearía la
     * reconciliación: si el cierre YA sucedió del lado del servidor, el comprobante nunca se
     * imprime y el header sigue mintiendo "Caja abierta". La ÚNICA salida es "Reintentar".
     *
     * Evidencia de mutación (mutation-proof-tests regla 2): quitando temporalmente
     * `|| cierreIncierto` del `ocupado` del `Modal` en `Pos.tsx`, este test pasó a FALLAR (el
     * modal se cerraba con Escape); restaurado, vuelve a pasar.
     */
    it('mientras el cierre es incierto (503), el modal NO se puede descartar — ni Escape, ni el fondo, ni la "×" — la única salida es "Reintentar"', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      let cantidadDeCierres = 0
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          cantidadDeCierres += 1
          return Promise.reject(new ErrorApi(503, 'resultado_incierto', 'No se pudo confirmar el resultado.'))
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      const dialogo = await screen.findByRole('dialog', { name: 'Efectivo a retirar' })
      await within(dialogo).findByRole('button', { name: 'Reintentar' })
      expect(cantidadDeCierres).toBe(1)

      // La "×": queda deshabilitada (Modal.tsx: `disabled={ocupado}`), un click no hace nada.
      const botonCerrar = within(dialogo).getByRole('button', { name: 'Cerrar' })
      expect(botonCerrar).toBeDisabled()
      await userEvent.click(botonCerrar)
      expect(await screen.findByRole('dialog', { name: 'Efectivo a retirar' })).toBeInTheDocument()

      // Escape: `Modal.tsx` lo ignora mientras `ocupado`.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Efectivo a retirar' })).toBeInTheDocument()

      // Click en el fondo (el propio contenedor `role="dialog"`, nunca en su contenido interno —
      // `Modal.alHacerClickEnElFondo` solo actúa cuando `evento.target === evento.currentTarget`).
      fireEvent.click(dialogo)
      expect(screen.getByRole('dialog', { name: 'Efectivo a retirar' })).toBeInTheDocument()

      // Nada de esto reseteó el flujo ni volvió a postear el cierre.
      expect(cantidadDeCierres).toBe(1)
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
      expect(cajaDeEscritorio.encolarImpresion).not.toHaveBeenCalledWith(
        'el comprobante de cierre de turno',
        expect.anything(),
      )
    })

    /**
     * judgment-day ronda 0 (JD-E5b-1, CRITICAL, segunda parte): tras resolver el modo incierto con
     * un `409 turno_no_cerrado` (el cierre NO sucedió), "Cancelar" tiene que volver a funcionar —
     * y `cierreIncierto` no puede quedar pegado en `true`: un "Cerrar caja" fresco después tiene
     * que volver a mostrar el campo de monto, nunca quedarse mostrando solo "Reintentar" de un
     * intento anterior ya resuelto.
     */
    it('tras Reintentar → 409 turno_no_cerrado, "Cancelar" funciona y un "Cerrar caja" fresco vuelve a mostrar el campo de monto', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) return Promise.reject(new ErrorApi(503, 'resultado_incierto', 'No se pudo confirmar el resultado.'))
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/caja/turnos/abierto')) return Promise.resolve(turnoAbiertoFixture())
        if (ruta === RUTA_RESUMEN_DE_CIERRE) return Promise.reject(new ErrorApi(409, 'turno_no_cerrado', 'El turno sigue abierto.'))
        return undefined
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      let modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      let modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      const dialogoIncierto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.click(await dialogoIncierto.findByRole('button', { name: 'Reintentar' }))

      const dialogoRecuperado = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await screen.findByText('El cierre no se confirmó — el turno sigue abierto. Podés reintentar.')

      // "Cancelar" ya funciona de nuevo (el modo incierto quedó resuelto por el 409).
      await userEvent.click(dialogoRecuperado.getByRole('button', { name: 'Cancelar' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()

      // Un "Cerrar caja" fresco vuelve a mostrar el campo de monto normal — `cierreIncierto` no
      // quedó pegado en `true` del intento anterior.
      await userEvent.click(await botonCerrarCajaHabilitado())
      modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      expect(modalMonto.getByLabelText('Monto')).toBeInTheDocument()
      expect(modalMonto.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument()
      expect(modalMonto.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    })
  })

  /**
   * Override supervisado de la guarda de rendición, EN ESTA PANTALLA: `cierre-por-retiro` es el
   * único camino de cierre del POS de escritorio (el shell no monta `CierreDeCaja`, y ese cierre
   * clásico es otro modo contable: deriva arqueos de conteos declarados y no inserta el `Retiro` de
   * cierre), así que sin este bloque un cierre bloqueado por la guarda no tenía salida ninguna.
   */
  describe('Cerrar caja por retiro — override supervisado de la rendición', () => {
    /** Deja el flujo en el paso "monto" con un monto válido tipeado y el POST de cierre ya
     * rechazado por rendición pendiente — el estado en el que el override se revela. */
    async function intentarCierreYRecibirElRechazo(cajaDeEscritorio: CajaDeEscritorio) {
      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))
      expect(await modalMonto.findByText(COPIA_DE_RENDICION_PENDIENTE)).toBeInTheDocument()
      return modalMonto
    }

    /** Primer POST de cierre rechazado por rendición pendiente; del segundo en adelante, `despues`. */
    function mockearCierreQueRechazaUnaVez(despues: () => Promise<unknown>) {
      let rechazar = true
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          if (rechazar) {
            rechazar = false
            return Promise.reject(new ErrorApi(409, 'rendicion_de_dispositivo_pendiente', MENSAJE_DE_RENDICION_PENDIENTE))
          }
          return despues()
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
    }

    function cuerposDeCierre() {
      return apiPostMock.mock.calls.filter((c) => c[0] === RUTA_CIERRE_POR_RETIRO).map((c) => c[1])
    }

    it('el override no existe antes del rechazo y se revela recién con el 409', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      mockearCierreQueRechazaUnaVez(() => Promise.resolve(resumenCierreFixture()))

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      // Nunca un control visible por defecto.
      expect(modalMonto.queryByRole('checkbox', { name: NOMBRE_OVERRIDE })).not.toBeInTheDocument()

      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      expect(await modalMonto.findByText(COPIA_DE_RENDICION_PENDIENTE)).toBeInTheDocument()
      expect(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE })).toBeInTheDocument()
      expect(modalMonto.getByLabelText(ETIQUETA_MOTIVO)).toBeInTheDocument()
    })

    /**
     * Cláusula bajo prueba: el ternario `forzarSinRendicion ? { ...base, forzarSinRendicion: true,
     * motivoSinRendicion } : base` de `confirmarCierrePorRetiro` — los dos campos viajan JUNTOS o
     * no viajan (un motivo sin el flag es `400 motivo_sin_forzado`, forzar sin motivo es `400
     * motivo_requerido`). Los dos cuerpos se comparan con `toEqual`, así que un campo de más en el
     * primero o de menos en el segundo falla.
     */
    it('forzar manda forzarSinRendicion + motivoSinRendicion (trimeado); el intento anterior no mandó ninguno de los dos', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      const resumen = resumenCierreFixture()
      mockearCierreQueRechazaUnaVez(() => Promise.resolve(resumen))

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorio)

      await userEvent.click(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE }))
      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), '  Caja 2 se quedó sin señal  ')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
      expect(cuerposDeCierre()).toEqual([
        { importeRetirado: 0, observaciones: null },
        { importeRetirado: 0, observaciones: null, forzarSinRendicion: true, motivoSinRendicion: 'Caja 2 se quedó sin señal' },
      ])
      // Un cierre forzado sigue siendo un cierre: imprime su comprobante como cualquier otro.
      expect(cajaDeEscritorio.encolarImpresion).toHaveBeenCalledWith(
        'el comprobante de cierre de turno',
        cierreDeTurno(resumen, cajaDeEscritorio.contexto),
      )
    })

    /** Cláusula bajo prueba: el conjunto `(forzarSinRendicion && !motivoDeForzadoCompleto)` de
     * `cierrePorRetiroBloqueado` — un motivo en blanco no alcanza (el servidor lo rechazaría con
     * `400 motivo_requerido`), y el `disabled` es lo que lo enforcea de verdad. */
    it('con el override marcado y el motivo vacío o en blanco, "Confirmar" queda deshabilitado', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      mockearCierreQueRechazaUnaVez(() => Promise.resolve(resumenCierreFixture()))

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorio)

      await userEvent.click(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE }))
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeDisabled())

      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), '   ')
      expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeDisabled()

      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), 'motivo real')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())

      // Un solo POST hasta acá: el rechazado. El forzado nunca salió con el motivo en blanco.
      expect(cuerposDeCierre()).toHaveLength(1)
    })

    /** react-async-state regla 9/11: un cierre es irreversible y un forzado escribe además su fila
     * de auditoría por cada POST, así que un doble submit es el peor defecto posible. Cláusula bajo
     * prueba: `if (cerrandoPorRetiroRef.current) return` — dos `click()` SINCRÓNICOS dentro de un
     * mismo `act`, porque `fireEvent`/`userEvent` dejan a React re-renderizar el `disabled` entre
     * uno y otro y tapan la guarda por `ref`, la única que sobrevive a un doble click del mismo
     * tick. */
    it('doble click en el cierre forzado dispara exactamente un POST', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      let resolverCierre: (r: ResumenDeCierrePorRetiro) => void = () => {}
      const cierrePendiente = new Promise<ResumenDeCierrePorRetiro>((resolve) => {
        resolverCierre = resolve
      })
      mockearCierreQueRechazaUnaVez(() => cierrePendiente)

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorio)

      await userEvent.click(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE }))
      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), 'motivo real')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())

      const boton = modalMonto.getByRole('button', { name: 'Confirmar' })
      await act(async () => {
        boton.click()
        boton.click()
      })

      // Dos POST en total: el rechazado de antes + exactamente UNO forzado.
      expect(cuerposDeCierre()).toHaveLength(2)
      // Ventana completa inerte mientras el cierre está en vuelo (regla 5).
      expect(modalMonto.getByRole('button', { name: 'Cerrando…' })).toBeDisabled()
      expect(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE })).toBeDisabled()
      expect(modalMonto.getByLabelText(ETIQUETA_MOTIVO)).toBeDisabled()
      expect(modalMonto.getByLabelText('Monto')).toBeDisabled()

      await act(async () => {
        resolverCierre(resumenCierreFixture())
        await Promise.resolve()
      })
    })

    it('un 403 prohibido al forzar dice que hace falta un supervisor y no cierra el turno', async () => {
      usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor', usuario: 'jperez' })
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      mockearCierreQueRechazaUnaVez(() =>
        Promise.reject(new ErrorApi(403, 'prohibido', 'Forzar el cierre sin rendición requiere un supervisor.')),
      )

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorio)

      // El rol del cliente no esconde el control: el 403 tiene que ser alcanzable.
      expect(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE })).toBeEnabled()
      await userEvent.click(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE }))
      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), 'motivo real')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      expect(
        await modalMonto.findByText(
          'Solo un supervisor o un administrador puede cerrar el turno sin la rendición del dispositivo.',
        ),
      ).toBeInTheDocument()
      expect(screen.getByText('Caja abierta')).toBeInTheDocument()
      expect(vi.mocked(cajaDeEscritorio.encolarImpresion).mock.calls.map((c) => c[0])).not.toContain(
        'el comprobante de cierre de turno',
      )
    })

    /**
     * Cláusula bajo prueba: el conjunto `e.codigo === 'prohibido'` de la rama de rol. Un 403 con
     * OTRO código mientras se fuerza (sesión degradada, alcance de tenant, `OperacionDePos`) tiene
     * otra causa: se muestra el mensaje real del servidor, nunca el de "hace falta un supervisor",
     * que ocultaría el motivo verdadero.
     */
    it('un 403 con otro código mientras se fuerza muestra el mensaje real del servidor', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      mockearCierreQueRechazaUnaVez(() =>
        Promise.reject(new ErrorApi(403, 'punto_venta_fuera_de_alcance', 'El punto de venta no está en tu alcance.')),
      )

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorio)

      await userEvent.click(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE }))
      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), 'motivo real')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      expect(await modalMonto.findByText('El punto de venta no está en tu alcance.')).toBeInTheDocument()
      expect(
        modalMonto.queryByText('Solo un supervisor o un administrador puede cerrar el turno sin la rendición del dispositivo.'),
      ).not.toBeInTheDocument()
      // Tampoco el camino del 503: un 403 es un rechazo confirmado, el cierre NO sucedió.
      expect(modalMonto.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    })

    /**
     * Cláusula bajo prueba: el conjunto `forzarSinRendicion` de la misma rama. Un 403 `prohibido`
     * en un cierre que NO pidió forzar nada (el primer intento) no tiene nada que ver con el rol
     * del override: se muestra el mensaje real del servidor.
     */
    it('un 403 prohibido SIN forzar muestra el mensaje real del servidor y no revela el override', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_MOVIMIENTOS) {
          return Promise.resolve({ id: 1, idTurnoCaja: turnoAbiertoFixture().id, ...(cuerpo as object), idEmpleado: 3, creadoEl: '2026-09-19T12:00:00Z' })
        }
        if (ruta === RUTA_CIERRE_POR_RETIRO) {
          return Promise.reject(new ErrorApi(403, 'prohibido', 'Tu sesión ya no puede operar esta caja.'))
        }
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })

      await entrarConTurnoAbierto(cajaDeEscritorio)
      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalMonto = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      await userEvent.type(modalMonto.getByLabelText('Monto'), '0')
      await waitFor(() => expect(modalMonto.getByRole('button', { name: 'Confirmar' })).toBeEnabled())
      await userEvent.click(modalMonto.getByRole('button', { name: 'Confirmar' }))

      expect(await modalMonto.findByText('Tu sesión ya no puede operar esta caja.')).toBeInTheDocument()
      expect(
        modalMonto.queryByText('Solo un supervisor o un administrador puede cerrar el turno sin la rendición del dispositivo.'),
      ).not.toBeInTheDocument()
      // Este rechazo no es la guarda de rendición: el override sigue sin existir.
      expect(modalMonto.queryByRole('checkbox', { name: NOMBRE_OVERRIDE })).not.toBeInTheDocument()
    })

    /** Cláusula bajo prueba: `esSupervisorOAdmin` — el aviso de rol es SOLO copia (el control queda
     * operable igual, ver el test del 403), y depende del rol del usuario de la sesión. */
    const AVISO_DE_ROL =
      'Con tu rol el servidor va a rechazar el cierre forzado: pedile a un supervisor o a un administrador que lo haga.'

    it('con rol vendedor avisa que el servidor va a rechazar el forzado', async () => {
      usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor', usuario: 'jperez' })
      mockearCierreQueRechazaUnaVez(() => Promise.resolve(resumenCierreFixture()))

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorioFixture())
      expect(modalMonto.getByText(AVISO_DE_ROL)).toBeInTheDocument()
    })

    it('con rol supervisor no aparece ese aviso', async () => {
      usuarioActual = usuarioFixture()
      mockearCierreQueRechazaUnaVez(() => Promise.resolve(resumenCierreFixture()))

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorioFixture())
      expect(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE })).toBeInTheDocument()
      expect(modalMonto.queryByText(AVISO_DE_ROL)).not.toBeInTheDocument()
    })

    /** Un "Cerrar caja" fresco no hereda el override de un intento anterior ya abandonado: el
     * rechazo que lo reveló era de ESE intento (`reiniciarOverrideDeRendicion`). */
    it('tras cancelar, un "Cerrar caja" fresco vuelve a arrancar sin el override a la vista', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      mockearCierreQueRechazaUnaVez(() => Promise.resolve(resumenCierreFixture()))

      const modalMonto = await intentarCierreYRecibirElRechazo(cajaDeEscritorio)
      await userEvent.click(modalMonto.getByRole('checkbox', { name: NOMBRE_OVERRIDE }))
      await userEvent.type(modalMonto.getByLabelText(ETIQUETA_MOTIVO), 'motivo real')
      await userEvent.click(modalMonto.getByRole('button', { name: 'Cancelar' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

      await userEvent.click(await botonCerrarCajaHabilitado())
      const modalConfirmar = within(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' }))
      await userEvent.click(modalConfirmar.getByRole('button', { name: 'Sí' }))

      const modalFresco = within(await screen.findByRole('dialog', { name: 'Efectivo a retirar' }))
      expect(modalFresco.queryByRole('checkbox', { name: NOMBRE_OVERRIDE })).not.toBeInTheDocument()
      expect(modalFresco.queryByLabelText(ETIQUETA_MOTIVO)).not.toBeInTheDocument()
    })
  })

  /**
   * "Retirar" y "Cerrar caja" son excluyentes: los dos abren el cajón (POST `AperturaCajon` + su
   * pulso) y el cajero los vive como UNA sola acción, así que los dos modales nunca pueden quedar
   * apilados. Cláusulas bajo prueba: el derivado compartido `controlesDeCajaInertes` en el
   * `disabled` de AMBOS botones hermanos, la guarda `if (verificandoCierreRef.current) return` de
   * `abrirRetiro` y la guarda `if (pasoRetiroRef.current !== null) return` de `irACerrarCaja`.
   */
  describe('"Retirar" y "Cerrar caja" son excluyentes', () => {
    it('mientras "Cerrar caja" verifica el turno, los dos botones quedan deshabilitados', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      await entrarConTurnoAbierto(cajaDeEscritorio)

      let resolverConsulta: (t: TurnoResumen | null) => void = () => {}
      const consultaPendiente = new Promise<TurnoResumen | null>((resolve) => {
        resolverConsulta = resolve
      })
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? consultaPendiente : undefined))

      await userEvent.click(await botonCerrarCajaHabilitado())

      // Con la consulta en vuelo `pasoCierre` sigue en `null`: sin el derivado compartido,
      // `pantallaCobroInerte` por sí solo dejaría "Retirar" habilitado en plena verificación.
      expect(screen.getByRole('button', { name: 'Retirar' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Verificando…' })).toBeDisabled()

      await act(async () => {
        resolverConsulta(turnoAbiertoFixture())
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' })).toBeInTheDocument()
      expect(screen.queryAllByRole('dialog')).toHaveLength(1)
      expect(screen.queryByRole('dialog', { name: '¿Querés retirar efectivo?' })).not.toBeInTheDocument()
    })

    it('clic en "Cerrar caja" y en "Retirar" en el mismo tick: solo se abre el flujo de cierre', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      await entrarConTurnoAbierto(cajaDeEscritorio)

      let resolverConsulta: (t: TurnoResumen | null) => void = () => {}
      const consultaPendiente = new Promise<TurnoResumen | null>((resolve) => {
        resolverConsulta = resolve
      })
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? consultaPendiente : undefined))

      // `.click()` nativo sobre los dos nodos dentro de UN solo `act`: no se intercala ningún
      // re-render, así que el `disabled` todavía no llegó al DOM y solo la guarda de `ref` decide.
      const botonCerrar = await botonCerrarCajaHabilitado()
      const botonRetirar = screen.getByRole('button', { name: 'Retirar' })
      await act(async () => {
        botonCerrar.click()
        botonRetirar.click()
      })

      expect(screen.queryByRole('dialog', { name: '¿Querés retirar efectivo?' })).not.toBeInTheDocument()

      await act(async () => {
        resolverConsulta(turnoAbiertoFixture())
        await Promise.resolve()
        await Promise.resolve()
      })

      // Un solo flujo en pantalla: nunca los dos modales apilados (dos POST `AperturaCajon` y dos
      // pulsos de cajón para lo que el cajero vivió como una sola acción).
      expect(await screen.findByRole('dialog', { name: '¿Querés cerrar el turno?' })).toBeInTheDocument()
      expect(screen.queryAllByRole('dialog')).toHaveLength(1)
      expect(apiPostMock.mock.calls.filter((c) => c[0] === RUTA_MOVIMIENTOS)).toHaveLength(0)
      expect(cajaDeEscritorio.encolarImpresion).not.toHaveBeenCalled()
    })

    it('clic en "Retirar" y en "Cerrar caja" en el mismo tick: solo se abre el flujo de retiro', async () => {
      const cajaDeEscritorio = cajaDeEscritorioFixture()
      let consultasDeTurnoAbierto = 0
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/caja/turnos/abierto')) return undefined
        consultasDeTurnoAbierto += 1
        return Promise.resolve<TurnoResumen>(turnoAbiertoFixture())
      })
      await entrarConTurnoAbierto(cajaDeEscritorio)
      const consultasDelMontaje = consultasDeTurnoAbierto

      const botonRetirar = screen.getByRole('button', { name: 'Retirar' })
      const botonCerrar = await botonCerrarCajaHabilitado()
      await act(async () => {
        botonRetirar.click()
        botonCerrar.click()
      })

      expect(await screen.findByRole('dialog', { name: '¿Querés retirar efectivo?' })).toBeInTheDocument()
      expect(screen.queryAllByRole('dialog')).toHaveLength(1)
      expect(screen.queryByRole('dialog', { name: '¿Querés cerrar el turno?' })).not.toBeInTheDocument()
      // "Cerrar caja" ni siquiera llegó a consultar el turno: la guarda corta antes del `await`.
      expect(consultasDeTurnoAbierto).toBe(consultasDelMontaje)
    })
  })
})

/** Ajuste manual por línea: la columna "Ajuste %" tiene un input con signo por fila (negativo =
 * descuento, positivo = recargo) que compromete al perder el foco o con Enter. */
async function armarCarritoConCocaCola() {
  renderPos()
  await esperarAlConsumidorFinal()
  await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
  await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  await screen.findByText('Coca Cola 1L')
  // El dato (el total resuelto), no el elemento: la fila existe antes de que llegue el precio.
  await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
}

/** El select "Medio de pago" se renderiza deshabilitado hasta que llega `/catalogos/medios-pago`
 * (`medios === null`): esperar a que se habilite es esperar al DATO y no al elemento, que existe
 * desde el primer render (web-test-data-gates, variante 1). */
async function esperarMediosDePago() {
  const selector = await screen.findByLabelText('Medio de pago')
  await waitFor(() => expect(selector).toBeEnabled())
}

function campoDeAjuste() {
  return screen.getByRole('textbox', { name: 'Ajuste % de Coca Cola 1L' })
}

/** Tipea el porcentaje con signo y sale del campo (el blur lo compromete). */
async function aplicarAjusteManual(porcentaje: string) {
  const campo = campoDeAjuste()
  await userEvent.clear(campo)
  if (porcentaje !== '') await userEvent.type(campo, porcentaje)
  await userEvent.tab()
}

function panelDatosDeLaVenta(): HTMLElement {
  return screen.getByText('Datos de la venta').closest('.box') as HTMLElement
}

function llamadasAResolver() {
  return apiPostMock.mock.calls.filter((llamada) => llamada[0] === RUTA_RESOLVER_DEL_CARRITO)
}

describe('Pos — ajuste manual por línea', () => {
  it('un descuento manual (porcentaje negativo) baja el total de la línea y el total previo, se ve en un badge y en el panel de totales, y no vuelve a resolver precios', async () => {
    await armarCarritoConCocaCola()
    const resolucionesAntes = llamadasAResolver().length

    await aplicarAjusteManual('-10')

    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
    const fila = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
    expect(within(fila).getByText('Desc. manual 10% -$ 10,00')).toBeInTheDocument()
    expect(within(fila).getByText('$ 90,00')).toBeInTheDocument()
    expect(campoDeAjuste()).toHaveValue('-10')
    const panel = within(panelDatosDeLaVenta())
    expect(panel.getByText('Desc. manual')).toBeInTheDocument()
    expect(panel.getByText('-$ 10,00')).toBeInTheDocument()
    expect(panel.queryByText('Recargo')).not.toBeInTheDocument()

    // Fijar un ajuste cambia `lineas` pero no lo que se resuelve: ni otra llamada ni "Calculando…".
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 30))
    })
    expect(llamadasAResolver()).toHaveLength(resolucionesAntes)
    expect(screen.queryByText('Calculando…')).not.toBeInTheDocument()
  })

  it('un recargo manual (porcentaje positivo) sube el total y se muestra aparte, con su propio rótulo', async () => {
    await armarCarritoConCocaCola()

    await aplicarAjusteManual('15')

    await waitFor(() => expect(screen.getByText('$ 115,00', { selector: 'strong' })).toBeInTheDocument())
    const fila = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
    expect(within(fila).getByText('Recargo 15% +$ 15,00')).toBeInTheDocument()
    expect(campoDeAjuste()).toHaveValue('15')
    const panel = within(panelDatosDeLaVenta())
    expect(panel.getByText('Recargo')).toBeInTheDocument()
    expect(panel.getByText('+$ 15,00')).toBeInTheDocument()
    expect(panel.queryByText('Desc. manual')).not.toBeInTheDocument()
  })

  it('el input arranca vacío, acepta "+" y coma o punto decimal, y muestra el porcentaje comprometido con signo (el recargo sin "+")', async () => {
    await armarCarritoConCocaCola()
    expect(campoDeAjuste()).toHaveValue('')

    await aplicarAjusteManual('+12,5')

    await waitFor(() => expect(screen.getByText('$ 113,00', { selector: 'strong' })).toBeInTheDocument())
    expect(campoDeAjuste()).toHaveValue('12,5')
    expect(screen.getByText('Recargo 12,5% +$ 13,00')).toBeInTheDocument()

    await aplicarAjusteManual('-0.5')
    await waitFor(() => expect(screen.getByText('$ 99,00', { selector: 'strong' })).toBeInTheDocument())
    expect(campoDeAjuste()).toHaveValue('-0,5')
  })

  it('un texto inválido marca el campo con el motivo, no toca el carrito y se conserva (con aviso para cobrar) hasta corregirlo o descartarlo', async () => {
    await armarCarritoConCocaCola()
    const campo = campoDeAjuste()
    const MENSAJE_DE_FORMATO =
      'Ingresá el porcentaje con hasta 2 decimales: negativo para descuento, positivo para recargo (por ejemplo -10 o 12,5).'

    await userEvent.type(campo, '10,555')
    expect(campo).toHaveClass('is-invalid')
    expect(campo).toHaveAttribute('aria-invalid', 'true')
    expect(campo).toHaveAttribute('title', MENSAJE_DE_FORMATO)

    await userEvent.tab()
    expect(campo).toHaveValue('10,555')
    expect(campo).toHaveClass('is-invalid')
    expect(screen.getByText('Confirmá (Enter) o descartá (Esc) el ajuste antes de cobrar.')).toBeInTheDocument()

    await userEvent.clear(campo)
    await userEvent.type(campo, '101')
    expect(campo).toHaveAttribute('title', 'El porcentaje debe estar entre -100 y 100.')
    await userEvent.clear(campo)
    await userEvent.type(campo, '--5')
    expect(campo).toHaveAttribute('title', MENSAJE_DE_FORMATO)
    await userEvent.clear(campo)
    await userEvent.type(campo, 'abc')
    expect(campo).toHaveClass('is-invalid')

    // Nada de lo anterior llegó al carrito.
    expect(screen.queryByText(/Desc\. manual|Recargo \d/)).not.toBeInTheDocument()
    expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument()

    await userEvent.clear(campo)
    await userEvent.type(campo, '-12,5')
    expect(campo).not.toHaveClass('is-invalid')
    expect(campo).not.toHaveAttribute('aria-invalid')
    await userEvent.tab()
    await waitFor(() => expect(screen.getByText('$ 87,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.getByText('Desc. manual 12,5% -$ 13,00')).toBeInTheDocument()
    expect(screen.queryByText('Confirmá (Enter) o descartá (Esc) el ajuste antes de cobrar.')).not.toBeInTheDocument()
  })

  it('un texto inválido sobre una línea con ajuste deja el ajuste comprometido como estaba', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())

    await aplicarAjusteManual('150')

    expect(campoDeAjuste()).toHaveClass('is-invalid')
    expect(screen.getByText('Desc. manual 10% -$ 10,00')).toBeInTheDocument()
    expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument()
  })

  it('Escape descarta lo tipeado y vuelve a mostrar el valor comprometido, sin tocar el carrito', async () => {
    await armarCarritoConCocaCola()
    await userEvent.type(campoDeAjuste(), '10')

    await userEvent.keyboard('{Escape}')

    expect(campoDeAjuste()).toHaveValue('')
    await userEvent.tab()
    expect(screen.queryByText(/Desc\. manual|Recargo \d/)).not.toBeInTheDocument()
    expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument()

    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
    await userEvent.clear(campoDeAjuste())
    await userEvent.type(campoDeAjuste(), '25')
    await userEvent.keyboard('{Escape}')
    expect(campoDeAjuste()).toHaveValue('-10')
    expect(screen.getByText('Desc. manual 10% -$ 10,00')).toBeInTheDocument()
  })

  it('Enter compromete el ajuste y deja el foco en el input de código para seguir escaneando', async () => {
    await armarCarritoConCocaCola()

    await userEvent.type(campoDeAjuste(), '20{Enter}')

    await waitFor(() => expect(screen.getByText('$ 120,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.getByText('Recargo 20% +$ 20,00')).toBeInTheDocument()
    expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
  })

  it('Enter con un texto inválido no mueve el foco ni toca el carrito', async () => {
    await armarCarritoConCocaCola()

    await userEvent.type(campoDeAjuste(), 'abc{Enter}')

    expect(campoDeAjuste()).toHaveFocus()
    expect(campoDeAjuste()).toHaveClass('is-invalid')
    expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument()
  })

  it.each(['', '0', '-0', '0,00'])('dejar el campo en %j quita el ajuste y deja el total original', async (texto) => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())

    await aplicarAjusteManual(texto)

    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.queryByText(/Desc\. manual/)).not.toBeInTheDocument()
    expect(campoDeAjuste()).toHaveValue('')
  })

  it('dejar en cero una línea que no tenía ajuste no cambia nada', async () => {
    await armarCarritoConCocaCola()

    await aplicarAjusteManual('0')

    expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument()
    expect(campoDeAjuste()).toHaveValue('')
    expect(screen.queryByText('Confirmá (Enter) o descartá (Esc) el ajuste antes de cobrar.')).not.toBeInTheDocument()
  })

  it('cambiar de descuento a recargo sobre una línea que ya tiene ajuste lo reemplaza', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())

    await aplicarAjusteManual('5')

    await waitFor(() => expect(screen.getByText('$ 105,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.getByText('Recargo 5% +$ 5,00')).toBeInTheDocument()
    expect(screen.queryByText(/Desc\. manual/)).not.toBeInTheDocument()
  })

  it('el total a cobrar incluye el descuento: con total $ 90 y tolerancia 10, pagar $ 85 habilita Cobrar (sin el descuento faltarían 15)', async () => {
    // tolerancia_pago = 10 (mock base). Descuento 10 % → total 90: pagar 85 queda dentro de la
    // tolerancia; sin el ajuste el faltante sería 15 y "Cobrar" seguiría deshabilitado.
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
    await esperarMediosDePago()
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(importe, '85')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  })

  it('con recargo del 15 %, pagar $ 100 no cubre el total ($ 115): "Cobrar" queda deshabilitado hasta cubrirlo', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('15')
    await waitFor(() => expect(screen.getByText('$ 115,00', { selector: 'strong' })).toBeInTheDocument())
    await esperarMediosDePago()
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const importe = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)

    await userEvent.type(importe, '100')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled())

    await userEvent.clear(importe)
    await userEvent.type(importe, '115')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  })

  it('Cobrar manda SOLO el porcentaje en la línea ajustada, con su signo, y nada de dinero por línea', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
    await esperarMediosDePago()
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '90')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(apiPostMock.mock.calls.some((llamada) => llamada[0] === '/ventas')).toBe(true))
    const solicitud = apiPostMock.mock.calls.find((llamada) => llamada[0] === '/ventas')?.[1] as {
      lineas: Record<string, unknown>[]
      pagos: unknown[]
    }
    expect(solicitud.lineas).toEqual([
      { idArticulo: 1, cantidad: 1, codigoBarra: '7790001234567', idLote: null, ajusteManualPorcentaje: -10 },
    ])
    expect(solicitud.pagos).toEqual([{ idMedioPago: medioEfectivo.id, importe: 90, referencia: null, vuelto: 0 }])
  })

  it('re-escanear el mismo artículo suma la cantidad y conserva el ajuste, que se recalcula sobre el nuevo neto', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    await waitFor(() => expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('2'))
    await waitFor(() => expect(screen.getByText('$ 180,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.getByText('Desc. manual 10% -$ 20,00')).toBeInTheDocument()
  })

  it('cambiar la cantidad conserva el ajuste', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('10')
    await waitFor(() => expect(screen.getByText('$ 110,00', { selector: 'strong' })).toBeInTheDocument())

    const cantidad = screen.getByLabelText('Cantidad de Coca Cola 1L')
    await userEvent.clear(cantidad)
    await userEvent.type(cantidad, '3')

    await waitFor(() => expect(screen.getByText('$ 330,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.getByText('Recargo 10% +$ 30,00')).toBeInTheDocument()
  })

  it('quitar la línea se lleva el ajuste y el borrador: volver a escanear el artículo arranca sin ajuste, sin error y sin aviso de cobro', async () => {
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
    await aplicarAjusteManual('abc')
    expect(campoDeAjuste()).toHaveClass('is-invalid')

    await userEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    expect(screen.queryByText(/Desc\. manual/)).not.toBeInTheDocument()
    expect(campoDeAjuste()).toHaveValue('')
    expect(campoDeAjuste()).not.toHaveClass('is-invalid')
    expect(screen.queryByText('Confirmá (Enter) o descartá (Esc) el ajuste antes de cobrar.')).not.toBeInTheDocument()
  })

  it('con el diálogo "¿Finalizar venta?" abierto, el input de ajuste queda inerte', async () => {
    await armarVentaLista()
    expect(campoDeAjuste()).toBeEnabled()

    fireEvent.keyDown(document, { key: 'F9' })
    await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

    expect(campoDeAjuste()).toBeDisabled()
  })

  // Lo tipeado en el campo todavía no está en el carrito: cobrar con el texto sin confirmar
  // cobraría sin el ajuste. La cláusula que lo impide es `!hayAjusteSinConfirmar` en
  // `precondicionesListas`, de la que cuelgan `puedeCobrar` (el botón) y el F9.
  describe('con un porcentaje tipeado y sin confirmar no se puede cobrar', () => {
    const AVISO_DE_AJUSTE_SIN_CONFIRMAR = 'Confirmá (Enter) o descartá (Esc) el ajuste antes de cobrar.'

    async function tipearSinConfirmar() {
      await userEvent.type(campoDeAjuste(), '10')
    }

    function seEnvioLaVenta() {
      return apiPostMock.mock.calls.some((llamada) => llamada[0] === '/ventas')
    }

    it('el botón "Cobrar" se deshabilita, el aviso se ve, hacerle clic no cobra, y al descartar vuelve a habilitarse', async () => {
      await armarVentaLista()
      const cobrar = screen.getByRole('button', { name: /Cobrar/ })
      expect(cobrar).toBeEnabled()
      expect(screen.queryByText(AVISO_DE_AJUSTE_SIN_CONFIRMAR)).not.toBeInTheDocument()

      await tipearSinConfirmar()

      expect(cobrar).toBeDisabled()
      expect(screen.getByText(AVISO_DE_AJUSTE_SIN_CONFIRMAR)).toBeInTheDocument()
      // `fireEvent` y no `userEvent`: un clic real sacaría el foco del campo y confirmaría el texto.
      fireEvent.click(cobrar)
      expect(seEnvioLaVenta()).toBe(false)

      await userEvent.keyboard('{Escape}')

      expect(cobrar).toBeEnabled()
      expect(screen.queryByText(AVISO_DE_AJUSTE_SIN_CONFIRMAR)).not.toBeInTheDocument()
      expect(seEnvioLaVenta()).toBe(false)
    })

    it('F9 con el foco en el campo del porcentaje no abre "¿Finalizar venta?" ni cobra; descartado el texto, el mismo F9 sí abre el diálogo', async () => {
      await armarVentaLista()
      await tipearSinConfirmar()

      fireEvent.keyDown(campoDeAjuste(), { key: 'F9' })
      await act(async () => {})

      expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
      expect(seEnvioLaVenta()).toBe(false)

      // Control positivo: lo que lo detuvo fue el texto sin confirmar y no otra precondición.
      await userEvent.keyboard('{Escape}')
      fireEvent.keyDown(document, { key: 'F9' })
      expect(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })).toBeInTheDocument()
    })
  })

  it('un rechazo 400 ajuste_manual_invalido del servidor se muestra con el mensaje del ajuste, no con el texto crudo', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const resultados: ResultadoDeResolucion[] = [
          { idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
        ]
        return Promise.resolve(resolucion(resultados))
      }
      if (ruta === '/ventas') return Promise.reject(new ErrorApi(400, 'ajuste_manual_invalido', 'detalle técnico del servidor'))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await armarCarritoConCocaCola()
    await aplicarAjusteManual('-10')
    await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
    await esperarMediosDePago()
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '90')
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    expect(await screen.findByText(/El servidor rechazó un ajuste manual/)).toBeInTheDocument()
    expect(screen.queryByText('detalle técnico del servidor')).not.toBeInTheDocument()
    // La venta no se registró: el carrito y su ajuste siguen ahí para corregirlo.
    expect(screen.getByText('Desc. manual 10% -$ 10,00')).toBeInTheDocument()
  })
})

const TEXTO_DE_COBRO_INCIERTO =
  'No se pudo confirmar si la venta se registró: el servidor no respondió. Revisá las ventas del turno antes de volver a cobrar.'

/** Combos en el carrito (T5a): el cajero carga los artículos como siempre y, cuando el carrito completa un
 * combo, la vista previa lo muestra y el total es el que el servidor va a cobrar. */
describe('Pos — combos en el carrito (vista previa online)', () => {
  const CODIGO_PANCHO = '7790002222222'

  const coca = (extra: Partial<ResultadoDeResolucion> = {}): ResultadoDeResolucion => ({
    idArticulo: 1,
    idListaPrecio: 1,
    precioOriginal: 2500,
    precioFinal: 2500,
    descuentoUnitario: 0,
    aplicadas: [],
    ...extra,
  })
  const pancho = (extra: Partial<ResultadoDeResolucion> = {}): ResultadoDeResolucion => ({
    idArticulo: 2,
    idListaPrecio: 1,
    precioOriginal: 3000,
    precioFinal: 3000,
    descuentoUnitario: 0,
    aplicadas: [],
    ...extra,
  })
  const respuestaConCombo = (): ResolucionConCombos => ({
    lineas: [
      coca({ combo: { unidadesConsumidas: 1, ahorro: 227, idCombo: 7 } }),
      pancho({ combo: { unidadesConsumidas: 1, ahorro: 273, idCombo: 7 } }),
    ],
    combos: [{ idCombo: 7, codigo: 7, nombre: 'Pancho + Coca', veces: 1, ahorro: 500 }],
  })

  function mockearEscaneoDeDosArticulos() {
    mockearApiGet((ruta) =>
      ruta.startsWith(`/articulos/escaneo?entrada=${CODIGO_PANCHO}`)
        ? Promise.resolve(articuloEscaneadoFixture({ idArticulo: 2, codigoInterno: 'A0002', nombre: 'Pancho', codigoBarra: CODIGO_PANCHO }))
        : undefined,
    )
  }

  function mockearResolverConCombos(respuesta: () => Promise<ResolucionConCombos>) {
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === RUTA_RESOLVER_DEL_CARRITO ? respuesta() : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )
  }

  async function agregarPorCodigo(codigo: string, nombre: string) {
    await userEvent.type(screen.getByLabelText('Código escaneado'), codigo)
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText(nombre)
  }

  async function armarCarritoConPanchoYCoca() {
    renderPos()
    await esperarAlConsumidorFinal()
    await agregarPorCodigo('7790001234567', 'Coca Cola 1L')
    await agregarPorCodigo(CODIGO_PANCHO, 'Pancho')
  }

  it('pide los precios a la ruta con combos, con el idEmpresa del punto de venta y la lista del cliente en cada línea', async () => {
    mockearEscaneoDeDosArticulos()
    mockearResolverConCombos(() => Promise.resolve(respuestaConCombo()))

    await armarCarritoConPanchoYCoca()
    await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())

    const ultima = apiPostMock.mock.calls.filter((c) => c[0] === RUTA_RESOLVER_DEL_CARRITO).at(-1)
    // El punto de venta viaja para que el servidor resuelva con él el margen del piso de costo de cada línea.
    expect(ultima?.[1]).toEqual({
      agregacion: 'Documento',
      idPuntoVenta: puntoVentaCentro.id,
      lineas: [
        { idArticulo: 1, idEmpresa: puntoVentaCentro.idEmpresa, idListaPrecio: 1, cantidad: 1 },
        { idArticulo: 2, idEmpresa: puntoVentaCentro.idEmpresa, idListaPrecio: 1, cantidad: 1 },
      ],
    })
    expect(apiPostMock.mock.calls.some((c) => c[0] === '/ofertas/resolver')).toBe(false)
  })

  it('muestra el combo en las líneas que consumió y en el panel, y el total es el del combo', async () => {
    mockearEscaneoDeDosArticulos()
    mockearResolverConCombos(() => Promise.resolve(respuestaConCombo()))

    await armarCarritoConPanchoYCoca()
    await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())

    const filaPancho = screen.getByText('Pancho').closest('tr') as HTMLElement
    expect(within(filaPancho).getByText('Pancho + Coca -$ 273,00')).toBeInTheDocument()
    expect(within(filaPancho).getByText('$ 2.727,00', { selector: 'td' })).toBeInTheDocument()
    const filaCoca = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
    expect(within(filaCoca).getByText('$ 2.273,00', { selector: 'td' })).toBeInTheDocument()

    const panel = within(panelDatosDeLaVenta())
    expect(panel.getByText('Combo Pancho + Coca')).toBeInTheDocument()
    expect(panel.getByText('-$ 500,00')).toBeInTheDocument()
  })

  it('el combo aplicado más de una vez lleva el sufijo × veces', async () => {
    mockearEscaneoDeDosArticulos()
    mockearResolverConCombos(() =>
      Promise.resolve({
        lineas: respuestaConCombo().lineas,
        combos: [{ idCombo: 7, codigo: 7, nombre: 'Pancho + Coca', veces: 2, ahorro: 1000 }],
      }),
    )

    await armarCarritoConPanchoYCoca()

    expect(await within(panelDatosDeLaVenta()).findByText('Combo Pancho + Coca × 2')).toBeInTheDocument()
  })

  it('el ajuste manual de una línea consumida se aplica sobre el neto que ya incluye el combo', async () => {
    mockearEscaneoDeDosArticulos()
    mockearResolverConCombos(() => Promise.resolve(respuestaConCombo()))

    await armarCarritoConPanchoYCoca()
    await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())

    await userEvent.type(screen.getByRole('textbox', { name: 'Ajuste % de Pancho' }), '-10')
    await userEvent.tab()

    // Neto de la línea 3000 − 273 = 2727; el 10 % es 272,7 → 273; total de línea 2454.
    const filaPancho = screen.getByText('Pancho').closest('tr') as HTMLElement
    await waitFor(() => expect(within(filaPancho).getByText('$ 2.454,00', { selector: 'td' })).toBeInTheDocument())
    expect(screen.getByText('$ 4.727,00', { selector: 'strong' })).toBeInTheDocument()
  })

  it('una respuesta vieja con combos no pisa la más reciente sin combos (guarda de generación)', async () => {
    mockearEscaneoDeDosArticulos()
    let resolverPrimera: (r: ResolucionConCombos) => void = () => {}
    const primeraPendiente = new Promise<ResolucionConCombos>((resolve) => {
      resolverPrimera = resolve
    })
    mockearResolverConCombos(() =>
      apiPostMock.mock.calls.filter((c) => c[0] === RUTA_RESOLVER_DEL_CARRITO).length === 1
        ? primeraPendiente
        : Promise.resolve(resolucion([coca(), pancho()])),
    )

    await armarCarritoConPanchoYCoca()
    await waitFor(() => expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument())

    await act(async () => {
      resolverPrimera(respuestaConCombo())
    })

    expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument()
    expect(within(panelDatosDeLaVenta()).queryByText(/^Combo /)).not.toBeInTheDocument()
  })

  it('sin combos en la respuesta el carrito no muestra nada de combos', async () => {
    mockearEscaneoDeDosArticulos()
    mockearResolverConCombos(() => Promise.resolve(resolucion([coca(), pancho()])))

    await armarCarritoConPanchoYCoca()

    await waitFor(() => expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument())
    expect(within(panelDatosDeLaVenta()).queryByText(/^Combo /)).not.toBeInTheDocument()
  })

  describe('rótulo de combo en la línea cuando la consume más de un combo', () => {
    // Pancho lo consumen dos combos (3 y 5): la línea solo conoce el de menor id pero su ahorro suma los dos.
    const dosCombos = (): ResolucionConCombos => ({
      lineas: [
        coca({ combo: { unidadesConsumidas: 1, ahorro: 200, idCombo: 5 } }),
        pancho({ combo: { unidadesConsumidas: 1, ahorro: 600, idCombo: 3 } }),
      ],
      combos: [
        { idCombo: 3, codigo: 3, nombre: 'Pancho solo', veces: 1, ahorro: 400 },
        { idCombo: 5, codigo: 5, nombre: 'Pancho + Coca', veces: 1, ahorro: 400 },
      ],
    })

    it('con más de un combo aplicado la línea muestra el rótulo genérico con su ahorro, nunca el nombre de uno solo', async () => {
      mockearEscaneoDeDosArticulos()
      mockearResolverConCombos(() => Promise.resolve(dosCombos()))

      await armarCarritoConPanchoYCoca()

      const filaPancho = screen.getByText('Pancho').closest('tr') as HTMLElement
      expect(await within(filaPancho).findByText('Combos -$ 600,00')).toBeInTheDocument()
      expect(within(filaPancho).queryByText(/Pancho solo/)).not.toBeInTheDocument()
      const filaCoca = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
      expect(within(filaCoca).getByText('Combos -$ 200,00')).toBeInTheDocument()
      const panel = within(panelDatosDeLaVenta())
      expect(panel.getByText('Combo Pancho solo')).toBeInTheDocument()
      expect(panel.getByText('Combo Pancho + Coca')).toBeInTheDocument()
    })

    it('con UN combo aplicado, la línea que lo trae por id muestra su nombre; si el id no coincide, el genérico', async () => {
      mockearEscaneoDeDosArticulos()
      mockearResolverConCombos(() =>
        Promise.resolve({
          lineas: [coca({ combo: { unidadesConsumidas: 1, ahorro: 227, idCombo: 7 } }), pancho({ combo: { unidadesConsumidas: 1, ahorro: 273, idCombo: 99 } })],
          combos: [{ idCombo: 7, codigo: 7, nombre: 'Pancho + Coca', veces: 1, ahorro: 500 }],
        }),
      )

      await armarCarritoConPanchoYCoca()

      const filaCoca = screen.getByText('Coca Cola 1L').closest('tr') as HTMLElement
      expect(await within(filaCoca).findByText('Pancho + Coca -$ 227,00')).toBeInTheDocument()
      const filaPancho = screen.getByText('Pancho').closest('tr') as HTMLElement
      expect(within(filaPancho).getByText('Combos -$ 273,00')).toBeInTheDocument()
    })
  })

  it('una respuesta sin `combos` no rompe el render: el carrito se ve con los precios de las líneas', async () => {
    mockearEscaneoDeDosArticulos()
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === RUTA_RESOLVER_DEL_CARRITO ? Promise.resolve({ lineas: [coca(), pancho()] }) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )

    await armarCarritoConPanchoYCoca()

    await waitFor(() => expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument())
    expect(within(panelDatosDeLaVenta()).queryByText(/^Combo /)).not.toBeInTheDocument()
  })

  describe('un servidor que todavía no tiene la ruta con combos', () => {
    function mockearRutas(combos: () => Promise<ResolucionConCombos>, resolver: () => Promise<ResultadoDeResolucion[]>) {
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_RESOLVER_DEL_CARRITO) return combos()
        if (ruta === '/ofertas/resolver') return resolver()
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
    }
    const llamadasAlResolverDeSiempre = () => apiPostMock.mock.calls.filter((c) => c[0] === '/ofertas/resolver')

    it.each([404, 405])('con un %s la vista previa sigue con el resolver de siempre, como documento y sin combos', async (estado) => {
      mockearEscaneoDeDosArticulos()
      mockearRutas(
        () => Promise.reject(new ErrorApi(estado, 'no_encontrado', 'x')),
        () => Promise.resolve([coca(), pancho()]),
      )

      await armarCarritoConPanchoYCoca()

      await waitFor(() => expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument())
      expect(screen.queryByText(/No se pudo calcular la vista previa/)).not.toBeInTheDocument()
      expect(within(panelDatosDeLaVenta()).queryByText(/^Combo /)).not.toBeInTheDocument()
      expect(llamadasAlResolverDeSiempre().at(-1)?.[1]).toMatchObject({ agregacion: 'Documento' })
    })

    it.each([400, 500])('con un %s NO cae al resolver de siempre: avisa que no se pudo calcular la vista previa', async (estado) => {
      mockearEscaneoDeDosArticulos()
      mockearRutas(
        () => Promise.reject(new ErrorApi(estado, 'error', 'x')),
        () => Promise.resolve([coca(), pancho()]),
      )

      await armarCarritoConPanchoYCoca()

      expect(await screen.findByText(/No se pudo calcular la vista previa/)).toBeInTheDocument()
      expect(llamadasAlResolverDeSiempre()).toHaveLength(0)
    })

    it('la respuesta tardía del respaldo de una corrida anterior no pisa la más reciente (guarda de generación)', async () => {
      mockearEscaneoDeDosArticulos()
      let resolverRespaldoViejo: (r: ResultadoDeResolucion[]) => void = () => {}
      const respaldoViejo = new Promise<ResultadoDeResolucion[]>((resolve) => {
        resolverRespaldoViejo = resolve
      })
      mockearRutas(
        () =>
          apiPostMock.mock.calls.filter((c) => c[0] === RUTA_RESOLVER_DEL_CARRITO).length === 1
            ? Promise.reject(new ErrorApi(404, 'no_encontrado', 'x'))
            : Promise.resolve(resolucion([coca(), pancho()])),
        () => respaldoViejo,
      )

      await armarCarritoConPanchoYCoca()
      await waitFor(() => expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument())

      await act(async () => {
        resolverRespaldoViejo([coca({ precioOriginal: 1, precioFinal: 1 })])
      })

      expect(screen.getByText('$ 5.500,00', { selector: 'strong' })).toBeInTheDocument()
    })
  })

  it('con la cantidad reducida y la resolución sin refrescar, la línea se totaliza sin el combo viejo (nunca con unidades negativas)', async () => {
    mockearEscaneoDeDosArticulos()
    let resoluciones = 0
    mockearResolverConCombos(() => {
      resoluciones += 1
      // La primera resolución trae el combo; las siguientes quedan colgadas para observar el estado intermedio.
      return resoluciones <= 2
        ? Promise.resolve({
            lineas: [coca({ combo: { unidadesConsumidas: 1, ahorro: 227, idCombo: 7 } }), pancho({ combo: { unidadesConsumidas: 2, ahorro: 600, idCombo: 7 } })],
            combos: [{ idCombo: 7, codigo: 7, nombre: 'Pancho + Coca', veces: 1, ahorro: 827 }],
          })
        : new Promise<ResolucionConCombos>(() => {})
    })
    await armarCarritoConPanchoYCoca()
    await userEvent.type(screen.getByLabelText('Código escaneado'), CODIGO_PANCHO)
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await waitFor(() => expect(screen.getByLabelText('Cantidad de Pancho')).toHaveValue('2'))
    const filaPancho = screen.getByText('Pancho').closest('tr') as HTMLElement
    await waitFor(() => expect(within(filaPancho).getByText('$ 5.400,00', { selector: 'td' })).toBeInTheDocument())

    const cantidad = screen.getByLabelText('Cantidad de Pancho')
    await userEvent.clear(cantidad)
    await userEvent.type(cantidad, '1')
    await userEvent.tab()

    // El combo viejo consumía 2 unidades y ahora hay 1: con la fórmula a ciegas daría 3000 − 600 = 2400.
    await waitFor(() => expect(within(filaPancho).getByText('$ 3.000,00', { selector: 'td' })).toBeInTheDocument())
    expect(within(filaPancho).queryByText(/-\$ 600,00/)).not.toBeInTheDocument()
  })
})

describe('Pos — venta offline (stage-pos-venta-offline-web)', () => {
  /** Cash-only por defecto en todos estos tests: alcanza para no chocar con el filtro de
   * cuenta-corriente preexistente (`medioDisponibleParaCliente`) y con la regla nueva
   * (`medioAdmitidoOffline`) a la vez. */
  async function cobrarConEfectivo(importe: string) {
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    const campoImporte = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
    await userEvent.type(campoImporte, importe)
  }

  /** Monta `Pos` con la instantánea local ya cargada en el hook. El botón "Sincronizar ahora"
   * solo existe con una instantánea en memoria, así que es la señal de que el DATO llegó (no solo
   * la pantalla) — y el Consumidor Final ya quedó elegido. */
  async function montarConInstantanea(props: ComponentProps<typeof Pos> = {}) {
    renderPos('/pos', props)
    await esperarAlConsumidorFinal()
    await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
  }

  function llamadasGet(prefijo: string) {
    return apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith(prefijo))
  }

  function llamadasPost(ruta: string) {
    return apiPostMock.mock.calls.filter((c) => c[0] === ruta)
  }

  describe('excedente como pago a cuenta con la copia local', () => {
    const clienteLocalConCuenta = () =>
      clienteDeInstantaneaFixture({ idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false })

    it('con red y vista previa local, la venta que deja la diferencia a cuenta va online, sin número pre-asignado ni cola', async () => {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ clientes: [clienteDeInstantaneaFixture(), clienteLocalConCuenta()] }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      const delServidor = clienteFixture({ id: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false })
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve({ items: [delServidor], total: 1, pagina: 1, tamanio: 25 })
        if (ruta === '/clientes/30') return Promise.resolve(delServidor)
        return undefined
      })
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? Promise.resolve(comprobanteEmitidoFixture()) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await montarConInstantanea()
      await buscarYElegirCliente('gómez', /José Gómez/)
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      const campo = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
      await userEvent.clear(campo)
      await userEvent.type(campo, '150')

      await userEvent.click(await screen.findByRole('checkbox', { name: /queda como pago a cuenta del cliente/ }))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      await waitFor(() => expect(llamadasPost('/ventas')).toHaveLength(1))
      const solicitud = llamadasPost('/ventas')[0][1] as { excedenteComoPagoACuenta?: boolean; numeroPreasignado?: number }
      expect(solicitud.excedenteComoPagoACuenta).toBe(true)
      expect(solicitud).not.toHaveProperty('numeroPreasignado')
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
    })

    it('sin conexión la opción no se ofrece aunque el cliente tenga cuenta y el pago supere el total', async () => {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ clientes: [clienteDeInstantaneaFixture(), clienteLocalConCuenta()] }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return undefined
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')
      await buscarYElegirCliente('gomez', '#30 — José Gómez')
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      const campo = await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`)
      await userEvent.clear(campo)
      await userEvent.type(campo, '150')

      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      expect(screen.queryByRole('checkbox', { name: /queda como pago a cuenta del cliente/ })).not.toBeInTheDocument()
    })
  })

  describe('venta con envío en la cola local (T4)', () => {
    const clienteDeLaCopiaLocal = () =>
      clienteDeInstantaneaFixture({
        idCliente: 30,
        numero: 30,
        nombre: 'José',
        apellido: 'Gómez',
        esConsumidorFinal: false,
        domicilio: 'Mitre 123',
        telefono: null,
        celular: '341-5550000',
      })

    const clienteDelServidor = () =>
      clienteFixture({
        id: 30,
        numero: 30,
        nombre: 'José',
        apellido: 'Gómez',
        esConsumidorFinal: false,
        domicilio: 'Mitre 123',
        celular: '341-5550000',
      })

    function ventaColgada() {
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
    }

    it('con red y vista previa local, la venta se encola con conEnvio e importeEnvio y el ticket sintético lleva la línea Envío, el domicilio y el teléfono', async () => {
      const puntoVenta = puntoVentaFixture({ envioPorDefecto: true })
      estadoDePuntoVenta = { ...estadoDePuntoVentaPorDefecto(), puntoVenta, puntosVenta: [puntoVenta] }
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ clientes: [clienteDeInstantaneaFixture(), clienteDeLaCopiaLocal()], importeEnvio: 1500 }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/parametros/importe_envio')) return Promise.resolve<ParametroResuelto>({ clave: 'importe_envio', valor: '1500' })
        if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve({ items: [clienteDelServidor()], total: 1, pagina: 1, tamanio: 25 })
        if (ruta === '/clientes/30') return Promise.resolve(clienteDelServidor())
        return undefined
      })
      ventaColgada()
      const alEmitir = vi.fn()
      renderPos('/pos', { alEmitir })
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
      await buscarYElegirCliente('gómez', /José Gómez/)
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Envío', { selector: 'td' })
      await cobrarConEfectivo('1600')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const [venta] = await leerOutbox(crearAlmacenIndexedDb())
      expect(venta.solicitud).toMatchObject({ idCliente: 30, conEnvio: true, importeEnvio: 1500, numeroPreasignado: 500 })
      expect(venta.solicitud.lineas).toHaveLength(1)

      const comprobante = alEmitir.mock.calls[0][0] as ComprobanteEmitido
      expect(comprobante).toMatchObject({ subtotal: 1600, total: 1600, direccionEntrega: 'Mitre 123' })
      expect(comprobante.items).toHaveLength(2)
      expect(comprobante.items[1]).toMatchObject({ idArticulo: null, descripcion: 'Envío', cantidad: 1, precioUnitario: 1500, total: 1500, porcentajeIva: 21 })
      expect((alEmitir.mock.calls[0][1] as ClienteListado).celular).toBe('341-5550000')
    })

    it('sin conexión, la casilla se puede tildar, el carrito usa el importe de la copia local y se encola con ese importe', async () => {
      const puntoVenta = puntoVentaFixture({ envioPorDefecto: false })
      estadoDePuntoVenta = { ...estadoDePuntoVentaPorDefecto(), puntoVenta, puntosVenta: [puntoVenta] }
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ clientes: [clienteDeInstantaneaFixture(), clienteDeLaCopiaLocal()], importeEnvio: 1800 }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return undefined
      })
      ventaColgada()
      const alEmitir = vi.fn()
      renderPos('/pos', { alEmitir })
      await esperarAlConsumidorFinal()
      await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')
      await buscarYElegirCliente('gomez', '#30 — José Gómez')

      const casilla = screen.getByLabelText('Con envío')
      expect(casilla).toBeEnabled()
      await userEvent.click(casilla)
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      const fila = (await screen.findByText('Envío', { selector: 'td' })).closest('tr') as HTMLElement
      expect(within(fila).getAllByText('$ 1.800,00')).toHaveLength(2)
      expect(llamadasGet('/parametros/importe_envio')).toHaveLength(0)
      await cobrarConEfectivo('1900')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const [venta] = await leerOutbox(crearAlmacenIndexedDb())
      expect(venta.solicitud).toMatchObject({ idCliente: 30, conEnvio: true, importeEnvio: 1800 })
      const comprobante = alEmitir.mock.calls[0][0] as ComprobanteEmitido
      expect(comprobante.total).toBe(1900)
      expect(comprobante.items[1]).toMatchObject({ idArticulo: null, descripcion: 'Envío', total: 1800 })
      expect(comprobante.direccionEntrega).toBe('Mitre 123')
    })

    it('sin conexión, un cliente de la copia local sin domicilio no deja cobrar con envío', async () => {
      const puntoVenta = puntoVentaFixture({ envioPorDefecto: true })
      estadoDePuntoVenta = { ...estadoDePuntoVentaPorDefecto(), puntoVenta, puntosVenta: [puntoVenta] }
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({
          clientes: [clienteDeInstantaneaFixture(), { ...clienteDeLaCopiaLocal(), domicilio: undefined }],
          importeEnvio: 1800,
        }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return undefined
      })
      ventaColgada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')
      await buscarYElegirCliente('gomez', '#30 — José Gómez')
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await cobrarConEfectivo('1900')

      expect(await screen.findByText(/no tiene domicilio cargado/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
    })

    it('sin conexión y con una copia local sin importe de envío no deja cobrar con envío y se puede destildar', async () => {
      const puntoVenta = puntoVentaFixture({ envioPorDefecto: true })
      estadoDePuntoVenta = { ...estadoDePuntoVentaPorDefecto(), puntoVenta, puntosVenta: [puntoVenta] }
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ clientes: [clienteDeInstantaneaFixture(), clienteDeLaCopiaLocal()] }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return undefined
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')
      await buscarYElegirCliente('gomez', '#30 — José Gómez')
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await cobrarConEfectivo('100')

      expect(await screen.findByText(/Sin conexión no se conoce el importe del envío/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()

      await userEvent.click(screen.getByLabelText('Con envío'))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    })
  })

  describe('escaneo local primero (Consumidor Final con instantánea)', () => {
    it('un código que está en la instantánea se agrega sin llamar al escaneo online', async () => {
      await prepararAlmacenOffline()
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
    })

    it('un código que NO está en la instantánea (artículo nuevo, sin sincronizar) se busca online', async () => {
      await prepararAlmacenOffline()
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/articulos/escaneo')) {
          return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 2, codigoInterno: 'A0002', nombre: 'Sprite 1L', codigoBarra: '7790009999999' }))
        }
        return undefined
      })
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790009999999')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await screen.findByText('Sprite 1L')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo')).toHaveLength(1)
    })

    it('fuera de la instantánea y sin red, muestra el error y no agrega nada', async () => {
      await prepararAlmacenOffline()
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/articulos/escaneo')) return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return undefined
      })
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '9999999999999')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      const aviso = await screen.findByRole('alertdialog', { name: 'Código no encontrado' })
      expect(within(aviso).getByText('Sin conexión: no se encontró ese código en la última instantánea local.')).toBeInTheDocument()
      expect(screen.getByLabelText('Código escaneado')).toHaveValue('')
      expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
    })

    it('fuera de la instantánea, un ErrorApi real (404) abre el aviso de código inexistente — nunca el de "sin conexión"', async () => {
      await prepararAlmacenOffline()
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/articulos/escaneo')) {
          return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No se encontró un artículo activo para el código 9999999999999.'))
        }
        return undefined
      })
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '9999999999999')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
      expect(within(aviso).getByText('El código 9999999999999 no existe.')).toBeInTheDocument()
      expect(screen.queryByText('Sin conexión: no se encontró ese código en la última instantánea local.')).not.toBeInTheDocument()
    })

    it('para otro cliente el escaneo también sale primero de la instantánea, sin tocar la red', async () => {
      await prepararAlmacenOffline()
      await montarConInstantanea()
      await buscarYElegirCliente('perez', /Juan Pérez/)

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo')).toHaveLength(0)
    })
  })

  describe('vista previa local primero', () => {
    it('con todas las líneas en la instantánea, el precio sale de ahí sin llamar a /ofertas/resolver', async () => {
      await prepararAlmacenOffline({ instantanea: instantaneaFixture({ articulos: [articuloDeInstantaneaFixture({ precioOriginal: 120, precioFinal: 90, descuentoUnitario: 30 })] }) })
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')

      // $ 90 solo puede salir de la instantánea: el mock de /ofertas/resolver devuelve $ 100.
      await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
      expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toEqual([])
    })

    /** Otro cliente con la lista 2: el artículo vale 100 en la lista 1 (Consumidor Final) y 70 en la
     * 2. El mock de /ofertas/resolver devuelve 100, así que $ 70 solo podría salir de una vista previa
     * local con la lista del cliente. `enInstantanea` decide si Juan Pérez viaja en la copia local. */
    async function elegirOtroClienteConLista(idListaPrecio: number, enInstantanea = false) {
      const articulo: ArticuloDeInstantanea = {
        ...articuloDeInstantaneaFixture(),
        preciosPorLista: [
          { idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
          { idListaPrecio: 2, precioOriginal: 70, precioFinal: 70, descuentoUnitario: 0, aplicadas: [] },
        ],
      }
      const clientes = [
        clienteDeInstantaneaFixture(),
        ...(enInstantanea
          ? [clienteDeInstantaneaFixture({ idCliente: otroCliente.id, numero: otroCliente.numero, nombre: 'Juan', apellido: 'Pérez', esConsumidorFinal: false, idListaPrecio })]
          : []),
      ]
      await prepararAlmacenOffline({ instantanea: instantaneaFixture({ articulos: [articulo], clientes }) })
      mockearApiGet((ruta) =>
        ruta.startsWith('/clientes?busqueda=')
          ? Promise.resolve<PaginaDe<ClienteListado>>({ items: [{ ...otroCliente, idListaPrecio }], total: 1, pagina: 1, tamanio: 25 })
          : undefined,
      )
      await montarConInstantanea()
      await buscarYElegirCliente('perez', /Juan Pérez/)

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
    }

    // Un cliente que no está en la copia local cobra online y el servidor vuelve a resolver el
    // precio: una vista previa local podría mostrar un total distinto del cobrado.
    it('para un cliente que no está en la instantánea la vista previa va online aunque la línea sí esté', async () => {
      await elegirOtroClienteConLista(2)

      await waitFor(() => expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toHaveLength(1))
      expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)[0][1]).toMatchObject({ lineas: [expect.objectContaining({ idListaPrecio: 2 })] })
      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      expect(screen.queryByText('$ 70,00', { selector: 'strong' })).not.toBeInTheDocument()
    })

    it('para un cliente que está en la instantánea la vista previa sale de su lista, sin llamar a /ofertas/resolver', async () => {
      await elegirOtroClienteConLista(2, true)

      await waitFor(() => expect(screen.getByText('$ 70,00', { selector: 'strong' })).toBeInTheDocument())
      expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toEqual([])
    })

    it('una instantánea de OTRO punto de venta nunca se usa: escaneo y vista previa van online', async () => {
      await prepararAlmacenOffline({ instantanea: instantaneaFixture({ idPuntoVenta: 99 }) })
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')

      expect(llamadasGet('/articulos/escaneo')).toHaveLength(1)
      await waitFor(() => expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toHaveLength(1))
    })

    it('con una línea fuera de la instantánea, la vista previa va online', async () => {
      await prepararAlmacenOffline()
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/articulos/escaneo')) return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 2, nombre: 'Sprite 1L' }))
        return undefined
      })
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790009999999')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Sprite 1L')

      await waitFor(() => expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toHaveLength(1))
    })
  })

  describe('gating proactivo de la UI cuando enLinea pasa a false (Parte D/E)', () => {
    async function llegarConEnLineaFalse(instantanea?: InstantaneaDePos) {
      await prepararAlmacenOffline({ instantanea })
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return undefined
      })

      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')
    }

    it('el buscador de clientes sigue disponible y busca en la copia local, sin acentos ni mayúsculas', async () => {
      await llegarConEnLineaFalse(
        instantaneaFixture({
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({ idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false, idListaPrecio: 2 }),
          ],
        }),
      )

      await userEvent.click(screen.getByLabelText('Cliente'))
      await userEvent.keyboard('GOMEZ')

      expect(await screen.findByRole('option', { name: '#30 — José Gómez' })).toBeInTheDocument()
      expect(llamadasGet('/clientes?busqueda=')).toHaveLength(0)
    })

    it('con red, muestra al instante la coincidencia local, suma la del servidor y al elegir una local trae el cliente fresco', async () => {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({ idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false, saldo: 10 }),
          ],
        }),
      })
      let resolverBusqueda: (p: PaginaDe<ClienteListado>) => void = () => {}
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/clientes?busqueda=')) return new Promise<PaginaDe<ClienteListado>>((r) => (resolverBusqueda = r))
        if (ruta === '/clientes/30') {
          return Promise.resolve(clienteFixture({ id: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false, saldo: 999 }))
        }
        return undefined
      })
      await montarConInstantanea()

      await userEvent.click(screen.getByLabelText('Cliente'))
      await userEvent.keyboard('gómez')

      // Antes de que conteste el servidor, la coincidencia local ya está.
      expect(await screen.findByRole('option', { name: '#30 — José Gómez' })).toBeInTheDocument()
      await waitFor(() => expect(llamadasGet('/clientes?busqueda=')).toHaveLength(1))

      await act(async () => {
        resolverBusqueda({ items: [otroCliente], total: 1, pagina: 1, tamanio: 25 })
      })
      expect(await screen.findByRole('option', { name: /Juan Pérez/ })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: '#30 — José Gómez' })).toBeInTheDocument()

      // Con señal se pide el registro fresco de cualquiera que se elija, venga del servidor o de la copia local.
      await userEvent.click(screen.getByRole('option', { name: /Juan Pérez/ }))
      expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))
      await waitFor(() => expect(llamadasGet('/clientes/2')).toHaveLength(1))

      // El de la copia local trae el saldo de la última sincronización: también se pide fresco.
      await userEvent.click(screen.getByLabelText('Cliente'))
      await userEvent.keyboard('gómez')
      await userEvent.click(await screen.findByRole('option', { name: '#30 — José Gómez' }))
      await waitFor(() => expect(llamadasGet('/clientes/30')).toHaveLength(1))
    })

    it('la copia local aporta clientes que la etiqueta no contiene (por documento), aunque no estén en la lista cargada', async () => {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({
              idCliente: 31,
              numero: 31,
              nombre: 'Ana',
              apellido: 'Soto',
              numeroDocumento: '20-30405060-7',
              esConsumidorFinal: false,
            }),
          ],
        }),
      })
      await montarConInstantanea()

      await userEvent.click(screen.getByLabelText('Cliente'))
      await userEvent.keyboard('20304050607')

      expect(await screen.findByRole('option', { name: '#31 — Ana Soto' })).toBeInTheDocument()
    })

    it('el chip de saldo muestra el del cliente de la copia local y pasa al del servidor cuando se refresca; con el Consumidor Final no hay chip', async () => {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({
              idCliente: 30,
              numero: 30,
              nombre: 'José',
              apellido: 'Gómez',
              esConsumidorFinal: false,
              saldo: 10,
              limiteCredito: 2000,
              creditoIlimitado: false,
            }),
          ],
        }),
      })
      mockearApiGet((ruta) =>
        ruta === '/clientes/30'
          ? Promise.resolve(
              clienteFixture({ id: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false, saldo: 999, limiteCredito: 2000, creditoIlimitado: false }),
            )
          : undefined,
      )
      await montarConInstantanea()
      expect(screen.queryByTestId('chip-de-saldo')).not.toBeInTheDocument()

      await buscarYElegirCliente('gomez', '#30 — José Gómez')

      await waitFor(() => expect(screen.getByTestId('chip-de-saldo')).toHaveTextContent('$ 999,00 / $ 2.000,00'))
    })

    it('sin conexión, elegir un cliente de la copia local no intenta traer su registro del servidor', async () => {
      await llegarConEnLineaFalse(
        instantaneaFixture({
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({ idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false }),
          ],
        }),
      )

      await buscarYElegirCliente('gomez', '#30 — José Gómez')

      expect(screen.getByLabelText('Cliente')).toHaveValue('#30 — José Gómez')
      expect(llamadasGet('/clientes/30')).toHaveLength(0)
    })

    it('sin coincidencias en la copia local y sin conexión, lo dice en vez de ir a la red', async () => {
      await llegarConEnLineaFalse()

      await userEvent.click(screen.getByLabelText('Cliente'))
      await userEvent.keyboard('zzz')

      expect(await screen.findByText('Sin conexión: no se encontró ningún cliente en la copia local.')).toBeInTheDocument()
      expect(llamadasGet('/clientes?busqueda=')).toHaveLength(0)
    })

    it('con el Consumidor Final, el selector de medio de pago ofrece Efectivo y Tarjeta — nunca Cuenta corriente', async () => {
      await llegarConEnLineaFalse()
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')

      const opciones = within(screen.getByLabelText('Medio de pago')).getAllByRole('option')
      expect(opciones.map((o) => o.textContent)).toEqual(['Elegir medio…', medioEfectivo.nombre, medioTarjeta.nombre])
    })

    it('con un cliente identificado de la copia local, el selector también ofrece Cuenta corriente', async () => {
      await llegarConEnLineaFalse(
        instantaneaFixture({
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({ idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false, limiteCredito: 1000, creditoIlimitado: false }),
          ],
        }),
      )
      await buscarYElegirCliente('gomez', '#30 — José Gómez')

      // La opción de cuenta corriente es la señal de que el cliente elegido ya llegó al filtro.
      await within(screen.getByLabelText('Medio de pago')).findByRole('option', { name: medioCuentaCorriente.nombre })
      const opciones = within(screen.getByLabelText('Medio de pago')).getAllByRole('option')
      expect(opciones.map((o) => o.textContent)).toEqual(['Elegir medio…', medioEfectivo.nombre, medioTarjeta.nombre, medioCuentaCorriente.nombre])
    })

    it('muestra el aviso de sin conexión con la vejez de la última verificación', async () => {
      await llegarConEnLineaFalse()
      expect(screen.getByText(/Sin conexión — datos de hace \d+ días?\. Se vende con la copia local/)).toBeInTheDocument()
    })
  })

  describe('checkout: Consumidor Final se encola localmente; el resto sigue online', () => {
    it('Consumidor Final: encola en el outbox y muestra el modal sin esperar al servidor', async () => {
      await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
      // El envío en segundo plano queda colgado para siempre: si el cobro lo esperara, el modal
      // nunca aparecería.
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      await cobrarConEfectivo('100')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(screen.getByText(/0007-00000500/)).toBeInTheDocument()
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox.map((v) => v.numeroPreasignado)).toEqual([500])
      // El envío en segundo plano arrancó solo, después de encolar.
      await waitFor(() => expect(llamadasPost('/ventas')).toHaveLength(1))
      expect((llamadasPost('/ventas')[0][1] as { numeroPreasignado: number }).numeroPreasignado).toBe(500)

      await userEvent.click(screen.getByRole('button', { name: /Aceptar/ }))
    })

    it('una venta encolada pide el lote de facturación recién cuando el drenado la envió al servidor', async () => {
      await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
      await montarConInstantanea()
      // El arranque ya drenó una cola vacía y pidió su lote: se parte de cero para medir lo de esta venta.
      await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())
      procesarLoteMock.mockClear()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      await cobrarConEfectivo('100')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      await waitFor(() => expect(procesarLoteMock).toHaveBeenCalled())
      expect(procesarLoteMock.mock.calls[0][0]).toBe(7)
      const ordenDeLaVenta = apiPostMock.mock.invocationCallOrder[apiPostMock.mock.calls.findIndex(([ruta]) => ruta === '/ventas')]
      expect(ordenDeLaVenta).toBeLessThan(procesarLoteMock.mock.invocationCallOrder[0])
    })

    it('con un ajuste manual: encola la línea con el porcentaje y el comprobante sintético trae el ajuste y el total ya ajustado', async () => {
      await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      const alEmitir = vi.fn()
      renderPos('/pos', { alEmitir })
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      await aplicarAjusteManual('-10')
      await waitFor(() => expect(screen.getByText('$ 90,00', { selector: 'strong' })).toBeInTheDocument())
      await esperarMediosDePago()
      await cobrarConEfectivo('90')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(screen.getByText('Total: $ 90,00')).toBeInTheDocument()

      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox).toHaveLength(1)
      expect(outbox[0].solicitud.lineas?.[0]).toMatchObject({
        idArticulo: 1,
        cantidad: 1,
        precioUnitario: 100,
        descuentoUnitario: 0,
        ajusteManualPorcentaje: -10,
      })

      const comprobante = alEmitir.mock.calls[0][0] as ComprobanteEmitido
      expect(comprobante).toMatchObject({ subtotal: 100, descuentoTotal: 0, descuentoManualTotal: 10, recargoManualTotal: 0, total: 90 })
      expect(comprobante.items[0]).toMatchObject({ ajusteManualPorcentaje: -10, ajusteManual: -10, total: 90 })
    })

    it('un pago con tarjeta (electrónico) también se encola localmente, con su referencia', async () => {
      await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioTarjeta.nombre)
      await userEvent.type(await screen.findByLabelText(`Referencia de ${medioTarjeta.nombre} (fila 1)`), 'auth-999')
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioTarjeta.nombre} (fila 1)`), '100')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox).toHaveLength(1)
      expect(outbox[0].solicitud.pagos).toEqual([{ idMedioPago: medioTarjeta.id, importe: 100, referencia: 'auth-999', vuelto: 0 }])
    })

    it('sin números reservados la venta local no puede servirla: cobra por el camino online', async () => {
      await prepararAlmacenOffline()
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await cobrarConEfectivo('100')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByRole('dialog', { name: 'Venta finalizada' })).toBeInTheDocument()
      expect(screen.queryByText('Guardada en este dispositivo')).not.toBeInTheDocument()
      expect(llamadasPost('/ventas')).toHaveLength(1)
      await expect(leerOutbox(crearAlmacenIndexedDb())).resolves.toEqual([])
    })

    /** La cláusula: el `catch` del cobro online ya no re-encola con un número nuevo. Sin
     * respuesta, el servidor pudo haber registrado el pedido online, así que se informa como
     * resultado incierto y no queda nada en el outbox. */
    it('un cliente fuera de la copia local cobra online, y si el servidor no responde informa resultado incierto sin encolar', async () => {
      await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
      mockearApiGet()

      renderPos()
      await esperarAlConsumidorFinal()
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')

      // Cambia al cliente que no es Consumidor Final, MIENTRAS todavía hay red (mismo camino que
      // el test preexistente "buscar y elegir otro cliente lo deja seleccionado") — la red se
      // corta recién después, solo para `/ventas`.
      await buscarYElegirCliente('perez', /Juan Pérez/)

      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      await cobrarConEfectivo('100')

      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === '/ventas') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText(TEXTO_DE_COBRO_INCIERTO)).toBeInTheDocument()
      expect(screen.queryByText('Guardada en este dispositivo')).not.toBeInTheDocument()
      expect(llamadasPost('/ventas')).toHaveLength(1)
      await expect(leerOutbox(crearAlmacenIndexedDb())).resolves.toEqual([])
      // El carrito queda intacto para que el cajero decida después de revisar.
      expect(screen.getByText('Coca Cola 1L')).toBeInTheDocument()
    })

    it('con la venta local rechazada por falta de números y el cobro online sin respuesta, no encola con otro número', async () => {
      await prepararAlmacenOffline()
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await montarConInstantanea()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await cobrarConEfectivo('100')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText(TEXTO_DE_COBRO_INCIERTO)).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument()
      await expect(leerOutbox(crearAlmacenIndexedDb())).resolves.toEqual([])
    })
  })

  describe('facturación al cobrar: espera acotada de la factura (T6b)', () => {
    const NUMERO_DE_LA_VENTA = '0007-00000500'

    function ventaAprobada(estado: FiscalDeVenta['estado'] = 'aprobado'): ComprobanteEmitido {
      return comprobanteEmitidoFixture({ numeroVisible: NUMERO_DE_LA_VENTA, numero: 500, fiscal: fiscalFixture(estado) })
    }

    /** El POST de la venta lo controla el test: sin resolver, ni la espera ni el drenado terminan. */
    function ventaPendienteDeRespuesta() {
      let responder!: (comprobante: ComprobanteEmitido) => void
      const respuesta = new Promise<ComprobanteEmitido>((resolver) => {
        responder = resolver
      })
      apiPostMock.mockImplementation((ruta: string) => (ruta === '/ventas' ? respuesta : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))))
      return responder
    }

    function mediosConPorcentaje(porcentajeFacturacion: number) {
      mockearApiGet((ruta) =>
        ruta === '/catalogos/medios-pago' ? Promise.resolve<MedioPagoListado[]>([{ ...medioEfectivo, porcentajeFacturacion }, medioTarjeta, medioCuentaCorriente]) : undefined,
      )
    }

    async function cargarYCobrar({ facturar }: { facturar: boolean }, alEmitir: ReturnType<typeof vi.fn>) {
      await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
      renderPos('/pos', { alEmitir: alEmitir as NonNullable<ComponentProps<typeof Pos>>['alEmitir'] })
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      await cobrarConEfectivo('100')
      if (facturar) await userEvent.click(screen.getByRole('checkbox', { name: 'Facturar' }))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    }

    it('forzado y en línea: espera la respuesta de ESA venta y le pasa la factura aprobada a alEmitir', async () => {
      const responder = ventaPendienteDeRespuesta()
      const alEmitir = vi.fn()

      await cargarYCobrar({ facturar: true }, alEmitir)

      expect(await screen.findByRole('button', { name: 'Facturando…' })).toBeDisabled()
      expect(alEmitir).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument()
      await waitFor(() => expect(llamadasPost('/ventas')).toHaveLength(1))
      expect(llamadasPost('/ventas')[0][1]).toMatchObject({ forzarFactura: true, numeroPreasignado: 500 })

      await act(async () => {
        responder(ventaAprobada())
      })

      await screen.findByRole('dialog', { name: 'Venta finalizada' })
      const comprobante = alEmitir.mock.calls[0][0] as ComprobanteEmitido
      expect(comprobante.fiscal).toEqual(fiscalFixture('aprobado'))
      expect(comprobante.numeroVisible).toBe(NUMERO_DE_LA_VENTA)
      expect(screen.queryByText('Guardada en este dispositivo')).not.toBeInTheDocument()
    })

    it('con la factura aprobada, alEmitir recibe el comprobante del servidor y no el sintético local', async () => {
      const responder = ventaPendienteDeRespuesta()
      const alEmitir = vi.fn()

      await cargarYCobrar({ facturar: true }, alEmitir)
      await screen.findByRole('button', { name: 'Facturando…' })
      await act(async () => {
        responder({ ...ventaAprobada(), id: 9001, total: 123, subtotal: 123 })
      })

      await screen.findByRole('dialog', { name: 'Venta finalizada' })
      const comprobante = alEmitir.mock.calls[0][0] as ComprobanteEmitido
      expect(comprobante.id).toBe(9001)
      expect(comprobante.total).toBe(123)
      expect(comprobante.fiscal).toEqual(fiscalFixture('aprobado'))
    })

    it('un medio al 100 % también espera, sin forzar', async () => {
      mediosConPorcentaje(100)
      const responder = ventaPendienteDeRespuesta()
      const alEmitir = vi.fn()

      await cargarYCobrar({ facturar: false }, alEmitir)

      expect(await screen.findByRole('button', { name: 'Facturando…' })).toBeInTheDocument()
      expect(alEmitir).not.toHaveBeenCalled()
      await act(async () => {
        responder(ventaAprobada())
      })
      await screen.findByRole('dialog', { name: 'Venta finalizada' })
      expect(llamadasPost('/ventas')[0][1]).not.toHaveProperty('forzarFactura')
    })

    it('sin respuesta a tiempo: imprime el ticket (sin factura aprobada) y la venta queda guardada', async () => {
      controlDeFactura.esperaMs = 150
      ventaPendienteDeRespuesta()
      const alEmitir = vi.fn()

      await cargarYCobrar({ facturar: true }, alEmitir)

      expect(await screen.findByRole('dialog', { name: 'Venta finalizada' })).toBeInTheDocument()
      expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).fiscal).toBeUndefined()
      expect(screen.getByText('Guardada en este dispositivo')).toBeInTheDocument()
      await expect(leerOutbox(crearAlmacenIndexedDb())).resolves.toHaveLength(1)
    })

    it('con la respuesta a tiempo pero la factura todavía pendiente, imprime el ticket', async () => {
      const responder = ventaPendienteDeRespuesta()
      const alEmitir = vi.fn()

      await cargarYCobrar({ facturar: true }, alEmitir)
      await screen.findByRole('button', { name: 'Facturando…' })
      await act(async () => {
        responder(ventaAprobada('pendiente'))
      })

      await screen.findByRole('dialog', { name: 'Venta finalizada' })
      expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).fiscal).toBeUndefined()
    })

    it('con un porcentaje parcial no espera: el ticket sale al instante y el envío sigue en segundo plano', async () => {
      mediosConPorcentaje(40)
      ventaPendienteDeRespuesta()
      const alEmitir = vi.fn()

      await cargarYCobrar({ facturar: false }, alEmitir)

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(alEmitir).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('button', { name: 'Facturando…' })).not.toBeInTheDocument()
      await waitFor(() => expect(llamadasPost('/ventas')).toHaveLength(1))
    })

    it('sin conexión no espera, aunque la venta sea forzada', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        ventaPendienteDeRespuesta()
        const alEmitir = vi.fn()

        await cargarYCobrar({ facturar: true }, alEmitir)

        expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
        expect(alEmitir).toHaveBeenCalledTimes(1)
        expect(screen.queryByRole('button', { name: 'Facturando…' })).not.toBeInTheDocument()
      } finally {
        sinRed.mockRestore()
      }
    })
  })

  /**
   * Venta local a un cliente identificado (José Gómez, #30, lista 2) con cuenta corriente. El
   * artículo vale 100 en la lista 1 y 80 en la 2, y `/ofertas/resolver` devuelve 100: $ 80 solo
   * sale de la vista previa local con la lista del cliente. `/clientes/30` contesta dos veces: al
   * elegir el cliente (dato fresco, con `saldoAlElegir`) y en la consulta del límite antes de
   * encolar, que resuelve `consulta`.
   */
  describe('checkout local de un cliente identificado con cuenta corriente', () => {
    const joseGomez = clienteFixture({
      id: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false,
      idListaPrecio: 2, limiteCredito: 1000, creditoIlimitado: false, saldo: 0,
    })

    async function armarVentaEnCuentaCorriente(params: {
      saldoEnInstantanea: number
      saldoAlElegir?: number
      consulta: () => Promise<unknown>
      /** La lectura al elegir el cliente falla: su saldo en pantalla es el de la copia local. */
      fallaLaLecturaAlElegir?: boolean
      ventasEnLaCola?: { idLocal: string; numeroPreasignado: number; idCliente: number; consumoCuentaCorriente: number }[]
      props?: ComponentProps<typeof Pos>
    }) {
      const articulo: ArticuloDeInstantanea = {
        ...articuloDeInstantaneaFixture(),
        preciosPorLista: [
          { idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] },
          { idListaPrecio: 2, precioOriginal: 80, precioFinal: 80, descuentoUnitario: 0, aplicadas: [] },
        ],
      }
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({
          articulos: [articulo],
          clientes: [
            clienteDeInstantaneaFixture(),
            clienteDeInstantaneaFixture({
              idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false,
              idListaPrecio: 2, limiteCredito: 1000, creditoIlimitado: false, saldo: params.saldoEnInstantanea,
            }),
          ],
        }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      for (const v of params.ventasEnLaCola ?? []) {
        await agregarAOutbox(crearAlmacenIndexedDb(), {
          idLocal: v.idLocal,
          numeroPreasignado: v.numeroPreasignado,
          idPuntoVenta: 7,
          creadoEn: '2026-09-20T09:00:00.000Z',
          solicitud: { idPuntoVenta: 7, idCliente: v.idCliente, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
          consumoCuentaCorriente: v.consumoCuentaCorriente,
        })
      }
      let consultasDelCliente = 0
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve<PaginaDe<ClienteListado>>({ items: [], total: 0, pagina: 1, tamanio: 25 })
        if (ruta === '/clientes/30') {
          consultasDelCliente += 1
          if (consultasDelCliente === 1 && params.fallaLaLecturaAlElegir) return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
          return consultasDelCliente === 1 ? Promise.resolve({ ...joseGomez, saldo: params.saldoAlElegir ?? 0 }) : params.consulta()
        }
        return undefined
      })
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await montarConInstantanea(params.props)

      await buscarYElegirCliente('gomez', '#30 — José Gómez')
      await waitFor(() => expect(llamadasGet('/clientes/30')).toHaveLength(1))

      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await waitFor(() => expect(screen.getByText('$ 80,00', { selector: 'strong' })).toBeInTheDocument())

      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioCuentaCorriente.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioCuentaCorriente.nombre} (fila 1)`), '80')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    }

    it('con el servidor confirmando que cabe, encola con los precios de su lista y limiteDeCreditoNoValidado en false', async () => {
      await armarVentaEnCuentaCorriente({ saldoEnInstantanea: 0, consulta: () => Promise.resolve({ ...joseGomez, saldo: 100 }) })

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(screen.queryByText(/No se pudo validar el límite de crédito/)).not.toBeInTheDocument()
      const [venta] = await leerOutbox(crearAlmacenIndexedDb())
      expect(venta.solicitud).toMatchObject({ idCliente: 30, numeroPreasignado: 500, limiteDeCreditoNoValidado: false })
      expect(venta.solicitud.lineas?.[0]).toMatchObject({ precioUnitario: 80 })
      expect(llamadasGet('/clientes/30')).toHaveLength(2)
      expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toEqual([])
    })

    describe('saldo para el ticket (alEmitir)', () => {
      const consultaQueCabe = () => Promise.resolve({ ...joseGomez, saldo: 0 })
      const emitidoA = (alEmitir: ReturnType<typeof vi.fn>) => {
        expect(alEmitir).toHaveBeenCalledTimes(1)
        return { cliente: alEmitir.mock.calls[0][1] as ClienteListado, saldo: alEmitir.mock.calls[0][3] }
      }

      it('con la cola vacía y el saldo leído del servidor, informa pendiente 0 y saldo confirmado', async () => {
        const alEmitir = vi.fn()
        await armarVentaEnCuentaCorriente({ saldoEnInstantanea: 0, consulta: consultaQueCabe, props: { alEmitir } })

        await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

        await waitFor(() => expect(alEmitir).toHaveBeenCalled())
        expect(emitidoA(alEmitir).saldo).toEqual({ consumoPendiente: 0, saldoConfirmado: true })
      })

      it('con ventas del mismo cliente en la cola informa su suma (100) sin contar la que se emite ni las de otro cliente (900)', async () => {
        const alEmitir = vi.fn()
        await armarVentaEnCuentaCorriente({
          saldoEnInstantanea: 0,
          consulta: consultaQueCabe,
          ventasEnLaCola: [
            { idLocal: 'propia-previa', numeroPreasignado: 400, idCliente: 30, consumoCuentaCorriente: 100 },
            { idLocal: 'de-otro', numeroPreasignado: 401, idCliente: 99, consumoCuentaCorriente: 900 },
          ],
          props: { alEmitir },
        })

        await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

        await waitFor(() => expect(alEmitir).toHaveBeenCalled())
        expect(emitidoA(alEmitir).saldo).toEqual({ consumoPendiente: 100, saldoConfirmado: true })
        expect(await leerOutbox(crearAlmacenIndexedDb())).toHaveLength(3)
      })

      it('si la lectura del cliente al elegirlo falló, el saldo no está confirmado', async () => {
        const alEmitir = vi.fn()
        await armarVentaEnCuentaCorriente({ saldoEnInstantanea: 0, consulta: consultaQueCabe, fallaLaLecturaAlElegir: true, props: { alEmitir } })

        await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

        await waitFor(() => expect(alEmitir).toHaveBeenCalled())
        expect(emitidoA(alEmitir).saldo).toEqual({ consumoPendiente: 0, saldoConfirmado: false })
      })
    })

    it('con el servidor diciendo que supera el límite, informa el rechazo y no encola ni cobra online', async () => {
      await armarVentaEnCuentaCorriente({ saldoEnInstantanea: 0, consulta: () => Promise.resolve({ ...joseGomez, saldo: 950 }) })

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('El pago supera el límite de crédito del cliente.')).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Venta finalizada' })).not.toBeInTheDocument()
      await expect(leerOutbox(crearAlmacenIndexedDb())).resolves.toEqual([])
      expect(llamadasPost('/ventas')).toEqual([])
    })

    it('sin respuesta del servidor, la registra igual y avisa que el límite no se validó, con la pista de la copia local', async () => {
      // Tanto la copia local como el dato que trajo la pantalla al elegir el cliente dicen que el
      // pago supera el límite: con la vista previa local ninguno de los dos bloquea "Cobrar"
      // (`armarVentaEnCuentaCorriente` espera a que quede habilitado).
      await armarVentaEnCuentaCorriente({
        saldoEnInstantanea: 950,
        saldoAlElegir: 950,
        consulta: () => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))),
      })
      expect(screen.getByText(/este pago supera el límite de crédito del cliente\. Se consulta al servidor al cobrar\./)).toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(
        screen.getByText(/^No se pudo validar el límite de crédito con el servidor: la venta se registró igual\. Según los datos de hace .+, el cliente supera su límite\.$/),
      ).toBeInTheDocument()
      const [venta] = await leerOutbox(crearAlmacenIndexedDb())
      expect(venta.solicitud.limiteDeCreditoNoValidado).toBe(true)
    })

    it('sin respuesta del servidor y con la copia local dentro del límite, avisa sin la pista', async () => {
      await armarVentaEnCuentaCorriente({
        saldoEnInstantanea: 0,
        consulta: () => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))),
      })
      expect(screen.queryByText(/Se consulta al servidor al cobrar/)).not.toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(
        await screen.findByText('No se pudo validar el límite de crédito con el servidor: la venta se registró igual.'),
      ).toBeInTheDocument()
    })
  })

  describe('"Cerrar caja" bloqueado con el outbox no vacío (Parte D, regla dura)', () => {
    it('con una venta sin sincronizar, "Cerrar caja" no navega y muestra el motivo', async () => {
      const almacen = crearAlmacenIndexedDb()
      await guardarLocal(almacen, instantaneaFixture())
      await agregarAOutbox(almacen, {
        idLocal: 'pendiente-1',
        numeroPreasignado: 500,
        idPuntoVenta: 7,
        creadoEn: '2026-09-20T09:00:00.000Z',
        solicitud: { idPuntoVenta: 7, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
      })
      // El drenado en segundo plano NUNCA debe ser lo que vacíe el outbox de este test — se
      // corta la red de `/ventas` para que la venta encolada quede ahí (mismo escenario real:
      // sigue sin señal, por eso el outbox no está vacío todavía).
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )

      renderPos()
      await esperarAlConsumidorFinal()
      await waitFor(async () => expect(await leerOutbox(crearAlmacenIndexedDb())).toHaveLength(1))

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText(/No se puede cerrar la caja: hay 1 venta sin sincronizar/)).toBeInTheDocument()
      expect(screen.queryByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeInTheDocument()
    })

    // judgment-day ronda 1 (CRITICAL): una venta rechazada de forma permanente sale del outbox
    // (goal: no bloquear el drenado del resto de la cola) pero sigue siendo real, con ticket
    // entregado — "Cerrar caja" tiene que seguir bloqueado igual, mostrando el motivo real.
    it('con una venta que necesita atención (outbox ya vacío), "Cerrar caja" no navega y muestra el motivo', async () => {
      const almacen = crearAlmacenIndexedDb()
      await guardarLocal(almacen, instantaneaFixture())
      await agregarARechazada(almacen, {
        idLocal: 'rechazada-1',
        numeroPreasignado: 500,
        idPuntoVenta: 7,
        creadoEn: '2026-09-20T09:00:00.000Z',
        solicitud: { idPuntoVenta: 7, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
        mensaje: 'La venta 0007-00000500 no se pudo sincronizar: rechazo del servidor.',
      })
      mockearApiGet()

      renderPos()
      await esperarAlConsumidorFinal()
      // judgment-day ronda 2 (SUGGESTION): concordancia singular/plural — "1 venta(s) necesitan
      // atención" era agramatical para cantidad 1; con una sola venta rechazada el texto real es
      // "1 venta necesita atención" (ver `fraseVentasNecesitanAtencion` en `Pos.tsx`).
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText(/No se puede cerrar la caja: 1 venta necesita atención\./)).toBeInTheDocument()
      expect(screen.queryByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeInTheDocument()
    })
  })

  // judgment-day ronda 2 (WARNING): antes de este fix `ventasConError` no tenía ninguna salida —
  // el comentario de `outboxOffline.ts` prometía que un humano las resolvía y no había ninguna
  // función para hacerlo (`claims-match-code`). Ahora "Reintentar" y "Descartar" son reales.
  describe('venta que necesita atención — reintentar/descartar (judgment-day ronda 2, WARNING)', () => {
    async function prepararVentaRechazada() {
      const almacen = crearAlmacenIndexedDb()
      await guardarLocal(almacen, instantaneaFixture())
      await agregarARechazada(almacen, {
        idLocal: 'rechazada-1',
        numeroPreasignado: 500,
        idPuntoVenta: 7,
        creadoEn: '2026-09-20T09:00:00.000Z',
        solicitud: { idPuntoVenta: 7, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
        mensaje: 'La venta 0007-00000500 no se pudo sincronizar: rechazo del servidor.',
      })
      mockearApiGet()
    }

    it('"Reintentar" saca la venta de "necesita atención" y la vuelve a poner en el outbox', async () => {
      await prepararVentaRechazada()
      // La red de `/ventas` sigue sin señal — el reintento solo tiene que RE-ENCOLARLA, nunca
      // drenarla solo por haber tocado el botón (eso lo hace el próximo ciclo de `drenarOutbox`).
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )

      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

      await waitFor(() => expect(screen.queryByText('1 venta necesita atención')).not.toBeInTheDocument())
      await waitFor(async () => expect(await leerOutbox(crearAlmacenIndexedDb())).toHaveLength(1))
    })

    it('"Descartar" abre un modal de confirmación que nombra la venta y deja el foco en Cancelar — "Cancelar" no cambia nada', async () => {
      await prepararVentaRechazada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      const disparador = screen.getByRole('button', { name: 'Descartar' })
      await userEvent.click(disparador)
      const dialogo = await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      expect(within(dialogo).getByText(/¿Descartar la venta 0007-00000500\?/)).toBeInTheDocument()
      // La opción segura es la que tiene el foco: un Enter de más nunca descarta una venta real.
      expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toHaveFocus()

      await userEvent.keyboard('{Enter}')
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      // Nunca se descartó en silencio: sigue "necesitando atención" y bloqueando el cierre.
      expect(screen.getByText('1 venta necesita atención')).toBeInTheDocument()
      expect(disparador).toHaveFocus()
    })

    it('Escape cierra la confirmación sin descartar', async () => {
      await prepararVentaRechazada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      await userEvent.keyboard('{Escape}')

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(screen.getByText('1 venta necesita atención')).toBeInTheDocument()
    })

    it('con la confirmación abierta, F9 no abre el cobro por detrás (y sin ella sí lo abre)', async () => {
      await prepararVentaRechazada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '100')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      const dialogo = await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      fireEvent.keyDown(document, { key: 'F9' })
      expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()

      await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))
      fireEvent.keyDown(document, { key: 'F9' })
      expect(await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })).toBeInTheDocument()
    })

    it('con la confirmación abierta, F2 y F4 no abren los buscadores por detrás (y sin ella sí)', async () => {
      await prepararVentaRechazada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      const dialogo = await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      fireEvent.keyDown(document, { key: 'F2' })
      fireEvent.keyDown(document, { key: 'F4' })
      expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Buscar combo' })).not.toBeInTheDocument()

      await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))
      fireEvent.keyDown(document, { key: 'F2' })
      expect(await screen.findByRole('dialog', { name: 'Buscar artículo' })).toBeInTheDocument()
    })

    it('si la venta sale de "necesita atención" con la confirmación abierta, el modal se cierra y el foco vuelve al código', async () => {
      await prepararVentaRechazada()
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      // Otro camino la saca de la lista mientras el modal está abierto (aquí, "Reintentar" desde detrás).
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

      await waitFor(() => expect(screen.queryByText('1 venta necesita atención')).not.toBeInTheDocument())
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toHaveFocus())
    })

    it('"Confirmar descarte" la saca de "necesita atención" para siempre y deja cerrar la caja', async () => {
      await prepararVentaRechazada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      await userEvent.click(screen.getByRole('button', { name: 'Confirmar descarte' }))

      await waitFor(() => expect(screen.queryByText('1 venta necesita atención')).not.toBeInTheDocument())
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

      await userEvent.click(await botonCerrarCajaHabilitado())
      expect(await screen.findByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).toBeInTheDocument()
    })

    it('si el almacén falla al descartar, el error se ve dentro del modal, que sigue abierto, y la venta sigue pendiente', async () => {
      await prepararVentaRechazada()
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByText('1 venta necesita atención')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      const dialogo = await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      controlDeOutbox.fallarQuitarDeRechazada = true
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar descarte' }))

      expect(await within(dialogo).findByText(/No se pudo descartar la venta/)).toBeInTheDocument()
      expect(screen.getByRole('alertdialog', { name: 'Confirmar descarte' })).toBeInTheDocument()
      expect(screen.getByText('1 venta necesita atención')).toBeInTheDocument()
    })
  })

  // judgment-day ronda 1 (WARNING): "el precio que se mostró es el que se cobra" — la vista
  // previa offline deliberadamente NO se re-corre con un refresco en segundo plano de la
  // instantánea (mismo criterio documentado en el efecto de precios de `Pos.tsx`), así que un
  // refresco que aterriza ENTRE la vista previa y el click de "Cobrar" no puede cambiar ni lo
  // que se persiste ni lo que el ticket muestra.
  describe('congelado del precio offline entre la vista previa y "Cobrar"', () => {
    it('un refresco de instantánea en segundo plano después de la vista previa NO cambia el precio cobrado ni el del ticket', async () => {
      const precioViejo = 100
      const precioNuevo = 150
      const instantaneaConPrecio = (precio: number) =>
        instantaneaFixture({ articulos: [articuloDeInstantaneaFixture({ precioOriginal: precio, precioFinal: precio, descuentoUnitario: 0 })] })

      await prepararAlmacenOffline({ instantanea: instantaneaConPrecio(precioViejo), bloque: { desde: 500, hasta: 599, proximo: 500 } })

      let llamadasInstantanea = 0
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') {
          llamadasInstantanea += 1
          // La PRIMERA llamada (ciclo de montaje) devuelve el mismo precio ya persistido — recién
          // la SEGUNDA (disparada más abajo por el evento `online`, el backstop del intervalo)
          // trae el precio nuevo, simulando un cambio de catálogo server-side entre ambos ciclos.
          return Promise.resolve(instantaneaConPrecio(llamadasInstantanea === 1 ? precioViejo : precioNuevo))
        }
        return undefined
      })
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === RUTA_RESOLVER_DEL_CARRITO || ruta === '/ventas'
          ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
          : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )

      renderPos()
      await esperarAlConsumidorFinal()
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')

      // Vista previa offline con el precio VIEJO — lo que el cajero efectivamente ve en pantalla.
      await waitFor(() => expect(screen.getByText(`$ ${precioViejo},00`, { selector: 'strong' })).toBeInTheDocument())

      await cobrarConEfectivo(String(precioViejo))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      // El evento `online` es un backstop documentado del propio hook (dispara un ciclo YA, sin
      // esperar el intervalo) — refresca la instantánea del hook al precio NUEVO, sin tocar
      // carrito/cliente/punto de venta, así que la vista previa NUNCA vuelve a correr.
      await act(async () => {
        window.dispatchEvent(new Event('online'))
      })
      await waitFor(() => expect(llamadasInstantanea).toBeGreaterThanOrEqual(2))

      // La vista previa SIGUE mostrando el precio VIEJO — la prueba de que nunca se re-corrió.
      expect(screen.getByText(`$ ${precioViejo},00`, { selector: 'strong' })).toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      // El modal "Venta finalizada" (el ticket) muestra el TOTAL VIEJO — el que el cajero vio y cobró.
      expect(screen.getByText(new RegExp(`Total: \\$ ${precioViejo},00`))).toBeInTheDocument()
      expect(screen.queryByText(new RegExp(`Total: \\$ ${precioNuevo},00`))).not.toBeInTheDocument()

      // Y lo persistido en el outbox (lo que de verdad se sincroniza) usa el precio VIEJO — nunca
      // el nuevo que la instantánea del hook ya tiene para este momento.
      const almacen = crearAlmacenIndexedDb()
      const outbox = await leerOutbox(almacen)
      expect(outbox).toHaveLength(1)
      expect(outbox[0].solicitud.lineas?.[0]).toMatchObject({ precioUnitario: precioViejo })
    })
  })

  describe('combos (T5a): la vista previa, el payload encolado y el comprobante comparten la misma regla', () => {
    const CODIGO_PANCHO = '7790002222222'
    const combo7 = {
      idCombo: 7,
      codigo: 7,
      nombre: 'Pancho + Coca',
      precio: 5000,
      componentes: [
        { idArticulo: 1, cantidad: 1 },
        { idArticulo: 2, cantidad: 1 },
      ],
    }

    const instantaneaConCombo = (unidadPancho: 'Unidad' | 'Peso' = 'Unidad') =>
      instantaneaFixture({
        articulos: [
          articuloDeInstantaneaFixture({ precioOriginal: 2500, precioFinal: 2500, unidadVenta: 'Unidad' }),
          articuloDeInstantaneaFixture({
            idArticulo: 2,
            codigoInterno: 'A0002',
            nombre: 'Pancho',
            codigosBarra: [CODIGO_PANCHO],
            precioOriginal: 3000,
            precioFinal: 3000,
            unidadVenta: unidadPancho,
          }),
        ],
        combos: [combo7],
      })

    async function cargarPanchoYCoca() {
      await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Coca Cola 1L')
      await userEvent.type(screen.getByLabelText('Código escaneado'), CODIGO_PANCHO)
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByText('Pancho')
    }

    function mockearEnvioColgado() {
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
    }

    it('la vista previa sale de la copia local con el combo aplicado, sin llamar al servidor', async () => {
      await prepararAlmacenOffline({ instantanea: instantaneaConCombo() })
      await montarConInstantanea()

      await cargarPanchoYCoca()

      await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())
      expect(llamadasPost(RUTA_RESOLVER_DEL_CARRITO)).toEqual([])
      const filaPancho = screen.getByText('Pancho').closest('tr') as HTMLElement
      expect(within(filaPancho).getByText('Pancho + Coca -$ 273,00')).toBeInTheDocument()
      expect(within(panelDatosDeLaVenta()).getByText('Combo Pancho + Coca')).toBeInTheDocument()
    })

    it('encola cada línea consumida con sus tres campos de combo y el comprobante sintético trae el mismo importe', async () => {
      await prepararAlmacenOffline({ instantanea: instantaneaConCombo(), bloque: { desde: 500, hasta: 599, proximo: 500 } })
      mockearEnvioColgado()
      const alEmitir = vi.fn()
      renderPos('/pos', { alEmitir })
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
      await cargarPanchoYCoca()
      await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())
      await cobrarConEfectivo('5000')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(screen.getByText('Total: $ 5.000,00')).toBeInTheDocument()

      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox).toHaveLength(1)
      expect(outbox[0].solicitud.lineas).toEqual([
        expect.objectContaining({ idArticulo: 1, precioUnitario: 2500, descuentoUnitario: 0, unidadesConsumidasPorCombo: 1, ahorroDeCombo: 227, idCombo: 7 }),
        expect.objectContaining({ idArticulo: 2, precioUnitario: 3000, descuentoUnitario: 0, unidadesConsumidasPorCombo: 1, ahorroDeCombo: 273, idCombo: 7 }),
      ])

      const comprobante = alEmitir.mock.calls[0][0] as ComprobanteEmitido
      expect(comprobante.total).toBe(5000)
      expect(comprobante.descuentoTotal).toBe(500)
      expect(comprobante.items.map((i) => [i.descuento, i.total, i.idCombo])).toEqual([
        [227, 2273, 7],
        [273, 2727, 7],
      ])
    })

    it('un artículo pesable entra al combo cuando su unidad admite la cantidad del componente: se descuenta y viajan los campos de combo', async () => {
      await prepararAlmacenOffline({ instantanea: instantaneaConCombo('Peso'), bloque: { desde: 500, hasta: 599, proximo: 500 } })
      mockearEnvioColgado()
      await montarConInstantanea()
      await cargarPanchoYCoca()
      await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())
      await cobrarConEfectivo('5000')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox[0].solicitud.lineas).toEqual([
        expect.objectContaining({ idArticulo: 1, unidadesConsumidasPorCombo: 1, ahorroDeCombo: 227, idCombo: 7 }),
        expect.objectContaining({ idArticulo: 2, unidadesConsumidasPorCombo: 1, ahorroDeCombo: 273, idCombo: 7 }),
      ])
    })
  })

  describe('sincronización: arranque y "Sincronizar ahora"', () => {
    it('POS de escritorio: "Cobrar" queda deshabilitado mientras corre la sincronización de arranque, y se habilita al terminar', () =>
      comoPosDeEscritorio(async () => {
        await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
        let resolverInstantanea: (valor: InstantaneaDePos) => void = () => {}
        mockearApiGet((ruta) => {
          if (ruta === '/pos/instantanea') {
            return new Promise<InstantaneaDePos>((r) => {
              resolverInstantanea = r
            })
          }
          return undefined
        })
        await montarConInstantanea()

        await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
        await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
        await screen.findByText('Coca Cola 1L')
        await cobrarConEfectivo('100')

        expect(screen.getByText('Sincronizando con el servidor antes de cobrar…')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()

        await act(async () => {
          resolverInstantanea(instantaneaFixture())
        })

        await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
        expect(screen.queryByText('Sincronizando con el servidor antes de cobrar…')).not.toBeInTheDocument()
    }))

    it('app web: la venta nunca espera la sincronización de arranque (la instantánea es solo de dispositivo)', async () => {
      mockearApiGet((ruta) => (ruta === '/pos/instantanea' ? new Promise<InstantaneaDePos>(() => {}) : undefined))
      await armarVentaLista()

      expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled()
      expect(screen.queryByText('Sincronizando con el servidor antes de cobrar…')).not.toBeInTheDocument()
    })

    it('"Sincronizar ahora" corre un solo ciclo aunque se lo active dos veces en el mismo tick', async () => {
      await prepararAlmacenOffline()
      let resolverInstantanea: (valor: InstantaneaDePos) => void = () => {}
      mockearApiGet((ruta) => {
        if (ruta === '/pos/instantanea') {
          return new Promise<InstantaneaDePos>((r) => {
            resolverInstantanea = r
          })
        }
        return undefined
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await waitFor(() => expect(llamadasGet('/pos/instantanea')).toHaveLength(1))
      // El ciclo de arranque está en vuelo: el botón ya lo refleja.
      expect(await screen.findByRole('button', { name: 'Sincronizando…' })).toBeDisabled()
      await act(async () => {
        resolverInstantanea(instantaneaFixture())
      })
      const boton = await screen.findByRole('button', { name: 'Sincronizar ahora' })

      act(() => {
        boton.click()
        boton.click()
      })

      await waitFor(() => expect(llamadasGet('/pos/instantanea')).toHaveLength(2))
      expect(screen.getByRole('button', { name: 'Sincronizando…' })).toBeDisabled()
      await act(async () => {
        resolverInstantanea(instantaneaFixture())
      })
      expect(await screen.findByRole('button', { name: 'Sincronizar ahora' })).toBeEnabled()
      expect(llamadasGet('/pos/instantanea')).toHaveLength(2)
    })

    it('no ofrece ningún campo para configurar el intervalo de sincronización', async () => {
      await prepararAlmacenOffline()
      await montarConInstantanea()

      expect(await screen.findByRole('button', { name: 'Sincronizar ahora' })).toBeInTheDocument()
      expect(screen.queryByLabelText('Minutos entre sincronizaciones')).not.toBeInTheDocument()
    })
  })

  describe('"Cerrar caja" intenta drenar el outbox antes de bloquear', () => {
    it('si el drenado previo al cierre falla, "Cerrar caja" vuelve a quedar operable y un segundo intento cierra', async () => {
      renderPos()
      await esperarAlConsumidorFinal()

      controlDeOutbox.fallarLectura = true
      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText('No se pudo verificar el turno abierto.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeEnabled()

      controlDeOutbox.fallarLectura = false
      await userEvent.click(await botonCerrarCajaHabilitado())
      expect(await screen.findByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).toBeInTheDocument()
    })

    it('con el outbox vacío igual rinde la cola antes de consultar el turno (la guarda del servidor exige un reporte fresco)', async () => {
      const almacen = crearAlmacenIndexedDb()
      await guardarLocal(almacen, instantaneaFixture())
      await guardarBloque(almacen, { idPuntoVenta: 7, codigoTipoComprobante: 'TX', desde: 500, hasta: 599, proximo: 510 })
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/pos/rendicion-de-cola' ? Promise.resolve(undefined) : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )

      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: 'Sincronizar ahora' })
      const rendicionesAntes = llamadasPost('/pos/rendicion-de-cola').length

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).toBeInTheDocument()
      const indiceRendicion = apiPostMock.mock.calls.findLastIndex((c) => c[0] === '/pos/rendicion-de-cola')
      expect(llamadasPost('/pos/rendicion-de-cola').length).toBeGreaterThan(rendicionesAntes)
      expect(apiPostMock.mock.calls[indiceRendicion][1]).toEqual({ codigoTipoComprobante: 'TX', entregadoHasta: 509, pendientes: 0 })
      const ordenRendicion = apiPostMock.mock.invocationCallOrder[indiceRendicion]
      const indiceTurno = apiGetMock.mock.calls.findLastIndex((c) => (c[0] as string).startsWith('/caja/turnos/abierto'))
      expect(ordenRendicion).toBeLessThan(apiGetMock.mock.invocationCallOrder[indiceTurno])
    })

    it('si el drenado vacía el outbox, el cierre sigue sin bloquear al cajero', async () => {
      const almacen = crearAlmacenIndexedDb()
      await guardarLocal(almacen, instantaneaFixture())
      await agregarAOutbox(almacen, {
        idLocal: 'pendiente-1',
        numeroPreasignado: 500,
        idPuntoVenta: 7,
        creadoEn: '2026-09-20T09:00:00.000Z',
        solicitud: { idPuntoVenta: 7, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
      })
      // El ciclo de arranque no tiene señal; recién el drenado de "Cerrar caja" llega al servidor.
      let enviosDeVentas = 0
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta !== '/ventas') return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
        enviosDeVentas += 1
        return enviosDeVentas === 1 ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))) : Promise.resolve(comprobanteEmitidoFixture())
      })

      renderPos()
      await esperarAlConsumidorFinal()
      await waitFor(async () => expect(await leerOutbox(crearAlmacenIndexedDb())).toHaveLength(1))
      await waitFor(() => expect(enviosDeVentas).toBe(1))

      await userEvent.click(await botonCerrarCajaHabilitado())

      expect(await screen.findByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).toBeInTheDocument()
      expect(enviosDeVentas).toBe(2)
      await expect(leerOutbox(almacen)).resolves.toEqual([])
    })
  })

  describe('POS de escritorio: arranque sin red y red lenta (copia local)', () => {
    const CLAVE_TURNO_LOCAL = 'ways.pos.turnoConfirmado.7'
    const efectivoDeInstantanea = { idMedioPago: 1, nombre: 'Efectivo', comportamiento: 'Efectivo', admiteVuelto: true, requiereReferencia: false } as const

    afterEach(() => {
      localStorage.removeItem(CLAVE_TURNO_LOCAL)
    })

    const sinRed = () => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))

    async function prepararCopiaLocal() {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ mediosDePago: [efectivoDeInstantanea], toleranciaPago: 10 }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
    }

    it('arranque sin red: Consumidor Final, medios, tolerancia y turno salen de la copia local y se puede vender', () =>
      comoPosDeEscritorio(async () => {
        guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture())
        await prepararCopiaLocal()
        apiGetMock.mockImplementation(sinRed)
        apiPostMock.mockImplementation(sinRed)

        renderPos()

        await esperarAlConsumidorFinal()
        expect(await screen.findByText(/Sin conexión — datos de hace/)).toBeInTheDocument()
        expect(screen.getByText('Caja abierta')).toBeInTheDocument()
        expect(screen.queryByText(/No se pudieron cargar/)).not.toBeInTheDocument()
        expect(screen.queryByText(/No se pudo consultar el turno/)).not.toBeInTheDocument()

        await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
        await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
        await screen.findByText('Coca Cola 1L')
        await cobrarConEfectivo('100')
        await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
        await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

        expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
        expect((await leerOutbox(crearAlmacenIndexedDb())).map((v) => v.numeroPreasignado)).toEqual([500])
      }))

    it('arranque sin red y sin un turno confirmado antes: no inventa uno', () =>
      comoPosDeEscritorio(async () => {
        await prepararCopiaLocal()
        apiGetMock.mockImplementation(sinRed)
        apiPostMock.mockImplementation(sinRed)

        renderPos()

        expect(await screen.findByText('No se pudo consultar el turno abierto de este punto de venta.')).toBeInTheDocument()
        expect(screen.queryByText('Caja abierta')).not.toBeInTheDocument()
        expect(localStorage.getItem(CLAVE_TURNO_LOCAL)).toBeNull()
      }))

    it('arranque sin red con una confirmación de turno de hace más de 24 h: no la usa', () =>
      comoPosDeEscritorio(async () => {
        guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture(), new Date(Date.now() - 25 * 60 * 60_000))
        await prepararCopiaLocal()
        apiGetMock.mockImplementation(sinRed)
        apiPostMock.mockImplementation(sinRed)

        renderPos()

        expect(await screen.findByText('No se pudo consultar el turno abierto de este punto de venta.')).toBeInTheDocument()
        expect(screen.queryByText('Caja abierta')).not.toBeInTheDocument()
      }))

    it('el turno que confirma el servidor queda guardado, y se borra cuando el servidor dice que no hay', () =>
      comoPosDeEscritorio(async () => {
        await prepararCopiaLocal()
        const { unmount } = renderPos()
        await screen.findByText('Caja abierta')
        await waitFor(() => expect(leerTurnoConfirmadoLocal(7)).toEqual(turnoAbiertoFixture()))
        unmount()

        mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
        renderPos()
        await screen.findByText('Caja cerrada')
        await waitFor(() => expect(localStorage.getItem(CLAVE_TURNO_LOCAL)).toBeNull())
      }))

    it('en la app web nunca se guarda el turno ni se usa la copia local', async () => {
      guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture())
      await prepararCopiaLocal()
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? sinRed() : undefined))

      renderPos()

      expect(await screen.findByText('No se pudo consultar el turno abierto de este punto de venta.')).toBeInTheDocument()
      expect(screen.queryByText('Caja abierta')).not.toBeInTheDocument()
    })

    it('con la red lenta usa los medios locales enseguida, el turno local recién al vencer el tope, y la respuesta del servidor los reemplaza', () =>
      comoPosDeEscritorio(async () => {
        guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture({ id: 900 }))
        await prepararCopiaLocal()
        let resolverMedios: (m: MedioPagoListado[]) => void = () => {}
        let resolverTurno: (t: TurnoResumen | null) => void = () => {}
        mockearApiGet((ruta) => {
          if (ruta === '/catalogos/medios-pago') return new Promise<MedioPagoListado[]>((r) => (resolverMedios = r))
          if (ruta.startsWith('/caja/turnos/abierto')) return new Promise<TurnoResumen | null>((r) => (resolverTurno = r))
          return undefined
        })

        renderPos()

        // Con red, el turno guardado no rige hasta que vence el tope de espera del servidor.
        expect(await screen.findByText('Consultando turno…')).toBeInTheDocument()
        expect(screen.queryByText('Caja abierta')).not.toBeInTheDocument()
        // Vencido el tope sin respuesta: turno local y medios de la instantánea (solo Efectivo).
        expect(await screen.findByText('Caja abierta')).toBeInTheDocument()
        expect(screen.queryByText('Consultando turno…')).not.toBeInTheDocument()
        await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
        await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
        await screen.findByText('Coca Cola 1L')
        expect(within(screen.getByLabelText('Medio de pago')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Elegir medio…', 'Efectivo'])

        await act(async () => {
          resolverMedios([medioEfectivo, medioTarjeta])
          resolverTurno(null)
        })

        await waitFor(() =>
          expect(within(screen.getByLabelText('Medio de pago')).getAllByRole('option').map((o) => o.textContent)).toEqual([
            'Elegir medio…',
            medioEfectivo.nombre,
            medioTarjeta.nombre,
          ]),
        )
        expect(await screen.findByText('Caja cerrada')).toBeInTheDocument()
        expect(localStorage.getItem(CLAVE_TURNO_LOCAL)).toBeNull()
      }))

    it('con el turno local vigente por una consulta lenta, el estado que ve el header coincide con el chip: se puede cerrar y retirar', () =>
      comoPosDeEscritorio(async () => {
        guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture({ id: 900 }))
        await prepararCopiaLocal()
        mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? new Promise<TurnoResumen | null>(() => {}) : undefined))
        function EstadoVisibleParaElHeader() {
          const { estado } = useAccionesDePos()
          return (
            <p data-testid="header">
              {String(estado?.listo)}|{String(estado?.turnoAbierto)}|{String(estado?.habilitadas.cerrarTurno)}|{String(estado?.habilitadas.retirar)}
            </p>
          )
        }

        render(
          <MemoryRouter initialEntries={['/pos']}>
            <ProveedorDeAccionesDePos>
              <EstadoVisibleParaElHeader />
              <Routes>
                <Route
                  path="/pos"
                  element={<Pos cajaDeEscritorio={{ contexto: { empresa: 'E', puntoVenta: 'PV 1', cajero: 'c' }, encolarImpresion: vi.fn() }} />}
                />
              </Routes>
            </ProveedorDeAccionesDePos>
          </MemoryRouter>,
        )

        expect(await screen.findByText('Caja abierta')).toBeInTheDocument()
        await waitFor(() => expect(screen.getByTestId('header')).toHaveTextContent('true|true|true|true'))
      }))

    it('la lista de clientes del servidor que llega tarde no pisa al cliente que el cajero eligió de la copia local', () =>
      comoPosDeEscritorio(async () => {
        await prepararAlmacenOffline({
          instantanea: instantaneaFixture({
            mediosDePago: [efectivoDeInstantanea],
            clientes: [
              clienteDeInstantaneaFixture(),
              clienteDeInstantaneaFixture({ idCliente: 30, numero: 30, nombre: 'José', apellido: 'Gómez', esConsumidorFinal: false }),
            ],
          }),
        })
        let resolverClientes: (p: PaginaDe<ClienteListado>) => void = () => {}
        mockearApiGet((ruta) => (ruta === '/clientes' ? new Promise<PaginaDe<ClienteListado>>((r) => (resolverClientes = r)) : undefined))

        renderPos()
        const selector = screen.getByLabelText('Cliente')
        await waitFor(() => expect(selector).toBeEnabled())
        await elegirCliente('#30 — José Gómez')
        expect(selector).toHaveValue('#30 — José Gómez')

        await act(async () => {
          resolverClientes({ items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 })
        })

        expect(selector).toHaveValue('#30 — José Gómez')
      }))

    it('la recarga de clientes al volver la red no traba una búsqueda en vuelo ni pisa su resultado', () =>
      comoPosDeEscritorio(async () => {
        await prepararCopiaLocal()
        let cargasDeClientes = 0
        let resolverBusqueda: (p: PaginaDe<ClienteListado>) => void = () => {}
        let resolverRecarga: (p: PaginaDe<ClienteListado>) => void = () => {}
        mockearApiGet((ruta) => {
          if (ruta === '/clientes') {
            cargasDeClientes += 1
            return cargasDeClientes < 3 ? sinRed() : new Promise<PaginaDe<ClienteListado>>((r) => (resolverRecarga = r))
          }
          if (ruta.startsWith('/clientes?busqueda=')) return new Promise<PaginaDe<ClienteListado>>((r) => (resolverBusqueda = r))
          if (ruta === '/pos/instantanea') return Promise.resolve(instantaneaFixture({ mediosDePago: [efectivoDeInstantanea] }))
          return undefined
        })

        renderPos()
        const sincronizar = await screen.findByRole('button', { name: 'Sincronizar ahora' })
        await waitFor(() => expect(cargasDeClientes).toBe(2))

        await userEvent.click(screen.getByLabelText('Cliente'))
        await userEvent.keyboard('perez')
        await screen.findByText('Buscando…')

        // Sin foco de por medio: el selector sigue abierto, como cuando la red vuelve sola.
        fireEvent.click(sincronizar)
        await waitFor(() => expect(cargasDeClientes).toBe(3))
        await waitFor(() => expect(llamadasGet('/clientes?busqueda=')).toHaveLength(1))

        await act(async () => {
          resolverBusqueda({ items: [otroCliente], total: 1, pagina: 1, tamanio: 25 })
        })
        expect(await screen.findByRole('option', { name: /Juan Pérez/ })).toBeInTheDocument()

        await act(async () => {
          resolverRecarga({ items: [consumidorFinal], total: 1, pagina: 1, tamanio: 25 })
        })
        expect(screen.getByRole('option', { name: /Juan Pérez/ })).toBeInTheDocument()
      }))

    it.each([
      ['los medios de pago', '/catalogos/medios-pago'],
      ['la tolerancia de pago', '/parametros/tolerancia_pago'],
      ['el turno abierto', '/caja/turnos/abierto'],
    ])('un rechazo real del servidor al pedir %s no queda tapado por la copia local', (_titulo, prefijo) =>
      comoPosDeEscritorio(async () => {
        guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture())
        await prepararCopiaLocal()
        mockearApiGet((ruta) => (ruta.startsWith(prefijo) ? Promise.reject(new ErrorApi(500, 'error', 'El servidor falló.')) : undefined))

        renderPos()

        expect(await screen.findByText('El servidor falló.')).toBeInTheDocument()
      }))

    it('cuando vuelve la red, vuelve a pedir lo que había quedado con la copia local', () =>
      comoPosDeEscritorio(async () => {
        guardarTurnoConfirmadoLocal(7, turnoAbiertoFixture())
        await prepararCopiaLocal()
        let conRed = false
        mockearApiGet((ruta) => {
          if (conRed) return ruta === '/pos/instantanea' ? Promise.resolve(instantaneaFixture({ momento: '2026-09-20T12:00:00.000Z' })) : undefined
          return ruta.startsWith('/pos/instantanea') || ruta.startsWith('/catalogos/medios-pago') || ruta === '/clientes' ||
            ruta.startsWith('/parametros/tolerancia_pago') || ruta.startsWith('/caja/turnos/abierto')
            ? sinRed()
            : undefined
        })
        const recargadas = ['/catalogos/medios-pago', '/clientes', '/parametros/tolerancia_pago', '/caja/turnos/abierto']

        renderPos()
        await screen.findByText(/Sin conexión — datos de hace/)
        // El ciclo de arranque tiene que haber terminado (sin red) antes de pedir otro.
        const sincronizar = await screen.findByRole('button', { name: 'Sincronizar ahora' })
        for (const ruta of recargadas) expect(llamadasGet(ruta).filter((c) => !(c[0] as string).startsWith('/clientes?'))).toHaveLength(1)

        conRed = true
        await userEvent.click(sincronizar)

        for (const ruta of recargadas) {
          await waitFor(() => expect(llamadasGet(ruta).filter((c) => !(c[0] as string).startsWith('/clientes?'))).toHaveLength(2))
        }
        await waitFor(() => expect(screen.queryByText(/Sin conexión — datos de hace/)).not.toBeInTheDocument())
      }))
  })
})

describe('Pos — cargar un combo (buscador, código C y selector de familias)', () => {
  const COCA = 1
  const PANCHO = 2
  const SPRITE = 3
  const PRECIOS: Record<number, number> = { [COCA]: 2500, [PANCHO]: 3000, [SPRITE]: 2500 }
  const NOMBRES: Record<number, string> = { [COCA]: 'Coca Cola 1L', [PANCHO]: 'Pancho', [SPRITE]: 'Sprite 1L' }

  function candidato(idArticulo: number): ArticuloEscaneado {
    return articuloEscaneadoFixture({
      idArticulo,
      codigoInterno: `A000${idArticulo}`,
      nombre: NOMBRES[idArticulo],
      codigoBarra: null,
      unidadVenta: 'Unidad',
    })
  }

  function listado(extra: Partial<ComboListado> = {}): ComboListado {
    return {
      id: 70,
      codigo: 7,
      nombre: 'Pancho + Coca',
      precio: 5000,
      idEmpresa: null,
      activo: true,
      disponibleOnline: true,
      componentes: [
        { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, disponible: true },
        { idArticulo: COCA, idFamilia: null, nombre: 'Coca Cola 1L', cantidad: 1, disponible: true },
      ],
      ...extra,
    }
  }

  function cargable(extra: Partial<ComboCargableDeApi> = {}): ComboCargableDeApi {
    return {
      id: 70,
      codigo: 7,
      nombre: 'Pancho + Coca',
      precio: 5000,
      componentes: [
        { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [candidato(PANCHO)] },
        { idArticulo: COCA, idFamilia: null, nombre: 'Coca Cola 1L', cantidad: 1, candidatos: [candidato(COCA)] },
      ],
      ...extra,
    }
  }

  /** Un pancho fijo y una gaseosa de 2 unidades a elegir entre los candidatos dados. */
  function cargableConFamilia(candidatosDeLaFamilia: ArticuloEscaneado[] = [candidato(COCA), candidato(SPRITE)]): ComboCargableDeApi {
    return cargable({
      componentes: [
        { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [candidato(PANCHO)] },
        { idArticulo: null, idFamilia: 9, nombre: 'Gaseosas', cantidad: 2, candidatos: candidatosDeLaFamilia },
      ],
    })
  }

  type OpcionesDeCombos = {
    lista?: ComboListado[]
    detalle?: ComboCargableDeApi | (() => Promise<ComboCargableDeApi>)
    escaneo?: (ruta: string) => Promise<unknown> | undefined
  }

  /** `/combos`, `/combos/70/cargable`, el escaneo y los precios del carrito (con el combo detectado cuando están el pancho y la coca). */
  function mockearCombos(opciones: OpcionesDeCombos = {}) {
    mockearApiGet((ruta) => {
      if (ruta === '/combos') return Promise.resolve(opciones.lista ?? [listado()])
      if (ruta.startsWith('/combos/') && ruta.includes('/cargable')) {
        const detalle = opciones.detalle ?? cargable()
        return typeof detalle === 'function' ? detalle() : Promise.resolve(detalle)
      }
      return opciones.escaneo?.(ruta)
    })
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta !== RUTA_RESOLVER_DEL_CARRITO) return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      const lineas = (cuerpo as { lineas: { idArticulo: number }[] }).lineas
      const ids = lineas.map((l) => l.idArticulo)
      const conCombo = ids.includes(PANCHO) && ids.includes(COCA)
      return Promise.resolve(
        resolucion(
          lineas.map((l) => ({
            idArticulo: l.idArticulo,
            idListaPrecio: 1,
            precioOriginal: PRECIOS[l.idArticulo] ?? 100,
            precioFinal: PRECIOS[l.idArticulo] ?? 100,
            descuentoUnitario: 0,
            aplicadas: [],
            ...(conCombo && (l.idArticulo === PANCHO || l.idArticulo === COCA)
              ? { combo: { unidadesConsumidas: 1, ahorro: l.idArticulo === PANCHO ? 273 : 227, idCombo: 70 } }
              : {}),
          })),
          conCombo ? [{ idCombo: 70, codigo: 7, nombre: 'Pancho + Coca', veces: 1, ahorro: 500 }] : [],
        ),
      )
    })
  }

  const llamadasGet = (prefijo: string) => apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith(prefijo))

  async function montar() {
    renderPos()
    await esperarAlConsumidorFinal()
    return screen.getByLabelText('Código escaneado') as HTMLInputElement
  }

  async function tipearYAgregar(codigo: string) {
    await userEvent.type(screen.getByLabelText('Código escaneado'), codigo)
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  }

  const filasDelCarrito = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)
  const articuloEnElCarrito = (nombre: string) => screen.findByText(nombre, { selector: 'td' })

  describe('botón "Buscar combo" y modal', () => {
    it('el botón abre el modal, se elige un combo y se agregan las líneas de sus artículos: el carrito detecta el combo', async () => {
      mockearCombos()
      const codigo = await montar()

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      const dialogo = await screen.findByRole('dialog', { name: 'Buscar combo' })
      const opcion = await within(dialogo).findByRole('option', { name: /C7/ })
      expect(opcion).toHaveTextContent('Pancho + Coca')
      expect(opcion).toHaveTextContent('Pancho × 1 + Coca Cola 1L × 1')
      await userEvent.click(opcion)

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Buscar combo' })).not.toBeInTheDocument())
      expect(await articuloEnElCarrito('Pancho')).toBeInTheDocument()
      expect(await articuloEnElCarrito('Coca Cola 1L')).toBeInTheDocument()
      await waitFor(() => expect(screen.getByText('$ 5.000,00', { selector: 'strong' })).toBeInTheDocument())
      expect(within(panelDatosDeLaVenta()).getByText('Combo Pancho + Coca')).toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(2)
      expect(codigo).toHaveFocus()
    })

    it('las líneas entran por el camino del escaneo: un artículo que acumula se suma a la línea que ya está', async () => {
      mockearCombos({
        escaneo: (ruta) => (ruta.startsWith('/articulos/escaneo?entrada=7790001234567') ? Promise.resolve(candidato(COCA)) : undefined),
      })
      await montar()
      await tipearYAgregar('7790001234567')
      await articuloEnElCarrito('Coca Cola 1L')

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.click(await screen.findByRole('option', { name: /C7/ }))

      await articuloEnElCarrito('Pancho')
      const filas = filasDelCarrito()
      expect(filas).toHaveLength(2)
      expect(within(filas[0]).getByText('Pancho')).toBeInTheDocument()
      expect(within(filas[1]).getByText('Coca Cola 1L')).toBeInTheDocument()
      expect(within(filas[1]).getByDisplayValue('2')).toBeInTheDocument()
    })

    it('F4 abre el modal; F2 no abre el de artículos encima, y Escape lo cierra devolviendo el foco al código', async () => {
      mockearCombos()
      const codigo = await montar()

      fireEvent.keyDown(document, { key: 'F4' })
      const dialogo = await screen.findByRole('dialog', { name: 'Buscar combo' })
      fireEvent.keyDown(document, { key: 'F2' })
      fireEvent.keyDown(document, { key: 'F4' })
      expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
      expect(screen.getAllByRole('dialog')).toHaveLength(1)

      await userEvent.keyboard('{Escape}')

      await waitFor(() => expect(dialogo).not.toBeInTheDocument())
      expect(codigo).toHaveFocus()
    })

    it('F4 no abre nada con el checkout en vuelo', async () => {
      mockearCombos()
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
          return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
        }
        if (ruta === '/ventas') return new Promise(() => {})
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      await armarVentaLista()
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrando/ })).toBeInTheDocument())

      fireEvent.keyDown(document, { key: 'F4' })

      expect(screen.queryByRole('dialog', { name: 'Buscar combo' })).not.toBeInTheDocument()
    })

    it('el botón anuncia F4 y el atajo evita el comportamiento del navegador; F3 (poner en espera) no abre el buscador de combos', async () => {
      mockearCombos()
      await montar()

      const boton = screen.getByRole('button', { name: 'Buscar combo' })
      expect(boton).toHaveAttribute('aria-keyshortcuts', 'F4')
      expect(boton).toHaveTextContent('Buscar combo (F4)')
      // `fireEvent` devuelve `false` cuando algún listener llamó a `preventDefault`.
      fireEvent.keyDown(document, { key: 'F3' })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(fireEvent.keyDown(document, { key: 'F4' })).toBe(false)
      expect(await screen.findByRole('dialog', { name: 'Buscar combo' })).toBeInTheDocument()
    })

    it.each(['altKey', 'ctrlKey', 'metaKey'])('F4 con %s apretada es del sistema: no se evita ni abre el buscador', async (modificador) => {
      mockearCombos()
      await montar()

      expect(fireEvent.keyDown(document, { key: 'F4', [modificador]: true })).toBe(true)

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(fireEvent.keyDown(document, { key: 'F4' })).toBe(false)
      expect(await screen.findByRole('dialog', { name: 'Buscar combo' })).toBeInTheDocument()
    })

    it('F4 no abre el buscador mientras una lectura por código sigue en vuelo', async () => {
      let resolverDetalle: (c: ComboCargableDeApi) => void = () => {}
      mockearCombos({ detalle: () => new Promise<ComboCargableDeApi>((r) => (resolverDetalle = r)) })
      await montar()
      await tipearYAgregar('C7')
      await waitFor(() => expect(llamadasGet('/combos/70/cargable')).toHaveLength(1))

      fireEvent.keyDown(document, { key: 'F4' })
      expect(screen.queryByRole('dialog', { name: 'Buscar combo' })).not.toBeInTheDocument()

      await act(async () => resolverDetalle(cargable()))
      await articuloEnElCarrito('Pancho')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('un combo con un componente dado de baja se muestra deshabilitado con el motivo y no agrega nada', async () => {
      mockearCombos({
        lista: [
          listado({
            componentes: [
              { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, disponible: true },
              { idArticulo: null, idFamilia: 9, nombre: null, cantidad: 1, disponible: false },
            ],
          }),
        ],
      })
      await montar()

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      const opcion = await screen.findByRole('option', { name: /C7/ })
      await userEvent.click(opcion)

      expect(opcion).toHaveAttribute('aria-disabled', 'true')
      expect(opcion).toHaveTextContent('No se puede cargar: Un componente del combo ya no está disponible.')
      expect(llamadasGet('/combos/')).toHaveLength(0)
      expect(filasDelCarrito()).toHaveLength(1)
    })

    it('si el detalle trae un componente sin artículos vendibles lo avisa en el modal y no agrega ni una línea', async () => {
      mockearCombos({
        detalle: cargable({
          componentes: [
            { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [candidato(PANCHO)] },
            { idArticulo: null, idFamilia: 9, nombre: 'Gaseosas', cantidad: 1, candidatos: [] },
          ],
        }),
      })
      await montar()

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.click(await screen.findByRole('option', { name: /C7/ }))

      expect(await screen.findByText(/No se puede cargar: No hay artículos disponibles para «Gaseosas»/)).toBeInTheDocument()
      expect(screen.getByRole('dialog', { name: 'Buscar combo' })).toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
    })

    it('cerrar el modal mientras se lee el detalle: la respuesta tardía no agrega nada', async () => {
      let resolver: (c: ComboCargableDeApi) => void = () => {}
      mockearCombos({ detalle: () => new Promise<ComboCargableDeApi>((r) => (resolver = r)) })
      await montar()
      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.click(await screen.findByRole('option', { name: /C7/ }))
      await waitFor(() => expect(llamadasGet('/combos/')).toHaveLength(1))

      await userEvent.keyboard('{Escape}')
      await act(async () => resolver(cargable()))

      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
    })

    it('un combo de otra empresa no se ofrece', async () => {
      mockearCombos({ lista: [listado({ idEmpresa: 99 }), listado({ id: 71, codigo: 8, nombre: 'Del local', idEmpresa: 1 })] })
      await montar()

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))

      expect(await screen.findByRole('option', { name: /C8/ })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: /C7/ })).not.toBeInTheDocument()
    })
  })

  describe('código C + dígitos en el input', () => {
    it.each(['C7', 'c7'])('%s carga el combo con ese número y vacía el input', async (tipeado) => {
      mockearCombos()
      const codigo = await montar()

      await tipearYAgregar(tipeado)

      expect(await articuloEnElCarrito('Pancho')).toBeInTheDocument()
      expect(await articuloEnElCarrito('Coca Cola 1L')).toBeInTheDocument()
      expect(codigo).toHaveValue('')
      await waitFor(() => expect(codigo).toHaveFocus())
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(llamadasGet('/combos/70/cargable')).toHaveLength(1)
    })

    it('si no hay un combo con ese número sigue la búsqueda de artículos con el texto ORIGINAL (un artículo puede llamarse C12)', async () => {
      mockearCombos({
        lista: [listado()],
        escaneo: (ruta) =>
          ruta === '/articulos/escaneo?entrada=C12'
            ? Promise.resolve(articuloEscaneadoFixture({ idArticulo: 5, codigoInterno: 'C12', nombre: 'Cable C12', codigoBarra: null }))
            : undefined,
      })
      const codigo = await montar()

      await tipearYAgregar('C12')

      expect(await screen.findByText('Cable C12')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo').map((c) => c[0])).toEqual(['/articulos/escaneo?entrada=C12'])
      expect(llamadasGet('/combos/')).toHaveLength(0)
      expect(codigo).toHaveValue('')
    })

    it('el texto original se conserva tal cual: c12 en minúscula llega así al escaneo', async () => {
      mockearCombos({
        escaneo: (ruta) =>
          ruta === '/articulos/escaneo?entrada=c12' ? Promise.resolve(articuloEscaneadoFixture({ idArticulo: 5, nombre: 'Cable c12' })) : undefined,
      })
      await montar()

      await tipearYAgregar('c12')

      expect(await screen.findByText('Cable c12')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo').map((c) => c[0])).toEqual(['/articulos/escaneo?entrada=c12'])
    })

    it('si la búsqueda del combo por código falla igual sigue la búsqueda de artículos, sin avisar nada si lo encuentra', async () => {
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return Promise.reject(new ErrorApi(500, 'error', 'Falló.'))
        if (ruta === '/articulos/escaneo?entrada=C7') return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 5, nombre: 'Cable C7' }))
        return undefined
      })
      await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('Cable C7')).toBeInTheDocument()
      expect(screen.queryByText(/No se pudieron leer los combos/)).not.toBeInTheDocument()
    })

    it('si la búsqueda del combo falla y el artículo tampoco existe, el aviso dice también que no se pudieron leer los combos', async () => {
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return Promise.reject(new ErrorApi(500, 'error', 'Falló.'))
        if (ruta === '/articulos/escaneo?entrada=C7') return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No existe un artículo con ese código.'))
        return undefined
      })
      const codigo = await montar()

      await tipearYAgregar('C7')

      const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
      expect(within(aviso).getByText('El código C7 no existe. No se pudieron leer los combos.')).toBeInTheDocument()
      expect(codigo).toHaveValue('')
    })

    it('un artículo que no existe, con los combos bien leídos, NO dice que no se pudieron leer', async () => {
      mockearCombos({
        escaneo: (ruta) =>
          ruta === '/articulos/escaneo?entrada=C12' ? Promise.reject(new ErrorApi(404, 'no_encontrado', 'No existe un artículo con ese código.')) : undefined,
      })
      await montar()

      await tipearYAgregar('C12')

      const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
      expect(within(aviso).getByText('El código C12 no existe.')).toBeInTheDocument()
      expect(within(aviso).queryByText(/No se pudieron leer los combos/)).not.toBeInTheDocument()
    })

    it.each(['C012', 'C001', 'c0'])('%s no es un código de combo: va directo al artículo (puede estar codificado con ceros) y no lee combos', async (tipeado) => {
      mockearCombos({
        escaneo: (ruta) =>
          ruta === `/articulos/escaneo?entrada=${tipeado}` ? Promise.resolve(articuloEscaneadoFixture({ idArticulo: 5, nombre: `Cable ${tipeado}` })) : undefined,
      })
      await montar()

      await tipearYAgregar(tipeado)

      expect(await screen.findByText(`Cable ${tipeado}`)).toBeInTheDocument()
      expect(llamadasGet('/combos')).toEqual([])
    })

    it('un combo encontrado cuyo detalle falla avisa el error del combo y NO cae a la búsqueda de artículos', async () => {
      mockearCombos({
        detalle: () => Promise.reject(new ErrorApi(500, 'error', 'No se pudo leer el detalle del combo.')),
        escaneo: (ruta) => (ruta === '/articulos/escaneo?entrada=C7' ? Promise.resolve(articuloEscaneadoFixture({ nombre: 'Cable C7' })) : undefined),
      })
      const codigo = await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('No se pudo leer el detalle del combo.')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(screen.queryByText('Cable C7')).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
      expect(codigo).toHaveValue('C7')
    })

    it('un error que no es de la API al leer el detalle también avisa «No se pudo leer el combo C7.» y no escanea artículos', async () => {
      mockearCombos({
        detalle: () => Promise.reject(new TypeError('boom')),
        escaneo: (ruta) => (ruta === '/articulos/escaneo?entrada=C7' ? Promise.resolve(articuloEscaneadoFixture({ nombre: 'Cable C7' })) : undefined),
      })
      await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('No se pudo leer el combo C7.')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
    })

    it.each(['C0', 'C1000000', 'C12X', '3*C7', 'C'])('%s no es un código de combo: no lee combos y va directo a artículos', async (tipeado) => {
      mockearCombos({
        escaneo: (ruta) =>
          ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.resolve(articuloEscaneadoFixture({ nombre: `Artículo ${tipeado}` })) : undefined,
      })
      await montar()

      await tipearYAgregar(tipeado)

      expect(await screen.findByText(`Artículo ${tipeado}`)).toBeInTheDocument()
      expect(llamadasGet('/combos')).toEqual([])
    })

    it('un escaneo común no hace ninguna lectura de combos', async () => {
      mockearCombos({
        escaneo: (ruta) => (ruta.startsWith('/articulos/escaneo?entrada=7790001234567') ? Promise.resolve(articuloEscaneadoFixture()) : undefined),
      })
      await montar()

      await tipearYAgregar('7790001234567')

      expect(await screen.findByText('Coca Cola 1L')).toBeInTheDocument()
      expect(llamadasGet('/combos')).toEqual([])
    })

    it('un combo que existe pero no se puede cargar avisa el motivo y NO cae a la búsqueda de artículos', async () => {
      mockearCombos({
        lista: [
          listado({
            componentes: [
              { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, disponible: true },
              { idArticulo: null, idFamilia: 9, nombre: null, cantidad: 1, disponible: false },
            ],
          }),
        ],
        escaneo: (ruta) => (ruta === '/articulos/escaneo?entrada=C7' ? Promise.resolve(articuloEscaneadoFixture({ nombre: 'Cable C7' })) : undefined),
      })
      const codigo = await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('Un componente del combo ya no está disponible.')).toBeInTheDocument()
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(screen.queryByText('Cable C7')).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
      expect(codigo).toHaveValue('C7')
    })

    it('un combo cuyo detalle trae un componente sin candidatos avisa el motivo y no agrega ninguna línea', async () => {
      mockearCombos({ detalle: cargableConFamilia([]) })
      await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('No hay artículos disponibles para «Gaseosas».')).toBeInTheDocument()
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
    })

    it('dos Enter en el mismo tick (antes de que el re-render deshabilite el input) cargan el combo una sola vez', async () => {
      let resolverLista: (l: ComboListado[]) => void = () => {}
      mockearCombos()
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return new Promise<ComboListado[]>((r) => (resolverLista = r))
        if (ruta.startsWith('/combos/70/cargable')) return Promise.resolve(cargable())
        return undefined
      })
      const codigo = await montar()
      await userEvent.type(codigo, 'C7')

      // Dentro de un solo `act` React no re-renderiza entre los dos eventos: la segunda llamada ve el `escaneando` viejo.
      act(() => {
        fireEvent.keyDown(codigo, { key: 'Enter' })
        fireEvent.keyDown(codigo, { key: 'Enter' })
      })
      await waitFor(() => expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(1))
      await act(async () => resolverLista([listado()]))

      await articuloEnElCarrito('Pancho')
      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(1)
      expect(llamadasGet('/combos/70/cargable')).toHaveLength(1)
      expect(filasDelCarrito()).toHaveLength(2)
    })

    it('si agregar las líneas del combo lanza una excepción, el escaneo termina limpio: aviso, input usable y sin buscar artículos', async () => {
      const roto = candidato(PANCHO)
      Object.defineProperty(roto, 'nombre', {
        enumerable: true,
        get() {
          throw new Error('boom')
        },
      })
      mockearCombos({
        detalle: cargable({ componentes: [{ idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [roto] }] }),
        escaneo: (ruta) => (ruta === '/articulos/escaneo?entrada=C7' ? Promise.resolve(articuloEscaneadoFixture({ nombre: 'Cable C7' })) : undefined),
      })
      const codigo = await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('No se pudo cargar el combo C7.')).toBeInTheDocument()
      expect(codigo).toBeEnabled()
      expect(codigo).toHaveValue('C7')
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(filasDelCarrito()).toHaveLength(1)
    })

    it('un combo guardado como no cargable que ya se reparó se vuelve a leer antes de rechazarlo', async () => {
      let lista = [
        listado({
          componentes: [
            { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, disponible: true },
            { idArticulo: null, idFamilia: 9, nombre: null, cantidad: 1, disponible: false },
          ],
        }),
      ]
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return Promise.resolve(lista)
        if (ruta.startsWith('/combos/70/cargable')) return Promise.resolve(cargable())
        return undefined
      })
      const codigo = await montar()
      await tipearYAgregar('C7')
      expect(await screen.findByText('Un componente del combo ya no está disponible.')).toBeInTheDocument()

      lista = [listado()]
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await articuloEnElCarrito('Pancho')).toBeInTheDocument()
      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(2)
      await waitFor(() => expect(codigo).toHaveValue(''))
    })

    it('un 404 al leer el detalle de un combo guardado lo olvida y sigue como «no hay combo»: el artículo con el texto original', async () => {
      let lecturas = 0
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return Promise.resolve(lecturas++ === 0 ? [listado()] : [])
        if (ruta.startsWith('/combos/70/cargable')) return Promise.reject(new ErrorApi(404, 'no_encontrado', 'No existe el combo 70.'))
        if (ruta === '/articulos/escaneo?entrada=C7') return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 5, nombre: 'Cable C7' }))
        return undefined
      })
      await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('Cable C7')).toBeInTheDocument()
      expect(screen.queryByText('No existe el combo 70.')).not.toBeInTheDocument()
      expect(llamadasGet('/combos/70/cargable')).toHaveLength(1)

      await userEvent.type(screen.getByLabelText('Código escaneado'), 'C7')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(llamadasGet('/articulos/escaneo')).toHaveLength(2))
      expect(llamadasGet('/combos/70/cargable')).toHaveLength(1)
      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(2)
    })

    it('si el cobro empieza mientras se lee el combo, el combo no se agrega y se avisa', async () => {
      let resolverDetalle: (c: ComboCargableDeApi) => void = () => {}
      mockearCombos({ detalle: () => new Promise<ComboCargableDeApi>((r) => (resolverDetalle = r)) })
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
          return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
        }
        if (ruta === '/ventas') return new Promise(() => {})
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      await armarVentaLista()
      await userEvent.type(screen.getByLabelText('Código escaneado'), 'C7')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(llamadasGet('/combos/70/cargable')).toHaveLength(1))

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrando/ })).toBeInTheDocument())
      await act(async () => resolverDetalle(cargable()))

      expect(await screen.findByText('No se agregó el combo: hay un cobro en curso.')).toBeInTheDocument()
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
    })

    it('un componente con cantidad inválida deja el carrito intacto, aunque el primero sí se podía cargar', async () => {
      mockearCombos({
        detalle: cargable({
          componentes: [
            { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [candidato(PANCHO)] },
            { idArticulo: COCA, idFamilia: null, nombre: 'Coca Cola 1L', cantidad: 1.5, candidatos: [candidato(COCA)] },
          ],
        }),
      })
      await montar()

      await tipearYAgregar('C7')

      expect(await screen.findByText('La cantidad de «Coca Cola 1L» no es válida.')).toBeInTheDocument()
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
      expect(apiPostMock).not.toHaveBeenCalled()
    })
  })

  describe('lista de combos de la API en memoria', () => {
    it('dos escaneos del mismo código leen la lista una sola vez; un código que no está la refresca una vez; un escaneo común no la pide', async () => {
      mockearCombos({
        lista: [listado(), listado({ id: 71, codigo: 8, nombre: 'Otro' })],
        escaneo: (ruta) => (ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.reject(new ErrorApi(404, 'no_encontrado', 'No existe.')) : undefined),
      })
      const codigo = await montar()
      const listas = () => llamadasGet('/combos').filter((c) => c[0] === '/combos')

      await tipearYAgregar('C7')
      await waitFor(() => expect(codigo).toHaveValue(''))
      await tipearYAgregar('C7')
      const filaPancho = (await articuloEnElCarrito('Pancho')).closest('tr') as HTMLElement
      await waitFor(() => expect(within(filaPancho).getByDisplayValue('2')).toBeInTheDocument())
      expect(listas()).toHaveLength(1)

      await tipearYAgregar('C99')
      await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Código inexistente' })).getByRole('button', { name: 'Aceptar' }))
      expect(listas()).toHaveLength(2)

      await userEvent.clear(codigo)
      await tipearYAgregar('7790001234567')
      await waitFor(() => expect(llamadasGet('/articulos/escaneo')).toHaveLength(2))
      expect(listas()).toHaveLength(2)
    })

    it('abrir el buscador de combos refresca la lista guardada', async () => {
      mockearCombos()
      await montar()
      await tipearYAgregar('C7')
      await articuloEnElCarrito('Pancho')
      const listas = () => llamadasGet('/combos').filter((c) => c[0] === '/combos')
      expect(listas()).toHaveLength(1)

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await screen.findByRole('option', { name: /C7/ })

      expect(listas()).toHaveLength(2)
    })

    it('un combo creado después de abrir la pantalla se encuentra: el código que no estaba en lo guardado refresca y lo halla', async () => {
      let combos = [listado()]
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return Promise.resolve(combos)
        if (ruta.startsWith('/combos/') && ruta.includes('/cargable')) return Promise.resolve(cargable())
        return undefined
      })
      await montar()
      await tipearYAgregar('C7')
      await articuloEnElCarrito('Pancho')

      combos = [listado(), listado({ id: 72, codigo: 9, nombre: 'Nuevo' })]
      apiGetMock.mockClear()
      mockearApiGet((ruta) => {
        if (ruta === '/combos') return Promise.resolve(combos)
        if (ruta === '/combos/72/cargable') return Promise.resolve(cargable({ id: 72, codigo: 9, nombre: 'Nuevo' }))
        return undefined
      })
      await tipearYAgregar('C9')

      await waitFor(() => expect(llamadasGet('/combos/72/cargable')).toHaveLength(1))
    })
  })

  describe('el mismo artículo y la cantidad al cargar', () => {
    it('un componente con cantidad 2 de un artículo que no acumula entra como UNA línea de 2 y el combo se detecta igual', async () => {
      mockearCombos({
        detalle: cargable({
          componentes: [
            { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [candidato(PANCHO)] },
            { idArticulo: COCA, idFamilia: null, nombre: 'Coca Cola 1L', cantidad: 2, candidatos: [{ ...candidato(COCA), acumulaEnVenta: false }] },
          ],
        }),
      })
      await montar()

      await tipearYAgregar('C7')

      const filaCoca = (await articuloEnElCarrito('Coca Cola 1L')).closest('tr') as HTMLElement
      expect(within(filaCoca).getByDisplayValue('2')).toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(2)
      await waitFor(() => expect(within(panelDatosDeLaVenta()).getByText('Combo Pancho + Coca')).toBeInTheDocument())
      const ultimaResolucion = apiPostMock.mock.calls.filter((c) => c[0] === RUTA_RESOLVER_DEL_CARRITO).at(-1)?.[1] as {
        lineas: { idArticulo: number; cantidad: number }[]
      }
      expect(ultimaResolucion.lineas.map((l) => [l.idArticulo, l.cantidad])).toEqual([
        [PANCHO, 1],
        [COCA, 2],
      ])
    })

    it('el mismo artículo como componente y como miembro de una familia: el carrito acumula las dos unidades y detecta el combo', async () => {
      mockearCombos({
        detalle: cargable({
          componentes: [
            { idArticulo: PANCHO, idFamilia: null, nombre: 'Pancho', cantidad: 1, candidatos: [candidato(PANCHO)] },
            { idArticulo: null, idFamilia: 9, nombre: 'Panchos y gaseosas', cantidad: 2, candidatos: [candidato(PANCHO), candidato(COCA)] },
          ],
        }),
      })
      await montar()

      await tipearYAgregar('C7')
      const dialogo = await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })
      await userEvent.clear(within(dialogo).getByLabelText('Pancho'))
      await userEvent.type(within(dialogo).getByLabelText('Pancho'), '1')
      await userEvent.clear(within(dialogo).getByLabelText('Coca Cola 1L'))
      await userEvent.type(within(dialogo).getByLabelText('Coca Cola 1L'), '1')
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Agregar combo' }))

      await waitFor(() => expect(filasDelCarrito()).toHaveLength(2))
      const filaPancho = (await articuloEnElCarrito('Pancho')).closest('tr') as HTMLElement
      expect(within(filaPancho).getByDisplayValue('2')).toBeInTheDocument()
      await waitFor(() => expect(within(panelDatosDeLaVenta()).getByText('Combo Pancho + Coca')).toBeInTheDocument())
    })
  })

  describe('selector de familias', () => {
    it('una familia con un solo candidato se agrega directo con toda su cantidad, sin selector', async () => {
      mockearCombos({ detalle: cargableConFamilia([candidato(COCA)]) })
      await montar()

      await tipearYAgregar('C7')

      await articuloEnElCarrito('Pancho')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      const filaCoca = (await articuloEnElCarrito('Coca Cola 1L')).closest('tr') as HTMLElement
      expect(within(filaCoca).getByDisplayValue('2')).toBeInTheDocument()
    })

    it('con varios candidatos abre el selector: repartir 1 + 1, confirmar y se agrega todo el combo', async () => {
      mockearCombos({ detalle: cargableConFamilia() })
      const codigo = await montar()

      await tipearYAgregar('C7')
      const dialogo = await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      const confirmar = within(dialogo).getByRole('button', { name: 'Agregar combo' })
      expect(confirmar).toBeDisabled()

      await userEvent.clear(within(dialogo).getByLabelText('Coca Cola 1L'))
      await userEvent.type(within(dialogo).getByLabelText('Coca Cola 1L'), '1')
      await userEvent.clear(within(dialogo).getByLabelText('Sprite 1L'))
      await userEvent.type(within(dialogo).getByLabelText('Sprite 1L'), '1')
      await userEvent.click(confirmar)

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      const filas = filasDelCarrito()
      expect(filas).toHaveLength(3)
      expect(within(filas[0]).getByText('Sprite 1L')).toBeInTheDocument()
      expect(within(filas[1]).getByText('Coca Cola 1L')).toBeInTheDocument()
      expect(within(filas[2]).getByText('Pancho')).toBeInTheDocument()
      expect(codigo).toHaveValue('')
      await waitFor(() => expect(codigo).toHaveFocus())
    })

    it('el selector también sale del buscador, y confirmar agrega las líneas', async () => {
      mockearCombos({ detalle: cargableConFamilia() })
      await montar()

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.click(await screen.findByRole('option', { name: /C7/ }))
      const dialogo = await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })
      expect(screen.queryByRole('dialog', { name: 'Buscar combo' })).not.toBeInTheDocument()
      await userEvent.clear(within(dialogo).getByLabelText('Coca Cola 1L'))
      await userEvent.type(within(dialogo).getByLabelText('Coca Cola 1L'), '2{Enter}')

      await waitFor(() => expect(filasDelCarrito()).toHaveLength(2))
      const filaCoca = (await articuloEnElCarrito('Coca Cola 1L')).closest('tr') as HTMLElement
      expect(within(filaCoca).getByDisplayValue('2')).toBeInTheDocument()
    })

    it('cancelar no agrega NADA (ni el pancho que no necesitaba elegir), deja el texto tipeado y devuelve el foco al código', async () => {
      mockearCombos({ detalle: cargableConFamilia() })
      const codigo = await montar()
      await tipearYAgregar('C7')
      const dialogo = await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })
      await userEvent.clear(within(dialogo).getByLabelText('Coca Cola 1L'))
      await userEvent.type(within(dialogo).getByLabelText('Coca Cola 1L'), '2')

      await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(filasDelCarrito()).toHaveLength(1)
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      expect(codigo).toHaveValue('C7')
      await waitFor(() => expect(codigo).toHaveFocus())
      expect(apiPostMock).not.toHaveBeenCalled()
    })

    function mockearVentaColgada() {
      apiPostMock.mockImplementation((ruta: string) => {
        if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
          return Promise.resolve(resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]))
        }
        if (ruta === '/ventas') return new Promise(() => {})
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
    }

    it('si el cobro empieza mientras se lee un combo con familias, el selector no se abre y se avisa', async () => {
      let resolverDetalle: (c: ComboCargableDeApi) => void = () => {}
      mockearCombos({ detalle: () => new Promise<ComboCargableDeApi>((r) => (resolverDetalle = r)) })
      mockearVentaColgada()
      await armarVentaLista()
      await userEvent.type(screen.getByLabelText('Código escaneado'), 'C7')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(llamadasGet('/combos/70/cargable')).toHaveLength(1))
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrando/ })).toBeInTheDocument())

      await act(async () => resolverDetalle(cargableConFamilia()))

      expect(await screen.findByText('No se agregó el combo: hay un cobro en curso.')).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
    })

    it('si el cobro empieza con el selector abierto, confirmar no agrega nada y se avisa', async () => {
      mockearCombos({ detalle: cargableConFamilia() })
      mockearVentaColgada()
      await armarVentaLista()
      await userEvent.type(screen.getByLabelText('Código escaneado'), 'C7')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      const dialogo = await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })
      fireEvent.click(screen.getByRole('button', { name: /Cobrar/, hidden: true }))
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrando/, hidden: true })).toBeInTheDocument())

      await userEvent.clear(within(dialogo).getByLabelText('Coca Cola 1L'))
      await userEvent.type(within(dialogo).getByLabelText('Coca Cola 1L'), '2')
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Agregar combo' }))

      expect(await screen.findByText('No se agregó el combo: hay un cobro en curso.')).toBeInTheDocument()
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      expect(filasDelCarrito()).toHaveLength(1)
    })

    it('Escape en el selector también descarta el combo entero', async () => {
      mockearCombos({ detalle: cargableConFamilia() })
      await montar()
      await tipearYAgregar('C7')
      await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })

      await userEvent.keyboard('{Escape}')

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(filasDelCarrito()).toHaveLength(1)
    })
  })

  describe('desde la instantánea local', () => {
    const articulosDeInstantanea = () => [
      articuloDeInstantaneaFixture({ idArticulo: COCA, codigoInterno: 'A0001', nombre: 'Coca Cola 1L', unidadVenta: 'Unidad', precioOriginal: 2500, precioFinal: 2500 }),
      articuloDeInstantaneaFixture({ idArticulo: PANCHO, codigoInterno: 'A0002', nombre: 'Pancho', codigosBarra: [], unidadVenta: 'Unidad', precioOriginal: 3000, precioFinal: 3000 }),
      articuloDeInstantaneaFixture({ idArticulo: SPRITE, codigoInterno: 'A0003', nombre: 'Sprite 1L', codigosBarra: [], unidadVenta: 'Unidad', idFamilia: 9, precioOriginal: 2500, precioFinal: 2500 }),
      articuloDeInstantaneaFixture({ idArticulo: 4, codigoInterno: 'A0004', nombre: 'Pesable', codigosBarra: [], unidadVenta: 'Peso', idFamilia: 9, precioOriginal: 900, precioFinal: 900 }),
      articuloDeInstantaneaFixture({ idArticulo: 6, codigoInterno: 'C12', nombre: 'Cable C12', codigosBarra: [], unidadVenta: 'Unidad', precioOriginal: 100, precioFinal: 100 }),
    ]

    async function montarConInstantanea(combos: InstantaneaDePos['combos'], articulos = articulosDeInstantanea()) {
      await prepararAlmacenOffline({ instantanea: instantaneaFixture({ articulos, combos }) })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
      return screen.getByLabelText('Código escaneado') as HTMLInputElement
    }

    const comboLocal = (extra: Partial<NonNullable<InstantaneaDePos['combos']>[number]> = {}) => ({
      idCombo: 70,
      codigo: 7,
      nombre: 'Pancho + Coca',
      precio: 5000,
      componentes: [{ idArticulo: PANCHO, cantidad: 1 }, { idArticulo: COCA, cantidad: 1 }],
      ...extra,
    })

    it('el buscador lista y carga el combo sin ninguna llamada a la API de combos, y el carrito lo aplica con los datos locales', async () => {
      mockearCombos()
      await montarConInstantanea([comboLocal()])

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.click(await screen.findByRole('option', { name: /C7/ }))

      await articuloEnElCarrito('Pancho')
      expect(await articuloEnElCarrito('Coca Cola 1L')).toBeInTheDocument()
      expect(llamadasGet('/combos')).toEqual([])
      await waitFor(() => expect(within(panelDatosDeLaVenta()).getByText('Combo Pancho + Coca')).toBeInTheDocument())
      expect(apiPostMock).not.toHaveBeenCalled()
    })

    it('C7 se resuelve contra la instantánea: ni /combos ni /articulos/escaneo', async () => {
      mockearCombos()
      const codigo = await montarConInstantanea([comboLocal()])

      await tipearYAgregar('C7')

      await articuloEnElCarrito('Pancho')
      expect(llamadasGet('/combos')).toEqual([])
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(codigo).toHaveValue('')
    })

    const NO_EXISTE_EL_ARTICULO = 'No existe un artículo con ese código.'
    const sinArticuloC13 = (ruta: string) =>
      ruta === '/articulos/escaneo?entrada=C13' ? Promise.reject(new ErrorApi(404, 'no_encontrado', NO_EXISTE_EL_ARTICULO)) : undefined

    it('con conexión, C12 que es un artículo de la instantánea (y no un combo) se agrega sin pedir combos ni artículos a la red', async () => {
      mockearCombos()
      const codigo = await montarConInstantanea([comboLocal()])

      await tipearYAgregar('C12')

      expect(await screen.findByText('Cable C12')).toBeInTheDocument()
      expect(llamadasGet('/combos')).toEqual([])
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(codigo).toHaveValue('')
    })

    it('con conexión, un código que la instantánea no conoce prueba la API una vez y un segundo escaneo dentro de los 60 s no la vuelve a probar', async () => {
      mockearCombos({ escaneo: sinArticuloC13 })
      await montarConInstantanea([comboLocal()])

      await tipearYAgregar('C13')
      const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
      expect(within(aviso).getByText('El código C13 no existe.')).toBeInTheDocument()
      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(1)
      expect(llamadasGet('/articulos/escaneo')).toHaveLength(1)
      await userEvent.click(within(aviso).getByRole('button', { name: 'Aceptar' }))
      await userEvent.type(screen.getByLabelText('Código escaneado'), 'C13')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(llamadasGet('/articulos/escaneo')).toHaveLength(2))

      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(1)
    })

    it('abrir el buscador de combos olvida los códigos ausentes: el siguiente escaneo vuelve a probar la API', async () => {
      mockearCombos({ escaneo: sinArticuloC13 })
      await montarConInstantanea([comboLocal()])
      await tipearYAgregar('C13')
      const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
      expect(llamadasGet('/articulos/escaneo')).toHaveLength(1)
      await userEvent.click(within(aviso).getByRole('button', { name: 'Aceptar' }))

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      await tipearYAgregar('C13')

      await waitFor(() => expect(llamadasGet('/articulos/escaneo')).toHaveLength(2))
      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(2)
    })

    describe('si el sondeo de la API no responde', () => {
      /** El tope de espera es un `setTimeout` real: se simula solo después de tipear, para no frenar a `userEvent`. */
      async function agregarYVencerElTope() {
        await userEvent.type(screen.getByLabelText('Código escaneado'), 'C13')
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          fireEvent.click(screen.getByRole('button', { name: 'Agregar' }))
          await act(async () => {
            await vi.advanceTimersByTimeAsync(TIEMPO_LIMITE_DE_RED_MS)
          })
        } finally {
          vi.useRealTimers()
        }
      }

      it('vence el tope, el artículo se busca igual y, si aparece, no se avisa nada de los combos', async () => {
        mockearApiGet((ruta) => {
          if (ruta === '/combos') return new Promise(() => {})
          if (ruta === '/articulos/escaneo?entrada=C13') return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 5, nombre: 'Cable C13' }))
          return undefined
        })
        await montarConInstantanea([comboLocal()])

        await agregarYVencerElTope()

        expect(await screen.findByText('Cable C13')).toBeInTheDocument()
        expect(screen.queryByText(/No se pudieron leer los combos/)).not.toBeInTheDocument()
      })

      it('vence el tope y el artículo tampoco aparece: el aviso dice también que no se pudieron leer los combos', async () => {
        mockearApiGet((ruta) => {
          if (ruta === '/combos') return new Promise(() => {})
          return sinArticuloC13(ruta)
        })
        await montarConInstantanea([comboLocal()])

        await agregarYVencerElTope()

        const aviso = await screen.findByRole('alertdialog', { name: 'Código inexistente' })
        expect(within(aviso).getByText('El código C13 no existe. No se pudieron leer los combos.')).toBeInTheDocument()
      })
    })

    it('con conexión, un combo creado después de la última sincronización (la instantánea no lo tiene) se carga desde la API', async () => {
      mockearCombos({ lista: [listado({ id: 90, codigo: 9, nombre: 'Nuevo' })], detalle: cargable({ id: 90, codigo: 9, nombre: 'Nuevo' }) })
      const codigo = await montarConInstantanea([comboLocal()])

      await tipearYAgregar('C9')

      await articuloEnElCarrito('Pancho')
      expect(await articuloEnElCarrito('Coca Cola 1L')).toBeInTheDocument()
      expect(llamadasGet('/combos/90/cargable')).toHaveLength(1)
      expect(llamadasGet('/articulos/escaneo')).toEqual([])
      expect(codigo).toHaveValue('')
    })

    it('con conexión y una instantánea sin combos, el buscador lista los de la API', async () => {
      mockearCombos()
      await montarConInstantanea(undefined)

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))

      expect(await screen.findByRole('option', { name: /C7/ })).toBeInTheDocument()
      expect(llamadasGet('/combos').filter((c) => c[0] === '/combos')).toHaveLength(1)
    })

    it('con conexión y una instantánea CON combos, el buscador lista los de la instantánea y no pide los de la API', async () => {
      mockearCombos()
      await montarConInstantanea([comboLocal({ idCombo: 80, codigo: 8, nombre: 'Solo local' })])

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))

      expect(await screen.findByRole('option', { name: /C8/ })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: /C7/ })).not.toBeInTheDocument()
      expect(llamadasGet('/combos')).toEqual([])
    })

    describe('sin conexión', () => {
      async function montarSinConexion(combos: InstantaneaDePos['combos']) {
        await prepararAlmacenOffline({ instantanea: instantaneaFixture({ articulos: articulosDeInstantanea(), combos }) })
        mockearApiGet((ruta) =>
          ruta === '/pos/instantanea' || ruta.startsWith('/combos') || ruta.startsWith('/articulos/escaneo')
            ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
            : undefined,
        )
        renderPos()
        await esperarAlConsumidorFinal()
        await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')
        return screen.getByLabelText('Código escaneado') as HTMLInputElement
      }

      it('un código que la instantánea no tiene NO prueba la API: cero pedidos de combos', async () => {
        await montarSinConexion([comboLocal()])

        await tipearYAgregar('C9')

        const aviso = await screen.findByRole('alertdialog', { name: 'Código no encontrado' })
        expect(within(aviso).getByText('Sin conexión: no se encontró ese código en la última instantánea local.')).toBeInTheDocument()
        expect(llamadasGet('/combos')).toEqual([])
      })

      it('el buscador de una instantánea sin combos queda vacío y no pide nada', async () => {
        await montarSinConexion(undefined)

        await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))

        expect(await screen.findByText('No hay combos activos')).toBeInTheDocument()
        expect(llamadasGet('/combos')).toEqual([])
      })
    })

    it('los miembros de la familia salen de la instantánea: el pesable admite la cantidad entera del componente, así que hay dos y se abre el selector', async () => {
      mockearCombos()
      await montarConInstantanea([comboLocal({ componentes: [{ idArticulo: PANCHO, cantidad: 1 }, { idFamilia: 9, cantidad: 2 }] })])

      await tipearYAgregar('C7')

      const dialogo = await screen.findByRole('dialog', { name: 'Elegir artículos de Pancho + Coca' })
      expect(within(dialogo).getByLabelText('Pesable')).toHaveAttribute('inputmode', 'decimal')
      expect(within(dialogo).getByLabelText('Sprite 1L')).toHaveAttribute('inputmode', 'numeric')
      expect(llamadasGet('/combos')).toEqual([])
    })

    it('un combo cuyo componente no tiene precio en la lista del cliente se ve deshabilitado con el motivo', async () => {
      mockearCombos()
      const articulos = articulosDeInstantanea().map((a) =>
        a.idArticulo === COCA ? { ...a, preciosPorLista: [{ ...a.preciosPorLista[0], idListaPrecio: 99 }] } : a,
      )
      await montarConInstantanea([comboLocal()], articulos)

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      const opcion = await screen.findByRole('option', { name: /C7/ })

      expect(opcion).toHaveAttribute('aria-disabled', 'true')
      expect(opcion).toHaveTextContent('No se puede cargar: No hay artículos disponibles para «Coca Cola 1L».')
    })

    it('sin conexión (la API de combos fallaría) todo sigue funcionando desde la instantánea', async () => {
      mockearApiGet((ruta) => (ruta === '/combos' || ruta.startsWith('/combos/') ? Promise.reject(new ErrorDeRed(new Error('sin red'))) : undefined))
      await montarConInstantanea([comboLocal()])

      await userEvent.click(screen.getByRole('button', { name: 'Buscar combo' }))
      await userEvent.click(await screen.findByRole('option', { name: /C7/ }))

      await articuloEnElCarrito('Pancho')
      expect(await articuloEnElCarrito('Coca Cola 1L')).toBeInTheDocument()
    })
  })
})

describe('Pos — artículos por importe', () => {
  const FIAMBRERIA = 500

  function fiambreriaDeInstantanea(sobrescribir: Partial<ArticuloDeInstantanea> = {}): ArticuloDeInstantanea {
    return {
      idArticulo: FIAMBRERIA,
      codigoInterno: '500',
      nombre: 'Fiambrería',
      codigosBarra: [],
      idAlicuotaIva: 1,
      porcentajeIva: 21,
      unidadVenta: 'Importe',
      preciosPorLista: [],
      acumulaEnVenta: false,
      teclaAtajo: 'F5',
      ...sobrescribir,
    }
  }

  const verduleriaDeInstantanea = () => fiambreriaDeInstantanea({ idArticulo: 501, codigoInterno: '501', nombre: 'Verdulería', teclaAtajo: 'F6' })

  /** Monta `Pos` con la instantánea del almacén ya cargada: el botón "Sincronizar ahora" solo existe con la instantánea en
   * memoria, así que esperarlo es esperar el DATO (los atajos y el escaneo local salen de ella). */
  async function montarConInstantanea(
    articulos: ArticuloDeInstantanea[] = [fiambreriaDeInstantanea(), verduleriaDeInstantanea()],
    bloque = true,
    sobrescribirInstantanea: Partial<InstantaneaDePos> = {},
  ) {
    await prepararAlmacenOffline({
      instantanea: instantaneaFixture({ articulos: [articuloDeInstantaneaFixture(), ...articulos], ...sobrescribirInstantanea }),
      ...(bloque ? { bloque: { desde: 500, hasta: 599, proximo: 500 } } : {}),
    })
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
  }

  const campoDeCodigo = () => screen.getByLabelText('Código escaneado')
  const lineasDeFiambreria = () => screen.queryAllByLabelText('Cantidad de Fiambrería')

  async function escanear(entrada: string) {
    await userEvent.clear(campoDeCodigo())
    await userEvent.type(campoDeCodigo(), entrada)
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
  }

  describe('entrada por código con importe (instantánea local)', () => {
    it('"150*500" agrega UNA línea de cantidad 1 con el importe como precio y total', async () => {
      await montarConInstantanea()

      await escanear('150*500')

      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
      expect(lineasDeFiambreria()).toHaveLength(1)
      expect(screen.getByLabelText('Cantidad de Fiambrería')).toHaveValue('1')
      expect(within(screen.getByRole('table')).getAllByText('$ 150,00')).toHaveLength(2)
      expect(campoDeCodigo()).toHaveValue('')
    })

    it('con la lista derivada del Consumidor Final, "1500*500" cotiza 1350 sin salir a la red', async () => {
      await montarConInstantanea(undefined, true, { listas: [{ idListaPrecio: 1, modo: 'Derivada', porcentaje: -10 }] })

      await escanear('1500*500')

      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 1.350,00', { selector: 'strong' })).toBeInTheDocument())
      expect(apiPostMock).not.toHaveBeenCalledWith(RUTA_RESOLVER_DEL_CARRITO, expect.anything())
    })

    it('una instantánea guardada sin `listas` no cotiza el importe a ciegas: pide el precio al servidor y cobra lo que éste resolvió', async () => {
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === RUTA_RESOLVER_DEL_CARRITO
          ? Promise.resolve(resolucion([{ idArticulo: FIAMBRERIA, idListaPrecio: 1, precioOriginal: 1350, precioFinal: 1350, descuentoUnitario: 0, aplicadas: [] }]))
          : Promise.reject(new Error(`ruta no mockeada: ${ruta}`)),
      )
      await montarConInstantanea(undefined, true, { listas: undefined })

      await escanear('1500*500')

      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 1.350,00', { selector: 'strong' })).toBeInTheDocument())
      expect(apiPostMock).toHaveBeenCalledWith(RUTA_RESOLVER_DEL_CARRITO, expect.objectContaining({ lineas: [expect.objectContaining({ idArticulo: FIAMBRERIA, importe: 1500 })] }))
    })

    it('la cantidad de una línea por importe no se edita', async () => {
      await montarConInstantanea()
      await escanear('150*500')
      await screen.findByText('Fiambrería', { selector: 'td' })

      expect(screen.getByLabelText('Cantidad de Fiambrería')).toBeDisabled()
    })

    it('el mismo artículo dos veces deja dos líneas, aunque el artículo diga que acumula', async () => {
      await montarConInstantanea([fiambreriaDeInstantanea({ acumulaEnVenta: true })])

      await escanear('150*500')
      await screen.findByText('Fiambrería', { selector: 'td' })
      await escanear('80*500')

      await waitFor(() => expect(lineasDeFiambreria()).toHaveLength(2))
      await waitFor(() => expect(screen.getByText('$ 230,00', { selector: 'strong' })).toBeInTheDocument())
    })

    it('150,50 (coma) cobra 151 en la línea: el total es de pesos enteros, el precio unitario conserva los centavos', async () => {
      await montarConInstantanea()

      await escanear('150,50*500')

      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 151,00', { selector: 'strong' })).toBeInTheDocument())
      expect(within(screen.getByRole('table')).getByText('$ 150,50')).toBeInTheDocument()
    })

    it('el ajuste manual funciona sobre la línea por importe', async () => {
      await montarConInstantanea()
      await escanear('150*500')
      await screen.findByText('Fiambrería', { selector: 'td' })

      const campo = screen.getByRole('textbox', { name: 'Ajuste % de Fiambrería' })
      await userEvent.type(campo, '-10')
      await userEvent.tab()

      await waitFor(() => expect(screen.getByText('$ 135,00', { selector: 'strong' })).toBeInTheDocument())
    })

    it('el código a secas pide el importe y no agrega nada', async () => {
      await montarConInstantanea()

      await escanear('500')

      expect(await screen.findByText(mensajeDeImporteRequerido('500'))).toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
      expect(campoDeCodigo()).toHaveValue('500')
    })

    it.each(['abc*500', '0*500', '*500', '150.555*500', '1.500*500', '1,500*500'])('"%s" avisa que el importe es inválido y no agrega nada', async (entrada) => {
      await montarConInstantanea()

      await escanear(entrada)

      expect(await screen.findByText(MENSAJE_DE_IMPORTE_INVALIDO)).toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
      expect(campoDeCodigo()).toHaveValue(entrada)
    })

    it('un artículo común sigue sumando cantidad con N*código', async () => {
      await montarConInstantanea()

      await escanear('3*7790001234567')

      expect(await screen.findByDisplayValue('3')).toBeInTheDocument()
    })
  })

  describe('entrada por código con importe (escaneo en el servidor)', () => {
    const articuloDelServidor = (sobrescribir: Partial<ArticuloEscaneado> = {}) =>
      articuloEscaneadoFixture({ idArticulo: FIAMBRERIA, codigoInterno: '500', nombre: 'Fiambrería', codigoBarra: null, acumulaEnVenta: false, unidadVenta: 'Importe', ...sobrescribir })

    function resolverPorImporte() {
      apiPostMock.mockImplementation((ruta: string, cuerpo: { lineas: { idArticulo: number; cantidad: number; importe?: number }[] }) => {
        if (ruta !== RUTA_RESOLVER_DEL_CARRITO) return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
        return Promise.resolve(
          resolucion(
            cuerpo.lineas.map((l) => ({
              idArticulo: l.idArticulo,
              idListaPrecio: 1,
              precioOriginal: l.importe ?? 100,
              precioFinal: l.importe ?? 100,
              descuentoUnitario: 0,
              aplicadas: [],
            })),
          ),
        )
      })
    }

    async function montarSinInstantanea() {
      renderPos()
      await esperarAlConsumidorFinal()
    }

    it('agrega la línea con el importe de la respuesta y manda el importe a la vista previa', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.resolve(articuloDelServidor({ importe: 150 })) : undefined))
      resolverPorImporte()
      await montarSinInstantanea()

      await escanear('150*500')

      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
      const cuerpo = apiPostMock.mock.calls.filter((c) => c[0] === RUTA_RESOLVER_DEL_CARRITO).at(-1)?.[1] as { lineas: object[] }
      expect(cuerpo.lineas).toEqual([expect.objectContaining({ idArticulo: FIAMBRERIA, cantidad: 1, importe: 150 })])
    })

    it('el cobro online manda el importe en la línea por importe y ningún precio', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.resolve(articuloDelServidor({ importe: 150 })) : undefined))
      resolverPorImporte()
      const original = apiPostMock.getMockImplementation()!
      apiPostMock.mockImplementation((ruta: string, cuerpo: unknown) =>
        ruta === '/ventas' ? new Promise(() => {}) : original(ruta, cuerpo),
      )
      await montarSinInstantanea()
      await escanear('150*500')
      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
      await esperarMediosDePago()
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '150')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

      await waitFor(() => expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1))
      const solicitud = apiPostMock.mock.calls.find((c) => c[0] === '/ventas')![1] as { lineas: object[] }
      expect(solicitud.lineas).toEqual([{ idArticulo: FIAMBRERIA, cantidad: 1, codigoBarra: null, idLote: null, importe: 150 }])
    })

    it('el código a secas (importe ausente) pide el importe y no agrega nada', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.resolve(articuloDelServidor()) : undefined))
      await montarSinInstantanea()

      await escanear('500')

      expect(await screen.findByText(mensajeDeImporteRequerido('500'))).toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
    })

    it('un 400 importe_invalido del servidor avisa con el mensaje del POS y no agrega nada', async () => {
      mockearApiGet((ruta) =>
        ruta.startsWith('/articulos/escaneo?entrada=') ? Promise.reject(new ErrorApi(400, 'importe_invalido', 'texto del servidor')) : undefined,
      )
      await montarSinInstantanea()

      await escanear('abc*500')

      expect(await screen.findByText(MENSAJE_DE_IMPORTE_INVALIDO)).toBeInTheDocument()
      expect(screen.queryByText('texto del servidor')).not.toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
    })

    it('150,50: el servidor rechaza la coma y se reintenta UNA vez con el punto', async () => {
      const entradas: string[] = []
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/articulos/escaneo?entrada=')) return undefined
        const entrada = decodeURIComponent(ruta.split('entrada=')[1])
        entradas.push(entrada)
        return entrada.includes(',')
          ? Promise.reject(new ErrorApi(400, 'importe_invalido', 'texto del servidor'))
          : Promise.resolve(articuloDelServidor({ importe: 150.5 }))
      })
      resolverPorImporte()
      await montarSinInstantanea()

      await escanear('150,50*500')

      await screen.findByText('Fiambrería', { selector: 'td' })
      expect(entradas).toEqual(['150,50*500', '150.5*500'])
      await waitFor(() => expect(screen.getByText('$ 151,00', { selector: 'strong' })).toBeInTheDocument())
    })

    it('un importe inválido sin coma que se puede corregir NO se reintenta', async () => {
      const entradas: string[] = []
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/articulos/escaneo?entrada=')) return undefined
        entradas.push(decodeURIComponent(ruta.split('entrada=')[1]))
        return Promise.reject(new ErrorApi(400, 'importe_invalido', 'texto del servidor'))
      })
      await montarSinInstantanea()

      await escanear('150.555*500')

      expect(await screen.findByText(MENSAJE_DE_IMPORTE_INVALIDO)).toBeInTheDocument()
      expect(entradas).toEqual(['150.555*500'])
    })

    it('1,500: el servidor rechaza la coma y NO se reintenta como 1.5 (sería otro monto)', async () => {
      const entradas: string[] = []
      mockearApiGet((ruta) => {
        if (!ruta.startsWith('/articulos/escaneo?entrada=')) return undefined
        entradas.push(decodeURIComponent(ruta.split('entrada=')[1]))
        return Promise.reject(new ErrorApi(400, 'importe_invalido', 'texto del servidor'))
      })
      await montarSinInstantanea()

      await escanear('1,500*500')

      expect(await screen.findByText(MENSAJE_DE_IMPORTE_INVALIDO)).toBeInTheDocument()
      expect(entradas).toEqual(['1,500*500'])
      expect(lineasDeFiambreria()).toHaveLength(0)
    })
  })

  describe('atajos F5 a F8', () => {
    it('el encabezado de la venta ofrece un botón por cada artículo con tecla, en orden de tecla', async () => {
      await montarConInstantanea()

      const botones = screen.getAllByRole('button', { name: /^(Fiambrería|Verdulería)/ })
      expect(botones.map((b) => b.textContent)).toEqual(['Fiambrería (F5)', 'Verdulería (F6)'])
      expect(botones[0]).toHaveAttribute('aria-keyshortcuts', 'F5')
    })

    it('sin artículos con tecla no se muestra ningún botón de atajo', async () => {
      await montarConInstantanea([fiambreriaDeInstantanea({ teclaAtajo: null })])

      expect(screen.queryByRole('button', { name: /^Fiambrería/ })).not.toBeInTheDocument()
    })

    it('con la confirmación de descarte abierta, F5 no agrega la línea por detrás (y sin ella sí)', async () => {
      const almacen = crearAlmacenIndexedDb()
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({ articulos: [articuloDeInstantaneaFixture(), fiambreriaDeInstantanea()] }),
        bloque: { desde: 600, hasta: 699, proximo: 600 },
      })
      await agregarARechazada(almacen, {
        idLocal: 'rechazada-1',
        numeroPreasignado: 500,
        idPuntoVenta: 7,
        creadoEn: '2026-09-20T09:00:00.000Z',
        solicitud: { idPuntoVenta: 7, codigoTipoComprobante: 'TX', idComprobanteAsociado: null, pagos: [], direccionEntrega: null, observaciones: null },
        mensaje: 'La venta 0007-00000500 no se pudo sincronizar: rechazo del servidor.',
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
      await screen.findByText('1 venta necesita atención')
      await userEvent.type(campoDeCodigo(), '150')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))
      const dialogo = await screen.findByRole('alertdialog', { name: 'Confirmar descarte' })
      fireEvent.keyDown(document, { key: 'F5' })

      expect(lineasDeFiambreria()).toHaveLength(0)
      expect(campoDeCodigo()).toHaveValue('150')

      await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))
      fireEvent.keyDown(document, { key: 'F5' })
      await screen.findByText('Fiambrería', { selector: 'td' })
      expect(campoDeCodigo()).toHaveValue('')
    })

    it('F5 con el importe en el campo agrega la línea del artículo asignado y limpia el campo', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5' })

      expect(noPrevenido).toBe(false)
      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
      expect(campoDeCodigo()).toHaveValue('')
    })

    it('F6 usa su propio artículo y acepta coma decimal', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '99,50')

      fireEvent.keyDown(document, { key: 'F6' })

      await screen.findByText('Verdulería', { selector: 'td' })
      expect(within(screen.getByRole('table')).getByText('$ 99,50')).toBeInTheDocument()
    })

    it('el botón del atajo hace lo mismo que la tecla', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')

      await userEvent.click(screen.getByRole('button', { name: /^Fiambrería/ }))

      await screen.findByText('Fiambrería', { selector: 'td' })
      expect(campoDeCodigo()).toHaveValue('')
    })

    it('F5 dos veces seguidas con el campo vuelto a llenar deja dos líneas', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')
      fireEvent.keyDown(document, { key: 'F5' })
      await screen.findByText('Fiambrería', { selector: 'td' })

      await userEvent.type(campoDeCodigo(), '80')
      fireEvent.keyDown(document, { key: 'F5' })

      await waitFor(() => expect(lineasDeFiambreria()).toHaveLength(2))
    })

    it('F5 con el campo vacío avisa y no agrega nada', async () => {
      await montarConInstantanea()

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5' })

      expect(noPrevenido).toBe(false)
      expect(await screen.findByText(mensajeDeAtajoSinImporte('F5'))).toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
    })

    it.each(['abc', '0', '150.555', '-5', '1.500', '1,500'])('F5 con "%s" en el campo avisa el importe inválido, no agrega y deja el texto', async (texto) => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), texto)

      fireEvent.keyDown(document, { key: 'F5' })

      expect(await screen.findByText(MENSAJE_DE_IMPORTE_INVALIDO)).toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
      expect(campoDeCodigo()).toHaveValue(texto)
    })

    it('una tecla sin artículo asignado avisa, no agrega nada y tampoco recarga la página', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')

      const noPrevenido = fireEvent.keyDown(document, { key: 'F8' })

      expect(noPrevenido).toBe(false)
      expect(await screen.findByText(mensajeDeAtajoSinArticulo('F8'))).toBeInTheDocument()
      expect(campoDeCodigo()).toHaveValue('150')
    })

    it('sin instantánea cargada avisa que faltan los datos y tampoco recarga la página', async () => {
      renderPos()
      await esperarAlConsumidorFinal()
      await userEvent.type(campoDeCodigo(), '150')

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5' })

      expect(noPrevenido).toBe(false)
      expect(await screen.findByText(MENSAJE_DE_ATAJO_SIN_DATOS)).toBeInTheDocument()
    })

    it('con un modal abierto F5 no agrega nada detrás, pero igual evita la recarga', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')
      fireEvent.keyDown(document, { key: 'F2' })
      await screen.findByRole('dialog', { name: 'Buscar artículo' })

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5' })

      expect(noPrevenido).toBe(false)
      expect(lineasDeFiambreria()).toHaveLength(0)
      expect(campoDeCodigo()).toHaveValue('150')
    })

    it.each(['altKey', 'ctrlKey', 'metaKey', 'shiftKey'])('F5 con %s evita la recarga forzada del navegador y no agrega nada', async (modificador) => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5', [modificador]: true })

      expect(noPrevenido).toBe(false)
      expect(lineasDeFiambreria()).toHaveLength(0)
    })

    it('mantener F5 apretada (repeat) no agrega líneas de más', async () => {
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '150')
      fireEvent.keyDown(document, { key: 'F5' })
      await screen.findByText('Fiambrería', { selector: 'td' })
      await userEvent.type(campoDeCodigo(), '80')

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5', repeat: true })

      expect(noPrevenido).toBe(false)
      expect(lineasDeFiambreria()).toHaveLength(1)
    })

    it('F3 es "Poner en espera", no un atajo de importe: se evita el navegador y no agrega ninguna línea', async () => {
      await montarConInstantanea()

      expect(fireEvent.keyDown(document, { key: 'F3' })).toBe(false)
      await act(async () => {})
      expect(lineasDeFiambreria()).toHaveLength(0)
    })
  })

  describe('atajos F5 a F8 sin instantánea (lectura en el servidor)', () => {
    const RUTA_DE_ATAJOS = '/articulos/atajos-de-importe'
    const atajosDelServidor = () => [
      { teclaAtajo: 'F5', idArticulo: FIAMBRERIA, codigoInterno: '500', nombre: 'Fiambrería' },
      { teclaAtajo: 'F6', idArticulo: 501, codigoInterno: '501', nombre: 'Verdulería' },
    ]
    const llamadasDeAtajos = () => apiGetMock.mock.calls.filter(([ruta]) => ruta === RUTA_DE_ATAJOS)
    const entradasEscaneadas = () =>
      apiGetMock.mock.calls.filter(([ruta]) => String(ruta).startsWith('/articulos/escaneo?entrada=')).map(([ruta]) => decodeURIComponent(String(ruta).split('entrada=')[1]))

    /** Responde la lectura de atajos y el escaneo por importe como el servidor (`importe*código`). */
    function servidorConAtajos(lectura: () => Promise<unknown> = () => Promise.resolve(atajosDelServidor())) {
      mockearApiGet((ruta) => {
        if (ruta === RUTA_DE_ATAJOS) return lectura()
        if (!ruta.startsWith('/articulos/escaneo?entrada=')) return undefined
        const [importe, codigo] = decodeURIComponent(ruta.split('entrada=')[1]).split('*')
        const nombre = codigo === '500' ? 'Fiambrería' : 'Verdulería'
        return Promise.resolve(articuloEscaneadoFixture({ idArticulo: Number(codigo), codigoInterno: codigo, nombre, codigoBarra: null, acumulaEnVenta: false, unidadVenta: 'Importe', importe: Number(importe) }))
      })
      apiPostMock.mockImplementation((ruta: string, cuerpo: { lineas: { idArticulo: number; importe?: number }[] }) =>
        ruta === RUTA_RESOLVER_DEL_CARRITO
          ? Promise.resolve(resolucion(cuerpo.lineas.map((l) => ({ idArticulo: l.idArticulo, idListaPrecio: 1, precioOriginal: l.importe ?? 100, precioFinal: l.importe ?? 100, descuentoUnitario: 0, aplicadas: [] }))))
          : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
    }

    async function montar() {
      renderPos()
      await esperarAlConsumidorFinal()
    }

    it('la barra ofrece un botón por cada artículo con tecla, en orden de tecla', async () => {
      servidorConAtajos()
      await montar()

      const botones = await screen.findAllByRole('button', { name: /^(Fiambrería|Verdulería)/ })

      expect(botones.map((b) => b.textContent)).toEqual(['Fiambrería (F5)', 'Verdulería (F6)'])
      expect(botones[0]).toHaveAttribute('aria-keyshortcuts', 'F5')
    })

    it('F5 con el importe en el campo escanea "importe*código" y agrega la línea', async () => {
      servidorConAtajos()
      await montar()
      await screen.findByRole('button', { name: /^Fiambrería/ })
      await userEvent.type(campoDeCodigo(), '150')

      const noPrevenido = fireEvent.keyDown(document, { key: 'F5' })

      expect(noPrevenido).toBe(false)
      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
      expect(entradasEscaneadas()).toEqual([])
      expect(campoDeCodigo()).toHaveValue('')
    })

    it('el botón del atajo hace lo mismo que la tecla, y el importe con coma viaja con punto', async () => {
      servidorConAtajos()
      await montar()
      await userEvent.type(campoDeCodigo(), '99,50')

      await userEvent.click(await screen.findByRole('button', { name: /^Verdulería/ }))

      await screen.findByText('Verdulería', { selector: 'td' })
      expect(entradasEscaneadas()).toEqual([])
      await waitFor(() => expect(within(screen.getByRole('table')).getByText('$ 99,50')).toBeInTheDocument())
    })

    it('un código interno de 7 o más caracteres agrega el artículo del atajo y no el que tiene ese código como código de barras', async () => {
      mockearApiGet((ruta) => {
        if (ruta === RUTA_DE_ATAJOS) return Promise.resolve([{ teclaAtajo: 'F5', idArticulo: FIAMBRERIA, codigoInterno: '5000001', nombre: 'Fiambrería' }])
        if (ruta.startsWith('/articulos/escaneo?entrada=')) return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 999, codigoInterno: 'OTRO', nombre: 'Otro artículo', codigoBarra: '5000001' }))
        return undefined
      })
      apiPostMock.mockImplementation((ruta: string, cuerpo: { lineas: { idArticulo: number; importe?: number }[] }) =>
        ruta === RUTA_RESOLVER_DEL_CARRITO
          ? Promise.resolve(resolucion(cuerpo.lineas.map((l) => ({ idArticulo: l.idArticulo, idListaPrecio: 1, precioOriginal: l.importe ?? 100, precioFinal: l.importe ?? 100, descuentoUnitario: 0, aplicadas: [] }))))
          : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await montar()
      await screen.findByRole('button', { name: /^Fiambrería/ })
      await userEvent.type(campoDeCodigo(), '150')

      fireEvent.keyDown(document, { key: 'F5' })

      await screen.findByText('Fiambrería', { selector: 'td' })
      expect(screen.queryByText('Otro artículo', { selector: 'td' })).not.toBeInTheDocument()
      expect(entradasEscaneadas()).toEqual([])
    })

    it('con el campo vacío avisa que falta el importe y no escanea', async () => {
      servidorConAtajos()
      await montar()
      await screen.findByRole('button', { name: /^Fiambrería/ })
      // El botón aparece en el commit; el handler del atajo se actualiza en un efecto posterior.
      await userEvent.click(campoDeCodigo())

      fireEvent.keyDown(document, { key: 'F5' })

      expect(await screen.findByText(mensajeDeAtajoSinImporte('F5'))).toBeInTheDocument()
      expect(entradasEscaneadas()).toEqual([])
    })

    it('un importe inválido avisa y no escanea', async () => {
      servidorConAtajos()
      await montar()
      await screen.findByRole('button', { name: /^Fiambrería/ })
      await userEvent.type(campoDeCodigo(), '1,500')

      fireEvent.keyDown(document, { key: 'F5' })

      expect(await screen.findByText(MENSAJE_DE_IMPORTE_INVALIDO)).toBeInTheDocument()
      expect(entradasEscaneadas()).toEqual([])
      expect(campoDeCodigo()).toHaveValue('1,500')
    })

    it('una tecla sin artículo asignado avisa y no escanea', async () => {
      servidorConAtajos()
      await montar()
      await screen.findByRole('button', { name: /^Fiambrería/ })
      await userEvent.type(campoDeCodigo(), '150')

      fireEvent.keyDown(document, { key: 'F8' })

      expect(await screen.findByText(mensajeDeAtajoSinArticulo('F8'))).toBeInTheDocument()
      expect(entradasEscaneadas()).toEqual([])
    })

    it('si la lectura falla avisa que faltan los datos, y la tecla siguiente la vuelve a pedir', async () => {
      let intentos = 0
      servidorConAtajos(() => (++intentos === 1 ? Promise.reject(new Error('sin red')) : Promise.resolve(atajosDelServidor())))
      await montar()
      await waitFor(() => expect(llamadasDeAtajos()).toHaveLength(1))
      await userEvent.type(campoDeCodigo(), '150')

      fireEvent.keyDown(document, { key: 'F5' })

      expect(await screen.findByText(MENSAJE_DE_ATAJO_SIN_DATOS)).toBeInTheDocument()
      expect(entradasEscaneadas()).toEqual([])
      await screen.findByRole('button', { name: /^Fiambrería/ })
      expect(llamadasDeAtajos()).toHaveLength(2)
      fireEvent.keyDown(document, { key: 'F5' })
      await screen.findByText('Fiambrería', { selector: 'td' })
      expect(entradasEscaneadas()).toEqual([])
    })

    it('mientras la lectura sigue en vuelo avisa que faltan los datos y no la duplica', async () => {
      servidorConAtajos(() => new Promise(() => {}))
      await montar()
      await waitFor(() => expect(llamadasDeAtajos()).toHaveLength(1))
      await userEvent.type(campoDeCodigo(), '150')

      fireEvent.keyDown(document, { key: 'F5' })

      expect(await screen.findByText(MENSAJE_DE_ATAJO_SIN_DATOS)).toBeInTheDocument()
      expect(llamadasDeAtajos()).toHaveLength(1)
    })

    it('con la instantánea del punto de venta no pide la lectura del servidor', async () => {
      await montarConInstantanea()
      await screen.findByRole('button', { name: /^Fiambrería/ })

      expect(llamadasDeAtajos()).toHaveLength(0)
    })
  })

  describe('cobro sin red', () => {
    async function cobrarConEfectivo(importe: string) {
      await esperarMediosDePago()
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), importe)
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    }

    it('una venta solo por importe se encola con el importe y el precio cobrado, y el ticket muestra la línea', async () => {
      apiPostMock.mockImplementation((ruta: string) => (ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada: ${ruta}`))))
      await montarConInstantanea()
      await escanear('150,50*500')
      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 151,00', { selector: 'strong' })).toBeInTheDocument())

      await cobrarConEfectivo('151')

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox).toHaveLength(1)
      expect(outbox[0].solicitud.lineas).toEqual([{ idArticulo: FIAMBRERIA, cantidad: 1, codigoBarra: null, idLote: null, importe: 150.5, precioUnitario: 150.5 }])
      expect(screen.getByText('Total: $ 151,00')).toBeInTheDocument()
    })

    it('una venta mixta encola precio de lista en la línea común e importe con su precio cobrado en la otra', async () => {
      apiPostMock.mockImplementation((ruta: string) => (ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada: ${ruta}`))))
      await montarConInstantanea()
      await escanear('7790001234567')
      await screen.findByText('Coca Cola 1L', { selector: 'td' })
      await escanear('150*500')
      await screen.findByText('Fiambrería', { selector: 'td' })
      await waitFor(() => expect(screen.getByText('$ 250,00', { selector: 'strong' })).toBeInTheDocument())

      await cobrarConEfectivo('250')

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const [comun, porImporte] = (await leerOutbox(crearAlmacenIndexedDb()))[0].solicitud.lineas ?? []
      expect(comun).toMatchObject({ idArticulo: 1, precioUnitario: 100, descuentoUnitario: 0 })
      expect(comun).not.toHaveProperty('importe')
      expect(porImporte).toEqual({ idArticulo: FIAMBRERIA, cantidad: 1, codigoBarra: null, idLote: null, importe: 150, precioUnitario: 150 })
    })
  })

  describe('línea por importe cuyo artículo dejó de venderse por importe', () => {
    it('al sincronizar, el cobro queda bloqueado y el aviso nombra el artículo y pide quitar la línea', async () => {
      await montarConInstantanea()
      await escanear('150*500')
      await screen.findByText('Fiambrería', { selector: 'td' })
      await esperarMediosDePago()
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), '150')
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())

      const comoOrdinario = instantaneaFixture({ articulos: [articuloDeInstantaneaFixture(), fiambreriaDeInstantanea({ unidadVenta: 'Unidad' })] })
      mockearApiGet((ruta) => (ruta === '/pos/instantanea' ? Promise.resolve(comoOrdinario) : undefined))
      await userEvent.click(screen.getByRole('button', { name: 'Sincronizar ahora' }))

      expect(await screen.findByText(mensajeDeLineaPorImporteObsoleta('Fiambrería'))).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
    })
  })

  describe('compuertas de F5 a F8', () => {
    /** Con el campo de código vacío, un F5 que pasa las compuertas deja el aviso "tipeá el importe": que no aparezca ni se agregue
     * una línea es lo que prueba que la compuerta de turno cortó antes. */
    async function afirmarQueF5NoHaceNada() {
      const noPrevenido = fireEvent.keyDown(document, { key: 'F5' })
      await act(async () => {})

      expect(noPrevenido).toBe(false)
      expect(screen.queryByText(mensajeDeAtajoSinImporte('F5'))).not.toBeInTheDocument()
      expect(lineasDeFiambreria()).toHaveLength(0)
    }

    async function agregarGaseosa() {
      await escanear('7790001234567')
      await screen.findByText('Coca Cola 1L', { selector: 'td' })
    }

    async function cargarPagoEnEfectivo(importe: string) {
      await esperarMediosDePago()
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), importe)
      await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    }

    it('con la caja cerrada no agrega ni avisa nada', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
      await montarConInstantanea()
      await screen.findByText('Caja cerrada')

      await afirmarQueF5NoHaceNada()
    })

    it('con un escaneo en vuelo no agrega la línea del atajo', async () => {
      mockearApiGet((ruta) => (ruta.startsWith('/articulos/escaneo?entrada=') ? new Promise(() => {}) : undefined))
      await montarConInstantanea()
      await userEvent.type(campoDeCodigo(), '999')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(campoDeCodigo()).toBeDisabled())

      fireEvent.keyDown(document, { key: 'F5' })
      await act(async () => {})

      expect(lineasDeFiambreria()).toHaveLength(0)
    })

    it('con el cobro en curso no agrega ni avisa nada', async () => {
      apiPostMock.mockImplementation((ruta: string) => (ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada: ${ruta}`))))
      await montarConInstantanea(undefined, false)
      await agregarGaseosa()
      await cargarPagoEnEfectivo('100')
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await waitFor(() => expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1))

      await afirmarQueF5NoHaceNada()
    })

    it('con la confirmación de cobro abierta no agrega ni avisa nada', async () => {
      await montarConInstantanea()
      await agregarGaseosa()
      await cargarPagoEnEfectivo('100')
      fireEvent.keyDown(document, { key: 'F9' })
      await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

      await afirmarQueF5NoHaceNada()
    })

    it('con la venta ya finalizada no agrega ni avisa nada', async () => {
      apiPostMock.mockImplementation((ruta: string) => (ruta === '/ventas' ? new Promise(() => {}) : Promise.reject(new Error(`ruta no mockeada: ${ruta}`))))
      await montarConInstantanea()
      await agregarGaseosa()
      await cargarPagoEnEfectivo('100')
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await screen.findByRole('dialog', { name: 'Venta finalizada' })

      await afirmarQueF5NoHaceNada()
    })
  })
})

describe('Pos — ergonomía del carrito', () => {
  const filasDeLaTabla = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)
  const nombresEnPantalla = () => filasDeLaTabla().map((fila) => within(fila).getAllByRole('cell')[1].textContent)

  async function escanearYEsperar(codigo: string, nombre: string, cantidadDeFilas: number) {
    await userEvent.type(screen.getByLabelText('Código escaneado'), codigo)
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await waitFor(() => expect(screen.getAllByLabelText(/^Cantidad de /)).toHaveLength(cantidadDeFilas))
    expect(screen.getAllByText(nombre, { selector: 'td' }).length).toBeGreaterThan(0)
  }

  function mockearDosArticulos() {
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/articulos/escaneo?entrada=111')) return Promise.resolve(articuloEscaneadoFixture({ codigoBarra: '111' }))
      if (ruta.startsWith('/articulos/escaneo?entrada=222')) {
        return Promise.resolve(articuloEscaneadoFixture({ idArticulo: 2, codigoInterno: 'A0002', nombre: 'Pancho', codigoBarra: '222' }))
      }
      return undefined
    })
  }

  async function montarConDosLineas() {
    mockearDosArticulos()
    renderPos()
    await esperarAlConsumidorFinal()
    await escanearYEsperar('111', 'Coca Cola 1L', 1)
    await escanearYEsperar('222', 'Pancho', 2)
    return screen.getByLabelText('Código escaneado') as HTMLInputElement
  }

  const botonVaciar = () => screen.getByRole('button', { name: 'Vaciar carrito' })
  const dialogoDeVaciado = () => screen.queryByRole('dialog', { name: 'Vaciar carrito' })

  describe('orden de las líneas', () => {
    it('la línea agregada más recientemente se muestra primera', async () => {
      await montarConDosLineas()

      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
    })

    it('reescanear un artículo que ya tiene línea suma sobre ella sin moverla', async () => {
      await montarConDosLineas()

      await userEvent.type(screen.getByLabelText('Código escaneado'), '111')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      await waitFor(() => expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('2'))
      expect(screen.getByLabelText('Cantidad de Pancho')).toHaveValue('1')
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
    })

    it('el pedido al servidor conserva el orden de agregado, no el de pantalla', async () => {
      await montarConDosLineas()

      await waitFor(() => {
        const pedidos = apiPostMock.mock.calls.filter((llamada) => llamada[0] === RUTA_RESOLVER_DEL_CARRITO)
        const ultimo = pedidos.at(-1)?.[1] as { lineas: { idArticulo: number }[] } | undefined
        expect(ultimo?.lineas.map((l) => l.idArticulo)).toEqual([1, 2])
      })
    })

    it('quitar la fila de arriba quita la última línea agregada y deja la anterior', async () => {
      await montarConDosLineas()

      await userEvent.click(within(filasDeLaTabla()[0]).getByRole('button', { name: 'Quitar' }))

      await waitFor(() => expect(nombresEnPantalla()).toEqual(['Coca Cola 1L']))
    })
  })

  describe('"Quitar"', () => {
    it('es un botón de ícono con el nombre y el tooltip "Quitar", sin texto visible', async () => {
      await montarConDosLineas()

      const quitar = within(filasDeLaTabla()[0]).getByRole('button', { name: 'Quitar' })

      expect(quitar).toHaveAttribute('title', 'Quitar')
      expect(quitar).toHaveTextContent('')
      expect(quitar.querySelector('svg')).not.toBeNull()
    })

    it('devuelve el foco al input de código', async () => {
      const entrada = await montarConDosLineas()
      await userEvent.click(within(filasDeLaTabla()[0]).getByRole('button', { name: 'Quitar' }))

      await waitFor(() => expect(nombresEnPantalla()).toEqual(['Coca Cola 1L']))
      expect(entrada).toHaveFocus()
    })
  })

  describe('"Vaciar carrito"', () => {
    it('muestra su atajo y comparte la variante de color de "Quitar"', async () => {
      await montarConDosLineas()

      const vaciar = botonVaciar()
      const quitar = within(filasDeLaTabla()[0]).getByRole('button', { name: 'Quitar' })

      expect(vaciar).toHaveTextContent('Vaciar carrito (F10)')
      expect(vaciar).toHaveAttribute('aria-keyshortcuts', 'F10')
      expect(vaciar.classList.contains('btn-outline-danger')).toBe(true)
      expect(quitar.classList.contains('btn-outline-danger')).toBe(true)
    })

    it('el clic pide confirmación sin vaciar, con el foco en "No"', async () => {
      await montarConDosLineas()

      await userEvent.click(botonVaciar())

      const dialogo = await screen.findByRole('dialog', { name: 'Vaciar carrito' })
      expect(within(dialogo).getByText('¿Está seguro que quiere vaciar el carrito?')).toBeInTheDocument()
      expect(within(dialogo).getByRole('button', { name: 'No' })).toHaveFocus()
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
    })

    it('"No" cierra sin vaciar y devuelve el foco al input de código', async () => {
      const entrada = await montarConDosLineas()
      await userEvent.click(botonVaciar())

      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Vaciar carrito' })).getByRole('button', { name: 'No' }))

      expect(dialogoDeVaciado()).not.toBeInTheDocument()
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
      expect(entrada).toHaveFocus()
    })

    it('"Sí" vacía el carrito y devuelve el foco al input de código', async () => {
      const entrada = await montarConDosLineas()
      await userEvent.click(botonVaciar())

      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Vaciar carrito' })).getByRole('button', { name: 'Sí' }))

      expect(dialogoDeVaciado()).not.toBeInTheDocument()
      expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
      expect(entrada).toHaveFocus()
    })

    it('Enter sobre "Sí" enfocado lo confirma y devuelve el foco al input de código', async () => {
      const entrada = await montarConDosLineas()
      await userEvent.click(botonVaciar())
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      await userEvent.tab()
      expect(screen.getByRole('button', { name: 'Sí' })).toHaveFocus()
      await userEvent.keyboard('{Enter}')

      expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
      expect(dialogoDeVaciado()).not.toBeInTheDocument()
      expect(entrada).toHaveFocus()
    })

    it('F10 con líneas abre la confirmación y cancela el comportamiento por defecto del navegador', async () => {
      await montarConDosLineas()

      const noCancelado = fireEvent.keyDown(document, { key: 'F10' })

      expect(noCancelado).toBe(false)
      expect(await screen.findByRole('dialog', { name: 'Vaciar carrito' })).toBeInTheDocument()
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
    })

    it('F10 con el carrito vacío cancela el comportamiento por defecto y no abre nada', async () => {
      renderPos()
      await esperarAlConsumidorFinal()
      await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toBeEnabled())

      const noCancelado = fireEvent.keyDown(document, { key: 'F10' })

      expect(noCancelado).toBe(false)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('con la confirmación abierta, F10 cancela sin vaciar y devuelve el foco al input de código', async () => {
      const entrada = await montarConDosLineas()
      fireEvent.keyDown(document, { key: 'F10' })
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      fireEvent.keyDown(document, { key: 'F10' })

      expect(dialogoDeVaciado()).not.toBeInTheDocument()
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
      expect(entrada).toHaveFocus()
    })

    it('con la confirmación abierta, un F10 repetido (tecla mantenida) no la cancela ni vacía el carrito', async () => {
      await montarConDosLineas()
      fireEvent.keyDown(document, { key: 'F10' })
      const dialogo = await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      fireEvent.keyDown(document, { key: 'F10', repeat: true })

      expect(screen.getByRole('dialog', { name: 'Vaciar carrito' })).toBe(dialogo)
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
    })

    it('con la confirmación abierta, Escape cancela sin vaciar y devuelve el foco al input de código', async () => {
      const entrada = await montarConDosLineas()
      fireEvent.keyDown(document, { key: 'F10' })
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      await userEvent.keyboard('{Escape}')

      expect(dialogoDeVaciado()).not.toBeInTheDocument()
      expect(nombresEnPantalla()).toEqual(['Pancho', 'Coca Cola 1L'])
      expect(entrada).toHaveFocus()
    })

    it('con la confirmación abierta, F9 no cobra ni abre el diálogo de cobro', async () => {
      await armarVentaLista()
      fireEvent.keyDown(document, { key: 'F10' })
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      const noCancelado = fireEvent.keyDown(document, { key: 'F9' })

      expect(noCancelado).toBe(false)
      expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
      expect(apiPostMock.mock.calls.filter((llamada) => llamada[0] === '/ventas')).toHaveLength(0)
      expect(screen.getByRole('dialog', { name: 'Vaciar carrito' })).toBeInTheDocument()
    })

    it('con la confirmación de cobro abierta, F10 solo la cancela: no abre la de vaciado', async () => {
      await armarVentaLista()
      fireEvent.keyDown(document, { key: 'F9' })
      await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

      fireEvent.keyDown(document, { key: 'F10' })

      expect(screen.queryByRole('alertdialog', { name: '¿Finalizar venta?' })).not.toBeInTheDocument()
      expect(dialogoDeVaciado()).not.toBeInTheDocument()
    })

    it('con la confirmación abierta, F2 y F4 no abren un buscador encima', async () => {
      await montarConDosLineas()
      fireEvent.keyDown(document, { key: 'F10' })
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      fireEvent.keyDown(document, { key: 'F2' })
      fireEvent.keyDown(document, { key: 'F4' })

      expect(screen.getAllByRole('dialog')).toHaveLength(1)
      expect(screen.getByRole('dialog', { name: 'Vaciar carrito' })).toBeInTheDocument()
    })

    describe('con un escaneo en vuelo', () => {
      /** Deja una línea en el carrito y un segundo escaneo (`333`) colgado hasta que el test lo resuelva. */
      async function montarConEscaneoColgado() {
        let resolverEscaneo: (a: ArticuloEscaneado) => void = () => {}
        mockearApiGet((ruta) => {
          if (ruta.startsWith('/articulos/escaneo?entrada=111')) return Promise.resolve(articuloEscaneadoFixture({ codigoBarra: '111' }))
          if (ruta.startsWith('/articulos/escaneo?entrada=333')) return new Promise<ArticuloEscaneado>((r) => (resolverEscaneo = r))
          return undefined
        })
        renderPos()
        await esperarAlConsumidorFinal()
        await escanearYEsperar('111', 'Coca Cola 1L', 1)
        await userEvent.type(screen.getByLabelText('Código escaneado'), '333')
        await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
        await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toBeDisabled())
        return resolverEscaneo
      }

      it('el botón queda deshabilitado y F10 no abre la confirmación', async () => {
        await montarConEscaneoColgado()

        expect(botonVaciar()).toBeDisabled()
        fireEvent.keyDown(document, { key: 'F10' })

        expect(dialogoDeVaciado()).not.toBeInTheDocument()
      })

      it('al terminar el escaneo se puede vaciar, con la línea nueva incluida', async () => {
        const resolverEscaneo = await montarConEscaneoColgado()
        await act(async () => {
          resolverEscaneo(articuloEscaneadoFixture({ idArticulo: 3, codigoInterno: 'A0003', nombre: 'Sprite 1L', codigoBarra: '333' }))
        })
        await waitFor(() => expect(screen.getAllByLabelText(/^Cantidad de /)).toHaveLength(2))

        await waitFor(() => expect(botonVaciar()).toBeEnabled())
        fireEvent.keyDown(document, { key: 'F10' })

        expect(await screen.findByRole('dialog', { name: 'Vaciar carrito' })).toBeInTheDocument()
      })
    })

    it('si arranca un escaneo con la confirmación abierta, la confirmación se cierra y el carrito queda como estaba', async () => {
      mockearApiGet((ruta) => {
        if (ruta.startsWith('/articulos/escaneo?entrada=111')) return Promise.resolve(articuloEscaneadoFixture({ codigoBarra: '111' }))
        if (ruta.startsWith('/articulos/escaneo?entrada=333')) return new Promise<ArticuloEscaneado>(() => {})
        return undefined
      })
      renderPos()
      await esperarAlConsumidorFinal()
      await escanearYEsperar('111', 'Coca Cola 1L', 1)
      fireEvent.keyDown(document, { key: 'F10' })
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      await userEvent.type(screen.getByLabelText('Código escaneado'), '333')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))

      await waitFor(() => expect(dialogoDeVaciado()).not.toBeInTheDocument())
      expect(nombresEnPantalla()).toEqual(['Coca Cola 1L'])
    })

    it('con otro modal abierto (cuenta corriente), F10 no abre la confirmación de vaciado', async () => {
      mockearApiGet((ruta) => (ruta === '/clientes/2/cuenta-corriente/ventas-pendientes' ? Promise.resolve([]) : ruta.startsWith('/clientes/2/cuenta-corriente') ? Promise.resolve<EstadoDeCuenta>(estadoDeCuentaFixture()) : undefined))
      renderPos()
      await esperarAlConsumidorFinal()
      await escanearYEsperar('7790001234567', 'Coca Cola 1L', 1)
      await buscarYElegirCliente('perez', /Juan Pérez/)
      await userEvent.click(screen.getByRole('button', { name: 'Ver detalle' }))
      await screen.findByRole('heading', { name: 'Cuenta corriente' })

      fireEvent.keyDown(document, { key: 'F10' })

      expect(dialogoDeVaciado()).not.toBeInTheDocument()
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
    })
  })
})

describe('Pos — venta con envío', () => {
  const clienteConDomicilio = clienteFixture({
    id: 2,
    numero: 2,
    nombre: 'Juan',
    apellido: 'Pérez',
    esConsumidorFinal: false,
    domicilio: 'Mitre 123',
    telefono: '341-5550000',
  })
  const clienteSinDomicilio = clienteFixture({ ...otroCliente, domicilio: '   ' })

  function conPuntoDeVenta(envioPorDefecto: boolean | undefined) {
    const puntoVenta = puntoVentaFixture({ envioPorDefecto })
    estadoDePuntoVenta = { ...estadoDePuntoVentaPorDefecto(), puntoVenta, puntosVenta: [puntoVenta] }
  }

  /** `importe` `null` hace fallar la lectura del parámetro. */
  function mockearEnvio({ importe = '1500', cliente = clienteConDomicilio }: { importe?: string | null; cliente?: ClienteListado } = {}) {
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/parametros/importe_envio')) {
        return importe === null
          ? Promise.reject(new Error('sin parámetro'))
          : Promise.resolve<ParametroResuelto>({ clave: 'importe_envio', valor: importe })
      }
      if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve({ items: [cliente], total: 1, pagina: 1, tamanio: 25 })
      if (ruta === '/clientes/' + cliente.id) return Promise.resolve(cliente)
      return undefined
    })
  }

  const casilla = () => screen.getByLabelText('Con envío') as HTMLInputElement
  const botonCobrar = () => screen.getByRole('button', { name: /Cobrar/ })
  const filaDeEnvio = () => screen.getByText('Envío', { selector: 'td' }).closest('tr') as HTMLElement
  const solicitudDeVenta = () => apiPostMock.mock.calls.find((c) => c[0] === '/ventas')?.[1] as Record<string, unknown> | undefined
  const seLeyoElImporteDelEnvio = () => apiGetMock.mock.calls.some((c) => (c[0] as string).startsWith('/parametros/importe_envio'))

  async function agregarGaseosa() {
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
  }

  async function cargarPagoEnEfectivo(importe: string) {
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioEfectivo.nombre} (fila 1)`), importe)
  }

  /** Carrito con una gaseosa (100) y, si se pide, el cliente con domicilio; espera a que llegue el importe del envío (el dato, no la casilla). */
  async function armarVentaConEnvio({ elegirCliente = true }: { elegirCliente?: boolean } = {}) {
    renderPos()
    await esperarAlConsumidorFinal()
    if (elegirCliente) await buscarYElegirCliente('perez', /Juan Pérez/)
    await agregarGaseosa()
    await screen.findByText('Envío', { selector: 'td' })
  }

  it('cada venta arranca con la casilla según el envío por defecto del punto de venta', async () => {
    conPuntoDeVenta(true)
    mockearEnvio()
    const { unmount } = renderPos()
    await esperarAlConsumidorFinal()
    expect(casilla()).toBeChecked()
    unmount()

    conPuntoDeVenta(false)
    renderPos()
    await esperarAlConsumidorFinal()
    expect(casilla()).not.toBeChecked()
  })

  it('un punto de venta que no informa el campo arranca sin envío y no lee el importe', async () => {
    conPuntoDeVenta(undefined)
    renderPos()
    await esperarAlConsumidorFinal()

    expect(casilla()).not.toBeChecked()
    expect(seLeyoElImporteDelEnvio()).toBe(false)
  })

  it('el cajero puede tildar y destildar el envío en cualquier venta', async () => {
    conPuntoDeVenta(false)
    mockearEnvio()
    renderPos()
    await esperarAlConsumidorFinal()

    await userEvent.click(casilla())
    expect(casilla()).toBeChecked()
    await userEvent.click(casilla())
    expect(casilla()).not.toBeChecked()
  })

  it('con envío el carrito suma la línea Envío no editable y el total la incluye; sin envío no hay línea', async () => {
    conPuntoDeVenta(true)
    mockearEnvio()
    await armarVentaConEnvio()

    const fila = filaDeEnvio()
    expect(within(fila).getAllByText('$ 1.500,00')).toHaveLength(2)
    expect(within(fila).queryAllByRole('textbox')).toHaveLength(0)
    expect(within(fila).queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByText('$ 1.600,00', { selector: 'strong' })).toBeInTheDocument()

    await userEvent.click(casilla())
    expect(screen.queryByText('Envío', { selector: 'td' })).not.toBeInTheDocument()
    expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument()
  })

  it('con el importe del envío en 0 no hay línea y el total no cambia', async () => {
    conPuntoDeVenta(true)
    mockearEnvio({ importe: '0' })
    renderPos()
    await esperarAlConsumidorFinal()
    await agregarGaseosa()
    await waitFor(() => expect(seLeyoElImporteDelEnvio()).toBe(true))

    expect(screen.queryByText('Envío', { selector: 'td' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
  })

  it('no deja cobrar con Consumidor Final y dice por qué; con un cliente sin domicilio, también', async () => {
    conPuntoDeVenta(true)
    mockearEnvio({ cliente: clienteSinDomicilio })
    await armarVentaConEnvio({ elegirCliente: false })
    await cargarPagoEnEfectivo('1600')

    expect(await screen.findByText('Elegí un cliente con domicilio para el envío.')).toBeInTheDocument()
    expect(botonCobrar()).toBeDisabled()

    await buscarYElegirCliente('perez', /Juan Pérez/)
    expect(await screen.findByText(/no tiene domicilio cargado/)).toBeInTheDocument()
    expect(botonCobrar()).toBeDisabled()
  })

  it('con un cliente con domicilio deja cobrar y manda conEnvio sin ningún importe', async () => {
    conPuntoDeVenta(true)
    mockearEnvio()
    await armarVentaConEnvio()
    await cargarPagoEnEfectivo('1600')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    await userEvent.click(botonCobrar())
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    const solicitud = solicitudDeVenta()
    expect(solicitud).toMatchObject({ idCliente: 2, conEnvio: true })
    expect(JSON.stringify(solicitud)).not.toContain('1500')
  })

  it('destildar el envío permite cobrar a Consumidor Final y la solicitud no lleva conEnvio', async () => {
    conPuntoDeVenta(true)
    mockearEnvio()
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.click(casilla())
    await agregarGaseosa()
    await cargarPagoEnEfectivo('100')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    await userEvent.click(botonCobrar())
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(solicitudDeVenta()).not.toHaveProperty('conEnvio')
  })

  it('al cerrar una venta sin envío la siguiente vuelve a arrancar con el envío por defecto del punto de venta', async () => {
    conPuntoDeVenta(true)
    mockearEnvio()
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.click(casilla())
    await agregarGaseosa()
    await cargarPagoEnEfectivo('100')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())
    await userEvent.click(botonCobrar())
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(casilla()).toBeChecked()
  })

  it('un punto de venta sin envío por defecto vuelve a destildado después de una venta con envío', async () => {
    conPuntoDeVenta(false)
    mockearEnvio()
    renderPos()
    await esperarAlConsumidorFinal()
    await buscarYElegirCliente('perez', /Juan Pérez/)
    await userEvent.click(casilla())
    await agregarGaseosa()
    await screen.findByText('Envío', { selector: 'td' })
    await cargarPagoEnEfectivo('1600')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())
    await userEvent.click(botonCobrar())
    await screen.findByRole('dialog', { name: 'Venta finalizada' })

    expect(casilla()).not.toBeChecked()
  })

  it('vaciar el carrito también devuelve la casilla al valor por defecto', async () => {
    conPuntoDeVenta(false)
    mockearEnvio()
    renderPos()
    await esperarAlConsumidorFinal()
    await userEvent.click(casilla())
    await agregarGaseosa()

    await userEvent.click(screen.getByRole('button', { name: /Vaciar carrito/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Sí' }))

    await waitFor(() => expect(screen.queryByText('Coca Cola 1L')).not.toBeInTheDocument())
    expect(casilla()).not.toBeChecked()
  })

  it('si el servidor rechaza la venta con un código de envío, muestra el mensaje claro', async () => {
    conPuntoDeVenta(true)
    mockearEnvio()
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        return Promise.resolve(
          resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]),
        )
      }
      if (ruta === '/ventas') return Promise.reject(new ErrorApi(400, 'envio_requiere_domicilio', 'texto del servidor'))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await armarVentaConEnvio()
    await cargarPagoEnEfectivo('1600')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    await userEvent.click(botonCobrar())

    expect(await screen.findByText(/cargalo o elegí otro cliente para el envío/)).toBeInTheDocument()
    expect(screen.queryByText('texto del servidor')).not.toBeInTheDocument()
  })

  it('si no se puede leer el importe del envío no deja cobrar y avisa cómo reintentar', async () => {
    conPuntoDeVenta(true)
    mockearEnvio({ importe: null })
    renderPos()
    await esperarAlConsumidorFinal()
    await buscarYElegirCliente('perez', /Juan Pérez/)
    await agregarGaseosa()
    await cargarPagoEnEfectivo('100')

    expect(await screen.findByText(/No se pudo leer el importe del envío/)).toBeInTheDocument()
    expect(botonCobrar()).toBeDisabled()
  })

  it('al empezar una lectura nueva del importe descarta el anterior: no se muestra ni deja cobrar hasta que llegue el vigente', async () => {
    conPuntoDeVenta(true)
    let lecturas = 0
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/parametros/importe_envio')) {
        lecturas += 1
        return lecturas === 1 ? Promise.resolve<ParametroResuelto>({ clave: 'importe_envio', valor: '1500' }) : new Promise(() => {})
      }
      if (ruta.startsWith('/clientes?busqueda=')) return Promise.resolve({ items: [clienteConDomicilio], total: 1, pagina: 1, tamanio: 25 })
      if (ruta === '/clientes/' + clienteConDomicilio.id) return Promise.resolve(clienteConDomicilio)
      return undefined
    })
    await armarVentaConEnvio()
    await cargarPagoEnEfectivo('1600')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    // Destildar y volver a tildar dispara otra lectura, que nunca llega: el importe viejo no puede quedar a la vista.
    await userEvent.click(casilla())
    await userEvent.click(casilla())

    expect(await screen.findByText('Calculando el importe del envío…')).toBeInTheDocument()
    expect(screen.queryByText('Envío', { selector: 'td' })).not.toBeInTheDocument()
    expect(botonCobrar()).toBeDisabled()
  })
})

describe('Pos — cobro con QR de Mercado Pago', () => {
  const medioMercadoPago = medioFixture({
    id: 4,
    nombre: 'Mercado Pago QR',
    comportamiento: 'Electronico',
    admiteVuelto: false,
    requiereReferencia: true,
    proveedor: 'mercadopago_qr',
  })
  const RUTA_COBROS = '/pos/mercadopago/cobros/'
  const QR = '00020101021243650016com.mercadolibre0201'

  function cobroDeServidor(sobrescribir: Partial<CobroMercadoPago> = {}): CobroMercadoPago {
    return {
      idCobro: 31,
      estado: 'pendiente',
      qrData: QR,
      expiraEn: new Date(Date.now() + 10 * 60_000).toISOString(),
      importe: 100,
      importePagado: null,
      importeDistinto: false,
      verificandoPago: false,
      pagoInformadoSinDatos: false,
      usadoEnVenta: false,
      tipo: 'qr',
      idTerminal: null,
      enTerminal: false,
      revisarTerminal: false,
      ...sobrescribir,
    }
  }

  const cobroAprobado = (sobrescribir: Partial<CobroMercadoPago> = {}) =>
    cobroDeServidor({ estado: 'aprobado', qrData: null, importePagado: 100, ...sobrescribir })

  /** Lo que el servidor contesta a la creación, a cada lectura y a la cancelación: lo cambia cada test. */
  const servidor = {
    crear: vi.fn<(cuerpo: unknown) => Promise<CobroMercadoPago>>(),
    leer: vi.fn<() => Promise<CobroMercadoPago>>(),
    cancelar: vi.fn<() => Promise<CobroMercadoPago>>(),
    apartar: vi.fn<() => Promise<CobroMercadoPago>>(),
  }

  beforeEach(() => {
    servidor.crear.mockReset().mockResolvedValue(cobroDeServidor())
    servidor.leer.mockReset().mockResolvedValue(cobroDeServidor())
    servidor.cancelar.mockReset().mockResolvedValue(cobroDeServidor({ estado: 'cancelado', qrData: null }))
    servidor.apartar.mockReset().mockResolvedValue(cobroDeServidor({ estado: 'sin_venta', qrData: null, importePagado: 100 }))
    mockearApiGet((ruta) => {
      if (ruta === '/catalogos/medios-pago') return Promise.resolve<MedioPagoListado[]>([medioEfectivo, medioTarjeta, medioMercadoPago])
      if (ruta.startsWith(RUTA_COBROS)) return servidor.leer()
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta === RUTA_COBROS) return servidor.crear(cuerpo)
      if (ruta.startsWith(RUTA_COBROS) && ruta.endsWith('/cancelar')) return servidor.cancelar()
      if (ruta.startsWith(RUTA_COBROS) && ruta.endsWith('/apartar')) return servidor.apartar()
      if (ruta === '/ventas') return new Promise(() => {})
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  })

  const crearCobroLlamadas = () => apiPostMock.mock.calls.filter(([ruta]) => ruta === RUTA_COBROS)
  const lecturasDelCobro = () => apiGetMock.mock.calls.filter(([ruta]) => typeof ruta === 'string' && ruta.startsWith(RUTA_COBROS))
  const botonCobrar = () => screen.getByRole('button', { name: /Cobrar/ })
  const qrEnPantalla = () => screen.queryByRole('img', { name: 'Código QR de Mercado Pago' })

  async function montar(props: ComponentProps<typeof Pos> = {}) {
    renderPos('/pos', props)
    await esperarAlConsumidorFinal()
    await screen.findByRole('button', { name: /^Sincroniz(ar ahora|ando…)$/ })
  }

  async function prepararAlmacenConBloque() {
    await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 599, proximo: 500 } })
  }

  async function cargarLinea() {
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await esperarMediosDePago()
  }

  async function cargarLineaYMedio(nombreDelMedio = medioMercadoPago.nombre, importe = '100', cubreElTotal = true) {
    await cargarLinea()
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), nombreDelMedio)
    await userEvent.type(await screen.findByLabelText(`Importe de ${nombreDelMedio} (fila 1)`), importe)
    if (cubreElTotal) await waitFor(() => expect(botonCobrar()).toBeEnabled())
  }

  async function cobrarConQr(props: ComponentProps<typeof Pos> = {}) {
    await prepararAlmacenConBloque()
    await montar(props)
    await cargarLineaYMedio()
    await userEvent.click(botonCobrar())
  }

  it('un medio con proveedor no pide referencia', async () => {
    await prepararAlmacenConBloque()
    await montar()
    await esperarMediosDePago()

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioMercadoPago.nombre)

    expect(screen.queryByLabelText(`Referencia de ${medioMercadoPago.nombre} (fila 1)`)).not.toBeInTheDocument()
  })

  it('reserva el número, crea el cobro con él y muestra el QR sin encolar todavía la venta', async () => {
    await cobrarConQr()

    expect(await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })).toBeInTheDocument()
    expect(crearCobroLlamadas()).toHaveLength(1)
    expect(crearCobroLlamadas()[0][1]).toEqual({ idMedioPago: medioMercadoPago.id, numeroPreasignado: 500, importe: 100 })
    expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
    expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, estado: 'en_curso', idCobro: 31 })
  })

  it('aprobado: cierra el modal, encola la venta UNA vez con el número reservado y el cobro, e imprime una sola vez', async () => {
    const alEmitir = vi.fn()
    await cobrarConQr({ alEmitir })
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })

    servidor.leer.mockResolvedValue(cobroAprobado())

    expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
    expect(qrEnPantalla()).not.toBeInTheDocument()
    const almacen = crearAlmacenIndexedDb()
    const outbox = await leerOutbox(almacen)
    expect(outbox).toHaveLength(1)
    expect(outbox[0].numeroPreasignado).toBe(500)
    expect(outbox[0].solicitud.pagos).toEqual([{ idMedioPago: medioMercadoPago.id, importe: 100, referencia: null, vuelto: 0, idCobroMercadoPago: 31 }])
    expect(alEmitir).toHaveBeenCalledTimes(1)
    expect((alEmitir.mock.calls[0][0] as ComprobanteEmitido).numeroVisible).toBe('0007-00000500')
    expect((await leerBloque(almacen))?.proximo).toBe(501)
    expect(await leerReservaDeCobro(almacen)).toBeNull()
    expect(crearCobroLlamadas()).toHaveLength(1)

    const lecturas = lecturasDelCobro().length
    await new Promise((r) => setTimeout(r, 120))
    expect(lecturasDelCobro()).toHaveLength(lecturas)
    expect(alEmitir).toHaveBeenCalledTimes(1)
  })

  it('un doble click en Cobrar crea un solo cobro', async () => {
    await prepararAlmacenConBloque()
    await montar()
    await cargarLineaYMedio()

    await act(async () => {
      botonCobrar().click()
      botonCobrar().click()
    })

    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })
    expect(crearCobroLlamadas()).toHaveLength(1)
  })

  it('"Cancelar cobro" con el cobro todavía pendiente vuelve al pago, suelta la reserva y no consume el número', async () => {
    await cobrarConQr()
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar cobro' }))

    expect(await screen.findByText(/El cobro con Mercado Pago se canceló/)).toBeInTheDocument()
    expect(qrEnPantalla()).not.toBeInTheDocument()
    await waitFor(() => expect(botonCobrar()).toBeEnabled())
    expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
    expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toBeNull()
    expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)
  })

  // F1: un número apartado y nunca vendido no deja un hueco: la próxima venta lo lleva y lo declarado coincide con lo vendido.
  it('cobro cancelado y después una venta en efectivo: la venta lleva el mismo número y no queda ningún hueco', async () => {
    await cobrarConQr()
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar cobro' }))
    await screen.findByText(/El cobro con Mercado Pago se canceló/)
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await waitFor(() => expect(botonCobrar()).toBeEnabled())
    await userEvent.click(botonCobrar())

    expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
    const almacen = crearAlmacenIndexedDb()
    const vendidos = (await leerOutbox(almacen)).map((v) => v.numeroPreasignado)
    expect(vendidos).toEqual([500])
    expect(((await leerBloque(almacen))?.proximo ?? 0) - 1).toBe(Math.max(...vendidos))
  })

  // F4: la baja de la reserva en la emisión online se espera: el cajero no ve la venta terminada con la reserva todavía viva.
  it('la venta emitida online con el número del cobro consume la reserva antes de terminar: el bloque deja atrás el número', async () => {
    // Una copia local sin `proveedor` en los medios electrónicos no admite la venta local (F6): sale por el camino online con el número.
    await prepararAlmacenOffline({
      instantanea: instantaneaFixture({
        mediosDePago: [{ idMedioPago: medioMercadoPago.id, nombre: medioMercadoPago.nombre, comportamiento: 'Electronico', admiteVuelto: false, requiereReferencia: true }],
      }),
      bloque: { desde: 500, hasta: 599, proximo: 500 },
    })
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta === RUTA_COBROS) return servidor.crear(cuerpo)
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ numeroVisible: '0007-00000500' }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    servidor.leer.mockResolvedValue(cobroAprobado())
    // Lo que el almacén tiene en el instante en que la pantalla da la venta por terminada (cuando se imprime el ticket).
    const bloquesAlTerminar: ReturnType<typeof leerBloque>[] = []
    const alEmitir = vi.fn(() => {
      bloquesAlTerminar.push(leerBloque(crearAlmacenIndexedDb()))
    })
    await montar({ alEmitir })
    await cargarLineaYMedio()
    await userEvent.click(botonCobrar())

    const alertasDeVenta = () => apiPostMock.mock.calls.filter(([ruta]) => ruta === '/ventas')
    await waitFor(() => expect(alertasDeVenta()).toHaveLength(1))
    expect(alertasDeVenta()[0][1]).toMatchObject({ numeroPreasignado: 500, pagos: [{ idCobroMercadoPago: 31 }] })
    expect(await screen.findByText('Venta finalizada')).toBeInTheDocument()
    expect(alEmitir).toHaveBeenCalledTimes(1)
    expect((await bloquesAlTerminar[0])?.proximo).toBe(501)
    const almacen = crearAlmacenIndexedDb()
    expect(await leerReservaDeCobro(almacen)).toBeNull()
    expect((await leerBloque(almacen))?.proximo).toBe(501)
  })

  // F6: una copia local anterior a `proveedor` no deja vender offline con un medio electrónico hasta refrescarse.
  it('sin conexión, una copia local sin `proveedor` en los medios electrónicos no admite la venta y lo dice', async () => {
    const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      await prepararAlmacenOffline({
        instantanea: instantaneaFixture({
          mediosDePago: [{ idMedioPago: medioTarjeta.id, nombre: medioTarjeta.nombre, comportamiento: 'Electronico', admiteVuelto: false, requiereReferencia: true }],
        }),
        bloque: { desde: 500, hasta: 599, proximo: 500 },
      })
      await montar()
      await cargarLinea()
      await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioTarjeta.nombre)
      await userEvent.type(await screen.findByLabelText(`Importe de ${medioTarjeta.nombre} (fila 1)`), '100')
      await userEvent.type(await screen.findByLabelText(`Referencia de ${medioTarjeta.nombre} (fila 1)`), 'R1')
      await waitFor(() => expect(botonCobrar()).toBeEnabled())

      await userEvent.click(botonCobrar())

      expect(await screen.findByText(/anterior a los cobros con Mercado Pago/, { selector: '.alert' })).toBeInTheDocument()
      const almacen = crearAlmacenIndexedDb()
      expect(await leerOutbox(almacen)).toEqual([])
      expect((await leerBloque(almacen))?.proximo).toBe(500)
    } finally {
      sinRed.mockRestore()
    }
  })

  it('cancelar con el cliente ya pagado (la respuesta es aprobado) continúa la venta', async () => {
    servidor.cancelar.mockResolvedValue(cobroAprobado())
    await cobrarConQr()
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar cobro' }))

    expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
    const outbox = await leerOutbox(crearAlmacenIndexedDb())
    expect(outbox).toHaveLength(1)
    expect(outbox[0].solicitud.pagos?.[0]).toMatchObject({ idCobroMercadoPago: 31 })
  })

  it('vencido: vuelve al pago y el reintento crea el cobro con el MISMO número, sin consumir otro', async () => {
    const alEmitir = vi.fn()
    await cobrarConQr({ alEmitir })
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })

    servidor.leer.mockResolvedValue(cobroDeServidor({ estado: 'expirado', qrData: null }))
    expect(await screen.findByText(/venció sin pagarse/)).toBeInTheDocument()
    await waitFor(() => expect(botonCobrar()).toBeEnabled())
    expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)

    servidor.crear.mockResolvedValue(cobroDeServidor({ idCobro: 32 }))
    servidor.leer.mockResolvedValue(cobroDeServidor({ idCobro: 32 }))
    await userEvent.click(botonCobrar())
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })
    servidor.leer.mockResolvedValue(cobroAprobado({ idCobro: 32 }))

    expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
    expect(crearCobroLlamadas().map(([, cuerpo]) => (cuerpo as { numeroPreasignado: number }).numeroPreasignado)).toEqual([500, 500])
    const almacen = crearAlmacenIndexedDb()
    expect((await leerOutbox(almacen))[0].numeroPreasignado).toBe(500)
    expect((await leerBloque(almacen))?.proximo).toBe(501)
    expect(alEmitir).toHaveBeenCalledTimes(1)
  })

  it('"verificando el pago" no muestra el QR', async () => {
    servidor.crear.mockResolvedValue(cobroDeServidor({ verificandoPago: true }))
    servidor.leer.mockResolvedValue(cobroDeServidor({ verificandoPago: true }))

    await cobrarConQr()

    expect(await screen.findByText('Verificando el pago…')).toBeInTheDocument()
    expect(qrEnPantalla()).not.toBeInTheDocument()
  })

  it('un pago informado sin datos no muestra el QR ni deja cancelar', async () => {
    const informado = cobroDeServidor({ pagoInformadoSinDatos: true, verificandoPago: true, qrData: null })
    servidor.crear.mockResolvedValue(informado)
    servidor.leer.mockResolvedValue(informado)

    await cobrarConQr()

    expect(await screen.findByText(/Mercado Pago informa el pago, falta confirmarlo/)).toBeInTheDocument()
    expect(qrEnPantalla()).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancelar cobro' })).toBeDisabled()
  })

  it('un importe distinto del pedido bloquea la venta: no se encola, el cobro sigue vivo y se avisa', async () => {
    await cobrarConQr()
    await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })
    servidor.leer.mockResolvedValue(cobroAprobado({ importePagado: 90, importeDistinto: true }))

    expect(await screen.findByText(/aprobó \$\s?90,00 y la venta pide \$\s?100,00/, { selector: 'p.text-danger' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Entendido' }))

    await waitFor(() => expect(botonCobrar()).toBeEnabled())
    expect(screen.getByText(/La venta no se cerró\. El cobro aprobado se conserva: ajustá la fila de Mercado Pago a \$\s?90,00/, { selector: '.alert' })).toBeInTheDocument()
    expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
    expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, estado: 'en_curso' })
  })

  it('sin conexión muestra el aviso, no reserva ningún número y no crea el cobro', async () => {
    const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      await prepararAlmacenConBloque()
      await montar()
      await cargarLineaYMedio()

      await userEvent.click(botonCobrar())

      expect(await screen.findByText(/Mercado Pago necesita conexión/)).toBeInTheDocument()
      expect(crearCobroLlamadas()).toHaveLength(0)
      const almacen = crearAlmacenIndexedDb()
      expect((await leerBloque(almacen))?.proximo).toBe(500)
      expect(await leerReservaDeCobro(almacen)).toBeNull()
    } finally {
      sinRed.mockRestore()
    }
  })

  it('dos filas con Mercado Pago se rechazan antes de reservar o crear nada', async () => {
    await prepararAlmacenConBloque()
    await montar()
    await cargarLineaYMedio(medioMercadoPago.nombre, '40', false)
    await userEvent.click(screen.getByRole('button', { name: /Agregar medio de pago/ }))
    await userEvent.selectOptions(screen.getAllByLabelText('Medio de pago')[1], medioMercadoPago.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioMercadoPago.nombre} (fila 2)`), '60')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    await userEvent.click(botonCobrar())

    expect(await screen.findByText(/Una venta admite un solo cobro con Mercado Pago/)).toBeInTheDocument()
    expect(crearCobroLlamadas()).toHaveLength(0)
    expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)
  })

  it('una venta mixta cobra con QR solo la fila de Mercado Pago y deja la otra como siempre', async () => {
    servidor.crear.mockResolvedValue(cobroDeServidor({ importe: 60 }))
    servidor.leer.mockResolvedValue(cobroAprobado({ importe: 60, importePagado: 60 }))
    await prepararAlmacenConBloque()
    await montar()
    await cargarLineaYMedio(medioEfectivo.nombre, '40', false)
    await userEvent.click(screen.getByRole('button', { name: /Agregar medio de pago/ }))
    await userEvent.selectOptions(screen.getAllByLabelText('Medio de pago')[1], medioMercadoPago.nombre)
    await userEvent.type(await screen.findByLabelText(`Importe de ${medioMercadoPago.nombre} (fila 2)`), '60')
    await waitFor(() => expect(botonCobrar()).toBeEnabled())

    await userEvent.click(botonCobrar())

    expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
    expect(crearCobroLlamadas()[0][1]).toMatchObject({ importe: 60 })
    const [pagoEfectivo, pagoQr] = (await leerOutbox(crearAlmacenIndexedDb()))[0].solicitud.pagos ?? []
    expect(pagoEfectivo).toEqual({ idMedioPago: medioEfectivo.id, importe: 40, referencia: null, vuelto: 0 })
    expect(pagoQr).toMatchObject({ idMedioPago: medioMercadoPago.id, importe: 60, idCobroMercadoPago: 31 })
  })

  // E5: sin poder crear el cobro (sin red, o Mercado Pago no responde) el cajero aprueba a mano; la venta va SOLO por la cola con el pago
  // sin verificar, sin cobro ni número apartado, y el ticket lo dice.
  describe('aprobación manual sin verificar (E5)', () => {
    const botonOfrecido = () => screen.queryByRole('button', { name: 'Aprobar a mano (sin verificar)' })
    const dialogoDeAprobacion = () => screen.findByRole('alertdialog', { name: 'Aprobar a mano (sin verificar)' })

    async function cobrarSinRed(props: ComponentProps<typeof Pos> = {}) {
      await prepararAlmacenConBloque()
      await montar(props)
      await cargarLineaYMedio()
      await userEvent.click(botonCobrar())
    }

    async function confirmarLaAprobacionManual(referencia?: string) {
      await userEvent.click(await screen.findByRole('button', { name: 'Aprobar a mano (sin verificar)' }))
      const dialogo = await dialogoDeAprobacion()
      if (referencia !== undefined) await userEvent.type(within(dialogo).getByLabelText('Número de operación (opcional)'), referencia)
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Aprobar a mano' }))
    }

    it('sin conexión ofrece aprobar a mano; confirmar encola la venta UNA vez con el pago sin verificar, sin cobro y sin apartar el número', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        const alEmitir = vi.fn()
        await cobrarSinRed({ alEmitir })
        expect(await screen.findByText(/Mercado Pago necesita conexión/)).toBeInTheDocument()

        await confirmarLaAprobacionManual('OP-55')

        expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
        const almacen = crearAlmacenIndexedDb()
        const outbox = await leerOutbox(almacen)
        expect(outbox).toHaveLength(1)
        expect(outbox[0].solicitud.pagos).toEqual([
          { idMedioPago: medioMercadoPago.id, importe: 100, referencia: 'OP-55', vuelto: 0, aprobacionManualSinVerificar: true },
        ])
        expect(outbox[0].solicitud.pagos?.[0]).not.toHaveProperty('idCobroMercadoPago')
        expect(outbox[0].numeroPreasignado).toBe(500)
        expect(crearCobroLlamadas()).toHaveLength(0)
        expect(await leerReservaDeCobro(almacen)).toBeNull()
        expect((await leerBloque(almacen))?.proximo).toBe(501)
        expect(alEmitir).toHaveBeenCalledTimes(1)
        expect(alEmitir.mock.calls[0][0].pagos).toEqual([
          { idMedioPago: medioMercadoPago.id, importe: 100, referencia: 'OP-55', vuelto: 0, verificacionMercadoPago: 'sin_verificar' },
        ])
      } finally {
        sinRed.mockRestore()
      }
    })

    it('el número de operación es opcional: vacío viaja como null', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await cobrarSinRed()
        await confirmarLaAprobacionManual()

        expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
        expect((await leerOutbox(crearAlmacenIndexedDb()))[0].solicitud.pagos?.[0]).toMatchObject({ referencia: null, aprobacionManualSinVerificar: true })
      } finally {
        sinRed.mockRestore()
      }
    })

    it('el diálogo avisa que el pago no está verificado y "Volver" no encola nada', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await cobrarSinRed()
        await userEvent.click(await screen.findByRole('button', { name: 'Aprobar a mano (sin verificar)' }))

        const dialogo = await dialogoDeAprobacion()
        expect(within(dialogo).getByText(/sin que Mercado Pago lo confirme/)).toBeInTheDocument()
        expect(within(dialogo).getByText(/sin verificar/, { selector: 'strong' })).toBeInTheDocument()
        await userEvent.click(within(dialogo).getByRole('button', { name: 'Volver' }))

        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
        expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
        expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)
        expect(botonOfrecido()).toBeInTheDocument()
      } finally {
        sinRed.mockRestore()
      }
    })

    it('con Mercado Pago no disponible al crear el cobro ofrece aprobar a mano y la venta sale por la cola', async () => {
      servidor.crear.mockRejectedValue(new ErrorApi(503, 'mercadopago_no_disponible', 'x'))
      await cobrarSinRed()
      expect(await screen.findByText(/Mercado Pago no responde en este momento/)).toBeInTheDocument()
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toBeNull()

      await confirmarLaAprobacionManual('OP-1')

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox).toHaveLength(1)
      expect(outbox[0].solicitud.pagos?.[0]).toMatchObject({ referencia: 'OP-1', aprobacionManualSinVerificar: true })
      // Con red, la cola envía la venta con el MISMO número y el pago sin verificar, sin cobro.
      await waitFor(() => expect(apiPostMock.mock.calls.filter(([ruta]) => ruta === '/ventas')).toHaveLength(1))
      const enviada = apiPostMock.mock.calls.find(([ruta]) => ruta === '/ventas')?.[1] as { numeroPreasignado: number; pagos: object[] }
      expect(enviada.numeroPreasignado).toBe(500)
      expect(enviada.pagos).toEqual([{ idMedioPago: medioMercadoPago.id, importe: 100, referencia: 'OP-1', vuelto: 0, aprobacionManualSinVerificar: true }])
      expect(crearCobroLlamadas()).toHaveLength(1)
    })

    it('un rechazo que no es de disponibilidad (caja sin registrar) no ofrece aprobar a mano', async () => {
      servidor.crear.mockRejectedValue(new ErrorApi(409, 'mercadopago_caja_no_registrada', 'x'))

      await cobrarSinRed()

      expect(await screen.findByText(/caja de Mercado Pago/, { selector: '.alert' })).toBeInTheDocument()
      expect(botonOfrecido()).not.toBeInTheDocument()
    })

    it('un cobro que se cancela o vence no ofrece aprobar a mano', async () => {
      await cobrarSinRed()
      await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })
      servidor.leer.mockResolvedValue(cobroDeServidor({ estado: 'expirado', qrData: null }))

      expect(await screen.findByText(/venció sin pagarse/)).toBeInTheDocument()

      expect(botonOfrecido()).not.toBeInTheDocument()
    })

    it('con un cobro vivo en el dispositivo no se ofrece aprobar a mano', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await prepararAlmacenConBloque()
        await guardarReservaDeCobro(crearAlmacenIndexedDb(), {
          idPuntoVenta: 7,
          numero: 500,
          estado: 'en_curso',
          idCobro: 31,
          idMedioPago: medioMercadoPago.id,
          importe: 100,
          creadoEn: '2026-11-01T12:00:00.000Z',
        })
        await montar()
        await cargarLineaYMedio()

        await userEvent.click(botonCobrar())

        expect(await screen.findByText(/Mercado Pago necesita conexión/)).toBeInTheDocument()
        expect(botonOfrecido()).not.toBeInTheDocument()
        expect(screen.queryByText(/aprobalo a mano/)).not.toBeInTheDocument()
      } finally {
        sinRed.mockRestore()
      }
    })

    it('si aparece un cobro vivo después de ofrecerlo, confirmar no aprueba nada y lo explica', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await cobrarSinRed()
        await screen.findByRole('button', { name: 'Aprobar a mano (sin verificar)' })
        await guardarReservaDeCobro(crearAlmacenIndexedDb(), {
          idPuntoVenta: 7,
          numero: 500,
          estado: 'en_curso',
          idCobro: 31,
          idMedioPago: medioMercadoPago.id,
          importe: 100,
          creadoEn: '2026-11-01T12:00:00.000Z',
        })

        await confirmarLaAprobacionManual('OP-9')

        expect(await screen.findByText(/Hay un cobro de Mercado Pago sin resolver en este dispositivo/, { selector: '.alert' })).toBeInTheDocument()
        expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
        expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, idCobro: 31 })
      } finally {
        sinRed.mockRestore()
      }
    })

    it('si el cajero cambia el importe con el diálogo abierto, confirmar no encola nada y lo explica', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await cobrarSinRed()
        await userEvent.click(await screen.findByRole('button', { name: 'Aprobar a mano (sin verificar)' }))
        const dialogo = await dialogoDeAprobacion()

        fireEvent.change(screen.getByLabelText(`Importe de ${medioMercadoPago.nombre} (fila 1)`), { target: { value: '30' } })
        await userEvent.click(within(dialogo).getByRole('button', { name: 'Aprobar a mano' }))

        expect(await screen.findByText(MENSAJE_PAGOS_CAMBIARON_AL_APROBAR_A_MANO, { selector: '.alert' })).toBeInTheDocument()
        expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
        expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)
        expect(botonOfrecido()).not.toBeInTheDocument()
      } finally {
        sinRed.mockRestore()
      }
    })

    it('sin cambios en las filas, confirmar encola el importe que mostró el diálogo', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await cobrarSinRed()
        await userEvent.click(await screen.findByRole('button', { name: 'Aprobar a mano (sin verificar)' }))
        const dialogo = await dialogoDeAprobacion()
        expect(within(dialogo).getByText(/Vas a dar por pagados/)).toHaveTextContent('100')

        await userEvent.click(within(dialogo).getByRole('button', { name: 'Aprobar a mano' }))

        expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
        expect((await leerOutbox(crearAlmacenIndexedDb()))[0].solicitud.pagos?.[0]).toMatchObject({ importe: 100 })
      } finally {
        sinRed.mockRestore()
      }
    })

    it('cambiar las filas de pago apaga la oferta', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await cobrarSinRed()
        await screen.findByRole('button', { name: 'Aprobar a mano (sin verificar)' })

        await userEvent.type(screen.getByLabelText(`Importe de ${medioMercadoPago.nombre} (fila 1)`), '0')

        await waitFor(() => expect(botonOfrecido()).not.toBeInTheDocument())
      } finally {
        sinRed.mockRestore()
      }
    })

    it('una venta mixta aprobada a mano solo marca la fila de Mercado Pago', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await prepararAlmacenConBloque()
        await montar()
        await cargarLineaYMedio(medioEfectivo.nombre, '40', false)
        await userEvent.click(screen.getByRole('button', { name: /Agregar medio de pago/ }))
        await userEvent.selectOptions(screen.getAllByLabelText('Medio de pago')[1], medioMercadoPago.nombre)
        await userEvent.type(await screen.findByLabelText(`Importe de ${medioMercadoPago.nombre} (fila 2)`), '60')
        await waitFor(() => expect(botonCobrar()).toBeEnabled())
        await userEvent.click(botonCobrar())

        await confirmarLaAprobacionManual()

        expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
        const [pagoEfectivo, pagoMp] = (await leerOutbox(crearAlmacenIndexedDb()))[0].solicitud.pagos ?? []
        expect(pagoEfectivo).toEqual({ idMedioPago: medioEfectivo.id, importe: 40, referencia: null, vuelto: 0 })
        expect(pagoMp).toMatchObject({ idMedioPago: medioMercadoPago.id, importe: 60, aprobacionManualSinVerificar: true })
      } finally {
        sinRed.mockRestore()
      }
    })

    it('si la cola no puede guardar la venta (sin números) no se aprueba a mano ni se manda por el camino online', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await prepararAlmacenOffline({ bloque: { desde: 500, hasta: 500, proximo: 501 } })
        await montar()
        await cargarLineaYMedio()
        await userEvent.click(botonCobrar())

        await confirmarLaAprobacionManual()

        expect(await screen.findByText(/No quedan números reservados para vender sin conexión/, { selector: '.alert' })).toBeInTheDocument()
        expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
        expect(apiPostMock.mock.calls.filter(([ruta]) => ruta === '/ventas')).toHaveLength(0)
      } finally {
        sinRed.mockRestore()
      }
    })
  })

  describe('al recargar con un cobro vivo', () => {
    async function recargarConCobroVivo() {
      await prepararAlmacenConBloque()
      await guardarReservaDeCobro(crearAlmacenIndexedDb(), {
        idPuntoVenta: 7,
        numero: 500,
        estado: 'en_curso',
        idCobro: 31,
        idMedioPago: medioMercadoPago.id,
        importe: 100,
        creadoEn: '2026-11-01T12:00:00.000Z',
      })
      await montar()
    }

    it('ofrece retomar o cancelar, y retomar vuelve a mostrar el QR', async () => {
      await recargarConCobroVivo()

      expect(await screen.findByText(/Quedó un cobro de Mercado Pago sin cerrar por \$\s?100,00/)).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Retomar cobro' }))

      expect(await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })).toBeInTheDocument()
      expect(crearCobroLlamadas()).toHaveLength(0)
    })

    it('cancelar el cobro vivo lo cierra, suelta la reserva sin consumir el número y avisa', async () => {
      await recargarConCobroVivo()
      await userEvent.click(await screen.findByRole('button', { name: 'Cancelar cobro' }))

      expect(await screen.findByText(/El cobro con Mercado Pago se canceló/, { selector: '.alert' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Retomar cobro' })).not.toBeInTheDocument()
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toBeNull()
      expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)
    })

    // R1a: la reserva solo frena a la venta LOCAL (tomaría su número); una venta común por el camino online lleva el número del servidor.
    it('una venta común (efectivo) no se bloquea con un cobro vivo: sale online con el número del servidor y la reserva queda intacta', async () => {
      apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
        if (ruta === RUTA_COBROS) return servidor.crear(cuerpo)
        if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ numeroVisible: '0007-00000999' }))
        return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      })
      await recargarConCobroVivo()
      await screen.findByRole('button', { name: 'Retomar cobro' })

      await cargarLineaYMedio(medioEfectivo.nombre)
      await userEvent.click(botonCobrar())

      expect(await screen.findByText('Venta finalizada')).toBeInTheDocument()
      const ventas = apiPostMock.mock.calls.filter(([ruta]) => ruta === '/ventas')
      expect(ventas).toHaveLength(1)
      expect((ventas[0][1] as { numeroPreasignado?: number }).numeroPreasignado).toBeUndefined()
      const almacen = crearAlmacenIndexedDb()
      expect(await leerOutbox(almacen)).toEqual([])
      expect((await leerBloque(almacen))?.proximo).toBe(500)
      expect(await leerReservaDeCobro(almacen)).toMatchObject({ numero: 500, idCobro: 31 })
    })

    it('sin conexión, la venta local que tomaría el número del cobro se bloquea con un aviso y no toma el número', async () => {
      const sinRed = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        await recargarConCobroVivo()
        await screen.findByRole('button', { name: 'Retomar cobro' })

        await cargarLineaYMedio(medioEfectivo.nombre)
        await userEvent.click(botonCobrar())

        expect(await screen.findByText(/Hay un cobro de Mercado Pago en curso: retomalo o cancelalo/, { selector: '.alert' })).toBeInTheDocument()
        expect(apiPostMock.mock.calls.filter(([ruta]) => ruta === '/ventas')).toHaveLength(0)
        const almacen = crearAlmacenIndexedDb()
        expect(await leerOutbox(almacen)).toEqual([])
        expect((await leerBloque(almacen))?.proximo).toBe(500)
      } finally {
        sinRed.mockRestore()
      }
    })

    // R2: una reserva vieja de un cobro que una venta ya usó se sana sola al montar, sin mostrar nada.
    it('con conexión, si el servidor dice que una venta ya usó el cobro, la reserva se sana al montar: sin aviso y el bloque deja atrás el número', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado({ usadoEnVenta: true }))
      await recargarConCobroVivo()

      const almacen = crearAlmacenIndexedDb()
      await waitFor(async () => expect(await leerReservaDeCobro(almacen)).toBeNull())
      expect((await leerBloque(almacen))?.proximo).toBe(501)
      expect(screen.queryByRole('button', { name: 'Retomar cobro' })).not.toBeInTheDocument()
      expect(screen.queryByText(/Cargá la venta/)).not.toBeInTheDocument()
    })

    it('"Retomar cobro" consulta el cobro primero: si la venta ya se registró, consume el número y no muestra el QR ni pide cargar la venta', async () => {
      await recargarConCobroVivo()
      await screen.findByRole('button', { name: 'Retomar cobro' })
      servidor.leer.mockResolvedValue(cobroAprobado({ usadoEnVenta: true }))

      await userEvent.click(screen.getByRole('button', { name: 'Retomar cobro' }))

      const almacen = crearAlmacenIndexedDb()
      await waitFor(async () => expect(await leerReservaDeCobro(almacen)).toBeNull())
      expect((await leerBloque(almacen))?.proximo).toBe(501)
      expect(screen.queryByRole('button', { name: 'Retomar cobro' })).not.toBeInTheDocument()
      expect(qrEnPantalla()).not.toBeInTheDocument()
      expect(screen.queryByText(/Cargá la venta/)).not.toBeInTheDocument()
    })

    // R1b: un cobro aprobado sin venta tiene una salida explícita que libera la caja sin dejar un hueco.
    it('"Apartar cobro y liberar la caja" del aviso: confirma, mueve el cobro a la lista, libera la caja y la próxima venta lleva el mismo número', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()

      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))
      const dialogo = await screen.findByRole('alertdialog', { name: 'Apartar el cobro y liberar la caja' })
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Apartar cobro' }))

      expect(await screen.findByText(/Cobros de Mercado Pago sin venta/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Retomar cobro' })).not.toBeInTheDocument()
      const almacen = crearAlmacenIndexedDb()
      expect(await leerReservaDeCobro(almacen)).toBeNull()
      expect((await leerBloque(almacen))?.proximo).toBe(500)
      expect(await leerCobrosSinVenta(almacen)).toMatchObject([{ idCobro: 31, numero: 500, idPuntoVenta: 7, idMedioPago: medioMercadoPago.id, importe: 100, importePagado: 100 }])

      await cargarLineaYMedio(medioEfectivo.nombre)
      await userEvent.click(botonCobrar())
      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect((await leerOutbox(almacen)).map((v) => v.numeroPreasignado)).toEqual([500])
    })

    it('la lista de cobros sin venta sobrevive a una recarga y muestra importe y cobro', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()
      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))
      await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Apartar el cobro y liberar la caja' })).getByRole('button', { name: 'Apartar cobro' }))
      await screen.findByText(/Cobros de Mercado Pago sin venta/)

      cleanup()
      await montar()

      expect(await screen.findByText(/Cobros de Mercado Pago sin venta/)).toBeInTheDocument()
      expect(screen.getByText(/cobro 31/)).toBeInTheDocument()
      expect(screen.getByText(/necesitan a un supervisor/)).toBeInTheDocument()
    })

    it('si el cajero se arrepiente en la confirmación, el cobro sigue como estaba', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()
      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))
      await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Apartar el cobro y liberar la caja' })).getByRole('button', { name: 'Volver' }))

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, idCobro: 31 })
      expect(await leerCobrosSinVenta(crearAlmacenIndexedDb())).toEqual([])
    })

    it('un cobro todavía pendiente no se aparta: se avisa que se retome o cancele', async () => {
      await recargarConCobroVivo()

      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))

      expect(await screen.findByText(/El cobro sigue pendiente: retomalo o cancelalo/)).toBeInTheDocument()
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, idCobro: 31 })
      expect(await leerCobrosSinVenta(crearAlmacenIndexedDb())).toEqual([])
    })

    // E3-T3b: el apartado avisa primero al servidor y, si no puede, queda pendiente de sincronizar y bloquea el cierre y los cobros con Mercado Pago.
    it('apartar avisa al servidor y la entrada queda sincronizada (sin marca de pendiente)', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()

      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))
      await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Apartar el cobro y liberar la caja' })).getByRole('button', { name: 'Apartar cobro' }))

      expect(await screen.findByText(/quedó apartado y la caja puede vender\. Un supervisor lo resuelve/)).toBeInTheDocument()
      expect(apiPostMock.mock.calls.filter(([ruta]) => ruta === `${RUTA_COBROS}31/apartar`)).toHaveLength(1)
      const [entrada] = await leerCobrosSinVenta(crearAlmacenIndexedDb())
      expect(entrada.sincronizadoEn).toEqual(expect.any(String))
      expect(screen.queryByText(/pendiente de sincronizar/)).not.toBeInTheDocument()
    })

    it('sin poder avisar al servidor el apartado queda pendiente: la caja vende, pero no cierra el turno ni cobra con Mercado Pago hasta sincronizar', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      servidor.apartar.mockRejectedValue(new ErrorDeRed(new TypeError('Failed to fetch')))
      await recargarConCobroVivo()

      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))
      await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Apartar el cobro y liberar la caja' })).getByRole('button', { name: 'Apartar cobro' }))

      expect(await screen.findByText(/Mercado Pago todavía no lo registró como sin venta/)).toBeInTheDocument()
      expect(await screen.findByText(/pendiente de sincronizar/)).toBeInTheDocument()
      const almacen = crearAlmacenIndexedDb()
      expect(await leerReservaDeCobro(almacen)).toBeNull()
      expect((await leerCobrosSinVenta(almacen))[0].sincronizadoEn).toBeUndefined()

      await userEvent.click(await botonCerrarCajaHabilitado())
      expect(await screen.findByText(/No se puede cerrar la caja: hay 1 cobro de Mercado Pago apartado sin sincronizar/)).toBeInTheDocument()
      expect(screen.queryByText(`Cierre de turno ${turnoAbiertoFixture().id}`)).not.toBeInTheDocument()

      await cargarLineaYMedio()
      await userEvent.click(botonCobrar())
      expect(await screen.findByText(/Hay cobros de Mercado Pago apartados que todavía no se avisaron al servidor/, { selector: '.alert' })).toBeInTheDocument()
      expect(crearCobroLlamadas()).toHaveLength(0)

      servidor.apartar.mockResolvedValue(cobroDeServidor({ estado: 'sin_venta', qrData: null, importePagado: 100 }))
      await userEvent.click(botonCobrar())
      expect(await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })).toBeInTheDocument()
      expect(crearCobroLlamadas()).toHaveLength(1)
      expect((await leerCobrosSinVenta(almacen))[0].sincronizadoEn).toEqual(expect.any(String))
    })

    it('un importe distinto detiene la venta con la salida "Apartar cobro y liberar la caja"', async () => {
      await prepararAlmacenConBloque()
      await montar()
      await cargarLineaYMedio()
      await userEvent.click(botonCobrar())
      await screen.findByRole('img', { name: 'Código QR de Mercado Pago' })
      servidor.leer.mockResolvedValue(cobroAprobado({ importePagado: 90, importeDistinto: true }))
      await userEvent.click(await screen.findByRole('button', { name: 'Entendido' }))

      await userEvent.click(await screen.findByRole('button', { name: 'Apartar cobro y liberar la caja' }))
      await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Apartar el cobro y liberar la caja' })).getByRole('button', { name: 'Apartar cobro' }))

      expect(await screen.findByText(/quedó apartado y la caja puede vender/)).toBeInTheDocument()
      const almacen = crearAlmacenIndexedDb()
      expect(await leerReservaDeCobro(almacen)).toBeNull()
      expect(await leerCobrosSinVenta(almacen)).toMatchObject([{ idCobro: 31, numero: 500, importe: 100, importePagado: 90 }])
      expect((await leerBloque(almacen))?.proximo).toBe(500)
    })

    it('un cobro que ya se aprobó mientras tanto se retoma sin carrito: queda vivo para la próxima venta del mismo importe', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()

      await userEvent.click(await screen.findByRole('button', { name: 'Retomar cobro' }))

      expect(await screen.findByText(/quedó aprobado\. Cargá la venta y cobrala con Mercado Pago/)).toBeInTheDocument()
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, estado: 'en_curso' })
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
    })

    it('la venta siguiente por el mismo importe usa el cobro aprobado y su número, sin crear otro cobro', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()
      await userEvent.click(await screen.findByRole('button', { name: 'Retomar cobro' }))
      await screen.findByText(/quedó aprobado/)

      await cargarLineaYMedio()
      await userEvent.click(botonCobrar())

      // F7: reutilizar un cobro aprobado exige confirmarlo, con lo que se cobró a la vista.
      const dialogo = await screen.findByRole('alertdialog', { name: 'Cobro de Mercado Pago aprobado' })
      expect(within(dialogo).getByText(/Mercado Pago ya aprobó \$\s?100,00/)).toBeInTheDocument()
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
      await userEvent.click(within(dialogo).getByRole('button', { name: 'Usar este cobro' }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      expect(crearCobroLlamadas()).toHaveLength(0)
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox[0].numeroPreasignado).toBe(500)
      expect(outbox[0].solicitud.pagos?.[0]).toMatchObject({ idCobroMercadoPago: 31 })
      // F5: usada la reserva, el aviso de retomar ya no existe.
      expect(screen.queryByRole('button', { name: 'Retomar cobro' })).not.toBeInTheDocument()
    })

    it('si el cajero no confirma el reuso, no se encola nada y el cobro aprobado se conserva', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado())
      await recargarConCobroVivo()
      await userEvent.click(await screen.findByRole('button', { name: 'Retomar cobro' }))
      await screen.findByText(/quedó aprobado/)

      await cargarLineaYMedio()
      await userEvent.click(botonCobrar())
      const dialogo = await screen.findByRole('alertdialog', { name: 'Cobro de Mercado Pago aprobado' })
      await userEvent.click(within(dialogo).getByRole('button', { name: 'No usarlo' }))

      expect(await screen.findByText(/No se usó el cobro aprobado/, { selector: '.alert' })).toBeInTheDocument()
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, estado: 'en_curso' })
    })

    // F7: un rechazo definitivo después de aprobado (límite de crédito) no pierde el cobro y dice qué hacer.
    it('un importe distinto ya aprobado pide ajustar la fila al importe cobrado', async () => {
      servidor.leer.mockResolvedValue(cobroAprobado({ importePagado: 90, importeDistinto: true }))
      await recargarConCobroVivo()
      await userEvent.click(await screen.findByRole('button', { name: 'Retomar cobro' }))
      await userEvent.click(await screen.findByRole('button', { name: 'Entendido' }))

      await cargarLineaYMedio()
      await userEvent.click(botonCobrar())

      expect(await screen.findByText(/ajustá la fila de Mercado Pago a \$\s?90,00/, { selector: '.alert' })).toBeInTheDocument()
      expect(screen.queryByRole('alertdialog', { name: 'Cobro de Mercado Pago aprobado' })).not.toBeInTheDocument()
    })
  })

  describe('con la terminal Point', () => {
    const medioPoint = medioFixture({
      id: 5,
      nombre: 'Mercado Pago Point',
      comportamiento: 'Electronico',
      admiteVuelto: false,
      requiereReferencia: true,
      proveedor: 'mercadopago_point',
    })
    const TERMINAL = 'PAX_A910__SMARTPOS1234567890'

    const cobroPoint = (sobrescribir: Partial<CobroMercadoPago> = {}) =>
      cobroDeServidor({ tipo: 'point', idTerminal: TERMINAL, qrData: null, ...sobrescribir })

    beforeEach(() => {
      servidor.crear.mockReset().mockResolvedValue(cobroPoint())
      servidor.leer.mockReset().mockResolvedValue(cobroPoint())
      mockearApiGet((ruta) => {
        if (ruta === '/catalogos/medios-pago') return Promise.resolve<MedioPagoListado[]>([medioEfectivo, medioTarjeta, medioMercadoPago, medioPoint])
        if (ruta.startsWith(RUTA_COBROS)) return servidor.leer()
        return undefined
      })
    })

    async function cobrarConPoint(props: ComponentProps<typeof Pos> = {}) {
      await prepararAlmacenConBloque()
      await montar(props)
      await cargarLineaYMedio(medioPoint.nombre)
      await userEvent.click(botonCobrar())
    }

    it('un medio Point no pide referencia, crea el cobro con él y muestra la terminal sin QR ni "Imprimir QR"', async () => {
      await cobrarConPoint()

      expect(await screen.findByText(`Cobrando en la terminal ${TERMINAL}…`)).toBeInTheDocument()
      expect(crearCobroLlamadas()[0][1]).toEqual({ idMedioPago: medioPoint.id, numeroPreasignado: 500, importe: 100 })
      expect(qrEnPantalla()).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Imprimir QR' })).not.toBeInTheDocument()
      expect(screen.queryByLabelText(`Referencia de ${medioPoint.nombre} (fila 1)`)).not.toBeInTheDocument()
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toMatchObject({ numero: 500, estado: 'en_curso', idCobro: 31 })
    })

    it('"revisar la terminal" cambia el texto del modal', async () => {
      servidor.leer.mockResolvedValue(cobroPoint({ revisarTerminal: true }))
      await cobrarConPoint()

      expect(await screen.findByText('Revisá el resultado en la terminal.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Cancelar cobro' })).toBeDisabled()
    })

    it('aprobado en la terminal: encola la venta una vez con el número reservado y el cobro', async () => {
      const alEmitir = vi.fn()
      await cobrarConPoint({ alEmitir })
      await screen.findByText(`Cobrando en la terminal ${TERMINAL}…`)

      servidor.leer.mockResolvedValue(cobroPoint({ estado: 'aprobado', importePagado: 100 }))

      expect(await screen.findByText('Guardada en este dispositivo')).toBeInTheDocument()
      const outbox = await leerOutbox(crearAlmacenIndexedDb())
      expect(outbox).toHaveLength(1)
      expect(outbox[0].numeroPreasignado).toBe(500)
      expect(outbox[0].solicitud.pagos).toEqual([{ idMedioPago: medioPoint.id, importe: 100, referencia: null, vuelto: 0, idCobroMercadoPago: 31 }])
      expect(alEmitir).toHaveBeenCalledTimes(1)
    })

    it('rechazado en la terminal: vuelve al pago con el motivo, no consume el número y el reintento usa el mismo', async () => {
      await cobrarConPoint()
      await screen.findByText(`Cobrando en la terminal ${TERMINAL}…`)

      servidor.leer.mockResolvedValue(cobroPoint({ estado: 'fallido' }))

      expect(await screen.findByText('El pago fue rechazado en la terminal: probá de nuevo u otro medio.')).toBeInTheDocument()
      await waitFor(() => expect(botonCobrar()).toBeEnabled())
      expect(await leerOutbox(crearAlmacenIndexedDb())).toEqual([])
      expect(await leerReservaDeCobro(crearAlmacenIndexedDb())).toBeNull()
      expect((await leerBloque(crearAlmacenIndexedDb()))?.proximo).toBe(500)

      servidor.crear.mockResolvedValue(cobroPoint({ idCobro: 32 }))
      servidor.leer.mockResolvedValue(cobroPoint({ idCobro: 32 }))
      await userEvent.click(botonCobrar())

      await screen.findByText(`Cobrando en la terminal ${TERMINAL}…`)
      expect(crearCobroLlamadas().map(([, cuerpo]) => (cuerpo as { numeroPreasignado: number }).numeroPreasignado)).toEqual([500, 500])
    })
  })
})

describe('Pos — excedente como pago a cuenta del cliente', () => {
  const OPCION = /queda como pago a cuenta del cliente/

  /** Coca Cola de $ 100 en el carrito, el cliente elegido y una fila del medio con el importe tipeado (pisa la propuesta). */
  async function cargarPago(medio: MedioPagoListado, importe: string, cliente: 'cuenta' | 'consumidorFinal') {
    renderPos()
    await esperarAlConsumidorFinal()
    if (cliente === 'cuenta') {
      await buscarYElegirCliente('perez', /Juan Pérez/)
      // La opción de cuenta corriente solo aparece con el cliente identificado ya aplicado al panel.
      await screen.findByRole('option', { name: medioCuentaCorriente.nombre })
    }
    await userEvent.type(screen.getByLabelText('Código escaneado'), '7790001234567')
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText('Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
    await screen.findByRole('option', { name: medio.nombre })
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medio.nombre)
    if (medio.requiereReferencia) await userEvent.type(await screen.findByLabelText(`Referencia de ${medio.nombre} (fila 1)`), 'OP-1')
    const campo = await screen.findByLabelText(`Importe de ${medio.nombre} (fila 1)`)
    await userEvent.clear(campo)
    await userEvent.type(campo, importe)
  }

  function solicitudDeVenta() {
    const llamada = apiPostMock.mock.calls.find((c) => c[0] === '/ventas')
    return llamada?.[1] as { pagos: { idMedioPago: number; importe: number; vuelto: number }[]; excedenteComoPagoACuenta?: boolean }
  }

  it('un medio sin vuelto por encima del total con un cliente con cuenta propone la opción tildada y la venta la manda', async () => {
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        return Promise.resolve(
          resolucion([{ idArticulo: 1, idListaPrecio: 1, precioOriginal: 100, precioFinal: 100, descuentoUnitario: 0, aplicadas: [] }]),
        )
      }
      if (ruta === '/ventas') {
        return Promise.resolve(comprobanteEmitidoFixture({ pagoACuenta: { id: 901, numeroVisible: '0001-00000901', importe: 50 } }))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    await cargarPago(medioTarjeta, '150', 'cuenta')

    const opcion = await screen.findByRole('checkbox', { name: OPCION })
    expect(opcion).toBeChecked()
    expect(screen.getByText('La diferencia ($ 50,00) queda como pago a cuenta del cliente')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'F9' })
    const dialogo = await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })
    expect(within(dialogo).getByText('A cuenta del cliente: $ 50,00')).toBeInTheDocument()
    await userEvent.click(within(dialogo).getByRole('button', { name: /Finalizar/ }))

    await waitFor(() => expect(solicitudDeVenta()).toBeDefined())
    expect(solicitudDeVenta().excedenteComoPagoACuenta).toBe(true)
    expect(solicitudDeVenta().pagos).toEqual([{ idMedioPago: medioTarjeta.id, importe: 150, referencia: 'OP-1', vuelto: 0 }])
    expect(await screen.findByText('A cuenta del cliente: $ 50,00 (recibo 0001-00000901)')).toBeInTheDocument()
  })

  it('destildada la opción vuelve la regla estricta: lo cobrado de más se rechaza y Cobrar queda deshabilitado', async () => {
    await cargarPago(medioTarjeta, '150', 'cuenta')

    await userEvent.click(await screen.findByRole('checkbox', { name: OPCION }))

    expect(screen.getByRole('checkbox', { name: OPCION })).not.toBeChecked()
    expect(await screen.findByText('El importe de Tarjeta supera el total de la venta.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })

  it('con efectivo el excedente es vuelto: la opción aparece sin tildar y tildarla manda la diferencia a cuenta sin vuelto', async () => {
    await cargarPago(medioEfectivo, '150', 'cuenta')

    const opcion = await screen.findByRole('checkbox', { name: OPCION })
    expect(opcion).not.toBeChecked()
    await userEvent.click(opcion)

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(solicitudDeVenta()).toBeDefined())
    expect(solicitudDeVenta().excedenteComoPagoACuenta).toBe(true)
    expect(solicitudDeVenta().pagos).toEqual([{ idMedioPago: medioEfectivo.id, importe: 150, referencia: null, vuelto: 0 }])
  })

  it('sin tildar, el efectivo de más se cobra con su vuelto y la venta no manda la opción', async () => {
    await cargarPago(medioEfectivo, '150', 'cuenta')
    await screen.findByRole('checkbox', { name: OPCION })

    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))

    await waitFor(() => expect(solicitudDeVenta()).toBeDefined())
    expect(solicitudDeVenta()).not.toHaveProperty('excedenteComoPagoACuenta')
    expect(solicitudDeVenta().pagos).toEqual([{ idMedioPago: medioEfectivo.id, importe: 150, referencia: null, vuelto: 50 }])
  })

  it('con el Consumidor Final la opción nunca aparece y rige la regla estricta', async () => {
    await cargarPago(medioTarjeta, '150', 'consumidorFinal')

    expect(await screen.findByText('El importe de Tarjeta supera el total de la venta.')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: OPCION })).not.toBeInTheDocument()
  })
})

describe('Pos — devolución (entrada y emisión)', () => {
  const ticketDevolvible = {
    id: 77,
    numero: 12,
    numeroVisible: '0007-00000012',
    fecha: '2026-08-04T15:30:00Z',
    idPuntoVenta: 7,
    idCliente: 1,
    nombreCliente: 'Consumidor Final',
    total: 500,
    devolvible: true,
    motivo: null,
    lineas: [
      {
        idArticulo: 1,
        descripcion: 'Coca Cola 1L',
        codigoBarra: '7790001234567',
        importe: null,
        cantidadVendida: 5,
        cantidadDevuelta: 0,
        cantidadDevolvible: 5,
        importeUnitario: 100,
        importeDeLoRestante: 500,
      },
    ],
  }

  function mockearDevolucion() {
    mockearApiGet((ruta) => {
      if (ruta.startsWith('/ventas/por-turno/')) return Promise.resolve([])
      if (ruta === '/ventas/devolvibles?idPuntoVenta=7&numero=12') return Promise.resolve(ticketDevolvible)
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) => {
      if (ruta === '/ventas/devoluciones/previsualizacion') {
        return Promise.resolve({ lineas: [{ idArticulo: 1, cantidad: 2, credito: 200 }], reintegro: 200 })
      }
      if (ruta === '/ventas') return Promise.resolve(comprobanteEmitidoFixture({ id: 900, numeroVisible: '0007-00000045', total: -200 }))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  }

  const cajaDeEscritorio: CajaDeEscritorio = {
    contexto: { empresa: 'Almacén Demo', puntoVenta: 'PV 7 — Local Centro', cajero: 'jperez' },
    encolarImpresion: vi.fn(),
  }

  beforeEach(() => {
    vi.mocked(cajaDeEscritorio.encolarImpresion).mockReset()
  })

  it('con conexión y turno abierto, "Devolución" abre el modal', async () => {
    mockearDevolucion()
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Devolución' })).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: 'Devolución' }))

    expect(await screen.findByRole('dialog', { name: 'Devolución' })).toBeInTheDocument()
  })

  it('con la caja cerrada queda deshabilitada y dice por qué', async () => {
    mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')

    const boton = screen.getByRole('button', { name: 'Devolución' })
    expect(boton).toBeDisabled()
    expect(boton).toHaveAttribute('title', 'Abrí la caja para registrar una devolución: el efectivo sale de la caja del turno.')
  })

  it('sin conexión queda deshabilitada y la pantalla dice que las devoluciones necesitan conexión', async () => {
    await prepararAlmacenOffline({ instantanea: instantaneaFixture() })
    mockearApiGet((ruta) => {
      if (ruta === '/pos/instantanea') return Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))
      return undefined
    })
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Sin conexión: se vende al Consumidor Final o a un cliente de la copia local.')

    const boton = screen.getByRole('button', { name: 'Devolución' })
    expect(boton).toBeDisabled()
    expect(boton).toHaveAttribute('title', 'Sin conexión: las devoluciones necesitan conexión con el servidor.')
    expect(screen.getByText('Sin conexión no se pueden registrar devoluciones: necesitan hablar con el servidor.')).toBeInTheDocument()
  })

  it('en el escritorio: busca el ticket, emite la nota de crédito con el efectivo del reintegro e imprime el ticket', async () => {
    mockearDevolucion()
    renderPos('/pos', { cajaDeEscritorio })
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Devolución' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'Devolución' }))

    await userEvent.type(await screen.findByLabelText('Número de ticket'), '12')
    await userEvent.click(screen.getByRole('button', { name: 'Buscar' }))
    await userEvent.type(await screen.findByLabelText('Cantidad a devolver de Coca Cola 1L'), '2')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar devolución' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar devolución' }))

    expect(await screen.findByText(/Devolución 0007-00000045 registrada/)).toBeInTheDocument()
    const emision = apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')
    expect(emision).toHaveLength(1)
    expect(emision[0][1]).toMatchObject({
      codigoTipoComprobante: 'NCX',
      idComprobanteAsociado: 77,
      lineas: [{ idArticulo: 1, cantidad: 2 }],
      pagos: [{ idMedioPago: medioEfectivo.id, importe: 200, vuelto: 0 }],
    })
    expect(cajaDeEscritorio.encolarImpresion).toHaveBeenCalledTimes(1)
    expect(vi.mocked(cajaDeEscritorio.encolarImpresion).mock.calls[0][0]).toBe('el ticket de devolución')
  })

  it('mientras el modal está abierto, F2 no abre el buscador de artículos debajo', async () => {
    mockearDevolucion()
    renderPos()
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Devolución' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'Devolución' }))
    await screen.findByRole('dialog', { name: 'Devolución' })

    fireEvent.keyDown(document, { key: 'F2' })

    expect(screen.queryByRole('dialog', { name: 'Buscar artículo' })).not.toBeInTheDocument()
  })
})

describe('Pos — ventas en espera', () => {
  let precios: Record<number, number>
  let articulosNoVendibles: Set<number>

  /** El precio de cada línea sale de `precios` al momento de resolver: cambiarlo entre poner en espera y retomar prueba el recálculo. */
  function mockearPreciosYEscaneo(opciones: { cobroSinRespuesta?: boolean } = {}) {
    apiPostMock.mockImplementation((ruta: string, cuerpo?: unknown) => {
      if (ruta === RUTA_RESOLVER_DEL_CARRITO) {
        const lineas = (cuerpo as { lineas: { idArticulo: number }[] }).lineas
        return Promise.resolve(
          resolucion(
            lineas.map((l) => ({
              idArticulo: l.idArticulo,
              idListaPrecio: 1,
              precioOriginal: precios[l.idArticulo],
              precioFinal: precios[l.idArticulo],
              descuentoUnitario: 0,
              aplicadas: [],
            })),
          ),
        )
      }
      if (ruta === '/ventas') return opciones.cobroSinRespuesta ? new Promise(() => {}) : Promise.resolve(comprobanteEmitidoFixture())
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    mockearApiGet((ruta) => {
      if (!ruta.startsWith('/articulos/escaneo?entrada=')) return undefined
      const entrada = decodeURIComponent(ruta.split('entrada=')[1])
      if (entrada === '222' || entrada === 'A0002') {
        return articulosNoVendibles.has(2)
          ? Promise.reject(new ErrorApi(404, 'articulo_dado_de_baja', 'El artículo está dado de baja.'))
          : Promise.resolve(articuloEscaneadoFixture({ idArticulo: 2, codigoInterno: 'A0002', nombre: 'Pancho', codigoBarra: '222' }))
      }
      return Promise.resolve(articuloEscaneadoFixture())
    })
  }

  beforeEach(() => {
    precios = { 1: 100, 2: 50 }
    articulosNoVendibles = new Set()
    mockearPreciosYEscaneo()
  })

  async function montar() {
    renderPos()
    await esperarAlConsumidorFinal()
    await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toBeEnabled())
  }

  async function escanearArticulo(codigo: string, nombre: string) {
    await userEvent.type(screen.getByLabelText('Código escaneado'), codigo)
    await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    await screen.findByText(nombre, { selector: 'td' })
  }

  async function agregarCoca() {
    await escanearArticulo('7790001234567', 'Coca Cola 1L')
    await waitFor(() => expect(screen.getByText('$ 100,00', { selector: 'strong' })).toBeInTheDocument())
  }

  const botonEspera = () => screen.getByRole('button', { name: 'Poner en espera' })
  const fichas = () => screen.queryByRole('group', { name: 'Ventas en espera' })
  const fichaDe = (nombre: RegExp | string) => within(screen.getByRole('group', { name: 'Ventas en espera' })).getByRole('button', { name: nombre })
  const cantidadDeFichas = () => (fichas() ? within(fichas() as HTMLElement).getAllByRole('button', { name: /^Retomar/ }).length : 0)
  const hayLineas = () => screen.queryAllByLabelText(/^Cantidad de /).length > 0

  /** F3 tiene que dejar el carrito como estaba: ni ficha nueva ni carrito vaciado. */
  async function afirmarQueF3NoHaceNada(lineasEsperadas = true) {
    const antes = cantidadDeFichas()
    fireEvent.keyDown(document, { key: 'F3' })
    await act(async () => {})

    expect(cantidadDeFichas()).toBe(antes)
    expect(hayLineas()).toBe(lineasEsperadas)
  }

  async function cargarPagoEnEfectivo(importe: string) {
    await esperarMediosDePago()
    await userEvent.selectOptions(screen.getByLabelText('Medio de pago'), medioEfectivo.nombre)
    await userEvent.type(await screen.findByLabelText(/^Importe de Efectivo \(fila \d+\)$/), importe)
    await waitFor(() => expect(screen.getByRole('button', { name: /Cobrar/ })).toBeEnabled())
  }

  describe('el botón', () => {
    it('no aparece con el carrito vacío', async () => {
      await montar()

      expect(screen.queryByRole('button', { name: 'Poner en espera' })).not.toBeInTheDocument()
    })

    it('con líneas aparece junto a "Vaciar carrito", con el atajo F3 y un ícono', async () => {
      await montar()
      await agregarCoca()

      expect(botonEspera()).toHaveTextContent('Poner en espera (F3)')
      expect(botonEspera()).toHaveAttribute('aria-keyshortcuts', 'F3')
      expect(botonEspera().querySelector('svg')).not.toBeNull()
      expect(botonEspera().parentElement).toBe(screen.getByRole('button', { name: 'Vaciar carrito' }).parentElement)
    })

    it('guarda la venta y deja el carrito vacío, con la ficha "cliente · N artículo · total · hace X"', async () => {
      await montar()
      await agregarCoca()

      await userEvent.click(botonEspera())

      expect(hayLineas()).toBe(false)
      expect(screen.getByText('Escaneá o tipeá un código para empezar la venta.')).toBeInTheDocument()
      const ficha = fichaDe('Retomar venta en espera de Consumidor Final, $ 100,00')
      expect(ficha).toHaveTextContent('Consumidor Final · 1 artículo · $ 100,00')
      expect(ficha).toHaveTextContent('hace menos de 1 min')
      expect(screen.getByLabelText('Código escaneado')).toHaveFocus()
    })

    it('con dos ventas en espera queda con aria-disabled y el tooltip "Ya hay 2 ventas en espera", y un clic no hace nada', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await escanearArticulo('222', 'Pancho')
      await userEvent.click(botonEspera())
      await agregarCoca()

      const boton = botonEspera()
      expect(boton).toHaveAttribute('aria-disabled', 'true')
      expect(boton).not.toBeDisabled()
      expect(boton).toHaveAttribute('title', 'Ya hay 2 ventas en espera')

      await userEvent.click(boton)

      expect(cantidadDeFichas()).toBe(2)
      expect(hayLineas()).toBe(true)
    })

    it('con lugar no lleva aria-disabled ni tooltip', async () => {
      await montar()
      await agregarCoca()

      expect(botonEspera()).not.toHaveAttribute('aria-disabled')
      expect(botonEspera()).not.toHaveAttribute('title')
    })
  })

  describe('F3 (mismas compuertas que F10)', () => {
    it('con líneas pone la venta en espera y evita la búsqueda del navegador', async () => {
      await montar()
      await agregarCoca()

      const noCancelado = fireEvent.keyDown(document, { key: 'F3' })

      expect(noCancelado).toBe(false)
      await screen.findByRole('group', { name: 'Ventas en espera' })
      expect(hayLineas()).toBe(false)
      expect(cantidadDeFichas()).toBe(1)
    })

    it('con el carrito vacío no hace nada', async () => {
      await montar()

      await afirmarQueF3NoHaceNada(false)
    })

    it('una tecla mantenida (repeat) no pone una segunda venta en espera', async () => {
      await montar()
      await agregarCoca()
      fireEvent.keyDown(document, { key: 'F3' })
      await screen.findByRole('group', { name: 'Ventas en espera' })
      await agregarCoca()

      fireEvent.keyDown(document, { key: 'F3', repeat: true })
      await act(async () => {})

      expect(cantidadDeFichas()).toBe(1)
      expect(hayLineas()).toBe(true)
    })

    it('con Ctrl, Alt, Meta o Shift no la toma el POS', async () => {
      await montar()
      await agregarCoca()

      for (const modificador of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
        const noCancelado = fireEvent.keyDown(document, { key: 'F3', [modificador]: true })
        expect(noCancelado).toBe(true)
      }
      await act(async () => {})

      expect(cantidadDeFichas()).toBe(0)
      expect(hayLineas()).toBe(true)
    })

    it('con la espera llena no hace nada', async () => {
      await montar()
      await agregarCoca()
      fireEvent.keyDown(document, { key: 'F3' })
      await screen.findByRole('group', { name: 'Ventas en espera' })
      await escanearArticulo('222', 'Pancho')
      fireEvent.keyDown(document, { key: 'F3' })
      await waitFor(() => expect(cantidadDeFichas()).toBe(2))
      await agregarCoca()

      await afirmarQueF3NoHaceNada()
    })

    it('con la confirmación de "Vaciar carrito" abierta no hace nada', async () => {
      await montar()
      await agregarCoca()
      fireEvent.keyDown(document, { key: 'F10' })
      await screen.findByRole('dialog', { name: 'Vaciar carrito' })

      await afirmarQueF3NoHaceNada()
    })

    it('con el buscador de artículos abierto no hace nada', async () => {
      await montar()
      await agregarCoca()
      fireEvent.keyDown(document, { key: 'F2' })
      await screen.findByRole('dialog', { name: 'Buscar artículo' })

      await afirmarQueF3NoHaceNada()
    })

    it('con un escaneo en vuelo no hace nada', async () => {
      await montar()
      await agregarCoca()
      mockearApiGet((ruta) => (ruta.startsWith('/articulos/escaneo?entrada=999') ? new Promise(() => {}) : undefined))
      await userEvent.type(screen.getByLabelText('Código escaneado'), '999')
      await userEvent.click(screen.getByRole('button', { name: 'Agregar' }))
      await waitFor(() => expect(screen.getByLabelText('Código escaneado')).toBeDisabled())

      await afirmarQueF3NoHaceNada()
    })

    it('con el cobro en curso no hace nada', async () => {
      mockearPreciosYEscaneo({ cobroSinRespuesta: true })
      await montar()
      await agregarCoca()
      await cargarPagoEnEfectivo('100')
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await waitFor(() => expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1))

      await afirmarQueF3NoHaceNada()
    })

    it('con la confirmación de cobro abierta no hace nada', async () => {
      await montar()
      await agregarCoca()
      await cargarPagoEnEfectivo('100')
      fireEvent.keyDown(document, { key: 'F9' })
      await screen.findByRole('alertdialog', { name: '¿Finalizar venta?' })

      await afirmarQueF3NoHaceNada()
    })

    it('con la oferta de abrir turno (409 al cobrar) en pantalla no hace nada', async () => {
      await montar()
      await agregarCoca()
      await cargarPagoEnEfectivo('100')
      apiPostMock.mockImplementation((ruta: string) =>
        ruta === '/ventas'
          ? Promise.reject(new ErrorApi(409, 'turno_no_abierto', 'No hay un turno abierto en este punto de venta.'))
          : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
      )
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await screen.findByText('No hay un turno abierto')

      await afirmarQueF3NoHaceNada(false)
    })

    it('con otro diálogo abierto (alta de cliente) no hace nada', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(screen.getByRole('button', { name: 'Nuevo cliente' }))
      await screen.findByRole('dialog', { name: 'Nuevo cliente' })

      await afirmarQueF3NoHaceNada()
    })
  })

  describe('retomar', () => {
    it('con el carrito vacío vuelve la venta con sus líneas, cantidades, ajuste y cliente, y la ficha desaparece', async () => {
      await montar()
      await buscarYElegirCliente('Pérez', /Juan Pérez/)
      await agregarCoca()
      await userEvent.clear(screen.getByLabelText('Cantidad de Coca Cola 1L'))
      await userEvent.type(screen.getByLabelText('Cantidad de Coca Cola 1L'), '3')
      await waitFor(() => expect(screen.getByText('$ 300,00', { selector: 'strong' })).toBeInTheDocument())
      await aplicarAjusteManual('-10')
      await waitFor(() => expect(screen.getByText('$ 270,00', { selector: 'strong' })).toBeInTheDocument())
      await userEvent.click(botonEspera())
      expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(consumidorFinal))

      await userEvent.click(fichaDe(/^Retomar venta en espera de Juan Pérez/))

      expect(fichas()).not.toBeInTheDocument()
      expect(screen.getByLabelText('Cliente')).toHaveValue(etiquetaDeClienteDePrueba(otroCliente))
      expect(screen.getByLabelText('Cantidad de Coca Cola 1L')).toHaveValue('3')
      expect(campoDeAjuste()).toHaveValue('-10')
      await waitFor(() => expect(screen.getByText('$ 270,00', { selector: 'strong' })).toBeInTheDocument())
    })

    it('vuelve con el envío que el cajero había elegido', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(screen.getByLabelText('Con envío'))
      await userEvent.click(botonEspera())
      expect(screen.queryByLabelText('Con envío')).not.toBeChecked()

      await userEvent.click(fichaDe(/^Retomar venta en espera/))

      expect(screen.getByLabelText('Con envío')).toBeChecked()
    })

    it('recalcula los precios con los de hoy: un cambio entre poner en espera y retomar se ve en el total', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      precios[1] = 150
      const resolucionesAntes = llamadasAResolver().length

      await userEvent.click(fichaDe(/^Retomar venta en espera/))

      await waitFor(() => expect(screen.getByText('$ 150,00', { selector: 'strong' })).toBeInTheDocument())
      expect(llamadasAResolver().length).toBeGreaterThan(resolucionesAntes)
      expect(screen.queryByText('$ 100,00', { selector: 'strong' })).not.toBeInTheDocument()
    })

    it('con líneas en el carrito canjea: la venta actual queda en espera y vuelve la de la ficha', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await escanearArticulo('222', 'Pancho')

      await userEvent.click(fichaDe(/^Retomar venta en espera/))

      await screen.findByText('Coca Cola 1L', { selector: 'td' })
      expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument()
      expect(cantidadDeFichas()).toBe(1)
      expect(fichaDe(/^Retomar venta en espera/)).toHaveTextContent('1 artículo')
      await waitFor(() => expect(fichaDe(/^Retomar venta en espera/)).toHaveTextContent('$ 50,00'))
    })

    it('el canje funciona también con la espera llena: sigue habiendo dos y las líneas son las de la ficha', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await escanearArticulo('222', 'Pancho')
      await userEvent.click(botonEspera())
      await agregarCoca()
      await userEvent.click(fichaDe(/\$ 50,00/))

      await screen.findByText('Pancho', { selector: 'td' })
      expect(cantidadDeFichas()).toBe(2)
      expect(screen.queryByText('Coca Cola 1L', { selector: 'td' })).not.toBeInTheDocument()
    })

    it('las fichas quedan inertes mientras el cobro está en curso', async () => {
      mockearPreciosYEscaneo({ cobroSinRespuesta: true })
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await escanearArticulo('222', 'Pancho')
      await waitFor(() => expect(screen.getByText('$ 50,00', { selector: 'strong' })).toBeInTheDocument())
      await cargarPagoEnEfectivo('50')
      await userEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
      await waitFor(() => expect(apiPostMock.mock.calls.filter((c) => c[0] === '/ventas')).toHaveLength(1))

      expect(fichaDe(/^Retomar venta en espera/)).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Descartar venta en espera de Consumidor Final' })).toBeDisabled()
    })

    it('si la venta vuelve a ponerse en espera antes de verificar los artículos, no avisa de líneas que siguen guardadas', async () => {
      await montar()
      await agregarCoca()
      await escanearArticulo('222', 'Pancho')
      await userEvent.click(botonEspera())
      let responder: () => void = () => {}
      mockearApiGet((ruta) =>
        ruta === '/articulos/escaneo?entrada=A0002'
          ? new Promise((_, rechazar) => {
              responder = () => rechazar(new ErrorApi(404, 'articulo_dado_de_baja', 'El artículo está dado de baja.'))
            })
          : undefined,
      )
      await userEvent.click(fichaDe(/^Retomar venta en espera/))
      await screen.findByText('Pancho', { selector: 'td' })
      await userEvent.click(botonEspera())

      await act(async () => responder())

      expect(screen.queryByText(/ya no está disponible a la venta/)).not.toBeInTheDocument()
      expect(fichaDe(/^Retomar venta en espera/)).toHaveTextContent('2 artículos')
    })

    it('quita las líneas cuyo artículo ya no se vende y lo avisa', async () => {
      await montar()
      await agregarCoca()
      await escanearArticulo('222', 'Pancho')
      await userEvent.click(botonEspera())
      articulosNoVendibles.add(2)

      await userEvent.click(fichaDe(/^Retomar venta en espera/))

      expect(await screen.findByText('Pancho ya no está disponible a la venta y se quitó.')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('Pancho', { selector: 'td' })).not.toBeInTheDocument())
      expect(screen.getByText('Coca Cola 1L', { selector: 'td' })).toBeInTheDocument()
    })
  })

  describe('descartar', () => {
    it('pide confirmar en la ficha y, con "Sí", la quita sin tocar el carrito', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await escanearArticulo('222', 'Pancho')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar venta en espera de Consumidor Final' }))
      expect(cantidadDeFichas()).toBe(1)
      await userEvent.click(screen.getByRole('button', { name: 'Sí' }))

      expect(fichas()).not.toBeInTheDocument()
      expect(screen.getByText('Pancho', { selector: 'td' })).toBeInTheDocument()
    })

    it('con "No" la ficha queda', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())

      await userEvent.click(screen.getByRole('button', { name: 'Descartar venta en espera de Consumidor Final' }))
      await userEvent.click(screen.getByRole('button', { name: 'No' }))

      expect(cantidadDeFichas()).toBe(1)
      expect(screen.getByRole('button', { name: 'Descartar venta en espera de Consumidor Final' })).toBeInTheDocument()
    })
  })

  describe('persistencia y turno', () => {
    it('sobrevive a una recarga de la pantalla', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await waitFor(async () => expect(await crearAlmacenIndexedDb().leer(claveDeVentasEnEspera(usuarioActual?.idTenant ?? null, 7))).not.toBeNull())
      cleanup()

      await montar()

      expect(await screen.findByRole('button', { name: 'Retomar venta en espera de Consumidor Final, $ 100,00' })).toBeInTheDocument()
    })

    it('un turno nuevo no hereda las ventas en espera del anterior y las borra', async () => {
      await montar()
      await agregarCoca()
      await userEvent.click(botonEspera())
      await waitFor(async () => expect(await crearAlmacenIndexedDb().leer(claveDeVentasEnEspera(usuarioActual?.idTenant ?? null, 7))).not.toBeNull())
      cleanup()
      mockearPreciosYEscaneo()
      const base = apiGetMock.getMockImplementation()
      apiGetMock.mockImplementation((ruta: string, ...resto: unknown[]) =>
        ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(turnoAbiertoFixture({ id: 901 })) : base?.(ruta, ...resto),
      )

      await montar()
      await screen.findByText('Caja abierta')

      await waitFor(async () => expect(await crearAlmacenIndexedDb().leer(claveDeVentasEnEspera(usuarioActual?.idTenant ?? null, 7))).toBeNull())
      expect(fichas()).not.toBeInTheDocument()
    })
  })

  describe('cerrar el turno', () => {
    it('con ventas en espera "Cerrar caja" queda deshabilitado con el motivo, y vuelve a estar disponible al retomar o descartar', async () => {
      await montar()
      await screen.findByText('Caja abierta')
      await agregarCoca()
      await userEvent.click(botonEspera())

      const cerrar = screen.getByRole('button', { name: 'Cerrar caja' })
      expect(cerrar).toBeDisabled()
      expect(cerrar).toHaveAttribute('title', 'Hay ventas en espera')

      await userEvent.click(screen.getByRole('button', { name: 'Descartar venta en espera de Consumidor Final' }))
      await userEvent.click(screen.getByRole('button', { name: 'Sí' }))

      await waitFor(() => expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeEnabled())
      expect(screen.getByRole('button', { name: 'Cerrar caja' })).not.toHaveAttribute('title')
    })

    it('retomar la última venta también libera el cierre', async () => {
      await montar()
      await screen.findByText('Caja abierta')
      await agregarCoca()
      await userEvent.click(botonEspera())
      expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeDisabled()

      await userEvent.click(fichaDe(/^Retomar venta en espera/))

      await waitFor(() => expect(screen.getByRole('button', { name: 'Cerrar caja' })).toBeEnabled())
    })

    it('mientras no se sabe si hay ventas en espera (lectura colgada) "Cerrar caja" queda bloqueado y no cierra', async () => {
      const original = IDBObjectStore.prototype.get
      const colgadas: Array<{ onsuccess?: () => void }> = []
      const espia = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, clave: IDBValidKey | IDBKeyRange) {
        return typeof clave === 'string' && clave.startsWith('ventas-en-espera') ? (colgadas[colgadas.push({}) - 1] as unknown as IDBRequest) : original.call(this, clave)
      })
      try {
        await montar()
        await screen.findByText('Caja abierta')

        const cerrar = screen.getByRole('button', { name: 'Cerrar caja' })
        expect(cerrar).toBeDisabled()
        expect(cerrar).toHaveAttribute('title', 'Leyendo ventas en espera…')
      } finally {
        espia.mockRestore()
        // Completa las lecturas colgadas para que cierren su conexión y no bloqueen el borrado de la base del test siguiente.
        for (const c of colgadas) c.onsuccess?.()
      }
    })

    it('el header recibe el cierre bloqueado con su motivo', async () => {
      function EstadoParaElHeader() {
        const { estado } = useAccionesDePos()
        return (
          <p data-testid="header">
            {String(estado?.habilitadas.cerrarTurno)}|{estado?.motivos?.cerrarTurno ?? '-'}
          </p>
        )
      }
      render(
        <MemoryRouter initialEntries={['/pos']}>
          <ProveedorDeAccionesDePos>
            <EstadoParaElHeader />
            <Routes>
              <Route path="/pos" element={<Pos />} />
            </Routes>
          </ProveedorDeAccionesDePos>
        </MemoryRouter>,
      )
      await esperarAlConsumidorFinal()
      await waitFor(() => expect(screen.getByTestId('header')).toHaveTextContent('true|-'))
      await agregarCoca()

      await userEvent.click(botonEspera())

      await waitFor(() => expect(screen.getByTestId('header')).toHaveTextContent('false|Hay ventas en espera'))
      await userEvent.click(fichaDe(/^Retomar venta en espera/))
      await waitFor(() => expect(screen.getByTestId('header')).toHaveTextContent('true|-'))
    })
  })
})

describe('Pos — botón "Faltante"', () => {
  const cajaDeEscritorio: CajaDeEscritorio = {
    contexto: { empresa: 'Almacén Demo', puntoVenta: 'PV 7 — Local Centro', cajero: 'jperez' },
    encolarImpresion: vi.fn(),
  }

  it('no aparece en la app web: la API de faltantes exige una sesión de dispositivo', async () => {
    renderPos()
    await esperarAlConsumidorFinal()

    expect(screen.queryByRole('button', { name: 'Faltante' })).not.toBeInTheDocument()
  })

  it('en el dispositivo abre con la caja cerrada y al cancelar no queda el diálogo', async () => {
    mockearApiGet((ruta) => (ruta.startsWith('/caja/turnos/abierto') ? Promise.resolve(null) : undefined))
    renderPos('/pos', { cajaDeEscritorio })
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja cerrada')

    await userEvent.click(screen.getByRole('button', { name: 'Faltante' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Registrar faltante' })
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog', { name: 'Registrar faltante' })).not.toBeInTheDocument()
  })

  it('al cerrar el modal el foco vuelve al input de código', async () => {
    renderPos('/pos', { cajaDeEscritorio })
    await esperarAlConsumidorFinal()
    await screen.findByText('Caja abierta')
    const codigo = screen.getByLabelText('Código escaneado')
    await waitFor(() => expect(codigo).toBeEnabled())

    await userEvent.click(screen.getByRole('button', { name: 'Faltante' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Registrar faltante' })
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    await waitFor(() => expect(codigo).toHaveFocus())
  })
})
