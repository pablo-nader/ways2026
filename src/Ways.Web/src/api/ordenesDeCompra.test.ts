import { afterEach, describe, expect, it, vi } from 'vitest'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()

vi.mock('./cliente', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cliente')>()),
  api: { get: (...args: unknown[]) => apiGetMock(...args), post: (...args: unknown[]) => apiPostMock(...args) },
}))
import {
  aLineaDeOrdenSolicitada,
  aSolicitudDeOrdenDeCompra,
  camposInvalidosDeLineaDeOrden,
  claseDeBadgeDeEstadoOc,
  clienteDeOrdenesDeCompra,
  COLUMNAS_ORDENABLES_DE_ORDENES_DE_COMPRA,
  construirQueryDeOrdenesDeCompra,
  ESTADOS_OC,
  encabezadoDeOrdenVacio,
  estadoDePrecargaDeFaltantes,
  fechaEsperadaVencida,
  filtrosDeOrdenesDeCompraVacios,
  formatearCantidadNullable,
  formatearDesvio,
  formatearMonedaNullable,
  itemDeOrdenAFormulario,
  lineaDeOrdenCompleta,
  lineaDeOrdenDesdePrecarga,
  lineaDePrecargaAFinal,
  MODO_DE_PRECIOS_DE_ORDEN,
  porcentajesConAlicuotasDeItems,
  lineasDeOrdenIncompletas,
  totalesDeOrdenEnPantalla,
} from './ordenesDeCompra'
import { lineaDeCompraVacia, type LineaDeCompraFormulario } from './lineaDeCompra'
import type { ItemDeOrden } from './tipos'

const PORCENTAJES = { 3: 21, 2: 10.5, 4: 27, 5: 0 }

function linea(sobrescribir: Partial<LineaDeCompraFormulario> = {}): LineaDeCompraFormulario {
  return { ...lineaDeCompraVacia(1), idArticulo: 10, descripcion: 'Yerba', cantidad: '5', importe: 100, idAlicuotaIva: 3, ...sobrescribir }
}

describe('filtrosDeOrdenesDeCompraVacios / construirQueryDeOrdenesDeCompra', () => {
  it('sin filtros manda solo pagina/tamanio', () => {
    expect(construirQueryDeOrdenesDeCompra(filtrosDeOrdenesDeCompraVacios())).toBe('?pagina=1&tamanio=25')
  })

  it('idProveedor, idPuntoVenta y estado viajan tal cual', () => {
    const query = construirQueryDeOrdenesDeCompra({ ...filtrosDeOrdenesDeCompraVacios(), idProveedor: 8, idPuntoVenta: 3, estado: 'Pendiente' })
    expect(query).toContain('idProveedor=8')
    expect(query).toContain('idPuntoVenta=3')
    expect(query).toContain('estado=Pendiente')
  })

  it('desde/hasta expanden a los bordes del día con el offset horario local', () => {
    const minutos = new Date(2026, 6, 1).getTimezoneOffset()
    const signo = minutos > 0 ? '-' : '+'
    const horas = String(Math.floor(Math.abs(minutos) / 60)).padStart(2, '0')
    const restoMinutos = String(Math.abs(minutos) % 60).padStart(2, '0')
    const offset = `${signo}${horas}:${restoMinutos}`

    const query = decodeURIComponent(
      construirQueryDeOrdenesDeCompra({ ...filtrosDeOrdenesDeCompraVacios(), desde: '2026-07-01', hasta: '2026-07-31' }),
    )
    expect(query).toContain(`desde=2026-07-01T00:00:00${offset}`)
    expect(query).toContain(`hasta=2026-07-31T23:59:59.999${offset}`)
  })
})

describe('construirQueryDeOrdenesDeCompra — offset fijo (sin espejar la fórmula de la implementación)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('minutos=180 (UTC-3) produce el literal -03:00, nunca Z (mutation-proof-tests regla 10)', () => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(180)
    const query = decodeURIComponent(construirQueryDeOrdenesDeCompra({ ...filtrosDeOrdenesDeCompraVacios(), desde: '2026-07-01' }))
    expect(query).toContain('desde=2026-07-01T00:00:00-03:00')
  })
})

