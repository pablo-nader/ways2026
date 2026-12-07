import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CompraEditor } from './CompraEditor'
import { cargarConcepto, cargarFila, celdaDeItems, filaDeItems, respuestaDeOpcionesDeCompra } from './compras/ayudasDePruebaDeGrilla'
import { ROL } from '../api/tipos'
import type {
  AlicuotaIvaListado,
  CompraDetalle,
  ProveedorListado,
  PuntoVentaListado,
  TipoComprobanteListado,
  UsuarioAutenticado,
} from '../api/tipos'

// Precio final (precios con IVA incluido) y percepciones en el editor de compras: pre-carga desde
// proveedor (la alícuota la resuelve el servidor), recálculo mientras la fila no está a mano, A mano / Recalcular y qué se envía.

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()

vi.mock('../api/cliente', () => ({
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
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return {
    id: 1,
    usuario: 'admin',
    mail: 'admin@ways.test',
    rolId: ROL.Admin,
    rol: 'Admin',
    ultimaConexion: null,
    idTenant: 1,
    ...sobrescribir,
  }
}

let usuarioActual: UsuarioAutenticado | null = usuarioFixture()

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ usuario: usuarioActual, cargando: false, iniciarSesion: vi.fn(), cerrarSesion: vi.fn() }),
}))

function proveedorFixture(sobrescribir: Partial<ProveedorListado> = {}): ProveedorListado {
  return {
    id: 1,
    razonSocial: 'Proveedor Uno SA',
    nombreFantasia: null,
    cuit: null,
    idCondicionFiscal: 1,
    domicilio: null,
    telefono: null,
    email: null,
    vendedor: null,
    celularVendedor: null,
    supervisor: null,
    celularSupervisor: null,
    margen: null,
    observaciones: null,
    activo: true,
    idEmpresa: null,
    percibeIibb: true,
    percibeIva: true,
    preciosIncluyenIva: true,
    ...sobrescribir,
  }
}

const tipoFA: TipoComprobanteListado = {
  id: 5,
  clase: 'Compra',
  codigo: 'C-FA',
  nombre: 'Factura A',
  letra: 'A',
  signo: 1,
  discriminaIva: true,
  esFiscal: false,
  afectaStock: true,
  codigoAfip: null,
  activo: true,
  registraLibroIva: true,
}

const tipoRM: TipoComprobanteListado = {
  ...tipoFA,
  id: 7,
  codigo: 'C-RM',
  nombre: 'Remito',
  letra: 'X',
  discriminaIva: false,
  registraLibroIva: false,
}

const alicuota21: AlicuotaIvaListado = { id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true }

const puntoVenta: PuntoVentaListado = {
  id: 2,
  idTenant: 1,
  idEmpresa: 10,
  nombre: 'Casa Central',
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

function compraFixture(sobrescribir: Partial<CompraDetalle> = {}): CompraDetalle {
  return {
    id: 1,
    idProveedor: 1,
    idTipoComprobante: 5,
    idPuntoVenta: 2,
    numeroExterno: '0003-00012345',
    fechaComprobante: '2026-08-01',
    fechaRecepcion: null,
    subtotal: 1210,
    descuentoTotal: 0,
    ivaTotal: 210,
    impuestosInternos: 0,
    total: 1240,
    observaciones: null,
    estado: 'Borrador',
    origen: 'Manual',
    items: [
      {
        orden: 1,
        idArticulo: null,
        descripcion: 'Total del comprobante',
        cantidad: 1,
        bultos: null,
        unidadesPorBulto: null,
        costoUnitario: 1210,
        descuento: 0,
        idAlicuotaIva: 3,
        porcentajeIva: 21,
        total: 1210,
        impuestoInterno: 0,
        actualizaCosto: false,
        precioSugerido: null,
        codigoLote: null,
        fechaVencimiento: null,
        idLote: null,
        codigoProveedor: null,
      },
    ],
    idOrdenCompra: null,
    discriminaIva: true,
    alicuotas: [{ idAlicuotaIva: 3, porcentaje: 21, neto: 1000, iva: 210 }],
    preciosIncluyenIva: true,
    percepciones: [{ tipo: 'iibb', alicuota: 3, baseImponible: 1000, importe: 30 }],
    pagado: 0,
    saldoPendiente: 0,
    ...sobrescribir,
  }
}

function mockearReferencia(
  proveedores: ProveedorListado[] = [proveedorFixture()],
  sobrescribirGet?: (ruta: string) => Promise<unknown> | undefined,
  alicuotasDeLaEmpresa = { iva: 1.5 as number | null, iibb: 3 as number | null },
) {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = sobrescribirGet?.(ruta)
    if (propia) return propia
    if (ruta.startsWith('/proveedores')) {
      return Promise.resolve(respuestaDeOpcionesDeCompra(proveedores, { alicuotasDeLaEmpresa }))
    }
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFA, tipoRM])
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve([alicuota21])
    if (ruta === '/puntos-venta') return Promise.resolve([puntoVenta])
    if (ruta === '/catalogos/listas-precio') return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function renderEditor(idCompra: string | number) {
  return render(
    <MemoryRouter initialEntries={[`/compras/${idCompra}`]}>
      <Routes>
        <Route path="/compras/:id" element={<CompraEditor />} />
      </Routes>
    </MemoryRouter>,
  )
}

