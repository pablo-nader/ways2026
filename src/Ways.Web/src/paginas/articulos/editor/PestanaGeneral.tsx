import { useEffect, useRef, useState } from 'react'
import { TECLAS_ATAJO, UNIDADES_VENTA } from '../../../api/tipos'
import type {
  AreaListado,
  CategoriaListado,
  EmpresaListado,
  GrupoListado,
  MarcaListado,
  ProveedorListado,
  TeclaAtajo,
  UnidadVenta,
} from '../../../api/tipos'
import { ACEPTAR_IMAGEN } from '../../../api/catalogoWeb'
import { atributosDeCampoDecimal } from '../../../formato/numeros'
import { cambiarUnidadDeVenta, type ErrorDeTecla, type Formulario } from '../FormularioArticulo'
import { etiquetaDeProveedor, opcionesConValorActual } from '../helpers'
import type { EstadoDelEditor } from './estadoDelEditor'
import { Icono } from '../../../componentes/BotonIcono'
import { EtiquetaDeCampo } from './EtiquetaDeCampo'

export type PadronDeAltaRapida = 'categoria' | 'marca' | 'grupo' | 'proveedor'

type Props = {
  estado: EstadoDelEditor
  alCambiar: (actualizar: (previo: EstadoDelEditor) => EstadoDelEditor) => void
  areas: AreaListado[]
  categorias: CategoriaListado[]
  marcas: MarcaListado[]
  grupos: GrupoListado[]
  proveedores: ProveedorListado[]
  proveedoresTruncados: boolean
  empresas: EmpresaListado[]
  /** Los campos compartidos vienen de la familia elegida: quedan bloqueados. */
  deFamilia: boolean
  /** Los campos compartidos llevan el eslabón de la familia, sin que eso los bloquee. Por defecto, los bloqueados. */
  marcaDeFamilia?: boolean
  errorDeTecla: ErrorDeTecla | null
  errorDeImagen: string
  onElegirImagen: (archivo: File | null) => void
  onAlta: (padron: PadronDeAltaRapida) => void
  /** Solo en la edición: el código no se cambia y la imagen guardada se puede reemplazar o quitar. `urlDeLaImagen` es la guardada, o
   * `null` si el artículo no tiene. */
  edicion?: { urlDeLaImagen: string | null }
}

function VistaPreviaDeImagen({ archivo, urlGuardada = null }: { archivo: File | null; urlGuardada?: string | null }) {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (archivo === null || typeof URL.createObjectURL !== 'function') {
      setUrl(null)
      return
    }
    const creada = URL.createObjectURL(archivo)
    setUrl(creada)
    return () => URL.revokeObjectURL(creada)
  }, [archivo])

  const mostrada = url ?? urlGuardada

  return (
    <div className="ws-ed-imagen">
      {mostrada !== null ? (
        <img src={mostrada} alt="Vista previa de la imagen" />
      ) : (
        <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="9" cy="10" r="2" />
          <path d="M21 16l-5-5-9 9" />
        </svg>
      )}
    </div>
  )
}

function SelectConAlta({
  id,
  etiqueta,
  deFamilia,
  bloqueado,
  etiquetaDeAlta,
  onAlta,
  children,
  valor,
  onCambio,
  requerido = false,
}: {
  id: string
  etiqueta: string
  deFamilia: boolean
  bloqueado: boolean
  etiquetaDeAlta?: string
  onAlta?: () => void
  children: React.ReactNode
  valor: number | ''
  onCambio: (valor: number | '') => void
  requerido?: boolean
}) {
  // El foco vuelve al select al cerrarse el alta rápida: se lo enfoca ANTES de abrirla para que `Modal` lo capture como foco previo.
  const refSelect = useRef<HTMLSelectElement>(null)
  return (
    <div>
      <EtiquetaDeCampo htmlFor={id} deFamilia={deFamilia}>
        {etiqueta}
      </EtiquetaDeCampo>
      <div className="input-group">
        <select
          id={id}
          ref={refSelect}
          className="form-select"
          value={valor}
          disabled={bloqueado}
          required={requerido}
          onChange={(e) => onCambio(e.target.value === '' ? '' : Number(e.target.value))}
        >
          {children}
        </select>
        {onAlta !== undefined && (
          <button type="button" className="btn btn-outline-secondary" aria-label={etiquetaDeAlta} title={etiquetaDeAlta} disabled={bloqueado}
            onClick={() => {
              refSelect.current?.focus()
              onAlta()
            }}
          >
            <Icono icono="agregar" />
          </button>
        )}
      </div>
    </div>
  )
}

