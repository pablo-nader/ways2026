import { describe, expect, it } from 'vitest'
import { ErrorApi } from '../../../api/cliente'
import type { FamiliaDetalle, ListaPrecioListado, ValoresCompartidosDeLaFamilia } from '../../../api/tipos'
import {
  construirGuardadoDeAlta,
  contextoDeBloqueo,
  conDefaultsTardios,
  descripcionDeLaDerivada,
  estadoConFamilia,
  estadoConFamiliaNueva,
  estadoInicial,
  mensajeDeGuardadoRechazado,
  motivosDeBloqueo,
  pestanasConCambios,
  precioDeLaLista,
  type EstadoDelEditor,
} from './estadoDelEditor'

const defaults = { idArea: 1, idAlicuotaIva: 21 }

function lista(sobrescribir: Partial<ListaPrecioListado>): ListaPrecioListado {
  return {
    id: 1,
    nombre: 'Minorista',
    idEmpresa: null,
    activo: true,
    esDefault: false,
    modo: 'Fija',
    idListaBase: null,
    porcentaje: null,
    ...sobrescribir,
  } as ListaPrecioListado
}

const LISTAS = [
  lista({ id: 1, nombre: 'Minorista', esDefault: true }),
  lista({ id: 2, nombre: 'Mayorista' }),
  lista({ id: 3, nombre: 'Online', modo: 'Derivada', idListaBase: 1, porcentaje: 5 }),
  lista({ id: 4, nombre: 'Empleados', modo: 'Derivada', idListaBase: 1, porcentaje: -15 }),
]

function conNombre(estado: EstadoDelEditor, nombre = 'Coca'): EstadoDelEditor {
  return { ...estado, formulario: { ...estado.formulario, nombre, nombrePersonalizado: true } }
}

const referencia: ValoresCompartidosDeLaFamilia = {
  idArea: 7,
  idCategoria: 2,
  idGrupo: 3,
  idProveedorHabitual: 4,
  idAlicuotaIva: 21,
  unidadVenta: 'Peso',
  unidadesPorBulto: 12,
  esProducto: true,
  controlaLote: true,
  acumulaEnVenta: false,
  costoLista: 150,
  costoListaPor: 'Unidad',
  costoListaIncluyeIva: true,
  descuentoProveedor: 5,
  impuestoInterno: 0,
  costoNominal: 142.5,
}

function familia(sobrescribir: Partial<FamiliaDetalle> = {}): FamiliaDetalle {
  return {
    id: 9,
    nombre: 'Gaseosas',
    activo: true,
    articulos: [],
    valores: referencia,
    precios: [
      { idListaPrecio: 1, estado: { vigente: 2950, pendiente: null } },
      { idListaPrecio: 2, estado: { vigente: null, pendiente: null } },
    ],
    ...sobrescribir,
  }
}

describe('estadoInicial / estadoConFamilia', () => {
  it('el alta en blanco arranca con el área y la alícuota por defecto y todo disponible', () => {
    const e = estadoInicial(defaults)
    expect(e.formulario).toMatchObject({ idArea: 1, idAlicuotaIva: 21, idFamilia: '', nombreFamiliaNueva: '', activo: true })
    expect(e).toMatchObject({ disponibleVenta: true, disponibleOnline: true, codigosBarra: [], codigosProveedor: [], imagen: null })
  })

  it('con familia toma los dieciséis campos compartidos y los precios vigentes de las listas con precio', () => {
    const e = estadoConFamilia(defaults, familia())
    expect(e.formulario).toMatchObject({ idFamilia: 9, idArea: 7, unidadVenta: 'Peso', unidadesPorBulto: '12', costoLista: '150' })
    expect(e.precios).toEqual({ 1: 2950 })
  })

  it('con familia nueva anota el nombre recortado y no toca los campos', () => {
    const e = estadoConFamiliaNueva(defaults, '  Gaseosas ')
    expect(e.formulario).toMatchObject({ nombreFamiliaNueva: 'Gaseosas', idFamilia: '', idArea: 1 })
  })

  it('los defaults tardíos completan solo lo vacío', () => {
    const vacio = estadoInicial({ idArea: '', idAlicuotaIva: '' })
    const completo = conDefaultsTardios(vacio, defaults)
    expect(completo.formulario).toMatchObject({ idArea: 1, idAlicuotaIva: 21 })

    const elegido = { ...vacio, formulario: { ...vacio.formulario, idArea: 5 as const } }
    expect(conDefaultsTardios(elegido, defaults).formulario.idArea).toBe(5)
    expect(conDefaultsTardios(completo, { idArea: 9, idAlicuotaIva: 9 })).toBe(completo)
  })
})

