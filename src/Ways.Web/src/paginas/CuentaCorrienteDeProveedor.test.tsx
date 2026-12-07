import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ContextType } from 'react'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CuentaCorrienteDeProveedor } from './CuentaCorrienteDeProveedor'
import { Toaster } from '../toasts/Toaster'
import { ErrorApi } from '../api/cliente'
import { ROL } from '../api/tipos'
import type {
  MovimientoDeCuentaDeProveedor,
  PaginaDeEstadoDeCuentaDeProveedor,
  ProveedorListado,
  PuntoVentaListado,
  UsuarioAutenticado,
} from '../api/tipos'
import { PuntoVentaContext } from '../puntoVenta/PuntoVentaContext'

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

function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return {
    id: 9,
    usuario: 'supervisor',
    mail: 'supervisor@ways.test',
    rolId: ROL.Supervisor,
    rol: 'Supervisor',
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

function puntoVentaFixture(sobrescribir: Partial<PuntoVentaListado> = {}): PuntoVentaListado {
  return {
    id: 7,
    idTenant: 1,
    idEmpresa: 1,
    nombre: 'Local Centro',
    domicilio: null,
    horario: null,
    whatsapp: null,
    instagram: null,
    facebook: null,
    web: null,
    nombreTenant: 'Tenant Demo',
    razonSocialEmpresa: 'Empresa Demo',
    modo: 'Web',
    ...sobrescribir,
  }
}

// `importe`/`saldoResultante` deliberadamente distintos del `saldo` del header (500) y entre sí
// (mutation-proof-tests regla 11), para que ningún assert de "$ 500,00" choque con una fila.
function movimientoFixture(sobrescribir: Partial<MovimientoDeCuentaDeProveedor> = {}): MovimientoDeCuentaDeProveedor {
  return {
    idMovimiento: 1,
    fecha: '2026-08-01T12:00:00Z',
    tipo: 'Compra',
    importe: 300,
    saldoResultante: 200,
    detalle: null,
    idComprobanteCompra: 10,
    idGasto: null,
    etiqueta: null,
    saldoPendienteDeLaCompra: null,
    comprobante: `Compra #${sobrescribir.idComprobanteCompra ?? 10}`,
    esNotaDeCredito: false,
    ...sobrescribir,
  }
}

function paginaFixture(sobrescribir: Partial<PaginaDeEstadoDeCuentaDeProveedor> = {}): PaginaDeEstadoDeCuentaDeProveedor {
  return {
    header: { idProveedor: 1, saldo: 500 },
    items: [movimientoFixture()],
    total: 1,
    pagina: 1,
    tamanio: 25,
    historico: false,
    desde: '2026-07-01T00:00:00Z',
    hasta: null,
    ...sobrescribir,
  }
}

function renderPantalla(
  idProveedor: number | string = 1,
  state?: { proveedor: ProveedorListado },
  idPuntoVentaDeSesion: number | null = null,
) {
  const pantalla = (
    <MemoryRouter initialEntries={[{ pathname: `/proveedores/${idProveedor}/cuenta-corriente`, state }]}>
      <Routes>
        <Route path="/proveedores/:id/cuenta-corriente" element={<CuentaCorrienteDeProveedor />} />
      </Routes>
      <Toaster />
    </MemoryRouter>
  )
  if (idPuntoVentaDeSesion === null) return render(pantalla)

  const sesion = { puntoVenta: puntoVentaFixture({ id: idPuntoVentaDeSesion }) } as unknown as ContextType<
    typeof PuntoVentaContext
  >
  return render(<PuntoVentaContext.Provider value={sesion}>{pantalla}</PuntoVentaContext.Provider>)
}

const llamadasAlLibro = () =>
  apiGetMock.mock.calls.map((c: unknown[]) => c[0] as string).filter((ruta) => ruta.includes('/cuenta-corriente'))

const filaDe = (texto: string) => screen.getByText(texto).closest('tr')!

function hoyEnTexto(): string {
  return new Date().toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

/** El resultado de una escritura se avisa con un toast de éxito, nunca con un banner. */
async function toastDeExito(texto: string) {
  const aviso = await screen.findByText(texto)
  expect(aviso.closest('[role="status"]')).not.toBeNull()
  expect(document.body.querySelector('.alert-success')).toBeNull()
}

function mockearRutasBase(sobrescribirGet?: (ruta: string) => Promise<unknown> | undefined) {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = sobrescribirGet?.(ruta)
    if (propia) return propia
    if (/^\/proveedores\/\d+$/.test(ruta)) return Promise.resolve<ProveedorListado>(proveedorFixture())
    if (ruta === '/puntos-venta') return Promise.resolve<PuntoVentaListado[]>([puntoVentaFixture()])
    if (ruta.includes('/cuenta-corriente')) return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(paginaFixture())
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  usuarioActual = usuarioFixture()
})

async function abrirModalDeAjuste() {
  mockearRutasBase()
  renderPantalla(1, { proveedor: proveedorFixture() })

  await screen.findByText('$ 500,00')
  await userEvent.click(screen.getByRole('button', { name: 'Ajuste manual' }))
  await screen.findByRole('dialog', { name: 'Ajuste manual' })
}

describe('CuentaCorrienteDeProveedor — header y ledger', () => {
  it('muestra el saldo, la fila del movimiento y "Página N de M"', async () => {
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect(await screen.findByText('$ 500,00')).toBeInTheDocument()
    expect(within(filaDe('Compra #10')).getByText('Compra')).toBeInTheDocument()
    expect(screen.getByText(/Página 1 de 1/)).toBeInTheDocument()
  })

  it('muestra el comprobante del servidor, el rótulo de nota de crédito y un guion sin comprobante', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({
            items: [
              movimientoFixture({ comprobante: 'NC-A 00003-00000412', esNotaDeCredito: true, detalle: 'Devolución' }),
              movimientoFixture({
                idMovimiento: 2,
                tipo: 'Ajuste',
                etiqueta: 'Manual',
                idComprobanteCompra: null,
                comprobante: null,
                detalle: 'Diferencia de lista',
              }),
            ],
            total: 2,
          }),
        )
      }
      return undefined
    })
    renderPantalla(1, { proveedor: proveedorFixture() })

    const nota = (await screen.findByText('NC-A 00003-00000412')).closest('tr')!
    expect(within(nota).getByText('Nota de crédito')).toBeInTheDocument()
    expect(screen.queryByText('Compra #10')).not.toBeInTheDocument()
    expect(within(screen.getByText('Diferencia de lista').closest('tr')!).getByText('—')).toBeInTheDocument()
  })

  it('un saldo negativo en el header y en una fila se muestra con el signo menos, nunca clampeado a cero', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({
            header: { idProveedor: 1, saldo: -500 },
            items: [movimientoFixture({ saldoResultante: -200 })],
          }),
        )
      }
      return undefined
    })
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect(await screen.findByText('−$ 500,00')).toBeInTheDocument()
    expect(screen.getByText('−$ 200,00')).toBeInTheDocument()
  })

  it('el header muestra lo disponible en pagos sin aplicar solo cuando es mayor a cero', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ header: { idProveedor: 1, saldo: 500, saldoAFavor: 0, disponibleEnPagos: 120 } }),
        )
      }
      return undefined
    })
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect((await screen.findByText('Pagos sin aplicar')).parentElement).toHaveTextContent('$ 120,00')
  })

  it('un header sin crédito en pagos no muestra la caja de pagos sin aplicar', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ header: { idProveedor: 1, saldo: 500, saldoAFavor: 0, disponibleEnPagos: 0 } }),
        )
      }
      return undefined
    })
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect(await screen.findByText('$ 500,00')).toBeInTheDocument()
    expect(screen.queryByText('Pagos sin aplicar')).not.toBeInTheDocument()
  })

  describe('crédito de notas de crédito sin aplicar', () => {
    const RUTA_NOTAS = '/proveedores/1/notas-de-credito-disponibles'
    const nota = (idNotaDeCredito: number, disponible: number) => ({
      idNotaDeCredito,
      idProveedor: 1,
      numeroExterno: `NC-${idNotaDeCredito}`,
      fechaComprobante: '2026-08-01',
      total: 1000,
      disponible,
    })

    it('un Admin ve la suma del disponible de sus notas de crédito', async () => {
      usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
      mockearRutasBase((ruta) => (ruta === RUTA_NOTAS ? Promise.resolve({ notas: [nota(1, 300), nota(2, 450.5)] }) : undefined))
      renderPantalla(1, { proveedor: proveedorFixture() })

      expect((await screen.findByText('Notas de crédito sin aplicar')).parentElement).toHaveTextContent('$ 750,50')
    })

    it('sin notas con crédito no muestra la caja', async () => {
      usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
      mockearRutasBase((ruta) => (ruta === RUTA_NOTAS ? Promise.resolve({ notas: [] }) : undefined))
      renderPantalla(1, { proveedor: proveedorFixture() })

      await screen.findByText('$ 500,00')
      await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith(RUTA_NOTAS))
      expect(screen.queryByText('Notas de crédito sin aplicar')).not.toBeInTheDocument()
    })

    it('un Supervisor no pide ni ve el crédito de notas (la lectura es solo de Admin)', async () => {
      mockearRutasBase()
      renderPantalla(1, { proveedor: proveedorFixture() })

      await screen.findByText('$ 500,00')
      expect(apiGetMock).not.toHaveBeenCalledWith(RUTA_NOTAS)
    })

    it('si la lectura del crédito falla el resto del encabezado sigue igual y sin avisos', async () => {
      usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
      mockearRutasBase((ruta) => (ruta === RUTA_NOTAS ? Promise.reject(new Error('caída')) : undefined))
      renderPantalla(1, { proveedor: proveedorFixture() })

      expect(await screen.findByText('$ 500,00')).toBeInTheDocument()
      await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith(RUTA_NOTAS))
      expect(screen.queryByText('Notas de crédito sin aplicar')).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('un período sin movimientos muestra el estado vacío', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(paginaFixture({ items: [], total: 0 }))
      }
      return undefined
    })
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect(await screen.findByText('No hay movimientos en el período seleccionado.')).toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — gating de rol (Supervisor+Admin) para el ajuste', () => {
  it('un Vendedor no ve "Ajuste manual"', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('$ 500,00')
    expect(screen.queryByRole('button', { name: 'Ajuste manual' })).not.toBeInTheDocument()
  })

  it('un Supervisor ve la acción, habilitada una vez cargados los datos', async () => {
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('$ 500,00')
    expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeEnabled()
  })

  it('un Admin también ve la acción', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('$ 500,00')
    expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeEnabled()
  })
})

