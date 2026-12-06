import { useMemo } from 'react'
import { Cargando } from '../../../componentes/Cargando'
import { Modal } from '../../../componentes/Modal'
import { VistaDePrevisualizacion } from '../../familias/VistaDePrevisualizacion'
import type { NombresDeCatalogo } from '../../familias/valoresCompartidos'
import { cantidadDeArticulos, previsualizacionDeUnionVigente } from '../familia'
import type { UnionAFamilia } from './useUnionAFamilia'

type Props = {
  union: UnionAFamilia
  articulo: { id: number; codigoInterno: string; nombre: string }
  nombresDeCatalogo: NombresDeCatalogo
  nombresDeListas: ReadonlyMap<number, string>
  /** Hay una escritura de familia en curso: la confirmación queda inerte. */
  escribiendo: boolean
  /** El artículo tiene cambios sin guardar: unirlo los descarta. */
  sinGuardar: boolean
  onUnir: () => void
  onCancelar: () => void
  onReintentar: () => void
}

/**
 * Lo que unir al artículo a la familia elegida reemplazaría, y la confirmación. Nada se escribe hasta "Unir", que solo se
 * ofrece con una previsualización vigente y sin problemas: es una foto, así que la unión real puede rechazar lo que acá salió bien.
 */
export function ModalDeUnionAFamilia({ union, articulo, nombresDeCatalogo, nombresDeListas, escribiendo, sinGuardar, onUnir, onCancelar, onReintentar }: Props) {
  const idElegida = union.elegida
  const articulos = useMemo(() => new Map([[articulo.id, articulo]]), [articulo])
  const previsualizacion = union.previsualizacion
  const vigente = previsualizacionDeUnionVigente(previsualizacion, idElegida)
  const puedeUnir = !escribiendo && vigente && previsualizacion !== null && previsualizacion.problemas.length === 0
  const nombre = union.detalle?.nombre ?? ''

  function cuerpo() {
    const fallo = union.errorDeEleccion || union.errorDePrevisualizacion
    if (union.cargando) return <Cargando texto="Cargando la familia…" />
    if (fallo) {
      return (
        <div className="alert alert-danger d-flex flex-wrap align-items-center gap-2 mb-0" role="alert">
          <span>{fallo}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={onReintentar}>
            Reintentar
          </button>
        </div>
      )
    }
    if (union.previsualizando || previsualizacion === null) return <Cargando texto="Calculando qué cambia…" />

    return (
      <>
        <p className="mb-2">
          <span className="fw-semibold">{nombre}</span>
          <span className="text-body-secondary"> · {cantidadDeArticulos(union.detalle?.articulos.length ?? 0)}</span>
        </p>
        <VistaDePrevisualizacion previsualizacion={previsualizacion} articulos={articulos} nombres={nombresDeCatalogo} listas={nombresDeListas} />
        {!vigente && <div className="alert alert-warning py-1 px-2 small">La familia cambió desde que se la eligió. Cancelá y elegila de nuevo.</div>}
        <p className="mb-0 small">
          Los valores compartidos y los precios de lista fija del artículo se reemplazan por los de la familia.
          {sinGuardar && ' Se descartan los cambios sin guardar.'}
        </p>
      </>
    )
  }

  return (
    <Modal
      titulo="Unir a la familia"
      tamano="lg"
      desplazable
      ocupado={escribiendo}
      onCerrar={onCancelar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={escribiendo} onClick={onCancelar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={!puedeUnir} onClick={onUnir}>
            {escribiendo ? 'Uniendo…' : 'Unir'}
          </button>
        </>
      }
    >
      {cuerpo()}
    </Modal>
  )
}
