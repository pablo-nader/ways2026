import { Fragment, useState } from 'react'
import type { AlicuotaIvaListado, CostoListaPor, ListaPrecioListado } from '../../../api/tipos'
import { COSTOS_LISTA_POR } from '../../../api/tipos'
import { CampoImporte } from '../../../componentes/CampoImporte'
import { formatearImporte } from '../../../formato/importes'
import { atributosDeCampoDecimal, parsearNumeroDecimal } from '../../../formato/numeros'
import { bultoSinUnidades, costoDeListaSinYConIva, porcentajeDeAlicuota } from '../costoNominal'
import type { Formulario } from '../FormularioArticulo'
import { ordenarListasParaTabla } from '../ordenDeListas'
import { descripcionDeLaDerivada, precioDeLaLista, type EstadoDelEditor } from './estadoDelEditor'
import type { PreciosVigentes } from './edicionDelEditor'
import { etiquetaDeAlicuota } from '../helpers'
import { EtiquetaDeCampo, IconoDeFamilia } from './EtiquetaDeCampo'
import { HistorialDeLista } from './HistorialDeLista'
import type { SugerenciaCalculada } from './sugerenciaDePrecio'

type Props = {
  estado: EstadoDelEditor
  alCambiar: (actualizar: (previo: EstadoDelEditor) => EstadoDelEditor) => void
  alicuotasIva: AlicuotaIvaListado[]
  listasPrecio: ListaPrecioListado[]
  /** Los campos compartidos y los precios vienen de la familia elegida. */
  deFamilia: boolean
  /** Lo compartido lleva el eslabón de la familia, sin que eso lo bloquee. Por defecto, lo bloqueado. */
  marcaDeFamilia?: boolean
  /** Con el desglose de la familia la composición del costo sigue siendo propia. */
  desglosa: boolean
  costoNominal: number | null
  /** `null`: sin costo, sin margen o sin el múltiplo de la empresa todavía. */
  sugerencia: SugerenciaCalculada | null
  /** El artículo es compuesto: su costo es el total de la receta y acá no se carga. */
  compuesto?: boolean
  /** Solo en la edición: el precio vigente de cada lista, contra el que se compara el precio nuevo, y el historial de cada lista. */
  edicion?: { idArticulo: number; vigentes: PreciosVigentes; recarga: number }
}

function IconoDeHistorial() {
  return (
    <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </svg>
  )
}

function textoDelMargen(sugerencia: SugerenciaCalculada): string {
  return `${String(sugerencia.margen).replace('.', ',')} % del ${sugerencia.origenDelMargen === 'grupo' ? 'grupo' : 'proveedor'}`
}

