import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  clienteDeArticulos,
  esColumnaOrdenableDeArticulos,
  filtrosDeGrillaDeArticulosVacios,
  rutaDeExportacionDeArticulos,
  type OrdenDeGrillaDeArticulos,
} from '../../api/articulos'
import { ErrorApi } from '../../api/cliente'
import type {
  FamiliaListado,
  FilaDeGrillaDeArticulos,
  FiltroDeStockDeGrilla,
  FiltrosDeGrillaDeArticulos,
  OfertaVigenteDeGrilla,
  PaginaDeGrillaDeArticulos,
  ProveedorListado,
} from '../../api/tipos'
import { Cargando } from '../../componentes/Cargando'
import { EncabezadoOrdenable } from '../../componentes/grilla'
import { siguienteOrden } from '../../componentes/grilla/ordenamiento'
import { formatearImporte } from '../../formato/importes'
import { etiquetaDeProveedor } from './helpers'
import { BotonIcono, EnlaceIcono } from '../../componentes/BotonIcono'
import { pluralizar } from '../../formato/pluralizar'
import { ConGlobo } from '../tesoreria/ConGlobo'
import '../../estilos/grilla-articulos.css'

const DEMORA_DEBOUNCE_MS = 300
const TAMANIOS_DE_PAGINA = [25, 50, 100]

/** Una columna de datos: una sola fila de la tabla, con el ancho fijo que reparte el `colgroup` (Nombre toma el resto). */
type ColumnaDeGrilla = { clave: string; titulo: string; ancho?: string; numerica?: boolean }

const COLUMNAS: readonly ColumnaDeGrilla[] = [
  { clave: 'codigo', titulo: 'Código', ancho: '146px' },
  { clave: 'nombre', titulo: 'Nombre' },
  { clave: 'familia', titulo: 'Familia', ancho: '13%' },
  { clave: 'proveedor', titulo: 'Proveedor', ancho: '12%' },
  { clave: 'costo', titulo: 'Costo', ancho: '115px', numerica: true },
  { clave: 'precio', titulo: 'Precio', ancho: '120px', numerica: true },
  { clave: 'stock', titulo: 'Stock', ancho: '120px', numerica: true },
  { clave: 'estado', titulo: 'Estado', ancho: '115px' },
]

const ESTILO_NUMERICO = { fontVariantNumeric: 'tabular-nums' } as const
const ALTO_DE_FILA = 40

type BorradorDeTexto = Pick<FiltrosDeGrillaDeArticulos, 'codigo' | 'nombre'>

function borradorVacio(): BorradorDeTexto {
  return { codigo: '', nombre: '' }
}

function formatearPrecio(valor: number | null): string {
  return formatearImporte(valor, { simbolo: true })
}

