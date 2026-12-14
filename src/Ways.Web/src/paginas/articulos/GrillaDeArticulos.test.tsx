import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GrillaDeArticulos } from './GrillaDeArticulos'
import { ErrorApi } from '../../api/cliente'
import type { FamiliaListado, FilaDeGrillaDeArticulos, PaginaDeGrillaDeArticulos, ProveedorListado } from '../../api/tipos'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('../../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...args),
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

function filaFixture(sobrescribir: Partial<FilaDeGrillaDeArticulos> = {}): FilaDeGrillaDeArticulos {
  return {
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    id: 1,
    codigoInterno: 'A0001',
    nombre: 'Articulo Uno',
    precio: 100,
    costoNominal: 60,
    idProveedorHabitual: null,
    proveedor: null,
    activo: true,
    idFamilia: null,
    familia: null,
    stock: 0,
    ...sobrescribir,
  }
}

function paginaFixture(
  items: FilaDeGrillaDeArticulos[],
  sobrescribir: Partial<PaginaDeGrillaDeArticulos> = {},
): PaginaDeGrillaDeArticulos {
  return { items, total: items.length, pagina: 1, tamanio: 25, nombreListaPrecio: 'General', ...sobrescribir }
}

function proveedorFixture(sobrescribir: Partial<ProveedorListado> = {}): ProveedorListado {
  return {
    id: 1,
    razonSocial: 'Alfa SA',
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

const proveedorAlfa = proveedorFixture({ id: 1, razonSocial: 'Alfa SA' })
const proveedorZeta = proveedorFixture({ id: 2, razonSocial: 'Zeta SA' })

function mockearRutas(respuesta: PaginaDeGrillaDeArticulos | (() => Promise<PaginaDeGrillaDeArticulos>)) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (ruta.startsWith('/articulos/grilla')) return typeof respuesta === 'function' ? respuesta() : Promise.resolve(respuesta)
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

function familiaFixture(sobrescribir: Partial<FamiliaListado> = {}): FamiliaListado {
  return { id: 5, nombre: 'Gaseosas', activo: true, cantidadArticulos: 2, ...sobrescribir }
}

type PropsDeTest = {
  proveedores: ProveedorListado[]
  familias: FamiliaListado[]
  onRutaDeExportacion: (ruta: string) => void
  ocupado: boolean
  pedidoDeRefresco: number
  onEliminar: (fila: FilaDeGrillaDeArticulos) => void
  onReactivar: (fila: FilaDeGrillaDeArticulos, disparador: HTMLElement) => void
}

function propsPorDefecto(sobrescribir: Partial<PropsDeTest> = {}): PropsDeTest {
  return {
    proveedores: [proveedorAlfa, proveedorZeta],
    familias: [familiaFixture({ id: 5, nombre: 'Gaseosas' }), familiaFixture({ id: 6, nombre: 'Lácteos' })],
    onRutaDeExportacion: vi.fn(),
    ocupado: false,
    pedidoDeRefresco: 0,
    onEliminar: vi.fn(),
    onReactivar: vi.fn(),
    ...sobrescribir,
  }
}

function renderGrilla(sobrescribir: Partial<PropsDeTest> = {}) {
  const props = propsPorDefecto(sobrescribir)
  const resultado = render(
    <MemoryRouter>
      <GrillaDeArticulos {...props} />
    </MemoryRouter>,
  )
  return {
    ...resultado,
    rerenderCon(cambios: Partial<PropsDeTest>) {
      const nuevasProps = { ...props, ...cambios }
      resultado.rerender(
        <MemoryRouter>
          <GrillaDeArticulos {...nuevasProps} />
        </MemoryRouter>,
      )
    },
  }
}

function parametrosDe(consulta: string): URLSearchParams {
  return new URLSearchParams(consulta.split('?')[1])
}

function ultimaQuery(): string {
  const llamadas = apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/articulos/grilla'))
  return llamadas.at(-1)?.[0] as string
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
})

describe('GrillaDeArticulos — columnas', () => {
  const TITULOS = ['Código', 'Nombre', 'Familia', 'Proveedor', 'Costo', 'Precio', 'Stock', 'Estado', 'Acciones']

  it('las columnas van en el orden pedido y sin Disponibilidad, Área, Categoría ni Marca', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    const titulos = within(screen.getAllByRole('row')[0])
      .getAllByRole('columnheader')
      .map((c) => c.textContent)
    expect(titulos).toEqual(TITULOS)
  })

  // mutation-proof-tests regla 6: dos filas con valores DISTINTOS en cada columna.
  it('renderiza cada columna de dato desde su propio campo, en cada fila', async () => {
    const filaUno = filaFixture({
      id: 1,
      codigoInterno: 'A0001',
      nombre: 'Articulo Uno',
      familia: 'Gaseosas',
      idFamilia: 5,
      proveedor: 'Alfa SA',
      costoNominal: 61.5,
      precio: 100,
      stock: 48,
      activo: true,
    })
    const filaDos = filaFixture({
      id: 2,
      codigoInterno: 'A0002',
      nombre: 'Articulo Dos',
      familia: null,
      proveedor: null,
      costoNominal: 120,
      precio: 250.5,
      stock: 1234.5,
      activo: false,
    })
    mockearRutas(paginaFixture([filaUno, filaDos]))
    renderGrilla()

    await screen.findByText('Articulo Uno')
    const celdasDe = (nombre: string) => {
      const fila = screen.getByText(nombre).closest('tr')
      if (!fila) throw new Error('No se encontró la fila')
      return within(fila).getAllByRole('cell')
    }

    const uno = celdasDe('Articulo Uno')
    expect(uno.slice(0, 8).map((c) => c.textContent)).toEqual(['A0001', 'Articulo Uno', 'Gaseosas', 'Alfa SA', '$ 61,50', '$ 100,00', '48', 'Activo'])

    const dos = celdasDe('Articulo Dos')
    expect(dos.slice(0, 8).map((c) => c.textContent)).toEqual(['A0002', 'Articulo Dos', '—', '—', '$ 120,00', '$ 250,50', '1.234,500', 'Inactivo'])
  })

  it('costo null se muestra "—" (rol que no ve costos) y precio null también', async () => {
    mockearRutas(paginaFixture([filaFixture({ costoNominal: null, precio: null, proveedor: 'Alfa SA' })]))
    renderGrilla()
    const fila = (await screen.findByText('Articulo Uno')).closest('tr')
    if (!fila) throw new Error('No se encontró la fila')

    const celdas = within(fila).getAllByRole('cell')
    expect(celdas[4]).toHaveTextContent('—')
    expect(celdas[5]).toHaveTextContent('—')
  })

  it('el stock negativo va en color de peligro y seminegrita, el cero atenuado, el positivo sin estilo', async () => {
    mockearRutas(
      paginaFixture([
        filaFixture({ id: 1, nombre: 'Debe unidades', stock: -4.25 }),
        filaFixture({ id: 2, nombre: 'Agotado', stock: 0 }),
        filaFixture({ id: 3, nombre: 'Abundante', stock: 12 }),
      ]),
    )
    renderGrilla()
    await screen.findByText('Debe unidades')
    const stockDe = (nombre: string) => within(screen.getByText(nombre).closest('tr') as HTMLElement).getAllByRole('cell')[6]

    expect(stockDe('Debe unidades')).toHaveTextContent('-4,250')
    expect(stockDe('Debe unidades')).toHaveClass('text-danger', 'fw-semibold')
    expect(stockDe('Agotado')).toHaveTextContent('0')
    expect(stockDe('Agotado')).toHaveClass('text-body-secondary')
    expect(stockDe('Agotado')).not.toHaveClass('text-danger')
    expect(stockDe('Abundante')).toHaveTextContent('12')
    expect(stockDe('Abundante')).not.toHaveClass('text-danger', 'text-body-secondary')
  })

  it('la familia ausente se muestra "—" atenuada y la presente no', async () => {
    mockearRutas(
      paginaFixture([filaFixture({ id: 1, nombre: 'Con familia', familia: 'Gaseosas' }), filaFixture({ id: 2, nombre: 'Artículo huérfano', familia: null })]),
    )
    renderGrilla()
    await screen.findByText('Con familia')
    const familiaDe = (nombre: string) => within(screen.getByText(nombre).closest('tr') as HTMLElement).getAllByRole('cell')[2]

    expect(familiaDe('Con familia')).not.toHaveClass('text-body-secondary')
    expect(familiaDe('Artículo huérfano')).toHaveClass('text-body-secondary')
  })

  it('las columnas numéricas van alineadas a la derecha con cifras tabulares', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    const fila = (await screen.findByText('Articulo Uno')).closest('tr') as HTMLElement
    const celdas = within(fila).getAllByRole('cell')

    for (const posicion of [4, 5, 6]) {
      expect(celdas[posicion]).toHaveClass('text-end')
      expect(celdas[posicion]).toHaveStyle({ fontVariantNumeric: 'tabular-nums' })
    }
    expect(celdas[2]).not.toHaveClass('text-end')
  })

  // Una fila de una sola línea: el texto largo se corta con puntos suspensivos y el valor completo queda en `title`.
  it('las celdas de texto son de una línea con el valor completo en title, y la tabla es de layout fijo', async () => {
    const nombreLargo = 'Gaseosa cola sabor original botella retornable de dos litros y cuarto'
    mockearRutas(
      paginaFixture([filaFixture({ nombre: nombreLargo, codigoInterno: 'A00012345', familia: 'Gaseosas de la marca', proveedor: 'Distribuidora del Oeste SRL' })]),
    )
    const { container } = renderGrilla()
    const fila = (await screen.findByText(nombreLargo)).closest('tr') as HTMLElement
    const celdas = within(fila).getAllByRole('cell')

    expect(container.querySelector('table')).toHaveStyle({ tableLayout: 'fixed' })
    expect(celdas[0]).toHaveAttribute('title', 'A00012345')
    expect(celdas[1]).toHaveAttribute('title', nombreLargo)
    expect(celdas[2]).toHaveAttribute('title', 'Gaseosas de la marca')
    expect(celdas[3]).toHaveAttribute('title', 'Distribuidora del Oeste SRL')
    for (const posicion of [0, 1, 2, 3]) expect(celdas[posicion]).toHaveClass('text-truncate')
    for (const posicion of [4, 5, 6, 7]) expect(celdas[posicion]).toHaveClass('text-nowrap')
  })

  it('los anchos fijos de las columnas salen del colgroup y Nombre no tiene ancho', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    const { container } = renderGrilla()
    await screen.findByText('Articulo Uno')

    const anchos = [...container.querySelectorAll('colgroup col')].map((c) => (c as HTMLElement).style.width)
    expect(anchos).toEqual(['146px', '', '13%', '12%', '115px', '120px', '120px', '115px', '130px'])
  })

  it('el estado es una insignia', async () => {
    mockearRutas(paginaFixture([filaFixture({ id: 1, nombre: 'Uno', activo: true }), filaFixture({ id: 2, nombre: 'Dos', activo: false })]))
    renderGrilla()
    await screen.findByText('Uno')

    expect(screen.getByText('Activo')).toHaveClass('badge', 'text-bg-success')
    expect(screen.getByText('Inactivo')).toHaveClass('badge', 'text-bg-secondary')
  })

  it('la fila del estado vacío abarca todas las columnas de la tabla', async () => {
    mockearRutas(paginaFixture([]))
    renderGrilla()

    const celda = (await screen.findByText('Todavía no hay artículos.')).closest('td')
    const filaDeTitulos = screen.getAllByRole('row')[0]

    expect(celda).toHaveAttribute('colspan', String(within(filaDeTitulos).getAllByRole('columnheader').length))
  })

  it('con los filtros de arranque y sin artículos dice que todavía no hay y no ofrece limpiar filtros', async () => {
    mockearRutas(paginaFixture([]))
    renderGrilla()

    expect(await screen.findByText('Todavía no hay artículos.')).toBeInTheDocument()
    expect(screen.queryByText('No hay artículos que coincidan con los filtros.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).not.toBeInTheDocument()
  })

  it('con un filtro aplicado y sin resultados dice que no coinciden y "Limpiar filtros" vuelve a Activos', async () => {
    mockearRutas(paginaFixture([]))
    renderGrilla()
    await screen.findByText('Todavía no hay artículos.')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    expect(await screen.findByText('No hay artículos que coincidan con los filtros.')).toBeInTheDocument()
    expect(screen.queryByText('Todavía no hay artículos.')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))

    expect(await screen.findByText('Todavía no hay artículos.')).toBeInTheDocument()
    expect(screen.getByLabelText('Filtrar por estado')).toHaveValue('true')
    expect(ultimaQuery()).toContain('activo=true')
  })

  it('la fila de filtros guía con placeholders visibles y el código va atenuado', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    const fila = (await screen.findByText('Articulo Uno')).closest('tr')
    if (!fila) throw new Error('No se encontró la fila')

    expect(screen.getByLabelText('Filtrar por código o código de barras')).toHaveAttribute('placeholder', 'Código')
    expect(screen.getByLabelText('Filtrar por nombre')).toHaveAttribute('placeholder', 'Nombre')
    expect(within(fila).getByText('Articulo Uno')).toHaveClass('fw-semibold')
    expect(within(fila).getByText('A0001')).toHaveClass('text-body-secondary')
  })

  it('no hay filtro de precio ni leyendas explicativas', async () => {
    mockearRutas(paginaFixture([filaFixture({ precio: null })], { nombreListaPrecio: null }))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(screen.queryByLabelText('Precio desde')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Precio hasta')).not.toBeInTheDocument()
    expect(screen.queryByText(/lista de precio/i)).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /^Precio/ })).toHaveTextContent('Precio')
  })

  it('el link Editar apunta a /articulos/edit/{id}, sin importar los filtros', async () => {
    mockearRutas(paginaFixture([filaFixture({ id: 7 })]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    const editar = screen.getByRole('link', { name: 'Editar Articulo Uno' })
    expect(editar).toHaveAttribute('href', '/articulos/edit/7')
    expect(editar).toHaveAttribute('title', 'Editar')
  })

  it('con ocupado, Editar y Dar de baja quedan inertes', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla({ ocupado: true })
    await screen.findByText('Articulo Uno')
    expect(screen.getByRole('link', { name: /^Editar/ })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: /^Dar de baja/ })).toBeDisabled()
  })

  it('Duplicar se ve pero está deshabilitado: no tiene handler y no llama a nada', async () => {
    const onEliminar = vi.fn()
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla({ onEliminar })
    await screen.findByText('Articulo Uno')
    const duplicar = screen.getByRole('button', { name: 'Duplicar Articulo Uno' })
    const llamadasAntes = apiGetMock.mock.calls.length

    expect(duplicar).toBeDisabled()
    expect(duplicar).toHaveAttribute('aria-disabled', 'true')
    expect(duplicar).toHaveAttribute('title', 'Duplicar')
    await userEvent.click(duplicar)
    fireEvent.click(duplicar)

    expect(onEliminar).not.toHaveBeenCalled()
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(apiGetMock.mock.calls.length).toBe(llamadasAntes)
  })

  it('click en Dar de baja invoca onEliminar con la fila completa y el botón pulsado', async () => {
    const onEliminar = vi.fn()
    mockearRutas(paginaFixture([filaFixture({ id: 3, nombre: 'Articulo Tres' })]))
    renderGrilla({ onEliminar })
    await screen.findByText('Articulo Tres')
    const boton = screen.getByRole('button', { name: 'Dar de baja Articulo Tres' })

    expect(boton).toHaveAttribute('title', 'Dar de baja')
    await userEvent.click(boton)

    expect(onEliminar).toHaveBeenCalledWith(expect.objectContaining({ id: 3, nombre: 'Articulo Tres' }), boton)
  })

  it('un artículo inactivo ofrece Reactivar en lugar de Dar de baja, y uno activo no ofrece Reactivar', async () => {
    mockearRutas(paginaFixture([filaFixture({ id: 1, nombre: 'Activo Uno', activo: true }), filaFixture({ id: 2, nombre: 'Inactivo Dos', activo: false })]))
    renderGrilla()
    await screen.findByText('Inactivo Dos')

    expect(screen.queryByRole('button', { name: 'Dar de baja Inactivo Dos' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reactivar Inactivo Dos' })).toHaveAttribute('title', 'Reactivar')
    expect(screen.queryByRole('button', { name: 'Reactivar Activo Uno' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dar de baja Activo Uno' })).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /^Editar/ })).toHaveLength(2)
  })

  it('click en Reactivar invoca onReactivar con la fila y el botón pulsado, sin confirmación', async () => {
    const onReactivar = vi.fn()
    mockearRutas(paginaFixture([filaFixture({ id: 5, nombre: 'Inactivo Cinco', activo: false })]))
    renderGrilla({ onReactivar })
    await screen.findByText('Inactivo Cinco')
    const boton = screen.getByRole('button', { name: 'Reactivar Inactivo Cinco' })

    await userEvent.click(boton)

    expect(onReactivar).toHaveBeenCalledWith(expect.objectContaining({ id: 5, nombre: 'Inactivo Cinco' }), boton)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con ocupado, Reactivar queda inerte', async () => {
    mockearRutas(paginaFixture([filaFixture({ activo: false })]))
    renderGrilla({ ocupado: true })
    await screen.findByText('Articulo Uno')

    expect(screen.getByRole('button', { name: /^Reactivar/ })).toBeDisabled()
  })
})

describe('GrillaDeArticulos — filtros de texto (debounce)', () => {
  it('tipear en "Filtrar por código o código de barras" debounca 300ms antes de disparar la consulta', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    apiGetMock.mockClear()

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por código o código de barras'), { target: { value: 'A00' } })
      await vi.advanceTimersByTimeAsync(200)
      expect(apiGetMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(100)
    } finally {
      vi.useRealTimers()
    }

    await waitFor(() => expect(ultimaQuery()).toContain('codigo=A00'))
  })

  it('tipear en "Filtrar por nombre" debounca antes de disparar la consulta', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    apiGetMock.mockClear()

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por nombre'), { target: { value: 'Coca' } })
      await vi.advanceTimersByTimeAsync(200)
      expect(apiGetMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(100)
    } finally {
      vi.useRealTimers()
    }

    await waitFor(() => expect(ultimaQuery()).toContain('nombre=Coca'))
  })

  /**
   * Cláusula bajo prueba: el `clearTimeout`/reprogramación de `programarCambioDeTexto` en
   * `GrillaDeArticulos.tsx`. Mutation-proof-tests: sacar el debounce (aplicar el filtro en cada
   * tecleo) hace que la consulta de "A" ya dispare antes de completar "A001" — este test
   * distingue eso al no ver NINGUNA consulta con "codigo=A" antes de los 300ms.
   */
  it('varios tecleos seguidos dentro de la ventana de debounce disparan una sola consulta, con el ÚLTIMO valor', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    apiGetMock.mockClear()

    vi.useFakeTimers()
    try {
      const campo = screen.getByLabelText('Filtrar por código o código de barras')
      fireEvent.change(campo, { target: { value: 'A' } })
      await vi.advanceTimersByTimeAsync(100)
      fireEvent.change(campo, { target: { value: 'A0' } })
      await vi.advanceTimersByTimeAsync(100)
      fireEvent.change(campo, { target: { value: 'A001' } })
      expect(apiGetMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(300)
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(ultimaQuery()).toContain('codigo=A001'))

    const llamadas = apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/articulos/grilla'))
    expect(llamadas).toHaveLength(1)
    expect(ultimaQuery()).toContain('codigo=A001')
  })
})

describe('GrillaDeArticulos — filtros inmediatos (selects)', () => {
  it('seleccionar un proveedor dispara la consulta de inmediato, sin esperar debounce', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    apiGetMock.mockClear()

    // Cláusula bajo prueba: `cambiarFiltroInmediato` NO pasa por `programarCambioDeTexto`
    // (sin debounce). `fireEvent.change` + assert sincrónico (sin avanzar ningún timer ni usar
    // `waitFor`) es lo único que distingue esto de un debounce de 300ms silenciosamente agregado.
    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por proveedor'), { target: { value: String(proveedorAlfa.id) } })
      expect(ultimaQuery()).toContain(`idProveedor=${proveedorAlfa.id}`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('"Sin proveedor" manda sinProveedor=true, nunca idProveedor', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    apiGetMock.mockClear()

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por proveedor'), 'sin-proveedor')

    await waitFor(() => {
      expect(ultimaQuery()).toContain('sinProveedor=true')
      expect(ultimaQuery()).not.toContain('idProveedor=')
    })
  })

  it('el filtro de estado arranca en Activos y ofrece Activos, Inactivos y Todos en ese orden', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    const estado = screen.getByLabelText('Filtrar por estado')
    expect(estado).toHaveValue('true')
    expect(within(estado).getAllByRole('option').map((o) => o.textContent)).toEqual(['Activos', 'Inactivos', 'Todos'])
    expect(parametrosDe(ultimaQuery()).get('activo')).toBe('true')
  })

  it('"Todos" en estado omite activo de la consulta', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Todos')

    await waitFor(() => expect(parametrosDe(ultimaQuery()).has('activo')).toBe(false))
  })

  it('el select de familia ofrece Todas, Sin familia y cada familia, y manda idFamilia o sinFamilia', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    const select = screen.getByLabelText('Filtrar por familia')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Todas', 'Sin familia', 'Gaseosas', 'Lácteos'])

    await userEvent.selectOptions(select, 'Lácteos')
    await waitFor(() => expect(parametrosDe(ultimaQuery()).get('idFamilia')).toBe('6'))
    expect(parametrosDe(ultimaQuery()).has('sinFamilia')).toBe(false)

    await userEvent.selectOptions(select, 'Sin familia')
    await waitFor(() => expect(parametrosDe(ultimaQuery()).get('sinFamilia')).toBe('true'))
    expect(parametrosDe(ultimaQuery()).has('idFamilia')).toBe(false)

    await userEvent.selectOptions(select, 'Todas')
    await waitFor(() => expect(parametrosDe(ultimaQuery()).has('sinFamilia')).toBe(false))
    expect(parametrosDe(ultimaQuery()).has('idFamilia')).toBe(false)
  })

  it('sin familias cargadas el select de familia sigue ofreciendo Todas y Sin familia', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla({ familias: [] })
    await screen.findByText('Articulo Uno')

    expect(within(screen.getByLabelText('Filtrar por familia')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Todas', 'Sin familia'])
  })

  it('el select de familia ofrece solo las familias con artículos, y conserva la elegida si se queda sin ninguno', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    const conArticulos = familiaFixture({ id: 5, nombre: 'Gaseosas' })
    const vacia = familiaFixture({ id: 6, nombre: 'Lácteos', cantidadArticulos: 0 })
    const { rerenderCon } = renderGrilla({ familias: [conArticulos, vacia] })
    await screen.findByText('Articulo Uno')
    const select = screen.getByLabelText('Filtrar por familia')
    const opciones = () => within(select).getAllByRole('option').map((o) => o.textContent)
    expect(opciones()).toEqual(['Todas', 'Sin familia', 'Gaseosas'])

    await userEvent.selectOptions(select, 'Gaseosas')
    rerenderCon({ familias: [{ ...conArticulos, cantidadArticulos: 0 }, vacia] })

    expect(opciones()).toEqual(['Todas', 'Sin familia', 'Gaseosas'])
    expect(select).toHaveValue('5')
  })

  it('pide 50 artículos por página si no se eligió otra cantidad', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(parametrosDe(ultimaQuery()).get('tamanio')).toBe('50')
    expect(screen.getByLabelText('Artículos por página')).toHaveValue('50')
  })

  it('Limpiar vuelve al orden por nombre ascendente, que es el del servidor sin `orden`', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    await userEvent.click(screen.getByRole('button', { name: /Código/ }))
    await waitFor(() => expect(parametrosDe(ultimaQuery()).get('orden')).toBe('codigo'))

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))

    await waitFor(() => expect(parametrosDe(ultimaQuery()).has('orden')).toBe(false))
    expect(parametrosDe(ultimaQuery()).has('direccion')).toBe(false)
    expect(screen.getByRole('columnheader', { name: /Código/ })).toHaveAttribute('aria-sort', 'none')
  })

  it('el select de stock ofrece Todos, Con stock, Sin stock y Negativo, y manda stock=con|sin|negativo', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    const select = screen.getByLabelText('Filtrar por stock')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Todos', 'Con stock', 'Sin stock', 'Negativo'])
    expect(parametrosDe(ultimaQuery()).has('stock')).toBe(false)

    for (const [texto, valor] of [['Con stock', 'con'], ['Sin stock', 'sin'], ['Negativo', 'negativo']]) {
      await userEvent.selectOptions(select, texto)
      await waitFor(() => expect(parametrosDe(ultimaQuery()).get('stock')).toBe(valor))
    }

    await userEvent.selectOptions(select, 'Todos')
    await waitFor(() => expect(parametrosDe(ultimaQuery()).has('stock')).toBe(false))
  })

  it('el primer item del select de proveedor es "Todos" y conserva "Sin proveedor"', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(within(screen.getByLabelText('Filtrar por proveedor')).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Todos',
      'Sin proveedor',
      'Alfa SA',
      'Zeta SA',
    ])
  })

  it('los selects de familia y stock resetean la página a 1 y se aplican sin debounce', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 60, tamanio: 25 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(parametrosDe(ultimaQuery()).get('pagina')).toBe('2'))
    apiGetMock.mockClear()

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por stock'), { target: { value: 'negativo' } })
      expect(parametrosDe(ultimaQuery()).get('stock')).toBe('negativo')
      expect(parametrosDe(ultimaQuery()).get('pagina')).toBe('1')
      fireEvent.change(screen.getByLabelText('Filtrar por familia'), { target: { value: '5' } })
      expect(parametrosDe(ultimaQuery()).get('idFamilia')).toBe('5')
    } finally {
      vi.useRealTimers()
    }
  })

  it('el select de estado aplica Activos/Inactivos de inmediato', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    apiGetMock.mockClear()

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por estado'), { target: { value: 'false' } })
      expect(ultimaQuery()).toContain('activo=false')
    } finally {
      vi.useRealTimers()
    }
  })

})

