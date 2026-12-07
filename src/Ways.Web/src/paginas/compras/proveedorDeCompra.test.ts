import { describe, expect, it } from 'vitest'
import type { OpcionDeProveedorDeCompra } from '../../api/proveedores'
import {
  faltanDatosFiscalesDelProveedor,
  proveedoresOfrecidos,
  textoDePercepcionesDelProveedor,
} from './proveedorDeCompra'

function opcion(sobrescribir: Partial<OpcionDeProveedorDeCompra> = {}): OpcionDeProveedorDeCompra {
  return {
    id: 1,
    etiqueta: 'Proveedor Uno',
    razonSocial: 'Proveedor Uno SA',
    nombreFantasia: 'Proveedor Uno',
    activo: true,
    percibeIva: false,
    percibeIibb: false,
    preciosIncluyenIva: false,
    tieneDatosFiscales: true,
    alicuotaPercepcionIvaPorDefecto: null,
    alicuotaPercepcionIibbPorDefecto: null,
    ...sobrescribir,
  }
}

describe('textoDePercepcionesDelProveedor', () => {
  it.each<[boolean, boolean, string | null]>([
    [true, true, 'Percibe IVA / Percibe IIBB'],
    [true, false, 'Percibe IVA'],
    [false, true, 'Percibe IIBB'],
    [false, false, null],
  ])('percibe IVA %s, IIBB %s: %s', (percibeIva, percibeIibb, esperado) => {
    expect(textoDePercepcionesDelProveedor(opcion({ percibeIva, percibeIibb }))).toBe(esperado)
  })

  it('sin proveedor elegido no hay texto', () => {
    expect(textoDePercepcionesDelProveedor(null)).toBeNull()
  })
})

describe('proveedoresOfrecidos', () => {
  const activo = opcion({ id: 1 })
  const inactivo = opcion({ id: 2, activo: false })

  it('ofrece los activos y respeta el orden que dio el servidor', () => {
    const otro = opcion({ id: 3 })
    expect(proveedoresOfrecidos([otro, activo, inactivo], '').map((p) => p.id)).toEqual([3, 1])
  })

  it('conserva al proveedor ya elegido aunque esté inactivo', () => {
    expect(proveedoresOfrecidos([activo, inactivo], 2).map((p) => p.id)).toEqual([1, 2])
  })
})

describe('faltanDatosFiscalesDelProveedor', () => {
  const fiscal = { registraLibroIva: true }
  const remito = { registraLibroIva: false }

  it('un comprobante que registra libro IVA exige los datos fiscales; un remito, no', () => {
    expect(faltanDatosFiscalesDelProveedor(fiscal, opcion({ tieneDatosFiscales: false }))).toBe(true)
    expect(faltanDatosFiscalesDelProveedor(remito, opcion({ tieneDatosFiscales: false }))).toBe(false)
  })

  it('con los datos completos, o sin tipo o proveedor elegidos, no falta nada', () => {
    expect(faltanDatosFiscalesDelProveedor(fiscal, opcion({ tieneDatosFiscales: true }))).toBe(false)
    expect(faltanDatosFiscalesDelProveedor(null, opcion({ tieneDatosFiscales: false }))).toBe(false)
    expect(faltanDatosFiscalesDelProveedor(fiscal, null)).toBe(false)
  })
})
