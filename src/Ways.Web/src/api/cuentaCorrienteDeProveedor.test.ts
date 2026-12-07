import { describe, expect, it } from 'vitest'
import {
  aSolicitudDeAjusteDeProveedor,
  avisoDeMovimiento,
  claseDeTipoDeMovimiento,
  COLUMNAS_ORDENABLES_DE_CUENTA_DE_PROVEEDOR,
  destinoDelComprobante,
  errorDeAjusteDeProveedor,
  TIPOS_DE_FILTRO,
  textoDeSaldoConSentido,
  construirQueryEstadoDeCuentaDeProveedor,
  compraPagableDelMovimiento,
  esSaldoAFavor,
  etiquetaDeTipoDeMovimiento,
  etiquetarAjuste,
  filtrosDeEstadoDeCuentaDeProveedorVacios,
  referenciaDeMovimiento,
} from './cuentaCorrienteDeProveedor'
import type { MovimientoDeCuentaDeProveedor } from './tipos'

function movimientoFixture(sobrescribir: Partial<MovimientoDeCuentaDeProveedor> = {}): MovimientoDeCuentaDeProveedor {
  return {
    idMovimiento: 1,
    fecha: '2026-08-17T12:00:00Z',
    tipo: 'Compra',
    importe: 1000,
    saldoResultante: 1000,
    detalle: null,
    idComprobanteCompra: 5,
    idGasto: null,
    etiqueta: null,
    saldoPendienteDeLaCompra: null,
    comprobante: `Compra #${sobrescribir.idComprobanteCompra ?? 5}`,
    esNotaDeCredito: false,
    ...sobrescribir,
  }
}

// ---- etiquetarAjuste: helper puro, sin DOM (web-descriptor-tests) -----------------------------

describe('etiquetarAjuste', () => {
  it('etiqueta === AnulacionContramovimiento devuelve "Contramov. de anulación"', () => {
    expect(etiquetarAjuste('AnulacionContramovimiento')).toBe('Contramov. de anulación')
  })

  it('etiqueta === Manual devuelve "Ajuste manual"', () => {
    expect(etiquetarAjuste('Manual')).toBe('Ajuste manual')
  })

  it('etiqueta null (nunca debería llegar así en un tipo Ajuste real) cae al mismo default que Manual', () => {
    expect(etiquetarAjuste(null)).toBe('Ajuste manual')
  })
})

// ---- etiquetaDeTipoDeMovimiento / referenciaDeMovimiento: el mapper de fila -------------------

describe('etiquetaDeTipoDeMovimiento', () => {
  it('Apertura, Compra y Pago se muestran tal cual', () => {
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Apertura', etiqueta: null }))).toBe('Apertura')
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Compra', etiqueta: null }))).toBe('Compra')
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Pago', etiqueta: null }))).toBe('Pago')
  })

  it('un asiento Compra de nota de crédito se rotula «Nota de crédito»', () => {
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Compra', esNotaDeCredito: true }))).toBe('Nota de crédito')
  })

  it('Redondeo se rotula «Redondeo»', () => {
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Redondeo', etiqueta: null }))).toBe('Redondeo')
  })

  it('Ajuste delega en etiquetarAjuste, en ambas direcciones', () => {
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Ajuste', etiqueta: 'Manual' }))).toBe('Ajuste manual')
    expect(etiquetaDeTipoDeMovimiento(movimientoFixture({ tipo: 'Ajuste', etiqueta: 'AnulacionContramovimiento' }))).toBe(
      'Contramov. de anulación',
    )
  })
})

describe('referenciaDeMovimiento', () => {
  it('muestra el comprobante que arma el servidor, no los ids del movimiento', () => {
    const movimiento = movimientoFixture({ comprobante: 'FC-A 00003-00012902', idComprobanteCompra: 5, idGasto: 9 })

    expect(referenciaDeMovimiento(movimiento)).toBe('FC-A 00003-00012902')
  })

  it('sin comprobante (apertura, ajuste manual) devuelve "—"', () => {
    expect(referenciaDeMovimiento({ comprobante: null })).toBe('—')
  })
})

