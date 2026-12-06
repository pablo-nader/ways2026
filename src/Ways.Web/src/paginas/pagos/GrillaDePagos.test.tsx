import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { filtrosDePagosDeAdministracionVacios, type OrdenDePagos } from '../../api/registroDePagos'
import type {
  MedioPagoListado,
  OpcionDeProveedor,
  PagoDeAdministracionListado,
  PaginaDePagosDeAdministracion,
  PersonalListado,
  PuntoVentaListado,
} from '../../api/tipos'
import { GrillaDePagos } from './GrillaDePagos'

function pagoFixture(cambios: Partial<PagoDeAdministracionListado> = {}): PagoDeAdministracionListado {
  return {
    id: 1,
    fecha: '2026-12-05T12:00:00Z',
    idEmpresa: 1,
    idPuntoVenta: null,
    idTurnoCaja: null,
    categoria: 'Otros',
    idProveedor: null,
    nombreProveedor: null,
    idArea: null,
    nombreArea: null,
    concepto: 'Alquiler',
    detalle: null,
    idMedioPago: 1,
    nombreMedioPago: 'Efectivo',
    numeroFactura: null,
    importe: 1000,
    origenFondos: 'Tesoreria',
    idComprobanteCompra: null,
    turnoAbierto: false,
    idMovimientoPersonal: null,
    ...cambios,
  }
}

const proveedores: OpcionDeProveedor[] = [
  { id: 1, razonSocial: 'Distribuidora Norte SRL', nombreFantasia: null },
  { id: 2, razonSocial: 'Lácteos del Sur SA', nombreFantasia: 'Lácteos del Sur' },
]
const personal = [{ id: 9, nombre: 'Juan Pérez' }] as PersonalListado[]
const medios = [{ id: 1, nombre: 'Efectivo' }, { id: 4, nombre: 'Transferencia' }] as MedioPagoListado[]
const puntosVenta = [{ id: 7, nombre: 'Local Centro' }] as PuntoVentaListado[]

function pagina(items: PagoDeAdministracionListado[], extra: Partial<PaginaDePagosDeAdministracion> = {}): PaginaDePagosDeAdministracion {
  return { items, total: items.length, pagina: 1, tamanio: 25, ...extra }
}

function montar(
  datos: PaginaDePagosDeAdministracion | null,
  props: Partial<Parameters<typeof GrillaDePagos>[0]> = {},
) {
  const manejadores = {
    onAlternarOrden: vi.fn(),
    onFiltro: vi.fn(),
    onBorrador: vi.fn(),
    onLimpiar: vi.fn(),
    onAccion: vi.fn(),
  }
  render(
    <GrillaDePagos
      pagina={datos}
      orden={null}
      filtros={filtrosDePagosDeAdministracionVacios()}
      borrador={filtrosDePagosDeAdministracionVacios()}
      hayFiltros={false}
      proveedores={proveedores}
      personal={personal}
      medios={medios}
      puntosVentaDelFiltro={puntosVenta}
      nombreDePuntoVenta={(id) => (id === 7 ? 'Local Centro' : `PV #${id}`)}
      razonSocialDeProveedor={() => undefined}
      cargando={false}
      bloqueado={false}
      filasInertes={false}
      {...manejadores}
      {...props}
    />,
  )

  return manejadores
}

const COLUMNAS: [string, string][] = [
  ['Fecha', 'fecha'],
  ['Destinatario', 'destinatario'],
  ['Categoría', 'categoria'],
  ['Concepto', 'concepto'],
  ['Medio', 'medio'],
  ['Origen', 'origen'],
  ['Punto de venta', 'puntoVenta'],
  ['Importe', 'importe'],
  ['Sin aplicar', 'sinAplicar'],
]

