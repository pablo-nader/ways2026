import { useRef, type RefObject } from 'react'
import {
  esColumnaOrdenableDePagos,
  type FiltrosDePagosDeAdministracion,
  type OrdenDePagos,
} from '../../api/registroDePagos'
import { textoDeMediosDelPago } from '../../api/lineasDePago'
import { CATEGORIAS_PAGO, ORIGENES_DE_FONDOS_PAGO } from '../../api/tipos'
import type {
  CategoriaPago,
  MedioPagoListado,
  OpcionDeProveedor,
  OrigenFondosPago,
  PagoDeAdministracionListado,
  PaginaDePagosDeAdministracion,
  PersonalListado,
  PuntoVentaListado,
} from '../../api/tipos'
import { BotonIcono, type IconoDeAccion } from '../../componentes/BotonIcono'
import { CampoFecha } from '../../componentes/CampoFecha'
import { EncabezadoOrdenable } from '../../componentes/grilla'
import { formatearImporte } from '../../formato/importes'
import { etiquetaDeProveedor } from '../articulos/helpers'
import {
  accionesDelPago,
  claseDeChipDeCategoria,
  destinatarioDelPago,
  ETIQUETA_DE_CATEGORIA,
  ETIQUETA_DE_ORIGEN,
  filtrosDeDestinatario,
  textoDeAplicacionDelPago,
  valorDeDestinatario,
  type EstadoDeAccion,
} from './utilidadesGrillaDePagos'

function formatearMoneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

function formatearFecha(iso: string): string {
  return new Date(iso).toLocaleDateString('es-AR')
}

type AccionDeFila = 'ver' | 'editar' | 'aplicar' | 'compras' | 'eliminar'

type Props = {
  /** `null` cuando la consulta falló: la grilla sigue a la vista (para poder limpiar los filtros) con el cuerpo vacío. */
  pagina: PaginaDePagosDeAdministracion | null
  orden: OrdenDePagos
  onAlternarOrden: (columna: string) => void
  /** Filtros ya aplicados (los de fecha, selector y ya consultados). */
  filtros: FiltrosDePagosDeAdministracion
  /** Lo escrito en los filtros de texto, que se aplican con demora. */
  borrador: FiltrosDePagosDeAdministracion
  onFiltro: (cambios: Partial<Omit<FiltrosDePagosDeAdministracion, 'pagina' | 'tamanio'>>) => void
  onBorrador: (cambios: Partial<FiltrosDePagosDeAdministracion>) => void
  onLimpiar: () => void
  hayFiltros: boolean
  proveedores: readonly OpcionDeProveedor[]
  personal: readonly PersonalListado[] | null
  medios: readonly MedioPagoListado[]
  /** Puntos de venta de la empresa elegida en la cabecera. */
  puntosVentaDelFiltro: readonly PuntoVentaListado[]
  nombreDePuntoVenta: (idPuntoVenta: number) => string
  razonSocialDeProveedor: (idProveedor: number) => string | undefined
  cargando: boolean
  /** Hay un modal abierto o una escritura en vuelo: filtros y acciones quedan inertes. */
  bloqueado: boolean
  /** Las acciones de fila además esperan al refresco posterior a una escritura. */
  filasInertes: boolean
  limpiarRef?: RefObject<HTMLButtonElement | null>
  onAccion: (accion: AccionDeFila, pago: PagoDeAdministracionListado, disparador: HTMLElement) => void
}

