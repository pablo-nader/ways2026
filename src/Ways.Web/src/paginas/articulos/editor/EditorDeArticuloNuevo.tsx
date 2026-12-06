import { useEffect, useRef, useState, type RefObject } from 'react'
import { subirImagenDeArticulo, copiaDeFalloDeTienda, validarImagenDeArticulo } from '../../../api/catalogoWeb'
import { clienteDeArticulos } from '../../../api/articulos'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeParametros } from '../../../api/parametros'
import type { CategoriaListado, FamiliaDetalle, GrupoListado, MarcaListado, ProveedorListado } from '../../../api/tipos'
import { Modal } from '../../../componentes/Modal'
import { idDePanel, idDePestana } from '../../../componentes/idsDeTabs'
import { Tabs } from '../../../componentes/Tabs'
import { toast } from '../../../toasts/toasts'
import { AltaRapidaCategoria } from '../AltaRapidaCategoria'
import { AltaRapidaGrupo } from '../AltaRapidaGrupo'
import { AltaRapidaMarca } from '../AltaRapidaMarca'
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
  type EstadoDelEditor,
  type PestanaDelEditor,
} from './estadoDelEditor'
import { PasoDeFamilia } from './PasoDeFamilia'
import { PestanaCodigos } from './PestanaCodigos'
import { PestanaGeneral, type PadronDeAltaRapida } from './PestanaGeneral'
import { PestanaPrecios } from './PestanaPrecios'
import { calcularSugerenciaDePrecio, MULTIPLO_DE_REDONDEO_POR_DEFECTO } from './sugerenciaDePrecio'
import '../../../estilos/editor-articulo.css'

export type CatalogosDeArticulo = ReturnType<typeof useCatalogosDeArticulo>

/** Lo que la pantalla necesita saber del editor para decidir si se puede cerrar. */
export type SituacionDelEditor = { sinGuardar: boolean; ocupado: boolean }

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

/** El múltiplo de redondeo de la sugerencia es un parámetro de la empresa. Hasta que se lee no hay sugerencia, para no mostrar un
 * precio redondeado con otro múltiplo; si no se puede leer se usa el default declarado. */
