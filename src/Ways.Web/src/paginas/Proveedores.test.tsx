import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { Proveedores } from './Proveedores'
import { ErrorApi } from '../api/cliente'
import { Toaster } from '../toasts/Toaster'
import type { PaginaDeProveedores, ProveedorDeGrilla } from '../api/proveedores'
import type { ProveedorListado } from '../api/tipos'

function renderProveedores() {
  return render(<><Proveedores /><Toaster /></>, { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> })
}

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('../api/cliente', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...(args as [string])),
    post: (...args: unknown[]) => apiPostMock(...(args as [string, unknown])),
    put: (...args: unknown[]) => apiPutMock(...(args as [string, unknown])),
    delete: (...args: unknown[]) => apiDeleteMock(...(args as [string])),
  },
  ErrorApi: class ErrorApiMock extends Error {
    estado: number
    codigo: string
    constructor(estado: number, codigo: string, mensaje: string) {
      super(mensaje)
      this.estado = estado
      this.codigo = codigo
    }
  },
}))

function proveedorFixture(sobrescribir: Partial<ProveedorDeGrilla> = {}): ProveedorDeGrilla {
  return {
    id: 1,
    razonSocial: 'Proveedor Uno SA',
    nombreFantasia: null,
    cuit: null,
    idCondicionFiscal: 1,
    domicilio: null,
    telefono: null,
    email: null,
    vendedor: null,
    celularVendedor: null,
    supervisor: null,
    celularSupervisor: null,
    margen: null,
    observaciones: null,
    activo: true,
    idEmpresa: null,
    percibeIibb: false,
    percibeIva: false,
    preciosIncluyenIva: false,
    saldo: 0,
    pedidos: { cualquierDia: true, demoraDias: 1, dias: [] },
    enUso: false,
    ...sobrescribir,
  }
}

function paginaFixture(items: ProveedorDeGrilla[]): PaginaDeProveedores {
  return { items, total: items.length, pagina: 1, tamanio: 25, totalDebo: 0, totalAFavor: 0 }
}

/** El listado con el que abre la grilla: solo los activos. */
const LISTADO = '/proveedores?activo=true'

function mockearRutasBase(sobrescribir?: (ruta: string) => Promise<unknown> | undefined) {
  apiGetMock.mockImplementation((ruta: string) => {
    const propia = sobrescribir?.(ruta)
    if (propia) return propia
    if (ruta === LISTADO) return Promise.resolve(paginaFixture([proveedorFixture()]))
    if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([])
    return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
  })
}

beforeEach(() => {
  apiGetMock.mockReset()
  apiPostMock.mockReset()
  apiPutMock.mockReset()
  apiDeleteMock.mockReset()
})

// fix/web-bajas-catalogos: la baja de un proveedor reusa `ConfirmacionDeBaja` + `copiaDeFalloDeBaja`,
// mismo patrón que `Empresas.test.tsx`/`PaginaCatalogo.test.tsx` (`react-async-state` regla 10).

function bajaDe(razonSocial: string) {
  return within(screen.getByRole('row', { name: new RegExp(razonSocial) })).getByRole('button', { name: `Eliminar ${razonSocial}` })
}