/** Entero sin decimales, con fracción siempre 3 decimales; "." de miles y "," decimal sin depender de ICU. */
function formatearCantidad(valor: number): string {
  const [parteEntera, decimales] = Math.abs(valor).toFixed(Number.isInteger(valor) ? 0 : 3).split('.')
  const miles = parteEntera.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${valor < 0 ? '-' : ''}${miles}${decimales ? `,${decimales}` : ''}`
}

/** El stock de un compuesto: cuántos se arman, con "Alcanza para N" en el globo y como nombre accesible. */
function AlcanzaDeCompuesto({ alcanza }: { alcanza: number }) {
  const id = useId()
  const cantidad = formatearCantidad(alcanza)
  const texto = `Alcanza para ${cantidad}`
  return (
    <ConGlobo id={id} globo={texto}>
      {/* Sin aria-describedby: el nombre accesible ya es el texto del globo. */}
      {() => (
        <button type="button" className="ws-grilla-articulos__alcanza">
          <span aria-hidden="true">~{cantidad}</span>
          <span className="visually-hidden">{texto}</span>
        </button>
      )}
    </ConGlobo>
  )
}

function CeldaDeStock({ fila }: { fila: FilaDeGrillaDeArticulos }) {
  if (fila.esCompuesto) {
    return (
      <td className="text-end text-nowrap text-body-secondary" style={ESTILO_NUMERICO}>
        {typeof fila.alcanzaPara === 'number' ? <AlcanzaDeCompuesto alcanza={fila.alcanzaPara} /> : '—'}
      </td>
    )
  }
  return (
    <td
      className={`text-end text-nowrap${fila.stock < 0 ? ' text-danger fw-semibold' : fila.stock === 0 ? ' text-body-secondary' : ''}`}
      style={ESTILO_NUMERICO}
    >
      {formatearCantidad(fila.stock)}
    </td>
  )
}

/** Modo de selección de la grilla: columna de casillas al principio y sin la columna de acciones (Editar/Baja). */
export type SeleccionDeGrilla = {
  ids: ReadonlySet<number>
  onAlternar: (fila: FilaDeGrillaDeArticulos) => void
  /** `marcar` es el estado al que el usuario quiere llevar a TODA la página visible. */
  onAlternarPagina: (filas: readonly FilaDeGrillaDeArticulos[], marcar: boolean) => void
}

type Props = {
  /** Ya ordenados por `ordenarProveedoresPorEtiqueta` — la grilla no reordena, solo lista. */
  proveedores: ProveedorListado[]
  /** Mismo flag que gobierna el modal en `Articulos.tsx` (guardando/eliminando/escrituras
   * hijas en vuelo): mientras es `true`, Editar/Baja quedan inertes en toda fila. */
  ocupado?: boolean
  /** El padre pide un refresco (post guardado/baja) incrementando este contador — la grilla
   * refetchea con los MISMOS `filtros`/página en curso, nunca los resetea. */
  pedidoDeRefresco?: number
  /** `disparador` es el botón que se pulsó, capturado en su `onClick`: no depende de que el navegador lo enfoque. */
  onEliminar?: (fila: FilaDeGrillaDeArticulos, disparador: HTMLElement) => void
  /** Reactiva una fila inactiva, sin confirmación. */
  onReactivar?: (fila: FilaDeGrillaDeArticulos, disparador: HTMLElement) => void
  /** Las familias vivas; las carga el padre. El filtro ofrece solo las que tienen artículos. Sin ellas el filtro queda con "Todas" y "Sin familia". */
  familias?: readonly FamiliaListado[]
  /** Avisa la ruta de exportación a Excel de lo que la grilla muestra (mismos filtros y orden, sin paginar) cada vez
   * que cambian. Solo la pide quien muestra un botón Exportar. */
  onRutaDeExportacion?: (ruta: string) => void
  /** Con selección, la grilla no muestra Editar/Baja: `onEliminar` no se usa. */
  seleccion?: SeleccionDeGrilla
  /** Deja solo los artículos con oferta vigente para ese punto de venta y lista (filtro del servidor). */
  ofertaVigente?: OfertaVigenteDeGrilla | null
}

/**
 * Grilla de artículos con filtros por columna y paginación real (feat: articulos-grilla-web) —
 * reemplaza la búsqueda libre + primera página fija de 25 que tenía `Articulos.tsx`. Dueña de su
 * propio fetch/filtros/página: el padre no conoce si un refresco de VISTA (`pedidoDeRefresco`)
 * tuvo éxito — un fallo ahí es un error de esta grilla, no del guardado/baja que ya se
 * confirmó del lado del padre (react-async-state regla 6: un guardado comprometido nunca se
 * reporta como fallido; acá el guardado y el refresco de la grilla son dos fuentes de error
 * completamente separadas, cada una con su propio banner — regla 14).
 */
export function GrillaDeArticulos({
  proveedores,
  familias = [],
  ocupado = false,
  pedidoDeRefresco = 0,
  onEliminar,
  onReactivar,
  onRutaDeExportacion,
  seleccion,
  ofertaVigente = null,
}: Props) {
  const [filtros, setFiltros] = useState<FiltrosDeGrillaDeArticulos>(() => ({ ...filtrosDeGrillaDeArticulosVacios(), ofertaVigente }))
  const idPuntoVentaDeOferta = ofertaVigente?.idPuntoVenta ?? null
  const idListaDeOferta = ofertaVigente?.idListaPrecio ?? null
  const esPrimerRenderDeOfertaRef = useRef(true)
  // El orden es del servidor (esta grilla pagina en el servidor: ordenar solo la página cargada
  // mentiría); `null` = orden de siempre (nombre ascendente), al que "Limpiar" vuelve.
  const [orden, setOrden] = useState<OrdenDeGrillaDeArticulos>(null)
  const [borrador, setBorrador] = useState<BorradorDeTexto>(borradorVacio())
  const [pagina, setPagina] = useState<PaginaDeGrillaDeArticulos | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')

  const borradorRef = useRef(borrador)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Generación: cada cambio de filtro puede solapar al fetch anterior — sin esto, una respuesta
  // que llega tarde pisa el estado con datos de un filtro que el usuario ya cambió.
  const generacionRef = useRef(0)
  const cargaInicialHechaRef = useRef(false)
  const esPrimerRenderDeRefrescoRef = useRef(true)

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [])

  useEffect(() => {
    onRutaDeExportacion?.(rutaDeExportacionDeArticulos(filtros, orden))
  }, [filtros, orden, onRutaDeExportacion])

  const cargar = useCallback(() => {
    const generacion = (generacionRef.current += 1)
    let seProgramoClamp = false
    setCargando(true)
    setError('')
    clienteDeArticulos
      .grilla(filtros, orden)
      .then((p) => {
        if (generacionRef.current !== generacion) return
        // Una Baja puede vaciar la última página en curso — incluso hasta `total === 0`, si era el
        // único artículo restante — dejando la página pedida fuera de rango: se pide la última
        // página válida en vez de mostrar "No hay artículos…" con una paginación inconsistente
        // ("Página 2 de 1"). El clamp es autolimitante: la página 1 nunca supera
        // `ultimaPaginaValida` (mínimo 1), así que no hay reintento infinito.
        const ultimaPaginaValida = Math.max(1, Math.ceil(p.total / p.tamanio))
        if (p.pagina > ultimaPaginaValida) {
          seProgramoClamp = true
          setFiltros((prev) => (prev.pagina === ultimaPaginaValida ? prev : { ...prev, pagina: ultimaPaginaValida }))
          return
        }
        setPagina(p)
      })
      .catch((e) => {
        if (generacionRef.current !== generacion) return
        setError(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los artículos.')
      })
      .finally(() => {
        if (generacionRef.current !== generacion) return
        // Si se programó el refetch correctivo del clamp, la grilla sigue "cargando" hasta que esa
        // segunda respuesta llegue — apagarlo acá dejaría la página vieja renderizada sin dimming.
        if (!seProgramoClamp) setCargando(false)
        cargaInicialHechaRef.current = true
      })
  }, [filtros, orden])

  useEffect(() => {
    cargar()
  }, [cargar])

  // Refresco pedido por el padre tras guardar/dar de baja: el efecto de arriba ya cubrió el mount
  // y cualquier cambio de `filtros` — este solo reacciona a bumps POSTERIORES de
  // `pedidoDeRefresco`, con los mismos `filtros` en curso (no los toca).
  useEffect(() => {
    if (esPrimerRenderDeRefrescoRef.current) {
      esPrimerRenderDeRefrescoRef.current = false
      return
    }
    cargar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pedidoDeRefresco])

  // Prender, apagar o cambiar el contexto de oferta es otro conjunto de artículos: vuelve a la página 1 y conserva el resto.
  useEffect(() => {
    if (esPrimerRenderDeOfertaRef.current) {
      esPrimerRenderDeOfertaRef.current = false
      return
    }
    const siguiente = idPuntoVentaDeOferta === null || idListaDeOferta === null ? null : { idPuntoVenta: idPuntoVentaDeOferta, idListaPrecio: idListaDeOferta }
    setFiltros((prev) => ({ ...prev, ofertaVigente: siguiente, pagina: 1 }))
  }, [idPuntoVentaDeOferta, idListaDeOferta])

  function programarCambioDeTexto(cambios: Partial<BorradorDeTexto>) {
    const nuevo = { ...borradorRef.current, ...cambios }
    borradorRef.current = nuevo
    setBorrador(nuevo)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      setFiltros((prev) => ({ ...prev, ...nuevo, pagina: 1 }))
    }, DEMORA_DEBOUNCE_MS)
  }

  function cambiarFiltroInmediato(cambios: Partial<Omit<FiltrosDeGrillaDeArticulos, 'pagina' | 'tamanio'>>) {
    setFiltros((prev) => ({ ...prev, ...cambios, pagina: 1 }))
  }

  // Ascendente → descendente → sin orden. Cambiar el orden vuelve a la página 1 (los dos setState
  // se agrupan en un solo render, es decir en una sola consulta) y conserva los filtros en curso.
  function alternarOrden(columna: string) {
    if (!esColumnaOrdenableDeArticulos(columna)) return
    setOrden((actual) => {
      const siguiente = siguienteOrden(actual, columna)
      return siguiente === null ? null : { columna, direccion: siguiente.direccion }
    })
    setFiltros((prev) => (prev.pagina === 1 ? prev : { ...prev, pagina: 1 }))
  }

  function cambiarPagina(delta: number) {
    setFiltros((prev) => ({ ...prev, pagina: Math.max(1, prev.pagina + delta) }))
  }

  function cambiarTamanio(tamanio: number) {
    setFiltros((prev) => ({ ...prev, tamanio, pagina: 1 }))
  }

  function limpiarFiltros() {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    borradorRef.current = borradorVacio()
    setBorrador(borradorVacio())
    setOrden(null)
    // El tamaño de página es una preferencia de visualización, no un filtro: Limpiar no lo toca.
    setFiltros((prev) => ({ ...filtrosDeGrillaDeArticulosVacios(), tamanio: prev.tamanio, ofertaVigente: prev.ofertaVigente }))
  }

  // Mismo criterio que la grilla anterior (`Articulos.tsx`): mientras `ocupado`, un click simple
  // no navega, pero Ctrl/Cmd/Shift/click-del-medio sí abren en pestaña nueva sin bloquearse.
  function alClickearEditar(evento: React.MouseEvent<HTMLAnchorElement>) {
    const esClicSimple = evento.button === 0 && !evento.metaKey && !evento.ctrlKey && !evento.shiftKey && !evento.altKey
    if (ocupado && esClicSimple) evento.preventDefault()
  }

  const totalPaginas = pagina ? Math.max(1, Math.ceil(pagina.total / pagina.tamanio)) : 1
  const hayFiltros =
    filtros.codigo !== '' ||
    filtros.nombre !== '' ||
    filtros.idFamilia !== null ||
    filtros.sinFamilia ||
    filtros.idProveedor !== null ||
    filtros.sinProveedor ||
    filtros.stock !== null ||
    filtros.activo !== true
  const filasDeLaPagina = pagina?.items ?? []
  const paginaMarcada = seleccion !== undefined && filasDeLaPagina.length > 0 && filasDeLaPagina.every((fila) => seleccion.ids.has(fila.id))
  const valorSelectProveedor = filtros.sinProveedor ? 'sin-proveedor' : (filtros.idProveedor?.toString() ?? '')
  const valorSelectFamilia = filtros.sinFamilia ? 'sin-familia' : (filtros.idFamilia?.toString() ?? '')
  const cantidadDeColumnas = COLUMNAS.length + 1
  // La elegida se conserva aunque se haya quedado sin artículos: sin su opción el select diría "Todas" con el filtro puesto.
  const familiasEnUso = familias.filter((f) => f.cantidadArticulos > 0 || f.id === filtros.idFamilia)

  return (
    <>
      {error && (
        <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={cargar}>
            Reintentar
          </button>
        </div>
      )}

      {cargando && !cargaInicialHechaRef.current ? (
        <Cargando />
      ) : (
        <>
          <div className="table-responsive">
            <table className="table table-hover align-middle ws-grilla-articulos" style={{ tableLayout: 'fixed', minWidth: 1180 }}>
              <colgroup>
                {seleccion && <col style={{ width: '48px' }} />}
                {COLUMNAS.map((c) => (
                  <col key={c.clave} style={c.ancho ? { width: c.ancho } : undefined} />
                ))}
                {!seleccion && <col style={{ width: '130px' }} />}
              </colgroup>
              <thead>
                <tr>
                  {seleccion && (
                    <th scope="col">
                      <input
                        type="checkbox"
                        className="form-check-input"
                        aria-label="Seleccionar la página"
                        checked={paginaMarcada}
                        disabled={cargando || filasDeLaPagina.length === 0}
                        onChange={() => seleccion.onAlternarPagina(filasDeLaPagina, !paginaMarcada)}
                      />
                    </th>
                  )}
                  {COLUMNAS.map((c) => (
                    <EncabezadoOrdenable key={c.clave} columna={c.clave} orden={orden} onAlternar={alternarOrden} className={c.numerica ? 'text-end' : undefined}>
                      {c.titulo}
                    </EncabezadoOrdenable>
                  ))}
                  {!seleccion && (
                    <th scope="col" className="text-end">
                      Acciones
                    </th>
                  )}
                </tr>
                <tr>
                  {seleccion && (
                    <th scope="col">
                      <BotonIcono icono="limpiar" etiqueta="Limpiar" title="Limpiar" onClick={limpiarFiltros} />
                    </th>
                  )}
                  <th scope="col">
                    <input
                      type="search"
                      className="form-control form-control-sm"
                      aria-label="Filtrar por código o código de barras"
                      placeholder="Código"
                      value={borrador.codigo}
                      onChange={(e) => programarCambioDeTexto({ codigo: e.target.value })}
                    />
                  </th>
                  <th scope="col">
                    <input
                      type="search"
                      className="form-control form-control-sm"
                      aria-label="Filtrar por nombre"
                      placeholder="Nombre"
                      value={borrador.nombre}
                      onChange={(e) => programarCambioDeTexto({ nombre: e.target.value })}
                    />
                  </th>
                  <th scope="col">
                    <select
                      className="form-select form-select-sm"
                      aria-label="Filtrar por familia"
                      value={valorSelectFamilia}
                      onChange={(e) => {
                        const valor = e.target.value
                        if (valor === '') cambiarFiltroInmediato({ idFamilia: null, sinFamilia: false })
                        else if (valor === 'sin-familia') cambiarFiltroInmediato({ idFamilia: null, sinFamilia: true })
                        else cambiarFiltroInmediato({ idFamilia: Number(valor), sinFamilia: false })
                      }}
                    >
                      <option value="">Todas</option>
                      <option value="sin-familia">Sin familia</option>
                      {familiasEnUso.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.nombre}
                        </option>
                      ))}
                    </select>
                  </th>
                  <th scope="col">
                    <select
                      className="form-select form-select-sm"
                      aria-label="Filtrar por proveedor"
                      value={valorSelectProveedor}
                      onChange={(e) => {
                        const valor = e.target.value
                        if (valor === '') cambiarFiltroInmediato({ idProveedor: null, sinProveedor: false })
                        else if (valor === 'sin-proveedor') cambiarFiltroInmediato({ idProveedor: null, sinProveedor: true })
                        else cambiarFiltroInmediato({ idProveedor: Number(valor), sinProveedor: false })
                      }}
                    >
                      <option value="">Todos</option>
                      <option value="sin-proveedor">Sin proveedor</option>
                      {proveedores.map((p) => (
                        <option key={p.id} value={p.id}>
                          {etiquetaDeProveedor(p)}
                        </option>
                      ))}
                    </select>
                  </th>
                  <th scope="col" />
                  <th scope="col" />
                  <th scope="col">
                    <select
                      className="form-select form-select-sm"
                      aria-label="Filtrar por stock"
                      value={filtros.stock ?? ''}
                      onChange={(e) => cambiarFiltroInmediato({ stock: e.target.value === '' ? null : (e.target.value as FiltroDeStockDeGrilla) })}
                    >
                      <option value="">Todos</option>
                      <option value="con">Con stock</option>
                      <option value="sin">Sin stock</option>
                      <option value="negativo">Negativo</option>
                    </select>
                  </th>
                  <th scope="col">
                    <select
                      className="form-select form-select-sm"
                      aria-label="Filtrar por estado"
                      value={filtros.activo === null ? '' : String(filtros.activo)}
                      onChange={(e) => {
                        const valor = e.target.value
                        cambiarFiltroInmediato({ activo: valor === '' ? null : valor === 'true' })
                      }}
                    >
                      <option value="true">Activos</option>
                      <option value="false">Inactivos</option>
                      <option value="">Todos</option>
                    </select>
                  </th>
                  {!seleccion && (
                    <th scope="col" className="text-end">
                      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={limpiarFiltros}>
                        Limpiar
                      </button>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody style={cargando ? { opacity: 0.6 } : undefined}>
                {filasDeLaPagina.map((a) => (
                  <tr key={a.id} style={{ height: ALTO_DE_FILA }}>
                    {seleccion && (
                      <td>
                        <input
                          type="checkbox"
                          className="form-check-input"
                          aria-label={`Seleccionar ${a.nombre}`}
                          checked={seleccion.ids.has(a.id)}
                          onChange={() => seleccion.onAlternar(a)}
                        />
                      </td>
                    )}
                    <td className="text-truncate text-body-secondary" style={ESTILO_NUMERICO} title={a.codigoInterno}>
                      {a.codigoInterno}
                    </td>
                    <td className="text-truncate fw-semibold" title={a.nombre}>
                      {a.nombre}
                    </td>
                    <td className={`text-truncate${a.familia ? '' : ' text-body-secondary'}`} title={a.familia ?? '—'}>
                      {a.familia ?? '—'}
                    </td>
                    <td className="text-truncate text-body-secondary" title={a.proveedor ?? '—'}>
                      {a.proveedor ?? '—'}
                    </td>
                    <td className="text-end text-nowrap" style={ESTILO_NUMERICO}>
                      {formatearPrecio(a.costoNominal)}
                    </td>
                    <td className="text-end text-nowrap fw-semibold" style={ESTILO_NUMERICO}>
                      {formatearPrecio(a.precio)}
                    </td>
                    <CeldaDeStock fila={a} />
                    <td className="text-nowrap">
                      <span className={`badge ${a.activo ? 'text-bg-success' : 'text-bg-secondary'}`}>
                        {a.activo ? 'Activo' : 'Inactivo'}
                      </span>
                    </td>
                    {!seleccion && (
                      <td className="text-end text-nowrap">
                        <div className="d-inline-flex gap-1">
                          {/* <Link> real (no un botón con navigate): permite click-del-medio/Ctrl-click
                              para abrir en pestaña nueva, con la navegación en ESTA pestaña bloqueada
                              mientras `ocupado` — ver `alClickearEditar`. */}
                          <EnlaceIcono
                            icono="editar"
                            etiqueta={`Editar ${a.nombre}`}
                            to={`/articulos/edit/${a.id}`}
                            style={ocupado ? { opacity: 0.65 } : undefined}
                            aria-disabled={ocupado}
                            onClick={alClickearEditar}
                          />
                          <BotonIcono icono="duplicar" etiqueta={`Duplicar ${a.nombre}`} title="Duplicar" disabled aria-disabled="true" />
                          {a.activo ? (
                            <BotonIcono
                              icono="eliminar"
                              etiqueta={`Dar de baja ${a.nombre}`}
                              title="Dar de baja"
                              disabled={ocupado}
                              onClick={(evento) => onEliminar?.(a, evento.currentTarget)}
                            />
                          ) : (
                            <BotonIcono
                              icono="reactivar"
                              etiqueta={`Reactivar ${a.nombre}`}
                              title="Reactivar"
                              disabled={ocupado}
                              onClick={(evento) => onReactivar?.(a, evento.currentTarget)}
                            />
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
                {pagina !== null && pagina.items.length === 0 && (
                  <tr>
                    <td colSpan={cantidadDeColumnas} className="text-center text-muted py-4">
                      {hayFiltros ? (
                        <>
                          <p className="mb-2">No hay artículos que coincidan con los filtros.</p>
                          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={limpiarFiltros}>
                            Limpiar filtros
                          </button>
                        </>
                      ) : filtros.ofertaVigente ? (
                        'No hay artículos con oferta vigente.'
                      ) : (
                        'Todavía no hay artículos.'
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {pagina && (
            <div className="d-flex justify-content-between align-items-center">
              <span className="small text-muted">
                Página {pagina.pagina} de {totalPaginas} — {pluralizar(pagina.total, 'artículo')}
              </span>
              <div className="d-flex gap-2 align-items-center">
                <select
                  className="form-select form-select-sm w-auto"
                  aria-label="Artículos por página"
                  value={filtros.tamanio}
                  onChange={(e) => cambiarTamanio(Number(e.target.value))}
                >
                  {TAMANIOS_DE_PAGINA.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  disabled={pagina.pagina <= 1 || cargando}
                  onClick={() => cambiarPagina(-1)}
                >
                  Anterior
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  disabled={pagina.pagina >= totalPaginas || cargando}
                  onClick={() => cambiarPagina(1)}
                >
                  Siguiente
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </>
  )
}
