import { describe, expect, it, vi } from 'vitest'

const apiPostMock = vi.fn()
vi.mock('./cliente', () => ({ api: { post: (...args: unknown[]) => apiPostMock(...args) } }))

import {
  aSolicitudDePagoDeAdministracion,
  categoriaAlElegirProveedorAdministracion,
  clienteDePagosDeAdministracion,
  COLUMNAS_ORDENABLES_DE_PAGOS,
  construirQueryDePagosDeAdministracion,
  esColumnaOrdenableDePagos,
  filtrosDePagosDeAdministracionVacios,
  formularioDePagoDeAdministracionCompleto,
  formularioDePagoDeAdministracionVacio,
  type FormularioDePagoDeAdministracion,
} from './registroDePagos'

function formularioFixture(sobrescribir: Partial<FormularioDePagoDeAdministracion> = {}): FormularioDePagoDeAdministracion {
  return {
    fecha: '2026-09-01',
    idEmpresa: 3,
    idPuntoVenta: '',
    categoria: 'Otros',
    idProveedor: '',
    idPersonal: '',
    idArea: '',
    concepto: 'Alquiler de septiembre',
    detalle: '',
    numeroFactura: '',
    lineas: [{ clave: 1, idMedioPago: 7, importe: 1000, referencia: '' }],
    ...sobrescribir,
  }
}

// Cláusula bajo prueba: las dos ramas de `categoriaAlElegirProveedorAdministracion` — mismo
// contrato que `categoriaAlElegirProveedor` (POS), verificado por separado porque vive en un
// módulo propio de esta pantalla.
describe('categoriaAlElegirProveedorAdministracion', () => {
  it('elegir un proveedor cambia la categoría a Proveedor, sea cual sea la categoría actual', () => {
    expect(categoriaAlElegirProveedorAdministracion(5, 'Otros')).toBe('Proveedor')
    expect(categoriaAlElegirProveedorAdministracion(5, 'Servicios')).toBe('Proveedor')
  })

  it('limpiar el proveedor mientras la categoría sigue en Proveedor la vuelve a Otros', () => {
    expect(categoriaAlElegirProveedorAdministracion(null, 'Proveedor')).toBe('Otros')
  })

  it('limpiar el proveedor con una categoría ya distinta de Proveedor no la toca', () => {
    expect(categoriaAlElegirProveedorAdministracion(null, 'Servicios')).toBe('Servicios')
  })
})

describe('formularioDePagoDeAdministracionVacio', () => {
  it('arranca con la fecha dada, categoría Proveedor y el resto de los campos vacíos', () => {
    const formulario = formularioDePagoDeAdministracionVacio('2026-09-28')
    expect(formulario.fecha).toBe('2026-09-28')
    expect(formulario.categoria).toBe('Proveedor')
    expect(formulario.idEmpresa).toBe('')
    expect(formulario.lineas).toEqual([{ clave: 1, idMedioPago: '', importe: null, referencia: '' }])
  })

  it('preselecciona la empresa cuando se la pasa (empresa única del tenant)', () => {
    expect(formularioDePagoDeAdministracionVacio('2026-09-28', 9).idEmpresa).toBe(9)
  })
})

