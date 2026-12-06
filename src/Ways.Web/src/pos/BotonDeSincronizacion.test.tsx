import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProveedorDeAccionesDePos, useRegistroDeAccionesDePos } from './AccionesDePosContext'
import type { EjecutoresDePos, EstadoDeAccionesDePos } from './AccionesDePosContext'
import { BotonDeSincronizacion } from './BotonDeSincronizacion'
import { IndicadorDeSincronizacion } from './IndicadorDeSincronizacion'
import type { EstadoDeSincronizacion } from './estadoDeSincronizacion'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const estado = (tipo: EstadoDeSincronizacion['tipo'], pendientes: number, descripcion: string): EstadoDeSincronizacion => ({ tipo, pendientes, descripcion })

describe('BotonDeSincronizacion', () => {
  it.each([
    [estado('ok', 0, 'Última sincronización hace 2 min'), 'ws-pos-sync--ok'],
    [estado('atrasado', 0, 'Última sincronización hace 12 min'), 'ws-pos-sync--atrasado'],
    [estado('pendientes', 3, 'Última sincronización hace 7 min · 3 ventas sin sincronizar'), 'ws-pos-sync--pendientes'],
    [estado('offline', 3, 'Sin conexión · última sincronización hace 25 min · 3 ventas sin sincronizar'), 'ws-pos-sync--offline'],
  ])('muestra tooltip, nombre accesible y clase del estado %#', (est, clase) => {
    render(<BotonDeSincronizacion estado={est} sincronizando={false} deshabilitado={false} alSincronizar={() => {}} />)
    const boton = screen.getByRole('button', { name: `${est.descripcion}. Sincronizar ahora` })
    expect(boton).toHaveAttribute('title', est.descripcion)
    expect(boton).toHaveClass(clase)
    expect(boton).toBeEnabled()
  })

  it('la insignia con la cantidad solo aparece con ventas pendientes', () => {
    const { rerender } = render(<BotonDeSincronizacion estado={estado('pendientes', 3, 'x')} sincronizando={false} deshabilitado={false} alSincronizar={() => {}} />)
    expect(screen.getByText('3')).toBeInTheDocument()
    rerender(<BotonDeSincronizacion estado={estado('ok', 0, 'x')} sincronizando={false} deshabilitado={false} alSincronizar={() => {}} />)
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('el click y el teclado disparan la acción', async () => {
    const alSincronizar = vi.fn()
    render(<BotonDeSincronizacion estado={estado('ok', 0, 'Última sincronización hace 1 min')} sincronizando={false} deshabilitado={false} alSincronizar={alSincronizar} />)
    await userEvent.click(screen.getByRole('button'))
    await userEvent.tab()
    screen.getByRole('button').focus()
    await userEvent.keyboard('{Enter}')
    expect(alSincronizar).toHaveBeenCalledTimes(2)
  })

  it('sincronizando: gira, queda inactivo (sin perder el foco) y el nombre accesible no ofrece sincronizar', async () => {
    const alSincronizar = vi.fn()
    render(<BotonDeSincronizacion estado={estado('ok', 0, 'Última sincronización hace 1 min')} sincronizando deshabilitado={false} alSincronizar={alSincronizar} />)
    const boton = screen.getByRole('button', { name: 'Sincronizando…' })
    expect(boton).toHaveAttribute('aria-disabled', 'true')
    expect(boton).not.toBeDisabled()
    boton.focus()
    expect(boton).toHaveFocus()
    expect(boton).toHaveClass('ws-pos-sync--girando')
    await userEvent.click(boton)
    expect(alSincronizar).not.toHaveBeenCalled()
  })

  it('deshabilitado por la acción no disponible', async () => {
    const alSincronizar = vi.fn()
    render(<BotonDeSincronizacion estado={estado('ok', 0, 'x')} sincronizando={false} deshabilitado alSincronizar={alSincronizar} />)
    const boton = screen.getByRole('button')
    expect(boton).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(boton)
    expect(alSincronizar).not.toHaveBeenCalled()
  })
})

function estadoDePos(sobrescribir: Partial<EstadoDeAccionesDePos> = {}): EstadoDeAccionesDePos {
  return {
    listo: true,
    turnoAbierto: true,
    imposible: false,
    verificandoCierre: false,
    retiroOfrecido: true,
    puedeSincronizar: true,
    sincronizando: false,
    sincronizacion: { ultimaEn: new Date(Date.now() - 2 * 60_000).toISOString(), pendientes: 0, enLinea: true },
    habilitadas: { abrirTurno: false, cerrarTurno: true, retirar: true, sincronizar: true },
    ...sobrescribir,
  }
}

function Pantalla({ estadoPos, ejecutores }: { estadoPos: EstadoDeAccionesDePos; ejecutores: EjecutoresDePos }) {
  useRegistroDeAccionesDePos(estadoPos, ejecutores)
  return null
}

function montar(estadoPos: EstadoDeAccionesDePos) {
  const ejecutores = { abrirTurno: vi.fn(), cerrarTurno: vi.fn(), retirar: vi.fn(), sincronizar: vi.fn(), enfocarEscaneo: vi.fn() } satisfies EjecutoresDePos
  render(
    <MemoryRouter initialEntries={['/vender']}>
      <ProveedorDeAccionesDePos>
        <IndicadorDeSincronizacion />
        <Pantalla estadoPos={estadoPos} ejecutores={ejecutores} />
      </ProveedorDeAccionesDePos>
    </MemoryRouter>,
  )
  return ejecutores
}

describe('IndicadorDeSincronizacion', () => {
  it('toma el estado del contexto y el click pide la acción sincronizar', async () => {
    const ejecutores = montar(
      estadoDePos({ sincronizacion: { ultimaEn: new Date(Date.now() - 7 * 60_000).toISOString(), pendientes: 3, enLinea: true } }),
    )
    const boton = await screen.findByRole('button', { name: /Última sincronización hace 7 min · 3 ventas sin sincronizar\. Sincronizar ahora/ })
    expect(screen.getByText('3')).toBeInTheDocument()
    await userEvent.click(boton)
    expect(ejecutores.sincronizar).toHaveBeenCalledTimes(1)
  })

  it('sin conexión muestra el estado offline', async () => {
    montar(estadoDePos({ sincronizacion: { ultimaEn: null, pendientes: 0, enLinea: false } }))
    expect(await screen.findByRole('button', { name: 'Sin conexión · sin sincronizar todavía. Sincronizar ahora' })).toHaveClass('ws-pos-sync--offline')
  })

  it('no se muestra si no hay nada que sincronizar', () => {
    montar(estadoDePos({ puedeSincronizar: false, habilitadas: { abrirTurno: false, cerrarTurno: true, retirar: true, sincronizar: false } }))
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('con la acción no habilitada queda deshabilitado', async () => {
    montar(estadoDePos({ habilitadas: { abrirTurno: false, cerrarTurno: true, retirar: true, sincronizar: false } }))
    expect(await screen.findByRole('button')).toHaveAttribute('aria-disabled', 'true')
  })

  describe('refresco cada 30 s', () => {
    function montarConReloj(ultimaEn: string) {
      return montar(estadoDePos({ sincronizacion: { ultimaEn, pendientes: 0, enLinea: true } }))
    }

    it('el tooltip actualiza la antigüedad y pasa de al día a atrasado a los 5 minutos sin nueva publicación', () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
      montarConReloj(new Date(Date.now() - 2 * 60_000).toISOString())
      expect(screen.getByRole('button')).toHaveAttribute('title', 'Última sincronización hace 2 min')
      expect(screen.getByRole('button')).toHaveClass('ws-pos-sync--ok')

      act(() => {
        vi.advanceTimersByTime(60_000)
      })
      expect(screen.getByRole('button')).toHaveAttribute('title', 'Última sincronización hace 3 min')
      expect(screen.getByRole('button')).toHaveClass('ws-pos-sync--ok')

      act(() => {
        vi.advanceTimersByTime(3 * 60_000)
      })
      expect(screen.getByRole('button')).toHaveClass('ws-pos-sync--atrasado')
    })

    it('al desmontar limpia el intervalo: no queda ningún timer', () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
      const { unmount } = render(
        <MemoryRouter>
          <ProveedorDeAccionesDePos>
            <IndicadorDeSincronizacion />
          </ProveedorDeAccionesDePos>
        </MemoryRouter>,
      )
      expect(vi.getTimerCount()).toBe(1)
      unmount()
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
