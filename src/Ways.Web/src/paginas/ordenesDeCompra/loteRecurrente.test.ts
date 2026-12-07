import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi } from '../../api/cliente'
import { lineaDeCompraVacia, type LineaDeCompraFormulario } from '../../api/lineaDeCompra'
import {
  aSolicitudDeLoteRecurrente,
  DIAS_DE_LA_SEMANA,
  diaIsoDeFecha,
  esRechazoDeLaClaveDeLote,
  intentoDeLote,
  mensajeDeLoQueImpideCrearLote,
  nuevaClaveDeIdempotencia,
  planDeLote,
  textoDeDiasDeLote,
  textoDeErrorDeLote,
  textoDeRecurrencia,
  TODOS_LOS_DIAS,
  TOPE_DE_ORDENES_POR_LOTE,
} from './loteRecurrente'

function linea(sobrescribir: Partial<LineaDeCompraFormulario> = {}): LineaDeCompraFormulario {
  return {
    ...lineaDeCompraVacia(1),
    idArticulo: 10,
    descripcion: 'Yerba 1kg',
    cantidad: '5',
    importe: 100,
    idAlicuotaIva: 3,
    ...sobrescribir,
  }
}

describe('diaIsoDeFecha', () => {
  it('lunes es 1 y domingo es 7', () => {
    expect(diaIsoDeFecha('2026-12-07')).toBe(1)
    expect(diaIsoDeFecha('2026-12-13')).toBe(7)
    expect(diaIsoDeFecha('2026-12-09')).toBe(3)
  })
})

describe('planDeLote', () => {
  it('cuenta los extremos incluidos y solo los días elegidos', () => {
    // 2026-12-07 es lunes: lunes y miércoles de dos semanas completas.
    const plan = planDeLote('2026-12-07', '2026-12-20', [1, 3])

    expect(plan.fechas).toEqual(['2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16'])
    expect(plan.cantidad).toBe(4)
    expect(plan.primera).toBe('2026-12-07')
    expect(plan.ultima).toBe('2026-12-16')
    expect(plan.excedeElTope).toBe(false)
  })

  it('un solo día con desde = hasta crea una orden si cae en un día elegido', () => {
    expect(planDeLote('2026-12-09', '2026-12-09', [3]).cantidad).toBe(1)
    expect(planDeLote('2026-12-09', '2026-12-09', [4]).cantidad).toBe(0)
  })

  it('cruza el fin de mes y de año', () => {
    const plan = planDeLote('2026-12-28', '2027-01-04', TODOS_LOS_DIAS)

    expect(plan.fechas).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ])
  })

  it('febrero de un año bisiesto tiene 29', () => {
    expect(planDeLote('2028-02-27', '2028-03-01', TODOS_LOS_DIAS).fechas).toEqual(['2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01'])
  })

  it('sin días, con fechas vacías o con hasta anterior a desde no hay órdenes', () => {
    expect(planDeLote('2026-12-07', '2026-12-20', []).cantidad).toBe(0)
    expect(planDeLote('', '2026-12-20', [1]).cantidad).toBe(0)
    expect(planDeLote('2026-12-07', '', [1]).cantidad).toBe(0)
    expect(planDeLote('2026-12-20', '2026-12-07', [1]).cantidad).toBe(0)
  })

  it('un día repetido cuenta una vez', () => {
    expect(planDeLote('2026-12-07', '2026-12-13', [1, 1, 1]).cantidad).toBe(1)
  })

  it('el tope de 120 se puede alcanzar justo y 121 lo excede', () => {
    // 120 días corridos desde un lunes con todos los días: exactamente el tope.
    const justo = planDeLote('2026-12-07', '2027-04-05', TODOS_LOS_DIAS)
    expect(justo.cantidad).toBe(TOPE_DE_ORDENES_POR_LOTE)
    expect(justo.excedeElTope).toBe(false)

    const excedido = planDeLote('2026-12-07', '2027-04-06', TODOS_LOS_DIAS)
    expect(excedido.excedeElTope).toBe(true)
  })

  it('un rango enorme corta al pasar el tope sin recorrerlo entero', () => {
    const plan = planDeLote('2026-12-07', '9999-12-31', [1])

    expect(plan.excedeElTope).toBe(true)
  })
})