describe('Proveedores — baja lógica (fix/web-bajas-catalogos)', () => {
  beforeEach(() => {
    apiDeleteMock.mockResolvedValue(undefined)
  })

  it('el botón de baja no llama a la API hasta que se confirma', async () => {
    const usuario = userEvent.setup()
    mockearRutasBase()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(bajaDe('Proveedor Uno SA'))
    expect(apiDeleteMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: 'Eliminar proveedor' })).toHaveTextContent(
      'Vas a eliminar a Proveedor Uno SA. No tiene compras ni pagos.',
    )
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('no se pierde nada')
    const botones = within(screen.getByRole('alertdialog')).getAllByRole('button')
    expect(botones.map((b) => b.textContent)).toEqual(['', 'Cancelar', 'Eliminar'])
    expect(botones[1]).toHaveFocus()

    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Proveedor "Proveedor Uno SA" eliminado.')
    expect(document.body.querySelector('.alert-success')).toBeNull()
    expect(apiDeleteMock).toHaveBeenCalledWith('/proveedores/1')
  })

  it('cancelar cierra la puerta y no llama nunca a la API', async () => {
    const usuario = userEvent.setup()
    mockearRutasBase()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(apiDeleteMock).not.toHaveBeenCalled()
  })

  /** Cláusula bajo prueba: `ocupadoRef`, la guarda de re-entrancia del mismo tick. */
  it('un segundo click sobre la confirmación en vuelo se descarta', async () => {
    mockearRutasBase()
    apiDeleteMock.mockImplementation(() => new Promise<void>(() => {}))
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await userEvent.setup().click(bajaDe('Proveedor Uno SA'))
    const confirmar = screen.getByRole('button', { name: 'Eliminar' })
    await act(async () => {
      confirmar.click()
      confirmar.click()
      await Promise.resolve()
    })

    expect(apiDeleteMock).toHaveBeenCalledTimes(1)
  })

  /** Cláusula bajo prueba: la ventana inerte completa (`bloqueado`) — ver `Empresas.test.tsx`. */
  it('durante el DELETE y su refresco no queda ninguna acción alcanzable', async () => {
    const usuario = userEvent.setup()
    let resolverDelete!: () => void
    let resolverRefresco!: (pagina: PaginaDeProveedores) => void

    const otro = proveedorFixture({ id: 2, razonSocial: 'Proveedor Dos SA', saldo: 100 })
    let cargas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([])
      if (ruta !== LISTADO) return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      cargas += 1
      if (cargas === 1) return Promise.resolve(paginaFixture([proveedorFixture(), otro]))

      return new Promise<PaginaDeProveedores>((resolver) => {
        resolverRefresco = resolver
      })
    })
    apiDeleteMock.mockImplementation(
      () =>
        new Promise<void>((resolver) => {
          resolverDelete = resolver
        }),
    )

    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))

    expect(screen.getByRole('button', { name: 'Eliminando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Limpiar' })).toBeDisabled()
    for (const boton of screen.getAllByRole('button', { name: /^Editar / })) {
      expect(boton).toBeDisabled()
    }
    for (const accion of [
      ...screen.getAllByRole('button', { name: /^(Eliminar|Pagar a) / }),
      ...screen.getAllByRole('link', { name: /^Cuenta corriente de / }),
    ]) {
      expect(accion).toHaveAttribute('aria-disabled', 'true')
    }

    // Dos SA se puede pagar y eliminar: solo el bloqueo explica que no pase nada.
    fireEvent.click(screen.getByRole('button', { name: 'Pagar a Proveedor Dos SA' }))
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar Proveedor Dos SA' }))
    fireEvent.click(screen.getByRole('button', { name: 'Editar Proveedor Dos SA' }))
    expect(fireEvent.click(screen.getByRole('link', { name: 'Cuenta corriente de Proveedor Dos SA' }))).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Proveedor Uno SA')
    expect(apiGetMock.mock.calls.some(([ruta]) => String(ruta).startsWith('/compras'))).toBe(false)
    expect(apiDeleteMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolverDelete()
      await Promise.resolve()
    })

    expect(await screen.findByRole('status')).toHaveTextContent('Proveedor "Proveedor Uno SA" eliminado.')
    // La tabla no se desmonta durante el refresco (sus filtros conservan el foco): las filas de antes quedan atenuadas
    // y sus acciones siguen inertes hasta que el refresco aterrice.
    expect(screen.getAllByRole('rowgroup')[1]).toHaveStyle({ opacity: '0.6' })
    for (const boton of screen.getAllByRole('button', { name: /^Editar / })) {
      expect(boton).toBeDisabled()
    }
    for (const boton of screen.getAllByRole('button', { name: /^Eliminar / })) {
      expect(boton).toHaveAttribute('aria-disabled', 'true')
    }

    await act(async () => {
      resolverRefresco(paginaFixture([otro]))
      await Promise.resolve()
    })

    await screen.findByText('Proveedor Dos SA')
    expect(screen.queryByText('Proveedor Uno SA')).not.toBeInTheDocument()
    expect(apiDeleteMock).toHaveBeenCalledTimes(1)
  })

  /** Cláusula bajo prueba: `AVISO_REFRESCO_FALLIDO_BAJA` — ver `Empresas.test.tsx`. Un DELETE que
   * ya commiteó nunca se reporta como fallido, aunque el refresco posterior explote. */
  it('un refresco fallido después de la baja no la reporta como fallida', async () => {
    const usuario = userEvent.setup()
    let cargas = 0
    apiGetMock.mockImplementation((ruta: string) => {
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([])
      if (ruta !== LISTADO) return Promise.reject(new Error(`ruta no mockeada en el test: ${ruta}`))
      cargas += 1
      if (cargas === 1) return Promise.resolve(paginaFixture([proveedorFixture()]))

      return Promise.reject(new ErrorApi(500, 'error_interno', 'Se cayó.'))
    })
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))

    const aviso = await screen.findByText('Se eliminó, pero no se pudo actualizar la vista. Recargá la pantalla.')
    expect(aviso.closest('[role="status"]')).not.toBeNull()
    expect(screen.getByText('Proveedor "Proveedor Uno SA" eliminado.').closest('[role="status"]')).not.toBeNull()
    expect(document.body.querySelector('.alert-danger')).toBeNull()
  })

  /** Cláusula bajo prueba: la elección de copia por `codigo` vía `copiaDeFalloDeBaja`, con el
   * sujeto `'el proveedor'`. */
  it('un 409 proveedor_en_uso rinde el mensaje del servidor y su guía, y deja la puerta abierta', async () => {
    const usuario = userEvent.setup()
    mockearRutasBase()
    apiDeleteMock.mockRejectedValue(
      new ErrorApi(409, 'proveedor_en_uso', 'No se puede dar de baja el proveedor porque tiene compras.'),
    )
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))

    await screen.findByText(/porque tiene compras/)
    expect(screen.getByText(/Reasigná esos datos o desactivá el proveedor/)).toBeInTheDocument()
    expect(screen.getByRole('alertdialog', { name: 'Eliminar proveedor' })).toBeInTheDocument()
  })

  /** El listado que se ve quedó viejo: la fila ya está en uso y hay que releerla sin borrar el motivo. */
  it('un 409 proveedor_en_uso vuelve a pedir el listado y conserva el motivo', async () => {
    const usuario = userEvent.setup()
    let cargas = 0
    mockearRutasBase((ruta) =>
      ruta === LISTADO ? Promise.resolve(paginaFixture([proveedorFixture({ enUso: ++cargas > 1 })])) : undefined,
    )
    apiDeleteMock.mockRejectedValue(
      new ErrorApi(409, 'proveedor_en_uso', 'No se puede dar de baja el proveedor porque tiene compras.'),
    )
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))

    expect(
      await screen.findByRole('button', { name: 'Eliminar Proveedor Uno SA (Está en uso: desactivalo)' }),
    ).toBeInTheDocument()
    expect(cargas).toBe(2)
    expect(within(screen.getByRole('alertdialog')).getByRole('alert')).toHaveTextContent('porque tiene compras')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Vas a eliminar a Proveedor Uno SA.')
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('No tiene compras ni pagos.')
  })

  it('otro rechazo de la baja no vuelve a pedir el listado', async () => {
    const usuario = userEvent.setup()
    mockearRutasBase()
    apiDeleteMock.mockRejectedValue(new ErrorApi(409, 'otro_conflicto', 'No se pudo.'))
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')

    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))
    await screen.findByRole('alert')

    expect(lecturasDelListado()).toHaveLength(1)
  })

  /** Cláusula bajo prueba: el `setError('')` de `cancelarBaja` — ver `Empresas.test.tsx`. */
  it('cancelar después de un rechazo se lleva el motivo con la puerta', async () => {
    const usuario = userEvent.setup()
    mockearRutasBase()
    apiDeleteMock.mockRejectedValue(
      new ErrorApi(409, 'proveedor_en_uso', 'No se puede dar de baja el proveedor porque tiene compras.'),
    )
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))
    await screen.findByText(/porque tiene compras/)

    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByText(/porque tiene compras/)).not.toBeInTheDocument()
  })

  it('la baja del proveedor que se está editando se lleva también su formulario', async () => {
    const usuario = userEvent.setup()
    mockearRutasBase()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))
    expect(screen.getByRole('dialog', { name: 'Editar proveedor' })).toBeInTheDocument()

    await usuario.click(bajaDe('Proveedor Uno SA'))
    await usuario.click(screen.getByRole('button', { name: 'Eliminar' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Proveedor "Proveedor Uno SA" eliminado.')
    expect(screen.queryByRole('dialog', { name: 'Editar proveedor' })).not.toBeInTheDocument()
  })

})

