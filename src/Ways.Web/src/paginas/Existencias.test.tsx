import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { Toaster } from '../toasts/Toaster'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Existencias } from './Existencias'
import { RutaProtegida } from '../auth/RutaProtegida'
import { ROL } from '../api/tipos'
import type { ArticuloListado, Existencias as ExistenciasRespuesta, FilaExistencia, MinimosDeStock, PuntoVentaListado, SucursalListado, Rotacion, UsuarioAutenticado } from '../api/tipos'

const apiGetMock = vi.fn()
const apiPutMock = vi.fn()
const apiDescargarMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: vi.fn(),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown])),
    delete: vi.fn(),
    descargar: (...args: unknown[]) => apiDescargarMock(...(args as [string])),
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

// Judgment-day round A (FINDING 2): el default es Admin porque la mayoría de los tests de este
// archivo ejercitan las acciones de escritura (Editar/Guardar/agregar fila), gateadas por
// `puedeEscribir` — mismo criterio que `CompraEditor.test.tsx`. Los tests de rol (`describe`
// "role gating") sobrescriben `usuarioActual` explícitamente cuando necesitan otro rol.
function usuarioFixture(sobrescribir: Partial<UsuarioAutenticado> = {}): UsuarioAutenticado {
  return {
    id: 9,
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

const sucursalCentro: SucursalListado = {
  id: 20,
  idTenant: 1,
  idEmpresa: 1,
  nombre: 'Sucursal Centro',
  razonSocialEmpresa: 'Empresa Demo',
  cantidadPuntosVenta: 1,
}

const sucursalNorte: SucursalListado = { ...sucursalCentro, id: 21, nombre: 'Sucursal Norte' }

const puntoVentaCentro: PuntoVentaListado = {
  id: 10,
  idTenant: 1,
  idEmpresa: 1,
  nombre: 'PV Centro',
  idSucursal: 20,
  nombreSucursal: 'Sucursal Centro',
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

const puntoVentaNorte: PuntoVentaListado = {
  id: 11,
  idTenant: 1,
  idEmpresa: 1,
  nombre: 'PV Norte',
  idSucursal: 21,
  nombreSucursal: 'Sucursal Norte',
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

function filaFixture(sobrescribir: Partial<FilaExistencia> = {}): FilaExistencia {
  return {
    idArticulo: 100,
    nombre: 'Yerba mate 1kg',
    cantidad: 42.5,
    minimo: null,
    reposicion: null,
    estado: 'SinMinimo',
    esCompuesto: false,
    alcanzaPara: null,
    ...sobrescribir,
  }
}

function existenciasFixture(filas: FilaExistencia[] = [filaFixture()], idPuntoVenta = 10): ExistenciasRespuesta {
  return { idSucursal: idPuntoVenta, nombreSucursal: 'Sucursal central', filas }
}

// stage-13-stock-inteligente, Slice 7 (tarea 7.6): feed de `minimoSugerido` — vacío por default
// (todas las filas de existencias muestran `—` en Sugerido), sobrescrito puntualmente por los tests
// de la columna.
function rotacionFixture(filas: Rotacion['filas'] = [], idPuntoVenta = 10): Rotacion {
  return { idSucursal: idPuntoVenta, nombreSucursal: 'Sucursal central', hoy: '2026-08-14', diasDeRotacion: 30, diasCoberturaObjetivo: 7, zonaHoraria: 'America/Argentina/Buenos_Aires', filas }
}

function minimosFixture(sobrescribir: Partial<MinimosDeStock> = {}): MinimosDeStock {
  return { idPuntoVenta: 10, idArticulo: 1, cantidad: 12, minimo: 5, reposicion: null, estado: 'Bajo', ...sobrescribir }
}

function articuloFixture(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 50,
    codigoInterno: 'ART-50',
    nombre: 'Arroz largo fino 1kg',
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
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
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

function renderExistencias() {
  return render(<Existencias />, { wrapper: ({ children }) => (
      <MemoryRouter>
        {children}
        <Toaster />
      </MemoryRouter>
    ) })
}

/** Monta detrás del mismo gate de rol que `App.tsx` usa para `/reportes/existencias`
 * (`Politicas.LecturaDeReportes`). */
function renderExistenciasProtegido() {
  return render(
    <MemoryRouter initialEntries={['/reportes/existencias']}>
      <Routes>
        <Route
          path="/reportes/existencias"
          element={
            <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
              <Existencias />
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
    if (ruta === '/puntos-venta') return Promise.resolve([puntoVentaCentro, puntoVentaNorte])
    if (ruta === '/sucursales') return Promise.resolve([sucursalCentro, sucursalNorte])
    const propia = sobrescribir?.(ruta)
    if (propia) return propia
    if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture())
    if (ruta.startsWith('/reportes/stock/rotacion?')) return Promise.resolve(rotacionFixture())
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

/** Una descarga fallida se avisa con un toast de error, nunca con un banner. */
async function toastDeErrorDeDescarga(texto: string) {
  const aviso = await screen.findByText(texto)
  expect(aviso.closest('.ws-toaster [role="alert"]')).not.toBeNull()
  expect(document.body.querySelector('.alert-danger')).toBeNull()
  expect(screen.getAllByText(texto)).toHaveLength(1)
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPutMock.mockReset()
  apiDescargarMock.mockReset()
  apiDescargarMock.mockResolvedValue(undefined)
  usuarioActual = usuarioFixture()
})

describe('Existencias — reporte (stage-11-exportacion-reportes, Slice 9 — web)', () => {
  it('arranca con la primera sucursal cargada', async () => {
    mockearRutasBase()
    renderExistencias()

    await screen.findByLabelText('Sucursal')
    expect(screen.getByLabelText('Sucursal')).toHaveValue('20')
  })

  it('sin stock cargado muestra un estado vacío, no un re-query', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture([]))
      return undefined
    })
    renderExistencias()

    expect(await screen.findByText('No hay stock cargado para esta sucursal.')).toBeInTheDocument()
    const llamadas = apiGetMock.mock.calls.filter((call: unknown[]) => (call[0] as string).startsWith('/reportes/stock/existencias?'))
    expect(llamadas).toHaveLength(1)
  })

  it('renderiza las filas devueltas por el backend, sin idArticulo faltante en la consulta', async () => {
    const filaUno = filaFixture({ idArticulo: 1, nombre: 'Aceite de girasol 900ml', cantidad: 12 })
    const filaDos = filaFixture({ idArticulo: 2, nombre: 'Fideos guiseros 500g', cantidad: 87.5 })
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture([filaUno, filaDos]))
      return undefined
    })
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    const filas = screen.getAllByRole('row').slice(1) // sin la fila de encabezado
    expect(within(filas[0]).getByText('Aceite de girasol 900ml')).toBeInTheDocument()
    expect(within(filas[0]).getByText('12')).toBeInTheDocument()
    expect(within(filas[1]).getByText('Fideos guiseros 500g')).toBeInTheDocument()
    expect(within(filas[1]).getByText('87,5')).toBeInTheDocument()

    const llamada = apiGetMock.mock.calls.find((call: unknown[]) => (call[0] as string).startsWith('/reportes/stock/existencias?'))!
    expect(llamada[0] as string).not.toContain('idArticulo')
  })

  it('cambiar la sucursal dispara una nueva consulta con el idSucursal elegido', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    apiGetMock.mockClear()
    mockearRutasBase()
    await usuario.selectOptions(screen.getByLabelText('Sucursal'), '21')

    await waitFor(() => {
      const llamadas = apiGetMock.mock.calls.filter((call: unknown[]) => (call[0] as string).startsWith('/reportes/stock/existencias?'))
      expect(llamadas.some((call: unknown[]) => (call[0] as string).includes('idSucursal=21'))).toBe(true)
    })
  })

  it('el botón de descarga apunta a /reportes/stock/existencias/export con el idSucursal elegido', async () => {
    mockearRutasBase()
    apiDescargarMock.mockRejectedValueOnce(new Error('no se pudo descargar'))
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    await usuario.click(screen.getByRole('button', { name: 'Descargar' }))

    await toastDeErrorDeDescarga('No se pudo descargar el archivo.')
    expect(apiDescargarMock.mock.calls[0][0]).toMatch(/^\/reportes\/stock\/existencias\/export\?idSucursal=20/)
  })

  it('una respuesta desactualizada nunca pisa la más reciente (generación)', async () => {
    let resolverPrimera: (valor: ExistenciasRespuesta) => void = () => {}
    const primera = new Promise<ExistenciasRespuesta>((resolve) => {
      resolverPrimera = resolve
    })
    let cantidadDeLlamadas = 0

    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) {
        cantidadDeLlamadas += 1
        if (cantidadDeLlamadas === 1) return primera
        return Promise.resolve(existenciasFixture([filaFixture({ idArticulo: 999, nombre: 'segunda-respuesta' })]))
      }
      return undefined
    })

    const usuario = userEvent.setup()
    renderExistencias()
    await screen.findByLabelText('Sucursal')

    await usuario.selectOptions(screen.getByLabelText('Sucursal'), '21')
    expect(await screen.findByText('segunda-respuesta')).toBeInTheDocument()

    // El flush del microtask va DENTRO de act: un waitFor solo pasaría en su primer tick,
    // antes de que el .then stale aterrice, y saldría verde sin probar nada.
    await act(async () => {
      resolverPrimera(existenciasFixture([filaFixture({ idArticulo: 1, nombre: 'primera-respuesta-vieja' })]))
      await primera
    })
    expect(screen.queryByText('primera-respuesta-vieja')).not.toBeInTheDocument()
    expect(screen.getByText('segunda-respuesta')).toBeInTheDocument()
  })
})

