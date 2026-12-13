import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { clienteDeArticulos } from '../../api/articulos'
import { UNIDADES_VENTA } from '../../api/tipos'
import type { ArticuloListado } from '../../api/tipos'
import { CampoImporte } from '../../componentes/CampoImporte'
import { Modal } from '../../componentes/Modal'
import { atributosDeCampoDecimal } from '../../formato/numeros'
import { toast } from '../../toasts/toasts'
import { mensajeDeAlta } from '../articulos/familia'
import { porcentajeDeAlicuota } from '../articulos/costoNominal'
import { opcionesConValorActual } from '../articulos/helpers'
import type { PrecargaDeAlta } from '../articulos/useFormularioDeArticulo'
import { useCatalogosDeArticulo } from '../articulos/useCatalogosDeArticulo'
import {
  aAltaRapida,
  erroresDeAltaRapida,
  etiquetaDeAlicuota,
  formularioInicialDeAltaRapida,
  LARGO_MAXIMO_CODIGO_BARRA,
  LARGO_MAXIMO_NOMBRE,
  precargaDeAltaCompleta,
  rechazoDeAltaRapida,
  type CampoConError,
  type FormularioDeAltaRapida,
  type RechazoDeAltaRapida,
  type UnidadDeAltaRapida,
} from './altaRapidaDeArticulo'
import { aplicarCifraDePrecio, recalcularPorCambioDeBase, type CampoDePrecio } from './margenYPrecio'
import '../../estilos/compra-editor.css'

// Al cerrar, `Modal` devuelve el foco a quien lo abrió; no hay un destino de reserva que sumar.
const sinReserva = { current: null }

const ID_DEL_FORMULARIO = 'alta-rapida-de-articulo-de-compra'

const UNIDADES = UNIDADES_VENTA.filter((u): u is { valor: UnidadDeAltaRapida; etiqueta: string } => u.valor !== 'Importe')

type Props = {
  /** Lo que la fila adelanta al alta; solo se lee al abrir. */
  precarga: PrecargaDeAlta
  /** El proveedor de la compra: queda como proveedor habitual y el código de la fila se le asocia. */
  idProveedor: number | null
  /** El costo se tipea con IVA incluido o sin él según el modo de precios del comprobante. */
  costoIncluyeIva: boolean
  /** `codigoProveedor` es el que quedó asociado al proveedor de la compra, o `null` si no se asoció ninguno. */
  onCreado: (articulo: ArticuloListado, codigoProveedor: string | null) => void
  onCancelar: () => void
  /** Cierra este modal y abre el alta completa de siempre, precargada con lo tipeado aquí. */
  onFormularioCompleto: (precarga: PrecargaDeAlta) => void
}

/**
 * Alta rápida de un artículo desde una línea de la compra: lo mínimo que el servidor exige más el código de barras
 * y el precio de la lista General, que viajan en el mismo `POST /api/articulos` y se escriben en una sola transacción.
 * Costo, margen y precio están ligados (`aplicarCifraDePrecio`).
 *
 * Mientras guarda queda inerte entera (campos, pie y cierre) y una guarda síncrona impide un segundo envío. Un rechazo
 * deja el modal abierto con el motivo en el campo que lo causó. La respuesta solo se aplica si el modal sigue montado:
 * la fila que lo pidió puede haberse ido (se salió de la pantalla), y entonces el artículo existe pero nada cambia.
 */
