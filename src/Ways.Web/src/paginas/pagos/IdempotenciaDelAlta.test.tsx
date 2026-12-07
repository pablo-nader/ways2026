import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import { ROL, type UsuarioAutenticado } from '../../api/tipos'
import { AuthContext } from '../../auth/AuthContext'
import { Toaster } from '../../toasts/Toaster'
import { reiniciarToasts } from '../../toasts/toasts'
import { CuentaCorrienteDeProveedor } from '../CuentaCorrienteDeProveedor'
import { Pagos } from '../Pagos'
import { Proveedores } from '../Proveedores'
import { AltaDePagoAProveedor } from './AltaDePagoAProveedor'
import { reiniciarClaveDeAlta } from './claveDeAlta'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: vi.fn(),
    delete: vi.fn(),
  },
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.name = 'ErrorApi'
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

const AVISO_INCIERTO = 'No se pudo confirmar el resultado: verificá el listado antes de reintentar.'
const AVISO_CLAVE_USADA =
  'Este pago no se registró: un intento anterior ya se había guardado (puede haberse eliminado). Revisá el listado de pagos.'
const AVISO_REPETIDO = 'No se creó un pago nuevo: ya estaba registrado. Si es otro pago, registralo de nuevo.'
const AVISO_CLAVE_USADA_DE_PERSONAL =
  'Este pago no se registró: un intento anterior ya se había guardado (quizá con otros datos, o se anuló o reasignó después). Revisá la cuenta del empleado.'

const claveReutilizada = () => new ErrorApi(409, 'clave_de_idempotencia_reutilizada', 'Esa clave ya se usó.')

const proveedorNorte = {
  id: 1,
  razonSocial: 'Distribuidora Norte',
  nombreFantasia: null,
  cuit: null,
  idCondicionFiscal: 1,
  margen: null,
  activo: true,
  idEmpresa: null,
  saldo: 500,
  pedidos: { cualquierDia: true, demoraDias: 1, dias: [] },
  enUso: false,
}

beforeEach(() => {
  reiniciarClaveDeAlta()
  reiniciarToasts()
  apiPostMock.mockReset()
  apiGetMock.mockReset()
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/empresas') return Promise.resolve([{ id: 1, razonSocial: 'Empresa Demo SA' }])
    if (ruta === '/puntos-venta') return Promise.resolve([{ id: 7, idEmpresa: 1, nombre: 'Local Centro' }])
    if (ruta === '/catalogos/medios-pago')
      return Promise.resolve([{ id: 4, nombre: 'Transferencia', activo: true, comportamiento: 'Electronico' }])
    if (ruta === '/catalogos/areas') return Promise.resolve([{ id: 10, nombre: 'General' }])
    if (ruta === '/proveedores/opciones')
      return Promise.resolve([
        { id: 1, razonSocial: 'Distribuidora Norte', nombreFantasia: null },
        { id: 2, razonSocial: 'Mayorista Sur', nombreFantasia: null },
      ])
    if (ruta === '/proveedores?activo=true')
      return Promise.resolve({ items: [proveedorNorte], total: 1, pagina: 1, tamanio: 25, totalDebo: 500, totalAFavor: 0 })
    if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([])
    if (ruta === '/proveedores/1') return Promise.resolve(proveedorNorte)
    if (ruta.startsWith('/proveedores/1/cuenta-corriente'))
      return Promise.resolve({
        header: { idProveedor: 1, saldo: 500 },
        items: [],
        total: 0,
        pagina: 1,
        tamanio: 25,
        historico: false,
        desde: '2026-07-01T00:00:00Z',
        hasta: null,
      })
    if (ruta.startsWith('/personal'))
      return Promise.resolve({ items: [{ id: 5, nombre: 'Ana Pérez', activo: true }], total: 1 })
    if (ruta.startsWith('/compras')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta.startsWith('/pagos/administracion')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 25 })
    return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
  })
})

function montarPagos() {
  render(
    <MemoryRouter initialEntries={['/pagos']}>
      <Pagos />
      <Toaster />
    </MemoryRouter>,
  )
}

async function cargar(d: ReturnType<typeof within>, importe: string) {
  await d.findByRole('option', { name: 'Transferencia' })
  await userEvent.selectOptions(d.getByLabelText('Medio de la línea 1'), 'Transferencia')
  await userEvent.type(d.getByLabelText('Importe de la línea 1'), importe)
}

