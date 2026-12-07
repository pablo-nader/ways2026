import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('./cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    put: (...args: unknown[]) => apiPutMock(...args),
    delete: (...args: unknown[]) => apiDeleteMock(...args),
  },
}))

import {
  clienteDeArticulos,
  COLUMNAS_ORDENABLES_DE_ARTICULOS,
  construirQueryDeExportacionDeArticulos,
  construirQueryDeGrillaDeArticulos,
  esColumnaOrdenableDeArticulos,
  filtrosDeGrillaDeArticulosVacios,
} from './articulos'
import type { AltaArticulo, FiltrosDeGrillaDeArticulos } from './tipos'

function filtros(sobrescribir: Partial<FiltrosDeGrillaDeArticulos> = {}): FiltrosDeGrillaDeArticulos {
  return { ...filtrosDeGrillaDeArticulosVacios(), ...sobrescribir }
}

describe('construirQueryDeGrillaDeArticulos', () => {
  it('con todos los filtros en "todos", solo manda pagina y tamanio', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: null }))).toBe('?pagina=1&tamanio=50')
  })

  it('la grilla arranca filtrando activos', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros())).toBe('?activo=true&pagina=1&tamanio=50')
  })

  it('manda idFamilia cuando está seteado y sinFamilia es false', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ idFamilia: 12 }))).toContain('idFamilia=12')
  })

  it('manda sinFamilia=true y omite idFamilia; con ambos seteados gana sinFamilia (XOR)', () => {
    const cadena = construirQueryDeGrillaDeArticulos(filtros({ idFamilia: 12, sinFamilia: true }))
    expect(cadena).toContain('sinFamilia=true')
    expect(cadena).not.toContain('idFamilia=')
  })

  it.each(['con', 'sin', 'negativo'] as const)('manda stock=%s tal cual, y nada con null', (stock) => {
    expect(new URLSearchParams(construirQueryDeGrillaDeArticulos(filtros({ stock }))).get('stock')).toBe(stock)
    expect(construirQueryDeGrillaDeArticulos(filtros({ stock: null }))).not.toContain('stock=')
  })

  it('manda conOfertaVigente con el punto de venta y la lista, antes de la paginación; con null no manda nada', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: null, ofertaVigente: { idPuntoVenta: 7, idListaPrecio: 3 } }))).toBe(
      '?conOfertaVigente=true&idPuntoVenta=7&idListaPrecio=3&pagina=1&tamanio=50',
    )
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: null, ofertaVigente: null }))).toBe('?pagina=1&tamanio=50')
  })

  it('manda codigo recortado, nunca en blanco', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ codigo: '  A001  ' }))).toContain('codigo=A001')
    expect(construirQueryDeGrillaDeArticulos(filtros({ codigo: '   ' }))).not.toContain('codigo=')
  })

  it('manda nombre recortado, nunca en blanco', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ nombre: '  Coca  ' }))).toContain('nombre=Coca')
    expect(construirQueryDeGrillaDeArticulos(filtros({ nombre: '' }))).not.toContain('nombre=')
  })

  it('manda precioDesde/precioHasta solo cuando no son null', () => {
    const cadena = construirQueryDeGrillaDeArticulos(filtros({ precioDesde: 10, precioHasta: 99.5 }))
    expect(cadena).toContain('precioDesde=10')
    expect(cadena).toContain('precioHasta=99.5')
    expect(construirQueryDeGrillaDeArticulos(filtros())).not.toContain('precio')
    expect(construirQueryDeGrillaDeArticulos(filtros({ precioDesde: null, precioHasta: null }))).not.toContain('precio')
  })

  it('precioDesde/precioHasta en 0 SÍ viajan (0 es un filtro válido, no "vacío")', () => {
    const cadena = construirQueryDeGrillaDeArticulos(filtros({ precioDesde: 0 }))
    expect(cadena).toContain('precioDesde=0')
  })

  it('manda idProveedor cuando está seteado y sinProveedor es false', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ idProveedor: 7 }))).toContain('idProveedor=7')
  })

  it('manda sinProveedor=true y omite idProveedor cuando sinProveedor es true', () => {
    const cadena = construirQueryDeGrillaDeArticulos(filtros({ sinProveedor: true }))
    expect(cadena).toContain('sinProveedor=true')
    expect(cadena).not.toContain('idProveedor=')
  })

  /**
   * Cláusula bajo prueba: la exclusión mutua idProveedor/sinProveedor de
   * `construirQueryDeGrillaDeArticulos` — el servidor rechaza mandar los dos (400
   * `filtro_proveedor_ambiguo`), así que esta capa nunca puede ser la que dispare esa
   * ambigüedad, incluso si el llamador (un bug futuro en el estado del filtro) los setea juntos.
   * Mutation-proof-tests: sacar el `if (filtros.sinProveedor)` y dejar los dos `set` sin
   * exclusión hace fallar este test (el resultado incluiría `idProveedor=7` junto a
   * `sinProveedor=true`).
   */
  it('con ambos seteados a la vez, sinProveedor gana y idProveedor nunca viaja (XOR)', () => {
    const cadena = construirQueryDeGrillaDeArticulos(filtros({ idProveedor: 7, sinProveedor: true }))
    expect(cadena).toContain('sinProveedor=true')
    expect(cadena).not.toContain('idProveedor=')
  })

  it('manda activo solo cuando no es null (true y false son valores válidos)', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: true }))).toContain('activo=true')
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: false }))).toContain('activo=false')
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: null }))).not.toContain('activo=')
  })

  it('siempre manda pagina y tamanio, cualquiera sea su valor', () => {
    const cadena = construirQueryDeGrillaDeArticulos(filtros({ pagina: 3, tamanio: 100 }))
    expect(cadena).toContain('pagina=3')
    expect(cadena).toContain('tamanio=100')
  })
})

