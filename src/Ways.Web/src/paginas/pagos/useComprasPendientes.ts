import { useCallback, useEffect, useState } from 'react'
import { ErrorApi } from '../../api/cliente'
import { clienteDeCompras, filtrosDeComprasVacios } from '../../api/compras'
import type { CompraListada } from '../../api/tipos'
import type { SeleccionDeCompras } from './comprasPendientes'

/** Tope de página de `GET /api/compras`. */
const TAMANIO_DE_PENDIENTES = 200
const SIN_COMPRAS: CompraListada[] = []
const SIN_SELECCION: SeleccionDeCompras = {}

/**
 * Compras confirmadas con saldo del proveedor en la empresa del pago, y cuáles están marcadas. Sin proveedor o sin empresa
 * no lee nada. Lo leído y lo marcado quedan atados al par proveedor-empresa: al cambiarlo se descartan. `revision` vuelve a
 * leer sin descartar lo marcado.
 */
export function useComprasPendientes(idProveedor: number | null, idEmpresa: number | null, revision = 0) {
  const clave = idProveedor === null || idEmpresa === null ? null : `${idProveedor}-${idEmpresa}`
  const [lectura, setLectura] = useState<{
    clave: string
    compras: CompraListada[] | null
    /** `false` si el servidor tiene más pendientes que las de la página pedida. */
    completa: boolean
    /** Toda compra que alguna lectura trajo: rotula una marcada que dejó de venir. */
    vistas: Record<number, CompraListada>
    error: string
  } | null>(null)
  const [marcas, setMarcas] = useState<{ clave: string; seleccion: SeleccionDeCompras } | null>(null)
  const [reintento, setReintento] = useState(0)

  useEffect(() => {
    if (clave === null) return
    let vigente = true

    clienteDeCompras
      .listar(
        {
          ...filtrosDeComprasVacios(),
          idProveedor,
          idEmpresa,
          estado: 'Confirmada',
          estadoPago: 'pendiente',
          tamanio: TAMANIO_DE_PENDIENTES,
        },
        { columna: 'fechaComprobante', direccion: 'descendente' },
      )
      .then((pagina) => {
        if (!vigente) return
        setLectura((prev) => ({
          clave,
          compras: pagina.items,
          completa: pagina.total <= pagina.items.length,
          vistas: { ...(prev?.clave === clave ? prev.vistas : {}), ...Object.fromEntries(pagina.items.map((c) => [c.id, c])) },
          error: '',
        }))
      })
      .catch((e) => {
        if (!vigente) return
        const error = e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras pendientes.'
        setLectura((prev) =>
          prev?.clave === clave ? { ...prev, error } : { clave, compras: null, completa: false, vistas: {}, error },
        )
      })

    return () => {
      vigente = false
    }
  }, [clave, idProveedor, idEmpresa, revision, reintento])

  const vigente = clave !== null && lectura?.clave === clave ? lectura : null
  const seleccion = clave !== null && marcas?.clave === clave ? marcas.seleccion : SIN_SELECCION

  const compras = vigente?.compras ?? SIN_COMPRAS
  const desaparecidas = Object.keys(seleccion)
    .map(Number)
    .filter((id) => !compras.some((c) => c.id === id))
    .flatMap((id) => (vigente?.vistas[id] ? [vigente.vistas[id]] : []))

  const cambiarSeleccion = useCallback(
    (cambio: (prev: SeleccionDeCompras) => SeleccionDeCompras) => {
      if (clave === null) return
      setMarcas((prev) => ({ clave, seleccion: cambio(prev?.clave === clave ? prev.seleccion : SIN_SELECCION) }))
    },
    [clave],
  )

  return {
    compras,
    desaparecidas,
    completa: vigente?.completa ?? false,
    /** `true` recién cuando la lectura del par vigente trajo la lista. */
    leidas: vigente !== null && vigente.compras !== null,
    error: vigente?.error ?? '',
    seleccion,
    cambiarSeleccion,
    reintentar: () => setReintento((n) => n + 1),
  }
}
