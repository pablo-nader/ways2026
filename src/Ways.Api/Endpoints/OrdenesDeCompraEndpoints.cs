using Ways.Api.Seguridad;
using Ways.Application.Compras;
using Ways.Domain.Compras;

namespace Ways.Api.Endpoints;

/// <summary>
/// Órdenes de compra — lecturas bajo <c>OperacionDePos</c>, toda escritura apila <c>GestionDeCatalogo</c> (Admin-only), copiado
/// de <c>ComprasEndpoints</c>. La orden se crea numerada y pendiente (<c>POST /</c>), se edita (<c>PUT /{id}</c>) y se anula
/// (<c>POST /{id}/anular</c>) solo mientras está pendiente; la recepción la escribe la compra ligada, no una ruta de acá.
/// </summary>
public static class OrdenesDeCompraEndpoints
{
    public static IEndpointRouteBuilder MapearOrdenesDeCompra(this IEndpointRouteBuilder app)
    {
        var grupo = app.MapGroup("/api/ordenes-compra")
            .WithTags("OrdenesDeCompra")
            .RequireAuthorization(Politicas.OperacionDePos);

        grupo.MapGet("/", (
            ServicioDeOrdenesDeCompra servicio,
            int? idProveedor,
            int? idPuntoVenta,
            EstadoOrdenCompra? estado,
            DateTimeOffset? desde,
            DateTimeOffset? hasta,
            int? pagina,
            int? tamanio,
            string? orden,
            string? direccion,
            CancellationToken ct) =>
            servicio.ListarAsync(
                idProveedor, idPuntoVenta, estado, desde, hasta, pagina ?? 1, tamanio ?? 25, orden, direccion, ct))
        .WithSummary(
            "Lista órdenes de compra con filtros y paginado. orden (numero, proveedor, puntoVenta, estado, " +
            "fechaEmision, fechaEsperada) y direccion (ascendente, descendente) ordenan todo el conjunto " +
            "filtrado antes de paginar; 400 si no son válidos.");

        grupo.MapGet("/{id:int}", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerDetalleAsync(id, ct))
        .WithSummary("Detalle de una orden de compra: header + items + cobertura por artículo + desvío de precio.");

        grupo.MapPost("/", async (
            ServicioDeOrdenesDeCompra servicio, SolicitudDeOrdenDeCompra solicitud, CancellationToken ct) =>
        {
            var creada = await servicio.CrearAsync(solicitud, ct);
            return Results.Created($"/api/ordenes-compra/{creada.Id}", creada);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Crea una orden de compra ya numerada (serie 'OC') y pendiente, con al menos una línea.");

        grupo.MapPut("/{id:int}", async (
            ServicioDeOrdenesDeCompra servicio, int id, SolicitudDeOrdenDeCompra solicitud, CancellationToken ct) =>
        {
            var actualizada = await servicio.ActualizarAsync(id, solicitud, ct);
            return Results.Ok(actualizada);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Reemplaza el header y el set completo de items de una orden pendiente (409 si ya no lo está).");

        grupo.MapPost("/{id:int}/anular", async (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
        {
            var anulada = await servicio.AnularAsync(id, ct);
            return Results.Ok(anulada);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Anula una orden de compra pendiente (409 si ya tiene recepción).");

        return app;
    }
}
