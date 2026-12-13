import { describe, expect, it } from 'vitest'
import { aAlta, aEdicion, aFormulario, formularioVacio } from '../FormularioArticulo'
import type { ArticuloListado } from '../../../api/tipos'
import {
  componerNombre,
  nombreVigente,
  sinNombreAutomatico,
  tamanoDesdeTexto,
  tamanoInvalido,
  tieneNombre,
} from './nombreDeArticulo'

const catalogos = {
  productos: [{ id: 1, nombre: 'Shampoo', activo: true, idEmpresa: null }],
  marcas: [{ id: 2, nombre: 'Sedal', activo: true, idEmpresa: null }],
  variantes: [{ id: 3, nombre: 'Ceramidas', activo: true, idEmpresa: null }],
  presentaciones: [{ id: 4, nombre: 'Doypack', abreviatura: 'DP', articulos: 0, activo: true, idEmpresa: null }],
  unidadesDeMedida: [{ id: 5, nombre: 'Mililitro', abreviatura: 'ml', activo: true, idEmpresa: null }],
}

const automatico = {
  ...formularioVacio(),
  nombre: 'Guardado',
  idProducto: 1 as const,
  idMarca: 2 as const,
  idVariante: 3 as const,
  idPresentacion: 4 as const,
  tamano: '300',
  idUnidadMedida: 5 as const,
}

describe('componerNombre', () => {
  it('une producto, marca, variante, abreviatura de la presentación y tamaño con su unidad', () => {
    expect(
      componerNombre({
        producto: 'Shampoo',
        marca: 'Sedal',
        variante: 'Ceramidas',
        abreviaturaPresentacion: 'DP',
        tamano: 473,
        abreviaturaUnidad: 'ml',
      }),
    ).toBe('Shampoo Sedal Ceramidas DP 473ml')
  })

  it.each([
    [{ tamano: 12, abreviaturaUnidad: 'un' }, 'x12'],
    [{ tamano: 12, abreviaturaUnidad: ' UN ' }, 'x12'],
    [{ tamano: 1.5, abreviaturaUnidad: 'l' }, '1,5l'],
    [{ tamano: 7, abreviaturaUnidad: null }, '7'],
    [{ tamano: 0, abreviaturaUnidad: 'l' }, ''],
    [{ tamano: null, abreviaturaUnidad: 'l' }, ''],
  ])('el tamaño %j se escribe "%s"', (partes, esperado) => {
    expect(componerNombre(partes)).toBe(esperado)
  })

  it('recorta las partes y saltea las vacías', () => {
    expect(componerNombre({ producto: ' Arroz ', marca: '', variante: '   ' })).toBe('Arroz')
  })
})

describe('tamaño tipeado', () => {
  it.each([
    ['', null, false],
    ['1,5', 1.5, false],
    ['0.125', 0.125, false],
    ['0', null, true],
    ['1,2345', null, true],
    ['abc', null, true],
  ])('"%s"', (texto, valor, invalido) => {
    expect(tamanoDesdeTexto(texto)).toBe(valor)
    expect(tamanoInvalido(texto)).toBe(invalido)
  })
})

describe('nombreVigente', () => {
  it('automático: se compone con lo elegido', () => {
    expect(nombreVigente(automatico, catalogos)).toBe('Shampoo Sedal Ceramidas DP 300ml')
  })

  it('personalizado: es el tipeado', () => {
    expect(nombreVigente({ ...automatico, nombrePersonalizado: true }, catalogos)).toBe('Guardado')
  })

  it('con una parte que el catálogo no trae, muestra el guardado y no uno incompleto', () => {
    expect(nombreVigente({ ...automatico, idVariante: 99 }, catalogos)).toBe('Guardado')
  })

  it('tieneNombre: automático pide alguna parte; la unidad sola no alcanza', () => {
    expect(tieneNombre(formularioVacio())).toBe(false)
    expect(tieneNombre({ ...formularioVacio(), idUnidadMedida: 5 })).toBe(false)
    expect(tieneNombre({ ...formularioVacio(), tamano: '3' })).toBe(true)
    expect(tieneNombre({ ...formularioVacio(), nombrePersonalizado: true, nombre: ' ' })).toBe(false)
  })

  it('sinNombreAutomatico ignora el texto solo cuando el nombre es automático', () => {
    expect(sinNombreAutomatico(automatico).nombre).toBe('')
    expect(sinNombreAutomatico({ ...automatico, nombrePersonalizado: true }).nombre).toBe('Guardado')
  })
})

describe('lo que viaja del nombre', () => {
  it.each([
    ['alta', aAlta],
    ['edición', aEdicion],
  ])('%s automática: sin nombre y con las características', (_, construir) => {
    const datos = construir(automatico)
    expect(datos.nombre).toBeNull()
    expect(datos.idMarca).toBe(2)
    expect(datos.caracteristicas).toEqual({
      idArticuloBase: null,
      idProducto: 1,
      idVariante: 3,
      idPresentacion: 4,
      tamano: 300,
      idUnidadMedida: 5,
      nombrePersonalizado: false,
    })
  })

  it.each([
    ['alta', aAlta],
    ['edición', aEdicion],
  ])('%s personalizada: el nombre y las características', (_, construir) => {
    const datos = construir({ ...automatico, nombre: ' Mi nombre ', nombrePersonalizado: true })
    expect(datos.nombre).toBe('Mi nombre')
    expect(datos.caracteristicas?.nombrePersonalizado).toBe(true)
    expect(datos.caracteristicas?.idProducto).toBe(1)
  })

  it('con artículo base no manda producto ni variante: los copia el servidor', () => {
    const datos = aEdicion({ ...automatico, idArticuloBase: 9 })
    expect(datos.caracteristicas).toMatchObject({ idArticuloBase: 9, idProducto: null, idVariante: null })
  })

  const listado = {
    id: 1,
    codigoInterno: 'A1',
    nombre: 'Guardado',
    descripcion: null,
    idArea: 1,
    idAlicuotaIva: 1,
    unidadVenta: 'Unidad',
    unidadesPorBulto: null,
    costoLista: null,
    costoListaPor: null,
    idsEmpresas: [],
    idArticuloBase: 9,
    idProducto: 1,
    idVariante: 3,
    idPresentacion: 4,
    tamano: 1.5,
    idUnidadMedida: 5,
    nombrePersonalizado: false,
  } as unknown as ArticuloListado

  it('aFormulario trae las características guardadas, con coma decimal en el tamaño', () => {
    expect(aFormulario(listado)).toMatchObject({
      idArticuloBase: 9,
      idProducto: 1,
      idVariante: 3,
      idPresentacion: 4,
      tamano: '1,5',
      idUnidadMedida: 5,
      nombrePersonalizado: false,
    })
  })

  it('un artículo sin el dato se toma como personalizado, para no perder su nombre', () => {
    const { nombrePersonalizado: _, ...sinDato } = listado
    expect(aFormulario(sinDato as ArticuloListado).nombrePersonalizado).toBe(true)
  })
})