// judgment-day stage-15 Slice 6, hallazgo CRITICAL: el ÚNICO punto de entrada real
// (`ResumenSaldoDeProveedor`) podía no traer `location.state.proveedor`, y el fetch de respaldo del
// nombre (`clienteDeProveedores.obtener`) es Admin-only del lado del servidor — un Supervisor
// llegando así recibía 403 en ese GET. El gate del botón "Ajuste manual" tiene que ser EXCLUSIVAMENTE
// el rol (+ puntos de venta), nunca el resultado de ese fetch cosmético.
describe('CuentaCorrienteDeProveedor — el ajuste NUNCA depende del fetch del nombre del proveedor', () => {
  it('un Supervisor sin location.state, con el GET del nombre devolviendo 403, puede ajustar igual', async () => {
    mockearRutasBase((ruta) => {
      if (/^\/proveedores\/\d+$/.test(ruta)) {
        return Promise.reject(new ErrorApi(403, 'prohibido', 'No tiene permiso para ver este proveedor.'))
      }
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/proveedores/1/cuenta-corriente/ajustes'
        ? Promise.resolve<MovimientoDeCuentaDeProveedor>(
            movimientoFixture({ idMovimiento: 60, tipo: 'Ajuste', importe: -50, saldoResultante: 450 }),
          )
        : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )

    renderPantalla(1) // sin state: el link real no lo trajo

    await screen.findByText('$ 500,00')
    await screen.findByText(/No tiene permiso para ver este proveedor\./)
    const boton = screen.getByRole('button', { name: 'Ajuste manual' })
    expect(boton).toBeEnabled()

    await userEvent.click(boton)
    await screen.findByRole('dialog', { name: 'Ajuste manual' })
    await userEvent.type(screen.getByLabelText('Importe'), '-50')
    await userEvent.type(screen.getByLabelText('Motivo'), 'motivo válido')
    await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/proveedores/1/cuenta-corriente/ajustes', {
        idPuntoVenta: 7,
        importe: -50,
        detalle: 'motivo válido',
      }),
    )
    await toastDeExito('Ajuste registrado: -$ 50,00.')
  })

  it('un Supervisor sin location.state igual ve el fallback "Proveedor #id" en el título', async () => {
    mockearRutasBase((ruta) => {
      if (/^\/proveedores\/\d+$/.test(ruta)) {
        return Promise.reject(new ErrorApi(403, 'prohibido', 'No tiene permiso para ver este proveedor.'))
      }
      return undefined
    })

    renderPantalla(1)

    expect(await screen.findByRole('heading', { level: 1, name: 'Proveedor #1' })).toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — filtros (react-async-state regla 2, mutation-proof-tests regla 7)', () => {
  // El flush del microtask va DENTRO de act: un `waitFor` solo pasaría en su primer tick, antes de
  // que el `.then` obsoleto aterrice — envolver en act y assertar sincrónicamente después SÍ
  // discrimina (mutation-proof-tests regla 7).
  it('una respuesta desactualizada nunca pisa la más reciente', async () => {
    let resolverPrimera: (v: PaginaDeEstadoDeCuentaDeProveedor) => void = () => {}
    const primeraPendiente = new Promise<PaginaDeEstadoDeCuentaDeProveedor>((resolve) => {
      resolverPrimera = resolve
    })
    let llamadas = 0

    mockearRutasBase((ruta) => {
      if (!ruta.includes('/cuenta-corriente')) return undefined
      llamadas += 1
      if (llamadas === 1) return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(paginaFixture())
      if (llamadas === 2) return primeraPendiente
      if (llamadas === 3) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ items: [movimientoFixture({ idMovimiento: 3, importe: 999, saldoResultante: 111 })] }),
        )
      }
      return Promise.reject(new Error('llamada inesperada'))
    })

    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByLabelText('Ver histórico completo')

    // 1ra: activa histórico (queda pendiente, lenta).
    await userEvent.click(screen.getByLabelText('Ver histórico completo'))
    expect(screen.getByLabelText('Desde')).toBeDisabled()

    // 2da: lo desactiva de nuevo — dispara una generación MÁS NUEVA, que resuelve rápido.
    await userEvent.click(screen.getByLabelText('Ver histórico completo'))

    await waitFor(() => expect(screen.getByText('$ 999,00')).toBeInTheDocument())

    await act(async () => {
      resolverPrimera(paginaFixture({ items: [movimientoFixture({ idMovimiento: 2, importe: 777, saldoResultante: 888 })] }))
      await primeraPendiente
    })
    expect(screen.getByText('$ 999,00')).toBeInTheDocument()
    expect(screen.queryByText('$ 777,00')).not.toBeInTheDocument()
    expect(screen.queryByText('$ 888,00')).not.toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — pager', () => {
  it('con una sola página no ofrece "Anterior" ni "Siguiente"', async () => {
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('$ 500,00')
    expect(screen.getByText('Página 1 de 1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Anterior' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Siguiente' })).not.toBeInTheDocument()
  })

  it('navega entre páginas, con "Anterior"/"Siguiente" habilitados solo del lado correcto', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente')) {
        const paginaSolicitada = ruta.includes('pagina=2') ? 2 : 1
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ total: 50, pagina: paginaSolicitada, tamanio: 25 }),
        )
      }
      return undefined
    })
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText(/Página 1 de 2/)
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled()

    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
  })
})

