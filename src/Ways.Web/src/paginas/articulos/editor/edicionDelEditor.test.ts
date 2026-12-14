import { describe, expect, it } from 'vitest'
import { ErrorApi } from '../../../api/cliente'
import type { ArticuloListado, FilaDeGrillaDeArticulos, ListaPrecioListado, MarcaListado, MiembroDeFamilia } from '../../../api/tipos'
import {
  cambiosQueAfectanALaFamilia,
  construirGuardadoDeEdicion,
  lineaDeLaCabecera,
  estadoDeEdicion,
  filasDeMiembros,
  mensajeDeEdicionRechazada,
  motivosDeBloqueoDeEdicion,
  pestanasConCambiosDeEdicion,
  pestanasOfrecidas,
  preciosDelGuardado,
  stockDelArticulo,
  textoDeCambioEnLaFamilia,
  vigentesPorLista,
  type PreciosVigentes,
} from './edicionDelEditor'
import type { EstadoDelEditor } from './estadoDelEditor'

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
  lista({ id: 4, nombre: 'Vieja', activo: false }),
]

const VIGENTES: PreciosVigentes = { 1: 2950, 2: 2551.5, 3: 3097.5, 4: 100 }

function articulo(sobrescribir: Partial<ArticuloListado> = {}): ArticuloListado {
  return {
    id: 31,
    codigoInterno: 'A0031',
    nombre: 'Coca-Cola 2,25 L',
    descripcion: null,
    idArea: 1,
    idCategoria: 2,
    idMarca: 3,
    idGrupo: 4,
    idProveedorHabitual: 5,
    idAlicuotaIva: 1,
    unidadVenta: 'Unidad',
    unidadesPorBulto: 8,
    esProducto: true,
    costoLista: 2100,
    costoListaPor: 'Unidad',
    costoListaIncluyeIva: true,
    descuentoProveedor: 10,
    impuestoInterno: 0,
    costoNominal: 1890,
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
  }
}

function estado(detalle: ArticuloListado = articulo()): EstadoDelEditor {
  return estadoDeEdicion(
    detalle,
    [
      { id: 1, idArticulo: 31, codigo: '7790895000997', activo: true },
      { id: 2, idArticulo: 31, codigo: '7790895000998', activo: true },
    ],
    [{ idCodigoProveedor: 9, idArticulo: 31, idProveedor: 5, codigo: 'CC225' }],
  )
}

function con(base: EstadoDelEditor, cambios: Partial<EstadoDelEditor>): EstadoDelEditor {
  return { ...base, ...cambios }
}

function conFormulario(base: EstadoDelEditor, cambios: Partial<EstadoDelEditor['formulario']>): EstadoDelEditor {
  return { ...base, formulario: { ...base.formulario, ...cambios } }
}

const miembro = () => estado(articulo({ idFamilia: 7 }))

describe('vigentesPorLista', () => {
  it('indexa el precio vigente por lista y conserva el null de una lista sin precio', () => {
    expect(
      vigentesPorLista([
        { idArticulo: 31, idListaPrecio: 1, precio: 2950, fecha: 'x' },
        { idArticulo: 31, idListaPrecio: 2, precio: null, fecha: 'x' },
      ]),
    ).toEqual({ 1: 2950, 2: null })
  })
})

describe('estadoDeEdicion', () => {
  it('abre con el artículo como está guardado y sin precios tipeados', () => {
    const e = estado()

    expect(e.formulario).toMatchObject({ id: 31, codigoInterno: 'A0031', nombre: 'Coca-Cola 2,25 L' })
    expect(e.precios).toEqual({})
    expect(e.programados).toEqual({})
    expect(e.cancelarProgramados).toEqual([])
    expect(e.quitarImagen).toBe(false)
    expect(e.imagen).toBeNull()
  })

  it('carga las dos listas de códigos y deja afuera un código de barra inactivo', () => {
    const e = estadoDeEdicion(
      articulo(),
      [
        { id: 1, idArticulo: 31, codigo: 'A', activo: true },
        { id: 2, idArticulo: 31, codigo: 'B', activo: false },
      ],
      [{ idCodigoProveedor: 9, idArticulo: 31, idProveedor: 5, codigo: 'CC225' }],
    )

    expect(e.codigosBarra).toEqual(['A'])
    expect(e.codigosProveedor).toEqual([{ idProveedor: 5, codigo: 'CC225' }])
  })

  it('toma la disponibilidad del detalle', () => {
    const e = estado(articulo({ disponibleVenta: false, disponibleOnline: false }))

    expect(e.disponibleVenta).toBe(false)
    expect(e.disponibleOnline).toBe(false)
  })
})

