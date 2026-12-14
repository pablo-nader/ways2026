using System.Text.Json.Serialization;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>Una línea del cuerpo de <c>POST/PUT /api/ordenes-compra</c> (design: Interfaces/
/// Contracts) — <c>orden</c> NO viaja en la solicitud: es server-asignado 1..N dentro del
/// replace-set (mutation target #14), nunca input de cliente. <see cref="CostoUnitarioEstimado"/>
/// es intención de precio, jamás un hecho — <c>NULL</c> = no cotizado, y va SIN IVA y antes del descuento.
///
/// <see cref="IdArticulo"/> nulo es una línea por concepto (descripción libre, sin stock ni cobertura): exige
/// <see cref="IdAlicuotaIva"/> y no admite bultos. <see cref="CantidadPedida"/> son las UNIDADES SUELTAS, como <c>unidades</c> en
/// una compra: la cantidad total pedida es <c>CantidadPedida + Bultos × UnidadesPorBulto</c> y es lo que devuelven las
/// respuestas en <see cref="ItemDeOrden.CantidadPedida"/>. Puede ser <c>0</c> si los bultos aportan la cantidad.
/// <see cref="DescuentoPorcentaje"/> (0 a 100, por defecto 0) rebaja el bruto de la línea. <see cref="IdAlicuotaIva"/>
/// omitido toma la alícuota del artículo. <see cref="CostoEstimadoCargado"/> solo se usa en el <c>PUT</c> de una orden de un lote
/// recurrente: es el <c>costoUnitarioEstimado</c> que el cliente leyó de esa línea (el valor que devuelven las respuestas, para
/// reenviarlo tal cual). La línea cambió de costo si <see cref="CostoUnitarioEstimado"/> difiere de él; si no cambió conserva el
/// costo guardado, así que una actualización automática ocurrida entre la lectura y el guardado no se revierte. Ausente, la línea
/// se compara con el costo guardado.</summary>
public sealed record LineaDeOrdenSolicitada(
    int? IdArticulo,
    string Descripcion,
    decimal CantidadPedida,
    decimal? CostoUnitarioEstimado,
    decimal? Bultos = null,
    decimal? UnidadesPorBulto = null,
    decimal? DescuentoPorcentaje = null,
    int? IdAlicuotaIva = null,
    decimal? CostoEstimadoCargado = null);

/// <summary>Cuerpo de <c>POST /api/ordenes-compra</c> (crea la orden ya numerada y pendiente) y de <c>PUT
/// /api/ordenes-compra/{id}</c> (replace-set completo del header + los items, solo mientras está pendiente — un PUT
/// reemplaza <see cref="Items"/> entero, nunca un CRUD incremental por item). <see cref="Alcance"/> solo existe en el <c>PUT</c> de
/// una orden que pertenece a un lote recurrente, donde es obligatorio; en cualquier otro caso se rechaza (400
/// <c>alcance_no_aplica</c>) en vez de ignorarse. Viaja como texto (el nombre de <see cref="AlcanceDeEdicionDeOrden"/>, sin
/// distinguir mayúsculas) y el servicio lo interpreta: un valor que no es ninguno de los dos, o vacío, es 400
/// <c>alcance_invalido</c>; un enumerado en el binding lo habría rechazado antes, con el genérico <c>cuerpo_invalido</c>.
/// <see cref="FechaPedido"/> es el día de pedido del calendario de proveedores desde el que se crea la orden: el calendario la da
/// por hecha ese día aunque <see cref="FechaEsperada"/> se mueva. Entre 2000 y 2100 (400 <c>fecha_pedido_invalida</c>); no se
/// comprueba contra las reglas del proveedor. En el <c>PUT</c>, una fecha enviada reemplaza a la guardada; omitida se conserva,
/// salvo que cambie el proveedor, caso en que se limpia.</summary>
public sealed record SolicitudDeOrdenDeCompra(
    int IdProveedor,
    int IdPuntoVenta,
    DateOnly? FechaEsperada,
    string? Observaciones,
    IReadOnlyList<LineaDeOrdenSolicitada> Items,
    [property: JsonConverter(typeof(AlcanceComoTextoConverter))]
    string? Alcance = null,
    DateOnly? FechaPedido = null);

/// <summary>Lee el alcance como texto aunque el cliente mande un número (o un booleano): el servicio lo rechaza con
/// <c>alcance_invalido</c> en vez de que el binding falle con el error genérico.</summary>
public sealed class AlcanceComoTextoConverter : JsonConverter<string?>
{
    public override string? Read(ref System.Text.Json.Utf8JsonReader reader, Type typeToConvert, System.Text.Json.JsonSerializerOptions options) =>
        reader.TokenType switch
        {
            System.Text.Json.JsonTokenType.Null => null,
            System.Text.Json.JsonTokenType.String => reader.GetString(),
            System.Text.Json.JsonTokenType.Number => System.Text.Encoding.UTF8.GetString(reader.ValueSpan),
            System.Text.Json.JsonTokenType.True => "true",
            System.Text.Json.JsonTokenType.False => "false",
            _ => throw new System.Text.Json.JsonException("El alcance tiene que ser un texto.")
        };

    public override void Write(System.Text.Json.Utf8JsonWriter writer, string? value, System.Text.Json.JsonSerializerOptions options)
    {
        if (value is null)
        {
            writer.WriteNullValue();
        }
        else
        {
            writer.WriteStringValue(value);
        }
    }

    public override bool HandleNull => true;
}

/// <summary>A qué órdenes de su lote recurrente alcanza la edición de una de ellas. <see cref="SoloEsta"/> edita solo esa orden y
/// marca como manuales las líneas cuyo costo estimado cambió, para que dejen de seguir al costo del artículo.
/// <see cref="TodasLasPendientesDelLote"/> aplica las mismas líneas y observaciones a toda orden pendiente del lote; proveedor,
/// punto de venta y fecha esperada son de cada orden y no se propagan. Las órdenes del lote que ya no están pendientes no se tocan.</summary>
public enum AlcanceDeEdicionDeOrden
{
    SoloEsta,
    TodasLasPendientesDelLote
}

/// <summary>Una orden del lote que una edición con alcance <see cref="AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote"/> no
/// tocó porque ya no está pendiente.</summary>
public sealed record OrdenOmitidaDeLote(
    int Id,
    long? Numero,
    [property: JsonPropertyName("estadoOc")]
    EstadoOrdenCompra Estado);

/// <summary>Lo que alcanzó una edición con alcance <see cref="AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote"/>: las órdenes
/// actualizadas (la editada incluida, por id ascendente) y las que se omitieron por no estar pendientes.</summary>
public sealed record PropagacionDeLote(IReadOnlyList<int> Actualizadas, IReadOnlyList<OrdenOmitidaDeLote> Omitidas);

/// <summary>Un item ya persistido — <see cref="Orden"/> es el valor server-asignado. <see cref="CantidadPedida"/> es el total
/// en unidades; <see cref="Unidades"/> las sueltas (la <c>cantidadPedida</c> de la solicitud). <see cref="Total"/> es el neto
/// sin IVA después del descuento y <see cref="TotalConIva"/> el mismo con el IVA de la alícuota; ambos son <c>null</c> en una
/// línea sin cotizar. Los importes y el descuento van <c>null</c> para quien no ve costos. <see cref="CostoUnitarioEstimado"/> es el
/// valor que el cliente reenvía como <see cref="LineaDeOrdenSolicitada.CostoEstimadoCargado"/> al editar una orden de un lote.
/// <see cref="CodigoProveedor"/> es el código con el que el proveedor de la orden identifica el artículo de la línea; solo lo completa
/// el detalle (<c>GET /{id}</c>) y es <c>null</c> sin artículo, sin código vivo o en las respuestas de escritura.</summary>
public sealed record ItemDeOrden(
    int Orden,
    int? IdArticulo,
    string Descripcion,
    decimal CantidadPedida,
    decimal? CostoUnitarioEstimado,
    decimal Unidades = 0m,
    decimal? Bultos = null,
    decimal? UnidadesPorBulto = null,
    decimal? DescuentoPorcentaje = null,
    int IdAlicuotaIva = 0,
    decimal PorcentajeIva = 0m,
    decimal? Total = null,
    decimal? TotalConIva = null,
    bool CostoEstimadoManual = false,
    string? CodigoProveedor = null);

/// <summary>Respuesta de <c>POST /api/ordenes-compra</c>, <c>PUT /api/ordenes-compra/{id}</c> y <c>POST /{id}/anular</c>:
/// header + items. El detalle con cobertura y desvío es <see cref="OrdenDeCompraDetalle"/>, de <c>GET /{id}</c>.
/// <see cref="Propagacion"/> solo viene en un <c>PUT</c> con alcance <see cref="AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote"/>;
/// en cualquier otra respuesta es <c>null</c>.</summary>
public sealed record OrdenDeCompraEscrita(
    int Id,
    int IdProveedor,
    int IdPuntoVenta,
    long? Numero,
    DateTimeOffset FechaEmision,
    DateOnly? FechaEsperada,
    string? Observaciones,
    [property: JsonPropertyName("estadoOc")]
    EstadoOrdenCompra Estado,
    IReadOnlyList<ItemDeOrden> Items,
    PropagacionDeLote? Propagacion = null,
    DateOnly? FechaPedido = null);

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
    [property: JsonPropertyName("estadoOc")]
    EstadoOrdenCompra Estado,
    IReadOnlyList<ItemDeOrden> Items,
    IReadOnlyList<CoberturaDeArticulo> Cobertura,
    IReadOnlyList<int> ComprobantesLigados,
    IReadOnlyList<LineaDeOrdenDetalle> Lineas,
    TotalesDeOrden Totales,
    bool Atrasada,
    int? IdLoteRecurrente = null,
    DateOnly? FechaPedido = null);

