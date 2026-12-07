import 'fake-indexeddb/auto'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LineaCarrito } from '../api/carrito'
import { claveDeVentasEnEspera, leerVentasEnEspera, type AlmacenDeVentasEnEspera } from './almacenDeVentasEnEspera'
import { crearAlmacenIndexedDb } from './almacenPos'
import { PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS, useVentasEnEspera } from './useVentasEnEspera'
import type { VentaEnEspera } from './ventasEnEspera'

const linea: LineaCarrito = { idLinea: 'l1', idArticulo: 1, codigoInterno: 'A0001', nombre: 'Coca', codigoBarra: null, acumulaEnVenta: true, cantidad: 1 }
const venta = (id: string): VentaEnEspera => ({ id, puestaEn: '2026-12-06T12:00:00.000Z', lineas: [linea], cliente: null, conEnvio: null, total: 100 })
const CLAVE = claveDeVentasEnEspera(1, 7)

function borrarBase(): Promise<void> {
  return new Promise((resolver) => {
    const solicitud = indexedDB.deleteDatabase('ways-pos-offline')
    solicitud.onsuccess = solicitud.onerror = solicitud.onblocked = () => resolver()
  })
}

beforeEach(borrarBase)
afterEach(() => vi.useRealTimers())

/** Almacén en memoria cuyas lecturas quedan colgadas hasta que el test las libera (`liberar`) o las rechaza (`fallar`). */
function almacenControlable() {
  const lecturas: Array<{ resolver: (valor: unknown) => void; rechazar: (e: Error) => void }> = []
  const escribir = vi.fn(async () => true)
  const eliminar = vi.fn(async () => true)
  const almacen = {
    leer: () => new Promise((resolver, rechazar) => lecturas.push({ resolver, rechazar })),
    escribir,
    eliminar,
  } as unknown as AlmacenDeVentasEnEspera
  return {
    almacen,
    lecturas,
    escribir,
    eliminar,
    liberar: (indice: number, valor: unknown) => lecturas[indice].resolver(valor),
    fallar: (indice: number) => lecturas[indice].rechazar(new Error('almacén caído')),
  }
}

const montarConAlmacen = (almacen: AlmacenDeVentasEnEspera, idTurno: number | null = 900) =>
  renderHook((props: { idTurno: number | null }) => useVentasEnEspera({ idTenant: 1, idPuntoVenta: 7, idTurno: props.idTurno, almacen }), {
    initialProps: { idTurno },
  })

const avanzar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

const montar = (idTurno: number | null = 900) =>
  renderHook((props: { idTurno: number | null }) => useVentasEnEspera({ idTenant: 1, idPuntoVenta: 7, idTurno: props.idTurno }), {
    initialProps: { idTurno },
  })