describe('construirQueryDeGrillaDeArticulos — orden', () => {
  it('sin orden no manda orden ni direccion', () => {
    expect(construirQueryDeGrillaDeArticulos(filtros({ activo: null }), null)).toBe('?pagina=1&tamanio=50')
  })

  it('con orden manda columna y direccion tal cual las espera el servidor, junto a los filtros y la página', () => {
    const parametros = new URLSearchParams(
      construirQueryDeGrillaDeArticulos(filtros({ activo: true, pagina: 2 }), { columna: 'precio', direccion: 'descendente' }),
    )
    expect(parametros.get('orden')).toBe('precio')
    expect(parametros.get('direccion')).toBe('descendente')
    expect(parametros.get('activo')).toBe('true')
    expect(parametros.get('pagina')).toBe('2')
  })

  it('la lista cerrada coincide con las columnas de datos de la grilla y rechaza claves ajenas', () => {
    expect([...COLUMNAS_ORDENABLES_DE_ARTICULOS]).toEqual([
      'codigo',
      'nombre',
      'familia',
      'costo',
      'precio',
      'proveedor',
      'stock',
      'disponibilidad',
      'estado',
    ])
    expect(esColumnaOrdenableDeArticulos('estado')).toBe(true)
    expect(esColumnaOrdenableDeArticulos('familia')).toBe(true)
    expect(esColumnaOrdenableDeArticulos('stock')).toBe(true)
    expect(esColumnaOrdenableDeArticulos('acciones')).toBe(false)
  })

  it('clienteDeArticulos.grilla pide /articulos/grilla con el orden en la query', () => {
    apiGetMock.mockReset()
    apiGetMock.mockResolvedValue({})

    clienteDeArticulos.grilla(filtros(), { columna: 'nombre', direccion: 'ascendente' })

    expect(apiGetMock).toHaveBeenCalledWith('/articulos/grilla?activo=true&orden=nombre&direccion=ascendente&pagina=1&tamanio=50')
  })
})

describe('construirQueryDeExportacionDeArticulos', () => {
  it('manda los mismos filtros y orden que la grilla, formato=xlsx y nunca pagina ni tamanio', () => {
    const f = filtros({ codigo: 'A1', idFamilia: 4, idProveedor: 2, stock: 'negativo', activo: false, pagina: 3, tamanio: 50 })
    const orden = { columna: 'stock', direccion: 'descendente' } as const
    const exportacion = new URLSearchParams(construirQueryDeExportacionDeArticulos(f, orden))
    const grilla = new URLSearchParams(construirQueryDeGrillaDeArticulos(f, orden))

    grilla.delete('pagina')
    grilla.delete('tamanio')
    grilla.set('formato', 'xlsx')
    expect(Object.fromEntries(exportacion)).toEqual(Object.fromEntries(grilla))
    expect(exportacion.has('pagina')).toBe(false)
    expect(exportacion.has('tamanio')).toBe(false)
    expect(exportacion.get('formato')).toBe('xlsx')
  })

  it('sin filtros ni orden manda solo activo=true y el formato', () => {
    expect(construirQueryDeExportacionDeArticulos(filtros())).toBe('?activo=true&formato=xlsx')
  })
})

describe('filtrosDeGrillaDeArticulosVacios', () => {
  it('arranca en la página 1, tamaño 25, solo con el filtro de activos', () => {
    expect(filtrosDeGrillaDeArticulosVacios()).toEqual({
      codigo: '',
      nombre: '',
      idProveedor: null,
      sinProveedor: false,
      idFamilia: null,
      sinFamilia: false,
      stock: null,
      activo: true,
      pagina: 1,
      tamanio: 50,
    })
  })
})