describe('GrillaDePagos — orden', () => {
  it.each(COLUMNAS)('el encabezado %s es un botón que pide ordenar por %s', async (titulo, clave) => {
    const { onAlternarOrden } = montar(pagina([pagoFixture()]))

    await userEvent.click(within(screen.getByRole('columnheader', { name: titulo })).getByRole('button'))

    expect(onAlternarOrden).toHaveBeenCalledTimes(1)
    expect(onAlternarOrden).toHaveBeenCalledWith(clave)
  })

  it('Acciones no se ordena y toda columna de datos sí', () => {
    montar(pagina([pagoFixture()]))

    expect(within(screen.getByRole('columnheader', { name: 'Acciones' })).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getAllByRole('columnheader').filter((h) => h.hasAttribute('aria-sort'))).toHaveLength(COLUMNAS.length)
  })

  it('aria-sort refleja la columna y la dirección en curso, y "none" en las demás', () => {
    const orden: OrdenDePagos = { columna: 'importe', direccion: 'descendente' }
    montar(pagina([pagoFixture()]), { orden })

    expect(screen.getByRole('columnheader', { name: 'Importe' })).toHaveAttribute('aria-sort', 'descending')
    expect(screen.getByRole('columnheader', { name: 'Fecha' })).toHaveAttribute('aria-sort', 'none')
  })

  it('en ascendente anuncia ascending', () => {
    montar(pagina([pagoFixture()]), { orden: { columna: 'destinatario', direccion: 'ascendente' } })

    expect(screen.getByRole('columnheader', { name: 'Destinatario' })).toHaveAttribute('aria-sort', 'ascending')
  })
})

describe('GrillaDePagos — totales', () => {
  it('el pie "Totales" muestra lo que manda la respuesta (todas las páginas), no la suma de la página', () => {
    montar(pagina([pagoFixture({ importe: 100 }), pagoFixture({ id: 2, importe: 200 })], { total: 40, totalImporte: 12345.5, totalSinAplicar: 678.25 }))

    const pie = screen.getByRole('rowheader', { name: 'Totales' }).closest('tr')!
    expect(within(pie).getByLabelText('Total del importe')).toHaveTextContent(/\$\s12\.345,50/)
    expect(within(pie).getByLabelText('Total sin aplicar')).toHaveTextContent(/\$\s678,25/)
  })

  it('sin la suma en la respuesta no inventa un total', () => {
    montar(pagina([pagoFixture()]))

    expect(screen.getByLabelText('Total del importe')).toHaveTextContent('—')
    expect(screen.getByLabelText('Total sin aplicar')).toHaveTextContent('—')
  })

  it('un conjunto vacío igual muestra los totales en cero', () => {
    montar(pagina([], { totalImporte: 0, totalSinAplicar: 0 }))

    expect(screen.getByLabelText('Total del importe')).toHaveTextContent(/\$\s0,00/)
    expect(screen.getByText('Todavía no hay pagos.')).toBeInTheDocument()
  })

  it('con filtros, el vacío dice que nada coincide', () => {
    montar(pagina([]), { hayFiltros: true })

    expect(screen.getByText('No hay pagos que coincidan con los filtros.')).toBeInTheDocument()
  })
})

