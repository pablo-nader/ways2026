import type { EncabezadoDeCompraFormulario, PercepcionFormulario, TotalesDeCompra } from '../api/compras'
import { discriminaIvaEfectivo } from '../api/compras'
import type { OpcionDeProveedorDeCompra } from '../api/proveedores'
import type { TipoComprobanteListado, TipoDePercepcion } from '../api/tipos'

/** Lo que se sabe de un proveedor para precargar percepciones y el modo de precios: lo trae el selector del editor. La
 * alícuota por defecto la resuelve el servidor contra la empresa de la compra: vacía si el proveedor no percibe ese impuesto. */
export type ProveedorDePercepciones = Pick<
  OpcionDeProveedorDeCompra,
  'id' | 'preciosIncluyenIva' | 'alicuotaPercepcionIvaPorDefecto' | 'alicuotaPercepcionIibbPorDefecto'
>

/** Datos de referencia que el editor ya cargó: lo que hace falta para precargar percepciones sin volver a pedir nada. */
export type ReferenciaDePercepciones = {
  proveedores: ProveedorDePercepciones[]
  tipos: TipoComprobanteListado[]
}

function redondear(valor: number, decimales: number): number {
  const factor = 10 ** decimales
  return Math.round((valor + Number.EPSILON) * factor) / factor
}

/** `round(base × alícuota / 100, 2)`: el importe que se propone, nunca el que se envía si el
 * operador lo corrigió con el de la factura. */
export function importeDePercepcion(baseImponible: number, alicuota: number): number {
  return redondear((baseImponible * alicuota) / 100, 2)
}

function netoGravado(totales: TotalesDeCompra, discriminaIva: boolean): number {
  if (!discriminaIva) return redondear(totales.subtotal - totales.descuentoTotal, 2)
  return redondear(
    totales.alicuotas.filter((a) => a.porcentaje > 0).reduce((acumulado, a) => acumulado + a.neto, 0),
    2,
  )
}

/** Base imponible de la percepción de IVA: el neto gravado (suma del neto de las alícuotas mayores a 0%). Un comprobante
 * que no discrimina IVA no tiene neto, así que la base es lo que se compró (subtotal menos descuento). Se calcula sobre
 * los totales SIN percepciones. Nunca es negativa: el servidor rechaza una base negativa y no hay nada que percibir. */
export function baseDePercepcion(totales: TotalesDeCompra, discriminaIva: boolean): number {
  return Math.max(0, netoGravado(totales, discriminaIva))
}

/** Base de cada impuesto: IVA sobre el neto gravado; IIBB sobre el neto más los impuestos internos. */
export function basesDePercepcion(totales: TotalesDeCompra, discriminaIva: boolean): Record<TipoDePercepcion, number> {
  const neto = netoGravado(totales, discriminaIva)
  return {
    iva: Math.max(0, neto),
    iibb: Math.max(0, redondear(neto + totales.impuestosInternos, 2)),
  }
}

/** Alícuota que el servidor sugiere para el proveedor y el impuesto; vacía si no percibe o no hay proveedor. */
export function alicuotaDePercepcionPorDefecto(
  proveedor: ProveedorDePercepciones | null,
  tipo: TipoDePercepcion,
): number | null {
  if (proveedor === null) return null
  return tipo === 'iibb' ? proveedor.alicuotaPercepcionIibbPorDefecto : proveedor.alicuotaPercepcionIvaPorDefecto
}

/** Las dos filas fijas de la compra: IIBB siempre, IVA solo si el comprobante discrimina IVA, y ninguna en un tipo que no
 * registra libro IVA. Vienen en modo automático con la alícuota del proveedor (vacía si no percibe: fila inerte). */
export function percepcionesSugeridas(
  encabezado: EncabezadoDeCompraFormulario,
  referencia: ReferenciaDePercepciones,
): PercepcionFormulario[] {
  const tipo = referencia.tipos.find((t) => t.id === encabezado.idTipoComprobante) ?? null
  if (tipo === null || !tipo.registraLibroIva) return []

  const proveedor = referencia.proveedores.find((p) => p.id === encabezado.idProveedor) ?? null
  const discrimina = discriminaIvaEfectivo(tipo, encabezado.discriminaIva)

  const sugeridas: PercepcionFormulario[] = []
  for (const impuesto of ['iibb', 'iva'] as const) {
    if (impuesto === 'iva' && !discrimina) continue
    sugeridas.push({
      tipo: impuesto,
      baseImponible: null,
      alicuota: alicuotaDePercepcionPorDefecto(proveedor, impuesto),
      importe: null,
      automatica: true,
    })
  }

  return sugeridas
}

/** Combina lo que ya hay con lo sugerido: las filas que el operador tocó se respetan; las automáticas que dejaron de
 * corresponder (otro tipo) se retiran y las que siguen correspondiendo toman la alícuota vigente, salvo la que el operador
 * tipeó; esa se retiene aunque no corresponda (oculta) para recuperarla al volver. Lo sugerido que falta se agrega. */
export function fusionarSugerencias(
  actuales: PercepcionFormulario[],
  sugeridas: PercepcionFormulario[],
): PercepcionFormulario[] {
  const vigentes = actuales
    .filter((p) => !p.automatica || p.alicuotaPropia || sugeridas.some((s) => s.tipo === p.tipo))
    .map((p) => {
      const sugerida = sugeridas.find((s) => s.tipo === p.tipo)
      return p.automatica && sugerida && !p.alicuotaPropia ? { ...p, alicuota: sugerida.alicuota } : p
    })
  const nuevas = sugeridas.filter((s) => !vigentes.some((p) => p.tipo === s.tipo))
  return [...vigentes, ...nuevas]
}

