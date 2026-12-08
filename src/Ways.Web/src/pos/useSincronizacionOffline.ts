/**
 * Orquestación de la venta offline del POS de escritorio (stage-pos-venta-offline-web, Parte A/C):
 * carga la instantánea persistida apenas monta (sobrevive un restart, goal A), y corre un ciclo
 * — al montar, cada `intervaloMs`, en el evento `online` del navegador y a pedido del cajero
 * (`sincronizarAhora`) — que (1)
 * drena el outbox EN ORDEN, (2) refresca la instantánea si hay señal, y (3) repone el bloque de
 * numeración si está bajo, y (4) rinde el estado de la cola local al servidor para que el cierre
 * de turno pueda verificarlo, todo en un único lugar para que las tareas nunca corran
 * entrelazadas entre sí (ver `encolarOperacion`, más abajo). El módulo de negocio puro
 * (`instantaneaOffline.ts`/`outboxOffline.ts`/`reglasOffline.ts`) no sabe nada de React ni de
 * timers — este hook es la única pieza con estado/efectos.
 */
import { useEffect, useRef, useState } from 'react'
import type { AlmacenClaveValor, AlmacenDeClavesMultiples } from './almacenPos'
import { crearAlmacenIndexedDb } from './almacenPos'
import {
  conClienteEnInstantanea,
  epocaDeSesionLocalActual,
  esInstantaneaValida,
  guardarInstantaneaLocal,
  leerInstantaneaLocal,
  resolverDocumentoOffline,
  sanearCombosDeInstantanea,
  todasLasLineasTienenPrecioOffline,
  type InstantaneaLocal,
} from './instantaneaOffline'
import {
  admisibilidadDeVentaOffline,
  agregarAOutbox,
  agregarARechazada,
  construirNumeroVisible,
  ErrorDePersistenciaOffline,
  generarIdLocal,
  guardarBloque,
  leerBloque,
  leerOutbox,
  leerRechazadas,
  necesitaReponerBloque,
  numerosDisponibles,
  quitarDeOutbox,
  quitarDeRechazada,
  tomarProximoNumero,
  type BloqueDeNumeracionLocal,
  type MotivoRechazoOffline,
  type VentaEnCola,
  type VentaRechazada,
} from './outboxOffline'
import { enviarFaltantes } from './faltantesOffline'
import {
  agregarCobroSinVenta,
  apartadoPendienteDeSincronizar,
  borrarReservaDeCobro,
  conCandadoDeReserva,
  contarApartadosPendientes,
  esLaMismaReserva,
  guardarReservaDeCobro,
  leerCobrosSinVenta,
  leerReservaDeCobro,
  marcarCobroSinVentaSincronizado,
  nuevoDuenoDeReserva,
  reservaEsElProximoDelBloque,
  reservaYaSeVendio,
  type CobroSinVenta,
  type ReservaDeCobro,
  type ReservaLeida,
} from './reservaDeCobro'
import { INTERVALO_DE_SINCRONIZACION_MS } from './intervaloDeSincronizacion'
import { conTiempoLimite, ErrorDeTiempoAgotado } from './tiempoLimite'
import { crearDisparadorDeLote, ventaNecesitaElLote } from './loteDeFacturacion'
import { mensajeDeRechazoDeAjusteManualAlDrenar } from '../api/ajusteManual'
import { calcularTotalesDeLineaConCombo } from '../api/combos'
import { clienteDePos } from '../api/pos'
import { clienteDeFacturacionFiscal } from '../api/facturacionFiscal'
import { clienteDeVentas } from '../api/ventas'
import { clienteDeCobrosMercadoPago } from '../api/cobrosMercadoPago'
import { clienteDeClientes } from '../api/clientes'
import { consumoCuentaCorriente, superaLimiteDeCredito } from '../api/pagos'
import { ErrorApi, ErrorDeRed } from '../api/cliente'
import type { ClienteListado, ComportamientoMedioPago, ComprobanteEmitido, FiscalDeVenta, InstantaneaDePos, LineaDeVenta, SolicitudDeRendicionDeCola, SolicitudDeVenta } from '../api/tipos'

/** Tope de espera del ciclo de arranque antes de habilitar la venta: con una red que cuelga, la
 * venta se habilita igual con la instantánea que haya y el ciclo sigue en segundo plano. */
export const LIMITE_DE_SINCRONIZACION_INICIAL_MS = 15_000

/** Con una instantánea local utilizable, el arranque no retiene la venta más que esto: con una red
 * lenta se vende con la copia local y el ciclo sigue en segundo plano. */
export const LIMITE_DE_SINCRONIZACION_INICIAL_CON_COPIA_LOCAL_MS = 3_000

/** La guarda de cierre de turno del servidor rechaza un reporte de rendición de más de 5 minutos
 * (`ReglaDeRendicionDeCola.VentanaDeFrescura`) sobre el bloque vivo. El intervalo de sincronización
 * es de 10 minutos, así que la rendición tiene su propio período, más corto y por debajo de esa
 * ventana: sin esto, un cierre desde otra máquina quedaría bloqueado por un
 * reporte vencido de este dispositivo. Es un POST chico, y sin bloque local no sale nada. */
export const INTERVALO_DE_RENDICION_MS = 2 * 60_000

/** Tamaño de bloque a reponer: el tope del servidor (`CantidadMaxima` = 500). Con la venta local
 * cada cobro local consume un número del bloque, y cada reposición descarta lo que le
 * quedaba al anterior (menos de `UMBRAL_DE_REPOSICION` = 20, ver `reponerBloque`): con 500 ese
 * hueco queda por debajo del 4% de los números reservados. El costo es el hueco de un dispositivo
 * que deja de sincronizar para siempre (hasta 500 números), aceptado igual que el resto de los
 * huecos de numeración del sistema (doc 10 §4). */
const CANTIDAD_A_RESERVAR = 500

const CODIGO_TIPO_COMPROBANTE_OFFLINE = 'TX'

/** Tope de la descarga de la instantánea: el catálogo completo, sin paginar, pesa cientos de KB
 * (`ServicioDeInstantaneaDePos`). Sin tope, una descarga colgada retiene el ciclo único para
 * siempre — sin drenado periódico ni "Sincronizar ahora". La request no se aborta: solo se deja de
 * esperarla. */
const TIEMPO_LIMITE_DE_INSTANTANEA_MS = 30_000

/** Tope de la reserva de numeración. Más largo que el de las demás requests a propósito: corre en
 * segundo plano (el cajero no la espera mientras el bloque en uso tenga números) y una reserva que
 * el servidor comprometió pero cuya respuesta se descartó deja un bloque vivo que este dispositivo
 * nunca conoce ni rinde — que después bloquea el cierre de turno hasta un forzado supervisado. */
const TIEMPO_LIMITE_DE_RESERVA_MS = 15_000

/** Rechazos de la rendición que dicen que el bloque local ya no es el vivo del servidor
 * (`ServicioDeRendicionDeCola`). */
const CODIGOS_DE_BLOQUE_YA_NO_VIVO = new Set(['rendicion_sin_bloque_vivo', 'rendicion_de_bloque_reemplazado'])

/** Tope de la consulta del límite de crédito antes de encolar una venta con cuenta corriente: el
 * cajero la espera con el cliente adelante, así que es más corto que el de las requests de fondo. */
export const TIEMPO_LIMITE_DE_VERIFICACION_DE_CREDITO_MS = 3_000

const ESTADOS_QUE_RECHAZAN_LA_CONSULTA_DE_CREDITO = new Set([400, 403, 404])

/** Qué hacer con una venta en cuenta corriente que el servidor rechazó por límite al drenar: el
 * ticket ya se entregó, así que hay que hacerle lugar en la cuenta y volver a enviarla. */
export const INDICACION_DE_LIMITE_EXCEDIDO_AL_DRENAR =
  'Registrá un pago a cuenta del cliente o pedí a un supervisor que amplíe su límite de crédito, y después tocá "Reintentar".'

/** `limiteDeCreditoNoValidado` es `true` solo para una venta con cuenta corriente que se encoló sin
 * respuesta del servidor sobre el límite; `false` en cualquier otro caso. */
/** Resultado de apartar el número de una venta cobrada con Mercado Pago: el `proximo` del bloque, sin consumirlo. */
export type ReservaDeNumeroParaCobro =
  | { ok: true; numero: number; dueno: string }
  | { ok: false; motivo: 'sin_numeracion' | 'error_al_guardar' | 'cobro_en_curso' }

export type EncoladoOffline =
  | { ok: true; idLocal: string; numeroVisible: string; numero: number; limiteDeCreditoNoValidado: boolean }
  | { ok: false; motivo: MotivoRechazoOffline }

export type ParametrosDeSincronizacionOffline = {
  /** `null` sin punto de venta de sesión — el hook queda inerte (sin timers, sin fetches). */
  idPuntoVenta: number | null
  /** `false` bajo `?idPresupuesto=` u otro modo donde la venta offline no aplica — mismo criterio
   * que el resto de los efectos de `Pos.tsx` gateados por `modoPresupuesto`. */
  activo: boolean
  /** Inyectable para tests — default `crearAlmacenIndexedDb()` (IndexedDB real). */
  almacen?: AlmacenClaveValor
  /** Inyectable para tests — default: el almacén propio de `faltantesOffline.ts`. */
  almacenDeFaltantes?: AlmacenDeClavesMultiples
  /** Período del ciclo automático — default `INTERVALO_DE_SINCRONIZACION_MS` (fijo, 10 minutos);
   * solo los tests lo acortan. */
  intervaloMs?: number
  /** `true` (default) bloquea la venta hasta que termina el ciclo de arranque
   * (`sincronizacionInicialPendiente`). `Pos.tsx` lo apaga fuera del POS de escritorio: la
   * instantánea es solo de dispositivo (`GET /api/pos/instantanea` exige `RequiereDispositivo`), así
   * que en la app web esperar ese ciclo no traería nada. El ciclo corre igual. */
  sincronizarAntesDeVender?: boolean
}

/** Lo que una pasada aprendió del servidor: `respondio` si alguna venta recibió respuesta (prueba de conexión) y
 * `necesitaLote` si alguna de esas respuestas dejó una facturación por procesar (`ventaNecesitaElLote`). */
