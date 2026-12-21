using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Ways.Api.Seguridad;
using Ways.Application.Asistente;
using Ways.Application.Listados;
using Ways.Domain.Common;

namespace Ways.Api.Endpoints;

/// <summary>
/// La bandeja de propuestas del asistente. El grupo es de Supervisor y Admin; además cada tipo de propuesta exige la política
/// de su ejecutor (<see cref="IEjecutorDePropuesta.Politica"/>): quien no la cumple no ve esos tipos en la grilla y, por id,
/// la propuesta responde 404 como si no existiera. Confirmar ejecuta la operación con la sesión de quien confirma.
/// </summary>
public static class PropuestasAsistenteEndpoints
{
    public static IEndpointRouteBuilder MapearPropuestasAsistente(this IEndpointRouteBuilder app)
    {
        var grupo = app.MapGroup("/api/propuestas-asistente")
            .WithTags("Asistente")
            .RequireAuthorization(Politicas.GestionDeAsistente);

        grupo.MapGet("/", async (
            ServicioDePropuestasAsistente servicio, IAuthorizationService autorizacion, ClaimsPrincipal usuario,
            string? estado, string? tipo, string? resumen, string? orden, string? direccion, int? pagina, int? limite,
            CancellationToken ct) =>
        {
            var ordenInterpretado = OrdenDeListado.Interpretar(orden, direccion, ServicioDePropuestasAsistente.ColumnasDeOrden);
            var visibles = await TiposVisiblesAsync(servicio, autorizacion, usuario);

            return Results.Ok(await servicio.ListarAsync(
                new FiltroDePropuestas(estado, tipo, resumen), visibles, ordenInterpretado, pagina ?? 1,
                limite ?? ServicioDePropuestasAsistente.LimitePorDefecto, ct));
        })
        .WithSummary(
            "Grilla de propuestas del asistente, de las más nuevas a las más viejas. Filtros: estado (pendiente, confirmada, " +
            "descartada, vencida), tipo y resumen. orden: id, tipo, resumen, autor, estado, creada o vence; direccion: ascendente o " +
            "descendente. Solo incluye los tipos que el rol de quien consulta puede resolver.");

        grupo.MapGet("/{id:int}", async (
            int id, ServicioDePropuestasAsistente servicio, IAuthorizationService autorizacion, ClaimsPrincipal usuario,
            CancellationToken ct) =>
            Results.Ok(await ObtenerVisibleAsync(id, servicio, autorizacion, usuario, ct)))
        .WithSummary("Detalle de una propuesta. 404 si no existe o si su tipo no lo puede resolver el rol de quien consulta.");

        grupo.MapPost("/{id:int}/confirmacion", async (
            int id, ServicioDePropuestasAsistente servicio, IAuthorizationService autorizacion, ClaimsPrincipal usuario,
            CancellationToken ct) =>
        {
            await ObtenerVisibleAsync(id, servicio, autorizacion, usuario, ct);
            return Results.Ok(await servicio.ConfirmarAsync(id, ct));
        })
        .WithSummary(
            "Confirma una propuesta pendiente y ejecuta la operación con la sesión de quien confirma. 409 si ya se resolvió o " +
            "venció; si la ejecución falla, la propuesta sigue pendiente y el error se informa tal cual.");

        grupo.MapPost("/{id:int}/descarte", async (
            int id, ServicioDePropuestasAsistente servicio, IAuthorizationService autorizacion, ClaimsPrincipal usuario,
            CancellationToken ct) =>
        {
            await ObtenerVisibleAsync(id, servicio, autorizacion, usuario, ct);
            return Results.Ok(await servicio.DescartarAsync(id, ct));
        })
        .WithSummary("Descarta una propuesta pendiente sin ejecutarla. 409 si ya se resolvió o venció.");

        return app;
    }

    private static async Task<IReadOnlyList<string>> TiposVisiblesAsync(
        ServicioDePropuestasAsistente servicio, IAuthorizationService autorizacion, ClaimsPrincipal usuario)
    {
        var visibles = new List<string>();
        foreach (var tipo in servicio.TiposDisponibles())
        {
            if ((await autorizacion.AuthorizeAsync(usuario, tipo.Politica)).Succeeded)
            {
                visibles.Add(tipo.Tipo);
            }
        }

        return visibles;
    }

    private static async Task<PropuestaDeAsistente> ObtenerVisibleAsync(
        int id, ServicioDePropuestasAsistente servicio, IAuthorizationService autorizacion, ClaimsPrincipal usuario,
        CancellationToken ct)
    {
        var propuesta = await servicio.ObtenerAsync(id, ct);
        var visibles = await TiposVisiblesAsync(servicio, autorizacion, usuario);

        return visibles.Contains(propuesta.Tipo, StringComparer.Ordinal)
            ? propuesta
            : throw ErrorDominio.NoEncontrado($"No existe la propuesta {id}.");
    }
}