/** Compra nueva con proveedor, tipo y punto de venta elegidos en el orden en que lo hace un
 * operador: las sugerencias salen de esas tres elecciones. */
async function prepararCompraNueva(usuario: ReturnType<typeof userEvent.setup>, idTipo = '5') {
  renderEditor('nueva')
  // Esperar el DATO (las opciones cargadas), no el select que se renderiza antes del fetch.
  await screen.findByRole('option', { name: 'Proveedor Uno SA' })
  await screen.findByRole('option', { name: /Factura A/ })
  await screen.findByRole('option', { name: 'Casa Central' })
  await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')
  await usuario.selectOptions(screen.getByLabelText('Tipo'), idTipo)
  await usuario.selectOptions(screen.getByLabelText('Punto de venta'), '2')
  await waitFor(() => expect(within(filaDeItems(0)).getByLabelText(/^Cantidad, línea \d+$/)).toBeEnabled())
}

function tablaDePercepciones() {
  return screen.getByRole('table', { name: 'Percepciones' })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  usuarioActual = usuarioFixture()
})

describe('CompraEditor — precios con IVA incluido', () => {
  it('elegir un proveedor cuyos precios incluyen IVA tilda el modo y el total no suma el IVA dos veces', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)

    expect(screen.getByLabelText('Precios con IVA incluido')).toBeChecked()

    await cargarConcepto(usuario, '1210')

    // neto 1.000 + IVA 210 = lo tipeado; más las percepciones sugeridas (30 + 15) = 1.255
    const tabla = screen.getByRole('table', { name: 'Desglose de IVA' })
    const fila = within(tabla).getByText('21%').closest('tr') as HTMLElement
    expect(within(fila).getByText('$ 1.000,00')).toBeInTheDocument()
    expect(within(fila).getByLabelText('IVA impreso 21%')).toHaveValue('210,00')
    expect(screen.getByText('$ 1.255,00')).toBeInTheDocument()
  })

  it('un proveedor sin ese flag deja el modo apagado y el IVA se suma al neto tipeado', async () => {
    mockearReferencia([proveedorFixture({ preciosIncluyenIva: false, percibeIibb: false, percibeIva: false })])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)

    expect(screen.getByLabelText('Precios con IVA incluido')).not.toBeChecked()

    await cargarConcepto(usuario, '1000')

    expect(screen.getByText('$ 1.210,00')).toBeInTheDocument()
  })

  it('el tilde se puede cambiar a mano, descarta el IVA impreso y reinterpreta el importe sin cambiar lo que cuesta', async () => {
    mockearReferencia([proveedorFixture({ percibeIibb: false, percibeIva: false })])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const campo = screen.getByLabelText('IVA impreso 21%')
    await usuario.clear(campo)
    await usuario.type(campo, '210,5')
    await usuario.tab()
    expect(screen.getByText('Calculado: $ 210,00')).toBeInTheDocument()

    await usuario.click(screen.getByLabelText('Precios con IVA incluido'))

    expect(screen.getByLabelText('Precios con IVA incluido')).not.toBeChecked()
    expect(screen.queryByText(/Calculado:/)).not.toBeInTheDocument()
    expect(celdaDeItems(0, 'Importe')).toHaveValue('1.000,0000')
    expect(screen.getByText('Total', { selector: 'span' }).nextElementSibling).toHaveTextContent('$ 1.210,00')
  })

  it('un remito que no discrimina no ofrece el tilde y no manda el modo aunque el proveedor lo traiga', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(compraFixture({ id: 99 }))
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario, '7')
    await cargarConcepto(usuario, '1000')

    expect(screen.queryByLabelText('Precios con IVA incluido')).not.toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.preciosIncluyenIva).toBe(false)
    expect(cuerpo.percepciones).toBeNull()
  })

  it('al guardar manda el modo de precios con IVA incluido', async () => {
    mockearReferencia([proveedorFixture({ percibeIibb: false, percibeIva: false })])
    apiPostMock.mockResolvedValue(compraFixture({ id: 99 }))
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)

    await cargarConcepto(usuario, '1210')
    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.preciosIncluyenIva).toBe(true)
  })
})

