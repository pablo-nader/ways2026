import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  advertenciasDePagoDeAdministracion,
  clienteDePagosDeAdministracion,
  esColumnaOrdenableDePagos,
  filtrosDePagosDeAdministracionVacios,
  copiaDeFalloDeEdicion,
  esPagoOriginadoEnPersonal,
  MOTIVO_PAGO_ORIGINADO_EN_PERSONAL,
  type FiltrosDePagosDeAdministracion,
  type OrdenDePagos,
} from '../api/registroDePagos'
import { ErrorApi } from '../api/cliente'
import { esResultadoIncierto } from '../api/cuentasTesoreria'
import { COPIA_RESULTADO_INCIERTO } from '../api/bajas'
import { toast } from '../toasts/toasts'
import type {
  AplicacionSolicitada,
  PagoDeAdministracionListado,
  OpcionDeProveedor,
  SolicitudDeEdicionDePagoConLineas,
} from '../api/tipos'
import { Box } from '../componentes/Box'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { Cargando } from '../componentes/Cargando'
import { PaginadorDeServidor } from '../componentes/grilla/PaginadorDeServidor'
import { useGrillaDeServidor } from '../componentes/grilla/useGrillaDeServidor'
import { formatearImporte } from '../formato/importes'
import { ModalDeAltaDePago, type AplicacionesDelAlta } from './pagos/ModalDeAltaDePago'
import { AvisoDePagoIncierto } from './pagos/AvisoDePagoIncierto'
import { avisoTrasElAlta } from './pagos/avisosDelAlta'
import { useAltaDePago } from './pagos/useAltaDePago'
import { useCatalogosDePago } from './pagos/useCatalogosDePago'
import { ModalDeEdicionDeAdministracion } from './pagos/ModalDeEdicionDeAdministracion'
import { ModalDeReasignacionDePago } from './pagos/ModalDeReasignacionDePago'
import { origenEditableDelPago } from './utilidadesPagosDelTurno'
import { GrillaDePagos } from './pagos/GrillaDePagos'
import { ModalDeComprasDelPago } from './pagos/ModalDeComprasDelPago'
import { ModalDeDetalleDePago } from './pagos/ModalDeDetalleDePago'
import {
  accionesDelPago,
  destinatarioDelPago,
  efectosDeEliminarPago,
  hayFiltrosDeColumna,
  motivoDeBloqueoDelPago,
} from './pagos/utilidadesGrillaDePagos'

const CLAVES_DE_BORRADOR = ['concepto'] as const satisfies readonly (keyof FiltrosDePagosDeAdministracion)[]

function consultarPagos(filtros: FiltrosDePagosDeAdministracion, orden: OrdenDePagos) {
  return clienteDePagosDeAdministracion.listar(filtros, orden)
}

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