/** Aplica las sugerencias al encabezado: se llama al cambiar proveedor, tipo, punto de venta o
 * "discrimina IVA", que son los datos de los que dependen. */
export function conSugerenciasDePercepcion(
  encabezado: EncabezadoDeCompraFormulario,
  referencia: ReferenciaDePercepciones,
): EncabezadoDeCompraFormulario {
  return {
    ...encabezado,
    percepciones: fusionarSugerencias(encabezado.percepciones, percepcionesSugeridas(encabezado, referencia)),
  }
}

/** Elegir proveedor pre-carga su modo de precios y le devuelve a las filas automáticas la alícuota del proveedor nuevo
 * (la tipeada era sobre el anterior). Las filas "A mano" no se tocan: se vuelven al cálculo con "Recalcular".
 * Con `conservarModo` (el borrador ya tiene líneas con costo tipeado) el modo de precios actual se respeta: cambiarlo
 * reinterpretaría importes que el operador ya cargó. */
export function alElegirProveedor(
  encabezado: EncabezadoDeCompraFormulario,
  idProveedor: number | '',
  referencia: ReferenciaDePercepciones,
  conservarModo = false,
): EncabezadoDeCompraFormulario {
  const proveedor = referencia.proveedores.find((p) => p.id === idProveedor) ?? null
  return conSugerenciasDePercepcion(
    {
      ...encabezado,
      idProveedor,
      preciosIncluyenIva: conservarModo ? encabezado.preciosIncluyenIva : (proveedor?.preciosIncluyenIva ?? false),
      percepciones: encabezado.percepciones.map((p) => (p.automatica ? { ...p, alicuotaPropia: false } : p)),
    },
    referencia,
  )
}

/** Llena base e importe de las filas automáticas a partir de la base vigente de cada impuesto; las demás quedan como
 * están. Es una función de los datos del render: no se guarda en el estado. */
export function resolverPercepciones(
  percepciones: PercepcionFormulario[],
  bases: Record<TipoDePercepcion, number>,
): PercepcionFormulario[] {
  return percepciones.map((p) => {
    if (!p.automatica) return p
    const base = bases[p.tipo]
    return {
      ...p,
      baseImponible: base,
      importe: p.alicuota === null ? null : importeDePercepcion(base, p.alicuota),
    }
  })
}

function hayCambioReal(
  resuelta: PercepcionFormulario,
  cambios: Partial<Pick<PercepcionFormulario, 'baseImponible' | 'alicuota' | 'importe'>>,
): boolean {
  return (Object.keys(cambios) as (keyof typeof cambios)[]).some((campo) => cambios[campo] !== resuelta[campo])
}

/** Cambio manual de una fila. Parte de la fila ya resuelta (lo que el operador ve). Tipear el importe lo deja tal cual,
 * porque manda la factura, y congela la fila ("A mano"); tipear la base la congela y re-propone el importe. Tipear solo la
 * alícuota de una fila automática la mantiene automática: base e importe siguen derivándose en vivo. */
export function editarPercepcion(
  resuelta: PercepcionFormulario,
  cambios: Partial<Pick<PercepcionFormulario, 'baseImponible' | 'alicuota' | 'importe'>>,
): PercepcionFormulario {
  // Pasar por un campo y salir sin cambiarlo emite el mismo valor al perder el foco: no es un cambio del operador.
  if (!hayCambioReal(resuelta, cambios)) return resuelta

  const soloAlicuota = 'alicuota' in cambios && !('baseImponible' in cambios) && !('importe' in cambios)
  if (soloAlicuota && resuelta.automatica) {
    return { tipo: resuelta.tipo, baseImponible: null, alicuota: cambios.alicuota ?? null, importe: null, automatica: true, alicuotaPropia: true }
  }

  const siguiente = { ...resuelta, ...cambios, automatica: false }
  if ('importe' in cambios) return siguiente

  const { baseImponible, alicuota } = siguiente
  return {
    ...siguiente,
    importe: baseImponible === null || alicuota === null ? siguiente.importe : importeDePercepcion(baseImponible, alicuota),
  }
}

/** "Recalcular": la fila vuelve al cálculo automático con la alícuota que sugiere el proveedor. */
export function recalcularPercepcion(
  tipo: TipoDePercepcion,
  encabezado: EncabezadoDeCompraFormulario,
  referencia: ReferenciaDePercepciones,
): PercepcionFormulario {
  const proveedor = referencia.proveedores.find((p) => p.id === encabezado.idProveedor) ?? null
  return {
    tipo,
    baseImponible: null,
    alicuota: alicuotaDePercepcionPorDefecto(proveedor, tipo),
    importe: null,
    automatica: true,
  }
}

/** Un comprobante persistido → filas del formulario (siempre manuales: son lo que se guardó). */
export function percepcionesDesdeDetalle(
  percepciones: { tipo: TipoDePercepcion; alicuota: number; baseImponible: number | null; importe: number | null }[],
): PercepcionFormulario[] {
  return percepciones.map((p) => ({
    tipo: p.tipo,
    baseImponible: p.baseImponible,
    alicuota: p.alicuota,
    importe: p.importe,
    automatica: false,
  }))
}

/** Al editar una compra confirmada las percepciones se recalculan con las reglas vigentes y pisan lo guardado: todas las
 * filas pasan a automáticas (la fusión posterior retira las que ya no corresponden y agrega las que faltan). */
export function percepcionesRecalculadas(percepciones: PercepcionFormulario[]): PercepcionFormulario[] {
  return percepciones.map((p) => ({ tipo: p.tipo, baseImponible: null, alicuota: p.alicuota, importe: null, automatica: true }))
}
