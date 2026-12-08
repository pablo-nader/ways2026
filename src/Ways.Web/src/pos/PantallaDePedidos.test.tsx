import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import type { OrdenDelDia, PedidosDelDia } from '../api/pedidosDelDia'
import { PantallaDePedidos } from './PantallaDePedidos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../api/cliente', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/cliente')>()),
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    delete: (...args: unknown[]) => apiDeleteMock(...args),
  },
}))

const LUNES: PedidosDelDia = {
  hoy: '2026-12-07',
  fecha: '2026-12-07',
  proveedores: [
    {
      idProveedor: 1,
      proveedor: 'Bebidas Oeste',
      fechaEntrega: '2026-12-08',
      seCompraPersonalmente: false,
      sinPedido: false,
      orden: {
        id: 9,
        numero: 142,
        estado: 'Pendiente',
        recibidaManual: false,
        fechaEsperada: '2026-12-08',
        total: 3968.8,
        pagado: null,
        lineas: [
          { descripcion: 'Gaseosa cola 2 L', codigo: 'PRV-77', bultos: 4, unidadesPorBulto: 8, unidades: 32, costoFinal: 121, subtotal: 3872 },
          { descripcion: 'Flete', codigo: null, bultos: null, unidadesPorBulto: null, unidades: 1, costoFinal: 60.5, subtotal: 60.5 },
          { descripcion: 'Sin cotizar', codigo: null, bultos: null, unidadesPorBulto: null, unidades: 2, costoFinal: null, subtotal: null },
        ],
      },
    },
    { idProveedor: 2, proveedor: 'Lacteos del Sur', fechaEntrega: '2026-12-09', seCompraPersonalmente: false, sinPedido: false, orden: null },
  ],
}

const MEDIOS = [
  { id: 1, nombre: 'Efectivo', comportamiento: 'Efectivo', activo: true, orden: 1 },
  { id: 2, nombre: 'Transferencia', comportamiento: 'Electronico', activo: true, orden: 2 },
]

const MARTES: PedidosDelDia = { hoy: '2026-12-07', fecha: '2026-12-08', proveedores: [] }

function mockearApi() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/pos/pedidos-del-dia') return Promise.resolve(LUNES)
    if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return Promise.resolve(MARTES)
    if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-06') return Promise.resolve({ ...MARTES, fecha: '2026-12-06' })
    if (ruta === '/catalogos/medios-pago') return Promise.resolve(MEDIOS)
    return Promise.reject(new Error(`ruta inesperada ${ruta}`))
  })
}

async function cargada() {
  render(<PantallaDePedidos />)
  expect(await screen.findByText('Lunes 7 de diciembre')).toBeInTheDocument()
}

function ordenConEstado(cambios: Partial<OrdenDelDia>): OrdenDelDia {
  return { ...LUNES.proveedores[0].orden!, ...cambios }
}

function mockearMedios() {
  apiGetMock.mockImplementation((ruta: string) =>
    ruta === '/catalogos/medios-pago' ? Promise.resolve(MEDIOS) : Promise.resolve(LUNES),
  )
}

function mockearLunesConOrden(cambios: Partial<OrdenDelDia>) {
  apiGetMock.mockImplementation((ruta: string) =>
    ruta === '/pos/pedidos-del-dia'
      ? Promise.resolve({ ...LUNES, proveedores: [{ ...LUNES.proveedores[0], orden: ordenConEstado(cambios) }, LUNES.proveedores[1]] })
      : Promise.reject(new Error(`ruta inesperada ${ruta}`)),
  )
}

async function abrirOrden() {
  await cargada()
  await userEvent.click(screen.getByRole('button', { name: /Bebidas Oeste/ }))
  return screen.findByRole('dialog', { name: 'Bebidas Oeste' })
}

