/**
 * Copia de los rechazos de una baja lógica (etapa 20, slice 5).
 *
 * Módulo PURO: sin React y sin fetch, para que cada rama se pueda probar sin montar una pantalla.
 *
 * Dos reglas, y las dos vienen del spec `bajas-de-organizacion` → *The Complete 409 Code Set Is
 * Exactly Six Codes*:
 *
 * 1. La copia se elige por `codigo` y NUNCA por `mensaje`. El código es contrato; el mensaje es
 *    texto libre que el servidor degrada a una frase genérica cuando la tabla que bloquea no tiene
 *    etiqueta. Cambiar el `mensaje` no puede cambiar qué copia se rinde.
 * 2. El `mensaje` tampoco se tira. Es lo ÚNICO que dice QUÉ bloquea ("…porque tiene 3 ventas") y
 *    va PRIMERO; la copia elegida por el código va detrás y agrega lo que el mensaje no trae: qué
 *    hacer al respecto. Tragarlo en un error genérico dejaba al operador sin la única información
 *    accionable de la respuesta.
 *
 * Las dos excepciones a (2) son el 404 y el 5xx SIN `resultado_incierto`, y las dos están
 * justificadas abajo. Un 5xx CON ese código no es excepción: rinde el mensaje del servidor como
 * cualquier otro, porque ahí el mensaje es lo único que dice qué hacer.
 */
import { ErrorApi } from './cliente'

/** El sujeto de la baja, tal como entra en la copia ("No se pudo dar de baja **el tenant**").
 * Los siete últimos son los de `fix/web-bajas-catalogos`: catálogos de tenant + proveedores,
 * mismo texto que `SujetoDeBaja` del lado del servidor (`ServicioDeAreas`, `ServicioDeMarcas`,
 * etc.) para que la copia del 409 y la puerta de confirmación nombren la entidad igual. `el equipo`
 * (se revoca) y `la familia` (se disuelve) no son una baja de catálogo: la acción propia de cada una
 * viaja en el parámetro `accion` de `copiaDeFalloDeBaja`. */
export type SujetoDeBaja =
  | 'el tenant'
  | 'la empresa'
  | 'el punto de venta'
  | 'la sucursal'
  | 'el usuario'
  | 'el área'
  | 'la categoría'
  | 'la marca'
  | 'el grupo'
  | 'el medio de pago'
  | 'la lista de precios'
  | 'el proveedor'
  | 'el equipo'
  | 'la familia'
  | 'el dominio'
  | 'el producto'
  | 'la variante'
  | 'la presentación'
  | 'la unidad de medida'
  | 'el artículo base'

/**
 * Los códigos de conflicto de baja, cada uno con su propia guía. Nace con los SEIS de la etapa 20
 * (las cuatro de uso indican qué hacer con los datos que bloquean, las dos de mínimo estructural
 * indican DÓNDE se hace la baja que sí corresponde) y suma los de `fix/web-bajas-catalogos`: los
 * SIETE `*_en_uso` de catálogos de tenant y proveedores (misma familia que las cuatro de la
 * etapa 20 — reasignar o desactivar en vez de borrar) y los DOS propios de listas de precio
 * (`lista_default_no_se_puede_eliminar`, `lista_referenciada_como_base`), que ya existían del
 * lado del servidor (`ServicioDeListasPrecio`) pero no tenían guía acá.
 *
 * Congelado a propósito y sin `Record<CodigoConocido, …>`: si el servidor sumara un código nuevo,
 * cae por el fallback genérico —que igual rinde el mensaje— en vez de romper el build.
 *
 * Es un `Map` y no un objeto literal porque el `codigo` viene del SERVIDOR: sobre un objeto,
 * `GUIA['constructor']` o `GUIA['toString']` resuelven contra el prototipo y devuelven algo que no
 * es una guía, así que un código exótico dejaba de caer por el fallback. `Map.get` solo ve las
 * claves propias.
 */
const GUIA_POR_CODIGO: ReadonlyMap<string, string> = new Map([
  ['tenant_en_uso', 'Dá de baja o reasigná esos datos antes de eliminar el tenant.'],
  ['empresa_en_uso', 'Dá de baja o reasigná esos datos antes de eliminar la empresa.'],
  ['punto_venta_en_uso', 'Dá de baja o reasigná esos datos antes de eliminar el punto de venta.'],
  ['sucursal_en_uso', 'Dá de baja o reasigná esos datos antes de eliminar la sucursal.'],
  ['sucursal_con_puntos_venta', 'Movelas a otra sucursal desde la pantalla de Puntos de venta primero.'],
  ['usuario_en_uso', 'Reasigná o dá de baja esas operaciones antes de eliminar la cuenta.'],
  ['ultima_empresa_del_tenant', 'La baja del tenant se hace desde la pantalla de Tenants.'],
  ['ultimo_punto_venta_de_la_empresa', 'La baja de la empresa se hace desde la pantalla de Empresas.'],
  ['area_en_uso', 'Reasigná esos datos o desactivá el área para que no se ofrezca más.'],
  ['categoria_en_uso', 'Reasigná esos datos o desactivá la categoría para que no se ofrezca más.'],
  ['marca_en_uso', 'Reasigná esos datos o desactivá la marca para que no se ofrezca más.'],
  ['grupo_en_uso', 'Reasigná esos datos o desactivá el grupo para que no se ofrezca más.'],
  ['producto_en_uso', 'Reasigná esos datos o desactivá el producto para que no se ofrezca más.'],
  ['variante_en_uso', 'Reasigná esos datos o desactivá la variante para que no se ofrezca más.'],
  ['presentacion_en_uso', 'Reasigná esos datos o desactivá la presentación para que no se ofrezca más.'],
  ['unidad_medida_en_uso', 'Reasigná esos datos o desactivá la unidad de medida para que no se ofrezca más.'],
  ['medio_pago_en_uso', 'Reasigná esos datos o desactivá el medio de pago para que no se ofrezca más.'],
  ['lista_precio_en_uso', 'Reasigná esos datos o desactivá la lista de precios para que no se ofrezca más.'],
  ['proveedor_en_uso', 'Reasigná esos datos o desactivá el proveedor para que no se ofrezca más.'],
  ['lista_default_no_se_puede_eliminar', 'Asigná el estado default a otra lista primero.'],
  ['lista_referenciada_como_base', 'Desactivá o cambiá la base de las listas derivadas primero.'],
])

