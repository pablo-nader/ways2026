import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { PuntoVentaListado } from '../api/tipos'
import { colorDePuntoVenta } from '../puntoVenta/colorDePuntoVenta'
import { toast } from '../toasts/toasts'

type Props = {
  puntoVenta: PuntoVentaListado
  puntosVenta: PuntoVentaListado[]
  alElegir: (id: number) => void
}

function Punto({ puntoVenta, puntosVenta }: Pick<Props, 'puntoVenta' | 'puntosVenta'>) {
  return (
    <span
      aria-hidden="true"
      className={`ws-pv-punto ${colorDePuntoVenta(puntoVenta, puntosVenta)}`}
    />
  )
}

/**
 * Selector del punto de venta de la barra del back-office. Con uno solo es un texto; con varios,
 * un botón que despliega la lista y cambia la selección en el momento, sin pantalla intermedia.
 */
export function SelectorDePuntoDeVenta({ puntoVenta, puntosVenta, alElegir }: Props) {
  const idLista = useId()
  const [abierto, setAbierto] = useState(false)
  const raizRef = useRef<HTMLDivElement>(null)
  const botonRef = useRef<HTMLButtonElement>(null)
  const opcionesRef = useRef<(HTMLButtonElement | null)[]>([])

  useEffect(() => {
    if (!abierto) return
    function alPresionarAfuera(evento: PointerEvent) {
      if (evento.target instanceof Node && !raizRef.current?.contains(evento.target)) setAbierto(false)
    }
    document.addEventListener('pointerdown', alPresionarAfuera)
    return () => document.removeEventListener('pointerdown', alPresionarAfuera)
  }, [abierto])

  // Las opciones recién existen cuando el commit que abre la lista las monta.
  useEffect(() => {
    if (!abierto) return
    const indice = puntosVenta.findIndex((p) => p.id === puntoVenta.id)
    opcionesRef.current[Math.max(indice, 0)]?.focus()
  }, [abierto, puntosVenta, puntoVenta.id])

  if (puntosVenta.length <= 1) {
    return (
      <span className="ws-pv-texto">
        <Punto puntoVenta={puntoVenta} puntosVenta={puntosVenta} />
        {puntoVenta.nombre}
      </span>
    )
  }

  function elegir(elegido: PuntoVentaListado) {
    setAbierto(false)
    botonRef.current?.focus()
    if (elegido.id === puntoVenta.id) return
    alElegir(elegido.id)
    toast.exito(`Ahora estás en ${elegido.nombre}`)
  }

  function alTeclear(evento: KeyboardEvent<HTMLDivElement>) {
    if (evento.key === 'Escape') {
      if (!abierto) return
      evento.preventDefault()
      setAbierto(false)
      botonRef.current?.focus()
      return
    }
    if (!abierto) return

    const opciones = opcionesRef.current.filter((o): o is HTMLButtonElement => o !== null)
    const actual = opciones.indexOf(evento.target as HTMLButtonElement)
    if (actual === -1) return

    const destinos: Record<string, number> = {
      ArrowDown: (actual + 1) % opciones.length,
      ArrowUp: (actual - 1 + opciones.length) % opciones.length,
      Home: 0,
      End: opciones.length - 1,
    }
    const destino = destinos[evento.key]
    if (destino === undefined) return
    evento.preventDefault()
    opciones[destino]?.focus()
  }

  return (
    <div
      ref={raizRef}
      className="ws-pv"
      onKeyDown={alTeclear}
      onBlur={(evento) => {
        const destino = evento.relatedTarget
        if (destino instanceof Node && !raizRef.current?.contains(destino)) setAbierto(false)
      }}
    >
      <button
        ref={botonRef}
        type="button"
        className="ws-pv-pastilla"
        aria-haspopup="listbox"
        aria-expanded={abierto}
        aria-controls={idLista}
        aria-label={`Punto de venta actual: ${puntoVenta.nombre}. Cambiar`}
        onClick={() => setAbierto((previo) => !previo)}
      >
        <Punto puntoVenta={puntoVenta} puntosVenta={puntosVenta} />
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ws-pv-icono">
          <path d="M3 9l1.5-5h15L21 9" />
          <path d="M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0Z" />
          <path d="M5 13v7h14v-7" />
        </svg>
        {puntoVenta.nombre}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="ws-pv-chevron">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div id={idLista} role="listbox" aria-label="Elegir punto de venta" className="ws-pv-lista" hidden={!abierto}>
        {abierto &&
          puntosVenta.map((p, indice) => {
            const actual = p.id === puntoVenta.id
            return (
              <button
                key={p.id}
                ref={(elemento) => {
                  opcionesRef.current[indice] = elemento
                }}
                type="button"
                role="option"
                aria-selected={actual}
                className="ws-pv-opcion"
                onClick={() => elegir(p)}
              >
                <Punto puntoVenta={p} puntosVenta={puntosVenta} />
                <span className="ws-pv-opcion-texto">
                  <span className="ws-pv-opcion-nombre">{p.nombre}</span>
                  {p.domicilio && <span className="ws-pv-opcion-domicilio">{p.domicilio}</span>}
                </span>
                {actual && (
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="ws-pv-tilde">
                    <path d="M5 12l5 5L20 7" />
                  </svg>
                )}
              </button>
            )
          })}
      </div>
    </div>
  )
}
