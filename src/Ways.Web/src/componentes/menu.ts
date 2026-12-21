import { DESCRIPTORES_DE_CATALOGO } from '../api/catalogos'
import type { UsuarioAutenticado } from '../api/tipos'
import {
  ROL,
  puedeAprovisionarTenants,
  puedeGestionarAsistente,
  puedeGestionarCatalogos,
  puedeGestionarUsuarios,
  puedeOperarPos,
  puedeVerAuditoria,
  puedeVerPersonal,
  puedeVerReportes,
} from '../api/tipos'

export type EnlaceDeMenu = {
  tipo: 'enlace'
  etiqueta: string
  a: string
  /** Sin declarar, el enlace reclama `a` y todo lo que cuelga de ella (ver `esRutaActiva`). */
  rutasActivas?: string[]
}
export type SeccionDeMenu = { titulo?: string; enlaces: EnlaceDeMenu[] }
export type GrupoDeMenu = { tipo: 'grupo'; etiqueta: string; secciones: SeccionDeMenu[] }
export type EntradaDeMenu = EnlaceDeMenu | GrupoDeMenu

type Permiso = (rolId: number) => boolean

type EnlaceDelModelo = { permiso: Permiso; enlace: EnlaceDeMenu }
type SeccionDelModelo = { titulo?: string; enlaces: EnlaceDelModelo[] }
type GrupoDelModelo = { etiqueta: string; secciones: SeccionDelModelo[] }
type EntradaDelModelo = EnlaceDelModelo | GrupoDelModelo

function enlace(
  permiso: Permiso,
  etiqueta: string,
  a: string,
  extra: Omit<EnlaceDeMenu, 'tipo' | 'etiqueta' | 'a'> = {},
): EnlaceDelModelo {
  return { permiso, enlace: { tipo: 'enlace', etiqueta, a, ...extra } }
}

/** Mismo criterio que el gate de Empresas/Puntos de venta que hoy tiene `Layout`. */
const rootOAdmin: Permiso = (rolId) => rolId === ROL.Root || rolId === ROL.Admin

/** El catálogo de medios de pago vive en Configuración, no en la lista de catálogos de Mercadería. */
const RECURSO_MEDIOS_DE_PAGO = 'medios-pago'

const enlacesDeDescriptores = (incluirMediosDePago: boolean) =>
  Object.values(DESCRIPTORES_DE_CATALOGO)
    .filter((descriptor) => (descriptor.recurso === RECURSO_MEDIOS_DE_PAGO) === incluirMediosDePago)
    .map((descriptor) => enlace(puedeGestionarCatalogos, descriptor.titulo, `/catalogos/${descriptor.recurso}`))

/** El menú completo, en el orden en que se muestra; cada enlace lleva su permiso y
 * `construirMenu` deja solo lo que el rol puede ver.
 *
 * Presupuestos (/presupuestos), Remitos de venta (/remitos) y Consulta de precios
 * (/consulta-precios) están en pausa: salieron del menú pero sus rutas, pantallas y endpoints
 * siguen vivos. */
