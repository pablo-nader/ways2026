import type { ComponentProps, ReactNode } from 'react'
import { Link, type LinkProps } from 'react-router'

export type IconoDeAccion =
  | 'eliminar'
  | 'anular'
  | 'prohibir'
  | 'sinCosto'
  | 'editar'
  | 'duplicar'
  | 'agregar'
  | 'ajuste'
  | 'cerrar'
  | 'actualizar'
  | 'detalle'
  | 'imprimir'
  | 'limpiar'
  | 'aplicar'
  | 'sinAplicar'
  | 'compras'
  | 'desaplicar'
  | 'pagar'
  | 'verPagos'
  | 'asistente'
  | 'reactivar'
  | 'recepcion'
  | 'repetir'
  | 'reloj'
  | 'recurrente'
  | 'cuentaCorriente'
  | 'calendario'
  | 'listo'

const ETIQUETA_POR_DEFECTO: Record<IconoDeAccion, string> = {
  eliminar: 'Eliminar',
  anular: 'Anular',
  prohibir: 'Anular',
  sinCosto: 'No actualiza el costo',
  editar: 'Editar',
  duplicar: 'Duplicar',
  agregar: 'Agregar',
  ajuste: 'Ajuste manual',
  cerrar: 'Cerrar',
  actualizar: 'Actualizar',
  detalle: 'Detalle',
  imprimir: 'Imprimir',
  limpiar: 'Limpiar filtros',
  aplicar: 'Aplicar',
  sinAplicar: 'Sin aplicar',
  compras: 'Ver compras',
  desaplicar: 'Quitar',
  pagar: 'Pagar',
  verPagos: 'Ver pagos',
  asistente: 'Cargada por el asistente',
  reactivar: 'Reactivar',
  recepcion: 'Registrar recepción',
  repetir: 'Volver a pedir faltantes',
  reloj: 'Atrasada',
  recurrente: 'Recurrente',
  cuentaCorriente: 'Cuenta corriente',
  calendario: 'Calendario',
  listo: 'Listo',
}

const VARIANTE: Record<IconoDeAccion, string> = {
  eliminar: 'btn-outline-danger',
  anular: 'btn-outline-danger',
  prohibir: 'btn-outline-danger',
  sinCosto: 'btn-outline-secondary',
  editar: 'btn-outline-primary',
  duplicar: 'btn-outline-secondary',
  agregar: 'btn-primary',
  ajuste: 'btn-outline-secondary',
  cerrar: 'btn-outline-secondary',
  actualizar: 'btn-outline-secondary',
  detalle: 'btn-outline-secondary',
  imprimir: 'btn-outline-secondary',
  limpiar: 'btn-outline-secondary',
  aplicar: 'btn-outline-secondary',
  sinAplicar: 'btn-outline-secondary',
  compras: 'btn-outline-secondary',
  desaplicar: 'btn-outline-secondary',
  pagar: 'btn-outline-secondary',
  verPagos: 'btn-outline-secondary',
  asistente: 'btn-outline-secondary',
  reactivar: 'btn-outline-success',
  recepcion: 'btn-outline-primary',
  repetir: 'btn-outline-secondary',
  reloj: 'btn-outline-danger',
  recurrente: 'btn-outline-secondary',
  cuentaCorriente: 'btn-outline-secondary',
  calendario: 'btn-outline-secondary',
  listo: 'btn-outline-success',
}

const PAPELERA = (
  <>
    <path d="M4 7h16" />
    <path d="M10 11v6" />
    <path d="M14 11v6" />
    <path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12" />
    <path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
  </>
)

