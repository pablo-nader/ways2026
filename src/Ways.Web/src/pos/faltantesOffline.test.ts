import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import type { Faltante, ListadoDeFaltantes } from '../api/faltantes'
import { toast } from '../toasts/toasts'
import type { AlmacenDeClavesMultiples } from './almacenPos'
import { fechaDeFaltante } from './fechaDeFaltante'
import {
  cargarPendientes,
  conteosDeFaltantes,
  encolarFaltante,
  enviarFaltantes,
  enviarYAvisar,
  filasDeFaltantes,
  generarUuid,
  guardarPendientes,
  leerColaDeFaltantes,
  leerPendientesGuardados,
  prepararCopiaDePendientes,
  vecesPendiente,
  type FaltanteEnCola,
} from './faltantesOffline'
import { TIEMPO_LIMITE_DE_RED_MS } from './tiempoLimite'

const registrarMock = vi.fn()
const listarMock = vi.fn()

vi.mock('../api/faltantes', () => ({
  clienteDeFaltantesPos: {
    registrar: (...args: unknown[]) => registrarMock(...args),
    listar: (...args: unknown[]) => listarMock(...args),
  },
}))

function almacenFake(escribe = true): AlmacenDeClavesMultiples {
  const datos = new Map<string, unknown>()
  return {
    async leer<T>(clave: string) {
      return (datos.get(clave) as T | undefined) ?? null
    },
    async escribir<T>(clave: string, valor: T) {
      if (escribe) datos.set(clave, valor)
      return escribe
    },
    async eliminar(clave: string) {
      datos.delete(clave)
      return true
    },
    async leerPrefijo<T>(prefijo: string) {
      return [...datos].filter(([clave]) => clave.startsWith(prefijo)).map(([clave, valor]) => ({ clave, valor: valor as T }))
    },
  }
}

function faltante(sobrescribir: Partial<FaltanteEnCola> = {}): FaltanteEnCola {
  return {
    idLocal: 'a',
    idPuntoVenta: 7,
    fecha: '2026-12-07T10:00:00.000Z',
    idArticulo: 5,
    codigo: '1187',
    descripcion: 'Fernet 1 L',
    observacion: 'Pidió dos',
    cargo: 'jperez',
    idUsuario: 4,
    ...sobrescribir,
  }
}

function delServidor(sobrescribir: Partial<Faltante> = {}): Faltante {
  return {
    id: 1,
    idLocal: 's',
    fecha: '2026-12-06T10:00:00.000Z',
    idArticulo: 5,
    codigo: '1187',
    descripcion: 'Fernet 1 L',
    observacion: null,
    cargo: 'mruiz',
    repuesto: false,
    ...sobrescribir,
  }
}

async function idsEnCola(almacen: AlmacenDeClavesMultiples, idPuntoVenta = 7) {
  return (await leerColaDeFaltantes(idPuntoVenta, almacen)).map((f) => f.idLocal)
}

const toastErrorMock = vi.spyOn(toast, 'error')
const toastExitoMock = vi.spyOn(toast, 'exito')
const toastAdvertenciaMock = vi.spyOn(toast, 'advertencia')

beforeEach(() => {
  registrarMock.mockReset()
  registrarMock.mockResolvedValue(undefined)
  listarMock.mockReset()
  toastErrorMock.mockClear()
  toastExitoMock.mockClear()
  toastAdvertenciaMock.mockClear()
})