describe('GrillaDeArticulos — reseteo de página', () => {
  /**
   * Cláusula bajo prueba: `pagina: 1` en `cambiarFiltroInmediato`/el commit del debounce.
   * Mutation-proof-tests: sacar el reseteo de página (dejar `prev.pagina` sin tocar) hace que la
   * consulta tras cambiar el filtro siga pidiendo `pagina=2`.
   */
  it('cambiar cualquier filtro (inmediato o debounced) resetea la página a 1', async () => {
    const paginaUno = paginaFixture(
      Array.from({ length: 2 }, (_, i) => filaFixture({ id: i + 1, codigoInterno: `A000${i}`, nombre: `Art ${i}` })),
      { total: 4, tamanio: 2, pagina: 1 },
    )
    mockearRutas(paginaUno)
    renderGrilla()
    await screen.findByText('Art 0')

    mockearRutas(paginaFixture([filaFixture({ id: 9, nombre: 'Art 9' })], { total: 4, tamanio: 2, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Art 9')
    expect(ultimaQuery()).toContain('pagina=2')

    apiGetMock.mockClear()
    mockearRutas(paginaFixture([filaFixture({ nombre: 'Articulo Uno' })]))
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')

    await waitFor(() => expect(ultimaQuery()).toContain('pagina=1'))
  })

  /**
   * Cláusula bajo prueba: `pagina: 1` en el commit del debounce (`programarCambioDeTexto`) —
   * distinto código de `cambiarFiltroInmediato` de arriba. Mutation-proof-tests: sacar el reseteo
   * de página SOLO en el commit debounced (dejando el de los selects intacto) sobreviviría a la
   * prueba de arriba, que nunca tipea texto desde la página 2.
   */
  it('tipear un filtro de texto (debounced) desde la página 2 también resetea la página a 1', async () => {
    const paginaUno = paginaFixture(
      Array.from({ length: 2 }, (_, i) => filaFixture({ id: i + 1, codigoInterno: `A000${i}`, nombre: `Art ${i}` })),
      { total: 4, tamanio: 2, pagina: 1 },
    )
    mockearRutas(paginaUno)
    renderGrilla()
    await screen.findByText('Art 0')

    mockearRutas(paginaFixture([filaFixture({ id: 9, nombre: 'Art 9' })], { total: 4, tamanio: 2, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Art 9')
    expect(ultimaQuery()).toContain('pagina=2')

    apiGetMock.mockClear()
    mockearRutas(paginaFixture([filaFixture({ nombre: 'Articulo Uno' })]))

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por código o código de barras'), { target: { value: 'A00' } })
      await vi.advanceTimersByTimeAsync(300)
    } finally {
      vi.useRealTimers()
    }

    await waitFor(() => expect(ultimaQuery()).toContain('pagina=1'))
  })
})

describe('GrillaDeArticulos — Limpiar', () => {
  /**
   * Cláusula bajo prueba: `limpiarFiltros` resetea `filtros`/`borrador` a
   * `filtrosDeGrillaDeArticulosVacios()` (salvo `tamanio`) y cancela el debounce pendiente.
   * Mutation-proof-tests: que `limpiarFiltros` sea un no-op deja el texto tipeado y el filtro
   * de proveedor sin resetear — el segundo `expect` de abajo fallaría.
   */
  it('Limpiar resetea todos los filtros de texto/select, incluso con un debounce pendiente', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por proveedor'), String(proveedorAlfa.id))
    await waitFor(() => expect(ultimaQuery()).toContain('idProveedor='))

    apiGetMock.mockClear()
    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByLabelText('Filtrar por código o código de barras'), { target: { value: 'A001' } })
      // Debounce todavía en vuelo: Limpiar tiene que cancelarlo, no solo pisarlo con el próximo commit.
      fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
      // Avances finos (no un único salto de 400ms): si `clearTimeout` faltara, el debounce
      // abandonado de "A001" reviviría DESPUÉS del commit de Limpiar — un solo
      // `advanceTimersByTimeAsync(400)` puede coalescer ambos efectos en un solo flush de React y
      // esconder el orden real. Se avanza hasta justo antes de los 300ms, se confirma que todavía
      // no volvió a pedirse `codigo=`, y recién ahí se cruza el umbral del debounce abandonado.
      await vi.advanceTimersByTimeAsync(299)
      expect(ultimaQuery()).not.toContain('codigo=')
      await vi.advanceTimersByTimeAsync(1)
      await vi.advanceTimersByTimeAsync(100)
    } finally {
      vi.useRealTimers()
    }

    expect(screen.getByLabelText('Filtrar por código o código de barras')).toHaveValue('')
    expect(screen.getByLabelText('Filtrar por proveedor')).toHaveValue('')
    expect(ultimaQuery()).not.toContain('codigo=')
    expect(ultimaQuery()).not.toContain('idProveedor=')
  })
})

describe('GrillaDeArticulos — Limpiar (familia, stock, estado)', () => {
  it('Limpiar resetea familia, stock y proveedor, vuelve Estado a Activos y conserva el tamaño de página', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    await userEvent.selectOptions(screen.getByLabelText('Artículos por página'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por familia'), 'Gaseosas')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por stock'), 'Negativo')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'Inactivos')
    await waitFor(() => {
      expect(parametrosDe(ultimaQuery()).get('idFamilia')).toBe('5')
      expect(parametrosDe(ultimaQuery()).get('stock')).toBe('negativo')
      expect(parametrosDe(ultimaQuery()).get('activo')).toBe('false')
    })

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))

    await waitFor(() => expect(parametrosDe(ultimaQuery()).get('activo')).toBe('true'))
    const consulta = parametrosDe(ultimaQuery())
    expect(consulta.has('idFamilia')).toBe(false)
    expect(consulta.has('stock')).toBe(false)
    expect(consulta.get('tamanio')).toBe('100')
    expect(screen.getByLabelText('Filtrar por familia')).toHaveValue('')
    expect(screen.getByLabelText('Filtrar por stock')).toHaveValue('')
    expect(screen.getByLabelText('Filtrar por estado')).toHaveValue('true')
  })
})