type PruebaDeServidor = { respondio: boolean; necesitaLote: boolean }

/** `apartadosSinSincronizar`: cobros de Mercado Pago apartados en este dispositivo que el servidor todavía no marcó `sin_venta`. */
export type EstadoDeColaLocal = { pendientes: number; conError: number; apartadosSinSincronizar: number }

export type ResultadoDeSincronizacionOffline = {
  instantanea: InstantaneaDePos | null
  /** Hora local de la última verificación exitosa de `instantanea` contra el servidor (un `200` o un
   * `304`) — la que corresponde mostrar como vejez de los datos locales. `null` sin instantánea. */
  verificadaEn: string | null
  /** Cuántas veces el servidor respondió el pedido de la instantánea (un `200` o un `304`) desde que
   * montó el hook: cada incremento prueba que hay red. Cargar la copia local no lo mueve. */
  verificacionesConElServidor: number
  /** `true` cuando ya se leyó la copia persistida de este punto de venta, haya o no una instantánea en ella: antes, un `instantanea` en
   * `null` todavía puede ser solo una lectura que no terminó. */
  copiaLocalLeida: boolean
  outboxCount: number
  /** Señal proactiva para la UI (avisar que se vende con la copia local, buscar clientes solo en
   * esa copia) ANTES de un intento, no solo
   * después de que falle — arranca en `navigator.onLine` (optimista:
   * un `false` de entrada bloquearía la primera venta del día sin necesidad) y se corrige con el
   * resultado real del primer ciclo. Nunca es la fuente de verdad del fallback de escaneo/precio/
   * checkout (esa sigue siendo el `ErrorDeRed` real de cada intento) — solo gatea qué opciones
   * mostrar antes de intentar. */
  enLinea: boolean
  /** Ventas que el servidor rechazó de forma PERMANENTE al drenar (un 4xx real — nunca un 5xx ni
   * un `ErrorDeRed`, ambos transitorios, ver `drenarOutbox`) — se sacaron del outbox para no
   * bloquear el drenado del resto de la cola, pero NUNCA se descartan en silencio: quedan acá,
   * visibles con su error real, hasta que el cajero las resuelva a mano con
   * `reintentarVentaConError` (reenvío idéntico — seguro por `numeroPreasignado` + contenido) o
   * `descartarVentaConError` (judgment-day ronda 2, WARNING — antes de este fix no existía
   * ninguna función para resolver una entrada de esta lista). Bloquea el cierre de turno igual
   * que `outboxCount` (ver `irACerrarCaja` en `Pos.tsx` y el gate de `CierreDeCaja.tsx`). `[]` sin
   * ninguna pendiente. */
  ventasConError: readonly VentaRechazada[]
  /** `true` mientras corre un ciclo completo (automático, de arranque o manual). */
  sincronizando: boolean
  /** `true` desde que el hook se activa hasta que termina el primer ciclo (o vence
   * `LIMITE_DE_SINCRONIZACION_INICIAL_MS`, o `LIMITE_DE_SINCRONIZACION_INICIAL_CON_COPIA_LOCAL_MS`
   * desde que aparece una instantánea local de este punto de venta) — `Pos.tsx` no habilita
   * "Cobrar" antes, para no vender con una instantánea vieja cuando hay red para refrescarla. Sin
   * red el ciclo termina enseguida y la venta se habilita con la instantánea que haya. */
  sincronizacionInicialPendiente: boolean
  /** Ciclo completo a pedido (drenar + refrescar la instantánea + reponer + rendir). Un pedido
   * mientras otro ciclo corre devuelve ese mismo ciclo: nunca corren dos a la vez. */
  sincronizarAhora: () => Promise<void>
  /** Drena el outbox, repone el bloque si está bajo (`reponerBloque`, solo con la cola vacía) y rinde la cola — sin
   * descargar la instantánea. Devuelve lo que queda pendiente según el almacén. */
  drenarAhora: () => Promise<EstadoDeColaLocal>
  /** Ver `registrarClienteEnLaCopiaLocal`. */
  registrarClienteEnLaCopiaLocal: (cliente: ClienteListado) => Promise<void>
  /** Pide al servidor procesar las facturaciones pendientes del punto de venta, sin esperar ni propagar
   * fallos (ver `crearDisparadorDeLote`). El drenado lo pide solo al terminar (siempre en un ciclo; tras una venta, si quedó algo por facturar); esto es
   * para una venta que salió sin pasar por el outbox, así que se llama después de que el servidor
   * respondió y no consulta `enLinea`. Recibe el estado fiscal de ESA respuesta y solo pide el lote si quedó
   * por procesar (`ventaNecesitaElLote`): con la factura ya resuelta, el lote ocuparía la serie fiscal para
   * nada. Sin punto de venta no hace nada. */
  procesarFacturaciones: (fiscal: Pick<FiscalDeVenta, 'estado'> | null | undefined) => void
  /** Con cuenta corriente, antes de tomar un número consulta el cliente al servidor (tope
   * `TIEMPO_LIMITE_DE_VERIFICACION_DE_CREDITO_MS`): si el pago supera el límite, o el servidor
   * rechaza la consulta, no encola nada ni consume número; sin respuesta, encola igual con
   * `limiteDeCreditoNoValidado: true`. El saldo que se compara suma la cuenta corriente de las
   * ventas de este cliente que siguen en el outbox. Nunca manda la venta online sin número. */
  encolarVentaOffline: (params: {
    solicitudBase: SolicitudDeVenta
    esConsumidorFinal: boolean
    /** Lista del cliente de la venta: cada línea se cobra con su precio en esta lista. */
    idListaPrecio: number
    pagos: readonly { comportamiento: ComportamientoMedioPago; importe: number }[]
    /** judgment-day ronda 1 (WARNING): la instantánea a usar para resolver precio/descuento de
     * cada línea — inyectable a propósito para que `Pos.tsx` pueda pasar la MISMA instantánea que
     * ya se usó para la vista previa que el cajero tiene en pantalla (congelada contra el refresco
     * en segundo plano, ver `Pos.tsx`), en vez de que este hook lea su propio estado `instantanea`
     * (que puede haberse refrescado DESPUÉS de esa vista previa). `undefined`/ausente cae al
     * estado interno del hook — comportamiento preexistente intacto para quien no tenga una vista
     * previa propia que congelar (p. ej. los tests de este mismo hook). */
    instantaneaCongelada?: InstantaneaDePos | null
    /** `true` si el llamador va a pedir `esperarRespuesta` de esta venta: el drenado guarda su respuesta
     * hasta que se la pide o vence el tope. Sin esto no se guarda nada. */
    interesadoEnLaRespuesta?: boolean
    /** El número que `reservarNumeroParaCobro` apartó para esta venta (cobrada con Mercado Pago): tiene que seguir siendo el próximo
     * del bloque. Si la reserva ya no coincide, la venta se rechaza con `reserva_de_cobro_perdida` sin encolar nada. */
    numeroReservado?: number
  }) => Promise<EncoladoOffline>
  /** Aparta el número de la venta (el `proximo` del bloque) SIN consumirlo: el cobro con QR se crea en el servidor con ese número y
   * el bloque avanza recién cuando la venta se encola (`encolarVentaOffline` con `numeroReservado`) o se emite online
   * (`consumirReservaDeCobro`). Mientras hay una reserva ninguna otra venta corre y el bloque no se repone. Nunca devuelve ok sin
   * haber confirmado la escritura. */
  reservarNumeroParaCobro: (idPuntoVenta: number) => Promise<ReservaDeNumeroParaCobro>
  /** Liga la reserva al cobro creado en el servidor. `false` si no se pudo guardar. */
  anotarCobroEnCurso: (datos: { numero: number; idCobro: number; idMedioPago: number; importe: number; dueno?: string }) => Promise<boolean>
  /** La reserva se cancela (cobro cancelado, vencido o no creado): el número no se consumió, así que no queda ningún hueco. Solo actúa
   * si `dueno` es el de la reserva guardada (por omisión, el de la que esta instancia apartó): nunca suelta la de otra pestaña. */
  soltarReservaDeCobro: (numero: number, dueno?: string) => Promise<boolean>
  /** La venta de ese número se registró por fuera del outbox (online): el bloque avanza más allá del número y la reserva se da de baja.
   * Mismo criterio de dueño que `soltarReservaDeCobro`. */
  consumirReservaDeCobro: (numero: number, dueno?: string) => Promise<boolean>
  /** Aparta un cobro aprobado sin venta en la lista durable "cobros sin venta" y libera la reserva (el número nunca se consumió: no
   * hay hueco). `false` si no quedó en la lista o si la reserva guardada es de otro cobro: en ese caso no se suelta nada. */
  apartarCobroSinVenta: (datos: { numero: number; dueno?: string; cobro: Omit<CobroSinVenta, 'apartadoEn'> }) => Promise<boolean>
  /** La lista durable de cobros apartados sin venta. */
  leerCobrosSinVenta: () => Promise<CobroSinVenta[]>
  /** Cuántos cobros apartados esperan que el servidor los marque `sin_venta` (se apartaron sin conexión o la llamada falló). Mientras
   * haya alguno no se inician cobros con Mercado Pago ni se cierra el turno. */
  apartadosSinSincronizar: number
  /** Reintenta en el servidor el apartado de cada cobro pendiente (también lo hace cada ciclo de sincronización) y devuelve cuántos
   * siguen pendientes. Una sola corrida a la vez. */
  sincronizarApartados: () => Promise<number>
  /** La reserva guardada, para retomarla tras una recarga; `null` si no hay o si su venta ya se encoló. `fueraDeBloque` avisa que su
   * número ya no es el próximo del bloque (el bloque cambió): la venta ya no puede llevarlo. */
  leerReservaDeCobro: () => Promise<ReservaLeida | null>
  /** Espera hasta `ms` la respuesta de `POST /api/ventas` de una venta encolada con `interesadoEnLaRespuesta`.
   * Resuelve `null` al vencer el tope, si el servidor la rechazó (la venta queda archivada), si el envío de la
   * cabeza falló de forma transitoria (red, tiempo agotado o 5xx: las ventas siguen en el outbox y se reintentan, sin
   * archivarse; también resuelven null las encoladas detrás de la cabeza, que esa pasada ya no envía), o si no hay nada que esperar; nunca rechaza. Al resolver (o vencer) la entrada se borra: una
   * respuesta posterior no queda guardada. */
  esperarRespuesta: (idLocal: string, ms: number) => Promise<ComprobanteEmitido | null>
  /** Cuenta corriente de las ventas de este cliente que siguen en el outbox: el saldo del servidor todavía no la incluye. */
  consumoPendienteDeCuentaCorriente: (idCliente: number) => Promise<number>
  /** judgment-day ronda 2 (WARNING): la salida real que `ventasConError` prometía y no tenía —
   * re-encola la venta rechazada AL FINAL del outbox para que el próximo drenado la reintente. Es
   * seguro incluso si el rechazo original fue real y persiste (el servidor la va a rechazar otra
   * vez con el mismo error, sin duplicar nada — `ExigirMismoContenido` dedupea por
   * `numeroPreasignado` + contenido). Idempotente por `idLocal`: si ya no está en `ventasConError`
   * (resuelta por otro reintento/otra pestaña), es un no-op que resuelve `true`. `false` si no se
   * pudo persistir el movimiento de forma durable — la venta queda intacta en `ventasConError`,
   * nunca se pierde. */
  reintentarVentaConError: (idLocal: string) => Promise<boolean>
  /** judgment-day ronda 2 (WARNING): la otra mitad de la salida real — descarta definitivamente
   * una venta que nunca va a sincronizar (un rechazo real que un reintento no va a curar). Nunca
   * se llama sin que el cajero haya confirmado explícitamente qué se descarta (la puerta de
   * confirmación vive en `Pos.tsx`, esta función no pregunta nada por su cuenta). `false` si no se
   * pudo persistir la baja de forma durable — la venta sigue visible en `ventasConError`. */
  descartarVentaConError: (idLocal: string) => Promise<boolean>
}

