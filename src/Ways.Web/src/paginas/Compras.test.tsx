import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Compras } from './Compras'
import { RutaProtegida } from '../auth/RutaProtegida'
import { ROL } from '../api/tipos'
import type { CompraListada, PaginaDeCompras } from '../api/tipos'
import type { ProveedorListado, SaldoDeProveedor, TipoComprobanteListado, UsuarioAutenticado } from '../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
let resultadoDelPagoSimulado: unknown = { pago: { importe: 500 }, disponibleDelPago: 0, redondeo: null }

vi.mock('../componentes/ModalDePagoDeCompra', () => ({
  ModalDePagoDeCompra: (props: { idCompra: number; etiquetaDeLaCompra: string; saldoPendiente: number; onCerrar: () => void; onPagado: (r: unknown) => void }) => (
    <div role="dialog" aria-label="Pagar compra">
      <span>{`Pago de ${props.etiquetaDeLaCompra} (#${props.idCompra}) saldo ${props.saldoPendiente}`}</span>
      <button type="button" onClick={() => props.onPagado(resultadoDelPagoSimulado)}>
        Registrar pago simulado
      </button>
      <button type="button" onClick={props.onCerrar}>
        Cerrar pago simulado
      </button>
    </div>
  ),
}))

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string])),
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
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
    ...sobrescribir,
  }
}

function tipoFixture(sobrescribir: Partial<TipoComprobanteListado> = {}): TipoComprobanteListado {
  return {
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
    ...sobrescribir,
  }
}

function compraListadaFixture(sobrescribir: Partial<CompraListada> = {}): CompraListada {
  return {
    id: 1,
    idProveedor: 1,
    idTipoComprobante: 5,
    numeroExterno: '0003-00012345',
    estado: 'Confirmada',
    fechaRecepcion: '2026-08-05T12:00:00Z',
    total: 1149.5,
    saldoPendiente: 0,
    origen: 'Manual',
    nombreProveedor: 'Proveedor Uno SA',
    fechaComprobante: '2026-08-01',
    estadoPago: 'Pagada',
    cantidadDePagos: 0,
    importePagado: 0,
    tieneArticulos: true,
    ...sobrescribir,
  }
}

function paginaFixture(items: CompraListada[], sobrescribir: Partial<PaginaDeCompras> = {}): PaginaDeCompras {
  return { items, total: items.length, pagina: 1, tamanio: 25, totalImporte: 0, totalPendiente: 0, ...sobrescribir }
}

function renderCompras() {
  return render(<Compras />, { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> })
}

/** Monta detrás del mismo gate de rol que `App.tsx` usa para `/compras` (decisión 11: la lectura
 * sigue `Politicas.OperacionDePos`) — prueba que el rol realmente llega a la pantalla. */
function renderComprasProtegido() {
  return render(
    <MemoryRouter initialEntries={['/compras']}>
      <Routes>
        <Route
          path="/compras"
          element={
            <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
              <Compras />
            </RutaProtegida>
          }
        />
        <Route path="/" element={<div>Inicio (redirigido)</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

function mockearRutasBase(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: [proveedorFixture()], total: 1, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture()])
    const propia = sobrescribir?.(ruta)
    if (propia) return propia
    if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([]))
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  resultadoDelPagoSimulado = { pago: { importe: 500 }, disponibleDelPago: 0, redondeo: null }
  usuarioActual = usuarioFixture()
})

