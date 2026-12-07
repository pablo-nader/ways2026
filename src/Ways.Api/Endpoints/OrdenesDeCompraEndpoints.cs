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
            int? idLoteRecurrente,
            CancellationToken ct) =>
            servicio.ListarAsync(
                idProveedor, idPuntoVenta, InterpretarEstado(estado), desde, hasta, pagina ?? 1, tamanio ?? 25, orden, direccion,
                idLoteRecurrente, ct))
        .WithSummary(
            "Lista órdenes de compra con filtros y paginado, con total estimado, sin recibir, atraso y compras ligadas por " +
            "fila y un pie de totales sobre todo el conjunto filtrado. orden (numero, proveedor, puntoVenta, estado, " +
            "fechaEmision, fechaEsperada, totalEstimado, sinRecibir) y direccion (ascendente, descendente) ordenan todo el " +
            "conjunto filtrado antes de paginar; 400 si no son válidos, o si el rol no ve costos y pide un importe. idLoteRecurrente " +
            "filtra las órdenes de un lote recurrente; cada fila trae idLoteRecurrente y el resumen del lote (lote).");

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

        grupo.MapPost("/recurrentes", async (
            ServicioDeOrdenesDeCompra servicio, SolicitudDeLoteRecurrente solicitud, CancellationToken ct) =>
        {
            var creado = await servicio.CrearLoteRecurrenteAsync(solicitud, ct);
            return creado.Repetido
                ? Results.Ok(creado)
                : Results.Created($"/api/ordenes-compra?idLoteRecurrente={creado.IdLote}", creado);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Crea un lote de órdenes recurrentes: una orden de compra pendiente y numerada por cada día de la semana elegido " +
            "(dias: 1 lunes a 7 domingo) entre desde y hasta, con la misma lista de líneas; todas o ninguna. Máximo 120 órdenes. " +
            "Idempotente: claveDeIdempotencia (GUID del cliente, obligatoria) repetida con la misma solicitud devuelve el lote ya " +
            "creado con 200 y repetido = true; con otra solicitud, 409 clave_de_idempotencia_reutilizada.");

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

    /// <summary>Solo los cuatro estados vigentes, por nombre y sin distinguir mayúsculas; cualquier otro texto (también un
    /// número o un nombre retirado) es 400 <c>estado_invalido</c>.</summary>
    private static EstadoOrdenCompra? InterpretarEstado(string? estado)
    {
        if (string.IsNullOrWhiteSpace(estado))
        {
            return null;
        }

        var limpio = estado.Trim();
        var nombre = Enum.GetNames<EstadoOrdenCompra>().FirstOrDefault(n => n.Equals(limpio, StringComparison.OrdinalIgnoreCase));
        return nombre is null
            ? throw new ErrorDominio("estado_invalido", $"El estado '{estado}' no es válido.", 400)
            : Enum.Parse<EstadoOrdenCompra>(nombre);
    }
}
