import { useEffect, useState } from 'react'
import { clienteDeParametros } from '../../../api/parametros'
import { MULTIPLO_DE_REDONDEO_POR_DEFECTO, multiploDeRedondeoDelParametro } from './sugerenciaDePrecio'

/** El múltiplo de redondeo de la sugerencia es un parámetro de la empresa. Hasta que se lee no hay sugerencia, para no mostrar un
 * precio redondeado con otro múltiplo; si no se puede leer se usa el default declarado. */
export function useMultiploDeRedondeo(idEmpresa: number | null): number | null {
  const [leido, setLeido] = useState<{ idEmpresa: number; multiplo: number } | null>(null)

  useEffect(() => {
    if (idEmpresa === null) return
    let vigente = true
    clienteDeParametros
      .resolver('redondeo_sugerencia_precio', idEmpresa, null)
      .then((parametro) => {
        if (vigente) setLeido({ idEmpresa, multiplo: multiploDeRedondeoDelParametro(parametro.valor) })
      })
      .catch(() => {
        if (vigente) setLeido({ idEmpresa, multiplo: MULTIPLO_DE_REDONDEO_POR_DEFECTO })
      })
    return () => {
      vigente = false
    }
  }, [idEmpresa])

  return leido !== null && leido.idEmpresa === idEmpresa ? leido.multiplo : null
}
