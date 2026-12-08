using Ways.Domain.Common;

namespace Ways.Domain.Proveedores;

/// <summary>
/// Un día de la semana en que se le puede pedir a un proveedor y el día en que entrega (doc 10 §2,
/// <c>proveedores_dias_pedido</c>). Días ISO: 1 = lunes … 7 = domingo. El día de entrega es la próxima ocurrencia de
/// ese día de la semana después del día del pedido; el mismo día significa entrega el mismo día.
/// Hijo de <see cref="Proveedor"/> sin <c>Activo</c> propio: a lo sumo una fila viva por (proveedor, día de pedido, día de entrega) y
/// una edición del conjunto da de baja las filas que ya no están.
/// </summary>
public class ProveedorDiaPedido : EntidadTenant
{
    public int Id { get; set; }

    public int IdProveedor { get; set; }

    public int DiaPedido { get; set; }

    public int DiaEntrega { get; set; }
}
