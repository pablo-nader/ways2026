import type { ReactNode } from 'react'
import { IconoDeOrden } from './IconoDeOrden'
import type { EstadoDeOrden } from './ordenamiento'

type Props = {
  /** Clave de la columna en el mapa de `useOrdenamiento`. */
  columna: string
  orden: EstadoDeOrden
  onAlternar: (columna: string) => void
  /** Clases del `<th>` (por ejemplo `text-end` en las columnas numéricas). */
  className?: string
  children: ReactNode
}

const ARIA_SORT = { ascendente: 'ascending', descendente: 'descending' } as const

/** Encabezado de columna que ordena al activarlo; reemplaza a un `<th>` dentro de un `<thead>` de Bootstrap. */
export function EncabezadoOrdenable({ columna, orden, onAlternar, className, children }: Props) {
  const direccion = orden?.columna === columna ? orden.direccion : null

  return (
    <th scope="col" className={className} aria-sort={direccion ? ARIA_SORT[direccion] : 'none'}>
      <button
        type="button"
        className="btn btn-link p-0 border-0 text-reset text-decoration-none fw-bold text-nowrap d-inline-flex align-items-center"
        style={{ gap: 4 }}
        onClick={() => onAlternar(columna)}
      >
        {children}
        <IconoDeOrden direccion={direccion} />
      </button>
    </th>
  )
}
