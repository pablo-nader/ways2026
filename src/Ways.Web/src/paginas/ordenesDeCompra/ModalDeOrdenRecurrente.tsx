import { useEffect, useMemo, useRef, useState } from 'react'
import { clienteDeCatalogosFiscales } from '../../api/catalogos'
import { fechaDeHoyParaPago } from '../../api/compras'
import { completarConArticulo, normalizarFilas, type LineaDeCompraFormulario } from '../../api/lineaDeCompra'
import {
  clienteDeOrdenesDeCompra,
  formatearMonedaNullable,
  lineaDeOrdenCompleta,
  lineasDeOrdenIncompletas,
  MODO_DE_PRECIOS_DE_ORDEN,
  totalesDeOrdenEnPantalla,
} from '../../api/ordenesDeCompra'
import { clienteDeOrganizacion } from '../../api/organizacion'
import { clienteDeProveedores, type OpcionDeProveedorDeCompra } from '../../api/proveedores'
import type { AlicuotaIvaListado, LoteRecurrenteCreado, PuntoVentaListado } from '../../api/tipos'
import { CampoFecha } from '../../componentes/CampoFecha'
import { Modal } from '../../componentes/Modal'
import { pluralizar } from '../../formato/pluralizar'
import { useIdDePuntoVentaDeSesion } from '../../puntoVenta/useIdDePuntoVentaDeSesion'
import { GrillaDeItemsDeCompra } from '../compras/GrillaDeItemsDeCompra'
import { proveedoresOfrecidos } from '../compras/proveedorDeCompra'
import { fechaDeCalendarioATexto } from '../compras/reglasDePagosDeCompra'
import { useMontado } from '../familias/useMontado'
import { useUnidadesDeVentaDeLineas } from '../useUnidadesDeVentaDeLineas'
import {
  aSolicitudDeLoteRecurrente,
  DIAS_DE_LA_SEMANA,
  esRechazoDeLaClaveDeLote,
  intentoDeLote,
  type IntentoDeLote,
  mensajeDeLoQueImpideCrearLote,
  MENSAJE_DE_TOPE,
  pisoDeFechaDeLote,
  planDeLote,
  TOPE_DE_ORDENES_POR_LOTE,
  textoDeErrorDeLote,
  TODOS_LOS_DIAS,
} from './loteRecurrente'

type Props = {
  /** Cierra el modal sin crear nada. */
  onCerrar: () => void
  /** Se creó el lote: quien abre el modal lo cierra, avisa y refresca el listado. */
  onCreado: (lote: LoteRecurrenteCreado) => void
  /** Punto de extensión: los días de pedido o entrega del proveedor elegido, cuando Proveedores los tenga. `null` o sin función, todos los días. */
  diasDelProveedor?: (idProveedor: number) => readonly number[] | null
}

/** "dd/mm" de una fecha `YYYY-MM-DD`. */
function diaYMes(iso: string | null): string {
  return iso === null ? '—' : fechaDeCalendarioATexto(iso).slice(0, 5)
}

