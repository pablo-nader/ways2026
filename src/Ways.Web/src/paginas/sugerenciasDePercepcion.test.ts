import { describe, expect, it } from 'vitest'
import type { EncabezadoDeCompraFormulario, PercepcionFormulario, TotalesDeCompra } from '../api/compras'
import type { TipoComprobanteListado } from '../api/tipos'
import {
  alElegirProveedor,
  alicuotaDePercepcionPorDefecto,
  baseDePercepcion,
  basesDePercepcion,
  conSugerenciasDePercepcion,
  editarPercepcion,
  fusionarSugerencias,
  importeDePercepcion,
  percepcionesDesdeDetalle,
  percepcionesRecalculadas,
  percepcionesSugeridas,
  recalcularPercepcion,
  resolverPercepciones,
  type ProveedorDePercepciones,
  type ReferenciaDePercepciones,
} from './sugerenciasDePercepcion'

/** Un proveedor que percibe: el servidor ya le resolvió las alícuotas por defecto (IIBB 3, IVA 1,5). */
function proveedor(sobrescribir: Partial<ProveedorDePercepciones> = {}): ProveedorDePercepciones {
  return {
    id: 1,
    preciosIncluyenIva: true,
    alicuotaPercepcionIibbPorDefecto: 3,
    alicuotaPercepcionIvaPorDefecto: 1.5,
    ...sobrescribir,
  }
}

function sinPercibir(sobrescribir: Partial<ProveedorDePercepciones> = {}): ProveedorDePercepciones {
  return proveedor({ alicuotaPercepcionIibbPorDefecto: null, alicuotaPercepcionIvaPorDefecto: null, ...sobrescribir })
}

function tipo(sobrescribir: Partial<TipoComprobanteListado> = {}): TipoComprobanteListado {
  return {
    id: 5,
    clase: 'Compra',
    codigo: 'C-FA',
    nombre: 'Factura A',
    letra: 'A',
    signo: 1,
    discriminaIva: true,
    esFiscal: false,
    afectaStock: true,
    codigoAfip: null,
    activo: true,
    registraLibroIva: true,
    ...sobrescribir,
  }
}

function referencia(sobrescribir: Partial<ReferenciaDePercepciones> = {}): ReferenciaDePercepciones {
  return {
    proveedores: [proveedor()],
    tipos: [tipo(), tipo({ id: 7, codigo: 'C-RM', discriminaIva: false, registraLibroIva: false }), tipo({ id: 6, codigo: 'C-FB', discriminaIva: false })],
    ...sobrescribir,
  }
}

function encabezado(sobrescribir: Partial<EncabezadoDeCompraFormulario> = {}): EncabezadoDeCompraFormulario {
  return {
    idProveedor: 1,
    idTipoComprobante: 5,
    idPuntoVenta: 2,
    numeroExterno: '',
    fechaComprobante: '',
    observaciones: '',
    idOrdenCompra: null,
    discriminaIva: null,
    ivaImpreso: {},
    preciosIncluyenIva: false,
    percepciones: [],
    ...sobrescribir,
  }
}

function fila(sobrescribir: Partial<PercepcionFormulario> = {}): PercepcionFormulario {
  return { tipo: 'iibb', baseImponible: null, alicuota: 3, importe: null, automatica: true, ...sobrescribir }
}

function totales(sobrescribir: Partial<TotalesDeCompra> = {}): TotalesDeCompra {
  return {
    items: [],
    subtotal: 1000,
    descuentoTotal: 0,
    ivaTotal: 0,
    total: 1000,
    alicuotas: [],
    percepcionesTotal: 0,
    impuestosInternos: 0,
    ...sobrescribir,
  }
}

describe('importeDePercepcion', () => {
  it('redondea base por alícuota sobre cien a dos decimales, mitad hacia arriba', () => {
    expect(importeDePercepcion(1000, 3)).toBe(30)
    expect(importeDePercepcion(333.33, 3)).toBe(10)
    expect(importeDePercepcion(100.5, 1.5)).toBe(1.51)
    expect(importeDePercepcion(0, 3)).toBe(0)
  })
})