describe('PantallaDePedidos', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
    apiPostMock.mockReset()
    apiDeleteMock.mockReset()
    mockearApi()
  })

  it('en una orden pendiente el pie ofrece Cerrar, Marcar recibido y Pagar, sin Desmarcar', async () => {
    const modal = await abrirOrden()

    const botones = within(modal).getAllByRole('button').map((b) => b.textContent)
    expect(botones.slice(-3)).toEqual(['Cerrar', 'Marcar recibido', 'Pagar'])
    expect(within(modal).queryByRole('button', { name: 'Desmarcar recibido' })).not.toBeInTheDocument()
  })

  it('Pagar abre el pago en el mismo modal y Volver regresa al detalle de la orden', async () => {
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Pagar' }))

    const pago = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
    expect(within(pago).getByRole('button', { name: 'Confirmar pago' })).toBeInTheDocument()
    expect(within(pago).queryByRole('table')).not.toBeInTheDocument()

    await userEvent.click(within(pago).getByRole('button', { name: 'Volver' }))

    const detalle = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
    expect(within(detalle).getByRole('table')).toBeInTheDocument()
    expect(within(detalle).getByRole('button', { name: 'Pagar' })).toBeInTheDocument()
  })

  it('al confirmar el pago vuelve al detalle con la insignia Pagado, sin Pagar, y la fila de la lista dice Pagado', async () => {
    mockearMedios()
    apiPostMock.mockResolvedValue(ordenConEstado({ pagado: 3500.5 }))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Pagar' }))
    const pago = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
    await waitFor(() => expect(within(pago).getByLabelText('Medio de la línea 1')).toHaveValue('1'))

    await userEvent.click(within(pago).getByRole('button', { name: 'Confirmar pago' }))

    const detalle = await screen.findByRole('table')
    expect(detalle).toBeInTheDocument()
    const dialogo = screen.getByRole('dialog', { name: 'Bebidas Oeste' })
    expect(dialogo).toHaveTextContent('Pagado $ 3.500,50')
    expect(within(dialogo).queryByRole('button', { name: 'Pagar' })).not.toBeInTheDocument()

    await userEvent.click(within(dialogo).getByRole('button', { name: 'Cerrar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const fila = screen.getByRole('button', { name: /Bebidas Oeste/ })
    expect(within(fila).getByText('Pagado')).toBeInTheDocument()
  })

  it('una orden ya pagada muestra la insignia y no ofrece Pagar; una anulada tampoco', async () => {
    mockearLunesConOrden({ pagado: 1000 })
    const pagada = await abrirOrden()
    expect(pagada).toHaveTextContent('Pagado $ 1.000,00')
    expect(within(pagada).queryByRole('button', { name: 'Pagar' })).not.toBeInTheDocument()
  })

  it('una orden anulada sin pago no ofrece Pagar', async () => {
    mockearLunesConOrden({ estado: 'Anulada' })

    const modal = await abrirOrden()

    expect(within(modal).queryByRole('button', { name: 'Pagar' })).not.toBeInTheDocument()
  })

  it('una orden recibida sin pago sí ofrece Pagar', async () => {
    mockearLunesConOrden({ estado: 'Recibida', recibidaManual: false })

    const modal = await abrirOrden()

    expect(within(modal).getByRole('button', { name: 'Pagar' })).toBeInTheDocument()
  })

  it('Marcar recibido llama al servidor, deja el modal en Recibida con Desmarcar y actualiza la fila de la lista', async () => {
    apiPostMock.mockResolvedValue(ordenConEstado({ estado: 'Recibida', recibidaManual: true }))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(apiPostMock).toHaveBeenCalledWith('/pos/pedidos-del-dia/ordenes/9/recibida')
    expect(await within(modal).findByRole('button', { name: 'Desmarcar recibido' })).toBeInTheDocument()
    expect(within(modal).queryByRole('button', { name: 'Marcar recibido' })).not.toBeInTheDocument()
    expect(within(modal).queryByRole('alert')).not.toBeInTheDocument()

    await userEvent.click(within(modal).getByRole('button', { name: 'Cerrar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: /Bebidas Oeste/ })).toHaveTextContent('Recibida')
  })

  it('Desmarcar recibido llama al servidor y vuelve a ofrecer Marcar con el estado derivado', async () => {
    mockearLunesConOrden({ estado: 'Recibida', recibidaManual: true })
    apiDeleteMock.mockResolvedValue(ordenConEstado({ estado: 'Parcial', recibidaManual: false }))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Desmarcar recibido' }))

    expect(apiDeleteMock).toHaveBeenCalledWith('/pos/pedidos-del-dia/ordenes/9/recibida')
    expect(await within(modal).findByRole('button', { name: 'Marcar recibido' })).toBeInTheDocument()
    expect(modal).toHaveTextContent('Parcial')
  })

  it.each(['Recibida', 'Anulada'] as const)(
    'una orden %s sin marca manual no ofrece marcar ni desmarcar',
    async (estado) => {
      mockearLunesConOrden({ estado, recibidaManual: false })

      const modal = await abrirOrden()

      expect(within(modal).queryByRole('button', { name: /recibido/ })).not.toBeInTheDocument()
      expect(within(modal).getByRole('button', { name: 'Cerrar' })).toBeInTheDocument()
    },
  )

  it('mientras escribe, el modal queda inerte, el botón dice Marcando… y un segundo clic no repite el pedido', async () => {
    let resolver: (orden: OrdenDelDia) => void = () => undefined
    apiPostMock.mockImplementation(() => new Promise<OrdenDelDia>((r) => (resolver = r)))
    const modal = await abrirOrden()

    const boton = within(modal).getByRole('button', { name: 'Marcar recibido' })
    await userEvent.click(boton)
    await userEvent.click(boton)

    const marcando = await within(modal).findByRole('button', { name: 'Marcando…' })
    expect(marcando).toBeDisabled()
    expect(within(modal).getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    expect(within(modal).getByRole('button', { name: 'Cerrar ventana' })).toBeDisabled()
    expect(apiPostMock).toHaveBeenCalledTimes(1)

    resolver(ordenConEstado({ estado: 'Recibida', recibidaManual: true }))

    expect(await within(modal).findByRole('button', { name: 'Desmarcar recibido' })).toBeEnabled()
    expect(within(modal).getByRole('button', { name: 'Cerrar' })).toBeEnabled()
  })

  it('mientras desmarca el botón dice Desmarcando…', async () => {
    mockearLunesConOrden({ estado: 'Recibida', recibidaManual: true })
    apiDeleteMock.mockImplementation(() => new Promise(() => undefined))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Desmarcar recibido' }))

    expect(await within(modal).findByRole('button', { name: 'Desmarcando…' })).toBeDisabled()
  })

  it('si el servidor rechaza, muestra su mensaje en una alerta del modal y deja reintentar', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_anulada', 'La orden de compra está anulada.'))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))

    expect(await within(modal).findByRole('alert')).toHaveTextContent('La orden de compra está anulada.')
    expect(within(modal).getByRole('button', { name: 'Marcar recibido' })).toBeEnabled()
    expect(within(modal).getByRole('button', { name: 'Cerrar' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /Bebidas Oeste/, hidden: true })).toHaveTextContent('Pendiente')
  })

  /** La primera lectura del día trae `LUNES`; las siguientes, la versión que cambió por otro lado. */
  function mockearLecturaPosterior(posterior: PedidosDelDia) {
    let lecturas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta !== '/pos/pedidos-del-dia') return Promise.reject(new Error(`ruta inesperada ${ruta}`))
      lecturas += 1
      return Promise.resolve(lecturas === 1 ? LUNES : posterior)
    })
  }

  function lunesConOrden(cambios: Partial<OrdenDelDia>): PedidosDelDia {
    return { ...LUNES, proveedores: [{ ...LUNES.proveedores[0], orden: ordenConEstado(cambios) }, LUNES.proveedores[1]] }
  }

  it('un 409 orden_ya_recibida al marcar muestra el mensaje y relee: el modal pasa a Recibida con Desmarcar', async () => {
    mockearLecturaPosterior(lunesConOrden({ estado: 'Recibida', recibidaManual: true }))
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_ya_recibida', 'La orden ya está recibida.'))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))

    expect(await within(modal).findByRole('button', { name: 'Desmarcar recibido' })).toBeInTheDocument()
    expect(within(modal).getByRole('alert')).toHaveTextContent('La orden ya está recibida.')
    expect(modal).toHaveTextContent('Recibida')
    expect(apiGetMock).toHaveBeenCalledTimes(2)
  })

  it('un 409 orden_no_marcada al desmarcar relee: el modal vuelve a ofrecer Marcar con el estado vigente', async () => {
    let lecturas = 0
    apiGetMock.mockImplementation(() => {
      lecturas += 1
      return Promise.resolve(lecturas === 1 ? lunesConOrden({ estado: 'Recibida', recibidaManual: true }) : lunesConOrden({ estado: 'Pendiente' }))
    })
    apiDeleteMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_no_marcada', 'La orden no tiene marca.'))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Desmarcar recibido' }))

    expect(await within(modal).findByRole('button', { name: 'Marcar recibido' })).toBeInTheDocument()
    expect(within(modal).getByRole('alert')).toHaveTextContent('La orden no tiene marca.')
    expect(modal).toHaveTextContent('Pendiente')
  })

  const LUNES_SIN_LA_ORDEN: PedidosDelDia = { ...LUNES, proveedores: [{ ...LUNES.proveedores[0], orden: null }, LUNES.proveedores[1]] }

  it('un 409 orden_anulada al marcar relee: la orden ya no está en el día, el modal se cierra y el mensaje queda en pantalla', async () => {
    mockearLecturaPosterior(LUNES_SIN_LA_ORDEN)
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_anulada', 'La orden de compra está anulada.'))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Bebidas Oeste/ })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('La orden de compra está anulada.')
  })

  it('el aviso de la orden anulada se cierra con su botón', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return Promise.resolve(MARTES)
      return Promise.resolve(apiGetMock.mock.calls.filter((c) => c[0] === '/pos/pedidos-del-dia').length === 1 ? LUNES : LUNES_SIN_LA_ORDEN)
    })
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'orden_anulada', 'La orden de compra está anulada.'))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))
    const aviso = await screen.findByRole('alert')

    await userEvent.click(within(aviso).getByRole('button', { name: 'Cerrar aviso' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  const ORDEN_DE_LACTEOS: OrdenDelDia = { ...LUNES.proveedores[0].orden!, id: 10, numero: 143 }
  const LUNES_CON_DOS_ORDENES: PedidosDelDia = {
    ...LUNES,
    proveedores: [LUNES.proveedores[0], { ...LUNES.proveedores[1], orden: ORDEN_DE_LACTEOS }],
  }
  const LUNES_SIN_LA_PRIMERA: PedidosDelDia = {
    ...LUNES_CON_DOS_ORDENES,
    proveedores: [{ ...LUNES.proveedores[0], orden: null }, LUNES_CON_DOS_ORDENES.proveedores[1]],
  }

  /** Deja el aviso de la orden anulada en pantalla (modal cerrado) con el día de la primera lectura, y devuelve la lista de lecturas. */
  async function conAvisoDeOrdenAnulada(posterior: PedidosDelDia = LUNES_SIN_LA_PRIMERA) {
    let lecturasDelDia = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return Promise.resolve(MARTES)
      lecturasDelDia += 1
      return Promise.resolve(lecturasDelDia === 1 ? LUNES_CON_DOS_ORDENES : posterior)
    })
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'orden_anulada', 'La orden de compra está anulada.'))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent('La orden de compra está anulada.')
  }

  it('el aviso de la orden anulada se limpia al abrir otra orden', async () => {
    await conAvisoDeOrdenAnulada()

    await userEvent.click(screen.getByRole('button', { name: /Lacteos del Sur/ }))

    expect(await screen.findByRole('dialog', { name: 'Lacteos del Sur' })).toBeInTheDocument()
    expect(screen.queryByText('La orden de compra está anulada.')).not.toBeInTheDocument()
  })

  it('el aviso de la orden anulada se limpia al cambiar de día, con la lectura del nuevo día pendiente', async () => {
    await conAvisoDeOrdenAnulada()
    apiGetMock.mockImplementation((ruta: string) =>
      ruta === '/pos/pedidos-del-dia?fecha=2026-12-08' ? new Promise(() => undefined) : Promise.resolve(LUNES_SIN_LA_PRIMERA),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Día siguiente' }))

    expect(screen.queryByText('La orden de compra está anulada.')).not.toBeInTheDocument()
  })

  it('si el usuario ya abrió otra orden cuando la relectura confirma la anulación, no aparece el aviso', async () => {
    let lecturasDelDia = 0
    let resolverRelectura: (datos: PedidosDelDia) => void = () => undefined
    apiGetMock.mockImplementation(() => {
      lecturasDelDia += 1
      return lecturasDelDia === 1
        ? Promise.resolve(LUNES_CON_DOS_ORDENES)
        : new Promise<PedidosDelDia>((resolve) => {
            resolverRelectura = resolve
          })
    })
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'orden_anulada', 'La orden de compra está anulada.'))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))
    await waitFor(() => expect(lecturasDelDia).toBe(2))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Bebidas Oeste' })).getByRole('button', { name: 'Cerrar' }))
    await userEvent.click(screen.getByRole('button', { name: /Lacteos del Sur/ }))
    await screen.findByRole('dialog', { name: 'Lacteos del Sur' })

    resolverRelectura(LUNES_SIN_LA_PRIMERA)

    await waitFor(() => expect(screen.queryByRole('button', { name: /Bebidas Oeste/, hidden: true })).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: 'Lacteos del Sur' })).toBeInTheDocument()
    expect(screen.queryByText('La orden de compra está anulada.')).not.toBeInTheDocument()
  })

  it('un 409 al marcar con la relectura fallida cierra el modal y deja el error de lectura con Reintentar', async () => {
    let lecturas = 0
    apiGetMock.mockImplementation(() => {
      lecturas += 1
      return lecturas === 1 ? Promise.resolve(LUNES) : lecturas === 2 ? Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))) : Promise.resolve(LUNES)
    })
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_ya_recibida', 'La orden ya está recibida.'))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))

    expect(await screen.findByText('No se pudieron cargar los pedidos.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
  })

  it('una escritura exitosa descarta la relectura en vuelo: su instantánea vieja no pisa la lista ni el modal', async () => {
    let resolverRelectura: (d: PedidosDelDia) => void = () => undefined
    let lecturas = 0
    apiGetMock.mockImplementation(() => {
      lecturas += 1
      return lecturas === 2 ? new Promise<PedidosDelDia>((r) => (resolverRelectura = r)) : Promise.resolve(LUNES)
    })
    apiPostMock
      .mockRejectedValueOnce(new ErrorApi(409, 'orden_ya_recibida', 'La orden ya está recibida.'))
      .mockResolvedValueOnce(ordenConEstado({ estado: 'Recibida', recibidaManual: true }))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))
    await waitFor(() => expect(lecturas).toBe(2))
    await userEvent.click(await within(modal).findByRole('button', { name: 'Marcar recibido' }))
    expect(await within(modal).findByRole('button', { name: 'Desmarcar recibido' })).toBeInTheDocument()

    resolverRelectura(LUNES)

    await new Promise((r) => setTimeout(r, 20))
    expect(within(modal).getByRole('button', { name: 'Desmarcar recibido' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Bebidas Oeste/, hidden: true })).toHaveTextContent('Recibida')
  })

  it('un 409 orden_anulada al pagar relee sin la orden: el modal se cierra y el mensaje queda en pantalla', async () => {
    mockearMedios()
    let lecturas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/catalogos/medios-pago') return Promise.resolve(MEDIOS)
      lecturas += 1
      return Promise.resolve(lecturas === 1 ? LUNES : LUNES_SIN_LA_ORDEN)
    })
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_anulada', 'La orden cambió.'))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Pagar' }))
    const pago = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
    await waitFor(() => expect(within(pago).getByLabelText('Medio de la línea 1')).toHaveValue('1'))

    await userEvent.click(within(pago).getByRole('button', { name: 'Confirmar pago' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent('La orden cambió.')
  })

  it.each(['orden_ya_pagada'])(
    'un 409 %s al pagar vuelve al detalle con el mensaje y la orden vigente',
    async (codigo) => {
      mockearMedios()
      let lecturas = 0
      apiGetMock.mockImplementation((ruta: string) => {
        if (ruta === '/catalogos/medios-pago') return Promise.resolve(MEDIOS)
        lecturas += 1
        return Promise.resolve(lecturas === 1 ? LUNES : lunesConOrden({ pagado: 3968.8 }))
      })
      apiPostMock.mockRejectedValueOnce(new ErrorApi(409, codigo, 'La orden cambió.'))
      const modal = await abrirOrden()
      await userEvent.click(within(modal).getByRole('button', { name: 'Pagar' }))
      const pago = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
      await waitFor(() => expect(within(pago).getByLabelText('Medio de la línea 1')).toHaveValue('1'))

      await userEvent.click(within(pago).getByRole('button', { name: 'Confirmar pago' }))

      const detalle = await screen.findByRole('table')
      expect(detalle).toBeInTheDocument()
      const dialogo = screen.getByRole('dialog', { name: 'Bebidas Oeste' })
      await waitFor(() => expect(dialogo).toHaveTextContent('Pagado $ 3.968,80'))
      expect(within(dialogo).getByRole('alert')).toHaveTextContent('La orden cambió.')
      expect(within(dialogo).queryByRole('button', { name: 'Pagar' })).not.toBeInTheDocument()
    },
  )

  it('una relectura tardía de un día que ya no es el abierto no pisa la pantalla', async () => {
    let resolverRelectura: (d: PedidosDelDia) => void = () => undefined
    let lecturas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return Promise.resolve(MARTES)
      lecturas += 1
      return lecturas === 1 ? Promise.resolve(LUNES) : new Promise<PedidosDelDia>((r) => (resolverRelectura = r))
    })
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'orden_ya_recibida', 'La orden ya está recibida.'))
    const modal = await abrirOrden()
    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))
    await waitFor(() => expect(lecturas).toBe(2))
    await userEvent.click(within(modal).getByRole('button', { name: 'Cerrar' }))
    await userEvent.click(screen.getByRole('button', { name: 'Día siguiente' }))
    expect(await screen.findByText('Sin proveedores')).toBeInTheDocument()

    resolverRelectura(lunesConOrden({ estado: 'Recibida', recibidaManual: true }))

    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText('Sin proveedores')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('un proveedor marcado sin pedido sale gris con la insignia Sin pedido y sin botón; sin marca y sin orden dice Por hacer', async () => {
    apiGetMock.mockImplementation(() =>
      Promise.resolve({
        ...LUNES,
        proveedores: [
          { ...LUNES.proveedores[1], sinPedido: true },
          { ...LUNES.proveedores[1], idProveedor: 3, proveedor: 'Verduras Norte' },
        ],
      }),
    )
    await cargada()

    const marcado = screen.getByText('Lacteos del Sur').closest('li') as HTMLElement
    expect(marcado).toHaveClass('ws-pedido--sin-orden')
    expect(within(marcado).getByText('Sin pedido')).toBeInTheDocument()
    expect(within(marcado).queryByRole('button')).not.toBeInTheDocument()
    const porHacer = screen.getByText('Verduras Norte').closest('li') as HTMLElement
    expect(within(porHacer).getByText('Por hacer')).toBeInTheDocument()
    expect(within(porHacer).queryByText('Sin pedido')).not.toBeInTheDocument()
  })

  it('un proveedor con orden sigue abrible aunque el servidor lo mande con la marca de sin pedido', async () => {
    apiGetMock.mockImplementation(() =>
      Promise.resolve({ ...LUNES, proveedores: [{ ...LUNES.proveedores[0], sinPedido: true }] }),
    )

    const modal = await abrirOrden()

    expect(modal).toHaveTextContent('OC-0142')
    expect(screen.queryByText('Sin pedido')).not.toBeInTheDocument()
  })

  it('sin conexión avisa que no hay conexión con el servidor', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorDeRed(new TypeError('Failed to fetch')))
    const modal = await abrirOrden()

    await userEvent.click(within(modal).getByRole('button', { name: 'Marcar recibido' }))

    expect(await within(modal).findByRole('alert')).toHaveTextContent('Sin conexión con el servidor.')
  })

  it('lista los proveedores del día: con orden es un botón con su detalle, estado y total; sin orden no es un botón', async () => {
    await cargada()

    expect(screen.getByRole('heading', { name: 'Pedidos' })).toBeInTheDocument()
    const fila = screen.getByRole('button', { name: /Bebidas Oeste/ })
    expect(fila).toHaveTextContent('OC-0142 · Entrega mar 8 · 3 artículos')
    expect(fila).toHaveTextContent('Pendiente')
    expect(fila).toHaveTextContent('$ 3.968,80')

    expect(screen.queryByRole('button', { name: /Lacteos del Sur/ })).not.toBeInTheDocument()
    const sinOrden = screen.getByText('Lacteos del Sur').closest('li') as HTMLElement
    expect(within(sinOrden).getByText('Por hacer')).toBeInTheDocument()
  })

  it('la orden se abre en un modal con las líneas, sus importes y el total, y se cierra con Cerrar', async () => {
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: /Bebidas Oeste/ }))

    const modal = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })
    expect(modal).toHaveTextContent('OC-0142 · Entrega mar 8')
    const filas = within(modal).getAllByRole('row')
    expect(within(filas[1]).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Gaseosa cola 2 LPRV-77',
      '4 × 8',
      '32',
      '$ 121,00',
      '$ 3.872,00',
    ])
    expect(within(filas[2]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Flete', '—', '1', '$ 60,50', '$ 60,50'])
    expect(within(filas[3]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Sin cotizar', '—', '2', '—', '—'])
    expect(within(filas[4]).getByRole('rowheader')).toHaveTextContent('Total')
    expect(filas[4]).toHaveTextContent('$ 3.968,80')

    await userEvent.click(within(modal).getByRole('button', { name: 'Cerrar' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('las líneas del modal se ordenan por cada columna de datos, con las vacías al final', async () => {
    await cargada()
    await userEvent.click(screen.getByRole('button', { name: /Bebidas Oeste/ }))
    const modal = await screen.findByRole('dialog', { name: 'Bebidas Oeste' })

    const encabezados = within(modal).getAllByRole('columnheader')
    expect(encabezados.map((th) => th.textContent)).toEqual(['Artículo', 'Bultos', 'Unidades', 'Costo final', 'Subtotal'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()

    const articulos = () =>
      within(modal)
        .getAllByRole('row')
        .slice(1, 4)
        .map((fila) => within(fila).getAllByRole('cell')[0].textContent)

    expect(articulos()).toEqual(['Gaseosa cola 2 LPRV-77', 'Flete', 'Sin cotizar'])

    const subtotal = encabezados[4]
    await userEvent.click(within(subtotal).getByRole('button'))
    expect(subtotal).toHaveAttribute('aria-sort', 'ascending')
    expect(articulos()).toEqual(['Flete', 'Gaseosa cola 2 LPRV-77', 'Sin cotizar'])

    await userEvent.click(within(subtotal).getByRole('button'))
    expect(subtotal).toHaveAttribute('aria-sort', 'descending')
    expect(articulos()).toEqual(['Gaseosa cola 2 LPRV-77', 'Flete', 'Sin cotizar'])

    await userEvent.click(within(encabezados[0]).getByRole('button'))
    expect(encabezados[0]).toHaveAttribute('aria-sort', 'ascending')
    expect(subtotal).toHaveAttribute('aria-sort', 'none')
    expect(articulos()).toEqual(['Flete', 'Gaseosa cola 2 LPRV-77', 'Sin cotizar'])

    await userEvent.click(within(encabezados[1]).getByRole('button'))
    expect(articulos()).toEqual(['Gaseosa cola 2 LPRV-77', 'Flete', 'Sin cotizar'])

    await userEvent.click(within(encabezados[3]).getByRole('button'))
    expect(articulos()).toEqual(['Flete', 'Gaseosa cola 2 LPRV-77', 'Sin cotizar'])

    await userEvent.click(within(encabezados[2]).getByRole('button'))
    expect(articulos()).toEqual(['Flete', 'Sin cotizar', 'Gaseosa cola 2 LPRV-77'])
    expect(within(modal).getByRole('rowheader')).toHaveTextContent('Total')
  })

  it('los botones de día piden la fecha vecina y "Hoy" vuelve a pedir sin fecha', async () => {
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: 'Día siguiente' }))

    expect(await screen.findByText('Martes 8 de diciembre')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia?fecha=2026-12-08')
    expect(await screen.findByText('Sin proveedores')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Hoy' }))

    expect(await screen.findByText('Lunes 7 de diciembre')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia')
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
  })

  it('"Hoy" estando ya en hoy vuelve a leer el día y no deja la pantalla cargando', async () => {
    await cargada()
    expect(apiGetMock).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('button', { name: 'Hoy' }))

    await waitFor(() => expect(apiGetMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia')
  })

  it('el día anterior pide la fecha del día previo', async () => {
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: 'Día anterior' }))

    expect(await screen.findByText('Domingo 6 de diciembre')).toBeInTheDocument()
    expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia?fecha=2026-12-06')
  })

  it('una respuesta vieja no pisa el día elegido después', async () => {
    let resolverMartes: (valor: PedidosDelDia) => void = () => undefined
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/pedidos-del-dia') return Promise.resolve(LUNES)
      if (ruta === '/pos/pedidos-del-dia?fecha=2026-12-08') return new Promise<PedidosDelDia>((r) => (resolverMartes = r))
      return Promise.resolve(LUNES)
    })
    await cargada()

    await userEvent.click(screen.getByRole('button', { name: 'Día siguiente' }))
    await waitFor(() => expect(apiGetMock).toHaveBeenLastCalledWith('/pos/pedidos-del-dia?fecha=2026-12-08'))
    await userEvent.click(screen.getByRole('button', { name: 'Día anterior' }))
    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()

    resolverMartes(MARTES)
    await new Promise((r) => setTimeout(r, 0))

    expect(screen.getByText('Lunes 7 de diciembre')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
    expect(screen.queryByText('Sin proveedores')).not.toBeInTheDocument()
  })

  it('mientras no se conoce hoy los botones de día esperan', async () => {
    apiGetMock.mockImplementation(() => new Promise(() => undefined))
    render(<PantallaDePedidos />)

    expect(screen.getByRole('button', { name: 'Día siguiente' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Día anterior' })).toBeDisabled()
  })

  it('si falla la lectura avisa y Reintentar la pide de nuevo', async () => {
    apiGetMock.mockImplementationOnce(() => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))))
    render(<PantallaDePedidos />)

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los pedidos.')

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('button', { name: /Bebidas Oeste/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(apiGetMock).toHaveBeenCalledTimes(2)
  })
})
