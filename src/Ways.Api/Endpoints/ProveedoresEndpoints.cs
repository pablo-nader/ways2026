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
            string? diaPedido,
            int? idEmpresa,
            int? idPuntoVenta,
            string? orden,
            string? direccion,
            CancellationToken ct) =>
            servicio.ListarAsync(
                busqueda,
                incluirEliminados ?? false,
                pagina ?? 1,
                tamanio ?? 25,
                cuit,
                new FiltrosDeProveedores(razonSocial, cuitContiene, telefono, email, margenDesde, margenHasta, activo, saldo, diaPedido),
                orden,
                direccion,
                idEmpresa,
                idPuntoVenta,
                ct))
        .WithSummary(
            "Lista proveedores con búsqueda y paginado. cuit filtra por igualdad exacta comparando solo " +
            "dígitos (con o sin guiones y espacios) y se combina con los demás filtros; si no tiene 11 " +
            "dígitos responde 400 cuit_invalido. Filtros por columna: razonSocial (también mira el nombre de " +
            "fantasía), cuitContiene, telefono y email contienen el texto; margenDesde y margenHasta son un rango " +
            "inclusivo; activo es exacto; saldo es debo, a_favor o en_cero (otro valor responde 400 saldo_invalido). " +
            "diaPedido (hoy o un día ISO del 1, lunes, al 7, domingo; otro valor responde 400 dia_pedido_invalido) deja " +
            "los proveedores a los que se les puede pedir ese día: los de cualquier día y los que lo tienen cargado. " +
            "hoy se resuelve en la zona horaria de la empresa: idPuntoVenta (que fija su empresa), si no idEmpresa, " +
            "si no la zona por defecto. Cada proveedor trae pedidos { cualquierDia, demoraDias, dias[{ diaPedido, " +
            "diaEntrega }], seCompraPersonalmente } y enUso (true cuando algo lo referencia y su baja respondería proveedor_en_uso). " +
            "La respuesta trae totalDebo y totalAFavor sobre todas las filas filtradas. " +
            "orden (razonSocial, cuit, telefono, email, margen, estado, saldo, pedido) y direccion " +
            "(ascendente, descendente) ordenan todo el resultado antes de paginar; un valor desconocido responde " +
            "400 orden_invalido o direccion_invalida. El orden pedido va primero los de cualquier día y después por el " +
            "día de pedido más temprano de la semana, con la razón social de desempate.");

        grupo.MapGet("/opciones-de-compra", (
            ServicioDeProveedores servicio, int idEmpresa, CancellationToken ct) =>
            servicio.ListarOpcionesDeCompraAsync(idEmpresa, ct))
        .WithSummary(
            "Selector de proveedor del editor de compras: todos los proveedores vivos sin tope de filas, ordenados por la "
            + "etiqueta que se muestra (fantasía o razón social), con percibeIva/percibeIibb, preciosIncluyenIva, "
            + "tieneDatosFiscales y las alícuotas de percepción por defecto resueltas contra la empresa (vacías si el "
            + "proveedor no percibe). idEmpresa es obligatorio; una empresa inexistente es 404.");

        grupo.MapGet("/{id:int}", (ServicioDeProveedores servicio, int id, CancellationToken ct) =>
            servicio.ObtenerAsync(id, ct))
        .WithSummary("Obtiene un proveedor.");

        grupo.MapPost("/", async (
            ServicioDeProveedores servicio, AltaProveedor datos, CancellationToken ct) =>
        {
            var creado = await servicio.CrearAsync(datos, ct);
            return Results.Created($"/api/proveedores/{creado.Id}", creado);
        })
        .WithSummary(
            "Crea un proveedor. El cuit, si se provee, es único por tenant. pedidos (opcional; omitido = se pide " +
            "cualquier día, entrega a 1 día) lleva cualquierDia, demoraDias (0, 1, 2, 3, 5 o 7; omitida = 1, un 0 " +
            "explícito es entrega el mismo día) y dias " +
            "[{ diaPedido, diaEntrega }] de 1 a 7: con cualquierDia dias va vacío, sin cualquierDia trae al menos un " +
            "día y ningún par diaPedido/diaEntrega repetido (un diaPedido admite varias entregas; 400 demora_entrega_invalida, dias_pedido_no_corresponden, " +
            "dias_pedido_requeridos, dia_invalido, dia_pedido_repetido). seCompraPersonalmente (omitido = false) es un " +
            "proveedor que no entrega: se va a comprar y llega el mismo día, así que cada diaEntrega es su diaPedido y, con " +
            "cualquierDia, la demora es 0 (omitida = 0); otra cosa responde 400 entrega_en_compra_personal.");

        grupo.MapPut("/{id:int}", (
            ServicioDeProveedores servicio, int id, EdicionProveedor datos, CancellationToken ct) =>
            servicio.ActualizarAsync(id, datos, ct))
        .WithSummary(
            "Actualiza un proveedor. pedidos omitido deja los pedidos y entregas como están; con pedidos reemplaza " +
            "todo el conjunto (mismas reglas que el alta, con demoraDias omitida = 1) en la misma transacción que el " +
            "resto de los campos; seCompraPersonalmente sigue las mismas reglas que el alta.");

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
