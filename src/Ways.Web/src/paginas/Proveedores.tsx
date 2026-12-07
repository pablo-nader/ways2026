import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorApi } from '../api/cliente'
import { copiaDeFalloDeBaja } from '../api/bajas'
import { clienteDeCatalogosFiscales } from '../api/catalogos'
import { claseDeBadgeDeEstadoPago, clienteDeCompras, etiquetaDeEstadoPago } from '../api/compras'
import { ultimaPaginaDePadron } from '../api/padron'
import {
  clienteDeProveedores,
  esColumnaOrdenableDeProveedores,
  FILTROS_DE_PROVEEDORES_VACIOS,
  type ColumnaOrdenableDeProveedores,
  type ConsultaDeProveedores,
  type FiltrosDeProveedores,
} from '../api/proveedores'
import type { CondicionFiscalListado, PaginaDe, ProveedorListado, SaldoDeProveedor } from '../api/tipos'
import { Box } from '../componentes/Box'
import { Cargando } from '../componentes/Cargando'
import { ConfirmacionDeBaja } from '../componentes/ConfirmacionDeBaja'
import { EncabezadoOrdenable } from '../componentes/grilla'
import { FilaDeFiltrosDePadron, type CeldaDeFiltroDePadron } from '../componentes/padron/FilaDeFiltrosDePadron'
import { PaginadorDePadron } from '../componentes/padron/PaginadorDePadron'
import { usePadronEnServidor } from '../componentes/padron/usePadronEnServidor'
import { ResumenSaldoDeProveedor } from '../componentes/ResumenSaldoDeProveedor'
import { formatearImporte } from '../formato/importes'
import { BotonIcono } from '../componentes/BotonIcono'
import { ModalDeProveedor } from './proveedores/ModalDeProveedor'
import { aAlta, aFormulario, formularioVacio, type Formulario } from './proveedorFormulario'
import { toast } from '../toasts/toasts'

const CELDAS_DE_FILTRO: readonly CeldaDeFiltroDePadron<FiltrosDeProveedores>[] = [
  { tipo: 'texto', clave: 'razonSocial', etiqueta: 'razón social' },
  { tipo: 'texto', clave: 'cuitContiene', etiqueta: 'CUIT' },
  { tipo: 'texto', clave: 'telefono', etiqueta: 'teléfono' },
  { tipo: 'texto', clave: 'email', etiqueta: 'email' },
  { tipo: 'rango', claveDesde: 'margenDesde', claveHasta: 'margenHasta', etiqueta: 'Margen' },
  {
    tipo: 'opciones',
    clave: 'activo',
    etiqueta: 'estado',
    opciones: [
      { valor: 'true', etiqueta: 'Activo' },
      { valor: 'false', etiqueta: 'Inactivo' },
    ],
  },
  { tipo: 'acciones' },
]

const AVISO_REFRESCO_FALLIDO = 'Se guardó, pero no se pudo actualizar la vista. Recargá la pantalla.'
const AVISO_REFRESCO_FALLIDO_BAJA = 'Se eliminó, pero no se pudo actualizar la vista. Recargá la pantalla.'

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

// ---- Panel de saldo de proveedor (stage-8-compras-transferencias-inventario, Slice 6, design:
// Web Composition; spec: proveedores / Proveedor Saldo Read Entry Point) ------------------------
// Montado con `key={idProveedor}` desde el padre (react-async-state regla 8): cambiar de
// proveedor remonta el panel entero, sin arrastrar el saldo del anterior mientras carga el nuevo.

type PropsPanelSaldo = { proveedor: ProveedorListado; bloqueado: boolean; onCerrar: () => void }

