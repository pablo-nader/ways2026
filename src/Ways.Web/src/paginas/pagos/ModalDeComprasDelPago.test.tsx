import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ErrorApi } from '../../api/cliente'
import type { AplicacionDePagoListada, PagoDeAdministracionListado } from '../../api/tipos'
import { Toaster } from '../../toasts/Toaster'
import { ModalDeComprasDelPago } from './ModalDeComprasDelPago'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (ruta: string) => apiGetMock(ruta),
    post: (ruta: string) => apiPostMock(ruta),
    put: (ruta: string, cuerpo: unknown) => apiPutMock(ruta, cuerpo),
    delete: (ruta: string) => apiDeleteMock(ruta),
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

function aplicacion(idAplicacion: number, importe: number, numeroCompra: string): AplicacionDePagoListada {
  return { idAplicacion, idComprobanteCompra: idAplicacion + 10, numeroCompra, importe, fecha: '2026-12-02T12:00:00Z' }
}

function pagoDe(importe: number, aplicaciones: AplicacionDePagoListada[], extra: Partial<PagoDeAdministracionListado> = {}): PagoDeAdministracionListado {
  const aplicado = aplicaciones.reduce((suma, a) => suma + a.importe, 0)
  return {
    id: 60,
    idEmpresa: 1,
    idPuntoVenta: 7,
    categoria: 'Proveedor',
    idProveedor: 1,
    concepto: 'Pago facturas',
    importe,
    idMovimientoPersonal: null,
    conciliado: false,
    aplicado,
    disponible: Math.round((importe - aplicado) * 100) / 100,
    aplicaciones,
    ...extra,
  } as PagoDeAdministracionListado
}

const A = () => aplicacion(1, 600, 'FC-1')
const B = () => aplicacion(2, 300, 'FC-2')

/** Lo que responden las lecturas: el pago releído, el saldo y la fecha de cada compra y la tolerancia. */
let servidor: { pago: PagoDeAdministracionListado; saldos: Record<number, number>; tolerancia: string }

function responderLecturas() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/pagos/administracion/60') return Promise.resolve(servidor.pago)
    if (ruta.startsWith('/parametros/tolerancia_redondeo_pago_proveedor?')) {
      return Promise.resolve({ clave: 'tolerancia_redondeo_pago_proveedor', valor: servidor.tolerancia })
    }
    const compra = /^\/compras\/(\d+)$/.exec(ruta)
    if (compra) {
      const id = Number(compra[1])
      return Promise.resolve({ id, idPuntoVenta: 7, fechaComprobante: `2026-11-${id}`, saldoPendiente: servidor.saldos[id] ?? 0 })
    }
    return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
  })
}

const onCerrar = vi.fn()

async function montar(
  pago: PagoDeAdministracionListado,
  opciones: { saldos?: Record<number, number>; tolerancia?: string } = {},
) {
  servidor = { pago, saldos: opciones.saldos ?? { 11: 1000, 12: 1000 }, tolerancia: opciones.tolerancia ?? '500' }
  responderLecturas()
  render(
    <MemoryRouter>
      <ModalDeComprasDelPago pago={pago} destinatario="Distribuidora Sur" onCerrar={onCerrar} />
      <Toaster />
    </MemoryRouter>,
  )
  const dialogo = within(screen.getByRole('dialog', { name: 'Compras de este pago' }))
  // web-test-data-gates: la fecha de la compra solo aparece cuando su lectura aterrizó.
  if (pago.aplicaciones!.length > 0) await dialogo.findByText(`${pago.aplicaciones![0].idComprobanteCompra}/11/2026`)
  return dialogo
}

type Dialogo = Awaited<ReturnType<typeof montar>>

const lecturasDelPago = () => apiGetMock.mock.calls.filter(([ruta]) => ruta === '/pagos/administracion/60').length
const cuerpo = () => document.querySelector<HTMLElement>('.ws-compras-del-pago')!