/** Abre el alta desde la pantalla Pagos y la completa, sin enviarla. */
async function completarDesdePagos(importe: string, idProveedor = '1') {
  await userEvent.click(await screen.findByRole('button', { name: 'Nuevo pago' }))
  const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
  await d.findByRole('option', { name: 'Distribuidora Norte' })
  await userEvent.selectOptions(d.getByLabelText('Proveedor'), idProveedor)
  await cargar(d, importe)
  return d
}

async function registrarDesdePagos(importe: string, idProveedor = '1') {
  const d = await completarDesdePagos(importe, idProveedor)
  await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
}

const enviado = (n: number) => apiPostMock.mock.calls[n][1] as { claveDeIdempotencia?: string }
/** La clave del envío `n`. Exige que exista: dos envíos sin clave no «repiten» nada. */
function clave(n: number): string {
  const valor = enviado(n).claveDeIdempotencia
  expect(valor).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  return valor!
}
const envios = (n: number) => waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(n))
const sinDialogo = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

describe('Nuevo pago — clave de idempotencia', () => {
  it('el alta viaja con un GUID, y el alta siguiente a un éxito lleva otro', async () => {
    apiPostMock.mockResolvedValue({ id: 99 })
    montarPagos()

    await registrarDesdePagos('100')
    await envios(1)
    await sinDialogo()
    await registrarDesdePagos('100')
    await envios(2)

    expect(clave(0)).toMatch(/^[0-9a-f-]{36}$/)
    expect(clave(1)).not.toBe(clave(0))
  })

  it.each([
    ['una respuesta perdida', () => new Error('red')],
    ['un 500', () => new ErrorApi(500, 'error_interno', 'Falló el servidor.')],
    ['un 503 resultado_incierto', () => new ErrorApi(503, 'resultado_incierto', 'x')],
    ['un 408', () => new ErrorApi(408, 'tiempo_agotado', 'x')],
  ])('tras %s, reabrir y cambiar el contenido repite la clave', async (_caso, fallo) => {
    apiPostMock.mockRejectedValueOnce(fallo()).mockResolvedValue({ id: 99 })
    montarPagos()

    await registrarDesdePagos('100')
    expect(await screen.findByText(AVISO_INCIERTO)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ya lo revisé' }))
    await registrarDesdePagos('250')
    await envios(2)

    expect(clave(1)).toBe(clave(0))
  })

  it('un rechazo posterior a un envío sin resultado no cambia la clave', async () => {
    apiPostMock
      .mockRejectedValueOnce(new Error('red'))
      .mockRejectedValueOnce(new ErrorApi(400, 'gasto_fecha_futura', 'La fecha del pago no puede ser futura.'))
      .mockResolvedValue({ id: 99 })
    montarPagos()

    await registrarDesdePagos('100')
    await sinDialogo()
    await registrarDesdePagos('100')
    const d = within(screen.getByRole('dialog'))
    expect(await d.findByText('La fecha del pago no puede ser futura.')).toBeInTheDocument()
    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
    await envios(3)

    expect(clave(2)).toBe(clave(0))
  })

  it('tras un resultado desconocido, otro proveedor lleva otra clave y el primero conserva la suya', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ id: 99 })
    montarPagos()

    await registrarDesdePagos('100', '1')
    await sinDialogo()
    await registrarDesdePagos('100', '2')
    await envios(2)
    await sinDialogo()
    await registrarDesdePagos('100', '1')
    await envios(3)

    expect(clave(1)).not.toBe(clave(0))
    expect(clave(2)).toBe(clave(0))
  })

  it('un 200 repetido avisa que no se creó un pago, no festeja y libera la clave', async () => {
    apiPostMock.mockResolvedValueOnce({ id: 99, repetido: true }).mockResolvedValue({ id: 100 })
    montarPagos()

    await registrarDesdePagos('100')
    expect(await screen.findByText(AVISO_REPETIDO)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ya lo revisé' })).toBeInTheDocument()
    expect(screen.queryByText('Pago registrado.')).not.toBeInTheDocument()
    await sinDialogo()
    expect(screen.queryByText(AVISO_INCIERTO)).not.toBeInTheDocument()
    await registrarDesdePagos('100')
    await envios(2)

    expect(clave(1)).not.toBe(clave(0))
  })

  it('clave_de_idempotencia_reutilizada cierra el alta, manda a revisar, relee y la siguiente lleva otra', async () => {
    apiPostMock.mockRejectedValueOnce(claveReutilizada()).mockResolvedValue({ id: 99 })
    montarPagos()
    await screen.findByRole('button', { name: 'Nuevo pago' })
    const lecturas = () => apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/pagos/administracion')).length
    await waitFor(() => expect(lecturas()).toBeGreaterThan(0))
    await screen.findByRole('option', { name: 'Empresa Demo SA' })

    const d = await completarDesdePagos('100')
    const antesDeEnviar = lecturas()
    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))

    expect(await screen.findByText(AVISO_CLAVE_USADA)).toBeInTheDocument()
    expect(screen.queryByText(AVISO_INCIERTO)).not.toBeInTheDocument()
    await sinDialogo()
    await waitFor(() => expect(lecturas()).toBeGreaterThan(antesDeEnviar))
    expect(screen.getByRole('button', { name: 'Ya lo revisé' })).toBeInTheDocument()
    expect(screen.queryByText('Esa clave ya se usó.')).not.toBeInTheDocument()
    await registrarDesdePagos('100')
    await envios(2)

    expect(clave(1)).not.toBe(clave(0))
  })
})