describe('pestanasConCambios', () => {
  const base = estadoInicial(defaults)

  it('sin tocar nada ninguna pestaña tiene cambios', () => {
    expect(pestanasConCambios(base, base).size).toBe(0)
  })

  it('un campo de identificación ensucia solo General', () => {
    expect([...pestanasConCambios(conNombre(base), base)]).toEqual(['general'])
  })

  it.each([
    ['tamano', '500'],
    ['idPresentacion', 4],
    ['idUnidadMedida', 5],
  ])('%s ensucia solo General', (campo, valor) => {
    const cambiado = { ...base, formulario: { ...base.formulario, [campo]: valor } }
    expect([...pestanasConCambios(cambiado, base)]).toEqual(['general'])
  })

  it('el costo, la alícuota y los precios ensucian Precios', () => {
    const costo = { ...base, formulario: { ...base.formulario, costoLista: '10' } }
    const iva = { ...base, formulario: { ...base.formulario, idAlicuotaIva: 3 as const } }
    const precio = { ...base, precios: { 1: 100 } }
    expect([...pestanasConCambios(costo, base)]).toEqual(['precios'])
    expect([...pestanasConCambios(iva, base)]).toEqual(['precios'])
    expect([...pestanasConCambios(precio, base)]).toEqual(['precios'])
  })

  it('un precio vaciado vuelve a limpio', () => {
    expect(pestanasConCambios({ ...base, precios: { 1: null } }, base).size).toBe(0)
  })

  it('los códigos ensucian Códigos, pero una fila vacía no', () => {
    expect([...pestanasConCambios({ ...base, codigosBarra: ['7790'] }, base)]).toEqual(['codigos'])
    expect([...pestanasConCambios({ ...base, codigosProveedor: [{ idProveedor: 2, codigo: '' }] }, base)]).toEqual(['codigos'])
    expect(pestanasConCambios({ ...base, codigosBarra: ['  '], codigosProveedor: [{ idProveedor: '', codigo: '' }] }, base).size).toBe(0)
  })

  it('la disponibilidad y la imagen ensucian General; destildar y volver a tildar una empresa no', () => {
    expect([...pestanasConCambios({ ...base, disponibleVenta: false }, base)]).toEqual(['general'])
    expect([...pestanasConCambios({ ...base, imagen: new File(['x'], 'a.png', { type: 'image/png' }) }, base)]).toEqual(['general'])
    const conEmpresas = { ...base, formulario: { ...base.formulario, disponibleParaTodas: false, idsEmpresas: [1, 2] } }
    const reordenado = { ...conEmpresas, formulario: { ...conEmpresas.formulario, idsEmpresas: [2, 1] } }
    expect(pestanasConCambios(reordenado, conEmpresas).size).toBe(0)
  })

  it('lo prellenado por la familia es la base: no cuenta como cambio', () => {
    const conFamilia = estadoConFamilia(defaults, familia())
    expect(pestanasConCambios(conFamilia, conFamilia).size).toBe(0)
  })
})

