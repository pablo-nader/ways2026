/** Queda a la vista hasta que el operador confirma que lo revisó, o hasta que la pantalla que lo muestra lo reemplaza
 * o lo quita (`avisoTrasElAlta`). */
export function AvisoDePagoIncierto({ mensaje, onRevisado, clase = '' }: { mensaje: string; onRevisado: () => void; clase?: string }) {
  return (
    <div className={`alert alert-warning py-2 px-3 small d-flex justify-content-between align-items-center gap-2 ${clase}`.trim()}>
      <span>{mensaje}</span>
      <button type="button" className="btn btn-sm btn-outline-secondary text-nowrap flex-shrink-0" onClick={onRevisado}>
        Ya lo revisé
      </button>
    </div>
  )
}