const CONDICION_RI = { id: 1, codigo: 'RI', nombre: 'Responsable Inscripto', codigoAfip: 1, activo: true }

function mockearConCondicion(items: ProveedorDeGrilla[] = [proveedorFixture()]) {
  mockearRutasBase((ruta) => {
    if (ruta === LISTADO) return Promise.resolve(paginaFixture(items))
    if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([CONDICION_RI])
    return undefined
  })
}

async function abrirAlta(usuario: ReturnType<typeof userEvent.setup>) {
  await screen.findByText('Proveedor Uno SA')
  await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
  await screen.findByRole('option', { name: 'Responsable Inscripto' })
}

describe('Proveedores — alta y edición en una modal', () => {
  it('la primera pantalla es solo la grilla: ni formulario ni diálogo', async () => {
    mockearConCondicion()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.querySelector('form')).toBeNull()
  })

  it('agregar abre la modal con el título de alta y el formulario vacío', async () => {
    mockearConCondicion()
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)

    const dialogo = screen.getByRole('dialog', { name: 'Nuevo proveedor' })
    expect(within(dialogo).getByLabelText('Razón social')).toHaveValue('')
    expect(within(dialogo).getByRole('button', { name: 'Guardar' })).toBeInTheDocument()
  })

  it('editar abre la modal con el título de edición y la fila cargada', async () => {
    mockearConCondicion([proveedorFixture({ nombreFantasia: 'Uno', telefono: '4444' })])
    const usuario = userEvent.setup()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))

    const dialogo = screen.getByRole('dialog', { name: 'Editar proveedor' })
    expect(within(dialogo).getByLabelText('Razón social')).toHaveValue('Proveedor Uno SA')
    expect(within(dialogo).getByLabelText('Nombre de fantasía')).toHaveValue('Uno')
    expect(within(dialogo).getByLabelText('Teléfono')).toHaveValue('4444')
  })

  it('cancelar cierra la modal sin escribir nada', async () => {
    mockearConCondicion()
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(apiPostMock).not.toHaveBeenCalled()
    expect(apiPutMock).not.toHaveBeenCalled()
  })

  it('un guardado exitoso cierra la modal, avisa con un toast y recarga el listado', async () => {
    let cargas = 0
    mockearRutasBase((ruta) => {
      if (ruta === LISTADO) {
        cargas += 1
        return Promise.resolve(
          paginaFixture(cargas === 1 ? [proveedorFixture()] : [proveedorFixture(), proveedorFixture({ id: 2, razonSocial: 'Nuevo SA' })]),
        )
      }
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([CONDICION_RI])
      return undefined
    })
    apiPostMock.mockResolvedValue(proveedorFixture({ id: 2 }))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Proveedor "Nuevo SA" creado.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('cell', { name: 'Nuevo SA' })).toBeInTheDocument()
  })

  /** `user-event` solo busca el botón de envío dentro del `<form>`, así que no puede simular Enter
   * sobre un botón del pie asociado por el atributo `form`: se prueba la asociación misma, que es
   * lo que hace que el navegador envíe con Enter. */
  it('el Guardar del pie pertenece al formulario del cuerpo', async () => {
    mockearConCondicion()
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)

    const dialogo = screen.getByRole('dialog', { name: 'Nuevo proveedor' })
    expect(within(dialogo).getByRole('button', { name: 'Guardar' })).toHaveProperty('form', dialogo.querySelector('form'))
  })

  it('un guardado rechazado muestra el error adentro de la modal, la deja abierta y conserva lo tipeado', async () => {
    mockearConCondicion()
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'cuit_duplicado', 'Ya existe un proveedor con ese CUIT.'))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    const dialogo = screen.getByRole('dialog', { name: 'Nuevo proveedor' })
    expect(await within(dialogo).findByText('Ya existe un proveedor con ese CUIT.')).toBeInTheDocument()
    expect(within(dialogo).getByLabelText('Razón social')).toHaveValue('Nuevo SA')
    expect(within(dialogo).getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })

  it('el error de un guardado anterior no sobrevive a cancelar y reabrir', async () => {
    mockearConCondicion()
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'cuit_duplicado', 'Ya existe un proveedor con ese CUIT.'))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findByText('Ya existe un proveedor con ese CUIT.')

    await usuario.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }))
    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))

    expect(screen.queryByText('Ya existe un proveedor con ese CUIT.')).not.toBeInTheDocument()
  })

  it('un guardado ya hecho cuyo refresco falla cierra la modal y avisa con un toast', async () => {
    let cargas = 0
    mockearRutasBase((ruta) => {
      if (ruta === LISTADO) {
        cargas += 1
        return cargas === 1
          ? Promise.resolve(paginaFixture([proveedorFixture()]))
          : Promise.reject(new ErrorApi(500, 'error_interno', 'Se cayó.'))
      }
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([CONDICION_RI])
      return undefined
    })
    apiPostMock.mockResolvedValue(proveedorFixture({ id: 2 }))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    const aviso = await screen.findByText('Se guardó, pero no se pudo actualizar la vista. Recargá la pantalla.')
    expect(aviso.closest('[role="status"]')).not.toBeNull()
    expect(screen.getByText('Proveedor "Nuevo SA" creado.').closest('[role="status"]')).not.toBeNull()
    expect(document.body.querySelector('.alert-danger')).toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('con el guardado en vuelo la modal no se cierra ni con la × ni con Escape, y un segundo envío se descarta', async () => {
    mockearConCondicion()
    apiPostMock.mockImplementation(() => new Promise<void>(() => {}))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    const guardar = screen.getByRole('button', { name: 'Guardar' })
    await act(async () => {
      guardar.click()
      guardar.click()
      await Promise.resolve()
    })

    expect(apiPostMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Guardando…' })).toBeDisabled()
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    await usuario.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Nuevo proveedor' })).toBeInTheDocument()
  })
})


describe('Proveedores — impuestos de la compra', () => {
  it('el alta manda los tres flags apagados por defecto', async () => {
    mockearRutasBase((ruta) =>
      ruta === '/catalogos-fiscales/condiciones-fiscales'
        ? Promise.resolve([{ id: 1, codigo: 'RI', nombre: 'Responsable Inscripto', codigoAfip: 1, activo: true }])
        : undefined,
    )
    apiPostMock.mockResolvedValue(proveedorFixture({ id: 2 }))
    const usuario = userEvent.setup()

    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1))
    expect(apiPostMock.mock.calls[0][1]).toMatchObject({
      percibeIibb: false,
      percibeIva: false,
      preciosIncluyenIva: false,
    })
  })

  it('editar trae los flags del proveedor y manda los que se cambiaron', async () => {
    mockearRutasBase((ruta) => {
      if (ruta === LISTADO) {
        return Promise.resolve(paginaFixture([proveedorFixture({ percibeIibb: true, preciosIncluyenIva: true })]))
      }
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') {
        return Promise.resolve([{ id: 1, codigo: 'RI', nombre: 'Responsable Inscripto', codigoAfip: 1, activo: true }])
      }
      return undefined
    })
    apiPutMock.mockResolvedValue(proveedorFixture())
    const usuario = userEvent.setup()

    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })

    expect(screen.getByLabelText('Percibe IIBB')).toBeChecked()
    expect(screen.getByLabelText('Percibe IVA')).not.toBeChecked()
    expect(screen.getByLabelText('Sus precios incluyen IVA')).toBeChecked()

    await usuario.click(screen.getByLabelText('Percibe IIBB'))
    await usuario.click(screen.getByLabelText('Percibe IVA'))
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({
      percibeIibb: false,
      percibeIva: true,
      preciosIncluyenIva: true,
    })
  })
})