describe('GrillaDeArticulos — paginación', () => {
  it('Anterior está deshabilitado en la página 1, Siguiente se habilita si hay más de una página', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 30, tamanio: 25, pagina: 1 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled()
  })

  it('Siguiente está deshabilitado en la última página', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 30, tamanio: 25, pagina: 2 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled()
  })

  it('cambiar el tamaño de página resetea a página 1 y manda el nuevo tamanio', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 60, tamanio: 25, pagina: 1 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    // Sale de la página 1 ANTES de cambiar el tamaño: si `cambiarTamanio` no reseteara `pagina`,
    // esta prueba (a diferencia de una que arrancara y se quedara en la página 1) lo detecta.
    mockearRutas(paginaFixture([filaFixture({ id: 9, nombre: 'Art 9' })], { total: 60, tamanio: 25, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Art 9')

    apiGetMock.mockClear()
    mockearRutas(paginaFixture([filaFixture()], { total: 60, tamanio: 100, pagina: 1 }))

    await userEvent.selectOptions(screen.getByLabelText('Artículos por página'), '100')

    await waitFor(() => {
      expect(ultimaQuery()).toContain('tamanio=100')
      expect(ultimaQuery()).toContain('pagina=1')
    })
  })

  /**
   * Cláusula bajo prueba: `Math.max(1, prev.pagina + delta)` en `cambiarPagina`. Mutation-proof-
   * tests: sacar el `Math.max(1, …)` deja pasar `pagina=0` cuando dos clicks sincrónicos en
   * "Anterior" ocurren en el mismo tick (el segundo click ve el mismo `pagina.pagina` de la
   * respuesta todavía en 2, porque el botón no se re-deshabilita hasta el próximo render).
   */
  it('dos clicks sincrónicos en "Anterior" desde la página 2 nunca piden pagina=0', async () => {
    // Arranca REALMENTE en la página 1 (el fixture inicial coincide con `filtros.pagina`, el
    // estado interno que `cambiarPagina` incrementa/decrementa) y navega a la página 2 con un
    // click real de "Siguiente" — así `filtros.pagina` interno queda en 2 de verdad, no solo la
    // etiqueta mostrada.
    mockearRutas(paginaFixture([filaFixture()], { total: 50, tamanio: 25, pagina: 1 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    mockearRutas(paginaFixture([filaFixture()], { total: 50, tamanio: 25, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(ultimaQuery()).toContain('pagina=2'))

    apiGetMock.mockClear()
    mockearRutas(paginaFixture([filaFixture()], { total: 50, tamanio: 25, pagina: 1 }))

    const botonAnterior = screen.getByRole('button', { name: 'Anterior' })
    act(() => {
      fireEvent.click(botonAnterior)
      fireEvent.click(botonAnterior)
    })

    await waitFor(() => expect(ultimaQuery()).toContain('pagina=1'))
    expect(ultimaQuery()).not.toContain('pagina=0')
  })

  /**
   * Cláusula bajo prueba: `|| cargando` en el `disabled` de "Anterior"/"Siguiente". Mutation-
   * proof-tests: sacar ese `|| cargando` deja habilitados ambos botones en una página intermedia
   * mientras hay una consulta en vuelo — acá se fuerza esa combinación (página 2 de 3, fetch
   * pendiente) donde ninguna otra condición (`pagina.pagina <= 1` / `>= totalPaginas`) explica el
   * disabled.
   */
  it('con una consulta pendiente, "Anterior" y "Siguiente" quedan deshabilitados por cargando', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 75, tamanio: 25, pagina: 2 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled()

    mockearRutas(() => new Promise(() => {}))
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')

    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
  })
})

describe('GrillaDeArticulos — respuesta desactualizada (generación)', () => {
  it('una respuesta de filtro vieja nunca pisa a la más reciente', async () => {
    let resolverPrimera: (valor: PaginaDeGrillaDeArticulos) => void = () => {}
    const primera = new Promise<PaginaDeGrillaDeArticulos>((resolve) => {
      resolverPrimera = resolve
    })
    let llamadas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      llamadas += 1
      if (llamadas === 1) return Promise.resolve(paginaFixture([filaFixture({ nombre: 'Carga inicial' })]))
      if (llamadas === 2) return primera
      return Promise.resolve(paginaFixture([filaFixture({ id: 2, nombre: 'Filtro nuevo' })]))
    })

    renderGrilla()
    await screen.findByText('Carga inicial')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), '')
    await screen.findByText('Filtro nuevo')

    await act(async () => {
      resolverPrimera(paginaFixture([filaFixture({ id: 3, nombre: 'Respuesta vieja' })]))
      await primera
    })

    expect(screen.queryByText('Respuesta vieja')).not.toBeInTheDocument()
    expect(screen.getByText('Filtro nuevo')).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: el gateo de generación en el `.catch` de `cargar` (no solo en el
   * `.then`). Mutation-proof-tests: sacar el `if (generacionRef.current !== generacion) return`
   * del `.catch` deja que una petición SUPERADA, que rechaza DESPUÉS de que la más nueva ya
   * resolvió, pise la pantalla con su propio error.
   */
  it('una petición superada que rechaza después de que la más nueva ya resolvió no muestra su error', async () => {
    let rechazarPrimera: (error: unknown) => void = () => {}
    const primera = new Promise<PaginaDeGrillaDeArticulos>((_resolve, reject) => {
      rechazarPrimera = reject
    })
    let llamadas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      llamadas += 1
      if (llamadas === 1) return Promise.resolve(paginaFixture([filaFixture({ nombre: 'Carga inicial' })]))
      if (llamadas === 2) return primera
      return Promise.resolve(paginaFixture([filaFixture({ id: 2, nombre: 'Filtro nuevo' })]))
    })

    renderGrilla()
    await screen.findByText('Carga inicial')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), '')
    await screen.findByText('Filtro nuevo')

    await act(async () => {
      rechazarPrimera(new ErrorApi(500, 'error', 'Error viejo que no debería verse.'))
      await primera.catch(() => {})
    })

    expect(screen.queryByText('Error viejo que no debería verse.')).not.toBeInTheDocument()
    expect(screen.getByText('Filtro nuevo')).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: el gateo de generación en el `.finally` de `cargar`. Mutation-proof-
   * tests: sacar el `if (generacionRef.current !== generacion) return` del `.finally` hace que,
   * al asentarse una petición SUPERADA, `cargando` se apague igual — reactivando la paginación
   * aunque la petición VIGENTE siga pendiente.
   */
  it('el finally de una petición superada no reactiva la paginación mientras la vigente sigue pendiente', async () => {
    let resolverPrimera: (valor: PaginaDeGrillaDeArticulos) => void = () => {}
    const primera = new Promise<PaginaDeGrillaDeArticulos>((resolve) => {
      resolverPrimera = resolve
    })
    const segundaPendiente = new Promise<PaginaDeGrillaDeArticulos>(() => {})
    let llamadas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      llamadas += 1
      if (llamadas === 1) return Promise.resolve(paginaFixture([filaFixture()], { total: 50, tamanio: 25, pagina: 1 }))
      if (llamadas === 2) return primera
      return segundaPendiente
    })

    renderGrilla()
    await screen.findByText('Articulo Uno')
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled()

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), '')

    // La petición VIGENTE (la 3ra, `segundaPendiente`) sigue en vuelo cuando la SUPERADA
    // (la 2da, `primera`) recién ahora se resuelve.
    await act(async () => {
      resolverPrimera(paginaFixture([filaFixture({ id: 9, nombre: 'Respuesta superada' })], { total: 50, tamanio: 25, pagina: 1 }))
      await primera
    })

    expect(screen.queryByText('Respuesta superada')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
  })
})