describe('baseDePercepcion', () => {
  it('con IVA discriminado suma el neto de las alícuotas gravadas y deja afuera el 0%', () => {
    const base = baseDePercepcion(
      totales({
        alicuotas: [
          { idAlicuotaIva: 1, porcentaje: 21, neto: 1000, ivaCalculado: 210, iva: 210, fueraDeTolerancia: false },
          { idAlicuotaIva: 2, porcentaje: 10.5, neto: 200.5, ivaCalculado: 21.05, iva: 21.05, fueraDeTolerancia: false },
          { idAlicuotaIva: 5, porcentaje: 0, neto: 300, ivaCalculado: 0, iva: 0, fueraDeTolerancia: false },
        ],
      }),
      true,
    )

    expect(base).toBe(1200.5)
  })

  it('sin IVA discriminado no hay neto: la base es lo comprado, subtotal menos descuento', () => {
    expect(baseDePercepcion(totales({ subtotal: 1000, descuentoTotal: 100 }), false)).toBe(900)
  })

  it('un comprobante discriminado sin alícuotas gravadas tiene base cero', () => {
    expect(baseDePercepcion(totales({ alicuotas: [] }), true)).toBe(0)
  })
})

describe('basesDePercepcion', () => {
  const gravadas = totales({
    subtotal: 1500,
    alicuotas: [
      { idAlicuotaIva: 1, porcentaje: 21, neto: 1000, ivaCalculado: 210, iva: 210, fueraDeTolerancia: false },
      { idAlicuotaIva: 5, porcentaje: 0, neto: 300, ivaCalculado: 0, iva: 0, fueraDeTolerancia: false },
    ],
    impuestosInternos: 50,
  })

  it('IVA sobre el neto gravado e IIBB sobre el neto más los impuestos internos', () => {
    expect(basesDePercepcion(gravadas, true)).toEqual({ iva: 1000, iibb: 1050 })
  })

  it('sin discriminar IVA las dos bases son lo comprado', () => {
    expect(basesDePercepcion(totales({ subtotal: 1000, descuentoTotal: 100 }), false)).toEqual({ iva: 900, iibb: 900 })
  })

  it('una base negativa se lleva a cero: el servidor la rechaza y no hay nada que percibir', () => {
    const negativo = totales({
      alicuotas: [{ idAlicuotaIva: 1, porcentaje: 21, neto: -200, ivaCalculado: -42, iva: -42, fueraDeTolerancia: false }],
      impuestosInternos: 50,
    })

    expect(basesDePercepcion(negativo, true)).toEqual({ iva: 0, iibb: 0 })
    expect(baseDePercepcion(negativo, true)).toBe(0)
  })
})

describe('alicuotaDePercepcionPorDefecto', () => {
  it('toma la que el servidor resolvió para el proveedor y el impuesto', () => {
    expect(alicuotaDePercepcionPorDefecto(proveedor(), 'iibb')).toBe(3)
    expect(alicuotaDePercepcionPorDefecto(proveedor(), 'iva')).toBe(1.5)
  })

  it('un proveedor que no percibe, o ninguno, da vacía', () => {
    expect(alicuotaDePercepcionPorDefecto(sinPercibir(), 'iibb')).toBeNull()
    expect(alicuotaDePercepcionPorDefecto(null, 'iva')).toBeNull()
  })
})

