import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  aLineaDeOrdenSolicitada,
  aSolicitudDeOrdenDeCompra,
  claseDeBadgeDeEstadoOc,
  claseDeBadgeDeEstadoOrdenCompra,
  COLUMNAS_ORDENABLES_DE_ORDENES_DE_COMPRA,
  construirQueryDeOrdenesDeCompra,
  ESTADOS_OC,
  encabezadoDeOrdenVacio,
  estadoDePrecargaDeFaltantes,
  etiquetaDeEstadoOrdenCompra,
  filtrosDeOrdenesDeCompraVacios,
  formatearCantidadNullable,
  formatearDesvio,
  formatearMonedaNullable,
  itemDeOrdenAFormulario,
  lineaDeOrdenCompletaParaEnvio,
  lineaDeOrdenVacia,
} from './ordenesDeCompra'
import type { EstadoOrdenCompra, ItemDeOrden } from './tipos'

describe('aLineaDeOrdenSolicitada — separador decimal', () => {
  it('la cantidad y el costo estimado con coma se leen igual que con punto', () => {
    const base = { clave: 1, idArticulo: 10, descripcion: '' } as const
    const conComa = aLineaDeOrdenSolicitada({ ...base, cantidadPedida: '0,25', costoUnitarioEstimado: '10,5' })
    const conPunto = aLineaDeOrdenSolicitada({ ...base, cantidadPedida: '0.25', costoUnitarioEstimado: '10.5' })

    expect(conComa).toMatchObject({ cantidadPedida: 0.25, costoUnitarioEstimado: 10.5 })
    expect(conComa).toEqual(conPunto)
  })
})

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