describe('GrillaDeArticulos — errores de la API', () => {
  it('un 400 del servidor (ej. filtro_precio_excede_tope) se muestra con el mensaje de ErrorApi', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    mockearRutas(() =>
      Promise.reject(new ErrorApi(400, 'filtro_precio_excede_tope', 'Hay demasiados artículos para ese rango de precio.')),
    )
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')

    expect(await screen.findByText('Hay demasiados artículos para ese rango de precio.')).toBeInTheDocument()
  })

  it('"Reintentar" repite la última consulta', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    mockearRutas(() => Promise.reject(new ErrorApi(500, 'error', 'Error 500.')))
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    await screen.findByText('Error 500.')

    mockearRutas(paginaFixture([filaFixture({ nombre: 'Articulo Recuperado' })], { pagina: 1 }))
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByText('Articulo Recuperado')).toBeInTheDocument()
    expect(screen.queryByText('Error 500.')).not.toBeInTheDocument()
  })
})

describe('GrillaDeArticulos — refresco pedido por el padre', () => {
  /**
   * Cláusula bajo prueba: el segundo `useEffect` de `GrillaDeArticulos.tsx` (gateado por
   * `esPrimerRenderDeRefrescoRef`) reacciona a `pedidoDeRefresco` con los MISMOS `filtros`.
   * Mutation-proof-tests: sacar ese efecto (o su dependencia) hace que este test nunca vea una
   * segunda consulta tras el bump.
   */
  it('un bump de pedidoDeRefresco repite la consulta con los mismos filtros en curso', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    const { rerenderCon } = renderGrilla({ pedidoDeRefresco: 0 })
    await screen.findByText('Articulo Uno')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por proveedor'), String(proveedorAlfa.id))
    await waitFor(() => expect(ultimaQuery()).toContain(`idProveedor=${proveedorAlfa.id}`))

    apiGetMock.mockClear()
    mockearRutas(paginaFixture([filaFixture({ proveedor: 'Alfa SA' })]))
    rerenderCon({ pedidoDeRefresco: 1 })

    await waitFor(() => {
      const llamadas = apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/articulos/grilla'))
      expect(llamadas.length).toBeGreaterThanOrEqual(1)
    })
    expect(ultimaQuery()).toContain(`idProveedor=${proveedorAlfa.id}`)
  })

  it('el primer render NO dispara un refresco extra (pedidoDeRefresco arranca en 0)', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla({ pedidoDeRefresco: 0 })
    await screen.findByText('Articulo Uno')

    const llamadas = apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/articulos/grilla'))
    expect(llamadas).toHaveLength(1)
  })
})

