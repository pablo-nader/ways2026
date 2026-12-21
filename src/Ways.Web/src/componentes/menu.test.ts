import { describe, expect, it } from 'vitest'
import { DESCRIPTORES_DE_CATALOGO } from '../api/catalogos'
import { ROL } from '../api/tipos'
import type { UsuarioAutenticado } from '../api/tipos'
import { construirMenu, desplazamientoParaQuedarDentro, esRutaActiva } from './menu'
import type { EnlaceDeMenu, EntradaDeMenu } from './menu'

function usuarioConRol(rolId: number): UsuarioAutenticado {
  return {
    id: 9,
    usuario: 'alguien',
    mail: 'alguien@ways.test',
    rolId,
    rol: 'Rol',
    ultimaConexion: null,
    idTenant: rolId === ROL.Root ? null : 1,
  }
}

const ROLES_OPERATIVOS: [string, number][] = [
  ['Admin', ROL.Admin],
  ['Supervisor', ROL.Supervisor],
  ['Vendedor', ROL.Vendedor],
]
const TODOS_LOS_ROLES: [string, number][] = [['Root', ROL.Root], ...ROLES_OPERATIVOS]

type Resumen = [string, string] | { grupo: string; secciones: { titulo?: string; enlaces: [string, string][] }[] }

function par(enlace: EnlaceDeMenu): [string, string] {
  return [enlace.etiqueta, enlace.a]
}

/** Proyección exacta de etiquetas, rutas, secciones y orden: cualquier alta, baja o reorden de
 * una entrada rompe la comparación. */
function resumir(entradas: EntradaDeMenu[]): Resumen[] {
  return entradas.map((entrada) =>
    entrada.tipo === 'enlace'
      ? par(entrada)
      : {
          grupo: entrada.etiqueta,
          secciones: entrada.secciones.map((seccion) => ({ titulo: seccion.titulo, enlaces: seccion.enlaces.map(par) })),
        },
  )
}

function etiquetas(entradas: EntradaDeMenu[]): string[] {
  return entradas.flatMap((entrada) =>
    entrada.tipo === 'enlace'
      ? [entrada.etiqueta]
      : [entrada.etiqueta, ...entrada.secciones.flatMap((seccion) => seccion.enlaces.map((enlace) => enlace.etiqueta))],
  )
}

function rutasHoja(entradas: EntradaDeMenu[]): string[] {
  return entradas.flatMap((entrada) =>
    entrada.tipo === 'enlace' ? [entrada.a] : entrada.secciones.flatMap((seccion) => seccion.enlaces.map((enlace) => enlace.a)),
  )
}

/** La ruta de un enlace sin su query: lo que `esRutaActiva` ve de verdad en `pathname`. */
function sinQuery(ruta: string): string {
  return ruta.split('?')[0]
}