// Cláusula bajo prueba: dto-contract-honesty — cada campo aceptado tiene un destino: `''` en los
// selects opcionales se traduce a `null`, nunca se filtra silenciosamente.
describe('aSolicitudDePagoDeAdministracion', () => {
  it('mapea los campos obligatorios tal cual', () => {
    const solicitud = aSolicitudDePagoDeAdministracion(formularioFixture())
    expect(solicitud.fecha).toBe('2026-09-01')
    expect(solicitud.idEmpresa).toBe(3)
    expect(solicitud.categoria).toBe('Otros')
    expect(solicitud.concepto).toBe('Alquiler de septiembre')
    expect(solicitud.lineas).toEqual([{ idMedioPago: 7, importe: 1000, referencia: null }])
    expect(solicitud.idComprobanteCompra).toBeNull()
  })

  it('cada línea viaja con su medio, su importe y su referencia recortada (en blanco, null)', () => {
    const solicitud = aSolicitudDePagoDeAdministracion(
      formularioFixture({
        lineas: [
          { clave: 1, idMedioPago: 7, importe: 600, referencia: '' },
          { clave: 2, idMedioPago: 9, importe: 400, referencia: '  Op 55 ' },
        ],
      }),
    )
    expect(solicitud.lineas).toEqual([
      { idMedioPago: 7, importe: 600, referencia: null },
      { idMedioPago: 9, importe: 400, referencia: 'Op 55' },
    ])
    expect(Object.keys(solicitud)).not.toContain('importe')
    expect(Object.keys(solicitud)).not.toContain('idMedioPago')
  })

  it('los selects opcionales en blanco viajan null, nunca 0 ni string vacío', () => {
    const solicitud = aSolicitudDePagoDeAdministracion(formularioFixture({ idPuntoVenta: '', idProveedor: '', idArea: '' }))
    expect(solicitud.idPuntoVenta).toBeNull()
    expect(solicitud.idProveedor).toBeNull()
    expect(solicitud.idArea).toBeNull()
  })

  it('un valor elegido en los selects opcionales viaja tal cual', () => {
    const solicitud = aSolicitudDePagoDeAdministracion(
      formularioFixture({ idPuntoVenta: 4, idProveedor: 11, idArea: 2, categoria: 'Proveedor' }),
    )
    expect(solicitud.idPuntoVenta).toBe(4)
    expect(solicitud.idProveedor).toBe(11)
    expect(solicitud.idArea).toBe(2)
  })

  it('detalle y numeroFactura en blanco viajan null; con texto, recortado', () => {
    expect(aSolicitudDePagoDeAdministracion(formularioFixture({ detalle: '', numeroFactura: '' })).detalle).toBeNull()
    expect(aSolicitudDePagoDeAdministracion(formularioFixture({ detalle: '  Flete  ' })).detalle).toBe('Flete')
    expect(aSolicitudDePagoDeAdministracion(formularioFixture({ numeroFactura: '  A-1  ' })).numeroFactura).toBe('A-1')
  })
})

describe('formularioDePagoDeAdministracionCompleto', () => {
  it('true cuando fecha, empresa, concepto y todas las líneas válidas están', () => {
    expect(formularioDePagoDeAdministracionCompleto(formularioFixture())).toBe(true)
  })

  it('con Sueldos y un empleado elegido no exige el concepto, que no viaja en un pago de personal', () => {
    expect(
      formularioDePagoDeAdministracionCompleto(formularioFixture({ categoria: 'Sueldos', idPersonal: 4, concepto: '' })),
    ).toBe(true)
  })

  it('Sueldos sin empleado sigue exigiendo el concepto', () => {
    expect(
      formularioDePagoDeAdministracionCompleto(formularioFixture({ categoria: 'Sueldos', idPersonal: '', concepto: '' })),
    ).toBe(false)
  })

  it.each([
    ['fecha', { fecha: '' }],
    ['idEmpresa', { idEmpresa: '' as const }],
    ['el medio de una línea', { lineas: [{ clave: 1, idMedioPago: '' as const, importe: 1000, referencia: '' }] }],
    ['ninguna línea', { lineas: [] }],
    ['concepto en blanco', { concepto: '   ' }],
    ['importe null', { lineas: [{ clave: 1, idMedioPago: 7, importe: null, referencia: '' }] }],
    ['importe cero', { lineas: [{ clave: 1, idMedioPago: 7, importe: 0, referencia: '' }] }],
    ['importe negativo', { lineas: [{ clave: 1, idMedioPago: 7, importe: -5, referencia: '' }] }],
  ])('false cuando falta %s', (_nombre, cambios) => {
    expect(formularioDePagoDeAdministracionCompleto(formularioFixture(cambios))).toBe(false)
  })
})

