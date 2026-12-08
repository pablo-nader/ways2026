import { useLayoutEffect, useRef } from 'react'
import type { PedidosDeProveedor } from '../../api/proveedores'
import { BotonIcono } from '../../componentes/BotonIcono'
import { ErrorDeFormulario } from '../../componentes/ErrorDeFormulario'
import {
  agregarDiaDePedido,
  alternarCompraPersonal,
  alternarCualquierDia,
  cambiarDiaDeEntrega,
  cambiarDiaDePedido,
  DEMORAS_ADMITIDAS,
  DIAS_DE_LA_SEMANA,
  errorDePedidos,
  esRenglonRepetido,
  maximoDeRenglones,
  quitarDiaDePedido,
} from './pedidosDeProveedor'

const ID_ERROR_DE_PEDIDOS = 'p-pedidos-error'

function SelectorDeDia({
  etiqueta,
  valor,
  invalido,
  deshabilitado,
  onCambio,
}: {
  etiqueta: string
  valor: number
  invalido?: boolean
  deshabilitado: boolean
  onCambio: (dia: number) => void
}) {
  return (
    <select
      className={`form-select ws-selector-dia${invalido ? ' is-invalid' : ''}`}
      aria-label={etiqueta}
      aria-invalid={invalido ? true : undefined}
      aria-describedby={invalido ? ID_ERROR_DE_PEDIDOS : undefined}
      value={valor}
      disabled={deshabilitado}
      onChange={(e) => onCambio(Number(e.target.value))}
    >
      {DIAS_DE_LA_SEMANA.map((d) => (
        <option key={d.valor} value={d.valor}>
          {d.nombre}
        </option>
      ))}
    </select>
  )
}

export function PedidosYEntregas({
  valor,
  bloqueado,
  errorDelServidor,
  onCambio,
}: {
  valor: PedidosDeProveedor
  bloqueado: boolean
  errorDelServidor: string
  onCambio: (pedidos: PedidosDeProveedor) => void
}) {
  const agregarRef = useRef<HTMLButtonElement>(null)
  const error = errorDePedidos(valor)
  const compraPersonal = valor.seCompraPersonalmente
  const enfocarAgregarRef = useRef(false)

  // Recién con el renglón ya quitado: con los siete días cargados, el botón de agregar todavía estaba deshabilitado.
  useLayoutEffect(() => {
    if (!enfocarAgregarRef.current) return

    enfocarAgregarRef.current = false
    agregarRef.current?.focus()
  })

  return (
    <fieldset className="border rounded p-3 m-0">
      <legend className="float-none w-auto px-2 mb-0 small fw-semibold">Pedidos y entregas</legend>
      <ErrorDeFormulario mensaje={errorDelServidor} />

      <div className="form-check mb-2">
        <input
          id="p-cualquier-dia"
          type="checkbox"
          className="form-check-input"
          checked={valor.cualquierDia}
          onChange={() => onCambio(alternarCualquierDia(valor))}
          disabled={bloqueado}
        />
        <label className="form-check-label" htmlFor="p-cualquier-dia">
          Se le puede pedir cualquier día
        </label>
      </div>

      <div className="form-check mb-2">
        <input
          id="p-compra-personal"
          type="checkbox"
          className="form-check-input"
          checked={compraPersonal}
          onChange={() => onCambio(alternarCompraPersonal(valor))}
          disabled={bloqueado}
        />
        <label className="form-check-label" htmlFor="p-compra-personal">
          Se compra personalmente
        </label>
      </div>

      {valor.cualquierDia ? (
        !compraPersonal && (
        <div className="d-flex flex-wrap align-items-center gap-2">
          <label htmlFor="p-demora">Entrega a los</label>
          <select
            id="p-demora"
            className="form-select ws-selector-corto"
            value={valor.demoraDias}
            disabled={bloqueado}
            onChange={(e) => onCambio({ ...valor, demoraDias: Number(e.target.value) })}
          >
            {DEMORAS_ADMITIDAS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <span>días del pedido</span>
        </div>
        )
      ) : (
        <div className="d-flex flex-column align-items-start gap-2">
          {valor.dias.map((r, i) => (
            <div key={i} className="d-flex flex-wrap align-items-center gap-2">
              <span className="small text-muted">{compraPersonal ? 'Compra el' : 'Pedido el'}</span>
              <SelectorDeDia
                etiqueta={`${compraPersonal ? 'Día de compra' : 'Día de pedido'} ${i + 1}`}
                valor={r.diaPedido}
                invalido={esRenglonRepetido(valor.dias, i)}
                deshabilitado={bloqueado}
                onCambio={(dia) => onCambio(cambiarDiaDePedido(valor, i, dia))}
              />
              {!compraPersonal && (
                <>
                  <span className="small text-muted">entrega el</span>
                  <SelectorDeDia
                    etiqueta={`Día de entrega ${i + 1}`}
                    valor={r.diaEntrega}
                    deshabilitado={bloqueado}
                    onCambio={(dia) => onCambio(cambiarDiaDeEntrega(valor, i, dia))}
                  />
                </>
              )}
              <BotonIcono
                icono="cerrar"
                etiqueta={`Quitar el día de pedido ${i + 1}`}
                title="Quitar este día"
                disabled={bloqueado}
                onClick={() => {
                  // El botón del último renglón desaparece: el foco no puede quedar fuera de la modal.
                  enfocarAgregarRef.current = true
                  onCambio(quitarDiaDePedido(valor, i))
                }}
              />
            </div>
          ))}
          {error && (
            <div id={ID_ERROR_DE_PEDIDOS} className="invalid-feedback d-block">
              {error}
            </div>
          )}
          <button
            ref={agregarRef}
            type="button"
            className="btn btn-link btn-sm p-0 fw-semibold text-decoration-none"
            aria-describedby={valor.dias.length === 0 ? ID_ERROR_DE_PEDIDOS : undefined}
            disabled={bloqueado || valor.dias.length >= maximoDeRenglones(valor)}
            onClick={() => onCambio(agregarDiaDePedido(valor))}
          >
            {compraPersonal ? '+ Agregar día de compra' : '+ Agregar día de pedido'}
          </button>
        </div>
      )}
    </fieldset>
  )
}
