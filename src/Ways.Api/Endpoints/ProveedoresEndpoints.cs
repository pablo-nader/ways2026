using Ways.Api.Seguridad;
using Ways.Application.Compras;
using Ways.Application.Proveedores;

namespace Ways.Api.Endpoints;

public static class ProveedoresEndpoints
{
    public static IEndpointRouteBuilder MapearProveedores(this IEndpointRouteBuilder app)
    {
        var grupo = app.MapGroup("/api/proveedores")
            .WithTags("Proveedores")
            .RequireAuthorization(Politicas.GestionDeCatalogo);

        grupo.MapGet("/", (
            ServicioDeProveedores servicio,
            string? busqueda,
            bool? incluirEliminados,
            int? pagina,
            int? tamanio,
            string? cuit,
            string? razonSocial,
            string? cuitContiene,
            string? telefono,
            string? email,
            decimal? margenDesde,
            decimal? margenHasta,
            bool? activo,
            string? saldo,
            string? orden,
            string? direccion,
            CancellationToken ct) =>
            servicio.ListarAsync(
                busqueda,
                incluirEliminados ?? false,
                pagina ?? 1,
                tamanio ?? 25,
                cuit,
                new FiltrosDeProveedores(razonSocial, cuitContiene, telefono, email, margenDesde, margenHasta, activo, saldo),
                orden,
                direccion,
                ct))
        .WithSummary(
            "Lista proveedores con búsqueda y paginado. cuit filtra por igualdad exacta comparando solo " +
            "dígitos (con o sin guiones y espacios) y se combina con los demás filtros; si no tiene 11 " +
            "dígitos responde 400 cuit_invalido. Filtros por columna: razonSocial (también mira el nombre de " +
            "fantasía), cuitContiene, telefono y email contienen el texto; margenDesde y margenHasta son un rango " +
            "inclusivo; activo es exacto; saldo es debo, a_favor o en_cero (otro valor responde 400 saldo_invalido). " +
            "La respuesta trae totalDebo y totalAFavor sobre todas las filas filtradas. " +
            "orden (razonSocial, cuit, telefono, email, margen, estado, saldo) y direccion " +
            "(ascendente, descendente) ordenan todo el resultado antes de paginar; un valor desconocido responde " +
            "400 orden_invalido o direccion_invalida.");

        grupo.MapGet("/{id:int}", (ServicioDeProveedores servicio, int id, CancellationToken ct) =>
            servicio.ObtenerAsync(id, ct))
        .WithSummary("Obtiene un proveedor.");

        grupo.MapPost("/", async (
            ServicioDeProveedores servicio, AltaProveedor datos, CancellationToken ct) =>
        {
            var creado = await servicio.CrearAsync(datos, ct);
            return Results.Created($"/api/proveedores/{creado.Id}", creado);
        })
        .WithSummary("Crea un proveedor. El cuit, si se provee, es único por tenant.");

        grupo.MapPut("/{id:int}", (
            ServicioDeProveedores servicio, int id, EdicionProveedor datos, CancellationToken ct) =>
            servicio.ActualizarAsync(id, datos, ct))
        .WithSummary("Actualiza un proveedor.");

        grupo.MapDelete("/{id:int}", async (
            ServicioDeProveedores servicio, int id, CancellationToken ct) =>
        {
            await servicio.EliminarAsync(id, ct);
            return Results.NoContent();
        })
        .WithSummary("Baja lógica del proveedor.");

        // JD-A1 (judgment-day): reversión de stage-gastos-turno-carga-simple, que había movido
        // TODO el grupo (incluida la proyección completa de ProveedorListado — margen, cuit,
        // domicilio, contactos) a OperacionDePos para que el selector de proveedor del formulario
        // de pagos pudiera listar. El listado admin-only vuelve al shape anterior; el selector
        // usa la ruta mínima de abajo, mismo criterio de least-privilege que el saldo — mapeada
        // TOP-LEVEL sobre `app`, nunca sobre `grupo`: apilarla ahí compondría con
        // GestionDeCatalogo (AND) y dejaría afuera al Vendedor que el selector necesita habilitar.
        app.MapGet("/api/proveedores/opciones", (
            ServicioDeProveedores servicio, CancellationToken ct) =>
            servicio.ListarOpcionesAsync(ct))
        .WithTags("Proveedores")
        .RequireAuthorization(Politicas.OperacionDePos)
        .WithSummary("Proyección mínima (id, razón social, nombre de fantasía) de proveedores activos, para selectores fuera de la gestión de catálogo.");

        // stage-8-compras-transferencias-inventario (Slice 4, task 4.3, design: API Surface — el
        // trap de composición AND): mapeada TOP-LEVEL sobre `app`, nunca sobre `grupo` —
        // apilarla ahí compondría con GestionDeCatalogo (AND) y dejaría la lectura Admin-only,
        // contra spec: saldo-de-proveedor / Authorization And Scoping (un Vendedor tiene que
        // poder leerla). Ninguna policy nueva: OperacionDePos sola, misma puerta que el listado
        // de compras.
        app.MapGet("/api/proveedores/{id:int}/saldo", (
            ServicioDeSaldoDeProveedor servicio, int id, CancellationToken ct) =>
            servicio.ObtenerAsync(id, ct))
        .WithTags("Proveedores")
        .RequireAuthorization(Politicas.OperacionDePos)
        .WithSummary("Saldo derivado del proveedor: compras confirmadas menos pagos ligados.");

        return app;
    }
}