describe('percepcionesSugeridas', () => {
  it('son dos filas fijas, IIBB e IVA, con la alícuota que el servidor resolvió para el proveedor', () => {
    expect(percepcionesSugeridas(encabezado(), referencia())).toEqual([
      { tipo: 'iibb', baseImponible: null, alicuota: 3, importe: null, automatica: true },
      { tipo: 'iva', baseImponible: null, alicuota: 1.5, importe: null, automatica: true },
    ])
  })

  it('un proveedor que no percibe deja las filas con la alícuota vacía (inertes), no las quita', () => {
    const sugeridas = percepcionesSugeridas(encabezado(), referencia({ proveedores: [sinPercibir()] }))

    expect(sugeridas.map((s) => [s.tipo, s.alicuota])).toEqual([
      ['iibb', null],
      ['iva', null],
    ])
  })

  it('un proveedor que percibe solo IIBB deja la de IVA vacía', () => {
    const sugeridas = percepcionesSugeridas(
      encabezado(),
      referencia({ proveedores: [proveedor({ alicuotaPercepcionIvaPorDefecto: null })] }),
    )

    expect(sugeridas.map((s) => s.alicuota)).toEqual([3, null])
  })

  it('una alícuota de cero es un dato, no una ausencia', () => {
    const sugeridas = percepcionesSugeridas(
      encabezado(),
      referencia({ proveedores: [proveedor({ alicuotaPercepcionIibbPorDefecto: 0, alicuotaPercepcionIvaPorDefecto: null })] }),
    )

    expect(sugeridas[0]).toMatchObject({ tipo: 'iibb', alicuota: 0 })
  })

  it('en una factura que no discrimina solo está IIBB', () => {
    expect(percepcionesSugeridas(encabezado({ idTipoComprobante: 6 }), referencia()).map((s) => s.tipo)).toEqual(['iibb'])
  })

  it('un tipo que no registra libro IVA no tiene filas, discrimine o no', () => {
    expect(percepcionesSugeridas(encabezado({ idTipoComprobante: 7 }), referencia())).toEqual([])
    expect(percepcionesSugeridas(encabezado({ idTipoComprobante: 7, discriminaIva: true }), referencia())).toEqual([])
  })

  it('sin tipo no hay filas; sin proveedor hay filas vacías', () => {
    expect(percepcionesSugeridas(encabezado({ idTipoComprobante: '' }), referencia())).toEqual([])
    expect(percepcionesSugeridas(encabezado({ idProveedor: '' }), referencia()).map((s) => s.alicuota)).toEqual([null, null])
  })
})

describe('fusionarSugerencias', () => {
  it('agrega lo sugerido que falta', () => {
    expect(fusionarSugerencias([], [fila()])).toEqual([fila()])
  })

  it('respeta la fila que el operador dejó a mano aunque ya no se sugiera', () => {
    const manual = fila({ automatica: false, baseImponible: 500, importe: 17 })

    expect(fusionarSugerencias([manual], [])).toEqual([manual])
    expect(fusionarSugerencias([manual], [fila({ alicuota: 9 })])).toEqual([manual])
  })

  it('retira la automática que dejó de corresponder', () => {
    expect(fusionarSugerencias([fila()], [])).toEqual([])
  })

  it('actualiza la alícuota de la automática que sigue correspondiendo', () => {
    expect(fusionarSugerencias([fila({ alicuota: 3 })], [fila({ alicuota: 4 })])).toEqual([fila({ alicuota: 4 })])
  })

  it('no pisa la alícuota que el operador tipeó en una fila automática', () => {
    const propia = fila({ alicuota: 7, alicuotaPropia: true })

    expect(fusionarSugerencias([propia], [fila({ alicuota: 4 })])).toEqual([propia])
  })

  it('retiene la automática con alícuota tipeada cuando no hay sugerida, para recuperarla al volver', () => {
    const propia = fila({ alicuota: 7, alicuotaPropia: true })

    const sinSugeridas = fusionarSugerencias([propia], [])

    expect(sinSugeridas).toEqual([propia])
    expect(fusionarSugerencias(sinSugeridas, [fila({ alicuota: 4 })])).toEqual([propia])
  })
})