describe('preciosDelGuardado', () => {
  it('solo viaja el precio que cambia el vigente: uno igual al vigente abriría una fila nueva sin cambiar nada', () => {
    const e = con(estado(), { precios: { 1: 3000, 2: 2551.5 } })

    expect(preciosDelGuardado(e, LISTAS, VIGENTES)).toEqual([{ idListaPrecio: 1, precio: 3000 }])
  })

  it('un precio vacío no viaja', () => {
    expect(preciosDelGuardado(con(estado(), { precios: { 1: null } }), LISTAS, VIGENTES)).toEqual([])
  })

  it('las listas derivadas y las inactivas nunca viajan', () => {
    const e = con(estado(), { precios: { 3: 1, 4: 2 } })

    expect(preciosDelGuardado(e, LISTAS, VIGENTES)).toEqual([])
  })

  it('un precio sin vigente (lista sin precio todavía) viaja', () => {
    const e = con(estado(), { precios: { 2: 10 } })

    expect(preciosDelGuardado(e, LISTAS, { 1: 5 })).toEqual([{ idListaPrecio: 2, precio: 10 }])
  })

  it('programar con fecha viaja con vigenteDesde en ISO, aunque el precio sea el vigente', () => {
    const e = con(estado(), {
      precios: { 1: 2950 },
      programados: { 1: { activo: true, desde: '2026-12-15T00:00' } },
    })

    const [precio] = preciosDelGuardado(e, LISTAS, VIGENTES)
    expect(precio.idListaPrecio).toBe(1)
    expect(precio.vigenteDesde).toBe(new Date('2026-12-15T00:00').toISOString())
  })

  it('"Programar" destildado ignora la fecha que quedó escrita: el precio rige desde ahora', () => {
    const e = con(estado(), {
      precios: { 1: 3000 },
      programados: { 1: { activo: false, desde: '2026-12-15T00:00' } },
    })

    expect(preciosDelGuardado(e, LISTAS, VIGENTES)).toEqual([{ idListaPrecio: 1, precio: 3000 }])
  })

  it('el reintento tras un precio pendiente confirma el reemplazo en cada precio', () => {
    const e = con(estado(), { precios: { 1: 3000, 2: 2600 } })

    expect(preciosDelGuardado(e, LISTAS, VIGENTES, true)).toEqual([
      { idListaPrecio: 1, precio: 3000, confirmarReemplazo: true },
      { idListaPrecio: 2, precio: 2600, confirmarReemplazo: true },
    ])
  })
})

describe('pestanasConCambiosDeEdicion', () => {
  it('sin cambios no hay ninguna pestaña sucia', () => {
    const e = estado()

    expect(pestanasConCambiosDeEdicion(e, e, LISTAS, VIGENTES).size).toBe(0)
  })

  it('un precio tipeado igual al vigente no ensucia Precios', () => {
    const base = estado()

    expect(pestanasConCambiosDeEdicion(con(base, { precios: { 1: 2950 } }), base, LISTAS, VIGENTES).size).toBe(0)
  })

  it('un precio distinto del vigente ensucia Precios', () => {
    const base = estado()

    expect([...pestanasConCambiosDeEdicion(con(base, { precios: { 1: 3000 } }), base, LISTAS, VIGENTES)]).toEqual(['precios'])
  })

  it('cancelar un programado ensucia Precios aunque no se tipee ningún precio', () => {
    const base = estado()

    expect([...pestanasConCambiosDeEdicion(con(base, { cancelarProgramados: [1] }), base, LISTAS, VIGENTES)]).toEqual(['precios'])
  })

  it('el costo es de Precios y el nombre de General', () => {
    const base = estado()

    expect([...pestanasConCambiosDeEdicion(conFormulario(base, { descuentoProveedor: '5' }), base, LISTAS, VIGENTES)]).toEqual(['precios'])
    expect([...pestanasConCambiosDeEdicion(conFormulario(base, { nombre: 'Otro' }), base, LISTAS, VIGENTES)]).toEqual(['general'])
  })

  it('quitar la imagen o cambiar la disponibilidad ensucian General', () => {
    const base = estado()

    expect([...pestanasConCambiosDeEdicion(con(base, { quitarImagen: true }), base, LISTAS, VIGENTES)]).toEqual(['general'])
    expect([...pestanasConCambiosDeEdicion(con(base, { disponibleVenta: false }), base, LISTAS, VIGENTES)]).toEqual(['general'])
  })

  it('agregar o quitar un código ensucia Códigos', () => {
    const base = estado()

    expect([...pestanasConCambiosDeEdicion(con(base, { codigosBarra: [...base.codigosBarra, '123'] }), base, LISTAS, VIGENTES)]).toEqual(['codigos'])
    expect([...pestanasConCambiosDeEdicion(con(base, { codigosProveedor: [] }), base, LISTAS, VIGENTES)]).toEqual(['codigos'])
  })
})

