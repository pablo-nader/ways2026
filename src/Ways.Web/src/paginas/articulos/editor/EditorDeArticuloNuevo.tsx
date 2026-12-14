import { useEffect, useRef, useState, type RefObject } from 'react'
import { subirImagenDeArticulo, quitarImagenDeArticulo, copiaDeFalloDeTienda, validarImagenDeArticulo } from '../../../api/catalogoWeb'
import { clienteDeArticulos } from '../../../api/articulos'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeComposicion } from '../../../api/composicion'
import type { ArticuloListado, CategoriaListado, FamiliaDetalle, GrupoListado, ProveedorListado } from '../../../api/tipos'
import { Modal } from '../../../componentes/Modal'
import { idDePanel, idDePestana } from '../../../componentes/idsDeTabs'
import { Tabs } from '../../../componentes/Tabs'
import { useIdDePuntoVentaDeSesion } from '../../../puntoVenta/useIdDePuntoVentaDeSesion'
import { toast } from '../../../toasts/toasts'
import { AltaRapidaCategoria } from '../AltaRapidaCategoria'
import { AltaRapidaGrupo } from '../AltaRapidaGrupo'
import { AltaRapidaProveedor } from '../AltaRapidaProveedor'
import {
  avisoDeValoresDistintos,
  camposNombradosEnMensaje,
  CAMPOS_COMPARTIDOS,
  CODIGOS_DE_CONFLICTO_DE_ALTA,
  familiaDelArticulo,
  mensajeDeAlta,
  motivoDeFamiliaNoElegible,
  valoresDeFamiliaAFormulario,
} from '../familia'
import type { ErrorDeTecla, Formulario } from '../FormularioArticulo'
import { rechazoDeTeclaTomada } from '../teclaAtajo'
import type { useCatalogosDeArticulo } from '../useCatalogosDeArticulo'
import { useFamiliasDelFormulario } from '../useFamiliasDelFormulario'
import {
  conDefaultsTardios,
  construirGuardadoDeAlta,
  contextoDeBloqueo,
  costoNominalDelEditor,
  estadoConFamilia,
  estadoInicial,
  mensajeDeGuardadoRechazado,
  motivosDeBloqueo,
  PESTANAS_DEL_EDITOR,
  pestanasConCambios,
  sinCostoCargado,
  type EstadoDelEditor,
  type PestanaDelEditor,
} from './estadoDelEditor'
import { construirGuardadoDeEdicion } from './edicionDelEditor'
import { PasoDeFamilia } from './PasoDeFamilia'
import { PestanaCodigos } from './PestanaCodigos'
import { PestanaGeneral, type PadronDeAltaRapida } from './PestanaGeneral'
import { nombreVigente } from '../nombre/nombreDeArticulo'
import { PestanaPrecios } from './PestanaPrecios'
import { calcularSugerenciaDePrecio } from './sugerenciaDePrecio'
import { useMultiploDeRedondeo } from './useMultiploDeRedondeo'
import { alcanzaTotal, costoTotal, motivoDeComposicionNoAdmitida, motivoDeRecetaNoGuardable } from '../composicion/modeloDeComposicion'
import { useComposicion } from '../composicion/useComposicion'
import { PestanaComposicion } from './PestanaComposicion'
import '../../../estilos/editor-articulo.css'

export type CatalogosDeArticulo = ReturnType<typeof useCatalogosDeArticulo>

/** Lo que la pantalla necesita saber del editor para decidir si se puede cerrar. `pestanasSinGuardar` nombra las pestañas con
 * cambios, separadas por coma. */
export type SituacionDelEditor = { sinGuardar: boolean; ocupado: boolean; pestanasSinGuardar: string }

