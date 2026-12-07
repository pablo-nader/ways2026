import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShellPos } from './ShellPos'
import { useRegistroDeAccionesDePos } from './AccionesDePosContext'
import type { EstadoDeAccionesDePos } from './AccionesDePosContext'
import { ROL } from '../api/tipos'
import type { PuntoVentaListado, UsuarioAutenticado } from '../api/tipos'
import type { DispositivoActual } from '../api/dispositivos'

vi.mock('../api/cliente', () => ({
  api: { get: () => new Promise(() => {}), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  alPerderLaSesion: () => () => {},
  ErrorApi: class ErrorApiMock extends Error {},
  ErrorDeRed: class ErrorDeRedMock extends Error {},
}))

vi.mock('../api/perfil', () => ({
  clienteDePerfil: { obtener: () => new Promise(() => {}), actualizar: vi.fn(), cambiarPassword: vi.fn() },
}))

vi.mock('./finDeSesionLocal', () => ({ terminarSesionLocalDelPos: () => Promise.resolve() }))

vi.mock('../impresion/impresora', () => ({
  enEscritorio: () => false,
  abrirConfiguracion: vi.fn(),
  imprimir: vi.fn(),
}))

const ESTADO: EstadoDeAccionesDePos = {
  listo: true,
  turnoAbierto: true,
  imposible: false,
  verificandoCierre: false,
  retiroOfrecido: false,
  puedeSincronizar: true,
  sincronizando: false,
  sincronizacion: { ultimaEn: new Date().toISOString(), pendientes: 2, enLinea: true },
  habilitadas: { abrirTurno: false, cerrarTurno: true, retirar: false, sincronizar: true },
}

vi.mock('../paginas/Pos', () => ({
  Pos: function PosRegistrante() {
    useRegistroDeAccionesDePos(ESTADO, { abrirTurno: vi.fn(), cerrarTurno: vi.fn(), retirar: vi.fn(), sincronizar: vi.fn(), enfocarEscaneo: vi.fn() })
    return <p>pantalla de venta</p>
  },
}))
vi.mock('../paginas/VentasDelTurno', () => ({ VentasDelTurno: () => <p>ventas del turno</p> }))
vi.mock('../paginas/PagosDelTurno', () => ({ PagosDelTurno: () => <p>pagos del turno</p> }))
vi.mock('../paginas/CierresDeCaja', () => ({ CierresDeCaja: () => <p>cierres de caja</p> }))
vi.mock('../paginas/CajaZ', () => ({ CajaZ: () => <p>caja z</p> }))

const DISPOSITIVO: DispositivoActual = {
  id: 1,
  nombre: 'Caja 1',
  idPuntoVenta: 7,
  puntoVenta: { numero: 1, nombre: 'Local Centro' },
  empresa: { nombre: 'Almacén Demo' },
}

const USUARIO: UsuarioAutenticado = {
  id: 4,
  usuario: 'jperez',
  mail: 'jperez@ways.test',
  rolId: ROL.Vendedor,
  rol: 'Vendedor',
  ultimaConexion: null,
  idTenant: 1,
}

const PUNTO_DE_VENTA = {
  id: 7,
  idTenant: 1,
  idEmpresa: 3,
  nombre: 'Local Centro',
  domicilio: null,
  horario: null,
  whatsapp: null,
  instagram: null,
  facebook: null,
  web: null,
  nombreTenant: 'Tenant Demo',
  razonSocialEmpresa: 'Empresa Demo',
  modo: 'Web',
} as PuntoVentaListado

function IrA({ ruta }: { ruta: string }) {
  const navegar = useNavigate()
  return <button onClick={() => void navegar(ruta)}>{`ir a ${ruta}`}</button>
}

afterEach(cleanup)

describe('ShellPos — indicador de sincronización', () => {
  it('aparece con lo que publica la pantalla de venta y desaparece al desmontarla', async () => {
    render(
      <MemoryRouter initialEntries={['/vender']}>
        <ShellPos dispositivo={DISPOSITIVO} usuario={USUARIO} puntoVenta={PUNTO_DE_VENTA} alCerrarSesion={vi.fn()} />
        <IrA ruta="/ventas-del-turno" />
      </MemoryRouter>,
    )
    const banner = (await screen.findByRole('img', { name: 'Ways' })).closest('header') as HTMLElement
    expect(await within(banner).findByRole('button', { name: /^Última sincronización hace .*· 2 ventas sin sincronizar\. Sincronizar ahora$/ })).toBeInTheDocument()

    await userEvent.click(screen.getByText('ir a /ventas-del-turno'))

    expect(await screen.findByText('ventas del turno')).toBeInTheDocument()
    expect(within(banner).queryByRole('button', { name: /Sincronizar ahora/ })).not.toBeInTheDocument()
  })
})
