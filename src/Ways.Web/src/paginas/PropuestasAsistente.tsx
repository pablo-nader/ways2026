import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { ErrorApi } from '../api/cliente'
import {
  clienteDePropuestasAsistente,
  esColumnaOrdenableDePropuestas,
  ETIQUETAS_DE_ESTADO_DE_PROPUESTA,
  ETIQUETAS_DE_TIPO_DE_PROPUESTA,
  etiquetaDeTipoDePropuesta,
  filtrosDePropuestasVacios,
  paresDelPayload,
  type EstadoDePropuesta,
  type FiltrosDePropuestas,
  type OrdenDePropuestas,
  type PropuestaDeAsistente,
} from '../api/propuestasAsistente'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { EncabezadoOrdenable, FilaDeFiltros } from '../componentes/grilla'
import type { DefinicionDeFiltro, ValoresDeFiltro } from '../componentes/grilla'
import { PaginadorDeServidor } from '../componentes/grilla/PaginadorDeServidor'
import { useGrillaDeServidor } from '../componentes/grilla/useGrillaDeServidor'
import { Modal } from '../componentes/Modal'
import { fechaHoraATexto } from '../formato/fechas'
import { toast } from '../toasts/toasts'

const CLAVES_DE_BORRADOR = ['resumen'] as const satisfies readonly (keyof FiltrosDePropuestas)[]

/** Una celda por columna del `<thead>`, en su orden; las que no filtran van en `null`. */
const CELDAS_DE_FILTROS = [null, 'tipo', 'resumen', null, 'estado', null, null] as const

const COLUMNAS_FILTRABLES: Record<string, DefinicionDeFiltro> = {
  tipo: {
    etiqueta: 'Tipo',
    opciones: Object.entries(ETIQUETAS_DE_TIPO_DE_PROPUESTA).map(([valor, etiqueta]) => ({ valor, etiqueta })),
  },
  resumen: { etiqueta: 'Resumen' },
  estado: {
    etiqueta: 'Estado',
    opciones: Object.entries(ETIQUETAS_DE_ESTADO_DE_PROPUESTA).map(([valor, etiqueta]) => ({ valor, etiqueta })),
  },
}

const CLASE_DE_ESTADO: Record<EstadoDePropuesta, string> = {
  pendiente: 'text-bg-warning',
  confirmada: 'text-bg-success',
  descartada: 'text-bg-secondary',
  vencida: 'text-bg-dark',
}

type TipoDeAccion = 'confirmar' | 'descartar'
type Accion = { tipo: TipoDeAccion; propuesta: PropuestaDeAsistente }

const TEXTOS_DE_ACCION: Record<
  TipoDeAccion,
  { pregunta: string; etiqueta: string; enCurso: string; encabezado: string; exito: string; error: string }
> = {
  confirmar: {
    pregunta: 'Confirmar',
    etiqueta: 'Confirmar',
    enCurso: 'Confirmando…',
    encabezado: 'Confirmar propuesta',
    exito: 'Propuesta confirmada.',
    error: 'No se pudo confirmar la propuesta.',
  },
  descartar: {
    pregunta: 'Descartar',
    etiqueta: 'Descartar',
    enCurso: 'Descartando…',
    encabezado: 'Descartar propuesta',
    exito: 'Propuesta descartada.',
    error: 'No se pudo descartar la propuesta.',
  },
}

function consultarPropuestas(filtros: FiltrosDePropuestas, orden: OrdenDePropuestas) {
  return clienteDePropuestasAsistente.listar(filtros, orden)
}

function nombreDelAutor(propuesta: PropuestaDeAsistente): string {
  return propuesta.nombreAutor ?? `#${propuesta.idUsuarioAutor}`
}

function idDeLaUrl(valor: string | null): number | null {
  return valor !== null && /^\d+$/.test(valor) ? Number(valor) : null
}

type Detalle = { id: number; propuesta: PropuestaDeAsistente | null; error: string }

