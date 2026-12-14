import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { ErrorApi } from '../../../api/cliente'
import type { CandidatoAComponente } from '../../../api/composicion'
import { formatearImporte } from '../../../formato/importes'
import { formatearCantidad, unidadCorta } from './modeloDeComposicion'

const ESPERA_DE_TIPEO_MS = 250

type Props = {
  buscar: (texto: string) => Promise<CandidatoAComponente[]>
  /** Ids de los componentes que ya están en la receta. */
  agregados: ReadonlySet<number>
  alAgregar: (candidato: CandidatoAComponente) => void
  bloqueado: boolean
}

type Resultado = { texto: string; candidatos: CandidatoAComponente[]; error: string }

/** Combobox de componentes: se abre al enfocar, los ya agregados van al final sin poder elegirse, flechas y Enter eligen y
 * Escape cierra. Cada consulta lleva generación: una respuesta superada no se aplica. */
export function BuscadorDeComponentes({ buscar, agregados, alAgregar, bloqueado }: Props) {
  const idLista = useId()
  const [texto, setTexto] = useState('')
  const [abierto, setAbierto] = useState(false)
  const [posicion, setPosicion] = useState(0)
  const [resultado, setResultado] = useState<Resultado | null>(null)
  const generacionRef = useRef(0)
  const buscarRef = useRef(buscar)
  buscarRef.current = buscar
  const visible = abierto && !bloqueado
  const buscado = texto.trim()

  useEffect(() => {
    const generacion = (generacionRef.current += 1)
    if (!visible) return
    const temporizador = setTimeout(() => {
      buscarRef.current(buscado).then(
        (candidatos) => {
          if (generacionRef.current === generacion) setResultado({ texto: buscado, candidatos, error: '' })
        },
        (e: unknown) => {
          if (generacionRef.current !== generacion) return
          setResultado({ texto: buscado, candidatos: [], error: e instanceof ErrorApi ? e.message : 'No se pudo buscar.' })
        },
      )
    }, ESPERA_DE_TIPEO_MS)
    return () => {
      clearTimeout(temporizador)
      generacionRef.current += 1
    }
  }, [buscado, visible])

  const vigente = resultado !== null && resultado.texto === buscado ? resultado : null
  const candidatos = vigente?.candidatos ?? []
  const libres = candidatos.filter((c) => !agregados.has(c.idArticulo))
  const ordenados = [...libres, ...candidatos.filter((c) => agregados.has(c.idArticulo))]
  const activo = libres[Math.min(posicion, libres.length - 1)] ?? null
  const desplegado = visible && vigente !== null
  const idDeOpcion = (c: CandidatoAComponente) => `${idLista}-${c.idArticulo}`
  const idActivo = desplegado && activo !== null ? idDeOpcion(activo) : null

  useEffect(() => {
    // jsdom no implementa scrollIntoView.
    if (idActivo !== null) document.getElementById(idActivo)?.scrollIntoView?.({ block: 'nearest' })
  }, [idActivo])

  function agregar(candidato: CandidatoAComponente) {
    if (agregados.has(candidato.idArticulo)) return
    alAgregar(candidato)
    setTexto('')
    setPosicion(0)
  }

  function alTeclear(evento: KeyboardEvent<HTMLInputElement>) {
    if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
      evento.preventDefault()
      setAbierto(true)
      const paso = evento.key === 'ArrowDown' ? 1 : -1
      setPosicion((p) => Math.max(0, Math.min(libres.length - 1, p + paso)))
    } else if (evento.key === 'Enter') {
      evento.preventDefault()
      if (visible && activo !== null) agregar(activo)
    } else if (evento.key === 'Escape' && visible) {
      // Marcado como atendido: el modal no se cierra con este Escape.
      evento.preventDefault()
      evento.stopPropagation()
      setAbierto(false)
    }
  }

  return (
    <div className="ws-comp-buscador">
      <input
        type="search"
        role="combobox"
        className="form-control"
        placeholder="Agregar componente por nombre o código"
        aria-label="Agregar componente"
        aria-autocomplete="list"
        aria-expanded={desplegado}
        aria-controls={desplegado ? idLista : undefined}
        aria-activedescendant={idActivo ?? undefined}
        autoComplete="off"
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value)
          setPosicion(0)
          setAbierto(true)
        }}
        onFocus={() => setAbierto(true)}
        onClick={() => setAbierto(true)}
        onBlur={() => setAbierto(false)}
        onKeyDown={alTeclear}
      />
      {desplegado && (
        <div className="ws-comp-resultados" onMouseDown={(e) => e.preventDefault()}>
          <ul id={idLista} role="listbox" aria-label="Componentes encontrados">
            {ordenados.map((c) => {
              const agregado = agregados.has(c.idArticulo)
              return (
                <li
                  key={c.idArticulo}
                  id={idDeOpcion(c)}
                  role="option"
                  className="ws-comp-opcion"
                  aria-selected={activo?.idArticulo === c.idArticulo}
                  aria-disabled={agregado || undefined}
                  onClick={() => agregar(c)}
                >
                  <span className="ws-comp-opcion-columna">
                    <span className="fw-semibold">{c.nombre}</span>
                    <span className="ws-comp-opcion-dato">{c.codigoInterno}</span>
                  </span>
                  <span className="ws-comp-opcion-columna ws-comp-opcion-cifras">
                    <span>
                      {agregado ? 'Ya agregado' : `${formatearImporte(c.costoUnitario, { simbolo: true })} / ${unidadCorta(c.unidadVenta)}`}
                    </span>
                    <span className="ws-comp-opcion-dato">
                      {c.stock === null ? 'Stock —' : `Stock ${formatearCantidad(c.stock, c.unidadVenta)} ${unidadCorta(c.unidadVenta)}`}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
          {ordenados.length === 0 && (
            <div role="status" className="ws-comp-vacio">
              {vigente.error || 'Sin resultados'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
