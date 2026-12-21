import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clienteDePropuestasAsistente,
  COLUMNAS_ORDENABLES_DE_PROPUESTAS,
  construirQueryDePropuestas,
  esColumnaOrdenableDePropuestas,
  etiquetaDeCampoDelPayload,
  etiquetaDeTipoDePropuesta,
  filtrosDePropuestasVacios,
  paresDelPayload,
  valorDelPayload,
} from './propuestasAsistente'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('./cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}))

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
})

function parametros(query: string) {
  return new URLSearchParams(query.slice(1))
}

describe('filtrosDePropuestasVacios', () => {
  it('arranca en las pendientes, sin tipo ni resumen, en la página 1', () => {
    expect(filtrosDePropuestasVacios()).toEqual({ estado: 'pendiente', tipo: '', resumen: '', pagina: 1, tamanio: 25 })
  })
})

describe('construirQueryDePropuestas', () => {
  it('manda el tamaño de página como limite y nunca como tamanio', () => {
    const consulta = parametros(construirQueryDePropuestas({ ...filtrosDePropuestasVacios(), pagina: 3, tamanio: 50 }))

    expect(consulta.get('limite')).toBe('50')
    expect(consulta.get('pagina')).toBe('3')
    expect(consulta.has('tamanio')).toBe(false)
  })

  it('omite los filtros vacíos y el orden ausente', () => {
    const consulta = parametros(construirQueryDePropuestas({ ...filtrosDePropuestasVacios(), estado: '' }))

    expect([...consulta.keys()].sort()).toEqual(['limite', 'pagina'])
  })

  it('manda estado, tipo y resumen recortado cuando están', () => {
    const consulta = parametros(
      construirQueryDePropuestas({ estado: 'vencida', tipo: 'ajuste_de_stock', resumen: '  cola ', pagina: 1, tamanio: 25 }),
    )

    expect(consulta.get('estado')).toBe('vencida')
    expect(consulta.get('tipo')).toBe('ajuste_de_stock')
    expect(consulta.get('resumen')).toBe('cola')
  })

  it('manda orden y direccion solo con orden', () => {
    const consulta = parametros(
      construirQueryDePropuestas(filtrosDePropuestasVacios(), { columna: 'vence', direccion: 'descendente' }),
    )

    expect(consulta.get('orden')).toBe('vence')
    expect(consulta.get('direccion')).toBe('descendente')
  })
})

describe('columnas ordenables', () => {
  it('son las que el servidor ordena, sin autor', () => {
    expect([...COLUMNAS_ORDENABLES_DE_PROPUESTAS]).toEqual(['creada', 'tipo', 'resumen', 'estado', 'vence'])
    expect(esColumnaOrdenableDePropuestas('vence')).toBe(true)
    expect(esColumnaOrdenableDePropuestas('autor')).toBe(false)
  })
})

describe('clienteDePropuestasAsistente', () => {
  it('listar pide la grilla y devuelve el limite del servidor como tamanio', async () => {
    apiGetMock.mockResolvedValue({ items: [], total: 0, pagina: 2, limite: 50 })

    const pagina = await clienteDePropuestasAsistente.listar({ ...filtrosDePropuestasVacios(), pagina: 2, tamanio: 50 })

    expect(apiGetMock).toHaveBeenCalledWith('/propuestas-asistente?estado=pendiente&pagina=2&limite=50')
    expect(pagina).toEqual({ items: [], total: 0, pagina: 2, tamanio: 50 })
  })

  it('obtener, confirmar y descartar usan las rutas del grupo', async () => {
    apiGetMock.mockResolvedValue({})
    apiPostMock.mockResolvedValue({})

    await clienteDePropuestasAsistente.obtener(7)
    await clienteDePropuestasAsistente.confirmar(7)
    await clienteDePropuestasAsistente.descartar(7)

    expect(apiGetMock).toHaveBeenCalledWith('/propuestas-asistente/7')
    expect(apiPostMock).toHaveBeenNthCalledWith(1, '/propuestas-asistente/7/confirmacion')
    expect(apiPostMock).toHaveBeenNthCalledWith(2, '/propuestas-asistente/7/descarte')
  })
})

describe('etiquetas y payload', () => {
  it('un tipo conocido tiene etiqueta y uno desconocido se muestra con su código', () => {
    expect(etiquetaDeTipoDePropuesta('ajuste_de_stock')).toBe('Ajuste de stock')
    expect(etiquetaDeTipoDePropuesta('tipo_nuevo')).toBe('tipo_nuevo')
  })

  it('las claves camelCase y snake_case se vuelven etiquetas legibles', () => {
    expect(etiquetaDeCampoDelPayload('idPuntoVenta')).toBe('Id punto venta')
    expect(etiquetaDeCampoDelPayload('id_articulo')).toBe('Id articulo')
    expect(etiquetaDeCampoDelPayload('cantidad')).toBe('Cantidad')
  })

  it('los valores nulos, booleanos y compuestos se muestran legibles', () => {
    expect(valorDelPayload(null)).toBe('—')
    expect(valorDelPayload(true)).toBe('Sí')
    expect(valorDelPayload(false)).toBe('No')
    expect(valorDelPayload(3.5)).toBe('3.5')
    expect(valorDelPayload({ a: 1 })).toBe('{"a":1}')
  })

  it('un payload objeto da un par por campo; uno que no es objeto se muestra entero; ausente no da pares', () => {
    expect(paresDelPayload({ idArticulo: 9, observaciones: null })).toEqual([
      ['Id articulo', '9'],
      ['Observaciones', '—'],
    ])
    expect(paresDelPayload('texto')).toEqual([['Datos', 'texto']])
    expect(paresDelPayload(null)).toEqual([])
  })
})