describe('formatearCantidadNullable', () => {
  it('null renderiza —, nunca 0', () => {
    expect(formatearCantidadNullable(null)).toBe('—')
  })

  it('un cero genuino renderiza 0, nunca —', () => {
    expect(formatearCantidadNullable(0)).toBe('0')
  })

  it('formatea con separador de miles es-AR', () => {
    expect(formatearCantidadNullable(1234.5)).toBe('1.234,5')
  })
})

describe('formatearDesvio', () => {
  it('null renderiza —', () => {
    expect(formatearDesvio(null)).toBe('—')
  })

  it('positivo lleva signo +', () => {
    expect(formatearDesvio(12)).toBe('+12%')
  })

  it('negativo ya trae su propio signo, no se duplica', () => {
    expect(formatearDesvio(-5)).toBe('-5%')
  })

  it('un decimal usa la coma de es-AR y se recorta a dos', () => {
    expect(formatearDesvio(8.3)).toBe('+8,3%')
    expect(formatearDesvio(-2.456)).toBe('-2,46%')
  })

  it('cero genuino renderiza 0%, nunca —', () => {
    expect(formatearDesvio(0)).toBe('0%')
  })
})

describe('formatearMonedaNullable', () => {
  it('null renderiza —', () => {
    expect(formatearMonedaNullable(null)).toBe('—')
  })

  it('negativo antepone el signo antes del $', () => {
    expect(formatearMonedaNullable(-200)).toBe('-$ 200,00')
  })

  it('positivo formatea con dos decimales', () => {
    expect(formatearMonedaNullable(199.5)).toBe('$ 199,50')
  })
})

function itemFixture(sobrescribir: Partial<ItemDeOrden> = {}): ItemDeOrden {
  return {
    orden: 1,
    idArticulo: 10,
    descripcion: 'Yerba mate 1kg',
    cantidadPedida: 5,
    costoUnitarioEstimado: 120.5,
    unidades: 5,
    bultos: null,
    unidadesPorBulto: null,
    descuentoPorcentaje: null,
    idAlicuotaIva: 3,
    porcentajeIva: 21,
    total: 602.5,
    totalConIva: 729.03,
    ...sobrescribir,
  }
}

describe('itemDeOrdenAFormulario', () => {
  it('un item persistido se vuelca por unidad, con su costo final (IVA incluido) y su alícuota', () => {
    const l = itemDeOrdenAFormulario(1, itemFixture())
    expect(l).toMatchObject({ idArticulo: 10, descripcion: 'Yerba mate 1kg', unidadDeMedida: 'Unidad', cantidad: '5', importe: 145.805, idAlicuotaIva: 3 })
    expect(l.costoEstimadoCargado).toBe(120.5)
    expect(l.descuentoPorcentaje).toBeNull()
  })

  it('un item nunca cotizado deja el costo vacío, nunca 0', () => {
    expect(itemDeOrdenAFormulario(2, itemFixture({ costoUnitarioEstimado: null })).importe).toBeNull()
  })

  it('solo bultos se reabre como UM Bulto con la cantidad de bultos y el precio por bulto', () => {
    const l = itemDeOrdenAFormulario(
      3,
      itemFixture({ cantidadPedida: 36, unidades: 0, bultos: 3, unidadesPorBulto: 12, costoUnitarioEstimado: 10 }),
    )
    expect(l).toMatchObject({ unidadDeMedida: 'Bulto', cantidad: '3', importe: 145.2, unidadesPorBulto: 12 })
  })

  it('bultos más unidades sueltas se reabre por la cantidad total en UM Unidad', () => {
    const l = itemDeOrdenAFormulario(4, itemFixture({ cantidadPedida: 38, unidades: 2, bultos: 3, unidadesPorBulto: 12 }))
    expect(l).toMatchObject({ unidadDeMedida: 'Unidad', cantidad: '38', unidadesPorBulto: 12 })
  })

  it('una línea por concepto se reabre sin artículo y un descuento en cero queda vacío', () => {
    const l = itemDeOrdenAFormulario(5, itemFixture({ idArticulo: null, descuentoPorcentaje: 0 }))
    expect(l.idArticulo).toBe('')
    expect(l.descuentoPorcentaje).toBeNull()
  })

  it('un descuento positivo y la alícuota sin dato (0) se reabren como están', () => {
    const l = itemDeOrdenAFormulario(6, itemFixture({ descuentoPorcentaje: 7.5, idAlicuotaIva: 0 }))
    expect(l.descuentoPorcentaje).toBe(7.5)
    expect(l.idAlicuotaIva).toBe('')
  })
})