describe('etiquetaDeEstadoOrdenCompra / claseDeBadgeDeEstadoOrdenCompra', () => {
  const estados: EstadoOrdenCompra[] = ['Borrador', 'Enviada', 'RecibidaParcial', 'Cerrada', 'Anulada']

  it('cada estado tiene una etiqueta y una clase de badge propias y distintas', () => {
    const etiquetas = estados.map(etiquetaDeEstadoOrdenCompra)
    const clases = estados.map(claseDeBadgeDeEstadoOrdenCompra)
    expect(new Set(etiquetas).size).toBe(estados.length)
    expect(etiquetas).toContain('Recibida parcial')
    expect(clases).toContain('text-bg-warning')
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
  return { orden: 1, idArticulo: 10, descripcion: 'Yerba mate 1kg', cantidadPedida: 5, costoUnitarioEstimado: 120.5, ...sobrescribir }
}

describe('itemDeOrdenAFormulario / lineaDeOrdenVacia', () => {
  it('un item persistido con costo se vuelca tal cual', () => {
    const linea = itemDeOrdenAFormulario(1, itemFixture())
    expect(linea).toEqual({ clave: 1, idArticulo: 10, descripcion: 'Yerba mate 1kg', cantidadPedida: '5', costoUnitarioEstimado: '120.5' })
  })

  it('un item nunca cotizado vuelca costoUnitarioEstimado como cadena vacía, nunca "0"', () => {
    const linea = itemDeOrdenAFormulario(2, itemFixture({ costoUnitarioEstimado: null }))
    expect(linea.costoUnitarioEstimado).toBe('')
  })

  it('lineaDeOrdenVacia arranca sin artículo ni cantidad', () => {
    expect(lineaDeOrdenVacia(9)).toEqual({ clave: 9, idArticulo: '', descripcion: '', cantidadPedida: '', costoUnitarioEstimado: '' })
  })
})

describe('lineaDeOrdenCompletaParaEnvio', () => {
  it('sin artículo es incompleta', () => {
    expect(lineaDeOrdenCompletaParaEnvio(lineaDeOrdenVacia(1))).toBe(false)
  })

  it('con artículo pero sin cantidad es incompleta', () => {
    expect(lineaDeOrdenCompletaParaEnvio({ ...lineaDeOrdenVacia(1), idArticulo: 10 })).toBe(false)
  })

  it('cantidad 0 o negativa es incompleta (cantidad_pedida > 0 en el CHECK del servidor)', () => {
    expect(lineaDeOrdenCompletaParaEnvio({ ...lineaDeOrdenVacia(1), idArticulo: 10, cantidadPedida: '0' })).toBe(false)
    expect(lineaDeOrdenCompletaParaEnvio({ ...lineaDeOrdenVacia(1), idArticulo: 10, cantidadPedida: '-3' })).toBe(false)
  })

  it('artículo + cantidad positiva es completa, con o sin costo', () => {
    expect(lineaDeOrdenCompletaParaEnvio({ ...lineaDeOrdenVacia(1), idArticulo: 10, cantidadPedida: '5' })).toBe(true)
  })

  it('una fracción es incompleta para un artículo por unidad y completa para uno por peso o sin unidad conocida', () => {
    const base = { ...lineaDeOrdenVacia(1), idArticulo: 10, cantidadPedida: '2.5' }

    expect(lineaDeOrdenCompletaParaEnvio({ ...base, unidadVenta: 'Unidad' })).toBe(false)
    expect(lineaDeOrdenCompletaParaEnvio({ ...base, unidadVenta: 'Peso' })).toBe(true)
    expect(lineaDeOrdenCompletaParaEnvio(base)).toBe(true)
  })

  it('un entero es completo para un artículo por unidad', () => {
    expect(lineaDeOrdenCompletaParaEnvio({ ...lineaDeOrdenVacia(1), idArticulo: 10, cantidadPedida: '4', unidadVenta: 'Unidad' })).toBe(true)
  })
})

describe('aLineaDeOrdenSolicitada', () => {
  it('mapea cantidadPedida/costoUnitarioEstimado a número, costo vacío a null', () => {
    const linea = aLineaDeOrdenSolicitada({ clave: 1, idArticulo: 10, descripcion: '  Yerba  ', cantidadPedida: '7', costoUnitarioEstimado: '' })
    expect(linea).toEqual({ idArticulo: 10, descripcion: 'Yerba', cantidadPedida: 7, costoUnitarioEstimado: null })
  })

  it('un costo seteado viaja como número, nunca string', () => {
    const linea = aLineaDeOrdenSolicitada({ clave: 1, idArticulo: 10, descripcion: 'X', cantidadPedida: '3', costoUnitarioEstimado: '99.9' })
    expect(linea.costoUnitarioEstimado).toBe(99.9)
  })
})

describe('aSolicitudDeOrdenDeCompra', () => {
  it('la fracción de un artículo por unidad no llega a los items de la solicitud', () => {
    const solicitud = aSolicitudDeOrdenDeCompra({ ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2 }, [
      { ...lineaDeOrdenVacia(1), idArticulo: 10, cantidadPedida: '2.5', unidadVenta: 'Unidad' },
      { ...lineaDeOrdenVacia(2), idArticulo: 11, cantidadPedida: '2.5', unidadVenta: 'Peso' },
      { ...lineaDeOrdenVacia(3), idArticulo: 12, cantidadPedida: '3', unidadVenta: 'Unidad' },
    ])

    expect(solicitud.items.map((i) => i.idArticulo)).toEqual([11, 12])
  })

  it('recorta observaciones vacías a null y fechaEsperada vacía a null', () => {
    const solicitud = aSolicitudDeOrdenDeCompra({ ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2, observaciones: '  ' }, [])
    expect(solicitud.observaciones).toBeNull()
    expect(solicitud.fechaEsperada).toBeNull()
  })

  it('fechaEsperada viaja tal cual (DateOnly, sin offset horario)', () => {
    const solicitud = aSolicitudDeOrdenDeCompra(
      { ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2, fechaEsperada: '2026-09-15' },
      [],
    )
    expect(solicitud.fechaEsperada).toBe('2026-09-15')
  })

  it('filtra las líneas incompletas — nunca viajan a medio llenar', () => {
    const solicitud = aSolicitudDeOrdenDeCompra({ ...encabezadoDeOrdenVacio(), idProveedor: 1, idPuntoVenta: 2 }, [
      { clave: 1, idArticulo: 10, descripcion: 'A', cantidadPedida: '5', costoUnitarioEstimado: '' },
      { clave: 2, idArticulo: '', descripcion: '', cantidadPedida: '', costoUnitarioEstimado: '' },
    ])
    expect(solicitud.items).toHaveLength(1)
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