describe('motivosDeBloqueoDeEdicion', () => {
  const entorno = { familias: [], contexto: { deFamilia: false, familiaLista: true, desglosa: false }, catalogosFallidos: false }

  it('una edición sin problemas no tiene motivos', () => {
    expect(motivosDeBloqueoDeEdicion(estado(), entorno)).toEqual([])
  })

  it('programar un precio sin fecha bloquea el guardado', () => {
    const e = con(estado(), { precios: { 1: 3000 }, programados: { 1: { activo: true, desde: '' } } })

    expect(motivosDeBloqueoDeEdicion(e, entorno)).toEqual(['programar_sin_fecha'])
  })

  it('"Programar" tildado sin precio no bloquea: no hay nada que programar', () => {
    const e = con(estado(), { programados: { 1: { activo: true, desde: '' } } })

    expect(motivosDeBloqueoDeEdicion(e, entorno)).toEqual([])
  })

  it('conserva los motivos de siempre', () => {
    expect(motivosDeBloqueoDeEdicion(conFormulario(estado(), { nombre: ' ' }), entorno)).toEqual(['nombre'])
  })
})

describe('cambiosQueAfectanALaFamilia', () => {
  it('un artículo sin familia no pregunta nada, cambie lo que cambie', () => {
    const base = estado()
    const actual = con(conFormulario(base, { unidadesPorBulto: '24' }), { precios: { 1: 3000 } })

    expect(cambiosQueAfectanALaFamilia(actual, base, LISTAS, VIGENTES, false)).toEqual([])
  })

  it('un miembro que cambia un campo compartido nombra el campo', () => {
    const base = miembro()

    expect(cambiosQueAfectanALaFamilia(conFormulario(base, { unidadesPorBulto: '24' }), base, LISTAS, VIGENTES, false)).toEqual(['Unidades por bulto'])
  })

  it('un miembro que cambia un precio de lista fija suma "Precios"', () => {
    const base = miembro()

    expect(cambiosQueAfectanALaFamilia(con(base, { precios: { 1: 3000 } }), base, LISTAS, VIGENTES, false)).toEqual(['Precios'])
  })

  it('un miembro que solo cancela un precio programado suma "Precios"; un artículo sin familia no pregunta', () => {
    const base = miembro()

    expect(cambiosQueAfectanALaFamilia(con(base, { cancelarProgramados: [2] }), base, LISTAS, VIGENTES, false)).toEqual(['Precios'])
    expect(cambiosQueAfectanALaFamilia(con(estado(), { cancelarProgramados: [2] }), estado(), LISTAS, VIGENTES, false)).toEqual([])
  })

  it('cancelar un programado y tipear un precio no repite "Precios"', () => {
    const base = miembro()

    expect(cambiosQueAfectanALaFamilia(con(base, { precios: { 1: 3000 }, cancelarProgramados: [1] }), base, LISTAS, VIGENTES, false)).toEqual(['Precios'])
  })

  it('un campo propio no pregunta', () => {
    const base = miembro()

    expect(cambiosQueAfectanALaFamilia(conFormulario(base, { nombre: 'Otro', descripcion: 'x' }), base, LISTAS, VIGENTES, false)).toEqual([])
  })

  it('con el desglose del costo la composición es propia y no pregunta; lo demás sí', () => {
    const base = miembro()
    const composicion = conFormulario(base, { descuentoProveedor: '5', costoLista: '2000' })

    expect(cambiosQueAfectanALaFamilia(composicion, base, LISTAS, VIGENTES, true)).toEqual([])
    expect(cambiosQueAfectanALaFamilia(composicion, base, LISTAS, VIGENTES, false)).toEqual(['Costo de lista', 'Descuento'])
    expect(cambiosQueAfectanALaFamilia(conFormulario(composicion, { unidadesPorBulto: '24' }), base, LISTAS, VIGENTES, true)).toEqual(['Unidades por bulto'])
  })
})

