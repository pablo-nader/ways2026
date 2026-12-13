import { useState } from 'react'
import { clienteDeCatalogo } from '../../../api/catalogos'
import type { MarcaAlta, MarcaListado, ProductoAlta, ProductoListado, VarianteAlta, VarianteListado } from '../../../api/tipos'
import { opcionesConValorActual } from '../helpers'
import { AltaRapidaDeNombre } from './AltaRapidaDeNombre'
import type { CatalogosDeNombre } from './nombreDeArticulo'
import { SelectConAlta } from './SelectConAlta'

const clienteProductos = clienteDeCatalogo<ProductoListado, ProductoAlta>('productos')
const clienteMarcas = clienteDeCatalogo<MarcaListado, MarcaAlta>('marcas')
const clienteVariantes = clienteDeCatalogo<VarianteListado, VarianteAlta>('variantes')

export type ValoresDeBase = { idProducto: number | ''; idMarca: number | ''; idVariante: number | '' }

type Props = {
  prefijo: string
  valores: ValoresDeBase
  catalogos: Pick<
    CatalogosDeNombre,
    'productos' | 'marcas' | 'variantes' | 'alCrearProducto' | 'alCrearMarca' | 'alCrearVariante'
  >
  alCambiar: (parche: Partial<ValoresDeBase>) => void
  deshabilitado?: boolean
  deLaBase?: boolean
}

const opciones = (lista: readonly { id: number; nombre: string; activo: boolean }[], actual: number | '', inactivo: string) =>
  opcionesConValorActual([...lista], actual).map((o) => ({ id: o.id, etiqueta: o.activo ? o.nombre : `${o.nombre} (${inactivo})` }))

/** Producto, marca y variante, cada uno con su alta rápida: lo que comparten el artículo y el artículo base. */
export function SelectoresDeBase({ prefijo, valores, catalogos, alCambiar, deshabilitado = false, deLaBase = false }: Props) {
  const [alta, setAlta] = useState<'producto' | 'marca' | 'variante' | null>(null)
  const comun = { deshabilitado, deLaBase }
  const cerrar = () => setAlta(null)

  return (
    <div className="ws-ed-rejilla ws-ed-rejilla-3">
      <SelectConAlta
        {...comun}
        id={`${prefijo}-producto`}
        etiqueta="Producto"
        etiquetaDeAlta="Nuevo producto"
        valor={valores.idProducto}
        opciones={opciones(catalogos.productos, valores.idProducto, 'inactivo')}
        onCambio={(idProducto) => alCambiar({ idProducto })}
        onAlta={() => setAlta('producto')}
      />
      <SelectConAlta
        {...comun}
        id={`${prefijo}-marca`}
        etiqueta="Marca"
        etiquetaDeAlta="Nueva marca"
        valor={valores.idMarca}
        opciones={opciones(catalogos.marcas, valores.idMarca, 'inactiva')}
        onCambio={(idMarca) => alCambiar({ idMarca })}
        onAlta={() => setAlta('marca')}
      />
      <SelectConAlta
        {...comun}
        id={`${prefijo}-variante`}
        etiqueta="Variante"
        etiquetaDeAlta="Nueva variante"
        valor={valores.idVariante}
        opciones={opciones(catalogos.variantes, valores.idVariante, 'inactiva')}
        onCambio={(idVariante) => alCambiar({ idVariante })}
        onAlta={() => setAlta('variante')}
      />

      {alta === 'producto' && (
        <AltaRapidaDeNombre
          titulo="Nuevo producto"
          existentes={catalogos.productos}
          crear={(nombre) => clienteProductos.crear({ nombre, idEmpresa: null, activo: true })}
          onCreado={(creado) => {
            catalogos.alCrearProducto(creado)
            alCambiar({ idProducto: creado.id })
            cerrar()
          }}
          onElegido={(existente) => {
            alCambiar({ idProducto: existente.id })
            cerrar()
          }}
          onCancelar={cerrar}
        />
      )}
      {alta === 'marca' && (
        <AltaRapidaDeNombre
          titulo="Nueva marca"
          existentes={catalogos.marcas}
          crear={(nombre) => clienteMarcas.crear({ nombre, idEmpresa: null, activo: true })}
          onCreado={(creada) => {
            catalogos.alCrearMarca(creada)
            alCambiar({ idMarca: creada.id })
            cerrar()
          }}
          onElegido={(existente) => {
            alCambiar({ idMarca: existente.id })
            cerrar()
          }}
          onCancelar={cerrar}
        />
      )}
      {alta === 'variante' && (
        <AltaRapidaDeNombre
          titulo="Nueva variante"
          existentes={catalogos.variantes}
          crear={(nombre) => clienteVariantes.crear({ nombre, idEmpresa: null, activo: true })}
          onCreado={(creada) => {
            catalogos.alCrearVariante(creada)
            alCambiar({ idVariante: creada.id })
            cerrar()
          }}
          onElegido={(existente) => {
            alCambiar({ idVariante: existente.id })
            cerrar()
          }}
          onCancelar={cerrar}
        />
      )}
    </div>
  )
}
