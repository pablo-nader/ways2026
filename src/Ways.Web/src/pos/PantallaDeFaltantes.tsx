import { useCallback, useEffect, useState } from 'react'
import { clienteDeFaltantesPos, ETIQUETAS_DE_ESTADO_DE_FALTANTES } from '../api/faltantes'
import type { EstadoDeFaltantes, ListadoDeFaltantes } from '../api/faltantes'
import { useAuth } from '../auth/useAuth'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { EncabezadoOrdenable } from '../componentes/grilla/EncabezadoOrdenable'
import type { ColumnasOrdenables } from '../componentes/grilla/ordenamiento'
import { useOrdenamiento } from '../componentes/grilla/useOrdenamiento'
import { usePuntoVenta } from '../puntoVenta/usePuntoVenta'
import { fechaDeFaltante } from './fechaDeFaltante'
import {
  alCambiarFaltantes,
  almacenDeFaltantes,
  conteosDeFaltantes,
  enviarFaltantes,
  filasDeFaltantes,
  leerColaDeFaltantes,
  leerPendientesGuardados,
  prepararCopiaDePendientes,
} from './faltantesOffline'
import type { FaltanteEnCola, FilaDeFaltante, SituacionDeFaltante } from './faltantesOffline'
import { elegirFuenteDeArticulos } from './fuenteDeArticulos'
import { leerInstantaneaLocal } from './instantaneaOffline'
import { ModalRegistrarFaltante } from './ModalRegistrarFaltante'
import { conTiempoLimite } from './tiempoLimite'

const SITUACIONES: Record<SituacionDeFaltante, { etiqueta: string; clase: string }> = {
  pendiente: { etiqueta: 'Pendiente', clase: 'text-bg-warning' },
  sincronizar: { etiqueta: 'Pendiente de sincronizar', clase: 'text-bg-info' },
  repuesto: { etiqueta: 'Repuesto', clase: 'text-bg-success' },
}

const COLUMNAS: ColumnasOrdenables<FilaDeFaltante> = {
  fecha: { valor: (f) => new Date(f.fecha) },
  articulo: { valor: (f) => f.descripcion },
  observacion: { valor: (f) => f.observacion },
  cargo: { valor: (f) => f.cargo },
  estado: { valor: (f) => SITUACIONES[f.situacion].etiqueta },
}

const FILTROS: EstadoDeFaltantes[] = ['pendientes', 'repuestos', 'todos']

type Datos = {
  filtro: EstadoDeFaltantes
  listado: ListadoDeFaltantes | null
  /** Para los contadores cuando el filtro no se pudo pedir. */
  listadoDeConteos: ListadoDeFaltantes | null
  cola: FaltanteEnCola[]
  fallo: boolean
}

/**
 * La lista del filtro pedido. Sin respuesta, "Pendientes" y "Todos" muestran la última copia de pendientes; solo
 * "Pendientes" con copia se da por cargada, el resto avisa que no se pudo cargar.
 */
async function cargarDatos(idPuntoVenta: number, filtro: EstadoDeFaltantes, vigente: () => boolean): Promise<Datos> {
  const cola = await leerColaDeFaltantes(idPuntoVenta)
  const guardarCopia = prepararCopiaDePendientes(idPuntoVenta)
  try {
    const listado = await conTiempoLimite(() => clienteDeFaltantesPos.listar(filtro))
    if (filtro === 'pendientes') await guardarCopia(listado, vigente)
    return { filtro, listado, listadoDeConteos: listado, cola, fallo: false }
  } catch {
    const guardados = await leerPendientesGuardados(idPuntoVenta)
    const listado = filtro === 'repuestos' ? null : guardados
    return { filtro, listado, listadoDeConteos: guardados, cola, fallo: filtro !== 'pendientes' || guardados === null }
  }
}

/** Los artículos salen de la instantánea del punto de venta cuando la hay, igual que en "Vender". */
async function buscarArticulos(idPuntoVenta: number, termino: string) {
  const local = await leerInstantaneaLocal(almacenDeFaltantes)
  const instantanea = local?.instantanea.idPuntoVenta === idPuntoVenta ? local.instantanea : null
  return elegirFuenteDeArticulos(instantanea, { esConsumidorFinal: true }).buscar(termino)
}

