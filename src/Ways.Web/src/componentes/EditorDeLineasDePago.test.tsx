import { useState } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { MAXIMO_DE_LINEAS_DE_PAGO, type LineaDePagoEditable } from '../api/lineasDePago'
import type { MedioPagoListado } from '../api/tipos'
import { EditorDeLineasDePago } from './EditorDeLineasDePago'

function medio(id: number, nombre: string): MedioPagoListado {
  return {
    id,
    nombre,
    activo: true,
    idEmpresa: null,
    orden: id,
    comportamiento: 'Efectivo',
    admiteVuelto: false,
    requiereReferencia: false,
    recargoPorcentaje: null,
    porcentajeFacturacion: 0,
  }
}

const medios = [medio(1, 'Efectivo'), medio(2, 'Transferencia')]

function linea(sobrescribir: Partial<LineaDePagoEditable> = {}): LineaDePagoEditable {
  return { clave: 1, idMedioPago: '', importe: null, referencia: '', ...sobrescribir }
}

/** Envoltorio mínimo que guarda el estado como lo hace una pantalla real, y lo deja a la vista del test. */
function Controlado({
  inicial,
  objetivo,
  deshabilitado,
  alCambiar,
  maximoDeLineas,
  minimoDeLineas,
  motivoDelMinimo,
  rotulos,
  sinResumen,
}: {
  inicial: LineaDePagoEditable[]
  objetivo?: number | null
  deshabilitado?: boolean
  alCambiar?: (lineas: LineaDePagoEditable[]) => void
  maximoDeLineas?: number
  minimoDeLineas?: number
  motivoDelMinimo?: string
  rotulos?: { medio: string; importe: string; referencia: string }
  sinResumen?: boolean
}) {
  const [lineas, setLineas] = useState(inicial)
  alCambiar?.(lineas)
  return (
    <EditorDeLineasDePago
      lineas={lineas}
      medios={medios}
      onCambio={setLineas}
      objetivo={objetivo}
      deshabilitado={deshabilitado}
      maximoDeLineas={maximoDeLineas}
      minimoDeLineas={minimoDeLineas}
      motivoDelMinimo={motivoDelMinimo}
      rotulos={rotulos}
      sinResumen={sinResumen}
    />
  )
}