describe('filtrosDePagosDeAdministracionVacios / construirQueryDePagosDeAdministracion', () => {
  it('sin ningún filtro solo manda pagina y tamanio', () => {
    const query = construirQueryDePagosDeAdministracion(filtrosDePagosDeAdministracionVacios())
    expect(query).toBe('?pagina=1&tamanio=25')
  })

  it('incluye cada filtro presente, sin desde/hasta cuando están vacíos', () => {
    const query = construirQueryDePagosDeAdministracion({
      ...filtrosDePagosDeAdministracionVacios(),
      idEmpresa: 3,
      idPuntoVenta: 7,
      categoria: 'Proveedor',
      origenFondos: 'Tesoreria',
      idProveedor: 11,
    })
    const parametros = new URLSearchParams(query.slice(1))
    expect(parametros.get('idEmpresa')).toBe('3')
    expect(parametros.get('idPuntoVenta')).toBe('7')
    expect(parametros.get('categoria')).toBe('Proveedor')
    expect(parametros.get('origenFondos')).toBe('Tesoreria')
    expect(parametros.get('idProveedor')).toBe('11')
    expect(parametros.has('desde')).toBe(false)
    expect(parametros.has('hasta')).toBe(false)
  })

  it('incluye empleado, medio y concepto (recortado) y omite el concepto en blanco', () => {
    const con = new URLSearchParams(
      construirQueryDePagosDeAdministracion({
        ...filtrosDePagosDeAdministracionVacios(),
        idPersonal: 9,
        idMedioPago: 4,
        concepto: '  luz ',
      }).slice(1),
    )
    expect(con.get('idPersonal')).toBe('9')
    expect(con.get('idMedioPago')).toBe('4')
    expect(con.get('concepto')).toBe('luz')

    const sin = new URLSearchParams(
      construirQueryDePagosDeAdministracion({ ...filtrosDePagosDeAdministracionVacios(), concepto: '   ' }).slice(1),
    )
    expect(sin.has('concepto')).toBe(false)
  })

  it.each(COLUMNAS_ORDENABLES_DE_PAGOS)('manda orden y direccion para la columna %s', (columna) => {
    const parametros = new URLSearchParams(
      construirQueryDePagosDeAdministracion(filtrosDePagosDeAdministracionVacios(), { columna, direccion: 'descendente' }).slice(1),
    )
    expect(parametros.get('orden')).toBe(columna)
    expect(parametros.get('direccion')).toBe('descendente')
  })

  it('sin orden no manda orden ni direccion', () => {
    const parametros = new URLSearchParams(construirQueryDePagosDeAdministracion(filtrosDePagosDeAdministracionVacios(), null).slice(1))
    expect(parametros.has('orden')).toBe(false)
    expect(parametros.has('direccion')).toBe(false)
  })

  it('esColumnaOrdenableDePagos acepta las nueve columnas y rechaza el resto', () => {
    expect(COLUMNAS_ORDENABLES_DE_PAGOS).toHaveLength(9)
    expect(esColumnaOrdenableDePagos('sinAplicar')).toBe(true)
    expect(esColumnaOrdenableDePagos('acciones')).toBe(false)
  })

  it('desde/hasta viajan con offset horario explícito (mismo criterio que compras.ts)', () => {
    const query = construirQueryDePagosDeAdministracion({
      ...filtrosDePagosDeAdministracionVacios(),
      desde: '2026-09-01',
      hasta: '2026-09-28',
    })
    const parametros = new URLSearchParams(query.slice(1))
    expect(parametros.get('desde')).toMatch(/^2026-09-01T00:00:00[+-]\d{2}:\d{2}$/)
    expect(parametros.get('hasta')).toMatch(/^2026-09-28T23:59:59\.999[+-]\d{2}:\d{2}$/)
  })
})

describe('clienteDePagosDeAdministracion.reasignarPersonal', () => {
  it('hace POST a la ruta del pago con el id del empleado en el cuerpo', async () => {
    const respuesta = { idPago: 40, idPersonalAnterior: 9, idPersonal: 5, concepto: 'Pago de personal: Beto' }
    apiPostMock.mockResolvedValue(respuesta)

    await expect(clienteDePagosDeAdministracion.reasignarPersonal(40, 5)).resolves.toEqual(respuesta)

    expect(apiPostMock).toHaveBeenCalledWith('/pagos/administracion/40/reasignar-personal', { idPersonal: 5 })
  })
})