/**
 * Bandeja de propuestas del asistente: lo que el conector propone y una persona confirma o descarta acá. Filtra, ordena y pagina en el
 * servidor. Confirmar o descartar deja inerte toda la pantalla desde el clic hasta que el refresco posterior aterrizó, y un doble
 * clic lo absorbe el ref síncrono; la respuesta de la escritura no se gatea porque nada puede reemplazar la pantalla durante ese
 * lapso y no navega. El detalle vive en `?id=N` y es una lectura con su propia generación.
 */
export function PropuestasAsistente() {
  const [parametros, setParametros] = useSearchParams()
  const idDetalle = idDeLaUrl(parametros.get('id'))

  const grilla = useGrillaDeServidor({
    filtrosVacios: filtrosDePropuestasVacios,
    clavesDeBorrador: CLAVES_DE_BORRADOR,
    consultar: consultarPropuestas,
    esColumna: esColumnaOrdenableDePropuestas,
    mensajeDeError: 'No se pudieron cargar las propuestas.',
  })
  const { filtros, borrador, orden, pagina, cargando, cargaInicialHecha, error } = grilla

  const [accion, setAccion] = useState<Accion | null>(null)
  const [disparador, setDisparador] = useState<HTMLElement | null>(null)
  const [ejecutando, setEjecutando] = useState(false)
  const [errorDeAccion, setErrorDeAccion] = useState('')
  const ejecutandoRef = useRef(false)

  const [detalle, setDetalle] = useState<Detalle | null>(null)
  const [versionDelDetalle, setVersionDelDetalle] = useState(0)

  useEffect(() => {
    if (idDetalle === null) {
      setDetalle(null)
      return
    }
    let vigente = true
    clienteDePropuestasAsistente.obtener(idDetalle).then(
      (propuesta) => {
        if (vigente) setDetalle({ id: idDetalle, propuesta, error: '' })
      },
      (e) => {
        if (vigente) {
          setDetalle({
            id: idDetalle,
            propuesta: null,
            error: e instanceof ErrorApi ? e.message : 'No se pudo cargar la propuesta.',
          })
        }
      },
    )

    return () => {
      vigente = false
    }
  }, [idDetalle, versionDelDetalle])

  const bloqueado = accion !== null || ejecutando
  const filasInertes = bloqueado || cargando

  function abrirDetalle(id: number) {
    setParametros((previos) => {
      const siguientes = new URLSearchParams(previos)
      siguientes.set('id', String(id))

      return siguientes
    })
  }

  function cerrarDetalle() {
    setParametros(
      (previos) => {
        const siguientes = new URLSearchParams(previos)
        siguientes.delete('id')

        return siguientes
      },
      { replace: true },
    )
  }

  function pedirAccion(tipo: TipoDeAccion, propuesta: PropuestaDeAsistente, origen: HTMLElement) {
    setDisparador(origen)
    setErrorDeAccion('')
    setAccion({ tipo, propuesta })
  }

  function cancelarAccion() {
    setAccion(null)
    setDisparador(null)
    setErrorDeAccion('')
  }

  async function resolver() {
    if (accion === null || ejecutandoRef.current) return
    ejecutandoRef.current = true
    setEjecutando(true)
    setErrorDeAccion('')
    const { tipo, propuesta } = accion
    const textos = TEXTOS_DE_ACCION[tipo]
    try {
      try {
        if (tipo === 'confirmar') await clienteDePropuestasAsistente.confirmar(propuesta.id)
        else await clienteDePropuestasAsistente.descartar(propuesta.id)
      } catch (e) {
        setErrorDeAccion(e instanceof ErrorApi ? e.message : textos.error)
        // 404 y 409 dicen que la fila quedó vieja; sin respuesta o con un 5xx la escritura pudo haber entrado.
        if (!(e instanceof ErrorApi) || e.estado === 404 || e.estado === 409 || e.estado >= 500) {
          setVersionDelDetalle((v) => v + 1)
          await grilla.recargar()
        }
        return
      }
      setAccion(null)
      setDisparador(null)
      toast.exito(textos.exito)
      setVersionDelDetalle((v) => v + 1)
      await grilla.recargar()
    } finally {
      ejecutandoRef.current = false
      setEjecutando(false)
    }
  }

  const hayFiltros = filtros.estado !== 'pendiente' || filtros.tipo !== '' || borrador.resumen.trim() !== ''
  const valoresDeFiltro: ValoresDeFiltro = { tipo: filtros.tipo, resumen: borrador.resumen, estado: filtros.estado }

  function cambiarFiltro(columna: string, valor: string) {
    if (columna === 'resumen') grilla.cambiarBorrador({ resumen: valor })
    else if (columna === 'tipo') grilla.cambiarFiltro({ tipo: valor })
    else if (columna === 'estado') grilla.cambiarFiltro({ estado: valor as EstadoDePropuesta | '' })
  }

  const encabezado = (columna: string, titulo: string) => (
    <EncabezadoOrdenable columna={columna} orden={orden} onAlternar={grilla.alternarOrden}>
      {titulo}
    </EncabezadoOrdenable>
  )

  const botonesDeAccion = (propuesta: PropuestaDeAsistente, tamanio: '' | ' btn-sm' = ' btn-sm') => (
    <>
      <button
        type="button"
        className={`btn${tamanio} btn-primary me-1`}
        aria-label={`Confirmar la propuesta ${propuesta.id}`}
        disabled={filasInertes}
        onClick={(evento) => pedirAccion('confirmar', propuesta, evento.currentTarget)}
      >
        Confirmar
      </button>
      <button
        type="button"
        className={`btn${tamanio} btn-outline-secondary`}
        aria-label={`Descartar la propuesta ${propuesta.id}`}
        disabled={filasInertes}
        onClick={(evento) => pedirAccion('descartar', propuesta, evento.currentTarget)}
      >
        Descartar
      </button>
    </>
  )

  const propuestaDelDetalle = detalle !== null && detalle.id === idDetalle ? detalle : null

  return (
    <div className="container-fluid py-4">
      <Box titulo="Propuestas del asistente" variante="inverse">
        {error && (
          <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => void grilla.recargar()}>
              Reintentar
            </button>
          </div>
        )}

        {cargando && !cargaInicialHecha ? (
          <Cargando />
        ) : (
          <>
            <div className="table-responsive">
              <table className="table table-striped table-hover table-bordered align-middle">
                <thead>
                  <tr>
                    {encabezado('creada', 'Fecha')}
                    {encabezado('tipo', 'Tipo')}
                    {encabezado('resumen', 'Resumen')}
                    {encabezado('autor', 'Autor')}
                    {encabezado('estado', 'Estado')}
                    {encabezado('vence', 'Vence')}
                    <th scope="col" className="text-end">
                      Acciones
                    </th>
                  </tr>
                  <FilaDeFiltros
                    celdas={CELDAS_DE_FILTROS}
                    columnas={COLUMNAS_FILTRABLES}
                    filtros={valoresDeFiltro}
                    onCambio={cambiarFiltro}
                    onLimpiar={grilla.limpiar}
                    hayFiltros={hayFiltros}
                    deshabilitado={bloqueado}
                  />
                </thead>
                <tbody style={cargando ? { opacity: 0.6 } : undefined}>
                  {pagina?.items.map((p) => (
                    <tr key={p.id}>
                      <td className="text-nowrap">{fechaHoraATexto(p.creadaEl)}</td>
                      <td>{etiquetaDeTipoDePropuesta(p.tipo)}</td>
                      <td>{p.resumen}</td>
                      <td>{nombreDelAutor(p)}</td>
                      <td>
                        <span className={`badge ${CLASE_DE_ESTADO[p.estado]}`}>{ETIQUETAS_DE_ESTADO_DE_PROPUESTA[p.estado]}</span>
                      </td>
                      <td className="text-nowrap">{fechaHoraATexto(p.venceEl)}</td>
                      <td className="text-end text-nowrap">
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-secondary me-1"
                          aria-label={`Ver la propuesta ${p.id}`}
                          disabled={filasInertes}
                          onClick={() => abrirDetalle(p.id)}
                        >
                          Ver
                        </button>
                        {p.estado === 'pendiente' && botonesDeAccion(p)}
                      </td>
                    </tr>
                  ))}
                  {pagina !== null && pagina.items.length === 0 && (
                    <tr>
                      <td colSpan={7} className="text-center text-muted py-4">
                        Sin propuestas
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {pagina && (
              <PaginadorDeServidor
                pagina={pagina.pagina}
                tamanio={filtros.tamanio}
                total={pagina.total}
                sustantivo="propuesta"
                etiquetaDeTamanio="Propuestas por página"
                inerte={filasInertes}
                onTamanio={grilla.cambiarTamanio}
                onPagina={grilla.cambiarPagina}
              />
            )}
          </>
        )}
      </Box>

      {idDetalle !== null && (
        <Modal
          titulo={`Propuesta ${idDetalle}`}
          tamano="lg"
          ocupado={ejecutando}
          onCerrar={cerrarDetalle}
          pie={
            <>
              {propuestaDelDetalle?.propuesta?.estado === 'pendiente' && botonesDeAccion(propuestaDelDetalle.propuesta, '')}
              <button type="button" className="btn btn-outline-secondary" disabled={ejecutando} onClick={cerrarDetalle}>
                Cerrar
              </button>
            </>
          }
        >
          {propuestaDelDetalle === null ? (
            <Cargando />
          ) : propuestaDelDetalle.propuesta === null ? (
            <div className="alert alert-danger mb-0" role="alert">
              {propuestaDelDetalle.error}
            </div>
          ) : (
            <DetalleDeLaPropuesta propuesta={propuestaDelDetalle.propuesta} />
          )}
        </Modal>
      )}

      {accion && (
        <ConfirmacionDeBaja
          titulo={`la propuesta ${accion.propuesta.id}: ${accion.propuesta.resumen}`}
          pregunta={TEXTOS_DE_ACCION[accion.tipo].pregunta}
          nota={null}
          encabezado={TEXTOS_DE_ACCION[accion.tipo].encabezado}
          etiquetaConfirmar={TEXTOS_DE_ACCION[accion.tipo].etiqueta}
          etiquetaEnCurso={TEXTOS_DE_ACCION[accion.tipo].enCurso}
          ocupado={ejecutando}
          disparador={disparador}
          error={errorDeAccion}
          onConfirmar={() => void resolver()}
          onCancelar={cancelarAccion}
        />
      )}
    </div>
  )
}

function DetalleDeLaPropuesta({ propuesta }: { propuesta: PropuestaDeAsistente }) {
  const datos: [string, string][] = [
    ['Resumen', propuesta.resumen],
    ['Tipo', etiquetaDeTipoDePropuesta(propuesta.tipo)],
    ['Autor', nombreDelAutor(propuesta)],
    ['Creada', fechaHoraATexto(propuesta.creadaEl)],
    ['Vence', fechaHoraATexto(propuesta.venceEl)],
    ['Estado', ETIQUETAS_DE_ESTADO_DE_PROPUESTA[propuesta.estado]],
  ]
  if (propuesta.resueltaEl !== null) datos.push(['Resuelta', fechaHoraATexto(propuesta.resueltaEl)])
  if (propuesta.idEntidadResultante !== null) datos.push(['Entidad resultante', `#${propuesta.idEntidadResultante}`])
  const payload = paresDelPayload(propuesta.payload)

  return (
    <>
      <dl className="row mb-0">
        {datos.map(([etiqueta, valor]) => (
          <div key={etiqueta} className="row mb-1">
            <dt className="col-sm-4">{etiqueta}</dt>
            <dd className="col-sm-8 mb-0">{valor}</dd>
          </div>
        ))}
      </dl>
      {payload.length > 0 && (
        <>
          <h3 className="h6 mt-3">Datos</h3>
          <dl className="row mb-0" aria-label="Datos de la propuesta">
            {payload.map(([etiqueta, valor]) => (
              <div key={etiqueta} className="row mb-1">
                <dt className="col-sm-4">{etiqueta}</dt>
                <dd className="col-sm-8 mb-0">{valor}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </>
  )
}
