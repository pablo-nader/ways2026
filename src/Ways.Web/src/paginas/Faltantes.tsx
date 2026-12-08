import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../api/cliente'
import { clienteDeFaltantes, ETIQUETAS_DE_ESTADO_DE_FALTANTES, rangoDeLosUltimosSieteDias } from '../api/faltantes'
import type { EstadoDeFaltantes, GrupoDeFaltantes } from '../api/faltantes'
import { clienteDeOrganizacion } from '../api/organizacion'
import type { PuntoVentaListado } from '../api/tipos'
import { Box } from '../componentes/Box'
import { CampoFecha } from '../componentes/CampoFecha'
import { Cargando } from '../componentes/Cargando'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../componentes/grilla'
import { toast } from '../toasts/toasts'

const DEMORA_DE_BUSQUEDA_MS = 300

/** `dd/MM HH:mm` local: junto con la hora, `Intl` en es-AR no rellena el día con cero. */
function diaYHora(iso: string): string {
  const fecha = new Date(iso)
  const dos = (n: number) => String(n).padStart(2, '0')
  return `${dos(fecha.getDate())}/${dos(fecha.getMonth() + 1)} ${dos(fecha.getHours())}:${dos(fecha.getMinutes())}`
}

function etiquetaDeEstado(grupo: GrupoDeFaltantes): string {
  return grupo.pendiente ? 'Pendiente' : 'Repuesto'
}

function claveDeGrupo(grupo: GrupoDeFaltantes): string {
  return `${grupo.idEmpresa}:${grupo.idArticulo ?? `texto:${grupo.descripcion}`}:${grupo.pendiente}`
}

const COLUMNAS: ColumnasOrdenables<GrupoDeFaltantes> = {
  articulo: { valor: (g) => g.descripcion },
  pedidos: { valor: (g) => g.pedidos },
  ultimoPedido: { valor: (g) => new Date(g.ultimoPedido) },
  puntosDeVenta: { valor: (g) => g.puntosDeVenta.join(', ') },
  observaciones: { valor: (g) => g.observaciones.join(' · ') },
  estado: { valor: etiquetaDeEstado },
}

const SIN_GRUPOS: GrupoDeFaltantes[] = []

type Datos = { clave: string; grupos: GrupoDeFaltantes[]; error: string }

