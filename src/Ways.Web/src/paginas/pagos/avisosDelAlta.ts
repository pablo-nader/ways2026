import type { ResultadoDelEnvio } from './claveDeAlta'

export const AVISO_PAGO_REPETIDO = 'No se creó un pago nuevo: ya estaba registrado. Si es otro pago, registralo de nuevo.'
export const AVISO_CLAVE_REUTILIZADA =
  'Este pago no se registró: un intento anterior ya se había guardado (puede haberse eliminado). Revisá el listado de pagos.'
export const AVISO_CLAVE_REUTILIZADA_DE_PERSONAL =
  'Este pago no se registró: un intento anterior ya se había guardado (puede haberse anulado o reasignado). Revisá la cuenta del empleado.'

const AVISOS_DE_PAGO_NO_CREADO = [AVISO_PAGO_REPETIDO, AVISO_CLAVE_REUTILIZADA, AVISO_CLAVE_REUTILIZADA_DE_PERSONAL]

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
  return AVISOS_DE_PAGO_NO_CREADO.includes(vigente) ? '' : vigente
}