// ---- esSaldoAFavor -----------------------------------------------------------------------------

describe('esSaldoAFavor', () => {
  it('un saldo negativo es "a favor"', () => {
    expect(esSaldoAFavor(-500)).toBe(true)
  })

  it('cero y un saldo positivo NO son "a favor"', () => {
    expect(esSaldoAFavor(0)).toBe(false)
    expect(esSaldoAFavor(500)).toBe(false)
  })
})

// ---- construirQueryEstadoDeCuentaDeProveedor: el filter builder -------------------------------

const TODOS = TIPOS_DE_FILTRO.map((t) => t.clave)

describe('construirQueryEstadoDeCuentaDeProveedor', () => {
  it('historico=true omite desde/hasta pero conserva pagina/tamanio', () => {
    const query = construirQueryEstadoDeCuentaDeProveedor({
      desde: '2026-07-01',
      hasta: '2026-08-01',
      historico: true,
      tipos: TODOS,
      pagina: 2,
      tamanio: 25,
    })
    expect(query).toContain('historico=true')
    expect(query).not.toContain('desde=')
    expect(query).not.toContain('hasta=')
    expect(query).toContain('pagina=2')
    expect(query).toContain('tamanio=25')
  })

  it('sin historico, desde/hasta viajan con el offset local, nunca Z (mutation-proof-tests regla 10)', () => {
    const query = construirQueryEstadoDeCuentaDeProveedor({
      desde: '2026-08-01',
      hasta: '2026-08-17',
      historico: false,
      tipos: TODOS,
      pagina: 1,
      tamanio: 25,
    })
    expect(query).not.toContain('historico')
    expect(query).toMatch(/desde=2026-08-01T00%3A00%3A00[+-]\d{2}%3A\d{2}/)
    expect(query).toMatch(/hasta=2026-08-17T23%3A59%3A59\.999[+-]\d{2}%3A\d{2}/)
  })

  it('desde/hasta vacíos se omiten (el servidor aplica su propio default de último mes)', () => {
    const query = construirQueryEstadoDeCuentaDeProveedor({ desde: '', hasta: '', historico: false, tipos: TODOS, pagina: 1, tamanio: 25 })
    expect(query).not.toContain('desde=')
    expect(query).not.toContain('hasta=')
    expect(query).toContain('pagina=1')
  })
})

describe('filtrosDeEstadoDeCuentaDeProveedorVacios', () => {
  it('precarga página 1, tamaño 25, histórico apagado y una ventana desde/hasta no vacía', () => {
    const filtros = filtrosDeEstadoDeCuentaDeProveedorVacios()
    expect(filtros.pagina).toBe(1)
    expect(filtros.tamanio).toBe(25)
    expect(filtros.historico).toBe(false)
    expect(filtros.desde).not.toBe('')
    expect(filtros.hasta).not.toBe('')
  })
})

// ---- aSolicitudDeAjusteDeProveedor -------------------------------------------------------------

describe('aSolicitudDeAjusteDeProveedor', () => {
  it('recorta el detalle antes de armar el cuerpo del POST', () => {
    expect(aSolicitudDeAjusteDeProveedor(7, -200, '  saldo inicial mal cargado  ')).toEqual({
      idPuntoVenta: 7,
      importe: -200,
      detalle: 'saldo inicial mal cargado',
    })
  })
})

