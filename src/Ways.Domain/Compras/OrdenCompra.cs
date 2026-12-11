using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>
/// Orden de compra (doc 10 §5). Operativa-scoped (<c>id_tenant</c> + <c>id_punto_venta</c>, doc 09), misma categoría que
/// <see cref="ComprobanteCompra"/>, su documento hermano. Nace <see cref="EstadoOrdenCompra.Pendiente"/> y numerada; es
/// mutable (replace-set completo) solo mientras está pendiente. Hereda <see cref="EntidadTenant"/> con el filtro de tenant
/// estándar y <c>EstamparTenant()</c>.
/// </summary>
public class OrdenCompra : EntidadTenant
{
    public int Id { get; set; }

    /// <summary>A qué local llega la mercadería.</summary>
    public int IdPuntoVenta { get; set; }

    public int IdProveedor { get; set; }

    /// <summary>Quién la creó — <c>IContextoDeUsuario.UsuarioId</c>, FK simple, mismo criterio que
    /// <c>ComprobanteCompra.IdEmpleado</c>.</summary>
    public int IdEmpleado { get; set; }

    /// <summary>Correlativo propio por punto de venta, serie <c>'OC'</c>, asignado al crear
    /// (<c>AsignadorDeNumeroComprobante</c>). <c>NULL</c> solo en una orden anulada que en el modelo anterior era un
    /// borrador (<c>ck_ordenes_compra_numero_asignado</c>). <c>bigint</c>, mismo tipo que
    /// <c>numeraciones_comprobante.proximo_numero</c>.</summary>
    public long? Numero { get; set; }

    /// <summary><c>IRelojDelSistema.Ahora</c> — sin <c>DEFAULT now()</c> en la columna: un default de base defeatearía
    /// <c>RelojFijo</c> en tests silenciosamente.</summary>
    public DateTimeOffset FechaEmision { get; set; }

    /// <summary>ETA declarada — insumo del tránsito diferido. <c>date</c>, no <c>timestamptz</c>: es una fecha declarada
    /// por el proveedor, no un instante.</summary>
    public DateOnly? FechaEsperada { get; set; }

    /// <summary>El día de pedido del calendario de proveedores desde el que se creó la orden (<c>date</c>). El calendario la da por
    /// hecha ese día aunque <see cref="FechaEsperada"/> se haya movido. <c>NULL</c> = no nació de un renglón del calendario: ahí
    /// el calendario compara por <see cref="FechaEsperada"/>.</summary>
    public DateOnly? FechaPedido { get; set; }

    public string? Observaciones { get; set; }

    public EstadoOrdenCompra Estado { get; set; } = EstadoOrdenCompra.Pendiente;

    /// <summary>El lote de una orden recurrente del que salió. <c>NULL</c> = una orden común, el estado de todas las que ya
    /// existían y de las que se crean una por una.</summary>
    public int? IdOrdenCompraRecurrente { get; set; }

    /// <summary>Cuándo se la marcó recibida a mano (sin cotejar cantidades). <c>NULL</c> = sin marca: el estado sale de las compras
    /// ligadas. Va junto con <see cref="IdUsuarioRecibioManual"/> (<c>ck_ordenes_compra_recibida_manual_par</c>) y solo sobre una
    /// orden <c>recibida</c> (<c>ck_ordenes_compra_recibida_manual_estado</c>).</summary>
    public DateTimeOffset? FechaRecibidaManual { get; set; }

    /// <summary>Quién la marcó — <c>IContextoDeUsuario.UsuarioId</c>, FK simple a <c>usuarios</c>, mismo criterio que
    /// <see cref="IdEmpleado"/>.</summary>
    public int? IdUsuarioRecibioManual { get; set; }
}