describe('lineaDeOrdenDesdePrecarga', () => {
  it('toma cantidad, costo (todavía sin IVA), descuento y alícuota de la precarga', () => {
    const l = lineaDeOrdenDesdePrecarga(1, { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: 10, descuentoPorcentaje: 5, idAlicuotaIva: 2 })
    expect(l).toMatchObject({ idArticulo: 5, descripcion: 'Yerba', unidadDeMedida: 'Unidad', cantidad: '4', importe: 10, descuentoPorcentaje: 5, idAlicuotaIva: 2 })
  })

  it('una línea por concepto no lleva artículo, y sin descuento ni alícuota (Reposición) quedan vacíos', () => {
    const l = lineaDeOrdenDesdePrecarga(2, { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: null })
    expect(l).toMatchObject({ idArticulo: '', importe: null, descuentoPorcentaje: null, idAlicuotaIva: '' })
  })
})

describe('lineaDePrecargaAFinal', () => {
  it('lleva el costo neto de la precarga a final con la alícuota de la fila', () => {
    const l = lineaDeOrdenDesdePrecarga(1, { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: 10, idAlicuotaIva: 3 })
    expect(lineaDePrecargaAFinal(l, PORCENTAJES).importe).toBe(12.1)
  })

  it('sin costo, sin alícuota o con una alícuota desconocida no toca la fila', () => {
    const sinCosto = lineaDeOrdenDesdePrecarga(1, { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: null, idAlicuotaIva: 3 })
    const sinAlicuota = lineaDeOrdenDesdePrecarga(2, { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 1, costoUnitarioEstimado: 10 })
    const desconocida = lineaDeOrdenDesdePrecarga(3, { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 1, costoUnitarioEstimado: 10, idAlicuotaIva: 99 })
    expect(lineaDePrecargaAFinal(sinCosto, PORCENTAJES)).toBe(sinCosto)
    expect(lineaDePrecargaAFinal(sinAlicuota, PORCENTAJES)).toBe(sinAlicuota)
    expect(lineaDePrecargaAFinal(desconocida, PORCENTAJES)).toBe(desconocida)
  })
})

describe('modo de precios de la orden', () => {
  it('el costo se carga y se muestra con IVA incluido', () => {
    expect(MODO_DE_PRECIOS_DE_ORDEN).toEqual({ discriminaIva: true, preciosIncluyenIva: true })
  })
})

describe('camposInvalidosDeLineaDeOrden / lineaDeOrdenCompleta', () => {
  it('una fila sin datos no es incompleta: se ignora', () => {
    expect(camposInvalidosDeLineaDeOrden(lineaDeCompraVacia(1))).toEqual([])
    expect(lineasDeOrdenIncompletas([lineaDeCompraVacia(1)])).toEqual([])
  })

  it('el costo puede quedar vacío: una orden se pide sin cotizar', () => {
    expect(lineaDeOrdenCompleta(linea({ importe: null }))).toBe(true)
  })

  it('un costo negativo, sin alícuota, sin cantidad o con descuento mayor a 100 la deja incompleta', () => {
    expect(camposInvalidosDeLineaDeOrden(linea({ importe: -1 }))).toEqual(['importe'])
    expect(camposInvalidosDeLineaDeOrden(linea({ idAlicuotaIva: '' }))).toEqual(['iva'])
    expect(camposInvalidosDeLineaDeOrden(linea({ cantidad: '' }))).toEqual(['cantidad'])
    expect(camposInvalidosDeLineaDeOrden(linea({ descuentoPorcentaje: 101 }))).toEqual(['descuento'])
  })

  it('una cantidad negativa o 0 es inválida (una orden pide stock, no lo descuenta)', () => {
    expect(camposInvalidosDeLineaDeOrden(linea({ cantidad: '-3' }))).toEqual(['cantidad'])
    expect(camposInvalidosDeLineaDeOrden(linea({ cantidad: '0' }))).toEqual(['cantidad'])
  })

  it('un concepto necesita descripción, y el lote de un artículo no se exige', () => {
    expect(camposInvalidosDeLineaDeOrden(linea({ idArticulo: '', descripcion: '' }))).toEqual(['detalle'])
    expect(lineaDeOrdenCompleta(linea({ controlaLote: true, fechaVencimiento: '' }))).toBe(true)
  })

  it('una fracción es inválida para un artículo por unidad y válida por peso', () => {
    expect(lineaDeOrdenCompleta(linea({ cantidad: '2.5', unidadVenta: 'Unidad' }))).toBe(false)
    expect(lineaDeOrdenCompleta(linea({ cantidad: '2.5', unidadVenta: 'Peso' }))).toBe(true)
  })
})

