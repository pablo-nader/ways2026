import type { RefObject } from 'react'
import type { OpcionDeProveedor } from '../../api/tipos'
import { ModalDeAltaDePago } from './ModalDeAltaDePago'
import { useAltaDePago, type ResultadoDelAlta } from './useAltaDePago'
import { useCatalogosDePago } from './useCatalogosDePago'

type Props = {
  proveedor: OpcionDeProveedor
  focoDeReserva: RefObject<HTMLElement | null>
  onCerrar: () => void
  /** El pago se creó, o el alta termina con un `aviso` (resultado incierto, ya estaba registrado, o clave ya usada):
   * quien monta cierra, muestra el aviso y relee. */
  onTerminado: (resultado: ResultadoDelAlta) => void
}

/** El alta de pago de la pantalla Pagos, abierta con un proveedor ya elegido. Los catálogos se leen al abrirla. */
export function AltaDePagoAProveedor({ proveedor, focoDeReserva, onCerrar, onTerminado }: Props) {
  const catalogos = useCatalogosDePago((cargados) => alta.aplicarCatalogos(cargados))
  // El selector del servidor trae solo proveedores activos: a uno inactivo con deuda también se le paga.
  const proveedores = catalogos.proveedoresOrdenados.some((p) => p.id === proveedor.id)
    ? catalogos.proveedoresOrdenados
    : [proveedor, ...catalogos.proveedoresOrdenados]
  const alta = useAltaDePago({
    puntosVenta: catalogos.puntosVenta,
    areas: catalogos.areas,
    proveedores,
    idProveedorInicial: proveedor.id,
  })

  return (
    <ModalDeAltaDePago
      valor={alta.formulario}
      onCambio={alta.setFormulario}
      empresas={catalogos.empresas ?? []}
      puntosVenta={alta.puntosVentaDelFormulario}
      medios={catalogos.mediosParaPago}
      areas={catalogos.areas ?? []}
      proveedores={proveedores}
      personal={catalogos.personal}
      errorDePersonal={catalogos.errorDePersonal}
      fechaMaxima={alta.fechaMaxima}
      error={alta.error || catalogos.errorCatalogos}
      disparoDeError={alta.disparoDeError}
      revisionDePendientes={alta.revisionDePendientes}
      guardando={alta.guardando}
      focoDeReserva={focoDeReserva}
      onRegistrar={(aplicar) =>
        void alta.registrar(aplicar).then((resultado) => {
          if (resultado) onTerminado(resultado)
        })
      }
      onCancelar={onCerrar}
    />
  )
}
