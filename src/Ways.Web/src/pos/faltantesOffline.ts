/**
 * Cola local de faltantes del POS y copia del último listado de pendientes del servidor. Cada faltante tiene su propia
 * clave, así que dos pantallas que encolan o envían a la vez no se pisan un arreglo compartido. La cola es independiente
 * del outbox de ventas: no participa de la rendición ni del cierre de turno.
 */
import { clienteDeFaltantesPos } from '../api/faltantes'
import type { Faltante, ListadoDeFaltantes, SolicitudDeFaltante } from '../api/faltantes'
import { ErrorApi } from '../api/cliente'
import { toast } from '../toasts/toasts'
import { crearAlmacenIndexedDb } from './almacenPos'
import type { AlmacenDeClavesMultiples } from './almacenPos'
import { conTiempoLimite } from './tiempoLimite'

const PREFIJO_DE_COLA = 'faltantes:cola:'
const PREFIJO_DE_PENDIENTES = 'faltantes:pendientes:'

export const MENSAJE_DE_FALTANTE_REGISTRADO = 'Faltante registrado.'
export const MENSAJE_DE_FALTANTE_GUARDADO = 'Faltante guardado. Se envía al sincronizar.'

export const almacenDeFaltantes: AlmacenDeClavesMultiples = crearAlmacenIndexedDb()

export type FaltanteEnCola = {
  idLocal: string
  idPuntoVenta: number
  fecha: string
  idArticulo: number | null
  codigo: string | null
  descripcion: string
  observacion: string | null
  cargo: string
  /** Quién lo registró: el envío puede ocurrir con otro usuario en sesión. */
  idUsuario: number
}

/** El servidor exige un UUID: sin `crypto.randomUUID` se arma uno con la misma forma (versión 4). */
export function generarUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (marca) => {
    const azar = Math.floor(Math.random() * 16)
    return (marca === 'x' ? azar : (azar & 0x3) | 0x8).toString(16)
  })
}

const oyentes = new Set<() => void>()

/** Avisa cuando la cola cambia: al encolar, al enviar y al descartar un rechazo. */
export function alCambiarFaltantes(oyente: () => void): () => void {
  oyentes.add(oyente)
  return () => {
    oyentes.delete(oyente)
  }
}

function avisarCambio() {
  oyentes.forEach((oyente) => oyente())
}

/** Los faltantes sin enviar de un punto de venta, del más viejo al más nuevo. */
export async function leerColaDeFaltantes(idPuntoVenta: number, almacen = almacenDeFaltantes): Promise<FaltanteEnCola[]> {
  const entradas = await almacen.leerPrefijo<FaltanteEnCola>(PREFIJO_DE_COLA)
  return entradas
    .map((entrada) => entrada.valor)
    .filter((faltante) => faltante.idPuntoVenta === idPuntoVenta)
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
}

/** Resuelve solo con el faltante releído del almacén; en cualquier otro caso rechaza. */
export async function encolarFaltante(faltante: FaltanteEnCola, almacen = almacenDeFaltantes): Promise<void> {
  const clave = PREFIJO_DE_COLA + faltante.idLocal
  const escrito = await almacen.escribir(clave, faltante)
  if (!escrito || (await almacen.leer<FaltanteEnCola>(clave)) === null) {
    throw new Error('No se pudo guardar el faltante en este equipo.')
  }
  avisarCambio()
}

export function leerPendientesGuardados(idPuntoVenta: number, almacen = almacenDeFaltantes): Promise<ListadoDeFaltantes | null> {
  return almacen.leer<ListadoDeFaltantes>(PREFIJO_DE_PENDIENTES + idPuntoVenta)
}

export async function guardarPendientes(idPuntoVenta: number, listado: ListadoDeFaltantes, almacen = almacenDeFaltantes): Promise<void> {
  await almacen.escribir(PREFIJO_DE_PENDIENTES + idPuntoVenta, listado)
}

/** Faltantes que el servidor confirmó en esta ejecución, por punto de venta. */
const enviosConfirmados = new Map<number, number>()

let escrituraDeCopia: Promise<unknown> = Promise.resolve()

/** Las escrituras de la copia de pendientes van en fila: sumar un enviado lee y reescribe la copia entera. */
function enFila(escritura: () => Promise<void>): Promise<void> {
  const siguiente = escrituraDeCopia.catch(() => undefined).then(escritura)
  escrituraDeCopia = siguiente
  return siguiente
}