const MODELO: EntradaDelModelo[] = [
  {
    etiqueta: 'Comercial',
    secciones: [
      {
        titulo: 'Ventas',
        enlaces: [
          enlace(puedeOperarPos, 'Vender', '/pos'),
          enlace(puedeOperarPos, 'Caja', '/caja', { rutasActivas: ['/caja', '/caja/cierre', '/caja/turnos'] }),
          enlace(puedeGestionarCatalogos, 'Clientes', '/clientes'),
        ],
      },
      {
        titulo: 'Compras',
        enlaces: [
          enlace(puedeOperarPos, 'Compras', '/compras'),
          enlace(puedeOperarPos, 'Órdenes de compra', '/ordenes-compra'),
          // stage-gastos-admin-retroactivos (PR3): admin-only (a diferencia de sus dos hermanas
          // de arriba) — mismo gate que Proveedores, la pantalla entera vive bajo
          // Politicas.GestionDeCatalogo del lado del servidor.
          enlace(puedeGestionarCatalogos, 'Pagos', '/pagos'),
          enlace(puedeGestionarCatalogos, 'Proveedores', '/proveedores'),
        ],
      },
    ],
  },
  {
    etiqueta: 'Mercadería',
    secciones: [
      {
        titulo: 'Artículos',
        enlaces: [
          enlace(puedeGestionarCatalogos, 'Artículos', '/articulos'),
          enlace(puedeGestionarCatalogos, 'Artículos base', '/articulos-base'),
          enlace(puedeGestionarCatalogos, 'Presentaciones', '/presentaciones'),
          // Familias de artículos (doc 10 §3): admin-only end a end, la misma puerta que Artículos
          // (Politicas.GestionDeCatalogo del lado del servidor, también para las lecturas).
          enlace(puedeGestionarCatalogos, 'Familias', '/familias'),
          enlace(puedeGestionarCatalogos, 'Categorías', '/catalogos/categorias'),
          ...enlacesDeDescriptores(false),
          // Imprime carteles con los precios que ya ve el Supervisor en Reportes: misma puerta que ellos, no la del ABM.
          enlace(puedeVerReportes, 'Etiquetas de góndola', '/etiquetas-gondola'),
        ],
      },
      {
        titulo: 'Precios',
        enlaces: [
          enlace(puedeGestionarCatalogos, 'Listas de precio', '/listas-precio'),
          enlace(puedeGestionarCatalogos, 'Ofertas', '/ofertas'),
          enlace(puedeGestionarCatalogos, 'Combos', '/combos'),
        ],
      },
      {
        titulo: 'Stock',
        enlaces: [
          enlace(puedeVerReportes, 'Existencias', '/reportes/existencias'),
          enlace(puedeVerReportes, 'Vencimientos', '/reportes/stock/vencimientos'),
          enlace(puedeVerReportes, 'Reposición', '/reportes/stock/reposicion'),
          enlace(puedeVerReportes, 'Faltantes', '/reportes/stock/faltantes'),
          enlace(puedeGestionarCatalogos, 'Transferencias', '/stock/transferencias'),
          enlace(puedeGestionarCatalogos, 'Conteo de inventario', '/stock/conteo'),
        ],
      },
    ],
  },
  {
    etiqueta: 'Reportes',
    secciones: [
      {
        enlaces: [
          enlace(puedeVerReportes, 'Histórico de cajas', '/caja/historico'),
          enlace(puedeVerReportes, 'Tesorería', '/caja/tesoreria'),
          enlace(puedeVerReportes, 'Listado de ventas', '/caja/ventas'),
          enlace(puedeVerReportes, 'Retiros', '/caja/retiros'),
          // Configuración de las cuentas digitales de la tesorería: admin-only como el resto del ABM
          // (Politicas.GestionDeCatalogo, también para leer).
          enlace(puedeGestionarCatalogos, 'Cuentas de tesorería', '/caja/cuentas-tesoreria'),
          // Lectura de Supervisor y Admin (Politicas.LecturaDeReportes); subir y confirmar son del Admin y la pantalla los oculta al Supervisor.
          enlace(puedeVerReportes, 'Conciliación Mercado Pago', '/caja/conciliacion-mercadopago'),
          enlace(puedeVerReportes, 'Artículos', '/reportes/articulos'),
          enlace(puedeVerReportes, 'Ventas por artículo', '/reportes/ventas-por-articulo'),
          enlace(puedeVerReportes, 'Ventas por hora', '/reportes/ventas-por-hora'),
          enlace(puedeVerReportes, 'Valoración', '/reportes/valoracion'),
          enlace(puedeVerReportes, 'Libro IVA', '/reportes/libro-iva'),
        ],
      },
    ],
  },
  {
    etiqueta: 'Administración',
    secciones: [
      {
        titulo: 'Personal',
        enlaces: [
          // Lectura de Admin y Supervisor (Politicas.LecturaDePersonal): el Supervisor ve la pantalla
          // en solo lectura, sin el resto de Administración.
          enlace(puedeVerPersonal, 'Personal', '/personal'),
          enlace(puedeVerPersonal, 'Carga semanal de horas', '/personal/horas'),
        ],
      },
      {
        titulo: 'Configuración',
        enlaces: [
          enlace(puedeGestionarCatalogos, 'Parámetros', '/parametros'),
          ...enlacesDeDescriptores(true),
          enlace(puedeGestionarCatalogos, 'Catálogos fiscales', '/catalogos-fiscales'),
          enlace(puedeGestionarUsuarios, 'Usuarios', '/usuarios'),
          enlace(puedeVerAuditoria, 'Auditoría', '/auditoria'),
          // Politicas.GestionDeAsistente: Supervisor y Admin; cada tipo de propuesta exige además la política de su ejecutor.
          enlace(puedeGestionarAsistente, 'Propuestas del asistente', '/asistente/propuestas'),
        ],
      },
      {
        titulo: 'Organización',
        enlaces: [
          enlace(rootOAdmin, 'Empresas', '/organizacion/empresas'),
          enlace(rootOAdmin, 'Sucursales', '/organizacion/sucursales'),
          enlace(rootOAdmin, 'Puntos de venta', '/organizacion/puntos-venta'),
          enlace(puedeGestionarCatalogos, 'Equipos POS', '/organizacion/equipos-pos'),
          enlace(rootOAdmin, 'Vitrina', '/organizacion/vitrina'),
          enlace(puedeAprovisionarTenants, 'Tenants', '/organizacion/tenants'),
          enlace(puedeAprovisionarTenants, 'Nuevo tenant', '/organizacion/tenants?nuevo=1'),
          enlace(puedeAprovisionarTenants, 'Dominios', '/organizacion/dominios'),
        ],
      },
    ],
  },
]

