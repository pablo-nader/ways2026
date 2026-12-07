import { describe, expect, it } from 'vitest'
import { COPIA_RESULTADO_INCIERTO } from '../../api/bajas'
import {
  AVISO_CLAVE_REUTILIZADA,
  AVISO_CLAVE_REUTILIZADA_DE_PERSONAL,
  AVISO_CLAVE_REUTILIZADA_DEL_POS,
  avisoDePagoExistenteSinCajon,
  AVISO_PAGO_REPETIDO,
  avisoTrasElAlta,
} from './avisosDelAlta'

describe('avisoTrasElAlta', () => {
  it.each([
    ['repetido', AVISO_PAGO_REPETIDO],
    ['de clave reutilizada', AVISO_CLAVE_REUTILIZADA],
    ['de clave reutilizada en un pago de personal', AVISO_CLAVE_REUTILIZADA_DE_PERSONAL],
    ['de clave reutilizada en el POS', AVISO_CLAVE_REUTILIZADA_DEL_POS],
    ['de pago existente sin abrir el cajón', avisoDePagoExistenteSinCajon('10/10/2026', '$ 500,00')],
  ])('un pago creado borra el aviso %s', (_caso, vigente) => {
    expect(avisoTrasElAlta(vigente, '')).toBe('')
  })

  it.each([
    ['el de resultado incierto', COPIA_RESULTADO_INCIERTO],
    ['uno ajeno al alta', 'El pago se guardó, pero no se aplicó a las compras: x'],
    ['la ausencia de aviso', ''],
  ])('un pago creado conserva %s', (_caso, vigente) => {
    expect(avisoTrasElAlta(vigente, '')).toBe(vigente)
  })

  it('un alta que trae aviso lo deja en lugar del vigente', () => {
    expect(avisoTrasElAlta(AVISO_PAGO_REPETIDO, COPIA_RESULTADO_INCIERTO)).toBe(COPIA_RESULTADO_INCIERTO)
  })
})
