import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ModalDeOrdenRecurrente } from './ModalDeOrdenRecurrente'
import type { AlicuotaIvaListado, ArticuloListado, LoteRecurrenteCreado, PuntoVentaListado } from '../../api/tipos'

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
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

// Hoy fijo: lunes 7 de diciembre de 2026, para que los rangos y el mes que cambia no dependan del reloj.
vi.mock('../../api/compras', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../../api/compras')>()),
  fechaDeHoyParaPago: () => '2026-12-07',
}))

const ALICUOTAS: AlicuotaIvaListado[] = [{ id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true }]

const PUNTO_DE_VENTA: PuntoVentaListado = {
  id: 9,
  idTenant: 1,
  idEmpresa: 1,
  nombre: 'Depósito Norte',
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

function opcionDeProveedor(id: number, etiqueta: string) {
  return {
    id,
    etiqueta,
    razonSocial: `${etiqueta} SA`,
    nombreFantasia: null,
    activo: true,
    percibeIva: false,
    percibeIibb: false,
    preciosIncluyenIva: false,
    tieneDatosFiscales: true,
    alicuotaPercepcionIvaPorDefecto: null,
    alicuotaPercepcionIibbPorDefecto: null,
  }
}

function loteFixture(sobrescribir: Partial<LoteRecurrenteCreado> = {}): LoteRecurrenteCreado {
  return {
    idLote: 5,
    idProveedor: 4,
    idPuntoVenta: 9,
    desde: '2026-12-07',
    hasta: '2026-12-20',
    dias: [1, 3],
    observaciones: null,
    repetido: false,
    ordenes: [
      { id: 1, numero: 101, fechaEsperada: '2026-12-07', totalEstimado: 1210 },
      { id: 2, numero: 102, fechaEsperada: '2026-12-09', totalEstimado: 1210 },
    ],
    ...sobrescribir,
  }
}

function deferida<T>() {
  let resolver!: (valor: T) => void
  let rechazar!: (motivo: unknown) => void
  const promesa = new Promise<T>((res, rej) => {
    resolver = res
    rechazar = rej
  })
  return { promesa, resolver, rechazar }
}

let resultadosDeBusqueda: Record<string, ArticuloListado[]> = {}

function articuloFixture(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 10,
    codigoInterno: 'ART-10',
    nombre: 'Yerba 1kg',
    descripcion: null,
    idArea: 1,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: null,
    idAlicuotaIva: 3,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: null,
    costoListaPor: null,
    costoListaIncluyeIva: null,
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

function mockearReferencia() {
  apiGetMock.mockImplementation((ruta: string) => {
    const busqueda = /^\/articulos\?busqueda=([^&]+)/.exec(ruta)
    if (busqueda) {
      const items = resultadosDeBusqueda[decodeURIComponent(busqueda[1])] ?? []
      return Promise.resolve({ items, total: items.length, pagina: 1, tamanio: 25 })
    }
    const articulo = /^\/articulos\/(\d+)$/.exec(ruta)
    if (articulo) {
      const buscado = Object.values(resultadosDeBusqueda).flat().find((a) => a.id === Number(articulo[1]))
      return Promise.resolve(buscado ?? articuloFixture({ id: Number(articulo[1]) }))
    }
    if (ruta.startsWith('/proveedores/opciones-de-compra')) {
      return Promise.resolve({
        items: [opcionDeProveedor(4, 'Proveedor Cuatro'), opcionDeProveedor(5, 'Proveedor Cinco')],
        alicuotaPercepcionIvaDeLaEmpresa: null,
        alicuotaPercepcionIibbDeLaEmpresa: null,
      })
    }
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve(ALICUOTAS)
    if (ruta === '/puntos-venta') return Promise.resolve([PUNTO_DE_VENTA])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

type Usuario = ReturnType<typeof userEvent.setup>

const celda = (fila: number, etiqueta: string) => {
  const filas = Array.from(screen.getByRole('table', { name: 'Items de la orden de compra' }).querySelectorAll<HTMLElement>('tr[data-fila]'))
  return within(filas[fila]).getByLabelText(`${etiqueta}, línea ${fila + 1}`)
}

/** Espera los DATOS de la referencia (proveedores, punto de venta y alícuotas), no el elemento que se pinta antes. */
async function esperarReferencia() {
  await screen.findByRole('option', { name: 'Proveedor Cuatro' })
  await within(celda(0, 'IVA')).findByRole('option', { name: '21%' })
  await waitFor(() => expect(screen.getByLabelText('Punto de venta')).toHaveValue('9'))
}

async function cargarConcepto(usuario: Usuario, fila: number) {
  await usuario.type(celda(fila, 'Detalle'), 'Flete')
  await usuario.type(celda(fila, 'Cantidad'), '2')
  await usuario.type(celda(fila, 'Costo estimado'), '500')
  await usuario.selectOptions(celda(fila, 'IVA'), '3')
}

async function elegirRango(usuario: Usuario, desde: string, hasta: string) {
  await usuario.type(screen.getByLabelText('Desde'), desde)
  await usuario.type(screen.getByLabelText('Hasta'), hasta)
}

async function dejarSoloLosDias(usuario: Usuario, conservar: string[]) {
  for (const dia of ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']) {
    if (!conservar.includes(dia)) await usuario.click(screen.getByRole('button', { name: dia }))
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const botonCrear = () => screen.getByRole('button', { name: /^Crear (\d+ órdenes?|órdenes)$/ })

let onCerrar: Mock<() => void>
let onCreado: Mock<(lote: LoteRecurrenteCreado) => void>

async function abrirModal(usuario: Usuario) {
  mockearReferencia()
  render(<ModalDeOrdenRecurrente onCerrar={onCerrar} onCreado={onCreado} />)
  await esperarReferencia()
  return usuario
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  resultadosDeBusqueda = {}
  onCerrar = vi.fn<() => void>()
  onCreado = vi.fn<(lote: LoteRecurrenteCreado) => void>()
})

afterEach(cleanup)

describe('ModalDeOrdenRecurrente — días y cuenta de órdenes', () => {
  it('abre con todos los días marcados y el punto de venta de la sesión', async () => {
    await abrirModal(userEvent.setup())

    for (const [nombre, letra] of [
      ['Lunes', 'L'],
      ['Martes', 'M'],
      ['Miércoles', 'X'],
      ['Jueves', 'J'],
      ['Viernes', 'V'],
      ['Sábado', 'S'],
      ['Domingo', 'D'],
    ]) {
      const chip = screen.getByRole('button', { name: nombre })
      expect(chip).toHaveAttribute('aria-pressed', 'true')
      expect(chip).toHaveTextContent(letra)
    }
    expect(screen.getByRole('button', { name: 'Crear 0 órdenes' })).toBeDisabled()
  })

  it('un día se desmarca y se vuelve a marcar', async () => {
    const usuario = await abrirModal(userEvent.setup())

    await usuario.click(screen.getByRole('button', { name: 'Domingo' }))
    expect(screen.getByRole('button', { name: 'Domingo' })).toHaveAttribute('aria-pressed', 'false')
    await usuario.click(screen.getByRole('button', { name: 'Domingo' }))
    expect(screen.getByRole('button', { name: 'Domingo' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('cuenta las órdenes de los días elegidos y dice el primer y el último día del rango', async () => {
    const usuario = await abrirModal(userEvent.setup())

    await elegirRango(usuario, '07/12/2026', '20/12/2026')
    await dejarSoloLosDias(usuario, ['Lunes', 'Miércoles'])

    expect(screen.getByText('Se crean 4 órdenes')).toBeInTheDocument()
    expect(screen.getByText('Del 07/12 al 16/12')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear 4 órdenes' })).toBeInTheDocument()
  })

  it('el rango que cruza el fin de mes y de año cuenta ambos extremos', async () => {
    const usuario = await abrirModal(userEvent.setup())

    await elegirRango(usuario, '28/12/2026', '04/01/2027')

    expect(screen.getByText('Se crean 8 órdenes')).toBeInTheDocument()
    expect(screen.getByText('Del 28/12 al 04/01')).toBeInTheDocument()
  })

  it('con una sola orden el botón va en singular', async () => {
    const usuario = await abrirModal(userEvent.setup())

    await elegirRango(usuario, '09/12/2026', '09/12/2026')
    await dejarSoloLosDias(usuario, ['Miércoles'])

    expect(screen.getByText('Se crean 1 orden')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear 1 orden' })).toBeInTheDocument()
  })

  it('más de 120 órdenes muestra el tope y deshabilita el botón aunque las líneas estén completas', async () => {
    const usuario = await abrirModal(userEvent.setup())
    await cargarConcepto(usuario, 0)

    await elegirRango(usuario, '07/12/2026', '06/04/2027')

    expect(screen.getByText('Se crean más de 120 órdenes')).toBeInTheDocument()
    expect(screen.getByText('Un lote no puede crear más de 120 órdenes.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear órdenes' })).toBeDisabled()
  })

  it('exactamente 120 órdenes se puede crear', async () => {
    const usuario = await abrirModal(userEvent.setup())
    await cargarConcepto(usuario, 0)

    await elegirRango(usuario, '07/12/2026', '05/04/2027')

    expect(screen.getByText('Se crean 120 órdenes')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear 120 órdenes' })).toBeEnabled()
  })

  it('el total estimado por orden sale de las líneas', async () => {
    const usuario = await abrirModal(userEvent.setup())

    await cargarConcepto(usuario, 0)

    // 2 × 500 con el IVA adentro: el costo se carga final.
    expect(screen.getByText(/Total estimado por orden:/)).toHaveTextContent('1.000')
  })

  it('el cliente bloquea solo lo que es pasado en cualquier zona horaria: anteayer no, ayer sí pasa', async () => {
    const usuario = await abrirModal(userEvent.setup())

    await usuario.type(screen.getByLabelText('Desde'), '05/12/2026')
    expect(screen.getByLabelText('Desde')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Se crean 0 órdenes')).toBeInTheDocument()

    await usuario.clear(screen.getByLabelText('Desde'))
    await usuario.type(screen.getByLabelText('Desde'), '06/12/2026')
    expect(screen.getByLabelText('Desde')).not.toHaveAttribute('aria-invalid', 'true')
    await usuario.type(screen.getByLabelText('Hasta'), '20/12/2026')
    expect(screen.getByText('Se crean 15 órdenes')).toBeInTheDocument()
  })

  it('sin fechas el pie no dice "Del … al …" y solo el conteo es región en vivo', async () => {
    const usuario = await abrirModal(userEvent.setup())

    expect(screen.queryByText(/^Del /)).not.toBeInTheDocument()
    expect(screen.getByText('Se crean 0 órdenes')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByText(/Total estimado por orden:/).closest('[aria-live]')).toBeNull()

    await elegirRango(usuario, '07/12/2026', '09/12/2026')
    expect(screen.getByText('Del 07/12 al 09/12')).toBeInTheDocument()
  })

  it('sin ninguna línea cotizada el total estimado es "—", nunca $ 0', async () => {
    const usuario = await abrirModal(userEvent.setup())
    expect(screen.getByText(/Total estimado por orden:/)).toHaveTextContent('Total estimado por orden: —')

    await usuario.type(celda(0, 'Detalle'), 'Flete')
    await usuario.type(celda(0, 'Cantidad'), '2')
    await usuario.selectOptions(celda(0, 'IVA'), '3')

    expect(screen.getByText(/Total estimado por orden:/)).toHaveTextContent('Total estimado por orden: —')
  })

  it('los días del proveedor se precargan solo si quien abre el modal los entrega', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    render(<ModalDeOrdenRecurrente onCerrar={onCerrar} onCreado={onCreado} diasDelProveedor={(id) => (id === 4 ? [2, 4] : null)} />)
    await esperarReferencia()

    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    expect(screen.getByRole('button', { name: 'Martes' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Lunes' })).toHaveAttribute('aria-pressed', 'false')

    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '5')
    expect(screen.getByRole('button', { name: 'Martes' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Lunes' })).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('ModalDeOrdenRecurrente — creación', () => {
  async function completarFormulario(usuario: Usuario) {
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await elegirRango(usuario, '07/12/2026', '20/12/2026')
    await dejarSoloLosDias(usuario, ['Lunes', 'Miércoles'])
    await usuario.type(screen.getByLabelText('Observaciones'), '  Entrega temprano ')
    await cargarConcepto(usuario, 0)
  }

  it('manda el cuerpo exacto: días ISO, fechas, observaciones y las líneas completas', async () => {
    apiPostMock.mockResolvedValue(loteFixture())
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][0]).toBe('/ordenes-compra/recurrentes')
    expect(apiPostMock.mock.calls[0][1]).toEqual({
      claveDeIdempotencia: expect.stringMatching(UUID),
      idProveedor: 4,
      idPuntoVenta: 9,
      desde: '2026-12-07',
      hasta: '2026-12-20',
      dias: [1, 3],
      observaciones: 'Entrega temprano',
      items: [
        {
          idArticulo: null,
          descripcion: 'Flete',
          cantidadPedida: 2,
          costoUnitarioEstimado: 413.2231,
          bultos: null,
          unidadesPorBulto: null,
          descuentoPorcentaje: null,
          idAlicuotaIva: 3,
        },
      ],
    })
  })

  it('al crear avisa a quien abrió el modal con la respuesta', async () => {
    const lote = loteFixture()
    apiPostMock.mockResolvedValue(lote)
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))

    await waitFor(() => expect(onCreado).toHaveBeenCalledWith(lote))
    expect(onCerrar).not.toHaveBeenCalled()
  })

  it('sin proveedor el clic explica qué falta y no manda nada', async () => {
    const usuario = await abrirModal(userEvent.setup())
    await elegirRango(usuario, '07/12/2026', '20/12/2026')
    await cargarConcepto(usuario, 0)

    await usuario.click(botonCrear())

    expect(await screen.findByRole('alert')).toHaveTextContent('Elegí un proveedor.')
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('una línea a medio cargar deshabilita el botón y marca la fila', async () => {
    const usuario = await abrirModal(userEvent.setup())
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await elegirRango(usuario, '07/12/2026', '20/12/2026')

    await usuario.type(celda(0, 'Detalle'), 'Flete')

    expect(botonCrear()).toBeDisabled()
    expect(celda(0, 'Cantidad')).toHaveAttribute('aria-invalid', 'true')
  })

  it('un rechazo del servidor se explica con un mensaje corto y deja el modal abierto para reintentar', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'lote_desde_en_el_pasado', 'mensaje crudo'))
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('La fecha desde no puede ser anterior a hoy.')
    expect(onCreado).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Crear 4 órdenes' })).toBeEnabled()
  })

  it('un desde de ayer pasa el cliente y, si el servidor lo rechaza por la zona del punto de venta, lo explica en línea', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'lote_desde_en_el_pasado', 'mensaje crudo'))
    const usuario = await abrirModal(userEvent.setup())
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await elegirRango(usuario, '06/12/2026', '20/12/2026')
    await dejarSoloLosDias(usuario, ['Lunes', 'Miércoles'])
    await cargarConcepto(usuario, 0)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ desde: '2026-12-06' })
    expect(await screen.findByRole('alert')).toHaveTextContent('La fecha desde no puede ser anterior a hoy.')
    expect(screen.getByRole('button', { name: 'Crear 4 órdenes' })).toBeEnabled()
  })

  it('una línea de artículo por bultos manda el costo por unidad (importe / unidades por bulto) y los bultos', async () => {
    resultadosDeBusqueda['yerba'] = [articuloFixture({ unidadesPorBulto: 12, costoListaPor: 'Bulto' })]
    apiPostMock.mockResolvedValue(loteFixture())
    const usuario = await abrirModal(userEvent.setup())
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await elegirRango(usuario, '07/12/2026', '09/12/2026')
    await dejarSoloLosDias(usuario, ['Lunes'])
    await usuario.type(celda(0, 'Detalle'), 'yerba')
    await usuario.click(await screen.findByRole('option', { name: /Yerba 1kg/ }))
    await waitFor(() => expect(celda(0, 'UM')).toHaveValue('Bulto'))
    await usuario.clear(celda(0, 'Costo estimado'))
    await usuario.type(celda(0, 'Costo estimado'), '1200')
    await usuario.type(celda(0, 'Cantidad'), '3')

    await usuario.click(screen.getByRole('button', { name: 'Crear 1 orden' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toEqual({
      claveDeIdempotencia: expect.stringMatching(UUID),
      idProveedor: 4,
      idPuntoVenta: 9,
      desde: '2026-12-07',
      hasta: '2026-12-09',
      dias: [1],
      observaciones: null,
      items: [
        {
          idArticulo: 10,
          descripcion: 'Yerba 1kg',
          cantidadPedida: 0,
          costoUnitarioEstimado: 82.6446,
          bultos: 3,
          unidadesPorBulto: 12,
          descuentoPorcentaje: null,
          idAlicuotaIva: 3,
        },
      ],
    })
  })

  it('un código desconocido muestra el mensaje del servidor', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'otra_cosa', 'El punto de venta está dado de baja.'))
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('El punto de venta está dado de baja.')
  })

  it('mientras se crea todo queda inerte y el botón dice Creando…', async () => {
    const envio = deferida<LoteRecurrenteCreado>()
    apiPostMock.mockReturnValue(envio.promesa)
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Creando…' })).toBeDisabled())
    expect(screen.getByLabelText('Proveedor')).toBeDisabled()
    expect(screen.getByLabelText('Punto de venta')).toBeDisabled()
    expect(screen.getByLabelText('Desde')).toBeDisabled()
    expect(screen.getByLabelText('Hasta')).toBeDisabled()
    expect(screen.getByLabelText('Observaciones')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Lunes' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(celda(0, 'Detalle')).toBeDisabled()

    await act(async () => {
      envio.resolver(loteFixture())
    })
    expect(onCreado).toHaveBeenCalledTimes(1)
  })

  it('dos activaciones en el mismo tick crean un solo lote', async () => {
    const envio = deferida<LoteRecurrenteCreado>()
    apiPostMock.mockReturnValue(envio.promesa)
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)
    const boton = screen.getByRole('button', { name: 'Crear 4 órdenes' })

    act(() => {
      fireEvent.click(boton)
      fireEvent.click(boton)
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    await act(async () => {
      envio.resolver(loteFixture())
    })
    expect(onCreado).toHaveBeenCalledTimes(1)
  })
})

describe('ModalDeOrdenRecurrente — clave de idempotencia', () => {
  async function completarFormulario(usuario: Usuario) {
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '4')
    await elegirRango(usuario, '07/12/2026', '20/12/2026')
    await dejarSoloLosDias(usuario, ['Lunes', 'Miércoles'])
    await cargarConcepto(usuario, 0)
  }

  const clavesEnviadas = () => apiPostMock.mock.calls.map((llamada) => (llamada[1] as { claveDeIdempotencia: string }).claveDeIdempotencia)

  it('el reintento de la misma solicitud tras un corte de red o un 503 reutiliza la clave', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiPostMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ErrorApi(503, 'resultado_incierto', 'No se pudo confirmar.'))
      .mockResolvedValueOnce(loteFixture({ repetido: true }))
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    for (let intento = 0; intento < 3; intento++) {
      await usuario.click(await screen.findByRole('button', { name: 'Crear 4 órdenes' }))
      await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(intento + 1))
      if (intento < 2) await screen.findByRole('alert')
    }

    const claves = clavesEnviadas()
    expect(new Set(claves).size).toBe(1)
    expect(claves[0]).toMatch(UUID)
    await waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
  })

  it('cambiar cualquier dato después de un intento fallido genera una clave nueva', async () => {
    apiPostMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    await screen.findByRole('alert')
    await usuario.type(screen.getByLabelText('Observaciones'), 'Con otra nota')
    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))
    await screen.findByRole('alert')
    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(3))

    const [primera, segunda, tercera] = clavesEnviadas()
    expect(segunda).not.toBe(primera)
    expect(tercera).toBe(segunda)
  })

  it('un cambio de líneas también renueva la clave', async () => {
    apiPostMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    await screen.findByRole('alert')
    await usuario.clear(celda(0, 'Cantidad'))
    await usuario.type(celda(0, 'Cantidad'), '7')
    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2))

    const [primera, segunda] = clavesEnviadas()
    expect(segunda).not.toBe(primera)
  })

  it('si el servidor dice que la clave se reutilizó, lo explica y el próximo envío lleva otra', async () => {
    const { ErrorApi } = await import('../../api/cliente')
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'clave_de_idempotencia_reutilizada', 'crudo')).mockResolvedValue(loteFixture())
    const usuario = await abrirModal(userEvent.setup())
    await completarFormulario(usuario)

    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese pedido ya se envió con otros datos. Volvé a crear las órdenes.')
    await usuario.click(screen.getByRole('button', { name: 'Crear 4 órdenes' }))
    await waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))

    const [primera, segunda] = clavesEnviadas()
    expect(segunda).not.toBe(primera)
  })
})