describe('aLineaDeOrdenSolicitada', () => {
  it('un artículo por unidad viaja con cantidad en unidades, costo sin IVA (neto del final tipeado), descuento y alícuota', () => {
    expect(aLineaDeOrdenSolicitada(linea({ descripcion: '  Yerba  ', cantidad: '7', importe: 121, descuentoPorcentaje: 10 }), false, PORCENTAJES)).toEqual({
      idArticulo: 10,
      descripcion: 'Yerba',
      cantidadPedida: 7,
      costoUnitarioEstimado: 100,
      bultos: null,
      unidadesPorBulto: null,
      descuentoPorcentaje: 10,
      idAlicuotaIva: 3,
    })
  })

  it('con UM Bulto viaja bultos y unidades por bulto, cantidad suelta 0 y el costo neto por unidad', () => {
    const enviada = aLineaDeOrdenSolicitada(linea({ unidadDeMedida: 'Bulto', unidadesPorBulto: 12, cantidad: '3', importe: 145.2 }), false, PORCENTAJES)
    expect(enviada).toMatchObject({ cantidadPedida: 0, bultos: 3, unidadesPorBulto: 12, costoUnitarioEstimado: 10 })
  })

  it('un concepto viaja sin artículo, bultos ni unidades por bulto, con su costo neto y su alícuota', () => {
    const enviada = aLineaDeOrdenSolicitada(
      linea({ idArticulo: '', descripcion: 'Flete', unidadesPorBulto: 12, cantidad: '1', importe: 605 }),
      false,
      PORCENTAJES,
    )
    expect(enviada).toEqual({
      idArticulo: null,
      descripcion: 'Flete',
      cantidadPedida: 1,
      costoUnitarioEstimado: 500,
      bultos: null,
      unidadesPorBulto: null,
      descuentoPorcentaje: null,
      idAlicuotaIva: 3,
    })
  })

  it('una fila sin costo viaja sin cotizar: null, nunca 0', () => {
    expect(aLineaDeOrdenSolicitada(linea({ importe: null }), false, PORCENTAJES).costoUnitarioEstimado).toBeNull()
  })

  it('la cantidad con coma se lee igual que con punto', () => {
    expect(aLineaDeOrdenSolicitada(linea({ cantidad: '0,25', unidadVenta: 'Peso' }), false, PORCENTAJES).cantidadPedida).toBe(0.25)
  })

  it('reabrir un item y volver a enviarlo no cambia lo pedido', () => {
    const item = itemFixture({ cantidadPedida: 36, unidades: 0, bultos: 3, unidadesPorBulto: 12, costoUnitarioEstimado: 10, descuentoPorcentaje: 5 })
    expect(aLineaDeOrdenSolicitada(itemDeOrdenAFormulario(1, item), false, PORCENTAJES)).toEqual({
      idArticulo: 10,
      descripcion: 'Yerba mate 1kg',
      cantidadPedida: 0,
      costoUnitarioEstimado: 10,
      bultos: 3,
      unidadesPorBulto: 12,
      descuentoPorcentaje: 5,
      idAlicuotaIva: 3,
    })
  })
})