const VENTAS_DE_OPERADOR = { titulo: 'Ventas', enlaces: [['Vender', '/pos'], ['Caja', '/caja']] as [string, string][] }
const COMPRAS_DE_OPERADOR = {
  titulo: 'Compras',
  enlaces: [['Compras', '/compras'], ['Órdenes de compra', '/ordenes-compra']] as [string, string][],
}
const COMERCIAL_DE_OPERADOR: Resumen = { grupo: 'Comercial', secciones: [VENTAS_DE_OPERADOR, COMPRAS_DE_OPERADOR] }
const COMERCIAL_DE_ADMIN: Resumen = {
  grupo: 'Comercial',
  secciones: [
    { ...VENTAS_DE_OPERADOR, enlaces: [...VENTAS_DE_OPERADOR.enlaces, ['Clientes', '/clientes']] },
    { ...COMPRAS_DE_OPERADOR, enlaces: [...COMPRAS_DE_OPERADOR.enlaces, ['Pagos', '/pagos'], ['Proveedores', '/proveedores']] },
  ],
}
const MERCADERIA_DE_ADMIN: Resumen = {
  grupo: 'Mercadería',
  secciones: [
    {
      titulo: 'Artículos',
      enlaces: [
        ['Artículos', '/articulos'],
        ['Artículos base', '/articulos-base'],
        ['Presentaciones', '/presentaciones'],
        ['Familias', '/familias'],
        ['Categorías', '/catalogos/categorias'],
        ['Áreas', '/catalogos/areas'],
        ['Marcas', '/catalogos/marcas'],
        ['Grupos', '/catalogos/grupos'],
        ['Productos', '/catalogos/productos'],
        ['Variantes', '/catalogos/variantes'],
        ['Unidades de medida', '/catalogos/unidades-medida'],
        ['Etiquetas de góndola', '/etiquetas-gondola'],
      ],
    },
    {
      titulo: 'Precios',
      enlaces: [
        ['Listas de precio', '/listas-precio'],
        ['Ofertas', '/ofertas'],
        ['Combos', '/combos'],
      ],
    },
    {
      titulo: 'Stock',
      enlaces: [
        ['Existencias', '/reportes/existencias'],
        ['Vencimientos', '/reportes/stock/vencimientos'],
        ['Reposición', '/reportes/stock/reposicion'],
        ['Faltantes', '/reportes/stock/faltantes'],
        ['Transferencias', '/stock/transferencias'],
        ['Conteo de inventario', '/stock/conteo'],
      ],
    },
  ],
}
// El Supervisor solo ve lo que cuelga de Politicas.LecturaDeReportes: etiquetas y reportes de stock.
const MERCADERIA_DE_SUPERVISOR: Resumen = {
  grupo: 'Mercadería',
  secciones: [
    { titulo: 'Artículos', enlaces: [['Etiquetas de góndola', '/etiquetas-gondola']] },
    {
      titulo: 'Stock',
      enlaces: [
        ['Existencias', '/reportes/existencias'],
        ['Vencimientos', '/reportes/stock/vencimientos'],
        ['Reposición', '/reportes/stock/reposicion'],
        ['Faltantes', '/reportes/stock/faltantes'],
      ],
    },
  ],
}
const REPORTES_BASE: [string, string][] = [
  ['Histórico de cajas', '/caja/historico'],
  ['Tesorería', '/caja/tesoreria'],
  ['Listado de ventas', '/caja/ventas'],
  ['Retiros', '/caja/retiros'],
  ['Conciliación Mercado Pago', '/caja/conciliacion-mercadopago'],
  ['Artículos', '/reportes/articulos'],
  ['Ventas por artículo', '/reportes/ventas-por-articulo'],
  ['Ventas por hora', '/reportes/ventas-por-hora'],
  ['Valoración', '/reportes/valoracion'],
  ['Libro IVA', '/reportes/libro-iva'],
]
const REPORTES: Resumen = { grupo: 'Reportes', secciones: [{ enlaces: REPORTES_BASE }] }
/** Lo mismo que `REPORTES` más la configuración de cuentas de tesorería, que es solo del Admin. */
const REPORTES_DE_ADMIN: Resumen = {
  grupo: 'Reportes',
  secciones: [
    {
      enlaces: [
        ...REPORTES_BASE.slice(0, 4),
        ['Cuentas de tesorería', '/caja/cuentas-tesoreria'],
        ...REPORTES_BASE.slice(4),
      ],
    },
  ],
}
const PERSONAL = { titulo: 'Personal', enlaces: [['Personal', '/personal'], ['Carga semanal de horas', '/personal/horas']] as [string, string][] }
const ADMINISTRACION_DE_ADMIN: Resumen = {
  grupo: 'Administración',
  secciones: [
    PERSONAL,
    {
      titulo: 'Configuración',
      enlaces: [
        ['Parámetros', '/parametros'],
        ['Medios de pago', '/catalogos/medios-pago'],
        ['Catálogos fiscales', '/catalogos-fiscales'],
        ['Usuarios', '/usuarios'],
        ['Auditoría', '/auditoria'],
        ['Propuestas del asistente', '/asistente/propuestas'],
      ],
    },
    {
      titulo: 'Organización',
      enlaces: [
        ['Empresas', '/organizacion/empresas'],
        ['Sucursales', '/organizacion/sucursales'],
        ['Puntos de venta', '/organizacion/puntos-venta'],
        ['Equipos POS', '/organizacion/equipos-pos'],
        ['Vitrina', '/organizacion/vitrina'],
      ],
    },
  ],
}
const ADMINISTRACION_DE_SUPERVISOR: Resumen = {
  grupo: 'Administración',
  secciones: [PERSONAL, { titulo: 'Configuración', enlaces: [['Propuestas del asistente', '/asistente/propuestas']] }],
}
const ADMINISTRACION_DE_ROOT: Resumen = {
  grupo: 'Administración',
  secciones: [
    { titulo: 'Configuración', enlaces: [['Usuarios', '/usuarios']] },
    {
      titulo: 'Organización',
      enlaces: [
        ['Empresas', '/organizacion/empresas'],
        ['Sucursales', '/organizacion/sucursales'],
        ['Puntos de venta', '/organizacion/puntos-venta'],
        ['Vitrina', '/organizacion/vitrina'],
        ['Tenants', '/organizacion/tenants'],
        ['Nuevo tenant', '/organizacion/tenants?nuevo=1'],
        ['Dominios', '/organizacion/dominios'],
      ],
    },
  ],
}

