import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aAlta, formularioVacio, type ErrorDeProveedor, type Formulario } from '../proveedorFormulario'
import { ModalDeProveedor } from './ModalDeProveedor'

const onGuardar = vi.fn<(f: Formulario) => void>()

function Banco({ inicial, error, bloqueado }: { inicial: Formulario; error: ErrorDeProveedor | null; bloqueado: boolean }) {
  const [valor, setValor] = useState(inicial)

  return (
    <ModalDeProveedor
      valor={valor}
      condiciones={[{ id: 1, codigo: 'RI', nombre: 'Responsable Inscripto', codigoAfip: 1, activo: true }]}
      guardando={false}
      bloqueado={bloqueado}
      error={error}
      focoDeReserva={createRef()}
      onCambio={setValor}
      onGuardar={() => onGuardar(valor)}
      onCancelar={vi.fn()}
    />
  )
}

function montar(
  sobrescribir: Partial<Formulario> = {},
  { error = null, bloqueado = false }: { error?: ErrorDeProveedor | null; bloqueado?: boolean } = {},
) {
  const inicial = { ...formularioVacio(), razonSocial: 'Nuevo SA', idCondicionFiscal: 1, ...sobrescribir }
  render(<Banco inicial={inicial} error={error} bloqueado={bloqueado} />)

  return userEvent.setup()
}

const guardar = (usuario: ReturnType<typeof userEvent.setup>) =>
  usuario.click(screen.getByRole('button', { name: 'Guardar' }))

const pedidosGuardados = () => aAlta(onGuardar.mock.calls[0][0]).pedidos

const grupo = (nombre: string) => screen.getByRole('group', { name: nombre })

afterEach(() => {
  cleanup()
  onGuardar.mockReset()
})

describe('ModalDeProveedor — secciones', () => {
  it.each([
    [
      'Datos fiscales',
      [
        'Razón social',
        'Nombre de fantasía',
        'CUIT',
        'Condición fiscal',
        'Margen',
        'Percibe IVA',
        'Percibe IIBB',
        'Sus precios incluyen IVA',
      ],
    ],
    [
      'Contacto',
      ['Domicilio', 'Teléfono', 'Email', 'Vendedor', 'Celular del vendedor', 'Supervisor', 'Celular del supervisor'],
    ],
    ['Pedidos y entregas', ['Se le puede pedir cualquier día', 'Entrega a los']],
  ])('%s agrupa sus campos', (nombre, campos) => {
    montar()

    for (const campo of campos) {
      expect(within(grupo(nombre)).getByLabelText(campo)).toBeInTheDocument()
    }
  })

  it('observaciones y activo quedan fuera de las secciones', () => {
    montar()

    expect(screen.getByLabelText('Observaciones').closest('fieldset')).toBeNull()
    expect(screen.getByLabelText('Activo').closest('fieldset')).toBeNull()
  })
})

