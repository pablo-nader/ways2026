import type { FormEvent } from 'react'
import { totalDeLineasDePago } from '../../api/lineasDePago'
import type { FormularioDePagoDeAdministracion } from '../../api/registroDePagos'
import { cambiosAlElegirCategoria, esPagoAPersonal, ofreceElegirPersonal } from '../../api/sueldoConPersonal'
import { CATEGORIAS_PAGO } from '../../api/tipos'
import type {
  AplicacionSolicitada,
  AreaListado,
  CategoriaPago,
  EmpresaListado,
  MedioPagoListado,
  OpcionDeProveedor,
  PersonalListado,
  PuntoVentaListado,
} from '../../api/tipos'
import { CampoFecha } from '../../componentes/CampoFecha'
import { EditorDeLineasDePago } from '../../componentes/EditorDeLineasDePago'
import { ErrorDeFormulario } from '../../componentes/ErrorDeFormulario'
import { Modal } from '../../componentes/Modal'
import { etiquetaDeProveedor } from '../articulos/helpers'
import { prepararAplicaciones, repartirEntreCompras } from './comprasPendientes'
import { ResumenDelPago } from './ResumenDelPago'
import { SeccionDeComprasPendientes } from './SeccionDeComprasPendientes'
import { useComprasPendientes } from './useComprasPendientes'

const ID_FORMULARIO_PAGO = 'formulario-pago-admin'

export type AplicacionesDelAlta = { aplicaciones: AplicacionSolicitada[] } | { error: string }

type Props = {
  valor: FormularioDePagoDeAdministracion
  /** Se pasa en lugar de un `setFormulario` crudo para que cada cambio construya desde el estado previo. */
  onCambio: (cambios: (prev: FormularioDePagoDeAdministracion) => FormularioDePagoDeAdministracion) => void
  empresas: EmpresaListado[]
  puntosVenta: PuntoVentaListado[]
  medios: MedioPagoListado[]
  areas: AreaListado[]
  proveedores: OpcionDeProveedor[]
  /** Empleados a los que se puede registrar el pago de sueldos; `null` mientras se leen. */
  personal: PersonalListado[] | null
  /** Vacío si el personal se leyó bien; si no, el motivo, y el pago de sueldos queda sin empleado. */
  errorDePersonal: string
  fechaMaxima: string
  /** Validación local o rechazo del servidor: se rinde dentro del modal. */
  error: string
  /** Cambia en cada rechazo, para que un mismo mensaje repetido se vuelva a anunciar. */
  disparoDeError: number
  /** Cambia cuando el servidor rechaza el alta: las compras pendientes se vuelven a leer. */
  revisionDePendientes: number
  /** Alta en vuelo: el modal queda inerte entero y no se puede cerrar. */
  guardando: boolean
  focoDeReserva: React.RefObject<HTMLElement | null>
  onRegistrar: (aplicaciones: AplicacionesDelAlta) => void
  onCancelar: () => void
}

