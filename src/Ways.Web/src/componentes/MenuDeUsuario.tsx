import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { UsuarioAutenticado } from '../api/tipos'
import { useTema } from '../tema/useTema'
import { ModalCambiarContrasena } from './ModalCambiarContrasena'
import { ModalMiPerfil } from './ModalMiPerfil'

type Props = {
  usuario: UsuarioAutenticado
  alSalir: () => void
  /** Texto del ítem de salida; el back-office usa "Salir". */
  etiquetaSalir?: string
  /** La salida está en curso: el ítem queda deshabilitado. */
  saliendo?: boolean
}

type ModalAbierto = 'perfil' | 'contrasena' | null

const ATRIBUTOS_ICONO = {
  'aria-hidden': true,
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

/**
 * Menú del usuario en sesión: perfil, contraseña, tema y salida. Mismo patrón de teclado y foco que el
 * selector de punto de venta; los modales se abren con el foco puesto en el disparador para que
 * vuelva a él al cerrarse.
 */
export function MenuDeUsuario({ usuario, alSalir, etiquetaSalir = 'Salir', saliendo = false }: Props) {
  const idMenu = useId()
  const [abierto, setAbierto] = useState(false)
  const [modal, setModal] = useState<ModalAbierto>(null)
  const [tema, , elegirTema] = useTema()
  const raizRef = useRef<HTMLDivElement>(null)
  const botonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!abierto) return
    function alPresionarAfuera(evento: PointerEvent) {
      if (evento.target instanceof Node && !raizRef.current?.contains(evento.target)) setAbierto(false)
    }
    document.addEventListener('pointerdown', alPresionarAfuera)
    return () => document.removeEventListener('pointerdown', alPresionarAfuera)
  }, [abierto])

  // Los elementos recién existen cuando el commit que abre el menú los monta.
  useEffect(() => {
    if (!abierto) return
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [abierto])

  function abrirModal(destino: Exclude<ModalAbierto, null>) {
    setAbierto(false)
    botonRef.current?.focus()
    setModal(destino)
  }

  function alTeclear(evento: KeyboardEvent<HTMLDivElement>) {
    if (!abierto) return
    if (evento.key === 'Escape') {
      evento.preventDefault()
      setAbierto(false)
      botonRef.current?.focus()
      return
    }

    const controles = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    const actual = controles.indexOf(evento.target as HTMLButtonElement)
    if (actual === -1) return

    const destinos: Record<string, number> = {
      ArrowDown: (actual + 1) % controles.length,
      ArrowUp: (actual - 1 + controles.length) % controles.length,
      Home: 0,
      End: controles.length - 1,
    }
    const destino = destinos[evento.key]
    if (destino === undefined) return
    evento.preventDefault()
    controles[destino]?.focus()
  }

  return (
    <div
      ref={raizRef}
      className="ws-usuario"
      onKeyDown={alTeclear}
      onBlur={(evento) => {
        const destino = evento.relatedTarget
        if (destino instanceof Node && !raizRef.current?.contains(destino)) setAbierto(false)
      }}
    >
      <button
        ref={botonRef}
        type="button"
        className="ws-usuario-pastilla"
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-controls={abierto ? idMenu : undefined}
        aria-label={`Menú de ${usuario.usuario}`}
        onClick={() => setAbierto((previo) => !previo)}
      >
        {usuario.usuario}
        <svg {...ATRIBUTOS_ICONO} strokeWidth={2.4} width={14} height={14} className="ws-usuario-chevron">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {abierto && (
        <div id={idMenu} ref={menuRef} role="menu" aria-label="Usuario" className="ws-usuario-menu">
          <div className="ws-usuario-cabecera">
            <span className="ws-usuario-nombre">{usuario.usuario}</span>
            <span className="ws-usuario-rol">{usuario.rol}</span>
          </div>
          <div className="ws-usuario-separador" role="separator" />
          <button type="button" role="menuitem" className="ws-usuario-item" onClick={() => abrirModal('perfil')}>
            <svg {...ATRIBUTOS_ICONO} className="ws-usuario-icono">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8" />
            </svg>
            Mi perfil
          </button>
          <button type="button" role="menuitem" className="ws-usuario-item" onClick={() => abrirModal('contrasena')}>
            <svg {...ATRIBUTOS_ICONO} className="ws-usuario-icono">
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            Cambiar contraseña
          </button>
          <div className="ws-usuario-tema">
            <span className="ws-usuario-tema-titulo">Tema</span>
            <div role="group" aria-label="Tema" className="ws-usuario-seg">
              <button type="button" className="ws-usuario-opcion" aria-pressed={tema === 'claro'} onClick={() => elegirTema('claro')}>
                Claro
              </button>
              <button type="button" className="ws-usuario-opcion" aria-pressed={tema === 'oscuro'} onClick={() => elegirTema('oscuro')}>
                Oscuro
              </button>
            </div>
          </div>
          <div className="ws-usuario-separador" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="ws-usuario-item ws-usuario-salir"
            disabled={saliendo}
            onClick={() => {
              setAbierto(false)
              alSalir()
            }}
          >
            <svg {...ATRIBUTOS_ICONO}>
              <path d="M15 4h4v16h-4" />
              <path d="M10 8l-4 4 4 4M6 12h10" />
            </svg>
            {etiquetaSalir}
          </button>
        </div>
      )}

      {modal === 'perfil' && (
        <ModalMiPerfil
          focoDeReserva={botonRef}
          alCerrar={() => setModal(null)}
          alCambiarContrasena={() => setModal('contrasena')}
        />
      )}
      {modal === 'contrasena' && <ModalCambiarContrasena focoDeReserva={botonRef} alCerrar={() => setModal(null)} />}
    </div>
  )
}
