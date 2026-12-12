import 'fake-indexeddb/auto'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorDeRed } from '../api/cliente'
import type { Faltante, ListadoDeFaltantes } from '../api/faltantes'
import type { PuntoVentaListado } from '../api/tipos'
import { AuthContext } from '../auth/AuthContext'
import { ProveedorDePuntoVentaFijo } from '../puntoVenta/ProveedorDePuntoVentaFijo'
import { Toaster } from '../toasts/Toaster'
import { encolarFaltante, leerColaDeFaltantes, leerPendientesGuardados } from './faltantesOffline'
import { PantallaDeFaltantes } from './PantallaDeFaltantes'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../api/cliente', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/cliente')>()),
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}))

const SIN_RED = () => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch')))

function item(sobrescribir: Partial<Faltante> = {}): Faltante {
  return {
    id: 1,
    idLocal: 's1',
    fecha: '2026-12-01T10:00:00.000Z',
    idArticulo: 5,
    codigo: '1187',
    descripcion: 'Fernet Branca 1 L',
    observacion: null,
    cargo: 'mruiz',
    repuesto: false,
    ...sobrescribir,
  }
}

let listado: ListadoDeFaltantes

function mockearApi() {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta === '/pos/faltantes?estado=pendientes') return Promise.resolve(listado)
    if (ruta === '/pos/faltantes?estado=repuestos') {
      return Promise.resolve({ ...listado, items: [item({ idLocal: 'r', descripcion: 'Pan rallado', repuesto: true })] })
    }
    if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [{ id: 5, codigoInterno: '1187', nombre: 'Fernet Branca 1 L' }] })
    return SIN_RED()
  })
}

function renderPantalla() {
  const auth = {
    usuario: { id: 4, usuario: 'jperez', mail: '', rolId: 3, rol: '', ultimaConexion: null, idTenant: 1 },
    cargando: false,
    iniciarSesion: vi.fn(),
    cerrarSesion: vi.fn(),
    actualizarDatosDePerfil: vi.fn(),
  }
  return render(
    <AuthContext.Provider value={auth}>
      <ProveedorDePuntoVentaFijo puntoVenta={{ id: 7, nombre: 'Centro', idEmpresa: 3 } as PuntoVentaListado}>
        <PantallaDeFaltantes />
        <Toaster />
      </ProveedorDePuntoVentaFijo>
    </AuthContext.Provider>,
  )
}

function descripciones() {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((fila) => within(fila).getAllByRole('cell')[1].textContent)
}

function chip(nombre: RegExp) {
  return within(screen.getByRole('group', { name: 'Estado' })).getByRole('button', { name: nombre })
}

async function encolado() {
  await encolarFaltante({
    idLocal: 'local-1',
    idPuntoVenta: 7,
    fecha: '2026-12-02T10:00:00.000Z',
    idArticulo: null,
    codigo: null,
    descripcion: 'Leche de almendras',
    observacion: 'Sin azúcar',
    cargo: 'jperez',
    idUsuario: 9,
  })
}

beforeEach(async () => {
  await new Promise((resolve) => {
    const solicitud = indexedDB.deleteDatabase('ways-pos-offline')
    solicitud.onsuccess = resolve
    solicitud.onerror = resolve
  })
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPostMock.mockImplementation(SIN_RED)
  listado = { items: [item()], pendientes: 1, repuestos: 1 }
  mockearApi()
})

