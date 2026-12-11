import { describe, expect, it } from 'vitest'
import { fechaEsperadaDePrecarga, precargaDeOrdenDesdeEstado } from './precargaDeOrden'

const linea = { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: 10, descuentoPorcentaje: 5, idAlicuotaIva: 2 }

describe('precargaDeOrdenDesdeEstado', () => {
  it('lo que no es un objeto, o no trae nada, no precarga', () => {
    expect(precargaDeOrdenDesdeEstado(null)).toBeNull()
    expect(precargaDeOrdenDesdeEstado(undefined)).toBeNull()
    expect(precargaDeOrdenDesdeEstado('texto')).toBeNull()
    expect(precargaDeOrdenDesdeEstado({})).toBeNull()
    expect(precargaDeOrdenDesdeEstado({ items: [] })).toBeNull()
  })

  it('el estado del calendario de Proveedores trae proveedor, fecha esperada y día de pedido', () => {
    expect(precargaDeOrdenDesdeEstado({ idProveedor: 4, fechaEsperada: '2026-12-20', fechaPedido: '2026-12-05' })).toEqual({
      idProveedor: 4,
      idPuntoVenta: null,
      fechaEsperada: '2026-12-20',
      fechaPedido: '2026-12-05',
      origen: null,
      items: [],
      lineasDescartadas: 0,
    })
  })

  it('el día de pedido pasado se conserva tal cual', () => {
    expect(precargaDeOrdenDesdeEstado({ idProveedor: 4, fechaPedido: '2020-01-02' })?.fechaPedido).toBe('2020-01-02')
  })

  it('un día de pedido con otra forma se descarta, y solo no basta para precargar', () => {
    expect(precargaDeOrdenDesdeEstado({ idProveedor: 4, fechaPedido: '02/01/2020' })?.fechaPedido).toBe('')
    expect(precargaDeOrdenDesdeEstado({ idProveedor: 4, fechaPedido: 20200102 })?.fechaPedido).toBe('')
    expect(precargaDeOrdenDesdeEstado({ fechaPedido: '2020-01-02' })).not.toBeNull()
  })

  it('el estado de Reposición trae proveedor, punto de venta y líneas sin descuento ni alícuota', () => {
    const precarga = precargaDeOrdenDesdeEstado({
      idProveedor: 4,
      idPuntoVenta: 9,
      items: [{ idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: null }],
    })
    expect(precarga?.items).toEqual([
      { idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 4, costoUnitarioEstimado: null, descuentoPorcentaje: null, idAlicuotaIva: null },
    ])
    expect(precarga?.idPuntoVenta).toBe(9)
  })

  it('el estado de "Volver a pedir faltantes" suma el origen y las líneas por concepto', () => {
    const precarga = precargaDeOrdenDesdeEstado({
      idProveedor: 4,
      idPuntoVenta: 9,
      idOrdenOrigen: 30,
      numeroOrdenOrigen: 55,
      items: [linea, { ...linea, idArticulo: null, descripcion: 'Flete' }],
    })
    expect(precarga?.origen).toEqual({ idOrden: 30, numero: 55 })
    expect(precarga?.items.map((i) => i.idArticulo)).toEqual([5, null])
    expect(precarga?.items[0]).toEqual(linea)
  })

  it('un origen sin número conserva el id', () => {
    expect(precargaDeOrdenDesdeEstado({ idOrdenOrigen: 30, numeroOrdenOrigen: null })?.origen).toEqual({ idOrden: 30, numero: null })
  })

  it('cada campo con otra forma se descarta sin tirar la precarga entera', () => {
    const precarga = precargaDeOrdenDesdeEstado({
      idProveedor: '4',
      idPuntoVenta: 9,
      fechaEsperada: '15/01/2027',
      idOrdenOrigen: 0,
      items: [linea, { ...linea, cantidadPedida: 0 }, { ...linea, cantidadPedida: 'x' }, { ...linea, descripcion: 3 }, { ...linea, idArticulo: 1.5 }, null, 'x'],
    })
    expect(precarga).toEqual({ idProveedor: null, idPuntoVenta: 9, fechaEsperada: '', fechaPedido: '', origen: null, items: [linea], lineasDescartadas: 6 })
  })
})

describe('lineasDescartadas', () => {
  it('un estado con solo líneas inválidas no es una precarga vacía: informa cuántas se descartaron', () => {
    const precarga = precargaDeOrdenDesdeEstado({ items: [{ idArticulo: 5, descripcion: 'Yerba', cantidadPedida: 0, costoUnitarioEstimado: null }] })
    expect(precarga?.items).toEqual([])
    expect(precarga?.lineasDescartadas).toBe(1)
  })
})

describe('fechaEsperadaDePrecarga', () => {
  const precarga = (fechaEsperada: string) => ({ idProveedor: 4, idPuntoVenta: null, fechaEsperada, fechaPedido: '', origen: null, items: [], lineasDescartadas: 0 })

  it('una fecha de hoy o futura se conserva', () => {
    expect(fechaEsperadaDePrecarga(precarga('2026-12-06'), '2026-12-06')).toBe('2026-12-06')
    expect(fechaEsperadaDePrecarga(precarga('2026-12-20'), '2026-12-06')).toBe('2026-12-20')
  })

  it('una fecha vencida, o sin precarga, queda vacía', () => {
    expect(fechaEsperadaDePrecarga(precarga('2026-12-05'), '2026-12-06')).toBe('')
    expect(fechaEsperadaDePrecarga(null, '2026-12-06')).toBe('')
  })
})