describe('clienteDeArticulos — códigos de proveedor', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
    apiPostMock.mockReset()
  })

  it('listar sin idProveedor no manda el parámetro', () => {
    clienteDeArticulos.listar('leche', false)
    expect(apiGetMock).toHaveBeenCalledWith('/articulos?busqueda=leche')
  })

  it('listar con idProveedor lo manda junto a la búsqueda', () => {
    clienteDeArticulos.listar('AB-12', false, 7)
    expect(apiGetMock).toHaveBeenCalledWith('/articulos?busqueda=AB-12&idProveedor=7')
  })

  it('listar con soloVendibles lo manda como parámetro, solo cuando se pide', () => {
    clienteDeArticulos.listar('leche', false, undefined, { soloVendibles: true })
    expect(apiGetMock).toHaveBeenLastCalledWith('/articulos?busqueda=leche&soloVendibles=true')

    clienteDeArticulos.listar('leche', false, 7, { soloVendibles: true })
    expect(apiGetMock).toHaveBeenLastCalledWith('/articulos?busqueda=leche&idProveedor=7&soloVendibles=true')

    clienteDeArticulos.listar('leche', false, undefined, { soloVendibles: false })
    expect(apiGetMock).toHaveBeenLastCalledWith('/articulos?busqueda=leche')

    clienteDeArticulos.listar('leche', false, undefined, {})
    expect(apiGetMock).toHaveBeenLastCalledWith('/articulos?busqueda=leche')
  })

  it('asociarCodigoProveedor hace POST con idProveedor y codigo al artículo indicado', () => {
    clienteDeArticulos.asociarCodigoProveedor(20, { idProveedor: 7, codigo: 'AB-12' })
    expect(apiPostMock).toHaveBeenCalledWith('/articulos/20/codigos-proveedor', { idProveedor: 7, codigo: 'AB-12' })
  })
})

describe('clienteDeArticulos — familia (doc 10 §3)', () => {
  const alta: AltaArticulo = {
    codigoInterno: null,
    nombre: 'Vainilla',
    descripcion: null,
    idArea: 1,
    idCategoria: null,
    idMarca: null,
    idGrupo: null,
    idProveedorHabitual: null,
    idAlicuotaIva: 1,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    esProducto: true,
    costoLista: null,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: null,
    disponibleParaTodas: true,
    idsEmpresas: null,
    activo: true,
    controlaLote: false,
  }

  beforeEach(() => {
    apiPostMock.mockReset()
    apiPutMock.mockReset()
  })

  it('crear manda idFamilia en el cuerpo del POST /articulos, tal cual', () => {
    clienteDeArticulos.crear({ ...alta, idFamilia: 7 })

    expect(apiPostMock).toHaveBeenCalledExactlyOnceWith('/articulos', { ...alta, idFamilia: 7 })
  })

  it('actualizar manda el alcance en el cuerpo del PUT /articulos/{id}, por nombre', () => {
    const { codigoInterno: _codigoInterno, ...edicion } = alta
    clienteDeArticulos.actualizar(31, { ...edicion, alcance: 'SoloEste' })

    expect(apiPutMock).toHaveBeenCalledExactlyOnceWith('/articulos/31', { ...edicion, alcance: 'SoloEste' })
  })
})

describe('clienteDeArticulos.sugerenciaDePrecio', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
  })

  it('sin empresa pide la ruta pelada', () => {
    clienteDeArticulos.sugerenciaDePrecio(31)

    expect(apiGetMock).toHaveBeenCalledExactlyOnceWith('/articulos/31/sugerencia-precio')
  })

  it('con empresa la manda como idEmpresa en la query', () => {
    clienteDeArticulos.sugerenciaDePrecio(31, 4)

    expect(apiGetMock).toHaveBeenCalledExactlyOnceWith('/articulos/31/sugerencia-precio?idEmpresa=4')
  })
})

describe('clienteDeArticulos — edición de códigos de proveedor', () => {
  beforeEach(() => {
    apiGetMock.mockReset()
    apiPutMock.mockReset()
    apiDeleteMock.mockReset()
  })

  it('codigosProveedor hace GET a la colección del artículo', () => {
    clienteDeArticulos.codigosProveedor(7)

    expect(apiGetMock).toHaveBeenCalledExactlyOnceWith('/articulos/7/codigos-proveedor')
  })

  it('editarCodigoProveedor hace PUT al código con { codigo }', () => {
    clienteDeArticulos.editarCodigoProveedor(7, 12, 'ABC-1')

    expect(apiPutMock).toHaveBeenCalledExactlyOnceWith('/articulos/7/codigos-proveedor/12', { codigo: 'ABC-1' })
  })

  it('reactivar hace POST sin cuerpo a /articulos/{id}/reactivar', () => {
    clienteDeArticulos.reactivar(7)

    expect(apiPostMock).toHaveBeenCalledWith('/articulos/7/reactivar')
  })

  it('eliminarCodigoProveedor hace DELETE al código', () => {
    clienteDeArticulos.eliminarCodigoProveedor(7, 12)

    expect(apiDeleteMock).toHaveBeenCalledExactlyOnceWith('/articulos/7/codigos-proveedor/12')
  })
})
