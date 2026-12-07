import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Pagos } from '../Pagos'
import { Toaster } from '../../toasts/Toaster'
import { ErrorApi } from '../../api/cliente'
import type { PagoDeAdministracionListado } from '../../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown?])),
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

const medios = [
  { id: 1, nombre: 'Efectivo', activo: true, comportamiento: 'Efectivo' },
  { id: 4, nombre: 'Transferencia', activo: true, comportamiento: 'Electronico' },
]

const compras = [
  { id: 31, numeroExterno: '0003-00012902', fechaComprobante: '2026-12-05', fechaRecepcion: null, saldoPendiente: 186400 },
  { id: 32, numeroExterno: '0003-00012655', fechaComprobante: '2026-11-25', fechaRecepcion: null, saldoPendiente: 41200 },
]

function pago(sobrescribir: Partial<PagoDeAdministracionListado> = {}): PagoDeAdministracionListado {
  const importe = sobrescribir.importe ?? 50000
  return {
    id: 7,
    fecha: '2026-12-04T15:00:00Z',
    idEmpresa: 1,
    idPuntoVenta: 7,
    idTurnoCaja: null,
    categoria: 'Proveedor',
    idProveedor: 1,
    nombreProveedor: 'Distribuidora Norte',
    idArea: null,
    nombreArea: null,
    concepto: 'Anticipo',
    detalle: null,
    idMedioPago: 4,
    nombreMedioPago: 'Transferencia',
    numeroFactura: null,
    importe,
    origenFondos: 'Tesoreria',
    idComprobanteCompra: null,
    turnoAbierto: false,
    idMovimientoPersonal: null,
    lineas: [{ idItem: 1, idMedioPago: 4, nombreMedioPago: 'Transferencia', importe, referencia: null }],
    aplicado: 0,
    disponible: importe,
    aplicaciones: [],
    ...sobrescribir,
  }
}

let filas: PagoDeAdministracionListado[] = []
let responderCompras: () => Promise<unknown>

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  filas = []
  responderCompras = () => Promise.resolve({ items: compras, total: compras.length, pagina: 1, tamanio: 200 })
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/empresas') return Promise.resolve([{ id: 1, razonSocial: 'Empresa Demo SA' }])
    if (ruta === '/puntos-venta') return Promise.resolve([{ id: 7, idEmpresa: 1, nombre: 'Local Centro' }])
    if (ruta === '/catalogos/medios-pago') return Promise.resolve(medios)
    if (ruta === '/catalogos/areas') return Promise.resolve([{ id: 10, nombre: 'General' }])
    if (ruta === '/proveedores/opciones') return Promise.resolve([{ id: 1, razonSocial: 'Distribuidora Norte', nombreFantasia: null }])
    if (ruta.startsWith('/personal')) return Promise.resolve({ items: [], total: 0 })
    if (ruta.startsWith('/compras')) return responderCompras()
    if (ruta.startsWith('/pagos/administracion')) return Promise.resolve({ items: filas, total: filas.length, pagina: 1, tamanio: 25 })
    return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
  })
})

function montar() {
  render(
    <MemoryRouter initialEntries={['/pagos']}>
      <Pagos />
      <Toaster />
    </MemoryRouter>,
  )
}

async function abrirAlta() {
  montar()
  await userEvent.click(await screen.findByRole('button', { name: 'Nuevo pago' }))
  const d = within(await screen.findByRole('dialog', { name: 'Nuevo pago' }))
  await d.findByRole('option', { name: 'Transferencia' })
  return d
}

async function elegirProveedor(d: ReturnType<typeof within>) {
  await userEvent.selectOptions(d.getByLabelText('Proveedor'), '1')
  await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012902' })
}

async function cargarLinea(d: ReturnType<typeof within>, importe: string) {
  await userEvent.selectOptions(d.getByLabelText('Medio de la línea 1'), 'Transferencia')
  await userEvent.type(d.getByLabelText('Importe de la línea 1'), importe)
}

const resumen = (d: ReturnType<typeof within>) => d.getByRole('group', { name: 'Resumen del pago' })

