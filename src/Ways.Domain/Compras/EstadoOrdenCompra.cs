namespace Ways.Domain.Compras;

/// <summary>
/// Ciclo de vida de una <see cref="OrdenCompra"/>. Enum nativo de Postgres (<c>estado_orden_compra</c>),
/// registrado por <c>npgsql.MapEnum&lt;EstadoOrdenCompra&gt;("estado_orden_compra")</c> en ambos sitios. El ORDEN de los
/// miembros ES el orden de valores del tipo nativo.
///
/// La orden nace <see cref="Pendiente"/> y con su número: no hay borrador. Las compras confirmadas ligadas, sumadas, la
/// llevan hacia adelante: <see cref="Recibida"/> si cubren todo lo pedido, <see cref="Parcial"/> si no. Admite más compras
/// en cualquier estado salvo <see cref="Anulada"/>.
/// Un solo escritor por valor: <see cref="Pendiente"/> ← <c>POST /api/ordenes-compra</c> y la proyección cuando no queda
/// ninguna recepción confirmada; <see cref="Parcial"/>/<see cref="Recibida"/> ←
/// <c>EscriturasDeOrdenDeCompra.ProyectarEstadoAsync</c>; <see cref="Anulada"/> ← <c>POST /{id}/anular</c>, terminal.
/// </summary>
public enum EstadoOrdenCompra
{
    Pendiente,
    Parcial,
    Recibida,
    Anulada
}