describe('construirGuardadoDeEdicion', () => {
  it('sin más cambios que el nombre manda solo los datos: nada más viaja', () => {
    const base = estado()

    const guardado = construirGuardadoDeEdicion(conFormulario(base, { nombre: 'Otro' }), base, LISTAS, VIGENTES)

    expect(Object.keys(guardado)).toEqual(['datos'])
    expect(guardado.datos.nombre).toBe('Otro')
    expect(guardado.datos).not.toHaveProperty('alcance')
  })

  it('el alcance viaja dentro de los datos, que también cubren los precios', () => {
    const base = miembro()

    const guardado = construirGuardadoDeEdicion(conFormulario(base, { unidadesPorBulto: '24' }), base, LISTAS, VIGENTES, { alcance: 'SoloEste' })

    expect(guardado.datos).toMatchObject({ unidadesPorBulto: 24, alcance: 'SoloEste' })
  })

  it('los códigos sin tocar no viajan; tocados viajan completos', () => {
    const base = estado()

    expect(construirGuardadoDeEdicion(base, base, LISTAS, VIGENTES)).not.toHaveProperty('codigosBarra')
    expect(construirGuardadoDeEdicion(base, base, LISTAS, VIGENTES)).not.toHaveProperty('codigosProveedor')

    const tocado = con(base, { codigosBarra: [...base.codigosBarra, ' 123 ', ''] })
    expect(construirGuardadoDeEdicion(tocado, base, LISTAS, VIGENTES).codigosBarra).toEqual(['7790895000997', '7790895000998', '123'])
    expect(construirGuardadoDeEdicion(tocado, base, LISTAS, VIGENTES)).not.toHaveProperty('codigosProveedor')
  })

  it('quitar todos los códigos manda la lista vacía, no la omite', () => {
    const base = estado()

    const guardado = construirGuardadoDeEdicion(con(base, { codigosBarra: [], codigosProveedor: [] }), base, LISTAS, VIGENTES)

    expect(guardado.codigosBarra).toEqual([])
    expect(guardado.codigosProveedor).toEqual([])
  })

  it('una fila de proveedor incompleta no viaja', () => {
    const base = estado()
    const actual = con(base, { codigosProveedor: [...base.codigosProveedor, { idProveedor: '', codigo: 'X' }] })

    expect(construirGuardadoDeEdicion(actual, base, LISTAS, VIGENTES).codigosProveedor).toEqual([{ idProveedor: 5, codigo: 'CC225' }])
  })

  it('la disponibilidad solo viaja cuando cambió', () => {
    const base = estado()

    expect(construirGuardadoDeEdicion(base, base, LISTAS, VIGENTES)).not.toHaveProperty('disponibleVenta')
    expect(construirGuardadoDeEdicion(base, base, LISTAS, VIGENTES)).not.toHaveProperty('disponibleOnline')
    const guardado = construirGuardadoDeEdicion(con(base, { disponibleVenta: false }), base, LISTAS, VIGENTES)
    expect(guardado.disponibleVenta).toBe(false)
    expect(guardado).not.toHaveProperty('disponibleOnline')
  })

  it('pasar a "Por importe" manda online en false aunque el interruptor siga tildado', () => {
    const base = estado()

    const guardado = construirGuardadoDeEdicion(conFormulario(base, { unidadVenta: 'Importe' }), base, LISTAS, VIGENTES)

    expect(guardado.disponibleOnline).toBe(false)
  })

  it('un artículo por importe que ya no era online no manda la disponibilidad', () => {
    const base = estado(articulo({ unidadVenta: 'Importe', disponibleOnline: false }))

    expect(construirGuardadoDeEdicion(base, base, LISTAS, VIGENTES)).not.toHaveProperty('disponibleOnline')
  })

  it('solo viajan los precios cambiados, y cancelarProgramados con las listas a cancelar', () => {
    const base = estado()
    const actual = con(base, { precios: { 1: 3000, 2: 2551.5 }, cancelarProgramados: [2] })

    const guardado = construirGuardadoDeEdicion(actual, base, LISTAS, VIGENTES)

    expect(guardado.precios).toEqual([{ idListaPrecio: 1, precio: 3000 }])
    expect(guardado.cancelarProgramados).toEqual([2])
  })

  it('una lista con precio nuevo y cancelación a la vez manda solo el precio, con el reemplazo confirmado (en cualquier orden de edición)', () => {
    const base = estado()
    // El estado no guarda el orden: cancelar y después tipear, o tipear y después cancelar, llega igual al builder.
    const actual = con(base, { precios: { 2: 2700 }, cancelarProgramados: [2, 1] })

    const guardado = construirGuardadoDeEdicion(actual, base, LISTAS, VIGENTES)

    expect(guardado.precios).toEqual([{ idListaPrecio: 2, precio: 2700, confirmarReemplazo: true }])
    expect(guardado.cancelarProgramados).toEqual([1])
  })

  it('un precio tipeado igual al vigente no viaja, así que la cancelación de esa lista se conserva', () => {
    const base = estado()
    const guardado = construirGuardadoDeEdicion(con(base, { precios: { 2: 2551.5 }, cancelarProgramados: [2] }), base, LISTAS, VIGENTES)

    expect(guardado).not.toHaveProperty('precios')
    expect(guardado.cancelarProgramados).toEqual([2])
  })

  it('sin precios cambiados ni programados cancelados, ninguna de las dos partes viaja', () => {
    const base = estado()
    const guardado = construirGuardadoDeEdicion(con(base, { precios: { 1: 2950 } }), base, LISTAS, VIGENTES)

    expect(guardado).not.toHaveProperty('precios')
    expect(guardado).not.toHaveProperty('cancelarProgramados')
  })

  it('un precio programado viaja con su fecha y el reintento con el reemplazo confirmado', () => {
    const base = estado()
    const actual = con(base, { precios: { 1: 3090 }, programados: { 1: { activo: true, desde: '2026-12-15T00:00' } } })

    const guardado = construirGuardadoDeEdicion(actual, base, LISTAS, VIGENTES, { confirmarReemplazo: true })

    expect(guardado.precios).toEqual([
      { idListaPrecio: 1, precio: 3090, vigenteDesde: new Date('2026-12-15T00:00').toISOString(), confirmarReemplazo: true },
    ])
  })
})

