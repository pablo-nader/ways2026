using Ways.Api.Seguridad;
using Ways.Application.Pagos;
using Ways.Domain.Pagos;

namespace Ways.Api.Endpoints;

public static class PagosEndpoints
{
    public static IEndpointRouteBuilder MapearPagos(this IEndpointRouteBuilder app)
    {
        MapearPagosConLineas(app);

        return app;
    }

    /// <summary>Rutas de pagos con líneas por medio. Los listados reutilizan <see cref="PagoListado"/> y
    /// <see cref="PagoDeAdministracionListado"/>, que traen <c>lineas</c> y conservan además el <c>idMedioPago</c> de
    /// compatibilidad del primer ítem (el bundle 0.16.0 del POS todavía lo lee; E2-L2 lo quita).
    /// El alta del POS no apila <c>GestionDeCatalogo</c> (un Vendedor tiene que poder registrar y corregir los pagos de su
    /// turno); la administración y todo lo que mueve la deuda con un proveedor sí.</summary>
    private static void MapearPagosConLineas(IEndpointRouteBuilder app)
    {
        var grupo = app.MapGroup("/api/pagos")
            .WithTags("Pagos")
            .RequireAuthorization(Politicas.OperacionDePos);

        grupo.MapPost("/", async (ServicioDePagos servicio, SolicitudDePagoConLineas solicitud, CancellationToken ct) =>
        {
            var pago = await servicio.RegistrarAsync(solicitud.AComando(), ct);
            return Results.Created($"/api/pagos/{pago.Id}", await servicio.ConLineasAsync(pago, ct));
        })
        .WithSummary("Registra un pago con líneas por medio contra el turno abierto del punto de venta.");

        grupo.MapGet("/", (
            ServicioDePagos servicio,
            int? idPuntoVenta,
            DateTimeOffset? desde,
            DateTimeOffset? hasta,
            int? pagina,
            int? tamanio,
            CancellationToken ct) =>
            servicio.ListarAsync(idPuntoVenta, desde, hasta, pagina ?? 1, tamanio ?? 25, ct))
        .WithSummary("Historial de pagos con sus líneas por medio, paginado.");

        grupo.MapGet("/{id:int}", (ServicioDePagos servicio, int id, CancellationToken ct) =>
            servicio.ObtenerAsync(id, ct))
        .WithSummary("Detalle de un pago con sus líneas por medio (el Location del alta).");

        grupo.MapPut("/{id:int}", async (
            ServicioDePagos servicio, int id, SolicitudDeEdicionDePagoConLineas solicitud, CancellationToken ct) =>
        {
            var pago = await servicio.EditarAsync(id, solicitud.AComando(), ct);
            return Results.Ok(await servicio.ConLineasAsync(pago, ct));
        })
        .WithSummary("Edita un pago de un turno que sigue abierto, reemplazando sus líneas por medio.");

        grupo.MapPost("/{id:int}/vincular-compra", async (
            ServicioDePagos servicio, int id, SolicitudDeVincularCompra solicitud, CancellationToken ct) =>
        {
            var pago = await servicio.VincularCompraAsync(id, solicitud, ct);
            return Results.Ok(await servicio.ConLineasAsync(pago, ct));
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Vincula (o convierte a proveedor) un pago existente a una compra confirmada.");

        // E3-S3: aplicar lo disponible de un pago a compras, y desaplicar. Mueven la deuda con un proveedor: apilan
        // GestionDeCatalogo igual que la vinculación.
        grupo.MapPost("/{id:int}/aplicaciones", (
            ServicioDePagos servicio, int id, SolicitudDeAplicarPago solicitud, CancellationToken ct) =>
            servicio.AplicarAsync(id, solicitud, ct))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Aplica el disponible de un pago a compras de un mismo proveedor. Un pago sin proveedor adopta el de las compras.");

        grupo.MapPut("/{id:int}/aplicaciones/{idAplicacion:int}", (
            ServicioDePagos servicio, int id, int idAplicacion, SolicitudDeActualizarAplicacion solicitud,
            CancellationToken ct) =>
            servicio.ActualizarAplicacionAsync(id, idAplicacion, solicitud, ct))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Cambia el importe de una aplicación de un pago a una compra: sube con lo que le sobra al pago o baja devolviéndolo. " +
            "Lo pedido de más que el lugar de la compra se absorbe como redondeo del pago si, sumado a lo que el pago ya absorbió, entra en la tolerancia (por pago). " +
            "Un pedido sin cambios en un pago conciliado también responde 409 periodo_conciliado.");

        grupo.MapDelete("/{id:int}/aplicaciones/{idAplicacion:int}", async (
            ServicioDePagos servicio, int id, int idAplicacion, CancellationToken ct) =>
        {
            await servicio.DesaplicarAsync(id, idAplicacion, ct);
            return Results.NoContent();
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Libera una aplicación de un pago a una compra; el proveedor adoptado se conserva.");

        // E4: cerrar en cero lo que queda disponible de un pago, dentro de la tolerancia de redondeo. Mueve la deuda con un
        // proveedor: apila GestionDeCatalogo.
        grupo.MapPost("/{id:int}/ajuste-de-redondeo", (ServicioDePagos servicio, int id, CancellationToken ct) =>
            servicio.AjustarRedondeoDePagoAsync(id, ct))
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Absorbe con un redondeo lo que queda disponible de un pago de proveedor si no supera la tolerancia de redondeo. " +
            "Un pago de un período conciliado responde 409 periodo_conciliado.");

        var comprasAplicables = app.MapGroup("/api/compras")
            .WithTags("Pagos")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        comprasAplicables.MapGet("/{id:int}/pagos-aplicables", (ServicioDePagos servicio, int id, CancellationToken ct) =>
            servicio.ListarPagosAplicablesDeLaCompraAsync(id, ct))
        .WithSummary("Pagos con disponible que se pueden aplicar a la compra (de su proveedor, o sin proveedor).");

        comprasAplicables.MapGet("/{id:int}/pagos", (ServicioDePagos servicio, int id, CancellationToken ct) =>
            servicio.ListarPagosAplicadosDeLaCompraAsync(id, ct))
        .WithSummary(
            "Pagos aplicados a la compra (con medios, origen y si están conciliados), con su total, pagado y saldo pendiente.");

        var proveedoresDisponibles = app.MapGroup("/api/proveedores")
            .WithTags("Pagos")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        proveedoresDisponibles.MapGet("/{id:int}/pagos-disponibles", (
            ServicioDePagos servicio, int id, CancellationToken ct) =>
            servicio.ListarPagosDisponiblesDelProveedorAsync(id, ct))
        .WithSummary("Pagos de un proveedor con disponible, el crédito a favor aplicable a sus compras.");

        grupo.MapPost("/de-compra/{idCompra:int}", async (
            ServicioDePagos servicio, int idCompra, SolicitudDePagoDeCompraConLineas solicitud, CancellationToken ct) =>
        {
            var resultado = await servicio.PagarCompraConAplicacionesAsync(idCompra, solicitud.AComando(), ct);
            var cuerpo = new ResultadoDePagoDeCompraConLineas(
                resultado.Pago is null ? null : await servicio.ConLineasAsync(resultado.Pago, ct),
                resultado.Pagado, resultado.SaldoPendiente, resultado.Aplicaciones, resultado.DisponibleDelPago,
                resultado.Redondeo, resultado.NotasDeCredito);
            return resultado.Pago is null
                ? Results.Ok(cuerpo)
                : Results.Created($"/api/pagos/administracion/{resultado.Pago.Id}", cuerpo);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Paga una compra confirmada con líneas por medio, con pagos existentes a aplicar o con ambos. " +
            "Lo que el pago nuevo paga de más que el saldo queda a favor como disponible del propio pago, salvo que se " +
            "pida cerrarEnCero y la diferencia entre en la tolerancia de redondeo.");

        var administracion = app.MapGroup("/api/pagos/administracion")
            .WithTags("Pagos")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        administracion.MapPost("/", async (
            ServicioDePagos servicio, SolicitudDePagoDeAdministracionConLineas solicitud, CancellationToken ct) =>
        {
            var pago = await servicio.RegistrarDeAdministracionAsync(solicitud.AComando(), ct);
            var conLineas = await servicio.ConLineasAsync(pago, ct);
            var estado = await servicio.ObtenerDeAdministracionAsync(pago.Id, ct);
            var redondeo = await servicio.RedondeoAbsorbidoDelPagoAsync(pago.Id, ct);
            var cuerpo = conLineas with
            {
                Aplicaciones = estado.Aplicaciones, Disponible = estado.Disponible, RedondeoAbsorbido = redondeo, Repetido = pago.Repetido
            };
            return pago.Repetido ? Results.Ok(cuerpo) : Results.Created($"/api/pagos/administracion/{pago.Id}", cuerpo);
        })
        .WithSummary(
            "Registra un pago administrativo con líneas por medio, sin turno, pagado de la tesorería. Con aplicaciones " +
            "(solo categoría proveedor) las aplica a compras en la misma transacción y devuelve lo que queda sin aplicar. Lo pedido de más " +
            "que el saldo de una compra se aplica hasta el saldo y el resto se absorbe como redondeo del pago si lo absorbido en total entra en la tolerancia (por pago) " +
            "(redondeoAbsorbido); pasada la tolerancia es 409 aplicacion_excede_saldo. Con claveDeIdempotencia (opcional, un GUID), repetir " +
            "el mismo pedido devuelve 200 con el pago ya creado (repetido: true) sin escribir nada; la misma clave con otro pedido, o de un " +
            "pago eliminado, es 409 clave_de_idempotencia_reutilizada.");

        administracion.MapPut("/{id:int}", async (
            ServicioDePagos servicio, int id, SolicitudDeEdicionDePagoConLineas solicitud, CancellationToken ct) =>
            Results.Ok(await servicio.EditarDeAdministracionAsync(id, solicitud.AComando(), ct)))
        .WithSummary("Edita cualquier pago reemplazando sus líneas; recalcula el arqueo si es de un turno cerrado.");

        administracion.MapDelete("/{id:int}", async (ServicioDePagos servicio, int id, CancellationToken ct) =>
        {
            await servicio.EliminarDeAdministracionAsync(id, ct);
            return Results.NoContent();
        })
        .WithSummary("Da de baja cualquier pago, revirtiendo sus efectos; recalcula el arqueo si es de un turno cerrado.");

        administracion.MapPost("/{id:int}/reasignar-personal", async (
            ServicioDePagos servicio, int id, SolicitudDeReasignacionDePago? solicitud, CancellationToken ct) =>
            Results.Ok(await servicio.ReasignarPersonalAsync(id, solicitud, ct)))
        .WithSummary(
            "Mueve un pago de sueldo al libro de otro empleado y corrige los saldos resultantes de los dos libros; " +
            "rechaza los pagos con descuento de cuenta corriente.");

        administracion.MapPut("/{id:int}/lineas-de-personal", async (
            ServicioDePagos servicio, int id, SolicitudDeLineasDePagoDePersonal? solicitud, CancellationToken ct) =>
            Results.Ok(await servicio.EditarLineasDePagoDePersonalAsync(id, solicitud, ct)))
        .WithSummary(
            "Corrige las líneas de dinero (medio y reparto) del pago de un asiento del personal sin cambiar su total; " +
            "recalcula el arqueo si es de un turno cerrado. Un pago común responde 409 pago_sin_movimiento_de_personal y " +
            "unas líneas que no suman el importe del pago, 400 importe_distinto_del_pago.");

        administracion.MapGet("/{id:int}",(ServicioDePagos servicio, int id, CancellationToken ct) =>
            servicio.ObtenerDeAdministracionAsync(id, ct))
        .WithSummary("Detalle de un pago de gestión con sus líneas.");

        administracion.MapGet("/", (
            ServicioDePagos servicio,
            int? idEmpresa,
            int? idPuntoVenta,
            DateTimeOffset? desde,
            DateTimeOffset? hasta,
            CategoriaPago? categoria,
            OrigenFondosPago? origenFondos,
            int? idProveedor,
            int? idPersonal,
            int? idMedioPago,
            string? concepto,
            int? pagina,
            int? tamanio,
            string? orden,
            string? direccion,
            CancellationToken ct) =>
            servicio.ListarDeAdministracionAsync(
                new FiltrosDePagosDeAdministracion(
                    idEmpresa, idPuntoVenta, desde, hasta, categoria, origenFondos, idProveedor, idPersonal, idMedioPago,
                    concepto),
                pagina ?? 1, tamanio ?? 25, orden, direccion, ct))
        .WithSummary(
            "Historial de gestión de pagos, con filtros amplios, nombres resueltos, líneas por medio y resumen de aplicaciones. " +
            "idProveedor e idPersonal (el empleado de un pago de personal) filtran por destinatario, idMedioPago por una línea " +
            "viva de ese medio y concepto por texto contenido, sin distinguir mayúsculas. orden (fecha, destinatario, categoria, " +
            "concepto, medio, origen, puntoVenta, importe, sinAplicar) y direccion (ascendente, descendente) ordenan todo el " +
            "conjunto filtrado antes de paginar (sin orden: fecha descendente); 400 si no son válidos. totalImporte y " +
            "totalSinAplicar suman todo el conjunto filtrado, no la página; sinAplicar es el disponible de cada pago de proveedor.");
    }
}