describe('useVentasEnEspera', () => {
  it('arranca sin cargar y, leído el almacén, queda cargado y vacío', async () => {
    const { result } = montar()

    expect(result.current.cargadas).toBe(false)
    await waitFor(() => expect(result.current.cargadas).toBe(true))
    expect(result.current.ventas).toEqual([])
  })

  it('sin turno conocido no carga nada ni deja poner ventas', async () => {
    const { result } = montar(null)

    expect(result.current.cargadas).toBe(false)
    expect(result.current.poner(venta('a'))).toEqual({ ok: false, motivo: 'sin_cargar' })
  })

  it('persiste lo que se pone y sobrevive a un remontaje (recarga)', async () => {
    const primero = montar()
    await waitFor(() => expect(primero.result.current.cargadas).toBe(true))
    act(() => {
      primero.result.current.poner(venta('a'))
    })
    expect(primero.result.current.ventas).toEqual([venta('a')])
    await waitFor(async () => expect(await leerVentasEnEspera(crearAlmacenIndexedDb(), CLAVE, 900)).toEqual([venta('a')]))
    primero.unmount()

    const segundo = montar()
    await waitFor(() => expect(segundo.result.current.cargadas).toBe(true))
    expect(segundo.result.current.ventas).toEqual([venta('a')])
  })

  it('respeta el tope: la tercera no entra', async () => {
    const { result } = montar()
    await waitFor(() => expect(result.current.cargadas).toBe(true))
    act(() => {
      result.current.poner(venta('a'))
      result.current.poner(venta('b'))
    })

    let tercera: ReturnType<typeof result.current.poner> | undefined
    act(() => {
      tercera = result.current.poner(venta('c'))
    })

    expect(tercera).toEqual({ ok: false, motivo: 'llena' })
    expect(result.current.ventas.map((v) => v.id)).toEqual(['a', 'b'])
  })

  it('retomar y descartar quitan la venta también del almacén', async () => {
    const { result } = montar()
    await waitFor(() => expect(result.current.cargadas).toBe(true))
    act(() => {
      result.current.poner(venta('a'))
      result.current.poner(venta('b'))
    })
    act(() => {
      result.current.retomar('a', null)
      result.current.descartar('b')
    })

    expect(result.current.ventas).toEqual([])
    await waitFor(async () => expect(await crearAlmacenIndexedDb().leer(CLAVE)).toBeNull())
  })

  it('un turno distinto no hereda las ventas del anterior', async () => {
    const { result, rerender } = montar(900)
    await waitFor(() => expect(result.current.cargadas).toBe(true))
    act(() => {
      result.current.poner(venta('a'))
    })
    await waitFor(async () => expect(await leerVentasEnEspera(crearAlmacenIndexedDb(), CLAVE, 900)).toHaveLength(1))

    rerender({ idTurno: 901 })

    await waitFor(() => expect(result.current.cargadas).toBe(true))
    expect(result.current.ventas).toEqual([])
    expect(await leerVentasEnEspera(crearAlmacenIndexedDb(), CLAVE, 900)).toEqual([])
  })

  it('cambiar de turno antes de terminar la lectura descarta la del turno anterior, que llega tarde', async () => {
    const control = almacenControlable()
    const { result, rerender } = montarConAlmacen(control.almacen, 900)
    await waitFor(() => expect(control.lecturas).toHaveLength(1))
    rerender({ idTurno: 902 })
    await waitFor(() => expect(control.lecturas).toHaveLength(2))

    await act(async () => control.liberar(0, { version: 1, idTurno: 900, ventas: [venta('vieja')] }))
    expect(result.current.cargadas).toBe(false)
    expect(result.current.ventas).toEqual([])

    await act(async () => control.liberar(1, null))
    expect(result.current.cargadas).toBe(true)
    expect(result.current.ventas).toEqual([])
  })

  describe('lectura que no responde', () => {
    it('sigue sin cargar vencido el plazo: no se inventa una lista vacía ni se deja poner, retomar o descartar', async () => {
      vi.useFakeTimers()
      const control = almacenControlable()
      const { result } = montarConAlmacen(control.almacen)

      await avanzar(PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS + 1)

      expect(result.current.cargadas).toBe(false)
      expect(result.current.poner(venta('a'))).toEqual({ ok: false, motivo: 'sin_cargar' })
      expect(result.current.retomar('a', null)).toEqual({ ok: false, motivo: 'inexistente' })
      act(() => result.current.descartar('a'))
      await avanzar(0)
      expect(control.escribir).not.toHaveBeenCalled()
      expect(control.eliminar).not.toHaveBeenCalled()
    })

    it('aplica el resultado real cuando llega tarde y no pisa lo guardado', async () => {
      vi.useFakeTimers()
      const control = almacenControlable()
      const { result } = montarConAlmacen(control.almacen)
      await avanzar(PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS + 1)
      expect(result.current.cargadas).toBe(false)

      await act(async () => control.liberar(0, { version: 1, idTurno: 900, ventas: [venta('guardada')] }))

      expect(result.current.cargadas).toBe(true)
      expect(result.current.ventas.map((v) => v.id)).toEqual(['guardada'])
      expect(control.escribir).not.toHaveBeenCalled()
      expect(control.eliminar).not.toHaveBeenCalled()
    })

    it('reintenta la lectura en segundo plano y aplica la del reintento si la primera nunca vuelve', async () => {
      vi.useFakeTimers()
      const control = almacenControlable()
      const { result } = montarConAlmacen(control.almacen)
      await avanzar(PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS + 1)
      expect(control.lecturas).toHaveLength(2)

      await act(async () => control.liberar(1, { version: 1, idTurno: 900, ventas: [venta('guardada')] }))

      expect(result.current.cargadas).toBe(true)
      expect(result.current.ventas.map((v) => v.id)).toEqual(['guardada'])
      await avanzar(60_000)
      expect(control.lecturas).toHaveLength(2)
    })

    it('una lectura que falla no da lista vacía: se reintenta', async () => {
      vi.useFakeTimers()
      const control = almacenControlable()
      const { result } = montarConAlmacen(control.almacen)
      await avanzar(0)
      await act(async () => control.fallar(0))
      expect(result.current.cargadas).toBe(false)

      await avanzar(PLAZO_DE_LECTURA_DE_VENTAS_EN_ESPERA_MS + 1)
      await act(async () => control.liberar(1, { version: 1, idTurno: 900, ventas: [venta('guardada')] }))

      expect(result.current.ventas.map((v) => v.id)).toEqual(['guardada'])
      expect(control.eliminar).not.toHaveBeenCalled()
    })
  })
})
