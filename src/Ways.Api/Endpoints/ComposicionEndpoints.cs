using Ways.Api.Seguridad;
using Ways.Application.Composicion;
using Ways.Domain.Articulos;

namespace Ways.Api.Endpoints;

public static class ComposicionEndpoints
{
    public static IEndpointRouteBuilder MapearComposicion(this IEndpointRouteBuilder app)
    {
        var grupo = app.MapGroup("/api/articulos/{id:int}/composicion")
            .WithTags("Composicion")
            .RequireAuthorization(Politicas.OperacionDePos);

        grupo.MapGet("/", (ServicioDeComposicion servicio, int id, int? idPuntoVenta, CancellationToken ct) =>
            servicio.ObtenerAsync(id, idPuntoVenta, ct))
        .WithSummary(
            "Receta del artículo. Stock y \"alcanza para\" salen de la sucursal de idPuntoVenta; los costos no los recibe "
            + "quien no los puede ver.");

        grupo.MapPut("/", (
            ServicioDeComposicion servicio, int id, GuardadoDeComposicion datos, int? idPuntoVenta, CancellationToken ct) =>
            servicio.GuardarAsync(id, datos, idPuntoVenta, ct))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Reemplaza la receta. Sin componentes ni conceptos el artículo deja de ser compuesto.");

        grupo.MapGet("/candidatos", (
            ServicioDeComposicion servicio, int id, string? busqueda, int? idPuntoVenta, int? limite, CancellationToken ct) =>
            servicio.BuscarCandidatosAsync(id, busqueda, idPuntoVenta, limite, ct))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Artículos que pueden ser componentes, por nombre o código.");

        // Segmento literal: no colisiona con "/api/articulos/{id:int}".
        app.MapGet("/api/articulos/composicion/candidatos", (
            ServicioDeComposicion servicio, UnidadVenta unidadVenta, string? busqueda, int? idPuntoVenta, int? limite,
            CancellationToken ct) =>
            servicio.BuscarCandidatosDeAltaAsync(unidadVenta, busqueda, idPuntoVenta, limite, ct))
        .WithTags("Composicion")
        .RequireAuthorization(Politicas.OperacionDePos, Politicas.GestionDeCatalogo)
        .WithSummary("Artículos que pueden ser componentes de un artículo que todavía no existe, según su unidad de venta.");

        return app;
    }
}
