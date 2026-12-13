import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlicuotaIvaListado, ArticuloListado } from '../../api/tipos'
import { reiniciarToasts, toast } from '../../toasts/toasts'
import { AltaRapidaDeArticuloDeCompra } from './AltaRapidaDeArticuloDeCompra'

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

const { ErrorApi } = await import('../../api/cliente')

const ALICUOTAS: AlicuotaIvaListado[] = [
  { id: 3, nombre: '21%', porcentaje: 21, codigoAfip: null, activo: true },
  { id: 4, nombre: '10,5%', porcentaje: 10.5, codigoAfip: null, activo: true },
]
const AREA = { id: 4, nombre: 'Almacén', activo: true, orden: 1 }
const GRUPO = { id: 7, nombre: 'Yerbas', activo: true, orden: 1 }
const CATEGORIA = { id: 8, nombre: 'Infusiones', activo: true, orden: 1 }
const MARCA = { id: 9, nombre: 'Taragüí', activo: true, orden: 1 }

function articuloCreado(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    id: 77,
    codigoInterno: 'ART-77',
    nombre: 'Yerba 1 kg',
    descripcion: null,
    idArea: 4,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: 1,
    idAlicuotaIva: 3,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: 100,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: 0,
    costoNominal: 100,
    disponibleParaTodas: true,
    idsEmpresas: [],
    activo: true,
    controlaLote: false,
    acumulaEnVenta: true,
    idFamilia: null,
    disponibleOnline: true,
    disponibleVenta: true,
    tieneImagen: false,
    ...sobrescribir,
  } as ArticuloListado
}

