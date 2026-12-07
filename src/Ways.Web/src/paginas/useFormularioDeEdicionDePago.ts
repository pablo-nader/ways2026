import { useState } from 'react'
import { errorDeLineasDePago, type LineaDePagoEditable } from '../api/lineasDePago'
import {
  aFormularioDeEdicion,
  aSolicitudDeEdicionConLineas,
  categoriaAlElegirProveedorAdministracion,
  lineasIniciales,
} from '../api/registroDePagos'
import type { FormularioDeEdicionDePago, PagoEditable } from '../api/registroDePagos'
import { conEmpleadoAsignado, ofreceElegirPersonal } from '../api/sueldoConPersonal'
import type { LineaDePagoListada, OrigenFondosPago, SolicitudDeEdicionDePagoConLineas } from '../api/tipos'

export type PagoConReparto = PagoEditable & { lineas?: readonly LineaDePagoListada[] }

type Opciones = {
  pago: PagoConReparto
  ligadoACompra: boolean
  /** `false` cuando la pantalla no ofrece asignar un empleado. */
  admitePersonal: boolean
  personalDisponible: { habilitado: boolean; motivo: string }
  origenEditable?: { actual: OrigenFondosPago; turnoCerrado: boolean }
}

/**
 * Estado y reglas locales de la edición de un pago, compartidos por el modal del POS y el de administración. El formulario
 * se precarga una sola vez: quien lo usa se monta con `key={pago.id}`.
 */
export function useFormularioDeEdicionDePago({ pago, ligadoACompra, admitePersonal, personalDisponible, origenEditable }: Opciones) {
  const [formulario, setFormulario] = useState<FormularioDeEdicionDePago>(() => aFormularioDeEdicion(pago))
  const [lineas, setLineas] = useState<LineaDePagoEditable[]>(() => lineasIniciales(pago))
  const [idPersonal, setIdPersonal] = useState<number | ''>('')
  const [origenElegido, setOrigenElegido] = useState<OrigenFondosPago | null>(origenEditable?.actual ?? null)

  // El empleado reemplaza al proveedor en Sueldos; un pago de sueldos que ya traía proveedor lo conserva a la vista.
  const ofrecePersonal =
    admitePersonal && !ligadoACompra && ofreceElegirPersonal(formulario.categoria) && formulario.idProveedor === ''
  const conEmpleado = ofrecePersonal && idPersonal !== ''

  function alCambiarCategoria(categoria: FormularioDeEdicionDePago['categoria']) {
    // Al editar, el proveedor del pago no se descarta al entrar a Sueldos: solo asignar un empleado lo reemplaza.
    if (!ofreceElegirPersonal(categoria)) setIdPersonal('')
    setFormulario((prev) => ({ ...prev, categoria }))
  }

  function alCambiarProveedor(valorCrudo: string) {
    const nuevo = valorCrudo === '' ? null : Number(valorCrudo)
    setFormulario((prev) => ({
      ...prev,
      idProveedor: nuevo ?? '',
      categoria: categoriaAlElegirProveedorAdministracion(nuevo, prev.categoria),
    }))
  }

  /** Solicitud ya armada y validada de forma local, o el motivo para no enviarla. */
  function preparar(): { solicitud: SolicitudDeEdicionDePagoConLineas } | { error: string } {
    if (!conEmpleado && formulario.concepto.trim() === '') return { error: 'Completá el concepto.' }
    if (conEmpleado && !personalDisponible.habilitado) return { error: personalDisponible.motivo }
    const errorDeLineas = errorDeLineasDePago(lineas)
    if (errorDeLineas !== null) return { error: errorDeLineas }
    const solicitud = aSolicitudDeEdicionConLineas(
      formulario,
      lineas,
      origenEditable !== undefined && origenElegido !== null ? { actual: origenEditable.actual, elegido: origenElegido } : undefined,
    )
    return { solicitud: conEmpleado ? conEmpleadoAsignado(solicitud, idPersonal) : solicitud }
  }

  /** `true` si la solicitud difiere de la que saldría de guardar el pago sin tocarlo. */
  function difiereDelOriginal(solicitud: SolicitudDeEdicionDePagoConLineas): boolean {
    const original = aSolicitudDeEdicionConLineas(aFormularioDeEdicion(pago), lineasIniciales(pago))
    return JSON.stringify(solicitud) !== JSON.stringify(original)
  }

  return {
    formulario,
    setFormulario,
    lineas,
    setLineas,
    idPersonal,
    setIdPersonal,
    origenElegido,
    setOrigenElegido,
    ofrecePersonal,
    conEmpleado,
    alCambiarCategoria,
    alCambiarProveedor,
    preparar,
    difiereDelOriginal,
  }
}
