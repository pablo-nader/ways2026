using Ways.Api.Seguridad;
using Ways.Application.Compras;

namespace Ways.Api.Endpoints;

public static class AplicacionesDeNotasDeCreditoEndpoints
{
    /// <summary>
    /// Aplicar el crédito de una nota de crédito de compra confirmada a facturas del mismo proveedor, desaplicarlo y consultarlo.
    /// Mueven la deuda con un proveedor (lo que falta pagar de cada factura), así que, igual que las aplicaciones de pago, todo
    /// el grupo es <see cref="Politicas.GestionDeCatalogo"/> (admin-only). Ninguna operación toca <c>proveedores.saldo</c> ni el
    /// libro de cuenta corriente: la nota ya bajó la deuda al confirmarse.
    /// </summary>
    public static IEndpointRouteBuilder MapearAplicacionesDeNotasDeCredito(this IEndpointRouteBuilder app)
    {
        var compras = app.MapGroup("/api/compras")
            .WithTags("Notas de crédito de compra")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        compras.MapGet("/{id:int}/aplicaciones-de-nota-de-credito", (
            ServicioDeAplicacionesDeNotasDeCredito servicio, int id, CancellationToken ct) =>
            servicio.ObtenerEstadoAsync(id, ct))
        .WithSummary(
            "Estado de una nota de crédito de compra: total, aplicado, disponible y sus aplicaciones vivas. " +
            "Una compra que no es nota de crédito responde 400 compra_no_es_nota_de_credito.");

        compras.MapPost("/{id:int}/aplicaciones-de-nota-de-credito", async (
            ServicioDeAplicacionesDeNotasDeCredito servicio, int id, SolicitudDeAplicarNotaDeCredito solicitud,
            CancellationToken ct) =>
            Results.Ok(await servicio.AplicarAsync(id, solicitud, ct)))
        .WithSummary(
            "Aplica el crédito disponible de una nota de crédito confirmada a facturas confirmadas de su proveedor. Una sola " +
            "aplicación viva por par nota-factura: aplicar de nuevo la agranda. Responde el estado de la nota.");

        compras.MapDelete("/{id:int}/aplicaciones-de-nota-de-credito/{idAplicacion:int}", async (
            ServicioDeAplicacionesDeNotasDeCredito servicio, int id, int idAplicacion, CancellationToken ct) =>
            Results.Ok(await servicio.DesaplicarAsync(id, idAplicacion, ct)))
        .WithSummary(
            "Libera una aplicación de la nota de crédito: el lugar vuelve al saldo de la factura y el crédito a la nota. " +
            "Responde el estado de la nota.");

        compras.MapGet("/{id:int}/notas-de-credito-aplicables", (
            ServicioDeAplicacionesDeNotasDeCredito servicio, int id, CancellationToken ct) =>
            servicio.ListarDisponiblesParaLaCompraAsync(id, ct))
        .WithSummary("Notas de crédito confirmadas del proveedor de la factura con crédito disponible para aplicarle.");

        compras.MapGet("/{id:int}/notas-de-credito-aplicadas", (
            ServicioDeAplicacionesDeNotasDeCredito servicio, int id, CancellationToken ct) =>
            servicio.ListarAplicadasALaCompraAsync(id, ct))
        .WithSummary("Aplicaciones vivas de notas de crédito a una factura, con el número de cada nota.");

        var proveedores = app.MapGroup("/api/proveedores")
            .WithTags("Notas de crédito de compra")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        proveedores.MapGet("/{id:int}/notas-de-credito-disponibles", (
            ServicioDeAplicacionesDeNotasDeCredito servicio, int id, CancellationToken ct) =>
            servicio.ListarDisponiblesDelProveedorAsync(id, ct))
        .WithSummary("Notas de crédito confirmadas de un proveedor con crédito disponible, aplicable a sus facturas.");

        return app;
    }
}
