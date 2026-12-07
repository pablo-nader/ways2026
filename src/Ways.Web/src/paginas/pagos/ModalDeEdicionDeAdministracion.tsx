import { useState } from 'react'
import type { FormEvent } from 'react'
import { totalDeLineasDePago } from '../../api/lineasDePago'
import { redondearImporte } from '../../formato/importes'
import type { FormularioDeEdicionDePago } from '../../api/registroDePagos'
import { CATEGORIAS_PAGO, ORIGENES_DE_FONDOS_PAGO } from '../../api/tipos'
import type {
  AplicacionSolicitada,
  AreaListado,
  MedioPagoListado,
  OpcionDeProveedor,
  OrigenFondosPago,
  PagoDeAdministracionListado,
  SolicitudDeEdicionDePagoConLineas,
} from '../../api/tipos'
import { EditorDeLineasDePago } from '../../componentes/EditorDeLineasDePago'
import { ErrorDeFormulario } from '../../componentes/ErrorDeFormulario'
import { Modal } from '../../componentes/Modal'
import { etiquetaDeProveedor, ordenarProveedoresPorEtiqueta } from '../articulos/helpers'
import { useFormularioDeEdicionDePago } from '../useFormularioDeEdicionDePago'
import {
  crecimientoDeLaCompraLigada,
  disponibleDeLaEdicion,
  prepararAplicaciones,
  repartirEntreCompras,
} from './comprasPendientes'
import { ResumenDelPago } from './ResumenDelPago'
import { SeccionDeComprasPendientes } from './SeccionDeComprasPendientes'
import { useComprasPendientes } from './useComprasPendientes'

const ID_FORMULARIO_EDICION = 'formulario-pago-edicion'

type Props = {
  pago: PagoDeAdministracionListado
  medios: MedioPagoListado[]
  proveedores: OpcionDeProveedor[]
  areas: AreaListado[]
  /** Empleados a los que se puede asignar un pago de sueldos común, que pasa a ser un pago de personal. */
  personal: readonly { id: number; nombre: string }[]
  errorDePersonal: string
  advertencias: readonly string[]
  /** Solo para un pago con turno: habilita elegir el origen de los fondos. */
  origenEditable?: { actual: OrigenFondosPago; turnoCerrado: boolean }
  /** Se entró por «Aplicar a compras»: si no hay compras pendientes se dice. */
  entradaParaAplicar: boolean
  /** Cambia cuando el servidor rechaza: las compras pendientes se vuelven a leer. */
  revisionDePendientes: number
  guardando: boolean
  error: string
  /** `solicitud` es `null` cuando el pago no cambió y solo hay que aplicarlo. */
  onGuardar: (solicitud: SolicitudDeEdicionDePagoConLineas | null, aplicaciones: AplicacionSolicitada[]) => void
  onCancelar: () => void
}

