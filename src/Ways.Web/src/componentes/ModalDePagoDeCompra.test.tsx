import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModalDePagoDeCompra } from './ModalDePagoDeCompra'
import { ErrorApi } from '../api/cliente'
import type { MedioPagoListado, NotaDeCreditoDisponible, PagoAplicable, ResultadoDePagoDeCompra } from '../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', () => ({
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
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

function medio(sobrescribir: Partial<MedioPagoListado>): MedioPagoListado {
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

const efectivo = medio({ id: 1, nombre: 'Efectivo' })
const transferencia = medio({ id: 3, nombre: 'Transferencia', comportamiento: 'Electronico', admiteVuelto: false })
const cuentaCorriente = medio({ id: 2, nombre: 'Cuenta corriente', comportamiento: 'CuentaCorriente', admiteVuelto: false })

function resultado(sobrescribir: Partial<ResultadoDePagoDeCompra> = {}): ResultadoDePagoDeCompra {
  return {
    pago: {
      id: 50,
      idTurnoCaja: null,
      idPuntoVenta: 2,
      fecha: '2026-10-03T03:00:00Z',
      categoria: 'Proveedor',
      idProveedor: 1,
      idArea: null,
      concepto: 'Pago Factura A 0001-00000009',
      detalle: null,
      numeroFactura: null,
      importe: 320,
      idEmpleado: 1,
      idComprobanteCompra: 9,
      origenFondos: 'Tesoreria',
      lineas: [{ idItem: 1, idMedioPago: 1, nombreMedioPago: 'Efectivo', importe: 320, referencia: null }],
    },
    pagado: 320,
    saldoPendiente: 0,
    aplicaciones: [{ idAplicacion: 1, idPago: 50, importe: 320, fecha: '2026-10-03T03:00:00Z' }],
    disponibleDelPago: 0,
    ...sobrescribir,
  }
}

function pagoAplicable(sobrescribir: Partial<PagoAplicable> = {}): PagoAplicable {
  return { idPago: 70, fecha: '2026-09-01T03:00:00Z', concepto: 'Seña del proveedor', importe: 500, disponible: 500, idProveedor: 1, ...sobrescribir }
}

function notaAplicable(sobrescribir: Partial<NotaDeCreditoDisponible> = {}): NotaDeCreditoDisponible {
  return {
    idNotaDeCredito: 80,
    idProveedor: 1,
    numeroExterno: 'NC 0001-00000080',
    fechaComprobante: '2026-09-15',
    total: 700,
    disponible: 700,
    ...sobrescribir,
  }
}

function mockearMedios(
  medios: MedioPagoListado[] = [efectivo, cuentaCorriente, transferencia],
  aplicables: PagoAplicable[] = [],
  toleranciaRedondeo?: number,
  notas: NotaDeCreditoDisponible[] = [],
  extra: { total?: number; pagado?: number; conceptoPorDefecto?: string } = {},
) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/catalogos/medios-pago') return Promise.resolve(medios)
    if (ruta === '/compras/9/pagos-aplicables') {
      return Promise.resolve(
        toleranciaRedondeo === undefined ? { pagos: aplicables, ...extra } : { pagos: aplicables, toleranciaRedondeo, ...extra },
      )
    }
    if (ruta === '/compras/9/notas-de-credito-aplicables') return Promise.resolve({ notas })
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function montar(props: Partial<Parameters<typeof ModalDePagoDeCompra>[0]> = {}) {
  const onCerrar = vi.fn()
  const onPagado = vi.fn()
  const vista = render(
    <ModalDePagoDeCompra
      idCompra={9}
      etiquetaDeLaCompra="0001-00000009"
      saldoPendiente={320}
      onCerrar={onCerrar}
      onPagado={onPagado}
      {...props}
    />,
  )
  return { ...vista, onCerrar, onPagado }
}

/** Espera al DATO (el medio de pago ya cargado), no al `<select>` que se renderiza antes. */
async function esperarMedios() {
  await screen.findByRole('option', { name: 'Efectivo' })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 3, 12, 0, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ModalDePagoDeCompra', () => {
  it('propone el saldo pendiente, la fecha de hoy y no ofrece la cuenta corriente como medio de pago', async () => {
    mockearMedios()
    montar()
    await esperarMedios()

    expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('320,00')
    expect(screen.getByLabelText('Fecha')).toHaveValue('03/10/2026')
    expect(screen.getByLabelText('Fecha').closest('.position-relative')!.querySelector('input[type="date"]')).toHaveAttribute('max', '2026-10-03')
    expect(screen.getByRole('option', { name: 'Transferencia' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Cuenta corriente' })).not.toBeInTheDocument()
    expect(screen.getByText('Saldo pendiente').nextElementSibling).toHaveTextContent(/\$\s320,00/)
  })

  it('resume Total, Ya pagado y Saldo pendiente, y usa el concepto por defecto como placeholder sin leyenda', async () => {
    mockearMedios(undefined, [], undefined, [], { total: 1000, pagado: 680, conceptoPorDefecto: 'Pago Factura A 0001-00000009' })
    montar()
    await esperarMedios()

    await waitFor(() => expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(/\$\s1\.000,00/))
    expect(screen.getByText('Ya pagado').nextElementSibling).toHaveTextContent(/\$\s680,00/)
    expect(screen.getByText('Saldo pendiente').nextElementSibling).toHaveTextContent(/\$\s320,00/)
    expect(screen.getByLabelText('Concepto (opcional)')).toHaveAttribute('placeholder', 'Pago Factura A 0001-00000009')
    expect(screen.queryByText(/Si queda vacío/)).not.toBeInTheDocument()
  })

  it('sin lectura del total y lo pagado los muestra con un guion', async () => {
    mockearMedios()
    montar()
    await esperarMedios()

    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent('—')
    expect(screen.getByText('Ya pagado').nextElementSibling).toHaveTextContent('—')
  })

  it('rotula las columnas de las líneas Medio, Importe y Referencia, sin «(opcional)»', async () => {
    mockearMedios()
    montar()
    await esperarMedios()

    const linea = screen.getByRole('group', { name: 'Línea 1' })
    expect(within(linea).getByText('Medio')).toBeInTheDocument()
    expect(within(linea).getByText('Importe')).toBeInTheDocument()
    expect(within(linea).getByText('Referencia')).toBeInTheDocument()
    expect(screen.queryByText(/\(opcional\)/, { selector: 'div' })).not.toBeInTheDocument()
  })

  it('la sección de pagos ya realizados está siempre y, sin pagos a cuenta, dice que no hay', async () => {
    mockearMedios()
    montar()
    await esperarMedios()

    expect(screen.getByRole('heading', { name: 'Pagos ya realizados para aplicar' })).toBeInTheDocument()
    expect(await screen.findByText('No hay pagos a cuenta de este proveedor.')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Incluir pagos sin proveedor' })).not.toBeInTheDocument()
  })

  it('la tabla de pagos a cuenta tiene las columnas Usar, Pago, Fecha, Concepto, Disponible y A aplicar', async () => {
    mockearMedios(undefined, [pagoAplicable()])
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    const nombres = screen.getAllByRole('columnheader').map((c) => c.textContent)
    expect(nombres).toEqual(['Usar', 'Pago', 'Fecha', 'Concepto', 'Disponible', 'A aplicar'])
    expect(screen.queryByText('No hay pagos a cuenta de este proveedor.')).not.toBeInTheDocument()
  })

  it('con pagos solo sin proveedor oculta la tabla, dice que no hay y ofrece incluirlos', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 71, idProveedor: null, concepto: 'Gasto del turno' })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()

    expect(await screen.findByText('No hay pagos a cuenta de este proveedor.')).toBeInTheDocument()
    await usuario.click(screen.getByRole('checkbox', { name: 'Incluir pagos sin proveedor' }))
    expect(screen.getByRole('checkbox', { name: /Aplicar el pago #71/ })).toBeInTheDocument()
    expect(screen.getByText('sin proveedor')).toBeInTheDocument()
    expect(screen.queryByText('No hay pagos a cuenta de este proveedor.')).not.toBeInTheDocument()
  })

  it('registra el pago con los datos del formulario y avisa una sola vez', async () => {
    mockearMedios()
    apiPostMock.mockResolvedValue(resultado())
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await esperarMedios()

    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Transferencia')
    await usuario.type(screen.getByLabelText('Concepto (opcional)'), '  Pago parcial ')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [{ idMedioPago: 3, importe: 320, referencia: null }],
      concepto: 'Pago parcial',
    })
    expect(onPagado).toHaveBeenCalledWith(resultado())
  })

  it('paga con varios medios: prellena una línea con el saldo, informa lo que falta y manda una línea por medio', async () => {
    mockearMedios()
    apiPostMock.mockResolvedValue(resultado())
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await esperarMedios()

    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
    const importeUno = screen.getByLabelText('Importe de la línea 1')
    await usuario.clear(importeUno)
    await usuario.type(importeUno, '200')
    expect(screen.getByText(/Falta \$\s120,00/)).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Agregar medio' }))
    expect(screen.getByLabelText('Importe de la línea 2')).toHaveValue('120,00')
    expect(screen.getByText('Sin diferencia')).toBeInTheDocument()
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 2'), 'Transferencia')
    await usuario.type(screen.getByLabelText('Referencia de la línea 2'), 'Op 77')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [
        { idMedioPago: 1, importe: 200, referencia: null },
        { idMedioPago: 3, importe: 120, referencia: 'Op 77' },
      ],
      concepto: null,
    })
  })

  it('un total mayor al saldo se acepta: avisa cuánto queda a cuenta y manda las líneas tal cual', async () => {
    mockearMedios()
    apiPostMock.mockResolvedValue(resultado({ disponibleDelPago: 10 }))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await esperarMedios()

    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
    await usuario.click(screen.getByRole('button', { name: 'Agregar medio' }))
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 2'), 'Transferencia')
    await usuario.type(screen.getByLabelText('Importe de la línea 2'), '10')
    expect(screen.getByText(/Quedan \$\s10,00 a cuenta/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Sobra \$\s10,00$/)
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [
        { idMedioPago: 1, importe: 320, referencia: null },
        { idMedioPago: 3, importe: 10, referencia: null },
      ],
      concepto: null,
    })
  })

  describe('cerrar en cero', () => {
    async function escribirLinea(usuario: ReturnType<typeof userEvent.setup>, importe: string) {
      await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
      const campo = screen.getByLabelText('Importe de la línea 1')
      await usuario.clear(campo)
      await usuario.type(campo, importe)
    }

    const tilde = () => screen.queryByRole('checkbox', { name: /Cerrar en cero/ })

    it('no ofrece el tilde si el servidor no informó la tolerancia', async () => {
      mockearMedios()
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await esperarMedios()
      await escribirLinea(usuario, '316,5')

      expect(tilde()).not.toBeInTheDocument()
    })

    it('no se ofrece mientras no haya diferencia', async () => {
      mockearMedios(undefined, [], 500)
      montar()
      await esperarMedios()

      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Sin diferencia'))
      expect(tilde()).not.toBeInTheDocument()
    })

    it('pagando de menos dentro de la tolerancia se ofrece en una línea, con «Se perdonan», y manda cerrarEnCero', async () => {
      mockearMedios(undefined, [], 500)
      apiPostMock.mockResolvedValue(resultado({ redondeo: 3.5 }))
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onPagado } = montar()
      await esperarMedios()

      await escribirLinea(usuario, '316,5')
      const casilla = await screen.findByRole('checkbox', { name: /Cerrar en cero/ })
      expect(casilla).toHaveAccessibleName(/^Cerrar en cero \(Se perdonan \$\s3,50\)$/)
      await usuario.click(casilla)
      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

      await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
        fecha: '2026-10-03',
        lineas: [{ idMedioPago: 1, importe: 316.5, referencia: null }],
        concepto: null,
        cerrarEnCero: true,
      })
    })

    it('pagando de más dentro de la tolerancia dice «Se absorben» y no anuncia crédito a favor', async () => {
      mockearMedios(undefined, [], 500)
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await esperarMedios()

      await escribirLinea(usuario, '389,75')
      const casilla = await screen.findByRole('checkbox', { name: /Cerrar en cero/ })
      expect(casilla).toHaveAccessibleName(/\(Se absorben \$\s69,75\)$/)
      await usuario.click(casilla)

      expect(screen.queryByText(/a cuenta$/)).not.toBeInTheDocument()
    })

    it('se ofrece justo en la tolerancia y deja de ofrecerse un centavo más allá', async () => {
      mockearMedios(undefined, [], 10)
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await esperarMedios()

      await escribirLinea(usuario, '310')
      expect(await screen.findByRole('checkbox', { name: /Cerrar en cero \(Se perdonan \$\s10,00\)/ })).toBeInTheDocument()

      const campo = screen.getByLabelText('Importe de la línea 1')
      await usuario.clear(campo)
      await usuario.type(campo, '309,99')
      expect(tilde()).not.toBeInTheDocument()

      await usuario.clear(campo)
      await usuario.type(campo, '330')
      expect(await screen.findByRole('checkbox', { name: /Cerrar en cero \(Se absorben \$\s10,00\)/ })).toBeInTheDocument()
      await usuario.clear(campo)
      await usuario.type(campo, '330,01')
      expect(tilde()).not.toBeInTheDocument()
    })

    it('pasada la tolerancia el tilde desaparece aunque estuviera marcado y no viaja', async () => {
      mockearMedios(undefined, [], 10)
      apiPostMock.mockResolvedValue(resultado())
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onPagado } = montar()
      await esperarMedios()

      await escribirLinea(usuario, '316,5')
      await usuario.click(await screen.findByRole('checkbox', { name: /Cerrar en cero/ }))
      expect(tilde()).toBeChecked()

      const campo = screen.getByLabelText('Importe de la línea 1')
      await usuario.clear(campo)
      await usuario.type(campo, '200')
      expect(tilde()).not.toBeInTheDocument()

      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))
      await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
      expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('cerrarEnCero')
    })

    it('el tilde destildado al salir de la tolerancia no reaparece tildado al volver a entrar', async () => {
      mockearMedios(undefined, [], 10)
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await esperarMedios()

      await escribirLinea(usuario, '316,5')
      await usuario.click(await screen.findByRole('checkbox', { name: /Cerrar en cero/ }))
      expect(tilde()).toBeChecked()

      const campo = screen.getByLabelText('Importe de la línea 1')
      await usuario.clear(campo)
      await usuario.type(campo, '200')
      expect(tilde()).not.toBeInTheDocument()
      await usuario.clear(campo)
      await usuario.type(campo, '316,5')

      expect(await screen.findByRole('checkbox', { name: /Cerrar en cero/ })).not.toBeChecked()
    })

    describe('con lo aplicado cubriendo el saldo no hay dinero nuevo', () => {
      async function aplicarYAgregarUnMedio(usuario: ReturnType<typeof userEvent.setup>, aplicado: string) {
        await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })
        await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
        const aplicar = screen.getByLabelText('Importe a aplicar del pago #70')
        await usuario.clear(aplicar)
        await usuario.type(aplicar, aplicado)
        await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
        const importe = screen.getByLabelText('Importe de la línea 1')
        await usuario.clear(importe)
        await usuario.type(importe, '10')
      }

      const MENSAJE = 'Con lo aplicado ya se cubre el saldo: quitá los medios o bajá lo aplicado.'

      it.each([
        ['dentro de la tolerancia', '420'],
        ['más allá de la tolerancia', '820,01'],
        ['justo en el saldo', '320'],
      ])('aplicado %s más un medio: lo dice, no ofrece cerrar en cero ni crédito a cuenta y no llama al servidor', async (_caso, aplicado) => {
        mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 2000 })], 500)
        const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        montar()
        await aplicarYAgregarUnMedio(usuario, aplicado)

        expect(screen.getByText(MENSAJE)).toBeInTheDocument()
        expect(tilde()).not.toBeInTheDocument()
        expect(screen.queryByText(/a cuenta$/)).not.toBeInTheDocument()

        await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))
        expect(screen.getByRole('alert')).toHaveTextContent(MENSAJE)
        expect(screen.getByRole('alert')).not.toHaveTextContent(/Cerrar en cero/)
        expect(apiPostMock).not.toHaveBeenCalled()
      })

      it('al quitar el medio el mensaje desaparece y el pago aplicado dentro de la tolerancia vuelve a poder cerrarse en cero', async () => {
        mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 2000 })], 500)
        const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        montar()
        await aplicarYAgregarUnMedio(usuario, '420')

        await usuario.click(screen.getByRole('button', { name: 'Quitar línea 1' }))

        expect(screen.queryByText(MENSAJE)).not.toBeInTheDocument()
        expect(await screen.findByRole('checkbox', { name: /Cerrar en cero \(Se absorben/ })).toBeInTheDocument()
      })
    })

    describe('aplicando pagos a cuenta por encima del saldo', () => {
      it('con «Cerrar en cero» tildado deja aplicar hasta la tolerancia, sin líneas, y manda cerrarEnCero', async () => {
        mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 1000 })], 500)
        apiPostMock.mockResolvedValue(resultado({ pago: null, disponibleDelPago: null, redondeo: -100 }))
        const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        const { onPagado } = montar()
        await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

        await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
        const aplicar = screen.getByLabelText('Importe a aplicar del pago #70')
        expect(aplicar).toHaveValue('320,00')
        await usuario.clear(aplicar)
        await usuario.type(aplicar, '420')
        await usuario.click(await screen.findByRole('checkbox', { name: /Cerrar en cero \(Se absorben \$\s100,00\)/ }))
        await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

        await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
        expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
          fecha: '2026-10-03',
          lineas: [],
          concepto: null,
          aplicaciones: [{ idPago: 70, importe: 420 }],
          cerrarEnCero: true,
        })
      })

      it('sin el tilde lo rechaza sin llamar al servidor y dice cómo seguir', async () => {
        mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 1000 })], 500)
        const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        montar()
        await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

        await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
        const aplicar = screen.getByLabelText('Importe a aplicar del pago #70')
        await usuario.clear(aplicar)
        await usuario.type(aplicar, '420')
        await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

        expect(screen.getByRole('alert')).toHaveTextContent('Lo aplicado supera el saldo pendiente: tildá "Cerrar en cero" o bajá el importe a aplicar.')
        expect(apiPostMock).not.toHaveBeenCalled()
      })

      it('un centavo más allá de la tolerancia lo rechaza aunque esté tildado', async () => {
        mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 2000 })], 500)
        const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        montar()
        await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

        await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
        const aplicar = screen.getByLabelText('Importe a aplicar del pago #70')
        await usuario.clear(aplicar)
        await usuario.type(aplicar, '820,01')
        expect(tilde()).not.toBeInTheDocument()
        await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

        expect(screen.getByRole('alert')).toHaveTextContent(/supera el saldo pendiente en más de \$\s500,00 de tolerancia/)
        expect(apiPostMock).not.toHaveBeenCalled()

        await usuario.clear(aplicar)
        await usuario.type(aplicar, '820')
        expect(await screen.findByRole('checkbox', { name: /Cerrar en cero \(Se absorben \$\s500,00\)/ })).toBeInTheDocument()
      })
    })
  })

  /** Los manejadores de un mismo render, tomados antes de que cualquier evento lo reemplace por uno más nuevo. */
  function manejadoresDelRender(elemento: HTMLElement) {
    const clave = Object.keys(elemento).find((k) => k.startsWith('__reactProps$'))!
    return (elemento as unknown as Record<string, { onChange: (e: unknown) => void }>)[clave]
  }

  it('dos tildes de pagos despachados con la misma foto del render persisten los dos', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 }), pagoAplicable({ idPago: 71, disponible: 100 })])
    montar()
    const primero = manejadoresDelRender(await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ }))
    const segundo = manejadoresDelRender(screen.getByRole('checkbox', { name: /Aplicar el pago #71/ }))

    act(() => {
      primero.onChange({ target: { checked: true } })
      segundo.onChange({ target: { checked: true } })
    })

    expect(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Aplicar el pago #71/ })).toBeChecked()
  })

  it('dos ediciones de «A aplicar» con la misma foto del render persisten las dos', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 }), pagoAplicable({ idPago: 71, disponible: 100 })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })
    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #71/ }))
    const primero = manejadoresDelRender(screen.getByLabelText('Importe a aplicar del pago #70'))
    const segundo = manejadoresDelRender(screen.getByLabelText('Importe a aplicar del pago #71'))

    act(() => {
      primero.onChange({ target: { value: '30' }, currentTarget: { value: '30' } })
      segundo.onChange({ target: { value: '40' }, currentTarget: { value: '40' } })
    })

    expect(screen.getByLabelText('Importe a aplicar del pago #70')).toHaveValue('30,00')
    expect(screen.getByLabelText('Importe a aplicar del pago #71')).toHaveValue('40,00')
  })

  it('el error se muestra abajo, pegado al pie con «Registrar pago», y se acerca a la vista', async () => {
    mockearMedios()
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await esperarMedios()

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    const alerta = await screen.findByRole('alert')
    expect(screen.getByRole('status').compareDocumentPosition(alerta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(scrollIntoView).toHaveBeenCalled()
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it('la referencia sugiere «N.º de transferencia, cheque…»', async () => {
    mockearMedios()
    montar()
    await esperarMedios()

    expect(screen.getByLabelText('Referencia de la línea 1')).toHaveAttribute('placeholder', 'N.º de transferencia, cheque…')
  })

  it('una línea sin medio de pago se rechaza sin llamar al servidor', async () => {
    mockearMedios()
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await esperarMedios()

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    expect(screen.getByText('Línea 1: elegí el medio de pago.')).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('lista los pagos a cuenta aplicables y al tildar uno propone el menor entre su disponible y lo que falta', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 500 }), pagoAplicable({ idPago: 71, disponible: 200 })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    expect(screen.getByLabelText('Importe a aplicar del pago #70')).toBeDisabled()
    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    expect(screen.getByLabelText('Importe a aplicar del pago #70')).toHaveValue('320,00')

    expect(screen.getByRole('checkbox', { name: /Aplicar el pago #71/ })).toBeDisabled()
    expect(screen.getByLabelText('Importe a aplicar del pago #71')).toBeDisabled()
  })

  it('muestra la fecha de cada pago y oculta los sin proveedor hasta tildar «Incluir pagos sin proveedor»', async () => {
    mockearMedios(undefined, [
      pagoAplicable({ idPago: 70, fecha: '2026-09-01T15:00:00Z' }),
      pagoAplicable({ idPago: 71, idProveedor: null, concepto: 'Gasto del turno' }),
    ])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    expect(screen.getByText(new Date('2026-09-01T15:00:00Z').toLocaleDateString('es-AR'))).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Aplicar el pago #71/ })).not.toBeInTheDocument()

    await usuario.click(screen.getByRole('checkbox', { name: 'Incluir pagos sin proveedor' }))
    expect(screen.getByRole('checkbox', { name: /Aplicar el pago #71/ })).toBeInTheDocument()
    expect(screen.getByText('Gasto del turno')).toBeInTheDocument()
  })

  it('al tildar un pago a cuenta la línea precargada baja a lo que resta, y al destildar vuelve al saldo', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('220,00')

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('320,00')
  })

  it('un importe que quien paga ya editó no se pisa al tildar un pago a cuenta', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    const importe = screen.getByLabelText('Importe de la línea 1')
    await usuario.clear(importe)
    await usuario.type(importe, '150')
    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))

    expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('150,00')
  })

  it('si los pagos a cuenta cubren el saldo la línea queda vacía y el pedido solo aplica, sin líneas ni concepto', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 500 })])
    apiPostMock.mockResolvedValue(resultado({ pago: null, disponibleDelPago: null }))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.type(screen.getByLabelText('Concepto (opcional)'), 'No debería viajar')
    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [],
      concepto: null,
      aplicaciones: [{ idPago: 70, importe: 320 }],
    })
  })

  it('un importe tipeado en una línea sin medio no se descarta: lo avisa y no llama al servidor', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    const importe = screen.getByLabelText('Importe de la línea 1')
    await usuario.clear(importe)
    await usuario.type(importe, '220')
    expect(screen.getByRole('status')).toHaveTextContent('Sin diferencia')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    expect(screen.getByText('Elegí el medio de la línea 1.')).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('un pago parcial solo con pagos aplicados es válido: la línea precargada sin tocar no cuenta y el chip dice cuánto falta', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
    apiPostMock.mockResolvedValue(resultado({ pago: null, disponibleDelPago: null }))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    expect(screen.getByRole('status')).toHaveTextContent(/^Falta \$\s220,00$/)
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [],
      concepto: null,
      aplicaciones: [{ idPago: 70, importe: 100 }],
    })
  })

  describe('líneas de pago con pagos aplicados', () => {
    it('sin nada aplicado no deja quitar la última línea; con algo aplicado sí, hasta cero', async () => {
      mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

      expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toHaveAttribute(
        'title',
        'Sin pagos aplicados, tiene que quedar al menos un medio',
      )

      await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
      expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toBeEnabled()
      await usuario.click(screen.getByRole('button', { name: 'Quitar línea 1' }))

      expect(screen.queryByLabelText('Importe de la línea 1')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Agregar medio' })).toBeInTheDocument()
    })

    it('al destildar el único pago aplicado, sin líneas, vuelve una línea para pagar', async () => {
      mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

      await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
      await usuario.click(screen.getByRole('button', { name: 'Quitar línea 1' }))
      await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))

      expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('320,00')
      expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toBeDisabled()
    })

    it('el resumen muestra A pagar e Ingresado y el chip solo dice Falta, Sobra o Sin diferencia', async () => {
      mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })
      const chip = screen.getByRole('status')

      expect(chip.textContent).toBe('Sin diferencia')
      expect(screen.getByText('A pagar').parentElement).toHaveTextContent(/A pagar\s\$\s320,00/)
      expect(screen.getByText('Ingresado').parentElement).toHaveTextContent(/Ingresado\s\$\s320,00/)

      await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
      expect(chip).toHaveTextContent(/^Falta \$\s220,00$/)
      expect(screen.getByText('A pagar').parentElement).toHaveTextContent(/A pagar\s\$\s220,00/)
      expect(screen.getByText('Ingresado').parentElement).toHaveTextContent(/Ingresado\s\$\s0,00/)

      await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
      expect(chip.textContent).toBe('Sin diferencia')
    })
  })

  it('con pagos a cuenta y sin medio en las líneas no paga dinero nuevo: manda solo las aplicaciones', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 500 })])
    apiPostMock.mockResolvedValue(resultado({ pago: null, disponibleDelPago: null }))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [],
      concepto: null,
      aplicaciones: [{ idPago: 70, importe: 320 }],
    })
  })

  it('combina un pago a cuenta con dinero nuevo en la misma solicitud', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
    apiPostMock.mockResolvedValue(resultado())
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
    const importe = screen.getByLabelText('Importe de la línea 1')
    await usuario.clear(importe)
    await usuario.type(importe, '220')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
      fecha: '2026-10-03',
      lineas: [{ idMedioPago: 1, importe: 220, referencia: null }],
      concepto: null,
      aplicaciones: [{ idPago: 70, importe: 100 }],
    })
  })

  it('aplicar más que el disponible del pago se rechaza sin llamar al servidor', async () => {
    mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })])
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

    await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
    const importe = screen.getByLabelText('Importe a aplicar del pago #70')
    await usuario.clear(importe)
    await usuario.type(importe, '150')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    expect(screen.getByText(/El pago #70 tiene disponible \$\s100,00/)).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('si los pagos a cuenta no cargan lo avisa y deja pagar solo con líneas', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/catalogos/medios-pago') return Promise.resolve([efectivo])
      if (ruta === '/compras/9/notas-de-credito-aplicables') return Promise.resolve({ notas: [] })
      return Promise.reject(new ErrorApi(500, 'error_interno', 'Falló la carga de pagos a cuenta.'))
    })
    apiPostMock.mockResolvedValue(resultado())
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()

    expect(await screen.findByText('Falló la carga de pagos a cuenta.')).toBeInTheDocument()
    await esperarMedios()
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
  })

  it('un doble click manda un solo POST y deja toda la ventana inerte mientras el pago está en vuelo', async () => {
    mockearMedios()
    let resolverPago: (valor: ResultadoDePagoDeCompra) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolverPago = resolve)))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await esperarMedios()
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')

    const registrar = screen.getByRole('button', { name: 'Registrar pago' })
    await usuario.dblClick(registrar)

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Registrando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(screen.getByLabelText('Importe de la línea 1')).toBeDisabled()
    expect(screen.getByLabelText('Fecha')).toBeDisabled()
    expect(screen.getByLabelText('Medio de la línea 1')).toBeDisabled()
    expect(screen.getByLabelText('Concepto (opcional)')).toBeDisabled()

    await act(async () => resolverPago(resultado()))
    expect(onPagado).toHaveBeenCalledTimes(1)
  })

  it('dos clicks en el mismo tick, antes de que React deshabilite el botón, mandan un solo POST', async () => {
    mockearMedios()
    apiPostMock.mockImplementation(() => new Promise(() => {}))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    montar()
    await esperarMedios()
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')

    const registrar = screen.getByRole('button', { name: 'Registrar pago' })
    act(() => {
      fireEvent.click(registrar)
      fireEvent.click(registrar)
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })

  it('un error del servidor se muestra tal cual, deja reintentar y no avisa un pago', async () => {
    mockearMedios()
    apiPostMock.mockRejectedValueOnce(
      new ErrorApi(409, 'pago_excede_saldo_pendiente', 'El importe del pago supera el saldo pendiente de la compra.'),
    )
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado } = montar()
    await esperarMedios()
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    expect(await screen.findByText('El importe del pago supera el saldo pendiente de la compra.')).toBeInTheDocument()
    expect(onPagado).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeEnabled()
    expect(screen.getByLabelText('Importe de la línea 1')).toBeEnabled()
  })

  it('no permite registrar hasta que llegan los medios de pago y los pagos a cuenta', async () => {
    const resolvers: Record<string, (valor: unknown) => void> = {}
    apiGetMock.mockImplementation((ruta: string) => new Promise((resolve) => (resolvers[ruta] = resolve)))
    montar()

    expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeDisabled()

    await act(async () => resolvers['/catalogos/medios-pago']([efectivo]))
    await esperarMedios()
    expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeDisabled()

    await act(async () => resolvers['/compras/9/pagos-aplicables']({ pagos: [] }))
    expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeDisabled()

    await act(async () => resolvers['/compras/9/notas-de-credito-aplicables']({ notas: [] }))
    expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeEnabled()
  })

  it('si los medios no cargan lo dice y no ofrece ninguno', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/catalogos/medios-pago') return Promise.reject(new ErrorApi(500, 'error_interno', 'Falló la carga de medios.'))
      if (ruta === '/compras/9/notas-de-credito-aplicables') return Promise.resolve({ notas: [] })
      return Promise.resolve({ pagos: [] })
    })
    montar()

    expect(await screen.findByText('Falló la carga de medios.')).toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })

  describe('notas de crédito', () => {
    const etiquetaCheck = /Usar la nota de crédito NC 0001-00000080/

    it('al tildar una nota propone el menor entre su disponible y lo que falta, y comparte el tope con los pagos a cuenta', async () => {
      mockearMedios(undefined, [pagoAplicable({ idPago: 70, disponible: 100 })], undefined, [
        notaAplicable({ disponible: 700 }),
        notaAplicable({ idNotaDeCredito: 81, numeroExterno: 'NC 0001-00000081', disponible: 50 }),
      ])
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await screen.findByRole('checkbox', { name: etiquetaCheck })
      await screen.findByRole('checkbox', { name: /Aplicar el pago #70/ })

      expect(screen.getByLabelText(/Importe a aplicar de la nota de crédito NC 0001-00000080/)).toBeDisabled()
      await usuario.click(screen.getByRole('checkbox', { name: /Aplicar el pago #70/ }))
      await usuario.click(screen.getByRole('checkbox', { name: etiquetaCheck }))

      expect(screen.getByLabelText(/Importe a aplicar de la nota de crédito NC 0001-00000080/)).toHaveValue('220,00')
      expect(screen.getByRole('checkbox', { name: /Usar la nota de crédito NC 0001-00000081/ })).toBeDisabled()
      expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('')
    })

    it('un pedido solo con crédito de una nota manda notasDeCredito sin líneas y avisa con el pago ausente', async () => {
      mockearMedios(undefined, [], undefined, [notaAplicable({ disponible: 700 })])
      apiPostMock.mockResolvedValue(
        resultado({
          pago: null,
          disponibleDelPago: null,
          notasDeCredito: [
            { idAplicacion: 3, idNotaDeCredito: 80, numeroExterno: 'NC 0001-00000080', importe: 320, fecha: '2026-10-03T03:00:00Z', origen: 'Manual' },
          ],
        }),
      )
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onPagado } = montar()
      await screen.findByRole('checkbox', { name: etiquetaCheck })

      await usuario.click(screen.getByRole('checkbox', { name: etiquetaCheck }))
      expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('')
      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

      await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
        fecha: '2026-10-03',
        lineas: [],
        concepto: null,
        notasDeCredito: [{ idNotaDeCredito: 80, importe: 320 }],
      })
      expect(onPagado.mock.calls[0][0].pago).toBeNull()
    })

    it('combina una nota que cubre parte del saldo con dinero nuevo por el resto', async () => {
      mockearMedios(undefined, [], undefined, [notaAplicable({ disponible: 100 })])
      apiPostMock.mockResolvedValue(resultado())
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onPagado } = montar()
      await screen.findByRole('checkbox', { name: etiquetaCheck })

      await usuario.click(screen.getByRole('checkbox', { name: etiquetaCheck }))
      expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('220,00')
      await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

      await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/9', {
        fecha: '2026-10-03',
        lineas: [{ idMedioPago: 1, importe: 220, referencia: null }],
        concepto: null,
        notasDeCredito: [{ idNotaDeCredito: 80, importe: 100 }],
      })
    })

    it('aplicar más que el disponible de la nota se rechaza sin llamar al servidor', async () => {
      mockearMedios(undefined, [], undefined, [notaAplicable({ disponible: 100 })])
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      montar()
      await screen.findByRole('checkbox', { name: etiquetaCheck })

      await usuario.click(screen.getByRole('checkbox', { name: etiquetaCheck }))
      const importe = screen.getByLabelText(/Importe a aplicar de la nota de crédito NC 0001-00000080/)
      await usuario.clear(importe)
      await usuario.type(importe, '150')
      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

      expect(screen.getByText(/La nota de crédito NC 0001-00000080 tiene disponible \$\s100,00/)).toBeInTheDocument()
      expect(apiPostMock).not.toHaveBeenCalled()
    })

    it('si las notas no cargan lo avisa y deja pagar solo con líneas', async () => {
      apiGetMock.mockImplementation((ruta: string) => {
        if (ruta === '/catalogos/medios-pago') return Promise.resolve([efectivo])
        if (ruta === '/compras/9/pagos-aplicables') return Promise.resolve({ pagos: [] })
        return Promise.reject(new ErrorApi(500, 'error_interno', 'Falló la carga de notas.'))
      })
      apiPostMock.mockResolvedValue(resultado())
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onPagado } = montar()

      expect(await screen.findByText('Falló la carga de notas.')).toBeInTheDocument()
      await esperarMedios()
      await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

      await waitFor(() => expect(onPagado).toHaveBeenCalledTimes(1))
      expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('notasDeCredito')
    })

    it('un error de aplicación del servidor se muestra tal cual y deja reintentar', async () => {
      mockearMedios(undefined, [], undefined, [notaAplicable({ disponible: 100 })])
      apiPostMock.mockRejectedValueOnce(
        new ErrorApi(409, 'aplicacion_excede_disponible', 'La nota de crédito ya no tiene ese crédito disponible.'),
      )
      const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onPagado } = montar()
      await screen.findByRole('checkbox', { name: etiquetaCheck })

      await usuario.click(screen.getByRole('checkbox', { name: etiquetaCheck }))
      await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
      await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

      expect(await screen.findByText('La nota de crédito ya no tiene ese crédito disponible.')).toBeInTheDocument()
      expect(onPagado).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Registrar pago' })).toBeEnabled()
    })
  })

  it('un pago que resuelve con el modal ya desmontado no avisa', async () => {
    mockearMedios()
    let resolverPago: (valor: ResultadoDePagoDeCompra) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolverPago = resolve)))
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { onPagado, unmount } = montar()
    await esperarMedios()
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    unmount()
    await act(async () => resolverPago(resultado()))

    expect(onPagado).not.toHaveBeenCalled()
  })
})