describe('Compras — listado', () => {
  it('un listado vacío muestra un estado vacío, no un re-query', async () => {
    mockearRutasBase()
    renderCompras()

    expect(await screen.findByText('No hay compras que coincidan con los filtros.')).toBeInTheDocument()
    const llamadasAlListado = apiGetMock.mock.calls.filter((call: unknown[]) => (call[0] as string).startsWith('/compras?'))
    expect(llamadasAlListado).toHaveLength(1)
  })

  it('renderiza las filas del listado con proveedor y tipo resueltos', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([compraListadaFixture()]))
      return undefined
    })
    renderCompras()

    expect(await screen.findByText('0003-00012345')).toBeInTheDocument()
    const fila = screen.getByRole('row', { name: /0003-00012345/ })
    expect(within(fila).getByText('Proveedor Uno SA')).toBeInTheDocument()
    expect(within(fila).getByText('C-FA')).toBeInTheDocument()
    expect(within(fila).getByText('Confirmada')).toBeInTheDocument()
  })

  it('un proveedor fuera de la lista de referencia igual muestra el nombre que manda el servidor', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) {
        return Promise.resolve(
          paginaFixture([
            compraListadaFixture({ id: 2, idProveedor: 777, numeroExterno: 'R-1', nombreProveedor: 'Proveedor Remoto SRL' }),
            compraListadaFixture({ id: 3, idProveedor: 778, numeroExterno: 'R-2', nombreProveedor: null }),
          ]),
        )
      }
      return undefined
    })
    renderCompras()

    await screen.findByText('R-1')
    expect(within(screen.getByRole('row', { name: /R-1/ })).getByText('Proveedor Remoto SRL')).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /R-2/ })).getByText('Proveedor #778')).toBeInTheDocument()
  })

  it('Admin ve el botón "Nueva compra"; Vendedor no', async () => {
    mockearRutasBase()
    const { rerender } = renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')
    expect(screen.getByRole('button', { name: 'Nueva compra' })).toBeInTheDocument()

    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    rerender(<Compras />)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Nueva compra' })).not.toBeInTheDocument())
  })

  it('un Vendedor llega a la ruta del listado (decisión 11); un Root queda afuera', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase()

    renderComprasProtegido()

    expect(await screen.findByText('No hay compras que coincidan con los filtros.')).toBeInTheDocument()
    expect(screen.queryByText('Inicio (redirigido)')).not.toBeInTheDocument()
  })

  it('la grilla muestra una sola columna "Fecha" (la del comprobante) y ninguna "Fecha de carga"', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture([compraListadaFixture()])) : undefined))
    renderCompras()

    await screen.findByText('0003-00012345')
    expect(screen.getByRole('columnheader', { name: 'Fecha' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /Fecha de carga/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /Fecha del comprobante/ })).not.toBeInTheDocument()
    const fila = screen.getByRole('row', { name: /0003-00012345/ })
    expect(within(fila).getByText('01/08/2026')).toBeInTheDocument()
  })

  it('una compra sin fecha de comprobante muestra un guion', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(paginaFixture([compraListadaFixture({ numeroExterno: 'sin-fecha', fechaComprobante: null })]))
        : undefined,
    )
    renderCompras()

    await screen.findByText('sin-fecha')
    const celdas = within(screen.getByRole('row', { name: /sin-fecha/ })).getAllByRole('cell')
    expect(celdas[5].textContent).toBe('—')
  })

  it('el estado de pago se ve como chip sin elegir proveedor: Pagada en verde, Pendiente en ámbar, guion en borrador', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(
            paginaFixture([
              compraListadaFixture({ id: 1, numeroExterno: 'fila-paga', estadoPago: 'Pagada' }),
              compraListadaFixture({ id: 2, numeroExterno: 'fila-debe', estadoPago: 'Pendiente' }),
              compraListadaFixture({ id: 3, numeroExterno: 'fila-borrador', estado: 'Borrador', estadoPago: null }),
            ]),
          )
        : undefined,
    )
    renderCompras()

    await screen.findByText('fila-paga')
    const paga = within(screen.getByRole('row', { name: /fila-paga/ })).getByText('Pagada')
    expect(paga).toHaveClass('badge', 'text-bg-success')
    const debe = within(screen.getByRole('row', { name: /fila-debe/ })).getByText('Pendiente')
    expect(debe).toHaveClass('badge', 'text-bg-warning')
    const celdasBorrador = within(screen.getByRole('row', { name: /fila-borrador/ })).getAllByRole('cell')
    expect(celdasBorrador[4].textContent).toBe('—')
    expect(apiGetMock.mock.calls.some((c: unknown[]) => (c[0] as string).includes('/saldo'))).toBe(false)
  })

  it('con un proveedor filtrado el chip sigue viniendo de la lista aunque el saldo falle', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([compraListadaFixture({ estadoPago: 'Pendiente' })]))
      if (ruta === '/proveedores/1/saldo') return Promise.reject(new Error('saldo caído'))
      return undefined
    })
    const usuario = userEvent.setup()
    renderCompras()

    await screen.findByText('0003-00012345')
    await waitFor(() => expect(within(screen.getByLabelText('Filtrar por proveedor')).getAllByRole('option').length).toBeGreaterThan(1))
    await usuario.selectOptions(screen.getByLabelText('Filtrar por proveedor'), '1')

    await waitFor(() => expect(apiGetMock.mock.calls.some((c: unknown[]) => c[0] === '/proveedores/1/saldo')).toBe(true))
    expect(within(screen.getByRole('row', { name: /0003-00012345/ })).getByText('Pendiente')).toBeInTheDocument()
  })

  it('un Vendedor filtrando por proveedor ve el saldo agregado (decisión: entrada Vendedor-reachable, no solo Admin vía /proveedores)', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    const saldo: SaldoDeProveedor = {
      idProveedor: 1,
      saldo: 500,
      compras: [{ idComprobanteCompra: 1, numeroExterno: '0003-00012345', total: 1149.5, pagado: 649.5, estadoPago: 'Parcial' }],
    }
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([compraListadaFixture()]))
      if (ruta === '/proveedores/1/saldo') return Promise.resolve(saldo)
      return undefined
    })
    const usuario = userEvent.setup()
    renderCompras()

    await screen.findByText('0003-00012345')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por proveedor'), '1')

    expect(await screen.findByText('$ 500,00')).toBeInTheDocument()
    expect(screen.queryByText(/Saldo negativo/)).not.toBeInTheDocument()
  })

  it('un saldo negativo filtrando por proveedor muestra el callout de saldo a favor', async () => {
    const saldo: SaldoDeProveedor = {
      idProveedor: 1,
      saldo: -500,
      compras: [{ idComprobanteCompra: 1, numeroExterno: '0003-00012345', total: 1149.5, pagado: 0, estadoPago: 'Impaga' }],
    }
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([compraListadaFixture()]))
      if (ruta === '/proveedores/1/saldo') return Promise.resolve(saldo)
      return undefined
    })
    const usuario = userEvent.setup()
    renderCompras()

    await screen.findByText('0003-00012345')
    await usuario.selectOptions(screen.getByLabelText('Filtrar por proveedor'), '1')

    expect(await screen.findByText('-$ 500,00')).toBeInTheDocument()
    expect(screen.getByText('Saldo a favor.')).toBeInTheDocument()
  })

  it('una respuesta de listado desactualizada nunca pisa la más reciente (generación)', async () => {
    let resolverPrimera: (valor: PaginaDeCompras) => void = () => {}
    const primera = new Promise<PaginaDeCompras>((resolve) => {
      resolverPrimera = resolve
    })
    let cantidadDeLlamadas = 0

    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) {
        cantidadDeLlamadas += 1
        if (cantidadDeLlamadas === 1) return primera
        return Promise.resolve(paginaFixture([compraListadaFixture({ id: 2, numeroExterno: 'segunda-respuesta' })]))
      }
      return undefined
    })

    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByLabelText('Filtrar por estado')

    // Dispara una segunda consulta (estado=Borrador) ANTES de que la primera (sin filtro) resuelva.
    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Borrador')
    expect(await screen.findByText('segunda-respuesta')).toBeInTheDocument()

    // La primera respuesta, ahora obsoleta, resuelve tarde — no debe reemplazar la tabla.
    resolverPrimera(paginaFixture([compraListadaFixture({ id: 1, numeroExterno: 'primera-respuesta-vieja' })]))
    await waitFor(() => expect(screen.queryByText('primera-respuesta-vieja')).not.toBeInTheDocument())
    expect(screen.getByText('segunda-respuesta')).toBeInTheDocument()
  })
})