const TRAZADOS: Record<IconoDeAccion, ReactNode> = {
  recepcion: (
    <>
      <path d="M21 8l-9-5-9 5v8l9 5 9-5Z" />
      <path d="M3 8l9 5 9-5" />
      <path d="M12 13v8" />
    </>
  ),
  repetir: (
    <>
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a3 3 0 0 1 3-3h15" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v2a3 3 0 0 1-3 3H3" />
    </>
  ),
  reloj: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  recurrente: (
    <>
      <path d="M20 11a8 8 0 0 0-14.9-3" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.9 3" />
      <path d="M20 20v-4h-4" />
      <circle cx="12" cy="12" r="1.5" />
    </>
  ),
  cuentaCorriente: (
    <>
      <path d="M4 4h12a4 4 0 0 1 4 4v12H8a4 4 0 0 1-4-4Z" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </>
  ),
  calendario: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  listo: <path d="M5 12l5 5L20 7" />,
  reactivar: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </>
  ),
  eliminar: PAPELERA,
  anular: PAPELERA,
  sinCosto: (
    <>
      <path d="M12 3v18" />
      <path d="M16 7.5C16 6 14.2 5 12 5S8 6 8 8s2 3 4 3.5 4 1.5 4 3.5-1.8 3-4 3-4-1-4-2.5" />
      <path d="M4 4l16 16" />
    </>
  ),
  prohibir: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M5.6 5.6l12.8 12.8" />
    </>
  ),
  editar: (
    <>
      <path d="M4 20h4L18.5 9.5a2.828 2.828 0 1 0-4-4L4 16v4" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
  duplicar: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  agregar: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  ajuste: (
    <>
      <path d="M19 5L5 19" />
      <circle cx="7" cy="7" r="2" />
      <circle cx="17" cy="17" r="2" />
    </>
  ),
  cerrar: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </>
  ),
  actualizar: (
    <>
      <path d="M20 11a8 8 0 0 0-14.9-3" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.9 3" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  detalle: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  imprimir: (
    <>
      <path d="M6 9V3h12v6" />
      <path d="M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2" />
      <rect x="6" y="14" width="12" height="7" />
    </>
  ),
  limpiar: (
    <>
      <path d="M3 4h18l-7 8v6l-4 2v-8L3 4z" />
      <path d="M4 20L20 4" />
    </>
  ),
  aplicar: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </>
  ),
  sinAplicar: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
      <path d="M3 3l18 18" />
    </>
  ),
  pagar: (
    <>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M6 10v4M18 10v4" />
    </>
  ),
  desaplicar: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
      <path d="M3 3l18 18" />
    </>
  ),
  compras: (
    <>
      <path d="M6 2h9l5 5v15H6Z" />
      <path d="M14 2v6h6" />
      <path d="M9 13h7M9 17h5" />
    </>
  ),
  verPagos: (
    <>
      <path d="M6 2h9l5 5v15H6Z" />
      <path d="M14 2v6h6" />
      <path d="M9 13h7M9 17h5" />
    </>
  ),
  asistente: (
    <>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z" />
    </>
  ),
}

/** El mismo trazado de los botones de ícono, para los botones que además llevan texto visible. */
export function Icono({ icono }: { icono: IconoDeAccion }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {TRAZADOS[icono]}
    </svg>
  )
}

function clases(icono: IconoDeAccion, className: string | undefined) {
  return ['btn', 'btn-sm', VARIANTE[icono], 'btn-icono', className].filter(Boolean).join(' ')
}

type PropsBase = {
  icono: IconoDeAccion
  /** Nombre accesible. Por defecto "Eliminar" / "Editar" / "Agregar"; usar uno específico por fila
   * ("Eliminar {nombre}") cuando varias filas comparten la misma acción. */
  etiqueta?: string
}

export type PropsBotonIcono = PropsBase &
  Omit<ComponentProps<'button'>, 'children' | 'aria-label'> & {
    /** Hay una operación en curso: marca `aria-busy`, y solo el ícono de actualizar gira. El nombre y el
     * tooltip no cambian, así que quien usa lector de pantalla no ve un botón que se renombra a mitad de camino. */
    ocupado?: boolean
  }

/** Botón de acción de fila/listado que muestra solo un ícono. `title` queda como tooltip nativo y
 * puede sobrescribirse (p. ej. para explicar por qué la acción está deshabilitada). */
export function BotonIcono({ icono, etiqueta, className, title, type = 'button', ocupado = false, ...resto }: PropsBotonIcono) {
  const nombre = etiqueta ?? ETIQUETA_POR_DEFECTO[icono]
  return (
    <button
      {...resto}
      type={type}
      className={clases(icono, ocupado && icono === 'actualizar' ? [className, 'btn-icono-ocupado'].filter(Boolean).join(' ') : className)}
      aria-label={nombre}
      aria-busy={ocupado || undefined}
      title={title ?? ETIQUETA_POR_DEFECTO[icono]}
    >
      <Icono icono={icono} />
    </button>
  )
}

export type PropsEnlaceIcono = PropsBase & Omit<LinkProps, 'children' | 'aria-label'>

/** Misma apariencia que `BotonIcono`, pero como `<Link>` real (navegación a una URL). */
export function EnlaceIcono({ icono, etiqueta, className, title, ...resto }: PropsEnlaceIcono) {
  const nombre = etiqueta ?? ETIQUETA_POR_DEFECTO[icono]
  return (
    <Link {...resto} className={clases(icono, className)} aria-label={nombre} title={title ?? ETIQUETA_POR_DEFECTO[icono]}>
      <Icono icono={icono} />
    </Link>
  )
}