describe('Proveedores — pedidos y entregas de la modal', () => {
  const pedidos = { cualquierDia: false, demoraDias: 2, dias: [{ diaPedido: 3, diaEntrega: 5 }] }

  it('editar carga los pedidos de la fila y, sin cambios, no los manda', async () => {
    mockearConCondicion([proveedorFixture({ pedidos })])
    apiPutMock.mockResolvedValue(proveedorFixture())
    const usuario = userEvent.setup()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })

    expect(screen.getByLabelText('Día de pedido 1')).toHaveDisplayValue('Miércoles')
    expect(screen.getByLabelText('Día de entrega 1')).toHaveDisplayValue('Viernes')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).not.toHaveProperty('pedidos')
  })

  it('editar manda los pedidos cuando se cambiaron', async () => {
    mockearConCondicion([proveedorFixture({ pedidos })])
    apiPutMock.mockResolvedValue(proveedorFixture())
    const usuario = userEvent.setup()
    renderProveedores()

    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })
    await usuario.selectOptions(screen.getByLabelText('Día de entrega 1'), '6')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({
      pedidos: { ...pedidos, dias: [{ diaPedido: 3, diaEntrega: 6 }] },
    })
  })

  it('un cuit_invalido del servidor se muestra junto al CUIT', async () => {
    mockearConCondicion()
    apiPostMock.mockRejectedValue(new ErrorApi(400, 'cuit_invalido', 'El CUIT no es válido.'))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    const seccion = screen.getByRole('group', { name: 'Datos fiscales' })
    expect(await within(seccion).findByRole('alert')).toHaveTextContent('El CUIT no es válido.')
  })
})

