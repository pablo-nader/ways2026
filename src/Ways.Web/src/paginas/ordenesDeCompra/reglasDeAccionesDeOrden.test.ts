import { describe, expect, it } from 'vitest'
import type { EstadoOc, OrdenDeCompraListada } from '../../api/tipos'
import { accionesDeOrden, etiquetaDeOrden, mostrarComoAtrasada, textoDeErrorDeAnulacion, textoDeErrorDeFaltantes, textoDeSinRecibir } from './reglasDeAccionesDeOrden'

function orden(sobrescribir: Partial<OrdenDeCompraListada> = {}): OrdenDeCompraListada {
  return {
    id: 4,
    idProveedor: 1,
    idPuntoVenta: 7,
    numero: 12,
    fechaEmision: '2026-12-01T12:00:00Z',
    fechaEsperada: '2026-12-10',
    estadoOc: 'Pendiente',
    nombreProveedor: 'Proveedor Uno SA',
    nombrePuntoVenta: 'Local Centro',
    totalEstimado: 1000,
    sinRecibir: 1000,
    sinRecibirUnidades: 3,
    atrasada: false,
    cantidadDeCompras: 0,
    ...sobrescribir,
  }
}

const tipos = (o: OrdenDeCompraListada, puedeEscribir = true) => accionesDeOrden(o, puedeEscribir).map((a) => a.tipo)
const porTipo = (o: OrdenDeCompraListada, tipo: string, puedeEscribir = true) =>
  accionesDeOrden(o, puedeEscribir).find((a) => a.tipo === tipo)!

describe('accionesDeOrden', () => {
  it('una pendiente se edita y ofrece recepción, ver compras y anular, todo disponible salvo ver compras sin compras', () => {
    expect(tipos(orden())).toEqual(['editar', 'recepcion', 'vincular', 'verCompras', 'anular'])
    expect(porTipo(orden(), 'editar')).toMatchObject({ deshabilitada: false, href: '/ordenes-compra/4', tooltip: 'Editar' })
    expect(porTipo(orden(), 'recepcion')).toMatchObject({ deshabilitada: false, tooltip: 'Registrar recepción' })
    expect(porTipo(orden(), 'anular')).toMatchObject({ deshabilitada: false, tooltip: 'Anular' })
    expect(porTipo(orden(), 'verCompras')).toMatchObject({ deshabilitada: true, tooltip: 'Todavía no tiene compras' })
  })

  it('una parcial se abre para ver, admite otra recepción, ofrece volver a pedir los faltantes y no se anula', () => {
    const parcial = orden({ estadoOc: 'Parcial', cantidadDeCompras: 1 })
    expect(tipos(parcial)).toEqual(['ver', 'recepcion', 'repetir', 'vincular', 'verCompras', 'anular'])
    expect(porTipo(parcial, 'recepcion')).toMatchObject({ deshabilitada: false, tooltip: 'Registrar recepción' })
    expect(porTipo(parcial, 'ver')).toMatchObject({ deshabilitada: false, tooltip: 'Ver detalle', href: '/ordenes-compra/4' })
    expect(porTipo(parcial, 'repetir')).toMatchObject({ deshabilitada: false, tooltip: 'Volver a pedir faltantes' })
    expect(porTipo(parcial, 'verCompras').deshabilitada).toBe(false)
    expect(porTipo(parcial, 'anular')).toMatchObject({ deshabilitada: true, tooltip: 'Solo se anula una orden pendiente' })
  })

  it.each<[EstadoOc, string]>([
    ['Recibida', 'Ya fue recibida'],
    ['Anulada', 'Está anulada'],
  ])('una %s no admite recepción: queda inerte con su motivo', (estadoOc, motivo) => {
    const o = orden({ estadoOc, cantidadDeCompras: 1 })
    expect(tipos(o)).toEqual(['ver', 'recepcion', 'vincular', 'verCompras', 'anular'])
    expect(porTipo(o, 'recepcion')).toMatchObject({ deshabilitada: true, tooltip: motivo, etiqueta: `Registrar recepción de la orden 12 (${motivo})` })
  })

  it.each<EstadoOc>(['Pendiente', 'Parcial', 'Recibida'])('vincular compras queda disponible en una %s', (estadoOc) => {
    expect(porTipo(orden({ estadoOc }), 'vincular')).toMatchObject({
      deshabilitada: false,
      tooltip: 'Vincular compras',
      etiqueta: 'Vincular compras a la orden 12',
      href: null,
    })
  })

  it('vincular compras en una anulada queda inerte con su motivo', () => {
    expect(porTipo(orden({ estadoOc: 'Anulada' }), 'vincular')).toMatchObject({
      deshabilitada: true,
      tooltip: 'Está anulada',
      etiqueta: 'Vincular compras a la orden 12 (Está anulada)',
    })
  })

  it('volver a pedir faltantes solo se ofrece sobre una parcial', () => {
    for (const estadoOc of ['Pendiente', 'Recibida', 'Anulada'] as const) expect(tipos(orden({ estadoOc }))).not.toContain('repetir')
  })

  it('acepta el detalle de la orden: solo lee id, número, estado y cantidad de compras', () => {
    const detalle = { id: 4, numero: 12, estadoOc: 'Parcial' as const, cantidadDeCompras: 2 }
    expect(accionesDeOrden(detalle, true).map((a) => a.tipo)).toEqual(['ver', 'recepcion', 'repetir', 'vincular', 'verCompras', 'anular'])
  })

  it('anular una anulada dice que ya está anulada', () => {
    expect(porTipo(orden({ estadoOc: 'Anulada' }), 'anular')).toMatchObject({ deshabilitada: true, tooltip: 'Ya está anulada' })
  })

  it('quien no escribe solo ve la orden y sus compras, aunque esté pendiente', () => {
    expect(tipos(orden(), false)).toEqual(['ver', 'verCompras'])
    expect(tipos(orden({ estadoOc: 'Parcial' }), false)).toEqual(['ver', 'verCompras'])
  })

  it('el nombre accesible de editar y ver lleva el número y la pestaña nueva; el tooltip no', () => {
    expect(porTipo(orden(), 'editar').etiqueta).toBe('Editar orden 12 en una pestaña nueva')
    expect(porTipo(orden({ estadoOc: 'Recibida' }), 'ver').etiqueta).toBe('Ver orden 12 en una pestaña nueva')
    for (const a of accionesDeOrden(orden(), true)) expect(a.tooltip).not.toMatch(/pestaña/)
  })

  it('una orden sin número se nombra con su id', () => {
    expect(etiquetaDeOrden({ id: 4, numero: null })).toBe('#4')
    expect(etiquetaDeOrden({ id: 4, numero: 12 })).toBe('12')
  })
})