describe('Nuevo pago — como el prototipo', () => {
  it('arranca en Proveedor, con el punto de venta único elegido y los rótulos del prototipo', async () => {
    const d = await abrirAlta()

    expect(d.getByLabelText('Categoría')).toHaveValue('Proveedor')
    expect(d.getByLabelText('Punto de venta')).toHaveValue('7')
    expect(d.getByLabelText('N.º de factura')).toHaveAttribute('placeholder', 'Opcional')
    expect(d.getByText('Medios de pago')).toBeInTheDocument()
    expect(d.getByRole('button', { name: 'Registrar pago' })).toBeInTheDocument()
  })

  it('con otra categoría el tercer campo es el área y no hay compras pendientes', async () => {
    const d = await abrirAlta()

    await userEvent.selectOptions(d.getByLabelText('Categoría'), 'Servicios')

    expect(d.queryByLabelText('Proveedor')).not.toBeInTheDocument()
    expect(d.getByLabelText('Área')).toBeInTheDocument()
    expect(d.getByLabelText('Concepto')).toHaveAttribute('placeholder', 'Ej.: Luz noviembre')
  })

  it('elegir un proveedor lista sus compras pendientes de la empresa', async () => {
    const d = await abrirAlta()
    await elegirProveedor(d)

    expect(d.getByText('Compras pendientes de Distribuidora Norte')).toBeInTheDocument()
    const pedido = apiGetMock.mock.calls.map((c) => c[0] as string).find((r) => r.startsWith('/compras'))!
    expect(pedido).toContain('idProveedor=1')
    expect(pedido).toContain('idEmpresa=1')
    expect(pedido).toContain('estado=Confirmada')
    expect(pedido).toContain('estadoPago=pendiente')
    const fila = d.getByText('0003-00012902').closest('tr')!
    expect(within(fila).getByText('05/12/2026')).toBeInTheDocument()
    expect(within(fila).getByText(/\$\s186\.400,00/)).toBeInTheDocument()
    expect(d.getByLabelText('Importe a aplicar a 0003-00012902')).toBeDisabled()
  })

  it('marcar compras reparte el total y muestra lo que queda sin aplicar', async () => {
    const d = await abrirAlta()
    await elegirProveedor(d)
    await cargarLinea(d, '200000')

    expect(resumen(d)).toHaveTextContent(/Queda sin aplicar: \$\s200\.000,00/)
    await userEvent.click(d.getByRole('checkbox', { name: 'Aplicar a la compra 0003-00012902' }))

    expect(d.getByLabelText('Importe a aplicar a 0003-00012902')).toHaveValue('186.400,00')
    expect(resumen(d)).toHaveTextContent(/Queda sin aplicar: \$\s13\.600,00/)
  })

  it('registra el pago y sus aplicaciones en un solo POST, con el concepto por defecto', async () => {
    apiPostMock.mockResolvedValue({ id: 99 })
    const d = await abrirAlta()
    await elegirProveedor(d)
    await cargarLinea(d, '200000')
    await userEvent.click(d.getByRole('checkbox', { name: 'Aplicar a la compra 0003-00012902' }))

    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith(
      '/pagos/administracion',
      expect.objectContaining({
        categoria: 'Proveedor',
        idProveedor: 1,
        idPuntoVenta: 7,
        idComprobanteCompra: null,
        concepto: 'Pago a Distribuidora Norte',
        aplicaciones: [{ idComprobanteCompra: 31, importe: 186400 }],
      }),
    )
    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument()
  })

  it('un importe escrito a mano es el que viaja', async () => {
    apiPostMock.mockResolvedValue({ id: 99 })
    const d = await abrirAlta()
    await elegirProveedor(d)
    await cargarLinea(d, '1000')
    await userEvent.click(d.getByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))
    await userEvent.clear(d.getByLabelText('Importe a aplicar a 0003-00012655'))
    await userEvent.type(d.getByLabelText('Importe a aplicar a 0003-00012655'), '400')

    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith(
        '/pagos/administracion',
        expect.objectContaining({ aplicaciones: [{ idComprobanteCompra: 32, importe: 400 }] }),
      ),
    )
  })

  it('aplicar más que el pago no llega al servidor', async () => {
    const d = await abrirAlta()
    await elegirProveedor(d)
    await cargarLinea(d, '100')
    await userEvent.click(d.getByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))
    await userEvent.clear(d.getByLabelText('Importe a aplicar a 0003-00012655'))
    await userEvent.type(d.getByLabelText('Importe a aplicar a 0003-00012655'), '150')

    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))

    expect(await d.findByRole('alert')).toHaveTextContent(/Lo aplicado supera el importe del pago en \$\s50,00\./)
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('un pago a proveedor sin proveedor no llega al servidor', async () => {
    const d = await abrirAlta()
    await cargarLinea(d, '100')

    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))

    expect(await d.findByRole('alert')).toHaveTextContent('Elegí el proveedor.')
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('un rechazo del servidor queda en el modal y vuelve a leer las compras pendientes', async () => {
    apiPostMock.mockImplementation(() =>
      Promise.reject(new ErrorApi(409, 'aplicacion_excede_saldo', 'El importe a aplicar supera el saldo pendiente de la compra.')),
    )
    const d = await abrirAlta()
    await elegirProveedor(d)
    await cargarLinea(d, '100')
    await userEvent.click(d.getByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))
    const lecturas = () => apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/compras')).length
    const antes = lecturas()

    await userEvent.click(d.getByRole('button', { name: 'Registrar pago' }))

    expect(await d.findByText('El importe a aplicar supera el saldo pendiente de la compra.')).toBeInTheDocument()
    await waitFor(() => expect(lecturas()).toBe(antes + 1))
  })

  it('si las compras no se pueden leer lo dice y permite reintentar', async () => {
    responderCompras = () => Promise.reject(new ErrorApi(503, 'x', 'Sin respuesta.'))
    const d = await abrirAlta()
    await userEvent.selectOptions(d.getByLabelText('Proveedor'), '1')
    expect(await d.findByText('Sin respuesta.')).toBeInTheDocument()

    responderCompras = () => Promise.resolve({ items: compras, total: 2 })
    await userEvent.click(d.getByRole('button', { name: 'Reintentar' }))

    expect(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012902' })).toBeInTheDocument()
  })

  it('no lleva la leyenda del pago de personal', async () => {
    const d = await abrirAlta()
    await userEvent.selectOptions(d.getByLabelText('Categoría'), 'Sueldos')

    expect(d.queryByText(/baja el saldo del empleado/)).not.toBeInTheDocument()
  })
})

