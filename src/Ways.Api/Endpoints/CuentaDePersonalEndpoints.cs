using Ways.Api.Seguridad;
using Ways.Application.Pagos;
using Ways.Application.Plantel;

namespace Ways.Api.Endpoints;

public static class CuentaDePersonalEndpoints
{
    public static IEndpointRouteBuilder MapearCuentaDePersonal(this IEndpointRouteBuilder app)
    {
        // Cada ruta lleva su política: agruparlas apilaría las dos con AND.
        app.MapGet("/api/personal/{id:int}/cuenta", async (
            ServicioDeCuentaDePersonal servicio, int id, DateOnly? desde, DateOnly? hasta, bool? historico,
            int? pagina, int? tamanio, string? orden, string? direccion, CancellationToken ct) =>
            Results.Ok(await servicio.ObtenerCuentaAsync(
                id, desde, hasta, historico ?? false, pagina ?? 1, tamanio ?? 25, orden, direccion, ct)))
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.LecturaDePersonal)
        .WithSummary(
            "Estado de cuenta del personal: saldo y movimientos paginados con el saldo resultante de cada uno. " +
            "orden (fecha, tipo, horas, valorHora, importe, saldoResultante, detalle) y direccion (ascendente, " +
            "descendente) ordenan los movimientos del rango antes de paginar; sin ellos, fecha descendente; 400 si no son válidos.");

        app.MapPost("/api/personal/{id:int}/horas", async (
            ServicioDeCuentaDePersonal servicio, int id, SolicitudDeCargaDeHoras solicitud, CancellationToken ct) =>
        {
            var movimiento = await servicio.CargarHorasAsync(id, solicitud, ct);
            return Results.Created($"/api/personal/{id}/cuenta", movimiento);
        })
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.GestionDeCuentaDePersonal)
        .WithSummary("Carga horas trabajadas en un día; el valor hora se congela en el movimiento.");

        app.MapPost("/api/personal/{id:int}/ajustes", async (
            ServicioDeCuentaDePersonal servicio, int id, SolicitudDeAjusteDePersonal solicitud, CancellationToken ct) =>
        {
            var movimiento = await servicio.RegistrarAjusteAsync(id, solicitud, ct);
            return Results.Created($"/api/personal/{id}/cuenta", movimiento);
        })
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.GestionDeCuentaDePersonal)
        .WithSummary("Ajuste manual de la cuenta del personal: importe con signo y detalle obligatorio.");

        app.MapPost("/api/personal/{id:int}/pagos", async (
            ServicioDePagoDePersonal servicio, int id, SolicitudDePagoDePersonal solicitud, CancellationToken ct) =>
        {
            var movimiento = await servicio.PagarAsync(id, solicitud, ct);
            return movimiento.Repetido
                ? Results.Ok(movimiento)
                : Results.Created($"/api/personal/{id}/cuenta", movimiento);
        })
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.GestionDeCuentaDePersonal)
        .WithSummary(
            "Registra un pago al personal: descuento de la cuenta corriente del cliente vinculado y líneas de dinero, en una " +
            "sola transacción. Con claveDeIdempotencia (opcional, un GUID), repetir el pedido responde 200 con el mismo pago y " +
            "repetido = true sin escribir nada; con otra solicitud, otro empleado, la clave usada en la ruta del POS o el pago " +
            "anulado o reasignado, 409 clave_de_idempotencia_reutilizada.");

        // Solo Admin: deshace pagos y egresos de tesorería, igual que la baja administrativa de un pago.
        app.MapPost("/api/personal/{id:int}/pagos/{idMovimiento:int}/anular", async (
            ServicioDePagos servicio, int id, int idMovimiento, CancellationToken ct) =>
            Results.Ok(await servicio.AnularPagoDePersonalAsync(id, idMovimiento, ct)))
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Anula un pago al personal: un ajuste por el total en el libro, la baja de sus pagos (con el recálculo del " +
            "arqueo y el ajuste de tesorería que corresponda) y la devolución del descuento al cliente vinculado. " +
            "Responde el ajuste de la anulación; 409 movimiento_no_es_pago o pago_personal_ya_anulado.");

        // Superficie del POS, aparte a propósito: el cajero (Vendedor) no tiene GestionDeCuentaDePersonal ni
        // LecturaDePersonal. Solo ve id y nombre y solo paga del cajón del turno, sin descontar cuenta corriente.
        app.MapGet("/api/pos/personal/opciones", (ServicioDePersonal servicio, CancellationToken ct) =>
            servicio.ListarOpcionesAsync(ct))
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.OperacionDePos)
        .WithSummary("Proyección mínima (id y nombre) del personal vivo, para el selector de sueldos del POS.");

        app.MapPost("/api/pos/personal/{id:int}/pagos", async (
            ServicioDePagoDePersonal servicio, int id, SolicitudDePagoDePersonal solicitud, CancellationToken ct) =>
        {
            var recibo = await servicio.PagarDesdeElPosAsync(id, solicitud, ct);
            return recibo.Repetido
                ? Results.Ok(recibo)
                : Results.Created($"/api/pos/personal/{id}/pagos/{recibo.IdMovimiento}", recibo);
        })
        .WithTags("CuentaDePersonal")
        .RequireAuthorization(Politicas.OperacionDePos)
        .WithSummary(
            "Pago de personal desde el POS: solo del cajón del turno abierto (origenFondos CajaTurno) y sin descuento de " +
            "cuenta corriente; cualquier otro origen o descuento responde 403 prohibido. La fecha es siempre hoy en la zona " +
            "del punto de venta: se puede omitir y una fecha distinta responde 400 fecha_no_es_hoy. Responde id, fecha e " +
            "importe del movimiento, nunca el saldo del empleado. Con claveDeIdempotencia (opcional, un GUID), repetir el pedido " +
            "responde 200 con el mismo recibo y repetido = true sin escribir nada; con otra solicitud, otro empleado, la clave " +
            "usada en la otra ruta o el pago anulado o reasignado, 409 clave_de_idempotencia_reutilizada.");

        return app;
    }
}