describe('textos de días', () => {
  it('las etiquetas de los chips van de lunes a domingo con X por miércoles', () => {
    expect(DIAS_DE_LA_SEMANA.map((d) => [d.iso, d.letra])).toEqual([
      [1, 'L'],
      [2, 'M'],
      [3, 'X'],
      [4, 'J'],
      [5, 'V'],
      [6, 'S'],
      [7, 'D'],
    ])
  })

  it('los días se escriben en orden con el nombre corto', () => {
    expect(textoDeDiasDeLote([5, 1, 3])).toBe('lun, mié, vie')
    expect(textoDeDiasDeLote([2, 4, 6, 7])).toBe('mar, jue, sáb, dom')
  })

  it('el tooltip lleva proveedor, días y fecha final', () => {
    expect(textoDeRecurrencia({ nombreProveedor: 'Distribuidora Sur', dias: [1, 3], hasta: '2026-12-31' })).toBe(
      'Recurrente · Distribuidora Sur, lun, mié hasta 31/12/2026',
    )
  })

  it('sin nombre de proveedor el tooltip lo omite', () => {
    expect(textoDeRecurrencia({ nombreProveedor: null, dias: [1, 3], hasta: '2026-12-31' })).toBe('Recurrente · lun, mié hasta 31/12/2026')
  })
})

describe('aSolicitudDeLoteRecurrente', () => {
  const entrada = {
    idProveedor: 4,
    idPuntoVenta: 9,
    desde: '2026-12-07',
    hasta: '2026-12-20',
    dias: [5, 1, 3],
    observaciones: '  Entrega temprano  ',
  }

  it('manda los días ISO ordenados, las fechas tal cual y solo las líneas completas', () => {
    const solicitud = aSolicitudDeLoteRecurrente(
      entrada,
      [linea(), linea({ clave: 2, idArticulo: '', descripcion: '', cantidad: '', importe: null, idAlicuotaIva: '' })],
      'clave-1',
      { 3: 21 },
    )

    expect(solicitud).toEqual({
      claveDeIdempotencia: 'clave-1',
      idProveedor: 4,
      idPuntoVenta: 9,
      desde: '2026-12-07',
      hasta: '2026-12-20',
      dias: [1, 3, 5],
      observaciones: 'Entrega temprano',
      items: [
        {
          idArticulo: 10,
          descripcion: 'Yerba 1kg',
          cantidadPedida: 5,
          costoUnitarioEstimado: 82.6446,
          bultos: null,
          unidadesPorBulto: null,
          descuentoPorcentaje: null,
          idAlicuotaIva: 3,
        },
      ],
    })
  })

  it('un día repetido viaja una vez y sin observaciones va null', () => {
    const solicitud = aSolicitudDeLoteRecurrente({ ...entrada, dias: [3, 3, 1], observaciones: '  ' }, [linea()], 'clave-1', { 3: 21 })

    expect(solicitud.dias).toEqual([1, 3])
    expect(solicitud.observaciones).toBeNull()
  })

  it('una línea de lote nunca reenvía un costo cargado', () => {
    const solicitud = aSolicitudDeLoteRecurrente(entrada, [linea({ costoEstimadoCargado: 80 })], 'clave-1', { 3: 21 })

    expect(solicitud.items[0]).not.toHaveProperty('costoEstimadoCargado')
  })
})

describe('aSolicitudDeLoteRecurrente — costo final tipeado', () => {
  it('el costo viaja neto: el final de la fila sin su IVA', () => {
    const entrada = { idProveedor: 4, idPuntoVenta: 9, desde: '2026-12-07', hasta: '2026-12-20', dias: [1], observaciones: '' }
    const solicitud = aSolicitudDeLoteRecurrente(entrada, [linea({ importe: 121 })], 'clave-1', { 3: 21 })
    expect(solicitud.items[0].costoUnitarioEstimado).toBe(100)
  })
})

describe('mensajeDeLoQueImpideCrearLote', () => {
  const base = {
    idProveedor: 4 as number | '',
    idPuntoVenta: 9 as number | '',
    desde: '2026-12-07',
    hasta: '2026-12-20',
    dias: [1, 3],
    lineas: [linea()],
    hoy: '2026-12-07',
  }

  it('sin nada que objetar devuelve null', () => {
    expect(mensajeDeLoQueImpideCrearLote(base)).toBeNull()
  })

  it('el desde de ayer no se bloquea en el cliente (la zona del punto de venta la decide el servidor), el de anteayer sí', () => {
    expect(mensajeDeLoQueImpideCrearLote({ ...base, desde: '2026-12-06' })).toBeNull()
    expect(mensajeDeLoQueImpideCrearLote({ ...base, desde: '2026-12-05' })).toBe('La fecha desde no puede ser anterior a hoy.')
  })

  it.each([
    [{ idProveedor: '' as const }, 'Elegí un proveedor.'],
    [{ idPuntoVenta: '' as const }, 'Elegí un punto de venta.'],
    [{ desde: '' }, 'Elegí desde cuándo.'],
    [{ hasta: '' }, 'Elegí hasta cuándo.'],
    [{ desde: '2026-12-05' }, 'La fecha desde no puede ser anterior a hoy.'],
    [{ hasta: '2026-12-06' }, 'La fecha hasta no puede ser anterior a la fecha desde.'],
    [{ dias: [] }, 'Elegí al menos un día.'],
    [{ dias: [2], hasta: '2026-12-07' }, 'Ninguna fecha del rango cae en los días elegidos.'],
    [{ lineas: [] }, 'La orden necesita al menos una línea.'],
    [{ lineas: [linea({ cantidad: '' })] }, '1 línea incompleta — complétela o quítela para poder guardar.'],
  ])('%j → %s', (cambios, mensaje) => {
    expect(mensajeDeLoQueImpideCrearLote({ ...base, ...cambios })).toBe(mensaje)
  })

  it('más de 120 órdenes se rechaza con el mensaje del tope', () => {
    expect(mensajeDeLoQueImpideCrearLote({ ...base, hasta: '2027-04-06', dias: TODOS_LOS_DIAS })).toBe(
      'Un lote no puede crear más de 120 órdenes.',
    )
  })
})