describe('costo neto guardado: reabrir sin tocar el costo lo reenvía idéntico', () => {
  const casos: [string, number, number, number][] = [
    ['21%', 3, 21, 82.6446],
    ['21% con el neto de un centavo', 3, 21, 0.01],
    ['21% con 4 decimales que no son un final redondo', 3, 21, 82.6445],
    ['10,5%', 2, 10.5, 33.3333],
    ['27%', 4, 27, 7.7777],
    ['exento (0%)', 5, 0, 123.4567],
    ['21% con neto grande', 3, 21, 99999.9999],
  ]

  it.each(casos)('por unidad, %s', (_nombre, idAlicuotaIva, porcentajeIva, neto) => {
    const item = itemFixture({ idAlicuotaIva, porcentajeIva, costoUnitarioEstimado: neto })
    const enviada = aLineaDeOrdenSolicitada(itemDeOrdenAFormulario(1, item), false, PORCENTAJES)
    expect(enviada.costoUnitarioEstimado).toBe(neto)
  })

  it.each(casos)('por bulto de 12 unidades, %s', (_nombre, idAlicuotaIva, porcentajeIva, neto) => {
    const item = itemFixture({ idAlicuotaIva, porcentajeIva, costoUnitarioEstimado: neto, cantidadPedida: 36, unidades: 0, bultos: 3, unidadesPorBulto: 12 })
    const enviada = aLineaDeOrdenSolicitada(itemDeOrdenAFormulario(1, item), true, PORCENTAJES)
    expect(enviada).toMatchObject({ costoUnitarioEstimado: neto, costoEstimadoCargado: neto, bultos: 3, unidadesPorBulto: 12 })
  })

  it('tocar el costo manda el neto del final nuevo, aunque el costo cargado siga siendo el viejo', () => {
    const item = itemFixture({ costoUnitarioEstimado: 100 })
    const fila = { ...itemDeOrdenAFormulario(1, item), importe: 150 }
    const enviada = aLineaDeOrdenSolicitada(fila, true, PORCENTAJES)
    expect(enviada.costoUnitarioEstimado).toBe(123.9669)
    expect(enviada.costoEstimadoCargado).toBe(100)
  })

  it('un final tipeado se convierte a neto con 4 decimales', () => {
    expect(aLineaDeOrdenSolicitada(linea({ importe: 100 }), false, PORCENTAJES).costoUnitarioEstimado).toBe(82.6446)
    expect(aLineaDeOrdenSolicitada(linea({ importe: 100, idAlicuotaIva: 5 }), false, PORCENTAJES).costoUnitarioEstimado).toBe(100)
  })
})

describe('aSolicitudDeOrdenDeCompra', () => {
  it('la fracción de un artículo por unidad no llega a los items de la solicitud', () => {
    const solicitud = aSolicitudDeOrdenDeCompra({ ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2 }, [
      linea({ clave: 1, idArticulo: 10, cantidad: '2.5', unidadVenta: 'Unidad' }),
      linea({ clave: 2, idArticulo: 11, cantidad: '2.5', unidadVenta: 'Peso' }),
      linea({ clave: 3, idArticulo: 12, cantidad: '3', unidadVenta: 'Unidad' }),
    ], PORCENTAJES)

    expect(solicitud.items.map((i) => i.idArticulo)).toEqual([11, 12])
  })

  it('recorta observaciones vacías a null y fechaEsperada vacía a null', () => {
    const solicitud = aSolicitudDeOrdenDeCompra({ ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2, observaciones: '  ' }, [], PORCENTAJES)
    expect(solicitud.observaciones).toBeNull()
    expect(solicitud.fechaEsperada).toBeNull()
  })

  it('fechaEsperada viaja tal cual (DateOnly, sin offset horario)', () => {
    const solicitud = aSolicitudDeOrdenDeCompra(
      { ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2, fechaEsperada: '2026-09-15' },
      [],
      PORCENTAJES,
    )
    expect(solicitud.fechaEsperada).toBe('2026-09-15')
  })

  it('fechaPedido viaja solo si se pasa y no está vacía', () => {
    const encabezado = { ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2 }

    expect(aSolicitudDeOrdenDeCompra(encabezado, [], PORCENTAJES, undefined, '2026-12-05').fechaPedido).toBe('2026-12-05')
    expect(aSolicitudDeOrdenDeCompra(encabezado, [], PORCENTAJES, 'SoloEsta', '2026-12-05').fechaPedido).toBe('2026-12-05')
    expect('fechaPedido' in aSolicitudDeOrdenDeCompra(encabezado, [], PORCENTAJES)).toBe(false)
    expect('fechaPedido' in aSolicitudDeOrdenDeCompra(encabezado, [], PORCENTAJES, undefined, '')).toBe(false)
  })

  it('filtra las líneas incompletas y la fila vacía del final — nunca viajan a medio llenar', () => {
    const solicitud = aSolicitudDeOrdenDeCompra({ ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2 }, [
      linea({ clave: 1 }),
      linea({ clave: 2, cantidad: '' }),
      lineaDeCompraVacia(3),
    ], PORCENTAJES)
    expect(solicitud.items).toHaveLength(1)
  })
})

