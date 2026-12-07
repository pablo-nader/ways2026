import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import { Toaster } from '../../toasts/Toaster'
import { reiniciarToasts } from '../../toasts/toasts'
import { Pagos } from '../Pagos'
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
const AVISO_CLAVE_USADA = 'No se registró: un intento anterior sí se había guardado. Revisá el listado de pagos.'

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
      return Promise.resolve([{ id: 1, razonSocial: 'Distribuidora Norte', nombreFantasia: null }])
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

/** Abre el alta desde la pantalla Pagos, la completa y la envía. */
async function registrarDesdePagos(importe: string) {
  await userEvent.click(await screen.findByRole('button', { name: 'Nuevo pago' }))
  const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
  await d.findByRole('option', { name: 'Distribuidora Norte' })
  await userEvent.selectOptions(d.getByLabelText('Proveedor'), '1')
  await cargar(d, importe)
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

  it('un 200 repetido es un éxito, lo dice y libera la clave', async () => {
    apiPostMock.mockResolvedValueOnce({ id: 99, repetido: true }).mockResolvedValue({ id: 100 })
    montarPagos()

    await registrarDesdePagos('100')
    expect(await screen.findByText('El pago ya estaba registrado.')).toBeInTheDocument()
    expect(screen.queryByText('Pago registrado.')).not.toBeInTheDocument()
    await sinDialogo()
    expect(screen.queryByText(AVISO_INCIERTO)).not.toBeInTheDocument()
    await registrarDesdePagos('100')
    await envios(2)

    expect(clave(1)).not.toBe(clave(0))
  })

  it('clave_de_idempotencia_reutilizada cierra el alta, manda a revisar, relee y la siguiente lleva otra', async () => {
    apiPostMock
      .mockRejectedValueOnce(new ErrorApi(409, 'clave_de_idempotencia_reutilizada', 'Esa clave ya se usó.'))
      .mockResolvedValue({ id: 99 })
    montarPagos()
    await screen.findByRole('button', { name: 'Nuevo pago' })
    const lecturas = () => apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/pagos/administracion')).length
    await waitFor(() => expect(lecturas()).toBeGreaterThan(0))
    await screen.findByRole('option', { name: 'Empresa Demo SA' })

    await registrarDesdePagos('100')

    expect(await screen.findByText(AVISO_CLAVE_USADA)).toBeInTheDocument()
    await sinDialogo()
    expect(screen.getByRole('button', { name: 'Ya lo revisé' })).toBeInTheDocument()
    expect(screen.queryByText('Esa clave ya se usó.')).not.toBeInTheDocument()
    const alAvisar = lecturas()
    await registrarDesdePagos('100')
    await envios(2)

    expect(alAvisar).toBeGreaterThan(1)
    expect(clave(1)).not.toBe(clave(0))
  })

  it('un pago de personal no lleva clave ni suelta la que está pendiente', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('red')).mockResolvedValue({ id: 99 })
    montarPagos()
    await registrarDesdePagos('100')
    await sinDialogo()

    await userEvent.click(screen.getByRole('button', { name: 'Nuevo pago' }))
    const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
    await userEvent.selectOptions(d.getByLabelText('Categoría'), 'Sueldos')
    await d.findByRole('option', { name: 'Ana Pérez' })
    await userEvent.selectOptions(d.getByLabelText('Empleado'), '5')
    await cargar(d, '100')
    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))
    await envios(2)
    await sinDialogo()
    await registrarDesdePagos('100')
    await envios(3)

    expect(apiPostMock.mock.calls[1][0]).toBe('/personal/5/pagos')
    expect(enviado(1)).not.toHaveProperty('claveDeIdempotencia')
    expect(clave(2)).toBe(clave(0))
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
