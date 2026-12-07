using Ways.Api.Seguridad;
using Ways.Application.Compras;
using Ways.Domain.Common;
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
            string? estado,
            DateTimeOffset? desde,
            DateTimeOffset? hasta,
            int? pagina,
            int? tamanio,
            string? orden,
            string? direccion,
            CancellationToken ct) =>
            ListarConCompatibilidadAsync(
                servicio, idProveedor, idPuntoVenta, estado, desde, hasta, pagina ?? 1, tamanio ?? 25, orden, direccion, ct))
        .WithSummary(
            "Lista órdenes de compra con filtros y paginado, con total estimado, sin recibir, atraso y compras ligadas por " +
            "fila y un pie de totales sobre todo el conjunto filtrado. orden (numero, proveedor, puntoVenta, estado, " +
            "fechaEmision, fechaEsperada, totalEstimado, sinRecibir) y direccion (ascendente, descendente) ordenan todo el " +
            "conjunto filtrado antes de paginar; 400 si no son válidos, o si el rol no ve costos y pide un importe.");

        grupo.MapGet("/{id:int}", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerDetalleAsync(id, ct))
        .WithSummary("Detalle de una orden de compra: header + items + cobertura por artículo + desvío de precio.");

        grupo.MapGet("/{id:int}/compras", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerComprasLigadasAsync(id, ct))
        .WithSummary("Compras ligadas a la orden, de cualquier estado: id, número, fechas, estado y total.");

        grupo.MapGet("/{id:int}/faltantes", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerFaltantesAsync(id, ct))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Precarga de una orden nueva con lo que le faltó recibir a una orden parcial (no crea nada; 409 si no está parcial).");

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

        // COMPATIBILIDAD_WEB_OC: rutas retiradas que la web anterior todavía llama; se retiran en los slices web S13-S15.
        grupo.MapPost("/{id:int}/enviar", async (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            Results.Ok(await servicio.EnviarAsync(id, ct)))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("COMPATIBILIDAD_WEB_OC: no-op idempotente, la orden ya nace enviada (409 si ya no está pendiente).");

        grupo.MapPost("/{id:int}/cerrar", async (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
        {
            await servicio.CerrarRetiradoAsync(id, ct);
            return Results.NoContent();
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("COMPATIBILIDAD_WEB_OC: el cierre manual se retiró, siempre 409 cierre_manual_retirado.");

        return app;
    }

    // COMPATIBILIDAD_WEB_OC: el filtro de estado acepta los nombres legados de la web anterior además de los nuevos; se retira
    // en los slices web S13-S15.
    private static async Task<PaginaDeOrdenesDeCompra> ListarConCompatibilidadAsync(
        ServicioDeOrdenesDeCompra servicio, int? idProveedor, int? idPuntoVenta, string? estado, DateTimeOffset? desde,
        DateTimeOffset? hasta, int pagina, int tamanio, string? orden, string? direccion, CancellationToken ct)
    {
        EstadoOrdenCompra? filtro = null;
        if (!string.IsNullOrWhiteSpace(estado))
        {
            if (!CompatibilidadWebOrdenDeCompra.TryInterpretarEstado(estado, out var interpretado, out var esBorrador))
            {
                throw new ErrorDominio("estado_invalido", $"El estado '{estado}' no es válido.", 400);
            }

            if (esBorrador)
            {
                return new PaginaDeOrdenesDeCompra([], 0, Math.Max(pagina, 1), Math.Clamp(tamanio, 1, 200));
            }

            filtro = interpretado;
        }

        return await servicio.ListarAsync(idProveedor, idPuntoVenta, filtro, desde, hasta, pagina, tamanio, orden, direccion, ct);
    }
}
