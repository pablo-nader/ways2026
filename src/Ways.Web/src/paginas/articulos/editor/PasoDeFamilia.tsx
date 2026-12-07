import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react'
import { clienteDeFamilias } from '../../../api/familias'
import { Icono } from '../../../componentes/BotonIcono'
import type { CategoriaListado, FamiliaDetalle, FamiliaListado, ListaPrecioListado, ProveedorListado } from '../../../api/tipos'
import { formatearImporte } from '../../../formato/importes'
import { cantidadDeArticulos, validarNombreDeFamilia } from '../familia'
import { etiquetaDeProveedor } from '../helpers'
import { coincidenciasDeFamilias } from './busquedaDeFamilias'

/** Lo que cada tarjeta muestra además del nombre se lee de la familia al aparecer, y solo de las que coinciden. Una lectura
 * que falla deja la tarjeta con lo que ya trae el listado. */
function useResumenesDeFamilias(ids: readonly number[]): ReadonlyMap<number, FamiliaDetalle> {
  const [resumenes, setResumenes] = useState<ReadonlyMap<number, FamiliaDetalle>>(new Map())
  const pedidas = useRef(new Set<number>())
  const vigente = useRef(true)
  const clave = ids.join(',')

  useEffect(() => {
    vigente.current = true
    return () => {
      vigente.current = false
    }
  }, [])

  useEffect(() => {
    for (const id of ids) {
      if (pedidas.current.has(id)) continue
      pedidas.current.add(id)
      clienteDeFamilias
        .obtener(id)
        .then((detalle) => {
          if (vigente.current) setResumenes((previo) => new Map(previo).set(id, detalle))
        })
        .catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave])

  return resumenes
}

type Props = {
  refBusqueda: RefObject<HTMLInputElement | null>
  /** Todas las familias vivas: las que no se ofrecen (inactivas, vacías) conservan su nombre para validar el de una nueva. */
  familias: readonly FamiliaListado[]
  errorDeFamilias: string
  categorias: readonly CategoriaListado[]
  proveedores: readonly ProveedorListado[]
  listasPrecio: readonly ListaPrecioListado[]
  /** Se está leyendo la familia elegida: las tarjetas quedan inertes. */
  eligiendo: boolean
  errorDeEleccion: string
  onSinFamilia: () => void
  onElegir: (idFamilia: number) => void
  onNueva: (nombre: string) => void
}

/** Primer paso del alta: la familia. Las familias nunca se proponen: con menos de dos letras no hay lista, y después solo
 * las que coinciden. */
export function PasoDeFamilia({
  refBusqueda,
  familias,
  errorDeFamilias,
  categorias,
  proveedores,
  listasPrecio,
  eligiendo,
  errorDeEleccion,
  onSinFamilia,
  onElegir,
  onNueva,
}: Props) {
  const [consulta, setConsulta] = useState('')
  const [escribiendoNueva, setEscribiendoNueva] = useState(false)
  const [nombreNueva, setNombreNueva] = useState('')
  const [errorDeNueva, setErrorDeNueva] = useState('')

  const coincidencias = useMemo(() => coincidenciasDeFamilias(familias, consulta), [familias, consulta])
  const resumenes = useResumenesDeFamilias(coincidencias.map((f) => f.id))
  const listaPorDefecto = listasPrecio.find((l) => l.esDefault)

  function crearNueva(evento: FormEvent) {
    evento.preventDefault()
    const motivo = validarNombreDeFamilia(nombreNueva, familias)
    if (motivo !== '') {
      setErrorDeNueva(motivo)
      return
    }
    onNueva(nombreNueva.trim())
  }

  function resumenDe(id: number): { linea: string; precio: string } {
    const detalle = resumenes.get(id)
    if (detalle === undefined) return { linea: '', precio: '' }

    const categoria = categorias.find((c) => c.id === detalle.valores?.idCategoria)?.nombre
    const proveedor = proveedores.find((p) => p.id === detalle.valores?.idProveedorHabitual)
    const vigente = listaPorDefecto === undefined ? null : detalle.precios.find((p) => p.idListaPrecio === listaPorDefecto.id)?.estado.vigente
    return {
      linea: [categoria, proveedor === undefined ? undefined : etiquetaDeProveedor(proveedor)].filter(Boolean).join(' · '),
      precio: vigente === null || vigente === undefined ? '' : formatearImporte(vigente, { simbolo: true }),
    }
  }

  return (
    <div className="ws-ed-paso-familia">
      <h3 className="ws-ed-titulo-paso">Familia</h3>
      {errorDeFamilias && (
        <div className="alert alert-warning mb-0" role="alert">
          {errorDeFamilias}
        </div>
      )}
      {errorDeEleccion && (
        <div className="alert alert-danger mb-0" role="alert">
          {errorDeEleccion}
        </div>
      )}
      <input
        ref={refBusqueda}
        type="search"
        className="form-control"
        placeholder="Buscar familia"
        aria-label="Buscar familia"
        autoComplete="off"
        value={consulta}
        disabled={eligiendo}
        onChange={(e) => setConsulta(e.target.value)}
        autoFocus
      />

      <button type="button" className="ws-ed-tarjeta" disabled={eligiendo} onClick={onSinFamilia}>
        <span className="ws-ed-tarjeta-nombre">Sin familia</span>
      </button>

      {coincidencias.length > 0 && (
        <div className="ws-ed-coincidencias">
          {coincidencias.map((familia) => {
            const { linea, precio } = resumenDe(familia.id)
            return (
              <button key={familia.id} type="button" className="ws-ed-tarjeta" disabled={eligiendo} onClick={() => onElegir(familia.id)}>
                <span className="ws-ed-tarjeta-nombre">{familia.nombre}</span>
                <span className="ws-ed-tarjeta-dato">{cantidadDeArticulos(familia.cantidadArticulos)}</span>
                <span className="ws-ed-tarjeta-dato">{linea}</span>
                <span className="ws-ed-tarjeta-precio">{precio}</span>
              </button>
            )
          })}
        </div>
      )}

      {!escribiendoNueva ? (
        <button
          type="button"
          className="btn btn-outline-secondary align-self-start d-inline-flex align-items-center gap-1"
          disabled={eligiendo}
          onClick={() => setEscribiendoNueva(true)}
        >
          <Icono icono="agregar" />
          Nueva familia
        </button>
      ) : (
        <form className="d-flex gap-2 align-items-start" onSubmit={crearNueva}>
          <div className="flex-grow-1">
            <label className="form-label" htmlFor="ed-familia-nueva">
              Nombre de la familia nueva
            </label>
            <input
              id="ed-familia-nueva"
              className={`form-control${errorDeNueva ? ' is-invalid' : ''}`}
              value={nombreNueva}
              disabled={eligiendo}
              onChange={(e) => {
                setNombreNueva(e.target.value)
                setErrorDeNueva('')
              }}
              autoFocus
            />
            {errorDeNueva && (
              <div className="invalid-feedback d-block" role="alert">
                {errorDeNueva}
              </div>
            )}
          </div>
          <button type="submit" className="btn btn-primary ws-ed-alinear-con-campo" disabled={eligiendo || nombreNueva.trim() === ''}>
            Crear y seguir
          </button>
        </form>
      )}
    </div>
  )
}