describe('Compras — orden en el servidor', () => {
  const llamadasAlListado = () =>
    apiGetMock.mock.calls.map((c: unknown[]) => c[0] as string).filter((ruta) => ruta.startsWith('/compras?'))

  const conUnaFila = (ruta: string) =>
    ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture([compraListadaFixture()])) : undefined

  it('el clic en un encabezado pide el orden al servidor, recorre ascendente, descendente y el orden de siempre', async () => {
    mockearRutasBase(conUnaFila)
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('0003-00012345')
    expect(llamadasAlListado()).toHaveLength(1)
    expect(llamadasAlListado()[0]).toContain('orden=fechaComprobante&direccion=descendente')
    expect(screen.getByRole('columnheader', { name: 'Fecha' })).toHaveAttribute('aria-sort', 'descending')

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=total&direccion=ascendente'))
    expect(screen.getByRole('columnheader', { name: /Total/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(screen.getByRole('columnheader', { name: 'Fecha' })).toHaveAttribute('aria-sort', 'none')

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=total&direccion=descendente'))

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=fechaComprobante&direccion=descendente'))
    expect(screen.getByRole('columnheader', { name: 'Fecha' })).toHaveAttribute('aria-sort', 'descending')
  })

  it('un clic en Fecha, que ya parte descendente, la pasa a ascendente y de nuevo a descendente', async () => {
    mockearRutasBase(conUnaFila)
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('0003-00012345')

    await usuario.click(screen.getByRole('button', { name: /^Fecha/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=fechaComprobante&direccion=ascendente'))

    await usuario.click(screen.getByRole('button', { name: /^Fecha/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=fechaComprobante&direccion=descendente'))
  })

  it.each([
    ['Número', 'numero'],
    ['Proveedor', 'proveedor'],
    ['Tipo', 'tipo'],
    ['Estado', 'estado'],
    ['Estado de pago', 'estadoPago'],
    ['Total', 'total'],
    ['Pendiente', 'pendiente'],
  ])('la columna %s ordena por la clave %s', async (titulo, clave) => {
    mockearRutasBase(conUnaFila)
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('0003-00012345')

    await usuario.click(screen.getByRole('button', { name: titulo }))

    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain(`orden=${clave}&direccion=ascendente`))
  })

  it('toda columna de datos ordena y la de acciones no', async () => {
    mockearRutasBase(conUnaFila)
    renderCompras()
    await screen.findByText('0003-00012345')

    const encabezados = screen.getAllByRole('columnheader')
    expect(encabezados.map((h) => h.textContent)).toEqual([
      'Número',
      'Proveedor',
      'Tipo',
      'Estado',
      'Estado de pago',
      'Fecha',
      'Total',
      'Pendiente',
      'Acciones',
    ])
    for (const encabezado of encabezados.slice(0, -1)) {
      expect(within(encabezado).getByRole('button')).toBeInTheDocument()
    }
    const acciones = screen.getByRole('columnheader', { name: 'Acciones' })
    expect(within(acciones).queryByRole('button')).not.toBeInTheDocument()
    expect(acciones).not.toHaveAttribute('aria-sort')
  })

  it('cambiar el orden desde la página 2 vuelve a la página 1 y conserva los filtros', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(
            paginaFixture([compraListadaFixture()], { total: 50, pagina: ruta.includes('pagina=2') ? 2 : 1, tamanio: 25 }),
          )
        : undefined,
    )
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText(/Página 1 de 2/)
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Anulada')
    await screen.findByText(/Página 1 de 2/)
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))

    await waitFor(() => {
      const ultima = llamadasAlListado().at(-1)!
      expect(ultima).toContain('orden=total&direccion=ascendente')
      expect(ultima).toContain('pagina=1')
      expect(ultima).toContain('estado=Anulada')
    })
    await screen.findByText(/Página 1 de 2/)
  })

  it('una respuesta stale de un orden anterior no pisa la del orden más nuevo', async () => {
    let resolverPorTotal: (v: PaginaDeCompras) => void = () => {}
    let promesaPorTotal: Promise<PaginaDeCompras> = Promise.resolve(paginaFixture([]))
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?') && ruta.includes('orden=total')) {
        promesaPorTotal = new Promise((resolve) => (resolverPorTotal = resolve))
        return promesaPorTotal
      }
      if (ruta.startsWith('/compras?') && ruta.includes('orden=estado')) {
        return Promise.resolve(paginaFixture([compraListadaFixture({ id: 2, numeroExterno: 'nueva-99' })]))
      }
      return conUnaFila(ruta)
    })
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('0003-00012345')

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await usuario.click(screen.getByRole('button', { name: 'Estado' }))
    await screen.findByText('nueva-99')

    await act(async () => {
      resolverPorTotal(paginaFixture([compraListadaFixture({ id: 3, numeroExterno: 'vieja-199' })]))
      await promesaPorTotal
    })

    expect(screen.getByText('nueva-99')).toBeInTheDocument()
    expect(screen.queryByText('vieja-199')).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /Estado$/ })).toHaveAttribute('aria-sort', 'ascending')
  })

  it('si la consulta con orden falla, la tabla y su encabezado desaparecen: nunca queda un orden que las filas no tienen', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?') && ruta.includes('orden=total') ? Promise.reject(new Error('caída')) : conUnaFila(ruta),
    )
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('0003-00012345')

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))

    await screen.findByText('No se pudieron cargar las compras.')
    expect(screen.queryByRole('columnheader', { name: /Total/ })).not.toBeInTheDocument()
    expect(screen.queryByText('0003-00012345')).not.toBeInTheDocument()
  })
})

