using Ways.Api.Seguridad;
using Ways.Application.Compras;

namespace Ways.Api.Endpoints;

public static class PedidosDelDiaDePosEndpoints
{
    public static IEndpointRouteBuilder MapearPedidosDelDiaDePos(this IEndpointRouteBuilder app)
    {
        var pos = app.MapGroup("/api/pos")
            .WithTags("Pedidos del día")
            .RequireAuthorization(Politicas.OperacionDePos);

        pos.MapGet("/pedidos-del-dia", (ServicioDeOrdenesDeCompra servicio, DateOnly? fecha, CancellationToken ct) =>
            servicio.ObtenerPedidosDelDiaDePosAsync(fecha, ct))
        .RequireAuthorization(Politicas.RequiereDispositivo)
        .WithSummary(
            "Proveedores con pedido el día fecha (yyyy-MM-dd, omitida: hoy en la zona del punto de venta del dispositivo), " +
            "uno por pedido, con su orden de compra a costo final con IVA si la hay. Los importes los ve todo rol, a " +
            "diferencia de /api/ordenes-compra. 400 fecha_invalida fuera de 2000..2100.");

        return app;
    }
}
