import { useRef, type KeyboardEvent } from 'react'

export type PestanaDeTabs = {
  clave: string
  etiqueta: string
  /** Punto naranja: la pestaña tiene cambios sin guardar. */
  conCambios?: boolean
}

type Props = {
  pestanas: readonly PestanaDeTabs[]
  activa: string
  onCambiar: (clave: string) => void
  /** Nombre accesible de la lista de pestañas. */
  etiqueta: string
  /** Prefijo de los ids: el panel de cada pestaña usa `idDePanel(idBase, clave)`. */
  idBase: string
}

export function idDePestana(idBase: string, clave: string): string {
  return `${idBase}-pestana-${clave}`
}

export function idDePanel(idBase: string, clave: string): string {
  return `${idBase}-panel-${clave}`
}

/** Pestañas con el patrón `tablist`: una sola es tabulable y las flechas mueven la selección. */
export function Tabs({ pestanas, activa, onCambiar, etiqueta, idBase }: Props) {
  const refs = useRef(new Map<string, HTMLButtonElement>())

  function alTeclear(evento: KeyboardEvent<HTMLButtonElement>, indice: number) {
    let destino: number | null = null
    if (evento.key === 'ArrowRight') destino = (indice + 1) % pestanas.length
    else if (evento.key === 'ArrowLeft') destino = (indice - 1 + pestanas.length) % pestanas.length
    else if (evento.key === 'Home') destino = 0
    else if (evento.key === 'End') destino = pestanas.length - 1
    if (destino === null) return

    evento.preventDefault()
    const clave = pestanas[destino].clave
    onCambiar(clave)
    refs.current.get(clave)?.focus()
  }

  return (
    <div role="tablist" aria-label={etiqueta} className="ws-tabs">
      {pestanas.map((pestana, indice) => {
        const seleccionada = pestana.clave === activa
        return (
          <button
            key={pestana.clave}
            ref={(nodo) => {
              if (nodo) refs.current.set(pestana.clave, nodo)
              else refs.current.delete(pestana.clave)
            }}
            type="button"
            role="tab"
            id={idDePestana(idBase, pestana.clave)}
            aria-selected={seleccionada}
            aria-controls={idDePanel(idBase, pestana.clave)}
            tabIndex={seleccionada ? 0 : -1}
            className="ws-tab"
            onClick={() => onCambiar(pestana.clave)}
            onKeyDown={(e) => alTeclear(e, indice)}
          >
            {pestana.etiqueta}
            {pestana.conCambios === true && <span className="ws-tab-punto" role="img" aria-label="con cambios" />}
          </button>
        )
      })}
    </div>
  )
}
