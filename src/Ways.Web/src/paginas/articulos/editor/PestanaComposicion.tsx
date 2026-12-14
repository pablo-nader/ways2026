import { useMemo, useState } from 'react'
import type { CandidatoAComponente } from '../../../api/composicion'
import { BotonIcono, Icono } from '../../../componentes/BotonIcono'
import { Cargando } from '../../../componentes/Cargando'
import { EncabezadoOrdenable } from '../../../componentes/grilla/EncabezadoOrdenable'
import { ordenarFilas, siguienteOrden, type EstadoDeOrden } from '../../../componentes/grilla/ordenamiento'
import { formatearImporte } from '../../../formato/importes'
import { atributosDeCampoDecimal } from '../../../formato/numeros'
import { BuscadorDeComponentes } from '../composicion/BuscadorDeComponentes'
import {
  alcanzaDeFila,
  alcanzaTotal,
  cantidadDeFila,
  COLUMNAS_DE_LA_RECETA,
  costoDeFila,
  costoTotal,
  costoUnitarioDeFila,
  filaDeCandidato,
  filaDeConceptoNuevo,
  formatearCantidad,
  LARGO_MAXIMO_DE_CONCEPTO,
  nombreDeConceptoValido,
  unidadCorta,
  type FilaDeReceta,
} from '../composicion/modeloDeComposicion'
import type { ComposicionDelEditor } from '../composicion/useComposicion'

type Props = {
  composicion: ComposicionDelEditor
  buscarCandidatos: (texto: string) => Promise<CandidatoAComponente[]>
  /** `false`: el artículo no puede pasar a ser compuesto (apagarlo siempre se puede). */
  puedeActivar?: boolean
  /** Por qué la receta no se puede guardar; `null` si nada lo impide. */
  motivo?: string | null
  /** Quien no administra el catálogo solo mira la receta. */
  soloLectura?: boolean
  /** Hay una escritura en curso. */
  bloqueado: boolean
}

const COLUMNAS: { clave: string; titulo: string; numerica: boolean }[] = [
  { clave: 'componente', titulo: 'Componente', numerica: false },
  { clave: 'cantidad', titulo: 'Cantidad', numerica: true },
  { clave: 'costoUnitario', titulo: 'Costo unitario', numerica: true },
  { clave: 'costo', titulo: 'Costo', numerica: true },
  { clave: 'stock', titulo: 'Stock', numerica: true },
  { clave: 'alcanza', titulo: 'Alcanza para', numerica: true },
]

function texto(valor: number | null): string {
  return valor === null ? '—' : String(valor)
}

