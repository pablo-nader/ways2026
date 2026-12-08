using Ways.Api.Seguridad;
using Ways.Application.Faltantes;

namespace Ways.Api.Endpoints;

public static class FaltantesEndpoints
{
    public static IEndpointRouteBuilder MapearFaltantes(this IEndpointRouteBuilder app)
    {
        var pos = app.MapGroup("/api/pos")
            .WithTags("Faltantes")
            .RequireAuthorization(Politicas.OperacionDePos);

        pos.MapPost("/faltantes", async (
            ServicioDeFaltantes servicio, SolicitudDeFaltante solicitud, CancellationToken ct) =>
        {
            var resultado = await servicio.RegistrarAsync(solicitud, ct);

            return resultado.Repetido
                ? Results.Ok(resultado.Faltante)
                : Results.Created((string?)null, resultado.Faltante);
        })
        .RequireAuthorization(Politicas.RequiereDispositivo)
        .WithSummary("Anota un faltante en el punto de venta del dispositivo. Idempotente por idLocal.");

        pos.MapGet("/faltantes", async (ServicioDeFaltantes servicio, string? estado, CancellationToken ct) =>
            Results.Ok(await servicio.ListarDelDispositivoAsync(estado, ct)))
        .RequireAuthorization(Politicas.RequiereDispositivo)
        .WithSummary("Faltantes de la empresa del dispositivo, del más nuevo al más viejo.");

        var gestion = app.MapGroup("/api/faltantes")
            .WithTags("Faltantes")
            .RequireAuthorization(Politicas.GestionDeFaltantes);

        gestion.MapGet("/", async (
            ServicioDeFaltantes servicio, DateOnly? desde, DateOnly? hasta, int? idPuntoVenta, string? estado,
            string? buscar, CancellationToken ct) =>
            Results.Ok(await servicio.ListarAsync(desde, hasta, idPuntoVenta, estado, buscar, ct)))
        .WithSummary("Faltantes agrupados por artículo o texto.");

        gestion.MapPost("/repuesto", async (
            ServicioDeFaltantes servicio, SolicitudDeRepuesto solicitud, CancellationToken ct) =>
            Results.Ok(await servicio.MarcarRepuestoAsync(solicitud, ct)))
        .WithSummary("Marca como repuestos todos los pendientes de un grupo.");

        return app;
    }
}
