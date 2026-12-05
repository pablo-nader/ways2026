import type { DireccionDeOrden } from './ordenamiento'

type Props = {
  /** `null` dibuja el indicador neutro de columna ordenable sin orden activo. */
  direccion: DireccionDeOrden | null
}

const TRAZOS: Record<DireccionDeOrden, string[]> = {
  ascendente: ['M12 19V5', 'M6 11l6-6 6 6'],
  descendente: ['M12 5v14', 'M6 13l6 6 6-6'],
}

/** Indicador de orden de columna; decorativo, el estado se anuncia con `aria-sort` o con texto oculto. */
export function IconoDeOrden({ direccion }: Props) {
  return (
    <svg
      aria-hidden="true"
      data-orden={direccion ?? 'ninguno'}
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={direccion ? 2.4 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={direccion ? { flexShrink: 0 } : { flexShrink: 0, opacity: 0.45 }}
    >
      {direccion ? TRAZOS[direccion].map((d) => <path key={d} d={d} />) : <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />}
    </svg>
  )
}