describe('motivosDeBloqueo', () => {
  const entorno = { familias: [], contexto: { deFamilia: false, familiaLista: true, desglosa: false }, catalogosFallidos: false }

  it('un alta en blanco exige el nombre', () => {
    expect(motivosDeBloqueo(estadoInicial(defaults), entorno)).toEqual(['nombre'])
    expect(motivosDeBloqueo(conNombre(estadoInicial(defaults)), entorno)).toEqual([])
  })

  it('sin área ni alícuota (catálogos que no cargaron) bloquea', () => {
    const e = conNombre(estadoInicial({ idArea: '', idAlicuotaIva: '' }))
    expect(motivosDeBloqueo(e, { ...entorno, catalogosFallidos: true })).toEqual(['catalogos', 'area', 'alicuota'])
  })

  it('un costo por bulto exige las unidades por bulto', () => {
    const e = conNombre(estadoInicial(defaults))
    const porBulto = { ...e, formulario: { ...e.formulario, costoListaPor: 'Bulto' as const } }
    expect(motivosDeBloqueo(porBulto, entorno)).toEqual(['bulto'])
    expect(motivosDeBloqueo({ ...porBulto, formulario: { ...porBulto.formulario, unidadesPorBulto: '6' } }, entorno)).toEqual([])
  })

  it('el alta en blanco arranca sin unidades por bulto (sin bulto), disponible a la venta y online', () => {
    const e = estadoInicial(defaults)
    expect([e.formulario.unidadesPorBulto, e.disponibleVenta, e.disponibleOnline]).toEqual(['', true, true])
  })

  it('para algunas empresas exige al menos una', () => {
    const e = conNombre(estadoInicial(defaults))
    const algunas = { ...e, formulario: { ...e.formulario, disponibleParaTodas: false } }
    expect(motivosDeBloqueo(algunas, entorno)).toEqual(['empresas'])
  })

  it('la familia elegida tiene que haber cargado', () => {
    const e = conNombre(estadoConFamilia(defaults, familia()))
    expect(motivosDeBloqueo(e, { ...entorno, contexto: contextoDeBloqueo(e.formulario, null) })).toEqual(['familia'])
    expect(motivosDeBloqueo(e, { ...entorno, contexto: contextoDeBloqueo(e.formulario, familia()) })).toEqual([])
  })

  it('el nombre de la familia nueva se valida contra las existentes', () => {
    const e = conNombre(estadoConFamiliaNueva(defaults, 'gaseosas'))
    const existente = { id: 1, nombre: 'Gaseosas', activo: true, cantidadArticulos: 2 }
    expect(motivosDeBloqueo(e, { ...entorno, familias: [existente] })).toEqual(['familia_nueva'])
    expect(motivosDeBloqueo(e, entorno)).toEqual([])
  })

  it('un código de barra repetido y un código de proveedor incompleto o repetido bloquean', () => {
    const e = conNombre(estadoInicial(defaults))
    expect(motivosDeBloqueo({ ...e, codigosBarra: ['1', ' 1 ', ''] }, entorno)).toEqual(['codigo_barra_repetido'])
    expect(motivosDeBloqueo({ ...e, codigosProveedor: [{ idProveedor: '', codigo: 'X1' }] }, entorno)).toEqual(['codigo_proveedor_incompleto'])
    expect(
      motivosDeBloqueo(
        {
          ...e,
          codigosProveedor: [
            { idProveedor: 2, codigo: 'X1' },
            { idProveedor: 2, codigo: 'X1' },
          ],
        },
        entorno,
      ),
    ).toEqual(['codigo_proveedor_repetido'])
  })
})

describe('construirGuardadoDeAlta', () => {
  it('manda todo junto: datos, disponibilidad, códigos y precios de listas fijas', () => {
    const e = conNombre({
      ...estadoInicial(defaults),
      disponibleVenta: false,
      codigosBarra: ['7790001', '', ' 7790002 '],
      codigosProveedor: [
        { idProveedor: 4, codigo: ' CC225 ' },
        { idProveedor: '', codigo: '' },
        { idProveedor: 5, codigo: '' },
      ],
      precios: { 1: 2950, 2: null, 3: 1 },
    })
    const g = construirGuardadoDeAlta(e, LISTAS)

    expect(g.datos).toMatchObject({ nombre: 'Coca', idArea: 1, idAlicuotaIva: 21 })
    expect(g.datos).not.toHaveProperty('codigoProveedor')
    expect(g.disponibleVenta).toBe(false)
    expect(g.disponibleOnline).toBe(true)
    expect(g.codigosBarra).toEqual(['7790001', '7790002'])
    expect(g.codigosProveedor).toEqual([{ idProveedor: 4, codigo: 'CC225' }])
    // la lista 3 es derivada: nunca viaja un precio para ella
    expect(g.precios).toEqual([{ idListaPrecio: 1, precio: 2950 }])
  })

  it('sin códigos ni precios esas claves no viajan', () => {
    const g = construirGuardadoDeAlta(conNombre(estadoInicial(defaults)), LISTAS)
    expect(g).not.toHaveProperty('codigosBarra')
    expect(g).not.toHaveProperty('codigosProveedor')
    expect(g).not.toHaveProperty('precios')
  })

  it('con familia existente nunca manda precios, aunque los tenga prellenados', () => {
    const e = conNombre(estadoConFamilia(defaults, familia()))
    expect(e.precios).toEqual({ 1: 2950 })
    const g = construirGuardadoDeAlta(e, LISTAS)
    expect(g.datos.idFamilia).toBe(9)
    expect(g).not.toHaveProperty('precios')
  })

  it('con familia nueva sí manda los precios y el nombre de la familia', () => {
    const e = conNombre({ ...estadoConFamiliaNueva(defaults, 'Gaseosas'), precios: { 2: 100 } })
    const g = construirGuardadoDeAlta(e, LISTAS)
    expect(g.datos).toMatchObject({ nombreFamiliaNueva: 'Gaseosas' })
    expect(g.datos.idFamilia ?? null).toBeNull()
    expect(g.precios).toEqual([{ idListaPrecio: 2, precio: 100 }])
  })

  it('un subconjunto de empresas viaja solo con "para todas" apagado', () => {
    const e = conNombre(estadoInicial(defaults))
    const todas = construirGuardadoDeAlta({ ...e, formulario: { ...e.formulario, idsEmpresas: [3] } }, LISTAS)
    expect(todas.datos.idsEmpresas).toBeNull()
    const algunas = construirGuardadoDeAlta(
      { ...e, formulario: { ...e.formulario, disponibleParaTodas: false, idsEmpresas: [3, 5] } },
      LISTAS,
    )
    expect(algunas.datos).toMatchObject({ disponibleParaTodas: false, idsEmpresas: [3, 5] })
  })

  it('un artículo por importe nunca viaja como online, aunque el interruptor siga encendido', () => {
    const e = conNombre(estadoInicial(defaults))
    const g = construirGuardadoDeAlta({ ...e, formulario: { ...e.formulario, unidadVenta: 'Importe', acumulaEnVenta: false } }, LISTAS)
    expect(g.disponibleOnline).toBe(false)
    expect(g.datos).toMatchObject({ acumulaEnVenta: false })
  })
})