describe('ModalDeProveedor — pedidos y entregas', () => {
  it('con cualquier día ofrece las demoras admitidas y guarda la elegida', async () => {
    const usuario = montar()
    const demora = screen.getByLabelText('Entrega a los')

    expect(within(demora).getAllByRole('option').map((o) => o.textContent)).toEqual(['0', '1', '2', '3', '5', '7'])
    expect(screen.queryByRole('button', { name: '+ Agregar día de pedido' })).not.toBeInTheDocument()
    await usuario.selectOptions(demora, '5')
    await guardar(usuario)

    expect(pedidosGuardados()).toEqual({ cualquierDia: true, demoraDias: 5, dias: [], seCompraPersonalmente: false })
  })

  it('destildar cualquier día muestra el renglón lunes → martes y esconde la demora', async () => {
    const usuario = montar()

    await usuario.click(screen.getByLabelText('Se le puede pedir cualquier día'))

    expect(screen.queryByLabelText('Entrega a los')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Día de pedido 1')).toHaveDisplayValue('Lunes')
    expect(screen.getByLabelText('Día de entrega 1')).toHaveDisplayValue('Martes')
    expect(
      within(screen.getByLabelText('Día de pedido 1'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'])
  })

  it('elegir el día de pedido propone la entrega al día siguiente, que se puede cambiar', async () => {
    const usuario = montar()
    await usuario.click(screen.getByLabelText('Se le puede pedir cualquier día'))

    await usuario.selectOptions(screen.getByLabelText('Día de pedido 1'), '7')
    expect(screen.getByLabelText('Día de entrega 1')).toHaveDisplayValue('Lunes')
    await usuario.selectOptions(screen.getByLabelText('Día de entrega 1'), '3')
    await guardar(usuario)

    expect(pedidosGuardados()).toEqual({
      cualquierDia: false,
      demoraDias: 1,
      dias: [{ diaPedido: 7, diaEntrega: 3 }],
      seCompraPersonalmente: false,
    })
  })

  it('tildar se compra personalmente muestra solo el día de compra y guarda la entrega el mismo día', async () => {
    const usuario = montar()
    await usuario.click(screen.getByLabelText('Se le puede pedir cualquier día'))
    await usuario.click(screen.getByLabelText('Se compra personalmente'))

    expect(screen.getByText('Compra el')).toBeInTheDocument()
    expect(screen.queryByText('Pedido el')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Día de entrega 1')).not.toBeInTheDocument()
    await usuario.selectOptions(screen.getByLabelText('Día de compra 1'), '3')
    await guardar(usuario)

    expect(pedidosGuardados()).toEqual({
      cualquierDia: false,
      demoraDias: 0,
      dias: [{ diaPedido: 3, diaEntrega: 3 }],
      seCompraPersonalmente: true,
    })
  })

  it('con cualquier día, se compra personalmente esconde la demora y guarda 0', async () => {
    const usuario = montar()
    await usuario.click(screen.getByLabelText('Se compra personalmente'))

    expect(screen.queryByLabelText('Entrega a los')).not.toBeInTheDocument()
    await guardar(usuario)

    expect(pedidosGuardados()).toEqual({ cualquierDia: true, demoraDias: 0, dias: [], seCompraPersonalmente: true })
  })

  it('destildar se compra personalmente vuelve la entrega al día siguiente', async () => {
    const usuario = montar({ pedidos: { cualquierDia: false, demoraDias: 0, dias: [{ diaPedido: 3, diaEntrega: 3 }], seCompraPersonalmente: true } })

    await usuario.click(screen.getByLabelText('Se compra personalmente'))

    expect(screen.getByLabelText('Día de entrega 1')).toHaveDisplayValue('Jueves')
    expect(screen.getByText('Pedido el')).toBeInTheDocument()
  })

  it('agrega y quita renglones', async () => {
    const usuario = montar()
    await usuario.click(screen.getByLabelText('Se le puede pedir cualquier día'))

    await usuario.click(screen.getByRole('button', { name: '+ Agregar día de pedido' }))
    expect(screen.getByLabelText('Día de pedido 2')).toHaveDisplayValue('Martes')
    await usuario.click(screen.getByRole('button', { name: 'Quitar el día de pedido 1' }))

    expect(screen.queryByLabelText('Día de pedido 2')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Día de pedido 1')).toHaveDisplayValue('Martes')
    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).toHaveFocus()
  })

  it('con los siete días cargados todavía se puede agregar otra entrega', () => {
    const dias = [1, 2, 3, 4, 5, 6, 7].map((d) => ({ diaPedido: d, diaEntrega: d }))
    montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias } })

    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).toBeEnabled()
  })

  it('con los 49 pares cargados no se puede agregar otro', () => {
    const dias = [1, 2, 3, 4, 5, 6, 7].flatMap((p) => [1, 2, 3, 4, 5, 6, 7].map((e) => ({ diaPedido: p, diaEntrega: e })))
    montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias } })

    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).toBeDisabled()
  })

  it('un mismo día de pedido con dos entregas distintas es válido y se guarda', async () => {
    const usuario = montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias: [{ diaPedido: 3, diaEntrega: 4 }] } })
    await usuario.click(screen.getByRole('button', { name: '+ Agregar día de pedido' }))
    await usuario.selectOptions(screen.getByLabelText('Día de pedido 2'), '3')
    await usuario.selectOptions(screen.getByLabelText('Día de entrega 2'), '5')

    expect(screen.getByLabelText('Día de pedido 2')).not.toHaveAttribute('aria-invalid')
    expect(grupo('Pedidos y entregas')).not.toHaveTextContent('no puede figurar dos veces')
    await guardar(usuario)

    expect(pedidosGuardados()).toEqual({
      cualquierDia: false,
      demoraDias: 1,
      dias: [
        { diaPedido: 3, diaEntrega: 4 },
        { diaPedido: 3, diaEntrega: 5 },
      ],
    })
  })

  it('sin ningún renglón avisa y no guarda', async () => {
    const usuario = montar()
    await usuario.click(screen.getByLabelText('Se le puede pedir cualquier día'))
    await usuario.click(screen.getByRole('button', { name: 'Quitar el día de pedido 1' }))

    expect(grupo('Pedidos y entregas')).toHaveTextContent('Indicá al menos un día de pedido o marcá cualquier día.')
    await guardar(usuario)

    expect(onGuardar).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).toHaveFocus()
  })

  it('con un pedido y entrega repetido avisa y no guarda', async () => {
    const usuario = montar()
    await usuario.click(screen.getByLabelText('Se le puede pedir cualquier día'))
    await usuario.click(screen.getByRole('button', { name: '+ Agregar día de pedido' }))
    await usuario.selectOptions(screen.getByLabelText('Día de pedido 2'), '1')

    expect(grupo('Pedidos y entregas')).toHaveTextContent('Un pedido y entrega no puede figurar dos veces.')
    await guardar(usuario)

    expect(onGuardar).not.toHaveBeenCalled()
  })

  it('quitar el séptimo renglón deja el foco en el botón de agregar, ya habilitado', async () => {
    const dias = [1, 2, 3, 4, 5, 6, 7].map((d) => ({ diaPedido: d, diaEntrega: d }))
    const usuario = montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias } })

    await usuario.click(screen.getByRole('button', { name: 'Quitar el día de pedido 7' }))

    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).toHaveFocus()
  })

  it('un pedido y entrega repetido marca y describe los dos selects, y al guardar enfoca el primero', async () => {
    const dias = [
      { diaPedido: 2, diaEntrega: 3 },
      { diaPedido: 4, diaEntrega: 5 },
      { diaPedido: 4, diaEntrega: 5 },
    ]
    const usuario = montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias } })
    const sano = screen.getByLabelText('Día de pedido 1')

    expect(sano).not.toHaveAttribute('aria-invalid')
    expect(sano).not.toHaveAttribute('aria-describedby')
    for (const etiqueta of ['Día de pedido 2', 'Día de pedido 3']) {
      const repetido = screen.getByLabelText(etiqueta)
      expect(repetido).toHaveAttribute('aria-invalid', 'true')
      expect(repetido).toHaveAccessibleDescription('Un pedido y entrega no puede figurar dos veces.')
    }
    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).not.toHaveAttribute('aria-describedby')

    await guardar(usuario)

    expect(onGuardar).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Día de pedido 2')).toHaveFocus()
  })

  it('sin renglones, el botón de agregar queda descrito por el error', () => {
    montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias: [] } })

    expect(screen.getByRole('button', { name: '+ Agregar día de pedido' })).toHaveAccessibleDescription(
      'Indicá al menos un día de pedido o marcá cualquier día.',
    )
  })

  it('con la modal bloqueada y cualquier día, la demora queda inerte', () => {
    montar({}, { bloqueado: true })

    expect(screen.getByLabelText('Entrega a los')).toBeDisabled()
    expect(screen.getByLabelText('Se le puede pedir cualquier día')).toBeDisabled()
  })

  it('con la modal bloqueada los controles de pedidos quedan inertes', () => {
    montar({ pedidos: { cualquierDia: false, demoraDias: 1, dias: [{ diaPedido: 1, diaEntrega: 2 }] } }, { bloqueado: true })

    for (const control of [
      screen.getByLabelText('Se le puede pedir cualquier día'),
      screen.getByLabelText('Día de pedido 1'),
      screen.getByLabelText('Día de entrega 1'),
      screen.getByRole('button', { name: 'Quitar el día de pedido 1' }),
      screen.getByRole('button', { name: '+ Agregar día de pedido' }),
    ]) {
      expect(control).toBeDisabled()
    }
  })
})

