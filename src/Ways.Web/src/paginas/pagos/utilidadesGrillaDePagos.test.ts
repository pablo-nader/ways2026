import { describe, expect, it } from 'vitest'
import { filtrosDePagosDeAdministracionVacios } from '../../api/registroDePagos'
import type { PagoDeAdministracionListado } from '../../api/tipos'
import {
  accionesDelPago,
  claseDeChipDeCategoria,
  destinatarioDelPago,
  efectosDeEliminarPago,
  filtrosDeDestinatario,
  hayFiltrosDeColumna,
  motivoDeBloqueoDelPago,
  textoDeAplicacionDelPago,
  valorDeDestinatario,
} from './utilidadesGrillaDePagos'

type Pago = Partial<PagoDeAdministracionListado>

const sinProveedor = () => undefined

describe('claseDeChipDeCategoria', () => {
  it.each([
    ['Proveedor', 'text-bg-primary'],
    ['Sueldos', 'text-bg-success'],
    ['Servicios', 'text-bg-info'],
    ['Impuestos', 'text-bg-warning'],
    ['Viaticos', 'text-bg-secondary'],
    ['Otros', 'text-bg-secondary'],
  ] as const)('%s usa %s', (categoria, clase) => {
    expect(claseDeChipDeCategoria(categoria)).toBe(clase)
  })
})

describe('motivoDeBloqueoDelPago', () => {
  it('un pago de personal se corrige desde Personal, aunque además esté conciliado', () => {
    expect(motivoDeBloqueoDelPago({ idMovimientoPersonal: 9, conciliado: true })).toBe('Se corrige desde Personal')
  })

  it('un pago de un período conciliado lo dice', () => {
    expect(motivoDeBloqueoDelPago({ idMovimientoPersonal: null, conciliado: true })).toBe('Período conciliado')
  })

  it('un pago común o sin marca de conciliación no está bloqueado', () => {
    expect(motivoDeBloqueoDelPago({ idMovimientoPersonal: null })).toBeNull()
    expect(motivoDeBloqueoDelPago({ idMovimientoPersonal: null, conciliado: false })).toBeNull()
  })
})

describe('destinatarioDelPago', () => {
  it('prefiere el nombre del proveedor que manda el servidor', () => {
    const d = destinatarioDelPago(
      { idProveedor: 3, nombreProveedor: 'Lácteos del Sur', idMovimientoPersonal: null, nombrePersonal: null },
      () => 'Otro nombre',
    )
    expect(d).toEqual({ texto: 'Lácteos del Sur', esPersonal: false })
  })

  it('sin nombre del servidor usa el del catálogo y, si no está, "(no disponible)"', () => {
    const base = { idProveedor: 3, nombreProveedor: null, idMovimientoPersonal: null, nombrePersonal: null }
    expect(destinatarioDelPago(base, () => 'Del catálogo').texto).toBe('Del catálogo')
    expect(destinatarioDelPago(base, sinProveedor).texto).toBe('(no disponible)')
  })

  it('un pago de personal nombra al empleado y se marca como de personal', () => {
    const d = destinatarioDelPago(
      { idProveedor: null, nombreProveedor: null, idMovimientoPersonal: 9, nombrePersonal: 'Juan Pérez' },
      sinProveedor,
    )
    expect(d).toEqual({ texto: 'Juan Pérez', esPersonal: true })
  })

  it('un empleado dado de baja se muestra como "(no disponible)" sin perder la marca', () => {
    const d = destinatarioDelPago(
      { idProveedor: null, nombreProveedor: null, idMovimientoPersonal: 9, nombrePersonal: null },
      sinProveedor,
    )
    expect(d).toEqual({ texto: '(no disponible)', esPersonal: true })
  })

  it('sin proveedor ni personal no hay a quién nombrar', () => {
    const d = destinatarioDelPago(
      { idProveedor: null, nombreProveedor: null, idMovimientoPersonal: null, nombrePersonal: null },
      sinProveedor,
    )
    expect(d).toEqual({ texto: null, esPersonal: false })
  })
})