export function AltaRapidaDeArticuloDeCompra({ precarga, idProveedor, costoIncluyeIva, onCreado, onCancelar, onFormularioCompleto }: Props) {
  const [valor, setValor] = useState(() => formularioInicialDeAltaRapida(precarga))
  const [precargaInicial] = useState(precarga)
  const [mostrarErrores, setMostrarErrores] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [rechazo, setRechazo] = useState<RechazoDeAltaRapida | null>(null)
  const guardandoRef = useRef(false)
  const vigenteRef = useRef(false)
  const formularioRef = useRef<HTMLFormElement>(null)
  const codigoBarraRef = useRef<HTMLInputElement>(null)
  const id = useId()

  // Efecto pasivo y no `autoFocus`: tiene que correr después del foco inicial de `Modal`, también en StrictMode.
  useEffect(() => {
    codigoBarraRef.current?.focus()
  }, [])

  useEffect(() => {
    vigenteRef.current = true
    return () => {
      vigenteRef.current = false
    }
  }, [])

  const catalogos = useCatalogosDeArticulo({ dentroDeUnaCompra: true, sinPartesDelNombre: true })

  // Los valores por defecto llegan con los catálogos, que pueden tardar: se resuelven al leer y no se copian al estado.
  const idArea = valor.idArea !== '' ? valor.idArea : catalogos.areaPorDefecto
  const idAlicuotaIva = valor.idAlicuotaIva !== '' ? valor.idAlicuotaIva : catalogos.alicuotaPorDefecto
  const efectivos = { idArea, idAlicuotaIva }
  const porcentajeIva = porcentajeDeAlicuota(catalogos.alicuotasIva, idAlicuotaIva)
  const contextoDePrecio = useMemo(() => ({ costoIncluyeIva, porcentajeIva }), [costoIncluyeIva, porcentajeIva])
  const errores = erroresDeAltaRapida(valor, efectivos)
  const bloqueadoPorCatalogos = catalogos.erroresCatalogosRequeridos.length > 0

  // Un rechazo con campo lleva el foco ahí: es lo que hay que corregir.
  useEffect(() => {
    if (rechazo?.campo) (formularioRef.current?.elements.namedItem(rechazo.campo) as HTMLElement | null)?.focus()
  }, [rechazo])

  function cambiar(cambios: Partial<FormularioDeAltaRapida>) {
    setValor((previo) => ({ ...previo, ...cambios }))
    setRechazo(null)
  }

  function cambiarCifra(campo: CampoDePrecio, nuevo: number | null) {
    setValor((previo) => ({ ...previo, ...aplicarCifraDePrecio(previo, campo, nuevo, contextoDePrecio) }))
    setRechazo(null)
  }

  function cambiarAlicuota(nuevo: number) {
    const porcentaje = porcentajeDeAlicuota(catalogos.alicuotasIva, nuevo)
    setValor((previo) => ({
      ...previo,
      ...recalcularPorCambioDeBase(previo, { costoIncluyeIva, porcentajeIva: porcentaje }, contextoDePrecio),
      idAlicuotaIva: nuevo,
    }))
    setRechazo(null)
  }

  async function guardar() {
    if (guardandoRef.current) return
    setMostrarErrores(true)
    if (Object.keys(errores).length > 0) {
      const primero = (['nombre', 'codigoBarra', 'idArea', 'idAlicuotaIva', 'unidadesPorBulto', 'costo', 'precio'] as const).find((c) => errores[c])
      if (primero) (formularioRef.current?.elements.namedItem(primero) as HTMLElement | null)?.focus()
      return
    }

    guardandoRef.current = true
    setGuardando(true)
    setRechazo(null)
    try {
      const alta = aAltaRapida(valor, efectivos, {
        idProveedor,
        codigoProveedor: precargaInicial.codigoProveedor ?? '',
        costoIncluyeIva,
      })
      const creado = await clienteDeArticulos.crear(alta)
      // El alta ya está hecha: se informa aunque el modal ya no esté.
      toast.exito(mensajeDeAlta(creado.nombre, creado.codigoInterno, null))
      if (!vigenteRef.current) return
      onCreado(creado, creado.idProveedorHabitual === idProveedor ? (alta.codigoProveedor ?? null) : null)
    } catch (e) {
      if (vigenteRef.current) setRechazo(rechazoDeAltaRapida(e))
    } finally {
      guardandoRef.current = false
      if (vigenteRef.current) setGuardando(false)
    }
  }

  const textoDe = (campo: CampoConError): string | undefined =>
    rechazo?.campo === campo ? rechazo.mensaje : mostrarErrores ? errores[campo] : undefined
  const invalido = (campo: CampoConError) => textoDe(campo) !== undefined
  const idDeError = (campo: CampoConError) => `${id}-error-${campo}`
  const atributosDeError = (campo: CampoConError) =>
    invalido(campo) ? { 'aria-invalid': true as const, 'aria-describedby': idDeError(campo) } : {}
  const mensajeDe = (campo: CampoConError) =>
    invalido(campo) && (
      <div id={idDeError(campo)} className="invalid-feedback d-block">
        {textoDe(campo)}
      </div>
    )

  const pie = (
    <>
      <button
        type="button"
        className="btn btn-link me-auto"
        onClick={() =>
          onFormularioCompleto(
            precargaDeAltaCompleta(valor, efectivos, {
              idProveedor,
              codigoProveedor: precargaInicial.codigoProveedor ?? '',
              costoIncluyeIva,
            }),
          )
        }
        disabled={guardando}
      >
        Formulario completo
      </button>
      <button type="button" className="btn btn-outline-secondary" onClick={onCancelar} disabled={guardando}>
        Cancelar
      </button>
      <button type="submit" form={ID_DEL_FORMULARIO} className="btn btn-success" disabled={guardando || bloqueadoPorCatalogos}>
        {guardando ? 'Creando…' : 'Crear y usar en la compra'}
      </button>
    </>
  )

  return (
    <Modal titulo="Nuevo artículo" tamano="lg" centrado clase="compra-modal-articulo" desplazable ocupado={guardando} focoDeReserva={sinReserva} pie={pie} onCerrar={onCancelar}>
      {bloqueadoPorCatalogos && (
        <div className="alert alert-warning" role="alert">
          {catalogos.erroresCatalogosRequeridos.join(' ')} Cerrá y volvé a abrir para reintentar.
        </div>
      )}
      {rechazo !== null && rechazo.campo === null && (
        <div className="alert alert-danger" role="alert">
          {rechazo.mensaje}
        </div>
      )}
      <form
        id={ID_DEL_FORMULARIO}
        ref={formularioRef}
        autoComplete="off"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void guardar()
        }}
      >
        <fieldset disabled={guardando} className="row g-3 border-0 p-0 m-0">
          <div className="col-md-8">
            <label className="form-label" htmlFor={`${id}-nombre`}>
              Nombre
            </label>
            <input
              id={`${id}-nombre`}
              name="nombre"
              className={`form-control${invalido('nombre') ? ' is-invalid' : ''}`}
              maxLength={LARGO_MAXIMO_NOMBRE}
              value={valor.nombre}
              onChange={(e) => cambiar({ nombre: e.target.value })}
              {...atributosDeError('nombre')}
            />
            {mensajeDe('nombre')}
          </div>

          <div className="col-md-4">
            <label className="form-label" htmlFor={`${id}-codigo-barra`}>
              Código de barras
            </label>
            <input
              id={`${id}-codigo-barra`}
              ref={codigoBarraRef}
              name="codigoBarra"
              className={`form-control${invalido('codigoBarra') ? ' is-invalid' : ''}`}
              maxLength={LARGO_MAXIMO_CODIGO_BARRA}
              value={valor.codigoBarra}
              onChange={(e) => cambiar({ codigoBarra: e.target.value })}
              {...atributosDeError('codigoBarra')}
            />
            {mensajeDe('codigoBarra')}
          </div>

          <div className="col-md-3">
            <label className="form-label" htmlFor={`${id}-area`}>
              Área
            </label>
            <select
              id={`${id}-area`}
              name="idArea"
              className={`form-select${invalido('idArea') ? ' is-invalid' : ''}`}
              value={idArea}
              onChange={(e) => cambiar({ idArea: Number(e.target.value) })}
              {...atributosDeError('idArea')}
            >
              <option value="" disabled>
                Elegir…
              </option>
              {opcionesConValorActual(catalogos.areas, idArea).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nombre}
                </option>
              ))}
            </select>
            {mensajeDe('idArea')}
          </div>

          <div className="col-md-3">
            <label className="form-label" htmlFor={`${id}-grupo`}>
              Grupo
            </label>
            <select
              id={`${id}-grupo`}
              className="form-select"
              value={valor.idGrupo}
              onChange={(e) => cambiar({ idGrupo: e.target.value === '' ? '' : Number(e.target.value) })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(catalogos.grupos, valor.idGrupo).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.nombre}
                </option>
              ))}
            </select>
          </div>

          <div className="col-md-3">
            <label className="form-label" htmlFor={`${id}-categoria`}>
              Categoría
            </label>
            <select
              id={`${id}-categoria`}
              className="form-select"
              value={valor.idCategoria}
              onChange={(e) => cambiar({ idCategoria: e.target.value === '' ? '' : Number(e.target.value) })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(catalogos.categorias, valor.idCategoria).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre}
                </option>
              ))}
            </select>
          </div>

          <div className="col-md-3">
            <label className="form-label" htmlFor={`${id}-marca`}>
              Marca
            </label>
            <select
              id={`${id}-marca`}
              className="form-select"
              value={valor.idMarca}
              onChange={(e) => cambiar({ idMarca: e.target.value === '' ? '' : Number(e.target.value) })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(catalogos.marcas, valor.idMarca).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nombre}
                </option>
              ))}
            </select>
          </div>

          <div className="col-md-4">
            <label className="form-label" htmlFor={`${id}-unidad`}>
              Unidad de venta
            </label>
            <select
              id={`${id}-unidad`}
              className="form-select"
              value={valor.unidadVenta}
              onChange={(e) => cambiar({ unidadVenta: e.target.value as UnidadDeAltaRapida })}
            >
              {UNIDADES.map((u) => (
                <option key={u.valor} value={u.valor}>
                  {u.etiqueta}
                </option>
              ))}
            </select>
          </div>

          <div className="col-md-4">
            <label className="form-label" htmlFor={`${id}-iva`}>
              IVA
            </label>
            <select
              id={`${id}-iva`}
              name="idAlicuotaIva"
              className={`form-select${invalido('idAlicuotaIva') ? ' is-invalid' : ''}`}
              value={idAlicuotaIva}
              onChange={(e) => cambiarAlicuota(Number(e.target.value))}
              {...atributosDeError('idAlicuotaIva')}
            >
              <option value="" disabled>
                Elegir…
              </option>
              {catalogos.alicuotasIva.map((a) => (
                <option key={a.id} value={a.id}>
                  {etiquetaDeAlicuota(a)}
                </option>
              ))}
            </select>
            {mensajeDe('idAlicuotaIva')}
          </div>

          <div className="col-md-4">
            <label className="form-label" htmlFor={`${id}-unidades-por-bulto`}>
              Unidades por bulto
            </label>
            <input
              id={`${id}-unidades-por-bulto`}
              name="unidadesPorBulto"
              {...atributosDeCampoDecimal({ decimales: 2 })}
              className={`form-control text-end${invalido('unidadesPorBulto') ? ' is-invalid' : ''}`}
              placeholder="Opcional"
              value={valor.unidadesPorBulto}
              onChange={(e) => cambiar({ unidadesPorBulto: e.target.value })}
              {...atributosDeError('unidadesPorBulto')}
            />
            {mensajeDe('unidadesPorBulto')}
          </div>

          <fieldset className="col-12 row g-3 border rounded-3 mx-0 mt-3 px-1 pb-3">
            <legend className="float-none w-auto fs-6 fw-semibold px-2 mb-0">Costo y precio de venta</legend>
            <div className="col-md-4">
              <label className="form-label" htmlFor={`${id}-costo`}>
                {costoIncluyeIva ? 'Costo con IVA' : 'Costo sin IVA'}
              </label>
              <CampoImporte
                id={`${id}-costo`}
                name="costo"
                className={`form-control${invalido('costo') ? ' is-invalid' : ''}`}
                valor={valor.costo}
                onChange={(n) => cambiarCifra('costo', n)}
                {...atributosDeError('costo')}
              />
              {mensajeDe('costo')}
            </div>

            <div className="col-md-4">
              <label className="form-label" htmlFor={`${id}-margen`}>
                Margen
              </label>
              <div className="input-group flex-nowrap">
                <CampoImporte
                  id={`${id}-margen`}
                  name="margen"
                  className="form-control"
                  admiteNegativos
                  valor={valor.margen}
                  onChange={(n) => cambiarCifra('margen', n)}
                />
                <span className="input-group-text" aria-hidden="true">
                  %
                </span>
              </div>
            </div>

            <div className="col-md-4">
              <label className="form-label" htmlFor={`${id}-precio`}>
                Precio de venta
              </label>
              <CampoImporte
                id={`${id}-precio`}
                name="precio"
                className={`form-control${invalido('precio') ? ' is-invalid' : ''}`}
                valor={valor.precio}
                onChange={(n) => cambiarCifra('precio', n)}
                {...atributosDeError('precio')}
              />
              {mensajeDe('precio')}
            </div>
          </fieldset>
        </fieldset>
      </form>
    </Modal>
  )
}