describe('CuentaCorrienteDeProveedor — modal de ajuste manual', () => {
  it('arma el cuerpo del POST con la forma exacta del contrato, detalle recortado, y refresca el ledger', async () => {
    mockearRutasBase()
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/proveedores/1/cuenta-corriente/ajustes'
        ? Promise.resolve<MovimientoDeCuentaDeProveedor>(
            movimientoFixture({ idMovimiento: 55, tipo: 'Ajuste', importe: -200, saldoResultante: 300, detalle: 'nota' }),
          )
        : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )

    await abrirModalDeAjuste()
    await userEvent.type(screen.getByLabelText('Importe'), '-200')
    await userEvent.type(screen.getByLabelText('Motivo'), '  nota de ajuste  ')
    await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/proveedores/1/cuenta-corriente/ajustes', {
        idPuntoVenta: 7,
        importe: -200,
        detalle: 'nota de ajuste',
      }),
    )
    await toastDeExito('Ajuste registrado: -$ 200,00.')
    // el refetch corre tras el 201 — dos GET del ledger (montaje + refresco).
    await waitFor(() => {
      const llamadas = apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).includes('/cuenta-corriente?'))
      expect(llamadas.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('importe cero se rechaza localmente, sin llamar al servidor', async () => {
    await abrirModalDeAjuste()
    await userEvent.type(screen.getByLabelText('Importe'), '0')
    await userEvent.type(screen.getByLabelText('Motivo'), 'motivo válido')
    await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }))

    expect(await screen.findByText('Ingresá un importe.')).toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  // Prueba la guarda de re-entrancia (`if (registrandoRef.current) return`, regla 9): el ref cubre
  // la ventana same-tick antes del re-render de React, `disabled` cubre el resto — son DOS
  // defensas complementarias. Para que el guard del ref sea la ÚNICA defensa observable, los dos
  // clicks viajan DENTRO de un mismo `act()` (no dos `await userEvent.click` separados), así
  // ningún re-render de React corre entre ellos — si no, el segundo click ya vería el `disabled`
  // puesto por el primero y el test probaría el atributo, no la guarda del `ref` (mismo patrón que
  // `BotonDeDescarga.test.tsx`).
  it('doble click en el mismo tick en "Registrar ajuste" dispara exactamente un POST', async () => {
    await abrirModalDeAjuste()
    await userEvent.type(screen.getByLabelText('Importe'), '-200')
    await userEvent.type(screen.getByLabelText('Motivo'), 'motivo válido')

    let resolverAjuste: (m: MovimientoDeCuentaDeProveedor) => void = () => {}
    const ajustePendiente = new Promise<MovimientoDeCuentaDeProveedor>((resolve) => {
      resolverAjuste = resolve
    })
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/proveedores/1/cuenta-corriente/ajustes' ? ajustePendiente : Promise.reject(new Error(`ruta no mockeada: ${ruta}`)),
    )

    const boton = screen.getByRole('button', { name: 'Registrar ajuste' })
    act(() => {
      boton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      boton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })

    expect(apiPostMock.mock.calls.filter((c) => c[0] === '/proveedores/1/cuenta-corriente/ajustes')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Registrando…' })).toBeDisabled()

    await act(async () => {
      resolverAjuste(movimientoFixture({ idMovimiento: 55, tipo: 'Ajuste', importe: -200, saldoResultante: 300 }))
      await Promise.resolve()
    })
  })

  it('un ajuste 2xx nunca se reporta como fallo, aunque el refetch del ledger posterior falle', async () => {
    let llamadasLedger = 0
    mockearRutasBase((ruta) => {
      if (ruta.includes('/cuenta-corriente?')) {
        llamadasLedger += 1
        if (llamadasLedger === 1) return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(paginaFixture())
        return Promise.reject(new ErrorApi(500, 'error', 'falló el refresco'))
      }
      return undefined
    })
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/proveedores/1/cuenta-corriente/ajustes'
        ? Promise.resolve<MovimientoDeCuentaDeProveedor>(movimientoFixture({ idMovimiento: 55, tipo: 'Ajuste', importe: -200 }))
        : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )

    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('$ 500,00')
    await userEvent.click(screen.getByRole('button', { name: 'Ajuste manual' }))
    await screen.findByRole('dialog', { name: 'Ajuste manual' })

    await userEvent.type(screen.getByLabelText('Importe'), '-200')
    await userEvent.type(screen.getByLabelText('Motivo'), 'motivo válido')
    await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }))

    // El ajuste 2xx se reporta como éxito (toast visible) SIEMPRE — el refetch fallido es un
    // problema DISTINTO, visible aparte en el banner de carga persistente, sin toast de advertencia,
    // nunca disfrazado de fallo del ajuste (regla 6).
    await toastDeExito('Ajuste registrado: -$ 200,00.')
    const banner = await screen.findByText('falló el refresco')
    expect(banner.closest('.alert-danger')).not.toBeNull()
    expect(banner.closest('[role="status"]')).toBeNull()
  })
})