describe('GrillaDePagos — filas', () => {
  it('cada categoría es una insignia con su color', () => {
    montar(
      pagina([
        pagoFixture({ id: 1, concepto: 'a', categoria: 'Proveedor' }),
        pagoFixture({ id: 2, concepto: 'b', categoria: 'Sueldos' }),
        pagoFixture({ id: 3, concepto: 'c', categoria: 'Servicios' }),
        pagoFixture({ id: 4, concepto: 'd', categoria: 'Impuestos' }),
        pagoFixture({ id: 5, concepto: 'e', categoria: 'Viaticos' }),
        pagoFixture({ id: 6, concepto: 'f', categoria: 'Otros' }),
      ]),
    )

    const chip = (concepto: string, texto: string) => within(screen.getByText(concepto).closest('tr')!).getByText(texto)
    expect(chip('a', 'Proveedor')).toHaveClass('badge', 'text-bg-primary')
    expect(chip('b', 'Sueldos')).toHaveClass('badge', 'text-bg-success')
    expect(chip('c', 'Servicios')).toHaveClass('badge', 'text-bg-info')
    expect(chip('d', 'Impuestos')).toHaveClass('badge', 'text-bg-warning')
    expect(chip('e', 'Viáticos')).toHaveClass('badge', 'text-bg-secondary')
    expect(chip('f', 'Otros')).toHaveClass('badge', 'text-bg-secondary')
  })

  it('el origen es texto plano, no una insignia', () => {
    montar(pagina([pagoFixture({ origenFondos: 'CajaTurno' })]))

    const origen = screen.getByText('Caja del turno', { selector: 'td' })
    expect(origen.tagName).toBe('TD')
    expect(origen).not.toHaveClass('badge')
  })

  it('un empleado lleva la línea "Personal" y un proveedor no', () => {
    montar(
      pagina([
        pagoFixture({ id: 1, concepto: 'Quincena', categoria: 'Sueldos', idMovimientoPersonal: 3, nombrePersonal: 'Juan Pérez' }),
        pagoFixture({ id: 2, concepto: 'Pago factura', categoria: 'Proveedor', idProveedor: 1, nombreProveedor: 'Distribuidora Norte SRL' }),
      ]),
    )

    const filaPersonal = screen.getByText('Quincena').closest('tr')!
    expect(within(filaPersonal).getByText('Juan Pérez')).toBeInTheDocument()
    expect(within(filaPersonal).getByText('Personal')).toBeInTheDocument()
    expect(within(screen.getByText('Pago factura').closest('tr')!).queryByText('Personal')).not.toBeInTheDocument()
  })

  it('bajo el concepto, una línea con la compra aplicada o con la cantidad', () => {
    montar(
      pagina([
        pagoFixture({ id: 1, concepto: 'uno', cantidadDeCompras: 1, numeroDeCompraAplicada: '0003-00012877' }),
        pagoFixture({ id: 2, concepto: 'varios', cantidadDeCompras: 3 }),
        pagoFixture({ id: 3, concepto: 'ninguno', cantidadDeCompras: 0 }),
      ]),
    )

    expect(within(screen.getByText('uno').closest('tr')!).getByText('Aplicado a 0003-00012877')).toBeInTheDocument()
    expect(within(screen.getByText('varios').closest('tr')!).getByText('Aplicado a 3 compras')).toBeInTheDocument()
    expect(within(screen.getByText('ninguno').closest('tr')!).queryByText(/^Aplicado a/)).not.toBeInTheDocument()
  })

  it('"Sin aplicar" muestra el importe solo cuando es positivo; el resto, un guion', () => {
    montar(
      pagina([
        pagoFixture({ id: 1, concepto: 'con saldo', categoria: 'Proveedor', disponible: 50000 }),
        pagoFixture({ id: 2, concepto: 'cerrado', categoria: 'Proveedor', disponible: 0 }),
        pagoFixture({ id: 3, concepto: 'otros', disponible: null }),
      ]),
    )

    expect(within(screen.getByText('con saldo').closest('tr')!).getByText(/\$\s50\.000,00/, { selector: 'span' })).toBeInTheDocument()
    const celdaDe = (concepto: string) => screen.getByText(concepto).closest('tr')!.querySelectorAll('td')[8]
    expect(celdaDe('cerrado')).toHaveTextContent('—')
    expect(celdaDe('otros')).toHaveTextContent('—')
  })

  it('el punto de venta de un pago sin PV es un guion', () => {
    montar(pagina([pagoFixture({ id: 1, concepto: 'sin pv' }), pagoFixture({ id: 2, concepto: 'con pv', idPuntoVenta: 7 })]))

    expect(screen.getByText('sin pv').closest('tr')!.querySelectorAll('td')[6]).toHaveTextContent('—')
    expect(within(screen.getByText('con pv').closest('tr')!).getByText('Local Centro')).toBeInTheDocument()
  })
})