/** Identificador del pago de `?id=N`, o `null` si falta o no es un entero positivo. */
function idDePagoDeLaUrl(valor: string | null): number | null {
  if (valor === null || !/^\d+$/.test(valor)) return null
  const id = Number(valor)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * "Pagos" (administración) — stage-gastos-admin-retroactivos, PR3, owner's use case 2: el admin
 * registra en cualquier momento un pago SIN turno, pagado directo de la tesorería (caja general)
 * de la empresa, incluida una fecha RETROACTIVA. Ruta admin-only (`GestionDeCatalogo` del lado
 * del servidor y `RutaProtegida rolesPermitidos={[ROL.Admin]}` acá) — a diferencia de "Pagos del
 * turno" (POS), esta pantalla no depende del punto de venta de sesión: empresa es el filtro/campo
 * ancla, punto de venta es opcional.
 *
 * react-async-state: el listado lo carga `useGrillaDeServidor`, cuya generación descarta la respuesta de toda
 * consulta que ya no es la última (regla 3; cada escritura termina con un `recargar` que la supera). El alta
 * vive en `useAltaDePago`.
 *
 * Edición y baja de un pago (modal / `ConfirmacionDeBaja`): comparten `escribiendoRef` y un
 * `bloqueado` que deja inerte la pantalla entera desde el click hasta que el refresco posterior
 * aterrizó (reglas 5, 9 y 13) — se bloquea el supersede en vez de reconciliarlo con tokens. Si el
 * pago es de caja de un turno cerrado, ambos avisan que el servidor recalcula el arqueo.
 */
export function Pagos() {
  const [parametros, setParametros] = useSearchParams()
  const idDeLaUrl = idDePagoDeLaUrl(parametros.get('id'))
  const [errorDelEnlace, setErrorDelEnlace] = useState('')
  const [avisoIncierto, setAvisoIncierto] = useState('')

  const grilla = useGrillaDeServidor({
    filtrosVacios: filtrosDePagosDeAdministracionVacios,
    clavesDeBorrador: CLAVES_DE_BORRADOR,
    consultar: consultarPagos,
    esColumna: esColumnaOrdenableDePagos,
    mensajeDeError: 'No se pudieron cargar los pagos.',
  })
  const { filtros, borrador, orden, pagina, cargando, cargaInicialHecha, error } = grilla
  const cambiarFiltroRef = useRef(grilla.cambiarFiltro)
  useEffect(() => {
    cambiarFiltroRef.current = grilla.cambiarFiltro
  })

  const {
    empresas,
    puntosVenta,
    medios,
    areas,
    proveedores,
    errorCatalogos,
    personal,
    errorDePersonal,
    mediosParaPago,
    proveedoresOrdenados,
  } = useCatalogosDePago((cargados) => {
    alta.aplicarCatalogos(cargados)
    // Empresa única: además del alta, se preselecciona el filtro.
    if (cargados.empresas.length === 1) cambiarFiltroRef.current({ idEmpresa: cargados.empresas[0].id })
  })
  const alta = useAltaDePago({ puntosVenta, areas, proveedores: proveedoresOrdenados })
  const { guardando, guardandoRef } = alta
  const [mostrarFormulario, setMostrarFormulario] = useState(false)

  /** Destino de foco si el disparador ya no es alcanzable al cerrar un modal. */
  const contenedorRef = useRef<HTMLDivElement>(null)
  /** Botón de fila que abrió el modal, capturado sincrónicamente en su `onClick` (regla 12 de react-async-state). */
  const disparadorDeFilaRef = useRef<HTMLElement | null>(null)
  /** Una escritura salió bien y su refresco todavía deja inertes las filas: el foco se devuelve cuando se rehabilitan. */
  const focoPendienteRef = useRef(false)
  /** Espejo de `bloqueado` para el enlace profundo, que decide después de un `await`. */
  const bloqueadoRef = useRef(false)

  const [edicion, setEdicion] = useState<PagoDeAdministracionListado | null>(null)
  const [guardandoEdicion, setGuardandoEdicion] = useState(false)
  const [errorEdicion, setErrorEdicion] = useState('')
  const [baja, setBaja] = useState<PagoDeAdministracionListado | null>(null)
  const [disparadorDeLaBaja, setDisparadorDeLaBaja] = useState<HTMLElement | null>(null)
  const [eliminando, setEliminando] = useState(false)
  const [errorBaja, setErrorBaja] = useState('')
  const escribiendoRef = useRef(false)
  const [detalle, setDetalle] = useState<PagoDeAdministracionListado | null>(null)
  const [comprasDelPago, setComprasDelPago] = useState<PagoDeAdministracionListado | null>(null)
  const [reasignacion, setReasignacion] = useState<PagoDeAdministracionListado | null>(null)
  const [reasignando, setReasignando] = useState(false)
  const [errorReasignacion, setErrorReasignacion] = useState('')
  /** La edición abierta nació de «Aplicar a compras». */
  const [entradaParaAplicar, setEntradaParaAplicar] = useState(false)

  async function registrarPago(aplicar: AplicacionesDelAlta) {
    const resultado = await alta.registrar(aplicar)
    if (resultado === null) return
    setMostrarFormulario(false)
    setAvisoIncierto((vigente) => avisoTrasElAlta(vigente, resultado.aviso))
    void grilla.recargar()
  }

  function abrirAlta() {
    alta.olvidarError()
    setMostrarFormulario(true)
  }

  /** El modal no ofrece cancelar con un alta en vuelo (`ocupado`), así que cerrar no supersede nada.
   * Cancelar descarta lo escrito: el próximo alta abre con los valores por defecto. */
  function cancelarAlta() {
    alta.descartar()
    setMostrarFormulario(false)
  }

  const quitarIdDeLaUrl = useCallback(() => {
    setParametros(
      (previos) => {
        const siguientes = new URLSearchParams(previos)
        siguientes.delete('id')
        return siguientes
      },
      { replace: true },
    )
  }, [setParametros])

  const catalogosListos = medios !== null

  // Enlace profundo `?id=N` (libro de tesorería): espera a los catálogos que el modal necesita y abre la edición de ese pago.
  useEffect(() => {
    if (idDeLaUrl === null || !catalogosListos) return

    let vigente = true
    setErrorDelEnlace('')

    clienteDePagosDeAdministracion
      .obtener(idDeLaUrl)
      .then((pago) => {
        if (!vigente) return
        if (esPagoOriginadoEnPersonal(pago)) {
          setErrorDelEnlace(MOTIVO_PAGO_ORIGINADO_EN_PERSONAL)
          quitarIdDeLaUrl()
        } else if (bloqueadoRef.current || escribiendoRef.current || guardandoRef.current) {
          setErrorDelEnlace('Hay una operación en curso: volvé a abrir el pago cuando termine.')
          quitarIdDeLaUrl()
        } else if (motivoDeBloqueoDelPago(pago) !== null) {
          // Igual que la grilla: un pago conciliado se ve, no se edita.
          setErrorEdicion('')
          disparadorDeFilaRef.current = null
          setDetalle(pago)
        } else {
          setErrorEdicion('')
          setEntradaParaAplicar(false)
          disparadorDeFilaRef.current = null
          setEdicion(pago)
        }
      })
      .catch((e) => {
        if (!vigente) return
        setErrorDelEnlace(e instanceof ErrorApi ? e.message : 'No se pudo cargar el pago.')
        quitarIdDeLaUrl()
      })

    return () => {
      vigente = false
    }
  }, [idDeLaUrl, catalogosListos, quitarIdDeLaUrl, guardandoRef])

  function ocupadoEscribiendo() {
    return escribiendoRef.current || guardandoRef.current
  }

  function abrirEdicion(pago: PagoDeAdministracionListado, paraAplicar = false) {
    if (ocupadoEscribiendo()) return
    setErrorEdicion('')
    setEntradaParaAplicar(paraAplicar)
    setEdicion(pago)
  }

  function cancelarEdicion() {
    if (escribiendoRef.current) return
    setEdicion(null)
    setErrorEdicion('')
    quitarIdDeLaUrl()
  }

  async function guardarEdicion(
    solicitud: SolicitudDeEdicionDePagoConLineas | null,
    aplicaciones: AplicacionSolicitada[],
  ) {
    if (!edicion || ocupadoEscribiendo()) return

    const idGasto = edicion.id
    escribiendoRef.current = true
    setGuardandoEdicion(true)
    setErrorEdicion('')

    try {
      if (solicitud !== null) {
        try {
          await clienteDePagosDeAdministracion.actualizar(idGasto, solicitud)
        } catch (e) {
          setErrorEdicion(copiaDeFalloDeEdicion(e))
          return
        }
      }

      let aplicado = true
      if (aplicaciones.length > 0) {
        try {
          await clienteDePagosDeAdministracion.aplicar(idGasto, aplicaciones)
        } catch (e) {
          aplicado = false
          const motivo = e instanceof ErrorApi && e.message.trim() ? e.message : 'No se pudo aplicar el pago a las compras.'
          // Un resultado incierto no se reintenta a ciegas: aplicar de nuevo agrandaría la aplicación.
          if (esResultadoIncierto(e)) setAvisoIncierto(COPIA_RESULTADO_INCIERTO)
          else if (solicitud !== null) setAvisoIncierto(`El pago se guardó, pero no se aplicó a las compras: ${motivo}`)
          else {
            setErrorEdicion(motivo)
            alta.releerPendientes()
            return
          }
        }
      }

      setEdicion(null)
      focoPendienteRef.current = true
      quitarIdDeLaUrl()
      if (aplicado) toast.exito('Pago actualizado.')
      // regla 6: el refresco está aislado de la escritura; si falla, `error` lo dice aparte y el
      // toast de éxito se mantiene.
      await grilla.recargar()
    } finally {
      // Sin gate de token a propósito: la guarda de ref impide otra escritura en vuelo.
      escribiendoRef.current = false
      setGuardandoEdicion(false)
    }
  }

  function abrirReasignacion(pago: PagoDeAdministracionListado) {
    if (ocupadoEscribiendo()) return
    setErrorReasignacion('')
    setReasignacion(pago)
  }

  function cancelarReasignacion() {
    if (escribiendoRef.current) return
    setReasignacion(null)
    setErrorReasignacion('')
  }

  async function confirmarReasignacion(idPersonal: number) {
    if (!reasignacion || ocupadoEscribiendo()) return

    const idPago = reasignacion.id
    escribiendoRef.current = true
    setReasignando(true)
    setErrorReasignacion('')

    try {
      try {
        const respuesta = await clienteDePagosDeAdministracion.reasignarPersonal(idPago, idPersonal)
        toast.exito(`Pago reasignado: ${respuesta.concepto}.`)
      } catch (e) {
        if (!esResultadoIncierto(e)) {
          setErrorReasignacion(e instanceof ErrorApi && e.message.trim() ? e.message : 'No se pudo reasignar el pago.')
          return
        }
        setAvisoIncierto(COPIA_RESULTADO_INCIERTO)
      }

      setReasignacion(null)
      focoPendienteRef.current = true
      await grilla.recargar()
    } finally {
      escribiendoRef.current = false
      setReasignando(false)
    }
  }

  function pedirBaja(pago: PagoDeAdministracionListado, disparador: HTMLElement | null) {
    if (ocupadoEscribiendo()) return
    setDisparadorDeLaBaja(disparador)
    setBaja(pago)
    setErrorBaja('')
  }

  function cancelarBaja() {
    if (escribiendoRef.current) return
    setDisparadorDeLaBaja(null)
    setBaja(null)
    setErrorBaja('')
  }

  async function confirmarBaja() {
    if (!baja || ocupadoEscribiendo()) return

    const idGasto = baja.id
    escribiendoRef.current = true
    setEliminando(true)
    setErrorBaja('')

    try {
      try {
        await clienteDePagosDeAdministracion.eliminar(idGasto)
      } catch (e) {
        setErrorBaja(copiaDeFalloDeEdicion(e, 'eliminar'))
        return
      }

      setBaja(null)
      setDisparadorDeLaBaja(null)
      focoPendienteRef.current = true
      toast.exito('Pago eliminado.')
      await grilla.recargar()
    } finally {
      escribiendoRef.current = false
      setEliminando(false)
    }
  }

  const puntosVentaDeLaEmpresaDelFiltro = useMemo(
    () => (puntosVenta ?? []).filter((pv) => filtros.idEmpresa === null || pv.idEmpresa === filtros.idEmpresa),
    [puntosVenta, filtros.idEmpresa],
  )
  const proveedorPorId = useMemo(() => {
    const indice: Record<number, OpcionDeProveedor> = {}
    for (const p of proveedores ?? []) indice[p.id] = p
    return indice
  }, [proveedores])

  function razonSocialDeProveedor(idProveedor: number): string | undefined {
    return proveedorPorId[idProveedor]?.razonSocial
  }

  function nombreDePuntoVenta(idPuntoVenta: number): string {
    return puntosVenta?.find((pv) => pv.id === idPuntoVenta)?.nombre ?? `PV #${idPuntoVenta}`
  }

  /** La edición, la baja, el detalle o las compras abiertos, o cualquier escritura (y su refresco) en vuelo, dejan inerte
   * la pantalla entera: ver el comentario del componente. */
  const bloqueado =
    guardando ||
    guardandoEdicion ||
    reasignando ||
    reasignacion !== null ||
    eliminando ||
    edicion !== null ||
    baja !== null ||
    detalle !== null ||
    comprasDelPago !== null ||
    mostrarFormulario
  /** Las acciones de fila además esperan al refresco posterior a una escritura. */
  const filasBloqueadas = bloqueado || cargando

  useEffect(() => {
    bloqueadoRef.current = bloqueado
  })

  // Tras una escritura exitosa el disparador sigue `disabled` hasta que el refresco aterriza, así que el modal no pudo
  // devolverle el foco y este cayó en `<body>`. Al rehabilitarse las filas se lo devuelve (solo si nadie lo movió): al
  // disparador si sigue en pantalla y, si se fue con la baja, al contenedor de la pantalla.
  useEffect(() => {
    if (filasBloqueadas || !focoPendienteRef.current) return
    focoPendienteRef.current = false
    const activo = document.activeElement
    if (activo !== null && activo !== document.body) return
    const disparador = disparadorDeFilaRef.current
    if (disparador?.isConnected && !disparador.matches(':disabled')) disparador.focus()
    else contenedorRef.current?.focus()
  }, [filasBloqueadas])

  const hayFiltros = hayFiltrosDeColumna(filtros, borrador.concepto)

  /** Limpiar vacía los filtros de columna; la empresa es de la cabecera y se conserva. */
  function limpiarFiltros() {
    const idEmpresa = filtros.idEmpresa
    grilla.limpiar()
    grilla.cambiarFiltro({ idEmpresa })
  }

  function alAccionarFila(accion: 'ver' | 'editar' | 'aplicar' | 'compras' | 'eliminar', pago: PagoDeAdministracionListado, disparador: HTMLElement) {
    if (ocupadoEscribiendo()) return
    disparadorDeFilaRef.current = disparador
    switch (accion) {
      case 'editar':
        abrirEdicion(pago)
        break
      case 'ver':
        setDetalle(pago)
        break
      case 'aplicar':
        abrirEdicion(pago, true)
        break
      case 'compras':
        setComprasDelPago(pago)
        break
      case 'eliminar':
        pedirBaja(pago, disparador)
        break
    }
  }

  const herramientas = (
    <nav className="p-2 d-flex gap-2 align-items-center">
      <label className="d-inline-flex align-items-center gap-2 small text-nowrap mb-0" htmlFor="pagos-admin-filtro-empresa">
        Empresa
        <select
          id="pagos-admin-filtro-empresa"
          className="form-select form-select-sm w-auto"
          value={filtros.idEmpresa ?? ''}
          disabled={bloqueado}
          onChange={(e) => grilla.cambiarFiltro({ idEmpresa: e.target.value === '' ? null : Number(e.target.value), idPuntoVenta: null })}
        >
          <option value="">Todas</option>
          {(empresas ?? []).map((emp) => (
            <option key={emp.id} value={emp.id}>
              {emp.razonSocial}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn-sm btn-success text-nowrap" disabled={bloqueado} onClick={abrirAlta}>
        Nuevo pago
      </button>
    </nav>
  )

  const destinatarioDe = (pago: PagoDeAdministracionListado) => destinatarioDelPago(pago, razonSocialDeProveedor).texto
  const efectosDeLaBaja = baja ? efectosDeEliminarPago(baja) : null

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4">
      <Box titulo="Pagos" variante="inverse" herramientas={herramientas}>
        {errorCatalogos && <div className="alert alert-warning py-1 px-2 small">{errorCatalogos}</div>}
        {avisoIncierto && <AvisoDePagoIncierto mensaje={avisoIncierto} onRevisado={() => setAvisoIncierto('')} />}
        {errorDelEnlace && <div className="alert alert-danger">{errorDelEnlace}</div>}

        {baja && efectosDeLaBaja && (
          <ConfirmacionDeBaja
            titulo={`el pago "${baja.concepto}"`}
            pregunta="Eliminar"
            cuerpo={
              <>
                <p className="mb-2">
                  Vas a eliminar el pago <strong>{baja.concepto}</strong>
                  {destinatarioDe(baja) ? ` a ${destinatarioDe(baja)}` : ''} por <strong>{formatearMoneda(baja.importe)}</strong>.
                </p>
                <ul className="ps-3 text-body-secondary">
                  <li>{efectosDeLaBaja.cajaYArqueo}</li>
                  {efectosDeLaBaja.recuperaSaldoLaCompra && <li className="text-body">{efectosDeLaBaja.recuperaSaldoLaCompra}</li>}
                </ul>
                <div role="note" className="alert alert-danger py-2 px-3 mb-0 fw-semibold">
                  No se puede deshacer.
                </div>
              </>
            }
            etiquetaConfirmar="Eliminar pago"
            etiquetaEnCurso="Eliminando…"
            ocupado={eliminando}
            disparador={disparadorDeLaBaja}
            error={errorBaja}
            onConfirmar={() => void confirmarBaja()}
            onCancelar={cancelarBaja}
          />
        )}

        {mostrarFormulario && (
          <ModalDeAltaDePago
            valor={alta.formulario}
            onCambio={alta.setFormulario}
            empresas={empresas ?? []}
            puntosVenta={alta.puntosVentaDelFormulario}
            medios={mediosParaPago}
            areas={areas ?? []}
            proveedores={proveedoresOrdenados}
            personal={personal}
            errorDePersonal={errorDePersonal}
            fechaMaxima={alta.fechaMaxima}
            error={alta.error}
            disparoDeError={alta.disparoDeError}
            revisionDePendientes={alta.revisionDePendientes}
            guardando={guardando}
            focoDeReserva={contenedorRef}
            onRegistrar={(aplicar) => void registrarPago(aplicar)}
            onCancelar={cancelarAlta}
          />
        )}

        {error && (
          <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => void grilla.recargar()}>
              Reintentar
            </button>
          </div>
        )}
        {cargando && !cargaInicialHecha && <Cargando />}

        {cargaInicialHecha && (
          <>
            <GrillaDePagos
              pagina={pagina}
              orden={orden}
              onAlternarOrden={grilla.alternarOrden}
              filtros={filtros}
              borrador={borrador}
              onFiltro={grilla.cambiarFiltro}
              onBorrador={grilla.cambiarBorrador}
              onLimpiar={limpiarFiltros}
              hayFiltros={hayFiltros}
              proveedores={proveedoresOrdenados}
              personal={personal}
              medios={mediosParaPago}
              puntosVentaDelFiltro={puntosVentaDeLaEmpresaDelFiltro}
              nombreDePuntoVenta={nombreDePuntoVenta}
              razonSocialDeProveedor={razonSocialDeProveedor}
              cargando={cargando}
              bloqueado={bloqueado}
              filasInertes={filasBloqueadas}
              onAccion={alAccionarFila}
            />
            {pagina && (
              <PaginadorDeServidor
                pagina={pagina.pagina}
                tamanio={pagina.tamanio}
                total={pagina.total}
                sustantivo="pago"
                etiquetaDeTamanio="Pagos por página"
                inerte={filasBloqueadas}
                onTamanio={grilla.cambiarTamanio}
                onPagina={grilla.cambiarPagina}
              />
            )}
          </>
        )}

      </Box>

      {detalle && (
        <ModalDeDetalleDePago
          key={detalle.id}
          pago={detalle}
          destinatario={destinatarioDe(detalle)}
          nombreDePuntoVenta={detalle.idPuntoVenta === null ? null : nombreDePuntoVenta(detalle.idPuntoVenta)}
          motivoDeBloqueo={accionesDelPago(detalle).motivoDeBloqueo}
          onReasignar={
            esPagoOriginadoEnPersonal(detalle)
              ? () => {
                  const pago = detalle
                  setDetalle(null)
                  abrirReasignacion(pago)
                }
              : null
          }
          onCerrar={() => {
            setDetalle(null)
            quitarIdDeLaUrl()
          }}
        />
      )}

      {comprasDelPago && (
        <ModalDeComprasDelPago
          key={comprasDelPago.id}
          pago={comprasDelPago}
          destinatario={destinatarioDe(comprasDelPago) ?? 'Sin destinatario'}
          onCerrar={(huboEscrituras) => {
            setComprasDelPago(null)
            if (!huboEscrituras) return
            focoPendienteRef.current = true
            void grilla.recargar()
          }}
        />
      )}

      {reasignacion && (
        <ModalDeReasignacionDePago
          key={reasignacion.id}
          pago={reasignacion}
          guardando={reasignando}
          error={errorReasignacion}
          onConfirmar={(idPersonal) => void confirmarReasignacion(idPersonal)}
          onCancelar={cancelarReasignacion}
        />
      )}

      {edicion && (
        <ModalDeEdicionDeAdministracion
          key={edicion.id}
          pago={edicion}
          medios={mediosParaPago}
          proveedores={proveedores ?? []}
          areas={areas ?? []}
          personal={personal ?? []}
          errorDePersonal={errorDePersonal}
          advertencias={advertenciasDePagoDeAdministracion(edicion)}
          origenEditable={origenEditableDelPago(edicion)}
          entradaParaAplicar={entradaParaAplicar}
          revisionDePendientes={alta.revisionDePendientes}
          guardando={guardandoEdicion}
          error={errorEdicion}
          onGuardar={(solicitud, aplicaciones) => void guardarEdicion(solicitud, aplicaciones)}
          onCancelar={cancelarEdicion}
        />
      )}
    </div>
  )
}