function responderCatalogos(fallar?: string) {
  apiGetMock.mockImplementation((ruta: string) => {
    if (fallar && ruta.startsWith(fallar)) return Promise.reject(new Error('sin red'))
    if (ruta.startsWith('/catalogos/areas')) return Promise.resolve([AREA])
    if (ruta.startsWith('/catalogos/grupos')) return Promise.resolve([GRUPO])
    if (ruta.startsWith('/catalogos/categorias')) return Promise.resolve([CATEGORIA])
    if (ruta.startsWith('/catalogos/marcas')) return Promise.resolve([MARCA])
    if (ruta.startsWith('/proveedores')) return Promise.resolve({ items: [], total: 0, pagina: 1, tamanio: 200 })
    if (ruta === '/catalogos-fiscales/alicuotas-iva') return Promise.resolve(ALICUOTAS)
    if (ruta === '/empresas' || ruta === '/catalogos/listas-precio') return Promise.resolve([])
    if (/^\/(articulos-base|catalogos\/(productos|variantes|presentaciones|unidades-medida))/.test(ruta)) return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

type Usuario = ReturnType<typeof userEvent.setup>

function montar(props: Partial<Parameters<typeof AltaRapidaDeArticuloDeCompra>[0]> = {}) {
  const onCreado = vi.fn()
  const onCancelar = vi.fn()
  const onFormularioCompleto = vi.fn()
  const vista = render(
    <AltaRapidaDeArticuloDeCompra
      precarga={{ campos: { nombre: 'Yerba 1 kg', costoLista: '100', idAlicuotaIva: 3 }, codigoProveedor: 'AB-1' }}
      idProveedor={1}
      costoIncluyeIva
      onCreado={onCreado}
      onCancelar={onCancelar}
      onFormularioCompleto={onFormularioCompleto}
      {...props}
    />,
  )
  return { onCreado, onCancelar, onFormularioCompleto, ...vista }
}

/** Los catálogos llegan después de que el diálogo se pinta: la opción es la única prueba de que aterrizaron. */
async function abrir() {
  const dialogo = await screen.findByRole('dialog', { name: 'Nuevo artículo' })
  await within(dialogo).findByRole('option', { name: 'Almacén' })
  await within(dialogo).findByRole('option', { name: '21%' })
  return dialogo
}

const crear = (dialogo: HTMLElement) => within(dialogo).getByRole('button', { name: 'Crear y usar en la compra' })

async function escribir(usuario: Usuario, campo: HTMLElement, texto: string) {
  await usuario.clear(campo)
  await usuario.type(campo, texto)
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  reiniciarToasts()
  responderCatalogos()
})

describe('AltaRapidaDeArticuloDeCompra — alta', () => {
  it('precarga lo de la fila, completa área por defecto y manda en un solo POST el alta con código de barras y precio General', async () => {
    apiPostMock.mockResolvedValue(articuloCreado())
    const usuario = userEvent.setup()
    const { onCreado } = montar()
    const dialogo = await abrir()

    expect(within(dialogo).getByLabelText('Nombre')).toHaveValue('Yerba 1 kg')
    expect(within(dialogo).getByLabelText('Costo con IVA')).toHaveValue('100,00')
    expect(within(dialogo).getByLabelText('Área')).toHaveValue('4')

    await usuario.type(within(dialogo).getByLabelText('Código de barras'), '7790001')
    await usuario.selectOptions(within(dialogo).getByLabelText('Grupo'), 'Yerbas')
    await escribir(usuario, within(dialogo).getByLabelText('Margen'), '50')
    await usuario.click(crear(dialogo))

    await waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    const [ruta, cuerpo] = apiPostMock.mock.calls[0]
    expect(ruta).toBe('/articulos')
    expect(cuerpo).toMatchObject({
      nombre: 'Yerba 1 kg',
      idArea: 4,
      idGrupo: 7,
      idProveedorHabitual: 1,
      idAlicuotaIva: 3,
      costoLista: 100,
      costoListaPor: 'Unidad',
      costoListaIncluyeIva: true,
      codigoProveedor: 'AB-1',
      codigoBarra: '7790001',
      precioGeneral: 150,
    })
    expect(onCreado).toHaveBeenCalledWith(expect.objectContaining({ id: 77 }), 'AB-1')
  })

  it('si el servidor deja otro proveedor habitual, el código del proveedor de la compra no queda asociado', async () => {
    apiPostMock.mockResolvedValue(articuloCreado({ idProveedorHabitual: 2 }))
    const usuario = userEvent.setup()
    const { onCreado } = montar()
    await usuario.click(crear(await abrir()))

    await waitFor(() => expect(onCreado).toHaveBeenCalledWith(expect.anything(), null))
  })

  it('sin código de barras ni precio, esos campos no viajan', async () => {
    apiPostMock.mockResolvedValue(articuloCreado())
    const usuario = userEvent.setup()
    const { onCreado } = montar()
    await usuario.click(crear(await abrir()))

    await waitFor(() => expect(onCreado).toHaveBeenCalled())
    expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('codigoBarra')
    expect(apiPostMock.mock.calls[0][1]).not.toHaveProperty('precioGeneral')
  })

  it('"Formulario completo" y "Cancelar" avisan a quien lo abrió y no escriben nada', async () => {
    const usuario = userEvent.setup()
    const { onCancelar, onFormularioCompleto } = montar()
    const dialogo = await abrir()

    await usuario.click(within(dialogo).getByRole('button', { name: 'Formulario completo' }))
    await usuario.click(within(dialogo).getByRole('button', { name: 'Cancelar' }))

    expect(onFormularioCompleto).toHaveBeenCalledTimes(1)
    expect(onCancelar).toHaveBeenCalledTimes(1)
    expect(apiPostMock).not.toHaveBeenCalled()
  })

  it('"Formulario completo" lleva todo lo tipeado que el formulario completo también tiene', async () => {
    const usuario = userEvent.setup()
    const { onFormularioCompleto } = montar()
    const dialogo = await abrir()
    await within(dialogo).findByRole('option', { name: 'Infusiones' })
    await within(dialogo).findByRole('option', { name: 'Taragüí' })

    await escribir(usuario, within(dialogo).getByLabelText('Nombre'), 'Yerba corregida')
    await usuario.selectOptions(within(dialogo).getByLabelText('Grupo'), 'Yerbas')
    await usuario.selectOptions(within(dialogo).getByLabelText('Categoría'), 'Infusiones')
    await usuario.selectOptions(within(dialogo).getByLabelText('Marca'), 'Taragüí')
    await usuario.selectOptions(within(dialogo).getByLabelText('Unidad de venta'), 'Peso')
    await usuario.selectOptions(within(dialogo).getByLabelText('IVA'), '4')
    await escribir(usuario, within(dialogo).getByLabelText('Costo con IVA'), '99,5')
    await escribir(usuario, within(dialogo).getByLabelText('Unidades por bulto'), '6')
    await usuario.click(within(dialogo).getByRole('button', { name: 'Formulario completo' }))

    expect(onFormularioCompleto).toHaveBeenCalledWith({
      campos: {
        nombre: 'Yerba corregida',
        idArea: 4,
        idGrupo: 7,
        idCategoria: 8,
        idMarca: 9,
        idAlicuotaIva: 4,
        unidadVenta: 'Peso',
        unidadesPorBulto: '6',
        costoLista: '99.5',
        costoListaPor: 'Unidad',
        costoListaIncluyeIva: true,
        idProveedorHabitual: 1,
      },
      codigoProveedor: 'AB-1',
    })
  })

  it('agrupa costo, margen y precio bajo "Costo y precio de venta", sin leyendas', async () => {
    montar()
    const dialogo = await abrir()

    const grupo = within(dialogo).getByRole('group', { name: 'Costo y precio de venta' })
    for (const campo of ['Costo con IVA', 'Margen', 'Precio de venta']) {
      expect(within(grupo).getByLabelText(campo)).toBeInTheDocument()
    }
    expect(within(grupo).queryByLabelText('Unidades por bulto')).not.toBeInTheDocument()
    expect(dialogo).not.toHaveTextContent('Las listas derivadas')
  })

  it('Escape cierra el alta cuando no está guardando', async () => {
    const usuario = userEvent.setup()
    const { onCancelar } = montar()
    await abrir()

    await usuario.keyboard('{Escape}')

    expect(onCancelar).toHaveBeenCalledTimes(1)
  })

  it('el costo se rotula con o sin IVA según el modo de precios del comprobante', async () => {
    montar({ costoIncluyeIva: false })
    const dialogo = await abrir()

    expect(within(dialogo).getByLabelText('Costo sin IVA')).toBeInTheDocument()
  })
})

describe('AltaRapidaDeArticuloDeCompra — costo, margen y precio ligados', () => {
  it('editar el margen calcula el precio; editar el precio calcula el margen; perder el foco no pisa lo tipeado', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrir()
    const margen = within(dialogo).getByLabelText('Margen')
    const precio = within(dialogo).getByLabelText('Precio de venta')

    await escribir(usuario, margen, '30')
    expect(precio).toHaveValue('130,00')

    await escribir(usuario, precio, '175,5')
    await usuario.tab()
    expect(precio).toHaveValue('175,50')
    expect(margen).toHaveValue('75,50')
  })

  it('editar el costo recalcula el precio con el margen cargado', async () => {
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrir()

    await escribir(usuario, within(dialogo).getByLabelText('Margen'), '20')
    await escribir(usuario, within(dialogo).getByLabelText('Costo con IVA'), '200')

    expect(within(dialogo).getByLabelText('Precio de venta')).toHaveValue('240,00')
  })

  it('con un costo sin IVA, el margen se calcula sobre el costo con IVA y cambiar la alícuota mueve el precio', async () => {
    const usuario = userEvent.setup()
    montar({ costoIncluyeIva: false })
    const dialogo = await abrir()
    await escribir(usuario, within(dialogo).getByLabelText('Margen'), '50')

    expect(within(dialogo).getByLabelText('Precio de venta')).toHaveValue('181,50')

    await usuario.selectOptions(within(dialogo).getByLabelText('IVA'), '4')

    expect(within(dialogo).getByLabelText('Precio de venta')).toHaveValue('165,75')
  })

  it('un precio tipeado no cambia al cambiar la alícuota ni el costo; el margen es el que se rehace', async () => {
    const usuario = userEvent.setup()
    montar({ costoIncluyeIva: false })
    const dialogo = await abrir()
    const precio = within(dialogo).getByLabelText('Precio de venta')
    const margen = within(dialogo).getByLabelText('Margen')
    await escribir(usuario, precio, '140,33')
    await usuario.tab()
    expect(margen).toHaveValue('15,98')

    await usuario.selectOptions(within(dialogo).getByLabelText('IVA'), '4')

    expect(precio).toHaveValue('140,33')
    expect(within(dialogo).getByLabelText('IVA')).toHaveValue('4')
    expect(margen).toHaveValue('27,00')

    await escribir(usuario, within(dialogo).getByLabelText('Costo sin IVA'), '101')
    expect(precio).toHaveValue('140,33')
  })
})

describe('AltaRapidaDeArticuloDeCompra — validación y rechazos', () => {
  it('sin nombre no pide nada: marca el campo, lo enfoca y explica qué falta', async () => {
    const usuario = userEvent.setup()
    montar({ precarga: { campos: { nombre: '', idAlicuotaIva: 3 } } })
    const dialogo = await abrir()

    await usuario.click(crear(dialogo))

    expect(apiPostMock).not.toHaveBeenCalled()
    const descripcion = within(dialogo).getByLabelText('Nombre')
    expect(descripcion).toBeInvalid()
    expect(descripcion).toHaveFocus()
    expect(within(dialogo).getByText('Ingresá el nombre.')).toBeInTheDocument()
  })

  it('un código de barras repetido deja el modal abierto con el motivo en el campo, y se puede corregir y reintentar', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'codigo_barra_duplicado', 'Ya existe ese código de barras en este tenant.'))
    apiPostMock.mockResolvedValueOnce(articuloCreado())
    const usuario = userEvent.setup()
    const { onCreado } = montar()
    const dialogo = await abrir()
    const codigo = within(dialogo).getByLabelText('Código de barras')
    await usuario.type(codigo, '7790001')

    await usuario.click(crear(dialogo))

    expect(await within(dialogo).findByText('Ya hay un artículo con ese código de barras.')).toBeInTheDocument()
    await waitFor(() => expect(codigo).toHaveFocus())
    expect(codigo).toBeInvalid()
    expect(onCreado).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Nuevo artículo' })).toBeInTheDocument()
    expect(crear(dialogo)).toBeEnabled()

    await escribir(usuario, codigo, '7790002')
    expect(within(dialogo).queryByText('Ya hay un artículo con ese código de barras.')).not.toBeInTheDocument()
    await usuario.click(crear(dialogo))

    await waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
    expect(apiPostMock).toHaveBeenCalledTimes(2)
    expect(apiPostMock.mock.calls[1][1]).toMatchObject({ codigoBarra: '7790002' })
  })

  it('un precio rechazado marca el precio; un problema de la lista General se avisa arriba, sin culpar a un campo', async () => {
    apiPostMock.mockRejectedValueOnce(new ErrorApi(400, 'precio_invalido', 'precio'))
    apiPostMock.mockRejectedValueOnce(new ErrorApi(409, 'lista_precio_default_inexistente', 'lista'))
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrir()
    await escribir(usuario, within(dialogo).getByLabelText('Precio de venta'), '10')

    await usuario.click(crear(dialogo))
    expect(await within(dialogo).findByText('El precio no es válido.')).toBeInTheDocument()

    await usuario.click(crear(dialogo))
    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('no hay una lista General')
    expect(within(dialogo).queryByText('El precio no es válido.')).not.toBeInTheDocument()
  })

  it('un error no previsto se muestra arriba con el texto común y el modal sigue abierto', async () => {
    apiPostMock.mockRejectedValue(new Error('sin red'))
    const usuario = userEvent.setup()
    montar()
    const dialogo = await abrir()

    await usuario.click(crear(dialogo))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('No se pudo crear el artículo.')
    expect(crear(dialogo)).toBeEnabled()
  })

  it('un catálogo requerido que no carga lo dice y bloquea el alta', async () => {
    responderCatalogos('/catalogos/areas')
    montar()
    const dialogo = await screen.findByRole('dialog', { name: 'Nuevo artículo' })

    expect(await within(dialogo).findByText(/No se pudieron cargar las áreas\./)).toBeInTheDocument()
    expect(crear(dialogo)).toBeDisabled()
  })

  it.each(['/articulos-base', '/catalogos/productos', '/catalogos/variantes', '/catalogos/presentaciones', '/catalogos/unidades-medida'])(
    'que %s no cargue no frena el alta rápida, que no usa las partes del nombre',
    async (ruta) => {
      responderCatalogos(ruta)
      apiPostMock.mockResolvedValue(articuloCreado())
      const usuario = userEvent.setup()
      const { onCreado } = montar()
      const dialogo = await abrir()

      await usuario.click(crear(dialogo))

      await waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
      expect(within(dialogo).queryByText(/No se pudieron cargar/)).not.toBeInTheDocument()
    },
  )
})