function PanelSaldoDeProveedor({ proveedor, bloqueado, onCerrar }: PropsPanelSaldo) {
  const [saldo, setSaldo] = useState<SaldoDeProveedor | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let vigente = true
    setCargando(true)
    setError('')

    clienteDeCompras
      .obtenerSaldoDeProveedor(proveedor.id)
      .then((datos) => {
        if (vigente) setSaldo(datos)
      })
      .catch((e) => {
        if (!vigente) return
        setError(e instanceof ErrorApi ? e.message : 'No se pudo cargar el saldo del proveedor.')
      })
      .finally(() => {
        if (vigente) setCargando(false)
      })

    return () => {
      vigente = false
    }
  }, [proveedor.id])

  return (
    <div className="border p-3 mb-4 bg-body">
      <div className="d-flex justify-content-between align-items-start mb-2">
        <strong>Saldo de {proveedor.razonSocial}</strong>
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          onClick={onCerrar}
          disabled={bloqueado}
        >
          Cerrar
        </button>
      </div>

      {cargando && <Cargando />}
      {error && <div className="alert alert-danger py-1 px-2 small">{error}</div>}

      {saldo && (
        <>
          <div className="mb-3">
            {/* stage-15-cc-proveedores-ledger (Slice 6, judgment-day hallazgo CRITICAL): este panel
                ya tiene el `ProveedorListado` completo — se lo pasamos a `ResumenSaldoDeProveedor`
                para que el link real cargue con `location.state.proveedor` (mismo patrón que
                `Clientes.tsx`). */}
            <ResumenSaldoDeProveedor saldo={saldo.saldo} idProveedor={proveedor.id} proveedor={proveedor} />
          </div>

          <div className="table-responsive">
            <table className="table table-sm table-bordered align-middle mb-0">
              <thead>
                <tr>
                  <th>Comprobante</th>
                  <th className="text-end">Total</th>
                  <th className="text-end">Pagado (ligado)</th>
                  <th>Estado de pago</th>
                </tr>
              </thead>
              <tbody>
                {saldo.compras.map((c) => (
                  <tr key={c.idComprobanteCompra}>
                    <td>{c.numeroExterno ?? `#${c.idComprobanteCompra}`}</td>
                    <td className="text-end">{formatearMoneda(c.total)}</td>
                    <td className="text-end">{formatearMoneda(c.pagado)}</td>
                    <td>
                      <span className={`badge ${claseDeBadgeDeEstadoPago(c.estadoPago)}`}>
                        {etiquetaDeEstadoPago(c.estadoPago)}
                      </span>
                    </td>
                  </tr>
                ))}
                {saldo.compras.length === 0 && (
                  <tr>
                    <td colSpan={4} className="text-center text-muted py-3">
                      Este proveedor no tiene compras confirmadas.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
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
  const [pagina, setPagina] = useState<PaginaDe<ProveedorListado> | null>(null)
  const [condiciones, setCondiciones] = useState<CondicionFiscalListado[]>([])
  /** Texto de la caja de búsqueda general, que se aplica con Enter o con Buscar. */
  const [textoDeBusqueda, setTextoDeBusqueda] = useState('')
  const [cargando, setCargando] = useState(true)
  /** Hasta la primera respuesta la pantalla es un "Cargando…"; después la tabla y sus filtros no se desmontan. */
  const [iniciando, setIniciando] = useState(true)
  const [error, setError] = useState('')
  const [errorFormulario, setErrorFormulario] = useState('')
  const [formulario, setFormulario] = useState<Formulario | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [proveedorSaldo, setProveedorSaldo] = useState<ProveedorListado | null>(null)
  /** Baja pendiente de confirmación: ver `Empresas.tsx`. */
  const [baja, setBaja] = useState<ProveedorListado | null>(null)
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
  /** Espejo de `bloqueado` (una escritura en vuelo o la puerta de baja abierta) para el temporizador de los filtros, que no lee el render: un filtro tipeado antes espera a que termine. */
  const bloqueadoRef = useRef(false)

  /** La consulta aplicada (filtros, orden, página y tamaño) vive en el hook: el refresco posterior a una escritura
   * recarga `consultaRef`, nunca el texto tipeado en un filtro y todavía no aplicado. */
  const padron = usePadronEnServidor<FiltrosDeProveedores, ColumnaOrdenableDeProveedores>(
    FILTROS_DE_PROVEEDORES_VACIOS,
    { esColumnaOrdenable: esColumnaOrdenableDeProveedores, ocupado: () => ocupadoRef.current || bloqueadoRef.current },
  )
  const { irAPagina } = padron

  const cargar = useCallback(
    async (token: number, consulta: ConsultaDeProveedores, propagar = false) => {
      setCargando(true)
      try {
        const resultado = await clienteDeProveedores.listarGrilla(consulta)
        if (generacion.current !== token) return

        // Una baja puede vaciar la última página: se pide la última válida en vez de mostrar "Página 3 de 2".
        const ultima = ultimaPaginaDePadron(resultado.total, resultado.tamanio)
        if (resultado.pagina > ultima) {
          irAPagina(ultima)

          return
        }

        setPagina(resultado)
        setError('')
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
        }
      }
    },
    [irAPagina],
  )

  // Se vuelve a pedir el listado cada vez que cambia la consulta aplicada (filtros, orden, página o tamaño).
  useEffect(() => {
    void cargar(++generacion.current, padron.consulta)
  }, [cargar, padron.consulta])

  useEffect(() => {
    clienteDeCatalogosFiscales.condicionesFiscales().then(setCondiciones).catch(() => setCondiciones([]))
  }, [])

  /** El refresco post-escritura va fuera del try/catch de la escritura: una escritura que ya
   * commiteó nunca se reporta como fallida (`react-async-state` regla 6). */
  async function refrescarTrasEscribir(token: number, mensajeOk: string, avisoDeFallo: string) {
    if (generacion.current !== token) return

    toast.exito(mensajeOk)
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
    setErrorFormulario('')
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
          setErrorFormulario(e instanceof ErrorApi ? e.message : 'No se pudo guardar.')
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
    setErrorFormulario('')
  }

  /** La modal no ofrece cancelar con una escritura en vuelo (`ocupado`), así que cerrar no supersede
   * ninguna escritura y no acuña generación. */
  function cancelarFormulario() {
    setFormulario(null)
  }

  /** Ver `Empresas.tsx`: mismo patrón de puerta, mismo contrato de invalidación, misma
   * re-entrancia. Abrir NO acuña generación: no hay escritura todavía. */
  function pedirBaja(p: ProveedorListado, disparador: HTMLElement | null) {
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

        return
      }

      setBaja(null)
      // La baja del proveedor que se está editando o cuyo saldo está a la vista se lleva también
      // ese panel: dejarlo abierto ofrecía guardar/consultar sobre una entidad que ya no existe.
      setFormulario((prev) => (prev?.id === p.id ? null : prev))
      setProveedorSaldo((prev) => (prev?.id === p.id ? null : prev))
      await refrescarTrasEscribir(token, `Proveedor "${p.razonSocial}" dado de baja.`, AVISO_REFRESCO_FALLIDO_BAJA)
    } finally {
      ocupadoRef.current = false
      setOcupadoBaja(null)
    }
  }

  /** La puerta abierta o cualquier escritura en vuelo bloquean la pantalla entera: ver
   * `Empresas.tsx`. */
  const bloqueado = guardando || ocupadoBaja !== null || baja !== null
  useEffect(() => {
    bloqueadoRef.current = bloqueado
  })

  const herramientas = (
    <nav className="p-2 d-flex gap-2">
      <input
        type="search"
        className="form-control form-control-sm"
        placeholder="Buscar por razón social, nombre de fantasía o CUIT…"
        value={textoDeBusqueda}
        onChange={(e) => setTextoDeBusqueda(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && padron.cambiarFiltros({ busqueda: textoDeBusqueda }, true)}
        disabled={bloqueado}
      />
      <button
        type="button"
        className="btn btn-sm btn-outline-secondary"
        onClick={() => padron.cambiarFiltros({ busqueda: textoDeBusqueda }, true)}
        disabled={bloqueado}
      >
        Buscar
      </button>
      <BotonIcono
        icono="agregar"
        className="text-nowrap"
        onClick={() => abrirFormulario(formularioVacio())}
        disabled={bloqueado}
      />
    </nav>
  )

  return (
    <div ref={contenedorRef} tabIndex={-1} style={{ outline: 'none' }} className="container-fluid py-4">
      <Box titulo="Proveedores" variante="inverse" herramientas={herramientas}>
        {error && !baja && <div className="alert alert-danger">{error}</div>}

        {baja && (
          <ConfirmacionDeBaja
            titulo={`el proveedor "${baja.razonSocial}"`}
            ocupado={ocupadoBaja !== null}
            disparador={disparadorDeLaPuerta}
            error={error}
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

        {proveedorSaldo && (
          <PanelSaldoDeProveedor
            key={proveedorSaldo.id}
            proveedor={proveedorSaldo}
            bloqueado={bloqueado}
            onCerrar={() => setProveedorSaldo(null)}
          />
        )}

        {iniciando ? (
          <Cargando />
        ) : (
          <>
          <div className="table-responsive">
            <table className="table table-striped table-hover table-bordered align-middle">
              <thead>
                <tr>
                  <EncabezadoOrdenable columna="razonSocial" orden={padron.consulta.orden} onAlternar={padron.alternarOrden}>
                    Razón social
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="cuit" orden={padron.consulta.orden} onAlternar={padron.alternarOrden}>
                    CUIT
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="telefono" orden={padron.consulta.orden} onAlternar={padron.alternarOrden}>
                    Teléfono
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="email" orden={padron.consulta.orden} onAlternar={padron.alternarOrden}>
                    Email
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="margen" orden={padron.consulta.orden} onAlternar={padron.alternarOrden}>
                    Margen
                  </EncabezadoOrdenable>
                  <EncabezadoOrdenable columna="estado" orden={padron.consulta.orden} onAlternar={padron.alternarOrden}>
                    Estado
                  </EncabezadoOrdenable>
                  <th scope="col" className="text-end">
                    Acciones
                  </th>
                </tr>
                <FilaDeFiltrosDePadron
                  celdas={CELDAS_DE_FILTRO}
                  valores={padron.borrador}
                  onCambio={padron.cambiarFiltros}
                  onLimpiar={() => {
                    setTextoDeBusqueda('')
                    padron.limpiar()
                  }}
                  hayFiltros={padron.hayFiltros}
                  deshabilitado={bloqueado}
                />
              </thead>
              <tbody style={cargando ? { opacity: 0.6 } : undefined}>
                {pagina?.items.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.razonSocial}
                      {p.nombreFantasia && <div className="text-muted small">{p.nombreFantasia}</div>}
                    </td>
                    <td>{p.cuit ?? '—'}</td>
                    <td>{p.telefono ?? '—'}</td>
                    <td>{p.email ?? '—'}</td>
                    <td>{p.margen === null ? '—' : `${p.margen}%`}</td>
                    <td>
                      <span className={`badge ${p.activo ? 'text-bg-success' : 'text-bg-secondary'}`}>
                        {p.activo ? 'Activo' : 'Inactivo'}
                      </span>
                    </td>
                    <td className="text-end text-nowrap">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary me-1"
                        onClick={() => setProveedorSaldo(p)}
                        disabled={bloqueado}
                      >
                        Ver saldo
                      </button>
                      <BotonIcono
                        icono="editar"
                        className="me-1"
                        onClick={() => abrirFormulario(aFormulario(p))}
                        disabled={bloqueado}
                      />
                      <BotonIcono
                        icono="eliminar"
                        onClick={(evento) => pedirBaja(p, evento.currentTarget)}
                        disabled={bloqueado}
                      />
                    </td>
                  </tr>
                ))}
                {pagina?.items.length === 0 && (
                  <tr>
                    <td colSpan={7} className="text-center text-muted py-4">
                      No hay proveedores que coincidan con los filtros.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {pagina && (
            <PaginadorDePadron
              pagina={pagina.pagina}
              tamanio={pagina.tamanio}
              total={pagina.total}
              unidad="proveedor"
              deshabilitado={cargando || bloqueado}
              onCambiarPagina={padron.cambiarPagina}
              onCambiarTamanio={padron.cambiarTamanio}
            />
          )}
          </>
        )}
      </Box>
    </div>
  )
}