describe('PantallaDeFaltantes', () => {
  it('muestra pendientes del servidor y encolados, con sus contadores y estados', async () => {
    await encolado()
    renderPantalla()

    expect(await screen.findByText('Leche de almendras')).toBeInTheDocument()
    expect(descripciones()).toEqual(['Leche de almendrasTexto libre', 'Fernet Branca 1 L1187'])
    expect(screen.getByText('Pendiente de sincronizar')).toBeInTheDocument()
    expect(screen.getByText('Pendiente')).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(chip(/^Pendientes/)).toHaveTextContent('Pendientes 2')
    expect(chip(/^Repuestos/)).toHaveTextContent('Repuestos 1')
    expect(chip(/^Todos/)).toHaveTextContent('Todos 3')
  })

  it('todas las columnas se ordenan', async () => {
    await encolado()
    renderPantalla()
    await screen.findByText('Leche de almendras')

    const encabezados = screen.getAllByRole('columnheader')
    expect(encabezados.map((th) => th.textContent)).toEqual(['Fecha', 'Artículo', 'Observación', 'Cargó', 'Estado'])
    for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()

    await userEvent.click(within(encabezados[1]).getByRole('button'))
    expect(encabezados[1]).toHaveAttribute('aria-sort', 'ascending')
    expect(descripciones()).toEqual(['Fernet Branca 1 L1187', 'Leche de almendrasTexto libre'])
  })

  it('"Repuestos" no muestra lo encolado', async () => {
    await encolado()
    renderPantalla()
    await screen.findByText('Leche de almendras')

    await userEvent.click(chip(/^Repuestos/))

    expect(await screen.findByText('Pan rallado')).toBeInTheDocument()
    expect(screen.queryByText('Leche de almendras')).not.toBeInTheDocument()
  })

  it('sin red usa la copia de pendientes', async () => {
    const { unmount } = renderPantalla()
    await screen.findByText('Fernet Branca 1 L')
    unmount()
    apiGetMock.mockImplementation(SIN_RED)

    renderPantalla()

    expect(await screen.findByText('Fernet Branca 1 L')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('sin red ni copia avisa en lugar de decir "Sin faltantes"', async () => {
    apiGetMock.mockImplementation(SIN_RED)
    renderPantalla()

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los faltantes.')
    expect(screen.queryByText('Sin faltantes')).not.toBeInTheDocument()
  })

  it('sin red ni copia no muestra ningún contador, ni siquiera con algo en cola', async () => {
    await encolado()
    apiGetMock.mockImplementation(SIN_RED)
    renderPantalla()

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los faltantes.')
    for (const nombre of ['Pendientes', 'Repuestos', 'Todos']) {
      expect(chip(new RegExp(`^${nombre}`)).textContent?.trim()).toBe(nombre)
    }
  })

  it('lo registrado por un usuario se envía con su id aunque haya otro en sesión', async () => {
    apiPostMock.mockResolvedValue(undefined)
    await encolado()
    renderPantalla()

    await waitFor(() => expect(apiPostMock).toHaveBeenCalled())
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({ idLocal: 'local-1', idUsuario: 9 })
    // El envío sigue después del POST: sin esperarlo, su copia de pendientes se escribe en la base del test siguiente.
    await waitFor(async () => expect(await leerColaDeFaltantes(7)).toEqual([]))
    await waitFor(() => expect(screen.queryByText('Pendiente de sincronizar')).not.toBeInTheDocument())
  })

  it('una carga que otro filtro ya reemplazó no escribe la copia', async () => {
    let responder: (respuesta: ListadoDeFaltantes) => void = () => {}
    const normal = apiGetMock.getMockImplementation()!
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/faltantes?estado=pendientes') return new Promise((resolver) => (responder = resolver))
      return normal(ruta)
    })
    renderPantalla()
    await waitFor(() => expect(apiGetMock).toHaveBeenCalled())

    await userEvent.click(chip(/^Repuestos/))
    await screen.findByText('Pan rallado')
    await act(async () => {
      responder(listado)
      await new Promise((resolver) => setTimeout(resolver, 50))
    })

    expect(await leerPendientesGuardados(7)).toBeNull()
  })

  it('sin nada para mostrar dice "Sin faltantes"', async () => {
    listado = { items: [], pendientes: 0, repuestos: 0 }
    renderPantalla()
    expect(await screen.findByText('Sin faltantes')).toBeInTheDocument()
  })

  it('envía la cola al abrir y de nuevo cuando vuelve la conexión', async () => {
    await encolado()
    renderPantalla()
    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    apiPostMock.mockResolvedValue(undefined)

    act(() => {
      window.dispatchEvent(new Event('online'))
    })

    await waitFor(async () => expect(await leerColaDeFaltantes(7)).toEqual([]))
    await waitFor(() => expect(screen.queryByText('Pendiente de sincronizar')).not.toBeInTheDocument())
  })
})

describe('Registrar faltante (modal)', () => {
  async function abrir() {
    renderPantalla()
    await screen.findByText('Fernet Branca 1 L')
    await userEvent.click(screen.getByRole('button', { name: 'Registrar faltante' }))
    return screen.getByRole('dialog', { name: 'Registrar faltante' })
  }

  it('un artículo se registra con su id y la observación, y avisa', async () => {
    apiPostMock.mockResolvedValue(undefined)
    const dialogo = await abrir()
    const confirmar = within(dialogo).getByRole('button', { name: 'Registrar faltante' })
    expect(confirmar).toBeDisabled()

    await userEvent.type(within(dialogo).getByLabelText('Artículo'), 'fer')
    await userEvent.click(await within(dialogo).findByRole('button', { name: /1187/ }))
    expect(within(dialogo).getByText('Pendiente')).toBeInTheDocument()
    await userEvent.type(within(dialogo).getByLabelText('Observación'), ' Pidió dos ')
    await userEvent.click(confirmar)

    expect(await screen.findByText('Faltante registrado.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledWith(
      '/pos/faltantes',
      { idLocal: expect.any(String), idArticulo: 5, observacion: 'Pidió dos', fecha: expect.any(String), idUsuario: 4 },
      undefined,
      expect.any(AbortSignal),
    )
  })

  it('sin resultados se carga como texto libre y sin red queda guardado', async () => {
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/pos/faltantes?estado=pendientes') return Promise.resolve(listado)
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [] })
      return SIN_RED()
    })
    const dialogo = await abrir()

    await userEvent.type(within(dialogo).getByLabelText('Artículo'), 'leche de almendras')
    expect(await within(dialogo).findByText('Sin resultados')).toBeInTheDocument()
    await userEvent.click(within(dialogo).getByRole('button', { name: /como texto libre/ }))
    expect(within(dialogo).getByLabelText('Descripción')).toHaveValue('Leche de almendras')
    expect(within(dialogo).getByText('Texto libre')).toBeInTheDocument()
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Registrar faltante' }))

    expect(await screen.findByText('Faltante guardado. Se envía al sincronizar.')).toBeInTheDocument()
    expect(await screen.findByText('Pendiente de sincronizar')).toBeInTheDocument()
    expect((await leerColaDeFaltantes(7)).map((f) => f.descripcion)).toEqual(['Leche de almendras'])
  })

  it('dos envíos en el mismo tick encolan un solo faltante', async () => {
    const dialogo = await abrir()
    await userEvent.type(within(dialogo).getByLabelText('Artículo'), 'hielo')
    await userEvent.click(within(dialogo).getByRole('button', { name: /como texto libre/ }))
    const confirmar = within(dialogo).getByRole('button', { name: 'Registrar faltante' })

    act(() => {
      confirmar.click()
      confirmar.click()
    })

    await screen.findByText('Faltante guardado. Se envía al sincronizar.')
    expect(await leerColaDeFaltantes(7)).toHaveLength(1)
  })
})