/// <summary>La recepción de UNA línea de la orden, en el orden de <see cref="ItemDeOrden.Orden"/>. Lo recibido de un artículo
/// se reparte entre sus líneas en ese orden (<c>CalculadorDeOrdenDeCompra.Cubrir</c>); una línea por concepto va toda en
/// <c>null</c>. <see cref="CostoEstimado"/> y <see cref="CostoReal"/> son costos unitarios SIN IVA y netos de descuento; el
/// real es el promedio ponderado de las compras confirmadas ligadas. <see cref="Desvio"/> es el porcentaje del real sobre el
/// estimado, <c>null</c> cuando no es comparable (nunca 0). Los costos van <c>null</c> para quien no ve costos.</summary>
public sealed record LineaDeOrdenDetalle(
    int Orden,
    int? IdArticulo,
    string Descripcion,
    decimal Pedida,
    decimal? Recibida,
    decimal? Faltante,
    decimal? CostoEstimado,
    decimal? CostoReal,
    decimal? Desvio);

/// <summary>Totales del detalle, todos CON IVA (el de la alícuota de cada línea de la orden): <see cref="TotalEstimado"/> de lo
/// pedido, <see cref="Recibido"/> de lo recibido a costo real, <see cref="Faltante"/> de lo pedido y no recibido a costo
/// estimado, y <see cref="Desvio"/> el porcentaje de lo recibido a costo real sobre esas mismas unidades a costo estimado.
/// <see cref="Faltante"/> se arma sobre el mismo <see cref="TotalEstimado"/> (pendiente: igual a él; parcial: él menos lo recibido
/// de los artículos a costo estimado, con los conceptos todavía faltando; recibida o anulada: 0), así que no hay diferencias de
/// redondeo entre ambos. <see cref="Neto"/> e <see cref="Iva"/> abren el total estimado. Cada importe es <c>null</c> cuando ninguna línea lo permite
/// calcular (sin cotizar, o nada recibido), jamás 0; las unidades faltantes no son dinero y las ve todo rol.</summary>
public sealed record TotalesDeOrden(
    decimal? Neto,
    decimal? Iva,
    decimal? TotalEstimado,
    decimal? Recibido,
    decimal? Faltante,
    decimal FaltanteUnidades,
    decimal? Desvio);