describe('textoDeCambioEnLaFamilia', () => {
  it('nombra los campos y cuántos artículos más comparten', () => {
    expect(textoDeCambioEnLaFamilia(['Área', 'Precios'], 3)).toBe('Cambiaste Área, Precios, que comparte con 2 artículos más.')
    expect(textoDeCambioEnLaFamilia(['Área'], 2)).toBe('Cambiaste Área, que comparte con 1 artículo más.')
  })

  it('sin la cantidad de la familia no la inventa', () => {
    expect(textoDeCambioEnLaFamilia(['Área'], null)).toBe('Cambiaste Área.')
  })

  it('sin campos conocidos no dice nada', () => {
    expect(textoDeCambioEnLaFamilia([], 3)).toBe('')
  })
})

describe('lineaDeLaCabecera', () => {
  const resumen = {
    stock: [
      { idSucursal: 1, sucursal: 'Centro', cantidad: 40 },
      { idSucursal: 2, sucursal: 'Norte', cantidad: 1234.5 },
    ],
    ultimaCompra: { fecha: '2026-11-28', proveedor: 'Distribuidora Norte', costo: 1890 },
    costosOcultos: false,
  }

  it('junta código, stock total, stock por sucursal y última compra, sin año ni proveedor', () => {
    expect(lineaDeLaCabecera('A1', 48, resumen)).toBe('Código A1 · Stock 48 · Centro 40 · Norte 1.234,5 · Última compra 28/11 a $ 1.890,00')
  })

  it('sin stock total ni resumen queda el código', () => {
    expect(lineaDeLaCabecera('A1', null, null)).toBe('Código A1')
  })

  it('un stock en cero se dice', () => {
    expect(lineaDeLaCabecera('A1', 0, null)).toBe('Código A1 · Stock 0')
  })

  it('sin compra no la nombra, y una compra sin costo muestra solo su día', () => {
    expect(lineaDeLaCabecera('A1', null, { stock: [], ultimaCompra: null, costosOcultos: true })).toBe('Código A1')
    expect(lineaDeLaCabecera('A1', null, { stock: [], ultimaCompra: { ...resumen.ultimaCompra, costo: null }, costosOcultos: false })).toBe(
      'Código A1 · Última compra 28/11',
    )
  })
})

