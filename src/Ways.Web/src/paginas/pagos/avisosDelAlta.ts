import type { ResultadoDelEnvio } from './claveDeAlta'

export const AVISO_PAGO_REPETIDO = 'No se creó un pago nuevo: ya estaba registrado. Si es otro pago, registralo de nuevo.'
export const AVISO_CLAVE_REUTILIZADA =
  'Este pago no se registró: un intento anterior ya se había guardado (puede haberse eliminado). Revisá el listado de pagos.'
export const AVISO_CLAVE_REUTILIZADA_DE_PERSONAL =
  'Este pago no se registró: un intento anterior ya se había guardado (quizá con otros datos, o se anuló o reasignó después). Revisá la cuenta del empleado.'
export const AVISO_CLAVE_REUTILIZADA_DEL_POS =
  'Este pago no se registró: un intento anterior se había guardado, quizá con otros datos. Revisá los pagos del turno antes de registrar otro; si no está, avisá a administración.'
export const AVISO_PAGO_DEL_POS_SIN_CONFIRMAR =
  'No se pudo confirmar el pago: revisá los pagos del turno. Si reintentás con los mismos datos no se duplica.'

const COMIENZO_DE_PAGO_EXISTENTE_SIN_CAJON = 'No se registró un pago nuevo y no se abrió el cajón'

/** El `repetido` del POS cuya clave no consta como creada en el turno actual. */
export function avisoDePagoExistenteSinCajon(fecha: string, importe: string): string {
  return `${COMIENZO_DE_PAGO_EXISTENTE_SIN_CAJON}: ya existía uno del ${fecha} por ${importe}. Revisá los pagos del turno; si es otro pago, registralo de nuevo.`
}

const AVISOS_DE_PAGO_NO_CREADO = [
  AVISO_PAGO_REPETIDO,
  AVISO_CLAVE_REUTILIZADA,
  AVISO_CLAVE_REUTILIZADA_DE_PERSONAL,
  AVISO_CLAVE_REUTILIZADA_DEL_POS,
]

/** El aviso de un envío que respondió sin crear un pago, o vacío si lo creó. */
export function avisoDelEnvio(resultado: ResultadoDelEnvio, dePersonal: boolean): string {
  if (resultado === 'creado') return ''
  if (resultado === 'repetido') return AVISO_PAGO_REPETIDO
  return dePersonal ? AVISO_CLAVE_REUTILIZADA_DE_PERSONAL : AVISO_CLAVE_REUTILIZADA
}

/**
 * El aviso que queda a la vista cuando termina un alta. Si no trae uno (`nuevo` vacío) el pago se creó: se borran los
 * avisos que dicen que no se había creado, para que no inviten a cargarlo otra vez. Cualquier otro queda, porque puede
 * ser de otro pago.
 */
export function avisoTrasElAlta(vigente: string, nuevo: string): string {
  if (nuevo) return nuevo
  const noSeCreo = AVISOS_DE_PAGO_NO_CREADO.includes(vigente) || vigente.startsWith(COMIENZO_DE_PAGO_EXISTENTE_SIN_CAJON)
  return noSeCreo ? '' : vigente
}