type Props = {
  catalogos: CatalogosDeArticulo
  focoDeReserva: RefObject<HTMLElement | null>
  /** Pide cerrar: con cambios sin guardar la pantalla pregunta antes. */
  onCerrar: () => void
  /** "Guardar" salió bien: la pantalla cierra el editor. */
  onCreado: () => void
  /** Cualquier guardado salió bien, también el de "Guardar y cargar otro": la grilla se refresca. */
  onGuardado: () => void
  onSituacion: (situacion: SituacionDelEditor) => void
}

const CLAVES_DE_LA_FAMILIA: readonly (keyof Formulario)[] = [...CAMPOS_COMPARTIDOS.map((c) => c.clave), 'idFamilia', 'nombreFamiliaNueva']

/** Toma de `nuevo` lo que depende de la familia (los dieciséis campos compartidos, la familia y sus precios) y deja todo lo
 * propio del artículo como estaba. */
function conLaFamiliaDe(previo: EstadoDelEditor, nuevo: EstadoDelEditor): EstadoDelEditor {
  const formulario: Record<string, unknown> = { ...previo.formulario }
  for (const clave of CLAVES_DE_LA_FAMILIA) formulario[clave] = nuevo.formulario[clave]
  return { ...previo, formulario: formulario as Formulario, precios: nuevo.precios }
}

/** Deja al artículo sin familia: conserva los valores que tenía, que vuelven a poder editarse, y descarta los precios que eran de la familia. */
function sinFamilia(previo: EstadoDelEditor, nombreNueva: string): EstadoDelEditor {
  return {
    ...previo,
    formulario: { ...previo.formulario, idFamilia: '', nombreFamiliaNueva: nombreNueva },
    precios: previo.formulario.idFamilia === '' ? previo.precios : {},
  }
}

function IconoDeEnlace() {
  return (
    <svg aria-hidden="true" focusable="false" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </svg>
  )
}

/**
 * Alta de un artículo en el rediseño del editor: primero la familia, después tres pestañas (General, Precios, Códigos) y UN
 * solo Guardar que escribe todo en una transacción (`POST /api/articulos/guardado`). La imagen, si se eligió, se sube justo
 * después de ese guardado.
 *
 * El guardado comparte una única guarda de reentrancia (`guardandoRef`) y un token (`tokenRef`) que elegir familia, guardar y
 * desmontar invalidan: la respuesta de una lectura o escritura superada no se aplica.
 */
