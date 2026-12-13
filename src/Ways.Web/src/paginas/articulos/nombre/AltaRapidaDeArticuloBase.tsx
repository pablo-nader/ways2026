import { useRef, useState } from 'react'
import { clienteDeArticulosBase } from '../../../api/articulosBase'
import { ErrorApi } from '../../../api/cliente'
import type { ArticuloBaseListado } from '../../../api/tipos'
import { Modal } from '../../../componentes/Modal'
import type { CatalogosDeNombre } from './nombreDeArticulo'
import { SelectoresDeBase, type ValoresDeBase } from './SelectoresDeBase'

type Props = {
  inicial: ValoresDeBase
  catalogos: CatalogosDeNombre
  /** La base elegida: la recién creada o la que ya tenía esa combinación. */
  onElegida: (base: ArticuloBaseListado) => void
  onCancelar: () => void
}

const coincide = (base: ArticuloBaseListado, v: ValoresDeBase) =>
  (base.idProducto ?? '') === v.idProducto && (base.idMarca ?? '') === v.idMarca && (base.idVariante ?? '') === v.idVariante

export function AltaRapidaDeArticuloBase({ inicial, catalogos, onElegida, onCancelar }: Props) {
  const [valores, setValores] = useState(inicial)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const bloqueadoRef = useRef(false)
  const sinDatos = valores.idProducto === '' && valores.idMarca === '' && valores.idVariante === ''

  async function guardar(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    evento.stopPropagation()
    if (bloqueadoRef.current || sinDatos) return
    const existente = catalogos.bases.find((b) => coincide(b, valores))
    if (existente !== undefined) {
      onElegida(existente)
      return
    }
    bloqueadoRef.current = true
    setGuardando(true)
    setError('')
    try {
      const creada = await clienteDeArticulosBase.crear({
        idProducto: valores.idProducto === '' ? null : valores.idProducto,
        idMarca: valores.idMarca === '' ? null : valores.idMarca,
        idVariante: valores.idVariante === '' ? null : valores.idVariante,
      })
      onElegida(creada)
    } catch (e) {
      // La lista cargada puede estar atrasada: la combinación que el servidor da por repetida se vuelve a buscar.
      const repetida =
        e instanceof ErrorApi && e.codigo === 'articulo_base_duplicado'
          ? (await clienteDeArticulosBase.listar().catch(() => [])).find((b) => coincide(b, valores))
          : undefined
      if (repetida !== undefined) onElegida(repetida)
      else setError(e instanceof ErrorApi ? e.message : 'No se pudo crear el artículo base.')
    } finally {
      bloqueadoRef.current = false
      setGuardando(false)
    }
  }

  return (
    <Modal titulo="Nuevo artículo base" tamano="lg" ocupado={guardando} onCerrar={onCancelar}>
      <form onSubmit={guardar}>
        {error && (
          <div className="alert alert-danger py-1 px-2 small" role="alert">
            {error}
          </div>
        )}
        <SelectoresDeBase
          prefijo="alta-base"
          valores={valores}
          catalogos={catalogos}
          alCambiar={(parche) => setValores((previo) => ({ ...previo, ...parche }))}
          deshabilitado={guardando}
        />
        <div className="d-flex gap-2 justify-content-end mt-3">
          <button type="button" className="btn btn-outline-secondary" onClick={onCancelar} disabled={guardando}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-success" disabled={guardando || sinDatos}>
            {guardando ? 'Creando…' : 'Crear'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