const baseDe = (tabla: HTMLElement, percepcion: string) =>
  (within(tabla).getByText(percepcion).closest('tr') as HTMLElement).querySelectorAll('td')[1]

describe('CompraEditor — percepciones', () => {
  it('elegir proveedor, tipo y punto de venta deja las dos filas fijas con la alícuota del servidor y la base del neto gravado', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const tabla = tablaDePercepciones()
    expect(baseDe(tabla, 'Percepción IIBB')).toHaveTextContent('$ 1.000,00')
    expect(within(tabla).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('3')
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('30,00')
    expect(within(tabla).getByLabelText('Alícuota Percepción IVA')).toHaveValue('1,5')
    expect(within(tabla).getByLabelText('Importe Percepción IVA')).toHaveValue('15,00')
    expect(within(tabla).queryByText('A mano')).not.toBeInTheDocument()
    expect(within(tabla).queryByRole('button', { name: /Quitar|Recalcular/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^\+ Percepción/ })).not.toBeInTheDocument()
  })

  it('el bloque Impuestos agrupa el desglose y las percepciones, y Totales queda aparte', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const impuestos = screen.getByRole('region', { name: 'Impuestos' })
    const totales = screen.getByRole('region', { name: 'Totales' })
    expect(within(impuestos).getByRole('table', { name: 'Desglose de IVA' })).toBeInTheDocument()
    expect(within(impuestos).getByRole('table', { name: 'Percepciones' })).toBeInTheDocument()
    expect(within(totales).getByText('$ 1.255,00')).toBeInTheDocument()
    expect(within(totales).queryByRole('table')).not.toBeInTheDocument()
  })

  it('mientras la fila es automática, la percepción sigue al neto cuando cambian las líneas', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const costo = within(filaDeItems(0)).getByLabelText(/^Importe, línea \d+$/)
    await usuario.clear(costo)
    await usuario.type(costo, '2420')
    await usuario.tab()

    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('60,00')
  })

  it('tipear el importe de la factura deja la fila "A mano": un cambio de líneas ya no la pisa', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const importe = within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')
    await usuario.clear(importe)
    await usuario.type(importe, '31,07')
    await usuario.tab()

    const costo = within(filaDeItems(0)).getByLabelText(/^Importe, línea \d+$/)
    await usuario.clear(costo)
    await usuario.type(costo, '2420')
    await usuario.tab()

    const tabla = tablaDePercepciones()
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('31,07')
    expect(within(tabla).getAllByText('A mano')).toHaveLength(1)
    // la otra sigue automática y sí se recalcula: 1,5% de 2.000
    expect(within(tabla).getByLabelText('Importe Percepción IVA')).toHaveValue('30,00')
  })

  it('pasar por el importe de una fila automática sin cambiarlo no la deja "A mano"', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    await usuario.click(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB'))
    await usuario.click(document.body)

    const tabla = tablaDePercepciones()
    expect(within(tabla).queryByText('A mano')).not.toBeInTheDocument()
    const costo = within(filaDeItems(0)).getByLabelText(/^Importe, línea \d+$/)
    await usuario.clear(costo)
    await usuario.type(costo, '2420')
    await usuario.tab()
    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('60,00')
  })

  it('Recalcular devuelve la fila a mano al cálculo automático y vuelve a seguir las líneas', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')
    const importe = within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')
    await usuario.clear(importe)
    await usuario.type(importe, '31,07')
    await usuario.tab()

    await usuario.click(within(tablaDePercepciones()).getByRole('button', { name: 'Recalcular Percepción IIBB' }))

    const tabla = tablaDePercepciones()
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('30,00')
    expect(within(tabla).queryByText('A mano')).not.toBeInTheDocument()
    const costo = within(filaDeItems(0)).getByLabelText(/^Importe, línea \d+$/)
    await usuario.clear(costo)
    await usuario.type(costo, '2420')
    await usuario.tab()
    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('60,00')
  })

  it('tipear la alícuota recalcula el importe en vivo y no deja la fila "A mano"', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const alicuotaIibb = within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')
    await usuario.clear(alicuotaIibb)
    await usuario.type(alicuotaIibb, '5')
    await usuario.click(document.body)

    const tabla = tablaDePercepciones()
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('50,00')
    expect(within(tabla).queryByText('A mano')).not.toBeInTheDocument()
    const costo = within(filaDeItems(0)).getByLabelText(/^Importe, línea \d+$/)
    await usuario.clear(costo)
    await usuario.type(costo, '2420')
    await usuario.tab()
    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('100,00')
  })

  it('al guardar manda cada percepción con el importe de la factura, base y alícuota informativas', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(compraFixture({ id: 99 }))
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')
    const importe = within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')
    await usuario.clear(importe)
    await usuario.type(importe, '31,07')
    await usuario.tab()

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.percepciones).toEqual([
      { tipo: 'iibb', baseImponible: 1000, alicuota: 3, importe: 31.07 },
      { tipo: 'iva', baseImponible: 1000, alicuota: 1.5, importe: 15 },
    ])
  })

  it('un proveedor que no percibe deja las filas con la alícuota vacía y sin importe: no suman ni se envían', async () => {
    mockearReferencia([proveedorFixture({ percibeIibb: false, percibeIva: false })])
    apiPostMock.mockResolvedValue(compraFixture({ id: 99 }))
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    const tabla = tablaDePercepciones()
    expect(within(tabla).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('')
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('')
    expect(within(tabla).getByLabelText('Alícuota Percepción IVA')).toHaveValue('')
    expect(screen.getByText('Total', { selector: 'span' }).nextElementSibling).toHaveTextContent('$ 1.210,00')

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.percepciones).toBeNull()
  })

  it('en un proveedor que no percibe, tipear una alícuota calcula la percepción igual', async () => {
    mockearReferencia([proveedorFixture({ percibeIibb: false, percibeIva: false })])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    await usuario.type(within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB'), '2')
    await usuario.click(document.body)

    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('20,00')
  })

  it('cambiar de proveedor toma la alícuota del servidor para el nuevo y suelta la tipeada', async () => {
    mockearReferencia([
      proveedorFixture({ id: 1 }),
      proveedorFixture({ id: 2, razonSocial: 'Proveedor Dos SA', percibeIibb: false }),
    ])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')
    const alicuotaIibb = within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')
    await usuario.clear(alicuotaIibb)
    await usuario.type(alicuotaIibb, '5')
    await usuario.click(document.body)

    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '2')

    const tabla = tablaDePercepciones()
    expect(within(tabla).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('')
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('')
    expect(within(tabla).getByLabelText('Importe Percepción IVA')).toHaveValue('15,00')
  })

  it('un tipo que no registra libro IVA no muestra el bloque de percepciones', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario, '7')

    expect(screen.queryByRole('table', { name: 'Percepciones' })).not.toBeInTheDocument()
  })

  it('cambiar de factura a remito retira las percepciones del total, y al volver la fila a mano conserva su importe', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')
    expect(screen.getByText('$ 1.255,00')).toBeInTheDocument()
    const importe = within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')
    await usuario.clear(importe)
    await usuario.type(importe, '7')
    await usuario.tab()

    await usuario.selectOptions(screen.getByLabelText('Tipo'), '7')

    expect(screen.queryByRole('table', { name: 'Percepciones' })).not.toBeInTheDocument()
    expect(screen.getByText('Total', { selector: 'span' }).nextElementSibling).toHaveTextContent('$ 1.210,00')

    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')

    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('7,00')
  })

  it('un borrador existente conserva lo guardado a mano y completa la fila que falta con la alícuota del servidor', async () => {
    mockearReferencia([proveedorFixture()], (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraFixture()) : undefined))
    apiPutMock.mockResolvedValue(compraFixture())
    const usuario = userEvent.setup()

    renderEditor(1)
    await screen.findByDisplayValue('00012345')

    const tabla = tablaDePercepciones()
    await waitFor(() => expect(within(tabla).getByLabelText('Importe Percepción IVA')).toHaveValue('15,00'))
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('30,00')
    expect(within(tabla).getAllByText('A mano')).toHaveLength(1)
    expect(screen.getByLabelText('Precios con IVA incluido')).toBeChecked()

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPutMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.preciosIncluyenIva).toBe(true)
    expect(cuerpo.percepciones).toEqual([
      { tipo: 'iibb', baseImponible: 1000, alicuota: 3, importe: 30 },
      { tipo: 'iva', baseImponible: 1000, alicuota: 1.5, importe: 15 },
    ])
  })

  it('abrir un borrador guardado solo con IIBB no cuenta como cambio: cancelar vuelve sin preguntar', async () => {
    mockearReferencia([proveedorFixture()], (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraFixture()) : undefined))
    const usuario = userEvent.setup()

    renderEditor(1)
    await screen.findByDisplayValue('00012345')
    await waitFor(() => expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IVA')).toHaveValue('15,00'))
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('un cambio real sobre un borrador guardado sí pide confirmación al cancelar', async () => {
    mockearReferencia([proveedorFixture()], (ruta) => (ruta === '/compras/1' ? Promise.resolve(compraFixture()) : undefined))
    const usuario = userEvent.setup()

    renderEditor(1)
    await screen.findByDisplayValue('00012345')
    const importe = await within(await screen.findByRole('table', { name: 'Percepciones' })).findByLabelText('Importe Percepción IIBB')
    await usuario.clear(importe)
    await usuario.type(importe, '31')
    await usuario.tab()
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(await screen.findByRole('alertdialog', { name: 'Descartar cambios' })).toBeInTheDocument()
  })

  it('una percepción a mano con importe negativo bloquea el guardado con un mensaje', async () => {
    const guardada = compraFixture({ percepciones: [{ tipo: 'iibb', alicuota: 3, baseImponible: 1000, importe: -30 }] })
    mockearReferencia([proveedorFixture()], (ruta) => (ruta === '/compras/1' ? Promise.resolve(guardada) : undefined))
    const usuario = userEvent.setup()

    renderEditor(1)
    await screen.findByDisplayValue('00012345')
    await usuario.click(await screen.findByRole('button', { name: 'Guardar borrador' }))

    expect(await screen.findByText(/percepción a mano con base o importe negativo/)).toBeInTheDocument()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('al pasar de factura a remito y volver, la alícuota tipeada en una fila automática se conserva', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')
    const alicuota = within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')
    await usuario.clear(alicuota)
    await usuario.type(alicuota, '5')
    await usuario.click(document.body)

    await usuario.selectOptions(screen.getByLabelText('Tipo'), '7')
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')

    const tabla = tablaDePercepciones()
    expect(within(tabla).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('5')
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('50,00')
  })

  it('editar una compra confirmada recalcula las percepciones con las reglas vigentes y pisa lo guardado', async () => {
    const guardada = compraFixture({
      estado: 'Confirmada',
      percepciones: [{ tipo: 'iibb', alicuota: 9, baseImponible: 1000, importe: 90 }],
    })
    mockearReferencia([proveedorFixture()], (ruta) => (ruta === '/compras/1' ? Promise.resolve(guardada) : undefined))
    apiPutMock.mockResolvedValue(guardada)
    const usuario = userEvent.setup()

    renderEditor(1)
    await screen.findByText('0003-00012345', { selector: 'dd' })
    await usuario.click(await screen.findByRole('button', { name: 'Editar compra' }))

    const tabla = tablaDePercepciones()
    await waitFor(() => expect(within(tabla).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('3'))
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('30,00')
    expect(within(tabla).getByLabelText('Importe Percepción IVA')).toHaveValue('15,00')
    expect(within(tabla).queryByText('A mano')).not.toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: /Guardar cambios/ }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPutMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.percepciones).toEqual([
      { tipo: 'iibb', baseImponible: 1000, alicuota: 3, importe: 30 },
      { tipo: 'iva', baseImponible: 1000, alicuota: 1.5, importe: 15 },
    ])
  })

  it('una compra confirmada muestra las percepciones en solo lectura y sin controles de edición', async () => {
    mockearReferencia([proveedorFixture()], (ruta) =>
      ruta === '/compras/1' ? Promise.resolve(compraFixture({ estado: 'Confirmada' })) : undefined,
    )

    renderEditor(1)
    const tabla = await screen.findByRole('table', { name: 'Percepciones' })

    expect(within(tabla).getByText('Percepción IIBB')).toBeInTheDocument()
    expect(within(tabla).getByText('3 %')).toBeInTheDocument()
    expect(within(tabla).getAllByText('$ 30,00').length).toBeGreaterThan(0)
    expect(within(tabla).queryByRole('button', { name: /Quitar|Recalcular/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/Los precios del comprobante incluyen IVA/)).not.toBeInTheDocument()
    expect(screen.getByText('Subtotal con IVA', { selector: 'span' })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Impuestos' })).getByRole('table', { name: 'Percepciones' })).toBe(tabla)
  })

  it('el vendedor ve tipo y alícuota pero no base ni importe', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearReferencia([proveedorFixture()], (ruta) =>
      ruta === '/compras/1'
        ? Promise.resolve(
            compraFixture({
              estado: 'Confirmada',
              percepciones: [{ tipo: 'iibb', alicuota: 3, baseImponible: null, importe: null }],
            }),
          )
        : undefined,
    )

    renderEditor(1)
    const tabla = await screen.findByRole('table', { name: 'Percepciones' })

    const fila = within(tabla).getByText('Percepción IIBB').closest('tr') as HTMLElement
    expect(within(fila).getByText('3 %')).toBeInTheDocument()
    expect(within(fila).queryByText(/\$ 30,00/)).not.toBeInTheDocument()
  })
})

describe('CompraEditor — borradores que arrancan de un origen', () => {
  const pago = {
    id: 5,
    fecha: '2026-08-15T12:00:00Z',
    idEmpresa: 10,
    idPuntoVenta: 2,
    idProveedor: 1,
    concepto: 'Pago de mercadería',
    numeroFactura: null,
  }

  function orden(costoEstimado: number | null) {
    return {
      id: 30,
      idProveedor: 1,
      idPuntoVenta: 2,
      items: [{ orden: 1, idArticulo: 10, descripcion: 'Yerba', cantidadPedida: 7, costoUnitarioEstimado: costoEstimado }],
      cobertura: [{ idArticulo: 10, pedida: 7, recibida: 5, pendiente: 2, costoEstimado, costoReal: null, desvio: null }],
    }
  }

  async function esperarReferencia() {
    await screen.findByRole('option', { name: 'Proveedor Uno SA' })
    await screen.findByRole('option', { name: /Factura A/ })
    await screen.findByRole('option', { name: 'Casa Central' })
  }

  it('un borrador desde un pago aplica el modo y las percepciones del proveedor al elegir el tipo', async () => {
    mockearReferencia([proveedorFixture()], (ruta) =>
      ruta === '/pagos/administracion/5' ? Promise.resolve(pago) : undefined,
    )
    const usuario = userEvent.setup()

    renderEditor('nueva?desdePago=5')
    await esperarReferencia()
    await waitFor(() => expect((screen.getByLabelText('Proveedor') as HTMLSelectElement).value).toBe('1'))
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')

    expect(screen.getByLabelText('Precios con IVA incluido')).toBeChecked()
    expect(within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('3')
  })

  it('un borrador desde una orden sin costos aplica el modo del proveedor', async () => {
    mockearReferencia([proveedorFixture()], (ruta) =>
      ruta === '/ordenes-compra/30' ? Promise.resolve(orden(null)) : undefined,
    )
    const usuario = userEvent.setup()

    renderEditor('nueva?idOrdenCompra=30')
    await esperarReferencia()
    await waitFor(() => expect((screen.getByLabelText('Proveedor') as HTMLSelectElement).value).toBe('1'))
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')

    expect(screen.getByLabelText('Precios con IVA incluido')).toBeChecked()
    expect(within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('3')
  })

  it('un borrador desde una orden con costos estimados conserva el modo de precios netos', async () => {
    mockearReferencia([proveedorFixture()], (ruta) =>
      ruta === '/ordenes-compra/30' ? Promise.resolve(orden(100)) : undefined,
    )
    const usuario = userEvent.setup()

    renderEditor('nueva?idOrdenCompra=30')
    await esperarReferencia()
    await waitFor(() => expect((screen.getByLabelText('Proveedor') as HTMLSelectElement).value).toBe('1'))
    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')

    expect(screen.getByLabelText('Precios con IVA incluido')).not.toBeChecked()
    expect(within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('3')
  })

  it('una percepción automática que da cero no se manda', async () => {
    mockearReferencia([proveedorFixture()], undefined, { iva: 1.5, iibb: 0 })
    apiPostMock.mockResolvedValue(compraFixture({ id: 99 }))
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')

    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.percepciones).toEqual([{ tipo: 'iva', baseImponible: 1000, alicuota: 1.5, importe: 15 }])
  })

  it('al elegir otro proveedor con costos ya tipeados el modo de precios no cambia', async () => {
    mockearReferencia([
      proveedorFixture({ id: 1, preciosIncluyenIva: false, percibeIibb: false, percibeIva: false }),
      proveedorFixture({ id: 2, razonSocial: 'Proveedor Dos SA', preciosIncluyenIva: true }),
    ])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1000')
    expect(screen.getByLabelText('Precios con IVA incluido')).not.toBeChecked()

    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '2')

    expect(screen.getByLabelText('Precios con IVA incluido')).not.toBeChecked()
    expect(within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')).toHaveValue('3')
  })
})

describe('CompraEditor — bloques Impuestos y Totales', () => {
  it('un total negativo se pinta en el color de peligro y uno positivo no', async () => {
    mockearReferencia([proveedorFixture({ percibeIibb: false, percibeIva: false })])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1000')

    const total = () => screen.getByText('Total', { selector: 'span' }).nextElementSibling as HTMLElement
    const subtotal = () => screen.getByText('Subtotal con IVA', { selector: 'span' }).nextElementSibling as HTMLElement
    await waitFor(() => expect(total()).toHaveTextContent('$ 1.000,00'))
    expect(total()).not.toHaveClass('text-danger')

    await cargarFila(usuario, 1, { detalle: 'Devolución', cantidad: '-1', importe: '1500', iva: '3' })

    await waitFor(() => expect(total()).toHaveTextContent('-$ 500,00'))
    expect(total()).toHaveClass('text-danger')
    expect(subtotal()).toHaveClass('text-danger')
  })

  it('un neto negativo del desglose de IVA se pinta en el color de peligro', async () => {
    mockearReferencia([proveedorFixture({ percibeIibb: false, percibeIva: false })])
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarFila(usuario, 0, { detalle: 'Devolución', cantidad: '-1', importe: '1000', iva: '3' })

    const tabla = await screen.findByRole('table', { name: 'Desglose de IVA' })
    const fila = within(tabla).getByText('21%').closest('tr') as HTMLElement
    await waitFor(() => expect(within(fila).getByText('-$ 826,45')).toHaveClass('text-danger'))
  })

  it('las percepciones no se calculan sobre una base negativa: la base y el importe quedan en cero', async () => {
    mockearReferencia()
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarFila(usuario, 0, { detalle: 'Devolución', cantidad: '-1', importe: '1000', iva: '3' })

    const tabla = tablaDePercepciones()
    await waitFor(() => expect(baseDe(tabla, 'Percepción IIBB')).toHaveTextContent('$ 0,00'))
    expect(within(tabla).getByLabelText('Importe Percepción IIBB')).toHaveValue('0,00')
    expect(baseDe(tabla, 'Percepción IVA')).toHaveTextContent('$ 0,00')
  })
})

describe('CompraEditor — la base de las percepciones sigue a las líneas', () => {
  const cambiarImporteDeLinea = async (usuario: ReturnType<typeof userEvent.setup>, importe: string) => {
    const costo = within(filaDeItems(0)).getByLabelText(/^Importe, línea \d+$/)
    await usuario.clear(costo)
    await usuario.type(costo, importe)
    await usuario.tab()
  }

  it('una fila "A mano" muestra y guarda la base vigente, con el importe tipeado', async () => {
    mockearReferencia()
    apiPostMock.mockResolvedValue(compraFixture({ id: 99 }))
    const usuario = userEvent.setup()
    await prepararCompraNueva(usuario)
    await cargarConcepto(usuario, '1210')
    const importe = within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')
    await usuario.clear(importe)
    await usuario.type(importe, '31,07')
    await usuario.tab()

    await cambiarImporteDeLinea(usuario, '2420')

    expect(baseDe(tablaDePercepciones(), 'Percepción IIBB')).toHaveTextContent('$ 2.000,00')
    await usuario.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    const [, cuerpo] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(cuerpo.percepciones).toContainEqual({ tipo: 'iibb', baseImponible: 2000, alicuota: 3, importe: 31.07 })
  })

  it('reabrir un borrador con una base vieja no cambia importe ni total, muestra la base vigente y la alícuota recalcula sobre ella', async () => {
    const guardada = compraFixture({ total: 1217, percepciones: [{ tipo: 'iibb', alicuota: 3, baseImponible: 400, importe: 7 }] })
    mockearReferencia([proveedorFixture({ percibeIva: false })], (ruta) => (ruta === '/compras/1' ? Promise.resolve(guardada) : undefined))
    const usuario = userEvent.setup()
    renderEditor(1)
    await waitFor(() => expect(baseDe(tablaDePercepciones(), 'Percepción IIBB')).toHaveTextContent('$ 1.000,00'))

    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('7,00')
    expect(screen.getByText('Total', { selector: 'span' }).nextElementSibling).toHaveTextContent('$ 1.217,00')

    const alicuota = within(tablaDePercepciones()).getByLabelText('Alícuota Percepción IIBB')
    await usuario.clear(alicuota)
    await usuario.type(alicuota, '2')
    await usuario.click(document.body)

    expect(within(tablaDePercepciones()).getByLabelText('Importe Percepción IIBB')).toHaveValue('20,00')
  })
})