describe('EditorDeLineasDePago', () => {
  it('rotula cada fila con su número y ofrece los medios recibidos', () => {
    render(<Controlado inicial={[linea({ clave: 1 }), linea({ clave: 2 })]} />)

    expect(screen.getByLabelText('Medio de la línea 1')).toBeInTheDocument()
    expect(screen.getByLabelText('Importe de la línea 1')).toBeInTheDocument()
    expect(screen.getByLabelText('Referencia de la línea 1')).toBeInTheDocument()
    expect(screen.getByLabelText('Medio de la línea 2')).toBeInTheDocument()
    expect(screen.getAllByRole('option', { name: 'Transferencia' })).toHaveLength(2)
  })

  it('editar el medio, el importe y la referencia de una línea cambia solo esa línea', async () => {
    const usuario = userEvent.setup()
    let ultimas: LineaDePagoEditable[] = []
    render(<Controlado inicial={[linea({ clave: 1 }), linea({ clave: 2 })]} alCambiar={(l) => (ultimas = l)} />)

    await usuario.selectOptions(screen.getByLabelText('Medio de la línea 2'), 'Transferencia')
    await usuario.type(screen.getByLabelText('Importe de la línea 2'), '400,5')
    await usuario.type(screen.getByLabelText('Referencia de la línea 2'), 'Op 9')

    expect(ultimas[0]).toEqual({ clave: 1, idMedioPago: '', importe: null, referencia: '' })
    expect(ultimas[1]).toEqual({ clave: 2, idMedioPago: 2, importe: 400.5, referencia: 'Op 9' })
  })

  it('"Agregar medio" suma una línea vacía y "Quitar línea" saca la elegida', async () => {
    const usuario = userEvent.setup()
    let ultimas: LineaDePagoEditable[] = []
    render(<Controlado inicial={[linea({ clave: 1, idMedioPago: 1, importe: 10 })]} alCambiar={(l) => (ultimas = l)} />)

    await usuario.click(screen.getByRole('button', { name: 'Agregar medio' }))
    expect(screen.getByLabelText('Medio de la línea 2')).toBeInTheDocument()
    expect(ultimas).toHaveLength(2)

    await usuario.click(screen.getByRole('button', { name: 'Quitar línea 1' }))
    expect(ultimas).toEqual([{ clave: 2, idMedioPago: '', importe: null, referencia: '' }])
    expect(screen.queryByLabelText('Medio de la línea 2')).not.toBeInTheDocument()
  })

  it('con minimoDeLineas en 0 la única línea se puede quitar y queda solo "Agregar medio"', async () => {
    const usuario = userEvent.setup()
    let ultimas: LineaDePagoEditable[] = [linea()]
    render(<Controlado inicial={[linea()]} minimoDeLineas={0} alCambiar={(l) => (ultimas = l)} />)

    await usuario.click(screen.getByRole('button', { name: 'Quitar línea 1' }))

    expect(ultimas).toEqual([])
    expect(screen.queryByLabelText('Importe de la línea 1')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Agregar medio' })).toHaveFocus()
  })

  it('con el mínimo alcanzado, el botón de quitar explica por qué con el motivo recibido', () => {
    render(<Controlado inicial={[linea()]} motivoDelMinimo='Tiene que quedar un medio' />)
    expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toHaveAttribute('title', 'Tiene que quedar un medio')
  })

  it('usa los rótulos recibidos y puede ocultar el total y la diferencia', () => {
    render(
      <Controlado
        inicial={[linea()]}
        objetivo={100}
        sinResumen
        rotulos={{ medio: 'Medio', importe: 'Importe', referencia: 'Referencia' }}
      />,
    )

    expect(screen.getByText('Medio')).toBeInTheDocument()
    expect(screen.getByText('Referencia')).toBeInTheDocument()
    expect(screen.queryByText('Referencia (opcional)')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Total:/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Falta/)).not.toBeInTheDocument()
  })

  it('por defecto conserva los rótulos de siempre', () => {
    render(<Controlado inicial={[linea()]} />)
    expect(screen.getByText('Medio de pago')).toBeInTheDocument()
    expect(screen.getByText('Referencia (opcional)')).toBeInTheDocument()
  })

  it('la única línea no se puede quitar', () => {
    render(<Controlado inicial={[linea()]} />)
    expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toBeDisabled()
  })

  it('muestra el total de las líneas', () => {
    render(<Controlado inicial={[linea({ clave: 1, importe: 600 }), linea({ clave: 2, importe: 400 })]} />)
    expect(screen.getByText(/Total: \$\s1\.000,00/)).toBeInTheDocument()
  })

  it('con objetivo informa lo que falta, y la línea nueva arranca con ese faltante', async () => {
    const usuario = userEvent.setup()
    render(<Controlado inicial={[linea({ clave: 1, idMedioPago: 1, importe: 600 })]} objetivo={1000} />)

    expect(screen.getByText(/Falta \$\s400,00/)).toBeInTheDocument()

    await usuario.click(screen.getByRole('button', { name: 'Agregar medio' }))
    expect(screen.getByLabelText('Importe de la línea 2')).toHaveValue('400,00')
    expect(screen.getByText('Sin diferencia')).toBeInTheDocument()
  })

  it('con objetivo informa lo que sobra', () => {
    render(<Controlado inicial={[linea({ clave: 1, idMedioPago: 1, importe: 1200 })]} objetivo={1000} />)
    expect(screen.getByText(/Sobra \$\s200,00/)).toBeInTheDocument()
  })

  it('sin objetivo no muestra faltante ni sobrante', () => {
    render(<Controlado inicial={[linea({ clave: 1, importe: 5 })]} />)
    expect(screen.queryByText(/Falta|Sobra|Sin diferencia/)).not.toBeInTheDocument()
  })

  it('con el máximo de líneas no deja agregar más', () => {
    const llena = Array.from({ length: MAXIMO_DE_LINEAS_DE_PAGO }, (_, i) => linea({ clave: i + 1 }))
    render(<Controlado inicial={llena} />)
    expect(screen.getByRole('button', { name: 'Agregar medio' })).toBeDisabled()
  })

  it('deshabilitado deja inertes todos los controles', () => {
    render(<Controlado inicial={[linea({ clave: 1 }), linea({ clave: 2 })]} deshabilitado />)

    expect(screen.getByLabelText('Medio de la línea 1')).toBeDisabled()
    expect(screen.getByLabelText('Importe de la línea 2')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Agregar medio' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Quitar línea 1' })).toBeDisabled()
  })

  it('conserva como "no disponible" el medio de una línea que ya no está en el catálogo', () => {
    render(<Controlado inicial={[linea({ clave: 1, idMedioPago: 99, importe: 5 })]} />)

    expect(screen.getByRole('option', { name: 'Medio #99 (no disponible)' })).toBeInTheDocument()
    expect(screen.getByLabelText('Medio de la línea 1')).toHaveValue('99')
  })

  it('rotula el medio fuera del catálogo con el nombre que trajo el listado', () => {
    render(<Controlado inicial={[linea({ clave: 1, idMedioPago: 99, importe: 5, nombreMedioPago: 'Vale' })]} />)

    expect(screen.getByRole('option', { name: 'Vale (no disponible)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Medio #99/ })).not.toBeInTheDocument()
  })

  it('con maximoDeLineas en 1 no ofrece "Agregar medio"', () => {
    render(<Controlado inicial={[linea()]} maximoDeLineas={1} />)

    expect(screen.queryByRole('button', { name: 'Agregar medio' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Medio de la línea 1')).toBeInTheDocument()
  })

  it('con maximoDeLineas el botón se deshabilita al alcanzarlo', () => {
    render(<Controlado inicial={[linea({ clave: 1 }), linea({ clave: 2 })]} maximoDeLineas={2} />)

    expect(screen.getByRole('button', { name: 'Agregar medio' })).toBeDisabled()
    expect(screen.getByText('Un pago admite hasta 2 líneas.')).toBeInTheDocument()
  })

  it('dos "Agregar medio" seguidos no repiten el mismo faltante', () => {
    render(<Controlado inicial={[linea({ clave: 1, idMedioPago: 1, importe: 600 })]} objetivo={1000} />)

    const agregar = screen.getByRole('button', { name: 'Agregar medio' })
    act(() => {
      agregar.click()
      agregar.click()
    })

    expect(screen.getByLabelText('Importe de la línea 2')).toHaveValue('400,00')
    expect(screen.getByLabelText('Importe de la línea 3')).toHaveValue('')
  })

  it('al quitar una línea el foco pasa al importe de la fila anterior', async () => {
    const usuario = userEvent.setup()
    render(<Controlado inicial={[linea({ clave: 1 }), linea({ clave: 2 }), linea({ clave: 3 })]} />)

    await usuario.click(screen.getByRole('button', { name: 'Quitar línea 3' }))

    expect(screen.getByLabelText('Importe de la línea 2')).toHaveFocus()
  })

  it('al quitar la primera línea el foco pasa a "Agregar medio"', async () => {
    const usuario = userEvent.setup()
    render(<Controlado inicial={[linea({ clave: 1 }), linea({ clave: 2 })]} />)

    await usuario.click(screen.getByRole('button', { name: 'Quitar línea 1' }))

    expect(screen.getByRole('button', { name: 'Agregar medio' })).toHaveFocus()
  })
})
