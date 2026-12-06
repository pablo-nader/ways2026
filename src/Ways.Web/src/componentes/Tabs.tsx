import { useRef, type KeyboardEvent } from 'react'
import { idDePanel, idDePestana } from './idsDeTabs'

export type PestanaDeTabs = {
  clave: string
  etiqueta: string
  /** Punto naranja: la pestaña tiene cambios sin guardar. */
  conCambios?: boolean
  /** Cantidad que acompaña a la etiqueta (códigos, ofertas, miembros); ausente no muestra nada. */
  cuenta?: number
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
            aria-controls={seleccionada ? idDePanel(idBase, pestana.clave) : undefined}
            tabIndex={seleccionada ? 0 : -1}
            className="ws-tab"
            onClick={() => onCambiar(pestana.clave)}
            onKeyDown={(e) => alTeclear(e, indice)}
          >
            {pestana.etiqueta}
            {pestana.cuenta !== undefined && <span className="ws-tab-cuenta">{pestana.cuenta}</span>}
            {pestana.conCambios === true && <span className="ws-tab-punto" role="img" aria-label="con cambios" />}
          </button>
        )
      })}
    </div>
  )
}