describe('textoDeAplicacionDelPago', () => {
  it.each<[Pago, string | null]>([
    [{}, null],
    [{ cantidadDeCompras: 0 }, null],
    [{ cantidadDeCompras: 1, numeroDeCompraAplicada: '0003-00012877' }, 'Aplicado a 0003-00012877'],
    [{ cantidadDeCompras: 1, numeroDeCompraAplicada: null }, 'Aplicado a 1 compra'],
    [{ cantidadDeCompras: 2, numeroDeCompraAplicada: null }, 'Aplicado a 2 compras'],
    [{ cantidadDeCompras: 3, numeroDeCompraAplicada: 'ignorado' }, 'Aplicado a 3 compras'],
  ])('%j -> %s', (pago, esperado) => {
    expect(textoDeAplicacionDelPago(pago)).toBe(esperado)
  })
})

describe('accionesDelPago', () => {
  const proveedor: Pago = { categoria: 'Proveedor', disponible: 50, cantidadDeCompras: 1, idMovimientoPersonal: null, conciliado: false }
  const acciones = (cambios: Pago) =>
    accionesDelPago({ ...proveedor, ...cambios } as Parameters<typeof accionesDelPago>[0])

  it('un pago a proveedor con algo sin aplicar y compras lo puede todo', () => {
    const a = acciones({})
    expect(a.modoLectura).toBe(false)
    expect(a.aplicar).toEqual({ habilitada: true, motivo: null })
    expect(a.verCompras).toEqual({ habilitada: true, motivo: null })
    expect(a.eliminar).toEqual({ habilitada: true, motivo: null })
  })

  it('aplicar: motivo por categoría, por bloqueo y por no quedar nada, en ese orden', () => {
    expect(acciones({ categoria: 'Otros', disponible: null }).aplicar.motivo).toBe('No es un pago a proveedor')
    expect(acciones({ categoria: 'Otros', conciliado: true }).aplicar.motivo).toBe('No es un pago a proveedor')
    expect(acciones({ conciliado: true }).aplicar.motivo).toBe('Período conciliado')
    expect(acciones({ idMovimientoPersonal: 4 }).aplicar.motivo).toBe('Se corrige desde Personal')
    expect(acciones({ disponible: 0 }).aplicar.motivo).toBe('No le queda nada sin aplicar')
    expect(acciones({ disponible: null }).aplicar.motivo).toBe('No le queda nada sin aplicar')
    expect(acciones({ disponible: 0.01 }).aplicar.habilitada).toBe(true)
  })

  it('ver compras: solo con al menos una compra aplicada', () => {
    expect(acciones({ cantidadDeCompras: 0 }).verCompras).toEqual({ habilitada: false, motivo: 'No está aplicado a compras' })
    expect(acciones({ cantidadDeCompras: undefined }).verCompras.habilitada).toBe(false)
    expect(acciones({ cantidadDeCompras: 2 }).verCompras.habilitada).toBe(true)
  })

  it('un pago bloqueado se abre en modo lectura y no se elimina', () => {
    const conciliado = acciones({ conciliado: true })
    expect(conciliado).toMatchObject({ modoLectura: true, motivoDeBloqueo: 'Período conciliado' })
    expect(conciliado.eliminar).toEqual({ habilitada: false, motivo: 'Período conciliado' })

    const personal = acciones({ idMovimientoPersonal: 4, categoria: 'Sueldos', disponible: null })
    expect(personal).toMatchObject({ modoLectura: true, motivoDeBloqueo: 'Se corrige desde Personal' })
    expect(personal.eliminar.motivo).toBe('Se corrige desde Personal')
  })

  it('ver compras sigue disponible en un pago bloqueado que tiene compras', () => {
    expect(acciones({ conciliado: true, cantidadDeCompras: 1 }).verCompras.habilitada).toBe(true)
  })
})

