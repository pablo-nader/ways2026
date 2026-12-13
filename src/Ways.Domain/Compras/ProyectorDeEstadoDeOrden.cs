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
///
/// La marca manual de recibida (<c>recibidaManual</c>) pesa antes que el libro y después de la anulación: mientras esté puesta
/// la orden es <see cref="EstadoOrdenCompra.Recibida"/> aunque las compras no cubran lo pedido; al sacarla vuelve a valer el libro.
/// </summary>
public static class ProyectorDeEstadoDeOrden
{
    public static EstadoOrdenCompra Proyectar(
        EstadoOrdenCompra estadoActual, bool hayRecepcion, bool completa, bool recibidaManual = false) =>
        estadoActual is EstadoOrdenCompra.Anulada ? EstadoOrdenCompra.Anulada
        : recibidaManual ? EstadoOrdenCompra.Recibida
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

    /// <summary>Una orden admite otra compra en cualquier estado salvo anulada: el estado sale de la suma de todas las
    /// confirmadas ligadas, no de la primera.</summary>
    public static bool AdmiteNuevaRecepcion(EstadoOrdenCompra estado) => estado is not EstadoOrdenCompra.Anulada;

    /// <summary>Qué hacer con un pedido de marcar la orden como recibida a mano, dado su estado y si ya está marcada.</summary>
    public static DecisionDeMarcaManual DecidirMarca(EstadoOrdenCompra estado, bool recibidaManual) =>
        estado is EstadoOrdenCompra.Anulada ? DecisionDeMarcaManual.Anulada
        : recibidaManual ? DecisionDeMarcaManual.YaMarcada
        : estado is EstadoOrdenCompra.Recibida ? DecisionDeMarcaManual.YaRecibidaPorCompras
        : DecisionDeMarcaManual.Marcar;

    /// <summary>Solo se desmarca lo que se marcó a mano: una orden recibida por sus compras no tiene marca que sacar.</summary>
    public static bool AdmiteDesmarcar(bool recibidaManual) => recibidaManual;
}

/// <summary>Resultado de <see cref="ProyectorDeEstadoDeOrden.DecidirMarca"/>.</summary>
public enum DecisionDeMarcaManual
{
    Marcar,
    YaMarcada,
    Anulada,
    YaRecibidaPorCompras
}
