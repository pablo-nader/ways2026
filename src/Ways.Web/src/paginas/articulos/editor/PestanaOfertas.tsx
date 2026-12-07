import { useMemo, useRef, useState } from 'react'
import {
  aSolicitudDeCombo,
  aValoresCombo,
  clienteDeCombosAbm,
  comboCoincideConAlta,
  errorDeServidorDeCombo,
  esArticuloElegibleParaCombo,
  esComboInexistente,
  esResultadoIncierto,
  hayErrores,
  mensajeDeFalloDeBajaDeCombo,
  MENSAJE_COMBO_INEXISTENTE,
  validarCombo,
  type ErrorDeServidorDeCombo,
  type FormularioCombo,
} from '../../../api/combosAbm'
import { ErrorApi } from '../../../api/cliente'
import {
  aAltaOferta,
  aValoresOferta,
  clienteDeOfertas,
  copiaDeFalloAlGuardarOferta,
  type FormularioOferta,
} from '../../../api/ofertas'
import type { ComboListado, OfertaListado, UnidadVenta } from '../../../api/tipos'
import { BotonIcono, Icono } from '../../../componentes/BotonIcono'
import { ConfirmacionDeBaja } from '../../../componentes/ConfirmacionDeBaja'
import { EncabezadoOrdenable, useOrdenamiento, type ColumnasOrdenables } from '../../../componentes/grilla'
import { formatearImporte } from '../../../formato/importes'
import { toast } from '../../../toasts/toasts'
import { clienteDeArticulos } from '../../../api/articulos'
import { cargarCatalogosDeOferta, type CatalogosDeOferta } from '../../ofertas/catalogos'
import { ModalDeOferta } from '../../ofertas/ModalDeOferta'
import { ModalDeCombo } from '../../combos/ModalDeCombo'
import { validarFormulario } from '../../ofertas/validarFormulario'
import { formularioDeOfertaParaArticulo, formularioDeOfertaParaFamilia } from '../ofertasDelArticulo'
import {
  combosDelArticulo,
  filaDeCombo,
  filaDeOferta,
  formularioDeComboConArticulo,
  formularioDeComboConFamilia,
  hoyLocalISO,
  type FilaDeCombo,
  type FilaDeOferta,
} from './ofertasYCombos'

type BajaPendiente = { tipo: 'oferta' | 'combo'; id: number; nombre: string; disparador: HTMLElement }

const AVISO_ALTA_CONFIRMADA_POR_LECTURA = 'El combo se creó. No se pudo confirmar la respuesta del servidor.'

const COLUMNAS_DE_OFERTAS: ColumnasOrdenables<FilaDeOferta> = {
  oferta: { valor: (f) => f.oferta.nombre },
  alcance: { valor: (f) => f.alcance },
  beneficio: { valor: (f) => f.beneficio },
  vigencia: { valor: (f) => f.vigencia },
  estado: { valor: (f) => f.estado },
}

const COLUMNAS_DE_COMBOS: ColumnasOrdenables<FilaDeCombo> = {
  combo: { valor: (f) => f.combo.nombre },
  entraComo: { valor: (f) => f.entraComo },
  componentes: { valor: (f) => f.componentes },
  precio: { valor: (f) => f.combo.precio },
  estado: { valor: (f) => f.estado },
}

const ESTILO_DE_ESTADO: Record<string, string> = {
  Vigente: 'ws-ed-pildora-ok',
  Activo: 'ws-ed-pildora-ok',
  Programada: 'ws-ed-pildora-info',
  Vencida: 'ws-ed-pildora-neutra',
  Inactiva: 'ws-ed-pildora-neutra',
  Inactivo: 'ws-ed-pildora-neutra',
}

