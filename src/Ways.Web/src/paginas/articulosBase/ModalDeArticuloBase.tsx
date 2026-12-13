import { useEffect, useRef, useState, type RefObject } from 'react'
import { clienteDeArticulosBase } from '../../api/articulosBase'
import { clienteDeCatalogo } from '../../api/catalogos'
import { ErrorApi } from '../../api/cliente'
import type {
  ArticuloBaseDetalle,
  ArticuloBaseListado,
  ArticuloDeBase,
  MarcaAlta,
  MarcaListado,
  ProductoAlta,
  ProductoListado,
  VarianteAlta,
  VarianteListado,
} from '../../api/tipos'
import { BotonIcono, EnlaceIcono } from '../../componentes/BotonIcono'
import { Cargando } from '../../componentes/Cargando'
import {
  EncabezadoOrdenable,
  FilaDeFiltros,
  useFiltrosDeColumna,
  useOrdenamiento,
  type ColumnasFiltrables,
  type ColumnasOrdenables,
} from '../../componentes/grilla'
import { Modal } from '../../componentes/Modal'
import '../../estilos/editor-articulo.css'
import { insertarOrdenadoPor } from '../articulos/helpers'
import { componerNombre } from '../articulos/nombre/nombreDeArticulo'
import { SelectoresDeBase, type ValoresDeBase } from '../articulos/nombre/SelectoresDeBase'

const clienteProductos = clienteDeCatalogo<ProductoListado, ProductoAlta>('productos')
const clienteMarcas = clienteDeCatalogo<MarcaListado, MarcaAlta>('marcas')
const clienteVariantes = clienteDeCatalogo<VarianteListado, VarianteAlta>('variantes')

const SIN_VALORES: ValoresDeBase = { idProducto: '', idMarca: '', idVariante: '' }

const valoresDe = (base: ArticuloBaseListado): ValoresDeBase => ({
  idProducto: base.idProducto ?? '',
  idMarca: base.idMarca ?? '',
  idVariante: base.idVariante ?? '',
})

const ORDENABLES: ColumnasOrdenables<ArticuloDeBase> = { articulo: { valor: (a) => a.nombre } }
const FILTRABLES: ColumnasFiltrables<ArticuloDeBase> = { articulo: { etiqueta: 'Artículo', valor: (a) => a.nombre } }
const CELDAS_DE_FILTROS = ['articulo', null]

type Props = {
  /** `null` = base nueva. */
  base: ArticuloBaseListado | null
  focoDeReserva: RefObject<HTMLElement | null>
  /** El guardado se concretó: la grilla se vuelve a leer antes de cerrar. */
  onGuardado: (mensaje: string) => Promise<void>
  onCerrar: () => void
}