const PAUSADOS = ['Presupuestos', 'Remitos', 'Consulta de precios']

describe('construirMenu', () => {
  it('Vendedor: solo Comercial con Vender, Caja, Compras y Órdenes de compra', () => {
    expect(resumir(construirMenu(usuarioConRol(ROL.Vendedor)))).toEqual([COMERCIAL_DE_OPERADOR])
  })

  it('Supervisor: Comercial de operador, stock y etiquetas, Reportes y Personal en solo lectura', () => {
    expect(resumir(construirMenu(usuarioConRol(ROL.Supervisor)))).toEqual([
      COMERCIAL_DE_OPERADOR,
      MERCADERIA_DE_SUPERVISOR,
      REPORTES,
      ADMINISTRACION_DE_SUPERVISOR,
    ])
  })

  it('Admin: todo, con Administración completa salvo Tenants, Nuevo tenant y Dominios', () => {
    expect(resumir(construirMenu(usuarioConRol(ROL.Admin)))).toEqual([
      COMERCIAL_DE_ADMIN,
      MERCADERIA_DE_ADMIN,
      REPORTES_DE_ADMIN,
      ADMINISTRACION_DE_ADMIN,
    ])
  })

  it('Root: solo Administración, con Usuarios y toda la organización', () => {
    expect(resumir(construirMenu(usuarioConRol(ROL.Root)))).toEqual([ADMINISTRACION_DE_ROOT])
  })

  it.each(TODOS_LOS_ROLES)('%s: ninguna entrada se llama "Inicio" ni "Tablero" (el logo lleva al inicio)', (_nombre, rolId) => {
    const nombres = etiquetas(construirMenu(usuarioConRol(rolId)))

    expect(nombres).not.toContain('Inicio')
    expect(nombres).not.toContain('Tablero')
  })

  it.each(TODOS_LOS_ROLES)('%s: no queda ningún enlace de primer nivel, todo cuelga de un grupo', (_nombre, rolId) => {
    expect(construirMenu(usuarioConRol(rolId)).every((entrada) => entrada.tipo === 'grupo')).toBe(true)
  })

  it.each(TODOS_LOS_ROLES)('%s: Presupuestos, Remitos y Consulta de precios no están en el menú', (_nombre, rolId) => {
    const menu = construirMenu(usuarioConRol(rolId))

    for (const pausado of PAUSADOS) expect(etiquetas(menu)).not.toContain(pausado)
    expect(rutasHoja(menu)).not.toContain('/presupuestos')
    expect(rutasHoja(menu)).not.toContain('/remitos')
    expect(rutasHoja(menu)).not.toContain('/consulta-precios')
  })

  it.each(TODOS_LOS_ROLES)('%s: ninguna ruta aparece dos veces', (_nombre, rolId) => {
    const rutas = rutasHoja(construirMenu(usuarioConRol(rolId)))

    expect(new Set(rutas).size).toBe(rutas.length)
  })

  it('Admin: cada catálogo del registro aparece una sola vez y Medios de pago vive en Configuración', () => {
    const menu = construirMenu(usuarioConRol(ROL.Admin))
    const rutas = rutasHoja(menu)
    const configuracion = menu
      .filter((entrada) => entrada.tipo === 'grupo' && entrada.etiqueta === 'Administración')
      .flatMap((grupo) => (grupo.tipo === 'grupo' ? grupo.secciones : []))
      .find((seccion) => seccion.titulo === 'Configuración')

    for (const descriptor of Object.values(DESCRIPTORES_DE_CATALOGO)) {
      expect(rutas.filter((ruta) => ruta === `/catalogos/${descriptor.recurso}`), descriptor.recurso).toHaveLength(1)
    }
    expect(configuracion?.enlaces.map((enlace) => enlace.a)).toContain('/catalogos/medios-pago')
  })

  it.each(ROLES_OPERATIVOS)('%s: no hay enlaces sueltos en la barra: la acción principal es un ítem de Comercial', (_nombre, rolId) => {
    const menu = construirMenu(usuarioConRol(rolId))

    expect(menu.some((entrada) => entrada.tipo === 'enlace')).toBe(false)
  })

  it('Root no ve Personal: opera tenants, no un negocio', () => {
    expect(etiquetas(construirMenu(usuarioConRol(ROL.Root)))).not.toContain('Personal')
  })

  it('Caja declara exactamente las rutas que la dejan activa', () => {
    const comercial = construirMenu(usuarioConRol(ROL.Vendedor))[0]
    const caja = comercial.tipo === 'grupo' ? comercial.secciones[0].enlaces.find((enlace) => enlace.etiqueta === 'Caja') : undefined

    expect(caja).toEqual({
      tipo: 'enlace',
      etiqueta: 'Caja',
      a: '/caja',
      rutasActivas: ['/caja', '/caja/cierre', '/caja/turnos'],
    })
  })
})