/// <summary>Una compra ligada a la orden, para "Ver compras": <c>GET /api/ordenes-compra/{id}/compras</c>. Incluye cualquier
/// estado de la compra. <see cref="Total"/> es <c>null</c> para quien no ve costos.</summary>
public sealed record CompraLigadaAOrden(
    int Id,
    string? NumeroExterno,
    DateOnly? FechaComprobante,
    DateTimeOffset? FechaRecepcion,
    EstadoCompra Estado,
    decimal? Total);

/// <summary>Cuerpo de <c>POST /api/ordenes-compra/{id}/vincular-compras</c>: las compras ya cargadas que se ligan a la orden,
/// todas o ninguna. Es el único campo y lo usa <c>ServicioDeCompras.VincularComprasAsync</c>.</summary>
public sealed record SolicitudDeVinculacionDeCompras(IReadOnlyList<int> IdsCompra);

/// <summary>Resultado de vincular compras a una orden: la orden, las compras ligadas (ids ascendentes, sin repetir) y el estado
/// que la orden quedó después de ligar (el vigente si todas eran borradores, que todavía no reciben nada; el proyectado por
/// las confirmadas si alguna lo estaba).</summary>
public sealed record ComprasVinculadasAOrden(int IdOrdenCompra, IReadOnlyList<int> IdsCompra, EstadoOrdenCompra EstadoDeLaOrden);

