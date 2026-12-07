import { describe, expect, it, vi } from 'vitest'
import { aAlta, formularioVacio } from '../articulos/FormularioArticulo'
import {
  aAltaRapida,
  erroresDeAltaRapida, etiquetaDeAlicuota,
  formularioInicialDeAltaRapida,
  precargaDeAltaCompleta,
  PRECIO_MAXIMO,
  rechazoDeAltaRapida,
  type ContextoDeAltaRapida,
  type FormularioDeAltaRapida,
} from './altaRapidaDeArticulo'

vi.mock('../../api/cliente', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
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

const EFECTIVOS = { idArea: 4, idAlicuotaIva: 3 }
const CONTEXTO: ContextoDeAltaRapida = { idProveedor: 1, codigoProveedor: ' AB-1 ', costoIncluyeIva: true }

function formulario(sobrescribir: Partial<FormularioDeAltaRapida> = {}): FormularioDeAltaRapida {
  return { ...formularioInicialDeAltaRapida({}), nombre: 'Yerba 1 kg', ...sobrescribir }
}

describe('formularioInicialDeAltaRapida', () => {
  it('toma de la precarga de la fila el nombre, el costo y la alícuota, y deja el resto vacío', () => {
    const f = formularioInicialDeAltaRapida({ campos: { nombre: 'Yerba', costoLista: '123.45', idAlicuotaIva: 3 } })
    expect(f).toEqual({
      nombre: 'Yerba',
      codigoBarra: '',
      idArea: '',
      idCategoria: '',
      idMarca: '',
      idGrupo: '',
      idAlicuotaIva: 3,
      unidadVenta: 'Unidad',
      unidadesPorBulto: '',
      costo: 123.45,
      margen: null,
      precio: null,
    })
  })

  it('sin costo en la fila no inventa uno', () => {
    expect(formularioInicialDeAltaRapida({ campos: { costoLista: '' } }).costo).toBeNull()
    expect(formularioInicialDeAltaRapida({}).costo).toBeNull()
  })
})

describe('unidades por bulto', () => {
  it('viaja como número en el alta y como texto al formulario completo; vacío viaja nulo', () => {
    expect(aAltaRapida(formulario({ unidadesPorBulto: '12,5' }), EFECTIVOS, CONTEXTO).unidadesPorBulto).toBe(12.5)
    expect(aAltaRapida(formulario(), EFECTIVOS, CONTEXTO).unidadesPorBulto).toBeNull()
    expect(precargaDeAltaCompleta(formulario({ unidadesPorBulto: '6' }), EFECTIVOS, CONTEXTO).campos?.unidadesPorBulto).toBe('6')
  })

  it('lo que no entra en la columna es un error del campo, y el rechazo del servidor también', () => {
    expect(erroresDeAltaRapida(formulario({ unidadesPorBulto: '100000000' }), EFECTIVOS).unidadesPorBulto).toBeDefined()
    expect(erroresDeAltaRapida(formulario({ unidadesPorBulto: '99999999,99' }), EFECTIVOS).unidadesPorBulto).toBeUndefined()
    expect(rechazoDeAltaRapida(new ErrorApi(400, 'unidades_por_bulto_invalido', 'x')).campo).toBe('unidadesPorBulto')
  })
})

describe('erroresDeAltaRapida', () => {
  it('un formulario completo no tiene errores', () => {
    expect(erroresDeAltaRapida(formulario({ costo: 10, precio: 15 }), EFECTIVOS)).toEqual({})
  })

  it('exige descripción, área e IVA, y el código de barras no pasa de 50 caracteres', () => {
    const errores = erroresDeAltaRapida(formulario({ nombre: '   ', codigoBarra: 'x'.repeat(51) }), { idArea: '', idAlicuotaIva: '' })
    expect(Object.keys(errores).sort()).toEqual(['codigoBarra', 'idAlicuotaIva', 'idArea', 'nombre'])
  })

  it('el precio no puede ser negativo ni pasar del tope de la columna', () => {
    expect(erroresDeAltaRapida(formulario({ precio: -1 }), EFECTIVOS).precio).toBeDefined()
    expect(erroresDeAltaRapida(formulario({ precio: PRECIO_MAXIMO }), EFECTIVOS).precio).toBeUndefined()
    expect(erroresDeAltaRapida(formulario({ precio: PRECIO_MAXIMO + 1 }), EFECTIVOS).precio).toBeDefined()
    expect(erroresDeAltaRapida(formulario({ precio: 0 }), EFECTIVOS).precio).toBeUndefined()
  })
})

describe('aAltaRapida', () => {
  it('arma el alta con el proveedor de la compra, el código del proveedor, el código de barras y el precio General', () => {
    const alta = aAltaRapida(
      formulario({ codigoBarra: ' 7790001 ', costo: 100, precio: 150, idGrupo: 7, unidadVenta: 'Peso' }),
      EFECTIVOS,
      CONTEXTO,
    )
    expect(alta).toMatchObject({
      codigoInterno: null,
      nombre: 'Yerba 1 kg',
      idArea: 4,
      idGrupo: 7,
      idCategoria: null,
      idMarca: null,
      idProveedorHabitual: 1,
      idAlicuotaIva: 3,
      unidadVenta: 'Peso',
      costoLista: 100,
      costoListaPor: 'Unidad',
      costoListaIncluyeIva: true,
      codigoProveedor: 'AB-1',
      codigoBarra: '7790001',
      precioGeneral: 150,
    })
  })

  it('un campo opcional vacío no viaja: código de barras en blanco, sin precio y sin código de proveedor', () => {
    const alta = aAltaRapida(formulario({ codigoBarra: '  ', precio: null }), EFECTIVOS, { ...CONTEXTO, codigoProveedor: '  ' })
    expect(alta).not.toHaveProperty('codigoBarra')
    expect(alta).not.toHaveProperty('precioGeneral')
    expect(alta).not.toHaveProperty('codigoProveedor')
  })

  it('un precio 0 sí viaja: es un precio, no la ausencia de uno', () => {
    expect(aAltaRapida(formulario({ precio: 0 }), EFECTIVOS, CONTEXTO).precioGeneral).toBe(0)
  })

  it('sin proveedor en la compra no hay proveedor habitual ni código que asociarle', () => {
    const alta = aAltaRapida(formulario(), EFECTIVOS, { ...CONTEXTO, idProveedor: null })
    expect(alta.idProveedorHabitual).toBeNull()
    expect(alta).not.toHaveProperty('codigoProveedor')
  })

  it('declara el costo con o sin IVA según el modo de precios del comprobante', () => {
    expect(aAltaRapida(formulario({ costo: 5 }), EFECTIVOS, { ...CONTEXTO, costoIncluyeIva: false }).costoListaIncluyeIva).toBe(false)
  })

  it('usa los mismos valores por defecto que el alta completa', () => {
    const alta = aAltaRapida(formulario(), EFECTIVOS, CONTEXTO)
    expect(alta).toMatchObject({
      esProducto: true,
      activo: true,
      controlaLote: false,
      disponibleParaTodas: true,
      idsEmpresas: null,
      descuentoProveedor: 0,
      impuestoInterno: 0,
      acumulaEnVenta: true,
      unidadesPorBulto: null,
      teclaAtajo: null,
    })
  })

  it('el alta del formulario completo no lleva código de barras ni precio General; la rápida sí cuando se tipearon', () => {
    const completa = aAlta({ ...formularioVacio(), nombre: 'X', idArea: 1, idAlicuotaIva: 1 })
    expect(completa).not.toHaveProperty('codigoBarra')
    expect(completa).not.toHaveProperty('precioGeneral')

    const rapida = aAltaRapida(formulario({ codigoBarra: '7790001', precio: 150 }), EFECTIVOS, CONTEXTO)
    expect(rapida).toMatchObject({ codigoBarra: '7790001', precioGeneral: 150 })
  })
})

describe('rechazoDeAltaRapida', () => {
  const rechazo = (estado: number, codigo: string) => rechazoDeAltaRapida(new ErrorApi(estado, codigo, 'texto del servidor'))

  it('un código de barras repetido o demasiado largo es del campo', () => {
    expect(rechazo(409, 'codigo_barra_duplicado')).toEqual({ campo: 'codigoBarra', mensaje: 'Ya hay un artículo con ese código de barras.' })
    expect(rechazo(400, 'codigo_barra_muy_largo').campo).toBe('codigoBarra')
  })

  it('un precio inválido o con familia es del campo del precio', () => {
    expect(rechazo(400, 'precio_invalido').campo).toBe('precio')
    expect(rechazo(400, 'precio_general_con_familia').campo).toBe('precio')
  })

  it('los problemas de la lista General son del formulario entero y proponen seguir sin precio', () => {
    for (const codigo of ['lista_precio_default_inexistente', 'lista_no_es_fija']) {
      const r = rechazo(codigo === 'lista_precio_default_inexistente' ? 409 : 400, codigo)
      expect(r.campo).toBeNull()
      expect(r.mensaje).toContain('sin precio')
    }
  })

  it('lo no previsto usa el mensaje común de una escritura fallida', () => {
    expect(rechazoDeAltaRapida(new Error('sin red')).campo).toBeNull()
    expect(rechazoDeAltaRapida(new Error('sin red')).mensaje).toContain('No se pudo crear el artículo.')
    expect(rechazo(409, 'codigo_proveedor_duplicado').campo).toBeNull()
  })
})

describe('etiquetaDeAlicuota', () => {
  it.each([
    [{ nombre: '21%', porcentaje: 21 }, '21%'],
    [{ nombre: 'Exento', porcentaje: 0 }, 'Exento (0%)'],
    [{ nombre: 'Reducida', porcentaje: 10.5 }, 'Reducida (10,5%)'],
  ])('%j se rotula %s, sin repetir el porcentaje', (alicuota, etiqueta) => {
    expect(etiquetaDeAlicuota(alicuota)).toBe(etiqueta)
  })
})