describe('efectosDeEliminarPago', () => {
  it('un pago de la caja del turno recalcula el arqueo', () => {
    expect(efectosDeEliminarPago({ origenFondos: 'CajaTurno', cantidadDeCompras: 0 })).toEqual({
      cajaYArqueo: 'Vuelve el dinero a la caja del turno y se recalcula su arqueo.',
      recuperaSaldoLaCompra: null,
    })
  })

  it('un pago de la caja general corrige el libro de tesorería, y con compras avisa que recuperan saldo', () => {
    expect(efectosDeEliminarPago({ origenFondos: 'Tesoreria', cantidadDeCompras: 2 })).toEqual({
      cajaYArqueo: 'Vuelve el dinero a la caja general y se corrige el libro de tesorería.',
      recuperaSaldoLaCompra: 'Las compras a las que estaba aplicado vuelven a tener saldo pendiente.',
    })
  })

  it('sin el resumen de compras (respuesta anterior) no promete saldo', () => {
    expect(efectosDeEliminarPago({ origenFondos: 'Tesoreria' }).recuperaSaldoLaCompra).toBeNull()
  })
})

describe('selector de destinatario', () => {
  it('valorDeDestinatario: proveedor, personal o vacío', () => {
    expect(valorDeDestinatario({ idProveedor: 4, idPersonal: null })).toBe('proveedor:4')
    expect(valorDeDestinatario({ idProveedor: null, idPersonal: 9 })).toBe('personal:9')
    expect(valorDeDestinatario({ idProveedor: null, idPersonal: null })).toBe('')
  })

  it('filtrosDeDestinatario: elegir uno limpia el otro y un valor inválido limpia ambos', () => {
    expect(filtrosDeDestinatario('proveedor:4')).toEqual({ idProveedor: 4, idPersonal: null })
    expect(filtrosDeDestinatario('personal:9')).toEqual({ idProveedor: null, idPersonal: 9 })
    expect(filtrosDeDestinatario('')).toEqual({ idProveedor: null, idPersonal: null })
    expect(filtrosDeDestinatario('proveedor:')).toEqual({ idProveedor: null, idPersonal: null })
    expect(filtrosDeDestinatario('proveedor:abc')).toEqual({ idProveedor: null, idPersonal: null })
    expect(filtrosDeDestinatario('otro:3')).toEqual({ idProveedor: null, idPersonal: null })
  })

  it('el valor de un filtro vuelve a dar los mismos filtros', () => {
    const filtros = { idProveedor: null, idPersonal: 12 }
    expect(filtrosDeDestinatario(valorDeDestinatario(filtros))).toEqual(filtros)
  })
})

describe('hayFiltrosDeColumna', () => {
  const vacios = filtrosDePagosDeAdministracionVacios()

  it('sin filtros no hay; la empresa de la cabecera, la página y el tamaño no cuentan', () => {
    expect(hayFiltrosDeColumna({ ...vacios, idEmpresa: 3, pagina: 4, tamanio: 50 }, '')).toBe(false)
  })

  it.each([
    ['desde', { desde: '2026-01-01' }],
    ['hasta', { hasta: '2026-01-31' }],
    ['proveedor', { idProveedor: 2 }],
    ['personal', { idPersonal: 2 }],
    ['categoría', { categoria: 'Otros' as const }],
    ['medio', { idMedioPago: 1 }],
    ['origen', { origenFondos: 'Tesoreria' as const }],
    ['punto de venta', { idPuntoVenta: 7 }],
    ['concepto aplicado', { concepto: 'luz' }],
  ])('cuenta el filtro de %s', (_nombre, cambios) => {
    expect(hayFiltrosDeColumna({ ...vacios, ...cambios }, '')).toBe(true)
  })

  it('cuenta el concepto escrito que todavía no se aplicó, pero no uno en blanco', () => {
    expect(hayFiltrosDeColumna(vacios, 'lu')).toBe(true)
    expect(hayFiltrosDeColumna(vacios, '   ')).toBe(false)
  })
})