function fechaDelPago(iso: string): string {
  return new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

/**
 * Edición de un pago desde la pantalla de Pagos, con las compras pendientes a las que aplicar lo que le queda sin aplicar. La
 * pantalla lo monta con `key={pago.id}` y es dueña de las escrituras. La fecha se muestra sin poder editarla.
 */
export function ModalDeEdicionDeAdministracion({
  pago,
  medios,
  proveedores,
  areas,
  personal,
  errorDePersonal,
  advertencias,
  origenEditable,
  entradaParaAplicar,
  revisionDePendientes,
  guardando,
  error,
  onGuardar,
  onCancelar,
}: Props) {
  const ligadoACompra = pago.idComprobanteCompra !== null
  const {
    formulario,
    setFormulario,
    lineas,
    setLineas,
    idPersonal,
    setIdPersonal,
    origenElegido,
    setOrigenElegido,
    ofrecePersonal,
    conEmpleado,
    alCambiarCategoria,
    alCambiarProveedor,
    preparar,
    difiereDelOriginal,
  } = useFormularioDeEdicionDePago({
    pago,
    ligadoACompra,
    admitePersonal: true,
    personalDisponible: { habilitado: true, motivo: '' },
    origenEditable,
  })
  const [errorLocal, setErrorLocal] = useState('')
  const [disparoDeError, setDisparoDeError] = useState(0)

  const proveedoresOrdenados = ordenarProveedoresPorEtiqueta(proveedores)
  // Un catálogo dado de baja (o que no cargó) no puede cambiar el valor del pago en silencio: la
  // opción actual se conserva rotulada como no disponible.
  const proveedorFaltante = formulario.idProveedor !== '' && !proveedores.some((p) => p.id === formulario.idProveedor)
  const areaFaltante = formulario.idArea !== '' && !areas.some((a) => a.id === formulario.idArea)
  const muestraProveedor = formulario.categoria === 'Proveedor' || formulario.idProveedor !== ''

  const total = totalDeLineasDePago(lineas)
  const idProveedor = formulario.categoria === 'Proveedor' && formulario.idProveedor !== '' ? formulario.idProveedor : null
  const proveedor = proveedores.find((p) => p.id === idProveedor)
  const nombreProveedor = proveedor ? etiquetaDeProveedor(proveedor) : `Proveedor #${idProveedor}`
  const pendientes = useComprasPendientes(idProveedor, pago.idEmpresa, revisionDePendientes)
  // Lo que el `PUT` llevará solo a la compra ligada sale del disponible y del saldo de esa compra antes de aplicar.
  const crecimiento = idProveedor === null ? 0 : crecimientoDeLaCompraLigada(pago, total, pendientes)
  const disponible =
    idProveedor === null ? 0 : Math.max(0, redondearImporte(disponibleDeLaEdicion(pago, { total, idProveedor }) - crecimiento))
  const compras =
    crecimiento === 0
      ? pendientes.compras
      : pendientes.compras.map((c) =>
          c.id === pago.idComprobanteCompra
            ? { ...c, saldoPendiente: redondearImporte(c.saldoPendiente - crecimiento) }
            : c,
        )
  const reparto = repartirEntreCompras(disponible, compras, pendientes.seleccion)
  const hayMarcas = Object.keys(pendientes.seleccion).length > 0
  // Con la lectura fallida el error y su reintento quedan a la vista aunque no parezca haber nada para aplicar.
  const ofreceAplicar = idProveedor !== null && (disponible > 0 || hayMarcas || pendientes.error !== '')
  // El aumento supuesto a la compra ligada, cuando su saldo no se pudo leer, no permite afirmar cuánto queda sin aplicar.
  const sinAplicarDesconocido =
    pendientes.error !== '' &&
    !pendientes.completa &&
    crecimiento > 0 &&
    !pendientes.compras.some((c) => c.id === pago.idComprobanteCompra)

  function alEnviar(evento: FormEvent) {
    evento.preventDefault()
    const preparado = preparar()
    const aplicar = ofreceAplicar
      ? prepararAplicaciones(disponible, compras, pendientes.seleccion, {
          desaparecidas: pendientes.desaparecidas,
          idConTope: crecimiento > 0 ? pago.idComprobanteCompra : null,
        })
      : { aplicaciones: [] }
    if ('error' in preparado || 'error' in aplicar) {
      setErrorLocal('error' in preparado ? preparado.error : 'error' in aplicar ? aplicar.error : '')
      setDisparoDeError((n) => n + 1)
      return
    }
    setErrorLocal('')
    const soloAplica = aplicar.aplicaciones.length > 0 && !difiereDelOriginal(preparado.solicitud)
    onGuardar(soloAplica ? null : preparado.solicitud, aplicar.aplicaciones)
  }

  const campoArea = (
    <div>
      <label className="form-label" htmlFor="pago-edicion-area">
        Área
      </label>
      <select
        id="pago-edicion-area"
        className="form-select"
        value={formulario.idArea}
        onChange={(e) => setFormulario((prev) => ({ ...prev, idArea: e.target.value === '' ? '' : Number(e.target.value) }))}
      >
        <option value="">Sin área</option>
        {areaFaltante && <option value={formulario.idArea}>Área #{formulario.idArea} (no disponible)</option>}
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
      <button type="submit" form={ID_FORMULARIO_EDICION} className="btn btn-primary" disabled={guardando}>
        {guardando ? 'Guardando…' : 'Guardar cambios'}
      </button>
    </>
  )

  return (
    <Modal
      titulo="Editar pago"
      tamano="lg"
      centrado
      clase="ws-gestion"
      ocupado={guardando}
      pie={pie}
      onCerrar={onCancelar}
    >
      {advertencias.map((aviso) => (
        <div key={aviso} className="alert alert-warning py-2 px-3 small">
          {aviso}
        </div>
      ))}
      {ligadoACompra && (
        <div className="alert alert-info py-2 px-3 small">
          Este pago está ligado a una compra: la categoría y el proveedor no se pueden cambiar.
        </div>
      )}
      <ErrorDeFormulario mensaje={errorLocal || error} disparo={disparoDeError} />

      <form id={ID_FORMULARIO_EDICION} onSubmit={alEnviar}>
        <fieldset disabled={guardando} className="ws-pago border-0 p-0 m-0">
          <div className="ws-pago__fila">
            <div>
              <label className="form-label" htmlFor="pago-edicion-fecha">
                Fecha
              </label>
              <input
                id="pago-edicion-fecha"
                type="text"
                className="form-control"
                value={fechaDelPago(pago.fecha)}
                disabled
                readOnly
              />
            </div>

            <div>
              <label className="form-label" htmlFor="pago-edicion-categoria">
                Categoría
              </label>
              <select
                id="pago-edicion-categoria"
                className="form-select"
                value={formulario.categoria}
                disabled={ligadoACompra}
                onChange={(e) => alCambiarCategoria(e.target.value as FormularioDeEdicionDePago['categoria'])}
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
                <label className="form-label" htmlFor="pago-edicion-personal">
                  Empleado
                </label>
                <select
                  id="pago-edicion-personal"
                  className="form-select"
                  value={idPersonal}
                  onChange={(e) => setIdPersonal(e.target.value === '' ? '' : Number(e.target.value))}
                >
                  <option value="">Sin empleado</option>
                  {personal.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nombre}
                    </option>
                  ))}
                </select>
                {errorDePersonal && <div className="form-text text-danger">{errorDePersonal}</div>}
              </div>
            ) : muestraProveedor ? (
              <div>
                <label className="form-label" htmlFor="pago-edicion-proveedor">
                  Proveedor
                </label>
                <select
                  id="pago-edicion-proveedor"
                  className="form-select"
                  value={formulario.idProveedor}
                  disabled={ligadoACompra}
                  onChange={(e) => alCambiarProveedor(e.target.value)}
                >
                  <option value="">Sin proveedor</option>
                  {proveedorFaltante && (
                    <option value={formulario.idProveedor}>Proveedor #{formulario.idProveedor} (no disponible)</option>
                  )}
                  {proveedoresOrdenados.map((p) => (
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

          <div className="ws-pago__fila ws-pago__fila--concepto">
            <div>
              <label className="form-label" htmlFor="pago-edicion-concepto">
                Concepto
              </label>
              <input
                id="pago-edicion-concepto"
                type="text"
                className="form-control"
                value={conEmpleado ? '' : formulario.concepto}
                disabled={conEmpleado}
                placeholder={conEmpleado ? 'Se genera con el nombre del empleado' : undefined}
                onChange={(e) => setFormulario((prev) => ({ ...prev, concepto: e.target.value }))}
              />
            </div>
            <div>
              <label className="form-label" htmlFor="pago-edicion-factura">
                N.º de factura
              </label>
              <input
                id="pago-edicion-factura"
                type="text"
                className="form-control"
                placeholder="Opcional"
                value={formulario.numeroFactura}
                onChange={(e) => setFormulario((prev) => ({ ...prev, numeroFactura: e.target.value }))}
              />
            </div>
          </div>

          <div className="ws-pago__fila ws-pago__fila--extra">
            {(ofrecePersonal || muestraProveedor) && campoArea}
            {origenEditable !== undefined && origenElegido !== null && (
              <div>
                <label className="form-label" htmlFor="pago-edicion-origen">
                  Origen de los fondos
                </label>
                <select
                  id="pago-edicion-origen"
                  className="form-select"
                  value={origenElegido}
                  onChange={(e) => setOrigenElegido(e.target.value as OrigenFondosPago)}
                >
                  {ORIGENES_DE_FONDOS_PAGO.map((o) => (
                    <option key={o.valor} value={o.valor}>
                      {o.etiqueta}
                    </option>
                  ))}
                </select>
                {origenElegido !== origenEditable.actual && origenEditable.turnoCerrado && (
                  <div className="form-text">El turno está cerrado: al guardar se recalculará su arqueo.</div>
                )}
              </div>
            )}
            <div>
              <label className="form-label" htmlFor="pago-edicion-detalle">
                Detalle
              </label>
              <input
                id="pago-edicion-detalle"
                type="text"
                className="form-control"
                placeholder="Opcional"
                value={formulario.detalle}
                onChange={(e) => setFormulario((prev) => ({ ...prev, detalle: e.target.value }))}
              />
            </div>
          </div>

          {ofreceAplicar && (
            <SeccionDeComprasPendientes
              nombreProveedor={nombreProveedor}
              compras={compras}
              desaparecidas={pendientes.desaparecidas}
              seleccion={pendientes.seleccion}
              reparto={reparto}
              onCambio={pendientes.cambiarSeleccion}
              error={pendientes.error}
              onReintentar={pendientes.reintentar}
              avisoSinCompras={
                entradaParaAplicar && pendientes.leidas ? `No hay compras pendientes de ${nombreProveedor}.` : undefined
              }
            />
          )}

          <section className="d-flex flex-column gap-2">
            <span className="ws-pago__titulo">Medios de pago</span>
            <EditorDeLineasDePago compacto sinResumen lineas={lineas} medios={medios} onCambio={(cambio) => setLineas(cambio)} />
          </section>

          <ResumenDelPago
            total={total}
            sinAplicar={idProveedor === null || sinAplicarDesconocido ? null : reparto.sinAplicar}
          />
        </fieldset>
      </form>
    </Modal>
  )
}