export function EditorDeArticuloNuevo({ catalogos, focoDeReserva, onCerrar, onCreado, onGuardado, onSituacion }: Props) {
  const { areaPorDefecto, alicuotaPorDefecto } = catalogos
  const defaults = { idArea: areaPorDefecto, idAlicuotaIva: alicuotaPorDefecto }
  const familias = useFamiliasDelFormulario()

  const [paso, setPaso] = useState<'familia' | 'formulario'>('familia')
  const [pestana, setPestana] = useState<PestanaDelEditor | 'composicion'>('general')
  const [estado, setEstado] = useState<EstadoDelEditor>(() => estadoInicial(defaults))
  /** El alta tal como quedó al elegir la familia: contra ella se decide qué pestañas tienen cambios. */
  const [base, setBase] = useState<EstadoDelEditor>(estado)
  const [eligiendo, setEligiendo] = useState(false)
  const [motivoDeFamilia, setMotivoDeFamilia] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [errorDeGuardado, setErrorDeGuardado] = useState('')
  const [errorDeTecla, setErrorDeTecla] = useState<ErrorDeTecla | null>(null)
  const [errorDeImagen, setErrorDeImagen] = useState('')
  const [padron, setPadron] = useState<PadronDeAltaRapida | null>(null)
  /** El artículo ya se creó como compuesto y quedó pendiente su receta: reintentar no vuelve a crearlo. `enviado` es lo último
   * que el servidor confirmó de sus datos. */
  const [creado, setCreado] = useState<{ articulo: ArticuloListado; enviado: EstadoDelEditor } | null>(null)
  const idPuntoVenta = useIdDePuntoVentaDeSesion()
  const composicion = useComposicion({ idArticulo: null, idPuntoVenta })
  const compuesto = composicion.borrador.compuesto
  const eligiendoRef = useRef(false)
  const guardandoRef = useRef(false)
  const tokenRef = useRef(0)
  const busquedaDeFamiliaRef = useRef<HTMLInputElement>(null)

  useEffect(
    () => () => {
      tokenRef.current += 1
    },
    [],
  )

  // El área y la alícuota por defecto pueden llegar después de abrir el alta: completan solo lo que sigue vacío, también en la
  // base, para que el autocompletado no cuente como un cambio sin guardar.
  useEffect(() => {
    setEstado((previo) => conDefaultsTardios(previo, { idArea: areaPorDefecto, idAlicuotaIva: alicuotaPorDefecto }))
    setBase((previo) => conDefaultsTardios(previo, { idArea: areaPorDefecto, idAlicuotaIva: alicuotaPorDefecto }))
  }, [areaPorDefecto, alicuotaPorDefecto])

  const formulario = estado.formulario
  const contexto = contextoDeBloqueo(formulario, familias.detalle)
  const sucias = pestanasConCambios(estado, creado?.enviado ?? base)
  const motivos = motivosDeBloqueo(estado, {
    sinCostoPropio: compuesto,
    familias: familias.opciones,
    contexto,
    catalogosFallidos: catalogos.erroresCatalogosRequeridos.length > 0,
  })
  const articuloDeLaReceta = {
    unidadVenta: formulario.unidadVenta,
    controlaLote: formulario.controlaLote,
    enFamilia: formulario.idFamilia !== '' || formulario.nombreFamiliaNueva !== '',
  }
  const motivoDeReceta = motivoDeRecetaNoGuardable(composicion.borrador, articuloDeLaReceta)
  // El alta mandó el costo vacío: apagado el interruptor, el tipeado todavía falta escribirlo.
  const costoPendiente = creado !== null && !compuesto && formulario.costoLista.trim() !== ''
  const puedeGuardar =
    (creado !== null || sucias.size > 0 || composicion.sucia) && motivos.length === 0 && motivoDeReceta === null && !guardando && !eligiendo

  const sinGuardar = sucias.size > 0 || composicion.sucia || costoPendiente
  const ocupado = guardando || eligiendo
  const pestanasSinGuardar = PESTANAS_DEL_EDITOR.flatMap((p) => [
    ...(sucias.has(p.clave) || (p.clave === 'precios' && costoPendiente) ? [p.etiqueta] : []),
    ...(p.clave === 'general' && composicion.sucia ? ['Composición'] : []),
  ]).join(', ')
  useEffect(() => {
    onSituacion({ sinGuardar, ocupado, pestanasSinGuardar })
  }, [sinGuardar, ocupado, pestanasSinGuardar, onSituacion])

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

  const margenDelGrupo = catalogos.grupos.find((g) => g.id === formulario.idGrupo)?.margen ?? null
  const margenDelProveedor = catalogos.proveedores.find((p) => p.id === formulario.idProveedorHabitual)?.margen ?? null
  const costoNominal = compuesto
    ? costoTotal(composicion.borrador.filas)
    : costoNominalDelEditor(formulario, catalogos.alicuotasIva, familias.detalle)
  const multiplo = useMultiploDeRedondeo(catalogos.empresas[0]?.id ?? null)
  const sugerencia =
    multiplo === null ? null : calcularSugerenciaDePrecio({ costoNominal, margenDelGrupo, margenDelProveedor, multiplo })

  function aplicarAEstadoYBase(transformar: (previo: EstadoDelEditor) => EstadoDelEditor) {
    setEstado(transformar)
    setBase(transformar)
  }

  function volverAlFormulario() {
    setPaso('formulario')
    setPestana('general')
  }

  function elegirSinFamilia() {
    tokenRef.current += 1
    familias.descartarDetalle()
    setMotivoDeFamilia('')
    aplicarAEstadoYBase((previo) => sinFamilia(previo, ''))
    volverAlFormulario()
  }

  function elegirFamiliaNueva(nombre: string) {
    tokenRef.current += 1
    familias.descartarDetalle()
    setMotivoDeFamilia('')
    aplicarAEstadoYBase((previo) => sinFamilia(previo, nombre))
    volverAlFormulario()
  }

  async function elegirFamilia(idFamilia: number) {
    if (eligiendoRef.current || guardandoRef.current) return
    eligiendoRef.current = true
    const token = (tokenRef.current += 1)
    setEligiendo(true)
    setMotivoDeFamilia('')
    try {
      const detalle = await familias.cargarDetalle(idFamilia)
      if (tokenRef.current !== token || detalle === null) return

      const motivo = motivoDeFamiliaNoElegible(detalle)
      if (motivo !== '') {
        familias.descartarDetalle()
        setMotivoDeFamilia(motivo)
        void familias.recargarOpciones()
        return
      }

      const deLaFamilia = estadoConFamilia(defaults, detalle)
      aplicarAEstadoYBase((previo) => conLaFamiliaDe(previo, deLaFamilia))
      volverAlFormulario()
    } finally {
      eligiendoRef.current = false
      if (tokenRef.current === token) setEligiendo(false)
    }
  }

  /** Un alta dentro de una familia que el servidor rechazó. `familia_valores_distintos`: la familia cambió desde que se la eligió,
   * así que se vuelve a leer y sus valores vuelven al formulario. Inactiva, sin artículos vivos o inexistente: sale de la
   * selección. */
  async function resolverRechazoDeLaFamilia(e: ErrorApi, idFamilia: number, token: number) {
    void familias.recargarOpciones()
    let mensaje = e.message

    if (e.codigo === 'familia_valores_distintos') {
      const detalle = await familias.cargarDetalle(idFamilia)
      if (tokenRef.current !== token) return
      if (detalle === null) {
        setErrorDeGuardado(e.message)
        return
      }
      if (detalle.activo && detalle.valores !== null) {
        const valores = valoresDeFamiliaAFormulario(detalle.valores)
        aplicarAEstadoYBase((previo) => ({ ...previo, formulario: { ...previo.formulario, ...valores } }))
        setErrorDeGuardado(avisoDeValoresDistintos(camposNombradosEnMensaje(e.message)))
        return
      }
      mensaje = detalle.activo
        ? `La familia "${detalle.nombre}" no tiene artículos vivos: no hay valores de referencia ni precios que copiar.`
        : `La familia "${detalle.nombre}" está inactiva: no se le pueden agregar artículos.`
    }

    familias.descartarDetalle()
    aplicarAEstadoYBase((previo) => sinFamilia(previo, ''))
    setErrorDeGuardado(`${mensaje} Elegí otra familia o creá el artículo sin familia.`)
  }

  function elegirImagen(archivo: File | null) {
    setErrorDeImagen('')
    if (archivo !== null) {
      const rechazo = validarImagenDeArticulo(archivo)
      if (rechazo !== null) {
        setErrorDeImagen(rechazo)
        return
      }
    }
    setEstado((previo) => ({ ...previo, imagen: archivo }))
  }

  /** Vuelve al primer paso con el alta en blanco, para cargar el siguiente artículo. */
  function reiniciar() {
    const nuevo = estadoInicial(defaults)
    familias.descartarDetalle()
    setEstado(nuevo)
    setBase(nuevo)
    setPaso('familia')
    setPestana('general')
    setErrorDeGuardado('')
    setErrorDeTecla(null)
    setErrorDeImagen('')
    setMotivoDeFamilia('')
    setCreado(null)
    composicion.reiniciar()
  }

  async function subirLaImagen(idArticulo: number, archivo: File) {
    try {
      await subirImagenDeArticulo(idArticulo, archivo)
    } catch (e) {
      toast.error(`El artículo se creó, pero la imagen no. ${copiaDeFalloDeTienda(e, 'No se pudo subir la imagen.')}`)
    }
  }

  /** La imagen elegida después del alta; `null` quita la que se había subido. */
  async function cambiarLaImagen(idArticulo: number, archivo: File | null) {
    if (archivo !== null) {
      await subirLaImagen(idArticulo, archivo)
      return
    }
    try {
      await quitarImagenDeArticulo(idArticulo)
    } catch (e) {
      toast.error(`El artículo se creó, pero la imagen no se quitó. ${copiaDeFalloDeTienda(e, 'No se pudo quitar la imagen.')}`)
    }
  }

  async function guardar(cargarOtro: boolean) {
    if (guardandoRef.current || eligiendoRef.current || !puedeGuardar) return
    guardandoRef.current = true
    const token = (tokenRef.current += 1)
    const enviado = estado
    const nombreDeFamiliaNueva = enviado.formulario.idFamilia === '' ? enviado.formulario.nombreFamiliaNueva : ''
    setGuardando(true)
    setErrorDeGuardado('')
    setErrorDeTecla(null)
    let seguimiento: (() => void) | null = null

    try {
      let articulo: ArticuloListado
      if (creado === null) {
        const pedido = construirGuardadoDeAlta(enviado, catalogos.listasPrecio)
        if (compuesto) pedido.datos = sinCostoCargado(pedido.datos)
        articulo = await clienteDeArticulos.guardarAlta(pedido)
        onGuardado()
        // La familia tiene un miembro más (o nació con este artículo): las que se ofrecen se vuelven a leer.
        if (articulo.idFamilia !== null) void familias.recargarOpciones()
        if (enviado.imagen !== null) await subirLaImagen(articulo.id, enviado.imagen)
      } else {
        articulo = creado.articulo
        // Sin receta, el artículo se escribe siempre: se creó sin costo y hay que mandarle el que se haya cargado.
        if (!compuesto || sucias.size > 0) {
          const pedido = construirGuardadoDeEdicion(enviado, creado.enviado, catalogos.listasPrecio, creado.enviado.precios)
          if (compuesto) pedido.datos = sinCostoCargado(pedido.datos)
          articulo = await clienteDeArticulos.guardarEdicion(articulo.id, pedido)
          onGuardado()
          if (enviado.imagen !== creado.enviado.imagen) await cambiarLaImagen(articulo.id, enviado.imagen)
          if (tokenRef.current !== token) return
          setCreado({ articulo, enviado })
        }
      }
      if (composicion.sucia) {
        if (!(await composicion.guardar(articulo.id))) {
          if (tokenRef.current !== token) return
          setCreado({ articulo, enviado })
          setPestana('composicion')
          toast.error('El artículo se creó, pero la composición no.')
          return
        }
        onGuardado()
      }
      if (tokenRef.current !== token) return

      if (creado !== null && !compuesto && enviado.formulario.costoLista.trim() === '') {
        toast.advertencia(`El artículo ${articulo.codigoInterno} quedó creado sin composición y sin costo.`)
      } else {
        toast.exito(
          mensajeDeAlta(enviado.formulario.nombrePersonalizado ? enviado.formulario.nombre : articulo.nombre, articulo.codigoInterno, familiaDelArticulo(articulo.idFamilia ?? '', familias.detalle), nombreDeFamiliaNueva),
        )
      }
      if (cargarOtro) reiniciar()
      else onCreado()
    } catch (e) {
      if (tokenRef.current === token) seguimiento = tratarRechazo(e, enviado, nombreDeFamiliaNueva, token)
    } finally {
      guardandoRef.current = false
      if (tokenRef.current === token) setGuardando(false)
    }

    seguimiento?.()
  }

  function tratarRechazo(e: unknown, enviado: EstadoDelEditor, nombreDeFamiliaNueva: string, token: number): (() => void) | null {
    const f = enviado.formulario

    if (e instanceof ErrorApi && f.idFamilia !== '') {
      const idFamilia = f.idFamilia
      const rechazoDeLaFamilia = e.estado === 409 && (CODIGOS_DE_CONFLICTO_DE_ALTA as readonly string[]).includes(e.codigo)
      if (rechazoDeLaFamilia || e.estado === 404) return () => void resolverRechazoDeLaFamilia(e, idFamilia, token)
    }
    if (e instanceof ErrorApi && e.codigo === 'familia_nombre_duplicado') void familias.recargarOpciones()

    const teclaTomada = rechazoDeTeclaTomada(e, f)
    if (teclaTomada !== null) {
      setErrorDeTecla(teclaTomada)
      setPestana('general')
      return null
    }

    setErrorDeGuardado(mensajeDeGuardadoRechazado(e, nombreVigente(f, catalogos), nombreDeFamiliaNueva))
    return null
  }

  const detalleDeLaFamilia: FamiliaDetalle | null = familias.detalle
  const nombreDeLaFamilia =
    formulario.idFamilia !== ''
      ? (familiaDelArticulo(formulario.idFamilia, detalleDeLaFamilia).nombre ?? 'Familia')
      : formulario.nombreFamiliaNueva !== ''
        ? `${formulario.nombreFamiliaNueva} (nueva)`
        : ''

  const pestanas = PESTANAS_DEL_EDITOR.flatMap((p) => {
    const propia = { ...p, conCambios: sucias.has(p.clave) || (p.clave === 'precios' && costoPendiente) }
    if (p.clave !== 'general') return [propia]
    const cuenta = compuesto ? composicion.borrador.filas.length : undefined
    return [propia, { clave: 'composicion', etiqueta: 'Composición', conCambios: composicion.sucia, cuenta }]
  })
  const alcanza = compuesto ? alcanzaTotal(composicion.borrador.filas) : null

  return (
    <>
      <Modal
        titulo="Nuevo artículo"
        tamano="xl"
        clase="ws-ed-modal"
        focoInicial={busquedaDeFamiliaRef}
        desplazable
        ocupado={ocupado}
        focoDeReserva={focoDeReserva}
        onCerrar={onCerrar}
        subtitulo={paso === 'formulario' && alcanza !== null ? <div className="ws-ed-datos">Alcanza para {alcanza}</div> : undefined}
        juntoAlTitulo={
          paso === 'formulario' ? (
            <>
              {compuesto && <span className="ws-ed-pildora ws-ed-pildora-info">Compuesto</span>}
              {nombreDeLaFamilia !== '' && (
                <span className="ws-ed-chip-familia">
                  <IconoDeEnlace />
                  {nombreDeLaFamilia}
                </span>
              )}
              <button type="button" className="btn btn-link btn-sm p-0" disabled={guardando || creado !== null} onClick={() => setPaso('familia')}>
                Cambiar familia
              </button>
            </>
          ) : undefined
        }
        pie={
          paso === 'formulario' ? (
            <>
              <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={onCerrar}>
                Cancelar
              </button>
              <button type="button" className="btn btn-outline-secondary" disabled={!puedeGuardar} onClick={() => void guardar(true)}>
                Guardar y cargar otro
              </button>
              <button type="button" className="btn btn-primary" disabled={!puedeGuardar} onClick={() => void guardar(false)}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </>
          ) : undefined
        }
      >
        {paso === 'familia' ? (
          <PasoDeFamilia
            refBusqueda={busquedaDeFamiliaRef}
            familias={familias.opciones}
            errorDeFamilias={familias.errorOpciones}
            categorias={catalogos.categorias}
            proveedores={catalogos.proveedores}
            listasPrecio={catalogos.listasPrecio}
            eligiendo={eligiendo}
            errorDeEleccion={motivoDeFamilia || familias.error}
            onSinFamilia={elegirSinFamilia}
            onElegir={(id) => void elegirFamilia(id)}
            onNueva={elegirFamiliaNueva}
          />
        ) : (
          <>
            <div className="ws-ed-cabecera">
              <Tabs pestanas={pestanas} activa={pestana} onCambiar={(clave) => setPestana(clave as PestanaDelEditor | 'composicion')} etiqueta="Secciones del artículo" idBase="ed" />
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

            {motivoDeReceta !== null && pestana !== 'composicion' && (
              <div className="alert alert-danger" role="alert">
                Composición: {motivoDeReceta}
              </div>
            )}

            {/* Con la receta pendiente solo se edita la receta; apagado el interruptor, el artículo vuelve a ser editable. */}
            <fieldset className="ws-ed-contenido" disabled={guardando || (creado !== null && compuesto && pestana !== 'composicion')}>
              <div role="tabpanel" id={idDePanel('ed', pestana)} aria-labelledby={idDePestana('ed', pestana)}>
                {pestana === 'general' && (
                  <PestanaGeneral
                    estado={estado}
                    alCambiar={setEstado}
                    areas={catalogos.areas}
                    categorias={catalogos.categorias}
                    catalogos={catalogos}
                    grupos={catalogos.grupos}
                    proveedores={catalogos.proveedores}
                    proveedoresTruncados={catalogos.proveedoresTruncados}
                    empresas={catalogos.empresas}
                    deFamilia={contexto.deFamilia}
                    errorDeTecla={errorDeTecla}
                    errorDeImagen={errorDeImagen}
                    onElegirImagen={elegirImagen}
                    onAlta={setPadron}
                    // Ya creado, el código no se cambia.
                    edicion={creado === null ? undefined : { urlDeLaImagen: null }}
                  />
                )}
                {pestana === 'composicion' && (
                  <PestanaComposicion
                    composicion={composicion}
                    buscarCandidatos={(texto) => clienteDeComposicion.candidatosDeAlta(formulario.unidadVenta, texto, idPuntoVenta)}
                    puedeActivar={motivoDeComposicionNoAdmitida(articuloDeLaReceta) === null}
                    motivo={motivoDeReceta}
                    bloqueado={guardando}
                  />
                )}
                {pestana === 'precios' && (
                  <PestanaPrecios
                    estado={estado}
                    alCambiar={setEstado}
                    alicuotasIva={catalogos.alicuotasIva}
                    listasPrecio={catalogos.listasPrecio}
                    deFamilia={contexto.deFamilia}
                    desglosa={contexto.desglosa}
                    costoNominal={costoNominal}
                    sugerencia={sugerencia}
                    compuesto={compuesto}
                  />
                )}
                {pestana === 'codigos' && <PestanaCodigos estado={estado} alCambiar={setEstado} proveedores={catalogos.proveedores} />}
              </div>
            </fieldset>
          </>
        )}
      </Modal>

      {padron === 'categoria' && (
        <AltaRapidaCategoria
          categorias={catalogos.categorias.filter((c) => c.activo)}
          onCreado={(nueva: CategoriaListado) => {
            catalogos.alCrearCategoria(nueva)
            setEstado((previo) => ({ ...previo, formulario: { ...previo.formulario, idCategoria: nueva.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
      {padron === 'grupo' && (
        <AltaRapidaGrupo
          onCreado={(nuevo: GrupoListado) => {
            catalogos.alCrearGrupo(nuevo)
            setEstado((previo) => ({ ...previo, formulario: { ...previo.formulario, idGrupo: nuevo.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
      {padron === 'proveedor' && (
        <AltaRapidaProveedor
          onCreado={(nuevo: ProveedorListado) => {
            catalogos.alCrearProveedor(nuevo)
            setEstado((previo) => ({ ...previo, formulario: { ...previo.formulario, idProveedorHabitual: nuevo.id } }))
            setPadron(null)
          }}
          onCancelar={() => setPadron(null)}
        />
      )}
    </>
  )
}