/** Alta de un pago de administración (sin turno, pagado de la tesorería) en un modal. */
export function ModalDeAltaDePago({
  valor,
  onCambio,
  empresas,
  puntosVenta,
  medios,
  areas,
  proveedores,
  personal,
  errorDePersonal,
  fechaMaxima,
  error,
  disparoDeError,
  revisionDePendientes,
  guardando,
  focoDeReserva,
  onRegistrar,
  onCancelar,
}: Props) {
  const conPersonal = esPagoAPersonal(valor)
  const ofrecePersonal = ofreceElegirPersonal(valor.categoria)
  const esAProveedor = valor.categoria === 'Proveedor'
  const idProveedor = esAProveedor && valor.idProveedor !== '' ? valor.idProveedor : null
  const proveedor = proveedores.find((p) => p.id === idProveedor)
  const nombreProveedor = proveedor ? etiquetaDeProveedor(proveedor) : ''
  const total = totalDeLineasDePago(valor.lineas)

  const pendientes = useComprasPendientes(idProveedor, valor.idEmpresa === '' ? null : valor.idEmpresa, revisionDePendientes)
  const reparto = repartirEntreCompras(total, pendientes.compras, pendientes.seleccion)

  function alEnviar(evento: FormEvent) {
    evento.preventDefault()
    onRegistrar(
      prepararAplicaciones(total, pendientes.compras, pendientes.seleccion, { desaparecidas: pendientes.desaparecidas }),
    )
  }

  const campoArea = (
    <div>
      <label className="form-label" htmlFor="pago-admin-area">
        Área
      </label>
      <select
        id="pago-admin-area"
        className="form-select"
        value={valor.idArea}
        onChange={(e) => onCambio((prev) => ({ ...prev, idArea: Number(e.target.value) }))}
      >
        {areas.length === 0 && (
          <option value="" disabled>
            Sin áreas
          </option>
        )}
        {areas.map((a) => (
          <option key={a.id} value={a.id}>
            {a.nombre}
          </option>
        ))}
      </select>
    </div>
  )

  const pie = (
    <>
      <button type="button" className="btn btn-outline-secondary" onClick={onCancelar} disabled={guardando}>
        Cancelar
      </button>
      <button type="submit" form={ID_FORMULARIO_PAGO} className="btn btn-primary" disabled={guardando}>
        {guardando ? 'Guardando…' : 'Registrar pago'}
      </button>
    </>
  )

  return (
    <Modal
      titulo="Nuevo pago"
      tamano="lg"
      centrado
      clase="ws-gestion"
      ocupado={guardando}
      focoDeReserva={focoDeReserva}
      pie={pie}
      onCerrar={onCancelar}
    >
      <ErrorDeFormulario mensaje={error} disparo={disparoDeError} />
      <form id={ID_FORMULARIO_PAGO} onSubmit={alEnviar}>
        <fieldset disabled={guardando} className="ws-pago border-0 p-0 m-0">
          <div className="ws-pago__fila">
            <div>
              <label className="form-label" htmlFor="pago-admin-fecha">
                Fecha
              </label>
              <CampoFecha
                id="pago-admin-fecha"
                className="form-control"
                max={fechaMaxima}
                value={valor.fecha}
                onChange={(fecha) => onCambio((prev) => ({ ...prev, fecha }))}
              />
            </div>

            <div>
              <label className="form-label" htmlFor="pago-admin-categoria">
                Categoría
              </label>
              <select
                id="pago-admin-categoria"
                className="form-select"
                value={valor.categoria}
                onChange={(e) => {
                  const categoria = e.target.value as CategoriaPago
                  onCambio((prev) => ({
                    ...prev,
                    ...cambiosAlElegirCategoria(prev, categoria),
                    // El proveedor solo se ve con la categoría Proveedor: fuera de ella no puede viajar.
                    ...(categoria === 'Proveedor' ? {} : { idProveedor: '' }),
                  }))
                }}
              >
                {CATEGORIAS_PAGO.map((c) => (
                  <option key={c.valor} value={c.valor}>
                    {c.etiqueta}
                  </option>
                ))}
              </select>
            </div>

            {ofrecePersonal ? (
              <div>
                <label className="form-label" htmlFor="pago-admin-personal">
                  Empleado
                </label>
                <select
                  id="pago-admin-personal"
                  className="form-select"
                  value={valor.idPersonal}
                  onChange={(e) =>
                    onCambio((prev) => ({ ...prev, idPersonal: e.target.value === '' ? '' : Number(e.target.value) }))
                  }
                >
                  <option value="">Sin empleado</option>
                  {(personal ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nombre}
                    </option>
                  ))}
                </select>
                {errorDePersonal && <div className="form-text text-danger">{errorDePersonal}</div>}
              </div>
            ) : esAProveedor ? (
              <div>
                <label className="form-label" htmlFor="pago-admin-proveedor">
                  Proveedor
                </label>
                <select
                  id="pago-admin-proveedor"
                  className="form-select"
                  value={valor.idProveedor}
                  onChange={(e) =>
                    onCambio((prev) => ({ ...prev, idProveedor: e.target.value === '' ? '' : Number(e.target.value) }))
                  }
                >
                  <option value="">Elegir…</option>
                  {proveedores.map((p) => (
                    <option key={p.id} value={p.id}>
                      {etiquetaDeProveedor(p)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              campoArea
            )}
          </div>

          {!conPersonal && (
            <div className="ws-pago__fila ws-pago__fila--concepto">
              <div>
                <label className="form-label" htmlFor="pago-admin-concepto">
                  Concepto
                </label>
                <input
                  id="pago-admin-concepto"
                  type="text"
                  className="form-control"
                  placeholder={esAProveedor ? (nombreProveedor ? `Pago a ${nombreProveedor}` : undefined) : 'Ej.: Luz noviembre'}
                  value={valor.concepto}
                  onChange={(e) => onCambio((prev) => ({ ...prev, concepto: e.target.value }))}
                />
              </div>
              <div>
                <label className="form-label" htmlFor="pago-admin-factura">
                  N.º de factura
                </label>
                <input
                  id="pago-admin-factura"
                  type="text"
                  className="form-control"
                  placeholder="Opcional"
                  value={valor.numeroFactura}
                  onChange={(e) => onCambio((prev) => ({ ...prev, numeroFactura: e.target.value }))}
                />
              </div>
            </div>
          )}

          <div className="ws-pago__fila ws-pago__fila--extra">
            <div>
              <label className="form-label" htmlFor="pago-admin-empresa">
                Empresa
              </label>
              <select
                id="pago-admin-empresa"
                className="form-select"
                value={valor.idEmpresa}
                onChange={(e) =>
                  onCambio((prev) => ({
                    ...prev,
                    idEmpresa: e.target.value === '' ? '' : Number(e.target.value),
                    idPuntoVenta: '',
                  }))
                }
              >
                <option value="">Elegir…</option>
                {empresas.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.razonSocial}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label" htmlFor="pago-admin-pv">
                Punto de venta
              </label>
              <select
                id="pago-admin-pv"
                className="form-select"
                value={valor.idPuntoVenta}
                onChange={(e) =>
                  onCambio((prev) => ({ ...prev, idPuntoVenta: e.target.value === '' ? '' : Number(e.target.value) }))
                }
              >
                <option value="">{esAProveedor ? 'Elegir…' : 'Sin punto de venta'}</option>
                {puntosVenta.map((pv) => (
                  <option key={pv.id} value={pv.id}>
                    {pv.nombre}
                  </option>
                ))}
              </select>
            </div>
            {(esAProveedor || ofrecePersonal) && !conPersonal && campoArea}
            <div>
              <label className="form-label" htmlFor="pago-admin-detalle">
                Detalle
              </label>
              <input
                id="pago-admin-detalle"
                type="text"
                className="form-control"
                placeholder="Opcional"
                value={valor.detalle}
                onChange={(e) => onCambio((prev) => ({ ...prev, detalle: e.target.value }))}
              />
            </div>
          </div>

          {idProveedor !== null && (
            <SeccionDeComprasPendientes
              nombreProveedor={nombreProveedor}
              compras={pendientes.compras}
              desaparecidas={pendientes.desaparecidas}
              seleccion={pendientes.seleccion}
              reparto={reparto}
              onCambio={pendientes.cambiarSeleccion}
              error={pendientes.error}
              onReintentar={pendientes.reintentar}
            />
          )}

          <section className="d-flex flex-column gap-2">
            <span className="ws-pago__titulo">Medios de pago</span>
            <EditorDeLineasDePago
              compacto
              sinResumen
              lineas={valor.lineas}
              medios={medios}
              onCambio={(cambios) => onCambio((prev) => ({ ...prev, lineas: cambios(prev.lineas) }))}
            />
          </section>

          <ResumenDelPago total={total} sinAplicar={esAProveedor ? reparto.sinAplicar : null} />
        </fieldset>
      </form>
    </Modal>
  )
}
