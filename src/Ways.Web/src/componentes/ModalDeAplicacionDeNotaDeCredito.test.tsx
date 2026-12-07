import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ModalDeAplicacionDeNotaDeCredito } from './ModalDeAplicacionDeNotaDeCredito'
import { ErrorApi } from '../api/cliente'
import type { CompraListada, EstadoDeNotaDeCreditoDeCompra, TipoComprobanteListado } from '../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown?])),
    put: vi.fn(),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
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

const RUTA_ESTADO = '/compras/80/aplicaciones-de-nota-de-credito'

function tipo(id: number, signo: number): TipoComprobanteListado {
  return { id, codigo: signo < 0 ? 'C-NCA' : 'C-FA', signo, clase: 'Compra', registraLibroIva: true } as unknown as TipoComprobanteListado
}

function factura(sobrescribir: Partial<CompraListada>): CompraListada {
  return {
    id: 10,
    idProveedor: 1,
    idTipoComprobante: 1,
    numeroExterno: 'FA 0001-00000010',
    estado: 'Confirmada',
    fechaRecepcion: '2026-10-01T03:00:00Z',
    total: 500,
    saldoPendiente: 500,
    origen: 'Manual',
    nombreProveedor: 'Proveedor',
    fechaComprobante: '2026-09-30',
    estadoPago: 'Pendiente',
    cantidadDePagos: 0,
    importePagado: 0,
    tieneArticulos: true,
    ...sobrescribir,
  }
}

function estadoDeNota(sobrescribir: Partial<EstadoDeNotaDeCreditoDeCompra> = {}): EstadoDeNotaDeCreditoDeCompra {
  return { idNotaDeCredito: 80, total: 700, aplicado: 0, disponible: 700, aplicaciones: [], ...sobrescribir }
}

function mockearLecturas(estado: EstadoDeNotaDeCreditoDeCompra, facturas: CompraListada[]) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === RUTA_ESTADO) return Promise.resolve(estado)
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipo(1, 1), tipo(2, -1)])
    if (ruta.startsWith('/compras?')) return Promise.resolve({ items: facturas, total: facturas.length, pagina: 1, tamanio: 200, totalImporte: 0, totalPendiente: 0 })
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function montar() {
  const onCerrar = vi.fn()
  const onCambio = vi.fn()
  const vista = render(
    <ModalDeAplicacionDeNotaDeCredito
      idNota={80}
      etiquetaDeLaNota="NC 0001-00000080"
      idProveedor={1}
      onCerrar={onCerrar}
      onCambio={onCambio}
    />,
  )
  return { ...vista, onCerrar, onCambio }
}

/** Espera al DATO (la factura en la grilla), no al diálogo que se renderiza antes. */
async function esperarFactura(etiqueta: string) {
  await screen.findByRole('checkbox', { name: `Aplicar a la factura ${etiqueta}` })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiDeleteMock.mockReset()
})

