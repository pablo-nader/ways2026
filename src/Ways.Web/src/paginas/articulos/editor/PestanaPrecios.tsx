import type { AlicuotaIvaListado, CostoListaPor, ListaPrecioListado } from '../../../api/tipos'
import { COSTOS_LISTA_POR } from '../../../api/tipos'
import { CampoImporte } from '../../../componentes/CampoImporte'
import { formatearImporte } from '../../../formato/importes'
import { atributosDeCampoDecimal, parsearNumeroDecimal } from '../../../formato/numeros'
import { bultoSinUnidades, costoDeListaSinYConIva, porcentajeDeAlicuota } from '../costoNominal'
import type { Formulario } from '../FormularioArticulo'
import { ordenarListasParaTabla } from '../ordenDeListas'
import { descripcionDeLaDerivada, precioDeLaLista, type EstadoDelEditor } from './estadoDelEditor'
import { EtiquetaDeCampo, IconoDeFamilia } from './EtiquetaDeCampo'
import type { SugerenciaCalculada } from './sugerenciaDePrecio'

type Props = {
  estado: EstadoDelEditor
  alCambiar: (actualizar: (previo: EstadoDelEditor) => EstadoDelEditor) => void
  alicuotasIva: AlicuotaIvaListado[]
  listasPrecio: ListaPrecioListado[]
  /** Los campos compartidos y los precios vienen de la familia elegida. */
  deFamilia: boolean
  /** Con el desglose de la familia la composición del costo sigue siendo propia. */
  desglosa: boolean
  costoNominal: number | null
  /** `null`: sin costo, sin margen o sin el múltiplo de la empresa todavía. */
  sugerencia: SugerenciaCalculada | null
}

function textoDelMargen(sugerencia: SugerenciaCalculada): string {
  return `${String(sugerencia.margen).replace('.', ',')} % del ${sugerencia.origenDelMargen === 'grupo' ? 'grupo' : 'proveedor'}`
}

export function PestanaPrecios({ estado, alCambiar, alicuotasIva, listasPrecio, deFamilia, desglosa, costoNominal, sugerencia }: Props) {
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

  return (
    <div className="ws-ed-columna">
      <fieldset className="ws-ed-grupo">
        <legend>
          Costo
          {costoBloqueado && <IconoDeFamilia />}
        </legend>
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
          <div>
            <EtiquetaDeCampo htmlFor="ed-alicuota-iva" deFamilia={deFamilia}>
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
                  {a.nombre} ({a.porcentaje}%)
                </option>
              ))}
            </select>
          </div>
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
          <div>
            <EtiquetaDeCampo htmlFor="ed-costo-final">Final</EtiquetaDeCampo>
            <input id="ed-costo-final" className="form-control text-end fw-bold" readOnly value={costoNominal === null ? '—' : formatearImporte(costoNominal, { simbolo: true })} />
          </div>
        </div>
        {bultoSinDatos && (
          <div className="text-danger small" role="alert">
            Un costo por bulto necesita las unidades por bulto.
          </div>
        )}
      </fieldset>

      <fieldset className="ws-ed-grupo">
        <legend>
          Venta
          {deFamilia && <IconoDeFamilia />}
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
              <th scope="col" className="text-end ws-ed-col-precio">
                Precio
              </th>
            </tr>
          </thead>
          <tbody>
            {listas.map((lista) => {
              const derivada = lista.modo === 'Derivada'
              const precio = precioDeLaLista(lista, listas, estado.precios)
              return (
                <tr key={lista.id}>
                  <td>
                    <span className="fw-semibold">{lista.nombre}</span>
                    {lista.esDefault && <span className="badge ws-ed-insignia ms-2">Default</span>}
                    {derivada && <span className="text-body-secondary small ms-2">{descripcionDeLaDerivada(lista, listas)}</span>}
                  </td>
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
                </tr>
              )
            })}
          </tbody>
        </table>
      </fieldset>
    </div>
  )
}