describe('Nuevo pago con empleado — clave de idempotencia', () => {
  async function registrarAEmpleado(importe: string) {
    await userEvent.click(await screen.findByRole('button', { name: 'Nuevo pago' }))
    const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
    await userEvent.selectOptions(d.getByLabelText('Categoría'), 'Sueldos')
    await d.findByRole('option', { name: 'Ana Pérez' })
    await userEvent.selectOptions(d.getByLabelText('Empleado'), '5')
    await cargar(d, importe)
    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
  }

  it('viaja con un GUID guardado bajo el empleado, y tras un resultado desconocido lo repite aunque cambie el importe', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ idMovimiento: 1, repetido: false })
    montarPagos()

    await registrarAEmpleado('100')
    await sinDialogo()
    expect(apiPostMock.mock.calls[0][0]).toBe('/personal/5/pagos')
    expect(sessionStorage.getItem('ways.pagos.claveDeAlta:-:-:personal:5')).toBe(clave(0))
    await registrarAEmpleado('250')
    await envios(2)
    await sinDialogo()
    await registrarAEmpleado('250')
    await envios(3)

    expect(clave(1)).toBe(clave(0))
    expect(clave(2)).not.toBe(clave(0))
  })

  it('no toma ni suelta la clave pendiente de un proveedor', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ id: 99 })
    montarPagos()
    await registrarDesdePagos('100')
    await sinDialogo()

    await registrarAEmpleado('100')
    await envios(2)
    await sinDialogo()
    await registrarDesdePagos('100')
    await envios(3)

    expect(clave(1)).not.toBe(clave(0))
    expect(clave(2)).toBe(clave(0))
  })

  it.each([
    ['un 200 repetido', () => Promise.resolve({ idMovimiento: 1, repetido: true }), AVISO_REPETIDO],
    ['un 409 de clave reutilizada', () => Promise.reject(claveReutilizada()), AVISO_CLAVE_USADA_DE_PERSONAL],
  ])('%s cierra el alta con su aviso, sin toast de éxito, suelta la clave y un pago posterior lo borra', async (_caso, respuesta, aviso) => {
    apiPostMock.mockImplementationOnce(respuesta).mockResolvedValue({ idMovimiento: 2, repetido: false })
    montarPagos()

    await registrarAEmpleado('100')

    expect(await screen.findByText(aviso)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByText('Pago registrado.')).not.toBeInTheDocument()

    await registrarAEmpleado('100')
    await envios(2)

    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument()
    expect(screen.queryByText(aviso)).not.toBeInTheDocument()
    expect(clave(1)).not.toBe(clave(0))
  })

  it('un pago posterior no borra el aviso de resultado incierto', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ idMovimiento: 2, repetido: false })
    montarPagos()
    await registrarAEmpleado('100')
    expect(await screen.findByText(AVISO_INCIERTO)).toBeInTheDocument()

    await registrarAEmpleado('100')
    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument()

    expect(screen.getByText(AVISO_INCIERTO)).toBeInTheDocument()
  })
})