/// <summary>Cuerpo de <c>POST /api/ordenes-compra/{id}/desvincular-compra</c>: la compra ligada que se suelta de la orden.</summary>
public sealed record SolicitudDeDesvinculacionDeCompra(int IdCompra);

/// <summary>Resultado de soltar una compra: la orden, la compra y el estado en que quedó la orden sin ella.</summary>
public sealed record CompraDesvinculadaDeOrden(int IdOrdenCompra, int IdCompra, EstadoOrdenCompra EstadoDeLaOrden);

/// <summary>Una compra que se puede ligar a la orden, de <c>GET /api/ordenes-compra/{id}/compras-vinculables</c>: del mismo
/// proveedor y punto de venta que la orden, sin orden ligada, ni anulada ni nota de crédito. <see cref="Total"/> es
/// <c>null</c> para quien no ve costos.</summary>
public sealed record CompraVinculableAOrden(
    int Id,
    string? NumeroExterno,
    string TipoComprobante,
    DateOnly? FechaComprobante,
    EstadoCompra Estado,
    decimal? Total);

/// <summary>Una línea para "Volver a pedir faltantes": la cantidad ya viene en unidades (no en bultos) y el costo SIN IVA.</summary>
public sealed record LineaDeOrdenFaltante(
    int? IdArticulo,
    string Descripcion,
    decimal CantidadPedida,
    decimal? CostoUnitarioEstimado,
    decimal? DescuentoPorcentaje,
    int IdAlicuotaIva);

/// <summary>Precarga de una orden nueva desde una orden parcial: <c>GET /api/ordenes-compra/{id}/faltantes</c>. No crea nada;
/// la web la envía al <c>POST</c> normal. El punto de venta y el proveedor son los de la orden de origen.</summary>
public sealed record PrecargaDeOrdenFaltante(
    int IdOrdenOrigen,
    long? NumeroOrdenOrigen,
    int IdProveedor,
    int IdPuntoVenta,
    IReadOnlyList<LineaDeOrdenFaltante> Items);

/// <summary>Slice 5 (design decisión 15, task 5.1/5.2) — <c>GET /api/ordenes-compra</c>, una fila
/// del listado. Nunca lleva <c>Cobertura</c> ni líneas: eso es el detalle. <see cref="TotalEstimado"/> es el total con IVA
/// de lo pedido (<c>null</c> sin ninguna línea cotizada). <see cref="SinRecibir"/> es el importe con IVA, a costo estimado,
/// de lo pedido y todavía no recibido, sobre el mismo total que <see cref="TotalEstimado"/>: la orden entera mientras está
/// pendiente (igual a <see cref="TotalEstimado"/>, líneas por concepto incluidas), en una parcial el total estimado menos lo
/// recibido de las líneas de artículo a costo estimado (los conceptos siguen faltando), 0 en una recibida o anulada — y <see cref="SinRecibirUnidades"/> son esas mismas unidades. <see cref="Atrasada"/>: pendiente
/// con fecha esperada anterior al día de hoy en la zona del punto de venta. Los importes van <c>null</c> para quien no ve
/// costos. <see cref="IdLoteRecurrente"/> y <see cref="Lote"/> son <c>null</c> en una orden común; en una orden de un lote
/// recurrente traen el id y lo que la grilla muestra en el tooltip.</summary>
public sealed record OrdenDeCompraListada(
    int Id,
    int IdProveedor,
    int IdPuntoVenta,
    long? Numero,
    DateTimeOffset FechaEmision,
    DateOnly? FechaEsperada,
    [property: JsonPropertyName("estadoOc")]
    EstadoOrdenCompra Estado,
    string? NombreProveedor = null,
    string? NombrePuntoVenta = null,
    decimal? TotalEstimado = null,
    decimal? SinRecibir = null,
    decimal SinRecibirUnidades = 0m,
    bool Atrasada = false,
    int CantidadDeCompras = 0,
    int? IdLoteRecurrente = null,
    ResumenDeLoteRecurrente? Lote = null);

