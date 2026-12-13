using Ways.Api.Seguridad;
using Ways.Application.ArticulosBase;

namespace Ways.Api.Endpoints;

/// <summary>Artículos base (doc 10 §3). Todo el grupo es de gestión de catálogo, lecturas incluidas: es una pantalla del
/// back-office.</summary>
public static class ArticulosBaseEndpoints
{
    public static IEndpointRouteBuilder MapearArticulosBase(this IEndpointRouteBuilder app)
    {
        var grupo = app.MapGroup("/api/articulos-base")
            .WithTags("Artículos base")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        grupo.MapGet("/", (ServicioDeArticulosBase servicio, CancellationToken ct) => servicio.ListarAsync(ct))
        .WithSummary("Lista los artículos base por nombre, con la cantidad de artículos de cada uno.");

        grupo.MapGet("/{id:int}", (ServicioDeArticulosBase servicio, int id, CancellationToken ct) =>
            servicio.ObtenerAsync(id, ct))
        .WithSummary("Obtiene un artículo base con sus artículos, por nombre.");

        grupo.MapPost("/", async (ServicioDeArticulosBase servicio, AltaArticuloBase datos, CancellationToken ct) =>
        {
            var creado = await servicio.CrearAsync(datos, ct);
            return Results.Created($"/api/articulos-base/{creado.Id}", creado);
        })
        .WithSummary("Crea un artículo base, sin artículos.");

        grupo.MapPut("/{id:int}", (
            ServicioDeArticulosBase servicio, int id, EdicionArticuloBase datos, CancellationToken ct) =>
            servicio.ActualizarAsync(id, datos, ct))
        .WithSummary(
            "Cambia producto, marca y variante de un artículo base (se copian a sus artículos y se recomponen los nombres "
                + "automáticos) y saca de la base los artículos indicados.");

        grupo.MapDelete("/{id:int}", async (ServicioDeArticulosBase servicio, int id, CancellationToken ct) =>
        {
            await servicio.EliminarAsync(id, ct);
            return Results.NoContent();
        })
        .WithSummary("Baja lógica de un artículo base sin artículos.");

        return app;
    }
}