describe('filasDeMiembros y stockDelArticulo', () => {
  const miembros: MiembroDeFamilia[] = [
    { id: 31, codigoInterno: 'A31', nombre: 'Coca', idMarca: 1, activo: true },
    { id: 32, codigoInterno: 'A32', nombre: 'Sprite', idMarca: null, activo: true },
  ]
  const marcas = [{ id: 1, nombre: 'Coca-Cola', activo: true, idEmpresa: null }] as MarcaListado[]
  const grilla = [{ id: 31, precio: 2950, stock: 48 }] as FilaDeGrillaDeArticulos[]

  it('une cada miembro con su marca y con lo que la grilla sabe de él', () => {
    expect(filasDeMiembros(miembros, marcas, grilla, 31)).toEqual([
      { id: 31, nombre: 'Coca', marca: 'Coca-Cola', precio: 2950, stock: 48, esEste: true },
      { id: 32, nombre: 'Sprite', marca: '', precio: null, stock: null, esEste: false },
    ])
  })

  it('sin grilla los datos quedan en null', () => {
    expect(filasDeMiembros(miembros, marcas, null, 31).map((f) => [f.precio, f.stock])).toEqual([
      [null, null],
      [null, null],
    ])
  })

  it('el stock del artículo sale de su fila, y es null si no figura', () => {
    expect(stockDelArticulo(grilla, 31)).toBe(48)
    expect(stockDelArticulo(grilla, 99)).toBeNull()
    expect(stockDelArticulo(null, 31)).toBeNull()
  })
})

describe('pestanasOfrecidas', () => {
  it('con permisos de catálogo son las cinco, en orden', () => {
    expect(pestanasOfrecidas(true).map((p) => p.etiqueta)).toEqual(['General', 'Precios y costo', 'Códigos', 'Ofertas y combos', 'Familia'])
  })

  it('sin permisos de catálogo no hay Ofertas', () => {
    expect(pestanasOfrecidas(false).map((p) => p.clave)).toEqual(['general', 'precios', 'codigos', 'familia'])
  })
})

describe('mensajeDeEdicionRechazada', () => {
  it('traduce los códigos propios de la edición', () => {
    expect(mensajeDeEdicionRechazada(new ErrorApi(400, 'vigente_desde_en_el_pasado', 'x'), 'A')).toBe('La fecha de vigencia no puede estar en el pasado.')
    expect(mensajeDeEdicionRechazada(new ErrorApi(409, 'precio_programado_inexistente', 'x'), 'A')).toBe('El precio programado ya no existe.')
    expect(mensajeDeEdicionRechazada(new ErrorApi(400, 'lista_no_es_fija', 'x'), 'A')).toBe('Una de las listas no admite un precio propio.')
  })

  it('el resto cae en el mensaje del guardado de siempre', () => {
    expect(mensajeDeEdicionRechazada(new ErrorApi(400, 'codigo_barra_repetido', 'x'), 'A')).toBe('Hay un código de barra repetido en la lista.')
    expect(mensajeDeEdicionRechazada(new Error('red'), 'A')).toBe('No se pudo guardar.')
  })
})