describe('Existencias — orden por columna', () => {
  it('ordena por cantidad como número (900 antes que 1.500) y por Sugerido con el mapa de rotación', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) {
        return Promise.resolve(
          existenciasFixture([
            filaFixture({ idArticulo: 1, nombre: 'Arroz', cantidad: 1500 }),
            filaFixture({ idArticulo: 2, nombre: 'Fideos', cantidad: 900 }),
          ]),
        )
      }
      if (ruta.startsWith('/reportes/stock/rotacion?')) {
        return Promise.resolve(
          rotacionFixture([
            { idArticulo: 1, articulo: 'Arroz', consumoEnVentana: 1, consumoDiarioPromedio: 1, minimoSugerido: 20 },
            { idArticulo: 2, articulo: 'Fideos', consumoEnVentana: 1, consumoDiarioPromedio: 1, minimoSugerido: 5 },
          ]),
        )
      }
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Arroz')
    await waitFor(() => expect(screen.getAllByRole('row')[1]).toHaveTextContent('20'))
    const nombres = () => screen.getAllByRole('row').slice(1).map((f) => within(f).getAllByRole('cell')[1].textContent)
    expect(nombres()).toEqual(['Arroz', 'Fideos'])

    await usuario.click(screen.getByRole('button', { name: /Cantidad/ }))
    expect(nombres()).toEqual(['Fideos', 'Arroz'])
    expect(screen.getByRole('columnheader', { name: /Cantidad/ })).toHaveAttribute('aria-sort', 'ascending')

    await usuario.click(screen.getByRole('button', { name: /Sugerido/ }))
    expect(nombres()).toEqual(['Fideos', 'Arroz'])
    await usuario.click(screen.getByRole('button', { name: /Sugerido/ }))
    expect(nombres()).toEqual(['Arroz', 'Fideos'])
    expect(screen.getByRole('columnheader', { name: /Sugerido/ })).toHaveAttribute('aria-sort', 'descending')
  })
})