/**
 * Se llama antes de pedir los pendientes y devuelve cómo guardar la respuesta. No guarda nada si desde el pedido se
 * confirmó un envío (la respuesta puede no traerlo) o si `vigente` dice que quien la pidió ya la descartó.
 */
export function prepararCopiaDePendientes(idPuntoVenta: number, almacen = almacenDeFaltantes) {
  const enviosAlPedir = enviosConfirmados.get(idPuntoVenta)
  return (listado: ListadoDeFaltantes, vigente: () => boolean = () => true): Promise<void> =>
    enFila(async () => {
      if (!vigente() || enviosConfirmados.get(idPuntoVenta) !== enviosAlPedir) return
      await guardarPendientes(idPuntoVenta, listado, almacen)
    })
}

/** Los pendientes del servidor; sin respuesta, la última copia guardada (o `null` si nunca hubo una). */
export async function cargarPendientes(idPuntoVenta: number, almacen = almacenDeFaltantes): Promise<ListadoDeFaltantes | null> {
  const guardarCopia = prepararCopiaDePendientes(idPuntoVenta, almacen)
  try {
    const listado = await conTiempoLimite(() => clienteDeFaltantesPos.listar('pendientes'))
    await guardarCopia(listado)
    return listado
  } catch {
    return leerPendientesGuardados(idPuntoVenta, almacen)
  }
}

function solicitudDe(faltante: FaltanteEnCola): SolicitudDeFaltante {
  return {
    idLocal: faltante.idLocal,
    ...(faltante.idArticulo !== null ? { idArticulo: faltante.idArticulo } : { texto: faltante.descripcion }),
    ...(faltante.observacion !== null ? { observacion: faltante.observacion } : {}),
    fecha: faltante.fecha,
    idUsuario: faltante.idUsuario,
  }
}

function comoPendienteDelServidor({ idPuntoVenta: _, idUsuario: __, ...faltante }: FaltanteEnCola): Faltante {
  return { ...faltante, id: 0, repuesto: false }
}

/** Un faltante recién enviado se suma a la copia guardada para que siga en la lista si se corta la conexión. */
async function sumarALosPendientesGuardados(faltante: FaltanteEnCola, almacen: AlmacenDeClavesMultiples): Promise<void> {
  const guardados = await leerPendientesGuardados(faltante.idPuntoVenta, almacen)
  if (guardados === null || guardados.items.some((item) => item.idLocal === faltante.idLocal)) return
  await guardarPendientes(
    faltante.idPuntoVenta,
    { ...guardados, items: [comoPendienteDelServidor(faltante), ...guardados.items], pendientes: guardados.pendientes + 1 },
    almacen,
  )
}

export type ResultadoDeEnvioDeFaltantes = { enviados: Set<string>; rechazados: Set<string> }

function esRechazoDefinitivo(error: unknown): error is ErrorApi {
  return error instanceof ErrorApi && (error.estado === 400 || error.estado === 409)
}

/** Un 408 o un 5xx puede ser de ese faltante solo: se sigue con el resto. Lo demás cortaría igual a todos. */
function permiteSeguir(error: unknown): boolean {
  return error instanceof ErrorApi && (error.estado === 408 || error.estado >= 500)
}

async function enviarUnaPasada(idPuntoVenta: number, almacen: AlmacenDeClavesMultiples, resultado: ResultadoDeEnvioDeFaltantes) {
  for (const faltante of await leerColaDeFaltantes(idPuntoVenta, almacen)) {
    try {
      await conTiempoLimite((senal) => clienteDeFaltantesPos.registrar(solicitudDe(faltante), senal))
    } catch (error) {
      if (esRechazoDefinitivo(error)) {
        await almacen.eliminar(PREFIJO_DE_COLA + faltante.idLocal)
        resultado.rechazados.add(faltante.idLocal)
        toast.error(`No se pudo registrar el faltante «${faltante.descripcion}»: ${error.message}`)
        avisarCambio()
        continue
      }
      if (permiteSeguir(error)) continue
      return
    }
    enviosConfirmados.set(faltante.idPuntoVenta, (enviosConfirmados.get(faltante.idPuntoVenta) ?? 0) + 1)
    await enFila(() => sumarALosPendientesGuardados(faltante, almacen))
    await almacen.eliminar(PREFIJO_DE_COLA + faltante.idLocal)
    resultado.enviados.add(faltante.idLocal)
    avisarCambio()
  }
}