describe('compraPagableDelMovimiento', () => {
  it('una fila de compra con saldo pendiente ofrece pagar esa compra por ese saldo', () => {
    expect(
      compraPagableDelMovimiento(movimientoFixture({ tipo: 'Compra', idComprobanteCompra: 5, saldoPendienteDeLaCompra: 320 })),
    ).toEqual({ idCompra: 5, saldoPendiente: 320 })
  })

  it('una compra saldada, sin dato de saldo o de otro tipo no ofrece pago', () => {
    expect(compraPagableDelMovimiento(movimientoFixture({ saldoPendienteDeLaCompra: 0 }))).toBeNull()
    expect(compraPagableDelMovimiento(movimientoFixture({ saldoPendienteDeLaCompra: null }))).toBeNull()
    expect(
      compraPagableDelMovimiento(movimientoFixture({ tipo: 'Pago', idGasto: 3, saldoPendienteDeLaCompra: 320 })),
    ).toBeNull()
    expect(compraPagableDelMovimiento(movimientoFixture({ idComprobanteCompra: null, saldoPendienteDeLaCompra: 320 }))).toBeNull()
  })
})

describe('tipos del filtro', () => {
  const base = { desde: '', hasta: '', historico: true, pagina: 1, tamanio: 25 }
  const tiposDe = (query: string) => new URLSearchParams(query).getAll('tipos')

  it('ofrece las cinco pastillas con las claves que acepta el servidor, todas encendidas por defecto', () => {
    expect(TIPOS_DE_FILTRO.map((t) => [t.clave, t.etiqueta])).toEqual([
      ['compra', 'Compra'],
      ['pago', 'Pago'],
      ['notaDeCredito', 'Nota de crédito'],
      ['ajuste', 'Ajuste'],
      ['redondeo', 'Redondeo'],
    ])
    expect(filtrosDeEstadoDeCuentaDeProveedorVacios().tipos).toEqual(['compra', 'pago', 'notaDeCredito', 'ajuste', 'redondeo'])
  })

  it('con todos encendidos no viaja ningún `tipos`', () => {
    expect(tiposDe(construirQueryEstadoDeCuentaDeProveedor({ ...base, tipos: TODOS }))).toEqual([])
  })

  it('con alguno apagado viaja un `tipos` por cada encendido', () => {
    expect(tiposDe(construirQueryEstadoDeCuentaDeProveedor({ ...base, tipos: ['pago', 'ajuste'] }))).toEqual(['pago', 'ajuste'])
  })
})

describe('columnas ordenables', () => {
  it('son las siete columnas de la tabla', () => {
    expect(COLUMNAS_ORDENABLES_DE_CUENTA_DE_PROVEEDOR).toEqual([
      'fecha',
      'tipo',
      'referencia',
      'detalle',
      'debe',
      'haber',
      'saldoResultante',
    ])
  })
})

describe('destinoDelComprobante', () => {
  it('un movimiento con pago lleva al pago, aunque también referencie una compra', () => {
    expect(destinoDelComprobante(movimientoFixture({ tipo: 'Pago', idGasto: 7, idComprobanteCompra: 5 }), true)).toBe('/pagos?id=7')
  })

  it('sin permiso para abrir pagos, un movimiento con pago no tiene destino', () => {
    expect(destinoDelComprobante(movimientoFixture({ tipo: 'Pago', idGasto: 7, idComprobanteCompra: 5 }), false)).toBeNull()
  })

  it('sin pago lleva a la compra', () => {
    expect(destinoDelComprobante(movimientoFixture({ idComprobanteCompra: 5 }), false)).toBe('/compras/5')
  })

  it('sin pago ni compra, o sin texto de comprobante, no tiene destino', () => {
    expect(destinoDelComprobante(movimientoFixture({ idComprobanteCompra: null, comprobante: 'x' }), true)).toBeNull()
    expect(destinoDelComprobante(movimientoFixture({ comprobante: null }), true)).toBeNull()
  })
})

