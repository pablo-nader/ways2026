import { useMemo, useState, type FormEvent } from 'react'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../../componentes/grilla'
import { formatearImporte } from '../../../formato/importes'
import type { FamiliaListado } from '../../../api/tipos'
import { cantidadDeArticulos, validarNombreDeFamilia } from '../familia'
import { coincidenciasDeFamilias } from './busquedaDeFamilias'
import { formatearCantidadDeStock, type FilaDeMiembro } from './edicionDelEditor'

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
  /** Las familias que se pueden buscar para unir al artículo y contra las que se valida el nombre de una nueva. */
  familias: readonly FamiliaListado[]
  /** Por qué no se pudo leer la lista de familias, o por qué la elegida no sirve o la unión fue rechazada. */
  avisoDeUnion: string
  /** El rechazo del servidor al crear la familia: se muestra junto al nombre. */
  errorDeCreacion: string
  onElegir: (idFamilia: number) => void
  onCrear: (nombre: string) => void
  onEscribirNombre: () => void
  /** La unión o la creación ya se escribió pero la relectura del artículo falló: no se vuelve a ofrecer, solo reintentar la lectura. */
  sinRelectura: boolean
  onReintentarLectura: () => void
}

/** La familia del artículo y sus miembros. Sacar al artículo es una acción propia (membresía), no parte del Guardar. */
export function PestanaFamilia({
  familia,
  miembros,
  errorDeFamilia,
  bloqueado,
  onSacar,
  familias,
  avisoDeUnion,
  errorDeCreacion,
  onElegir,
  onCrear,
  onEscribirNombre,
  sinRelectura,
  onReintentarLectura,
}: Props) {
  const { filas, orden, alternar } = useOrdenamiento(miembros, COLUMNAS)

  if (familia === null && sinRelectura) {
    return (
      <div className="ws-ed-columna ws-ed-angosta">
        <div role="alert" className="alert alert-danger py-1 px-2 small mb-0">
          No se pudieron actualizar los datos del artículo.
        </div>
        <button type="button" className="btn btn-outline-secondary align-self-start" disabled={bloqueado} onClick={onReintentarLectura}>
          Reintentar
        </button>
      </div>
    )
  }

  if (familia === null) {
    return (
      <SinFamilia
        familias={familias}
        avisoDeUnion={avisoDeUnion}
        errorDeCreacion={errorDeCreacion}
        bloqueado={bloqueado}
        onElegir={onElegir}
        onCrear={onCrear}
        onEscribirNombre={onEscribirNombre}
      />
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
              <td className="text-end">{f.stock === null ? '—' : formatearCantidadDeStock(f.stock)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type PropsDeSinFamilia = Pick<Props, 'familias' | 'avisoDeUnion' | 'errorDeCreacion' | 'bloqueado' | 'onElegir' | 'onCrear' | 'onEscribirNombre'>

/** Un artículo sin familia: se une a una existente (se busca, nunca se lista todo) o se crea una nueva con él de referencia. */
function SinFamilia({ familias, avisoDeUnion, errorDeCreacion, bloqueado, onElegir, onCrear, onEscribirNombre }: PropsDeSinFamilia) {
  const [consulta, setConsulta] = useState('')
  const [nombre, setNombre] = useState('')
  const [errorDeNombre, setErrorDeNombre] = useState('')
  const coincidencias = useMemo(() => coincidenciasDeFamilias(familias, consulta), [familias, consulta])

  function crear(evento: FormEvent) {
    evento.preventDefault()
    const motivo = validarNombreDeFamilia(nombre, familias)
    if (motivo !== '') {
      setErrorDeNombre(motivo)
      return
    }
    onCrear(nombre.trim())
  }

  const errorDelNombre = errorDeNombre || errorDeCreacion

  return (
    <div className="ws-ed-columna ws-ed-angosta">
      <h3 className="ws-ed-titulo-de-seccion">Sin familia</h3>
      {avisoDeUnion && (
        <div role="alert" className="alert alert-warning py-1 px-2 small mb-0">
          {avisoDeUnion}
        </div>
      )}

      <section className="ws-ed-opcion-de-familia" aria-labelledby="ed-unir-familia">
        <h4 id="ed-unir-familia" className="ws-ed-subtitulo">
          Unir a una familia
        </h4>
        <input
          type="search"
          className="form-control"
          placeholder="Buscar familia"
          aria-label="Buscar familia"
          autoComplete="off"
          value={consulta}
          disabled={bloqueado}
          onChange={(e) => setConsulta(e.target.value)}
        />
        {coincidencias.length > 0 && (
          <div className="ws-ed-coincidencias">
            {coincidencias.map((f) => (
              <button key={f.id} type="button" className="ws-ed-tarjeta" disabled={bloqueado} onClick={() => onElegir(f.id)}>
                <span className="ws-ed-tarjeta-nombre">{f.nombre}</span>
                <span className="ws-ed-tarjeta-dato">{cantidadDeArticulos(f.cantidadArticulos)}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <form className="ws-ed-opcion-de-familia" aria-labelledby="ed-crear-familia" onSubmit={crear}>
        <h4 id="ed-crear-familia" className="ws-ed-subtitulo">
          Crear una familia nueva
        </h4>
        <div className="d-flex gap-2 align-items-start">
          <div className="flex-grow-1">
            <input
              className={`form-control${errorDelNombre ? ' is-invalid' : ''}`}
              aria-label="Nombre de la familia nueva"
              placeholder="Nombre de la familia"
              value={nombre}
              disabled={bloqueado}
              onChange={(e) => {
                setNombre(e.target.value)
                setErrorDeNombre('')
                onEscribirNombre()
              }}
            />
            {errorDelNombre && (
              <div className="invalid-feedback d-block" role="alert">
                {errorDelNombre}
              </div>
            )}
          </div>
          <button type="submit" className="btn btn-primary" disabled={bloqueado || nombre.trim() === ''}>
            Crear
          </button>
        </div>
      </form>
    </div>
  )
}