describe('GrillaDeArticulos — carga sin pantallazo en blanco', () => {
  it('un refetch posterior al primero no vacía la tabla mientras está en vuelo', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    let resolver: (valor: PaginaDeGrillaDeArticulos) => void = () => {}
    const pendiente = new Promise<PaginaDeGrillaDeArticulos>((resolve) => {
      resolver = resolve
    })
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta.startsWith('/articulos/grilla')) return pendiente
      return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
    })

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')

    // La fila sigue en el DOM mientras la consulta gatillada por el filtro está en vuelo.
    expect(screen.getByText('Articulo Uno')).toBeInTheDocument()

    await act(async () => {
      resolver(paginaFixture([filaFixture()]))
      await pendiente
    })
  })
})

describe('GrillaDeArticulos — página fuera de rango tras una Baja (GW1)', () => {
  /**
   * Cláusula bajo prueba: el clamp de `cargar` en `GrillaDeArticulos.tsx` — cuando `p.total > 0`
   * y `p.pagina` quedó fuera de rango, pide la última página válida en vez de renderizar la
   * respuesta tal cual. Mutation-proof-tests: sacar el clamp deja la grilla en "No hay artículos…"
   * con "Página 2 de 1" — este test nunca vería "Articulo Uno" ni "Página 1 de 1".
   */
  it('tras dar de baja la única fila de la última página, la grilla cae a la última página válida con la fila restante', async () => {
    mockearRutas(paginaFixture([filaFixture({ nombre: 'Articulo Uno' })], { total: 2, tamanio: 1, pagina: 1 }))
    const { rerenderCon } = renderGrilla()
    await screen.findByText('Articulo Uno')

    mockearRutas(paginaFixture([filaFixture({ id: 2, nombre: 'Articulo Dos' })], { total: 2, tamanio: 1, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Articulo Dos')

    // Simula el refresco pedido por el padre tras la Baja: el servidor sigue "en" la página 2
    // pedida (ya no existe ningún artículo ahí) pero todavía tiene 1 artículo en total.
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      if (ruta.includes('pagina=2')) return Promise.resolve(paginaFixture([], { total: 1, tamanio: 1, pagina: 2 }))
      return Promise.resolve(paginaFixture([filaFixture({ nombre: 'Articulo Uno' })], { total: 1, tamanio: 1, pagina: 1 }))
    })
    rerenderCon({ pedidoDeRefresco: 1 })

    await screen.findByText('Articulo Uno')
    expect(screen.queryByText('Articulo Dos')).not.toBeInTheDocument()
    expect(screen.queryByText('No hay artículos que coincidan con los filtros.')).not.toBeInTheDocument()
    expect(screen.getByText(/Página 1 de 1/)).toBeInTheDocument()
    expect(ultimaQuery()).toContain('pagina=1')
  })

  /**
   * Cláusula bajo prueba: el clamp de `cargar` también actúa cuando `p.total === 0` (GW13).
   * Mutation-proof-tests: el guard previo `if (p.total > 0)` dejaba pasar la respuesta tal cual
   * cuando el total cae a 0 estando en una página > 1 — este test nunca vería "Página 1 de 1", solo
   * "Página 2 de 1" con la tabla vacía.
   */
  it('un refresco que deja total en 0 estando en la página 2 también cae a la página 1 (nunca "2 de 1")', async () => {
    mockearRutas(paginaFixture([filaFixture({ nombre: 'Articulo Uno' })], { total: 2, tamanio: 1, pagina: 1 }))
    const { rerenderCon } = renderGrilla()
    await screen.findByText('Articulo Uno')

    mockearRutas(paginaFixture([filaFixture({ id: 2, nombre: 'Articulo Dos' })], { total: 2, tamanio: 1, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Articulo Dos')

    // El refresco pedido por el padre encuentra que YA NO QUEDA NINGÚN artículo (total === 0).
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      if (ruta.includes('pagina=2')) return Promise.resolve(paginaFixture([], { total: 0, tamanio: 1, pagina: 2 }))
      return Promise.resolve(paginaFixture([], { total: 0, tamanio: 1, pagina: 1 }))
    })
    rerenderCon({ pedidoDeRefresco: 1 })

    await waitFor(() => expect(ultimaQuery()).toContain('pagina=1'))
    expect(await screen.findByText(/Página 1 de 1/)).toBeInTheDocument()
    expect(screen.queryByText('Página 2 de 1')).not.toBeInTheDocument()

    const llamadas = apiGetMock.mock.calls.filter((c: unknown[]) => (c[0] as string).startsWith('/articulos/grilla'))
    expect(llamadas.length).toBeLessThanOrEqual(4)
  })

  /**
   * Cláusula bajo prueba: `ultimaPaginaValida` en el clamp de `cargar` (GW14) — con esta fixture
   * la página válida real es 3, no 1. Mutation-proof-tests: un mutante que reemplace la fórmula por
   * un `1` fijo pediría `pagina=1` (con datos de la página 3 disfrazados) en vez de `pagina=3`.
   */
  it('el clamp pide la última página válida real (no la fija a 1) cuando el total baja pero sigue habiendo varias páginas', async () => {
    const respuestaSegunPagina = (pagina: number, total: number) =>
      paginaFixture([filaFixture({ id: pagina, nombre: `Item pagina ${pagina}` })], { total, tamanio: 10, pagina })

    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      const coincidencia = /pagina=(\d+)/.exec(ruta)
      const pagina = coincidencia ? Number(coincidencia[1]) : 1
      return Promise.resolve(respuestaSegunPagina(pagina, 50))
    })
    const { rerenderCon } = renderGrilla()
    await screen.findByText('Item pagina 1')

    for (let i = 2; i <= 5; i++) {
      await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
      await screen.findByText(`Item pagina ${i}`)
    }
    expect(ultimaQuery()).toContain('pagina=5')

    // El refresco del padre encuentra que el total bajó a 30 (3 páginas de 10 en curso).
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      if (ruta.includes('pagina=5')) return Promise.resolve(respuestaSegunPagina(5, 30))
      return Promise.resolve(respuestaSegunPagina(3, 30))
    })
    rerenderCon({ pedidoDeRefresco: 2 })

    await waitFor(() => expect(ultimaQuery()).toContain('pagina=3'))
    expect(await screen.findByText('Item pagina 3')).toBeInTheDocument()
    expect(screen.getByText(/Página 3 de 3/)).toBeInTheDocument()
  })

  /**
   * Cláusula bajo prueba: el `if (!seProgramoClamp) setCargando(false)` del `.finally` de `cargar`
   * (GW15). El DOM se lee dentro del pedido correctivo mismo: lo emite el efecto que sigue al render
   * de la respuesta que clampea, antes de que su propio `setCargando(true)` llegue a pantalla. Sin el
   * guard, ese render deja "Anterior" habilitado y la tabla sin atenuar.
   */
  it('en el instante entre la respuesta que clampea y el refetch correctivo, la grilla sigue en estado de carga', async () => {
    mockearRutas(paginaFixture([filaFixture({ nombre: 'Articulo Uno' })], { total: 2, tamanio: 1, pagina: 1 }))
    const { rerenderCon, container } = renderGrilla()
    await screen.findByText('Articulo Uno')

    mockearRutas(paginaFixture([filaFixture({ id: 2, nombre: 'Articulo Dos' })], { total: 2, tamanio: 1, pagina: 2 }))
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText('Articulo Dos')

    let resolverPrimera: (valor: PaginaDeGrillaDeArticulos) => void = () => {}
    const primera = new Promise<PaginaDeGrillaDeArticulos>((resolve) => {
      resolverPrimera = resolve
    })
    const alPedirLaCorreccion: { anteriorDeshabilitado: boolean; opacidad: string | undefined }[] = []
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      if (ruta.includes('pagina=2')) return primera
      alPedirLaCorreccion.push({
        anteriorDeshabilitado: screen.getByRole<HTMLButtonElement>('button', { name: 'Anterior' }).disabled,
        opacidad: container.querySelector('tbody')?.style.opacity,
      })
      // Queda pendiente: su respuesta no forma parte de lo que se prueba.
      return new Promise(() => {})
    })
    rerenderCon({ pedidoDeRefresco: 1 })

    resolverPrimera(paginaFixture([], { total: 0, tamanio: 1, pagina: 2 }))

    await waitFor(() => expect(alPedirLaCorreccion).toHaveLength(1))
    expect(ultimaQuery()).toContain('pagina=1')
    expect(alPedirLaCorreccion[0]).toEqual({ anteriorDeshabilitado: true, opacidad: '0.6' })
  })
})