describe('mostrarComoAtrasada', () => {
  it('solo una pendiente que el servidor marca atrasada', () => {
    expect(mostrarComoAtrasada(orden({ atrasada: true }))).toBe(true)
    expect(mostrarComoAtrasada(orden({ atrasada: false }))).toBe(false)
    expect(mostrarComoAtrasada(orden({ atrasada: true, estadoOc: 'Parcial' }))).toBe(false)
  })
})

describe('mensajes de error', () => {
  it('anular traduce el 404 y muestra tal cual el mensaje del servidor en el resto, 409 incluido', () => {
    expect(textoDeErrorDeAnulacion(404, 'x')).toBe('La orden de compra ya no existe.')
    expect(textoDeErrorDeAnulacion(409, 'La orden de compra tiene un comprobante ligado todavía en borrador.')).toBe(
      'La orden de compra tiene un comprobante ligado todavía en borrador.',
    )
    expect(textoDeErrorDeAnulacion(500, 'Mensaje del servidor')).toBe('Mensaje del servidor')
  })

  it('volver a pedir traduce el rechazo de una orden que no es parcial', () => {
    expect(textoDeErrorDeFaltantes(409, 'orden_compra_no_parcial', 'x')).toBe('Solo una orden parcial puede volver a pedirse por lo que le faltó.')
    expect(textoDeErrorDeFaltantes(404, 'no_encontrado', 'x')).toBe('La orden de compra ya no existe.')
    expect(textoDeErrorDeFaltantes(500, 'error', 'Falló')).toBe('Falló')
  })
})

describe('textoDeSinRecibir', () => {
  it('muestra el importe cuando queda algo por recibir', () => {
    expect(textoDeSinRecibir(1500.5)).toBe('$ 1.500,50')
  })

  it('un cero o la falta de dato se muestran como guion', () => {
    expect(textoDeSinRecibir(0)).toBe('—')
    expect(textoDeSinRecibir(null)).toBe('—')
  })
})