/** Alta de un lote de órdenes recurrentes: una orden pendiente por cada día elegido entre dos fechas, todas con las mismas líneas. */
export function ModalDeOrdenRecurrente({ onCerrar, onCreado, diasDelProveedor }: Props) {
  const montado = useMontado()
  const hoy = fechaDeHoyParaPago()
  const piso = pisoDeFechaDeLote(hoy)

  // ---- referencia: alícuotas y puntos de venta; los proveedores dependen de la empresa del punto de venta -----------------------
  const [alicuotas, setAlicuotas] = useState<AlicuotaIvaListado[] | null>(null)
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [proveedores, setProveedores] = useState<OpcionDeProveedorDeCompra[] | null>(null)
  const [errorReferencia, setErrorReferencia] = useState('')
  const [errorProveedores, setErrorProveedores] = useState('')

  useEffect(() => {
    let vigente = true
    const marcarError = (mensaje: string) => {
      if (vigente) setErrorReferencia((prev) => (prev ? `${prev} ${mensaje}` : mensaje))
    }

    clienteDeCatalogosFiscales
      .alicuotasIva()
      .then((lista) => vigente && setAlicuotas(lista))
      .catch(() => {
        if (vigente) setAlicuotas([])
        marcarError('No se pudieron cargar las alícuotas de IVA.')
      })

    clienteDeOrganizacion
      .listarPuntosVenta()
      .then((lista) => vigente && setPuntosVenta(lista))
      .catch(() => {
        if (vigente) setPuntosVenta([])
        marcarError('No se pudieron cargar los puntos de venta.')
      })

    return () => {
      vigente = false
    }
  }, [])

  const referenciaOk = alicuotas !== null && puntosVenta !== null && errorReferencia === '' && errorProveedores === ''
  const porcentajePorAlicuota = useMemo(() => {
    const indice: Record<number, number> = {}
    for (const a of alicuotas ?? []) indice[a.id] = a.porcentaje
    return indice
  }, [alicuotas])

  // ---- formulario ------------------------------------------------------------------------------------------------------------
  const [idProveedor, setIdProveedor] = useState<number | ''>('')
  const [idPuntoVenta, setIdPuntoVenta] = useState<number | ''>('')
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [dias, setDias] = useState<readonly number[]>(TODOS_LOS_DIAS)
  const [observaciones, setObservaciones] = useState('')
  const proximaClaveRef = useRef(1)
  const [lineas, setLineas] = useState<LineaDeCompraFormulario[]>(() => normalizarFilas([], proximaClaveRef.current++))
  useUnidadesDeVentaDeLineas(lineas, setLineas, true, completarConArticulo)

  const idEmpresaDeProveedores = useMemo(() => {
    const lista = puntosVenta ?? []
    const elegido = lista.find((pv) => pv.id === idPuntoVenta)
    if (elegido) return elegido.idEmpresa
    const empresas = new Set(lista.map((pv) => pv.idEmpresa))
    return empresas.size === 1 ? [...empresas][0] : null
  }, [puntosVenta, idPuntoVenta])

  const empresaDeProveedoresRef = useRef<number | null>(null)
  useEffect(() => {
    if (idEmpresaDeProveedores === null) return
    if (empresaDeProveedoresRef.current !== null && empresaDeProveedoresRef.current !== idEmpresaDeProveedores) setProveedores(null)
    empresaDeProveedoresRef.current = idEmpresaDeProveedores
    let vigente = true

    clienteDeProveedores
      .opcionesDeCompra(idEmpresaDeProveedores)
      .then((respuesta) => {
        if (!vigente) return
        setProveedores(respuesta.items)
        setErrorProveedores('')
        // Nunca se envía un proveedor que el selector no muestra.
        setIdProveedor((actual) => (actual !== '' && !respuesta.items.some((p) => p.id === actual) ? '' : actual))
      })
      .catch(() => {
        if (!vigente) return
        setProveedores((previos) => previos ?? [])
        setErrorProveedores('No se pudieron cargar los proveedores.')
      })

    return () => {
      vigente = false
    }
  }, [idEmpresaDeProveedores])

  // El punto de venta de la sesión (o el único que haya) se preselecciona una vez.
  const idPuntoVentaDeSesion = useIdDePuntoVentaDeSesion()
  const puntoVentaPreseleccionadoRef = useRef(false)
  useEffect(() => {
    if (puntoVentaPreseleccionadoRef.current || puntosVenta === null) return
    puntoVentaPreseleccionadoRef.current = true
    const elegido = puntosVenta.find((pv) => pv.id === idPuntoVentaDeSesion) ?? (puntosVenta.length === 1 ? puntosVenta[0] : null)
    if (elegido === null) return
    setIdPuntoVenta((prev) => (prev === '' ? elegido.id : prev))
  }, [puntosVenta, idPuntoVentaDeSesion])

  // ---- escritura: una sola creación en vuelo, con su reentrada síncrona ------------------------------------------------------
  const [guardando, setGuardando] = useState(false)
  const guardandoRef = useRef(false)
  // Clave de idempotencia del último envío: un reintento de la MISMA solicitud la reutiliza (no duplica el lote si el primero llegó al
  // servidor); si cambia cualquier dato, el envío siguiente lleva una nueva. Se descarta al crear.
  const intentoRef = useRef<IntentoDeLote | null>(null)
  const [error, setError] = useState('')
  const [consultando, setConsultando] = useState(false)
  const [creandoArticulo, setCreandoArticulo] = useState(false)
  const [cambiosDeProveedor, setCambiosDeProveedor] = useState(0)

  function cambiarLinea(clave: number, cambios: Partial<LineaDeCompraFormulario>) {
    if (guardando) return
    const claveNueva = proximaClaveRef.current++
    setLineas((prev) => normalizarFilas(prev.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)), claveNueva))
  }

  function quitarLinea(clave: number) {
    if (guardando) return
    const claveNueva = proximaClaveRef.current++
    setLineas((prev) => normalizarFilas(prev.filter((l) => l.clave !== clave), claveNueva))
  }

  function cambiarProveedor(valor: string) {
    if (guardando) return
    const id = valor === '' ? '' : Number(valor)
    setIdProveedor(id)
    setCambiosDeProveedor((n) => n + 1)
    const delProveedor = id === '' ? null : (diasDelProveedor?.(id) ?? null)
    if (delProveedor !== null) setDias(delProveedor)
  }

  function alternarDia(iso: number) {
    if (guardando) return
    setDias((prev) => (prev.includes(iso) ? prev.filter((d) => d !== iso) : [...prev, iso]))
  }

  const plan = useMemo(() => planDeLote(desde, hasta, dias), [desde, hasta, dias])
  const totales = useMemo(() => totalesDeOrdenEnPantalla(lineas, porcentajePorAlicuota), [lineas, porcentajePorAlicuota])
  const hayLineaCotizada = lineas.some((l) => lineaDeOrdenCompleta(l) && l.importe !== null)
  const incompletas = lineasDeOrdenIncompletas(lineas).length
  const puedeCrear = referenciaOk && !guardando && !consultando && !creandoArticulo && plan.cantidad > 0 && !plan.excedeElTope && incompletas === 0

  async function crear() {
    if (guardandoRef.current) return
    const entrada = { idProveedor, idPuntoVenta, desde, hasta, dias, observaciones }
    const impedimento = mensajeDeLoQueImpideCrearLote({ ...entrada, lineas, hoy })
    if (impedimento !== null) {
      setError(impedimento)
      return
    }

    guardandoRef.current = true
    setGuardando(true)
    setError('')
    let cerrado = false
    try {
      intentoRef.current = intentoDeLote(intentoRef.current, JSON.stringify(aSolicitudDeLoteRecurrente(entrada, lineas, '', porcentajePorAlicuota)))
      const lote = await clienteDeOrdenesDeCompra.crearLote(aSolicitudDeLoteRecurrente(entrada, lineas, intentoRef.current.clave, porcentajePorAlicuota))
      intentoRef.current = null
      if (!montado.current) return
      cerrado = true
      onCreado(lote)
    } catch (e) {
      if (esRechazoDeLaClaveDeLote(e)) intentoRef.current = null
      if (!montado.current) return
      setError(textoDeErrorDeLote(e))
    } finally {
      guardandoRef.current = false
      if (montado.current && !cerrado) setGuardando(false)
    }
  }

  const cantidadEnTexto = plan.excedeElTope ? `más de ${TOPE_DE_ORDENES_POR_LOTE} órdenes` : pluralizar(plan.cantidad, 'orden', 'órdenes')
  const textoDelBoton = guardando ? 'Creando…' : plan.excedeElTope ? 'Crear órdenes' : `Crear ${cantidadEnTexto}`

  return (
    <Modal
      titulo="Orden recurrente"
      tamano="xl"
      desplazable
      ocupado={guardando}
      onCerrar={onCerrar}
      pie={
        <>
          <div className="me-auto small">
            <div className="fw-semibold" aria-live="polite">
              Se crean {cantidadEnTexto}
            </div>
            {plan.excedeElTope ? (
              <div className="text-danger">{MENSAJE_DE_TOPE}</div>
            ) : (
              plan.primera !== null && (
                <div className="text-muted">
                  Del {diaYMes(plan.primera)} al {diaYMes(plan.ultima)}
                </div>
              )
            )}
            <div className="text-muted">Total estimado por orden: {formatearMonedaNullable(hayLineaCotizada ? totales.total : null)}</div>
          </div>
          <button type="button" className="btn btn-outline-secondary" disabled={guardando} onClick={onCerrar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={!puedeCrear} onClick={() => void crear()}>
            {textoDelBoton}
          </button>
        </>
      }
    >
      {error && (
        <div className="alert alert-danger py-1 px-2 small" role="alert">
          {error}
        </div>
      )}
      {(errorReferencia || errorProveedores) && (
        <div className="alert alert-warning py-1 px-2 small" role="alert">
          {[errorReferencia, errorProveedores].filter(Boolean).join(' ')}
        </div>
      )}

      <div className="row g-2 mb-3">
        <div className="col-md-4">
          <label className="form-label" htmlFor="oc-recurrente-proveedor">
            Proveedor
          </label>
          <select
            id="oc-recurrente-proveedor"
            className="form-select"
            value={idProveedor}
            disabled={guardando || !referenciaOk || proveedores === null}
            onChange={(e) => cambiarProveedor(e.target.value)}
          >
            <option value="">{idEmpresaDeProveedores === null && puntosVenta !== null ? 'Elegí un punto de venta' : 'Elegir…'}</option>
            {proveedoresOfrecidos(proveedores ?? [], idProveedor).map((p) => (
              <option key={p.id} value={p.id}>
                {p.etiqueta}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md-3">
          <label className="form-label" htmlFor="oc-recurrente-punto-venta">
            Punto de venta
          </label>
          <select
            id="oc-recurrente-punto-venta"
            className="form-select"
            value={idPuntoVenta}
            disabled={guardando || !referenciaOk}
            onChange={(e) => setIdPuntoVenta(e.target.value === '' ? '' : Number(e.target.value))}
          >
            <option value="">Elegir…</option>
            {(puntosVenta ?? []).map((pv) => (
              <option key={pv.id} value={pv.id}>
                {pv.nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="col-md-2">
          <label className="form-label" htmlFor="oc-recurrente-desde">
            Desde
          </label>
          <CampoFecha id="oc-recurrente-desde" className="form-control" value={desde} min={piso} disabled={guardando} onChange={setDesde} />
        </div>
        <div className="col-md-2">
          <label className="form-label" htmlFor="oc-recurrente-hasta">
            Hasta
          </label>
          <CampoFecha
            id="oc-recurrente-hasta"
            className="form-control"
            value={hasta}
            min={desde !== '' && desde > piso ? desde : piso}
            disabled={guardando}
            onChange={setHasta}
          />
        </div>
      </div>

      <div className="row g-2 mb-3">
        <div className="col-md-5">
          <div className="form-label" id="oc-recurrente-dias">
            Días
          </div>
          <div className="d-flex gap-1" role="group" aria-labelledby="oc-recurrente-dias">
            {DIAS_DE_LA_SEMANA.map((d) => {
              const activo = dias.includes(d.iso)
              return (
                <button
                  key={d.iso}
                  type="button"
                  className={`btn btn-sm ${activo ? 'btn-primary' : 'btn-outline-secondary'}`}
                  style={{ minWidth: 38 }}
                  aria-pressed={activo}
                  aria-label={d.largo}
                  title={d.largo}
                  disabled={guardando}
                  onClick={() => alternarDia(d.iso)}
                >
                  {d.letra}
                </button>
              )
            })}
          </div>
        </div>
        <div className="col-md-7">
          <label className="form-label" htmlFor="oc-recurrente-observaciones">
            Observaciones
          </label>
          <input
            id="oc-recurrente-observaciones"
            type="text"
            className="form-control"
            value={observaciones}
            disabled={guardando}
            onChange={(e) => setObservaciones(e.target.value)}
          />
        </div>
      </div>

      <GrillaDeItemsDeCompra
        variante="orden"
        lineas={lineas}
        alicuotas={alicuotas ?? []}
        disabled={guardando || !referenciaOk}
        discriminaIva={MODO_DE_PRECIOS_DE_ORDEN.discriminaIva}
        preciosFinales={MODO_DE_PRECIOS_DE_ORDEN.preciosIncluyenIva}
        porcentajePorAlicuota={porcentajePorAlicuota}
        idProveedor={idProveedor === '' ? null : idProveedor}
        puedeCrearArticulos
        marcarFaltantes={incompletas > 0}
        cambiosDeProveedor={cambiosDeProveedor}
        onConsultando={setConsultando}
        onCreandoArticulo={setCreandoArticulo}
        onCambio={cambiarLinea}
        onQuitar={quitarLinea}
      />
    </Modal>
  )
}
