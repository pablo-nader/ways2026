import { useCallback, useEffect, useRef, useState } from 'react'
import { copiaDeFalloDeBaja } from '../api/bajas'
import { clienteDeCatalogo } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import type { PresentacionAlta, PresentacionListado } from '../api/tipos'
import { BotonIcono, Icono } from '../componentes/BotonIcono'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import {
  EncabezadoOrdenable,
  FilaDeFiltros,
  useFiltrosDeColumna,
  useOrdenamiento,
  type ColumnasFiltrables,
  type ColumnasOrdenables,
} from '../componentes/grilla'
import { Modal } from '../componentes/Modal'
import { toast } from '../toasts/toasts'

const cliente = clienteDeCatalogo<PresentacionListado, PresentacionAlta>('presentaciones')

const AVISO_REFRESCO_FALLIDO = 'Se guardó, pero no se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_REFRESCO_FALLIDO_BAJA = 'Se eliminó, pero no se pudo actualizar la vista. Recargá la pantalla.'

const textoDeEstado = (p: PresentacionListado) => (p.activo ? 'Activa' : 'Inactiva')

const ORDENABLES: ColumnasOrdenables<PresentacionListado> = {
  nombre: { valor: (p) => p.nombre },
  abreviatura: { valor: (p) => p.abreviatura },
  articulos: { valor: (p) => p.articulos },
  estado: { valor: textoDeEstado },
}

const FILTRABLES: ColumnasFiltrables<PresentacionListado> = {
  nombre: { etiqueta: 'Nombre', valor: (p) => p.nombre },
  abreviatura: { etiqueta: 'Abreviatura', valor: (p) => p.abreviatura ?? '' },
  estado: {
    etiqueta: 'Estado',
    valor: textoDeEstado,
    opciones: [
      { valor: 'Activa', etiqueta: 'Activa' },
      { valor: 'Inactiva', etiqueta: 'Inactiva' },
    ],
  },
}

const CELDAS_DE_FILTROS = ['nombre', 'abreviatura', null, 'estado', null]

const ORDEN_INICIAL = { columna: 'nombre', direccion: 'ascendente' } as const

type Formulario = { id: number | null; idEmpresa: number | null; nombre: string; abreviatura: string; activo: boolean }