describe('Compras — origen', () => {
  it('marca con un ícono "Cargada por el asistente" solo las filas cargadas por el asistente, sin chip de texto', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) {
        return Promise.resolve(
          paginaFixture([
            compraListadaFixture({ id: 1, numeroExterno: 'fila-manual', origen: 'Manual' }),
            compraListadaFixture({ id: 2, numeroExterno: 'fila-asistida', origen: 'Asistente' }),
          ]),
        )
      }
      return undefined
    })
    renderCompras()

    await screen.findByText('fila-asistida')
    const marca = within(screen.getByRole('row', { name: /fila-asistida/ })).getByRole('img', { name: 'Cargada por el asistente' })
    expect(marca).toHaveAttribute('title', 'Cargada por el asistente')
    expect(within(screen.getByRole('row', { name: /fila-asistida/ })).queryByText('Asistente')).not.toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /fila-manual/ })).queryByRole('img')).not.toBeInTheDocument()
  })

  it('el filtro de origen manda el parámetro al listado y "Todas" lo quita', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    const consultas = () =>
      apiGetMock.mock.calls.map((call: unknown[]) => call[0] as string).filter((ruta: string) => ruta.startsWith('/compras?'))
    expect(consultas()[0]).not.toContain('origen=')

    await usuario.selectOptions(screen.getByLabelText('Origen del comprobante'), 'Asistente')
    await waitFor(() => expect(consultas().at(-1)).toContain('origen=Asistente'))

    await usuario.selectOptions(screen.getByLabelText('Origen del comprobante'), '')
    await waitFor(() => expect(consultas().at(-1)).not.toContain('origen='))
  })
})

describe('Compras — proveedor por nombre de fantasía', () => {
  it('el selector muestra la fantasía con fallback a razón social, ordenado por esa etiqueta', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/proveedores?')) {
        return Promise.resolve({
          items: [
            proveedorFixture({ id: 1, razonSocial: 'Zeta SA', nombreFantasia: 'Alfa Distribuidora' }),
            proveedorFixture({ id: 2, razonSocial: 'Beta SRL', nombreFantasia: '  ' }),
          ],
          total: 2,
          pagina: 1,
          tamanio: 200,
        })
      }
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture()])
      return Promise.resolve(paginaFixture([]))
    })
    renderCompras()

    const selector = screen.getByLabelText('Filtrar por proveedor')
    await waitFor(() => expect(within(selector).getAllByRole('option')).toHaveLength(3))
    expect(within(selector).getAllByRole('option').map((o) => o.textContent)).toEqual(['Todos', 'Alfa Distribuidora', 'Beta SRL'])
    expect(within(selector).queryByRole('option', { name: 'Zeta SA' })).not.toBeInTheDocument()
  })

  it('la grilla muestra el nombre que manda el servidor (fantasía)', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(paginaFixture([compraListadaFixture({ nombreProveedor: 'Alfa Distribuidora' })]))
        : undefined,
    )
    renderCompras()

    await screen.findByText('0003-00012345')
    expect(within(screen.getByRole('row', { name: /0003-00012345/ })).getByText('Alfa Distribuidora')).toBeInTheDocument()
  })
})

describe('Compras — filtros de la grilla', () => {
  const consultas = () =>
    apiGetMock.mock.calls.map((call: unknown[]) => call[0] as string).filter((ruta: string) => ruta.startsWith('/compras?'))

  /** Espera a los datos de los selectores (proveedores y tipos), no a los selects, que existen antes. */
  async function montarConPaginaDos() {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(paginaFixture([compraListadaFixture()], { total: 50, pagina: ruta.includes('pagina=2') ? 2 : 1 }))
        : undefined,
    )
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText(/Página 1 de 2/)
    await waitFor(() => expect(within(screen.getByLabelText('Filtrar por tipo')).getAllByRole('option').length).toBeGreaterThan(1))
    await waitFor(() => expect(within(screen.getByLabelText('Filtrar por proveedor')).getAllByRole('option').length).toBeGreaterThan(1))
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)
    return usuario
  }

  it('Tipo manda idTipoComprobante y vuelve a la página 1', async () => {
    const usuario = await montarConPaginaDos()

    await usuario.selectOptions(screen.getByLabelText('Filtrar por tipo'), '5')

    await waitFor(() => {
      expect(consultas().at(-1)).toContain('idTipoComprobante=5')
      expect(consultas().at(-1)).toContain('pagina=1')
    })
    await screen.findByText(/Página 1 de 2/)
  })

  it('Estado de pago manda pagada/pendiente y vuelve a la página 1; Todos lo quita', async () => {
    const usuario = await montarConPaginaDos()

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado de pago'), 'Pendiente')
    await waitFor(() => {
      expect(consultas().at(-1)).toContain('estadoPago=pendiente')
      expect(consultas().at(-1)).toContain('pagina=1')
    })

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado de pago'), 'Pagada')
    await waitFor(() => expect(consultas().at(-1)).toContain('estadoPago=pagada'))

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado de pago'), 'Todos')
    await waitFor(() => expect(consultas().at(-1)).not.toContain('estadoPago'))
  })

  it('Número manda numero con Enter y vuelve a la página 1', async () => {
    const usuario = await montarConPaginaDos()

    await usuario.type(screen.getByLabelText('Filtrar por número'), '0003{Enter}')

    await waitFor(() => {
      expect(consultas().at(-1)).toContain('numero=0003')
      expect(consultas().at(-1)).toContain('pagina=1')
    })
  })

  it('Número también filtra solo, después de una pausa al tipear', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.type(screen.getByLabelText('Filtrar por número'), '77')

    await waitFor(() => expect(consultas().at(-1)).toContain('numero=77'), { timeout: 2000 })
  })

  it('Fecha manda desde/hasta del comprobante sin offset y no toca desde/hasta de la carga', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.type(screen.getByLabelText('Fecha desde'), '01/07/2026')
    await waitFor(() => expect(consultas().at(-1)).toContain('fechaComprobanteDesde=2026-07-01'))
    await usuario.type(screen.getByLabelText('Fecha hasta'), '31/07/2026')
    await waitFor(() => expect(consultas().at(-1)).toContain('fechaComprobanteHasta=2026-07-31'))
    expect(consultas().at(-1)).not.toMatch(/[?&]desde=/)
  })

  it('los filtros siguen visibles si el listado falla, para poder corregirlos', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.reject(new Error('caída')) : undefined))
    renderCompras()

    await screen.findByText('No se pudieron cargar las compras.')
    expect(screen.getByLabelText('Filtrar por estado de pago')).toBeInTheDocument()
  })
})

