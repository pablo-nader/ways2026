import { describe, expect, it } from 'vitest'
import type { CompraListada, TipoComprobanteListado } from '../../api/tipos'
import {
  accionesDeCabeceraDeCompra,
  accionesDeCompra,
  avisoDeAnulacion,
  etiquetaDeCompra,
  sePuedeEditarLaCompra,
  sePuedePagarConSaldo,
  textoDePagosDeLaAnulacion,
  textoDePendiente,
} from './reglasDeAccionesDeCompra'

function compra(sobrescribir: Partial<CompraListada> = {}): CompraListada {
  return {
    id: 1,
    idProveedor: 1,
    idTipoComprobante: 5,
    numeroExterno: '0001-00000010',
    estado: 'Confirmada',
    fechaRecepcion: null,
    total: 1000,
    saldoPendiente: 400,
    origen: 'Manual',
    nombreProveedor: 'Proveedor',
    fechaComprobante: '2026-12-01',
    estadoPago: 'Pendiente',
    cantidadDePagos: 1,
    importePagado: 600,
    tieneArticulos: true,
    ...sobrescribir,
  }
}

const FACTURA = { signo: 1 } as TipoComprobanteListado
const NOTA_DE_CREDITO = { signo: -1 } as TipoComprobanteListado

const porTipo = (c: CompraListada, tipo: TipoComprobanteListado | null = FACTURA, escribe = true) =>
  Object.fromEntries(accionesDeCompra(c, tipo, escribe).map((a) => [a.tipo, a]))

describe('etiquetaDeCompra', () => {
  it('usa el número externo y, sin él, el id', () => {
    expect(etiquetaDeCompra({ id: 7, numeroExterno: 'A-1' })).toBe('A-1')
    expect(etiquetaDeCompra({ id: 7, numeroExterno: null })).toBe('#7')
  })
})

describe('sePuedeEditarLaCompra', () => {
  it.each([
    ['Borrador', false, true, true],
    ['Confirmada', false, true, true],
    ['Confirmada', true, true, false],
    ['Anulada', false, true, false],
    ['Borrador', false, false, false],
    ['Confirmada', false, false, false],
  ] as const)('%s, nota de crédito %s, escribe %s -> edita %s', (estado, nota, escribe, esperado) => {
    expect(sePuedeEditarLaCompra({ estado }, nota, escribe)).toBe(esperado)
  })
})

describe('accionesDeCompra — aplicar nota de crédito', () => {
  it('solo una nota de crédito confirmada, y solo para quien escribe, ofrece aplicar a facturas', () => {
    expect(porTipo(compra(), NOTA_DE_CREDITO).aplicar).toMatchObject({
      etiqueta: 'Aplicar a facturas la nota de crédito 0001-00000010',
      deshabilitada: false,
    })
    expect(porTipo(compra(), FACTURA).aplicar).toBeUndefined()
    expect(porTipo(compra({ estado: 'Borrador' }), NOTA_DE_CREDITO).aplicar).toBeUndefined()
    expect(porTipo(compra(), NOTA_DE_CREDITO, false).aplicar).toBeUndefined()
  })
})

describe('accionesDeCompra — abrir', () => {
  it('Editar con su tooltip y nombre cuando se puede editar', () => {
    const { editar, ver } = porTipo(compra())

    expect(ver).toBeUndefined()
    expect(editar).toEqual({
      tipo: 'editar',
      tooltip: 'Editar',
      etiqueta: 'Editar compra 0001-00000010 en una pestaña nueva',
      deshabilitada: false,
      href: '/compras/1',
    })
  })

  it('Ver cuando no se puede editar: anulada, nota de crédito o sin permiso de escritura', () => {
    for (const acciones of [
      porTipo(compra({ estado: 'Anulada' })),
      porTipo(compra(), NOTA_DE_CREDITO),
      porTipo(compra(), FACTURA, false),
    ]) {
      expect(acciones.editar).toBeUndefined()
      expect(acciones.ver).toMatchObject({
        tooltip: 'Ver detalle',
        etiqueta: 'Ver compra 0001-00000010 en una pestaña nueva',
        deshabilitada: false,
        href: '/compras/1',
      })
    }
  })

  it('quien no escribe solo recibe Ver: las demás acciones son de escritura o de GestionDeCatalogo', () => {
    expect(accionesDeCompra(compra(), FACTURA, false).map((a) => a.tipo)).toEqual(['ver'])
  })

  it('una compra sin número usa su id en los nombres', () => {
    expect(porTipo(compra({ numeroExterno: null })).pagar.etiqueta).toBe('Pagar compra #1')
  })
})

