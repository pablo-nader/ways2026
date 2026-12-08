import { useEffect, useId, useRef, useState } from 'react'
import { LARGO_MAXIMO_DE_OBSERVACION_DE_FALTANTE, LARGO_MAXIMO_DE_TEXTO_DE_FALTANTE } from '../api/faltantes'
import type { ListadoDeFaltantes } from '../api/faltantes'
import { Modal } from '../componentes/Modal'
import { useMontado } from '../paginas/familias/useMontado'
import { cargarPendientes, encolarFaltante, enviarYAvisar, generarUuid, leerColaDeFaltantes, vecesPendiente } from './faltantesOffline'
import type { FaltanteEnCola } from './faltantesOffline'
import type { ArticuloDeBusqueda, FuenteDeArticulos } from './fuenteDeArticulos'

const DEMORA_DE_BUSQUEDA_MS = 250

type Props = {
  idPuntoVenta: number
  /** Quién registra, para mostrarlo mientras el faltante no se envió. */
  cargo: string
  idUsuario: number
  buscar: FuenteDeArticulos['buscar']
  /** `false` cuando quien lo abre decide a dónde va el foco al cerrar. */
  restaurarFoco?: boolean
  alCerrar: () => void
}

type Seleccion = { tipo: 'articulo'; articulo: ArticuloDeBusqueda } | { tipo: 'texto' }

type Busqueda = { termino: string; resultados: ArticuloDeBusqueda[]; fallo: boolean }

function InsigniaDePendiente({ veces }: { veces: number }) {
  if (veces === 0) return null
  return <span className="badge text-bg-warning text-nowrap">{veces === 1 ? 'Pendiente' : `Pendiente ×${veces}`}</span>
}

/**
 * Registro de un faltante: un artículo del catálogo o un texto libre, con observación opcional. Guarda primero en el
 * equipo y cierra; el envío sigue por detrás y avisa con un toast, así que sirve igual sin conexión.
 */