function BotonDeAccion({
  icono,
  tip,
  etiqueta,
  estado,
  inerte,
  onClick,
}: {
  icono: IconoDeAccion
  tip: string
  etiqueta: string
  estado: EstadoDeAccion
  inerte: boolean
  onClick: (disparador: HTMLElement) => void
}) {
  const motivo = estado.habilitada ? null : estado.motivo

  // El motivo de una acción no disponible tiene que seguir al alcance del teclado: `aria-disabled` conserva el foco
  // (el `disabled` real lo saca del orden de tabulación) y el clic se ignora acá. `disabled` queda solo para la inercia.
  return (
    <span title={motivo ?? tip} className="d-inline-block">
      <BotonIcono
        icono={icono}
        etiqueta={motivo ? `${etiqueta} (${motivo})` : etiqueta}
        title={motivo ?? tip}
        className={motivo ? 'ms-1 disabled' : 'ms-1'}
        disabled={inerte}
        aria-disabled={motivo ? true : undefined}
        onClick={(evento) => {
          if (motivo) return
          onClick(evento.currentTarget)
        }}
      />
    </span>
  )
}

/**
 * Grilla de la pantalla Pagos (administración): un orden en cada columna de datos y un filtro en cada una, todo resuelto en el
 * servidor, con los totales de todo el conjunto filtrado al pie. Es puramente presentacional: el estado, las escrituras y los
 * modales son de la pantalla.
 */