describe('totalesDeOrdenEnPantalla', () => {
  const porcentajes = { 3: 21 }

  it('con costos finales: el total es lo tipeado menos el descuento y el IVA sale de adentro', () => {
    const totales = totalesDeOrdenEnPantalla(
      [linea({ cantidad: '10', importe: 121, descuentoPorcentaje: 10 }), linea({ clave: 2, importe: null }), linea({ clave: 3, cantidad: '' })],
      porcentajes,
    )
    expect(totales).toMatchObject({ subtotal: 1210, descuentoTotal: 121, ivaTotal: 189, total: 1089 })
    expect(totales.alicuotas[0]).toMatchObject({ neto: 900 })
    expect(totales.alicuotas).toHaveLength(1)
  })

  it('sin filas cotizadas el total es 0 y no hay desglose', () => {
    const totales = totalesDeOrdenEnPantalla([linea({ importe: null })], porcentajes)
    expect(totales.total).toBe(0)
    expect(totales.alicuotas).toEqual([])
  })
})

describe('fechaEsperadaVencida', () => {
  it('solo una fecha anterior a hoy está vencida; hoy, el futuro y el vacío no', () => {
    expect(fechaEsperadaVencida('2026-12-05', '2026-12-06')).toBe(true)
    expect(fechaEsperadaVencida('2026-12-06', '2026-12-06')).toBe(false)
    expect(fechaEsperadaVencida('2026-12-07', '2026-12-06')).toBe(false)
    expect(fechaEsperadaVencida('', '2026-12-06')).toBe(false)
  })
})

describe('estados del ciclo vigente', () => {
  it('ofrece los cuatro estados vigentes, cada uno con su clase de badge', () => {
    expect([...ESTADOS_OC]).toEqual(['Pendiente', 'Parcial', 'Recibida', 'Anulada'])
    expect(ESTADOS_OC.map(claseDeBadgeDeEstadoOc)).toEqual(['text-bg-primary', 'text-bg-warning', 'text-bg-success', 'text-bg-danger'])
  })
})

describe('columnas ordenables', () => {
  it('son exactamente las claves que ordena el servidor, las dos de importe incluidas', () => {
    expect([...COLUMNAS_ORDENABLES_DE_ORDENES_DE_COMPRA]).toEqual([
      'numero',
      'proveedor',
      'puntoVenta',
      'estado',
      'fechaEmision',
      'fechaEsperada',
      'totalEstimado',
      'sinRecibir',
    ])
  })
})

describe('estadoDePrecargaDeFaltantes', () => {
  it('conserva las claves de la precarga de Reposición y suma el origen y las líneas completas', () => {
    const items = [
      { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: 10, descuentoPorcentaje: null, idAlicuotaIva: 2 },
      { idArticulo: null, descripcion: 'Flete', cantidadPedida: 1, costoUnitarioEstimado: null, descuentoPorcentaje: 5, idAlicuotaIva: 2 },
    ]
    expect(
      estadoDePrecargaDeFaltantes({ idOrdenOrigen: 9, numeroOrdenOrigen: 31, idProveedor: 3, idPuntoVenta: 7, items }),
    ).toEqual({ idProveedor: 3, idPuntoVenta: 7, idOrdenOrigen: 9, numeroOrdenOrigen: 31, items })
  })
})

