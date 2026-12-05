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

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: vi.fn(),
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
    nombre: 'Factura A de compra',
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

  it('la grilla muestra "Fecha de carga" y "Fecha del comprobante" como columnas', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.resolve(paginaFixture([compraListadaFixture()])) : undefined))
    renderCompras()

    await screen.findByText('0003-00012345')
    expect(screen.getByRole('columnheader', { name: /Fecha de carga/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Fecha del comprobante' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /Fecha de recepción/ })).not.toBeInTheDocument()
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
    expect(celdas[6].textContent).toBe('—')
  })

  it('el estado de pago se ve como chip sin elegir proveedor: Pagado en verde, Pendiente en ámbar, guion en borrador', async () => {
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
    const paga = within(screen.getByRole('row', { name: /fila-paga/ })).getByText('Pagado')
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
    await waitFor(() => expect(within(screen.getByLabelText('Proveedor')).getAllByRole('option').length).toBeGreaterThan(1))
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')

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
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')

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
    await usuario.selectOptions(screen.getByLabelText('Proveedor'), '1')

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
    await screen.findByLabelText('Estado')

    // Dispara una segunda consulta (estado=Borrador) ANTES de que la primera (sin filtro) resuelva.
    await usuario.selectOptions(screen.getByLabelText('Estado'), 'Borrador')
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
    expect(llamadasAlListado().every((ruta) => !ruta.includes('orden='))).toBe(true)

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=total&direccion=ascendente'))
    expect(screen.getByRole('columnheader', { name: /Total/ })).toHaveAttribute('aria-sort', 'ascending')

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain('orden=total&direccion=descendente'))

    await usuario.click(screen.getByRole('button', { name: /^Total/ }))
    await waitFor(() => expect(llamadasAlListado().at(-1)).not.toContain('orden='))
  })

  it.each([
    ['Número', 'numero'],
    ['Proveedor', 'proveedor'],
    ['Tipo', 'tipo'],
    ['Estado', 'estado'],
    ['Fecha de carga', 'fechaRecepcion'],
    ['Total', 'total'],
  ])('la columna %s ordena por la clave %s', async (titulo, clave) => {
    mockearRutasBase(conUnaFila)
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('0003-00012345')

    await usuario.click(screen.getByRole('button', { name: new RegExp(`^${titulo}`) }))

    await waitFor(() => expect(llamadasAlListado().at(-1)).toContain(`orden=${clave}&direccion=ascendente`))
  })

  it('"Estado de pago" y "Fecha del comprobante" no ordenan: no son claves del servidor', async () => {
    mockearRutasBase(conUnaFila)
    renderCompras()
    await screen.findByText('0003-00012345')

    expect(screen.getByRole('columnheader', { name: 'Estado de pago' })).not.toHaveAttribute('aria-sort')
    expect(screen.queryByRole('button', { name: /Estado de pago/ })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Fecha del comprobante' })).not.toHaveAttribute('aria-sort')
    expect(screen.queryByRole('button', { name: /Fecha del comprobante/ })).not.toBeInTheDocument()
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
    await userEvent.selectOptions(screen.getByLabelText('Estado'), 'Anulada')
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
    await usuario.click(screen.getByRole('button', { name: /^Estado/ }))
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
  it('muestra la insignia "Asistente" solo en las filas cargadas por el asistente', async () => {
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
    expect(within(screen.getByRole('row', { name: /fila-asistida/ })).getByText('Asistente')).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /fila-manual/ })).queryByText('Asistente')).not.toBeInTheDocument()
  })

  it('el filtro de origen manda el parámetro al listado y "Todas" lo quita', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    const consultas = () =>
      apiGetMock.mock.calls.map((call: unknown[]) => call[0] as string).filter((ruta: string) => ruta.startsWith('/compras?'))
    expect(consultas()[0]).not.toContain('origen=')

    await usuario.selectOptions(screen.getByLabelText('Origen'), 'Asistente')
    await waitFor(() => expect(consultas().at(-1)).toContain('origen=Asistente'))

    await usuario.selectOptions(screen.getByLabelText('Origen'), '')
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

    const selector = screen.getByLabelText('Proveedor')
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
    await waitFor(() => expect(within(screen.getByLabelText('Tipo')).getAllByRole('option').length).toBeGreaterThan(1))
    await waitFor(() => expect(within(screen.getByLabelText('Proveedor')).getAllByRole('option').length).toBeGreaterThan(1))
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)
    return usuario
  }

  it('Tipo manda idTipoComprobante y vuelve a la página 1', async () => {
    const usuario = await montarConPaginaDos()

    await usuario.selectOptions(screen.getByLabelText('Tipo'), '5')

    await waitFor(() => {
      expect(consultas().at(-1)).toContain('idTipoComprobante=5')
      expect(consultas().at(-1)).toContain('pagina=1')
    })
    await screen.findByText(/Página 1 de 2/)
  })

  it('Estado de pago manda pagada/pendiente y vuelve a la página 1; Todos lo quita', async () => {
    const usuario = await montarConPaginaDos()

    await usuario.selectOptions(screen.getByLabelText('Estado de pago'), 'Pendiente')
    await waitFor(() => {
      expect(consultas().at(-1)).toContain('estadoPago=pendiente')
      expect(consultas().at(-1)).toContain('pagina=1')
    })

    await usuario.selectOptions(screen.getByLabelText('Estado de pago'), 'Pagado')
    await waitFor(() => expect(consultas().at(-1)).toContain('estadoPago=pagada'))

    await usuario.selectOptions(screen.getByLabelText('Estado de pago'), 'Todos')
    await waitFor(() => expect(consultas().at(-1)).not.toContain('estadoPago'))
  })

  it('Número manda numero con Enter y vuelve a la página 1', async () => {
    const usuario = await montarConPaginaDos()

    await usuario.type(screen.getByLabelText('Número'), '0003{Enter}')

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

    await usuario.type(screen.getByLabelText('Número'), '77')

    await waitFor(() => expect(consultas().at(-1)).toContain('numero=77'), { timeout: 2000 })
  })

  it('Fecha del comprobante manda desde/hasta sin offset y no toca desde/hasta de la carga', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.type(screen.getByLabelText('Fecha del comprobante desde'), '01/07/2026')
    await waitFor(() => expect(consultas().at(-1)).toContain('fechaComprobanteDesde=2026-07-01'))
    await usuario.type(screen.getByLabelText('Fecha del comprobante hasta'), '31/07/2026')
    await waitFor(() => expect(consultas().at(-1)).toContain('fechaComprobanteHasta=2026-07-31'))
    expect(consultas().at(-1)).not.toMatch(/[?&]desde=/)
  })

  it('Fecha de carga sigue mandando desde con offset', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderCompras()
    await screen.findByText('No hay compras que coincidan con los filtros.')

    await usuario.type(screen.getByLabelText('Fecha de carga desde'), '01/07/2026')

    await waitFor(() => expect(decodeURIComponent(consultas().at(-1)!)).toMatch(/desde=2026-07-01T00:00:00[+-]\d\d:\d\d/))
  })

  it('los filtros siguen visibles si el listado falla, para poder corregirlos', async () => {
    mockearRutasBase((ruta) => (ruta.startsWith('/compras?') ? Promise.reject(new Error('caída')) : undefined))
    renderCompras()

    await screen.findByText('No se pudieron cargar las compras.')
    expect(screen.getByLabelText('Estado de pago')).toBeInTheDocument()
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

  it('un rol que no es Admin no ve la acción ni la columna', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearConNotas([compraListadaFixture({ id: 2, numeroExterno: 'NC-2', idTipoComprobante: 6 })])
    renderCompras()

    await screen.findByText('NC-2')
    await screen.findByText('Nota de crédito')
    expect(screen.queryByRole('button', { name: /Aplicar a facturas/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Acciones' })).not.toBeInTheDocument()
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
