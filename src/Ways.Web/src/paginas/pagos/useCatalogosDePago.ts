import { useEffect, useRef, useState } from 'react'
import { clienteDeCatalogo } from '../../api/catalogos'
import { ErrorApi } from '../../api/cliente'
import { clienteDeOrganizacion } from '../../api/organizacion'
import { clienteDePersonal, FILTROS_DE_PERSONAL_VACIOS, TAMANIO_MAXIMO_DE_PAGINA } from '../../api/personal'
import { clienteDeProveedores } from '../../api/proveedores'
import { elegiblesComoPersonal } from '../../api/sueldoConPersonal'
import type {
  AreaAlta,
  AreaListado,
  EmpresaListado,
  MedioPagoAlta,
  MedioPagoListado,
  OpcionDeProveedor,
  PersonalListado,
  PuntoVentaListado,
} from '../../api/tipos'
import { ordenarProveedoresPorEtiqueta } from '../articulos/helpers'

const clienteMediosPago = clienteDeCatalogo<MedioPagoListado, MedioPagoAlta>('medios-pago')
const clienteAreas = clienteDeCatalogo<AreaListado, AreaAlta>('areas')

/** Medio de pago excluye `CuentaCorriente`, mismo criterio y mismo motivo que
 * `utilidadesPagosDelTurno.mediosValidosParaPago` (POS): la cuenta corriente es el crédito del
 * CLIENTE en una venta, nunca una salida real de dinero de una caja/tesorería. Duplicado acá
 * (sibling helper) porque esa función vive en un módulo nombrado para el POS. */
function mediosValidosParaPagoDeAdministracion(medios: MedioPagoListado[]): MedioPagoListado[] {
  return medios.filter((m) => m.comportamiento !== 'CuentaCorriente')
}

export type CatalogosCargados = { empresas: EmpresaListado[]; areas: AreaListado[] }

/** Catálogos que usan los pagos de administración. `alCargar` corre una vez, cuando la lectura llega bien. */
export function useCatalogosDePago(alCargar: (cargados: CatalogosCargados) => void) {
  const [empresas, setEmpresas] = useState<EmpresaListado[] | null>(null)
  const [puntosVenta, setPuntosVenta] = useState<PuntoVentaListado[] | null>(null)
  const [medios, setMedios] = useState<MedioPagoListado[] | null>(null)
  const [areas, setAreas] = useState<AreaListado[] | null>(null)
  const [proveedores, setProveedores] = useState<OpcionDeProveedor[] | null>(null)
  const [errorCatalogos, setErrorCatalogos] = useState('')
  const [personal, setPersonal] = useState<PersonalListado[] | null>(null)
  const [errorDePersonal, setErrorDePersonal] = useState('')
  const alCargarRef = useRef(alCargar)
  useEffect(() => {
    alCargarRef.current = alCargar
  })

  // Carga inicial: catálogos de tenant, independientes del filtro/formulario.
  useEffect(() => {
    let vigente = true

    Promise.all([
      clienteDeOrganizacion.listarEmpresas(),
      clienteDeOrganizacion.listarPuntosVenta(),
      clienteMediosPago.listar(false),
      clienteAreas.listar(false),
      clienteDeProveedores.opciones(),
    ])
      .then(([empresasCargadas, puntosVentaCargados, mediosCargados, areasCargadas, proveedoresCargados]) => {
        if (!vigente) return
        setEmpresas(empresasCargadas)
        setPuntosVenta(puntosVentaCargados)
        setMedios(mediosCargados)
        setAreas(areasCargadas)
        setProveedores(proveedoresCargados)
        alCargarRef.current({ empresas: empresasCargadas, areas: areasCargadas })
      })
      .catch((e) => {
        if (!vigente) return
        setEmpresas([])
        setPuntosVenta([])
        setMedios([])
        setAreas([])
        setProveedores([])
        setErrorCatalogos(e instanceof ErrorApi ? e.message : 'No se pudieron cargar los catálogos.')
      })

    return () => {
      vigente = false
    }
  }, [])

  // El personal es de solo lectura y lo usan el alta de sueldos y la edición de un pago: si falla no frena el resto.
  useEffect(() => {
    let vigente = true

    clienteDePersonal
      .listarGrilla({ filtros: FILTROS_DE_PERSONAL_VACIOS, orden: null, pagina: 1, tamanio: TAMANIO_MAXIMO_DE_PAGINA })
      .then((respuesta) => {
        if (!vigente) return
        setPersonal(elegiblesComoPersonal(respuesta.items))
      })
      .catch(() => {
        if (!vigente) return
        setPersonal([])
        setErrorDePersonal('No se pudo cargar el personal.')
      })

    return () => {
      vigente = false
    }
  }, [])

  return {
    empresas,
    puntosVenta,
    medios,
    areas,
    proveedores,
    errorCatalogos,
    personal,
    errorDePersonal,
    mediosParaPago: mediosValidosParaPagoDeAdministracion(medios ?? []),
    proveedoresOrdenados: ordenarProveedoresPorEtiqueta(proveedores ?? []),
  }
}
