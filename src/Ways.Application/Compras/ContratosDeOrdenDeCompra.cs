using System.Text.Json.Serialization;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>Una línea del cuerpo de <c>POST/PUT /api/ordenes-compra</c> (design: Interfaces/
/// Contracts) — <c>orden</c> NO viaja en la solicitud: es server-asignado 1..N dentro del
/// replace-set (mutation target #14), nunca input de cliente. <see cref="CostoUnitarioEstimado"/>
/// es intención de precio, jamás un hecho — <c>NULL</c> = no cotizado.</summary>
public sealed record LineaDeOrdenSolicitada(
    int IdArticulo,
    string Descripcion,
    decimal CantidadPedida,
    decimal? CostoUnitarioEstimado);

/// <summary>Cuerpo de <c>POST /api/ordenes-compra</c> (crea la orden ya numerada y pendiente) y de <c>PUT
/// /api/ordenes-compra/{id}</c> (replace-set completo del header + los items, solo mientras está pendiente — un PUT
/// reemplaza <see cref="Items"/> entero, nunca un CRUD incremental por item).</summary>
public sealed record SolicitudDeOrdenDeCompra(
    int IdProveedor,
    int IdPuntoVenta,
    DateOnly? FechaEsperada,
    string? Observaciones,
    IReadOnlyList<LineaDeOrdenSolicitada> Items);

/// <summary>Un item ya persistido — <see cref="Orden"/> es el valor server-asignado.</summary>
public sealed record ItemDeOrden(
    int Orden,
    int IdArticulo,
    string Descripcion,
    decimal CantidadPedida,
    decimal? CostoUnitarioEstimado);

/// <summary>Respuesta de <c>POST /api/ordenes-compra</c>, <c>PUT /api/ordenes-compra/{id}</c> y <c>POST /{id}/anular</c>:
/// header + items. El detalle con cobertura y desvío es <see cref="OrdenDeCompraDetalle"/>, de <c>GET /{id}</c>.</summary>
public sealed record OrdenDeCompraEscrita(
    int Id,
    int IdProveedor,
    int IdPuntoVenta,
    long? Numero,
    DateTimeOffset FechaEmision,
    DateOnly? FechaEsperada,
    string? Observaciones,
    [property: JsonConverter(typeof(ConversorDeEstadoLegadoDeOrdenDeCompra))] // COMPATIBILIDAD_WEB_OC: estado legado; se retira en S13-S15.
    EstadoOrdenCompra Estado,
    IReadOnlyList<ItemDeOrden> Items)
{
    /// <summary>COMPATIBILIDAD_WEB_OC: el estado nuevo, junto al <c>estado</c> con texto legado; se retira en S13-S15.</summary>
    [JsonPropertyName("estadoOc")]
    public EstadoOrdenCompra EstadoOc => Estado;
}

/// <summary>Slice 5 (design decisión 13, task 5.1): cobertura POR ARTÍCULO, nunca por línea —
/// agrupar por <c>id_articulo</c> en ambos lados (design decisión 3) hace que un desglose por
/// línea sea un número que el sistema no tiene (<c>dto-contract-honesty</c> regla 1).
/// <see cref="Pedida"/> puede ser <c>0</c>: es la forma en que un artículo recibido-pero-no-pedido
/// se vuelve visible en vez de desaparecer en silencio. <see cref="Pendiente"/> nunca es negativo
/// (<c>Math.Max(Pedida - Recibida, 0)</c>): una sobre-entrega (decisión de diseño 3, T9) no genera
/// un "pendiente negativo" — <c>CompraEditor.tsx</c> (slice 6) usa <c>Pendiente &gt; 0</c> para
/// decidir qué líneas pre-llenar. <see cref="CostoEstimado"/>/<see cref="CostoReal"/>/
/// <see cref="Desvio"/> son promedios ponderados por cantidad, <c>null</c> cuando no hay dato
/// comparable de ese lado — JAMÁS <c>0</c> (design decisión 14, spec: "no comparable, never
/// zero"). También son <c>null</c> para el vendedor, que no ve el dinero de la orden.</summary>
public sealed record CoberturaDeArticulo(
    int IdArticulo,
    decimal Pedida,
    decimal Recibida,
    decimal Pendiente,
    decimal? CostoEstimado,
    decimal? CostoReal,
    decimal? Desvio);

/// <summary>Slice 5 (design: Interfaces/Contracts, task 5.1) — <c>GET /api/ordenes-compra/{id}</c>.
/// <see cref="Estado"/> es SIEMPRE la columna proyectada por <see
/// cref="EscriturasDeOrdenDeCompra"/> (slice 3/4) — este tipo NUNCA re-deriva el estado (design
/// decisión 12). <see cref="Cobertura"/> es la derivación per-artículo (LINQ, propia de esta
/// lectura — deliberadamente SEPARADA de la derivación raw-ADO de escritura de <see
/// cref="EscriturasDeOrdenDeCompra"/>, cuya prueba de consistencia es la "projection fidelity" del
/// Testing Strategy de design.md, task 5.9 — no la reutilización de SQL: la escritura solo
/// necesita dos booleanos agregados por su propio <c>WITH</c>, mientras que esta lectura necesita
/// las filas per-artículo incluyendo recibido-no-pedido, un shape distinto). <see
/// cref="TotalEstimado"/> es el total estimado de la PORCIÓN COTIZADA, sumado a NIVEL LÍNEA
/// (<c>CostoUnitarioEstimado * CantidadPedida</c> sobre los items con costo seteado — judgment-day
/// ronda 2: jamás el promedio por-artículo de <see cref="CoberturaDeArticulo.CostoEstimado"/>
/// multiplicado por la <c>Pedida</c> total del artículo, que extrapolaría en silencio el costo de
/// una línea nunca cotizada). <see cref="TotalReal"/>/<see cref="DesvioTotal"/> SÍ agregan <see
/// cref="CoberturaDeArticulo"/> ponderando por <c>Recibida</c> (población coherente: <c>CostoReal</c>
/// y <c>Recibida</c> derivan siempre del mismo grupo de items recibidos, sin línea "recibida sin
/// costo" que las desacople), <c>null</c> cuando ningún artículo tiene el lado comparable. <see
/// cref="ComprobantesLigados"/> son TODOS los comprobantes con <c>id_orden_compra</c> = esta orden
/// (cualquier estado — informativo, design: API Surface "linked comprobante ids").</summary>
public sealed record OrdenDeCompraDetalle(
    int Id,
    int IdProveedor,
    int IdPuntoVenta,
    long? Numero,
    DateTimeOffset FechaEmision,
    DateOnly? FechaEsperada,
    string? Observaciones,
    [property: JsonConverter(typeof(ConversorDeEstadoLegadoDeOrdenDeCompra))] // COMPATIBILIDAD_WEB_OC: estado legado; se retira en S13-S15.
    EstadoOrdenCompra Estado,
    IReadOnlyList<ItemDeOrden> Items,
    IReadOnlyList<CoberturaDeArticulo> Cobertura,
    decimal? TotalEstimado,
    decimal? TotalReal,
    decimal? DesvioTotal,
    IReadOnlyList<int> ComprobantesLigados)
{
    /// <summary>COMPATIBILIDAD_WEB_OC: el estado nuevo, junto al <c>estado</c> con texto legado; se retira en S13-S15.</summary>
    [JsonPropertyName("estadoOc")]
    public EstadoOrdenCompra EstadoOc => Estado;
}

/// <summary>Slice 5 (design decisión 15, task 5.1/5.2) — <c>GET /api/ordenes-compra</c>, una fila
/// del listado. Nunca lleva <c>Cobertura</c>/desvío: esos campos son costosos de derivar (dos
/// consultas agregadas por orden) y el listado no los muestra — mismo criterio que
/// <c>CompraListada</c> frente a <c>CompraDetalle</c>.</summary>
public sealed record OrdenDeCompraListada(
    int Id,
    int IdProveedor,
    int IdPuntoVenta,
    long? Numero,
    DateTimeOffset FechaEmision,
    DateOnly? FechaEsperada,
    [property: JsonConverter(typeof(ConversorDeEstadoLegadoDeOrdenDeCompra))] // COMPATIBILIDAD_WEB_OC: estado legado; se retira en S13-S15.
    EstadoOrdenCompra Estado,
    string? NombreProveedor = null)
{
    /// <summary>COMPATIBILIDAD_WEB_OC: el estado nuevo, junto al <c>estado</c> con texto legado; se retira en S13-S15.</summary>
    [JsonPropertyName("estadoOc")]
    public EstadoOrdenCompra EstadoOc => Estado;
}

/// <summary>Slice 5 (design decisión 15, task 5.2) — mismo shape que
/// <c>PaginaDeEstadoDeCuentaDeProveedor</c>/<c>PaginaDeCompras</c>: <c>CountAsync</c> +
/// <c>Skip/Take</c> sobre el mismo <c>ConstruirQuery</c> que el <c>COUNT</c>.</summary>
public sealed record PaginaDeOrdenesDeCompra(
    IReadOnlyList<OrdenDeCompraListada> Items,
    int Total,
    int Pagina,
    int Tamanio);
