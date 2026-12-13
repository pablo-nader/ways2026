import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clienteDeArticulosBase } from '../api/articulosBase'
import { copiaDeFalloDeBaja } from '../api/bajas'
import { ErrorApi } from '../api/cliente'
import type { ArticuloBaseListado } from '../api/tipos'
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
import { toast } from '../toasts/toasts'
import { ModalDeArticuloBase } from './articulosBase/ModalDeArticuloBase'

const AVISO_REFRESCO_FALLIDO = 'Se guardó, pero no se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_REFRESCO_FALLIDO_BAJA = 'Se eliminó, pero no se pudo actualizar la vista. Recargá la pantalla.'

const ORDENABLES: ColumnasOrdenables<ArticuloBaseListado> = {
  nombre: { valor: (b) => b.nombre },
  producto: { valor: (b) => b.producto },
  marca: { valor: (b) => b.marca },
  variante: { valor: (b) => b.variante },
  articulos: { valor: (b) => b.cantidadArticulos },
}

const CELDAS_DE_FILTROS = ['nombre', 'producto', 'marca', 'variante', null, null]

const ORDEN_INICIAL = { columna: 'nombre', direccion: 'ascendente' } as const

function opcionesUsadas(valores: readonly (string | null)[]) {
  return [...new Set(valores.filter((v): v is string => v !== null && v !== ''))]
    .sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }))
    .map((v) => ({ valor: v, etiqueta: v }))
}