describe('Proveedores — error y foco de la modal', () => {
  it('un guardado rechazado expone el error como alerta adentro del diálogo', async () => {
    mockearConCondicion()
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'cuit_duplicado', 'Ya existe un proveedor con ese CUIT.'))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    const alerta = await within(screen.getByRole('dialog')).findByRole('alert')
    expect(alerta).toHaveTextContent('Ya existe un proveedor con ese CUIT.')
  })

  it('al abrir, el foco queda en el primer campo y no en la ×', async () => {
    mockearConCondicion()
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)

    await waitFor(() => expect(within(screen.getByRole('dialog')).getByLabelText('Razón social')).toHaveFocus())
  })

  it('con el refresco en vuelo tras guardar, el foco queda en el contenedor de la pantalla y no en <body>', async () => {
    let liberarRefresco: (pagina: PaginaDeProveedores) => void = () => {}
    let cargas = 0
    mockearRutasBase((ruta) => {
      if (ruta === LISTADO) {
        cargas += 1
        return cargas === 1
          ? Promise.resolve(paginaFixture([proveedorFixture()]))
          : new Promise<PaginaDeProveedores>((resolver) => {
              liberarRefresco = resolver
            })
      }
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([CONDICION_RI])
      return undefined
    })
    apiPostMock.mockResolvedValue(proveedorFixture({ id: 2 }))
    const usuario = userEvent.setup()
    const { container } = renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Proveedor "Nuevo SA" creado.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeDisabled()
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(container.firstElementChild)

    await act(async () => liberarRefresco(paginaFixture([proveedorFixture()])))
    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toBeEnabled()
    expect(document.activeElement).toBe(container.firstElementChild)
  })

  it('cancelar devuelve el foco al botón que abrió la modal', async () => {
    mockearConCondicion()
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByRole('button', { name: 'Nuevo proveedor' })).toHaveFocus()
  })
})