describe('Compras — totales y pendiente', () => {
  it('el pie "Totales" muestra los totales de todo el conjunto filtrado que manda el servidor, no la suma de la página', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(
            paginaFixture([compraListadaFixture({ total: 100 })], { total: 40, totalImporte: 123456.5, totalPendiente: 7890.25 }),
          )
        : undefined,
    )
    renderCompras()

    const pie = await screen.findByRole('row', { name: /Totales/ })
    expect(within(pie).getByRole('rowheader', { name: 'Totales' })).toBeInTheDocument()
    expect(within(pie).getAllByRole('cell').map((c) => c.textContent)).toEqual(['$ 123.456,50', '$ 7.890,25', ''])
  })

  it('la columna Pendiente muestra el saldo o un guion cuando es cero', async () => {
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?')
        ? Promise.resolve(
            paginaFixture([
              compraListadaFixture({ id: 1, numeroExterno: 'con-saldo', saldoPendiente: 1500.5, estadoPago: 'Pendiente' }),
              compraListadaFixture({ id: 2, numeroExterno: 'sin-saldo', saldoPendiente: 0 }),
            ]),
          )
        : undefined,
    )
    renderCompras()

    await screen.findByText('con-saldo')
    expect(within(screen.getByRole('row', { name: /con-saldo/ })).getAllByRole('cell')[7].textContent).toBe('$ 1.500,50')
    expect(within(screen.getByRole('row', { name: /sin-saldo/ })).getAllByRole('cell')[7].textContent).toBe('—')
  })

  it('el número de la compra es texto plano, no un enlace', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture([compraListadaFixture()])) : undefined))
    renderCompras()

    await screen.findByText('0003-00012345')
    expect(screen.queryByRole('link', { name: '0003-00012345' })).not.toBeInTheDocument()
  })
})