describe('edición de una orden de un lote: costo cargado, manual y alcance', () => {
  const encabezado = { ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2 }

  it('una línea reabierta guarda el costo unitario del servidor y su marca de manual', () => {
    const l = itemDeOrdenAFormulario(1, itemFixture({ costoUnitarioEstimado: 80, costoEstimadoManual: true, unidadesPorBulto: 12, bultos: 3, unidades: 0 }))

    expect(l.costoEstimadoCargado).toBe(80)
    expect(l.costoEstimadoManual).toBe(true)
    expect(l.importe).toBe(1161.6)
  })

  it('una línea sin marca del servidor no es manual', () => {
    expect(itemDeOrdenAFormulario(1, itemFixture()).costoEstimadoManual).toBe(false)
  })

  it('sin alcance ninguna línea manda costo cargado y el cuerpo no lleva alcance', () => {
    const solicitud = aSolicitudDeOrdenDeCompra(encabezado, [linea({ costoEstimadoCargado: 100 })], PORCENTAJES)

    expect(solicitud).not.toHaveProperty('alcance')
    expect(solicitud.items[0]).not.toHaveProperty('costoEstimadoCargado')
  })

  it.each(['SoloEsta', 'TodasLasPendientesDelLote'] as const)('con alcance %s viaja el alcance y cada línea reenvía su costo cargado', (alcance) => {
    const solicitud = aSolicitudDeOrdenDeCompra(
      encabezado,
      [linea({ clave: 1, importe: 121, costoEstimadoCargado: 80 }), linea({ clave: 2, idArticulo: 11, importe: 100, costoEstimadoCargado: 82.6446 })],
      PORCENTAJES,
      alcance,
    )

    expect(solicitud.alcance).toBe(alcance)
    expect(solicitud.items.map((i) => [i.costoUnitarioEstimado, i.costoEstimadoCargado])).toEqual([
      [100, 80],
      [82.6446, 82.6446],
    ])
  })

  it('una línea creada en la edición, o sin costo cargado, no manda nada', () => {
    const solicitud = aSolicitudDeOrdenDeCompra(
      encabezado,
      [linea({ clave: 1 }), linea({ clave: 2, idArticulo: 11, costoEstimadoCargado: null })],
      PORCENTAJES,
      'SoloEsta',
    )

    expect(solicitud.items[0]).not.toHaveProperty('costoEstimadoCargado')
    expect(solicitud.items[1]).not.toHaveProperty('costoEstimadoCargado')
  })
})

describe('alícuota de una línea guardada que ya no está en el catálogo', () => {
  const item = itemFixture({ idAlicuotaIva: 9, porcentajeIva: 21, costoUnitarioEstimado: 82.6446 })

  it('el índice incorpora la tasa que el servidor devolvió con cada línea, sin pisar el catálogo', () => {
    expect(porcentajesConAlicuotasDeItems({ 3: 21 }, [item])).toEqual({ 3: 21, 9: 21 })
    expect(porcentajesConAlicuotasDeItems({ 9: 10.5 }, [item])).toEqual({ 9: 10.5 })
  })

  it('sin tocar el costo reenvía el neto guardado', () => {
    const porcentajes = porcentajesConAlicuotasDeItems(PORCENTAJES, [item])
    expect(aLineaDeOrdenSolicitada(itemDeOrdenAFormulario(1, item), false, porcentajes).costoUnitarioEstimado).toBe(82.6446)
  })

  it('tocando el costo convierte con la tasa real de la línea', () => {
    const porcentajes = porcentajesConAlicuotasDeItems(PORCENTAJES, [item])
    const fila = { ...itemDeOrdenAFormulario(1, item), importe: 100 }
    expect(aLineaDeOrdenSolicitada(fila, false, porcentajes).costoUnitarioEstimado).toBe(82.6446)
  })
})

describe('clienteDeOrdenesDeCompra — vincular compras existentes', () => {
  afterEach(() => {
    apiGetMock.mockReset()
    apiPostMock.mockReset()
  })

  it('lee las compras vinculables de la orden', async () => {
    apiGetMock.mockResolvedValue([])
    await clienteDeOrdenesDeCompra.comprasVinculables(7)
    expect(apiGetMock).toHaveBeenCalledWith('/ordenes-compra/7/compras-vinculables')
  })

  it('vincula mandando solo idsCompra en el cuerpo', async () => {
    apiPostMock.mockResolvedValue({ idOrdenCompra: 7, idsCompra: [31, 32], estadoDeLaOrden: 'recibida' })
    const r = await clienteDeOrdenesDeCompra.vincularCompras(7, [31, 32])
    expect(apiPostMock).toHaveBeenCalledWith('/ordenes-compra/7/vincular-compras', { idsCompra: [31, 32] })
    expect(r.estadoDeLaOrden).toBe('recibida')
  })
})
