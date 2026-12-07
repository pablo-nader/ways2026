import { useEffect, useState } from 'react'
import { useAccionesDePos } from './AccionesDePosContext'
import { BotonDeSincronizacion } from './BotonDeSincronizacion'
import { estadoDeSincronizacion } from './estadoDeSincronizacion'

const REFRESCO_DEL_INDICADOR_MS = 30_000

/** Indicador de sincronización del header: recalcula la antigüedad cada tanto para que el tooltip
 * y el aviso de atraso no queden congelados entre registros de estado. */
export function IndicadorDeSincronizacion() {
  const { estado, solicitar } = useAccionesDePos()
  const [ahora, setAhora] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setAhora(new Date()), REFRESCO_DEL_INDICADOR_MS)
    return () => clearInterval(id)
  }, [])
  if (!estado?.puedeSincronizar || !estado.sincronizacion) return null
  const { ultimaEn, pendientes, enLinea } = estado.sincronizacion
  return (
    <BotonDeSincronizacion
      estado={estadoDeSincronizacion({ ultimaEn, pendientes, enLinea, ahora })}
      sincronizando={estado.sincronizando}
      deshabilitado={!estado.habilitadas.sincronizar}
      alSincronizar={() => solicitar('sincronizar')}
    />
  )
}