describe('CuentaCorrienteDeProveedor — pagar una compra desde su fila', () => {
  const medioEfectivo = {
    id: 1,
    nombre: 'Efectivo',
    activo: true,
    idEmpresa: null,
    orden: 1,
    comportamiento: 'Efectivo',
    admiteVuelto: true,
    requiereReferencia: false,
    recargoPorcentaje: null,
  }

  function mockearConFilas(items: MovimientoDeCuentaDeProveedor[]) {
    mockearRutasBase((ruta) => {
      if (ruta === '/catalogos/medios-pago') return Promise.resolve([medioEfectivo])
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(paginaFixture({ items, total: items.length }))
      }
      return undefined
    })
  }

  it('un Admin ve "Pagar" solo en la fila de una compra con saldo pendiente', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearConFilas([
      movimientoFixture({ idMovimiento: 1, idComprobanteCompra: 10, saldoPendienteDeLaCompra: 120 }),
      movimientoFixture({ idMovimiento: 2, idComprobanteCompra: 11, saldoPendienteDeLaCompra: 0 }),
      movimientoFixture({ idMovimiento: 3, tipo: 'Pago', idComprobanteCompra: 10, idGasto: 7, importe: -80 }),
    ])
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('Compra #11')
    expect(screen.getAllByRole('button', { name: /^Pagar Compra/ })).toHaveLength(1)
  })

  it('un Supervisor no ve "Pagar" aunque la compra tenga saldo pendiente', async () => {
    mockearConFilas([movimientoFixture({ saldoPendienteDeLaCompra: 120 })])
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('Compra #10')
    expect(screen.queryByRole('button', { name: /^Pagar/ })).not.toBeInTheDocument()
  })

  it('pagar abre el modal con el saldo de esa compra, registra el pago y refresca el estado de cuenta', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearConFilas([movimientoFixture({ saldoPendienteDeLaCompra: 120 })])
    apiPostMock.mockImplementation((ruta: string) =>
      ruta === '/pagos/de-compra/10'
        ? Promise.resolve({ pago: { id: 9, importe: 120 }, pagado: 300, saldoPendiente: 0 })
        : Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`)),
    )
    const usuario = userEvent.setup()

    renderPantalla(1, { proveedor: proveedorFixture() })
    await usuario.click(await screen.findByRole('button', { name: 'Pagar Compra #10' }))

    expect(await screen.findByRole('dialog', { name: 'Pagar compra #10' })).toBeInTheDocument()
    expect(screen.getByLabelText('Importe de la línea 1')).toHaveValue('120,00')
    await screen.findByRole('option', { name: 'Efectivo' })
    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 1'), 'Efectivo')
    await usuario.click(screen.getByRole('button', { name: 'Registrar pago' }))

    await toastDeExito('Pago registrado: $ 120,00.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/10', expect.objectContaining({ lineas: [{ idMedioPago: 1, importe: 120, referencia: null }] }))
    const lecturasDelEstado = apiGetMock.mock.calls.filter((call: unknown[]) => String(call[0]).includes('/cuenta-corriente'))
    expect(lecturasDelEstado).toHaveLength(2)
  })
})

describe('CuentaCorrienteDeProveedor — el modal de pago nuevo', () => {
  const medioEfectivo = { id: 1, nombre: 'Efectivo', activo: true, idEmpresa: null, orden: 1, comportamiento: 'Efectivo', admiteVuelto: true, requiereReferencia: false, recargoPorcentaje: null }

  it('al pagar desde el libro el modal trae los pagos ya realizados y cierra en cero dentro de la tolerancia', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearRutasBase((ruta) => {
      if (ruta === '/catalogos/medios-pago') return Promise.resolve([medioEfectivo])
      if (ruta === '/compras/10/pagos-aplicables') {
        return Promise.resolve({ pagos: [], toleranciaRedondeo: 500, total: 300, pagado: 180, conceptoPorDefecto: 'Pago Factura 10' })
      }
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ items: [movimientoFixture({ saldoPendienteDeLaCompra: 120 })], total: 1 }),
        )
      }
      return undefined
    })
    apiPostMock.mockResolvedValue({ pago: { id: 9, importe: 118 }, pagado: 298, saldoPendiente: 0, redondeo: 2 })
    const usuario = userEvent.setup()

    renderPantalla(1, { proveedor: proveedorFixture() })
    await usuario.click(await screen.findByRole('button', { name: 'Pagar Compra #10' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Pagar compra #10' })

    expect(await within(dialogo).findByText('No hay pagos a cuenta de este proveedor.')).toBeInTheDocument()
    expect(within(dialogo).getByText('Ya pagado').nextElementSibling).toHaveTextContent('$ 180,00')
    await screen.findByRole('option', { name: 'Efectivo' })
    await usuario.selectOptions(within(dialogo).getByLabelText('Medio de la línea 1'), 'Efectivo')
    const importe = within(dialogo).getByLabelText('Importe de la línea 1')
    await usuario.clear(importe)
    await usuario.type(importe, '118')
    await usuario.click(await within(dialogo).findByRole('checkbox', { name: /Cerrar en cero \(Se perdonan/ }))
    await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/10', expect.objectContaining({ cerrarEnCero: true })),
    )
  })

  async function abrirElModalConUnPagoAplicable() {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearRutasBase((ruta) => {
      if (ruta === '/catalogos/medios-pago') return Promise.resolve([medioEfectivo])
      if (ruta === '/compras/10/pagos-aplicables') {
        return Promise.resolve({
          pagos: [{ idPago: 70, fecha: '2026-09-01T03:00:00Z', concepto: 'Seña', importe: 500, disponible: 500, idProveedor: 1 }],
          toleranciaRedondeo: 500,
          total: 300,
          pagado: 180,
          conceptoPorDefecto: 'Pago Factura 10',
        })
      }
      if (ruta.includes('/cuenta-corriente')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ items: [movimientoFixture({ saldoPendienteDeLaCompra: 120 })], total: 1 }),
        )
      }
      return undefined
    })
    apiPostMock.mockResolvedValue({ pago: null, pagado: 300, saldoPendiente: 0, aplicaciones: [], disponibleDelPago: null })
    const usuario = userEvent.setup()

    renderPantalla(1, { proveedor: proveedorFixture() })
    await usuario.click(await screen.findByRole('button', { name: 'Pagar Compra #10' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Pagar compra #10' })
    await within(dialogo).findByRole('checkbox', { name: 'Aplicar el pago #70' })
    await usuario.click(within(dialogo).getByRole('checkbox', { name: 'Aplicar el pago #70' }))
    return { usuario, dialogo, aplicar: within(dialogo).getByLabelText('Importe a aplicar del pago #70') }
  }

  it('aplicar un pago ya realizado por encima del saldo, dentro de la tolerancia y cerrando en cero, manda solo las aplicaciones', async () => {
    const { usuario, dialogo, aplicar } = await abrirElModalConUnPagoAplicable()

    await usuario.clear(aplicar)
    await usuario.type(aplicar, '121')
    await usuario.click(await within(dialogo).findByRole('checkbox', { name: /Cerrar en cero \(Se absorben/ }))
    await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/10', {
        fecha: expect.any(String),
        lineas: [],
        concepto: null,
        aplicaciones: [{ idPago: 70, importe: 121 }],
        cerrarEnCero: true,
      }),
    )
  })

  it('un pago parcial aplicando solo un pago ya realizado no manda líneas ni cerrarEnCero', async () => {
    const { usuario, dialogo, aplicar } = await abrirElModalConUnPagoAplicable()

    await usuario.clear(aplicar)
    await usuario.type(aplicar, '50')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/pagos/de-compra/10', {
        fecha: expect.any(String),
        lineas: [],
        concepto: null,
        aplicaciones: [{ idPago: 70, importe: 50 }],
      }),
    )
  })
})

describe('CuentaCorrienteDeProveedor — orden en el servidor', () => {
  it('sin clic el pedido no lleva orden y el clic en un encabezado recorre ascendente, descendente y el orden del libro', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    expect(llamadasAlLibro().every((ruta) => !ruta.includes('orden='))).toBe(true)

    await usuario.click(screen.getByRole('button', { name: /^Debe/ }))
    await waitFor(() => expect(llamadasAlLibro().at(-1)).toContain('orden=debe&direccion=ascendente'))
    expect(screen.getByRole('columnheader', { name: /Debe/ })).toHaveAttribute('aria-sort', 'ascending')

    await usuario.click(screen.getByRole('button', { name: /^Debe/ }))
    await waitFor(() => expect(llamadasAlLibro().at(-1)).toContain('orden=debe&direccion=descendente'))

    await usuario.click(screen.getByRole('button', { name: /^Debe/ }))
    await waitFor(() => expect(llamadasAlLibro().at(-1)).not.toContain('orden='))
  })

  it.each([
    ['Fecha', 'fecha'],
    ['Tipo', 'tipo'],
    ['Comprobante', 'referencia'],
    ['Detalle', 'detalle'],
    ['Debe', 'debe'],
    ['Haber', 'haber'],
    ['Saldo', 'saldoResultante'],
  ])('la columna %s ordena por la clave %s', async (titulo, clave) => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')

    await usuario.click(screen.getByRole('button', { name: new RegExp(`^${titulo}`) }))

    await waitFor(() => expect(llamadasAlLibro().at(-1)).toContain(`orden=${clave}&direccion=ascendente`))
  })

  it('cambiar el orden desde la página 2 vuelve a la página 1 y conserva el rango', async () => {
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente')
        ? Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(paginaFixture({ total: 50, pagina: ruta.includes('pagina=2') ? 2 : 1 }))
        : undefined,
    )
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText(/Página 1 de 2/)
    await usuario.click(screen.getByLabelText('Ver histórico completo'))
    await screen.findByText(/Página 1 de 2/)
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2 de 2/)

    await usuario.click(screen.getByRole('button', { name: /^Saldo/ }))

    await waitFor(() => {
      const ultima = llamadasAlLibro().at(-1)!
      expect(ultima).toContain('orden=saldoResultante&direccion=ascendente')
      expect(ultima).toContain('pagina=1')
      expect(ultima).toContain('historico=true')
    })
    await screen.findByText(/Página 1 de 2/)
  })

  it('las filas conservan el saldo resultante que manda el servidor: ordenar nunca lo recalcula', async () => {
    mockearRutasBase((ruta) =>
      ruta.includes('orden=debe')
        ? Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
            paginaFixture({
              items: [
                movimientoFixture({ idMovimiento: 2, importe: 10, saldoResultante: 777, idComprobanteCompra: 11 }),
                movimientoFixture({ idMovimiento: 1, importe: 300, saldoResultante: 200, idComprobanteCompra: 10 }),
              ],
              total: 2,
            }),
          )
        : undefined,
    )
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')

    await usuario.click(screen.getByRole('button', { name: /^Debe/ }))

    const fila = (await screen.findByText('Compra #11')).closest('tr')!
    expect(within(fila).getByText('$ 777,00')).toBeInTheDocument()
    expect(within(screen.getByText('Compra #10').closest('tr')!).getByText('$ 200,00')).toBeInTheDocument()
  })

  it('una respuesta stale de un orden anterior no pisa la del orden más nuevo', async () => {
    let resolverPorImporte: (v: PaginaDeEstadoDeCuentaDeProveedor) => void = () => {}
    let promesaPorImporte: Promise<PaginaDeEstadoDeCuentaDeProveedor> = Promise.resolve(paginaFixture())
    mockearRutasBase((ruta) => {
      if (ruta.includes('orden=debe')) {
        promesaPorImporte = new Promise((resolve) => (resolverPorImporte = resolve))
        return promesaPorImporte
      }
      if (ruta.includes('orden=fecha')) {
        return Promise.resolve<PaginaDeEstadoDeCuentaDeProveedor>(
          paginaFixture({ items: [movimientoFixture({ idMovimiento: 2, idComprobanteCompra: 20 })] }),
        )
      }
      return undefined
    })
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')

    await usuario.click(screen.getByRole('button', { name: /^Debe/ }))
    await usuario.click(screen.getByRole('button', { name: /^Fecha/ }))
    await screen.findByText('Compra #20')

    await act(async () => {
      resolverPorImporte(paginaFixture({ items: [movimientoFixture({ idMovimiento: 3, idComprobanteCompra: 30 })] }))
      await promesaPorImporte
    })

    expect(screen.getByText('Compra #20')).toBeInTheDocument()
    expect(screen.queryByText('Compra #30')).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /Fecha/ })).toHaveAttribute('aria-sort', 'ascending')
  })

  it('si la consulta con orden falla, la tabla y su encabezado desaparecen: nunca queda un orden que las filas no tienen', async () => {
    mockearRutasBase((ruta) => (ruta.includes('orden=debe') ? Promise.reject(new Error('caída')) : undefined))
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')

    await usuario.click(screen.getByRole('button', { name: /^Debe/ }))

    await screen.findByText('No se pudo cargar el estado de cuenta.')
    expect(screen.queryByRole('columnheader', { name: /Debe/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Compra #10')).not.toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — columnas de la tabla', () => {
  const columnas = () => screen.getAllByRole('columnheader').filter((th) => th.textContent !== 'Acciones')

  it('las siete columnas de datos son ordenables y Acciones no', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')

    expect(columnas().map((th) => th.textContent)).toEqual(['Fecha', 'Tipo', 'Comprobante', 'Detalle', 'Debe', 'Haber', 'Saldo'])
    for (const th of columnas()) expect(within(th).getByRole('button')).toBeInTheDocument()
    expect(within(screen.getByRole('columnheader', { name: 'Acciones' })).queryByRole('button')).not.toBeInTheDocument()
  })

  it('un importe positivo va en Debe y uno negativo en Haber sin signo', async () => {
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente')
        ? Promise.resolve(
            paginaFixture({
              items: [
                movimientoFixture({ importe: 300, saldoResultante: 200 }),
                movimientoFixture({ idMovimiento: 2, tipo: 'Pago', importe: -80, saldoResultante: 120, comprobante: 'Pago #7' }),
              ],
              total: 2,
            }),
          )
        : undefined,
    )
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Pago #7')

    const celdas = (texto: string) => within(filaDe(texto)).getAllByRole('cell').map((td) => td.textContent)
    expect(celdas('Compra #10').slice(4, 7)).toEqual(['$ 300,00', '', '$ 200,00'])
    expect(celdas('Pago #7').slice(4, 7)).toEqual(['', '$ 80,00', '$ 120,00'])
  })

  const filasConDestino = [
    movimientoFixture({ comprobante: 'FC-A 1', idComprobanteCompra: 10 }),
    movimientoFixture({ idMovimiento: 2, tipo: 'Pago', comprobante: 'Pago #7', idComprobanteCompra: 10, idGasto: 7 }),
    movimientoFixture({ idMovimiento: 3, tipo: 'Redondeo', comprobante: 'Sin destino', idComprobanteCompra: null }),
  ]
  const mockearDestinos = () =>
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente') ? Promise.resolve(paginaFixture({ items: filasConDestino, total: 3 })) : undefined,
    )

  it('el comprobante abre el pago o la compra en una pestaña nueva, y sin ninguno no es un enlace', async () => {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearDestinos()
    renderPantalla(1, { proveedor: proveedorFixture() })

    const compra = await screen.findByRole('link', { name: 'FC-A 1' })
    expect(compra).toHaveAttribute('href', '/compras/10')
    expect(compra).toHaveAttribute('target', '_blank')
    const pago = screen.getByRole('link', { name: 'Pago #7' })
    expect(pago).toHaveAttribute('href', '/pagos?id=7')
    expect(pago).toHaveAttribute('target', '_blank')
    expect(screen.queryByRole('link', { name: 'Sin destino' })).not.toBeInTheDocument()
  })

  it('un Supervisor no tiene enlace al pago, que es de Admin', async () => {
    mockearDestinos()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByRole('link', { name: 'FC-A 1' })
    expect(screen.queryByRole('link', { name: 'Pago #7' })).not.toBeInTheDocument()
    expect(screen.getByText('Pago #7')).toBeInTheDocument()
  })

  it('marca la compra pendiente y el pago sin aplicar con su aviso', async () => {
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente')
        ? Promise.resolve(
            paginaFixture({
              items: [
                movimientoFixture({ saldoPendienteDeLaCompra: 120, pagoParcialDeLaCompra: true }),
                movimientoFixture({ idMovimiento: 2, tipo: 'Pago', comprobante: 'Pago #7', disponibleDelPago: 50 }),
              ],
              total: 2,
            }),
          )
        : undefined,
    )
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Pago #7')

    expect(within(filaDe('Compra #10')).getByRole('img', { name: 'Pago parcial · falta $ 120,00' })).toBeInTheDocument()
    expect(within(filaDe('Pago #7')).getByRole('img', { name: 'Sin aplicar · $ 50,00' })).toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — pastillas de tipo', () => {
  const TIPOS = ['Compra', 'Pago', 'Nota de crédito', 'Ajuste', 'Redondeo']
  const tiposDe = (ruta: string) => new URL(ruta, 'http://ways.test').searchParams.getAll('tipos')
  const pastilla = (nombre: string) =>
    within(screen.getByRole('group', { name: 'Filtrar por tipo' })).getByRole('button', { name: nombre })

  it('arrancan todas encendidas y sin `tipos`; apagar una pide las demás desde la página 1', async () => {
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente')
        ? Promise.resolve(paginaFixture({ total: 50, pagina: ruta.includes('pagina=2') ? 2 : 1 }))
        : undefined,
    )
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Página 1 de 2')
    for (const nombre of TIPOS) expect(pastilla(nombre)).toHaveAttribute('aria-pressed', 'true')
    expect(tiposDe(llamadasAlLibro().at(-1)!)).toEqual([])
    await usuario.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Página 2 de 2')

    await usuario.click(pastilla('Pago'))

    expect(pastilla('Pago')).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(tiposDe(llamadasAlLibro().at(-1)!)).toEqual(['compra', 'notaDeCredito', 'ajuste', 'redondeo']))
    expect(llamadasAlLibro().at(-1)).toContain('pagina=1')
  })

  it('con todas apagadas muestra la lista vacía sin pedir nada, y al encender una vuelve a pedir', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    for (const nombre of TIPOS.slice(0, 4)) await usuario.click(pastilla(nombre))
    await screen.findByText('Compra #10')
    const antes = llamadasAlLibro().length

    await usuario.click(pastilla('Redondeo'))

    expect(screen.queryByText('Compra #10')).not.toBeInTheDocument()
    expect(screen.getByText('No hay movimientos.')).toBeInTheDocument()
    expect(screen.getByText('Página 1 de 1')).toBeInTheDocument()
    expect(screen.getByText('$ 500,00')).toBeInTheDocument()
    expect(llamadasAlLibro()).toHaveLength(antes)

    await usuario.click(pastilla('Compra'))
    await waitFor(() => expect(tiposDe(llamadasAlLibro().at(-1)!)).toEqual(['compra']))
  })

  it('tras un ajuste con todas apagadas se relee el saldo y la lista sigue vacía', async () => {
    let registrado = false
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente')
        ? Promise.resolve(paginaFixture(registrado ? { header: { idProveedor: 1, saldo: 650 } } : {}))
        : undefined,
    )
    apiPostMock.mockImplementation(() => {
      registrado = true
      return Promise.resolve(movimientoFixture({ tipo: 'Ajuste', importe: 150 }))
    })
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    for (const nombre of TIPOS) await usuario.click(pastilla(nombre))

    await usuario.click(screen.getByRole('button', { name: 'Ajuste manual' }))
    await usuario.type(screen.getByLabelText('Importe'), '150')
    await usuario.type(screen.getByLabelText('Motivo'), 'motivo válido')
    await usuario.click(screen.getByRole('button', { name: 'Registrar ajuste' }))

    expect(await screen.findByText('$ 650,00')).toBeInTheDocument()
    expect(screen.queryByText('Compra #10')).not.toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — encabezado', () => {
  const condiciones = [{ id: 1, codigo: 'RI', nombre: 'Responsable inscripto' }]
  const mockearCondiciones = () =>
    mockearRutasBase((ruta) => (ruta === '/catalogos-fiscales/condiciones-fiscales' ? Promise.resolve(condiciones) : undefined))

  it('muestra la razón social como título, con el CUIT y la condición fiscal', async () => {
    mockearCondiciones()
    renderPantalla(1, { proveedor: proveedorFixture({ cuit: '30-70897654-3' }) })

    expect(await screen.findByRole('heading', { level: 1, name: 'Proveedor Uno SA' })).toBeInTheDocument()
    expect(await screen.findByText('CUIT 30-70897654-3 · Responsable inscripto')).toBeInTheDocument()
  })

  it('sin CUIT muestra solo la condición fiscal', async () => {
    mockearCondiciones()
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect(await screen.findByText('Responsable inscripto')).toBeInTheDocument()
    expect(screen.queryByText(/CUIT/)).not.toBeInTheDocument()
  })

  it.each([
    [500, '$ 500,00', 'warning'],
    [-500, '−$ 500,00', 'info'],
    [0, '$ 0,00', 'success'],
  ])('la caja de un saldo %s se pinta según su signo', async (saldo, texto, color) => {
    mockearRutasBase((ruta) =>
      ruta.includes('/cuenta-corriente')
        ? Promise.resolve(paginaFixture({ header: { idProveedor: 1, saldo }, items: [] }))
        : undefined,
    )
    renderPantalla(1, { proveedor: proveedorFixture() })

    expect((await screen.findByText(texto)).parentElement).toHaveClass(`bg-${color}-subtle`, `text-${color}-emphasis`)
  })
})

describe('CuentaCorrienteDeProveedor — Pagar desde el encabezado', () => {
  const compra = { id: 10, numeroExterno: 'FC-A 1', fechaComprobante: '2026-08-01', saldoPendiente: 120 }
  const medio = { id: 1, nombre: 'Efectivo', activo: true, orden: 1, comportamiento: 'Efectivo', requiereReferencia: false }

  function mockearPago(
    libro: () => Promise<unknown> = () => Promise.resolve(paginaFixture()),
    compras: unknown[] = [compra],
  ) {
    usuarioActual = usuarioFixture({ rolId: ROL.Admin, rol: 'Admin' })
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/compras?')) return Promise.resolve({ items: compras, total: compras.length, pagina: 1, tamanio: 200 })
      if (ruta === '/empresas') return Promise.resolve([{ id: 1, razonSocial: 'Empresa Demo' }])
      if (ruta === '/catalogos/medios-pago') return Promise.resolve([medio])
      if (ruta === '/catalogos/areas') return Promise.resolve([{ id: 3, nombre: 'General', activo: true, orden: 1 }])
      if (ruta === '/proveedores/opciones') {
        return Promise.resolve([{ id: 1, razonSocial: 'Proveedor Uno SA', nombreFantasia: null }])
      }
      if (ruta.startsWith('/personal')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
      if (ruta.includes('/cuenta-corriente')) return libro()
      return undefined
    })
    apiPostMock.mockResolvedValue({ id: 9 })
  }

  async function abrir(usuario: ReturnType<typeof userEvent.setup>) {
    await usuario.click(await screen.findByRole('button', { name: 'Pagar' }))
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo pago' })
    await within(dialogo).findByRole('option', { name: 'Efectivo' })
    return dialogo
  }

  async function pagar(usuario: ReturnType<typeof userEvent.setup>) {
    const dialogo = await abrir(usuario)
    await usuario.selectOptions(within(dialogo).getByLabelText('Medio de la línea 1'), 'Efectivo')
    await usuario.type(within(dialogo).getByLabelText('Importe de la línea 1'), '120')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Registrar pago' }))
  }

  it('un Supervisor no ve el botón', async () => {
    mockearRutasBase()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await screen.findByText('$ 500,00')
    expect(screen.queryByRole('button', { name: 'Pagar' })).not.toBeInTheDocument()
  })

  it.each([
    [0, 'No le debés nada'],
    [-10, 'Tiene saldo a favor'],
  ])('con saldo %s queda deshabilitado con su motivo y no abre nada', async (saldo, motivo) => {
    mockearPago(() => Promise.resolve(paginaFixture({ header: { idProveedor: 1, saldo }, items: [] })))
    renderPantalla(1, { proveedor: proveedorFixture() })

    const boton = await screen.findByRole('button', { name: 'Pagar' })
    expect(boton).toHaveAttribute('aria-disabled', 'true')
    expect(boton).toHaveAttribute('title', motivo)
    await userEvent.click(boton)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('abre el alta de pago con este proveedor y sus compras pendientes', async () => {
    mockearPago()
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })

    const dialogo = await abrir(usuario)

    expect(within(dialogo).getByLabelText('Categoría')).toHaveValue('Proveedor')
    expect(within(dialogo).getByLabelText('Proveedor')).toHaveValue('1')
    expect(await within(dialogo).findByRole('checkbox', { name: 'Aplicar a la compra FC-A 1' })).toBeInTheDocument()
  })

  it('una deuda sin compras pendientes se paga, relee el libro y deja el foco en el botón', async () => {
    mockearPago(undefined, [])
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await pagar(usuario)

    await toastDeExito('Pago registrado.')
    expect(apiPostMock).toHaveBeenCalledWith(
      '/pagos/administracion',
      expect.objectContaining({ categoria: 'Proveedor', idProveedor: 1, concepto: 'Pago a Proveedor Uno SA' }),
    )
    await waitFor(() => expect(llamadasAlLibro()).toHaveLength(2))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pagar' })).toHaveFocus())
  })

  it('un pago con resultado incierto cierra el modal, avisa, relee el libro y no deja reenviarlo', async () => {
    mockearPago(undefined, [])
    apiPostMock.mockRejectedValue(new Error('caído'))
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await pagar(usuario)

    expect(await screen.findByText('No se pudo confirmar el resultado: verificá el listado antes de reintentar.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(llamadasAlLibro()).toHaveLength(2))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pagar' })).not.toHaveAttribute('aria-disabled'))
    const reabierto = await abrir(usuario)
    expect(within(reabierto).getByLabelText('Importe de la línea 1')).toHaveValue('')
    expect(apiPostMock).toHaveBeenCalledTimes(1)
  })

  it('mientras se relee el saldo no se puede volver a pagar ni ajustar', async () => {
    let lecturas = 0
    let resolver: (v: PaginaDeEstadoDeCuentaDeProveedor) => void = () => {}
    mockearPago(() => {
      lecturas += 1
      return lecturas === 1 ? Promise.resolve(paginaFixture()) : new Promise((r) => (resolver = r))
    })
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })

    await pagar(usuario)
    await toastDeExito('Pago registrado.')

    expect(screen.getByRole('button', { name: 'Pagar' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeDisabled()

    await act(async () => resolver(paginaFixture()))
    expect(screen.getByRole('button', { name: 'Pagar' })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeEnabled()
  })
})

describe('CuentaCorrienteDeProveedor — campos del ajuste manual', () => {
  const dosPuntos = [puntoVentaFixture(), puntoVentaFixture({ id: 8, nombre: 'Local Norte' })]
  const mockearDosPuntos = () =>
    mockearRutasBase((ruta) => (ruta === '/puntos-venta' ? Promise.resolve(dosPuntos) : undefined))

  async function abrir(idPuntoVentaDeSesion: number | null = null) {
    renderPantalla(1, { proveedor: proveedorFixture() }, idPuntoVentaDeSesion)
    await screen.findByText('$ 500,00')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'Ajuste manual' }))
    return screen.findByRole('dialog', { name: 'Ajuste manual' })
  }

  async function completarYRegistrar(dialogo: HTMLElement, motivo = 'motivo válido') {
    await userEvent.type(within(dialogo).getByLabelText('Importe'), '10')
    await userEvent.type(within(dialogo).getByLabelText('Motivo'), motivo)
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Registrar ajuste' }))
  }

  it('muestra la razón social, la fecha de hoy y el punto de venta de la sesión', async () => {
    mockearDosPuntos()
    const dialogo = await abrir(8)

    expect(within(dialogo).getByText('Proveedor Uno SA')).toBeInTheDocument()
    expect(within(dialogo).getByLabelText('Fecha')).toHaveValue(hoyEnTexto())
    expect(within(dialogo).getByLabelText('Punto de venta')).toHaveValue('8')
  })

  it('el panel muestra el saldo actual y cómo queda con el signo del importe', async () => {
    mockearRutasBase()
    const dialogo = await abrir()
    const actual = () => within(dialogo).getByText('Saldo actual').parentElement
    const queda = () => within(dialogo).getByText('Queda').parentElement

    expect(actual()).toHaveTextContent('$ 500,00 a pagar')
    expect(queda()).toHaveTextContent('$ 500,00 a pagar')

    await userEvent.type(within(dialogo).getByLabelText('Importe'), '-700,50')
    expect(queda()).toHaveTextContent('$ 200,50 a favor')
    expect(actual()).toHaveTextContent('$ 500,00 a pagar')
  })

  it('una fecha anterior viaja en el cuerpo, y el punto como decimal sigue valiendo', async () => {
    mockearRutasBase()
    apiPostMock.mockResolvedValue(movimientoFixture({ tipo: 'Ajuste', importe: 12.5 }))
    const dialogo = await abrir()
    await userEvent.type(within(dialogo).getByLabelText('Importe'), '12.5')
    await userEvent.clear(within(dialogo).getByLabelText('Fecha'))
    await userEvent.type(within(dialogo).getByLabelText('Fecha'), '03/02/2026')
    await userEvent.type(within(dialogo).getByLabelText('Motivo'), 'motivo válido')
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith('/proveedores/1/cuenta-corriente/ajustes', {
        idPuntoVenta: 7,
        importe: 12.5,
        detalle: 'motivo válido',
        fecha: '2026-02-03',
      }),
    )
  })

  it('una fecha futura no se registra', async () => {
    mockearRutasBase()
    const dialogo = await abrir()
    await userEvent.clear(within(dialogo).getByLabelText('Fecha'))
    await userEvent.type(within(dialogo).getByLabelText('Fecha'), '01/01/2999')
    await completarYRegistrar(dialogo)

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('Elegí una fecha de hoy o anterior.')
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('un motivo corto muestra el mínimo dentro del modal', async () => {
    mockearRutasBase()
    const dialogo = await abrir()
    await completarYRegistrar(dialogo, 'abc')

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('Contá el motivo del ajuste (al menos 5 caracteres).')
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('el rechazo del servidor se muestra dentro del modal, que sigue abierto, sin releer el libro', async () => {
    mockearRutasBase()
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'ajuste_fecha_futura', 'La fecha del ajuste no puede ser futura.'))
    const dialogo = await abrir()
    await completarYRegistrar(dialogo)

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('La fecha del ajuste no puede ser futura.')
    expect(llamadasAlLibro()).toHaveLength(1)
  })

  it('un rechazo con una lectura del libro en vuelo la vuelve a pedir', async () => {
    let lecturas = 0
    mockearRutasBase((ruta) => {
      if (!ruta.includes('/cuenta-corriente')) return undefined
      lecturas += 1
      if (lecturas === 2) return new Promise(() => {})
      return Promise.resolve(paginaFixture())
    })
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'x', 'rechazado'))
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('$ 500,00')
    await userEvent.click(screen.getByRole('button', { name: /^Fecha/ }))
    expect(screen.getByText('Actualizando…')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Ajuste manual' }))
    await completarYRegistrar(await screen.findByRole('dialog', { name: 'Ajuste manual' }))

    await waitFor(() => expect(screen.queryByText('Actualizando…')).not.toBeInTheDocument())
    expect(lecturas).toBe(3)
  })
})

describe('CuentaCorrienteDeProveedor — después de escribir', () => {
  const TIPOS = ['Compra', 'Pago', 'Nota de crédito', 'Ajuste', 'Redondeo']

  /** La primera lectura del libro responde y la relectura posterior a la escritura queda en manos del test. */
  function mockearConRelecturaPendiente(rolId: number = ROL.Supervisor) {
    usuarioActual = usuarioFixture({ rolId })
    const relectura: { resolver: (v: PaginaDeEstadoDeCuentaDeProveedor) => void } = { resolver: () => {} }
    let registrado = false
    const filas = { items: [movimientoFixture({ saldoPendienteDeLaCompra: 120 })] }
    mockearRutasBase((ruta) => {
      if (!ruta.includes('/cuenta-corriente')) return undefined
      return registrado ? new Promise((r) => (relectura.resolver = r)) : Promise.resolve(paginaFixture(filas))
    })
    apiPostMock.mockImplementation(() => {
      registrado = true
      return Promise.resolve(movimientoFixture({ tipo: 'Ajuste', importe: 150 }))
    })
    return { relectura, nueva: paginaFixture({ ...filas, header: { idProveedor: 1, saldo: 650 } }) }
  }

  async function registrarUnAjuste(usuario: ReturnType<typeof userEvent.setup>) {
    await usuario.click(await screen.findByRole('button', { name: 'Ajuste manual' }))
    await usuario.type(screen.getByLabelText('Importe'), '150')
    await usuario.type(screen.getByLabelText('Motivo'), 'motivo válido')
    await usuario.click(screen.getByRole('button', { name: 'Registrar ajuste' }))
    await toastDeExito('Ajuste registrado: $ 150,00.')
  }

  it('apagar todas las pastillas no descarta la relectura en vuelo ni habilita sobre el saldo viejo', async () => {
    const { relectura, nueva } = mockearConRelecturaPendiente(ROL.Admin)
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    await registrarUnAjuste(usuario)

    const pastillas = within(screen.getByRole('group', { name: 'Filtrar por tipo' }))
    for (const nombre of TIPOS) await usuario.click(pastillas.getByRole('button', { name: nombre }))

    expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Pagar' })).toHaveAttribute('aria-disabled', 'true')

    // La relectura que quedó en vuelo es la última pedida antes de apagar la última pastilla.
    await act(async () => relectura.resolver(nueva))

    expect(screen.getByText('$ 650,00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ajuste manual' })).toBeEnabled()
    expect(screen.queryByText('Compra #10')).not.toBeInTheDocument()
  })

  it('el Pagar de una fila queda deshabilitado mientras se relee', async () => {
    const { relectura, nueva } = mockearConRelecturaPendiente(ROL.Admin)
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    await registrarUnAjuste(usuario)

    expect(screen.getByRole('button', { name: 'Pagar Compra #10' })).toBeDisabled()

    await act(async () => relectura.resolver(nueva))
    expect(screen.getByRole('button', { name: 'Pagar Compra #10' })).toBeEnabled()
  })

  // jsdom no implementa la regla de focus-fixup: acá se la simula sacando el foco en el instante en que React deshabilita
  // el botón. No prueba el comportamiento de un navegador real.
  it('tras un ajuste el foco vuelve a "Ajuste manual" cuando termina la relectura', async () => {
    const { relectura, nueva } = mockearConRelecturaPendiente()
    const usuario = userEvent.setup()
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    const boton = screen.getByRole('button', { name: 'Ajuste manual' })
    await waitFor(() => expect(boton).toBeEnabled())
    const ponerAtributo = boton.setAttribute.bind(boton)
    vi.spyOn(boton, 'setAttribute').mockImplementation((nombre, valor) => {
      ponerAtributo(nombre, valor)
      if (nombre !== 'disabled') return
      document.body.tabIndex = -1
      document.body.focus()
      document.body.removeAttribute('tabindex')
    })

    await registrarUnAjuste(usuario)

    expect(boton).toBeDisabled()
    expect(document.body).toHaveFocus()

    await act(async () => relectura.resolver(nueva))

    expect(boton).toHaveFocus()
  })
})

describe('CuentaCorrienteDeProveedor — cambio de proveedor en la ruta', () => {
  it('no muestra los datos del proveedor anterior mientras carga el nuevo', async () => {
    mockearRutasBase((ruta) => {
      if (ruta === '/proveedores/1') return Promise.resolve(proveedorFixture({ cuit: '30-70897654-3' }))
      if (ruta === '/proveedores/2') return new Promise(() => {})
      return undefined
    })
    render(
      <MemoryRouter initialEntries={['/proveedores/1/cuenta-corriente']}>
        <Link to="/proveedores/2/cuenta-corriente">Ir al otro</Link>
        <Routes>
          <Route path="/proveedores/:id/cuenta-corriente" element={<CuentaCorrienteDeProveedor />} />
        </Routes>
      </MemoryRouter>,
    )
    await screen.findByText('CUIT 30-70897654-3')

    await userEvent.click(screen.getByRole('link', { name: 'Ir al otro' }))

    expect(screen.queryByText('CUIT 30-70897654-3')).not.toBeInTheDocument()
    expect(screen.queryByText('Proveedor Uno SA')).not.toBeInTheDocument()
  })
})

describe('CuentaCorrienteDeProveedor — la medianoche con el ajuste abierto', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('la fecha que quedó en pantalla se manda cuando ya dejó de ser hoy', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 7, 10, 23, 59))
    mockearRutasBase()
    apiPostMock.mockResolvedValue(movimientoFixture({ tipo: 'Ajuste', importe: 10 }))
    renderPantalla(1, { proveedor: proveedorFixture() })
    await screen.findByText('Compra #10')
    await userEvent.click(screen.getByRole('button', { name: 'Ajuste manual' }))
    await userEvent.type(screen.getByLabelText('Importe'), '10')
    await userEvent.type(screen.getByLabelText('Motivo'), 'motivo válido')

    vi.setSystemTime(new Date(2026, 7, 11, 0, 1))
    await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith(
        '/proveedores/1/cuenta-corriente/ajustes',
        expect.objectContaining({ fecha: '2026-08-10' }),
      ),
    )
  })
})