describe('conSugerenciasDePercepcion / alElegirProveedor', () => {
  it('elegir un proveedor pre-carga su modo de precios y la alícuota de sus percepciones', () => {
    const resultado = alElegirProveedor(encabezado({ idProveedor: '' }), 1, referencia())

    expect(resultado.idProveedor).toBe(1)
    expect(resultado.preciosIncluyenIva).toBe(true)
    expect(resultado.percepciones.map((p) => [p.tipo, p.alicuota])).toEqual([
      ['iibb', 3],
      ['iva', 1.5],
    ])
  })

  it('cambiar a un proveedor que no percibe apaga el modo y vacía la alícuota de las filas automáticas', () => {
    const referenciaConOtro = referencia({ proveedores: [proveedor(), sinPercibir({ id: 2, preciosIncluyenIva: false })] })
    const conPrimero = alElegirProveedor(encabezado({ idProveedor: '' }), 1, referenciaConOtro)

    const conSegundo = alElegirProveedor(conPrimero, 2, referenciaConOtro)

    expect(conSegundo.preciosIncluyenIva).toBe(false)
    expect(conSegundo.percepciones.map((p) => p.alicuota)).toEqual([null, null])
  })

  it('cambiar de proveedor suelta la alícuota tipeada de una fila automática, pero no toca una fila a mano', () => {
    const aMano = fila({ tipo: 'iva', automatica: false, baseImponible: 10, alicuota: 9, importe: 1 })
    const inicial = encabezado({ percepciones: [fila({ alicuota: 7, alicuotaPropia: true }), aMano] })

    const resultado = alElegirProveedor(inicial, 1, referencia())

    expect(resultado.percepciones).toEqual([fila({ alicuota: 3, alicuotaPropia: false }), aMano])
  })

  it('con costos ya tipeados conserva el modo de precios actual en vez del default del proveedor', () => {
    const conModoApagado = encabezado({ idProveedor: '', preciosIncluyenIva: false })
    const conModoEncendido = encabezado({ idProveedor: '', preciosIncluyenIva: true })
    const sinFlag = referencia({ proveedores: [proveedor({ preciosIncluyenIva: false })] })

    expect(alElegirProveedor(conModoApagado, 1, referencia(), true).preciosIncluyenIva).toBe(false)
    expect(alElegirProveedor(conModoEncendido, 1, sinFlag, true).preciosIncluyenIva).toBe(true)
    expect(alElegirProveedor(conModoApagado, 1, referencia(), false).preciosIncluyenIva).toBe(true)
  })

  it('conservar el modo no impide precargar las percepciones del proveedor', () => {
    const resultado = alElegirProveedor(encabezado({ idProveedor: '' }), 1, referencia(), true)

    expect(resultado.percepciones.map((p) => p.tipo)).toEqual(['iibb', 'iva'])
  })

  it('volver a elegir "Elegir…" deja el modo apagado y las filas sin alícuota', () => {
    const resultado = alElegirProveedor(alElegirProveedor(encabezado({ idProveedor: '' }), 1, referencia()), '', referencia())

    expect(resultado.preciosIncluyenIva).toBe(false)
    expect(resultado.percepciones.map((p) => p.alicuota)).toEqual([null, null])
  })

  it('cambiar el tipo a uno sin libro IVA retira las automáticas y conserva las manuales', () => {
    const manual = fila({ tipo: 'iva', automatica: false, baseImponible: 10, importe: 1 })
    const inicial = encabezado({ percepciones: [fila(), manual] })

    const resultado = conSugerenciasDePercepcion({ ...inicial, idTipoComprobante: 7 }, referencia())

    expect(resultado.percepciones).toEqual([manual])
  })
})

describe('resolverPercepciones', () => {
  const bases = { iibb: 1500, iva: 1000 }

  it('llena base e importe de las automáticas con la base de su impuesto', () => {
    const resueltas = resolverPercepciones([fila({ alicuota: 3 }), fila({ tipo: 'iva', alicuota: 2 })], bases)

    expect(resueltas[0]).toMatchObject({ baseImponible: 1500, importe: 45, automatica: true })
    expect(resueltas[1]).toMatchObject({ baseImponible: 1000, importe: 20, automatica: true })
  })

  it('una automática sin alícuota queda sin importe', () => {
    const [resuelta] = resolverPercepciones([fila({ alicuota: null })], bases)

    expect(resuelta.importe).toBeNull()
  })

  it('no toca una fila a mano: manda el importe que se tipeó', () => {
    const manual = fila({ automatica: false, baseImponible: 100, alicuota: 3, importe: 7 })

    expect(resolverPercepciones([manual], { iibb: 9999, iva: 9999 })).toEqual([manual])
  })
})