/** Entradas visibles para el usuario, en orden; un grupo sin enlaces visibles no se devuelve y
 * una sección vacía tampoco. */
export function construirMenu(usuario: UsuarioAutenticado): EntradaDeMenu[] {
  const visible = (candidato: EnlaceDelModelo) => candidato.permiso(usuario.rolId)
  const entradas: EntradaDeMenu[] = []

  for (const entrada of MODELO) {
    if ('enlace' in entrada) {
      if (visible(entrada)) entradas.push(entrada.enlace)
      continue
    }
    const secciones = entrada.secciones
      .map((seccion) => ({
        titulo: seccion.titulo,
        enlaces: seccion.enlaces.filter(visible).map((candidato) => candidato.enlace),
      }))
      .filter((seccion) => seccion.enlaces.length > 0)
    if (secciones.length > 0) entradas.push({ tipo: 'grupo', etiqueta: entrada.etiqueta, secciones })
  }

  return entradas
}

/**
 * Un enlace sin `rutasActivas` reclama su ruta y todo lo que cuelga de ella (`/articulos/5`).
 * Con `rutasActivas` declaradas reclama solo su propia ruta exacta más los subárboles listados:
 * así `/caja/historico` y `/caja/tesoreria` quedan para Reportes aunque cuelguen de `/caja`, y
 * para cualquier ruta hay a lo sumo una entrada de primer nivel activa.
 */
export function esRutaActiva(pathname: string, entrada: EntradaDeMenu): boolean {
  if (entrada.tipo === 'grupo') {
    return entrada.secciones.some((seccion) => seccion.enlaces.some((enlace) => esRutaActiva(pathname, enlace)))
  }
  if (!entrada.rutasActivas) return estaBajo(pathname, entrada.a)
  return entrada.rutasActivas.some((ruta) => (ruta === entrada.a ? pathname === ruta : estaBajo(pathname, ruta)))
}

function estaBajo(pathname: string, ruta: string) {
  return pathname === ruta || pathname.startsWith(`${ruta}/`)
}

/**
 * Desplazamiento horizontal que deja un panel de borde `izquierda`/`derecha` dentro de un viewport de
 * `anchoViewport`, con `margen` de aire. Si el panel es más ancho que el espacio disponible, gana el
 * borde izquierdo para que el primer encabezado siempre se lea.
 */
export function desplazamientoParaQuedarDentro(
  izquierda: number,
  derecha: number,
  anchoViewport: number,
  margen: number,
): number {
  if (derecha - izquierda > anchoViewport - 2 * margen) return margen - izquierda
  if (derecha > anchoViewport - margen) return anchoViewport - margen - derecha
  if (izquierda < margen) return margen - izquierda
  return 0
}