describe('accionesDeCompra — Pagar', () => {
  it('habilitada en una confirmada con saldo', () => {
    expect(porTipo(compra()).pagar).toMatchObject({ deshabilitada: false, tooltip: 'Pagar', etiqueta: 'Pagar compra 0001-00000010' })
  })

  it.each([
    [{ estado: 'Anulada' as const }, FACTURA, 'No se puede pagar: está anulada'],
    [{ estado: 'Borrador' as const, saldoPendiente: 0 }, FACTURA, 'Confirmá la compra para pagarla'],
    [{}, NOTA_DE_CREDITO, 'Una nota de crédito no se paga'],
    [{ saldoPendiente: 0 }, FACTURA, 'No tiene saldo pendiente'],
  ])('deshabilitada con el motivo %#', (cambios, tipo, motivo) => {
    const { pagar } = porTipo(compra(cambios), tipo)

    expect(pagar.deshabilitada).toBe(true)
    expect(pagar.tooltip).toBe(motivo)
    expect(pagar.etiqueta).toBe(`Pagar compra 0001-00000010 (${motivo})`)
  })
})

describe('sePuedePagarConSaldo', () => {
  it('usa el saldo que se le pasa y no el de la fila: quitar un pago devuelve saldo a una compra saldada', () => {
    const saldada = compra({ saldoPendiente: 0 })

    expect(sePuedePagarConSaldo(saldada, false, 0)).toBe(false)
    expect(sePuedePagarConSaldo(saldada, false, 250)).toBe(true)
  })

  it('una anulada, un borrador o una nota de crédito nunca se pagan, aunque haya saldo', () => {
    expect(sePuedePagarConSaldo(compra({ estado: 'Anulada' }), false, 250)).toBe(false)
    expect(sePuedePagarConSaldo(compra({ estado: 'Borrador' }), false, 250)).toBe(false)
    expect(sePuedePagarConSaldo(compra(), true, 250)).toBe(false)
  })
})

describe('accionesDeCompra — Ver pagos', () => {
  it('habilitada solo si la compra tiene pagos aplicados', () => {
    expect(porTipo(compra({ cantidadDePagos: 2 })).verPagos).toMatchObject({ deshabilitada: false, tooltip: 'Ver pagos' })
  })

  it('deshabilitada sin pagos, con el motivo en el tooltip y en el nombre', () => {
    const { verPagos } = porTipo(compra({ cantidadDePagos: 0 }))

    expect(verPagos.deshabilitada).toBe(true)
    expect(verPagos.tooltip).toBe('Todavía no tiene pagos')
    expect(verPagos.etiqueta).toBe('Ver pagos de la compra 0001-00000010 (Todavía no tiene pagos)')
  })
})

describe('accionesDeCompra — Anular', () => {
  it('habilitada en una confirmada, también una nota de crédito', () => {
    expect(porTipo(compra()).anular.deshabilitada).toBe(false)
    expect(porTipo(compra(), NOTA_DE_CREDITO).anular.deshabilitada).toBe(false)
  })

  it('un borrador dice que se descarta desde el detalle', () => {
    expect(porTipo(compra({ estado: 'Borrador' })).anular).toMatchObject({
      deshabilitada: true,
      tooltip: 'Un borrador no se anula: se descarta desde el detalle',
    })
  })

  it('una anulada dice que ya está anulada', () => {
    expect(porTipo(compra({ estado: 'Anulada' })).anular).toMatchObject({ deshabilitada: true, tooltip: 'Ya está anulada' })
  })
})

describe('textoDePendiente', () => {
  it('el importe cuando queda saldo y un guion cuando no', () => {
    expect(textoDePendiente(1234.5)).toBe('$ 1.234,50')
    expect(textoDePendiente(0)).toBe('—')
  })
})