describe('Pagar desde un proveedor — clave de idempotencia', () => {
  it('volver a montar el alta tras un resultado desconocido repite la clave', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ id: 99 })

    async function pagar(importe: string) {
      const onTerminado = vi.fn()
      const { unmount } = render(
        <AltaDePagoAProveedor
          proveedor={{ id: 1, razonSocial: 'Distribuidora Norte', nombreFantasia: null }}
          focoDeReserva={{ current: null }}
          onCerrar={vi.fn()}
          onTerminado={onTerminado}
        />,
      )
      const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
      await d.findByRole('option', { name: 'Local Centro' })
      await cargar(d, importe)
      await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
      await waitFor(() => expect(onTerminado).toHaveBeenCalled())
      unmount()
    }

    await pagar('100')
    await pagar('300')

    expect(apiPostMock).toHaveBeenCalledTimes(2)
    expect(clave(1)).toBe(clave(0))
  })
})

const usuarioAdmin: UsuarioAutenticado = {
  id: 9,
  usuario: 'admin',
  mail: 'admin@ways.test',
  rolId: ROL.Admin,
  rol: 'Admin',
  ultimaConexion: null,
  idTenant: 1,
}

function conSesion(usuario: UsuarioAutenticado, hijos: ReactNode) {
  return (
    <AuthContext.Provider value={{ usuario, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }}>
      {hijos}
    </AuthContext.Provider>
  )
}

describe('Pagar desde un proveedor — la clave es de la sesión', () => {
  it.each([
    ['otro usuario del mismo tenant', { id: 10 }],
    ['el mismo id de usuario en otro tenant', { idTenant: 2 }],
  ])('%s no hereda ni suelta la clave pendiente', async (_caso, cambio) => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ id: 99 })

    async function pagar(usuario: UsuarioAutenticado) {
      const onTerminado = vi.fn()
      const { unmount } = render(
        conSesion(
          usuario,
          <AltaDePagoAProveedor
            proveedor={{ id: 1, razonSocial: 'Distribuidora Norte', nombreFantasia: null }}
            focoDeReserva={{ current: null }}
            onCerrar={vi.fn()}
            onTerminado={onTerminado}
          />,
        ),
      )
      const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
      await d.findByRole('option', { name: 'Local Centro' })
      await cargar(d, '100')
      await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
      await waitFor(() => expect(onTerminado).toHaveBeenCalled())
      unmount()
    }

    await pagar(usuarioAdmin)
    await pagar({ ...usuarioAdmin, ...cambio })
    await pagar(usuarioAdmin)

    expect(clave(1)).not.toBe(clave(0))
    expect(clave(2)).toBe(clave(0))
  })
})

const PUERTAS = [
  {
    puerta: 'Proveedores',
    boton: 'Pagar a Distribuidora Norte',
    pantalla: () => (
      <MemoryRouter>
        <Proveedores />
        <Toaster />
      </MemoryRouter>
    ),
  },
  {
    puerta: 'la cuenta corriente del proveedor',
    boton: 'Pagar',
    pantalla: () => (
      <MemoryRouter initialEntries={['/proveedores/1/cuenta-corriente']}>
        <Routes>
          <Route path="/proveedores/:id/cuenta-corriente" element={<CuentaCorrienteDeProveedor />} />
        </Routes>
        <Toaster />
      </MemoryRouter>
    ),
  },
]

async function pagarDesde(boton: string) {
  await userEvent.click(await screen.findByRole('button', { name: boton }))
  const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
  await d.findByRole('option', { name: 'Local Centro' })
  await cargar(d, '100')
  await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
}

