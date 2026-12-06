import { useCallback, useState } from 'react'
import { aplicarTema, guardarTema, leerTemaGuardado } from './tema'
import type { Tema } from './tema'

export function useTema(): [Tema, () => void, (tema: Tema) => void] {
  const [tema, setTema] = useState<Tema>(leerTemaGuardado)

  const elegirTema = useCallback((elegido: Tema) => {
    aplicarTema(elegido)
    guardarTema(elegido)
    setTema(elegido)
  }, [])

  const alternarTema = useCallback(() => {
    elegirTema(tema === 'oscuro' ? 'claro' : 'oscuro')
  }, [tema, elegirTema])

  return [tema, alternarTema, elegirTema]
}