export function Presentaciones() {
  const [items, setItems] = useState<PresentacionListado[]>([])
  const [cargando, setCargando] = useState(true)
  const [errorDeCarga, setErrorDeCarga] = useState('')
  const [formulario, setFormulario] = useState<Formulario | null>(null)
  const [errorDeFormulario, setErrorDeFormulario] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [baja, setBaja] = useState<{ item: PresentacionListado; disparador: HTMLElement | null } | null>(null)
  const [errorDeBaja, setErrorDeBaja] = useState('')
  const [dandoDeBaja, setDandoDeBaja] = useState(false)

  const generacion = useRef(0)
  const ocupadoRef = useRef(false)
  const nuevaRef = useRef<HTMLButtonElement>(null)

  const cargar = useCallback(async (token: number, propagar = false) => {
    try {
      const filas = await cliente.listar(true)
      if (generacion.current !== token) return
      setItems(filas)
      setErrorDeCarga('')
    } catch (e) {
      if (generacion.current !== token) return
      if (propagar) throw e
      setErrorDeCarga(e instanceof ErrorApi ? e.message : 'No se pudieron cargar las presentaciones.')
    } finally {
      if (generacion.current === token) setCargando(false)
    }
  }, [])

  useEffect(() => {
    void cargar(++generacion.current)
  }, [cargar])

  async function refrescarTrasEscribir(mensaje: string, avisoDeFallo: string) {
    toast.exito(mensaje)
    try {
      await cargar(++generacion.current, true)
    } catch {
      toast.advertencia(avisoDeFallo)
    }
  }

  async function guardar() {
    if (formulario === null || ocupadoRef.current) return
    const { id, idEmpresa, activo } = formulario
    const nombre = formulario.nombre.trim()
    const abreviatura = formulario.abreviatura.trim()
    if (nombre === '') return
    ocupadoRef.current = true
    setGuardando(true)
    setErrorDeFormulario('')
    try {
      const datos = { nombre, idEmpresa, activo, abreviatura: abreviatura === '' ? null : abreviatura }
      try {
        if (id === null) await cliente.crear(datos)
        else await cliente.actualizar(id, datos)
      } catch (e) {
        setErrorDeFormulario(e instanceof ErrorApi ? e.message : 'No se pudo guardar la presentación.')
        return
      }
      await refrescarTrasEscribir(`Se ${id === null ? 'creó' : 'actualizó'} "${nombre}".`, AVISO_REFRESCO_FALLIDO)
      setFormulario(null)
    } finally {
      ocupadoRef.current = false
      setGuardando(false)
    }
  }

  async function confirmarBaja() {
    if (baja === null || ocupadoRef.current) return
    const { item } = baja
    ocupadoRef.current = true
    setDandoDeBaja(true)
    setErrorDeBaja('')
    try {
      try {
        await cliente.eliminar(item.id)
      } catch (e) {
        setErrorDeBaja(copiaDeFalloDeBaja(e, 'la presentación'))
        return
      }
      setBaja(null)
      await refrescarTrasEscribir(`Se eliminó "${item.nombre}".`, AVISO_REFRESCO_FALLIDO_BAJA)
    } finally {
      ocupadoRef.current = false
      setDandoDeBaja(false)
    }
  }

  function abrir(item: PresentacionListado | null) {
    setErrorDeFormulario('')
    setFormulario(
      item === null
        ? { id: null, idEmpresa: null, nombre: '', abreviatura: '', activo: true }
        : { id: item.id, idEmpresa: item.idEmpresa, nombre: item.nombre, abreviatura: item.abreviatura ?? '', activo: item.activo },
    )
  }

  const bloqueado = guardando || dandoDeBaja || baja !== null

  const { filas: filtradas, filtros, cambiar, limpiar, hayFiltros } = useFiltrosDeColumna(items, FILTRABLES)
  const { filas: visibles, orden, alternar } = useOrdenamiento(filtradas, ORDENABLES, ORDEN_INICIAL)

  const herramientas = (
    <nav className="p-2">
      <button
        ref={nuevaRef}
        type="button"
        className="btn btn-sm btn-success text-nowrap d-inline-flex align-items-center gap-1"
        disabled={bloqueado}
        onClick={() => abrir(null)}
      >
        <Icono icono="agregar" />
        Nueva presentación
      </button>
    </nav>
  )

  return (
    <div className="container-fluid py-4">
      <Box titulo="Presentaciones" variante="inverse" herramientas={herramientas}>
        {errorDeCarga && <div className="alert alert-danger">{errorDeCarga}</div>}

        {baja && (
          <ConfirmacionDeBaja
            titulo={`la presentación "${baja.item.nombre}"`}
            ocupado={dandoDeBaja}
            disparador={baja.disparador}
            error={errorDeBaja}
            onConfirmar={confirmarBaja}
            onCancelar={() => setBaja(null)}
          />
        )}

        {formulario && (
          <Modal
            titulo={formulario.id === null ? 'Nueva presentación' : 'Editar presentación'}
            ocupado={guardando}
            focoDeReserva={nuevaRef}
            onCerrar={() => setFormulario(null)}
          >
            {errorDeFormulario && (
              <div className="alert alert-danger py-1 px-2 small" role="alert">
                {errorDeFormulario}
              </div>
            )}
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault()
                void guardar()
              }}
            >
              <fieldset disabled={guardando} className="border-0 p-0 m-0">
                <div className="mb-3">
                  <label className="form-label" htmlFor="presentacion-nombre">
                    Nombre
                  </label>
                  <input
                    id="presentacion-nombre"
                    className="form-control"
                    maxLength={150}
                    value={formulario.nombre}
                    onChange={(e) => setFormulario({ ...formulario, nombre: e.target.value })}
                    autoFocus
                    required
                  />
                </div>
                <div className="mb-3">
                  <label className="form-label" htmlFor="presentacion-abreviatura">
                    Abreviatura
                  </label>
                  <input
                    id="presentacion-abreviatura"
                    className="form-control"
                    maxLength={20}
                    value={formulario.abreviatura}
                    onChange={(e) => setFormulario({ ...formulario, abreviatura: e.target.value })}
                  />
                </div>
                <div className="form-check mb-3">
                  <input
                    id="presentacion-activa"
                    type="checkbox"
                    className="form-check-input"
                    checked={formulario.activo}
                    onChange={(e) => setFormulario({ ...formulario, activo: e.target.checked })}
                  />
                  <label className="form-check-label" htmlFor="presentacion-activa">
                    Activa
                  </label>
                </div>
                <div className="d-flex gap-2 justify-content-end">
                  <button type="button" className="btn btn-outline-secondary" onClick={() => setFormulario(null)}>
                    Cancelar
                  </button>
                  <button type="submit" className="btn btn-success">
                    {guardando ? 'Guardando…' : 'Guardar'}
                  </button>
                </div>
              </fieldset>
            </form>
          </Modal>
        )}

        {cargando ? (
          <Cargando />
        ) : (
          <div className="table-responsive">
            <table className="table table-striped table-hover table-bordered align-middle">
              <thead>
                <tr>
                  <EncabezadoOrdenable columna="nombre" orden={orden} onAlternar={alternar}>
                    Nombre
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="abreviatura" orden={orden} onAlternar={alternar}>
                    Abreviatura
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="articulos" orden={orden} onAlternar={alternar} className="text-end">
                    Artículos
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="estado" orden={orden} onAlternar={alternar}>
                    Estado
                  </EncabezadoOrdenable>
                  <th scope="col">
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
                <FilaDeFiltros
                  celdas={CELDAS_DE_FILTROS}
                  columnas={FILTRABLES}
                  filtros={filtros}
                  onCambio={cambiar}
                  onLimpiar={limpiar}
                  hayFiltros={hayFiltros}
                  deshabilitado={bloqueado}
                  conLimpiar={false}
                />
              </thead>
              <tbody>
                {visibles.map((p) => (
                  <tr key={p.id}>
                    <td>{p.nombre}</td>
                    <td>{p.abreviatura || '—'}</td>
                    <td className="text-end">{p.articulos}</td>
                    <td>
                      <span className={`badge ${p.activo ? 'text-bg-success' : 'text-bg-secondary'}`}>{textoDeEstado(p)}</span>
                    </td>
                    <td className="text-end text-nowrap">
                      <BotonIcono
                        icono="editar"
                        etiqueta={`Editar ${p.nombre}`}
                        className="me-1"
                        disabled={bloqueado}
                        onClick={() => abrir(p)}
                      />
                      <BotonIcono
                        icono="eliminar"
                        etiqueta={`Eliminar ${p.nombre}`}
                        disabled={bloqueado || p.articulos > 0}
                        onClick={(evento) => {
                          setErrorDeBaja('')
                          setBaja({ item: p, disparador: evento.currentTarget })
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  )
}