type Props = {
  idArticulo: number
  nombreArticulo: string
  unidadVenta: UnidadVenta
  activo: boolean
  /** La familia del artículo; `nombre` es `null` mientras no se conoce. */
  familia: { id: number; nombre: string | null } | null
  ofertas: OfertaListado[] | null
  combos: ComboListado[] | null
  errorDeOfertas: string
  errorDeCombos: string
  recargarOfertas: () => Promise<void>
  recargarCombos: () => Promise<ComboListado[] | null>
  /** El editor queda inerte mientras haya un modal de oferta o de combo abierto o abriéndose. */
  alAbrirSubmodal: (abierto: boolean) => void
  bloqueado: boolean
}

/**
 * Ofertas y combos que alcanzan al artículo y a su familia. Guardar una oferta o un combo es una escritura propia (otra entidad):
 * no forma parte del Guardar del artículo. Las escrituras comparten una guarda de reentrancia (`ocupadoRef`) y no gatean su
 * respuesta: mientras dura una, su modal está abierto e inerte y `alAbrirSubmodal` deja inerte el editor, así que nada puede
 * reemplazar lo que la respuesta escribe.
 */
export function PestanaOfertas({
  idArticulo,
  nombreArticulo,
  unidadVenta,
  activo,
  familia,
  ofertas,
  combos,
  errorDeOfertas,
  errorDeCombos,
  recargarOfertas,
  recargarCombos,
  alAbrirSubmodal,
  bloqueado: bloqueadoPorPadre,
}: Props) {
  const [catalogos, setCatalogos] = useState<CatalogosDeOferta | null>(null)
  const [formulario, setFormulario] = useState<FormularioOferta | null>(null)
  const [combo, setCombo] = useState<FormularioCombo | null>(null)
  const [abriendo, setAbriendo] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [errorDeApertura, setErrorDeApertura] = useState('')
  const [errorDeFormulario, setErrorDeFormulario] = useState('')
  const [mostrarErroresDeCombo, setMostrarErroresDeCombo] = useState(false)
  const [errorDeServidorDeCombo_, setErrorDeServidorDeCombo] = useState<ErrorDeServidorDeCombo | null>(null)
  const [rechazos, setRechazos] = useState(0)
  const [baja, setBaja] = useState<BajaPendiente | null>(null)
  const [errorDeBaja, setErrorDeBaja] = useState('')
  const [eliminando, setEliminando] = useState(false)
  const ocupadoRef = useRef(false)
  const aperturasRef = useRef(0)
  const elevadaRef = useRef(false)
  const contenedorRef = useRef<HTMLDivElement>(null)

  const hoy = hoyLocalISO()
  const filasDeOfertas = useMemo(() => (ofertas ?? []).map((o) => filaDeOferta(o, hoy)), [ofertas, hoy])
  const filasDeCombos = useMemo(
    () => combosDelArticulo(combos ?? [], idArticulo, familia?.id ?? null).map((c) => filaDeCombo(c, idArticulo)),
    [combos, idArticulo, familia],
  )
  const ordenDeOfertas = useOrdenamiento(filasDeOfertas, COLUMNAS_DE_OFERTAS)
  const ordenDeCombos = useOrdenamiento(filasDeCombos, COLUMNAS_DE_COMBOS)

  const superficieAbierta = formulario !== null || combo !== null
  const bloqueado = bloqueadoPorPadre || abriendo || superficieAbierta || baja !== null
  const nombreDeLaFamilia = familia === null ? null : (familia.nombre ?? `#${familia.id}`)

  function levantar() {
    if (elevadaRef.current) return
    elevadaRef.current = true
    alAbrirSubmodal(true)
  }

  function soltar() {
    if (!elevadaRef.current) return
    elevadaRef.current = false
    alAbrirSubmodal(false)
  }

  /** Abre un modal: carga los catálogos una vez (los avisos de uno que falló se reintentan) y arma el formulario. Una respuesta
   * de una apertura superada por otra no abre nada. */
  async function abrir(preparar: () => Promise<void>) {
    if (ocupadoRef.current || bloqueadoPorPadre) return
    ocupadoRef.current = true
    setAbriendo(true)
    setErrorDeApertura('')
    levantar()
    const mia = (aperturasRef.current += 1)
    let abierto = false
    try {
      if (catalogos === null || catalogos.avisos.length > 0) {
        const cargados = await cargarCatalogosDeOferta()
        if (aperturasRef.current !== mia) return
        setCatalogos(cargados)
      }
      await preparar()
      abierto = aperturasRef.current === mia
    } catch (e) {
      if (aperturasRef.current === mia) setErrorDeApertura(e instanceof ErrorApi ? e.message : 'No se pudo abrir.')
    } finally {
      ocupadoRef.current = false
      setAbriendo(false)
      if (!abierto) soltar()
    }
  }

  function abrirOferta(obtener: () => Promise<FormularioOferta>) {
    void abrir(async () => {
      const inicial = await obtener()
      setErrorDeFormulario('')
      setFormulario(inicial)
    })
  }

  function abrirCombo(inicial: FormularioCombo) {
    void abrir(async () => {
      setMostrarErroresDeCombo(false)
      setErrorDeServidorDeCombo(null)
      setErrorDeFormulario('')
      setCombo(inicial)
    })
  }

  function editarOferta(o: OfertaListado) {
    abrirOferta(async () => {
      // El listado no trae las listas objetivo: el detalle sí, y sin él se perderían al guardar.
      const detalle = await clienteDeOfertas.obtener(o.id)
      let nombre = ''
      if (detalle.idArticulo === idArticulo) nombre = nombreArticulo
      else if (detalle.idArticulo !== null) nombre = (await clienteDeArticulos.obtener(detalle.idArticulo)).nombre
      return { ...aValoresOferta(detalle), nombreArticulo: nombre }
    })
  }

  function cancelar() {
    if (ocupadoRef.current) return
    setFormulario(null)
    setCombo(null)
    soltar()
  }

  function pedirBaja(pendiente: BajaPendiente) {
    if (ocupadoRef.current || bloqueado) return
    setErrorDeBaja('')
    setBaja(pendiente)
    levantar()
  }

  function cancelarBaja() {
    if (ocupadoRef.current) return
    setErrorDeBaja('')
    setBaja(null)
    soltar()
  }

  async function confirmarBaja() {
    if (baja === null || ocupadoRef.current) return
    const pendiente = baja
    ocupadoRef.current = true
    setEliminando(true)
    setErrorDeBaja('')
    let cerrada = false
    try {
      try {
        if (pendiente.tipo === 'oferta') await clienteDeOfertas.eliminar(pendiente.id)
        else await clienteDeCombosAbm.eliminar(pendiente.id)
      } catch (e) {
        if (pendiente.tipo === 'combo') {
          // El combo ya no existe: no hay nada que confirmar, así que se cierra la puerta y se vuelve a leer el listado.
          if (esComboInexistente(e)) {
            cerrada = true
            setBaja(null)
            toast.error(mensajeDeFalloDeBajaDeCombo(e))
            await recargarCombos()
            return
          }
          setErrorDeBaja(mensajeDeFalloDeBajaDeCombo(e))
        } else {
          setErrorDeBaja(e instanceof ErrorApi ? e.message : 'No se pudo dar de baja la oferta.')
        }
        return
      }
      cerrada = true
      setBaja(null)
      if (pendiente.tipo === 'oferta') {
        toast.exito(`Oferta "${pendiente.nombre}" dada de baja.`)
        await recargarOfertas()
      } else {
        toast.exito(`Combo "${pendiente.nombre}" dado de baja.`)
        await recargarCombos()
      }
    } finally {
      ocupadoRef.current = false
      setEliminando(false)
      if (cerrada) soltar()
    }
  }

  async function guardarOferta() {
    if (ocupadoRef.current || formulario === null) return

    const invalido = validarFormulario(formulario)
    if (invalido) {
      setErrorDeFormulario(invalido)
      setRechazos((n) => n + 1)
      return
    }

    ocupadoRef.current = true
    setGuardando(true)
    setErrorDeFormulario('')
    let guardado = false
    try {
      try {
        if (formulario.id === null) await clienteDeOfertas.crear(aAltaOferta(formulario))
        else await clienteDeOfertas.actualizar(formulario.id, aAltaOferta(formulario))
      } catch (e) {
        setErrorDeFormulario(copiaDeFalloAlGuardarOferta(e))
        return
      }
      guardado = true
      setFormulario(null)
      toast.exito('Oferta guardada.')
      await recargarOfertas()
    } finally {
      ocupadoRef.current = false
      setGuardando(false)
      if (guardado) soltar()
    }
  }

  async function guardarCombo() {
    if (ocupadoRef.current || combo === null) return

    if (hayErrores(validarCombo(combo))) {
      setMostrarErroresDeCombo(true)
      setErrorDeFormulario('Revisá los campos marcados.')
      setRechazos((n) => n + 1)
      return
    }

    const datos = combo
    const idsPrevios = combos === null ? null : new Set(combos.map((c) => c.id))
    ocupadoRef.current = true
    setGuardando(true)
    setErrorDeFormulario('')
    setErrorDeServidorDeCombo(null)
    let guardado = false
    try {
      try {
        const cuerpo = aSolicitudDeCombo(datos)
        if (datos.id === null) await clienteDeCombosAbm.crear(cuerpo)
        else await clienteDeCombosAbm.actualizar(datos.id, cuerpo)
      } catch (e) {
        if (esComboInexistente(e)) {
          guardado = true
          setCombo(null)
          toast.error(MENSAJE_COMBO_INEXISTENTE)
          await recargarCombos()
          return
        }
        // El alta no tiene idempotencia: si el resultado es incierto y el combo ya figura, reintentar crearía un segundo.
        if (datos.id === null && idsPrevios !== null && esResultadoIncierto(e)) {
          const lista = await recargarCombos()
          const cuerpo = aSolicitudDeCombo(datos)
          if (lista?.some((c) => !idsPrevios.has(c.id) && comboCoincideConAlta(cuerpo, c)) === true) {
            guardado = true
            setCombo(null)
            toast.advertencia(AVISO_ALTA_CONFIRMADA_POR_LECTURA)
            return
          }
        }
        const rechazo = errorDeServidorDeCombo(e)
        setErrorDeServidorDeCombo(rechazo)
        setErrorDeFormulario(rechazo.campo === 'formulario' ? rechazo.mensaje : 'No se pudo guardar el combo.')
        setRechazos((n) => n + 1)
        return
      }
      guardado = true
      setCombo(null)
      toast.exito(`Combo "${datos.nombre.trim()}" ${datos.id === null ? 'creado' : 'actualizado'}.`)
      await recargarCombos()
    } finally {
      ocupadoRef.current = false
      setGuardando(false)
      if (guardado) soltar()
    }
  }

  const articuloElegible = esArticuloElegibleParaCombo({ unidadVenta, activo })
  const familiasListas = catalogos !== null && !catalogos.avisos.some((a) => a.includes('familias'))
  const empresasListas = catalogos !== null && !catalogos.avisos.some((a) => a.includes('empresas'))

  return (
    <div ref={contenedorRef} tabIndex={-1} className="ws-ed-columna" style={{ outline: 'none' }}>
      {errorDeApertura && (
        <div role="alert" className="alert alert-danger py-1 px-2 small mb-0">
          {errorDeApertura}
        </div>
      )}

      <section className="ws-ed-seccion">
        <div className="ws-ed-seccion-cabecera">
          <h3>Ofertas</h3>
          <span className="ws-ed-acciones">
            <button type="button" className="btn btn-outline-secondary d-inline-flex align-items-center gap-1" disabled={bloqueado} onClick={() => abrirOferta(async () => formularioDeOfertaParaArticulo(idArticulo, nombreArticulo))}>
              <Icono icono="agregar" />
              Oferta para este artículo
            </button>
            {familia !== null && (
              <button type="button" className="btn btn-outline-secondary d-inline-flex align-items-center gap-1" disabled={bloqueado} onClick={() => abrirOferta(async () => formularioDeOfertaParaFamilia(familia.id))}>
                <Icono icono="agregar" />
                Oferta para la familia
              </button>
            )}
          </span>
        </div>
        {errorDeOfertas && (
          <div role="alert" className="alert alert-danger py-1 px-2 small mb-0">
            {errorDeOfertas}
          </div>
        )}
        <table className="table align-middle ws-ed-tabla-seccion mb-0">
          <thead>
            <tr>
              <EncabezadoOrdenable columna="oferta" orden={ordenDeOfertas.orden} onAlternar={ordenDeOfertas.alternar}>
                Oferta
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="alcance" orden={ordenDeOfertas.orden} onAlternar={ordenDeOfertas.alternar}>
                Alcance
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="beneficio" orden={ordenDeOfertas.orden} onAlternar={ordenDeOfertas.alternar}>
                Beneficio
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="vigencia" orden={ordenDeOfertas.orden} onAlternar={ordenDeOfertas.alternar}>
                Vigencia
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="estado" orden={ordenDeOfertas.orden} onAlternar={ordenDeOfertas.alternar}>
                Estado
              </EncabezadoOrdenable>
              <th scope="col" className="text-end">
                Acciones
              </th>
            </tr>
          </thead>
          <tbody>
            {ordenDeOfertas.filas.map((f) => (
              <tr key={f.oferta.id}>
                <td className="fw-semibold">{f.oferta.nombre}</td>
                <td className="text-body-secondary">{f.alcance}</td>
                <td>{f.beneficio}</td>
                <td className="text-body-secondary">{f.vigencia}</td>
                <td>
                  <span className={`ws-ed-pildora ${ESTILO_DE_ESTADO[f.estado]}`}>{f.estado}</span>
                </td>
                <td className="text-end">
                  <BotonIcono icono="detalle" etiqueta={`Abrir oferta ${f.oferta.nombre}`} disabled={bloqueado} onClick={() => editarOferta(f.oferta)} />
                  <BotonIcono
                    icono="eliminar"
                    etiqueta={`Dar de baja ${f.oferta.nombre}`}
                    className="ms-1"
                    disabled={bloqueado}
                    onClick={(evento) => pedirBaja({ tipo: 'oferta', id: f.oferta.id, nombre: f.oferta.nombre, disparador: evento.currentTarget })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="ws-ed-seccion">
        <div className="ws-ed-seccion-cabecera">
          <h3>Combos</h3>
          <span className="ws-ed-acciones">
            <button
              type="button"
              className="btn btn-outline-secondary d-inline-flex align-items-center gap-1"
              disabled={bloqueado || !articuloElegible}
              onClick={() => abrirCombo(formularioDeComboConArticulo(idArticulo, nombreArticulo, unidadVenta))}
            >
              <Icono icono="agregar" />
              Combo con este artículo
            </button>
            {familia !== null && (
              <button
                type="button"
                className="btn btn-outline-secondary d-inline-flex align-items-center gap-1"
                disabled={bloqueado}
                onClick={() => abrirCombo(formularioDeComboConFamilia(familia.id, familia.nombre ?? ''))}
              >
                <Icono icono="agregar" />
                Combo con la familia
              </button>
            )}
          </span>
        </div>
        {errorDeCombos && (
          <div role="alert" className="alert alert-danger py-1 px-2 small mb-0">
            {errorDeCombos}
          </div>
        )}
        <table className="table align-middle ws-ed-tabla-seccion mb-0">
          <thead>
            <tr>
              <EncabezadoOrdenable columna="combo" orden={ordenDeCombos.orden} onAlternar={ordenDeCombos.alternar}>
                Combo
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="entraComo" orden={ordenDeCombos.orden} onAlternar={ordenDeCombos.alternar}>
                Entra como
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="componentes" orden={ordenDeCombos.orden} onAlternar={ordenDeCombos.alternar}>
                Componentes
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="precio" orden={ordenDeCombos.orden} onAlternar={ordenDeCombos.alternar} className="text-end">
                Precio
              </EncabezadoOrdenable>
              <EncabezadoOrdenable columna="estado" orden={ordenDeCombos.orden} onAlternar={ordenDeCombos.alternar}>
                Estado
              </EncabezadoOrdenable>
              <th scope="col" className="text-end">
                Acciones
              </th>
            </tr>
          </thead>
          <tbody>
            {ordenDeCombos.filas.map((f) => (
              <tr key={f.combo.id}>
                <td className="fw-semibold">{f.combo.nombre}</td>
                <td className="text-body-secondary">{f.entraComo}</td>
                <td className="text-body-secondary">{f.componentes}</td>
                <td className="text-end fw-semibold">{formatearImporte(f.combo.precio, { simbolo: true })}</td>
                <td>
                  <span className={`ws-ed-pildora ${ESTILO_DE_ESTADO[f.estado]}`}>{f.estado}</span>
                </td>
                <td className="text-end">
                  <BotonIcono
                    icono="detalle"
                    etiqueta={`Abrir combo ${f.combo.nombre}`}
                    disabled={bloqueado}
                    onClick={() => abrirCombo(aValoresCombo(f.combo))}
                  />
                  <BotonIcono
                    icono="eliminar"
                    etiqueta={`Dar de baja ${f.combo.nombre}`}
                    className="ms-1"
                    disabled={bloqueado}
                    onClick={(evento) => pedirBaja({ tipo: 'combo', id: f.combo.id, nombre: f.combo.nombre, disparador: evento.currentTarget })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {formulario !== null && catalogos !== null && (
        <ModalDeOferta
          key={formulario.id ?? 'nuevo'}
          valor={formulario}
          grupos={catalogos.grupos}
          categorias={catalogos.categorias}
          familias={catalogos.familias}
          empresas={catalogos.empresas}
          listasPrecio={catalogos.listasPrecio}
          guardando={guardando}
          ocupado={guardando}
          error={errorDeFormulario}
          avisos={[
            formulario.idFamilia !== '' && formulario.idFamilia !== null && formulario.idFamilia === familia?.id
              ? `Es una oferta de la familia ${nombreDeLaFamilia}: el cambio afecta a todos sus artículos.`
              : null,
            ...catalogos.avisos,
          ].filter((a): a is string => a !== null)}
          disparoDelError={rechazos}
          focoDeReserva={contenedorRef}
          onCambio={setFormulario}
          onGuardar={() => void guardarOferta()}
          onCancelar={cancelar}
        />
      )}

      {combo !== null && catalogos !== null && (
        <ModalDeCombo
          key={combo.id ?? 'nuevo'}
          valor={combo}
          familias={catalogos.familias}
          empresas={catalogos.empresas}
          familiasListas={familiasListas}
          empresasListas={empresasListas}
          guardando={guardando}
          ocupado={guardando}
          mostrarErrores={mostrarErroresDeCombo}
          errorDeServidor={errorDeServidorDeCombo_}
          error={errorDeFormulario}
          disparoDelError={rechazos}
          focoDeReserva={contenedorRef}
          onCambio={(valor) => {
            setCombo(valor)
            setErrorDeServidorDeCombo(null)
            setErrorDeFormulario('')
          }}
          onGuardar={() => void guardarCombo()}
          onCancelar={cancelar}
        />
      )}

      {baja !== null && (
        <ConfirmacionDeBaja
          titulo={`${baja.tipo === 'oferta' ? 'la oferta' : 'el combo'} "${baja.nombre}"`}
          ocupado={eliminando}
          disparador={baja.disparador}
          regreso={contenedorRef}
          error={errorDeBaja || null}
          onConfirmar={() => void confirmarBaja()}
          onCancelar={cancelarBaja}
        />
      )}
    </div>
  )
}
