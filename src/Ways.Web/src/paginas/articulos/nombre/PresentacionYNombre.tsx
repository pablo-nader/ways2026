import { useRef, useState, type RefObject } from 'react'
import { clienteDeCatalogo } from '../../../api/catalogos'
import type { PresentacionAlta, PresentacionListado, UnidadMedidaAlta, UnidadMedidaListado } from '../../../api/tipos'
import { Icono } from '../../../componentes/BotonIcono'
import { atributosDeCampoDecimal } from '../../../formato/numeros'
import '../../../estilos/editor-articulo.css'
import { opcionesConValorActual } from '../helpers'
import { AltaRapidaDeArticuloBase } from './AltaRapidaDeArticuloBase'
import { AltaRapidaDeNombre } from './AltaRapidaDeNombre'
import { nombreVigente, tamanoInvalido, type CamposDeNombre, type CatalogosDeNombre } from './nombreDeArticulo'
import { SelectConAlta } from './SelectConAlta'
import { SelectoresDeBase } from './SelectoresDeBase'

const clientePresentaciones = clienteDeCatalogo<PresentacionListado, PresentacionAlta>('presentaciones')
const clienteUnidades = clienteDeCatalogo<UnidadMedidaListado, UnidadMedidaAlta>('unidades-medida')

type Props = {
  prefijo: string
  campos: CamposDeNombre
  catalogos: CatalogosDeNombre
  alCambiar: (parche: Partial<CamposDeNombre>) => void
  ocupado?: boolean
  refNombre?: RefObject<HTMLInputElement | null>
}