describe('AltaRapidaDeArticuloDeCompra — escritura en vuelo', () => {
  it('dos clics síncronos en "Crear y usar en la compra" emiten un solo POST', async () => {
    let resolver: (a: ArticuloListado) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise<ArticuloListado>((r) => (resolver = r)))
    const { onCreado } = montar()
    const dialogo = await abrir()
    const boton = crear(dialogo)

    act(() => {
      boton.click()
      boton.click()
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    await act(async () => resolver(articuloCreado()))
    await waitFor(() => expect(onCreado).toHaveBeenCalledTimes(1))
  })

  it('mientras guarda queda inerte entera: campos, pie, la × y Escape', async () => {
    apiPostMock.mockImplementation(() => new Promise<ArticuloListado>(() => {}))
    const usuario = userEvent.setup()
    const { onCancelar, onFormularioCompleto } = montar()
    const dialogo = await abrir()

    await usuario.click(crear(dialogo))

    expect(within(dialogo).getByRole('button', { name: 'Creando…' })).toBeDisabled()
    expect(within(dialogo).getByLabelText('Nombre')).toBeDisabled()
    expect(within(dialogo).getByLabelText('Precio de venta')).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Formulario completo' })).toBeDisabled()
    expect(within(dialogo).getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    await usuario.keyboard('{Escape}')
    expect(onCancelar).not.toHaveBeenCalled()
    expect(onFormularioCompleto).not.toHaveBeenCalled()
  })

  it('una respuesta que llega con el modal ya desmontado no avisa a la fila, pero el alta sí se informa', async () => {
    let resolver: (a: ArticuloListado) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise<ArticuloListado>((r) => (resolver = r)))
    const informar = vi.spyOn(toast, 'exito')
    const usuario = userEvent.setup()
    const { onCreado, unmount } = montar()
    await usuario.click(crear(await abrir()))
    unmount()

    await act(async () => resolver(articuloCreado()))

    expect(onCreado).not.toHaveBeenCalled()
    expect(informar).toHaveBeenCalledWith(expect.stringContaining('ART-77'))
    informar.mockRestore()
  })

  it('un rechazo que llega con el modal desmontado no toca nada', async () => {
    let rechazar: (e: unknown) => void = () => {}
    apiPostMock.mockImplementation(() => new Promise<ArticuloListado>((_, r) => (rechazar = r)))
    const usuario = userEvent.setup()
    const { unmount } = montar()
    await usuario.click(crear(await abrir()))
    unmount()

    await act(async () => rechazar(new ErrorApi(409, 'codigo_barra_duplicado', 'x')))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('AltaRapidaDeArticuloDeCompra — apertura', () => {
  it('abre centrado y con el foco en el código de barras', async () => {
    montar()
    const dialogo = await abrir()

    expect(within(dialogo).getByLabelText('Código de barras')).toHaveFocus()
    expect(dialogo.querySelector('.modal-dialog')).toHaveClass('modal-dialog-centered')
  })
})
