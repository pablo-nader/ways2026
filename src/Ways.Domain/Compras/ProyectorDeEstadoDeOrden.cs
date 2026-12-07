namespace Ways.Domain.Compras;

/// <summary>
/// Reglas puras del ciclo de vida de una orden de compra (patrón <c>PoliticaDeRoles</c>, testeables sin base de datos):
/// la proyección del <see cref="EstadoOrdenCompra"/> vigente a partir de lo que dice el libro de recepción, y qué
/// operaciones admite cada estado.
///
/// <see cref="Proyectar"/>, en orden de prioridad:
/// 1. <see cref="EstadoOrdenCompra.Anulada"/> es terminal: el libro nunca la abandona.
/// 2. Sin mercadería recibida (ninguna compra confirmada ligada con neto positivo en algún artículo) ⇒
///    <see cref="EstadoOrdenCompra.Pendiente"/>: anular la compra recibida devuelve la orden a pendiente y la deja recibir
///    de nuevo; una compra solo por concepto no cuenta.
/// 3. Con recepción y todo lo pedido cubierto ⇒ <see cref="EstadoOrdenCompra.Recibida"/>.
/// 4. Con recepción y algo sin cubrir ⇒ <see cref="EstadoOrdenCompra.Parcial"/>.
/// </summary>
public static class ProyectorDeEstadoDeOrden
{
    public static EstadoOrdenCompra Proyectar(EstadoOrdenCompra estadoActual, bool hayRecepcion, bool completa) =>
        estadoActual is EstadoOrdenCompra.Anulada ? EstadoOrdenCompra.Anulada
        : !hayRecepcion ? EstadoOrdenCompra.Pendiente
        : completa ? EstadoOrdenCompra.Recibida
        : EstadoOrdenCompra.Parcial;

    /// <summary>Si las líneas de una compra, por sí solas, cuentan como recepción: algún artículo con neto positivo. Una
    /// línea por concepto (sin artículo) o un neto en cero o negativo no recibe mercadería. Es la misma regla que aplica la
    /// derivación del libro, aplicada a las líneas de UNA compra.</summary>
    public static bool HayRecepcion(IEnumerable<(int? IdArticulo, decimal Cantidad)> lineas) =>
        lineas
            .Where(l => l.IdArticulo is not null)
            .GroupBy(l => l.IdArticulo)
            .Any(g => g.Sum(l => l.Cantidad) > 0m);

    /// <summary>Editar la orden solo tiene sentido mientras nadie recibió nada contra ella.</summary>
    public static bool AdmiteEdicion(EstadoOrdenCompra estado) => estado is EstadoOrdenCompra.Pendiente;

    /// <summary>Anular solo mientras está pendiente: una orden con recepción es un hecho.</summary>
    public static bool AdmiteAnulacion(EstadoOrdenCompra estado) => estado is EstadoOrdenCompra.Pendiente;

    /// <summary>Una única recepción termina la orden: cualquier estado distinto de pendiente rechaza ligar otra.</summary>
    public static bool AdmiteNuevaRecepcion(EstadoOrdenCompra estado) => estado is EstadoOrdenCompra.Pendiente;
}
