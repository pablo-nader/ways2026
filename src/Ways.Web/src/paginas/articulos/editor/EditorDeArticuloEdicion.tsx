import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { clienteDeArticulos } from '../../../api/articulos'
import { copiaDeFalloDeTienda, quitarImagenDeArticulo, subirImagenDeArticulo, urlDeImagenDeArticuloAdmin, validarImagenDeArticulo } from '../../../api/catalogoWeb'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeFamilias } from '../../../api/familias'
import { clienteDePrecios } from '../../../api/precios'
import { puedeGestionarCatalogos } from '../../../api/tipos'
import type { ArticuloListado, CategoriaListado, FamiliaDetalle, GrupoListado, MarcaListado, ProveedorListado } from '../../../api/tipos'
import { AuthContext } from '../../../auth/AuthContext'
import { Cargando } from '../../../componentes/Cargando'
import { ConfirmacionDeBaja } from '../../../componentes/ConfirmacionDeBaja'
import { Modal } from '../../../componentes/Modal'
import { idDePanel, idDePestana } from '../../../componentes/idsDeTabs'
import { Tabs } from '../../../componentes/Tabs'
import { toast } from '../../../toasts/toasts'
import { AltaRapidaCategoria } from '../AltaRapidaCategoria'
import { AltaRapidaGrupo } from '../AltaRapidaGrupo'
import { AltaRapidaMarca } from '../AltaRapidaMarca'
import { AltaRapidaProveedor } from '../AltaRapidaProveedor'
import { AVISO_DE_FAMILIA_CAMBIO, cambioDeNominalDeDatos, desglosaCostoLaFamilia, textoDeCambioDeNominal, type CambioDeNominal } from '../familia'
import { aFormulario, type ErrorDeTecla } from '../FormularioArticulo'
import { rechazoDeTeclaTomada } from '../teclaAtajo'
import {
  cambiosQueAfectanALaFamilia,
  construirGuardadoDeEdicion,
  datosDeLaCabecera,
  estadoDeEdicion,
  filasDeMiembros,
  mensajeDeEdicionRechazada,
  motivosDeBloqueoDeEdicion,
  pestanasConCambiosDeEdicion,
  pestanasOfrecidas,
  stockDelArticulo,
  textoDeCambioEnLaFamilia,
  vigentesPorLista,
  type PestanaDeEdicion,
  type PreciosVigentes,
} from './edicionDelEditor'
import type { CatalogosDeArticulo, SituacionDelEditor } from './EditorDeArticuloNuevo'
import { costoNominalDelEditor, type EstadoDelEditor } from './estadoDelEditor'
import { PestanaCodigos } from './PestanaCodigos'
import { PestanaFamilia } from './PestanaFamilia'
import { PestanaGeneral, type PadronDeAltaRapida } from './PestanaGeneral'
import { PestanaOfertas } from './PestanaOfertas'
import { PestanaPrecios } from './PestanaPrecios'
import { calcularSugerenciaDePrecio } from './sugerenciaDePrecio'
import { useGrillaDeLaFamilia } from './useGrillaDeLaFamilia'
import { useMultiploDeRedondeo } from './useMultiploDeRedondeo'
import { useOfertasYCombos } from './useOfertasYCombos'
import { combosDelArticulo } from './ofertasYCombos'
import '../../../estilos/editor-articulo.css'

const MENSAJE_ID_INVALIDO = 'No se especificó un artículo válido.'

type Props = {
  /** `null`: el id de la URL no es un número; no hay nada que abrir. */
  idArticulo: number | null
  catalogos: CatalogosDeArticulo
  focoDeReserva: RefObject<HTMLElement | null>
  /** Pide cerrar: con cambios sin guardar la pantalla pregunta antes. */
  onCerrar: () => void
  /** El artículo cambió (guardado, o salió de su familia): la grilla se refresca. */
  onGuardado: () => void
  /** Las familias que se ofrecen cambiaron: la pantalla las vuelve a leer. */
  alCambiarLasFamilias: () => void
  onSituacion: (situacion: SituacionDelEditor) => void
}

type PreguntaDeAlcance = { campos: string[]; cambioDeNominal: CambioDeNominal | null }
type Reemplazo = { motivo: string; alcance: 'Familia' | 'SoloEste' | undefined }

