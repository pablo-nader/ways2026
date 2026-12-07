import { useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { CondicionFiscalListado } from '../../api/tipos'
import { ErrorDeFormulario } from '../../componentes/ErrorDeFormulario'
import { Modal } from '../../componentes/Modal'
import { errorDeCuit } from '../../formato/cuit'
import { atributosDeCampoDecimal } from '../../formato/numeros'
import type { ErrorDeProveedor, Formulario } from '../proveedorFormulario'
import { errorDePedidos } from './pedidosDeProveedor'
import { PedidosYEntregas } from './PedidosYEntregas'

const ID_FORMULARIO_PROVEEDOR = 'formulario-proveedor'
const ID_ERROR_DE_CUIT = 'p-cuit-error'
const ID_RECHAZO_DE_CUIT = 'p-cuit-rechazo'

/** Alta y edición de un proveedor en un modal: lo comparten el ABM de proveedores y el editor de compras. */
export function ModalDeProveedor({
  valor,
  condiciones,
  guardando,
  bloqueado,
  error,
  focoDeReserva,
  onCambio,
  onGuardar,
  onCancelar,
}: {
  valor: Formulario
  condiciones: CondicionFiscalListado[]
  guardando: boolean
  bloqueado: boolean
  error: ErrorDeProveedor | null
  focoDeReserva: RefObject<HTMLElement | null>
  onCambio: (f: Formulario) => void
  onGuardar: () => void
  onCancelar: () => void
}) {
  const esNuevo = valor.id === null
  const errorDelCuit = errorDeCuit(valor.cuit, valor.cuitGuardado)
  const cuitRef = useRef<HTMLInputElement>(null)
  const pedidosRef = useRef<HTMLDivElement>(null)

  /** El rechazo que ya no corresponde mostrar; el siguiente guardado trae otro objeto y vuelve a verse. */
  const [descartado, setDescartado] = useState<ErrorDeProveedor | null>(null)
  const rechazo = error === descartado ? null : error
  const errorDelServidorEn = (campo: ErrorDeProveedor['campo']) => (rechazo?.campo === campo ? rechazo.mensaje : '')
  const rechazoDelCuit = errorDelServidorEn('cuit')
  const descripcionDelCuit = [errorDelCuit && ID_ERROR_DE_CUIT, rechazoDelCuit && ID_RECHAZO_DE_CUIT]
    .filter(Boolean)
    .join(' ')

  function descartarRechazoDe(campo: ErrorDeProveedor['campo']) {
    if (error?.campo === campo) setDescartado(error)
  }

  /** Lo inválido ya está dicho junto a su control: no se guarda y se lleva el foco ahí. */
  function enviar() {
    if (errorDelCuit || errorDePedidos(valor.pedidos)) setDescartado(error)

    if (errorDelCuit) {
      cuitRef.current?.focus()
    } else if (errorDePedidos(valor.pedidos)) {
      const controles = pedidosRef.current?.querySelectorAll<HTMLElement>('select.is-invalid, button.btn-link')
      controles?.[0]?.focus()
    } else {
      onGuardar()
    }
  }

  const pie = (
    <>
      <button type="button" className="btn btn-outline-secondary" onClick={onCancelar} disabled={bloqueado}>
        Cancelar
      </button>
      <button type="submit" form={ID_FORMULARIO_PROVEEDOR} className="btn btn-success" disabled={bloqueado}>
        {guardando ? 'Guardando…' : 'Guardar'}
      </button>
    </>
  )

  return (
    <Modal
      titulo={esNuevo ? 'Nuevo proveedor' : 'Editar proveedor'}
      tamano="xl"
      centrado
      clase="ws-gestion"
      ocupado={bloqueado}
      focoDeReserva={focoDeReserva}
      pie={pie}
      onCerrar={onCancelar}
    >
      <ErrorDeFormulario mensaje={errorDelServidorEn(null)} />
      <form
        id={ID_FORMULARIO_PROVEEDOR}
        className="d-flex flex-column gap-3"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          enviar()
        }}
      >
        <fieldset className="border rounded p-3 m-0">
          <legend className="float-none w-auto px-2 mb-0 small fw-semibold">Datos fiscales</legend>
          <div className="row g-3">
            <div className="col-md-3">
              <label className="form-label" htmlFor="p-razon-social">
                Razón social
              </label>
              <input
                id="p-razon-social"
                autoFocus
                className="form-control"
                maxLength={150}
                value={valor.razonSocial}
                onChange={(e) => onCambio({ ...valor, razonSocial: e.target.value })}
                disabled={bloqueado}
                required
              />
            </div>
            <div className="col-md-3">
              <label className="form-label" htmlFor="p-nombre-fantasia">
                Nombre de fantasía
              </label>
              <input
                id="p-nombre-fantasia"
                className="form-control"
                maxLength={150}
                placeholder="Opcional"
                value={valor.nombreFantasia}
                onChange={(e) => onCambio({ ...valor, nombreFantasia: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-cuit">
                CUIT
              </label>
              <input
                ref={cuitRef}
                id="p-cuit"
                className={`form-control${descripcionDelCuit ? ' is-invalid' : ''}`}
                maxLength={13}
                placeholder="20-12345678-6"
                aria-invalid={descripcionDelCuit ? true : undefined}
                aria-describedby={descripcionDelCuit || undefined}
                value={valor.cuit}
                onChange={(e) => {
                  descartarRechazoDe('cuit')
                  onCambio({ ...valor, cuit: e.target.value })
                }}
                disabled={bloqueado}
              />
              {errorDelCuit && (
                <div id={ID_ERROR_DE_CUIT} className="invalid-feedback d-block">
                  {errorDelCuit}
                </div>
              )}
              <div id={ID_RECHAZO_DE_CUIT}>
                <ErrorDeFormulario mensaje={rechazoDelCuit} />
              </div>
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-condicion-fiscal">
                Condición fiscal
              </label>
              <select
                id="p-condicion-fiscal"
                className="form-select"
                value={valor.idCondicionFiscal}
                onChange={(e) => onCambio({ ...valor, idCondicionFiscal: Number(e.target.value) })}
                disabled={bloqueado}
                required
              >
                <option value="" disabled>
                  Elegir…
                </option>
                {condiciones.map((cf) => (
                  <option key={cf.id} value={cf.id}>
                    {cf.nombre}
                  </option>
                ))}
              </select>
            </div>

            <div className="col-md-auto ws-campo-corto">
              <label className="form-label" htmlFor="p-margen">
                Margen
              </label>
              <div className="ws-sufijo">
                <input
                  id="p-margen"
                  {...atributosDeCampoDecimal({ decimales: 2 })}
                  className="form-control text-end"
                  value={valor.margen}
                  onChange={(e) => onCambio({ ...valor, margen: e.target.value })}
                  disabled={bloqueado}
                />
                <span aria-hidden="true">
                  %
                </span>
              </div>
            </div>

            <div className="ws-casillas col-md d-flex flex-wrap align-items-end column-gap-4 pb-2">
              <div className="form-check">
                <input
                  id="p-percibe-iva"
                  type="checkbox"
                  className="form-check-input"
                  checked={valor.percibeIva}
                  onChange={(e) => onCambio({ ...valor, percibeIva: e.target.checked })}
                  disabled={bloqueado}
                />
                <label className="form-check-label" htmlFor="p-percibe-iva">
                  Percibe IVA
                </label>
              </div>
              <div className="form-check">
                <input
                  id="p-percibe-iibb"
                  type="checkbox"
                  className="form-check-input"
                  checked={valor.percibeIibb}
                  onChange={(e) => onCambio({ ...valor, percibeIibb: e.target.checked })}
                  disabled={bloqueado}
                />
                <label className="form-check-label" htmlFor="p-percibe-iibb">
                  Percibe IIBB
                </label>
              </div>
              <div className="form-check">
                <input
                  id="p-precios-incluyen-iva"
                  type="checkbox"
                  className="form-check-input"
                  checked={valor.preciosIncluyenIva}
                  onChange={(e) => onCambio({ ...valor, preciosIncluyenIva: e.target.checked })}
                  disabled={bloqueado}
                />
                <label className="form-check-label" htmlFor="p-precios-incluyen-iva">
                  Sus precios incluyen IVA
                </label>
              </div>
            </div>
          </div>
        </fieldset>

        <fieldset className="border rounded p-3 m-0">
          <legend className="float-none w-auto px-2 mb-0 small fw-semibold">Contacto</legend>
          <div className="row g-3">
            <div className="col-md-6">
              <label className="form-label" htmlFor="p-domicilio">
                Domicilio
              </label>
              <input
                id="p-domicilio"
                className="form-control"
                maxLength={255}
                value={valor.domicilio}
                onChange={(e) => onCambio({ ...valor, domicilio: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-telefono">
                Teléfono
              </label>
              <input
                id="p-telefono"
                className="form-control"
                maxLength={50}
                value={valor.telefono}
                onChange={(e) => onCambio({ ...valor, telefono: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-email">
                Email
              </label>
              <input
                id="p-email"
                type="email"
                className="form-control"
                maxLength={255}
                value={valor.email}
                onChange={(e) => onCambio({ ...valor, email: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-vendedor">
                Vendedor
              </label>
              <input
                id="p-vendedor"
                className="form-control"
                maxLength={150}
                placeholder="Nombre"
                value={valor.vendedor}
                onChange={(e) => onCambio({ ...valor, vendedor: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-celular-vendedor">
                Celular del vendedor
              </label>
              <input
                id="p-celular-vendedor"
                className="form-control"
                maxLength={50}
                placeholder="Opcional"
                value={valor.celularVendedor}
                onChange={(e) => onCambio({ ...valor, celularVendedor: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-supervisor">
                Supervisor
              </label>
              <input
                id="p-supervisor"
                className="form-control"
                maxLength={150}
                placeholder="Nombre"
                value={valor.supervisor}
                onChange={(e) => onCambio({ ...valor, supervisor: e.target.value })}
                disabled={bloqueado}
              />
            </div>

            <div className="col-md-3">
              <label className="form-label" htmlFor="p-celular-supervisor">
                Celular del supervisor
              </label>
              <input
                id="p-celular-supervisor"
                className="form-control"
                maxLength={50}
                placeholder="Opcional"
                value={valor.celularSupervisor}
                onChange={(e) => onCambio({ ...valor, celularSupervisor: e.target.value })}
                disabled={bloqueado}
              />
            </div>
          </div>
        </fieldset>

        <div ref={pedidosRef}>
          <PedidosYEntregas
            valor={valor.pedidos}
            bloqueado={bloqueado}
            errorDelServidor={errorDelServidorEn('pedidos')}
            onCambio={(pedidos) => {
              descartarRechazoDe('pedidos')
              onCambio({ ...valor, pedidos })
            }}
          />
        </div>

        <div>
          <label className="form-label" htmlFor="p-observaciones">
            Observaciones
          </label>
          <textarea
            id="p-observaciones"
            className="form-control"
            rows={2}
            value={valor.observaciones}
            onChange={(e) => onCambio({ ...valor, observaciones: e.target.value })}
            disabled={bloqueado}
          />
        </div>

        <div className="form-check">
          <input
            id="p-activo"
            type="checkbox"
            className="form-check-input"
            checked={valor.activo}
            onChange={(e) => onCambio({ ...valor, activo: e.target.checked })}
            disabled={bloqueado}
          />
          <label className="form-check-label" htmlFor="p-activo">
            Activo
          </label>
        </div>
      </form>
    </Modal>
  )
}
