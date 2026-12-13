import { useRef, type ReactNode } from 'react'
import { Icono } from '../../../componentes/BotonIcono'
import { IconoDeFamilia } from '../editor/EtiquetaDeCampo'

type Props = {
  id: string
  etiqueta: string
  valor: number | ''
  opciones: readonly { id: number; etiqueta: string }[]
  opcionVacia?: string
  etiquetaDeAlta: string
  onAlta: () => void
  onCambio: (valor: number | '') => void
  deshabilitado?: boolean
  /** El valor viene del artículo base: queda bloqueado y marcado. */
  deLaBase?: boolean
}

export function SelectConAlta({
  id,
  etiqueta,
  valor,
  opciones,
  opcionVacia = 'Sin especificar',
  etiquetaDeAlta,
  onAlta,
  onCambio,
  deshabilitado = false,
  deLaBase = false,
}: Props): ReactNode {
  const refSelect = useRef<HTMLSelectElement>(null)
  const bloqueado = deshabilitado || deLaBase

  return (
    <div>
      <label className="form-label" htmlFor={id}>
        {etiqueta}
      </label>
      {deLaBase && <IconoDeFamilia titulo="Del artículo base" />}
      <div className="input-group">
        <select
          id={id}
          ref={refSelect}
          className="form-select"
          value={valor}
          disabled={bloqueado}
          onChange={(e) => onCambio(e.target.value === '' ? '' : Number(e.target.value))}
        >
          <option value="">{opcionVacia}</option>
          {/* Un valor que el catálogo todavía no trae no puede mostrarse como vacío. */}
          {valor !== '' && !opciones.some((o) => o.id === valor) && <option value={valor}>…</option>}
          {opciones.map((o) => (
            <option key={o.id} value={o.id}>
              {o.etiqueta}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-outline-secondary"
          aria-label={etiquetaDeAlta}
          title={etiquetaDeAlta}
          disabled={bloqueado}
          onClick={() => {
            // El foco previo del modal que se abre es este select, así que ahí vuelve al cerrarse.
            refSelect.current?.focus()
            onAlta()
          }}
        >
          <Icono icono="agregar" />
        </button>
      </div>
    </div>
  )
}
