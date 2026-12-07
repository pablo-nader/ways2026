export const AVISO_PAGO_REPETIDO = 'No se creó un pago nuevo: ya estaba registrado. Si es otro pago, registralo de nuevo.'
export const AVISO_CLAVE_REUTILIZADA =
  'Este pago no se registró: un intento anterior ya se había guardado (puede haberse eliminado). Revisá el listado de pagos.'

/**
 * El aviso que queda a la vista cuando termina un alta. Si no trae uno (`nuevo` vacío) el pago se creó: se borran los
 * avisos que dicen que no se había creado, para que no inviten a cargarlo otra vez. Cualquier otro queda, porque puede
 * ser de otro pago.
 */
export function avisoTrasElAlta(vigente: string, nuevo: string): string {
  if (nuevo) return nuevo
  return vigente === AVISO_PAGO_REPETIDO || vigente === AVISO_CLAVE_REUTILIZADA ? '' : vigente
}