describe('esRutaActiva', () => {
  const menuDeAdmin = construirMenu(usuarioConRol(ROL.Admin))
  const activas = (pathname: string) => menuDeAdmin.filter((entrada) => esRutaActiva(pathname, entrada)).map((entrada) => entrada.etiqueta)

  // Cláusula bajo prueba: con `rutasActivas` declaradas, la ruta propia del enlace matchea
  // exacta. Evidencia de mutación: reemplazarla por el prefijo de segmento hace fallar los dos
  // casos de `/caja/historico` y `/caja/tesoreria` (`['Comercial', 'Reportes']`) y las dos corridas
  // de unicidad de Admin y Supervisor.
  const casos: [string, string[]][] = [
    ['/caja/historico', ['Reportes']],
    ['/caja/tesoreria', ['Reportes']],
    ['/caja/ventas', ['Reportes']],
    ['/caja/retiros', ['Reportes']],
    ['/caja/cuentas-tesoreria', ['Reportes']],
    ['/caja/conciliacion-mercadopago', ['Reportes']],
    ['/caja', ['Comercial']],
    ['/caja/cierre', ['Comercial']],
    ['/caja/turnos/7/z', ['Comercial']],
    ['/pos', ['Comercial']],
    ['/clientes', ['Comercial']],
    ['/catalogos/marcas', ['Mercadería']],
    ['/articulos/5', ['Mercadería']],
    ['/familias/7', ['Mercadería']],
    ['/familias/nueva', ['Mercadería']],
    ['/reportes/existencias', ['Mercadería']],
    ['/reportes/articulos', ['Reportes']],
    ['/catalogos/medios-pago', ['Administración']],
    ['/personal', ['Administración']],
    ['/personal/3/cuenta', ['Administración']],
    ['/personal/horas', ['Administración']],
    ['/asistente/propuestas', ['Administración']],
    ['/', []],
    ['/tablero', []],
    ['/cajas', []],
  ]

  it.each(casos)('%s activa %j', (pathname, esperado) => {
    expect(activas(pathname)).toEqual(esperado)
  })

  // "Nuevo tenant" apunta al listado con `?nuevo=1`, que `esRutaActiva` nunca ve (mira `pathname`): la pantalla activa
  // Administración por "Tenants", que reclama la misma ruta.
  it('Root: la pantalla de tenants, con o sin el parámetro del alta, activa Administración', () => {
    const menuDeRoot = construirMenu(usuarioConRol(ROL.Root))

    expect(menuDeRoot.filter((entrada) => esRutaActiva('/organizacion/tenants', entrada)).map((entrada) => entrada.etiqueta)).toEqual(['Administración'])
  })

  it.each(TODOS_LOS_ROLES)('%s: cada ruta del menú activa exactamente una entrada de primer nivel', (_nombre, rolId) => {
    const menu = construirMenu(usuarioConRol(rolId))
    const rutas = rutasHoja(menu)

    expect(rutas.length).toBeGreaterThan(0)
    for (const ruta of rutas.map(sinQuery)) {
      const entradasActivas = menu.filter((entrada) => esRutaActiva(ruta, entrada)).map((entrada) => entrada.etiqueta)
      expect(entradasActivas, ruta).toHaveLength(1)
    }
  })
})

describe('desplazamientoParaQuedarDentro', () => {
  it.each([
    ['ya está dentro', 100, 600, 1280, 0],
    ['se sale por la izquierda', -120, 330, 1280, 128],
    ['se sale por la derecha', 700, 1300, 1280, -28],
    ['más ancho que el viewport: gana el borde izquierdo', -50, 1400, 1280, 58],
  ])('%s', (_caso, izquierda, derecha, ancho, esperado) => {
    expect(desplazamientoParaQuedarDentro(izquierda, derecha, ancho, 8)).toBe(esperado)
  })
})