describe('generarUuid', () => {
  it('sin crypto.randomUUID arma un UUID versión 4', () => {
    vi.stubGlobal('crypto', {})
    try {
      expect(generarUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('encolarFaltante', () => {
  it('rechaza cuando el almacén no persiste', async () => {
    await expect(encolarFaltante(faltante(), almacenFake(false))).rejects.toThrow('No se pudo guardar el faltante en este equipo.')
  })
})

describe('enviarFaltantes', () => {
  it('manda idArticulo o texto según el caso y saca de la cola lo enviado', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    await encolarFaltante(
      faltante({ idLocal: 'b', fecha: '2026-12-07T11:00:00.000Z', idArticulo: null, codigo: null, descripcion: 'Leche', observacion: null }),
      almacen,
    )

    await enviarFaltantes(7, almacen)

    expect(registrarMock.mock.calls.map((c) => c[0])).toEqual([
      { idLocal: 'a', idArticulo: 5, observacion: 'Pidió dos', fecha: '2026-12-07T10:00:00.000Z', idUsuario: 4 },
      { idLocal: 'b', texto: 'Leche', fecha: '2026-12-07T11:00:00.000Z', idUsuario: 4 },
    ])
    expect(registrarMock.mock.calls[0][1]).toBeInstanceOf(AbortSignal)
    expect(await idsEnCola(almacen)).toEqual([])
  })

  it('con la cola vacía no llama a la red', async () => {
    await enviarFaltantes(7, almacenFake())
    expect(registrarMock).not.toHaveBeenCalled()
  })

  it('solo envía los del punto de venta pedido', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    await encolarFaltante(faltante({ idLocal: 'otro', idPuntoVenta: 8 }), almacen)

    await enviarFaltantes(7, almacen)

    expect(registrarMock).toHaveBeenCalledTimes(1)
    expect(await idsEnCola(almacen, 8)).toEqual(['otro'])
  })

  it.each([400, 409])('un %i descarta el faltante y lo nombra en un error', async (estado) => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    registrarMock.mockRejectedValue(new ErrorApi(estado, 'error', 'No existe.'))

    await enviarFaltantes(7, almacen)

    expect(await idsEnCola(almacen)).toEqual([])
    expect(toastErrorMock).toHaveBeenCalledWith('No se pudo registrar el faltante «Fernet 1 L»: No existe.')
  })

  it.each([
    ['red', new ErrorDeRed(new TypeError('x'))],
    ['401', new ErrorApi(401, 'no_autenticado', 'x')],
    ['403', new ErrorApi(403, 'error', 'x')],
    ['404', new ErrorApi(404, 'no_encontrado', 'x')],
    ['408', new ErrorApi(408, 'error', 'x')],
    ['429', new ErrorApi(429, 'error', 'x')],
    ['503', new ErrorApi(503, 'error', 'x')],
  ])('un fallo de %s conserva el faltante sin error', async (_, error) => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    registrarMock.mockRejectedValue(error)

    await enviarFaltantes(7, almacen)

    expect(await idsEnCola(almacen)).toEqual(['a'])
    expect(toastErrorMock).not.toHaveBeenCalled()
  })

  it('un envío que no responde vence, aborta la solicitud y conserva el faltante', async () => {
    vi.useFakeTimers()
    try {
      const almacen = almacenFake()
      await encolarFaltante(faltante(), almacen)
      registrarMock.mockReturnValue(new Promise(() => {}))

      const envio = enviarFaltantes(7, almacen)
      await vi.advanceTimersByTimeAsync(TIEMPO_LIMITE_DE_RED_MS)
      await envio

      expect((registrarMock.mock.calls[0][1] as AbortSignal).aborted).toBe(true)
      expect(await idsEnCola(almacen)).toEqual(['a'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('un 5xx de un faltante no frena a los siguientes', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    await encolarFaltante(faltante({ idLocal: 'b', fecha: '2026-12-07T11:00:00.000Z' }), almacen)
    registrarMock.mockRejectedValueOnce(new ErrorApi(500, 'error', 'x'))

    await enviarFaltantes(7, almacen)

    expect(await idsEnCola(almacen)).toEqual(['a'])
  })

  it('dos pedidos a la vez comparten el envío y el segundo no duplica la solicitud', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)

    await Promise.all([enviarFaltantes(7, almacen), enviarFaltantes(7, almacen)])

    expect(registrarMock).toHaveBeenCalledTimes(1)
  })

  it('suma lo enviado a la copia de pendientes que ya existía', async () => {
    const almacen = almacenFake()
    await guardarPendientes(7, { items: [delServidor()], pendientes: 1, repuestos: 2 }, almacen)
    await encolarFaltante(faltante(), almacen)

    await enviarFaltantes(7, almacen)

    const guardados = await leerPendientesGuardados(7, almacen)
    expect(guardados?.items.map((i) => i.idLocal)).toEqual(['a', 's'])
    expect(guardados?.pendientes).toBe(2)
    expect(guardados?.repuestos).toBe(2)
  })
})

describe('enviarYAvisar', () => {
  it('enviado avisa "Faltante registrado."', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    await enviarYAvisar(faltante(), almacen)
    expect(toastExitoMock).toHaveBeenCalledWith('Faltante registrado.')
    expect(toastAdvertenciaMock).not.toHaveBeenCalled()
  })

  it('sin red avisa que se envía al sincronizar', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    registrarMock.mockRejectedValue(new ErrorDeRed(new TypeError('x')))
    await enviarYAvisar(faltante(), almacen)
    expect(toastAdvertenciaMock).toHaveBeenCalledWith('Faltante guardado. Se envía al sincronizar.')
    expect(toastExitoMock).not.toHaveBeenCalled()
  })

  it('rechazado solo muestra el error', async () => {
    const almacen = almacenFake()
    await encolarFaltante(faltante(), almacen)
    registrarMock.mockRejectedValue(new ErrorApi(400, 'error', 'x'))
    await enviarYAvisar(faltante(), almacen)
    expect(toastExitoMock).not.toHaveBeenCalled()
    expect(toastAdvertenciaMock).not.toHaveBeenCalled()
  })
})

describe('cargarPendientes', () => {
  it('guarda la respuesta del servidor y la devuelve cuando después no hay red', async () => {
    const almacen = almacenFake()
    const listado: ListadoDeFaltantes = { items: [delServidor()], pendientes: 1, repuestos: 0 }
    listarMock.mockResolvedValueOnce(listado)
    expect(await cargarPendientes(7, almacen)).toEqual(listado)

    listarMock.mockRejectedValue(new ErrorDeRed(new TypeError('x')))
    expect(await cargarPendientes(7, almacen)).toEqual(listado)
    expect(await cargarPendientes(8, almacen)).toBeNull()
  })
})

describe('copia de pendientes frente a un envío', () => {
  const anterior: ListadoDeFaltantes = { items: [delServidor()], pendientes: 1, repuestos: 0 }

  async function conCopiaYUnoEnCola() {
    const almacen = almacenFake()
    await guardarPendientes(7, anterior, almacen)
    await encolarFaltante(faltante(), almacen)
    return almacen
  }

  async function idsEnCopia(almacen: AlmacenDeClavesMultiples) {
    return (await leerPendientesGuardados(7, almacen))?.items.map((i) => i.idLocal)
  }

  it('una respuesta pedida antes del envío no borra de la copia lo recién enviado', async () => {
    const almacen = await conCopiaYUnoEnCola()
    let responder: (listado: ListadoDeFaltantes) => void = () => {}
    listarMock.mockReturnValue(new Promise<ListadoDeFaltantes>((resolver) => (responder = resolver)))
    const carga = cargarPendientes(7, almacen)

    await enviarFaltantes(7, almacen)
    responder(anterior)
    await carga

    expect(await idsEnCopia(almacen)).toEqual(['a', 's'])
  })

  it('una respuesta pedida después del envío sí reemplaza la copia', async () => {
    const almacen = await conCopiaYUnoEnCola()
    await enviarFaltantes(7, almacen)
    listarMock.mockResolvedValue({ items: [], pendientes: 0, repuestos: 2 })

    await cargarPendientes(7, almacen)

    expect(await idsEnCopia(almacen)).toEqual([])
  })

  it('una escritura de la copia todavía en curso no pisa lo que se envía mientras tanto', async () => {
    const almacen = await conCopiaYUnoEnCola()
    const escribir = almacen.escribir.bind(almacen)
    let soltar: () => void = () => {}
    const retenida = new Promise<void>((resolver) => (soltar = resolver))
    let retener = true
    almacen.escribir = async <T,>(clave: string, valor: T) => {
      if (retener && clave.startsWith('faltantes:pendientes:')) {
        retener = false
        await retenida
      }
      return escribir(clave, valor)
    }
    const escritura = prepararCopiaDePendientes(7, almacen)(anterior)

    const envio = enviarFaltantes(7, almacen)
    await vi.waitFor(() => expect(registrarMock).toHaveBeenCalled())
    await new Promise((resolver) => setTimeout(resolver, 0))
    soltar()
    await Promise.all([escritura, envio])

    expect(await idsEnCopia(almacen)).toEqual(['a', 's'])
  })
})

describe('filas, contadores y veces pendiente', () => {
  const listado: ListadoDeFaltantes = {
    items: [delServidor(), delServidor({ idLocal: 'r', repuesto: true, fecha: '2026-12-05T10:00:00.000Z' }), delServidor({ idLocal: 'a' })],
    pendientes: 2,
    repuestos: 1,
  }
  const cola = [faltante(), faltante({ idLocal: 'b', fecha: '2026-12-08T10:00:00.000Z' })]

  it('une servidor y cola sin duplicar por idLocal, lo más nuevo primero', () => {
    expect(filasDeFaltantes(listado, cola, true).map((f) => [f.idLocal, f.situacion])).toEqual([
      ['b', 'sincronizar'],
      ['s', 'pendiente'],
      ['a', 'pendiente'],
      ['r', 'repuesto'],
    ])
  })

  it('sin la cola local quedan solo las del servidor', () => {
    expect(filasDeFaltantes(listado, cola, false).map((f) => f.idLocal)).toEqual(['s', 'a', 'r'])
  })

  it('cuenta lo encolado como pendiente', () => {
    expect(conteosDeFaltantes(listado, cola)).toEqual({ pendientes: 3, repuestos: 1, todos: 4 })
    expect(vecesPendiente(5, listado, cola)).toBe(3)
    expect(vecesPendiente(6, listado, cola)).toBe(0)
  })
})

describe('fechaDeFaltante', () => {
  const ahora = new Date(2026, 11, 7, 19, 0)

  it('dice Hoy, Ayer o la fecha corta', () => {
    expect(fechaDeFaltante(new Date(2026, 11, 7, 10, 42).toISOString(), ahora)).toBe('Hoy 10:42')
    expect(fechaDeFaltante(new Date(2026, 11, 6, 19, 30).toISOString(), ahora)).toBe('Ayer 19:30')
    expect(fechaDeFaltante(new Date(2026, 11, 1, 8, 5).toISOString(), ahora)).toBe('01/12/26')
  })
})