describe('ModalDeAplicacionDeNotaDeCredito', () => {
  it('muestra total, aplicado y disponible, y pide solo las facturas confirmadas y pendientes del proveedor', async () => {
    mockearLecturas(estadoDeNota({ aplicado: 200, disponible: 500 }), [factura({ id: 10 })])
    montar()
    await esperarFactura('FA 0001-00000010')

    expect(screen.getByText('Total de la nota').nextSibling).toHaveTextContent(/\$\s700,00/)
    expect(screen.getByText('Aplicado').nextSibling).toHaveTextContent(/\$\s200,00/)
    expect(screen.getByText('Disponible').nextSibling).toHaveTextContent(/\$\s500,00/)
    const consulta = apiGetMock.mock.calls.map((c) => c[0] as string).find((r) => r.startsWith('/compras?'))!
    expect(consulta).toContain('idProveedor=1')
    expect(consulta).toContain('estado=Confirmada')
    expect(consulta).toContain('estadoPago=pendiente')
  })

  it('no ofrece las notas de crédito ni las facturas sin saldo que traiga el listado', async () => {
    mockearLecturas(estadoDeNota(), [
      factura({ id: 10 }),
      factura({ id: 11, idTipoComprobante: 2, numeroExterno: 'NC 0001-00000099' }),
      factura({ id: 12, numeroExterno: 'FA 0001-00000012', saldoPendiente: 0 }),
    ])
    montar()
    await esperarFactura('FA 0001-00000010')

    expect(screen.queryByRole('checkbox', { name: /NC 0001-00000099/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /FA 0001-00000012/ })).not.toBeInTheDocument()
  })

  it('al tildar una factura propone el menor entre su saldo y lo que resta de la nota, y comparte el disponible', async () => {
    mockearLecturas(estadoDeNota({ disponible: 700 }), [
      factura({ id: 10, saldoPendiente: 500 }),
      factura({ id: 11, numeroExterno: 'FA 0001-00000011', saldoPendiente: 400 }),
    ])
    const usuario = userEvent.setup()
    montar()
    await esperarFactura('FA 0001-00000010')

    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))
    expect(screen.getByLabelText('Importe a aplicar a la factura FA 0001-00000010')).toHaveValue('500,00')
    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000011' }))
    expect(screen.getByLabelText('Importe a aplicar a la factura FA 0001-00000011')).toHaveValue('200,00')
  })

  it('aplica a las facturas tildadas, vuelca el estado que responde el servidor y relee las pendientes', async () => {
    mockearLecturas(estadoDeNota({ disponible: 700 }), [factura({ id: 10, saldoPendiente: 500 })])
    apiPostMock.mockResolvedValue(
      estadoDeNota({
        aplicado: 500,
        disponible: 200,
        aplicaciones: [{ id: 5, idComprobanteCompra: 10, importe: 500, fecha: '2026-10-03T03:00:00Z', origen: 'Manual' }],
      }),
    )
    const usuario = userEvent.setup()
    const { onCambio } = montar()
    await esperarFactura('FA 0001-00000010')
    const llamadasAlListado = () => apiGetMock.mock.calls.filter((c) => (c[0] as string).startsWith('/compras?')).length
    expect(llamadasAlListado()).toBe(1)

    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))
    await usuario.click(screen.getByRole('button', { name: 'Aplicar' }))

    await waitFor(() => expect(onCambio).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledWith(RUTA_ESTADO, { aplicaciones: [{ idComprobanteCompra: 10, importe: 500 }] })
    await waitFor(() => expect(llamadasAlListado()).toBe(2))
    expect(await screen.findByRole('button', { name: 'Quitar la aplicación a FA 0001-00000010' })).toBeInTheDocument()
    expect(screen.getByText('Disponible').nextSibling).toHaveTextContent(/\$\s200,00/)
  })

  it('un importe mayor al saldo de la factura se rechaza sin llamar al servidor', async () => {
    mockearLecturas(estadoDeNota(), [factura({ id: 10, saldoPendiente: 100 })])
    const usuario = userEvent.setup()
    montar()
    await esperarFactura('FA 0001-00000010')

    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))
    const importe = screen.getByLabelText('Importe a aplicar a la factura FA 0001-00000010')
    await usuario.clear(importe)
    await usuario.type(importe, '150')
    await usuario.click(screen.getByRole('button', { name: 'Aplicar' }))

    expect(screen.getByText(/La factura #10 tiene un saldo pendiente de \$\s100,00/)).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('quita una aplicación: DELETE, estado nuevo y aviso a quien abrió el modal', async () => {
    mockearLecturas(
      estadoDeNota({
        aplicado: 300,
        disponible: 400,
        aplicaciones: [{ id: 5, idComprobanteCompra: 10, importe: 300, fecha: '2026-10-03T03:00:00Z', origen: 'Automatica' }],
      }),
      [factura({ id: 10 })],
    )
    apiDeleteMock.mockResolvedValue(estadoDeNota())
    const usuario = userEvent.setup()
    const { onCambio } = montar()
    await esperarFactura('FA 0001-00000010')
    expect(screen.getByText('Automática')).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Quitar la aplicación a FA 0001-00000010' }))

    await waitFor(() => expect(onCambio).toHaveBeenCalledTimes(1))
    expect(apiDeleteMock).toHaveBeenCalledWith(`${RUTA_ESTADO}/5`)
    expect(await screen.findByText('La nota todavía no se aplicó a ninguna factura.')).toBeInTheDocument()
  })

  it('un error del servidor se muestra tal cual, no avisa un cambio y deja reintentar', async () => {
    mockearLecturas(estadoDeNota(), [factura({ id: 10 })])
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'aplicacion_excede_disponible', 'La nota ya no tiene ese crédito disponible.'))
    const usuario = userEvent.setup()
    const { onCambio } = montar()
    await esperarFactura('FA 0001-00000010')

    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))
    await usuario.click(screen.getByRole('button', { name: 'Aplicar' }))

    expect(await screen.findByText('La nota ya no tiene ese crédito disponible.')).toBeInTheDocument()
    expect(onCambio).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeEnabled()
  })

  it('si la relectura de facturas falla después de aplicar, dice que se guardó y no informa una falla de la escritura', async () => {
    let listados = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_ESTADO) return Promise.resolve(estadoDeNota())
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipo(1, 1)])
      listados += 1
      if (listados > 1) return Promise.reject(new ErrorApi(500, 'error_interno', 'Falló el listado.'))
      return Promise.resolve({ items: [factura({ id: 10 })], total: 1, pagina: 1, tamanio: 200, totalImporte: 0, totalPendiente: 0 })
    })
    apiPostMock.mockResolvedValue(estadoDeNota({ aplicado: 500, disponible: 200 }))
    const usuario = userEvent.setup()
    const { onCambio } = montar()
    await esperarFactura('FA 0001-00000010')

    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))
    await usuario.click(screen.getByRole('button', { name: 'Aplicar' }))

    expect(await screen.findByText(/Se guardó, pero no se pudo actualizar la lista de facturas: Falló el listado\./)).toBeInTheDocument()
    expect(onCambio).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('No se pudo aplicar la nota de crédito.')).not.toBeInTheDocument()
  })

  it('un doble click en el mismo tick manda un solo POST y deja la ventana inerte mientras está en vuelo', async () => {
    mockearLecturas(estadoDeNota(), [factura({ id: 10 })])
    apiPostMock.mockImplementation(() => new Promise(() => {}))
    const usuario = userEvent.setup()
    montar()
    await esperarFactura('FA 0001-00000010')
    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))

    const aplicar = screen.getByRole('button', { name: 'Aplicar' })
    act(() => {
      fireEvent.click(aplicar)
      fireEvent.click(aplicar)
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Aplicando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    expect(screen.getByLabelText('Importe a aplicar a la factura FA 0001-00000010')).toBeDisabled()
  })

  it('no permite aplicar hasta que llegan el estado de la nota y las facturas', async () => {
    const resolvers: Record<string, (valor: unknown) => void> = {}
    apiGetMock.mockImplementation((ruta: string) => new Promise((resolve) => (resolvers[ruta.startsWith('/compras?') ? '/compras?' : ruta] = resolve)))
    montar()

    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
    await act(async () => resolvers[RUTA_ESTADO](estadoDeNota()))
    await screen.findByText('Total de la nota')
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()

    await act(async () => {
      resolvers['/catalogos-fiscales/tipos-comprobante']([tipo(1, 1)])
      resolvers['/compras?']({ items: [], total: 0, pagina: 1, tamanio: 200, totalImporte: 0, totalPendiente: 0 })
    })
    expect(await screen.findByText('El proveedor no tiene facturas pendientes.')).toBeInTheDocument()
  })

  it('si el estado de la nota no carga lo dice y no ofrece aplicar', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === RUTA_ESTADO) return Promise.reject(new ErrorApi(400, 'compra_no_es_nota_de_credito', 'La compra no es una nota de crédito.'))
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipo(1, 1)])
      return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200, totalImporte: 0, totalPendiente: 0 })
    })
    montar()

    expect(await screen.findByText('La compra no es una nota de crédito.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
  })

  it('una escritura que resuelve con el modal ya desmontado no avisa', async () => {
    mockearLecturas(estadoDeNota(), [factura({ id: 10 })])
    let resolverAplicacion: (valor: EstadoDeNotaDeCreditoDeCompra) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolverAplicacion = resolve)))
    const usuario = userEvent.setup()
    const { onCambio, unmount } = montar()
    await esperarFactura('FA 0001-00000010')
    await usuario.click(screen.getByRole('checkbox', { name: 'Aplicar a la factura FA 0001-00000010' }))
    await usuario.click(screen.getByRole('button', { name: 'Aplicar' }))

    unmount()
    await act(async () => resolverAplicacion(estadoDeNota({ aplicado: 500, disponible: 200 })))

    expect(onCambio).not.toHaveBeenCalled()
  })
})