function IconoDeEnlace() {
  return (
    <svg aria-hidden="true" focusable="false" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </svg>
  )
}

/**
 * Edición de un artículo en el rediseño del editor: cinco pestañas (General, Precios, Códigos, Ofertas, Familia) y UN solo
 * Guardar que escribe todo en una transacción (`PUT /api/articulos/{id}/guardado`). Ofertas, combos y la salida de la familia son
 * acciones propias de otras entidades: no entran en ese guardado. La imagen se sube o se quita justo después de él.
 *
 * Las lecturas (detalle, códigos, precios vigentes y familia) comparten un token que abrir, guardar y desmontar invalidan: la
 * respuesta de una lectura o escritura superada no se aplica. Las escrituras comparten una guarda de reentrancia (`ocupadoRef`)
 * y dejan inerte toda la ventana mientras dura la escritura.
 */
export function EditorDeArticuloEdicion({ idArticulo, catalogos, focoDeReserva, onCerrar, onGuardado, alCambiarLasFamilias, onSituacion }: Props) {
  const sesion = useContext(AuthContext)
  const puedeOfertas = sesion?.usuario != null && puedeGestionarCatalogos(sesion.usuario.rolId)

  const [errorDeDetalle, setErrorDeDetalle] = useState(idArticulo === null ? MENSAJE_ID_INVALIDO : '')
  const [detalle, setDetalle] = useState<ArticuloListado | null>(null)
  const [estado, setEstado] = useState<EstadoDelEditor | null>(null)
  const [base, setBase] = useState<EstadoDelEditor | null>(null)
  const [vigentes, setVigentes] = useState<PreciosVigentes>({})
  const [familia, setFamilia] = useState<FamiliaDetalle | null>(null)
  const [errorDeFamilia, setErrorDeFamilia] = useState('')
  const [recarga, setRecarga] = useState(0)
  const [imagenVersion, setImagenVersion] = useState<number | null>(null)
  const [pestana, setPestana] = useState<PestanaDeEdicion>('general')
  const [guardando, setGuardando] = useState(false)
  const [saliendo, setSaliendo] = useState(false)
  const [submodalAbierto, setSubmodalAbierto] = useState(false)
  const [errorDeGuardado, setErrorDeGuardado] = useState('')
  const [errorDeTecla, setErrorDeTecla] = useState<ErrorDeTecla | null>(null)
  const [errorDeImagen, setErrorDeImagen] = useState('')
  const [padron, setPadron] = useState<PadronDeAltaRapida | null>(null)
  const [pregunta, setPregunta] = useState<PreguntaDeAlcance | null>(null)
  const [reemplazo, setReemplazo] = useState<Reemplazo | null>(null)
  const [salida, setSalida] = useState<{ disparador: HTMLElement } | null>(null)
  const [errorDeSalida, setErrorDeSalida] = useState('')
  const ocupadoRef = useRef(false)
  const tokenRef = useRef(0)

  const listas = catalogos.listasPrecio
  const idDeLaFamilia = detalle?.idFamilia ?? null
  const desglosa = desglosaCostoLaFamilia(idDeLaFamilia ?? '', familia)

  const ofertasYCombos = useOfertasYCombos({ idArticulo: idArticulo ?? 0, idFamilia: idDeLaFamilia, habilitado: puedeOfertas && detalle !== null })
  const grilla = useGrillaDeLaFamilia({
    idArticulo: idArticulo ?? 0,
    codigoInterno: detalle?.codigoInterno ?? '',
    idFamilia: idDeLaFamilia,
    recarga,
    habilitado: detalle !== null,
  })

  /** Lee el artículo con sus códigos, sus precios vigentes y su familia. Con `detalleYaLeido` (la respuesta de un guardado) no lo
   * vuelve a pedir. El fallo de la familia no impide abrirlo: el artículo sigue siendo miembro, solo que sin nombre. */
  async function cargar(opciones: { detalleYaLeido?: ArticuloListado; aviso?: string } = {}) {
    if (idArticulo === null) return
    const token = (tokenRef.current += 1)
    setErrorDeDetalle('')
    try {
      const [leido, barras, proveedores, precios] = await Promise.all([
        opciones.detalleYaLeido !== undefined ? Promise.resolve(opciones.detalleYaLeido) : clienteDeArticulos.obtener(idArticulo),
        clienteDeArticulos.codigosBarra(idArticulo),
        clienteDeArticulos.codigosProveedor(idArticulo),
        clienteDePrecios.vigentes(idArticulo),
      ])
      if (tokenRef.current !== token) return

      let deLaFamilia: FamiliaDetalle | null = null
      let falloDeFamilia = ''
      if (leido.idFamilia !== null) {
        try {
          deLaFamilia = await clienteDeFamilias.obtener(leido.idFamilia)
        } catch (e) {
          falloDeFamilia = e instanceof ErrorApi ? e.message : 'No se pudo cargar la familia.'
        }
        if (tokenRef.current !== token) return
      }

      const inicial = estadoDeEdicion(leido, barras, proveedores)
      setDetalle(leido)
      setEstado(inicial)
      setBase(inicial)
      setVigentes(vigentesPorLista(precios))
      setFamilia(deLaFamilia)
      setErrorDeFamilia(falloDeFamilia)
      setRecarga((n) => n + 1)
      setErrorDeGuardado(opciones.aviso ?? '')
    } catch (e) {
      if (tokenRef.current !== token) return
      if (detalle === null) {
        setErrorDeDetalle(e instanceof ErrorApi ? e.message : 'No se pudo abrir el artículo.')
        return
      }
      // La relectura posterior a un guardado (o a un 409) falló con el editor ya abierto: no lo reemplaza. Si el guardado se
      // confirmó, el editor queda con la respuesta de ese guardado y sin lo que ya se escribió.
      if (opciones.detalleYaLeido !== undefined && estado !== null && base !== null) {
        const guardado = opciones.detalleYaLeido
        const reiniciado: EstadoDelEditor = {
          ...estado,
          formulario: aFormulario(guardado),
          disponibleVenta: guardado.disponibleVenta,
          disponibleOnline: guardado.disponibleOnline,
          precios: {},
          programados: {},
          cancelarProgramados: [],
          imagen: null,
          quitarImagen: false,
        }
        setDetalle(guardado)
        setEstado(reiniciado)
        setBase(reiniciado)
        // Los precios vigentes y los programados quedaron desconocidos: sin ellos ningún precio tipeado se descarta por igualar
        // un vigente viejo, y el historial se vuelve a pedir.
        setVigentes({})
        setRecarga((n) => n + 1)
      }
      setErrorDeGuardado('No se pudieron actualizar los datos del artículo.')
    }
  }

  useEffect(() => {
    void cargar()
    return () => {
      tokenRef.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idArticulo])

  const cargado = detalle !== null && estado !== null && base !== null
  const sucias = useMemo(
    () => (estado !== null && base !== null ? pestanasConCambiosDeEdicion(estado, base, listas, vigentes) : new Set<PestanaDeEdicion>()),
    [estado, base, listas, vigentes],
  )
  const motivos =
    estado === null
      ? []
      : motivosDeBloqueoDeEdicion(estado, {
          familias: [],
          contexto: { deFamilia: false, familiaLista: true, desglosa },
          catalogosFallidos: catalogos.erroresCatalogosRequeridos.length > 0,
        })
  const sinGuardar = sucias.size > 0
  const ocupado = guardando || saliendo || submodalAbierto
  const puedeGuardar = cargado && sinGuardar && motivos.length === 0 && !ocupado

  useEffect(() => {
    onSituacion({ sinGuardar, ocupado })
  }, [sinGuardar, ocupado, onSituacion])

  // Recarga o cierre de la pestaña del navegador: el aviso solo mientras haya cambios.
  useEffect(() => {
    if (!sinGuardar) return
    function alIntentarSalir(evento: BeforeUnloadEvent) {
      evento.preventDefault()
      evento.returnValue = ''
    }
    window.addEventListener('beforeunload', alIntentarSalir)
    return () => window.removeEventListener('beforeunload', alIntentarSalir)
  }, [sinGuardar])

  const formulario = estado?.formulario ?? null
  const margenDelGrupo = catalogos.grupos.find((g) => g.id === formulario?.idGrupo)?.margen ?? null
  const margenDelProveedor = catalogos.proveedores.find((p) => p.id === formulario?.idProveedorHabitual)?.margen ?? null
  const costoNominal = formulario === null ? null : costoNominalDelEditor(formulario, catalogos.alicuotasIva, null)
  const multiplo = useMultiploDeRedondeo(catalogos.empresas[0]?.id ?? null)
  const sugerencia = multiplo === null ? null : calcularSugerenciaDePrecio({ costoNominal, margenDelGrupo, margenDelProveedor, multiplo })

  const combos = useMemo(
    () => combosDelArticulo(ofertasYCombos.combos ?? [], idArticulo ?? 0, idDeLaFamilia),
    [ofertasYCombos.combos, idArticulo, idDeLaFamilia],
  )
  const miembros = useMemo(
    () => (familia === null || detalle === null ? [] : filasDeMiembros(familia.articulos, catalogos.marcas, grilla, detalle.id)),
    [familia, detalle, catalogos.marcas, grilla],
  )

  function elegirImagen(archivo: File | null) {
    setErrorDeImagen('')
    if (archivo !== null) {
      const rechazo = validarImagenDeArticulo(archivo)
      if (rechazo !== null) {
        setErrorDeImagen(rechazo)
        return
      }
    }
    setEstado((previo) => (previo === null ? previo : { ...previo, imagen: archivo, quitarImagen: archivo === null ? previo.quitarImagen : false }))
  }

  function pedirGuardado() {
    if (!puedeGuardar || estado === null || base === null) return
    const campos = cambiosQueAfectanALaFamilia(estado, base, listas, vigentes, desglosa)
    if (campos.length > 0) {
      setErrorDeGuardado('')
      setPregunta({ campos, cambioDeNominal: null })
      return
    }
    void guardar({})
  }

  async function guardar(opciones: { alcance?: 'Familia' | 'SoloEste'; confirmarReemplazo?: boolean }) {
    if (ocupadoRef.current || idArticulo === null || estado === null || base === null || detalle === null) return
    ocupadoRef.current = true
    const token = (tokenRef.current += 1)
    const enviado = estado
    setGuardando(true)
    setErrorDeGuardado('')
    setErrorDeTecla(null)
    let seguimiento: (() => void) | null = null

    try {
      const actualizado = await clienteDeArticulos.guardarEdicion(idArticulo, construirGuardadoDeEdicion(enviado, base, listas, vigentes, opciones))
      onGuardado()
      if (opciones.alcance === 'SoloEste') alCambiarLasFamilias()

      let tieneImagen = actualizado.tieneImagen
      if (enviado.imagen !== null) {
        try {
          await subirImagenDeArticulo(idArticulo, enviado.imagen)
          tieneImagen = true
        } catch (e) {
          toast.error(`El artículo se guardó, pero la imagen no. ${copiaDeFalloDeTienda(e, 'No se pudo subir la imagen.')}`)
        }
      } else if (enviado.quitarImagen === true) {
        try {
          await quitarImagenDeArticulo(idArticulo)
          tieneImagen = false
        } catch (e) {
          toast.error(`El artículo se guardó, pero la imagen no se quitó. ${copiaDeFalloDeTienda(e, 'No se pudo quitar la imagen.')}`)
        }
      }
      if (tokenRef.current !== token) return

      toast.exito('Artículo guardado.')
      setPregunta(null)
      setReemplazo(null)
      setImagenVersion(Date.now())
      seguimiento = () => void cargar({ detalleYaLeido: { ...actualizado, tieneImagen } })
    } catch (e) {
      if (tokenRef.current === token) seguimiento = tratarRechazo(e, enviado, opciones.alcance)
    } finally {
      ocupadoRef.current = false
      if (tokenRef.current === token) setGuardando(false)
    }

    seguimiento?.()
  }

  function tratarRechazo(e: unknown, enviado: EstadoDelEditor, alcance: 'Familia' | 'SoloEste' | undefined): (() => void) | null {
    setPregunta(null)

    if (e instanceof ErrorApi && e.estado === 409) {
      if (e.codigo === 'alcance_requerido' && alcance === undefined) {
        // El artículo es miembro de una familia que la pantalla no conocía, o el servidor ve un cambio que ella no: se pregunta ahora.
        const cambioDeNominal = cambioDeNominalDeDatos(e.datos)
        const vistos = base === null ? [] : cambiosQueAfectanALaFamilia(enviado, base, listas, vigentes, desglosa)
        // Si la pantalla no ve ningún campo compartido cambiado, la pregunta nunca queda sin texto: lo único que ve el servidor es un precio.
        const campos = vistos.length > 0 ? vistos : ['Precios']
        setPregunta({ campos, cambioDeNominal })
        return null
      }
      if (e.codigo === 'familia_cambio') return () => void cargar({ aviso: AVISO_DE_FAMILIA_CAMBIO })
      if (e.codigo === 'precio_pendiente_existe') {
        setReemplazo({ motivo: e.message, alcance })
        return null
      }
    }

    const teclaTomada = rechazoDeTeclaTomada(e, enviado.formulario)
    if (teclaTomada !== null) {
      setErrorDeTecla(teclaTomada)
      setPestana('general')
      return null
    }

    setErrorDeGuardado(mensajeDeEdicionRechazada(e, enviado.formulario.nombre))
    return null
  }

  async function sacarDeLaFamilia() {
    if (ocupadoRef.current || idArticulo === null || detalle === null || detalle.idFamilia === null) return
    ocupadoRef.current = true
    const token = (tokenRef.current += 1)
    const idFamilia = detalle.idFamilia
    setSaliendo(true)
    setErrorDeSalida('')
    let seguimiento: (() => void) | null = null

    try {
      await clienteDeFamilias.sacarArticulo(idFamilia, idArticulo)
      alCambiarLasFamilias()
      onGuardado()
      if (tokenRef.current !== token) return
      toast.exito('El artículo salió de la familia.')
      setSalida(null)
      seguimiento = () => void cargar({})
    } catch (e) {
      if (tokenRef.current === token) {
        // La familia ya no existe o el artículo ya no es de ella: lo que la pantalla muestra dejó de ser cierto.
        if (e instanceof ErrorApi && ((e.estado === 409 && e.codigo === 'familia_cambio') || e.estado === 404)) {
          setSalida(null)
          seguimiento = () => void cargar({ aviso: AVISO_DE_FAMILIA_CAMBIO })
        } else {
          setErrorDeSalida(e instanceof ErrorApi ? e.message : 'No se pudo sacar el artículo de la familia.')
        }
      }
    } finally {
      ocupadoRef.current = false
      if (tokenRef.current === token) setSaliendo(false)
    }

    seguimiento?.()
  }

  const nombreDeLaFamilia = detalle?.idFamilia == null ? null : (familia?.nombre ?? null)
  const cantidadDeLaFamilia = familia?.articulos.length ?? null
  const cantidadDeCodigos = base === null ? 0 : base.codigosBarra.length + base.codigosProveedor.length
  const cuentas: Partial<Record<PestanaDeEdicion, number | undefined>> = {
    codigos: cargado ? cantidadDeCodigos : undefined,
    ofertas: ofertasYCombos.ofertas === null || ofertasYCombos.combos === null ? undefined : ofertasYCombos.ofertas.length + combos.length,
    familia: familia === null ? undefined : familia.articulos.length,
  }
  const pestanas = pestanasOfrecidas(puedeOfertas).map((p) => ({ ...p, conCambios: sucias.has(p.clave), cuenta: cuentas[p.clave] }))
  const datosDeCabecera = detalle === null ? [] : datosDeLaCabecera(detalle.codigoInterno, stockDelArticulo(grilla, detalle.id))

  const pie = cargado ? (
    <>
      <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={onCerrar}>
        Cancelar
      </button>
      <button type="button" className="btn btn-primary" disabled={!puedeGuardar} onClick={pedirGuardado}>
        {guardando ? 'Guardando…' : 'Guardar'}
      </button>
    </>
  ) : undefined

  return (
    <>
      <Modal titulo={detalle?.nombre ?? 'Artículo'} tamano="xl" desplazable ocupado={ocupado} focoDeReserva={focoDeReserva} onCerrar={onCerrar} pie={pie}>
        {errorDeDetalle ? (
          <>
            <div className="alert alert-danger" role="alert">
              {errorDeDetalle}
            </div>
            <button type="button" className="btn btn-outline-secondary" onClick={onCerrar}>
              Volver al listado
            </button>
          </>
        ) : !cargado || estado === null || detalle === null ? (
          <Cargando texto="Cargando artículo…" />
        ) : (
          <>
            <div className="ws-ed-cabecera">
              <div className="ws-ed-fila-familia">
                <span className={`ws-ed-pildora ${detalle.activo ? 'ws-ed-pildora-ok' : 'ws-ed-pildora-neutra'}`}>{detalle.activo ? 'Activo' : 'Inactivo'}</span>
                {detalle.idFamilia !== null && (
                  <span className="ws-ed-chip-familia">
                    <IconoDeEnlace />
                    {nombreDeLaFamilia ?? 'Familia'}
                  </span>
                )}
              </div>
              <div className="ws-ed-datos">
                {datosDeCabecera.map((dato) => (
                  <span key={dato}>{dato}</span>
                ))}
              </div>
              <Tabs pestanas={pestanas} activa={pestana} onCambiar={(clave) => setPestana(clave as PestanaDeEdicion)} etiqueta="Secciones del artículo" idBase="ed" />
            </div>

            {catalogos.erroresCatalogosRequeridos.length > 0 && (
              <div className="alert alert-warning" role="alert">
                {catalogos.erroresCatalogosRequeridos.join(' ')} El guardado va a quedar bloqueado hasta que se puedan cargar — {catalogos.consejoDeReintento}.
              </div>
            )}
            {catalogos.avisoListasPrecio && (
              <div className="alert alert-warning" role="alert">
                {catalogos.avisoListasPrecio}
              </div>
            )}
            {errorDeGuardado && (
              <div className="alert alert-danger" role="alert">
                {errorDeGuardado}
              </div>
            )}

            <fieldset className="ws-ed-contenido" disabled={guardando || saliendo}>
              <div role="tabpanel" id={idDePanel('ed', pestana)} aria-labelledby={idDePestana('ed', pestana)}>
                {pestana === 'general' && (
                  <PestanaGeneral
                    estado={estado}
                    alCambiar={(actualizar) => setEstado((previo) => (previo === null ? previo : actualizar(previo)))}
                    areas={catalogos.areas}
                    categorias={catalogos.categorias}
                    marcas={catalogos.marcas}
                    grupos={catalogos.grupos}
                    proveedores={catalogos.proveedores}
                    proveedoresTruncados={catalogos.proveedoresTruncados}
                    empresas={catalogos.empresas}
                    deFamilia={false}
                    errorDeTecla={errorDeTecla}
                    errorDeImagen={errorDeImagen}
                    onElegirImagen={elegirImagen}
                    onAlta={setPadron}
                    edicion={{ urlDeLaImagen: detalle.tieneImagen ? urlDeImagenDeArticuloAdmin(detalle.id, imagenVersion) : null }}
                  />
                )}
                {pestana === 'precios' && (
                  <PestanaPrecios
                    estado={estado}
                    alCambiar={(actualizar) => setEstado((previo) => (previo === null ? previo : actualizar(previo)))}
                    alicuotasIva={catalogos.alicuotasIva}
                    listasPrecio={catalogos.listasPrecio}
                    deFamilia={false}
                    desglosa={desglosa}
                    costoNominal={costoNominal}
                    sugerencia={sugerencia}
                    edicion={{ idArticulo: detalle.id, vigentes, recarga }}
                  />
                )}
                {pestana === 'codigos' && (
                  <PestanaCodigos
                    estado={estado}
                    alCambiar={(actualizar) => setEstado((previo) => (previo === null ? previo : actualizar(previo)))}
                    proveedores={catalogos.proveedores}
                  />
                )}
                {pestana === 'ofertas' && puedeOfertas && (
                  <PestanaOfertas
                    idArticulo={detalle.id}
                    nombreArticulo={detalle.nombre}
                    unidadVenta={detalle.unidadVenta}
                    activo={detalle.activo}
                    familia={detalle.idFamilia === null ? null : { id: detalle.idFamilia, nombre: nombreDeLaFamilia }}
                    ofertas={ofertasYCombos.ofertas}
                    combos={ofertasYCombos.combos}
                    errorDeOfertas={ofertasYCombos.errorDeOfertas}
                    errorDeCombos={ofertasYCombos.errorDeCombos}
                    recargarOfertas={ofertasYCombos.recargarOfertas}
                    recargarCombos={ofertasYCombos.recargarCombos}
                    alAbrirSubmodal={setSubmodalAbierto}
                    bloqueado={guardando || saliendo}
                  />
                )}
                {pestana === 'familia' && (
                  <PestanaFamilia
                    familia={detalle.idFamilia === null ? null : { nombre: nombreDeLaFamilia, cantidad: cantidadDeLaFamilia }}
                    miembros={miembros}
                    errorDeFamilia={errorDeFamilia}
                    bloqueado={guardando || saliendo}
                    onSacar={(disparador) => {
                      setErrorDeSalida('')
                      setSalida({ disparador })
                    }}
                  />
                )}
              </div>
            </fieldset>
          </>
        )}
      </Modal>

      {pregunta !== null && (
        <Modal
          titulo="Cambio en la familia"
          ocupado={guardando}
          onCerrar={() => setPregunta(null)}
          pie={
            <>
              <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={() => setPregunta(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-outline-warning" disabled={guardando} onClick={() => void guardar({ alcance: 'SoloEste' })}>
                Solo este (sale de la familia)
              </button>
              <button type="button" className="btn btn-primary" disabled={guardando} onClick={() => void guardar({ alcance: 'Familia' })}>
                Toda la familia
              </button>
            </>
          }
        >
          <p className="mb-0">{textoDeCambioEnLaFamilia(pregunta.campos, cantidadDeLaFamilia)}</p>
          {pregunta.cambioDeNominal !== null && <p className="mb-0 mt-2">{textoDeCambioDeNominal(pregunta.cambioDeNominal)}.</p>}
        </Modal>
      )}

      {reemplazo !== null && (
        <ConfirmacionDeBaja
          titulo="el precio programado"
          pregunta="Reemplazar"
          nota={reemplazo.motivo || null}
          etiquetaConfirmar="Reemplazar"
          etiquetaEnCurso="Reemplazando…"
          ocupado={guardando}
          onConfirmar={() => void guardar({ alcance: reemplazo.alcance, confirmarReemplazo: true })}
          onCancelar={() => setReemplazo(null)}
        />
      )}

      {salida !== null && (
        <ConfirmacionDeBaja
          titulo={`"${detalle?.nombre ?? 'el artículo'}" de ${nombreDeLaFamilia === null ? 'su familia' : `la familia "${nombreDeLaFamilia}"`}`}
          pregunta="Sacar"
          nota={
            sinGuardar
              ? 'El artículo queda sin familia y conserva sus valores y sus precios. Se descartan los cambios sin guardar.'
              : 'El artículo queda sin familia y conserva sus valores y sus precios.'
          }
          etiquetaConfirmar="Confirmar salida"
          etiquetaEnCurso="Sacando…"
          ocupado={saliendo}
          disparador={salida.disparador}
          error={errorDeSalida || null}
          onConfirmar={() => void sacarDeLaFamilia()}
          onCancelar={() => {
            if (!saliendo) setSalida(null)
          }}
        />
      )}

      {padron === 'categoria' && (
        <AltaRapidaCategoria
          categorias={catalogos.categorias.filter((c) => c.activo)}
          onCreado={(nueva: CategoriaListado) => {
            catalogos.alCrearCategoria(nueva)
            setEstado((previo) => (previo === null ? previo : { ...previo, formulario: { ...previo.formulario, idCategoria: nueva.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
      {padron === 'marca' && (
        <AltaRapidaMarca
          onCreado={(nueva: MarcaListado) => {
            catalogos.alCrearMarca(nueva)
            setEstado((previo) => (previo === null ? previo : { ...previo, formulario: { ...previo.formulario, idMarca: nueva.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
      {padron === 'grupo' && (
        <AltaRapidaGrupo
          onCreado={(nuevo: GrupoListado) => {
            catalogos.alCrearGrupo(nuevo)
            setEstado((previo) => (previo === null ? previo : { ...previo, formulario: { ...previo.formulario, idGrupo: nuevo.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
      {padron === 'proveedor' && (
        <AltaRapidaProveedor
          onCreado={(nuevo: ProveedorListado) => {
            catalogos.alCrearProveedor(nuevo)
            setEstado((previo) => (previo === null ? previo : { ...previo, formulario: { ...previo.formulario, idProveedorHabitual: nuevo.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
    </>
  )
}