describe('Compras — acciones de la fila', () => {
  const FILAS = [
    compraListadaFixture({ id: 1, numeroExterno: 'conf-pend', saldoPendiente: 500, estadoPago: 'Pendiente', cantidadDePagos: 1, importePagado: 100 }),
    compraListadaFixture({ id: 2, numeroExterno: 'conf-paga', saldoPendiente: 0, estadoPago: 'Pagada' }),
    compraListadaFixture({ id: 3, numeroExterno: 'borrador', estado: 'Borrador', estadoPago: null, saldoPendiente: 0 }),
    compraListadaFixture({ id: 4, numeroExterno: 'anulada', estado: 'Anulada', estadoPago: null, saldoPendiente: 0 }),
  ]

  function montarConFilas(filas = FILAS) {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture(filas)) : undefined))
    return render(<Compras />, { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> })
  }

  const fila = (nombre: RegExp) => within(screen.getByRole('row', { name: nombre }))

  it('Editar y Ver son enlaces a una pestaña nueva: Editar en borrador y confirmada, Ver en anulada', async () => {
    montarConFilas()
    await screen.findByText('conf-pend')

    const editar = fila(/conf-pend/).getByRole('link', { name: 'Editar compra conf-pend en una pestaña nueva' })
    expect(editar).toHaveAttribute('href', '/compras/1')
    expect(editar).toHaveAttribute('target', '_blank')
    expect(editar).toHaveAttribute('rel', 'noopener')
    expect(editar).toHaveAttribute('title', 'Editar')
    expect(fila(/borrador/).getByRole('link', { name: /^Editar compra borrador/ })).toHaveAttribute('href', '/compras/3')

    const ver = fila(/anulada/).getByRole('link', { name: 'Ver compra anulada en una pestaña nueva' })
    expect(ver).toHaveAttribute('href', '/compras/4')
    expect(ver).toHaveAttribute('target', '_blank')
    expect(ver).toHaveAttribute('title', 'Ver detalle')
  })

  it('una nota de crédito confirmada se ve, no se edita, y no se paga', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: [proveedorFixture()], total: 1, pagina: 1, tamanio: 200 })
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture({ id: 9, codigo: 'C-NC', signo: -1 })])
      if (ruta.startsWith('/compras?'))
        return Promise.resolve(paginaFixture([compraListadaFixture({ id: 7, numeroExterno: 'nota', idTipoComprobante: 9, saldoPendiente: 0 })]))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    renderCompras()
    await screen.findByText('nota')
    await screen.findByText('Nota de crédito')

    expect(fila(/nota/).getByRole('link', { name: /^Ver compra nota/ })).toBeInTheDocument()
    expect(fila(/nota/).queryByRole('link', { name: /^Editar/ })).not.toBeInTheDocument()
    expect(fila(/nota/).getByRole('button', { name: 'Pagar compra nota (Una nota de crédito no se paga)' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('una acción no disponible usa aria-disabled, sigue enfocable y dice el motivo en el tooltip y en el nombre', async () => {
    montarConFilas()
    await screen.findByText('conf-pend')

    const casos: [RegExp, string, string][] = [
      [/conf-paga/, 'Pagar compra conf-paga', 'No tiene saldo pendiente'],
      [/borrador/, 'Pagar compra borrador', 'Confirmá la compra para pagarla'],
      [/anulada/, 'Pagar compra anulada', 'No se puede pagar: está anulada'],
      [/conf-paga/, 'Ver pagos de la compra conf-paga', 'Todavía no tiene pagos'],
      [/borrador/, 'Anular compra borrador', 'Un borrador no se anula: se descarta desde el detalle'],
      [/anulada/, 'Anular compra anulada', 'Ya está anulada'],
    ]
    for (const [nombreFila, nombre, motivo] of casos) {
      const boton = fila(nombreFila).getByRole('button', { name: `${nombre} (${motivo})` })
      expect(boton).toHaveAttribute('aria-disabled', 'true')
      expect(boton).not.toBeDisabled()
      expect(boton).toHaveAttribute('title', motivo)
      boton.focus()
      expect(boton).toHaveFocus()
    }
  })

  it('las acciones disponibles de una confirmada con saldo y pagos dicen su nombre corto en el tooltip', async () => {
    montarConFilas()
    await screen.findByText('conf-pend')

    const pagar = fila(/conf-pend/).getByRole('button', { name: 'Pagar compra conf-pend' })
    expect(pagar).toHaveAttribute('title', 'Pagar')
    expect(pagar).not.toHaveAttribute('aria-disabled')
    expect(fila(/conf-pend/).getByRole('button', { name: 'Ver pagos de la compra conf-pend' })).toHaveAttribute('title', 'Ver pagos')
    expect(fila(/conf-pend/).getByRole('button', { name: 'Anular compra conf-pend' })).toHaveAttribute('title', 'Anular')
  })

  it('un clic en una acción no disponible no hace nada', async () => {
    const usuario = userEvent.setup()
    montarConFilas()
    await screen.findByText('conf-paga')

    await usuario.click(fila(/conf-paga/).getByRole('button', { name: /^Pagar compra conf-paga/ }))
    await usuario.click(fila(/conf-paga/).getByRole('button', { name: /^Ver pagos de la compra conf-paga/ }))
    await usuario.click(fila(/borrador/).getByRole('button', { name: /^Anular compra borrador/ }))

    expect(apiGetMock.mock.calls.some((c) => /^\/compras\/\d+\/pagos$/.test(c[0] as string))).toBe(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('"Ver pagos" abre el modal de pagos de esa compra y lo pide al servidor', async () => {
    const usuario = userEvent.setup()
    montarConFilas()
    await screen.findByText('conf-pend')
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/compras/1/pagos') return Promise.resolve({ total: 600, pagado: 100, saldoPendiente: 500, pagos: [] })
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture(FILAS))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })

    const boton = fila(/conf-pend/).getByRole('button', { name: 'Ver pagos de la compra conf-pend' })
    expect(boton).not.toHaveAttribute('aria-disabled')
    await usuario.click(boton)

    const dialogo = await screen.findByRole('dialog', { name: 'Pagos de la compra conf-pend' })
    await within(dialogo).findByText('Esta compra no tiene pagos aplicados.')
    expect(apiGetMock).toHaveBeenCalledWith('/compras/1/pagos')
  })

  it('un Vendedor solo ve la compra: ni Pagar, ni Ver pagos, ni Anular, ni Nuevo proveedor', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    montarConFilas()
    await screen.findByText('conf-pend')

    expect(fila(/conf-pend/).getByRole('link', { name: /^Ver compra conf-pend/ })).toBeInTheDocument()
    expect(fila(/conf-pend/).queryByRole('link', { name: /^Editar/ })).not.toBeInTheDocument()
    expect(fila(/conf-pend/).queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Nuevo proveedor' })).not.toBeInTheDocument()
  })

  it('Pagar abre el modal de pago existente con la compra y, al pagar, refresca el listado', async () => {
    const usuario = userEvent.setup()
    montarConFilas()
    await screen.findByText('conf-pend')
    const consultas = () => apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/compras?')).length

    await usuario.click(fila(/conf-pend/).getByRole('button', { name: 'Pagar compra conf-pend' }))
    expect(await screen.findByText('Pago de conf-pend (#1) saldo 500')).toBeInTheDocument()
    const antes = consultas()

    await usuario.click(screen.getByRole('button', { name: 'Registrar pago simulado' }))

    await waitFor(() => expect(consultas()).toBe(antes + 1))
    expect(screen.queryByRole('dialog', { name: 'Pagar compra' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Pago registrado: $ 500,00.')
  })

  it('un pago solo con crédito avisa el crédito aplicado y el redondeo perdonado, no un pago', async () => {
    resultadoDelPagoSimulado = { pago: null, disponibleDelPago: null, redondeo: 25 }
    const usuario = userEvent.setup()
    montarConFilas()
    await screen.findByText('conf-pend')

    await usuario.click(fila(/conf-pend/).getByRole('button', { name: 'Pagar compra conf-pend' }))
    await usuario.click(await screen.findByRole('button', { name: 'Registrar pago simulado' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Crédito aplicado a la compra. Se perdonaron $ 25,00 de redondeo.'))
  })

  it('el orden de tabulación de una fila va de Editar a Pagar, Ver pagos y Anular', async () => {
    const usuario = userEvent.setup()
    montarConFilas()
    await screen.findByText('conf-pend')

    fila(/conf-pend/).getByRole('link', { name: /^Editar compra/ }).focus()
    const nombres: string[] = []
    for (let i = 0; i < 3; i++) {
      await usuario.tab()
      nombres.push(document.activeElement?.getAttribute('aria-label') ?? '')
    }

    expect(nombres).toEqual(['Pagar compra conf-pend', 'Ver pagos de la compra conf-pend', 'Anular compra conf-pend'])
  })
})

describe('Compras — anular', () => {
  const COMPRA = compraListadaFixture({
    id: 1,
    numeroExterno: 'a-anular',
    total: 70000,
    saldoPendiente: 0,
    cantidadDePagos: 2,
    importePagado: 70000,
    nombreProveedor: 'Sorrentinos',
  })

  function montar(filas: CompraListada[] = [COMPRA]) {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture(filas)) : undefined))
    renderCompras()
  }

  async function abrirModal(usuario: ReturnType<typeof userEvent.setup>) {
    await screen.findByText('a-anular')
    await usuario.click(within(screen.getByRole('row', { name: /a-anular/ })).getByRole('button', { name: 'Anular compra a-anular' }))
    return screen.findByRole('alertdialog', { name: 'Anular compra' })
  }

  it('abre un alertdialog sin casilla, con el resumen, las consecuencias, el aviso de pagos y el foco en Cancelar', async () => {
    const usuario = userEvent.setup()
    montar()

    const dialogo = await abrirModal(usuario)

    expect(within(dialogo).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(dialogo).toHaveTextContent('Vas a anular la compra a-anular de Sorrentinos por $ 70.000,00.')
    expect(within(dialogo).getByText('Al anularla:')).toBeInTheDocument()
    expect(within(dialogo).getByText('Se revierte el stock que ingresó con esta compra.')).toBeInTheDocument()
    expect(within(dialogo).getByText('Se revierte la deuda con el proveedor.')).toBeInTheDocument()
    expect(within(dialogo).getByText('El costo de los artículos no se corrige solo: se edita aparte.')).toBeInTheDocument()
    expect(
      within(dialogo).getByText('Los 2 pagos aplicados ($ 70.000,00) no se revierten: quedan como saldo a favor del proveedor.'),
    ).toBeInTheDocument()
    expect(within(dialogo).getByText('No se puede deshacer.')).toBeInTheDocument()
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toHaveFocus()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('con un solo pago usa el singular y sin pagos omite la línea', async () => {
    const usuario = userEvent.setup()
    montar([COMPRA, compraListadaFixture({ id: 2, numeroExterno: 'sin-pagos', cantidadDePagos: 0, importePagado: 0 })])
    const dialogo = await abrirModal(usuario)
    expect(within(dialogo).getByText(/^Los 2 pagos aplicados/)).toBeInTheDocument()
    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    await usuario.click(within(screen.getByRole('row', { name: /sin-pagos/ })).getByRole('button', { name: 'Anular compra sin-pagos' }))
    const otro = await screen.findByRole('alertdialog', { name: 'Anular compra' })
    expect(within(otro).queryByText(/no se revierten|no se revierte/)).not.toBeInTheDocument()
  })

  it('una compra sin líneas de artículo no promete revertir stock ni habla del costo de los artículos', async () => {
    const usuario = userEvent.setup()
    montar([compraListadaFixture({ id: 1, numeroExterno: 'a-anular', tieneArticulos: false })])

    const dialogo = await abrirModal(usuario)

    expect(within(dialogo).getByText('Se revierte la deuda con el proveedor.')).toBeInTheDocument()
    expect(within(dialogo).queryByText(/stock/)).not.toBeInTheDocument()
    expect(within(dialogo).queryByText(/costo de los artículos/)).not.toBeInTheDocument()
  })

  it('la región de aviso existe vacía desde el inicio, se llena al anular y se vacía al cambiar un filtro', async () => {
    apiPostMock.mockResolvedValue({ compra: {}, gastosLigados: 0 })
    const usuario = userEvent.setup()
    montar()
    await screen.findByText('a-anular')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()

    const dialogo = await abrirModal(usuario)
    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular compra' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Compra anulada.'))

    await usuario.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Anulada')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('si el listado refrescado ya no trae la fila, el foco cae en Nuevo proveedor y no se pierde', async () => {
    apiPostMock.mockResolvedValue({ compra: {}, gastosLigados: 0 })
    let anulada = false
    mockearRutasBase((ruta) =>
      ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture(anulada ? [] : [COMPRA])) : undefined,
    )
    renderCompras()
    const usuario = userEvent.setup()
    const dialogo = await abrirModal(usuario)
    apiPostMock.mockImplementation(async () => {
      anulada = true
      return { compra: {}, gastosLigados: 0 }
    })

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular compra' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.queryByText('a-anular')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toHaveFocus()
  })

  it('Cancelar cierra sin llamar a la API y devuelve el foco al botón que abrió el diálogo', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrirModal(usuario)

    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Anular compra a-anular' })).toHaveFocus()
  })

  it('confirmar manda un solo POST aunque haya dos clics, y al salir bien cierra, refresca el listado y avisa', async () => {
    let resolver: (v: unknown) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise((resolve) => (resolver = resolve)))
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrirModal(usuario)
    const consultas = () => apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/compras?')).length
    const antes = consultas()
    const confirmar = within(dialogo).getByRole('button', { name: 'Anular compra' })

    act(() => {
      confirmar.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      confirmar.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })

    expect(apiPostMock.mock.calls.filter((c: unknown[]) => c[0] === '/compras/1/anular')).toHaveLength(1)
    expect(within(dialogo).getByRole('button', { name: 'Anulando…' })).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toBeDisabled()

    await act(async () => {
      resolver({ compra: {}, gastosLigados: 0 })
    })

    await waitFor(() => expect(consultas()).toBe(antes + 1))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Compra anulada. Los 2 pagos quedaron a cuenta del proveedor.')
  })

  it('un 409 se muestra dentro del diálogo, que sigue abierto, y no refresca el listado', async () => {
    const { ErrorApi } = await import('../api/cliente')
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'compra_anulacion_stock_negativo', 'El artículo 10 quedaría con stock negativo.'))
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrirModal(usuario)
    const consultas = () => apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/compras?')).length
    const antes = consultas()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Anular compra' }))

    expect(await within(dialogo).findByText('El artículo 10 quedaría con stock negativo.')).toBeInTheDocument()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(within(dialogo).getByRole('button', { name: 'Anular compra' })).toBeEnabled()
    expect(consultas()).toBe(antes)
  })
})