export function PestanaComposicion({ composicion, buscarCandidatos, puedeActivar = true, motivo = null, soloLectura = false, bloqueado }: Props) {
  const { borrador, editar } = composicion
  const { filas } = borrador
  const [orden, setOrden] = useState<EstadoDeOrden>(null)

  // El orden se recalcula al elegirlo o al agregar o quitar renglones, no al tipear: la fila que se edita no salta.
  const renglones = filas.map((f) => f.clave).join('|')
  const claves = useMemo(
    () => ordenarFilas(filas, COLUMNAS_DE_LA_RECETA, orden).map((f) => f.clave),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orden, renglones],
  )
  const ordenadas = claves.flatMap((clave) => filas.find((f) => f.clave === clave) ?? [])
  const agregados = new Set(filas.flatMap((f) => (f.tipo === 'componente' ? [f.idArticulo] : [])))
  const alcanza = alcanzaTotal(filas)
  // El número de cada concepto es el de su orden de carga, así no cambia al ordenar la tabla.
  const numeroDeConcepto = new Map(filas.filter((f) => f.tipo === 'concepto').map((f, indice) => [f.clave, indice + 1]))

  if (composicion.carga === 'cargando') return <Cargando texto="Cargando composición…" />

  if (composicion.carga === 'error') {
    return (
      <div className="ws-ed-columna">
        <div className="alert alert-danger mb-0" role="alert">
          {composicion.errorDeCarga}
        </div>
        <div>
          <button type="button" className="btn btn-outline-secondary" onClick={composicion.reintentar}>
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  function cambiarFila(clave: string, parche: { cantidad?: string; nombre?: string; costoUnitario?: string }) {
    editar((previo) => ({
      ...previo,
      filas: previo.filas.map((f) => (f.clave === clave ? ({ ...f, ...parche } as FilaDeReceta) : f)),
    }))
  }

  function quitar(clave: string) {
    editar((previo) => ({ ...previo, filas: previo.filas.filter((f) => f.clave !== clave) }))
  }

  function agregarConcepto() {
    const fila = filaDeConceptoNuevo(composicion.nuevaClaveDeConcepto())
    setOrden(null)
    editar((previo) => ({ ...previo, filas: [...previo.filas, fila] }))
  }

  return (
    <div className="ws-ed-columna">
      {composicion.errorDeGuardado && (
        <div className="alert alert-danger mb-0" role="alert">
          {composicion.errorDeGuardado}
        </div>
      )}
      {motivo !== null && (
        <div className="alert alert-danger mb-0" role="alert">
          {motivo}
        </div>
      )}

      <div className="form-check form-switch">
        <input
          id="ed-compuesto"
          type="checkbox"
          role="switch"
          className="form-check-input"
          checked={borrador.compuesto}
          disabled={soloLectura || (!puedeActivar && !borrador.compuesto)}
          onChange={(e) => {
            const compuesto = e.target.checked
            editar((previo) => ({ ...previo, compuesto }))
          }}
        />
        <label className="form-check-label" htmlFor="ed-compuesto">
          Artículo compuesto
        </label>
      </div>

      {borrador.compuesto && (
        <>
          {!soloLectura && (
            <div className="ws-comp-agregar">
              <BuscadorDeComponentes
                buscar={buscarCandidatos}
                agregados={agregados}
                bloqueado={bloqueado}
                alAgregar={(candidato) => editar((previo) => ({ ...previo, filas: [...previo.filas, filaDeCandidato(candidato)] }))}
              />
              <button type="button" className="btn btn-outline-secondary d-inline-flex align-items-center gap-2" onClick={agregarConcepto}>
                <Icono icono="agregar" />
                Agregar concepto
              </button>
            </div>
          )}

          <div className="table-responsive">
            <table className="table align-middle mb-0 ws-comp-tabla">
              <thead>
                <tr>
                  {COLUMNAS.map((c) => (
                    <EncabezadoOrdenable
                      key={c.clave}
                      columna={c.clave}
                      orden={orden}
                      onAlternar={(columna) => setOrden((actual) => siguienteOrden(actual, columna))}
                      className={c.numerica ? 'text-end' : undefined}
                    >
                      {c.titulo}
                    </EncabezadoOrdenable>
                  ))}
                  <th scope="col">
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {ordenadas.map((fila) => {
                  const nombre = fila.nombre.trim() || `concepto ${numeroDeConcepto.get(fila.clave)}`
                  const alcanzaDeEsta = alcanzaDeFila(fila)
                  return (
                    <tr key={fila.clave}>
                      <td>
                        {fila.tipo === 'componente' || soloLectura ? (
                          fila.nombre
                        ) : (
                          <input
                            className={`form-control form-control-sm ws-comp-nombre${nombreDeConceptoValido(fila.nombre) ? '' : ' is-invalid'}`}
                            aria-label={`Concepto ${numeroDeConcepto.get(fila.clave)}`}
                            aria-invalid={!nombreDeConceptoValido(fila.nombre) || undefined}
                            placeholder="Concepto"
                            maxLength={LARGO_MAXIMO_DE_CONCEPTO}
                            value={fila.nombre}
                            onChange={(e) => cambiarFila(fila.clave, { nombre: e.target.value })}
                          />
                        )}
                      </td>
                      <td className="text-end">
                        <span className="ws-comp-cantidad">
                          <input
                            {...atributosDeCampoDecimal({ decimales: fila.tipo === 'componente' && fila.unidadVenta !== 'Peso' ? 0 : 3 })}
                            className={`form-control form-control-sm text-end${cantidadDeFila(fila) === null ? ' is-invalid' : ''}`}
                            aria-label={`Cantidad de ${nombre}`}
                            aria-invalid={cantidadDeFila(fila) === null || undefined}
                            value={fila.cantidad}
                            disabled={soloLectura}
                            onChange={(e) => cambiarFila(fila.clave, { cantidad: e.target.value })}
                          />
                          <span className="ws-comp-unidad">{fila.tipo === 'componente' ? unidadCorta(fila.unidadVenta) : ''}</span>
                        </span>
                      </td>
                      <td className="text-end">
                        {fila.tipo === 'componente' || soloLectura ? (
                          formatearImporte(costoUnitarioDeFila(fila), { simbolo: true })
                        ) : (
                          <input
                            {...atributosDeCampoDecimal({ decimales: 2 })}
                            className={`form-control form-control-sm text-end ws-comp-costo${costoUnitarioDeFila(fila) === null ? ' is-invalid' : ''}`}
                            aria-label={`Costo unitario de ${nombre}`}
                            aria-invalid={costoUnitarioDeFila(fila) === null || undefined}
                            value={fila.costoUnitario}
                            onChange={(e) => cambiarFila(fila.clave, { costoUnitario: e.target.value })}
                          />
                        )}
                      </td>
                      <td className="text-end">{formatearImporte(costoDeFila(fila), { simbolo: true })}</td>
                      <td className="text-end">
                        {fila.tipo === 'componente' && fila.stock !== null
                          ? `${formatearCantidad(fila.stock, fila.unidadVenta)} ${unidadCorta(fila.unidadVenta)}`
                          : '—'}
                      </td>
                      <td className="text-end">
                        {alcanzaDeEsta !== null && alcanzaDeEsta === alcanza ? (
                          <span className="ws-ed-pildora ws-ed-pildora-aviso">{alcanzaDeEsta}</span>
                        ) : (
                          texto(alcanzaDeEsta)
                        )}
                      </td>
                      <td className="text-end">
                        {!soloLectura && (
                          <BotonIcono icono="eliminar" etiqueta={`Quitar ${nombre}`} title="Quitar" onClick={() => quitar(fila.clave)} />
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr className="fw-bold">
                  <td>Total</td>
                  <td />
                  <td />
                  <td className="text-end">{formatearImporte(costoTotal(filas), { simbolo: true })}</td>
                  <td />
                  <td className="text-end">{texto(alcanza)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