describe('precios de listas derivadas', () => {
  const precios = { 1: 2950 }

  it('la derivada sale de su base con el porcentaje, a 2 decimales', () => {
    expect(precioDeLaLista(LISTAS[2], LISTAS, precios)).toBe(3097.5)
    expect(precioDeLaLista(LISTAS[3], LISTAS, precios)).toBe(2507.5)
  })

  it('sin precio en la base no hay precio derivado', () => {
    expect(precioDeLaLista(LISTAS[2], LISTAS, {})).toBeNull()
  })

  it('una cadena cíclica termina en null', () => {
    const a = lista({ id: 10, modo: 'Derivada', idListaBase: 11, porcentaje: 1 })
    const b = lista({ id: 11, modo: 'Derivada', idListaBase: 10, porcentaje: 1 })
    expect(precioDeLaLista(a, [a, b], {})).toBeNull()
  })

  it('la descripción nombra la base y el porcentaje con signo', () => {
    expect(descripcionDeLaDerivada(LISTAS[2], LISTAS)).toBe('Minorista +5 %')
    expect(descripcionDeLaDerivada(LISTAS[3], LISTAS)).toBe('Minorista −15 %')
    expect(descripcionDeLaDerivada(lista({ modo: 'Derivada', idListaBase: 1, porcentaje: 2.5 }), LISTAS)).toBe('Minorista +2,5 %')
  })
})

describe('mensajeDeGuardadoRechazado', () => {
  it.each([
    ['codigo_barra_repetido', 'Hay un código de barra repetido en la lista.'],
    ['codigo_proveedor_repetido', 'Hay un código de proveedor repetido en la lista.'],
    ['lista_de_precio_repetida', 'Hay una lista de precios repetida.'],
    ['precios_de_la_familia', 'Los precios los toma de la familia: no se cargan acá.'],
    ['articulo_por_importe_no_publicable', 'Un artículo por importe no puede estar disponible online.'],
    ['datos_requeridos', 'Faltan datos del artículo.'],
  ])('el 400 %s tiene su texto propio, no el del servidor', (codigo, texto) => {
    expect(mensajeDeGuardadoRechazado(new ErrorApi(400, codigo, 'texto del servidor'), 'Coca', '')).toBe(texto)
  })

  it('los 409 de código duplicado muestran el texto del servidor, que nombra el código', () => {
    expect(mensajeDeGuardadoRechazado(new ErrorApi(409, 'codigo_barra_duplicado', 'El código 779 ya existe.'), 'Coca', '')).toBe(
      'El código 779 ya existe.',
    )
    expect(mensajeDeGuardadoRechazado(new ErrorApi(409, 'codigo_proveedor_duplicado', ''), 'Coca', '')).toBe(
      'Un código de proveedor ya lo tiene otro artículo de ese proveedor.',
    )
  })

  it('el nombre de familia en uso se atribuye a la familia solo si se pidió una nueva', () => {
    expect(mensajeDeGuardadoRechazado(new ErrorApi(409, 'familia_nombre_duplicado', 'x'), 'Coca', 'Gaseosas')).toContain('Ya existe una familia')
    expect(mensajeDeGuardadoRechazado(new ErrorApi(409, 'familia_nombre_duplicado', 'x'), 'Coca', '')).toBe('x')
  })

  it('un error que no es de la API no inventa un motivo', () => {
    expect(mensajeDeGuardadoRechazado(new Error('red'), 'Coca', '')).toBe('No se pudo guardar.')
  })
})