/// <summary>Slice 5 (design decisión 15, task 5.2) — mismo shape que
/// <c>PaginaDeEstadoDeCuentaDeProveedor</c>/<c>PaginaDeCompras</c>: <c>CountAsync</c> +
/// <c>Skip/Take</c> sobre el mismo <c>ConstruirQuery</c> que el <c>COUNT</c>.</summary>
public sealed record PaginaDeOrdenesDeCompra(
    IReadOnlyList<OrdenDeCompraListada> Items,
    int Total,
    int Pagina,
    int Tamanio,
    TotalesDeListadoDeOrdenes? Totales = null);

/// <summary>Pie de la grilla: la suma sobre TODO el conjunto filtrado, no solo la página. Suma las mismas filas que el
/// listado (las anuladas incluidas, con su total y 0 sin recibir: filtrar por estado las excluye). Los importes van
/// <c>null</c> para quien no ve costos.</summary>
public sealed record TotalesDeListadoDeOrdenes(
    decimal? TotalEstimado,
    decimal? SinRecibir,
    decimal SinRecibirUnidades);

/// <summary>Lo que la grilla necesita del lote de una orden recurrente: <see cref="Dias"/> son los días ISO elegidos (1 = lunes
/// ... 7 = domingo, ascendente) y <see cref="Hasta"/> el último día del rango. <see cref="NombreProveedor"/> es el del
/// proveedor del lote, <c>null</c> si el rol no ve proveedores.</summary>
public sealed record ResumenDeLoteRecurrente(
    int Id,
    DateOnly Desde,
    DateOnly Hasta,
    IReadOnlyList<int> Dias,
    string? NombreProveedor);

/// <summary>Cuerpo de <c>POST /api/ordenes-compra/recurrentes</c>. Crea una orden por cada día elegido dentro de
/// <see cref="Desde"/>..<see cref="Hasta"/> (extremos incluidos), todas pendientes, con su propio número y la misma lista de
/// <see cref="Items"/>. <see cref="Dias"/> son números ISO de 1 (lunes) a 7 (domingo); un día repetido cuenta una vez.
/// <see cref="Desde"/> no puede ser anterior a hoy en la zona del punto de venta. La fecha esperada de cada orden es su día.
/// <see cref="ClaveDeIdempotencia"/> es obligatoria: un GUID que genera el cliente por cada intento de crear; reenviarla con la
/// misma solicitud (tras un corte de red, por ejemplo) devuelve el lote ya creado en vez de crear otro, y con otra solicitud es
/// 409 <c>clave_de_idempotencia_reutilizada</c>. Ausente o en blanco es 400 <c>clave_de_idempotencia_requerida</c>; con otro
/// formato, 400 <c>clave_de_idempotencia_invalida</c>.</summary>
public sealed record SolicitudDeLoteRecurrente(
    int IdProveedor,
    int IdPuntoVenta,
    DateOnly Desde,
    DateOnly Hasta,
    IReadOnlyList<int> Dias,
    string? Observaciones,
    IReadOnlyList<LineaDeOrdenSolicitada> Items,
    string? ClaveDeIdempotencia = null);

/// <summary>Una orden generada por el lote. <see cref="TotalEstimado"/> es el total con IVA de sus líneas, <c>null</c> si
/// ninguna está cotizada.</summary>
public sealed record OrdenDeLoteCreada(int Id, long? Numero, DateOnly FechaEsperada, decimal? TotalEstimado);

/// <summary>Respuesta de <c>POST /api/ordenes-compra/recurrentes</c>: el lote y sus órdenes en orden cronológico (número
/// ascendente). <see cref="Repetido"/> es <c>true</c> cuando la solicitud repetía una clave de idempotencia ya usada: el lote
/// es el que ya existía (HTTP 200, no 201) y sus órdenes y totales se leen de los datos de ahora, no de los del primer intento.</summary>
public sealed record LoteRecurrenteCreado(
    int IdLote,
    int IdProveedor,
    int IdPuntoVenta,
    DateOnly Desde,
    DateOnly Hasta,
    IReadOnlyList<int> Dias,
    string? Observaciones,
    IReadOnlyList<OrdenDeLoteCreada> Ordenes,
    bool Repetido = false);