const campo = (dialogo: Dialogo, numero: string) => dialogo.getByLabelText(`Importe aplicado a ${numero}`)
const chip = (dialogo: Dialogo) => dialogo.getByText('Sin aplicar del pago').parentElement!
const fila = (dialogo: Dialogo, numero: string) => dialogo.getByText(numero).closest('tr')!
const guardar = (dialogo: Dialogo) => dialogo.queryByRole('button', { name: 'Guardar cambios' })

async function escribir(dialogo: Dialogo, numero: string, valor: string) {
  await userEvent.clear(campo(dialogo, numero))
  if (valor) await userEvent.type(campo(dialogo, numero), valor)
  await userEvent.tab()
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  apiDeleteMock.mockReset()
  onCerrar.mockReset()
})

describe('ModalDeComprasDelPago — lectura', () => {
  it('muestra cada compra con su fecha, pendiente, importe aplicado editable y enlace', async () => {
    const dialogo = await montar(pagoDe(1000, [A(), B()]), { saldos: { 11: 250, 12: 0 } })

    expect(dialogo.getByText(/^Distribuidora Sur · \$\s1\.000,00$/)).toBeInTheDocument()
    expect(within(fila(dialogo, 'FC-1')).getByText(/\$\s250,00/)).toBeInTheDocument()
    expect(within(fila(dialogo, 'FC-2')).getByText('—')).toBeInTheDocument()
    expect(campo(dialogo, 'FC-1')).toHaveValue('600,00')
    const enlace = dialogo.getByRole('link', { name: 'Ver compra FC-1 en una pestaña nueva' })
    expect(enlace).toHaveAttribute('href', '/compras/11')
    expect(enlace).toHaveAttribute('target', '_blank')
    expect(enlace).toHaveAttribute('title', 'Ver compra')
    expect(chip(dialogo)).toHaveTextContent(/\$\s100,00/)
    expect(guardar(dialogo)).not.toBeInTheDocument()
  })

  it('todos los encabezados de datos ordenan; la columna de acciones no', async () => {
    const dialogo = await montar(pagoDe(1000, [A(), B()]))

    const encabezados = dialogo.getAllByRole('columnheader').filter((th) => th.textContent !== 'Acciones')
    expect(encabezados.map((th) => th.textContent)).toEqual(['Compra', 'Fecha', 'Pendiente de la compra', 'Aplicado'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()

    const aplicado = dialogo.getByRole('columnheader', { name: 'Aplicado' })
    await userEvent.click(within(aplicado).getByRole('button'))
    expect(aplicado).toHaveAttribute('aria-sort', 'ascending')
    expect(dialogo.getAllByRole('row')[1]).toHaveTextContent('FC-2')
  })

  it('escribir un importe no reordena las filas: el orden usa lo guardado', async () => {
    const dialogo = await montar(pagoDe(1000, [A(), B()]))
    await userEvent.click(within(dialogo.getByRole('columnheader', { name: 'Aplicado' })).getByRole('button'))

    await escribir(dialogo, 'FC-2', '700')

    expect(dialogo.getAllByRole('row')[1]).toHaveTextContent('FC-2')
  })

  it('si no se pueden leer las compras, avisa, deja los importes inertes y permite reintentar', async () => {
    const pago = pagoDe(1000, [A()])
    servidor = { pago, saldos: { 11: 0 }, tolerancia: '500' }
    apiGetMock.mockImplementation(() => Promise.reject(new TypeError('sin red')))
    render(
      <MemoryRouter>
        <ModalDeComprasDelPago pago={pago} destinatario="X" onCerrar={onCerrar} />
      </MemoryRouter>,
    )
    const dialogo = within(screen.getByRole('dialog'))

    expect(await dialogo.findByRole('alert')).toHaveTextContent('No se pudieron cargar las compras del pago.')
    expect(campo(dialogo, 'FC-1')).toBeDisabled()

    responderLecturas()
    await userEvent.click(dialogo.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(campo(dialogo, 'FC-1')).toBeEnabled())
    expect(dialogo.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('ModalDeComprasDelPago — bloqueos', () => {
  it.each([
    ['un período conciliado', { conciliado: true }, 'Período conciliado'],
    ['un pago de personal', { idMovimientoPersonal: 4 }, 'Se corrige desde Personal'],
  ])('%s queda en solo lectura', async (_caso, extra, motivo) => {
    const dialogo = await montar(pagoDe(1000, [aplicacion(1, 999, 'FC-1')], extra))

    expect(dialogo.queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(fila(dialogo, 'FC-1')).getByText(/\$\s999,00/)).toBeInTheDocument()
    const quitar = dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' })
    expect(quitar).toBeDisabled()
    expect(quitar).toHaveAttribute('title', motivo)
    expect(dialogo.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(guardar(dialogo)).not.toBeInTheDocument()
  })
})

describe('ModalDeComprasDelPago — cerrar en cero (caso del dueño)', () => {
  it('10.000 aplicado a 9.999,95: ofrece perdonar 0,05 y lo cierra con el ajuste de redondeo', async () => {
    apiPostMock.mockResolvedValue({})
    const dialogo = await montar(pagoDe(10000, [aplicacion(1, 9999.95, 'FC-1')]), { saldos: { 11: 0 } })
    expect(chip(dialogo)).toHaveTextContent(/\$\s0,05/)

    const casilla = dialogo.getByRole('checkbox', { name: /Cerrar en cero \(se perdonan \$\s0,05 sin aplicar\)/ })
    await userEvent.click(casilla)
    expect(chip(dialogo)).toHaveTextContent('Sin diferencia')
    await userEvent.click(guardar(dialogo)!)

    await waitFor(() => expect(onCerrar).toHaveBeenCalledWith(true))
    expect(apiPostMock).toHaveBeenCalledExactlyOnceWith('/pagos/60/ajuste-de-redondeo')
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(await screen.findByText('Aplicaciones actualizadas.')).toBeInTheDocument()
  })

  it('pedir 10.000 sobre una compra de 9.999,95: informa lo que se absorbe y alcanza con el PUT', async () => {
    apiPutMock.mockResolvedValue({})
    const dialogo = await montar(pagoDe(10000, [aplicacion(1, 9000, 'FC-1')]), { saldos: { 11: 999.95 } })

    await escribir(dialogo, 'FC-1', '10000')

    expect(dialogo.getByText(/^Se absorben \$\s0,05 de más en la compra\.$/)).toBeInTheDocument()
    expect(dialogo.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(chip(dialogo)).toHaveTextContent('Sin diferencia')
    await userEvent.click(guardar(dialogo)!)

    await waitFor(() => expect(onCerrar).toHaveBeenCalledWith(true))
    expect(apiPutMock).toHaveBeenCalledExactlyOnceWith('/pagos/60/aplicaciones/1', { importe: 10000 })
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('con más sin aplicar que la tolerancia no se ofrece', async () => {
    const dialogo = await montar(pagoDe(1000, [A()]), { tolerancia: '100' })

    expect(dialogo.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('cambiar un importe destilda el cierre en cero', async () => {
    const dialogo = await montar(pagoDe(1000, [aplicacion(1, 990, 'FC-1')]))
    await userEvent.click(dialogo.getByRole('checkbox'))

    await escribir(dialogo, 'FC-1', '995')

    expect(dialogo.getByRole('checkbox')).not.toBeChecked()
  })
})

describe('ModalDeComprasDelPago — guardar', () => {
  it('envía primero las bajas y después las subas, y por último el cierre en cero', async () => {
    const orden: string[] = []
    apiPutMock.mockImplementation((ruta: string, cuerpo: { importe: number }) => {
      orden.push(`${ruta} ${cuerpo.importe}`)
      return Promise.resolve({})
    })
    apiPostMock.mockImplementation((ruta: string) => {
      orden.push(ruta)
      return Promise.resolve({})
    })
    const dialogo = await montar(pagoDe(1000, [A(), B()]))

    await escribir(dialogo, 'FC-1', '650')
    await escribir(dialogo, 'FC-2', '200')
    await userEvent.click(dialogo.getByRole('checkbox'))
    await userEvent.click(guardar(dialogo)!)

    await waitFor(() => expect(onCerrar).toHaveBeenCalledWith(true))
    expect(orden).toEqual(['/pagos/60/aplicaciones/2 200', '/pagos/60/aplicaciones/1 650', '/pagos/60/ajuste-de-redondeo'])
  })

  it('un error local muestra el motivo y no ofrece guardar', async () => {
    const dialogo = await montar(pagoDe(1000, [A()]))

    await escribir(dialogo, 'FC-1', '1100')

    expect(dialogo.getByRole('alert')).toHaveTextContent(/Lo aplicado supera el importe del pago en \$\s100,00\./)
    expect(guardar(dialogo)).not.toBeInTheDocument()
    expect(chip(dialogo).querySelector('.text-bg-danger')).not.toBeNull()
  })

  it('dos clics en el mismo tick envían un solo pedido y el modal queda inerte', async () => {
    apiPutMock.mockImplementation(() => new Promise(() => {}))
    const dialogo = await montar(pagoDe(1000, [A()]))
    await escribir(dialogo, 'FC-1', '500')
    const boton = guardar(dialogo)!

    act(() => {
      boton.click()
      boton.click()
    })

    expect(dialogo.getByRole('button', { name: 'Guardando…' })).toBeDisabled()
    expect(dialogo.getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    expect(dialogo.getByRole('button', { name: 'Cerrar las compras' })).toBeDisabled()
    expect(campo(dialogo, 'FC-1')).toBeDisabled()
    expect(dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' })).toBeDisabled()
    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(lecturasDelPago()).toBe(2)
  })

  it('fallo parcial: dice qué se guardó y qué no, relee y no reintenta', async () => {
    const dialogo = await montar(pagoDe(1000, [A(), B()]))
    apiPutMock
      .mockImplementationOnce(() => {
        servidor.pago = pagoDe(1000, [A(), aplicacion(2, 200, 'FC-2')])
        return Promise.resolve({})
      })
      .mockImplementationOnce(() => Promise.reject(new ErrorApi(409, 'aplicacion_excede_saldo', 'Supera el saldo de la compra.')))
    await escribir(dialogo, 'FC-1', '650')
    await escribir(dialogo, 'FC-2', '200')
    await userEvent.click(dialogo.getByRole('checkbox'))

    await userEvent.click(guardar(dialogo)!)

    const aviso = await dialogo.findByRole('alert')
    expect(aviso).toHaveTextContent(/Se guardó: compra FC-2 \$\s200,00\./)
    expect(aviso).toHaveTextContent('No se guardó la compra FC-1: Supera el saldo de la compra.')
    expect(aviso).toHaveTextContent('Sin enviar: el cierre en cero.')
    await waitFor(() => expect(campo(dialogo, 'FC-2')).toHaveValue('200,00'))
    // El pedido rechazado no queda escrito: volver a guardar es una decisión nueva sobre los importes releídos.
    expect(campo(dialogo, 'FC-1')).toHaveValue('600,00')
    expect(guardar(dialogo)).not.toBeInTheDocument()
    expect(apiPutMock).toHaveBeenCalledTimes(2)
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(onCerrar).not.toHaveBeenCalled()
    expect(cuerpo()).toHaveFocus()

    await userEvent.click(dialogo.getByRole('button', { name: 'Cerrar' }))
    expect(onCerrar).toHaveBeenCalledWith(true)
  })

  it.each([
    ['sin respuesta', () => new TypeError('sin red')],
    ['con un 500', () => new ErrorApi(500, 'error', 'Error 500.')],
  ])('un resultado incierto (%s) se informa como incierto y se relee', async (_caso, falla) => {
    const dialogo = await montar(pagoDe(1000, [A()]))
    apiPutMock.mockImplementationOnce(() => Promise.reject(falla()))
    await escribir(dialogo, 'FC-1', '500')

    await userEvent.click(guardar(dialogo)!)

    expect(await dialogo.findByRole('alert')).toHaveTextContent('No se sabe si se guardó la compra FC-1')
    await waitFor(() => expect(campo(dialogo, 'FC-1')).toHaveValue('600,00'))
    expect(apiPutMock).toHaveBeenCalledTimes(1)
    // Apertura, comprobación previa y relectura posterior al fallo.
    expect(lecturasDelPago()).toBe(3)
    expect(cuerpo()).toHaveFocus()
  })

  it('si la relectura falla, lo dice aparte y deja todo inerte hasta reintentar', async () => {
    const dialogo = await montar(pagoDe(1000, [A()]))
    apiPutMock.mockImplementationOnce(() => {
      apiGetMock.mockImplementation(() => Promise.reject(new TypeError('sin red')))
      return Promise.reject(new ErrorApi(409, 'periodo_conciliado', 'El período está conciliado.'))
    })
    await escribir(dialogo, 'FC-1', '500')

    await userEvent.click(guardar(dialogo)!)

    expect(await dialogo.findByText('No se pudo actualizar la vista.')).toBeInTheDocument()
    expect(dialogo.getByText(/El período está conciliado\./)).toBeInTheDocument()
    expect(campo(dialogo, 'FC-1')).toBeDisabled()
    expect(dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' })).toBeDisabled()

    servidor.pago = pagoDe(1000, [A()], { conciliado: true })
    responderLecturas()
    await userEvent.click(dialogo.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(dialogo.queryByRole('textbox')).not.toBeInTheDocument())
    expect(dialogo.queryByText('No se pudo actualizar la vista.')).not.toBeInTheDocument()
    expect(cuerpo()).toHaveFocus()
  })
})

describe('ModalDeComprasDelPago — quitar', () => {
  async function pedirQuitar(dialogo: Dialogo) {
    await userEvent.click(dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' }))
    return within(screen.getByRole('alertdialog', { name: 'Quitar el pago de la compra' }))
  }

  it('pide confirmación; cancelar no escribe nada', async () => {
    const dialogo = await montar(pagoDe(1000, [A()]))

    const puerta = await pedirQuitar(dialogo)
    expect(puerta.getByText(/quedan sin aplicar/)).toHaveTextContent(/FC-1.*\$\s600,00/)
    await userEvent.click(puerta.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiDeleteMock).not.toHaveBeenCalled()
  })

  it('al confirmar desaplica, relee y deja el modal abierto', async () => {
    apiDeleteMock.mockResolvedValue(undefined)
    const dialogo = await montar(pagoDe(1000, [A(), B()]))
    servidor.pago = pagoDe(1000, [B()])

    const puerta = await pedirQuitar(dialogo)
    await userEvent.click(puerta.getByRole('button', { name: 'Quitar' }))

    await waitFor(() => expect(dialogo.queryByText('FC-1')).not.toBeInTheDocument())
    expect(apiDeleteMock).toHaveBeenCalledExactlyOnceWith('/pagos/60/aplicaciones/1')
    expect(chip(dialogo)).toHaveTextContent(/\$\s700,00/)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(onCerrar).not.toHaveBeenCalled()
  })

  it('quitar la última compra deja la tabla con su aviso', async () => {
    apiDeleteMock.mockResolvedValue(undefined)
    const dialogo = await montar(pagoDe(1000, [A()]))
    servidor.pago = pagoDe(1000, [])

    await userEvent.click((await pedirQuitar(dialogo)).getByRole('button', { name: 'Quitar' }))

    expect(await dialogo.findByText('Sin compras aplicadas.')).toBeInTheDocument()
  })

  it('un rechazo cierto se muestra en la confirmación, que sigue abierta', async () => {
    apiDeleteMock.mockImplementation(() => Promise.reject(new ErrorApi(409, 'periodo_conciliado', 'El período está conciliado.')))
    const dialogo = await montar(pagoDe(1000, [A()]))

    const puerta = await pedirQuitar(dialogo)
    await userEvent.click(puerta.getByRole('button', { name: 'Quitar' }))

    expect(await puerta.findByRole('alert')).toHaveTextContent('El período está conciliado.')
  })

  it('un resultado incierto cierra la confirmación, lo dice y no reintenta', async () => {
    apiDeleteMock.mockImplementation(() => Promise.reject(new TypeError('sin red')))
    const dialogo = await montar(pagoDe(1000, [A()]))

    await userEvent.click((await pedirQuitar(dialogo)).getByRole('button', { name: 'Quitar' }))

    expect(await dialogo.findByRole('alert')).toHaveTextContent('No se sabe si se quitó el pago de la compra FC-1')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiDeleteMock).toHaveBeenCalledTimes(1)
  })
})

describe('ModalDeComprasDelPago — datos vigentes', () => {
  async function montarConFilaVieja(fila: PagoDeAdministracionListado, actual: PagoDeAdministracionListado) {
    servidor = { pago: actual, saldos: { 11: 1000, 12: 1000 }, tolerancia: '500' }
    responderLecturas()
    render(
      <MemoryRouter>
        <ModalDeComprasDelPago pago={fila} destinatario="X" onCerrar={onCerrar} />
        <Toaster />
      </MemoryRouter>,
    )
    const dialogo = within(screen.getByRole('dialog'))
    await dialogo.findByText('11/11/2026')
    return dialogo
  }

  it('al abrir relee el pago: importes, sin aplicar y bloqueo no salen de la fila de la grilla', async () => {
    const dialogo = await montarConFilaVieja(pagoDe(1000, [A()]), pagoDe(1000, [aplicacion(1, 450, 'FC-1')]))

    expect(campo(dialogo, 'FC-1')).toHaveValue('450,00')
    expect(chip(dialogo)).toHaveTextContent(/\$\s550,00/)
    await userEvent.click(dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/\$\s450,00/)
  })

  it('un pago conciliado después de listarse abre en solo lectura', async () => {
    const dialogo = await montarConFilaVieja(pagoDe(1000, [A()]), pagoDe(1000, [A()], { conciliado: true }))

    expect(dialogo.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('hasta que la relectura llega no se puede editar ni quitar', () => {
    apiGetMock.mockImplementation(() => new Promise(() => {}))
    render(
      <MemoryRouter>
        <ModalDeComprasDelPago pago={pagoDe(1000, [A()])} destinatario="X" onCerrar={onCerrar} />
      </MemoryRouter>,
    )
    const dialogo = within(screen.getByRole('dialog'))

    expect(campo(dialogo, 'FC-1')).toBeDisabled()
    expect(dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' })).toBeDisabled()
  })

  it.each([
    ['las aplicaciones', () => pagoDe(1000, [aplicacion(1, 450, 'FC-1')])],
    ['lo disponible', () => pagoDe(1000, [A()], { disponible: 350 })],
    ['la conciliación', () => pagoDe(1000, [A()], { conciliado: true })],
  ])('si cambiaron %s antes de guardar, no envía nada y muestra lo vigente', async (_caso, cambiado) => {
    const dialogo = await montar(pagoDe(1000, [A()]))
    await escribir(dialogo, 'FC-1', '700')
    servidor.pago = cambiado()

    await userEvent.click(guardar(dialogo)!)

    expect(await dialogo.findByRole('alert')).toHaveTextContent('El pago cambió: no se guardó nada.')
    await waitFor(() => expect(guardar(dialogo)).not.toBeInTheDocument())
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(cuerpo()).toHaveFocus()
    await userEvent.click(dialogo.getByRole('button', { name: 'Cerrar' }))
    expect(onCerrar).toHaveBeenCalledWith(true)
  })

  it('cerrar en cero no se envía si lo disponible cambió', async () => {
    const dialogo = await montar(pagoDe(1000, [aplicacion(1, 999, 'FC-1')]))
    await userEvent.click(dialogo.getByRole('checkbox'))
    servidor.pago = pagoDe(1000, [aplicacion(1, 600, 'FC-1')])

    await userEvent.click(guardar(dialogo)!)

    expect(await dialogo.findByRole('alert')).toHaveTextContent('El pago cambió')
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('si no se puede comprobar el pago, no envía nada y conserva lo escrito', async () => {
    const dialogo = await montar(pagoDe(1000, [A()]))
    await escribir(dialogo, 'FC-1', '700')
    apiGetMock.mockImplementation(() => Promise.reject(new TypeError('sin red')))

    await userEvent.click(guardar(dialogo)!)

    expect(await dialogo.findByRole('alert')).toHaveTextContent('No se pudo comprobar el pago: no se guardó nada.')
    expect(apiPutMock).not.toHaveBeenCalled()
    expect(campo(dialogo, 'FC-1')).toHaveValue('700,00')
    expect(cuerpo()).toHaveFocus()
  })
})

describe('ModalDeComprasDelPago — quitar no pierde lo escrito en las otras filas', () => {
  async function quitarFC1(dialogo: Dialogo) {
    await userEvent.click(dialogo.getByRole('button', { name: 'Quitar el pago de la compra FC-1' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Quitar' }))
  }

  it('conserva el importe escrito en una fila que no cambió', async () => {
    apiDeleteMock.mockResolvedValue(undefined)
    const dialogo = await montar(pagoDe(1000, [A(), B()]))
    await escribir(dialogo, 'FC-2', '350')
    servidor.pago = pagoDe(1000, [B()])

    await quitarFC1(dialogo)

    await waitFor(() => expect(dialogo.queryByText('FC-1')).not.toBeInTheDocument())
    expect(campo(dialogo, 'FC-2')).toHaveValue('350,00')
    expect(guardar(dialogo)).toBeInTheDocument()
  })

  it('descarta el de una fila cuyo importe guardado cambió', async () => {
    apiDeleteMock.mockResolvedValue(undefined)
    const dialogo = await montar(pagoDe(1000, [A(), B()]))
    await escribir(dialogo, 'FC-2', '350')
    servidor.pago = pagoDe(1000, [aplicacion(2, 320, 'FC-2')])

    await quitarFC1(dialogo)

    await waitFor(() => expect(campo(dialogo, 'FC-2')).toHaveValue('320,00'))
    expect(guardar(dialogo)).not.toBeInTheDocument()
  })

  it('un rechazo conserva lo escrito y el cierre en cero', async () => {
    apiDeleteMock.mockImplementation(() => Promise.reject(new ErrorApi(409, 'periodo_conciliado', 'No.')))
    const dialogo = await montar(pagoDe(1000, [A(), B()]))
    await escribir(dialogo, 'FC-2', '350')
    await userEvent.click(dialogo.getByRole('checkbox'))

    await quitarFC1(dialogo)
    await within(screen.getByRole('alertdialog')).findByRole('alert')
    await waitFor(() => expect(lecturasDelPago()).toBe(2))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }))

    expect(campo(dialogo, 'FC-2')).toHaveValue('350,00')
    expect(dialogo.getByRole('checkbox')).toBeChecked()
  })

  it('destilda el cierre en cero si cambió lo que sobraba', async () => {
    apiDeleteMock.mockResolvedValue(undefined)
    const dialogo = await montar(pagoDe(1000, [aplicacion(1, 100, 'FC-1'), aplicacion(2, 850, 'FC-2')]))
    await userEvent.click(dialogo.getByRole('checkbox'))
    servidor.pago = pagoDe(1000, [aplicacion(2, 850, 'FC-2')])

    await quitarFC1(dialogo)

    await waitFor(() => expect(dialogo.queryByText('FC-1')).not.toBeInTheDocument())
    expect(dialogo.getByRole('checkbox')).not.toBeChecked()
    expect(guardar(dialogo)).not.toBeInTheDocument()
  })
})
