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

        grupo.MapGet("/calendario", (
            ServicioDeOrdenesDeCompra servicio, DateOnly? fecha, int? idPuntoVenta, CancellationToken ct) =>
            servicio.ObtenerCalendarioAsync(fecha, idPuntoVenta, ct))
        .WithSummary(
            "Semana (lunes a domingo) de pedidos y entregas de fecha (yyyy-MM-dd, omitida: hoy). Por día: pedidos de los " +
            "proveedores activos de días fijos (hechos si hay una orden no anulada del proveedor con esa fecha de entrega), " +
            "órdenes pendientes o parciales esperadas y lo que hay que pagar por las pendientes; además los proveedores " +
            "activos de cualquier día. idPuntoVenta limita las órdenes, fija la zona de hoy y la empresa de los proveedores " +
            "(404 si no existe). Los importes son null para quien no ve costos; 400 fecha_invalida fuera de 2000..2100.");

        grupo.MapGet("/calendario/por-hacer-hoy", (
            ServicioDeOrdenesDeCompra servicio, int? idPuntoVenta, CancellationToken ct) =>
            servicio.ContarPedidosPorHacerHoyAsync(idPuntoVenta, ct))
        .WithSummary(
            "Cantidad de proveedores de días fijos con pedido hoy y sin orden (con varias entregas el pedido está hecho " +
            "apenas una tiene orden; los de cualquier día no cuentan), con el mismo alcance que /calendario.");

        grupo.MapPost("/calendario/sin-pedido", async (
            ServicioDeOrdenesDeCompra servicio, SolicitudDeSinPedido solicitud, CancellationToken ct) =>
        {
            var marca = await servicio.MarcarSinPedidoAsync(solicitud, ct);
            return marca.Repetido ? Results.Ok(marca) : Results.Created("/api/ordenes-compra/calendario", marca);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Marca el día de pedido (fecha, yyyy-MM-dd) de un proveedor activo como sin pedido en un punto de venta: deja de contar como pendiente " +
            "y cubre todas sus entregas de ese día; una orden del proveedor para ese día gana. Idempotente: un día ya marcado " +
            "devuelve la marca con 200 y repetido = true. 404 si el proveedor o el punto de venta no existen, 409 proveedor_inactivo, 400 " +
            "fecha_invalida fuera de 2000..2100.");

        grupo.MapDelete("/calendario/sin-pedido", async (
            ServicioDeOrdenesDeCompra servicio, int idProveedor, int idPuntoVenta, DateOnly fecha, CancellationToken ct) =>
        {
            await servicio.DesmarcarSinPedidoAsync(idProveedor, idPuntoVenta, fecha, ct);
            return Results.NoContent();
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary("Quita la marca sin pedido de un día del proveedor en el punto de venta; 404 si ese día no está marcado.");

        grupo.MapGet("/{id:int}", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerDetalleAsync(id, ct))
        .WithSummary("Detalle de una orden de compra: header + items + cobertura por artículo + desvío de precio.");

        grupo.MapGet("/{id:int}/compras", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerComprasLigadasAsync(id, ct))
        .WithSummary("Compras ligadas a la orden, de cualquier estado: id, número, fechas, estado y total.");

        grupo.MapGet("/{id:int}/compras-vinculables", (ServicioDeOrdenesDeCompra servicio, int id, CancellationToken ct) =>
            servicio.ObtenerComprasVinculablesAsync(id, ct))
        .WithSummary(
            "Compras que se pueden ligar a la orden: del mismo proveedor y punto de venta, sin orden ligada, ni anuladas ni " +
            "notas de crédito, de la más reciente a la más vieja por fecha del comprobante (los borradores sin fecha al " +
            "final). Cada una trae id, numeroExterno, tipoComprobante, fechaComprobante, estado y total (null para quien no " +
            "ve costos). 404 si la orden no existe.");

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

        grupo.MapPost("/{id:int}/vincular-compras", async (
            ServicioDeCompras servicioDeCompras, int id, SolicitudDeVinculacionDeCompras solicitud, CancellationToken ct) =>
        {
            var vinculada = await servicioDeCompras.VincularComprasAsync(id, solicitud.IdsCompra, ct);
            return Results.Ok(vinculada);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Liga la orden a varias compras ya cargadas (borrador o confirmada) del mismo proveedor y punto de venta, sin " +
            "orden ligada, todas o ninguna; la orden admite compras en cualquier estado salvo anulada. Devuelve idOrdenCompra, " +
            "idsCompra (ascendentes) y el estado en que quedó la orden (las confirmadas la proyectan). 404 si la orden o " +
            "alguna compra no existen; 409 compra_anulada, compra_ya_vinculada u orden_compra_anulada; 400 " +
            "compras_requeridas, nota_de_credito_sin_orden_de_compra, proveedor_no_coincide_con_la_orden o " +
            "punto_de_venta_no_coincide_con_la_orden.");

        grupo.MapPost("/{id:int}/desvincular-compra", async (
            ServicioDeCompras servicioDeCompras, int id, SolicitudDeDesvinculacionDeCompra solicitud, CancellationToken ct) =>
        {
            var desvinculada = await servicioDeCompras.DesvincularCompraAsync(id, solicitud.IdCompra, ct);
            return Results.Ok(desvinculada);
        })
        .RequireAuthorization(Politicas.GestionDeCatalogo)
        .WithSummary(
            "Suelta de la orden una compra ligada (borrador o confirmada), sin cambiar su stock, su cuenta ni sus pagos. Devuelve " +
            "idOrdenCompra, idCompra y el estado en que quedó la orden. 404 si la orden o la compra no existen; 409 " +
            "compra_no_vinculada (no está ligada a esta orden) o compra_anulada.");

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