describe('GrillaDeArticulos — accesibilidad de headers (GW16)', () => {
  /**
   * Cláusula bajo prueba: `scope="col"` en cada `<th>` del `<thead>` (ambas filas: títulos y
   * filtros). Mutation-proof-tests: sacar el atributo de cualquier header lo dejaría sin `scope`,
   * y este test fallaría porque exige exactamente 18 headers con `scope="col"`.
   */
  it('todas las celdas de header (ambas filas) tienen scope="col"', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    const { container } = renderGrilla()
    await screen.findByText('Articulo Uno')

    const headers = container.querySelectorAll('thead th')
    expect(headers.length).toBe(18)
    headers.forEach((th) => expect(th).toHaveAttribute('scope', 'col'))
  })
})

describe('GrillaDeArticulos — orden en el servidor', () => {
  function parametrosDeLaUltimaQuery(): URLSearchParams {
    return new URLSearchParams(ultimaQuery().split('?')[1])
  }

  /**
   * Cláusula bajo prueba: cada encabezado de dato manda su propia clave en `orden`. Mutation-proof-
   * tests: cruzar dos claves (por ejemplo `costo` en la columna de precio) rompe el caso de esa columna.
   */
  it.each([
    ['Código', 'codigo'],
    ['Nombre', 'nombre'],
    ['Familia', 'familia'],
    ['Proveedor', 'proveedor'],
    ['Costo', 'costo'],
    ['Precio', 'precio'],
    ['Stock', 'stock'],
    ['Estado', 'estado'],
  ])('el encabezado "%s" recorre orden=%s ascendente, descendente y sin orden', async (titulo, clave) => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    const encabezado = screen.getByRole('columnheader', { name: new RegExp(`^${titulo}`) })
    const boton = within(encabezado).getByRole('button')

    await userEvent.click(boton)
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('orden')).toBe(clave))
    expect(parametrosDeLaUltimaQuery().get('direccion')).toBe('ascendente')

    await userEvent.click(boton)
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('direccion')).toBe('descendente'))
    expect(parametrosDeLaUltimaQuery().get('orden')).toBe(clave)

    await userEvent.click(boton)
    await waitFor(() => expect(parametrosDeLaUltimaQuery().has('orden')).toBe(false))
    expect(parametrosDeLaUltimaQuery().has('direccion')).toBe(false)
  })

  it('no hay encabezado de Disponibilidad que ordenar', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(screen.queryByRole('button', { name: /^Disponibilidad/ })).not.toBeInTheDocument()
  })

  it('la columna de acciones no es ordenable', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')

    expect(screen.queryByRole('button', { name: /^Acciones/ })).not.toBeInTheDocument()
  })

  it('el clic recorre ascendente, descendente y sin orden, con aria-sort en cada paso', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    const encabezado = screen.getByRole('columnheader', { name: /^Nombre/ })
    const boton = within(encabezado).getByRole('button')
    expect(encabezado).toHaveAttribute('aria-sort', 'none')

    await userEvent.click(boton)
    await waitFor(() => expect(encabezado).toHaveAttribute('aria-sort', 'ascending'))
    expect(parametrosDeLaUltimaQuery().get('direccion')).toBe('ascendente')

    await userEvent.click(boton)
    await waitFor(() => expect(encabezado).toHaveAttribute('aria-sort', 'descending'))
    expect(parametrosDeLaUltimaQuery().get('direccion')).toBe('descendente')

    await userEvent.click(boton)
    await waitFor(() => expect(encabezado).toHaveAttribute('aria-sort', 'none'))
    expect(parametrosDeLaUltimaQuery().has('orden')).toBe(false)
    expect(parametrosDeLaUltimaQuery().has('direccion')).toBe(false)
  })

  /**
   * Cláusula bajo prueba: `pagina: 1` al cambiar el orden y los filtros conservados. Mutation-proof-
   * tests: quitar el reseteo deja `pagina=2` en la consulta; reiniciar los filtros pierde `activo=true`.
   */
  it('cambiar el orden desde la página 2 vuelve a la página 1 y conserva los filtros', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 60, tamanio: 25 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('pagina')).toBe('2'))

    await userEvent.click(screen.getByRole('button', { name: /^Nombre/ }))

    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('orden')).toBe('nombre'))
    expect(parametrosDeLaUltimaQuery().get('pagina')).toBe('1')
    expect(parametrosDeLaUltimaQuery().get('activo')).toBe('false')
  })

  it('un cambio de orden dispara una sola consulta', async () => {
    mockearRutas(paginaFixture([filaFixture()], { total: 60, tamanio: 25 }))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('pagina')).toBe('2'))
    const antes = apiGetMock.mock.calls.length

    await userEvent.click(screen.getByRole('button', { name: /^Nombre/ }))
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('orden')).toBe('nombre'))

    expect(apiGetMock.mock.calls.length - antes).toBe(1)
  })

  it('el orden se conserva al cambiar un filtro y "Limpiar" lo quita', async () => {
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    await userEvent.click(screen.getByRole('button', { name: /^Código/ }))
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('orden')).toBe('codigo'))

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por estado'), 'false')
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('activo')).toBe('false'))
    expect(parametrosDeLaUltimaQuery().get('orden')).toBe('codigo')

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    await waitFor(() => expect(parametrosDeLaUltimaQuery().get('activo')).toBe('true'))
    expect(parametrosDeLaUltimaQuery().has('orden')).toBe(false)
  })

  /**
   * Cláusula bajo prueba: el gateo de generación frente a un cambio de orden. Mutation-proof-tests:
   * sacar el `if (generacionRef.current !== generacion) return` del `.then` deja que la respuesta
   * del orden viejo, que llega tarde, pise las filas del orden vigente.
   */
  it('la respuesta de un orden viejo que llega tarde nunca pisa a la del orden vigente', async () => {
    let resolverPrimera: (valor: PaginaDeGrillaDeArticulos) => void = () => {}
    const primera = new Promise<PaginaDeGrillaDeArticulos>((resolve) => {
      resolverPrimera = resolve
    })
    let llamadas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      llamadas += 1
      if (llamadas === 1) return Promise.resolve(paginaFixture([filaFixture({ nombre: 'Carga inicial' })]))
      if (llamadas === 2) return primera
      return Promise.resolve(paginaFixture([filaFixture({ id: 2, nombre: 'Orden vigente' })]))
    })

    renderGrilla()
    await screen.findByText('Carga inicial')

    await userEvent.click(screen.getByRole('button', { name: /^Nombre/ }))
    await userEvent.click(screen.getByRole('button', { name: /^Nombre/ }))
    await screen.findByText('Orden vigente')

    await act(async () => {
      resolverPrimera(paginaFixture([filaFixture({ id: 3, nombre: 'Orden viejo' })]))
      await primera
    })

    expect(screen.queryByText('Orden viejo')).not.toBeInTheDocument()
    expect(screen.getByText('Orden vigente')).toBeInTheDocument()
  })

  it('un 400 del servidor al ordenar se muestra con su mensaje', async () => {
    let llamadas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (!ruta.startsWith('/articulos/grilla')) return Promise.reject(new Error(`ruta no mockeada: ${ruta}`))
      llamadas += 1
      return llamadas === 1
        ? Promise.resolve(paginaFixture([filaFixture()]))
        : Promise.reject(new ErrorApi(400, 'orden_no_permitido', 'El rol actual no puede ordenar por costo.'))
    })
    renderGrilla()
    await screen.findByText('Articulo Uno')

    await userEvent.click(screen.getByRole('button', { name: /^Costo/ }))

    expect(await screen.findByText('El rol actual no puede ordenar por costo.')).toBeInTheDocument()
  })
})