describe('GrillaDePagos — acciones', () => {
  it('un pago a proveedor con saldo, compras y sin bloqueo habilita todas las acciones', async () => {
    const pago = pagoFixture({ concepto: 'Pago factura', categoria: 'Proveedor', disponible: 10, cantidadDeCompras: 1 })
    const { onAccion } = montar(pagina([pago]))

    const editar = screen.getByRole('button', { name: 'Editar pago Pago factura' })
    const aplicar = screen.getByRole('button', { name: 'Aplicar a compras el pago Pago factura' })
    const compras = screen.getByRole('button', { name: 'Ver compras del pago Pago factura' })
    const eliminar = screen.getByRole('button', { name: 'Eliminar pago Pago factura' })
    for (const boton of [editar, aplicar, compras, eliminar]) expect(boton).toBeEnabled()
    expect(editar).toHaveAttribute('title', 'Editar')
    expect(aplicar).toHaveAttribute('title', 'Aplicar a compras')
    expect(compras).toHaveAttribute('title', 'Ver compras')
    expect(eliminar).toHaveAttribute('title', 'Eliminar')

    await userEvent.click(editar)
    await userEvent.click(aplicar)
    await userEvent.click(compras)
    await userEvent.click(eliminar)
    expect(onAccion.mock.calls.map((c) => [c[0], c[1].id])).toEqual([
      ['editar', 1],
      ['aplicar', 1],
      ['compras', 1],
      ['eliminar', 1],
    ])
    expect(onAccion.mock.calls[3][2]).toBe(eliminar)
  })

  it('los tooltips nunca dicen "pestaña nueva"', () => {
    montar(pagina([pagoFixture({ categoria: 'Proveedor', disponible: 10, cantidadDeCompras: 1 })]))

    for (const boton of screen.getAllByRole('button')) {
      expect(boton.getAttribute('title') ?? '').not.toMatch(/pestaña nueva/i)
    }
  })

  it('un pago que no es de proveedor marca Aplicar como no disponible con su motivo y lo repite en el nombre accesible', async () => {
    const { onAccion } = montar(pagina([pagoFixture({ concepto: 'Luz', categoria: 'Servicios' })]))

    const aplicar = screen.getByRole('button', { name: /^Aplicar a compras el pago Luz/ })
    // aria-disabled y no `disabled`: sigue al alcance del teclado para que el motivo se pueda leer.
    expect(aplicar).toHaveAttribute('aria-disabled', 'true')
    expect(aplicar).toBeEnabled()
    aplicar.focus()
    expect(aplicar).toHaveFocus()
    await userEvent.click(aplicar)
    expect(onAccion).not.toHaveBeenCalled()
    expect(aplicar).toHaveAttribute('title', 'No es un pago a proveedor')
    expect(aplicar).toHaveAccessibleName('Aplicar a compras el pago Luz (No es un pago a proveedor)')
    expect(aplicar.closest('span')).toHaveAttribute('title', 'No es un pago a proveedor')
  })

  it('un pago a proveedor sin nada sin aplicar explica que no queda nada', () => {
    montar(pagina([pagoFixture({ concepto: 'Pago', categoria: 'Proveedor', disponible: 0, cantidadDeCompras: 1 })]))

    expect(screen.getByRole('button', { name: /^Aplicar a compras el pago Pago/ })).toHaveAttribute('title', 'No le queda nada sin aplicar')
  })

  it('Ver compras sin compras aplicadas queda deshabilitado con su motivo', () => {
    montar(pagina([pagoFixture({ concepto: 'Luz', cantidadDeCompras: 0 })]))

    const compras = screen.getByRole('button', { name: /^Ver compras del pago Luz/ })
    expect(compras).toHaveAttribute('aria-disabled', 'true')
    expect(compras).toHaveAttribute('title', 'No está aplicado a compras')
  })

  it('un pago de personal pasa Editar a Ver y deshabilita Eliminar y Aplicar con "Se corrige desde Personal"', async () => {
    const pago = pagoFixture({ concepto: 'Quincena', categoria: 'Sueldos', idMovimientoPersonal: 3, nombrePersonal: 'Juan Pérez' })
    const { onAccion } = montar(pagina([pago]))

    expect(screen.queryByRole('button', { name: /^Editar pago/ })).not.toBeInTheDocument()
    const ver = screen.getByRole('button', { name: 'Ver pago Quincena' })
    expect(ver).toBeEnabled()
    expect(ver).toHaveAttribute('title', 'Ver detalle')
    expect(screen.getByRole('button', { name: /^Eliminar pago Quincena/ })).toHaveAttribute('title', 'Se corrige desde Personal')
    expect(screen.getByRole('button', { name: /^Aplicar a compras el pago Quincena/ })).toHaveAttribute('aria-disabled', 'true')

    await userEvent.click(ver)
    expect(onAccion).toHaveBeenCalledWith('ver', pago, ver)
  })

  it('un pago conciliado también pasa a Ver y lo explica: "Período conciliado"', () => {
    montar(pagina([pagoFixture({ concepto: 'IIBB', categoria: 'Impuestos', conciliado: true })]))

    expect(screen.getByRole('button', { name: 'Ver pago IIBB' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^Eliminar pago IIBB/ })).toHaveAttribute('title', 'Período conciliado')
  })

  it('con las filas inertes ninguna acción se puede accionar', () => {
    montar(pagina([pagoFixture({ concepto: 'Pago', categoria: 'Proveedor', disponible: 10, cantidadDeCompras: 1 })]), { filasInertes: true })

    const fila = screen.getByText('Pago').closest('tr')!
    for (const boton of within(fila).getAllByRole('button')) expect(boton).toBeDisabled()
  })
})