describe('Aplicar a compras desde la grilla', () => {
  async function abrirAplicar(fila = pago()) {
    filas = [fila]
    montar()
    await userEvent.click(await screen.findByRole('button', { name: 'Aplicar a compras el pago Anticipo' }))
    return within(await screen.findByRole('dialog', { name: 'Editar pago' }))
  }

  it('abre "Editar pago" con las compras pendientes y la fecha fija', async () => {
    const d = await abrirAplicar()

    expect(await d.findByText('Compras pendientes de Distribuidora Norte')).toBeInTheDocument()
    expect(d.getByLabelText('Fecha')).toBeDisabled()
    expect(d.getByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument()
    expect(screen.queryByText('Vincular a compra')).not.toBeInTheDocument()
  })

  it('sin cambios en el pago solo aplica, sin PUT', async () => {
    apiPostMock.mockResolvedValue(pago())
    const d = await abrirAplicar()
    await userEvent.click(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012902' }))

    await userEvent.click(d.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/7/aplicaciones', {
        aplicaciones: [{ idComprobanteCompra: 31, importe: 50000 }],
      }),
    )
    expect(await screen.findByText('Pago actualizado.')).toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('con cambios en el pago primero lo guarda y después aplica', async () => {
    apiPutMock.mockResolvedValue(pago())
    apiPostMock.mockResolvedValue(pago())
    const d = await abrirAplicar()
    await userEvent.type(d.getByLabelText('Concepto'), ' de diciembre')
    await userEvent.click(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))

    await userEvent.click(d.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock).toHaveBeenCalledWith('/pagos/administracion/7', expect.objectContaining({ concepto: 'Anticipo de diciembre' }))
    expect(apiPutMock.mock.invocationCallOrder[0]).toBeLessThan(apiPostMock.mock.invocationCallOrder[0])
  })

  it('si se guardó pero no se pudo aplicar, no lo informa como fallo del guardado', async () => {
    apiPutMock.mockResolvedValue(pago())
    apiPostMock.mockImplementation(() => Promise.reject(new ErrorApi(409, 'aplicacion_excede_saldo', 'Supera el saldo.')))
    const d = await abrirAplicar()
    await userEvent.type(d.getByLabelText('Concepto'), ' editado')
    await userEvent.click(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))

    await userEvent.click(d.getByRole('button', { name: 'Guardar cambios' }))

    expect(await screen.findByText('El pago se guardó, pero no se aplicó a las compras: Supera el saldo.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('si solo aplicaba y el servidor rechaza, el motivo queda en el modal', async () => {
    apiPostMock.mockImplementation(() => Promise.reject(new ErrorApi(409, 'aplicacion_excede_saldo', 'Supera el saldo.')))
    const d = await abrirAplicar()
    await userEvent.click(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))

    await userEvent.click(d.getByRole('button', { name: 'Guardar cambios' }))

    expect(await d.findByText('Supera el saldo.')).toBeInTheDocument()
    expect(d.getByRole('button', { name: 'Guardar cambios' })).toBeEnabled()
  })

  it('un resultado incierto al aplicar cierra el modal y no invita a reintentar a ciegas', async () => {
    apiPostMock.mockImplementation(() => Promise.reject(new ErrorApi(503, 'resultado_incierto', 'x')))
    const d = await abrirAplicar()
    await userEvent.click(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))

    await userEvent.click(d.getByRole('button', { name: 'Guardar cambios' }))

    expect(await screen.findByRole('button', { name: 'Ya lo revisé' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('sin compras pendientes lo dice al entrar por "Aplicar a compras"', async () => {
    responderCompras = () => Promise.resolve({ items: [], total: 0 })

    const d = await abrirAplicar()

    expect(await d.findByText('No hay compras pendientes de Distribuidora Norte.')).toBeInTheDocument()
  })

  it('un doble click en "Guardar cambios" aplica una sola vez', async () => {
    let resolver: (v: unknown) => void = () => undefined
    apiPostMock.mockImplementation(() => new Promise((r) => (resolver = r)))
    const d = await abrirAplicar()
    await userEvent.click(await d.findByRole('checkbox', { name: 'Aplicar a la compra 0003-00012655' }))
    const boton = d.getByRole('button', { name: 'Guardar cambios' })

    act(() => {
      boton.click()
      boton.click()
    })

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    await act(async () => resolver(pago()))
  })
})
