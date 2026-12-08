import 'fake-indexeddb/auto'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ErrorDeRed } from '../api/cliente'
import { crearAlmacenIndexedDb } from './almacenPos'
import { encolarFaltante, leerColaDeFaltantes } from './faltantesOffline'
import { guardarBloque } from './outboxOffline'
import { useSincronizacionOffline } from './useSincronizacionOffline'

const registrarMock = vi.fn()
const rendirColaMock = vi.fn()

vi.mock('../api/faltantes', () => ({
  clienteDeFaltantesPos: { registrar: (...args: unknown[]) => registrarMock(...args) },
}))

vi.mock('../api/facturacionFiscal', () => ({
  clienteDeFacturacionFiscal: { procesarLote: () => Promise.resolve() },
}))

vi.mock('../api/ventas', async (importarOriginal) => ({
  ...(await importarOriginal<typeof import('../api/ventas')>()),
  clienteDeVentas: { emitir: vi.fn(), reservarNumeracion: () => Promise.reject(new Error('sin red')) },
}))

vi.mock('../api/pos', () => ({
  clienteDePos: {
    obtenerInstantanea: () => Promise.reject(new ErrorDeRed(new TypeError('Failed to fetch'))),
    rendirCola: (...args: unknown[]) => rendirColaMock(...args),
  },
}))

describe('useSincronizacionOffline — faltantes', () => {
  it('el ciclo intenta enviarlos aunque la instantánea falle, y no entran en la cola del cierre de turno', async () => {
    const almacen = crearAlmacenIndexedDb()
    await guardarBloque(almacen, { codigoTipoComprobante: 'TX', desde: 100, hasta: 200, proximo: 105, idPuntoVenta: 7 } as never)
    await encolarFaltante({
      idLocal: 'f1',
      idPuntoVenta: 7,
      fecha: '2026-12-07T10:00:00.000Z',
      idArticulo: null,
      codigo: null,
      descripcion: 'Hielo',
      observacion: null,
      cargo: 'jperez',
      idUsuario: 4,
    })
    registrarMock.mockRejectedValue(new ErrorDeRed(new TypeError('Failed to fetch')))
    rendirColaMock.mockResolvedValue(undefined)

    const { result } = renderHook(() => useSincronizacionOffline({ idPuntoVenta: 7, activo: true, almacen }))
    await waitFor(() => expect(registrarMock).toHaveBeenCalled())
    await waitFor(() => expect(rendirColaMock).toHaveBeenCalled())

    let estado: unknown
    await act(async () => {
      estado = await result.current.drenarAhora()
    })

    expect(await leerColaDeFaltantes(7)).toHaveLength(1)
    expect(estado).toEqual({ pendientes: 0, conError: 0, apartadosSinSincronizar: 0 })
    for (const [declaracion] of rendirColaMock.mock.calls) expect(declaracion).toMatchObject({ pendientes: 0 })
  })

  it('un envío que nunca responde no demora el ciclo, y sale después de la rendición', async () => {
    const almacen = crearAlmacenIndexedDb()
    await guardarBloque(almacen, { codigoTipoComprobante: 'TX', desde: 100, hasta: 200, proximo: 105, idPuntoVenta: 8 } as never)
    await encolarFaltante({
      idLocal: 'colgado',
      idPuntoVenta: 8,
      fecha: '2026-12-07T10:00:00.000Z',
      idArticulo: null,
      codigo: null,
      descripcion: 'Hielo',
      observacion: null,
      cargo: 'jperez',
      idUsuario: 4,
    })
    registrarMock.mockReset()
    registrarMock.mockReturnValue(new Promise(() => {}))
    rendirColaMock.mockReset()
    rendirColaMock.mockResolvedValue(undefined)

    const { result, unmount } = renderHook(() => useSincronizacionOffline({ idPuntoVenta: 8, activo: true, almacen }))
    await waitFor(() => expect(registrarMock).toHaveBeenCalled())

    await waitFor(() => expect(result.current.sincronizando).toBe(false))
    expect(rendirColaMock).toHaveBeenCalled()
    expect(rendirColaMock.mock.invocationCallOrder[0]).toBeLessThan(registrarMock.mock.invocationCallOrder[0])
    unmount()
  })
})
