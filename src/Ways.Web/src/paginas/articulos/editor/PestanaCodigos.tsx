import type { ProveedorListado } from '../../../api/tipos'
import { LARGO_MAXIMO_CODIGO_PROVEEDOR } from '../codigosProveedor'
import { etiquetaDeProveedor, opcionesConValorActual } from '../helpers'
import { advertenciaDelCodigo, type EstadoDelEditor, type FilaDeCodigoProveedor } from './estadoDelEditor'

type Props = {
  estado: EstadoDelEditor
  alCambiar: (actualizar: (previo: EstadoDelEditor) => EstadoDelEditor) => void
  proveedores: ProveedorListado[]
}

function IconoDeQuitar() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  )
}

function repetidos(valores: readonly string[]): Set<string> {
  const vistos = new Set<string>()
  const repetidos = new Set<string>()
  for (const valor of valores) {
    if (valor === '') continue
    if (vistos.has(valor)) repetidos.add(valor)
    vistos.add(valor)
  }
  return repetidos
}

/** Códigos de barra y de proveedor: una fila vacía al final espera el próximo código; no hay "agregar". */
export function PestanaCodigos({ estado, alCambiar, proveedores }: Props) {
  const barras = estado.codigosBarra
  const filas = estado.codigosProveedor
  const barrasRepetidas = repetidos(barras.map((c) => c.trim()))
  const proveedoresRepetidos = repetidos(
    filas.map((f) => (f.idProveedor !== '' && f.codigo.trim() !== '' ? `${f.idProveedor}|${f.codigo.trim()}` : '')),
  )

  function cambiarBarra(indice: number, valor: string) {
    alCambiar((previo) => {
      const actuales = previo.codigosBarra
      if (indice >= actuales.length) return valor === '' ? previo : { ...previo, codigosBarra: [...actuales, valor] }
      // Vaciar el último código quita su fila: la vacía del final ya es la que espera el siguiente.
      if (valor === '' && indice === actuales.length - 1) return { ...previo, codigosBarra: actuales.slice(0, -1) }
      return { ...previo, codigosBarra: actuales.map((c, i) => (i === indice ? valor : c)) }
    })
  }

  function quitarBarra(indice: number) {
    alCambiar((previo) => ({ ...previo, codigosBarra: previo.codigosBarra.filter((_, i) => i !== indice) }))
  }

  function cambiarFila(indice: number, parche: Partial<FilaDeCodigoProveedor>) {
    alCambiar((previo) => {
      const actuales = previo.codigosProveedor
      if (indice >= actuales.length) {
        return { ...previo, codigosProveedor: [...actuales, { idProveedor: '', codigo: '', ...parche }] }
      }
      return { ...previo, codigosProveedor: actuales.map((f, i) => (i === indice ? { ...f, ...parche } : f)) }
    })
  }

  function quitarFila(indice: number) {
    alCambiar((previo) => ({ ...previo, codigosProveedor: previo.codigosProveedor.filter((_, i) => i !== indice) }))
  }

  return (
    <div className="ws-ed-dos-columnas ws-ed-alinear-arriba">
      <fieldset className="ws-ed-grupo">
        <legend>Códigos de barra</legend>
        <table className="table ws-ed-tabla-codigos align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">Código</th>
              <th scope="col" className="ws-ed-col-quitar" />
            </tr>
          </thead>
          <tbody>
            {[...barras, ''].map((codigo, indice) => {
              const lleno = indice < barras.length
              const limpio = codigo.trim()
              const advertencia = lleno ? advertenciaDelCodigo(codigo) : null
              const esRepetido = lleno && barrasRepetidas.has(limpio)
              return (
                <tr key={indice}>
                  <td>
                    <input
                      className="form-control form-control-sm"
                      aria-label="Código de barra"
                      placeholder={lleno ? undefined : 'Escanear o escribir'}
                      value={codigo}
                      onChange={(e) => cambiarBarra(indice, e.target.value)}
                    />
                    {esRepetido && (
                      <div className="text-danger small" role="alert">
                        Código repetido.
                      </div>
                    )}
                    {!esRepetido && advertencia !== null && <div className="text-warning small">{advertencia}</div>}
                  </td>
                  <td>
                    {lleno && (
                      <button type="button" className="ws-ed-icono" aria-label="Quitar código" onClick={() => quitarBarra(indice)}>
                        <IconoDeQuitar />
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </fieldset>

      <fieldset className="ws-ed-grupo">
        <legend>Códigos de proveedor</legend>
        <table className="table ws-ed-tabla-codigos align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">Proveedor</th>
              <th scope="col">Código</th>
              <th scope="col" className="ws-ed-col-quitar" />
            </tr>
          </thead>
          <tbody>
            {[...filas, { idProveedor: '' as const, codigo: '' }].map((fila, indice) => {
              const lleno = indice < filas.length
              const limpio = fila.codigo.trim()
              const incompleta = lleno && fila.idProveedor === '' && limpio !== ''
              const esRepetida = lleno && fila.idProveedor !== '' && limpio !== '' && proveedoresRepetidos.has(`${fila.idProveedor}|${limpio}`)
              return (
                <tr key={indice}>
                  <td>
                    <select
                      className="form-select form-select-sm"
                      aria-label="Proveedor"
                      value={fila.idProveedor}
                      onChange={(e) => cambiarFila(indice, { idProveedor: e.target.value === '' ? '' : Number(e.target.value) })}
                    >
                      {fila.idProveedor === '' && <option value="">Elegir…</option>}
                      {opcionesConValorActual(proveedores, fila.idProveedor).map((p) => (
                        <option key={p.id} value={p.id}>
                          {etiquetaDeProveedor(p)}
                        </option>
                      ))}
                    </select>
                    {incompleta && (
                      <div className="text-danger small" role="alert">
                        Elegí el proveedor.
                      </div>
                    )}
                  </td>
                  <td>
                    <input
                      className="form-control form-control-sm"
                      aria-label="Código del proveedor"
                      maxLength={LARGO_MAXIMO_CODIGO_PROVEEDOR}
                      placeholder={lleno ? undefined : 'Nuevo código'}
                      value={fila.codigo}
                      onChange={(e) => cambiarFila(indice, { codigo: e.target.value })}
                    />
                    {esRepetida && (
                      <div className="text-danger small" role="alert">
                        Código repetido.
                      </div>
                    )}
                  </td>
                  <td>
                    {lleno && (
                      <button type="button" className="ws-ed-icono" aria-label="Quitar código" onClick={() => quitarFila(indice)}>
                        <IconoDeQuitar />
                      </button>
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
