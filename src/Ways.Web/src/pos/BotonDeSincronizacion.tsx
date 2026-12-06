import type { EstadoDeSincronizacion } from './estadoDeSincronizacion'

type Props = {
  estado: EstadoDeSincronizacion
  sincronizando: boolean
  deshabilitado: boolean
  alSincronizar: () => void
}

/** Botón único del header: muestra el estado de la sincronización y la dispara al hacer click. */
export function BotonDeSincronizacion({ estado, sincronizando, deshabilitado, alSincronizar }: Props) {
  const descripcion = sincronizando ? 'Sincronizando…' : estado.descripcion
  const inactivo = deshabilitado || sincronizando
  return (
    <button
      type="button"
      className={`ws-pos-sync ws-pos-sync--${estado.tipo}${sincronizando ? ' ws-pos-sync--girando' : ''}`}
      title={descripcion}
      aria-label={sincronizando ? descripcion : `${descripcion}. Sincronizar ahora`}
      aria-busy={sincronizando}
      aria-disabled={inactivo}
      onClick={() => {
        if (!inactivo) alSincronizar()
      }}
    >
      {estado.tipo === 'offline' ? (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 2l20 20" />
          <path d="M5.8 5.8A7 7 0 0 0 7 19h10" />
          <path d="M10.7 5.1A7 7 0 0 1 18 11h.5a4.5 4.5 0 0 1 3 7.9" />
        </svg>
      ) : (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
          <path d="M3 21v-5h5" />
          <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      )}
      {estado.pendientes > 0 && (
        <span className="ws-pos-sync__insignia" aria-hidden="true">
          {estado.pendientes}
        </span>
      )}
    </button>
  )
}