export function GrillaDePagos({
  pagina,
  orden,
  onAlternarOrden,
  filtros,
  borrador,
  onFiltro,
  onBorrador,
  onLimpiar,
  hayFiltros,
  proveedores,
  personal,
  medios,
  puntosVentaDelFiltro,
  nombreDePuntoVenta,
  razonSocialDeProveedor,
  cargando,
  bloqueado,
  filasInertes,
  limpiarRef,
  onAccion,
}: Props) {
  const tablaRef = useRef<HTMLTableElement>(null)
  const encabezado = (columna: string, titulo: string, clase?: string) => {
    if (!esColumnaOrdenableDePagos(columna)) return null

    return (
      <EncabezadoOrdenable columna={columna} orden={orden} onAlternar={onAlternarOrden} className={clase}>
        {titulo}
      </EncabezadoOrdenable>
    )
  }

  return (
    <div className="table-responsive">
      <table
        ref={tablaRef}
        tabIndex={-1}
        aria-label="Pagos"
        aria-busy={cargando || undefined}
        className="table table-sm table-striped table-hover table-bordered align-middle"
        style={{ minWidth: 1260, outline: 'none' }}
      >
        <thead>
          <tr>
            {encabezado('fecha', 'Fecha')}
            {encabezado('destinatario', 'Destinatario')}
            {encabezado('categoria', 'Categoría')}
            {encabezado('concepto', 'Concepto')}
            {encabezado('medio', 'Medio')}
            {encabezado('origen', 'Origen')}
            {encabezado('puntoVenta', 'Punto de venta')}
            {encabezado('importe', 'Importe', 'text-end')}
            {encabezado('sinAplicar', 'Sin aplicar', 'text-end')}
            <th scope="col" className="text-end">
              Acciones
            </th>
          </tr>
          <tr>
            <th scope="col">
              <div className="d-flex flex-column gap-1">
                <CampoFecha
                  aria-label="Fecha desde"
                  className="form-control form-control-sm"
                  value={filtros.desde}
                  max={filtros.hasta || undefined}
                  disabled={bloqueado}
                  onChange={(valor) => onFiltro({ desde: valor })}
                />
                <CampoFecha
                  aria-label="Fecha hasta"
                  className="form-control form-control-sm"
                  value={filtros.hasta}
                  min={filtros.desde || undefined}
                  disabled={bloqueado}
                  onChange={(valor) => onFiltro({ hasta: valor })}
                />
              </div>
            </th>
            <th scope="col">
              <select
                className="form-select form-select-sm"
                aria-label="Filtrar por destinatario"
                value={valorDeDestinatario(filtros)}
                disabled={bloqueado}
                onChange={(e) => onFiltro(filtrosDeDestinatario(e.target.value))}
              >
                <option value="">Todos</option>
                <optgroup label="Proveedores">
                  {proveedores.map((p) => (
                    <option key={p.id} value={`proveedor:${p.id}`}>
                      {etiquetaDeProveedor(p)}
                    </option>
                  ))}
                </optgroup>
                {personal !== null && personal.length > 0 && (
                  <optgroup label="Personal">
                    {personal.map((e) => (
                      <option key={e.id} value={`personal:${e.id}`}>
                        {e.nombre}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </th>
            <th scope="col">
              <select
                className="form-select form-select-sm"
                aria-label="Filtrar por categoría"
                value={filtros.categoria ?? ''}
                disabled={bloqueado}
                onChange={(e) => onFiltro({ categoria: e.target.value === '' ? null : (e.target.value as CategoriaPago) })}
              >
                <option value="">Todas</option>
                {CATEGORIAS_PAGO.map((c) => (
                  <option key={c.valor} value={c.valor}>
                    {ETIQUETA_DE_CATEGORIA[c.valor]}
                  </option>
                ))}
              </select>
            </th>
            <th scope="col">
              <input
                type="search"
                className="form-control form-control-sm"
                aria-label="Filtrar por concepto"
                placeholder="Concepto"
                value={borrador.concepto}
                disabled={bloqueado}
                onChange={(e) => onBorrador({ concepto: e.target.value })}
              />
            </th>
            <th scope="col">
              <select
                className="form-select form-select-sm"
                aria-label="Filtrar por medio"
                value={filtros.idMedioPago ?? ''}
                disabled={bloqueado}
                onChange={(e) => onFiltro({ idMedioPago: e.target.value === '' ? null : Number(e.target.value) })}
              >
                <option value="">Todos</option>
                {medios.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nombre}
                  </option>
                ))}
              </select>
            </th>
            <th scope="col">
              <select
                className="form-select form-select-sm"
                aria-label="Filtrar por origen"
                value={filtros.origenFondos ?? ''}
                disabled={bloqueado}
                onChange={(e) => onFiltro({ origenFondos: e.target.value === '' ? null : (e.target.value as OrigenFondosPago) })}
              >
                <option value="">Todos</option>
                {ORIGENES_DE_FONDOS_PAGO.map((o) => (
                  <option key={o.valor} value={o.valor}>
                    {o.etiqueta}
                  </option>
                ))}
              </select>
            </th>
            <th scope="col">
              <select
                className="form-select form-select-sm"
                aria-label="Filtrar por punto de venta"
                value={filtros.idPuntoVenta ?? ''}
                disabled={bloqueado}
                onChange={(e) => onFiltro({ idPuntoVenta: e.target.value === '' ? null : Number(e.target.value) })}
              >
                <option value="">Todos</option>
                {puntosVentaDelFiltro.map((pv) => (
                  <option key={pv.id} value={pv.id}>
                    {pv.nombre}
                  </option>
                ))}
              </select>
            </th>
            <td />
            <td />
            <td className="text-end">
              <button
                ref={limpiarRef}
                type="button"
                className="btn btn-sm btn-outline-secondary"
                disabled={bloqueado || !hayFiltros}
                onClick={() => {
                  // Limpiar queda deshabilitado al vaciar los filtros: el foco pasa a la grilla antes de que se pierda.
                  tablaRef.current?.focus()
                  onLimpiar()
                }}
              >
                Limpiar
              </button>
            </td>
          </tr>
        </thead>
        <tbody style={cargando ? { opacity: 0.6 } : undefined}>
          {(pagina?.items ?? []).map((g) => {
            const destinatario = destinatarioDelPago(g, razonSocialDeProveedor)
            const aplicado = textoDeAplicacionDelPago(g)
            const acciones = accionesDelPago(g)
            const sinAplicar = g.disponible ?? null

            return (
              <tr key={g.id}>
                <td className="text-nowrap">{formatearFecha(g.fecha)}</td>
                <td>
                  <div className="d-flex flex-column">
                    <span>{destinatario.texto ?? <span className="text-body-secondary">—</span>}</span>
                    {destinatario.esPersonal && <small className="text-body-secondary">Personal</small>}
                  </div>
                </td>
                <td>
                  <span className={`badge ${claseDeChipDeCategoria(g.categoria)}`}>{ETIQUETA_DE_CATEGORIA[g.categoria] ?? g.categoria}</span>
                </td>
                <td style={{ maxWidth: 280 }}>
                  <div className="d-flex flex-column">
                    <span className="text-truncate" title={g.concepto}>
                      {g.concepto}
                    </span>
                    {aplicado && <small className="text-body-secondary">{aplicado}</small>}
                  </div>
                </td>
                <td className="text-body-secondary">{textoDeMediosDelPago(g)}</td>
                <td className="text-body-secondary text-nowrap">{ETIQUETA_DE_ORIGEN[g.origenFondos] ?? g.origenFondos}</td>
                <td className="text-body-secondary">{g.idPuntoVenta === null ? '—' : nombreDePuntoVenta(g.idPuntoVenta)}</td>
                <td className="text-end text-nowrap">{formatearMoneda(g.importe)}</td>
                <td className={`text-end text-nowrap ${sinAplicar !== null && sinAplicar > 0 ? 'fw-semibold' : 'text-body-secondary'}`}>
                  {sinAplicar !== null && sinAplicar > 0 ? (
                    <span style={{ color: 'var(--ws-info)' }}>{formatearMoneda(sinAplicar)}</span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="text-end text-nowrap">
                  {acciones.modoLectura ? (
                    <BotonDeAccion
                      icono="detalle"
                      tip="Ver detalle"
                      etiqueta={`Ver pago ${g.concepto}`}
                      estado={{ habilitada: true, motivo: null }}
                      inerte={filasInertes}
                      onClick={(disparador) => onAccion('ver', g, disparador)}
                    />
                  ) : (
                    <BotonDeAccion
                      icono="editar"
                      tip="Editar"
                      etiqueta={`Editar pago ${g.concepto}`}
                      estado={{ habilitada: true, motivo: null }}
                      inerte={filasInertes}
                      onClick={(disparador) => onAccion('editar', g, disparador)}
                    />
                  )}
                  <BotonDeAccion
                    icono="aplicar"
                    tip="Aplicar a compras"
                    etiqueta={`Aplicar a compras el pago ${g.concepto}`}
                    estado={acciones.aplicar}
                    inerte={filasInertes}
                    onClick={(disparador) => onAccion('aplicar', g, disparador)}
                  />
                  <BotonDeAccion
                    icono="compras"
                    tip="Ver compras"
                    etiqueta={`Ver compras del pago ${g.concepto}`}
                    estado={acciones.verCompras}
                    inerte={filasInertes}
                    onClick={(disparador) => onAccion('compras', g, disparador)}
                  />
                  <BotonDeAccion
                    icono="eliminar"
                    tip="Eliminar"
                    etiqueta={`Eliminar pago ${g.concepto}`}
                    estado={acciones.eliminar}
                    inerte={filasInertes}
                    onClick={(disparador) => onAccion('eliminar', g, disparador)}
                  />
                </td>
              </tr>
            )
          })}
          {pagina !== null && pagina.items.length === 0 && (
            <tr>
              <td colSpan={10} className="text-center text-muted py-4">
                {hayFiltros ? 'No hay pagos que coincidan con los filtros.' : 'Todavía no hay pagos.'}
              </td>
            </tr>
          )}
        </tbody>
        <tfoot style={cargando ? { opacity: 0.6 } : undefined}>
          <tr style={{ borderTop: '2px solid var(--ws-line-control)' }}>
            <th scope="row" colSpan={7}>
              Totales
            </th>
            <td className="text-end text-nowrap fw-bold" aria-label="Total del importe">
              {pagina?.totalImporte === undefined ? '—' : formatearMoneda(pagina.totalImporte)}
            </td>
            <td className="text-end text-nowrap fw-bold" aria-label="Total sin aplicar" style={{ color: 'var(--ws-info)' }}>
              {pagina?.totalSinAplicar === undefined ? '—' : formatearMoneda(pagina.totalSinAplicar)}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