describe('GrillaDeArticulos — modo selección y oferta vigente', () => {
  const uno = filaFixture({ id: 1, nombre: 'Articulo Uno' })
  const dos = filaFixture({ id: 2, codigoInterno: 'A0002', nombre: 'Articulo Dos' })

  function renderConSeleccion(ids: number[] = []) {
    const onAlternar = vi.fn()
    const onAlternarPagina = vi.fn()
    render(
      <MemoryRouter>
        <GrillaDeArticulos proveedores={[proveedorAlfa]} seleccion={{ ids: new Set(ids), onAlternar, onAlternarPagina }} />
      </MemoryRouter>,
    )
    return { onAlternar, onAlternarPagina }
  }

  it('agrega una columna de casillas y quita la de acciones, con las mismas columnas y filtros', async () => {
    mockearRutas(paginaFixture([uno, dos]))
    renderConSeleccion([2])
    await screen.findByText('Articulo Uno')

    expect(screen.getByLabelText('Seleccionar Articulo Uno')).not.toBeChecked()
    expect(screen.getByLabelText('Seleccionar Articulo Dos')).toBeChecked()
    expect(screen.queryByRole('columnheader', { name: 'Acciones' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /editar/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Duplicar|Dar de baja|Reactivar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Costo' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Stock' })).toBeInTheDocument()
    expect(screen.getByLabelText('Filtrar por familia')).toBeInTheDocument()
    expect(screen.getByLabelText('Filtrar por proveedor')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeInTheDocument()
  })

  it('la casilla de una fila avisa la fila; la del encabezado marca o desmarca la página visible', async () => {
    mockearRutas(paginaFixture([uno, dos]))
    const { onAlternar, onAlternarPagina } = renderConSeleccion()
    await screen.findByText('Articulo Uno')

    await userEvent.click(screen.getByLabelText('Seleccionar Articulo Dos'))
    expect(onAlternar).toHaveBeenCalledWith(dos)

    await userEvent.click(screen.getByLabelText('Seleccionar la página'))
    expect(onAlternarPagina).toHaveBeenCalledWith([uno, dos], true)
  })

  it('con toda la página elegida, la casilla del encabezado está marcada y desmarca', async () => {
    mockearRutas(paginaFixture([uno, dos]))
    const { onAlternarPagina } = renderConSeleccion([1, 2])
    await screen.findByText('Articulo Uno')

    expect(screen.getByLabelText('Seleccionar la página')).toBeChecked()
    await userEvent.click(screen.getByLabelText('Seleccionar la página'))
    expect(onAlternarPagina).toHaveBeenCalledWith([uno, dos], false)
  })

  it('sin la prop de selección sigue mostrando Acciones y ninguna casilla', async () => {
    mockearRutas(paginaFixture([uno]))
    renderGrilla()
    await screen.findByText('Articulo Uno')
    expect(screen.getByRole('columnheader', { name: 'Acciones' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Seleccionar la página')).not.toBeInTheDocument()
  })

  it('con ofertaVigente pide el filtro y lo conserva al limpiar filtros; al apagarlo lo quita', async () => {
    mockearRutas(paginaFixture([uno]))
    const props = { proveedores: [proveedorAlfa] }
    const { rerender } = render(
      <MemoryRouter>
        <GrillaDeArticulos {...props} seleccion={{ ids: new Set(), onAlternar: vi.fn(), onAlternarPagina: vi.fn() }} ofertaVigente={{ idPuntoVenta: 7, idListaPrecio: 3 }} />
      </MemoryRouter>,
    )
    await screen.findByText('Articulo Uno')
    expect(ultimaQuery()).toContain('conOfertaVigente=true&idPuntoVenta=7&idListaPrecio=3')

    await userEvent.type(screen.getByLabelText('Filtrar por nombre'), 'x')
    await waitFor(() => expect(ultimaQuery()).toContain('nombre=x'))
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    await waitFor(() => expect(ultimaQuery()).not.toContain('nombre='))
    expect(ultimaQuery()).toContain('conOfertaVigente=true')

    rerender(
      <MemoryRouter>
        <GrillaDeArticulos {...props} seleccion={{ ids: new Set(), onAlternar: vi.fn(), onAlternarPagina: vi.fn() }} ofertaVigente={null} />
      </MemoryRouter>,
    )
    await waitFor(() => expect(ultimaQuery()).not.toContain('conOfertaVigente'))
  })
})

describe('GrillaDeArticulos — ruta de exportación', () => {
  function rutasAvisadas(onRutaDeExportacion: ReturnType<typeof vi.fn>): string[] {
    return onRutaDeExportacion.mock.calls.map((llamada) => llamada[0] as string)
  }

  it('avisa al montar la ruta de exportación con los filtros de arranque, sin pagina ni tamanio', async () => {
    const onRutaDeExportacion = vi.fn()
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla({ onRutaDeExportacion })
    await screen.findByText('Articulo Uno')

    expect(rutasAvisadas(onRutaDeExportacion).at(-1)).toBe('/articulos/grilla/export?activo=true&formato=xlsx')
  })

  it('la ruta sigue a los filtros y al orden que muestra la grilla, y cambiar de página no la cambia', async () => {
    const onRutaDeExportacion = vi.fn()
    mockearRutas(paginaFixture([filaFixture()], { total: 60, tamanio: 25 }))
    renderGrilla({ onRutaDeExportacion })
    await screen.findByText('Articulo Uno')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por stock'), 'Negativo')
    await userEvent.click(screen.getByRole('button', { name: /^Stock/ }))
    await waitFor(() => expect(rutasAvisadas(onRutaDeExportacion).at(-1)).toContain('orden=stock'))
    const consulta = parametrosDe(rutasAvisadas(onRutaDeExportacion).at(-1) as string)
    expect(consulta.get('stock')).toBe('negativo')
    expect(consulta.get('orden')).toBe('stock')
    expect(consulta.get('direccion')).toBe('ascendente')
    expect(consulta.get('formato')).toBe('xlsx')
    expect(consulta.has('pagina')).toBe(false)
    expect(consulta.has('tamanio')).toBe(false)

    const ultima = rutasAvisadas(onRutaDeExportacion).at(-1)
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(parametrosDe(ultimaQuery()).get('pagina')).toBe('2'))
    expect(rutasAvisadas(onRutaDeExportacion).at(-1)).toBe(ultima)
  })

  it('un texto sin aplicar todavía (debounce pendiente) no entra en la ruta: exporta lo que la grilla muestra', async () => {
    const onRutaDeExportacion = vi.fn()
    mockearRutas(paginaFixture([filaFixture()]))
    renderGrilla({ onRutaDeExportacion })
    await screen.findByText('Articulo Uno')

    fireEvent.change(screen.getByLabelText('Filtrar por nombre'), { target: { value: 'Coca' } })

    expect(rutasAvisadas(onRutaDeExportacion).at(-1)).not.toContain('nombre=')
    await waitFor(() => expect(rutasAvisadas(onRutaDeExportacion).at(-1)).toContain('nombre=Coca'))
  })
})

describe('GrillaDeArticulos — stock de un compuesto', () => {
  async function renderizarCon(sobrescribir: Partial<FilaDeGrillaDeArticulos>) {
    mockearRutas(paginaFixture([filaFixture({ esCompuesto: true, stock: 0, ...sobrescribir })]))
    renderGrilla()
    const fila = (await screen.findByText('Articulo Uno')).closest('tr') as HTMLElement
    return within(fila).getAllByRole('cell')[6]
  }

  it('muestra "~N" en el color atenuado, sin colores de alerta', async () => {
    const celda = await renderizarCon({ alcanzaPara: 1234 })

    expect(within(celda).getByText('~1.234')).toHaveAttribute('aria-hidden', 'true')
    expect(celda).toHaveClass('text-body-secondary')
    expect(celda).not.toHaveClass('text-danger', 'fw-semibold')
  })

  it('"~0" sigue atenuado aunque el stock propio venga negativo', async () => {
    const celda = await renderizarCon({ alcanzaPara: 0, stock: -3 })

    expect(celda).toHaveTextContent('~0')
    expect(celda).not.toHaveTextContent('-3')
    expect(celda).not.toHaveClass('text-danger')
  })

  it('el control se llama "Alcanza para N", recibe foco por teclado y muestra el globo, que Escape oculta', async () => {
    const celda = await renderizarCon({ alcanzaPara: 3 })
    const control = within(celda).getByRole('button', { name: 'Alcanza para 3' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    act(() => control.focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent('Alcanza para 3')

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('el globo también aparece con el mouse', async () => {
    const celda = await renderizarCon({ alcanzaPara: 3 })

    await userEvent.hover(within(celda).getByRole('button', { name: 'Alcanza para 3' }))

    expect(screen.getByRole('tooltip')).toHaveTextContent('Alcanza para 3')
  })

  it('sin componentes con stock muestra "—" sin globo, como la ficha', async () => {
    const celda = await renderizarCon({ alcanzaPara: null })

    expect(celda).toHaveTextContent('—')
    expect(within(celda).queryByRole('button')).not.toBeInTheDocument()
  })

  it('un artículo común sigue mostrando su stock, sin "~" ni control', async () => {
    const celda = await renderizarCon({ esCompuesto: false, alcanzaPara: null, stock: -2 })

    expect(celda).toHaveTextContent('-2')
    expect(celda).not.toHaveTextContent('~')
    expect(celda).toHaveClass('text-danger', 'fw-semibold')
    expect(within(celda).queryByRole('button')).not.toBeInTheDocument()
  })
})
