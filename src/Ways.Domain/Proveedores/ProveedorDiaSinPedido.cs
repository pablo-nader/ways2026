using Ways.Domain.Common;

namespace Ways.Domain.Proveedores;

/// <summary>
/// Un día de pedido marcado "sin pedido" (doc 10 §2, <c>proveedores_dias_sin_pedido</c>): ese día no hay nada que pedirle al
/// proveedor y deja de contar como pendiente. Una marca por (proveedor, punto de venta, fecha) cubre todas sus entregas del día. Desmarcar es
/// una baja lógica; volver a marcar inserta una fila nueva. <see cref="IdUsuario"/> es quien la marcó, y <c>CreatedAt</c> cuándo.
/// </summary>
public class ProveedorDiaSinPedido : EntidadTenant
{
    public int Id { get; set; }

    public int IdProveedor { get; set; }

    /// <summary>La marca es del punto de venta: otro punto de venta sigue viendo el pedido pendiente.</summary>
    public int IdPuntoVenta { get; set; }

    /// <summary>El día del pedido, no el de la entrega.</summary>
    public DateOnly Fecha { get; set; }

    public int IdUsuario { get; set; }
}