export function PestanaPrecios({ estado, alCambiar, alicuotasIva, listasPrecio, deFamilia, marcaDeFamilia = deFamilia, desglosa, costoNominal, sugerencia, compuesto = false, edicion }: Props) {
  const [historialAbierto, setHistorialAbierto] = useState<number | null>(null)
  const f = estado.formulario
  const costoBloqueado = deFamilia && !desglosa
  const porcentajeIva = porcentajeDeAlicuota(alicuotasIva, f.idAlicuotaIva)
  const costoDeLista = costoDeListaSinYConIva(f.costoLista === '' ? null : Number(f.costoLista), f.costoListaIncluyeIva, porcentajeIva)
  const bultoSinDatos = bultoSinUnidades(f.costoListaPor, parsearNumeroDecimal(f.unidadesPorBulto))
  const listas = ordenarListasParaTabla(listasPrecio.filter((l) => l.activo))
  const listaPorDefecto = listas.find((l) => l.esDefault && l.modo === 'Fija')

  function cambiar(parche: Partial<Formulario>) {
    alCambiar((previo) => ({ ...previo, formulario: { ...previo.formulario, ...parche } }))
  }

  // El campo que se tipeó pasa a ser la fuente del costo de lista; el otro se deriva. `CampoImporte` también emite al perder el
  // foco, y eso en el campo derivado repite su propio valor: no debe volverlo la fuente.
  function cargarCosto(n: number | null, incluyeIva: boolean, mostrado: number | null) {
    if (n === mostrado) return
    cambiar({ costoLista: n === null ? '' : String(n), costoListaIncluyeIva: incluyeIva })
  }

  function cambiarPrecio(idLista: number, precio: number | null) {
    alCambiar((previo) => ({ ...previo, precios: { ...previo.precios, [idLista]: precio } }))
  }

  function programar(idLista: number, parche: { activo?: boolean; desde?: string }) {
    alCambiar((previo) => ({
      ...previo,
      programados: { ...previo.programados, [idLista]: { activo: false, desde: '', ...previo.programados?.[idLista], ...parche } },
    }))
  }

  function cancelarProgramado(idLista: number, cancelar: boolean) {
    alCambiar((previo) => {
      const sin = (previo.cancelarProgramados ?? []).filter((id) => id !== idLista)
      return { ...previo, cancelarProgramados: cancelar ? [...sin, idLista] : sin }
    })
  }

  // Los precios con los que se calculan las derivadas: el nuevo tipeado y, sin él, el vigente.
  const vigentes = edicion?.vigentes ?? {}
  const preciosEfectivos: Record<number, number | null> = { ...vigentes }
  for (const [id, precio] of Object.entries(estado.precios)) if (precio !== null) preciosEfectivos[Number(id)] = precio
  const columnas = edicion === undefined ? 2 : 5

  const campoDeIva = (
    <div>
      <EtiquetaDeCampo htmlFor="ed-alicuota-iva" deFamilia={marcaDeFamilia}>
        IVA
      </EtiquetaDeCampo>
      <select
        id="ed-alicuota-iva"
        className="form-select"
        value={f.idAlicuotaIva}
        disabled={deFamilia}
        required
        onChange={(e) => cambiar({ idAlicuotaIva: e.target.value === '' ? '' : Number(e.target.value) })}
      >
        <option value="" disabled>
          Elegir…
        </option>
        {alicuotasIva.map((a) => (
          <option key={a.id} value={a.id}>
            {etiquetaDeAlicuota(a)}
          </option>
        ))}
      </select>
    </div>
  )
  const campoFinal = (
    <div>
      <EtiquetaDeCampo htmlFor="ed-costo-final">Final</EtiquetaDeCampo>
      <input id="ed-costo-final" className="form-control text-end fw-bold" readOnly value={costoNominal === null ? '—' : formatearImporte(costoNominal, { simbolo: true })} />
    </div>
  )

  return (
    <div className="ws-ed-columna">
      <fieldset className="ws-ed-grupo">
        <legend>
          Costo
          {marcaDeFamilia && !desglosa && <IconoDeFamilia />}
        </legend>
        {compuesto ? (
          <div className="ws-ed-rejilla ws-ed-rejilla-2 ws-comp-costo-fijo">
            {campoDeIva}
            {campoFinal}
          </div>
        ) : (
        <div className="ws-ed-rejilla ws-ed-rejilla-7">
          <div>
            <EtiquetaDeCampo htmlFor="ed-costo-por">Por</EtiquetaDeCampo>
            <select
              id="ed-costo-por"
              className="form-select"
              value={f.costoListaPor}
              disabled={costoBloqueado}
              onChange={(e) => cambiar({ costoListaPor: e.target.value as CostoListaPor })}
            >
              {COSTOS_LISTA_POR.map((c) => (
                <option key={c.valor} value={c.valor}>
                  {c.etiqueta}
                </option>
              ))}
            </select>
          </div>
          <div>
            <EtiquetaDeCampo htmlFor="ed-costo-sin-iva">Sin IVA</EtiquetaDeCampo>
            <CampoImporte
              id="ed-costo-sin-iva"
              className="form-control"
              valor={costoDeLista.sinIva}
              disabled={costoBloqueado}
              onChange={(n) => cargarCosto(n, false, costoDeLista.sinIva)}
            />
          </div>
          {campoDeIva}
          <div>
            <EtiquetaDeCampo htmlFor="ed-costo-con-iva">Con IVA</EtiquetaDeCampo>
            <CampoImporte
              id="ed-costo-con-iva"
              className="form-control"
              valor={costoDeLista.conIva}
              disabled={costoBloqueado}
              onChange={(n) => cargarCosto(n, true, costoDeLista.conIva)}
            />
          </div>
          <div>
            <EtiquetaDeCampo htmlFor="ed-impuesto-interno">Imp. Int.</EtiquetaDeCampo>
            <input
              id="ed-impuesto-interno"
              {...atributosDeCampoDecimal({ decimales: 2 })}
              className="form-control text-end"
              value={f.impuestoInterno}
              disabled={costoBloqueado}
              onChange={(e) => cambiar({ impuestoInterno: e.target.value })}
            />
          </div>
          <div>
            <EtiquetaDeCampo htmlFor="ed-descuento">Descuento (%)</EtiquetaDeCampo>
            <input
              id="ed-descuento"
              {...atributosDeCampoDecimal({ decimales: 2 })}
              className="form-control text-end"
              value={f.descuentoProveedor}
              disabled={costoBloqueado}
              onChange={(e) => cambiar({ descuentoProveedor: e.target.value })}
            />
          </div>
          {campoFinal}
        </div>
        )}
        {bultoSinDatos && !compuesto && (
          <div className="text-danger small" role="alert">
            Un costo por bulto necesita las unidades por bulto.
          </div>
        )}
      </fieldset>

      <fieldset className="ws-ed-grupo">
        <legend>
          Venta
          {marcaDeFamilia && <IconoDeFamilia />}
        </legend>
        {sugerencia !== null && (
          <div className="ws-ed-sugerencia">
            <div>
              <span className="ws-ed-sugerencia-rotulo">Sugerido</span>
              <span className="ws-ed-sugerencia-principal">{formatearImporte(sugerencia.sugerido, { simbolo: true })}</span>
            </div>
            <div>
              <span className="ws-ed-sugerencia-rotulo">Exacto</span>
              <span>{formatearImporte(sugerencia.exacto, { simbolo: true })}</span>
            </div>
            <div>
              <span className="ws-ed-sugerencia-rotulo">Margen</span>
              <span>{textoDelMargen(sugerencia)}</span>
            </div>
            <div>
              <span className="ws-ed-sugerencia-rotulo">Redondeo</span>
              <span>{sugerencia.multiplo > 0 ? `Hacia arriba, a ${formatearImporte(sugerencia.multiplo, { simbolo: true, decimales: sugerencia.multiplo % 1 === 0 ? 0 : 2 })}` : 'Sin redondeo'}</span>
            </div>
            <button
              type="button"
              className="btn btn-outline-secondary ms-auto"
              disabled={deFamilia || listaPorDefecto === undefined}
              onClick={() => listaPorDefecto !== undefined && cambiarPrecio(listaPorDefecto.id, sugerencia.sugerido)}
            >
              Usar en {listaPorDefecto?.nombre ?? 'Minorista'}
            </button>
          </div>
        )}
        <table className="table ws-ed-tabla-listas align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">Lista</th>
              {edicion !== undefined && (
                <th scope="col" className="text-end ws-ed-col-precio">
                  Precio vigente
                </th>
              )}
              <th scope="col" className="text-end ws-ed-col-precio">
                {edicion === undefined ? 'Precio' : 'Precio nuevo'}
              </th>
              {edicion !== undefined && (
                <>
                  <th scope="col" className="ws-ed-col-programar" />
                  <th scope="col" className="ws-ed-col-quitar" />
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {listas.map((lista) => {
              const derivada = lista.modo === 'Derivada'
              const precio = precioDeLaLista(lista, listas, preciosEfectivos)
              const programado = estado.programados?.[lista.id]
              const abierto = historialAbierto === lista.id
              return (
                <Fragment key={lista.id}>
                  <tr>
                    <td>
                      <span className="fw-semibold">{lista.nombre}</span>
                      {lista.esDefault && <span className="badge ws-ed-insignia ms-2">Default</span>}
                      {derivada && <span className="text-body-secondary small ms-2">{descripcionDeLaDerivada(lista, listas)}</span>}
                    </td>
                    {edicion !== undefined && (
                      <td className="text-end text-body-secondary">
                        {derivada
                          ? precioDeLaLista(lista, listas, vigentes) === null
                            ? '—'
                            : formatearImporte(precioDeLaLista(lista, listas, vigentes), { simbolo: true })
                          : vigentes[lista.id] == null
                            ? '—'
                            : formatearImporte(vigentes[lista.id], { simbolo: true })}
                      </td>
                    )}
                    <td className="text-end">
                      {derivada ? (
                        <span className="fw-semibold">{precio === null ? '—' : formatearImporte(precio, { simbolo: true })}</span>
                      ) : (
                        <CampoImporte
                          className="form-control form-control-sm text-end fw-semibold"
                          aria-label={`Precio ${lista.nombre}`}
                          valor={estado.precios[lista.id] ?? null}
                          disabled={deFamilia}
                          onChange={(n) => cambiarPrecio(lista.id, n)}
                        />
                      )}
                    </td>
                    {edicion !== undefined && (
                      <>
                        <td>
                          {!derivada && (
                            <span className="ws-ed-programar">
                              <span className="form-check mb-0">
                                <input
                                  id={`ed-programar-${lista.id}`}
                                  type="checkbox"
                                  className="form-check-input"
                                  checked={programado?.activo === true}
                                  onChange={(e) => programar(lista.id, { activo: e.target.checked })}
                                />
                                <label className="form-check-label" htmlFor={`ed-programar-${lista.id}`}>
                                  Programar
                                </label>
                              </span>
                              {programado?.activo === true && (
                                <input
                                  type="datetime-local"
                                  className="form-control form-control-sm"
                                  aria-label={`Vigente desde ${lista.nombre}`}
                                  value={programado.desde}
                                  onChange={(e) => programar(lista.id, { desde: e.target.value })}
                                />
                              )}
                            </span>
                          )}
                        </td>
                        <td className="text-end">
                          {!derivada && (
                            <button
                              type="button"
                              className={`ws-ed-icono${abierto ? ' ws-ed-icono-activo' : ''}`}
                              aria-label={`Historial de ${lista.nombre}`}
                              aria-expanded={abierto}
                              onClick={() => setHistorialAbierto(abierto ? null : lista.id)}
                            >
                              <IconoDeHistorial />
                            </button>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                  {edicion !== undefined && abierto && (
                    <tr>
                      <td colSpan={columnas}>
                        <HistorialDeLista
                          idArticulo={edicion.idArticulo}
                          idLista={lista.id}
                          recarga={edicion.recarga}
                          cancelado={(estado.cancelarProgramados ?? []).includes(lista.id)}
                          onCancelar={() => cancelarProgramado(lista.id, true)}
                          onDeshacer={() => cancelarProgramado(lista.id, false)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </fieldset>
    </div>
  )
}