describe('GrillaDePagos — carga y error', () => {
  it('mientras refresca, el pie de totales se atenúa como el cuerpo y la tabla anuncia aria-busy', () => {
    montar(pagina([pagoFixture()], { totalImporte: 10, totalSinAplicar: 0 }), { cargando: true })

    const tabla = screen.getByRole('table', { name: 'Pagos' })
    expect(tabla).toHaveAttribute('aria-busy', 'true')
    expect(tabla.querySelector('tbody')).toHaveStyle({ opacity: '0.6' })
    expect(tabla.querySelector('tfoot')).toHaveStyle({ opacity: '0.6' })
  })

  it('sin refrescar no atenúa nada ni anuncia aria-busy', () => {
    montar(pagina([pagoFixture()]))

    const tabla = screen.getByRole('table', { name: 'Pagos' })
    expect(tabla).not.toHaveAttribute('aria-busy')
    expect(tabla.querySelector('tfoot')).not.toHaveAttribute('style', expect.stringContaining('opacity'))
  })

  it('con la consulta fallida (sin página) la grilla sigue con filtros y Limpiar, el cuerpo vacío y sin falso vacío', async () => {
    const { onLimpiar } = montar(null, { hayFiltros: true })

    expect(screen.getByLabelText('Filtrar por categoría')).toBeEnabled()
    expect(screen.queryByText('Todavía no hay pagos.')).not.toBeInTheDocument()
    expect(screen.queryByText('No hay pagos que coincidan con los filtros.')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Total del importe')).toHaveTextContent('—')

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onLimpiar).toHaveBeenCalledTimes(1)
  })

  it('ningún encabezado de la cabecera está vacío: lo que no es un título ni lleva un control con nombre es una celda común', () => {
    montar(pagina([pagoFixture()]))

    const cabecera = screen.getByRole('table', { name: 'Pagos' }).querySelector('thead')!
    for (const encabezado of Array.from(cabecera.querySelectorAll('th'))) {
      const tieneTexto = (encabezado.textContent ?? '').trim() !== ''
      expect(tieneTexto || encabezado.querySelector('[aria-label]') !== null).toBe(true)
    }
  })

  it('Limpiar lleva el foco a la grilla antes de deshabilitarse', async () => {
    montar(pagina([pagoFixture()]), { hayFiltros: true })

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))

    expect(screen.getByRole('table', { name: 'Pagos' })).toHaveFocus()
  })
})