describe('Compras — nuevo proveedor', () => {
  function montarConAlta(crear: (cuerpo: unknown) => Promise<unknown>) {
    let proveedores = [proveedorFixture()]
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: proveedores, total: proveedores.length, pagina: 1, tamanio: 200 })
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture()])
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([{ id: 1, nombre: 'Responsable inscripto' }])
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([]))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockImplementation(async (ruta: string, cuerpo: unknown) => {
      if (ruta !== '/proveedores') throw new Error(`ruta no mockeada: ${ruta}`)
      const creado = (await crear(cuerpo)) as ProveedorListado
      proveedores = [...proveedores, creado]
      return creado
    })
    renderCompras()
  }

  it('el botón secundario "Nuevo proveedor" va antes de "Nueva compra"', async () => {
    montarConAlta(() => Promise.resolve(proveedorFixture()))
    await screen.findByText('No hay compras que coincidan con los filtros.')

    const botones = within(screen.getByRole('navigation')).getAllByRole('button').map((b) => b.textContent)
    expect(botones).toEqual(['Nuevo proveedor', 'Nueva compra'])
  })

  it('abre el alta con los campos del prototipo y, al crear, suma el proveedor al filtro', async () => {
    const cuerpos: unknown[] = []
    montarConAlta((cuerpo) => {
      cuerpos.push(cuerpo)
      return Promise.resolve(proveedorFixture({ id: 9, razonSocial: 'Distribuidora Norte S.A.' }))
    })
    const usuario = userEvent.setup()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo proveedor' })
    // El dato, no el select: las condiciones llegan después de que el select ya está en pantalla.
    await within(dialogo).findByRole('option', { name: 'Responsable inscripto' })
    for (const etiqueta of ['Razón social', 'CUIT', 'Condición frente al IVA', 'Teléfono', 'Email']) {
      expect(within(dialogo).getByLabelText(etiqueta)).toBeInTheDocument()
    }
    expect(within(dialogo).getByText('El proveedor queda disponible al instante en el filtro de esta grilla y en Nueva compra.')).toBeInTheDocument()

    await usuario.type(within(dialogo).getByLabelText('Razón social'), 'Distribuidora Norte S.A.')
    await usuario.type(within(dialogo).getByLabelText('CUIT'), '30-12345678-9')
    await usuario.selectOptions(within(dialogo).getByLabelText('Condición frente al IVA'), '1')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear proveedor' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo proveedor' })).not.toBeInTheDocument())
    expect(cuerpos).toHaveLength(1)
    expect(cuerpos[0]).toMatchObject({
      razonSocial: 'Distribuidora Norte S.A.',
      cuit: '30-12345678-9',
      idCondicionFiscal: 1,
      telefono: null,
      email: null,
    })
    const filtro = screen.getByLabelText('Filtrar por proveedor')
    await waitFor(() => expect(within(filtro).getByRole('option', { name: 'Distribuidora Norte S.A.' })).toBeInTheDocument())
    expect(screen.getByRole('status')).toHaveTextContent('Proveedor creado.')
  })

  it('el proveedor creado queda en el filtro aunque el listado de 200 no lo traiga ni al recargar', async () => {
    let lecturasDeProveedores = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/proveedores?')) {
        lecturasDeProveedores += 1
        return Promise.resolve({ items: [proveedorFixture()], total: 250, pagina: 1, tamanio: 200 })
      }
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture()])
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([{ id: 1, nombre: 'Responsable inscripto' }])
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture([]))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    apiPostMock.mockResolvedValue(proveedorFixture({ id: 9, razonSocial: 'Zeta Última S.A.' }))
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo proveedor' })
    await within(dialogo).findByRole('option', { name: 'Responsable inscripto' })
    await usuario.type(within(dialogo).getByLabelText('Razón social'), 'Zeta Última S.A.')
    await usuario.type(within(dialogo).getByLabelText('CUIT'), '30-12345678-9')
    await usuario.selectOptions(within(dialogo).getByLabelText('Condición frente al IVA'), '1')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Crear proveedor' }))

    await waitFor(() => expect(lecturasDeProveedores).toBe(2))
    const filtro = screen.getByLabelText('Filtrar por proveedor')
    expect(within(filtro).getByRole('option', { name: 'Zeta Última S.A.' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo proveedor' })).not.toBeInTheDocument())
  })

  it('Cancelar cierra el alta sin crear nada', async () => {
    montarConAlta(() => Promise.resolve(proveedorFixture()))
    const usuario = userEvent.setup()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo proveedor' })
    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })
})