describe.each(PUERTAS)('avisos persistentes desde $puerta', ({ boton, pantalla }) => {
  it.each([
    ['un 200 repetido', () => apiPostMock.mockResolvedValue({ id: 99, repetido: true }), AVISO_REPETIDO],
    ['clave_de_idempotencia_reutilizada', () => apiPostMock.mockRejectedValue(claveReutilizada()), AVISO_CLAVE_USADA],
  ])('%s deja su aviso hasta que se lo revisa', async (_caso, responder, aviso) => {
    responder()
    render(conSesion(usuarioAdmin, pantalla()))

    await pagarDesde(boton)

    expect(await screen.findByText(aviso)).toBeInTheDocument()
    expect(screen.queryByText(AVISO_INCIERTO)).not.toBeInTheDocument()
    expect(screen.queryByText('Pago registrado.')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ya lo revisé' }))
    expect(screen.queryByText(aviso)).not.toBeInTheDocument()
  })
})

describe('Proveedores — relectura fallida tras un aviso', () => {
  it('no afirma que el pago se registró', async () => {
    apiPostMock.mockRejectedValue(claveReutilizada())
    const base = apiGetMock.getMockImplementation()!
    let lecturas = 0
    apiGetMock.mockImplementation((ruta: string) =>
      ruta === '/proveedores?activo=true' && ++lecturas > 1 ? Promise.reject(new Error('red')) : base(ruta),
    )
    render(conSesion(usuarioAdmin, PUERTAS[0].pantalla()))

    await pagarDesde(PUERTAS[0].boton)

    expect(await screen.findByText('No se pudo actualizar la vista. Recargá la pantalla.')).toBeInTheDocument()
    expect(screen.queryByText(/El pago se registró/)).not.toBeInTheDocument()
  })
})

const TRES_PUERTAS = [
  {
    puerta: 'Pagos',
    boton: 'Nuevo pago',
    pantalla: () => (
      <MemoryRouter>
        <Pagos />
        <Toaster />
      </MemoryRouter>
    ),
    pagar: () => registrarDesdePagos('100'),
  },
  ...PUERTAS.map(({ puerta, boton, pantalla }) => ({ puerta, pantalla, pagar: () => pagarDesde(boton), boton })),
]

describe.each(TRES_PUERTAS)('un alta posterior desde $puerta', ({ boton, pantalla, pagar }) => {
  /** La pantalla queda inerte mientras relee: se espera al botón antes de volver a usarlo. */
  async function terminado() {
    await sinDialogo()
    await waitFor(() => {
      const disparador = screen.getByRole('button', { name: boton })
      expect(disparador).toBeEnabled()
      expect(disparador).not.toHaveAttribute('aria-disabled', 'true')
    })
  }

  async function dejarAviso(aviso: string, responder: () => void) {
    responder()
    render(conSesion(usuarioAdmin, pantalla()))
    await pagar()
    expect(await screen.findByText(aviso)).toBeInTheDocument()
    await terminado()
  }

  it.each([
    ['repetido', AVISO_REPETIDO, () => apiPostMock.mockResolvedValueOnce({ id: 99, repetido: true })],
    ['de clave reutilizada', AVISO_CLAVE_USADA, () => apiPostMock.mockRejectedValueOnce(claveReutilizada())],
  ])('si crea el pago, borra el aviso %s', async (_caso, aviso, responder) => {
    apiPostMock.mockResolvedValue({ id: 100 })
    await dejarAviso(aviso, responder)

    await pagar()

    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(aviso)).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Ya lo revisé' })).not.toBeInTheDocument()
  })

  it('si crea el pago, conserva el aviso de resultado incierto', async () => {
    apiPostMock.mockResolvedValue({ id: 100 })
    await dejarAviso(AVISO_INCIERTO, () => apiPostMock.mockRejectedValueOnce(new Error('red')))

    await pagar()

    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument()
    await terminado()
    expect(screen.getByText(AVISO_INCIERTO)).toBeInTheDocument()
  })

  it('si es rechazado y después se cancela, el aviso queda', async () => {
    await dejarAviso(AVISO_REPETIDO, () => apiPostMock.mockResolvedValueOnce({ id: 99, repetido: true }))
    apiPostMock.mockRejectedValueOnce(new ErrorApi(400, 'gasto_fecha_futura', 'La fecha del pago no puede ser futura.'))

    await pagar()
    const d = within(screen.getByRole('dialog'))
    expect(await d.findByText('La fecha del pago no puede ser futura.')).toBeInTheDocument()
    expect(screen.getByText(AVISO_REPETIDO)).toBeInTheDocument()
    await userEvent.click(d.getByRole('button', { name: 'Cancelar' }))
    await sinDialogo()

    expect(screen.getByText(AVISO_REPETIDO)).toBeInTheDocument()
  })
})