export function ModalDeArticuloBase({ base, focoDeReserva, onGuardado, onCerrar }: Props) {
  const [valores, setValores] = useState<ValoresDeBase>(SIN_VALORES)
  /** La base recién leída: la fila de la grilla puede estar vieja y no siembra el formulario. */
  const [detalle, setDetalle] = useState<ArticuloBaseDetalle | null>(null)
  const [productos, setProductos] = useState<ProductoListado[]>([])
  const [marcas, setMarcas] = useState<MarcaListado[]>([])
  const [variantes, setVariantes] = useState<VarianteListado[]>([])
  const [aQuitar, setAQuitar] = useState<number[]>([])
  const [errorDeCarga, setErrorDeCarga] = useState('')
  const [error, setError] = useState('')
  const [guardando, setGuardando] = useState(false)
  const ocupadoRef = useRef(false)
  const idBase = base?.id ?? null

  useEffect(() => {
    let vigente = true
    const fallo = () => {
      if (vigente) setErrorDeCarga('No se pudieron cargar los datos. Cerrá y volvé a abrir.')
    }
    clienteProductos.listar(true).then((x) => vigente && setProductos(x)).catch(fallo)
    clienteMarcas.listar(true).then((x) => vigente && setMarcas(x)).catch(fallo)
    clienteVariantes.listar(true).then((x) => vigente && setVariantes(x)).catch(fallo)
    if (idBase !== null) {
      clienteDeArticulosBase
        .obtener(idBase)
        .then((leida) => {
          if (!vigente) return
          setDetalle(leida)
          setValores(valoresDe(leida))
        })
        .catch(fallo)
    }
    return () => {
      vigente = false
    }
  }, [idBase])

  const listo = base === null || detalle !== null
  const articulos = base === null ? [] : (detalle?.articulos ?? null)

  const nombreCompuesto = componerNombre({
    producto: valores.idProducto === '' ? null : (productos.find((p) => p.id === valores.idProducto)?.nombre ?? detalle?.producto),
    marca: valores.idMarca === '' ? null : (marcas.find((m) => m.id === valores.idMarca)?.nombre ?? detalle?.marca),
    variante: valores.idVariante === '' ? null : (variantes.find((v) => v.id === valores.idVariante)?.nombre ?? detalle?.variante),
  })
  const titulo = base === null ? 'Nuevo artículo base' : (listo ? nombreCompuesto : base.nombre) || 'Artículo base'
  const sinDatos = valores.idProducto === '' && valores.idMarca === '' && valores.idVariante === ''

  const quedan = (articulos ?? []).filter((a) => !aQuitar.includes(a.id))
  const { filas: filtradas, filtros, cambiar, limpiar, hayFiltros } = useFiltrosDeColumna(quedan, FILTRABLES)
  const { filas: visibles, orden, alternar } = useOrdenamiento(filtradas, ORDENABLES)

  const sinGuardar =
    aQuitar.length > 0 ||
    (detalle !== null &&
      (valores.idProducto !== valoresDe(detalle).idProducto ||
        valores.idMarca !== valoresDe(detalle).idMarca ||
        valores.idVariante !== valoresDe(detalle).idVariante))
  // Salir hacia el artículo perdería lo pendiente: el enlace no se ofrece mientras haya algo sin guardar.
  const sinSalida = guardando || sinGuardar

  async function guardar() {
    if (ocupadoRef.current || !listo || sinDatos) return
    ocupadoRef.current = true
    setGuardando(true)
    setError('')
    const datos = {
      idProducto: valores.idProducto === '' ? null : valores.idProducto,
      idMarca: valores.idMarca === '' ? null : valores.idMarca,
      idVariante: valores.idVariante === '' ? null : valores.idVariante,
    }
    try {
      let nombre: string
      try {
        const guardada =
          idBase === null
            ? await clienteDeArticulosBase.crear(datos)
            : await clienteDeArticulosBase.actualizar(idBase, aQuitar.length === 0 ? datos : { ...datos, idsArticulosAQuitar: aQuitar })
        nombre = guardada.nombre
      } catch (e) {
        setError(e instanceof ErrorApi ? e.message : 'No se pudo guardar el artículo base.')
        return
      }
      await onGuardado(`Se ${idBase === null ? 'creó' : 'actualizó'} "${nombre}".`)
      onCerrar()
    } finally {
      ocupadoRef.current = false
      setGuardando(false)
    }
  }

  const pie = (
    <>
      <button type="button" className="btn btn-outline-secondary" onClick={onCerrar} disabled={guardando}>
        Cancelar
      </button>
      <button type="button" className="btn btn-success" onClick={() => void guardar()} disabled={guardando || !listo || sinDatos}>
        {guardando ? 'Guardando…' : 'Guardar'}
      </button>
    </>
  )

  return (
    <Modal titulo={titulo} tamano="lg" desplazable ocupado={guardando} focoDeReserva={focoDeReserva} pie={pie} onCerrar={onCerrar}>
      {(error || errorDeCarga) && (
        <div className="alert alert-danger py-1 px-2 small" role="alert">
          {error || errorDeCarga}
        </div>
      )}

      <SelectoresDeBase
        prefijo="base"
        valores={valores}
        catalogos={{
          productos,
          marcas,
          variantes,
          alCrearProducto: (nuevo) => setProductos((previo) => insertarOrdenadoPor(previo, nuevo, (p) => p.nombre)),
          alCrearMarca: (nueva) => setMarcas((previo) => insertarOrdenadoPor(previo, nueva, (m) => m.nombre)),
          alCrearVariante: (nueva) => setVariantes((previo) => insertarOrdenadoPor(previo, nueva, (v) => v.nombre)),
        }}
        alCambiar={(parche) => setValores((previo) => ({ ...previo, ...parche }))}
        deshabilitado={guardando || !listo}
      />

      {articulos === null && !errorDeCarga && <Cargando />}

      {articulos !== null && quedan.length > 0 && (
        <div className="table-responsive mt-3">
          <table className="table table-striped table-bordered align-middle mb-0">
            <thead>
              <tr>
                <EncabezadoOrdenable columna="articulo" orden={orden} onAlternar={alternar}>
                  Artículo
                </EncabezadoOrdenable>
                <th scope="col">
                  <span className="visually-hidden">Acciones</span>
                </th>
              </tr>
              <FilaDeFiltros
                celdas={CELDAS_DE_FILTROS}
                columnas={FILTRABLES}
                filtros={filtros}
                onCambio={cambiar}
                onLimpiar={limpiar}
                hayFiltros={hayFiltros}
                deshabilitado={guardando}
                conLimpiar={false}
              />
            </thead>
            <tbody>
              {visibles.map((a) => (
                <tr key={a.id}>
                  <td>
                    {a.nombre}
                    {a.nombrePersonalizado && <span className="ws-ed-pildora ws-ed-pildora-aviso ms-2">Personalizado</span>}
                  </td>
                  <td className="text-end text-nowrap">
                    {sinSalida ? (
                      <BotonIcono icono="editar" etiqueta="Editar artículo" disabled className="me-1" />
                    ) : (
                      <EnlaceIcono icono="editar" etiqueta="Editar artículo" to={`/articulos/edit/${a.id}`} className="me-1" />
                    )}
                    <BotonIcono
                      icono="eliminar"
                      etiqueta="Quitar de la base"
                      disabled={guardando}
                      onClick={() => setAQuitar((previo) => [...previo, a.id])}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
