import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotonIcono, EnlaceIcono } from './BotonIcono'

afterEach(cleanup)

describe('BotonIcono', () => {
  it.each([
    ['eliminar', 'Eliminar', 'btn-outline-danger'],
    ['editar', 'Editar', 'btn-outline-primary'],
    ['agregar', 'Agregar', 'btn-primary'],
    ['ajuste', 'Ajuste manual', 'btn-outline-secondary'],
    ['anular', 'Anular', 'btn-outline-danger'],
    ['cerrar', 'Cerrar', 'btn-outline-secondary'],
    ['actualizar', 'Actualizar', 'btn-outline-secondary'],
    ['detalle', 'Detalle', 'btn-outline-secondary'],
    ['imprimir', 'Imprimir', 'btn-outline-secondary'],
    ['limpiar', 'Limpiar filtros', 'btn-outline-secondary'],
    ['pagar', 'Pagar', 'btn-outline-secondary'],
    ['verPagos', 'Ver pagos', 'btn-outline-secondary'],
    ['asistente', 'Cargada por el asistente', 'btn-outline-secondary'],
    ['reactivar', 'Reactivar', 'btn-outline-success'],
    ['recepcion', 'Registrar recepción', 'btn-outline-primary'],
    ['repetir', 'Volver a pedir faltantes', 'btn-outline-secondary'],
    ['recurrente', 'Recurrente', 'btn-outline-secondary'],
  ] as const)('el ícono %s expone nombre accesible, tooltip y variante', (icono, etiqueta, variante) => {
    render(<BotonIcono icono={icono} />)

    const boton = screen.getByRole('button', { name: etiqueta })
    expect(boton).toHaveAttribute('title', etiqueta)
    expect(boton).toHaveAttribute('type', 'button')
    expect(boton).toHaveClass('btn', 'btn-sm', 'btn-icono', variante)
    expect(boton.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(boton).toHaveTextContent('')
  })

  it('una etiqueta específica cambia el nombre accesible pero el tooltip sigue siendo la palabra corta', () => {
    render(<BotonIcono icono="eliminar" etiqueta="Eliminar Pérez" />)

    const boton = screen.getByRole('button', { name: 'Eliminar Pérez' })
    expect(boton).toHaveAttribute('title', 'Eliminar')
  })

  it('un title explícito reemplaza al tooltip por defecto sin cambiar el nombre accesible', () => {
    render(<BotonIcono icono="editar" title="No se puede editar." />)

    expect(screen.getByRole('button', { name: 'Editar' })).toHaveAttribute('title', 'No se puede editar.')
  })

  it('invoca onClick al hacer click', () => {
    const onClick = vi.fn()
    render(<BotonIcono icono="agregar" onClick={onClick} />)

    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }))

    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('deshabilitado no invoca onClick', () => {
    const onClick = vi.fn()
    render(<BotonIcono icono="eliminar" disabled onClick={onClick} />)

    const boton = screen.getByRole('button', { name: 'Eliminar' })
    fireEvent.click(boton)

    expect(boton).toBeDisabled()
    expect(onClick).not.toHaveBeenCalled()
  })

  it('ocupado marca aria-busy y la clase que gira, sin cambiar nombre ni tooltip', () => {
    render(<BotonIcono icono="actualizar" ocupado disabled />)

    const boton = screen.getByRole('button', { name: 'Actualizar' })
    expect(boton).toHaveAttribute('aria-busy', 'true')
    expect(boton).toHaveAttribute('title', 'Actualizar')
    expect(boton).toHaveClass('btn-icono-ocupado')
  })

  it('solo el ícono de actualizar gira al estar ocupado: el resto declara aria-busy sin la clase que gira', () => {
    render(<BotonIcono icono="imprimir" ocupado disabled />)

    const boton = screen.getByRole('button', { name: 'Imprimir' })
    expect(boton).toHaveAttribute('aria-busy', 'true')
    expect(boton).not.toHaveClass('btn-icono-ocupado')
  })

  it('sin ocupado no declara aria-busy ni la clase que gira', () => {
    render(<BotonIcono icono="actualizar" />)

    const boton = screen.getByRole('button', { name: 'Actualizar' })
    expect(boton).not.toHaveAttribute('aria-busy')
    expect(boton).not.toHaveClass('btn-icono-ocupado')
  })

  it('reenvía el ref al botón', () => {
    const ref = createRef<HTMLButtonElement>()
    render(<BotonIcono icono="detalle" ref={ref} />)

    expect(ref.current).toBe(screen.getByRole('button', { name: 'Detalle' }))
  })

  it('conserva las clases extra del llamador', () => {
    render(<BotonIcono icono="editar" className="me-1" />)

    expect(screen.getByRole('button', { name: 'Editar' })).toHaveClass('btn-icono', 'me-1')
  })
})

describe('EnlaceIcono', () => {
  it('renderiza un enlace real con href, nombre accesible, tooltip y variante', () => {
    render(
      <MemoryRouter>
        <EnlaceIcono icono="editar" to="/articulos/edit/7" />
      </MemoryRouter>,
    )

    const enlace = screen.getByRole('link', { name: 'Editar' })
    expect(enlace).toHaveAttribute('href', '/articulos/edit/7')
    expect(enlace).toHaveAttribute('title', 'Editar')
    expect(enlace).toHaveClass('btn', 'btn-icono', 'btn-outline-primary')
  })

  it('invoca onClick al hacer click', () => {
    const onClick = vi.fn((evento: { preventDefault: () => void }) => evento.preventDefault())
    render(
      <MemoryRouter>
        <EnlaceIcono icono="agregar" to="/x" onClick={onClick} />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Agregar' }))

    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