describe('Existencias — columna Sugerido (stage-13-stock-inteligente, Slice 7)', () => {
  it('un artículo presente en /rotacion muestra su minimoSugerido; uno ausente muestra "—", nunca "0"', async () => {
    const filaConRotacion = filaFixture({ idArticulo: 1, nombre: 'Aceite de girasol 900ml', cantidad: 12 })
    // Judgment-day slice 7 juez B (ronda 1, WARNING): SEGUNDA fila presente en /rotacion, con
    // idArticulo y minimoSugerido DISTINTOS de la primera — con un solo par en el fixture, mutar
    // la clave del map a "siempre rotacion.filas[0].idArticulo" es indistinguible del fold correcto
    // (un solo par no expone el swap de clave). Con dos pares, el mutante pisa ambas entradas bajo
    // la clave 1, así que la búsqueda por idArticulo 3 falla y la de idArticulo 1 muestra 15 en vez
    // de 7.
    const filaOtraConRotacion = filaFixture({ idArticulo: 3, nombre: 'Detergente 750ml', cantidad: 20 })
    const filaSinRotacion = filaFixture({ idArticulo: 2, nombre: 'Fideos guiseros 500g', cantidad: 87.5 })
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) {
        return Promise.resolve(existenciasFixture([filaConRotacion, filaOtraConRotacion, filaSinRotacion]))
      }
      if (ruta.startsWith('/reportes/stock/rotacion?')) {
        return Promise.resolve(
          rotacionFixture([
            { idArticulo: 1, articulo: 'Aceite de girasol 900ml', consumoEnVentana: 30, consumoDiarioPromedio: 1, minimoSugerido: 7 },
            { idArticulo: 3, articulo: 'Detergente 750ml', consumoEnVentana: 45, consumoDiarioPromedio: 1.5, minimoSugerido: 15 },
          ]),
        )
      }
      return undefined
    })
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    const filas = screen.getAllByRole('row').slice(1) // sin la fila de encabezado
    // Columnas: Artículo/Nombre/Cantidad/Mínimo/Reposición/Estado/Sugerido/Acciones — índice 6
    // (0-based) es Sugerido. Indexado por celda, no por texto: Mínimo y Reposición también
    // renderizan "—" en estas filas (ambos null en filaFixture), así que un `getByText('—')` sin
    // ámbito de columna sería ambiguo.
    const sugeridoAceite = within(filas[0]).getAllByRole('cell')[6]
    const sugeridoDetergente = within(filas[1]).getAllByRole('cell')[6]
    const sugeridoFideos = within(filas[2]).getAllByRole('cell')[6]
    // task 7.11: idArticulo 1 y 3 están en el mapa de rotación ⇒ muestran su propio minimoSugerido
    // (7 y 15, distintos entre sí); idArticulo 2 está AUSENTE ⇒ "—", nunca "0" — la ausencia es la
    // respuesta honesta (design decisión 14).
    expect(sugeridoAceite).toHaveTextContent('7')
    expect(sugeridoDetergente).toHaveTextContent('15')
    expect(sugeridoFideos).toHaveTextContent('—')
  })

  it('si /rotacion falla, la columna Sugerido degrada a "—" en toda la grilla sin romper el reporte', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/rotacion?')) return Promise.reject(new Error('boom'))
      return undefined
    })
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    expect(screen.queryByText('No se pudieron cargar las existencias.')).not.toBeInTheDocument()
    const fila = screen.getAllByRole('row')[1]
    const sugerido = within(fila).getAllByRole('cell')[6]
    expect(sugerido).toHaveTextContent('—')
  })
})

