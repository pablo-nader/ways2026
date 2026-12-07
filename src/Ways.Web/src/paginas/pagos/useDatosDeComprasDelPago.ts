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
  /** La última relectura falló: lo que se ve puede no ser lo guardado. */
  desactualizado: boolean
}

/**
 * El pago abierto y lo que se lee de sus compras. La fila de la grilla (`inicial`) solo sirve para dibujar mientras llega la
 * lectura de apertura: hasta entonces `datos` es `null`. `releer` vuelve a pedir todo, pago incluido, y responde si se aplicó;
 * solo la última lectura pedida se aplica.
 */
export function useDatosDeComprasDelPago(inicial: PagoDeAdministracionListado) {
  const [estado, setEstado] = useState<Estado>({ pago: inicial, datos: null, error: '', desactualizado: false })
  const generacion = useRef(0)

  const releer = useCallback(async (): Promise<boolean> => {
    const propia = ++generacion.current
    try {
      const pago = await clienteDePagosDeAdministracion.obtener(inicial.id)
      const datos = await leerDatos(pago)
      if (generacion.current !== propia) return false
      setEstado({ pago, datos, error: '', desactualizado: false })
      return true
    } catch {
      if (generacion.current !== propia) return false
      setEstado((prev) => ({
        ...prev,
        error: prev.datos === null ? 'No se pudieron cargar las compras del pago.' : 'No se pudo actualizar la vista.',
        desactualizado: true,
      }))
      return false
    }
  }, [inicial.id])

  useEffect(() => {
    void releer()
  }, [releer])

  return { ...estado, releer }
}
