import type { RefObject } from 'react'
import type { CondicionFiscalListado } from '../../api/tipos'
import { ErrorDeFormulario } from '../../componentes/ErrorDeFormulario'
import { Modal } from '../../componentes/Modal'
import { atributosDeCampoDecimal } from '../../formato/numeros'
import type { Formulario } from '../proveedorFormulario'

const ID_FORMULARIO_PROVEEDOR = 'formulario-proveedor'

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
  error: string
  focoDeReserva: RefObject<HTMLElement | null>
  onCambio: (f: Formulario) => void
  onGuardar: () => void
  onCancelar: () => void
}) {
  const esNuevo = valor.id === null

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
      desplazable
      ocupado={bloqueado}
      focoDeReserva={focoDeReserva}
      pie={pie}
      onCerrar={onCancelar}
    >
      <ErrorDeFormulario mensaje={error} />
      <form
        id={ID_FORMULARIO_PROVEEDOR}
        className="row g-3"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          onGuardar()
        }}
      >
        <div className="col-12">
          <strong>Datos fiscales</strong>
        </div>

        <div className="col-md-4">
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

        <div className="col-md-4">
          <label className="form-label" htmlFor="p-nombre-fantasia">
            Nombre de fantasía
          </label>
          <input
            id="p-nombre-fantasia"
            className="form-control"
            maxLength={150}
            value={valor.nombreFantasia}
            onChange={(e) => onCambio({ ...valor, nombreFantasia: e.target.value })}
            disabled={bloqueado}
          />
        </div>

        <div className="col-md-2">
          <label className="form-label" htmlFor="p-cuit">
            CUIT
          </label>
          <input
            id="p-cuit"
            className="form-control"
            maxLength={13}
            value={valor.cuit}
            onChange={(e) => onCambio({ ...valor, cuit: e.target.value })}
            disabled={bloqueado}
          />
        </div>

        <div className="col-md-2">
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

        <div className="col-12">
          <strong>Contacto</strong>
        </div>

        <div className="col-md-3">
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
          <label className="form-label" htmlFor="p-margen">
            Margen (%)
          </label>
          <input
            id="p-margen"
            {...atributosDeCampoDecimal({ decimales: 2 })}
            className="form-control"
            value={valor.margen}
            onChange={(e) => onCambio({ ...valor, margen: e.target.value })}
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
            value={valor.celularSupervisor}
            onChange={(e) => onCambio({ ...valor, celularSupervisor: e.target.value })}
            disabled={bloqueado}
          />
        </div>

        <div className="col-12">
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

        <div className="col-12">
          <strong>Impuestos de la compra</strong>
        </div>

        <div className="col-md-4">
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

        <div className="col-md-4">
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
        </div>

        <div className="col-md-4">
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
        </div>

        <div className="col-md-3 d-flex align-items-end">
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
        </div>
      </form>
    </Modal>
  )
}