describe('Compras — aplicar notas de crédito a facturas', () => {
  const nota = tipoFixture({ id: 6, codigo: 'C-NCA', nombre: 'Nota de crédito A de compra', signo: -1 })
  // El mock base fija un solo tipo de comprobante: acá el catálogo trae también la nota de crédito.
  function mockearConNotas(items: CompraListada[]) {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: [proveedorFixture()], total: 1, pagina: 1, tamanio: 200 })
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture(), nota])
      if (ruta.startsWith('/compras?')) return Promise.resolve(paginaFixture(items))
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
  }

  it('Admin ve la acción solo en una nota de crédito confirmada, no en facturas ni en borradores', async () => {
    mockearConNotas([
      compraListadaFixture({ id: 1, numeroExterno: 'FA-1' }),
      compraListadaFixture({ id: 2, numeroExterno: 'NC-2', idTipoComprobante: 6 }),
      compraListadaFixture({ id: 3, numeroExterno: 'NC-3', idTipoComprobante: 6, estado: 'Borrador', estadoPago: null }),
    ])
    renderCompras()

    await screen.findByText('NC-2')
    // La fila de la nota aparece recién cuando el catálogo de tipos ya llegó: se espera al dato, no a la fila.
    await screen.findByRole('button', { name: 'Aplicar a facturas la nota de crédito NC-2' })
    expect(screen.getAllByRole('button', { name: /Aplicar a facturas/ })).toHaveLength(1)
  })

  it('un rol que no es Admin no ve la acción de aplicar', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearConNotas([compraListadaFixture({ id: 2, numeroExterno: 'NC-2', idTipoComprobante: 6 })])
    renderCompras()

    await screen.findByText('NC-2')
    await screen.findByText('Nota de crédito')
    expect(screen.queryByRole('button', { name: /Aplicar a facturas/ })).not.toBeInTheDocument()
  })

  it('abre el modal de la nota con su proveedor y vuelve a pedir el listado al aplicar', async () => {
    const estado = { idNotaDeCredito: 2, total: 100, aplicado: 0, disponible: 100, aplicaciones: [] }
    const facturaPendiente = compraListadaFixture({ id: 1, numeroExterno: 'FA-1', saldoPendiente: 100, estadoPago: 'Pendiente' })
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/proveedores?')) return Promise.resolve({ items: [proveedorFixture()], total: 1, pagina: 1, tamanio: 200 })
      if (ruta === '/catalogos-fiscales/tipos-comprobante') return Promise.resolve([tipoFixture(), nota])
      if (ruta === '/compras/2/aplicaciones-de-nota-de-credito') return Promise.resolve(estado)
      if (ruta.startsWith('/compras?')) {
        const items = [facturaPendiente, compraListadaFixture({ id: 2, numeroExterno: 'NC-2', idTipoComprobante: 6 })]
        return Promise.resolve(paginaFixture(items))
      }
      return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
    })
    const usuario = userEvent.setup()
    renderCompras()

    await usuario.click(await screen.findByRole('button', { name: 'Aplicar a facturas la nota de crédito NC-2' }))

    const dialogo = await screen.findByRole('dialog', { name: /Aplicar nota de crédito NC-2 a facturas/ })
    await within(dialogo).findByRole('checkbox', { name: 'Aplicar a la factura FA-1' })
    const consultasDelModal = apiGetMock.mock.calls.map((c: unknown[]) => c[0] as string).filter((r) => r.includes('estadoPago=pendiente'))
    expect(consultasDelModal.at(-1)).toContain('idProveedor=1')
  })
})
