import { formatearImporte, redondearImporte } from '../../formato/importes'
import type { AplicacionDePagoListada, PagoDeAdministracionListado } from '../../api/tipos'

export type PagoConAplicaciones = Pick<PagoDeAdministracionListado, 'importe' | 'aplicado' | 'disponible' | 'aplicaciones'>

/** Importe escrito de cada aplicación tocada, por id de aplicación (`null` = campo vacío). */
export type Borradores = Readonly<Record<number, number | null>>

/** Lo escrito junto con el importe guardado sobre el que se escribió: si el guardado cambia, deja de valer. */
export type Escritos = Readonly<Record<number, { base: number; valor: number | null }>>

export function borradoresVigentes(aplicaciones: readonly AplicacionDePagoListada[], escritos: Escritos): Borradores {
  return Object.fromEntries(
    aplicaciones.flatMap((a) => {
      const escrito = escritos[a.idAplicacion]
      return escrito && escrito.base === a.importe ? [[a.idAplicacion, escrito.valor]] : []
    }),
  )
}

/** `true` si lo que decide qué se puede guardar (aplicaciones, disponible o conciliación) ya no es lo que se está mostrando. */
export function elPagoCambio(
  mostrado: Pick<PagoDeAdministracionListado, 'aplicaciones' | 'disponible' | 'conciliado'>,
  actual: Pick<PagoDeAdministracionListado, 'aplicaciones' | 'disponible' | 'conciliado'>,
): boolean {
  const huella = (p: typeof mostrado) =>
    JSON.stringify([
      (p.aplicaciones ?? []).map((a) => [a.idAplicacion, a.importe]).sort(([a], [b]) => a - b),
      p.disponible ?? null,
      p.conciliado ?? false,
    ])
  return huella(mostrado) !== huella(actual)
}

export type DatosParaPlanear = {
  /** Por id de compra: lo que le falta pagar y la tolerancia de redondeo de su punto de venta. */
  compras: Readonly<Record<number, { saldo: number; tolerancia: number }>>
  /** Tolerancia con la que el servidor decide si lo que sobra del pago se puede cerrar en cero. */
  toleranciaDelPago: number
}

export type CambioDeAplicacion = { aplicacion: AplicacionDePagoListada; importe: number }

export type PlanDeCambios = {
  /** En el orden en que se envían: las bajas liberan importe antes de que las subas lo pidan. */
  cambios: CambioDeAplicacion[]
  /** Lo que quedaría sin aplicar después de guardar; negativo si se aplica de más. */
  sinAplicar: number
  /** Lo pedido por encima del pendiente de las compras: el servidor lo absorbe como redondeo del pago. */
  exceso: number
  puedePerdonar: boolean
  error: string | null
}

function moneda(valor: number): string {
  return formatearImporte(valor, { simbolo: true })
}

export function numeroDeAplicacion(a: Pick<AplicacionDePagoListada, 'numeroCompra' | 'idComprobanteCompra'>): string {
  return a.numeroCompra ?? `#${a.idComprobanteCompra}`
}

/**
 * Espejo de `ServicioDePagos.ActualizarAplicacionAsync` para anticipar el resultado de guardar: bajar revierte el redondeo que
 * el pago tenía absorbido, y la tolerancia de lo pedido de más se cuenta por pago. El servidor vuelve a validar cada cambio.
 */
export function planearCambios(pago: PagoConAplicaciones, borradores: Borradores, datos: DatosParaPlanear | null): PlanDeCambios {
  const aplicaciones = pago.aplicaciones ?? []
  const bajas: CambioDeAplicacion[] = []
  const subas: CambioDeAplicacion[] = []
  let error: string | null = null
  let total = 0

  for (const aplicacion of aplicaciones) {
    const escrito = borradores[aplicacion.idAplicacion]
    const importe = escrito === undefined ? aplicacion.importe : (escrito ?? 0)
    total = redondearImporte(total + importe)
    if (importe === aplicacion.importe) continue
    if (!(importe > 0)) error ??= `Compra ${numeroDeAplicacion(aplicacion)}: ingresá un importe mayor a 0.`
    else (importe < aplicacion.importe ? bajas : subas).push({ aplicacion, importe })
  }

  const aplicado = pago.aplicado ?? aplicaciones.reduce((suma, a) => redondearImporte(suma + a.importe), 0)
  const absorbidoVigente = Math.max(0, redondearImporte(pago.importe - aplicado - (pago.disponible ?? 0)))
  const absorbidoPrevio = bajas.length > 0 ? 0 : absorbidoVigente
  const sinAplicar = redondearImporte(pago.importe - absorbidoPrevio - total)

  if (sinAplicar < 0) error ??= `Lo aplicado supera el importe del pago en ${moneda(-sinAplicar)}.`

  let exceso = 0
  for (const { aplicacion, importe } of subas) {
    const compra = datos?.compras[aplicacion.idComprobanteCompra]
    if (!compra) continue
    const propio = redondearImporte(importe - aplicacion.importe - compra.saldo)
    if (!(propio > 0)) continue
    exceso = redondearImporte(exceso + propio)
    if (redondearImporte(absorbidoPrevio + exceso) > compra.tolerancia) {
      error ??= `Supera el pendiente de la compra en más de ${moneda(compra.tolerancia)}.`
    }
  }

  const puedePerdonar = error === null && datos !== null && sinAplicar > 0 && sinAplicar <= datos.toleranciaDelPago

  return { cambios: [...bajas, ...subas], sinAplicar, exceso, puedePerdonar, error }
}