export function Faltantes() {
  const [desde, setDesde] = useState(() => rangoDeLosUltimosSieteDias().desde)
  const [hasta, setHasta] = useState(() => rangoDeLosUltimosSieteDias().hasta)
  const [idPuntoVenta, setIdPuntoVenta] = useState<number | null>(null)
  const [estado, setEstado] = useState<EstadoDeFaltantes>('pendientes')
  const [texto, setTexto] = useState('')
  const [buscar, setBuscar] = useState('')
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[]>([])
  const [errorPuntosVenta, setErrorPuntosVenta] = useState('')
  const [datos, setDatos] = useState<Datos | null>(null)
  const [marcando, setMarcando] = useState(false)
  const marcandoRef = useRef(false)
  const generacionRef = useRef(0)

  useEffect(() => {
    const temporizador = setTimeout(() => setBuscar(texto.trim()), DEMORA_DE_BUSQUEDA_MS)
    return () => clearTimeout(temporizador)
  }, [texto])

  useEffect(() => {
    let vigente = true
    clienteDeOrganizacion.listarPuntosVenta().then(
      (lista) => {
        if (vigente) setPuntosVenta(lista)
      },
      () => {
        if (vigente) setErrorPuntosVenta('No se pudieron cargar los puntos de venta.')
      },
    )
    return () => {
      vigente = false
    }
  }, [])

  const clave = JSON.stringify([desde, hasta, idPuntoVenta, estado, buscar])

  /** Devuelve el mensaje de error de la lectura vigente, o `''`. */
  const cargar = useCallback(async () => {
    const generacion = ++generacionRef.current
    try {
      const { grupos } = await clienteDeFaltantes.listar({ desde, hasta, idPuntoVenta, estado, buscar })
      if (generacionRef.current === generacion) setDatos({ clave, grupos, error: '' })
      return ''
    } catch (e) {
      if (generacionRef.current !== generacion) return ''
      const error = e instanceof ErrorApi ? e.message : 'No se pudieron cargar los faltantes.'
      setDatos({ clave, grupos: [], error })
      return error
    }
  }, [clave, desde, hasta, idPuntoVenta, estado, buscar])

  // La relectura posterior a una escritura usa los filtros vigentes, no los del clic.
  const cargarRef = useRef(cargar)
  cargarRef.current = cargar

  useEffect(() => {
    void cargar()
  }, [cargar])

  async function marcarRepuesto(grupo: GrupoDeFaltantes) {
    if (marcandoRef.current) return
    marcandoRef.current = true
    setMarcando(true)
    try {
      try {
        await clienteDeFaltantes.marcarRepuesto(grupo)
      } catch (e) {
        toast.error(e instanceof ErrorApi ? e.message : 'No se pudo marcar como repuesto.')
        // Un 404 dice que la lista quedó vieja; sin respuesta o con un 5xx la escritura pudo haber entrado.
        if (!(e instanceof ErrorApi) || e.estado === 404 || e.estado >= 500) await cargarRef.current()
        return
      }
      if ((await cargarRef.current()) !== '') toast.advertencia('Se marcó como repuesto, pero no se pudo actualizar la lista.')
    } finally {
      marcandoRef.current = false
      setMarcando(false)
    }
  }

  const cargados = datos !== null && datos.clave === clave ? datos : null
  const { filas, orden, alternar } = useOrdenamiento(cargados?.grupos ?? SIN_GRUPOS, COLUMNAS)
  const pendientes = filas.filter((g) => g.pendiente).length
  const pedidos = filas.reduce((total, g) => total + g.pedidos, 0)

  const encabezado = (columna: string, etiqueta: string, className?: string) => (
    <EncabezadoOrdenable columna={columna} orden={orden} onAlternar={alternar} className={className}>
      {etiqueta}
    </EncabezadoOrdenable>
  )

  return (
    <div className="container-fluid py-4">
      <div className="mb-3">
        <div className="small text-body-secondary">Stock</div>
        <h1 className="h4 mb-0">Faltantes</h1>
      </div>

      <div className="row g-2 align-items-end mb-3">
        <div className="col-6 col-md-2">
          <label className="form-label" htmlFor="faltantes-desde">
            Desde
          </label>
          <CampoFecha id="faltantes-desde" className="form-control" value={desde} onChange={setDesde} />
        </div>
        <div className="col-6 col-md-2">
          <label className="form-label" htmlFor="faltantes-hasta">
            Hasta
          </label>
          <CampoFecha id="faltantes-hasta" className="form-control" value={hasta} onChange={setHasta} />
        </div>
        <div className="col-md-2">
          <label className="form-label" htmlFor="faltantes-punto-venta">
            Punto de venta
          </label>
          <select
            id="faltantes-punto-venta"
            className="form-select"
            value={idPuntoVenta ?? ''}
            onChange={(e) => setIdPuntoVenta(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">Todos</option>
            {puntosVenta.map((pv) => (
              <option key={pv.id} value={pv.id}>
                {pv.nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md-2">
          <label className="form-label" htmlFor="faltantes-estado">
            Estado
          </label>
          <select
            id="faltantes-estado"
            className="form-select"
            value={estado}
            onChange={(e) => setEstado(e.target.value as EstadoDeFaltantes)}
          >
            {Object.entries(ETIQUETAS_DE_ESTADO_DE_FALTANTES).map(([valor, etiqueta]) => (
              <option key={valor} value={valor}>
                {etiqueta}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md">
          <label className="form-label" htmlFor="faltantes-buscar">
            Buscar
          </label>
          <input
            id="faltantes-buscar"
            type="search"
            className="form-control"
            placeholder="Artículo o texto…"
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
          />
        </div>
      </div>

      {errorPuntosVenta && <div className="alert alert-warning py-1 px-2 small">{errorPuntosVenta}</div>}
      {cargados?.error && (
        <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2" role="alert">
          <span>{cargados.error}</span>
          <button
            type="button"
            className="btn btn-sm btn-outline-danger"
            onClick={() => {
              setDatos(null)
              void cargar()
            }}
          >
            Reintentar
          </button>
        </div>
      )}

      {cargados === null ? (
        <Cargando />
      ) : (
        cargados.error === '' && (
          <>
            <Box sinRelleno>
              <div className="table-responsive">
                <table className="table align-middle mb-0">
                  <thead>
                    <tr>
                      {encabezado('articulo', 'Artículo')}
                      {encabezado('pedidos', 'Pedidos', 'text-end')}
                      {encabezado('ultimoPedido', 'Último pedido')}
                      {encabezado('puntosDeVenta', 'Puntos de venta')}
                      {encabezado('observaciones', 'Observaciones')}
                      {encabezado('estado', 'Estado')}
                      <th scope="col">
                        <span className="visually-hidden">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((grupo) => (
                      <tr key={claveDeGrupo(grupo)}>
                        <td>
                          <div className="fw-semibold">{grupo.descripcion}</div>
                          {grupo.idArticulo === null ? (
                            <span className="badge text-bg-secondary">Texto libre</span>
                          ) : (
                            <small className="text-body-secondary">{grupo.codigo}</small>
                          )}
                        </td>
                        <td className="text-end fw-semibold">{grupo.pedidos}</td>
                        <td className="text-nowrap">{diaYHora(grupo.ultimoPedido)}</td>
                        <td>{grupo.puntosDeVenta.join(', ')}</td>
                        <td className="text-body-secondary">{grupo.observaciones.join(' · ') || '—'}</td>
                        <td>
                          <span className={`badge ${grupo.pendiente ? 'text-bg-warning' : 'text-bg-success'}`}>
                            {etiquetaDeEstado(grupo)}
                          </span>
                        </td>
                        <td className="text-end">
                          {grupo.pendiente && (
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-secondary text-nowrap"
                              disabled={marcando}
                              onClick={() => void marcarRepuesto(grupo)}
                            >
                              Marcar repuesto
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filas.length === 0 && (
                      <tr>
                        <td colSpan={7} className="text-center text-body-secondary py-4">
                          Sin faltantes
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Box>
            <div className="small text-body-secondary mt-2">
              {pendientes === 1 ? '1 artículo pendiente' : `${pendientes} artículos pendientes`} ·{' '}
              {pedidos === 1 ? '1 pedido' : `${pedidos} pedidos`}
            </div>
          </>
        )
      )}
    </div>
  )
}