export function ModalRegistrarFaltante({ idPuntoVenta, cargo, idUsuario, buscar, restaurarFoco = true, alCerrar }: Props) {
  const idFormulario = useId()
  const [termino, setTermino] = useState('')
  const [busqueda, setBusqueda] = useState<Busqueda | null>(null)
  const [seleccion, setSeleccion] = useState<Seleccion | null>(null)
  const [texto, setTexto] = useState('')
  const [observacion, setObservacion] = useState('')
  const [pendientes, setPendientes] = useState<{ listado: ListadoDeFaltantes | null; cola: FaltanteEnCola[] }>({ listado: null, cola: [] })
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const guardandoRef = useRef(false)
  const tokenDeBusqueda = useRef(0)
  const montado = useMontado()
  // La fuente cambia de identidad con la venta en curso: la búsqueda usa la vigente sin volver a dispararse.
  const buscarRef = useRef(buscar)
  buscarRef.current = buscar

  useEffect(() => {
    let vigente = true
    void Promise.all([cargarPendientes(idPuntoVenta), leerColaDeFaltantes(idPuntoVenta)]).then(([listado, cola]) => {
      if (vigente) setPendientes({ listado, cola })
    })
    return () => {
      vigente = false
    }
  }, [idPuntoVenta])

  const buscado = termino.trim()
  const hayTermino = buscado.length >= 2

  useEffect(() => {
    const token = ++tokenDeBusqueda.current
    if (buscado.length < 2) return
    const temporizador = setTimeout(() => {
      buscarRef.current(buscado).then(
        (resultados) => {
          if (tokenDeBusqueda.current === token) setBusqueda({ termino: buscado, resultados, fallo: false })
        },
        () => {
          if (tokenDeBusqueda.current === token) setBusqueda({ termino: buscado, resultados: [], fallo: true })
        },
      )
    }, DEMORA_DE_BUSQUEDA_MS)
    return () => clearTimeout(temporizador)
  }, [buscado])

  const respuesta = busqueda !== null && busqueda.termino === buscado ? busqueda : null
  const puedeRegistrar = seleccion !== null && (seleccion.tipo === 'articulo' || texto.trim() !== '')

  function elegirTexto() {
    const inicial = buscado.charAt(0).toUpperCase() + buscado.slice(1)
    setTexto(inicial.slice(0, LARGO_MAXIMO_DE_TEXTO_DE_FALTANTE))
    setSeleccion({ tipo: 'texto' })
  }

  async function registrar() {
    if (guardandoRef.current) return
    if (seleccion === null || !puedeRegistrar) return
    guardandoRef.current = true
    setGuardando(true)
    setError('')
    const articulo = seleccion.tipo === 'articulo' ? seleccion.articulo : null
    const faltante: FaltanteEnCola = {
      idLocal: generarUuid(),
      idPuntoVenta,
      fecha: new Date().toISOString(),
      idArticulo: articulo?.id ?? null,
      codigo: articulo?.codigoInterno ?? null,
      descripcion: articulo?.nombre ?? texto.trim(),
      observacion: observacion.trim() || null,
      cargo,
      idUsuario,
    }
    try {
      await encolarFaltante(faltante)
    } catch {
      guardandoRef.current = false
      if (!montado.current) return
      setGuardando(false)
      setError('No se pudo guardar el faltante en este equipo.')
      return
    }
    void enviarYAvisar(faltante)
    if (montado.current) alCerrar()
  }

  return (
    <Modal
      titulo="Registrar faltante"
      ocupado={guardando}
      restaurarFoco={restaurarFoco}
      onCerrar={alCerrar}
      pie={
        <>
          <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={alCerrar}>
            Cancelar
          </button>
          <button type="submit" form={idFormulario} className="btn btn-primary" disabled={guardando || !puedeRegistrar}>
            Registrar faltante
          </button>
        </>
      }
    >
      <form
        id={idFormulario}
        onSubmit={(evento) => {
          evento.preventDefault()
          void registrar()
        }}
      >
        {seleccion === null && (
          <div className="mb-3">
            <label htmlFor={`${idFormulario}-articulo`} className="form-label fw-semibold">
              Artículo
            </label>
            <input
              id={`${idFormulario}-articulo`}
              type="search"
              className="form-control"
              placeholder="Buscar por nombre o código…"
              autoComplete="off"
              autoFocus
              value={termino}
              onChange={(e) => setTermino(e.target.value)}
              // Un lector de código termina en Enter: no tiene que enviar el formulario.
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
            />
            {hayTermino && (
              <>
                {respuesta?.fallo && (
                  <div className="alert alert-danger py-1 px-2 small mt-2 mb-0" role="alert">
                    No se pudo buscar artículos.
                  </div>
                )}
                <div className="list-group mt-2">
                  <div className="overflow-auto" style={{ maxHeight: '14rem' }}>
                    {respuesta?.resultados.map((articulo) => (
                      <button
                        key={articulo.id}
                        type="button"
                        className="list-group-item list-group-item-action d-flex align-items-center gap-3"
                        onClick={() => setSeleccion({ tipo: 'articulo', articulo })}
                      >
                        <span className="text-body-secondary">{articulo.codigoInterno}</span>
                        <span className="fw-semibold text-truncate flex-grow-1">{articulo.nombre}</span>
                        <InsigniaDePendiente veces={vecesPendiente(articulo.id, pendientes.listado, pendientes.cola)} />
                      </button>
                    ))}
                  </div>
                  {respuesta !== null && !respuesta.fallo && respuesta.resultados.length === 0 && (
                    <div className="list-group-item text-center text-body-secondary">Sin resultados</div>
                  )}
                  <button type="button" className="list-group-item list-group-item-action d-flex align-items-center gap-3" onClick={elegirTexto}>
                    <span className="badge text-bg-secondary" aria-hidden="true">
                      Texto
                    </span>
                    <span>
                      Cargar «<strong>{buscado}</strong>» como texto libre
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {seleccion?.tipo === 'articulo' && (
          <div className="mb-3">
            <span className="form-label fw-semibold d-block">Artículo</span>
            <div className="d-flex align-items-center gap-3 rounded p-2 px-3 bg-primary-subtle">
              <div className="d-flex flex-column" style={{ minWidth: 0 }}>
                <span className="fw-semibold">{seleccion.articulo.nombre}</span>
                <small className="text-body-secondary">{seleccion.articulo.codigoInterno}</small>
              </div>
              <InsigniaDePendiente veces={vecesPendiente(seleccion.articulo.id, pendientes.listado, pendientes.cola)} />
              <button type="button" className="btn btn-sm btn-link ms-auto" disabled={guardando} onClick={() => setSeleccion(null)}>
                Cambiar
              </button>
            </div>
          </div>
        )}

        {seleccion?.tipo === 'texto' && (
          <div className="mb-3">
            <div className="d-flex align-items-center gap-2 mb-2">
              <label htmlFor={`${idFormulario}-texto`} className="form-label fw-semibold mb-0">
                Descripción
              </label>
              <span className="badge text-bg-secondary">Texto libre</span>
              <button type="button" className="btn btn-sm btn-link ms-auto" disabled={guardando} onClick={() => setSeleccion(null)}>
                Buscar artículo
              </button>
            </div>
            <input
              id={`${idFormulario}-texto`}
              className="form-control"
              autoFocus
              maxLength={LARGO_MAXIMO_DE_TEXTO_DE_FALTANTE}
              value={texto}
              disabled={guardando}
              onChange={(e) => setTexto(e.target.value)}
            />
          </div>
        )}

        <div>
          <label htmlFor={`${idFormulario}-observacion`} className="form-label fw-semibold me-2">
            Observación
          </label>
          <small className="text-body-secondary">Opcional</small>
          <textarea
            // La tarjeta del artículo reemplaza al buscador enfocado: el foco sigue acá.
            key={seleccion?.tipo === 'articulo' ? 'con-articulo' : 'observacion'}
            id={`${idFormulario}-observacion`}
            className="form-control"
            rows={2}
            autoFocus={seleccion?.tipo === 'articulo'}
            maxLength={LARGO_MAXIMO_DE_OBSERVACION_DE_FALTANTE}
            value={observacion}
            disabled={guardando}
            onChange={(e) => setObservacion(e.target.value)}
          />
        </div>
        {error !== '' && (
          <div className="alert alert-danger mt-3 mb-0" role="alert">
            {error}
          </div>
        )}
      </form>
    </Modal>
  )
}