describe('GrillaDePagos — filtros', () => {
  it('una celda de filtro por columna de datos, con su nombre accesible', () => {
    montar(pagina([pagoFixture()]))

    for (const nombre of [
      'Fecha desde',
      'Fecha hasta',
      'Filtrar por destinatario',
      'Filtrar por categoría',
      'Filtrar por concepto',
      'Filtrar por medio',
      'Filtrar por origen',
      'Filtrar por punto de venta',
    ]) {
      expect(screen.getByLabelText(nombre)).toBeInTheDocument()
    }
  })

  it('el destinatario agrupa proveedores y personal, y elegir uno pide el filtro de ese tipo', async () => {
    const { onFiltro } = montar(pagina([pagoFixture()]))
    const selector = screen.getByLabelText('Filtrar por destinatario')

    expect(within(within(selector).getByRole('group', { name: 'Proveedores' })).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Distribuidora Norte SRL',
      'Lácteos del Sur',
    ])
    expect(within(within(selector).getByRole('group', { name: 'Personal' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['Juan Pérez'])

    await userEvent.selectOptions(selector, 'Lácteos del Sur')
    expect(onFiltro).toHaveBeenLastCalledWith({ idProveedor: 2, idPersonal: null })
    await userEvent.selectOptions(selector, 'Juan Pérez')
    expect(onFiltro).toHaveBeenLastCalledWith({ idProveedor: null, idPersonal: 9 })
    await userEvent.selectOptions(selector, 'Todos')
    expect(onFiltro).toHaveBeenLastCalledWith({ idProveedor: null, idPersonal: null })
  })

  it('sin el listado de personal el selector ofrece solo proveedores', () => {
    montar(pagina([pagoFixture()]), { personal: null })

    expect(within(screen.getByLabelText('Filtrar por destinatario')).queryByRole('group', { name: 'Personal' })).not.toBeInTheDocument()
  })

  it('cada selector manda su filtro', async () => {
    const { onFiltro } = montar(pagina([pagoFixture()]))

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por categoría'), 'Viáticos')
    expect(onFiltro).toHaveBeenLastCalledWith({ categoria: 'Viaticos' })
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por medio'), 'Transferencia')
    expect(onFiltro).toHaveBeenLastCalledWith({ idMedioPago: 4 })
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por origen'), 'Caja del turno')
    expect(onFiltro).toHaveBeenLastCalledWith({ origenFondos: 'CajaTurno' })
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por punto de venta'), 'Local Centro')
    expect(onFiltro).toHaveBeenLastCalledWith({ idPuntoVenta: 7 })
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por categoría'), 'Todas')
    expect(onFiltro).toHaveBeenLastCalledWith({ categoria: null })
  })

  it('el concepto se escribe en el borrador, que la pantalla aplica con demora', async () => {
    const { onBorrador, onFiltro } = montar(pagina([pagoFixture()]))

    await userEvent.type(screen.getByLabelText('Filtrar por concepto'), 'l')

    expect(onBorrador).toHaveBeenCalledWith({ concepto: 'l' })
    expect(onFiltro).not.toHaveBeenCalled()
  })

  it('Limpiar queda deshabilitado sin filtros y con filtros limpia', async () => {
    const { onLimpiar } = montar(pagina([pagoFixture()]), { hayFiltros: true })

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onLimpiar).toHaveBeenCalledTimes(1)
  })

  it('sin filtros Limpiar no se puede accionar', () => {
    montar(pagina([pagoFixture()]))

    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeDisabled()
  })

  it('bloqueada la pantalla, los filtros y Limpiar quedan inertes', () => {
    montar(pagina([pagoFixture()]), { bloqueado: true, hayFiltros: true })

    for (const nombre of ['Fecha desde', 'Filtrar por destinatario', 'Filtrar por categoría', 'Filtrar por concepto', 'Filtrar por medio']) {
      expect(screen.getByLabelText(nombre)).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeDisabled()
  })
})
