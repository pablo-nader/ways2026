import { useRef, useState } from 'react'
import { ErrorApi } from '../../../api/cliente'
import { Modal } from '../../../componentes/Modal'

type Props<T> = {
  titulo: string
  /** Sin especificar, solo se pide el nombre. */
  abreviatura?: 'opcional' | 'requerida'
  /** Lo ya cargado: un nombre repetido y activo, sin otra abreviatura tipeada, se elige en vez de crearse de nuevo. */
  existentes: readonly T[]
  crear: (nombre: string, abreviatura: string) => Promise<T>
  onCreado: (creado: T) => void
  onElegido: (existente: T) => void
  onCancelar: () => void
}

export function AltaRapidaDeNombre<T extends { id: number; nombre: string; activo: boolean; abreviatura?: string | null }>({
  titulo,
  abreviatura,
  existentes,
  crear,
  onCreado,
  onElegido,
  onCancelar,
}: Props<T>) {
  const [nombre, setNombre] = useState('')
  const [abreviada, setAbreviada] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const bloqueadoRef = useRef(false)

  async function guardar(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    // El modal es un portal, pero en el árbol de React cuelga del formulario del artículo: sin esto el submit también lo guarda.
    evento.stopPropagation()
    if (bloqueadoRef.current) return
    const limpio = nombre.trim()
    if (limpio === '' || (abreviatura === 'requerida' && abreviada.trim() === '')) return
    const igual = (a: string, b: string) => a.trim().toLocaleLowerCase('es') === b.trim().toLocaleLowerCase('es')
    // Uno inactivo o con otra abreviatura no es lo pedido: se intenta crear y el servidor rechaza el nombre repetido.
    const existente = existentes.find(
      (e) => e.activo && igual(e.nombre, limpio) && (abreviada.trim() === '' || igual(e.abreviatura ?? '', abreviada)),
    )
    if (existente !== undefined) {
      onElegido(existente)
      return
    }
    bloqueadoRef.current = true
    setGuardando(true)
    setError('')
    try {
      onCreado(await crear(limpio, abreviada.trim()))
    } catch (e) {
      setError(e instanceof ErrorApi ? e.message : 'No se pudo crear.')
    } finally {
      bloqueadoRef.current = false
      setGuardando(false)
    }
  }

  return (
    <Modal titulo={titulo} ocupado={guardando} onCerrar={onCancelar}>
      <form onSubmit={guardar}>
        {error && (
          <div className="alert alert-danger py-1 px-2 small" role="alert">
            {error}
          </div>
        )}
        <div className="mb-3">
          <label className="form-label" htmlFor="alta-rapida-nombre">
            Nombre
          </label>
          <input
            id="alta-rapida-nombre"
            className="form-control"
            maxLength={150}
            value={nombre}
            disabled={guardando}
            onChange={(e) => setNombre(e.target.value)}
            autoFocus
            required
          />
        </div>
        {abreviatura !== undefined && (
          <div className="mb-3">
            <label className="form-label" htmlFor="alta-rapida-abreviatura">
              Abreviatura
            </label>
            <input
              id="alta-rapida-abreviatura"
              className="form-control"
              maxLength={20}
              value={abreviada}
              disabled={guardando}
              onChange={(e) => setAbreviada(e.target.value)}
              required={abreviatura === 'requerida'}
            />
          </div>
        )}
        <div className="d-flex gap-2 justify-content-end">
          <button type="button" className="btn btn-outline-secondary" onClick={onCancelar} disabled={guardando}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-success" disabled={guardando}>
            {guardando ? 'Creando…' : 'Crear'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