describe('textoDeErrorDeLote', () => {
  it.each([
    ['lote_sin_dias', 'Elegí al menos un día.'],
    ['lote_dias_invalidos', 'Los días tienen que ir de lunes a domingo.'],
    ['lote_rango_invalido', 'La fecha desde no puede ser posterior a la fecha hasta.'],
    ['lote_sin_ordenes', 'Ninguna fecha del rango cae en los días elegidos.'],
    ['lote_demasiado_grande', 'Un lote no puede crear más de 120 órdenes.'],
    ['lote_desde_en_el_pasado', 'La fecha desde no puede ser anterior a hoy.'],
    ['orden_compra_sin_items', 'La orden necesita al menos una línea.'],
    ['concepto_sin_alicuota_iva', 'Una línea por concepto necesita su alícuota de IVA.'],
    ['clave_de_idempotencia_reutilizada', 'Ese pedido ya se envió con otros datos. Volvé a crear las órdenes.'],
    ['clave_de_idempotencia_requerida', 'No se pudo identificar el pedido. Volvé a crear las órdenes.'],
    ['clave_de_idempotencia_invalida', 'No se pudo identificar el pedido. Volvé a crear las órdenes.'],
  ])('%s → mensaje corto', (codigo, mensaje) => {
    expect(textoDeErrorDeLote(new ErrorApi(400, codigo, 'texto del servidor'))).toBe(mensaje)
  })

  it('un código desconocido usa el mensaje del servidor y un error ajeno el genérico', () => {
    expect(textoDeErrorDeLote(new ErrorApi(409, 'otra_cosa', 'Mensaje del servidor.'))).toBe('Mensaje del servidor.')
    expect(textoDeErrorDeLote(new Error('x'))).toBe('No se pudieron crear las órdenes.')
  })
})

describe('clave de idempotencia del lote', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

  afterEach(() => vi.unstubAllGlobals())

  it('genera GUID v4 distintos', () => {
    const claves = new Set(Array.from({ length: 20 }, () => nuevaClaveDeIdempotencia()))

    expect(claves.size).toBe(20)
    for (const clave of claves) expect(clave).toMatch(UUID)
  })

  it('sin crypto.randomUUID el respaldo conserva el formato GUID v4', () => {
    vi.stubGlobal('crypto', {})

    expect(nuevaClaveDeIdempotencia()).toMatch(UUID)
  })

  it('la misma solicitud reutiliza la clave y una distinta genera otra', () => {
    let n = 0
    const generar = () => `clave-${++n}`

    const primero = intentoDeLote(null, 'A', generar)
    const reintento = intentoDeLote(primero, 'A', generar)
    const corregido = intentoDeLote(reintento, 'B', generar)

    expect(reintento).toBe(primero)
    expect(primero.clave).toBe('clave-1')
    expect(corregido).toEqual({ huella: 'B', clave: 'clave-2' })
  })

  it('solo los tres rechazos de la clave piden renovarla', () => {
    expect(esRechazoDeLaClaveDeLote(new ErrorApi(409, 'clave_de_idempotencia_reutilizada', 'x'))).toBe(true)
    expect(esRechazoDeLaClaveDeLote(new ErrorApi(400, 'clave_de_idempotencia_invalida', 'x'))).toBe(true)
    expect(esRechazoDeLaClaveDeLote(new ErrorApi(400, 'clave_de_idempotencia_requerida', 'x'))).toBe(true)
    expect(esRechazoDeLaClaveDeLote(new ErrorApi(503, 'resultado_incierto', 'x'))).toBe(false)
    expect(esRechazoDeLaClaveDeLote(new Error('red'))).toBe(false)
  })
})