function useMultiploDeRedondeo(idEmpresa: number | null): number | null {
  const [leido, setLeido] = useState<{ idEmpresa: number; multiplo: number } | null>(null)

  useEffect(() => {
    if (idEmpresa === null) return
    let vigente = true
    clienteDeParametros
      .resolver('redondeo_sugerencia_precio', idEmpresa, null)
      .then((parametro) => {
        const multiplo = Number(parametro.valor)
        if (vigente) setLeido({ idEmpresa, multiplo: Number.isFinite(multiplo) ? multiplo : MULTIPLO_DE_REDONDEO_POR_DEFECTO })
      })
      .catch(() => {
        if (vigente) setLeido({ idEmpresa, multiplo: MULTIPLO_DE_REDONDEO_POR_DEFECTO })
      })
    return () => {
      vigente = false
    }
  }, [idEmpresa])

  return leido !== null && leido.idEmpresa === idEmpresa ? leido.multiplo : null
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
  const [pestana, setPestana] = useState<PestanaDelEditor>('general')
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
  const eligiendoRef = useRef(false)
  const guardandoRef = useRef(false)
  const tokenRef = useRef(0)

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
  const sucias = pestanasConCambios(estado, base)
  const motivos = motivosDeBloqueo(estado, {
    familias: familias.opciones,
    contexto,
    catalogosFallidos: catalogos.erroresCatalogosRequeridos.length > 0,
  })
  const puedeGuardar = sucias.size > 0 && motivos.length === 0 && !guardando && !eligiendo

  const sinGuardar = sucias.size > 0
  const ocupado = guardando || eligiendo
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

  const margenDelGrupo = catalogos.grupos.find((g) => g.id === formulario.idGrupo)?.margen ?? null
  const margenDelProveedor = catalogos.proveedores.find((p) => p.id === formulario.idProveedorHabitual)?.margen ?? null
  const costoNominal = costoNominalDelEditor(formulario, catalogos.alicuotasIva, familias.detalle)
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
  }

  async function subirLaImagen(idArticulo: number, archivo: File) {
    try {
      await subirImagenDeArticulo(idArticulo, archivo)
    } catch (e) {
      toast.error(`El artículo se creó, pero la imagen no. ${copiaDeFalloDeTienda(e, 'No se pudo subir la imagen.')}`)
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
      const creado = await clienteDeArticulos.guardarAlta(construirGuardadoDeAlta(enviado, catalogos.listasPrecio))
      onGuardado()
      // La familia tiene un miembro más (o nació con este artículo): las que se ofrecen se vuelven a leer.
      if (creado.idFamilia !== null) void familias.recargarOpciones()
      if (enviado.imagen !== null) await subirLaImagen(creado.id, enviado.imagen)
      if (tokenRef.current !== token) return

      toast.exito(
        mensajeDeAlta(enviado.formulario.nombre, creado.codigoInterno, familiaDelArticulo(creado.idFamilia ?? '', familias.detalle), nombreDeFamiliaNueva),
      )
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

    setErrorDeGuardado(mensajeDeGuardadoRechazado(e, f.nombre, nombreDeFamiliaNueva))
    return null
  }

  const detalleDeLaFamilia: FamiliaDetalle | null = familias.detalle
  const nombreDeLaFamilia =
    formulario.idFamilia !== ''
      ? (familiaDelArticulo(formulario.idFamilia, detalleDeLaFamilia).nombre ?? 'Familia')
      : formulario.nombreFamiliaNueva !== ''
        ? `${formulario.nombreFamiliaNueva} (nueva)`
        : ''

  const pestanas = PESTANAS_DEL_EDITOR.map((p) => ({ ...p, conCambios: sucias.has(p.clave) }))

  return (
    <>
      <Modal
        titulo="Nuevo artículo"
        tamano="xl"
        desplazable
        ocupado={ocupado}
        focoDeReserva={focoDeReserva}
        onCerrar={onCerrar}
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
              <div className="ws-ed-fila-familia">
                {nombreDeLaFamilia !== '' && (
                  <span className="ws-ed-chip-familia">
                    <IconoDeEnlace />
                    {nombreDeLaFamilia}
                  </span>
                )}
                <button type="button" className="btn btn-link btn-sm p-0" disabled={guardando} onClick={() => setPaso('familia')}>
                  Cambiar familia
                </button>
              </div>
              <Tabs pestanas={pestanas} activa={pestana} onCambiar={(clave) => setPestana(clave as PestanaDelEditor)} etiqueta="Secciones del artículo" idBase="ed" />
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

            <fieldset className="ws-ed-contenido" disabled={guardando}>
              <div role="tabpanel" id={idDePanel('ed', pestana)} aria-labelledby={idDePestana('ed', pestana)}>
                {pestana === 'general' && (
                  <PestanaGeneral
                    estado={estado}
                    alCambiar={setEstado}
                    areas={catalogos.areas}
                    categorias={catalogos.categorias}
                    marcas={catalogos.marcas}
                    grupos={catalogos.grupos}
                    proveedores={catalogos.proveedores}
                    proveedoresTruncados={catalogos.proveedoresTruncados}
                    empresas={catalogos.empresas}
                    deFamilia={contexto.deFamilia}
                    errorDeTecla={errorDeTecla}
                    errorDeImagen={errorDeImagen}
                    onElegirImagen={elegirImagen}
                    onAlta={setPadron}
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
      {padron === 'marca' && (
        <AltaRapidaMarca
          onCreado={(nueva: MarcaListado) => {
            catalogos.alCrearMarca(nueva)
            setEstado((previo) => ({ ...previo, formulario: { ...previo.formulario, idMarca: nueva.id } }))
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
