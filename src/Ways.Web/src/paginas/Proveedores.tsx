import { useCallback, useEffect, useRef, useState } from 'react'
import { copiaDeFalloDeBaja } from '../api/bajas'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { ErrorApi } from '../api/cliente'
import { ultimaPaginaDePadron } from '../api/padron'
import {
  clienteDeProveedores,
  esColumnaOrdenableDeProveedores,
  FILTROS_DE_PROVEEDORES_INICIALES,
  type ColumnaOrdenableDeProveedores,
  type ConsultaDeProveedores,
  type FiltrosDeProveedores,
  type PaginaDeProveedores,
  type ProveedorDeGrilla,
} from '../api/proveedores'
import type { CondicionFiscalListado } from '../api/tipos'
import { BotonIcono, EnlaceIcono, Icono } from '../componentes/BotonIcono'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { EncabezadoOrdenable } from '../componentes/grilla'
import { usePadronEnServidor } from '../componentes/padron/usePadronEnServidor'
import { formatearImporte } from '../formato/importes'
import { useIdDePuntoVentaDeSesion } from '../puntoVenta/useIdDePuntoVentaDeSesion'
import { toast } from '../toasts/toasts'
import {
  aAlta,
  aFormulario,
  errorAlGuardarProveedor,
  formularioVacio,
  type ErrorDeProveedor,
  type Formulario,
} from './proveedorFormulario'
import {
  claseDeSaldo,
  MOTIVO_EN_USO,
  motivoDeNoPagar,
  OPCIONES_DE_DIA_DE_PEDIDO,
  OPCIONES_DE_ESTADO,
  OPCIONES_DE_SALDO,
  resumenDePedidos,
  textoDeMargen,
  textoDeSaldo,
} from './proveedores/grillaDeProveedores'
import { AltaDePagoAProveedor } from './pagos/AltaDePagoAProveedor'
import { AvisoDePagoIncierto } from './pagos/AvisoDePagoIncierto'
import { avisoTrasElAlta } from './pagos/avisosDelAlta'
import type { ResultadoDelAlta } from './pagos/useAltaDePago'
import { ModalDeProveedor } from './proveedores/ModalDeProveedor'

const AVISO_REFRESCO_FALLIDO = 'Se guardó, pero no se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_REFRESCO_FALLIDO_BAJA = 'Se eliminó, pero no se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_REFRESCO_FALLIDO_PAGO = 'El pago se registró, pero no se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_RELECTURA_FALLIDA = 'No se pudo actualizar la vista. Recargá la pantalla.'

/** El orden de siempre del servidor: se marca como activo mientras no se pida otro. */
const ORDEN_POR_DEFECTO = { columna: 'razonSocial', direccion: 'ascendente' } as const

const COLUMNAS: readonly { clave: ColumnaOrdenableDeProveedores; titulo: string; numerica?: boolean }[] = [
  { clave: 'razonSocial', titulo: 'Proveedor' },
  { clave: 'cuit', titulo: 'CUIT' },
  { clave: 'pedido', titulo: 'Pedido → entrega' },
  { clave: 'margen', titulo: 'Margen', numerica: true },
  { clave: 'saldo', titulo: 'Saldo', numerica: true },
  { clave: 'estado', titulo: 'Estado' },
]

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

type PropsFiltroDeOpciones = {
  clave: keyof FiltrosDeProveedores
  etiqueta: string
  opciones: readonly { valor: string; etiqueta: string }[]
  valor: string
  deshabilitado: boolean
  onCambio: (cambios: Partial<FiltrosDeProveedores>, enElActo: boolean) => void
}

function FiltroDeOpciones({ clave, etiqueta, opciones, valor, deshabilitado, onCambio }: PropsFiltroDeOpciones) {
  return (
    <select
      className="form-select form-select-sm"
      aria-label={`Filtrar por ${etiqueta}`}
      value={valor}
      disabled={deshabilitado}
      onChange={(e) => onCambio({ [clave]: e.target.value }, true)}
    >
      {opciones.map((o) => (
        <option key={o.valor} value={o.valor}>
          {o.etiqueta}
        </option>
      ))}
    </select>
  )
}

