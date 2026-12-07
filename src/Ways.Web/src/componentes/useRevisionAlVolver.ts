import { useEffect, useState } from 'react'

/** Cuenta las veces que se volvió a la ventana: sumada a las dependencias de una lectura, la refresca. */
export function useRevisionAlVolver(): number {
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const avanzar = () => {
      if (document.visibilityState !== 'hidden') setRevision((previa) => previa + 1)
    }
    window.addEventListener('focus', avanzar)
    document.addEventListener('visibilitychange', avanzar)
    return () => {
      window.removeEventListener('focus', avanzar)
      document.removeEventListener('visibilitychange', avanzar)
    }
  }, [])

  return revision
}