describe('ModalDeProveedor — CUIT', () => {
  it('sin CUIT o con uno válido no muestra ningún texto y guarda', async () => {
    const usuario = montar()
    const cuit = screen.getByLabelText('CUIT')

    expect(cuit).not.toHaveAttribute('aria-describedby')
    await usuario.type(cuit, '30-71234567-1')

    expect(cuit).not.toHaveAttribute('aria-describedby')
    expect(cuit).not.toHaveAttribute('aria-invalid')
    await guardar(usuario)
    expect(onGuardar).toHaveBeenCalledTimes(1)
  })

  it('con el dígito verificador mal marca el campo, lo dice y no guarda', async () => {
    const usuario = montar()
    const cuit = screen.getByLabelText('CUIT')

    await usuario.type(cuit, '30-71234567-8')

    expect(cuit).toHaveAttribute('aria-invalid', 'true')
    expect(cuit).toHaveAccessibleDescription('El dígito verificador no coincide: revisá el número.')
    await guardar(usuario)
    expect(onGuardar).not.toHaveBeenCalled()
    expect(cuit).toHaveFocus()
  })

  it('un CUIT guardado inválido y sin cambios no bloquea la edición', async () => {
    const usuario = montar({ id: 4, cuit: '30-71234567-8', cuitGuardado: '30-71234567-8' })

    expect(screen.getByLabelText('CUIT')).not.toHaveAttribute('aria-invalid')
    await guardar(usuario)

    expect(onGuardar).toHaveBeenCalledTimes(1)
  })
})

