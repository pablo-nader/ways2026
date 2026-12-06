import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../../componentes/grilla'
import { formatearImporte } from '../../../formato/importes'
import { cantidadDeArticulos } from '../familia'
import type { FilaDeMiembro } from './edicionDelEditor'

const COLUMNAS: ColumnasOrdenables<FilaDeMiembro> = {
  articulo: { valor: (f) => f.nombre },
  marca: { valor: (f) => f.marca },
  precio: { valor: (f) => f.precio },
  stock: { valor: (f) => f.stock },
}

type Props = {
  /** `null`: el artículo no es miembro de ninguna familia. */
  familia: { nombre: string | null; cantidad: number | null } | null
  miembros: FilaDeMiembro[]
  errorDeFamilia: string
  bloqueado: boolean
  onSacar: (disparador: HTMLElement) => void
}

/** La familia del artículo y sus miembros. Sacar al artículo es una acción propia (membresía), no parte del Guardar. */
export function PestanaFamilia({ familia, miembros, errorDeFamilia, bloqueado, onSacar }: Props) {
  const { filas, orden, alternar } = useOrdenamiento(miembros, COLUMNAS)

  if (familia === null) {
    return (
      <div className="ws-ed-columna">
        <h3 className="ws-ed-titulo-de-seccion">Sin familia</h3>
      </div>
    )
  }

  return (
    <div className="ws-ed-columna ws-ed-angosta">
      <div className="ws-ed-seccion-cabecera">
        <div className="ws-ed-titulo-familia">
          <span className="fw-semibold fs-6">{familia.nombre ?? 'Familia'}</span>
          {familia.cantidad !== null && <span className="text-body-secondary">{cantidadDeArticulos(familia.cantidad)}</span>}
        </div>
        <button type="button" className="btn btn-outline-secondary" disabled={bloqueado} onClick={(e) => onSacar(e.currentTarget)}>
          Sacar de la familia
        </button>
      </div>
      {errorDeFamilia && (
        <div role="alert" className="alert alert-warning py-1 px-2 small mb-0">
          {errorDeFamilia}
        </div>
      )}
      <table className="table align-middle ws-ed-tabla-seccion mb-0">
        <thead>
          <tr>
            <EncabezadoOrdenable columna="articulo" orden={orden} onAlternar={alternar}>
              Artículo
            </EncabezadoOrdenable>
            <EncabezadoOrdenable columna="marca" orden={orden} onAlternar={alternar}>
              Marca
            </EncabezadoOrdenable>
            <EncabezadoOrdenable columna="precio" orden={orden} onAlternar={alternar} className="text-end">
              Precio
            </EncabezadoOrdenable>
            <EncabezadoOrdenable columna="stock" orden={orden} onAlternar={alternar} className="text-end">
              Stock
            </EncabezadoOrdenable>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={f.id}>
              <td className={f.esEste ? 'fw-semibold' : undefined}>{f.nombre}</td>
              <td>{f.marca}</td>
              <td className="text-end">{f.precio === null ? '—' : formatearImporte(f.precio, { simbolo: true })}</td>
              <td className="text-end">{f.stock === null ? '—' : f.stock}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
