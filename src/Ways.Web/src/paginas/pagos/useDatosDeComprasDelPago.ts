import { useCallback, useEffect, useRef, useState } from 'react'
import { clienteDeCompras } from '../../api/compras'
import { clienteDeParametros } from '../../api/parametros'
import { clienteDePagosDeAdministracion } from '../../api/registroDePagos'
import type { PagoDeAdministracionListado } from '../../api/tipos'
import type { DatosParaPlanear } from './edicionDeAplicaciones'

export type DatosDeComprasDelPago = DatosParaPlanear & {
  fechas: Readonly<Record<number, string | null>>
}

async function leerDatos(pago: PagoDeAdministracionListado): Promise<DatosDeComprasDelPago> {
  const compras = await Promise.all((pago.aplicaciones ?? []).map((a) => clienteDeCompras.obtener(a.idComprobanteCompra)))
  // El servidor resuelve la tolerancia con el punto de venta del pago (sobrante) o con el de la compra (exceso).
  const puntos = [...new Set([pago.idPuntoVenta, ...compras.map((c) => c.idPuntoVenta)])]
  const tolerancias = new Map(
    await Promise.all(
      puntos.map(async (idPuntoVenta) => {
        const parametro = await clienteDeParametros.resolver('tolerancia_redondeo_pago_proveedor', pago.idEmpresa, idPuntoVenta)
        return [idPuntoVenta, Number(parametro.valor)] as const
      }),
    ),
  )

  return {
    compras: Object.fromEntries(
      compras.map((c) => [c.id, { saldo: c.saldoPendiente, tolerancia: tolerancias.get(c.idPuntoVenta)! }]),
    ),
    toleranciaDelPago: tolerancias.get(pago.idPuntoVenta)!,
    fechas: Object.fromEntries(compras.map((c) => [c.id, c.fechaComprobante])),
  }
}

type Estado = {
  pago: PagoDeAdministracionListado
  datos: DatosDeComprasDelPago | null
  error: string
  /** Hubo una escritura y la relectura falló: lo que se ve puede no ser lo guardado. */
  desactualizado: boolean
}

/** El pago abierto y lo que se lee de sus compras. `releer` vuelve a pedir todo, pago incluido; solo la última lectura pedida
 * se aplica. `alLeer` corre junto con cada relectura aplicada, para descartar lo escrito sobre los importes anteriores. */
export function useDatosDeComprasDelPago(inicial: PagoDeAdministracionListado, alLeer: () => void) {
  const [estado, setEstado] = useState<Estado>({ pago: inicial, datos: null, error: '', desactualizado: false })
  const generacion = useRef(0)

  useEffect(() => {
    const propia = ++generacion.current
    leerDatos(inicial)
      .then((datos) => {
        if (generacion.current === propia) setEstado((prev) => ({ ...prev, datos, error: '' }))
      })
      .catch(() => {
        if (generacion.current !== propia) return
        setEstado((prev) => ({ ...prev, error: 'No se pudieron cargar las compras del pago.' }))
      })
    // Solo la lectura de apertura: el llamador remonta el modal por id de pago.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const releer = useCallback(async () => {
    const propia = ++generacion.current
    try {
      const pago = await clienteDePagosDeAdministracion.obtener(inicial.id)
      const datos = await leerDatos(pago)
      if (generacion.current !== propia) return
      setEstado({ pago, datos, error: '', desactualizado: false })
      alLeer()
    } catch {
      if (generacion.current !== propia) return
      setEstado((prev) => ({ ...prev, error: 'No se pudo actualizar la vista.', desactualizado: true }))
    }
  }, [inicial.id, alLeer])

  return { ...estado, releer }
}