/** Enriquece cada línea con el precio congelado de la instantánea en la lista de la venta, en el
 * tramo que corresponde a SU cantidad y a la de su familia en el carrito
 * (`resolverDocumentoOffline` — la misma función que resuelve la vista previa en pantalla, para
 * que lo mostrado y lo cobrado no puedan diferir: este payload es el que el servidor cobra literal).
 * Una línea que un combo consumió suma `unidadesConsumidasPorCombo`, `ahorroDeCombo` e `idCombo`, las tres
 * o ninguna, junto al `precioUnitario` bruto y el `descuentoUnitario` de oferta de siempre. `null` si CUALQUIER línea no tiene precio en esa lista. Defensa
 * en profundidad únicamente: el gate real (todas o ninguna) es
 * `todasLasLineasTienenPrecioOffline`, ya evaluado por el llamador ANTES de invocar esto. */
function enriquecerLineasConPrecioOffline(lineas: LineaDeVenta[], instantanea: InstantaneaDePos, idListaPrecio: number): LineaDeVenta[] | null {
  const vigentes = resolverDocumentoOffline(lineas, instantanea, idListaPrecio).lineas
  const enriquecidas: LineaDeVenta[] = []
  for (const [indice, linea] of lineas.entries()) {
    const precios = vigentes[indice]
    if (!precios) return null
    // La línea por importe viaja con su importe y con el precio que cobró la caja (el importe con el porcentaje de la lista
    // derivada): el servidor no lo re-deriva con la lista de hoy. Sin descuento ni combo: no hay oferta sobre un importe.
    // El piso que cobró el dispositivo viaja como importe de línea (`ajustePorPiso`): el servidor lo graba tal cual y no lo recalcula
    // con el costo de hoy. La cuenta es la de la vista previa (`calcularTotalesDeLineaConCombo`), así que lo cobrado y lo mostrado coinciden.
    const { piso } = calcularTotalesDeLineaConCombo({
      cantidad: linea.cantidad,
      precioOriginal: precios.precioOriginal,
      descuentoUnitario: linea.importe !== undefined ? 0 : precios.descuentoUnitario,
      porcentaje: linea.ajusteManualPorcentaje,
      combo: precios.combo,
      descuentoDeLinea: precios.descuentoDeLinea,
      precioMinimoUnitario: precios.precioMinimoUnitario,
    })
    const conPiso = piso > 0 ? { ajustePorPiso: piso } : {}
    if (linea.importe !== undefined) {
      enriquecidas.push({ ...linea, precioUnitario: precios.precioOriginal, ...conPiso })
      continue
    }
    // El backend trata `precioUnitario` como precio de LISTA (bruto) y resta `descuentoUnitario`
    // de nuevo (`ServicioDeVentas.MaterializarItems` → `CalculadorDeTotales.Calcular`) — el mismo
    // contrato que el camino online (`PrecioOriginal`/`DescuentoUnitario`). Mandar `precioFinal`
    // (ya neto) restaba el descuento DOS VECES y sub-registraba toda venta offline con oferta.
    // Por eso el tramo solo aporta `descuentoUnitario`: `precioOriginal` es el bruto y no varía
    // con la cantidad. Con una oferta "solo múltiplos" el descuento viaja como importe de línea y en lugar del unitario
    // (el servidor rechaza los dos juntos): las unidades que no completan un grupo pagan el precio original.
    const { descuentoUnitario: _descuentoDeLaEntrada, ...sinDescuento } = linea
    enriquecidas.push({
      ...sinDescuento,
      precioUnitario: precios.precioOriginal,
      ...(precios.descuentoDeLinea !== undefined
        ? { descuentoDeOfertaDeLinea: precios.descuentoDeLinea }
        : { descuentoUnitario: precios.descuentoUnitario }),
      ...(precios.combo
        ? { unidadesConsumidasPorCombo: precios.combo.unidadesConsumidas, ahorroDeCombo: precios.combo.ahorro, idCombo: precios.combo.idCombo }
        : {}),
      ...conPiso,
    })
  }
  return enriquecidas
}

