import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import type { CSSProperties, FocusEvent, KeyboardEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { desplazamientoParaQuedarDentro, esRutaActiva } from './menu'
import type { GrupoDeMenu } from './menu'

type Props = {
  grupo: GrupoDeMenu
  abierto: boolean
  activo: boolean
  alAlternar: () => void
  alCerrar: () => void
  /** Se llama al elegir un ítem, también cuando la ruta ya era la activa. */
  alElegir?: () => void
}

const MAXIMO_DE_COLUMNAS = 4
const ENLACES_PARA_DOS_COLUMNAS = 8
const MARGEN_DEL_VIEWPORT = 8

/** Una columna por sección; una única sección larga se parte en dos. */
function columnasDe(grupo: GrupoDeMenu): number {
  if (grupo.secciones.length > 1) return Math.min(grupo.secciones.length, MAXIMO_DE_COLUMNAS)
  return (grupo.secciones[0]?.enlaces.length ?? 0) > ENLACES_PARA_DOS_COLUMNAS ? 2 : 1
}

function enlacesDe(item: HTMLLIElement | null): HTMLAnchorElement[] {
  return Array.from(item?.querySelectorAll<HTMLAnchorElement>('a.dropdown-item') ?? [])
}

function destinoDe(tecla: string, actual: number, cantidad: number): number | null {
  switch (tecla) {
    case 'ArrowDown':
      return (actual + 1) % cantidad
    case 'ArrowUp':
      return (actual - 1 + cantidad) % cantidad
    case 'Home':
      return 0
    case 'End':
      return cantidad - 1
    default:
      return null
  }
}

/**
 * Patrón WAI-ARIA de navegación con disclosure: un botón que muestra u oculta una lista de links
 * comunes, sin `role="menu"`. La `<ul>` se renderiza siempre y se oculta con `hidden`, que es lo
 * que hace coincidir producción (Bootstrap) y jsdom sin depender de ninguna hoja de estilos.
 */
export function MenuDesplegable({ grupo, abierto, activo, alAlternar, alCerrar, alElegir }: Props) {
  const idMenu = useId()
  const { pathname } = useLocation()
  const itemRef = useRef<HTMLLIElement>(null)
  const botonRef = useRef<HTMLButtonElement>(null)
  const listaRef = useRef<HTMLUListElement>(null)
  const enfocarPrimeroAlAbrirRef = useRef(false)

  useEffect(() => {
    if (!abierto) return
    function alPresionarAfuera(evento: PointerEvent) {
      if (evento.target instanceof Node && !itemRef.current?.contains(evento.target)) alCerrar()
    }
    document.addEventListener('pointerdown', alPresionarAfuera)
    return () => document.removeEventListener('pointerdown', alPresionarAfuera)
  }, [abierto, alCerrar])

  // El panel nace alineado al disparador; si desborda el viewport se corre lo justo, también al redimensionar.
  useLayoutEffect(() => {
    const lista = listaRef.current
    if (!abierto || !lista) return
    function ajustar() {
      if (!lista) return
      lista.style.setProperty('--ways-menu-desplazamiento', '0px')
      const { left, right, width } = lista.getBoundingClientRect()
      if (width === 0) return
      const desplazamiento = desplazamientoParaQuedarDentro(
        left,
        right,
        document.documentElement.clientWidth,
        MARGEN_DEL_VIEWPORT,
      )
      lista.style.setProperty('--ways-menu-desplazamiento', `${desplazamiento}px`)
    }
    ajustar()
    window.addEventListener('resize', ajustar)
    return () => window.removeEventListener('resize', ajustar)
  }, [abierto])

  // Los ítems recién son enfocables cuando el commit que abre la lista les quitó `hidden`.
  useEffect(() => {
    if (abierto && enfocarPrimeroAlAbrirRef.current) {
      enfocarPrimeroAlAbrirRef.current = false
      enlacesDe(itemRef.current)[0]?.focus()
    }
  }, [abierto])

  function alTeclear(evento: KeyboardEvent<HTMLLIElement>) {
    if (evento.key === 'Escape') {
      if (!abierto) return
      evento.preventDefault()
      alCerrar()
      botonRef.current?.focus()
      return
    }
    const items = enlacesDe(itemRef.current)
    if (evento.target === botonRef.current) {
      if (evento.key !== 'ArrowDown') return
      evento.preventDefault()
      if (abierto) {
        items[0]?.focus()
      } else {
        enfocarPrimeroAlAbrirRef.current = true
        alAlternar()
      }
      return
    }
    const actual = items.indexOf(evento.target as HTMLAnchorElement)
    if (actual === -1) return
    const destino = destinoDe(evento.key, actual, items.length)
    if (destino === null) return
    evento.preventDefault()
    items[destino]?.focus()
  }

  function alPerderFoco(evento: FocusEvent<HTMLLIElement>) {
    if (abierto && !evento.currentTarget.contains(evento.relatedTarget)) alCerrar()
  }

  return (
    <li ref={itemRef} className="nav-item dropdown" onKeyDown={alTeclear} onBlur={alPerderFoco}>
      <button
        ref={botonRef}
        type="button"
        className={`nav-link dropdown-toggle${activo ? ' active' : ''}`}
        aria-expanded={abierto}
        aria-controls={idMenu}
        onClick={alAlternar}
      >
        {grupo.etiqueta}
      </button>
      <ul
        id={idMenu}
        ref={listaRef}
        className={abierto ? 'dropdown-menu ways-menu show' : 'dropdown-menu ways-menu'}
        style={{ '--ways-menu-columnas': columnasDe(grupo) } as CSSProperties}
        hidden={!abierto}
      >
        {grupo.secciones.map((seccion, indice) => (
          <li key={indice} className="ways-menu-seccion">
            {seccion.titulo && <h6 className="dropdown-header">{seccion.titulo}</h6>}
            <ul className="list-unstyled m-0">
              {seccion.enlaces.map((enlace) => {
                const enlaceActivo = esRutaActiva(pathname, enlace)
                return (
                  <li key={enlace.a}>
                    <Link
                      className={`dropdown-item${enlaceActivo ? ' active' : ''}`}
                      aria-current={enlaceActivo ? 'page' : undefined}
                      to={enlace.a}
                      onClick={() => {
                        alCerrar()
                        alElegir?.()
                      }}
                    >
                      {enlace.etiqueta}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </li>
        ))}
      </ul>
    </li>
  )
}