/** La sección "Presentación y nombre" del artículo, igual en el editor y en el formulario de compras. */
export function PresentacionYNombre({ prefijo, campos, catalogos, alCambiar, ocupado = false, refNombre }: Props) {
  const [alta, setAlta] = useState<'base' | 'presentacion' | 'unidad' | null>(null)
  const refPropia = useRef<HTMLInputElement>(null)
  const refInput = refNombre ?? refPropia
  const conBase = campos.idArticuloBase !== ''
  const cerrar = () => setAlta(null)
  const conTamanoInvalido = tamanoInvalido(campos.tamano)

  function elegirBase(idArticuloBase: number | '') {
    const base = catalogos.bases.find((b) => b.id === idArticuloBase)
    alCambiar(
      base === undefined
        ? { idArticuloBase }
        : { idArticuloBase, idProducto: base.idProducto ?? '', idMarca: base.idMarca ?? '', idVariante: base.idVariante ?? '' },
    )
  }

  return (
    <fieldset className="ws-ed-grupo">
      <legend>Presentación y nombre</legend>

      <div className="ws-ed-rejilla ws-ed-rejilla-3">
        <div className="ws-ed-span-3">
          <SelectConAlta
            id={`${prefijo}-articulo-base`}
            etiqueta="Artículo base"
            etiquetaDeAlta="Nuevo artículo base"
            opcionVacia="Sin artículo base"
            valor={campos.idArticuloBase}
            opciones={catalogos.bases.map((b) => ({ id: b.id, etiqueta: b.nombre }))}
            deshabilitado={ocupado}
            onCambio={elegirBase}
            onAlta={() => setAlta('base')}
          />
        </div>
      </div>

      <SelectoresDeBase
        prefijo={prefijo}
        valores={campos}
        catalogos={catalogos}
        alCambiar={alCambiar}
        deshabilitado={ocupado}
        deLaBase={conBase}
      />

      <div className="ws-ed-rejilla ws-ed-rejilla-3">
        <SelectConAlta
          id={`${prefijo}-presentacion`}
          etiqueta="Presentación"
          etiquetaDeAlta="Nueva presentación"
          valor={campos.idPresentacion}
          opciones={opcionesConValorActual(catalogos.presentaciones, campos.idPresentacion).map((p) => ({ id: p.id, etiqueta: p.activo ? p.nombre : `${p.nombre} (inactiva)` }))}
          deshabilitado={ocupado}
          onCambio={(idPresentacion) => alCambiar({ idPresentacion })}
          onAlta={() => setAlta('presentacion')}
        />
        <div>
          <label className="form-label" htmlFor={`${prefijo}-tamano`}>
            Tamaño
          </label>
          <input
            id={`${prefijo}-tamano`}
            {...atributosDeCampoDecimal({ decimales: 3 })}
            className={`form-control text-end${conTamanoInvalido ? ' is-invalid' : ''}`}
            value={campos.tamano}
            disabled={ocupado}
            onChange={(e) => alCambiar({ tamano: e.target.value })}
            aria-invalid={conTamanoInvalido || undefined}
            aria-describedby={conTamanoInvalido ? `${prefijo}-tamano-error` : undefined}
          />
          {conTamanoInvalido && (
            <div id={`${prefijo}-tamano-error`} className="invalid-feedback d-block" role="alert">
              El tamaño no es válido.
            </div>
          )}
        </div>
        <SelectConAlta
          id={`${prefijo}-unidad-medida`}
          etiqueta="Unidad de medida"
          etiquetaDeAlta="Nueva unidad de medida"
          valor={campos.idUnidadMedida}
          opciones={opcionesConValorActual(catalogos.unidadesDeMedida, campos.idUnidadMedida).map((u) => ({ id: u.id, etiqueta: u.activo ? u.nombre : `${u.nombre} (inactiva)` }))}
          deshabilitado={ocupado}
          onCambio={(idUnidadMedida) => alCambiar({ idUnidadMedida })}
          onAlta={() => setAlta('unidad')}
        />
      </div>

      <div>
        <label className="form-label" htmlFor={`${prefijo}-nombre`}>
          Nombre
        </label>
        <span className={`ws-ed-pildora ms-2 ${campos.nombrePersonalizado ? 'ws-ed-pildora-aviso' : 'ws-ed-pildora-info'}`}>
          {campos.nombrePersonalizado ? 'Personalizado' : 'Automático'}
        </span>
        <div className="d-flex gap-2">
          <input
            id={`${prefijo}-nombre`}
            ref={refInput}
            className="form-control ws-ed-nombre"
            maxLength={150}
            value={nombreVigente(campos, catalogos)}
            disabled={ocupado}
            onChange={(e) => alCambiar({ nombre: e.target.value, nombrePersonalizado: true })}
            required
          />
          {campos.nombrePersonalizado && (
            <button
              type="button"
              className="btn btn-outline-secondary d-inline-flex align-items-center gap-1"
              disabled={ocupado}
              onClick={() => {
                // El botón desaparece al restablecer: el foco queda en el nombre.
                refInput.current?.focus()
                alCambiar({ nombrePersonalizado: false })
              }}
            >
              <Icono icono="reactivar" />
              Restablecer
            </button>
          )}
        </div>
      </div>

      {alta === 'base' && (
        <AltaRapidaDeArticuloBase
          inicial={{ idProducto: campos.idProducto, idMarca: campos.idMarca, idVariante: campos.idVariante }}
          catalogos={catalogos}
          onElegida={(base) => {
            catalogos.alCrearBase(base)
            alCambiar({
              idArticuloBase: base.id,
              idProducto: base.idProducto ?? '',
              idMarca: base.idMarca ?? '',
              idVariante: base.idVariante ?? '',
            })
            cerrar()
          }}
          onCancelar={cerrar}
        />
      )}
      {alta === 'presentacion' && (
        <AltaRapidaDeNombre
          titulo="Nueva presentación"
          abreviatura="opcional"
          existentes={catalogos.presentaciones}
          crear={(nombre, abreviatura) =>
            clientePresentaciones.crear({ nombre, idEmpresa: null, activo: true, abreviatura: abreviatura === '' ? null : abreviatura })
          }
          onCreado={(creada) => {
            catalogos.alCrearPresentacion(creada)
            alCambiar({ idPresentacion: creada.id })
            cerrar()
          }}
          onElegido={(existente) => {
            alCambiar({ idPresentacion: existente.id })
            cerrar()
          }}
          onCancelar={cerrar}
        />
      )}
      {alta === 'unidad' && (
        <AltaRapidaDeNombre
          titulo="Nueva unidad de medida"
          abreviatura="requerida"
          existentes={catalogos.unidadesDeMedida}
          crear={(nombre, abreviatura) => clienteUnidades.crear({ nombre, idEmpresa: null, activo: true, abreviatura })}
          onCreado={(creada) => {
            catalogos.alCrearUnidadDeMedida(creada)
            alCambiar({ idUnidadMedida: creada.id })
            cerrar()
          }}
          onElegido={(existente) => {
            alCambiar({ idUnidadMedida: existente.id })
            cerrar()
          }}
          onCancelar={cerrar}
        />
      )}
    </fieldset>
  )
}