export function ArticulosBase() {
  const [items, setItems] = useState<ArticuloBaseListado[]>([])
  const [cargando, setCargando] = useState(true)
  const [errorDeCarga, setErrorDeCarga] = useState('')
  const [edicion, setEdicion] = useState<{ base: ArticuloBaseListado | null } | null>(null)
  const [baja, setBaja] = useState<{ base: ArticuloBaseListado; disparador: HTMLElement | null } | null>(null)
  const [errorDeBaja, setErrorDeBaja] = useState('')
  const [dandoDeBaja, setDandoDeBaja] = useState(false)

  const generacion = useRef(0)
  const ocupadoRef = useRef(false)
  const nuevaRef = useRef<HTMLButtonElement>(null)

  const cargar = useCallback(async (token: number, propagar = false) => {
    try {
      const filas = await clienteDeArticulosBase.listar()
      if (generacion.current !== token) return
      setItems(filas)
      setErrorDeCarga('')
    } catch (e) {
      if (generacion.current !== token) return
      if (propagar) throw e
      setErrorDeCarga(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los artículos base.')
    } finally {
      if (generacion.current === token) setCargando(false)
    }
  }, [])

  useEffect(() => {
    void cargar(++generacion.current)
  }, [cargar])

  async function refrescar(avisoDeFallo: string) {
    try {
      await cargar(++generacion.current, true)
    } catch {
      toast.advertencia(avisoDeFallo)
    }
  }

  async function confirmarBaja() {
    if (baja === null || ocupadoRef.current) return
    const { base } = baja
    ocupadoRef.current = true
    setDandoDeBaja(true)
    setErrorDeBaja('')
    try {
      try {
        await clienteDeArticulosBase.eliminar(base.id)
      } catch (e) {
        setErrorDeBaja(copiaDeFalloDeBaja(e, 'el artículo base'))
        return
      }
      setBaja(null)
      toast.exito(`Se eliminó "${base.nombre}".`)
      await refrescar(AVISO_REFRESCO_FALLIDO_BAJA)
    } finally {
      ocupadoRef.current = false
      setDandoDeBaja(false)
    }
  }

  const bloqueado = dandoDeBaja || baja !== null

  const filtrables = useMemo<ColumnasFiltrables<ArticuloBaseListado>>(
    () => ({
      nombre: { etiqueta: 'Nombre', valor: (b) => b.nombre },
      producto: { etiqueta: 'Producto', valor: (b) => b.producto ?? '', opciones: opcionesUsadas(items.map((b) => b.producto)) },
      marca: { etiqueta: 'Marca', valor: (b) => b.marca ?? '', opciones: opcionesUsadas(items.map((b) => b.marca)) },
      variante: { etiqueta: 'Variante', valor: (b) => b.variante ?? '', opciones: opcionesUsadas(items.map((b) => b.variante)) },
    }),
    [items],
  )
  const { filas: filtradas, filtros, cambiar, limpiar, hayFiltros } = useFiltrosDeColumna(items, filtrables)
  const { filas: visibles, orden, alternar } = useOrdenamiento(filtradas, ORDENABLES, ORDEN_INICIAL)

  const herramientas = (
    <nav className="p-2">
      <button
        ref={nuevaRef}
        type="button"
        className="btn btn-sm btn-success text-nowrap d-inline-flex align-items-center gap-1"
        disabled={bloqueado}
        onClick={() => setEdicion({ base: null })}
      >
        <Icono icono="agregar" />
        Nuevo artículo base
      </button>
    </nav>
  )

  return (
    <div className="container-fluid py-4">
      <Box titulo="Artículos base" variante="inverse" herramientas={herramientas}>
        {errorDeCarga && <div className="alert alert-danger">{errorDeCarga}</div>}

        {baja && (
          <ConfirmacionDeBaja
            titulo={`el artículo base "${baja.base.nombre}"`}
            ocupado={dandoDeBaja}
            disparador={baja.disparador}
            error={errorDeBaja}
            onConfirmar={confirmarBaja}
            onCancelar={() => setBaja(null)}
          />
        )}

        {edicion && (
          <ModalDeArticuloBase
            base={edicion.base}
            focoDeReserva={nuevaRef}
            onGuardado={async (mensaje) => {
              toast.exito(mensaje)
              await refrescar(AVISO_REFRESCO_FALLIDO)
            }}
            onCerrar={() => setEdicion(null)}
          />
        )}

        {cargando ? (
          <Cargando />
        ) : (
          <div className="table-responsive">
            <table className="table table-striped table-hover table-bordered align-middle" style={{ minWidth: 800 }}>
              <thead>
                <tr>
                  <EncabezadoOrdenable columna="nombre" orden={orden} onAlternar={alternar}>
                    Nombre
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="producto" orden={orden} onAlternar={alternar}>
                    Producto
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="marca" orden={orden} onAlternar={alternar}>
                    Marca
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="variante" orden={orden} onAlternar={alternar}>
                    Variante
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="articulos" orden={orden} onAlternar={alternar} className="text-end">
                    Artículos
                  </EncabezadoOrdenable>
                  <th scope="col">
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
                <FilaDeFiltros
                  celdas={CELDAS_DE_FILTROS}
                  columnas={filtrables}
                  filtros={filtros}
                  onCambio={cambiar}
                  onLimpiar={limpiar}
                  hayFiltros={hayFiltros}
                  deshabilitado={bloqueado}
                  conLimpiar={false}
                />
              </thead>
              <tbody>
                {visibles.map((b) => (
                  <tr key={b.id}>
                    <td>{b.nombre || '—'}</td>
                    <td>{b.producto || '—'}</td>
                    <td>{b.marca || '—'}</td>
                    <td>{b.variante || '—'}</td>
                    <td className="text-end">{b.cantidadArticulos}</td>
                    <td className="text-end text-nowrap">
                      <BotonIcono
                        icono="editar"
                        etiqueta={`Editar ${b.nombre}`}
                        className="me-1"
                        disabled={bloqueado}
                        onClick={() => setEdicion({ base: b })}
                      />
                      <BotonIcono
                        icono="eliminar"
                        etiqueta={`Eliminar ${b.nombre}`}
                        disabled={bloqueado || b.cantidadArticulos > 0}
                        onClick={(evento) => {
                          setErrorDeBaja('')
                          setBaja({ base: b, disparador: evento.currentTarget })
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