describe('Existencias — editor de mínimos y reposición (stage-13-stock-inteligente, Slice 3)', () => {
  function dosFilasFixture() {
    return [
      filaFixture({ idArticulo: 1, nombre: 'Aceite de girasol 900ml', cantidad: 12 }),
      filaFixture({ idArticulo: 2, nombre: 'Fideos guiseros 500g', cantidad: 87.5 }),
    ]
  }

  it('guardar aplica la respuesta autoritativa del PUT sin volver a pedir el reporte (decisión 16)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    apiPutMock.mockResolvedValue(minimosFixture({ idArticulo: 1, cantidad: 12, minimo: 5, reposicion: 20, estado: 'Bajo' }))
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    apiGetMock.mockClear()

    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0])
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')
    await usuario.type(screen.getByLabelText('Reposición de Aceite de girasol 900ml'), '20')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('Bajo')).toBeInTheDocument()
    expect(apiPutMock).toHaveBeenCalledWith('/stock/minimos', { idPuntoVenta: 10, idArticulo: 1, minimo: 5, reposicion: 20 })
    // Ningún GET nuevo desde que se limpió el mock — la fila se aplica desde el RETURNING del
    // propio PUT, nunca desde un refetch del reporte.
    expect(apiGetMock).not.toHaveBeenCalled()
  })

  it('una lectura desactualizada que llega recién después de guardar no pisa el valor recién guardado (regla 7)', async () => {
    let resolverNorte: (valor: ExistenciasRespuesta) => void = () => {}
    const norte = new Promise<ExistenciasRespuesta>((resolve) => {
      resolverNorte = resolve
    })
    let llamadasCentro = 0

    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?idSucursal=21')) return norte
      if (ruta.startsWith('/reportes/stock/existencias?idSucursal=20')) {
        llamadasCentro += 1
        return Promise.resolve(existenciasFixture(dosFilasFixture(), 10))
      }
      return undefined
    })
    apiPutMock.mockResolvedValue(minimosFixture({ idArticulo: 1, cantidad: 12, minimo: 5, reposicion: null, estado: 'Bajo' }))

    const usuario = userEvent.setup()
    renderExistencias()
    await screen.findByText('Aceite de girasol 900ml')

    // Cambia a Norte (queda pendiente) y vuelve a Centro (resuelve de nuevo, rápido) — deja una
    // generación intermedia obsoleta que todavía no aterrizó.
    await usuario.selectOptions(screen.getByLabelText('Sucursal'), '21')
    await usuario.selectOptions(screen.getByLabelText('Sucursal'), '20')
    await screen.findByText('Aceite de girasol 900ml')
    expect(llamadasCentro).toBe(2)

    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0])
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findByText('Bajo')

    // La lectura obsoleta de Norte llega RECIÉN ahora. El flush del microtask va DENTRO de act:
    // un waitFor solo pasaría en su primer tick, antes de que el .then stale aterrice, y saldría
    // verde sin probar nada (mutation-proof-tests regla 7).
    await act(async () => {
      resolverNorte(existenciasFixture([filaFixture({ idArticulo: 1, nombre: 'Aceite de girasol 900ml', cantidad: 999 })], 11))
      await norte
    })

    expect(screen.getByText('Bajo')).toBeInTheDocument()
    expect(screen.queryByText('999')).not.toBeInTheDocument()
  })

  it('doble click en Guardar manda un solo PUT; abrir la fila B queda bloqueado mientras la fila A se guarda (mutation target 3.6)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    let resolverPut: (valor: MinimosDeStock) => void = () => {}
    apiPutMock.mockImplementation(
      () =>
        new Promise<MinimosDeStock>((resolve) => {
          resolverPut = resolve
        }),
    )
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0])
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')

    const botonGuardar = screen.getByRole('button', { name: 'Guardar' })
    // Doble click rápido — mismo criterio que CompraEditor.test.tsx: el guard de reentrancia de
    // primera línea evita un segundo PUT.
    await usuario.click(botonGuardar)
    await usuario.click(botonGuardar)
    expect(apiPutMock).toHaveBeenCalledTimes(1)

    resolverPut(minimosFixture({ idArticulo: 1, cantidad: 12, minimo: 5, reposicion: null, estado: 'Bajo' }))
    await screen.findByText('Bajo')
  })

  it('abrir la fila B queda bloqueado en el MISMO tick que se dispara el guardado de la fila A — el guard sobrevive al re-render del `disabled` (mutation target 3.6)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    apiPutMock.mockImplementation(() => new Promise<MinimosDeStock>(() => {})) // nunca resuelve — no importa para este test
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0]) // abre A
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')

    const botonGuardar = screen.getByRole('button', { name: 'Guardar' })
    const botonEditarFilaB = screen.getByRole('button', { name: 'Editar' }) // solo B: A ya muestra Guardar/Cancelar

    // Ambos clicks se despachan DENTRO del mismo `act`, sin ningún `await` (ni render) entre
    // medio: el atributo `disabled` de B TODAVÍA no refleja `guardando`, así que solo un guard
    // síncrono (el ref) puede bloquear esta carrera — `react-async-state` regla 9: "un doble
    // click en el mismo tick vence al re-render del atributo `disabled`". Probar esto con clicks
    // AWAITED (userEvent) no ejercitaría el guard removido por la mutación: para entonces el
    // atributo `disabled` ya haría el trabajo por su cuenta.
    act(() => {
      fireEvent.click(botonGuardar)
      fireEvent.click(botonEditarFilaB)
    })

    expect(apiPutMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('Mínimo de Fideos guiseros 500g')).not.toBeInTheDocument()
  })

  it('dos clicks en Guardar en el MISMO tick mandan un solo PUT — el guard de reentrancia de `guardarFila` sobrevive al re-render del `disabled` (judgment-day round 2, FINDING 3)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    apiPutMock.mockImplementation(() => new Promise<MinimosDeStock>(() => {})) // nunca resuelve — no importa para este test
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0])
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')

    const botonGuardar = screen.getByRole('button', { name: 'Guardar' })
    // Mismo patrón del mutation target 3.6 ("abrir la fila B..."): dos `fireEvent.click` dentro de
    // UN solo `act()`, sin `await` (ni render) entre medio — el atributo `disabled` de Guardar
    // TODAVÍA no reflejó `guardando` cuando se despacha el segundo click, así que solo el guard
    // síncrono de primera línea de `guardarFila` (no el atributo, que un `userEvent.click` awaited
    // no-opea sobre un botón ya disabled) puede evitar el segundo PUT.
    act(() => {
      fireEvent.click(botonGuardar)
      fireEvent.click(botonGuardar)
    })

    expect(apiPutMock).toHaveBeenCalledTimes(1)
  })

  it('reposición menor que el mínimo deshabilita Guardar con un aviso, sin llegar a mandar el PUT', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0])
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '10')
    await usuario.type(screen.getByLabelText('Reposición de Aceite de girasol 900ml'), '5')

    expect(await screen.findByText('La reposición no puede ser menor que el mínimo.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('mientras una fila guarda, TODA la ventana queda attribute-disabled — no solo la fila en edición (decisión 15 / tarea 3.5)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    let resolverPut: (valor: MinimosDeStock) => void = () => {}
    apiPutMock.mockImplementation(
      () =>
        new Promise<MinimosDeStock>((resolve) => {
          resolverPut = resolve
        }),
    )
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')
    expect(screen.getByLabelText('Buscar artículo para agregar')).toBeInTheDocument()

    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0]) // abre A
    // Judgment-day ronda final A (residual del FINDING 1 CRITICAL): apenas hay una fila en
    // edición el picker de alta DESAPARECE del DOM — la ausencia supersede al chequeo de
    // `disabled` que este test hacía antes del fix estructural (no hace falta que haya un PUT
    // en vuelo todavía, alcanza con `filaEnEdicion !== null`).
    expect(screen.queryByLabelText('Buscar artículo para agregar')).not.toBeInTheDocument()

    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    // El PUT de la fila A quedó en vuelo (nunca resuelto todavía) — TODA superficie gobernada por
    // `guardando` tiene que quedar attribute-disabled, no solo la fila que se está guardando
    // (react-async-state regla 10: el mismo patrón de bloqueo se replica en cada superficie
    // hermana de la ventana). El picker de alta ya no forma parte de esa superficie: sigue
    // ausente por `filaEnEdicion`, no por `disabled`.
    expect(screen.getByRole('button', { name: 'Editar' })).toBeDisabled() // única "Editar" visible: fila B
    expect(screen.getByLabelText('Sucursal')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descargar' })).toBeDisabled()
    expect(screen.queryByLabelText('Buscar artículo para agregar')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardando…' })).toBeDisabled() // el propio Guardar en vuelo

    resolverPut(minimosFixture({ idArticulo: 1, cantidad: 12, minimo: 5, reposicion: null, estado: 'Bajo' }))
    await screen.findByText('Bajo')

    expect(screen.getAllByRole('button', { name: 'Editar' })[0]).not.toBeDisabled()
    expect(screen.getByLabelText('Sucursal')).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descargar' })).not.toBeDisabled()
    expect(screen.getByLabelText('Buscar artículo para agregar')).toBeInTheDocument() // reaparece al cerrar la edición
  })

  it('guardar la fila A y después editar y guardar la fila B aplica la respuesta a B — el `finally` token-gated reabre la ventana (tarea 3.5/3.10)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(dosFilasFixture()))
      return undefined
    })
    apiPutMock
      .mockResolvedValueOnce(minimosFixture({ idArticulo: 1, cantidad: 12, minimo: 5, reposicion: null, estado: 'Bajo' }))
      .mockResolvedValueOnce(minimosFixture({ idArticulo: 2, cantidad: 87.5, minimo: 10, reposicion: null, estado: 'Bajo' }))
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Aceite de girasol 900ml')

    // Guarda la fila A (idArticulo 1) de punta a punta.
    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[0])
    await usuario.type(screen.getByLabelText('Mínimo de Aceite de girasol 900ml'), '5')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findAllByText('Bajo') // A ya resolvió — si el `finally` quedara colgado, esto nunca abriría B

    // Ahora edita y guarda la fila B (idArticulo 2) — la SEGUNDA fila, no la primera: si el updater
    // aplicara siempre a la primera fila (o si la ventana siguiera bloqueada por un `finally` sin
    // `setGuardando(null)`), este segundo guardado fallaría o pisaría la fila equivocada.
    await usuario.click(screen.getAllByRole('button', { name: 'Editar' })[1]) // fila B — A ya volvió a mostrar "Editar" tras guardar
    await usuario.type(screen.getByLabelText('Mínimo de Fideos guiseros 500g'), '10')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(2))
    expect(apiPutMock).toHaveBeenNthCalledWith(2, '/stock/minimos', { idPuntoVenta: 10, idArticulo: 2, minimo: 10, reposicion: null })

    const filas = await screen.findAllByRole('row')
    const filaB = within(filas[2]) // [0] encabezado, [1] fila A, [2] fila B
    expect(filaB.getByText('Bajo')).toBeInTheDocument()
    expect(filaB.getByText('10')).toBeInTheDocument()
  })

  it('el indicador "Buscando…" del picker de alta desaparece si el término vuelve a quedar corto antes de que la búsqueda resuelva', async () => {
    mockearRutasBase()
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    const buscador = screen.getByLabelText('Buscar artículo para agregar')

    await usuario.type(buscador, 'ye')
    expect(screen.getByText('Buscando…')).toBeInTheDocument()

    await usuario.type(buscador, '{Backspace}') // vuelve a 1 carácter, antes de que resuelva el debounce de 300ms
    expect(screen.queryByText('Buscando…')).not.toBeInTheDocument()
  })

  it('cancelar una fila agregada por el picker y nunca guardada la saca de la grilla (fila fantasma, tarea 3.4)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))

    expect(await screen.findByText('Arroz largo fino 1kg')).toBeInTheDocument()
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByText('Arroz largo fino 1kg')).not.toBeInTheDocument()
  })

  it('con un orden activo, la fila agregada sin guardar queda al final y no salta a su posición ordenada', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      if (ruta.startsWith('/reportes/stock/existencias?')) {
        return Promise.resolve(
          existenciasFixture([filaFixture({ idArticulo: 1, nombre: 'Yerba mate 1kg' }), filaFixture({ idArticulo: 2, nombre: 'Zeta' })]),
        )
      }
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    await usuario.click(screen.getByRole('button', { name: /Nombre/ }))
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))

    await screen.findByLabelText('Mínimo de Arroz largo fino 1kg')
    const nombres = screen.getAllByRole('row').slice(1).map((f) => within(f).getAllByRole('cell')[1].textContent)
    expect(nombres).toEqual(['Yerba mate 1kg', 'Zeta', 'Arroz largo fino 1kg'])
  })

  it('agregar X por el picker sin guardar ni cancelar esconde el picker — no hay forma de agregar Z hasta cerrar la edición (judgment-day ronda final A, residual FINDING 1 CRITICAL)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    expect(screen.getByLabelText('Buscar artículo para agregar')).toBeInTheDocument()

    // Agrega X por el picker — se abre sola para edición, sin guardar ni cancelar.
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))
    expect(await screen.findByText('Arroz largo fino 1kg')).toBeInTheDocument()

    // Fix estructural: mientras X siga en edición sin guardar, el picker entero está AUSENTE del
    // DOM (no solo `disabled`) — no hay forma de agregar un segundo fantasma Z, que era la clase
    // de bug que dejaba el ref de slot único huérfano.
    expect(screen.queryByLabelText('Buscar artículo para agregar')).not.toBeInTheDocument()

    // Cancelar X: se remueve de la grilla y el picker reaparece.
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByText('Arroz largo fino 1kg')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Buscar artículo para agregar')).toBeInTheDocument()
  })

  it('cambiar de punto de venta sin guardar una fila agregada por el picker no deja el ref fantasma corrompiendo la grilla nueva (judgment-day round 2, FINDING 1, MAJOR fix-caused)', async () => {
    const idArticuloFantasma = articuloFixture().id // 50 — coincide a propósito con la fila PERSISTIDA de PV Norte
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      if (ruta.startsWith('/reportes/stock/existencias?idSucursal=21'))
        return Promise.resolve(existenciasFixture([filaFixture({ idArticulo: idArticuloFantasma, nombre: 'Arroz persistido en Norte' })], 11))
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture())
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))
    // Fila local sin guardar en PV Centro (idPuntoVenta 10) — `filaLocalSinGuardarRef.current := 50`.
    expect(await screen.findByText('Arroz largo fino 1kg')).toBeInTheDocument()

    // Cambia de PV SIN guardar: `cargar()` reemplaza la grilla entera con la de PV Norte, que trae
    // una fila PERSISTIDA con el MISMO idArticulo (50) que el ref fantasma todavía recuerda.
    await usuario.selectOptions(screen.getByLabelText('Sucursal'), '21')
    expect(await screen.findByText('Arroz persistido en Norte')).toBeInTheDocument()

    // Editar + Cancelar sobre esa fila PERSISTIDA: si el ref no se limpió al recargar, `cancelarEdicion`
    // la matchea por idArticulo y la borra — corrompiendo una fila real del nuevo punto de venta.
    await usuario.click(screen.getByRole('button', { name: 'Editar' }))
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByText('Arroz persistido en Norte')).toBeInTheDocument()
  })

  it('cancelar Editar sobre una fila agregada por el picker y YA GUARDADA no la borra de la grilla (judgment-day round 2, FINDING 2)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
    apiPutMock.mockResolvedValue(minimosFixture({ idArticulo: articuloFixture().id, cantidad: 0, minimo: null, reposicion: null, estado: 'SinMinimo' }))
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))
    await screen.findByText('Arroz largo fino 1kg')

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(2)) // vuelve a modo lectura tras guardar

    const filas = screen.getAllByRole('row')
    const filaArroz = within(filas.find((f) => within(f).queryByText('Arroz largo fino 1kg') !== null)!)
    await usuario.click(filaArroz.getByRole('button', { name: 'Editar' }))
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByText('Arroz largo fino 1kg')).toBeInTheDocument()
  })

  it('agregar una fila fantasma X y guardar una fila Y preexistente distinta no la huerfaniza — Cancelar todavía la saca (judgment-day round A, FINDING 1 CRITICAL)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
    apiPutMock.mockResolvedValue(minimosFixture({ idArticulo: 100, cantidad: 42.5, minimo: 5, reposicion: null, estado: 'Bajo' }))
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')

    // Agrega X (idArticulo 50, "Arroz largo fino 1kg") por el picker — fila fantasma, se abre sola
    // para edición: `filaLocalSinGuardarRef.current := 50`.
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))
    expect(await screen.findByText('Arroz largo fino 1kg')).toBeInTheDocument()

    // Con X todavía en edición (y sin guardar), abre Y — la fila PREEXISTENTE "Yerba mate 1kg"
    // (idArticulo 100) — y la guarda de punta a punta. `abrirFila` no exige que ninguna otra fila
    // esté cerrada, solo que no haya un guardado en vuelo.
    await usuario.click(screen.getByRole('button', { name: 'Editar' })) // única "Editar" visible: X muestra Guardar/Cancelar
    await usuario.type(screen.getByLabelText('Mínimo de Yerba mate 1kg'), '5')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock).toHaveBeenCalledWith('/stock/minimos', { idPuntoVenta: 10, idArticulo: 100, minimo: 5, reposicion: null })
    await screen.findByText('Bajo')

    // El fantasma X NO se lo llevó el clear del success-path de Y: sigue renderizado.
    expect(screen.getByText('Arroz largo fino 1kg')).toBeInTheDocument()

    // Reabre X y Cancelar: como nunca se guardó, tiene que desaparecer de la grilla.
    const filas = screen.getAllByRole('row')
    const filaArroz = within(filas.find((f) => within(f).queryByText('Arroz largo fino 1kg') !== null)!)
    await usuario.click(filaArroz.getByRole('button', { name: 'Editar' }))
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByText('Arroz largo fino 1kg')).not.toBeInTheDocument()
  })

  it('agregar X, abrir y cancelar Y (fila persistida distinta) NO reaparece el picker con X vivo — reabrir y cancelar X sí lo reaparece (judgment-day ronda A-3, residual FINDING 1 CRITICAL, tercera variante)', async () => {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/articulos')) return Promise.resolve({ items: [articuloFixture()], total: 1, pagina: 1, tamanio: 25 })
      return undefined
    })
    const usuario = userEvent.setup()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')

    // Agrega X (idArticulo 50, "Arroz largo fino 1kg") por el picker — fila fantasma benched:
    // `filaLocalSinGuardarRef.current := 50`, `filaFantasma := 50`, `filaEnEdicion := 50`.
    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'arroz')
    await usuario.click(await screen.findByText('ART-50 — Arroz largo fino 1kg'))
    expect(await screen.findByText('Arroz largo fino 1kg')).toBeInTheDocument()
    expect(screen.queryByLabelText('Buscar artículo para agregar')).not.toBeInTheDocument()

    // Con X todavía en edición sin guardar, abre Y — la fila PREEXISTENTE "Yerba mate 1kg"
    // (idArticulo 100) — y la CANCELA (no la guarda): `abrirFila` solo chequea `guardandoRef`, así
    // que X queda benched sin tocarse. `cancelarEdicion` no matchea (100 !== 50, el ref sigue en
    // 50) y pone `filaEnEdicion := null`.
    await usuario.click(screen.getByRole('button', { name: 'Editar' })) // única "Editar" visible: X muestra Guardar/Cancelar — abre Y
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' })) // única "Cancelar" visible: Y en edición — la cancela

    // Regresión exacta de la tercera variante: `filaEnEdicion === null` ya no alcanza para mostrar
    // el picker — el fantasma X sigue vivo (`filaFantasma` todavía en 50), así que el picker tiene
    // que seguir AUSENTE del DOM.
    expect(screen.queryByLabelText('Buscar artículo para agregar')).not.toBeInTheDocument()
    expect(screen.getByText('Yerba mate 1kg')).toBeInTheDocument() // Y nunca se tocó
    expect(screen.getByText('Arroz largo fino 1kg')).toBeInTheDocument() // X sigue vivo, sin guardar

    // Reabre X y Cancelar: se remueve de la grilla, ref y estado del fantasma se limpian, y el
    // picker por fin reaparece.
    const filas = screen.getAllByRole('row')
    const filaArroz = within(filas.find((f) => within(f).queryByText('Arroz largo fino 1kg') !== null)!)
    await usuario.click(filaArroz.getByRole('button', { name: 'Editar' }))
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByText('Arroz largo fino 1kg')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Buscar artículo para agregar')).toBeInTheDocument()
  })
})