describe('ModalDeProveedor — rechazos del servidor', () => {
  it.each([
    ['cuit' as const, 'Datos fiscales'],
    ['pedidos' as const, 'Pedidos y entregas'],
  ])('un error de %s se muestra como alerta en su sección', (campo, seccion) => {
    montar({}, { error: { campo, mensaje: 'Rechazado.' } })

    expect(within(grupo(seccion)).getByRole('alert')).toHaveTextContent('Rechazado.')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('el error de CUIT del servidor marca y describe el campo', () => {
    montar({}, { error: { campo: 'cuit', mensaje: 'Rechazado.' } })
    const cuit = screen.getByLabelText('CUIT')

    expect(cuit).toHaveAttribute('aria-invalid', 'true')
    expect(cuit).toHaveAccessibleDescription('Rechazado.')
  })

  it('cambiar el CUIT borra su error del servidor', async () => {
    const usuario = montar({}, { error: { campo: 'cuit', mensaje: 'Rechazado.' } })
    const cuit = screen.getByLabelText('CUIT')

    await usuario.type(cuit, '3')

    expect(screen.queryByText('Rechazado.')).not.toBeInTheDocument()
  })

  it.each([
    ['cualquier día', async (u: ReturnType<typeof userEvent.setup>) => u.click(screen.getByLabelText('Se le puede pedir cualquier día'))],
    ['la demora', async (u: ReturnType<typeof userEvent.setup>) => u.selectOptions(screen.getByLabelText('Entrega a los'), '3')],
  ])('cambiar %s borra el error de pedidos del servidor', async (_, cambiar) => {
    const usuario = montar({}, { error: { campo: 'pedidos', mensaje: 'Rechazado.' } })

    await cambiar(usuario)

    expect(screen.queryByText('Rechazado.')).not.toBeInTheDocument()
  })

  it.each([
    ['cuit' as const, 'Razón social'],
    ['pedidos' as const, 'CUIT'],
  ])('cambiar otro campo conserva el error de %s', async (campo, otro) => {
    const usuario = montar({}, { error: { campo, mensaje: 'Rechazado.' } })

    await usuario.type(screen.getByLabelText(otro), '3')

    expect(screen.getByRole('alert')).toHaveTextContent('Rechazado.')
  })

  it.each(['cuit' as const, 'pedidos' as const, null])(
    'un envío frenado en el cliente borra el rechazo anterior (%s)',
    async (campo) => {
      const usuario = montar(
        { pedidos: { cualquierDia: false, demoraDias: 1, dias: [] } },
        { error: { campo, mensaje: 'Rechazado.' } },
      )

      await guardar(usuario)

      expect(onGuardar).not.toHaveBeenCalled()
      expect(screen.queryByText('Rechazado.')).not.toBeInTheDocument()
    },
  )

  it('un error general se muestra fuera de las secciones', () => {
    montar({}, { error: { campo: null, mensaje: 'Rechazado.' } })

    expect(screen.getByRole('alert').closest('fieldset')).toBeNull()
  })
})