describe('avisoDeMovimiento', () => {
  it('compra con pendiente y nada cancelado: «Sin pagar»', () => {
    expect(avisoDeMovimiento(movimientoFixture({ saldoPendienteDeLaCompra: 300, pagoParcialDeLaCompra: false }))).toEqual({
      icono: 'reloj',
      texto: 'Sin pagar',
    })
  })

  it('compra con pago parcial: dice cuánto falta', () => {
    expect(avisoDeMovimiento(movimientoFixture({ saldoPendienteDeLaCompra: 120.5, pagoParcialDeLaCompra: true }))).toEqual({
      icono: 'reloj',
      texto: 'Pago parcial · falta $ 120,50',
    })
  })

  it('pago con disponible: «Sin aplicar»', () => {
    expect(avisoDeMovimiento(movimientoFixture({ tipo: 'Pago', disponibleDelPago: 80 }))).toEqual({
      icono: 'sinAplicar',
      texto: 'Sin aplicar · $ 80,00',
    })
  })

  it('saldado o sin dato: sin aviso', () => {
    expect(avisoDeMovimiento(movimientoFixture({ saldoPendienteDeLaCompra: 0 }))).toBeNull()
    expect(avisoDeMovimiento(movimientoFixture({ tipo: 'Pago', disponibleDelPago: 0 }))).toBeNull()
    expect(avisoDeMovimiento(movimientoFixture())).toBeNull()
  })
})

describe('claseDeTipoDeMovimiento', () => {
  it.each([
    [{ tipo: 'Compra' as const }, 'warning'],
    [{ tipo: 'Compra' as const, esNotaDeCredito: true }, 'info'],
    [{ tipo: 'Pago' as const }, 'success'],
    [{ tipo: 'Ajuste' as const }, 'secondary'],
    [{ tipo: 'Redondeo' as const }, 'secondary'],
    [{ tipo: 'Apertura' as const }, 'secondary'],
  ])('%o usa el color %s', (cambios, color) => {
    expect(claseDeTipoDeMovimiento(movimientoFixture(cambios))).toBe(`bg-${color}-subtle text-${color}-emphasis`)
  })
})

describe('textoDeSaldoConSentido', () => {
  it('positivo es a pagar, negativo a favor y cero «En cero»', () => {
    expect(textoDeSaldoConSentido(1500)).toBe('$ 1.500,00 a pagar')
    expect(textoDeSaldoConSentido(-20)).toBe('$ 20,00 a favor')
    expect(textoDeSaldoConSentido(0)).toBe('En cero')
  })
})

describe('errorDeAjusteDeProveedor', () => {
  it.each([[null], [0]])('importe %s: pide el importe', (importe) => {
    expect(errorDeAjusteDeProveedor(importe, 'motivo válido', '2026-08-01')).toBe('Ingresá un importe.')
  })

  it('motivo de menos de cinco caracteres recortados: pide el mínimo', () => {
    expect(errorDeAjusteDeProveedor(-5, '  abcd  ', '2026-08-01')).toBe('Contá el motivo del ajuste (al menos 5 caracteres).')
  })

  it('sin fecha válida: pide la fecha', () => {
    expect(errorDeAjusteDeProveedor(5, 'abcde', '')).toBe('Elegí una fecha de hoy o anterior.')
  })

  it('con todo completo no hay error, con cualquier signo', () => {
    expect(errorDeAjusteDeProveedor(-5, 'abcde', '2026-08-01')).toBeNull()
    expect(errorDeAjusteDeProveedor(5, 'abcde', '2026-08-01')).toBeNull()
  })
})

describe('aSolicitudDeAjusteDeProveedor con fecha', () => {
  it('la fecha viaja solo cuando se pasa', () => {
    expect(aSolicitudDeAjusteDeProveedor(7, 5, 'abcde', '2026-08-01')).toEqual({
      idPuntoVenta: 7,
      importe: 5,
      detalle: 'abcde',
      fecha: '2026-08-01',
    })
    expect(aSolicitudDeAjusteDeProveedor(7, 5, 'abcde')).not.toHaveProperty('fecha')
  })
})