describe('Existencias — role gating (spec: A Supervisor Exports Existencias)', () => {
  it('un Supervisor llega a /reportes/existencias', async () => {
    usuarioActual = usuarioFixture({ id: 9, usuario: 'supervisor', mail: 'supervisor@ways.test', rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearRutasBase()
    renderExistenciasProtegido()

    await screen.findByText('Yerba mate 1kg')
    expect(screen.queryByText('Inicio (redirigido)')).not.toBeInTheDocument()
  })

  it('un Vendedor nunca llega a /reportes/existencias: redirige a Inicio', async () => {
    usuarioActual = usuarioFixture({ id: 4, usuario: 'vendedor', rolId: ROL.Vendedor, rol: 'Vendedor' })
    mockearRutasBase()

    renderExistenciasProtegido()

    expect(await screen.findByText('Inicio (redirigido)')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Existencias')).not.toBeInTheDocument())
  })
})

describe('Existencias — gate de escritura (judgment-day round A, FINDING 2)', () => {
  it('un Supervisor lee las columnas pero no ve ninguna acción de escritura: ni "Editar" ni el picker de alta', async () => {
    usuarioActual = usuarioFixture({ id: 9, usuario: 'supervisor', mail: 'supervisor@ways.test', rolId: ROL.Supervisor, rol: 'Supervisor' })
    mockearRutasBase()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    expect(screen.getByText('42,5')).toBeInTheDocument() // la lectura de columnas sigue intacta
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Buscar artículo para agregar')).not.toBeInTheDocument()
  })

  it('un Admin sí ve "Editar" y el picker de alta', async () => {
    usuarioActual = usuarioFixture({ id: 1, usuario: 'admin', mail: 'admin@ways.test', rolId: ROL.Admin, rol: 'Admin' })
    mockearRutasBase()
    renderExistencias()

    await screen.findByText('Yerba mate 1kg')
    expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    expect(screen.getByLabelText('Buscar artículo para agregar')).toBeInTheDocument()
  })
})

describe('Existencias — artículos compuestos', () => {
  const filas = [
    filaFixture({ idArticulo: 1, nombre: 'Arroz', cantidad: 5 }),
    filaFixture({ idArticulo: 2, nombre: 'Sándwich', cantidad: -1, esCompuesto: true, alcanzaPara: 30 }),
    filaFixture({ idArticulo: 3, nombre: 'Armado', cantidad: 0, esCompuesto: true, alcanzaPara: null }),
    filaFixture({ idArticulo: 4, nombre: 'Fideos', cantidad: 10 }),
  ]

  function mockearCompuestos() {
    mockearRutasBase((ruta) => {
      if (ruta.startsWith('/reportes/stock/existencias?')) return Promise.resolve(existenciasFixture(filas))
      if (ruta.startsWith('/reportes/stock/rotacion?')) {
        return Promise.resolve(
          rotacionFixture([{ idArticulo: 2, articulo: 'Sándwich', consumoEnVentana: 1, consumoDiarioPromedio: 1, minimoSugerido: 8 }]),
        )
      }
      if (ruta.startsWith('/articulos')) {
        return Promise.resolve({ items: [articuloFixture({ id: 2, nombre: 'Sándwich' })], total: 1, pagina: 1, tamanio: 25 })
      }
      return undefined
    })
  }

  const filaDe = (nombre: string) => screen.getByText(nombre).closest('tr') as HTMLElement

  it('muestra cuántos se arman en lugar del saldo, sin Sugerido ni edición de mínimos', async () => {
    mockearCompuestos()
    renderExistencias()
    await screen.findByText('Sándwich')

    const compuesto = within(filaDe('Sándwich')).getAllByRole('cell')
    expect(within(compuesto[2]).getByRole('button', { name: 'Alcanza para 30' })).toHaveTextContent('~30')
    expect(compuesto[2]).not.toHaveTextContent('-1')
    expect(compuesto[6]).toHaveTextContent('—')
    expect(within(filaDe('Sándwich')).queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()

    expect(within(filaDe('Armado')).getAllByRole('cell')[2]).toHaveTextContent(/^—$/)
    expect(within(filaDe('Armado')).queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()

    expect(within(filaDe('Arroz')).getAllByRole('cell')[2]).toHaveTextContent(/^5$/)
    expect(within(filaDe('Arroz')).getByRole('button', { name: 'Editar' })).toBeInTheDocument()
  })

  it('ordena por Cantidad con el número que muestra cada fila, con las vacías al final', async () => {
    mockearCompuestos()
    const usuario = userEvent.setup()
    renderExistencias()
    await screen.findByText('Sándwich')
    const nombres = () => screen.getAllByRole('row').slice(1).map((f) => within(f).getAllByRole('cell')[1].textContent)

    await usuario.click(screen.getByRole('button', { name: /^Cantidad/ }))
    expect(nombres()).toEqual(['Arroz', 'Fideos', 'Sándwich', 'Armado'])
    await usuario.click(screen.getByRole('button', { name: /^Cantidad/ }))
    expect(nombres()).toEqual(['Sándwich', 'Fideos', 'Arroz', 'Armado'])
  })

  it('elegir en el buscador un compuesto que ya está en la grilla no abre su edición', async () => {
    mockearCompuestos()
    const usuario = userEvent.setup()
    renderExistencias()
    await screen.findByText('Arroz')

    await usuario.type(screen.getByLabelText('Buscar artículo para agregar'), 'sand')
    await usuario.click(await screen.findByText('ART-50 — Sándwich'))

    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Mínimo de Sándwich')).not.toBeInTheDocument()
  })
})