describe('editarPercepcion', () => {
  const resuelta = fila({ baseImponible: 1000, importe: 30 })

  it('tocar el importe lo deja verbatim, congela la fila y conserva base y alícuota', () => {
    expect(editarPercepcion(resuelta, { importe: 31.07 })).toEqual({
      tipo: 'iibb',
      baseImponible: 1000,
      alicuota: 3,
      importe: 31.07,
      automatica: false,
    })
  })

  it('tocar la base congela la fila y re-propone el importe con la alícuota vigente', () => {
    expect(editarPercepcion(resuelta, { baseImponible: 2000 })).toMatchObject({
      baseImponible: 2000,
      importe: 60,
      automatica: false,
    })
  })

  it('tocar solo la alícuota de una fila automática la mantiene automática y marca la alícuota como propia', () => {
    expect(editarPercepcion(resuelta, { alicuota: 2 })).toEqual({
      tipo: 'iibb',
      baseImponible: null,
      alicuota: 2,
      importe: null,
      automatica: true,
      alicuotaPropia: true,
    })
  })

  it('tocar la alícuota de una fila a mano re-propone el importe con la base congelada y sigue a mano', () => {
    const aMano = fila({ automatica: false, baseImponible: 1000, importe: 31 })

    expect(editarPercepcion(aMano, { alicuota: 2 })).toMatchObject({ alicuota: 2, importe: 20, automatica: false })
  })

  it('un cambio que repite lo que ya se ve no es un cambio: devuelve la misma fila, sin congelarla', () => {
    expect(editarPercepcion(resuelta, { importe: 30 })).toBe(resuelta)
    expect(editarPercepcion(resuelta, { baseImponible: 1000 })).toBe(resuelta)
    expect(editarPercepcion(resuelta, { alicuota: 3 })).toBe(resuelta)
  })

  it('vaciar la base no inventa un importe: conserva el que había', () => {
    expect(editarPercepcion(resuelta, { baseImponible: null })).toMatchObject({
      baseImponible: null,
      importe: 30,
      automatica: false,
    })
  })
})

describe('recalcularPercepcion', () => {
  it('devuelve la fila al cálculo automático con la alícuota que el servidor da al proveedor', () => {
    expect(recalcularPercepcion('iva', encabezado(), referencia())).toEqual({
      tipo: 'iva',
      baseImponible: null,
      alicuota: 1.5,
      importe: null,
      automatica: true,
    })
  })

  it('con un proveedor que no percibe la fila vuelve inerte', () => {
    expect(recalcularPercepcion('iibb', encabezado(), referencia({ proveedores: [sinPercibir()] }))).toMatchObject({
      alicuota: null,
      automatica: true,
    })
  })
})

describe('percepcionesDesdeDetalle', () => {
  it('convierte lo persistido en filas a mano, incluso con base e importe ocultos', () => {
    expect(
      percepcionesDesdeDetalle([
        { tipo: 'iibb', alicuota: 3, baseImponible: 1000, importe: 30 },
        { tipo: 'iva', alicuota: 1.5, baseImponible: null, importe: null },
      ]),
    ).toEqual([
      { tipo: 'iibb', alicuota: 3, baseImponible: 1000, importe: 30, automatica: false },
      { tipo: 'iva', alicuota: 1.5, baseImponible: null, importe: null, automatica: false },
    ])
  })
})

describe('percepcionesRecalculadas (editar una compra existente)', () => {
  it('todas las filas pasan a automáticas y sueltan base e importe guardados, que el recálculo pisa', () => {
    const guardadas = percepcionesDesdeDetalle([{ tipo: 'iibb', alicuota: 9, baseImponible: 1000, importe: 90 }])

    expect(percepcionesRecalculadas(guardadas)).toEqual([
      { tipo: 'iibb', baseImponible: null, alicuota: 9, importe: null, automatica: true },
    ])
  })

  it('con la fusión toman la alícuota vigente del proveedor y se agregan las que faltan', () => {
    const guardadas = percepcionesDesdeDetalle([{ tipo: 'iibb', alicuota: 9, baseImponible: 1000, importe: 90 }])

    const resultado = conSugerenciasDePercepcion(encabezado({ percepciones: percepcionesRecalculadas(guardadas) }), referencia())

    expect(resultado.percepciones.map((p) => [p.tipo, p.alicuota, p.automatica])).toEqual([
      ['iibb', 3, true],
      ['iva', 1.5, true],
    ])
  })

  it('una fila guardada que ya no corresponde (IVA sin discriminar) se retira', () => {
    const guardadas = percepcionesDesdeDetalle([{ tipo: 'iva', alicuota: 1.5, baseImponible: 1000, importe: 15 }])

    const resultado = conSugerenciasDePercepcion(
      encabezado({ idTipoComprobante: 6, percepciones: percepcionesRecalculadas(guardadas) }),
      referencia(),
    )

    expect(resultado.percepciones.map((p) => p.tipo)).toEqual(['iibb'])
  })
})