/**
 * ABM dedicado de proveedores (design decision 1: no la máquina genérica de catálogos) —
 * mismo shape que `Clientes.tsx`, sin fila protegida (proveedores no tiene equivalente al
 * Consumidor Final).
 *
 * La baja (fix/web-bajas-catalogos) sigue el mismo patrón que `Empresas.tsx`/`PaginaCatalogo.tsx`
 * (`react-async-state` regla 10): puerta modal (`ConfirmacionDeBaja`), token de generación +
 * `ocupadoRef` de re-entrancia compartidos entre guardado y baja, `bloqueado` deja inerte toda la
 * pantalla mientras cualquiera de las dos está en vuelo.
 *
 * El alta y la edición viven en un `Modal` (mismo criterio que `PaginaCatalogo.tsx`): un guardado
 * exitoso lo cierra y el resultado se avisa con un toast; el rechazo de un guardado se muestra adentro
 * (`errorFormulario`), porque un alert de la pantalla quedaría detrás del fondo. Los errores de la
 * carga del listado y de la baja siguen en la pantalla.
 */
export function Proveedores() {
  const [pagina, setPagina] = useState<PaginaDeProveedores | null>(null)
  const [condiciones, setCondiciones] = useState<CondicionFiscalListado[]>([])
  const [cargando, setCargando] = useState(true)
  /** Hasta la primera respuesta la pantalla es un "Cargando…"; después la tabla y sus filtros no se desmontan. */
  const [iniciando, setIniciando] = useState(true)
  const [error, setError] = useState('')
  const [errorFormulario, setErrorFormulario] = useState<ErrorDeProveedor | null>(null)
  const [formulario, setFormulario] = useState<Formulario | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [aPagar, setAPagar] = useState<ProveedorDeGrilla | null>(null)
  const [avisoIncierto, setAvisoIncierto] = useState('')
  const disparadorDePagoRef = useRef<HTMLElement | null>(null)
  const huboPagoAbiertoRef = useRef(false)
  /** El alta del pago terminó y su relectura está en vuelo. */
  const [refrescandoPago, setRefrescandoPago] = useState(false)
  /** La misma espera, para `cargar`: es quien la termina, recién cuando hay una página que mostrar. */
  const esperandoSaldoRef = useRef(false)
  /** Baja pendiente de confirmación: ver `Empresas.tsx`. */
  const [baja, setBaja] = useState<ProveedorDeGrilla | null>(null)
  /** Id del proveedor cuya baja está en vuelo (distinto de `guardando`, que cubre alta/edición). */
  const [ocupadoBaja, setOcupadoBaja] = useState<number | null>(null)
  const [disparadorDeLaPuerta, setDisparadorDeLaPuerta] = useState<HTMLElement | null>(null)
  /** Destino de foco cuando la modal se cierra con la pantalla inerte (guardado en vuelo): ningún
   * botón es alcanzable en ese momento. */
  const contenedorRef = useRef<HTMLDivElement>(null)

  /** Contrato de invalidación compartido por guardar y por la baja: ver `Empresas.tsx`. */
  const generacion = useRef(0)
  /** Espejo síncrono de "hay una escritura en vuelo" — la ÚNICA guarda de re-entrancia válida. */
  const ocupadoRef = useRef(false)
  /** Espejo de `bloqueado` (una escritura en vuelo, la puerta de baja o el pago abiertos) para el temporizador de los filtros, que no lee el render: un filtro tipeado antes espera a que termine. */
  const bloqueadoRef = useRef(false)

  /** La consulta aplicada (filtros, orden y página) vive en el hook: el refresco posterior a una escritura
   * recarga `consultaRef`, nunca el texto tipeado en un filtro y todavía no aplicado. */
  const padron = usePadronEnServidor<FiltrosDeProveedores, ColumnaOrdenableDeProveedores>(
    FILTROS_DE_PROVEEDORES_INICIALES,
    {
      esColumnaOrdenable: esColumnaOrdenableDeProveedores,
      ocupado: () => ocupadoRef.current || bloqueadoRef.current,
      ordenPorDefecto: ORDEN_POR_DEFECTO,
    },
  )
  const { irAPagina } = padron

  const idPuntoVenta = useIdDePuntoVentaDeSesion()
  // Solo "Se pide hoy" depende del punto de venta: cambiarlo no vuelve a pedir el listado en los demás casos.
  const idPuntoVentaDeHoy = padron.consulta.filtros.diaPedido === 'hoy' ? idPuntoVenta : null
  const idPuntoVentaRef = useRef(idPuntoVenta)
  useEffect(() => {
    idPuntoVentaRef.current = idPuntoVenta
  }, [idPuntoVenta])

  const cargar = useCallback(
    async (token: number, consulta: ConsultaDeProveedores, propagar = false, conservarError = false) => {
      setCargando(true)
      let recortada = false
      try {
        const resultado = await clienteDeProveedores.listarGrilla(consulta, idPuntoVentaRef.current)
        if (generacion.current !== token) return

        // Una baja puede vaciar la última página: se pide la última válida en vez de mostrar "Página 3 de 2".
        const ultima = ultimaPaginaDePadron(resultado.total, resultado.tamanio)
        if (resultado.pagina > ultima) {
          recortada = true
          irAPagina(ultima)

          return
        }

        setPagina(resultado)
        if (!conservarError) setError('')
      } catch (e) {
        if (generacion.current !== token) return
        if (propagar) throw e
        // Sin filas: el encabezado ya declara el orden pedido y no puede quedar sobre las del orden anterior.
        setPagina(null)
        setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los proveedores.')
      } finally {
        if (generacion.current === token) {
          setCargando(false)
          setIniciando(false)
          // Con la página recortada las filas en pantalla siguen siendo las viejas: la espera del pago la termina la
          // lectura de la página válida.
          if (!recortada && esperandoSaldoRef.current) {
            esperandoSaldoRef.current = false
            ocupadoRef.current = false
            setRefrescandoPago(false)
          }
        }
      }
    },
    [irAPagina],
  )

  // Se vuelve a pedir el listado cada vez que cambia la consulta aplicada (filtros, orden o página), y con "Se pide
  // hoy" también al cambiar de punto de venta.
  useEffect(() => {
    void cargar(++generacion.current, padron.consulta)
  }, [cargar, padron.consulta, idPuntoVentaDeHoy])

  useEffect(() => {
    clienteDeCatalogosFiscales.condicionesFiscales().then(setCondiciones).catch(() => setCondiciones([]))
  }, [])

  /** El refresco post-escritura va fuera del try/catch de la escritura: una escritura que ya
   * commiteó nunca se reporta como fallida (`react-async-state` regla 6). */
  async function refrescarTrasEscribir(token: number, mensajeOk: string | null, avisoDeFallo: string) {
    if (generacion.current !== token) return

    if (mensajeOk !== null) toast.exito(mensajeOk)
    try {
      await cargar(token, padron.consultaRef.current, true)
    } catch {
      if (generacion.current === token) toast.advertencia(avisoDeFallo)
    }
  }

  async function guardar() {
    if (!formulario || ocupadoRef.current) return

    const datos = formulario
    // Una lectura en vuelo queda invalidada por el token de esta escritura: no va a dejar datos ni a
    // bajar `cargando`. Si la escritura falla no hay refresco que lo repare, así que se vuelve a pedir.
    const habiaLecturaEnVuelo = cargando
    const token = ++generacion.current
    ocupadoRef.current = true
    setGuardando(true)
    setError('')
    setErrorFormulario(null)
    try {
      try {
        const alta = aAlta(datos)
        if (datos.id === null) {
          await clienteDeProveedores.crear(alta)
        } else {
          await clienteDeProveedores.actualizar(datos.id, alta)
        }
      } catch (e) {
        if (generacion.current === token) {
          setErrorFormulario(errorAlGuardarProveedor(e))
          if (habiaLecturaEnVuelo) void cargar(++generacion.current, padron.consultaRef.current)
        }

        return
      }

      if (generacion.current !== token) return

      setFormulario(null)
      await refrescarTrasEscribir(
        token,
        datos.id === null
          ? `Proveedor "${datos.razonSocial}" creado.`
          : `Proveedor "${datos.razonSocial}" actualizado.`,
        AVISO_REFRESCO_FALLIDO,
      )
    } finally {
      ocupadoRef.current = false
      setGuardando(false)
    }
  }

  function abrirFormulario(valor: Formulario) {
    setFormulario(valor)
    setError('')
    setErrorFormulario(null)
  }

  /** La modal no ofrece cancelar con una escritura en vuelo (`ocupado`), así que cerrar no supersede
   * ninguna escritura y no acuña generación. */
  function cancelarFormulario() {
    setFormulario(null)
  }

  /** Ver `Empresas.tsx`: mismo patrón de puerta, mismo contrato de invalidación, misma
   * re-entrancia. Abrir NO acuña generación: no hay escritura todavía. */
  function pedirBaja(p: ProveedorDeGrilla, disparador: HTMLElement | null) {
    if (ocupadoRef.current) return

    setDisparadorDeLaPuerta(disparador)
    setBaja(p)
    setError('')
  }

  function cancelarBaja() {
    if (ocupadoRef.current) return

    setDisparadorDeLaPuerta(null)
    setBaja(null)
    setError('')
  }

  async function confirmarBaja() {
    if (!baja || ocupadoRef.current) return

    const p = baja
    const token = ++generacion.current
    ocupadoRef.current = true
    setOcupadoBaja(p.id)
    setError('')
    try {
      try {
        await clienteDeProveedores.eliminar(p.id)
      } catch (e) {
        setError(copiaDeFalloDeBaja(e, 'el proveedor'))
        // La fila en pantalla quedó vieja: ahora está en uso. Se relee sin borrar el motivo.
        if (e instanceof ErrorApi && e.codigo === 'proveedor_en_uso') {
          setBaja({ ...p, enUso: true })
          try {
            await cargar(token, padron.consultaRef.current, true, true)
          } catch {
            toast.advertencia(AVISO_RELECTURA_FALLIDA)
          }
        }

        return
      }

      setBaja(null)
      // La baja del proveedor que se está editando se lleva también su formulario: dejarlo abierto
      // ofrecía guardar sobre una entidad que ya no existe.
      setFormulario((prev) => (prev?.id === p.id ? null : prev))
      await refrescarTrasEscribir(token, `Proveedor "${p.razonSocial}" eliminado.`, AVISO_REFRESCO_FALLIDO_BAJA)
    } finally {
      ocupadoRef.current = false
      setOcupadoBaja(null)
    }
  }

  /** El pago lo escribe su propio modal, que también avisa el éxito: acá se cierra, se actualiza el aviso a la vista
   * y se relee el saldo, con la pantalla inerte hasta que llega una página con el saldo releído (o la lectura
   * falla). */
  function alPagar({ aviso }: ResultadoDelAlta) {
    ocupadoRef.current = true
    esperandoSaldoRef.current = true
    setRefrescandoPago(true)
    setAPagar(null)
    setAvisoIncierto((vigente) => avisoTrasElAlta(vigente, aviso))
    void refrescarTrasEscribir(++generacion.current, null, aviso ? AVISO_RELECTURA_FALLIDA : AVISO_REFRESCO_FALLIDO_PAGO)
  }

  // `Modal` restaura el foco antes de que el botón Pagar deje de estar `aria-disabled`, y lo descarta: se lo devuelve
  // acá, ya cerrado el pago (un botón `aria-disabled` sigue siendo enfocable). Corre otra vez al terminar la relectura,
  // que puede haber sacado la fila: entonces el foco va a la pantalla. Solo actúa si el foco quedó en `<body>`.
  useEffect(() => {
    if (aPagar) {
      huboPagoAbiertoRef.current = true

      return
    }
    if (!huboPagoAbiertoRef.current) return

    if (!refrescandoPago) huboPagoAbiertoRef.current = false
    if (document.activeElement !== document.body) return

    const disparador = disparadorDePagoRef.current
    const destino = disparador?.isConnected ? disparador : contenedorRef.current
    destino?.focus()
  }, [aPagar, refrescandoPago])

  /** La puerta abierta, el pago abierto o cualquier escritura en vuelo bloquean la pantalla entera: ver
   * `Empresas.tsx`. */
  const bloqueado = guardando || refrescandoPago || ocupadoBaja !== null || baja !== null || aPagar !== null
  useEffect(() => {
    bloqueadoRef.current = bloqueado
  })

  const herramientas = (
    <nav>
      <button
        type="button"
        className="btn btn-primary text-nowrap"
        onClick={() => abrirFormulario(formularioVacio())}
        disabled={bloqueado}
      >
        <Icono icono="agregar" />
        Nuevo proveedor
      </button>
    </nav>
  )

  const filtros = padron.borrador
  const ultima = pagina ? ultimaPaginaDePadron(pagina.total, pagina.tamanio) : 1

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4 ws-gestion">
      <Box titulo="Proveedores" herramientas={herramientas} sinRelleno>
        {error && !baja && <div className="alert alert-danger m-3">{error}</div>}
        {avisoIncierto && (
          <AvisoDePagoIncierto mensaje={avisoIncierto} onRevisado={() => setAvisoIncierto('')} clase="m-3" />
        )}

        {baja && (
          <ConfirmacionDeBaja
            titulo={`el proveedor "${baja.razonSocial}"`}
            encabezado="Eliminar proveedor"
            etiquetaConfirmar="Eliminar"
            etiquetaEnCurso="Eliminando…"
            cuerpo={
              <p className="mb-0">
                Vas a eliminar a <strong>{baja.razonSocial}</strong>.{!baja.enUso && ' No tiene compras ni pagos.'}
              </p>
            }
            ocupado={ocupadoBaja !== null}
            disparador={disparadorDeLaPuerta}
            error={error}
            cancelarPrimero
            centrado
            clase="ws-gestion"
            onConfirmar={confirmarBaja}
            onCancelar={cancelarBaja}
          />
        )}

        {formulario && (
          <ModalDeProveedor
            valor={formulario}
            condiciones={condiciones}
            guardando={guardando}
            bloqueado={bloqueado}
            error={errorFormulario}
            focoDeReserva={contenedorRef}
            onCambio={setFormulario}
            onGuardar={guardar}
            onCancelar={cancelarFormulario}
          />
        )}

        {aPagar && (
          <AltaDePagoAProveedor
            proveedor={aPagar}
            focoDeReserva={disparadorDePagoRef}
            onCerrar={() => setAPagar(null)}
            onTerminado={alPagar}
          />
        )}

        {iniciando ? (
          <Cargando />
        ) : (
          <>
            <div className="table-responsive">
              <table className="table table-hover align-middle">
                <thead>
                  <tr>
                    {COLUMNAS.map((c) => (
                      <EncabezadoOrdenable
                        key={c.clave}
                        columna={c.clave}
                        orden={padron.consulta.orden ?? ORDEN_POR_DEFECTO}
                        onAlternar={(columna) => {
                          // Reordenar pide otro listado, que dejaría sin efecto la relectura de la escritura.
                          if (!bloqueado) padron.alternarOrden(columna)
                        }}
                        className={c.numerica ? 'text-end' : undefined}
                      >
                        {c.titulo}
                      </EncabezadoOrdenable>
                    ))}
                    <th scope="col" className="text-end">
                      Acciones
                    </th>
                  </tr>
                  <tr>
                    <td>
                      <input
                        type="search"
                        className="form-control form-control-sm"
                        aria-label="Filtrar por razón social o nombre de fantasía"
                        placeholder="Razón social o fantasía"
                        value={filtros.razonSocial}
                        disabled={bloqueado}
                        onChange={(e) => padron.cambiarFiltros({ razonSocial: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        type="search"
                        className="form-control form-control-sm"
                        aria-label="Filtrar por CUIT"
                        placeholder="CUIT"
                        value={filtros.cuitContiene}
                        disabled={bloqueado}
                        onChange={(e) => padron.cambiarFiltros({ cuitContiene: e.target.value })}
                      />
                    </td>
                    <td>
                      <FiltroDeOpciones
                        clave="diaPedido"
                        etiqueta="día de pedido"
                        opciones={OPCIONES_DE_DIA_DE_PEDIDO}
                        valor={filtros.diaPedido}
                        deshabilitado={bloqueado}
                        onCambio={padron.cambiarFiltros}
                      />
                    </td>
                    <td />
                    <td>
                      <FiltroDeOpciones
                        clave="saldo"
                        etiqueta="saldo"
                        opciones={OPCIONES_DE_SALDO}
                        valor={filtros.saldo}
                        deshabilitado={bloqueado}
                        onCambio={padron.cambiarFiltros}
                      />
                    </td>
                    <td>
                      <FiltroDeOpciones
                        clave="activo"
                        etiqueta="estado"
                        opciones={OPCIONES_DE_ESTADO}
                        valor={filtros.activo}
                        deshabilitado={bloqueado}
                        onCambio={padron.cambiarFiltros}
                      />
                    </td>
                    <td className="text-end">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary"
                        onClick={padron.limpiar}
                        disabled={bloqueado}
                      >
                        Limpiar
                      </button>
                    </td>
                  </tr>
                </thead>
                <tbody style={cargando ? { opacity: 0.6 } : undefined}>
                  {pagina?.items.map((p) => {
                    const motivoPago = motivoDeNoPagar(p.saldo)
                    const motivoBaja = p.enUso ? MOTIVO_EN_USO : null

                    return (
                      <tr key={p.id}>
                        <td>
                          <div className="fw-semibold">{p.razonSocial}</div>
                          {p.nombreFantasia && <div className="text-muted small">{p.nombreFantasia}</div>}
                        </td>
                        <td className="text-nowrap">{p.cuit ?? '—'}</td>
                        <td className="text-muted text-nowrap">{resumenDePedidos(p.pedidos)}</td>
                        <td className="text-end text-nowrap">{textoDeMargen(p.margen)}</td>
                        <td className={`text-end text-nowrap fw-semibold ${claseDeSaldo(p.saldo)}`}>{textoDeSaldo(p.saldo)}</td>
                        <td>
                          <span className={`badge ${p.activo ? 'text-bg-success' : 'text-bg-secondary'}`}>
                            {p.activo ? 'Activo' : 'Inactivo'}
                          </span>
                        </td>
                        <td className="text-end text-nowrap">
                          <div className="d-inline-flex ws-acciones">
                            <EnlaceIcono
                              icono="cuentaCorriente"
                              etiqueta={`Cuenta corriente de ${p.razonSocial}`}
                              to={`/proveedores/${p.id}/cuenta-corriente`}
                              target="_blank"
                              rel="noopener"
                              aria-disabled={bloqueado ? true : undefined}
                              onClick={(evento) => {
                                if (bloqueado) evento.preventDefault()
                              }}
                            />
                            <BotonIcono
                              icono="pagar"
                              etiqueta={`Pagar a ${p.razonSocial}${motivoPago ? ` (${motivoPago})` : ''}`}
                              title={motivoPago ?? 'Pagar'}
                              aria-disabled={motivoPago !== null || bloqueado ? true : undefined}
                              onClick={(evento) => {
                                if (motivoPago !== null || bloqueado) return
                                disparadorDePagoRef.current = evento.currentTarget
                                setError('')
                                setAPagar(p)
                              }}
                            />
                            <BotonIcono
                              icono="editar"
                              etiqueta={`Editar ${p.razonSocial}`}
                              onClick={() => abrirFormulario(aFormulario(p))}
                              disabled={bloqueado}
                            />
                            <BotonIcono
                              icono="eliminar"
                              etiqueta={`Eliminar ${p.razonSocial}${motivoBaja ? ` (${motivoBaja})` : ''}`}
                              title={motivoBaja ?? 'Eliminar'}
                              aria-disabled={motivoBaja !== null || bloqueado ? true : undefined}
                              onClick={(evento) => {
                                if (motivoBaja !== null || bloqueado) return
                                pedirBaja(p, evento.currentTarget)
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                  {pagina?.items.length === 0 && (
                    <tr>
                      <td colSpan={7} className="text-center text-muted py-4">
                        No hay proveedores que coincidan con los filtros.
                      </td>
                    </tr>
                  )}
                </tbody>
                {pagina && (
                  <tfoot>
                    <tr className="fw-bold">
                      <th scope="row" colSpan={4}>
                        Totales
                      </th>
                      <td className="text-end text-nowrap">
                        <div className="text-warning-emphasis">{formatearMoneda(pagina.totalDebo)}</div>
                        {pagina.totalAFavor > 0 && (
                          <div className="small text-info-emphasis">−{formatearMoneda(pagina.totalAFavor)}</div>
                        )}
                      </td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {pagina && (
              <div className="ws-pie d-flex justify-content-end align-items-center gap-2">
                <span className="small text-muted">
                  Página {pagina.pagina} de {ultima}
                </span>
                {ultima > 1 && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      disabled={cargando || bloqueado || pagina.pagina <= 1}
                      onClick={() => padron.cambiarPagina(-1)}
                    >
                      Anterior
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      disabled={cargando || bloqueado || pagina.pagina >= ultima}
                      onClick={() => padron.cambiarPagina(1)}
                    >
                      Siguiente
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </Box>
    </div>
  )
}
