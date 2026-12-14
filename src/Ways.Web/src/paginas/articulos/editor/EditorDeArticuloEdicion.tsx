import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { clienteDeArticulos } from '../../../api/articulos'
import { copiaDeFalloDeTienda, quitarImagenDeArticulo, subirImagenDeArticulo, urlDeImagenDeArticuloAdmin, validarImagenDeArticulo } from '../../../api/catalogoWeb'
import { ErrorApi } from '../../../api/cliente'
import { clienteDeFamilias } from '../../../api/familias'
import { clienteDePrecios } from '../../../api/precios'
import { puedeGestionarCatalogos } from '../../../api/tipos'
import { clienteDeComposicion } from '../../../api/composicion'
import type { ArticuloListado, CategoriaListado, FamiliaDetalle, GrupoListado, ProveedorListado } from '../../../api/tipos'
import { AuthContext } from '../../../auth/AuthContext'
import { Cargando } from '../../../componentes/Cargando'
import { ConfirmacionDeBaja } from '../../../componentes/ConfirmacionDeBaja'
import { Modal } from '../../../componentes/Modal'
import { idDePanel, idDePestana } from '../../../componentes/idsDeTabs'
import { Tabs } from '../../../componentes/Tabs'
import { useIdDePuntoVentaDeSesion } from '../../../puntoVenta/useIdDePuntoVentaDeSesion'
import { toast } from '../../../toasts/toasts'
import { AltaRapidaCategoria } from '../AltaRapidaCategoria'
import { AltaRapidaGrupo } from '../AltaRapidaGrupo'
import { AltaRapidaProveedor } from '../AltaRapidaProveedor'
import { etiquetaDeProveedor } from '../helpers'
import { mapaDeNombres, type NombresDeCatalogo } from '../../familias/valoresCompartidos'
import { mensajeDeFalloDeEscritura } from '../../familias/mensajes'
import { AVISO_DE_FAMILIA_CAMBIO, cambioDeNominalDeDatos, desglosaCostoLaFamilia, textoDeCambioDeNominal, type CambioDeNominal } from '../familia'
import { aFormulario, type ErrorDeTecla } from '../FormularioArticulo'
import { rechazoDeTeclaTomada } from '../teclaAtajo'
import {
  cambiosQueAfectanALaFamilia,
  conCostoGuardadoPorUnidad,
  conCostosConfirmados,
  construirGuardadoDeEdicion,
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
import { bultoSinUnidades, costoNominalDelFormulario } from '../costoNominal'
import { sinCostoCargado, type EstadoDelEditor } from './estadoDelEditor'
import { ModalDeUnionAFamilia } from './ModalDeUnionAFamilia'
import { ResumenDeLaCabecera } from './ResumenDeLaCabecera'
import { PestanaCodigos } from './PestanaCodigos'
import { PestanaFamilia } from './PestanaFamilia'
import { PestanaGeneral, type PadronDeAltaRapida } from './PestanaGeneral'
import { nombreVigente } from '../nombre/nombreDeArticulo'
import { PestanaOfertas } from './PestanaOfertas'
import { PestanaPrecios } from './PestanaPrecios'
import { calcularSugerenciaDePrecio } from './sugerenciaDePrecio'
import { useGrillaDeLaFamilia } from './useGrillaDeLaFamilia'
import { useMultiploDeRedondeo } from './useMultiploDeRedondeo'
import { useOfertasYCombos } from './useOfertasYCombos'
import { useResumenDelArticulo } from './useResumenDelArticulo'
import { useUnionAFamilia } from './useUnionAFamilia'
import { combosDelArticulo } from './ofertasYCombos'
import { alcanzaTotal, costoTotal, motivoDeComposicionNoAdmitida, motivoDeRecetaNoGuardable } from '../composicion/modeloDeComposicion'
import { useComposicion } from '../composicion/useComposicion'
import { PestanaComposicion } from './PestanaComposicion'
import { parsearNumeroDecimal } from '../../../formato/numeros'
import '../../../estilos/editor-articulo.css'

const MENSAJE_ID_INVALIDO = 'No se especificó un artículo válido.'
const MENSAJE_SIN_RELECTURA = 'No se pudieron actualizar los datos del artículo.'
const MENSAJE_RECETA_SIN_RELECTURA = 'La composición se guardó, pero no se pudieron actualizar los datos del artículo.'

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
  const soloLecturaDeReceta = sesion?.usuario != null && !puedeGestionarCatalogos(sesion.usuario.rolId)
  const idPuntoVenta = useIdDePuntoVentaDeSesion()
  const composicion = useComposicion({ idArticulo, idPuntoVenta })
  const compuesto = composicion.borrador.compuesto

  const [errorDeDetalle, setErrorDeDetalle] = useState(idArticulo === null ? MENSAJE_ID_INVALIDO : '')
  const [detalle, setDetalle] = useState<ArticuloListado | null>(null)
  const [estado, setEstado] = useState<EstadoDelEditor | null>(null)
  const [base, setBase] = useState<EstadoDelEditor | null>(null)
  const [vigentes, setVigentes] = useState<PreciosVigentes>({})
  const [familia, setFamilia] = useState<FamiliaDetalle | null>(null)
  const [errorDeFamilia, setErrorDeFamilia] = useState('')
  const [recarga, setRecarga] = useState(0)
  const [imagenVersion, setImagenVersion] = useState<number | null>(null)
  const [pestana, setPestana] = useState<PestanaDeEdicion | 'composicion'>('general')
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
  const [uniendo, setUniendo] = useState(false)
  const [creacion, setCreacion] = useState<{ nombre: string; disparador: HTMLElement | null } | null>(null)
  const [errorDeUnion, setErrorDeUnion] = useState('')
  const [errorDeCreacion, setErrorDeCreacion] = useState('')
  const [membresiaSinRelectura, setMembresiaSinRelectura] = useState(false)
  const ocupadoRef = useRef(false)
  const tokenRef = useRef(0)
  /** La receta se escribió y el costo que quedó todavía no se leyó: antes de mandar el artículo hay que leerlo. */
  const costoSinConfirmarRef = useRef(false)
  const todaLaFamiliaRef = useRef<HTMLButtonElement>(null)

  const listas = catalogos.listasPrecio
  const idDeLaFamilia = detalle?.idFamilia ?? null
  const desglosa = desglosaCostoLaFamilia(idDeLaFamilia ?? '', familia)

  const union = useUnionAFamilia()
  const ofertasYCombos = useOfertasYCombos({ idArticulo: idArticulo ?? 0, idFamilia: idDeLaFamilia, habilitado: puedeOfertas && detalle !== null })
  const resumen = useResumenDelArticulo({ idArticulo: idArticulo ?? 0, recarga, habilitado: detalle !== null })
  const grilla = useGrillaDeLaFamilia({
    idArticulo: idArticulo ?? 0,
    codigoInterno: detalle?.codigoInterno ?? '',
    idFamilia: idDeLaFamilia,
    recarga,
    habilitado: detalle !== null,
  })

  /** Lee el artículo con sus códigos, sus precios vigentes y su familia. Con `detalleYaLeido` (la respuesta de un guardado) no lo
   * vuelve a pedir. El fallo de la familia no impide abrirlo: el artículo sigue siendo miembro, solo que sin nombre. */
  async function cargar(opciones: { detalleYaLeido?: ArticuloListado; aviso?: string; trasMembresia?: boolean } = {}) {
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
      setMembresiaSinRelectura(false)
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
      if (opciones.trasMembresia === true) {
        // La unión o la creación se confirmó pero el artículo sigue mostrándose sin familia: la pestaña no vuelve a ofrecerlas.
        setVigentes({})
        setRecarga((n) => n + 1)
        setMembresiaSinRelectura(true)
        return
      }
      setErrorDeGuardado(opciones.aviso ?? MENSAJE_SIN_RELECTURA)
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
          sinCostoPropio: compuesto || (composicion.persistidoCompuesto && estado.formulario.costoLista === base?.formulario.costoLista),
        })
  const sinGuardar = sucias.size > 0 || composicion.sucia
  const articuloDeLaReceta = {
    unidadVenta: estado?.formulario.unidadVenta ?? 'Unidad',
    controlaLote: estado?.formulario.controlaLote ?? false,
    enFamilia: idDeLaFamilia !== null,
  }
  const motivoDeReceta = soloLecturaDeReceta ? null : motivoDeRecetaNoGuardable(composicion.borrador, articuloDeLaReceta)
  const escribiendo = guardando || saliendo || uniendo
  const ocupado = escribiendo || submodalAbierto
  const puedeGuardar = cargado && sinGuardar && motivos.length === 0 && motivoDeReceta === null && !ocupado && !membresiaSinRelectura

  const puedeUnirse = cargado && idDeLaFamilia === null && pestana === 'familia'
  const recargarLista = union.recargarLista
  useEffect(() => {
    if (puedeUnirse) void recargarLista()
  }, [puedeUnirse, recargarLista])

  const pestanasSinGuardar = pestanasOfrecidas(puedeOfertas)
    .flatMap((p) => [
      ...(sucias.has(p.clave) ? [p.etiqueta] : []),
      ...(p.clave === 'general' && composicion.sucia ? ['Composición'] : []),
    ])
    .join(', ')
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

  const formulario = estado?.formulario ?? null
  const margenDelGrupo = catalogos.grupos.find((g) => g.id === formulario?.idGrupo)?.margen ?? null
  const margenDelProveedor = catalogos.proveedores.find((p) => p.id === formulario?.idProveedorHabitual)?.margen ?? null
  // Al editar, la familia no bloquea la composición: el costo sale de lo que hay cargado, como lo recalcula el servidor.
  const costoNominal = compuesto
    ? costoTotal(composicion.borrador.filas)
    : formulario === null
      ? null
      : costoNominalDelFormulario(formulario, catalogos.alicuotasIva, false)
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

  const nombresDeCatalogo = useMemo<NombresDeCatalogo>(
    () => ({
      areas: mapaDeNombres(catalogos.areas, (a) => a.nombre),
      categorias: mapaDeNombres(catalogos.categorias, (c) => c.nombre),
      grupos: mapaDeNombres(catalogos.grupos, (g) => g.nombre),
      proveedores: mapaDeNombres(catalogos.proveedores, etiquetaDeProveedor),
      alicuotas: mapaDeNombres(catalogos.alicuotasIva, (a) => a.nombre),
    }),
    [catalogos.areas, catalogos.categorias, catalogos.grupos, catalogos.proveedores, catalogos.alicuotasIva],
  )
  const nombresDeListas = useMemo(() => mapaDeNombres(listas, (l) => l.nombre), [listas])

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
    let enviado = estado
    let baseEnviada = base
    setGuardando(true)
    setErrorDeGuardado('')
    setErrorDeTecla(null)
    let seguimiento: (() => void) | null = null
    const guardaReceta = composicion.sucia && !soloLecturaDeReceta
    const persistidoCompuesto = composicion.persistidoCompuesto
    // Quitar la receta va siempre antes del artículo: recién sin receta el servidor admite lotes, venta por importe o un costo.
    // Un compuesto que pasa a peso también: sus componentes nuevos tienen que estar guardados cuando se cambie la unidad.
    const pasaAPeso = enviado.formulario.unidadVenta === 'Peso' && base.formulario.unidadVenta !== 'Peso'
    const recetaPrimero = guardaReceta && (!compuesto || (persistidoCompuesto && pasaAPeso))

    try {
      if (recetaPrimero) {
        if (!(await composicion.guardar(idArticulo))) {
          if (tokenRef.current === token) {
            setPregunta(null)
            setPestana('composicion')
          }
          return
        }
        costoSinConfirmarRef.current = true
        onGuardado()
      }

      let actualizado = detalle
      if (costoSinConfirmarRef.current) {
        const leido = await clienteDeArticulos.obtener(idArticulo).catch(() => null)
        if (tokenRef.current !== token) return
        if (leido === null) {
          setPregunta(null)
          setErrorDeGuardado(recetaPrimero ? MENSAJE_RECETA_SIN_RELECTURA : MENSAJE_SIN_RELECTURA)
          return
        }
        costoSinConfirmarRef.current = false
        const confirmado = conCostosConfirmados(enviado, baseEnviada, leido)
        enviado = confirmado.estado
        baseEnviada = confirmado.base
        actualizado = leido
        setDetalle(leido)
        setEstado(enviado)
        setBase(baseEnviada)
      }

      const guardaArticulo = pestanasConCambiosDeEdicion(enviado, baseEnviada, listas, vigentes).size > 0
      if (guardaArticulo) {
        const pedido = construirGuardadoDeEdicion(enviado, baseEnviada, listas, vigentes, opciones)
        const f = enviado.formulario
        if (compuesto && persistidoCompuesto) {
          pedido.datos = sinCostoCargado(pedido.datos)
        } else if (compuesto && bultoSinUnidades(f.costoListaPor, parsearNumeroDecimal(f.unidadesPorBulto))) {
          pedido.datos = conCostoGuardadoPorUnidad(pedido.datos, baseEnviada)
        }
        actualizado = await clienteDeArticulos.guardarEdicion(idArticulo, pedido)
        onGuardado()
        if (opciones.alcance === 'SoloEste') alCambiarLasFamilias()
      }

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

      let recetaFallida = false
      let sinRelectura = false
      if (guardaReceta && !recetaPrimero) {
        if (await composicion.guardar(idArticulo)) {
          costoSinConfirmarRef.current = true
          onGuardado()
          // La receta cambia el costo del artículo: se vuelve a leer.
          const leido = await clienteDeArticulos.obtener(idArticulo).catch(() => null)
          if (leido === null) sinRelectura = true
          else {
            costoSinConfirmarRef.current = false
            actualizado = leido
          }
        } else recetaFallida = true
      }
      if (tokenRef.current !== token) return

      setPregunta(null)
      setReemplazo(null)
      setImagenVersion(Date.now())
      if (sinRelectura) {
        // Sin escritura del artículo no hay nada confirmado con qué rehacer el formulario.
        if (!guardaArticulo) {
          setErrorDeGuardado(MENSAJE_RECETA_SIN_RELECTURA)
          return
        }
      } else if (recetaFallida) {
        setPestana('composicion')
        if (guardaArticulo) toast.error('El artículo se guardó, pero la composición no.')
      } else {
        toast.exito('Artículo guardado.')
      }
      if (guardaArticulo || !recetaFallida) {
        const releido = { ...actualizado, tieneImagen }
        const aviso = sinRelectura ? MENSAJE_RECETA_SIN_RELECTURA : undefined
        seguimiento = () => void cargar({ detalleYaLeido: releido, aviso })
      }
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

    setErrorDeGuardado(mensajeDeEdicionRechazada(e, nombreVigente(enviado.formulario, catalogos)))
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

  function elegirFamilia(idFamilia: number) {
    if (ocupadoRef.current || idArticulo === null) return
    setErrorDeUnion('')
    setErrorDeCreacion('')
    void union.elegir(idArticulo, idFamilia)
  }

  /** Une al artículo a la familia elegida: alinea sus valores compartidos y sus precios de lista fija con los de su referencia. */
  async function unirse() {
    const idFamilia = union.elegida
    const previsualizacion = union.previsualizacion
    if (ocupadoRef.current || idArticulo === null || detalle === null || idFamilia === '') return
    if (previsualizacion === null || previsualizacion.idFamilia !== idFamilia || previsualizacion.problemas.length > 0) return
    ocupadoRef.current = true
    const token = (tokenRef.current += 1)
    const nombreDeLaElegida = union.detalle?.nombre ?? null
    setUniendo(true)
    setErrorDeUnion('')
    let seguimiento: (() => void) | null = null

    try {
      await clienteDeFamilias.agregarArticulos(idFamilia, { idsArticulos: [idArticulo] })
      alCambiarLasFamilias()
      onGuardado()
      void union.recargarLista()
      if (tokenRef.current !== token) return
      toast.exito(nombreDeLaElegida === null ? 'El artículo se unió a la familia.' : `El artículo se unió a la familia "${nombreDeLaElegida}".`)
      union.cancelar()
      seguimiento = () => void cargar({ trasMembresia: true })
    } catch (e) {
      if (tokenRef.current === token) {
        union.cancelar()
        if (e instanceof ErrorApi && e.codigo === 'articulo_en_otra_familia') {
          void union.recargarLista()
          seguimiento = () => void cargar({ aviso: AVISO_DE_FAMILIA_CAMBIO })
        } else {
          // La previsualización es una foto: lo que el servidor rechaza ya no la respalda.
          setErrorDeUnion(mensajeDeFalloDeEscritura(e, 'unir el artículo a la familia'))
          if (e instanceof ErrorApi && (e.estado === 404 || e.codigo === 'familia_inactiva' || e.codigo === 'familia_sin_articulos')) {
            void union.recargarLista()
          }
        }
      }
    } finally {
      ocupadoRef.current = false
      if (tokenRef.current === token) setUniendo(false)
    }

    seguimiento?.()
  }

  function pedirCreacion(nombre: string) {
    if (ocupadoRef.current) return
    setErrorDeCreacion('')
    if (sinGuardar) {
      setCreacion({ nombre, disparador: document.activeElement instanceof HTMLElement ? document.activeElement : null })
      return
    }
    void crearFamilia(nombre)
  }

  /** Crea una familia con el artículo como referencia (una escritura atómica en el servidor): conserva sus valores y sus precios. */
  async function crearFamilia(nombre: string) {
    if (ocupadoRef.current || idArticulo === null || detalle === null) return
    ocupadoRef.current = true
    const token = (tokenRef.current += 1)
    setUniendo(true)
    setErrorDeCreacion('')
    let seguimiento: (() => void) | null = null

    try {
      const creada = await clienteDeFamilias.crear({ nombre, idArticuloReferencia: idArticulo, idsArticulos: [] })
      alCambiarLasFamilias()
      onGuardado()
      void union.recargarLista()
      if (tokenRef.current !== token) return
      toast.exito(`Se creó la familia "${creada.nombre}": este artículo es su referencia.`)
      setCreacion(null)
      union.cancelar()
      seguimiento = () => void cargar({ trasMembresia: true })
    } catch (e) {
      if (tokenRef.current === token) {
        setCreacion(null)
        if (e instanceof ErrorApi && e.codigo === 'articulo_en_otra_familia') {
          void union.recargarLista()
          seguimiento = () => void cargar({ aviso: AVISO_DE_FAMILIA_CAMBIO })
        } else {
          // Un nombre en uso puede ser de una familia que la lista no tenía: se vuelve a leer para que la validación lo conozca.
          if (e instanceof ErrorApi && e.codigo === 'familia_nombre_duplicado') void union.recargarLista()
          setErrorDeCreacion(mensajeDeFalloDeEscritura(e, 'crear la familia'))
        }
      }
    } finally {
      ocupadoRef.current = false
      if (tokenRef.current === token) setUniendo(false)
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
  const pestanas = pestanasOfrecidas(puedeOfertas).flatMap((p) => {
    const propia = { ...p, conCambios: sucias.has(p.clave), cuenta: cuentas[p.clave] }
    if (p.clave !== 'general') return [propia]
    const cuenta = compuesto ? composicion.borrador.filas.length : undefined
    return [propia, { clave: 'composicion', etiqueta: 'Composición', conCambios: composicion.sucia, cuenta }]
  })

  const pie = cargado ? (
    <>
      <button type="button" className="btn btn-outline-secondary" disabled={escribiendo} onClick={onCerrar}>
        Cancelar
      </button>
      <button type="button" className="btn btn-primary" disabled={!puedeGuardar} onClick={pedirGuardado}>
        {guardando ? 'Guardando…' : 'Guardar'}
      </button>
    </>
  ) : undefined

  return (
    <>
      <Modal
        titulo={detalle?.nombre ?? 'Artículo'}
        tamano="xl"
        clase="ws-ed-modal"
        desplazable
        ocupado={ocupado}
        focoDeReserva={focoDeReserva}
        onCerrar={onCerrar}
        pie={pie}
        juntoAlTitulo={
          cargado && detalle !== null ? (
            <>
              <span className={`ws-ed-pildora ${detalle.activo ? 'ws-ed-pildora-ok' : 'ws-ed-pildora-neutra'}`}>{detalle.activo ? 'Activo' : 'Inactivo'}</span>
              {compuesto && <span className="ws-ed-pildora ws-ed-pildora-info">Compuesto</span>}
              {detalle.idFamilia !== null && (
                <span className="ws-ed-chip-familia">
                  <IconoDeEnlace />
                  {nombreDeLaFamilia ?? 'Familia'}
                </span>
              )}
            </>
          ) : undefined
        }
        subtitulo={
          cargado && detalle !== null ? (
            <ResumenDeLaCabecera
              codigoInterno={detalle.codigoInterno}
              stockTotal={stockDelArticulo(grilla, detalle.id)}
              resumen={resumen}
              compuesto={compuesto ? { alcanzaPara: alcanzaTotal(composicion.borrador.filas) } : undefined}
            />
          ) : undefined
        }
      >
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
              <Tabs pestanas={pestanas} activa={pestana} onCambiar={(clave) => setPestana(clave as PestanaDeEdicion | 'composicion')} etiqueta="Secciones del artículo" idBase="ed" />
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

            <fieldset className="ws-ed-contenido" disabled={escribiendo}>
              <div role="tabpanel" id={idDePanel('ed', pestana)} aria-labelledby={idDePestana('ed', pestana)}>
                {pestana === 'general' && (
                  <PestanaGeneral
                    estado={estado}
                    alCambiar={(actualizar) => setEstado((previo) => (previo === null ? previo : actualizar(previo)))}
                    areas={catalogos.areas}
                    categorias={catalogos.categorias}
                    catalogos={catalogos}
                    grupos={catalogos.grupos}
                    proveedores={catalogos.proveedores}
                    proveedoresTruncados={catalogos.proveedoresTruncados}
                    empresas={catalogos.empresas}
                    deFamilia={false}
                    marcaDeFamilia={detalle.idFamilia !== null}
                    errorDeTecla={errorDeTecla}
                    errorDeImagen={errorDeImagen}
                    onElegirImagen={elegirImagen}
                    onAlta={setPadron}
                    edicion={{ urlDeLaImagen: detalle.tieneImagen ? urlDeImagenDeArticuloAdmin(detalle.id, imagenVersion) : null }}
                  />
                )}
                {pestana === 'composicion' && (
                  <PestanaComposicion
                    composicion={composicion}
                    buscarCandidatos={(texto) => clienteDeComposicion.candidatos(detalle.id, texto, idPuntoVenta)}
                    puedeActivar={motivoDeComposicionNoAdmitida(articuloDeLaReceta) === null}
                    motivo={motivoDeReceta}
                    soloLectura={soloLecturaDeReceta}
                    bloqueado={escribiendo}
                  />
                )}
                {pestana === 'precios' && (
                  <PestanaPrecios
                    estado={estado}
                    alCambiar={(actualizar) => setEstado((previo) => (previo === null ? previo : actualizar(previo)))}
                    alicuotasIva={catalogos.alicuotasIva}
                    listasPrecio={catalogos.listasPrecio}
                    deFamilia={false}
                    marcaDeFamilia={detalle.idFamilia !== null}
                    desglosa={desglosa}
                    costoNominal={costoNominal}
                    sugerencia={sugerencia}
                    compuesto={compuesto}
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
                    bloqueado={escribiendo}
                  />
                )}
                {pestana === 'familia' && (
                  <PestanaFamilia
                    familia={detalle.idFamilia === null ? null : { nombre: nombreDeLaFamilia, cantidad: cantidadDeLaFamilia }}
                    miembros={miembros}
                    errorDeFamilia={errorDeFamilia}
                    familias={union.familias}
                    avisoDeUnion={errorDeUnion || union.motivo || union.errorDeLista}
                    errorDeCreacion={errorDeCreacion}
                    onElegir={elegirFamilia}
                    onCrear={pedirCreacion}
                    onEscribirNombre={() => setErrorDeCreacion('')}
                    sinRelectura={membresiaSinRelectura}
                    onReintentarLectura={() => void cargar({ trasMembresia: true })}
                    bloqueado={escribiendo}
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
          clase="ws-ed-pregunta"
          focoInicial={todaLaFamiliaRef}
          ocupado={guardando}
          onCerrar={() => setPregunta(null)}
          pie={
            <>
              <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={() => setPregunta(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={() => void guardar({ alcance: 'SoloEste' })}>
                Solo este (sale de la familia)
              </button>
              <button type="button" ref={todaLaFamiliaRef} className="btn btn-primary" disabled={guardando} onClick={() => void guardar({ alcance: 'Familia' })}>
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

      {union.elegida !== '' && detalle !== null && (
        <ModalDeUnionAFamilia
          union={union}
          articulo={{ id: detalle.id, codigoInterno: detalle.codigoInterno, nombre: detalle.nombre }}
          nombresDeCatalogo={nombresDeCatalogo}
          nombresDeListas={nombresDeListas}
          escribiendo={uniendo}
          sinGuardar={sinGuardar}
          onUnir={() => void unirse()}
          onCancelar={() => {
            if (!uniendo) union.cancelar()
          }}
          onReintentar={() => {
            if (union.elegida !== '') void union.elegir(detalle.id, union.elegida)
          }}
        />
      )}

      {creacion !== null && (
        <ConfirmacionDeBaja
          titulo={`la familia "${creacion.nombre}"`}
          pregunta="Crear"
          nota="Se descartan los cambios sin guardar."
          etiquetaConfirmar="Crear familia"
          etiquetaEnCurso="Creando…"
          ocupado={uniendo}
          disparador={creacion.disparador}
          onConfirmar={() => void crearFamilia(creacion.nombre)}
          onCancelar={() => {
            if (!uniendo) setCreacion(null)
          }}
        />
      )}

      {salida !== null && (
        <ConfirmacionDeBaja
          titulo={`"${detalle?.nombre ?? 'el artículo'}" de ${nombreDeLaFamilia === null ? 'su familia' : `la familia "${nombreDeLaFamilia}"`}`}
          pregunta="Sacar"
          nota={sinGuardar ? 'Se descartan los cambios sin guardar.' : null}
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