export function PestanaGeneral({
  estado,
  alCambiar,
  areas,
  categorias,
  marcas,
  grupos,
  proveedores,
  proveedoresTruncados,
  empresas,
  deFamilia,
  marcaDeFamilia = deFamilia,
  errorDeTecla,
  errorDeImagen,
  onElegirImagen,
  onAlta,
  edicion,
}: Props) {
  const f = estado.formulario
  const enEdicion = edicion !== undefined
  const guardadaVigente = edicion?.urlDeLaImagen != null && estado.quitarImagen !== true ? edicion.urlDeLaImagen : null
  const hayImagen = estado.imagen !== null || guardadaVigente !== null
  const porImporte = f.unidadVenta === 'Importe'
  const teclaRechazada = errorDeTecla !== null && errorDeTecla.tecla === f.teclaAtajo

  function cambiar(parche: Partial<Formulario>) {
    alCambiar((previo) => ({ ...previo, formulario: { ...previo.formulario, ...parche } }))
  }

  function alternarEmpresa(id: number) {
    alCambiar((previo) => {
      const ids = previo.formulario.idsEmpresas
      return {
        ...previo,
        formulario: { ...previo.formulario, idsEmpresas: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] },
      }
    })
  }

  return (
    <div className="ws-ed-columna">
      <div className="ws-ed-dos-columnas">
        <fieldset className="ws-ed-grupo">
          <legend>Identificación</legend>
          <div className="ws-ed-rejilla ws-ed-rejilla-3">
            <div>
              <label className="form-label" htmlFor="ed-codigo-interno">
                Código interno
              </label>
              <input
                id="ed-codigo-interno"
                className="form-control"
                maxLength={30}
                placeholder={enEdicion ? undefined : 'Se autogenera'}
                readOnly={enEdicion}
                value={f.codigoInterno}
                onChange={(e) => cambiar({ codigoInterno: e.target.value })}
              />
            </div>
            <div className="ws-ed-span-2">
              <label className="form-label" htmlFor="ed-nombre">
                Nombre
              </label>
              <input id="ed-nombre" className="form-control" maxLength={150} value={f.nombre} onChange={(e) => cambiar({ nombre: e.target.value })} />
            </div>
            <div>
              <EtiquetaDeCampo htmlFor="ed-unidad-venta" deFamilia={marcaDeFamilia}>
                Unidad de venta
              </EtiquetaDeCampo>
              <select
                id="ed-unidad-venta"
                className="form-select"
                value={f.unidadVenta}
                disabled={deFamilia}
                onChange={(e) => alCambiar((previo) => ({ ...previo, formulario: cambiarUnidadDeVenta(previo.formulario, e.target.value as UnidadVenta) }))}
              >
                {UNIDADES_VENTA.map((u) => (
                  <option key={u.valor} value={u.valor}>
                    {u.etiqueta}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <EtiquetaDeCampo htmlFor="ed-unidades-por-bulto" deFamilia={marcaDeFamilia}>
                Unidades por bulto
              </EtiquetaDeCampo>
              <input
                id="ed-unidades-por-bulto"
                {...atributosDeCampoDecimal({ decimales: 2 })}
                className="form-control text-end"
                value={f.unidadesPorBulto}
                disabled={deFamilia}
                onChange={(e) => cambiar({ unidadesPorBulto: e.target.value })}
              />
            </div>
            <div className="ws-ed-alinear-con-campo">
              <div className="form-check">
                <input
                  id="ed-es-producto"
                  type="checkbox"
                  className="form-check-input"
                  checked={f.esProducto}
                  disabled={deFamilia}
                  onChange={(e) => cambiar({ esProducto: e.target.checked })}
                />
                <EtiquetaDeCampo htmlFor="ed-es-producto" deFamilia={marcaDeFamilia} className="form-check-label">
                  Es producto
                </EtiquetaDeCampo>
              </div>
            </div>
            <div className="ws-ed-span-3">
              <label className="form-label" htmlFor="ed-descripcion">
                Descripción
              </label>
              <textarea id="ed-descripcion" className="form-control" rows={2} value={f.descripcion} onChange={(e) => cambiar({ descripcion: e.target.value })} />
            </div>
          </div>
        </fieldset>

        <fieldset className="ws-ed-grupo">
          <legend>Clasificación</legend>
          <div className="ws-ed-rejilla ws-ed-rejilla-2">
            <SelectConAlta id="ed-area" etiqueta="Área" deFamilia={marcaDeFamilia} bloqueado={deFamilia} valor={f.idArea} requerido onCambio={(v) => cambiar({ idArea: v })}>
              <option value="" disabled>
                Elegir…
              </option>
              {opcionesConValorActual(areas, f.idArea).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nombre}
                  {!a.activo ? ' (inactiva)' : ''}
                </option>
              ))}
            </SelectConAlta>
            <SelectConAlta
              id="ed-categoria"
              etiqueta="Categoría"
              deFamilia={marcaDeFamilia}
              bloqueado={deFamilia}
              valor={f.idCategoria}
              etiquetaDeAlta="Nueva categoría"
              onAlta={() => onAlta('categoria')}
              onCambio={(v) => cambiar({ idCategoria: v })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(categorias, f.idCategoria).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre}
                  {!c.activo ? ' (inactiva)' : ''}
                </option>
              ))}
            </SelectConAlta>
            <SelectConAlta
              id="ed-marca"
              etiqueta="Marca"
              deFamilia={false}
              bloqueado={false}
              valor={f.idMarca}
              etiquetaDeAlta="Nueva marca"
              onAlta={() => onAlta('marca')}
              onCambio={(v) => cambiar({ idMarca: v })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(marcas, f.idMarca).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nombre}
                  {!m.activo ? ' (inactiva)' : ''}
                </option>
              ))}
            </SelectConAlta>
            <SelectConAlta
              id="ed-grupo"
              etiqueta="Grupo"
              deFamilia={marcaDeFamilia}
              bloqueado={deFamilia}
              valor={f.idGrupo}
              etiquetaDeAlta="Nuevo grupo"
              onAlta={() => onAlta('grupo')}
              onCambio={(v) => cambiar({ idGrupo: v })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(grupos, f.idGrupo).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.nombre}
                  {!g.activo ? ' (inactivo)' : ''}
                </option>
              ))}
            </SelectConAlta>
            <SelectConAlta
              id="ed-proveedor-habitual"
              etiqueta="Proveedor habitual"
              deFamilia={marcaDeFamilia}
              bloqueado={deFamilia}
              valor={f.idProveedorHabitual}
              etiquetaDeAlta="Nuevo proveedor"
              onAlta={() => onAlta('proveedor')}
              onCambio={(v) => cambiar({ idProveedorHabitual: v })}
            >
              <option value="">Sin especificar</option>
              {opcionesConValorActual(proveedores, f.idProveedorHabitual).map((p) => (
                <option key={p.id} value={p.id}>
                  {etiquetaDeProveedor(p)}
                  {!p.activo ? ' (inactivo)' : ''}
                </option>
              ))}
            </SelectConAlta>
          </div>
          {proveedoresTruncados && <div className="text-warning small">Se muestran solo los primeros 200 proveedores.</div>}
        </fieldset>
      </div>

      <fieldset className="ws-ed-grupo">
        <legend>Disponibilidad</legend>
        <div className="ws-ed-disponibilidad">
          <div className="ws-ed-pila">
            <div className="form-check form-switch">
              <input
                id="ed-disponible-venta"
                type="checkbox"
                role="switch"
                className="form-check-input"
                checked={estado.disponibleVenta}
                onChange={(e) => alCambiar((previo) => ({ ...previo, disponibleVenta: e.target.checked }))}
              />
              <label className="form-check-label" htmlFor="ed-disponible-venta">
                Disponible a la venta
              </label>
            </div>
            <div className="form-check form-switch">
              <input
                id="ed-disponible-online"
                type="checkbox"
                role="switch"
                className="form-check-input"
                checked={!porImporte && estado.disponibleOnline}
                disabled={porImporte}
                onChange={(e) => alCambiar((previo) => ({ ...previo, disponibleOnline: e.target.checked }))}
              />
              <label className="form-check-label" htmlFor="ed-disponible-online">
                Disponible online
              </label>
            </div>
            <div className="form-check form-switch">
              <input
                id="ed-disponible-todas"
                type="checkbox"
                role="switch"
                className="form-check-input"
                checked={f.disponibleParaTodas}
                onChange={(e) => cambiar({ disponibleParaTodas: e.target.checked })}
              />
              <label className="form-check-label" htmlFor="ed-disponible-todas">
                Disponible para todas las empresas
              </label>
            </div>
          </div>

          <div className="ws-ed-pila">
            <div className="form-check">
              <input id="ed-activo" type="checkbox" className="form-check-input" checked={f.activo} onChange={(e) => cambiar({ activo: e.target.checked })} />
              <label className="form-check-label" htmlFor="ed-activo">
                Activo
              </label>
            </div>
            <div className="form-check">
              <input
                id="ed-controla-lote"
                type="checkbox"
                className="form-check-input"
                checked={f.controlaLote}
                disabled={deFamilia}
                onChange={(e) => cambiar({ controlaLote: e.target.checked })}
              />
              <EtiquetaDeCampo htmlFor="ed-controla-lote" deFamilia={marcaDeFamilia} className="form-check-label">
                Controla lote / vencimiento
              </EtiquetaDeCampo>
            </div>
            <div className="form-check">
              <input
                id="ed-acumula-en-venta"
                type="checkbox"
                className="form-check-input"
                checked={f.acumulaEnVenta}
                disabled={deFamilia || porImporte}
                onChange={(e) => cambiar({ acumulaEnVenta: e.target.checked })}
              />
              <EtiquetaDeCampo htmlFor="ed-acumula-en-venta" deFamilia={marcaDeFamilia} className="form-check-label">
                Acumula en una sola línea al vender
              </EtiquetaDeCampo>
            </div>
            {porImporte && (
              <div className="ws-ed-tecla">
                <label className="form-label" htmlFor="ed-tecla-atajo">
                  Tecla de atajo del POS
                </label>
                <select
                  id="ed-tecla-atajo"
                  className={`form-select${teclaRechazada ? ' is-invalid' : ''}`}
                  value={f.teclaAtajo}
                  onChange={(e) => cambiar({ teclaAtajo: e.target.value as TeclaAtajo | '' })}
                >
                  <option value="">Sin atajo</option>
                  {TECLAS_ATAJO.map((tecla) => (
                    <option key={tecla} value={tecla}>
                      {tecla}
                    </option>
                  ))}
                </select>
                {teclaRechazada && (
                  <div className="invalid-feedback d-block" role="alert">
                    {errorDeTecla.mensaje}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="ws-ed-imagen-campo">
            <VistaPreviaDeImagen archivo={estado.imagen} urlGuardada={guardadaVigente} />
            <div className="ws-ed-pila">
              <label className="btn btn-outline-secondary mb-0">
                {hayImagen ? 'Cambiar imagen' : 'Subir imagen'}
                <input
                  type="file"
                  className="visually-hidden"
                  accept={ACEPTAR_IMAGEN}
                  aria-label="Imagen del artículo"
                  onChange={(e) => {
                    onElegirImagen(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
              </label>
              {hayImagen && (
                <button
                  type="button"
                  className="btn btn-link p-0 text-start"
                  onClick={() => {
                    if (estado.imagen !== null) onElegirImagen(null)
                    else alCambiar((previo) => ({ ...previo, quitarImagen: true }))
                  }}
                >
                  Quitar imagen
                </button>
              )}
              {errorDeImagen && (
                <div className="text-danger small" role="alert">
                  {errorDeImagen}
                </div>
              )}
            </div>
          </div>

          {!f.disponibleParaTodas && (
            <div className="ws-ed-empresas">
              {empresas.map((e) => (
                <div className="form-check" key={e.id}>
                  <input
                    id={`ed-empresa-${e.id}`}
                    type="checkbox"
                    className="form-check-input"
                    checked={f.idsEmpresas.includes(e.id)}
                    onChange={() => alternarEmpresa(e.id)}
                  />
                  <label className="form-check-label" htmlFor={`ed-empresa-${e.id}`}>
                    {e.razonSocial}
                    {e.nombreFantasia ? ` (${e.nombreFantasia})` : ''}
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>
      </fieldset>
    </div>
  )
}