describe('textoDePagosDeLaAnulacion', () => {
  it('singular, plural y sin pagos', () => {
    expect(textoDePagosDeLaAnulacion(1, 100)).toBe('El pago aplicado ($ 100,00) no se revierte: queda como saldo a favor del proveedor.')
    expect(textoDePagosDeLaAnulacion(3, 250.5)).toBe(
      'Los 3 pagos aplicados ($ 250,50) no se revierten: quedan como saldo a favor del proveedor.',
    )
    expect(textoDePagosDeLaAnulacion(0, 0)).toBeNull()
  })

  it('sin conteo (el detalle de la compra no lo trae) no da cifra, y nada si no hay importe', () => {
    expect(textoDePagosDeLaAnulacion(null, 80)).toBe('Los pagos aplicados no se revierten: quedan como saldo a favor del proveedor.')
    expect(textoDePagosDeLaAnulacion(null, 0)).toBeNull()
  })
})

describe('avisoDeAnulacion', () => {
  it('dice que los pagos quedaron a cuenta del proveedor', () => {
    expect(avisoDeAnulacion(0)).toBe('Compra anulada.')
    expect(avisoDeAnulacion(1)).toBe('Compra anulada. El pago quedó a cuenta del proveedor.')
    expect(avisoDeAnulacion(2)).toBe('Compra anulada. Los 2 pagos quedaron a cuenta del proveedor.')
  })
})

describe('accionesDeCabeceraDeCompra', () => {
  const cabecera = (c: CompraListada, tipo: TipoComprobanteListado | null = FACTURA, escribe = true) =>
    Object.fromEntries(accionesDeCabeceraDeCompra(c, tipo, escribe).map((a) => [a.tipo, a]))

  it('una confirmada con saldo y pagos tiene las cuatro acciones, en el orden de la cabecera, sin enlaces', () => {
    const acciones = accionesDeCabeceraDeCompra(compra(), FACTURA, true)
    expect(acciones.map((a) => a.tipo)).toEqual(['verPagos', 'editar', 'anular', 'pagar'])
    expect(acciones.every((a) => !a.deshabilitada && !('href' in a))).toBe(true)
    expect(acciones.map((a) => a.etiqueta)).toEqual(['Ver pagos de la compra', 'Editar compra', 'Anular compra', 'Pagar compra'])
  })

  it('ningún tooltip habla de una pestaña nueva', () => {
    for (const a of accionesDeCabeceraDeCompra(compra(), FACTURA, true)) expect(a.tooltip).not.toMatch(/pestaña/)
    for (const a of accionesDeCabeceraDeCompra(compra({ cantidadDePagos: 0 }), FACTURA, true)) expect(a.etiqueta).not.toMatch(/pestaña/)
  })

  it('usa los mismos motivos que la grilla para lo que no está disponible', () => {
    const c = compra({ saldoPendiente: 0, cantidadDePagos: 0 })
    const grilla = porTipo(c)
    const encabezado = cabecera(c)
    expect(encabezado.pagar.tooltip).toBe(grilla.pagar.tooltip)
    expect(encabezado.verPagos.tooltip).toBe(grilla.verPagos.tooltip)
    expect(encabezado.pagar.deshabilitada).toBe(true)
    expect(encabezado.verPagos.deshabilitada).toBe(true)
    expect(encabezado.pagar.etiqueta).toBe('Pagar compra (No tiene saldo pendiente)')
  })

  it('una nota de crédito no se edita ni se paga, y el motivo se dice', () => {
    const acciones = cabecera(compra(), NOTA_DE_CREDITO)
    expect(acciones.editar).toMatchObject({ deshabilitada: true, tooltip: 'Una nota de crédito no se edita' })
    expect(acciones.pagar).toMatchObject({ deshabilitada: true, tooltip: 'Una nota de crédito no se paga' })
    expect(acciones.anular.deshabilitada).toBe(false)
  })

  it.each(['Borrador', 'Anulada'] as const)('una compra %s no tiene acciones en la cabecera', (estado) => {
    expect(accionesDeCabeceraDeCompra(compra({ estado }), FACTURA, true)).toEqual([])
  })

  it('quien no escribe no tiene acciones', () => {
    expect(accionesDeCabeceraDeCompra(compra(), FACTURA, false)).toEqual([])
  })
})