export function PantallaDeFaltantes() {
  const { puntoVenta } = usePuntoVenta()
  const { usuario } = useAuth()
  const idPuntoVenta = puntoVenta?.id ?? null
  const [filtro, setFiltro] = useState<EstadoDeFaltantes>('pendientes')
  const [datos, setDatos] = useState<Datos | null>(null)
  const [version, setVersion] = useState(0)
  const [registrando, setRegistrando] = useState(false)

  const recargar = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    let vigente = true
    if (idPuntoVenta === null) return
    void cargarDatos(idPuntoVenta, filtro, () => vigente).then((nuevos) => {
      if (vigente) setDatos(nuevos)
    })
    return () => {
      vigente = false
    }
  }, [idPuntoVenta, filtro, version])

  useEffect(() => {
    if (idPuntoVenta === null) return
    const enviar = () => void enviarFaltantes(idPuntoVenta).catch(() => undefined)
    const reconectar = () => {
      enviar()
      recargar()
    }
    const dejarDeOir = alCambiarFaltantes(recargar)
    window.addEventListener('online', reconectar)
    enviar()
    return () => {
      dejarDeOir()
      window.removeEventListener('online', reconectar)
    }
  }, [idPuntoVenta, recargar])

  const cargados = datos !== null && datos.filtro === filtro ? datos : null
  const filas = cargados ? filasDeFaltantes(cargados.listado, cargados.cola, filtro !== 'repuestos') : []
  // Sin respuesta ni copia no se conoce ningún total: la cola local sola no los da.
  const conteos = datos?.listadoDeConteos ? conteosDeFaltantes(datos.listadoDeConteos, datos.cola) : null
  const { filas: ordenadas, orden, alternar } = useOrdenamiento(filas, COLUMNAS)

  if (idPuntoVenta === null) return null

  const encabezado = (columna: string, etiqueta: string) => (
    <EncabezadoOrdenable columna={columna} orden={orden} onAlternar={alternar}>
      {etiqueta}
    </EncabezadoOrdenable>
  )

  return (
    <div className="container-fluid py-4">
      <div className="d-flex align-items-center flex-wrap gap-3 mb-3">
        <h1 className="h4 mb-0">Faltantes</h1>
        <div className="d-flex gap-1" role="group" aria-label="Estado">
          {FILTROS.map((opcion) => (
            <button
              key={opcion}
              type="button"
              className={`btn btn-sm ${filtro === opcion ? 'btn-outline-primary active' : 'btn-outline-secondary'}`}
              aria-pressed={filtro === opcion}
              onClick={() => setFiltro(opcion)}
            >
              {ETIQUETAS_DE_ESTADO_DE_FALTANTES[opcion]} {conteos && <span className="opacity-75">{conteos[opcion]}</span>}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-primary ms-auto" onClick={() => setRegistrando(true)}>
          Registrar faltante
        </button>
      </div>

      {cargados?.fallo && (
        <div className="alert alert-danger" role="alert">
          No se pudieron cargar los faltantes.
        </div>
      )}

      {cargados === null ? (
        <Cargando />
      ) : (
        <Box sinRelleno>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  {encabezado('fecha', 'Fecha')}
                  {encabezado('articulo', 'Artículo')}
                  {encabezado('observacion', 'Observación')}
                  {encabezado('cargo', 'Cargó')}
                  {encabezado('estado', 'Estado')}
                </tr>
              </thead>
              <tbody>
                {ordenadas.map((fila) => (
                  <tr key={fila.idLocal}>
                    <td className="text-body-secondary text-nowrap">{fechaDeFaltante(fila.fecha, new Date())}</td>
                    <td>
                      <div className="d-flex align-items-center gap-2">
                        <span className="fw-semibold">{fila.descripcion}</span>
                        {fila.idArticulo === null ? (
                          <span className="badge text-bg-secondary">Texto libre</span>
                        ) : (
                          <small className="text-body-secondary">{fila.codigo}</small>
                        )}
                      </div>
                    </td>
                    <td className="text-body-secondary">{fila.observacion || '—'}</td>
                    <td>{fila.cargo}</td>
                    <td>
                      <span className={`badge ${SITUACIONES[fila.situacion].clase}`}>{SITUACIONES[fila.situacion].etiqueta}</span>
                    </td>
                  </tr>
                ))}
                {ordenadas.length === 0 && !cargados.fallo && (
                  <tr>
                    <td colSpan={5} className="text-center text-body-secondary py-4">
                      Sin faltantes
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Box>
      )}

      {registrando && usuario && (
        <ModalRegistrarFaltante
          idPuntoVenta={idPuntoVenta}
          cargo={usuario.usuario}
          idUsuario={usuario.id}
          buscar={(termino) => buscarArticulos(idPuntoVenta, termino)}
          alCerrar={() => setRegistrando(false)}
        />
      )}
    </div>
  )
}
