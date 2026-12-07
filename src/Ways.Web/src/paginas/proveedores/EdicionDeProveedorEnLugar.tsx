import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ErrorApi } from '../../api/cliente'
import { clienteDeCatalogosFiscales } from '../../api/catalogos'
import { clienteDeProveedores } from '../../api/proveedores'
import type { CondicionFiscalListado } from '../../api/tipos'
import { Cargando } from '../../componentes/Cargando'
import { ErrorDeFormulario } from '../../componentes/ErrorDeFormulario'
import { Modal } from '../../componentes/Modal'
import { useMontado } from '../familias/useMontado'
import {
  aAlta,
  aFormulario,
  errorAlGuardarProveedor,
  type ErrorDeProveedor,
  type Formulario,
} from '../proveedorFormulario'
import { ModalDeProveedor } from './ModalDeProveedor'

type Props = {
  idProveedor: number
  /** Destino del foco cuando el modal se cierra y el control que lo abrió ya no está. */
  focoDeReserva: RefObject<HTMLElement | null>
  /** El proveedor ya quedó guardado: quien lo abrió vuelve a leer lo que depende de él. */
  onGuardado: () => void
  onCancelar: () => void
}

/**
 * Edita un proveedor en el lugar, con el mismo formulario del ABM (`ModalDeProveedor`), sin salir de la pantalla de quien
 * lo abre. Lee el proveedor y las condiciones fiscales al abrir (`react-async-state`: una respuesta de un proveedor
 * anterior no pisa al vigente); guardar tiene su guarda de reentrancia en una `ref`, deja el modal inerte hasta que
 * responde y solo avisa si la pantalla sigue montada. Un rechazo se muestra adentro del modal.
 */
export function EdicionDeProveedorEnLugar({ idProveedor, focoDeReserva, onGuardado, onCancelar }: Props) {
  const [formulario, setFormulario] = useState<Formulario | null>(null)
  const [condiciones, setCondiciones] = useState<CondicionFiscalListado[]>([])
  const [errorDeLectura, setErrorDeLectura] = useState('')
  const [errorAlGuardar, setErrorAlGuardar] = useState<ErrorDeProveedor | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [intentoDeLectura, setIntentoDeLectura] = useState(0)
  const guardandoRef = useRef(false)
  const montado = useMontado()

  useEffect(() => {
    let vigente = true
    setFormulario(null)
    setErrorDeLectura('')

    Promise.all([
      clienteDeProveedores.obtener(idProveedor),
      clienteDeCatalogosFiscales.condicionesFiscales().catch(() => null),
    ])
      .then(([proveedor, lista]) => {
        if (!vigente) return
        if (lista === null) {
          setErrorDeLectura('No se pudieron cargar las condiciones fiscales.')
          return
        }
        setCondiciones(lista)
        setFormulario(aFormulario(proveedor))
      })
      .catch((e) => {
        if (vigente) setErrorDeLectura(e instanceof ErrorApi ? e.message : 'No se pudo cargar el proveedor.')
      })

    return () => {
      vigente = false
    }
  }, [idProveedor, intentoDeLectura])

  async function guardar() {
    if (formulario === null || guardandoRef.current) return
    guardandoRef.current = true
    setGuardando(true)
    setErrorAlGuardar(null)

    try {
      await clienteDeProveedores.actualizar(idProveedor, aAlta(formulario))
      if (montado.current) onGuardado()
    } catch (e) {
      if (montado.current) setErrorAlGuardar(errorAlGuardarProveedor(e))
    } finally {
      guardandoRef.current = false
      if (montado.current) setGuardando(false)
    }
  }

  if (formulario === null) {
    return (
      <Modal
        titulo="Editar proveedor"
        centrado
        clase="ws-gestion"
        focoDeReserva={focoDeReserva}
        pie={
          errorDeLectura ? (
            <>
              <button type="button" className="btn btn-outline-secondary" onClick={onCancelar}>
                Cerrar
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setIntentoDeLectura((n) => n + 1)}>
                Reintentar
              </button>
            </>
          ) : undefined
        }
        onCerrar={onCancelar}
      >
        {errorDeLectura ? <ErrorDeFormulario mensaje={errorDeLectura} /> : <Cargando />}
      </Modal>
    )
  }

  return (
    <ModalDeProveedor
      valor={formulario}
      condiciones={condiciones}
      guardando={guardando}
      bloqueado={guardando}
      error={errorAlGuardar}
      focoDeReserva={focoDeReserva}
      onCambio={setFormulario}
      onGuardar={() => void guardar()}
      onCancelar={onCancelar}
    />
  )
}