/**
 * Copia del 404. Es deliberadamente NEUTRA y NO anexa el mensaje del servidor: un admin de tenant
 * que apunta a una entidad de otro tenant recibe exactamente este 404
 * (`PoliticaDeRoles.ValidarAlcanceDeTenant`, ADR-8), y la pantalla no puede insinuar que la fila
 * existe en otro lado. "Ya no existe" es lo mismo que ve quien apunta a un id inventado — que es
 * justo lo que el anti-oráculo pide, también en la capa de UI.
 */
const COPIA_NO_ENCONTRADO = 'Ya no existe o no está a tu alcance. Actualizá el listado.'

/**
 * Copia LOCAL del 5xx desconocido: un `error_interno` no trae detalle útil, así que el mensaje del
 * servidor ("Ocurrió un error inesperado") no agrega nada y no se anexa. Lo que sí importa es que
 * la baja NO es reintentable automáticamente — las tres bajas corren con
 * `FabricaDeEstrategiaSinReintento`, así que un commit cuyo ACK se perdió deja la baja PUEDE-hecha.
 * Decir "reintentá" a secas invitaba a un segundo intento sobre algo ya borrado; por eso manda a
 * verificar primero.
 *
 * NO es la copia del commit ambiguo: ésa ahora nace en el servidor. `ManejadorDeErrores` traduce
 * todo fallo transitorio a un `503 resultado_incierto` cuyo `mensaje` ya dice qué verificar, y hay
 * sitios que agregan un paso propio que esta copia local no puede conocer (el alta de tenant manda
 * a restablecer la contraseña del admin). Por eso un 5xx CON `resultado_incierto` rinde el texto
 * del servidor y este fallback queda solo para el 5xx que de verdad no dice nada.
 */
export const COPIA_RESULTADO_INCIERTO =
  'No se pudo confirmar el resultado: verificá el listado antes de reintentar.'

/** El código con el que el servidor marca un commit ambiguo (`ManejadorDeErrores`). */
export const CODIGO_RESULTADO_INCIERTO = 'resultado_incierto'

/**
 * Texto a rendir ante un fallo de baja: `{mensaje del servidor} {guía elegida por el código}`.
 *
 * Un error que no es `ErrorApi` (la red se cayó, el fetch explotó) no trae ni código ni mensaje
 * confiable y comparte la copia del resultado incierto: tampoco se sabe si el servidor commiteó.
 *
 * `accion` nombra la baja cuando la pantalla la llama de otra forma (la revocación de un equipo es
 * una baja lógica con las mismas ramas de 404 y 5xx).
 */
export function copiaDeFalloDeBaja(error: unknown, sujeto: SujetoDeBaja, accion = 'dar de baja'): string {
  const encabezado = `No se pudo ${accion} ${sujeto}.`

  if (!(error instanceof ErrorApi)) return `${encabezado} ${COPIA_RESULTADO_INCIERTO}`
  if (error.estado === 404) return `${encabezado} ${COPIA_NO_ENCONTRADO}`

  if (error.estado >= 500) {
    const delServidor = error.message.trim()
    const esCommitAmbiguo = error.codigo === CODIGO_RESULTADO_INCIERTO && delServidor.length > 0

    return `${encabezado} ${esCommitAmbiguo ? delServidor : COPIA_RESULTADO_INCIERTO}`
  }

  // El mensaje del servidor va primero porque es el que nombra el bloqueo; el encabezado solo lo
  // reemplaza cuando vino vacío, para que nunca quede un alert sin texto.
  const detalle = error.message.trim() || encabezado
  const guia = GUIA_POR_CODIGO.get(error.codigo)

  return guia ? `${detalle} ${guia}` : detalle
}

/** Lo mínimo que la puerta de confirmación del tenant necesita: sus contadores de hijos vivos. */
export type ContadoresDeTenant = {
  cantidadEmpresas: number
  cantidadPuntosVenta: number
  cantidadUsuarios: number
}

/**
 * Lo que se va con el tenant en la MISMA cascada (spec `bajas-de-organizacion` → *Cascade Is
 * Bounded To The Organization Projection And Shares One Instant*): sus empresas, sus puntos de
 * venta y sus usuarios. La puerta de confirmación tiene que nombrarlo — dar de baja un tenant no
 * es dar de baja una fila, y el operador no puede enterarse después.
 *
 * Los contadores en cero NO se listan: anunciar "0 usuarios" entre las cosas que se dan de baja es
 * ruido que compite con las que sí se van.
 */
export function arrastreDeTenant(contadores: ContadoresDeTenant): string[] {
  return [
    frase(contadores.cantidadEmpresas, 'empresa', 'empresas'),
    frase(contadores.cantidadPuntosVenta, 'punto de venta', 'puntos de venta'),
    frase(contadores.cantidadUsuarios, 'usuario', 'usuarios'),
  ].filter((linea): linea is string => linea !== null)
}

function frase(cantidad: number, singular: string, plural: string): string | null {
  if (cantidad <= 0) return null

  return `${cantidad} ${cantidad === 1 ? singular : plural}`
}
