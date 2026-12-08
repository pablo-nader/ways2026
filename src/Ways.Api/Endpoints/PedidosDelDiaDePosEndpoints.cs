using Ways.Api.Seguridad;
using Ways.Application.Compras;
using Ways.Application.Pagos;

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

        pos.MapPost("/pedidos-del-dia/ordenes/{id:int}/recibida", (int id, ServicioDeOrdenesDeCompra servicio, CancellationToken ct) =>
            servicio.MarcarRecibidaDeOrdenDelDiaDePosAsync(id, ct))
        .RequireAuthorization(Politicas.RequiereDispositivo)
        .WithSummary(
            "Marca la orden recibida a mano, sin cotejar cantidades, y devuelve la orden. Ya marcada: 200 sin cambios. " +
            "404 si no existe, es de otro tenant o de otro punto de venta que el del dispositivo; 409 orden_anulada; " +
            "409 orden_ya_recibida si sus compras ya la recibieron.");

        pos.MapDelete("/pedidos-del-dia/ordenes/{id:int}/recibida", (int id, ServicioDeOrdenesDeCompra servicio, CancellationToken ct) =>
            servicio.DesmarcarRecibidaDeOrdenDelDiaDePosAsync(id, ct))
        .RequireAuthorization(Politicas.RequiereDispositivo)
        .WithSummary(
            "Saca la marca manual de recibida y devuelve la orden con el estado que dicen sus compras. 404 como al marcar; " +
            "409 orden_no_marcada si no estaba marcada a mano.");

        pos.MapPost("/pedidos-del-dia/ordenes/{id:int}/pago", async (
            int id, SolicitudDePagoDeOrdenDelDiaDePos solicitud, ServicioDePagos pagos, ServicioDeOrdenesDeCompra ordenes,
            CancellationToken ct) =>
        {
            await pagos.RegistrarDeOrdenDelDiaDePosAsync(id, solicitud, ct);
            return await ordenes.ObtenerOrdenDelDiaDePosAsync(id, ct);
        })
        .RequireAuthorization(Politicas.RequiereDispositivo)
        .WithSummary(
            "Paga la orden desde el cajón del turno abierto del punto de venta del dispositivo: un pago de categoría proveedor del " +
            "proveedor de la orden, con líneas por medio, cuyo importe es la suma de las líneas y puede diferir del total de la orden. " +
            "claveDeIdempotencia (un GUID, obligatorio) repetida con el mismo cuerpo devuelve la orden sin crear otro pago; con otro " +
            "cuerpo, o de un pago eliminado, es 409 clave_de_idempotencia_reutilizada. 404 si la orden no existe, es de otro tenant o " +
            "de otro punto de venta que el del dispositivo; 409 turno_no_abierto, orden_anulada u orden_ya_pagada. Devuelve la orden " +
            "con pagado.");

        return app;
    }
}