export function useSincronizacionOffline(params: ParametrosDeSincronizacionOffline): ResultadoDeSincronizacionOffline {
  const { idPuntoVenta, activo, intervaloMs = INTERVALO_DE_SINCRONIZACION_MS, sincronizarAntesDeVender = true } = params

  const almacenRef = useRef<AlmacenClaveValor>(params.almacen ?? crearAlmacenIndexedDb())
  // Desmontada la pantalla (al navegar, o al remontarse por `key` con otro punto de venta), un envío
  // o una reserva que ya estaba en vuelo asienta su resultado en el almacén, pero la instancia no
  // arranca otro envío, refresco, rendición ni reserva. La cola y el bloque quedan para la pantalla
  // que se monte después, que parte otra vez del almacén; el `bloqueRef` de esta puede haber quedado
  // viejo, y un refresco que vuelve tarde ya se descarta en `adoptarInstantaneaLocal`.
  const montadoRef = useRef(true)
  useEffect(() => {
    montadoRef.current = true
    return () => {
      montadoRef.current = false
    }
  }, [])

  const [instantanea, setInstantanea] = useState<InstantaneaDePos | null>(null)
  const [verificadaEn, setVerificadaEn] = useState<string | null>(null)
  const [verificacionesConElServidor, setVerificacionesConElServidor] = useState(0)
  const [copiaLocalLeida, setCopiaLocalLeida] = useState(false)
  // Última instantánea local conocida (persistida o recién descargada): de acá sale la etiqueta del
  // refresco condicional y lo que se vuelve a persistir con la hora nueva tras un `304`.
  const instantaneaLocalRef = useRef<InstantaneaLocal | null>(null)
  const [outboxCount, setOutboxCount] = useState(0)
  const [apartadosSinSincronizar, setApartadosSinSincronizar] = useState(0)
  const [ventasConError, setVentasConError] = useState<VentaRechazada[]>([])
  const [enLinea, setEnLinea] = useState(() => typeof navigator === 'undefined' || navigator.onLine)
  // Los timers y el drenado leen la conexión vigente, no la del render que los creó.
  const enLineaRef = useRef(enLinea)
  useEffect(() => {
    enLineaRef.current = enLinea
  }, [enLinea])
  const [dispararLoteDeFacturacion] = useState(() =>
    crearDisparadorDeLote({
      procesar: (idPv, senal) => clienteDeFacturacionFiscal.procesarLote(idPv, senal),
      estaEnLinea: () => enLineaRef.current,
    }),
  )

  // Fuente de verdad del bloque local — nunca se muestra en pantalla (goal C solo pide mostrar el
  // outbox), así que vive en un ref puro, sin re-render por cada número consumido.
  const bloqueRef = useRef<BloqueDeNumeracionLocal | null>(null)
  // Dueño de cada reserva que esta instancia apartó, por número: las demás operaciones lo presentan sin que el llamador lo cargue.
  const duenosPropiosRef = useRef(new Map<number, string>())
  const duenoDe = (numero: number, dueno: string | undefined) => dueno ?? duenosPropiosRef.current.get(numero)

  // Serializa TODA mutación de outbox/bloque (drenado, reposición, encolado de una venta nueva):
  // sin esto, un drenado en vuelo y un checkout offline concurrente podrían leer-modificar-escribir
  // el mismo array por turnos entrelazados y perderse una actualización del otro.
  const colaRef = useRef<Promise<unknown>>(Promise.resolve())
  function encolarOperacion<T>(operacion: () => Promise<T>): Promise<T> {
    const resultado = colaRef.current.then(operacion, operacion)
    colaRef.current = resultado.then(
      () => undefined,
      () => undefined,
    )
    return resultado
  }

  // Respuestas de las ventas encoladas con interés declarado (`interesadoEnLaRespuesta`), por `idLocal`. La entrada
  // nace al encolar, recibe la respuesta del drenado y se borra al entregarla o al vencer el tope de quien espera.
  const respuestasRef = useRef(new Map<string, { respuesta: ComprobanteEmitido | null | undefined; entregar: ((respuesta: ComprobanteEmitido | null) => void) | null }>())
  useEffect(() => {
    const respuestas = respuestasRef.current
    return () => respuestas.clear()
  }, [])

  function asentarRespuesta(idLocal: string, respuesta: ComprobanteEmitido | null): void {
    const entrada = respuestasRef.current.get(idLocal)
    if (!entrada) return
    if (!entrada.entregar) {
      entrada.respuesta = respuesta
      return
    }
    respuestasRef.current.delete(idLocal)
    entrada.entregar(respuesta)
  }

  function asentarPendientesSinRespuesta(): void {
    for (const [idLocal, entrada] of [...respuestasRef.current]) {
      if (entrada.respuesta === undefined) asentarRespuesta(idLocal, null)
    }
  }

  function esperarRespuesta(idLocal: string, ms: number): Promise<ComprobanteEmitido | null> {
    const entrada = respuestasRef.current.get(idLocal)
    if (!entrada) return Promise.resolve(null)
    if (entrada.respuesta !== undefined) {
      respuestasRef.current.delete(idLocal)
      return Promise.resolve(entrada.respuesta)
    }
    return new Promise((resolver) => {
      const tope = setTimeout(() => {
        respuestasRef.current.delete(idLocal)
        resolver(null)
      }, ms)
      entrada.entregar = (respuesta) => {
        clearTimeout(tope)
        resolver(respuesta)
      }
    })
  }

  /** Una pasada de drenado, EN ORDEN. El `emitir` de cada venta corre FUERA de `encolarOperacion`:
   * con una red lenta, retener el candado durante la request bloquearía el encolado de las ventas
   * nuevas del cajero hasta que el servidor responda. Solo la lectura de la cabeza y la salida (o
   * el archivado) de la venta van bajo el candado; nadie más que esta pasada saca ventas del
   * outbox (`drenarOutbox` la mantiene única), así que la cabeza leída no cambia mientras tanto. */
  async function drenarUnaPasada(prueba: PruebaDeServidor): Promise<void> {
    for (;;) {
      const primera = await encolarOperacion(async () => (await leerOutbox(almacenRef.current))[0] ?? null)
      if (!primera || !montadoRef.current) return

      let respuesta: ComprobanteEmitido
      try {
        respuesta = await conTiempoLimite((senal) => clienteDeVentas.emitir(primera.solicitud, senal))
      } catch (e) {
        const archivada = await encolarOperacion(() => archivarRechazoSiEsPermanente(primera, e))
        if (!archivada) {
          // Un fallo transitorio no archiva nada: las ventas se reintentan en el próximo ciclo, pero ninguna de las que esperan (la cabeza ni las encoladas detrás, que esta pasada ya no envía) tiene por qué agotar su tope.
          if (esFalloTransitorio(e)) asentarPendientesSinRespuesta()
          return
        }
        asentarRespuesta(primera.idLocal, null)
        continue
      }
      prueba.respondio = true
      if (ventaNecesitaElLote(respuesta.fiscal)) prueba.necesitaLote = true
      asentarRespuesta(primera.idLocal, respuesta)

      // La venta ya llegó al servidor: si su salida del outbox no se puede confirmar, se corta la
      // pasada y la próxima la reenvía con el mismo número y contenido, que el servidor reconoce
      // como la misma venta (`ExigirMismoContenido`) — nunca se archiva como rechazada.
      const quitada = await encolarOperacion(async () => {
        try {
          const outbox = await quitarDeOutbox(almacenRef.current, primera.idLocal)
          setOutboxCount(outbox.length)
          return true
        } catch {
          return false
        }
      })
      if (!quitada) return
    }
  }

  // Drenado único: un pedido que llega con otra pasada en curso no arranca una segunda (enviarían
  // la misma cabeza dos veces), pero deja marcada otra vuelta para que una venta encolada justo
  // cuando la pasada en curso terminaba no espere al próximo ciclo.
  const drenadoEnCursoRef = useRef<Promise<void> | null>(null)
  const otraVueltaDeDrenadoRef = useRef(false)
  // Si el último drenado completo recibió al menos una respuesta de venta: el servidor es alcanzable aunque `enLinea` todavía no lo diga.
  const drenadoProboElServidorRef = useRef(false)
  // Si algún pedido del drenado en curso exige el lote pase lo que pase (ciclo periódico, de arranque, de reconexión): un
  // drenado compartido por varios pedidos lo pide si cualquiera de ellos lo haría.
  const loteSiempreRef = useRef(false)
  /** `siempreElLote`: el ciclo lo pide aunque no se haya enviado nada; el drenado que sigue a una venta solo lo pide si alguna
   * respuesta de la pasada dejó una facturación por procesar (`PruebaDeServidor.necesitaLote`). */
  function drenarOutbox(siempreElLote: boolean): Promise<void> {
    if (drenadoEnCursoRef.current) {
      otraVueltaDeDrenadoRef.current = true
      if (siempreElLote) loteSiempreRef.current = true
      return drenadoEnCursoRef.current
    }
    loteSiempreRef.current = siempreElLote
    const drenado = (async () => {
      const prueba: PruebaDeServidor = { respondio: false, necesitaLote: false }
      try {
        do {
          otraVueltaDeDrenadoRef.current = false
          await drenarUnaPasada(prueba)
        } while (otraVueltaDeDrenadoRef.current)
      } finally {
        drenadoEnCursoRef.current = null
        drenadoProboElServidorRef.current = prueba.respondio
        // Con la cola ya enviada (o cortada), el servidor tiene las ventas: es el momento de facturar las pendientes. Una venta
        // enviada con éxito prueba la conexión: en el ciclo de reconexión `enLinea` recién se corrige después del drenado.
        if (montadoRef.current && (loteSiempreRef.current || prueba.necesitaLote)) {
          dispararLoteDeFacturacion(idPuntoVenta, { servidorAlcanzable: prueba.respondio })
        }
      }
    })()
    drenadoEnCursoRef.current = drenado
    return drenado
  }

  function esFalloTransitorio(e: unknown): boolean {
    return e instanceof ErrorDeRed || e instanceof ErrorDeTiempoAgotado || (e instanceof ErrorApi && e.estado >= 500)
  }

  /** `true` si la venta se archivó como rechazada y salió del outbox (la pasada puede seguir con
   * la próxima); `false` si el error es transitorio o el archivado no se pudo confirmar (la pasada
   * se corta y el próximo ciclo reintenta desde el mismo punto). */
  async function archivarRechazoSiEsPermanente(primera: VentaEnCola, e: unknown): Promise<boolean> {
    // judgment-day ronda 2 (CRITICAL — regresión de la ronda 1): un 5xx (`ManejadorDeErrores.
    // RespuestaDeFalloTransitorio`, típicamente `resultado_incierto`) significa "no se pudo
    // confirmar si la escritura llegó a pasar", NUNCA un rechazo — la venta puede estar YA
    // comprometida en el servidor, y reenviar el MISMO `numeroPreasignado` + contenido es el
    // camino de recuperación seguro (`ServicioDeVentas.BuscarPorNumeroComprometidoAsync` +
    // `ExigirMismoContenido` dedupean por eso). Mismo criterio que `ErrorDeRed`: sigue sin señal
    // clara, se reintenta TODO en el próximo ciclo, nunca se descarta ni se saca nada del outbox.
    // Un tope vencido (`ErrorDeTiempoAgotado`) es el mismo caso: la venta pudo haber llegado.
    if (esFalloTransitorio(e)) return false
    // Rechazo REAL y PERMANENTE del servidor sobre el ítem más viejo — un 4xx real (ej.
    // `numero_preasignado_con_otro_contenido`, `turno_no_abierto`, una validación) — nunca se
    // descarta (la venta es real, con ticket ya entregado): se archiva como "necesita atención"
    // con su error real y se saca del outbox para que el drenado pueda seguir con el resto de la
    // cola, en vez de quedar rehén de un solo ítem trabado para siempre (judgment-day ronda 1,
    // CRITICAL).
    const rechazoDeAjuste = e instanceof ErrorApi ? mensajeDeRechazoDeAjusteManualAlDrenar(e.codigo) : null
    const mensaje =
      e instanceof ErrorApi && e.codigo === 'limite_credito_excedido'
        ? `La venta ${primera.numeroPreasignado} no se pudo sincronizar: el cliente no tiene crédito disponible para esta venta. ${INDICACION_DE_LIMITE_EXCEDIDO_AL_DRENAR}`
        : rechazoDeAjuste !== null
          ? `La venta ${primera.numeroPreasignado} no se pudo sincronizar: ${rechazoDeAjuste}`
          : e instanceof Error
            ? `La venta ${primera.numeroPreasignado} no se pudo sincronizar: ${e.message}`
            : 'Una venta encolada no se pudo sincronizar.'
    try {
      await agregarARechazada(almacenRef.current, { ...primera, mensaje })
    } catch {
      // No se pudo archivar de forma durable como rechazada — se deja el ítem en el outbox (nunca
      // se saca sin confirmar dónde queda); el próximo ciclo reintenta desde el mismo punto.
      return false
    }
    let outbox: VentaEnCola[]
    try {
      outbox = await quitarDeOutbox(almacenRef.current, primera.idLocal)
    } catch {
      // judgment-day ronda 2 (WARNING): se archivó como rechazada (confirmado arriba), pero la
      // extracción del outbox no se pudo confirmar — el ítem queda temporalmente en AMBOS stores.
      // `agregarARechazada` es idempotente por `idLocal` (ver `outboxOffline.ts`), así que el
      // próximo ciclo reintenta `quitarDeOutbox` sin duplicar el archivo, y converge a un solo
      // store.
      return false
    }
    setOutboxCount(outbox.length)
    setVentasConError(await leerRechazadas(almacenRef.current))
    return true
  }

  async function adoptarInstantaneaLocal(local: Omit<InstantaneaLocal, 'version'>, epocaAlPedir: number): Promise<void> {
    // Una respuesta que llega después de desmontar o después de terminar la sesión (que borra la
    // instantánea guardada y avanza la época) no vuelve a escribirla.
    if (!montadoRef.current || epocaDeSesionLocalActual() !== epocaAlPedir) return
    if (!montadoRef.current) return
    instantaneaLocalRef.current = { version: 2, ...local }
    setInstantanea(local.instantanea)
    setVerificadaEn(local.verificadaEn)
    await guardarInstantaneaLocal(almacenRef.current, local)
  }

  /** Suma un cliente recién dado de alta (o actualizado) a la copia local, en memoria y persistida, para poder venderle
   * si se corta la red. Sin copia local no hace nada: no hay dónde sumarlo. */
  async function registrarClienteEnLaCopiaLocal(cliente: ClienteListado): Promise<void> {
    const local = instantaneaLocalRef.current
    if (!montadoRef.current || local === null) return
    const actualizada: InstantaneaLocal = { ...local, instantanea: conClienteEnInstantanea(local.instantanea, cliente) }
    instantaneaLocalRef.current = actualizada
    setInstantanea(actualizada.instantanea)
    await guardarInstantaneaLocal(almacenRef.current, actualizada)
  }

  /** `true` si el servidor respondió (hay señal), haya o no contenido nuevo. Con la etiqueta de la
   * copia local, un contenido sin cambios vuelve como `304` y solo renueva `verificadaEn`. */
  async function refrescarInstantaneaSiHaySenal(): Promise<boolean> {
    if (!montadoRef.current) return false
    try {
      const local = instantaneaLocalRef.current
      const epocaAlPedir = epocaDeSesionLocalActual()
      const respuesta = await conTiempoLimite(() => clienteDePos.obtenerInstantanea(local?.etag ?? null), TIEMPO_LIMITE_DE_INSTANTANEA_MS)
      const ahora = new Date().toISOString()
      setEnLinea(true)
      setVerificacionesConElServidor((n) => n + 1)
      if (!respuesta.modificada) {
        if (local !== null) await adoptarInstantaneaLocal({ instantanea: local.instantanea, etag: local.etag, verificadaEn: ahora }, epocaAlPedir)
        return true
      }
      // Un servidor anterior a los precios por lista ignora `?version=2` y responde la forma vieja:
      // se conserva la copia local en vez de cotizar con algo que no se puede leer.
      if (!esInstantaneaValida(respuesta.cuerpo)) return true
      await adoptarInstantaneaLocal({ instantanea: sanearCombosDeInstantanea(respuesta.cuerpo), etag: respuesta.etag, verificadaEn: ahora }, epocaAlPedir)
      return true
    } catch (e) {
      // Sin conexión, o el servidor rechazó — la instantánea local (potencialmente vieja) se
      // conserva tal cual; refrescar es oportunista, nunca borra lo que ya había. Solo un
      // `ErrorDeRed` real (el fetch nunca llegó a un servidor) corrige `enLinea` a `false` — un
      // `ErrorApi` (el servidor respondió, aunque sea con un rechazo) significa que SÍ hay señal.
      if (e instanceof ErrorDeRed) setEnLinea(false)
      return false
    }
  }

  /** Lo que la rendición declararía AHORA sobre el bloque vivo del servidor, leído del almacén
   * bajo el candado (este código vive en closures de efectos, que leerían un estado de React
   * viejo). `null` sin bloque: un dispositivo que perdió su almacén no puede dar fe de su cola, y el
   * servidor bloquea el cierre por sí mismo ante un reporte ausente. */
  function leerDeclaracionDeRendicion(): Promise<SolicitudDeRendicionDeCola | null> {
    return encolarOperacion(async () => {
      const bloque = bloqueRef.current
      if (bloque === null) return null
      const [outbox, rechazadas] = await Promise.all([leerOutbox(almacenRef.current), leerRechazadas(almacenRef.current)])
      return {
        codigoTipoComprobante: bloque.codigoTipoComprobante,
        entregadoHasta: bloque.proximo - 1,
        pendientes: outbox.length + rechazadas.length,
      }
    })
  }

  /**
   * Repone el bloque en segundo plano apenas baja del umbral — mucho antes de agotarse — y FUERA
   * del candado: una reserva lenta nunca demora el encolado de una venta mientras el bloque en uso
   * tenga números.
   *
   * El bloque nuevo reemplaza al que está en uso y los números que le quedaban (menos de
   * `UMBRAL_DE_REPOSICION`) quedan como hueco: el servidor admite un solo bloque vivo por
   * dispositivo (`ux_reservas_numeracion_dispositivo_activo`), reservar abandona el anterior, y doc
   * 10 fija que `abandonada_at` gobierna de qué bloque el dispositivo puede sacar números NUEVOS —
   * la guarda de cierre deja de exigirle frescura a un bloque abandonado porque supone que ya no
   * reparte. Los números que ya salieron de él se siguen aceptando al drenar.
   *
   * Reservar congela la última rendición del bloque abandonado (`ReglaDeRendicionDeCola`, parámetro
   * `bloqueVivo`): si declaraba ventas pendientes, bloquea todo cierre de turno hasta un forzado
   * supervisado. Por eso la reserva solo sigue después de rendir el bloque vivo con
   * `pendientes = 0`; con ventas en cola se reintenta en el próximo drenado.
   *
   * Única: un pedido con otra reposición en curso devuelve esa misma.
   */
  const reposicionEnCursoRef = useRef<Promise<void> | null>(null)
  function reponerBloque(idPv: number): Promise<void> {
    if (reposicionEnCursoRef.current) return reposicionEnCursoRef.current
    const reposicion = (async () => {
      try {
        if (!necesitaReponerBloque(bloqueRef.current)) return
        // Un bloque nuevo abandona el vivo: el número apartado para un cobro quedaría fuera de él.
        if ((await encolarOperacion(() => leerReservaDeCobro(almacenRef.current))) !== null) return

        const declaracion = await leerDeclaracionDeRendicion()
        if (!montadoRef.current) return
        if (declaracion !== null) {
          if (declaracion.pendientes > 0) return
          try {
            await conTiempoLimite((senal) => clienteDePos.rendirCola(declaracion, senal))
          } catch (e) {
            // El servidor ya no tiene vivo el bloque local (una reserva anterior se comprometió
            // pero su respuesta nunca llegó): no hay nada que rendir sobre él y no reservar
            // dejaría al dispositivo sin números para siempre.
            if (!(e instanceof ErrorApi && CODIGOS_DE_BLOQUE_YA_NO_VIVO.has(e.codigo))) throw e
          }
        }

        if (!montadoRef.current) return
        const reservado = await conTiempoLimite(
          (senal) =>
            clienteDeVentas.reservarNumeracion(
              { idPuntoVenta: idPv, codigoTipoComprobante: CODIGO_TIPO_COMPROBANTE_OFFLINE, cantidad: CANTIDAD_A_RESERVAR },
              senal,
            ),
          TIEMPO_LIMITE_DE_RESERVA_MS,
        )
        const bloqueNuevo: BloqueDeNumeracionLocal = {
          idPuntoVenta: reservado.idPuntoVenta,
          codigoTipoComprobante: reservado.codigoTipoComprobante,
          desde: reservado.desde,
          hasta: reservado.hasta,
          proximo: reservado.desde,
        }
        // La lectura de la reserva, la decisión y la escritura del bloque van juntas bajo el candado de la reserva (y serializadas con el
        // encolado, que mueve el mismo bloque): una reserva que apareció durante las llamadas de red no se pisa nunca, porque el número
        // apartado dejaría de ser el próximo del bloque. Persistido de inmediato: si la app se reinicia antes de usarlo, el rango sobrevive.
        await encolarOperacion(() => conCandadoDeReserva(async () => {
          if ((await leerReservaDeCobro(almacenRef.current)) !== null) return
          bloqueRef.current = bloqueNuevo
          await guardarBloque(almacenRef.current, bloqueNuevo)
        }))
      } catch {
        // Sin señal, tope vencido o el servidor rechazó — se reintenta en el próximo drenado o
        // ciclo; el bloque en uso sigue disponible tal cual estaba.
      } finally {
        reposicionEnCursoRef.current = null
      }
    })()
    reposicionEnCursoRef.current = reposicion
    return reposicion
  }

  /**
   * Rinde la cola local al servidor (`POST /api/pos/rendicion-de-cola`) para que el cierre de
   * turno pueda verificarla contra `comprobantes_venta` en vez de creerle al almacén local de UNA
   * máquina (`ReglaDeRendicionDeCola`): `entregadoHasta` es el número más alto que este
   * dispositivo ya le imprimió a un cliente del bloque vivo y `pendientes` cuántas ventas todavía
   * no llegaron (outbox + rechazadas, de cualquier bloque — una venta rechazada también tiene su
   * ticket entregado).
   */
  async function rendirColaLocal(): Promise<void> {
    const declaracion = await leerDeclaracionDeRendicion()
    if (declaracion === null || !montadoRef.current) return

    try {
      await conTiempoLimite((senal) => clienteDePos.rendirCola(declaracion, senal))
    } catch {
      // Sin señal, tope vencido o el servidor rechazó — se reintenta en el próximo ciclo. Un
      // reporte que no llega deja al cierre bloqueado del lado del servidor, que es el desenlace
      // correcto.
    }
  }

  // Ciclo único: el automático, el de arranque, el del evento `online` y el manual comparten esta
  // misma promesa mientras corre — nunca dos ciclos superpuestos pidiendo la instantánea o
  // reponiendo el bloque a la vez.
  const cicloEnCursoRef = useRef<Promise<void> | null>(null)
  const [sincronizando, setSincronizando] = useState(false)

  function ciclo(idPv: number): Promise<void> {
    if (cicloEnCursoRef.current) return cicloEnCursoRef.current
    setSincronizando(true)
    const enCurso = (async () => {
      try {
        await drenarOutbox(true)
        const loteYaPedido = drenadoProboElServidorRef.current
        const estabaEnLinea = enLineaRef.current
        const conSenal = await refrescarInstantaneaSiHaySenal()
        if (conSenal) {
          // Reconexión sin ventas por drenar: el drenado no pudo pedir el lote (seguía sin conexión) y el refresco prueba que la hay.
          if (!estabaEnLinea && !loteYaPedido && montadoRef.current) dispararLoteDeFacturacion(idPv, { servidorAlcanzable: true })
          await sincronizarApartados()
          await reponerBloque(idPv)
        }
        // Último paso esperado del ciclo: lo que se declara tiene que reflejar el outbox YA drenado y el
        // bloque vivo YA rotado (el servidor rinde contra el bloque vivo).
        await rendirColaLocal()
        // Sin esperarlo y fuera de `conSenal`: los faltantes no demoran ni condicionan la venta ni la rendición.
        void enviarFaltantes(idPv, params.almacenDeFaltantes).catch(() => undefined)
      } finally {
        cicloEnCursoRef.current = null
        setSincronizando(false)
      }
    })()
    cicloEnCursoRef.current = enCurso
    return enCurso
  }

  async function sincronizarAhora(): Promise<void> {
    if (!activo || idPuntoVenta === null) return
    await ciclo(idPuntoVenta)
  }

  async function leerEstadoDeColaLocal(): Promise<EstadoDeColaLocal> {
    return encolarOperacion(async () => {
      const [outbox, rechazadas, apartados] = await Promise.all([
        leerOutbox(almacenRef.current),
        leerRechazadas(almacenRef.current),
        leerCobrosSinVenta(almacenRef.current),
      ])
      const sinSincronizar = contarApartadosPendientes(apartados)
      setOutboxCount(outbox.length)
      setVentasConError(rechazadas)
      setApartadosSinSincronizar(sinSincronizar)
      return { pendientes: outbox.length, conError: rechazadas.length, apartadosSinSincronizar: sinSincronizar }
    })
  }

  async function drenarAhora(): Promise<EstadoDeColaLocal> {
    if (!activo || idPuntoVenta === null) return leerEstadoDeColaLocal()
    await drenarOutbox(false)
    await sincronizarApartados()
    const despuesDelDrenado = await leerEstadoDeColaLocal()
    // Recién drenado es cuando el outbox está vacío y la reposición puede rotar el bloque sin
    // congelar ventas pendientes en el que abandona (ver `reponerBloque`).
    // Sin ningún bloque local (un dispositivo nuevo, o la app web) la primera reserva es del ciclo.
    if (bloqueRef.current !== null) {
      await reponerBloque(idPuntoVenta)
    }
    await rendirColaLocal()
    return despuesDelDrenado
  }

  // Lo instala el efecto del ciclo de arranque (más abajo) y lo llama la carga inicial al encontrar
  // una instantánea local de este punto de venta.
  const liberarArranqueConCopiaLocalRef = useRef<(() => void) | null>(null)

  // Carga inicial: instantánea + outbox + bloque YA persistidos, sin esperar ningún fetch — la
  // pantalla tiene que mostrar datos utilizables inmediatamente después de un restart (goal A),
  // incluso si el primer ciclo de red todavía no corrió (o nunca llega a tener señal).
  useEffect(() => {
    if (!activo || idPuntoVenta === null) {
      setInstantanea(null)
      setVerificadaEn(null)
      setCopiaLocalLeida(false)
      instantaneaLocalRef.current = null
      setOutboxCount(0)
      setVentasConError([])
      setEnLinea(typeof navigator === 'undefined' || navigator.onLine)
      bloqueRef.current = null
      return
    }

    let vigente = true
    // El almacén guarda un solo bloque por dispositivo: el de otro punto de venta (un cambio de
    // punto de venta) nunca se usa para numerar acá — queda descartado hasta reponer uno propio.
    bloqueRef.current = null
    setCopiaLocalLeida(false)

    Promise.all([
      leerInstantaneaLocal(almacenRef.current),
      leerOutbox(almacenRef.current),
      leerBloque(almacenRef.current),
      leerRechazadas(almacenRef.current),
      leerCobrosSinVenta(almacenRef.current),
    ]).then(([instantaneaGuardada, outboxGuardado, bloqueGuardado, rechazadasGuardadas, apartadosGuardados]) => {
      if (!vigente) return
      // Si el ciclo de arranque ya trajo una instantánea fresca, la persistida (más vieja) no la
      // pisa.
      if (instantaneaGuardada !== null && instantaneaLocalRef.current === null) {
        instantaneaLocalRef.current = instantaneaGuardada
        setInstantanea(instantaneaGuardada.instantanea)
        setVerificadaEn(instantaneaGuardada.verificadaEn)
      }
      if (instantaneaGuardada?.instantanea.idPuntoVenta === idPuntoVenta) liberarArranqueConCopiaLocalRef.current?.()
      setOutboxCount(outboxGuardado.length)
      actualizarApartadosSinSincronizar(contarApartadosPendientes(apartadosGuardados))
      bloqueRef.current = bloqueRef.current ?? (bloqueGuardado?.idPuntoVenta === idPuntoVenta ? bloqueGuardado : null)
      setVentasConError(rechazadasGuardadas)
      setCopiaLocalLeida(true)
    })

    return () => {
      vigente = false
    }
  }, [activo, idPuntoVenta])

  // Ciclo de arranque: corre una vez al activarse y, hasta que termina (o vence el tope), la
  // pantalla no habilita la venta. Si aparece una instantánea local de este punto de venta, el
  // tope baja a `LIMITE_DE_SINCRONIZACION_INICIAL_CON_COPIA_LOCAL_MS` contado desde ese momento.
  const [sincronizacionInicialPendiente, setSincronizacionInicialPendiente] = useState(
    activo && idPuntoVenta !== null && sincronizarAntesDeVender,
  )
  useEffect(() => {
    if (!activo || idPuntoVenta === null) {
      setSincronizacionInicialPendiente(false)
      return
    }

    let vigente = true
    setSincronizacionInicialPendiente(sincronizarAntesDeVender)
    const liberar = () => {
      if (vigente) setSincronizacionInicialPendiente(false)
    }
    const idTope = setTimeout(liberar, LIMITE_DE_SINCRONIZACION_INICIAL_MS)
    let idTopeConCopiaLocal: ReturnType<typeof setTimeout> | undefined
    liberarArranqueConCopiaLocalRef.current = () => {
      if (idTopeConCopiaLocal === undefined) idTopeConCopiaLocal = setTimeout(liberar, LIMITE_DE_SINCRONIZACION_INICIAL_CON_COPIA_LOCAL_MS)
    }
    ciclo(idPuntoVenta)
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(idTope)
        clearTimeout(idTopeConCopiaLocal)
        liberar()
      })

    return () => {
      vigente = false
      clearTimeout(idTope)
      clearTimeout(idTopeConCopiaLocal)
      liberarArranqueConCopiaLocalRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, idPuntoVenta])

  // Ciclo periódico y apenas el navegador reporta que volvió la señal (backstop además del
  // intervalo — el evento `online` no es 100% confiable en todo entorno, así que nunca es el
  // ÚNICO disparador). Cambiar el intervalo solo reprograma el timer, no dispara un ciclo.
  useEffect(() => {
    if (!activo || idPuntoVenta === null) return

    let cancelado = false
    const ejecutar = () => {
      if (cancelado) return
      void ciclo(idPuntoVenta)
    }

    const idIntervalo = setInterval(ejecutar, intervaloMs)
    const idRendicion = setInterval(() => {
      if (!cancelado) void rendirColaLocal()
    }, INTERVALO_DE_RENDICION_MS)
    window.addEventListener('online', ejecutar)

    return () => {
      cancelado = true
      clearInterval(idIntervalo)
      clearInterval(idRendicion)
      window.removeEventListener('online', ejecutar)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, idPuntoVenta, intervaloMs])

  /** Consulta el cliente al servidor para juzgar el límite con su saldo real. Solo un 400, 403 o
   * 404 es una respuesta definitiva sobre este cliente y bloquea. Cualquier otro fallo (red caída,
   * tope vencido, 5xx, 401, 408, 429…) cuenta como falta de respuesta: `'no_validado'`, la venta
   * se registra igual. */
  async function verificarLimiteDeCredito(idCliente: number, consumoCc: number): Promise<'validado' | 'no_validado' | MotivoRechazoOffline> {
    try {
      const cliente = await conTiempoLimite(() => clienteDeClientes.obtener(idCliente), TIEMPO_LIMITE_DE_VERIFICACION_DE_CREDITO_MS)
      const pendiente = await consumoPendienteDeCuentaCorriente(idCliente)
      return superaLimiteDeCredito({ ...cliente, saldo: cliente.saldo + pendiente }, consumoCc) ? 'limite_credito_excedido' : 'validado'
    } catch (e) {
      if (e instanceof ErrorApi && ESTADOS_QUE_RECHAZAN_LA_CONSULTA_DE_CREDITO.has(e.estado)) return 'cuenta_corriente_no_verificada'
      return 'no_validado'
    }
  }

  /** Cuenta corriente de las ventas de este cliente que todavía están en el outbox, incluida la que
   * se está enviando: el servidor todavía no la sumó a su saldo. Si el envío ya se confirmó y la
   * venta aún no salió de la cola, se cuenta dos veces por un instante (bloquea de más, nunca de
   * menos). Residual: otra caja que le vende al mismo cliente a la vez no ve esta cola, y ese
   * exceso lo rechaza el servidor al drenar. */
  async function consumoPendienteDeCuentaCorriente(idCliente: number): Promise<number> {
    const outbox = await encolarOperacion(() => leerOutbox(almacenRef.current))
    return outbox.filter((v) => v.solicitud.idCliente === idCliente).reduce((total, v) => total + (v.consumoCuentaCorriente ?? 0), 0)
  }

  async function encolarVentaOffline(paramsVenta: {
    solicitudBase: SolicitudDeVenta
    esConsumidorFinal: boolean
    idListaPrecio: number
    pagos: readonly { comportamiento: ComportamientoMedioPago; importe: number }[]
    instantaneaCongelada?: InstantaneaDePos | null
    interesadoEnLaRespuesta?: boolean
    numeroReservado?: number
  }): Promise<EncoladoOffline> {
    // judgment-day ronda 1 (WARNING): usa la instantánea CONGELADA que el llamador pasa (la
    // misma que ya resolvió la vista previa en pantalla) cuando la pasa — nunca el estado
    // `instantanea` de este hook, que puede haberse refrescado en segundo plano DESPUÉS de esa
    // vista previa. Sin congelada explícita (p. ej. los tests de este hook, sin `Pos.tsx` de
    // por medio), cae al estado interno de siempre.
    const instantaneaActual = paramsVenta.instantaneaCongelada !== undefined ? paramsVenta.instantaneaCongelada : instantanea
    const lineasBase = paramsVenta.solicitudBase.lineas ?? []
    // judgment-day ronda 1 (SUGGESTION): único gate de la precondición "todas las líneas tienen
    // precio" — delegado a `todasLasLineasTienenPrecioOffline` para que no puedan divergir.
    const todasConPrecio = instantaneaActual !== null && todasLasLineasTienenPrecioOffline(lineasBase, instantaneaActual, paramsVenta.idListaPrecio)
    const lineasEnriquecidas = todasConPrecio && instantaneaActual ? enriquecerLineasConPrecioOffline(lineasBase, instantaneaActual, paramsVenta.idListaPrecio) : null
    const admisibilidad = (hayNumeroDisponible: boolean) =>
      admisibilidadDeVentaOffline({
        cliente: { id: paramsVenta.solicitudBase.idCliente, esConsumidorFinal: paramsVenta.esConsumidorFinal },
        instantanea: instantaneaActual,
        pagos: paramsVenta.pagos,
        todasLasLineasConPrecio: todasConPrecio,
        hayNumeroDisponible,
        ...(paramsVenta.solicitudBase.conEnvio ? { envio: { importe: paramsVenta.solicitudBase.importeEnvio ?? null } } : {}),
      })

    // La consulta del límite corre antes de tomar un número: un rechazo no consume ninguno.
    const consumoCc = consumoCuentaCorriente([...paramsVenta.pagos])
    let limiteDeCreditoNoValidado = false
    if (consumoCc > 0 && admisibilidad(true) === null) {
      const idCliente = paramsVenta.solicitudBase.idCliente
      const verificacion = idCliente === undefined ? 'cuenta_corriente_no_verificada' : await verificarLimiteDeCredito(idCliente, consumoCc)
      if (verificacion !== 'validado' && verificacion !== 'no_validado') return { ok: false, motivo: verificacion }
      limiteDeCreditoNoValidado = verificacion === 'no_validado'
    }

    // Además de la consulta del límite de arriba, el encolado espera a la red con el bloque
    // agotado en una venta que, salvo por eso, se admitiría. Espera como máximo `TIEMPO_LIMITE_DE_RED_MS` (la reserva sigue
    // en segundo plano); si no llega, la venta se rechaza con `sin_numeracion` y `Pos.tsx` cobra
    // por el camino online.
    // Defensa ante cualquier carrera (una reposición pedida para otro punto de venta que aterriza
    // después del cambio): un número de un bloque de otro punto de venta se rechaza al drenar, con
    // el ticket ya entregado.
    const bloqueDeLaVenta = () =>
      bloqueRef.current?.idPuntoVenta === paramsVenta.solicitudBase.idPuntoVenta ? bloqueRef.current : null
    const sinNumeros = numerosDisponibles(bloqueDeLaVenta()) === 0
    if (sinNumeros && paramsVenta.numeroReservado === undefined && idPuntoVenta !== null && admisibilidad(true) === null) {
      const idPv = idPuntoVenta
      await conTiempoLimite(() => reponerBloque(idPv)).catch(() => undefined)
    }

    return encolarOperacion(() => conCandadoDeReserva(async () => {
      // Con un cobro de Mercado Pago apartado, ninguna otra venta corre: tomaría el número del cobro. La del propio cobro lleva
      // exactamente ese número, que tiene que seguir siendo el próximo del bloque PERSISTIDO (otra pestaña pudo moverlo).
      const reservaGuardada = await leerReservaDeCobro(almacenRef.current)
      const idPuntoVentaDeLaVenta = paramsVenta.solicitudBase.idPuntoVenta
      const consumeLaReserva = paramsVenta.numeroReservado !== undefined
      if (consumeLaReserva) {
        const persistido = reservaGuardada === null ? null : await leerBloque(almacenRef.current)
        const coincide =
          reservaGuardada !== null &&
          reservaGuardada.numero === paramsVenta.numeroReservado &&
          reservaGuardada.idPuntoVenta === idPuntoVentaDeLaVenta &&
          reservaEsElProximoDelBloque(reservaGuardada, persistido)
        if (!coincide) return { ok: false, motivo: 'reserva_de_cobro_perdida' }
        bloqueRef.current = persistido
      } else if (reservaGuardada !== null) {
        return { ok: false, motivo: 'cobro_en_curso' }
      }

      const motivo = admisibilidad(numerosDisponibles(bloqueDeLaVenta()) > 0)
      if (motivo) return { ok: false, motivo }

      // Ya validado arriba: lineasEnriquecidas y el bloque no son null/vacíos.
      const tomado = tomarProximoNumero(bloqueDeLaVenta())
      if (!tomado) return { ok: false, motivo: 'sin_numeracion' }
      const numeroDeLaVenta = tomado.numero
      bloqueRef.current = tomado.bloqueRestante
      await guardarBloque(almacenRef.current, tomado.bloqueRestante)

      const solicitudFinal: SolicitudDeVenta = {
        ...paramsVenta.solicitudBase,
        lineas: lineasEnriquecidas ?? lineasBase,
        numeroPreasignado: numeroDeLaVenta,
        ...(consumoCc > 0 ? { limiteDeCreditoNoValidado } : {}),
      }

      // judgment-day ronda 1 (BLOCKER): NUNCA se asume que la venta quedó guardada solo porque
      // `agregarAOutbox` no rechazó — esa función misma verifica (releyendo) que la venta nueva
      // está de verdad en el outbox, y tira `ErrorDePersistenciaOffline` si no puede confirmarlo.
      // Ese fallo tiene que llegar al cajero ANTES de imprimir/mostrar ningún ticket: el llamador
      // (`Pos.tsx`) recién construye el comprobante sintético cuando esta función devuelve
      // `ok: true`, nunca antes.
      let nuevoOutbox: VentaEnCola[]
      const idLocal = generarIdLocal()
      // El interés se declara antes de que la venta entre al outbox: el drenado no puede ganarle y perder la respuesta.
      if (paramsVenta.interesadoEnLaRespuesta) respuestasRef.current.set(idLocal, { respuesta: undefined, entregar: null })
      try {
        nuevoOutbox = await agregarAOutbox(almacenRef.current, {
          idLocal,
          numeroPreasignado: numeroDeLaVenta,
          idPuntoVenta: paramsVenta.solicitudBase.idPuntoVenta,
          creadoEn: new Date().toISOString(),
          solicitud: solicitudFinal,
          ...(consumoCc > 0 ? { consumoCuentaCorriente: consumoCc } : {}),
        })
      } catch (e) {
        respuestasRef.current.delete(idLocal)
        if (!(e instanceof ErrorDePersistenciaOffline)) throw e
        return { ok: false, motivo: 'error_al_guardar' }
      }
      setOutboxCount(nuevoOutbox.length)
      // La reserva ya cumplió: si la baja no se confirma, `leerReservaVigenteDeCobro` la descarta porque la venta de ese número está en la cola.
      if (consumeLaReserva) await borrarReservaDeCobro(almacenRef.current)

      return {
        ok: true,
        idLocal,
        numeroVisible: construirNumeroVisible(paramsVenta.solicitudBase.idPuntoVenta, numeroDeLaVenta),
        numero: numeroDeLaVenta,
        limiteDeCreditoNoValidado,
      }
    }))
  }

  async function reservarNumeroParaCobro(idPv: number): Promise<ReservaDeNumeroParaCobro> {
    const bloqueDelPuntoDeVenta = () => (bloqueRef.current?.idPuntoVenta === idPv ? bloqueRef.current : null)
    // Mismo criterio que el encolado: con el bloque agotado se espera (acotado) a la reposición antes de rendirse.
    if (numerosDisponibles(bloqueDelPuntoDeVenta()) === 0) {
      await conTiempoLimite(() => reponerBloque(idPv)).catch(() => undefined)
    }

    return encolarOperacion(() => conCandadoDeReserva(async () => {
      const guardada = await leerReservaDeCobro(almacenRef.current)
      // Una reserva sin cobro es el resto de un intento que no llegó a crearlo: no hay nada vivo que proteger.
      if (guardada !== null && guardada.idCobro !== undefined) return { ok: false, motivo: 'cobro_en_curso' }
      // El próximo número sale del bloque persistido: otra pestaña pudo haberlo movido desde que esta lo leyó.
      const persistido = await leerBloque(almacenRef.current)
      if (persistido !== null && persistido.idPuntoVenta === idPv) bloqueRef.current = persistido
      const bloque = bloqueDelPuntoDeVenta()
      if (bloque === null || numerosDisponibles(bloque) === 0) return { ok: false, motivo: 'sin_numeracion' }
      const dueno = nuevoDuenoDeReserva()
      const nueva: ReservaDeCobro = { idPuntoVenta: idPv, numero: bloque.proximo, estado: 'en_curso', dueno, creadoEn: new Date().toISOString() }
      if (!(await guardarReservaDeCobro(almacenRef.current, nueva))) return { ok: false, motivo: 'error_al_guardar' }
      duenosPropiosRef.current.set(nueva.numero, dueno)
      return { ok: true, numero: nueva.numero, dueno }
    }))
  }

  async function anotarCobroEnCurso(datos: { numero: number; idCobro: number; idMedioPago: number; importe: number; dueno?: string }): Promise<boolean> {
    return encolarOperacion(() => conCandadoDeReserva(async () => {
      const reserva = await leerReservaDeCobro(almacenRef.current)
      if (reserva === null || !esLaMismaReserva(reserva, datos.numero, duenoDe(datos.numero, datos.dueno))) return false
      return guardarReservaDeCobro(almacenRef.current, {
        ...reserva,
        estado: 'en_curso',
        idCobro: datos.idCobro,
        idMedioPago: datos.idMedioPago,
        importe: datos.importe,
      })
    }))
  }

  async function soltarReservaDeCobro(numero: number, dueno?: string): Promise<boolean> {
    return encolarOperacion(() => conCandadoDeReserva(async () => {
      const reserva = await leerReservaDeCobro(almacenRef.current)
      if (reserva === null || !esLaMismaReserva(reserva, numero, duenoDe(numero, dueno))) return true
      const borrada = await borrarReservaDeCobro(almacenRef.current)
      if (borrada) duenosPropiosRef.current.delete(numero)
      return borrada
    }))
  }

  async function consumirReservaDeCobro(numero: number, dueno?: string): Promise<boolean> {
    return encolarOperacion(() => conCandadoDeReserva(async () => {
      try {
        const reserva = await leerReservaDeCobro(almacenRef.current)
        if (reserva === null || !esLaMismaReserva(reserva, numero, duenoDe(numero, dueno))) return true
        // La venta ya salió con ese número: el bloque lo deja atrás, así que ninguna otra venta lo vuelve a tomar.
        const bloque = await leerBloque(almacenRef.current)
        if (bloque !== null && reservaEsElProximoDelBloque(reserva, bloque)) {
          const tomado = tomarProximoNumero(bloque)
          if (tomado) {
            bloqueRef.current = tomado.bloqueRestante
            await guardarBloque(almacenRef.current, tomado.bloqueRestante)
          }
        }
        const borrada = await borrarReservaDeCobro(almacenRef.current)
        if (borrada) duenosPropiosRef.current.delete(numero)
        return borrada
      } catch {
        return false
      }
    }))
  }

  /** `true` si el servidor dejó el cobro fuera de juego (`sin_venta`, o ya no vivo) o respondió algo definitivo (404 de otro punto de
   * venta con el código `cobro_mercadopago_inexistente`, o una venta que ya lo usó): no hay nada más que sincronizar. Cualquier otro fallo
   * (sin red, 5xx, 409 transitorio, o un 404 sin ese código: un servidor sin el endpoint o un proxy) es `false` y se reintenta. */
  async function confirmarApartadoEnElServidor(idCobro: number): Promise<boolean> {
    try {
      const respuesta = await conTiempoLimite(() => clienteDeCobrosMercadoPago.apartar(idCobro))
      return respuesta.estado !== 'aprobado' && respuesta.estado !== 'pendiente' && respuesta.estado !== 'creando'
    } catch (e) {
      return (
        e instanceof ErrorApi
        && ((e.estado === 404 && e.codigo === 'cobro_mercadopago_inexistente') || e.codigo === 'cobro_mercadopago_ya_usado')
      )
    }
  }

  const apartadosEnCursoRef = useRef<Promise<number> | null>(null)
  const apartadosSinSincronizarRef = useRef(0)
  function actualizarApartadosSinSincronizar(cantidad: number) {
    apartadosSinSincronizarRef.current = cantidad
    if (montadoRef.current) setApartadosSinSincronizar(cantidad)
  }

  /** Reintenta el apartado en el servidor de cada cobro de la lista que todavía no está sincronizado y devuelve cuántos siguen pendientes
   * (el último valor conocido si el almacén no se pudo leer). Una sola corrida a la vez. Sin conexión no llama al servidor. */
  function sincronizarApartados(): Promise<number> {
    if (apartadosEnCursoRef.current) return apartadosEnCursoRef.current
    const corrida = (async () => {
      try {
        const lista = await leerCobrosSinVenta(almacenRef.current)
        for (const cobro of lista.filter(apartadoPendienteDeSincronizar)) {
          if (!montadoRef.current || !enLineaRef.current) break
          if (!(await confirmarApartadoEnElServidor(cobro.idCobro))) continue
          await encolarOperacion(() =>
            conCandadoDeReserva(() => marcarCobroSinVentaSincronizado(almacenRef.current, cobro.idCobro, new Date().toISOString())),
          )
        }
        actualizarApartadosSinSincronizar(contarApartadosPendientes(await leerCobrosSinVenta(almacenRef.current)))
      } catch {
        // El almacén no se pudo leer o escribir: queda lo que se sabía y se reintenta en el próximo ciclo.
      } finally {
        apartadosEnCursoRef.current = null
      }
      return apartadosSinSincronizarRef.current
    })()
    apartadosEnCursoRef.current = corrida
    return corrida
  }

  /** Aparta el cobro: primero le avisa al servidor (sin red o con un fallo transitorio queda pendiente de sincronizar y se reintenta), y
   * recién después lo anota en la lista durable y suelta la reserva (el número nunca se consumió: no hay hueco). */
  async function apartarCobroSinVenta(datos: { numero: number; dueno?: string; cobro: Omit<CobroSinVenta, 'apartadoEn'> }): Promise<boolean> {
    const confirmado = enLineaRef.current && (await confirmarApartadoEnElServidor(datos.cobro.idCobro))
    return encolarOperacion(() => conCandadoDeReserva(async () => {
      try {
        const reserva = await leerReservaDeCobro(almacenRef.current)
        // Una reserva de otro cobro (u otra pestaña) no se toca: el cobro apartado ya no es el que la tenía.
        if (reserva !== null && (!esLaMismaReserva(reserva, datos.numero, duenoDe(datos.numero, datos.dueno)) || reserva.idCobro !== datos.cobro.idCobro)) return false
        const ahora = new Date().toISOString()
        if (!(await agregarCobroSinVenta(almacenRef.current, { ...datos.cobro, apartadoEn: ahora }))) return false
        if (confirmado) await marcarCobroSinVentaSincronizado(almacenRef.current, datos.cobro.idCobro, ahora)
        actualizarApartadosSinSincronizar(contarApartadosPendientes(await leerCobrosSinVenta(almacenRef.current)))
        if (reserva === null) return true
        const borrada = await borrarReservaDeCobro(almacenRef.current)
        if (borrada) duenosPropiosRef.current.delete(datos.numero)
        return borrada
      } catch {
        return false
      }
    }))
  }

  async function leerReservaVigenteDeCobro(): Promise<ReservaLeida | null> {
    return encolarOperacion(() => conCandadoDeReserva(async () => {
      const reserva = await leerReservaDeCobro(almacenRef.current)
      if (reserva === null) return null
      const [outbox, rechazadas, bloque] = await Promise.all([
        leerOutbox(almacenRef.current),
        leerRechazadas(almacenRef.current),
        leerBloque(almacenRef.current),
      ])
      if (reservaYaSeVendio(reserva, outbox, rechazadas)) {
        await borrarReservaDeCobro(almacenRef.current)
        return null
      }
      // Sin cobro creado no hay nada que retomar: era un intento que se cortó antes de crearlo.
      if (reserva.idCobro === undefined) {
        await borrarReservaDeCobro(almacenRef.current)
        return null
      }
      return { ...reserva, fueraDeBloque: !reservaEsElProximoDelBloque(reserva, bloque) }
    }))
  }

  /** judgment-day ronda 2 (WARNING): ver el doc-comment de `reintentarVentaConError` en
   * `ResultadoDeSincronizacionOffline` — encolada bajo `encolarOperacion` para serializarse con
   * el drenado y con `encolarVentaOffline`, mismo criterio que el resto de las mutaciones del
   * outbox/rechazadas de este hook. */
  async function reintentarVentaConError(idLocal: string): Promise<boolean> {
    return encolarOperacion(async () => {
      const rechazadas = await leerRechazadas(almacenRef.current)
      const rechazada = rechazadas.find((v) => v.idLocal === idLocal)
      if (!rechazada) return true // ya no está — no-op idempotente (resuelta por otra vía).

      const outboxActual = await leerOutbox(almacenRef.current)
      if (!outboxActual.some((v) => v.idLocal === idLocal)) {
        const ventaEnCola: VentaEnCola = {
          idLocal: rechazada.idLocal,
          numeroPreasignado: rechazada.numeroPreasignado,
          idPuntoVenta: rechazada.idPuntoVenta,
          creadoEn: rechazada.creadoEn,
          solicitud: rechazada.solicitud,
          ...(rechazada.consumoCuentaCorriente !== undefined ? { consumoCuentaCorriente: rechazada.consumoCuentaCorriente } : {}),
        }
        try {
          await agregarAOutbox(almacenRef.current, ventaEnCola)
        } catch {
          // No se pudo re-encolar de forma durable — la venta sigue intacta en `ventasConError`,
          // nunca se pierde; el cajero puede reintentar de nuevo.
          return false
        }
      }

      try {
        await quitarDeRechazada(almacenRef.current, idLocal)
      } catch {
        // Ya está en el outbox (confirmado arriba) pero la salida de `ventasConError` no se pudo
        // confirmar — queda temporalmente en AMBOS stores. La próxima llamada (idempotente arriba,
        // el `idLocal` ya está en el outbox) solo reintenta esta salida, sin duplicar nada.
        setOutboxCount((await leerOutbox(almacenRef.current)).length)
        return false
      }

      setOutboxCount((await leerOutbox(almacenRef.current)).length)
      setVentasConError(await leerRechazadas(almacenRef.current))
      return true
    })
  }

  /** judgment-day ronda 2 (WARNING): ver el doc-comment de `descartarVentaConError` en
   * `ResultadoDeSincronizacionOffline`. */
  async function descartarVentaConError(idLocal: string): Promise<boolean> {
    return encolarOperacion(async () => {
      try {
        setVentasConError(await quitarDeRechazada(almacenRef.current, idLocal))
        return true
      } catch {
        return false
      }
    })
  }

  return {
    instantanea,
    verificadaEn,
    verificacionesConElServidor,
    copiaLocalLeida,
    outboxCount,
    ventasConError,
    enLinea,
    sincronizando,
    sincronizacionInicialPendiente,
    sincronizarAhora,
    drenarAhora,
    registrarClienteEnLaCopiaLocal,
    procesarFacturaciones: (fiscal) => {
      if (ventaNecesitaElLote(fiscal)) dispararLoteDeFacturacion(idPuntoVenta, { servidorAlcanzable: true })
    },
    encolarVentaOffline,
    reservarNumeroParaCobro,
    anotarCobroEnCurso,
    soltarReservaDeCobro,
    consumirReservaDeCobro,
    apartarCobroSinVenta,
    leerCobrosSinVenta: () => leerCobrosSinVenta(almacenRef.current),
    apartadosSinSincronizar,
    sincronizarApartados,
    leerReservaDeCobro: leerReservaVigenteDeCobro,
    esperarRespuesta,
    consumoPendienteDeCuentaCorriente,
    reintentarVentaConError,
    descartarVentaConError,
  }
}