type EnvioEnCurso = { promesa: Promise<ResultadoDeEnvioDeFaltantes>; otraPasada: boolean }
const enviosEnCurso = new Map<number, EnvioEnCurso>()

/**
 * Envía la cola de un punto de venta. Hay un solo envío en vuelo por punto de venta: un pedido que llega mientras tanto
 * agrega otra pasada y comparte el resultado. Con la cola vacía no hace ninguna llamada de red.
 */
export function enviarFaltantes(idPuntoVenta: number, almacen = almacenDeFaltantes): Promise<ResultadoDeEnvioDeFaltantes> {
  const enCurso = enviosEnCurso.get(idPuntoVenta)
  if (enCurso) {
    enCurso.otraPasada = true
    return enCurso.promesa
  }

  const envio = { otraPasada: false } as EnvioEnCurso
  enviosEnCurso.set(idPuntoVenta, envio)
  envio.promesa = (async () => {
    const resultado: ResultadoDeEnvioDeFaltantes = { enviados: new Set(), rechazados: new Set() }
    try {
      do {
        envio.otraPasada = false
        await enviarUnaPasada(idPuntoVenta, almacen, resultado)
      } while (envio.otraPasada)
      return resultado
    } finally {
      enviosEnCurso.delete(idPuntoVenta)
    }
  })()
  return envio.promesa
}

/** Envía un faltante ya encolado y avisa cómo quedó. Un rechazo definitivo ya lo anuncia el envío. */
export async function enviarYAvisar(faltante: FaltanteEnCola, almacen = almacenDeFaltantes): Promise<void> {
  const resultado = await enviarFaltantes(faltante.idPuntoVenta, almacen).catch(() => null)
  if (resultado?.rechazados.has(faltante.idLocal)) return
  if (resultado?.enviados.has(faltante.idLocal)) toast.exito(MENSAJE_DE_FALTANTE_REGISTRADO)
  else toast.advertencia(MENSAJE_DE_FALTANTE_GUARDADO)
}

export type SituacionDeFaltante = 'pendiente' | 'sincronizar' | 'repuesto'

export type FilaDeFaltante = Omit<Faltante, 'id' | 'repuesto'> & { situacion: SituacionDeFaltante }

function sinEnviar(listado: ListadoDeFaltantes | null, cola: FaltanteEnCola[]): FaltanteEnCola[] {
  const delServidor = new Set(listado?.items.map((item) => item.idLocal))
  return cola.filter((faltante) => !delServidor.has(faltante.idLocal))
}

/** Las filas de un filtro, lo más nuevo primero: lo del servidor más lo encolado (que no cuenta como repuesto). */
export function filasDeFaltantes(
  listado: ListadoDeFaltantes | null,
  cola: FaltanteEnCola[],
  conColaLocal: boolean,
): FilaDeFaltante[] {
  const delServidor: FilaDeFaltante[] = (listado?.items ?? []).map(({ id: _, repuesto, ...item }) => ({
    ...item,
    situacion: repuesto ? 'repuesto' : 'pendiente',
  }))
  const locales: FilaDeFaltante[] = conColaLocal
    ? sinEnviar(listado, cola).map(({ idPuntoVenta: _, ...faltante }) => ({ ...faltante, situacion: 'sincronizar' }))
    : []
  return [...locales, ...delServidor].sort((a, b) => Date.parse(b.fecha) - Date.parse(a.fecha))
}

export function conteosDeFaltantes(listado: ListadoDeFaltantes | null, cola: FaltanteEnCola[]) {
  const pendientes = (listado?.pendientes ?? 0) + sinEnviar(listado, cola).length
  const repuestos = listado?.repuestos ?? 0
  return { pendientes, repuestos, todos: pendientes + repuestos }
}

/** Cuántas veces está pendiente un artículo, según la copia del servidor más la cola local. */
export function vecesPendiente(idArticulo: number, listado: ListadoDeFaltantes | null, cola: FaltanteEnCola[]): number {
  return filasDeFaltantes(listado, cola, true).filter((fila) => fila.idArticulo === idArticulo && fila.situacion !== 'repuesto').length
}