describe('Proveedores — empresa de la fila al guardar', () => {
  function mockearUnProveedor(idEmpresa: number | null) {
    mockearRutasBase((ruta) => {
      if (ruta === LISTADO) return Promise.resolve(paginaFixture([proveedorFixture({ idEmpresa })]))
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') {
        return Promise.resolve([{ id: 1, codigo: 'RI', nombre: 'Responsable Inscripto', codigoAfip: 1, activo: true }])
      }
      return undefined
    })
  }

  it('editar un proveedor de una empresa manda la empresa de la fila en el PUT', async () => {
    mockearUnProveedor(5)
    apiPutMock.mockResolvedValue(proveedorFixture())
    const usuario = userEvent.setup()

    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({ idEmpresa: 5 })
  })

  it('editar un proveedor de todo el tenant manda null', async () => {
    mockearUnProveedor(null)
    apiPutMock.mockResolvedValue(proveedorFixture())
    const usuario = userEvent.setup()

    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.click(screen.getByRole('button', { name: 'Editar Proveedor Uno SA' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(apiPutMock).toHaveBeenCalledTimes(1))
    expect(apiPutMock.mock.calls[0][1]).toMatchObject({ idEmpresa: null })
  })
})

function diferido<T>() {
  let resolver!: (valor: T) => void
  let rechazar!: (motivo: unknown) => void
  const promesa = new Promise<T>((res, rej) => {
    resolver = res
    rechazar = rej
  })

  return { promesa, resolver, rechazar }
}

function lecturasDelListado(): string[] {
  return apiGetMock.mock.calls.map((c) => String(c[0])).filter((r) => r === '/proveedores' || r.startsWith('/proveedores?'))
}

describe('Proveedores — lectura en vuelo al guardar y término aplicado', () => {
  /** Cláusula bajo prueba: la relectura de la rama de fallo de `guardar` (`habiaLecturaEnVuelo`). */
  it('un guardado rechazado con la lectura inicial en vuelo no deja la tabla en el spinner', async () => {
    const inicial = diferido<PaginaDeProveedores>()
    const post = diferido<ProveedorListado>()
    let lecturas = 0
    mockearRutasBase((ruta) => {
      if (ruta === LISTADO) {
        return ++lecturas === 1 ? inicial.promesa : Promise.resolve(paginaFixture([proveedorFixture()]))
      }
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([CONDICION_RI])
      return undefined
    })
    apiPostMock.mockReturnValue(post.promesa)
    const usuario = userEvent.setup()
    renderProveedores()

    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))
    await act(async () => {
      inicial.resolver(paginaFixture([proveedorFixture()]))
      await inicial.promesa
    })
    await act(async () => {
      post.rechazar(new ErrorApi(409, 'cuit_duplicado', 'Ya existe un proveedor con ese CUIT.'))
      await post.promesa.catch(() => {})
    })

    expect(await screen.findByText('Proveedor Uno SA')).toBeInTheDocument()
    expect(screen.queryByText('Cargando…')).not.toBeInTheDocument()
    expect(lecturas).toBe(2)
    const dialogo = screen.getByRole('dialog', { name: 'Nuevo proveedor' })
    expect(within(dialogo).getByText('Ya existe un proveedor con ese CUIT.')).toBeInTheDocument()
  })

  /** Cláusula bajo prueba: la condición `habiaLecturaEnVuelo`. Con el listado ya en pantalla, un
   * rechazo no lo vuelve a pedir. */
  it('un guardado rechazado con el listado ya cargado no lo vuelve a pedir', async () => {
    mockearConCondicion()
    apiPostMock.mockRejectedValue(new ErrorApi(409, 'cuit_duplicado', 'Ya existe un proveedor con ese CUIT.'))
    const usuario = userEvent.setup()
    renderProveedores()

    await abrirAlta(usuario)
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await screen.findByText('Ya existe un proveedor con ese CUIT.')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled())
    expect(lecturasDelListado()).toHaveLength(1)
    expect(screen.getByText('Proveedor Uno SA')).toBeInTheDocument()
  })

  /** Cláusula bajo prueba: `consultaRef` en el refresco posterior a la escritura. */
  it('el refresco tras guardar recarga con el filtro aplicado', async () => {
    const filtrada = '/proveedores?razonSocial=uno&activo=true'
    mockearRutasBase((ruta) => {
      if (ruta === filtrada) return Promise.resolve(paginaFixture([proveedorFixture()]))
      if (ruta === '/catalogos-fiscales/condiciones-fiscales') return Promise.resolve([CONDICION_RI])
      return undefined
    })
    apiPostMock.mockResolvedValue(proveedorFixture({ id: 2 }))
    const usuario = userEvent.setup()
    renderProveedores()
    await screen.findByText('Proveedor Uno SA')
    await usuario.type(screen.getByLabelText('Filtrar por razón social o nombre de fantasía'), 'uno')
    await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith(filtrada))
    await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }))
    await screen.findByRole('option', { name: 'Responsable Inscripto' })
    await usuario.type(screen.getByLabelText('Razón social'), 'Nuevo SA')
    await usuario.selectOptions(screen.getByLabelText('Condición fiscal'), '1')
    const antes = lecturasDelListado().length

    await usuario.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(lecturasDelListado()).toHaveLength(antes + 1))
    expect(lecturasDelListado().at(-1)).toBe(filtrada)
  })
})
