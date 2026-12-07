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
  const [lectura, setLectura] = useState<{ clave: string; compras: CompraListada[] | null; error: string } | null>(null)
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
        if (vigente) setLectura({ clave, compras: pagina.items, error: '' })
      })
      .catch((e) => {
        if (!vigente) return
        const error = e instanceof ErrorApi ? e.message : 'No se pudieron cargar las compras pendientes.'
        setLectura((prev) => ({ clave, compras: prev?.clave === clave ? prev.compras : null, error }))
      })

    return () => {
      vigente = false
    }
  }, [clave, idProveedor, idEmpresa, revision, reintento])

  const vigente = clave !== null && lectura?.clave === clave ? lectura : null
  const seleccion = clave !== null && marcas?.clave === clave ? marcas.seleccion : SIN_SELECCION

  const cambiarSeleccion = useCallback(
    (cambio: (prev: SeleccionDeCompras) => SeleccionDeCompras) => {
      if (clave === null) return
      setMarcas((prev) => ({ clave, seleccion: cambio(prev?.clave === clave ? prev.seleccion : SIN_SELECCION) }))
    },
    [clave],
  )

  return {
    compras: vigente?.compras ?? SIN_COMPRAS,
    /** `true` recién cuando la lectura del par vigente trajo la lista. */
    leidas: vigente !== null && vigente.compras !== null,
    error: vigente?.error ?? '',
    seleccion,
    cambiarSeleccion,
    reintentar: () => setReintento((n) => n + 1),
  }
}
