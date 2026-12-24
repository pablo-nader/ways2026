using System.ComponentModel;
using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Seguridad;
using Ways.Application.Articulos;
using Ways.Application.Composicion;
using Ways.Application.Organizacion;
using Ways.Application.Stock;
using Ways.Domain.Common;
using Ways.Domain.Stock;
using static Ways.Api.ConectorMcp.TextosDeConsulta;

namespace Ways.Api.ConectorMcp;

/// <summary>Lecturas de stock del conector MCP. Ninguna muestra importes.</summary>
[McpServerToolType]
public sealed class HerramientasDeStock
{
    public const int TopeDeSucursales = 50;
    public const int TopeDeLotes = 50;
    public const int LimiteDeMovimientosPorDefecto = 50;
    public const int LimiteDeMovimientos = 100;

    private static readonly string[] Motivos = [.. Enum.GetNames<MotivoStock>().Select(n => n.ToLowerInvariant())];

    [McpServerTool(
        Name = "stock_de_articulo", Title = "Stock de un artículo",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Cuánto stock hay de un artículo en cada sucursal que tiene puntos de venta, o en la de un punto de venta, y sus " +
        "lotes con vencimiento si los controla. El stock es de la sucursal y lo comparten sus puntos de venta. De un " +
        "artículo compuesto muestra cuántos se pueden armar. Muestra hasta 50 sucursales y 50 lotes por sucursal, y avisa " +
        "si recorta. Todos los roles.")]
    public static Task<CallToolResult> StockDeArticuloAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeArticulos articulos,
        ServicioDeStock stock,
        ServicioDeLotes lotes,
        ServicioDeComposicion composiciones,
        ServicioDeOrganizacion organizacion,
        ILogger<HerramientasDeStock> log,
        [Description("Id del artículo.")] int idArticulo,
        [Description("Id del punto de venta. Si se omite, todas las sucursales.")] int? idPuntoVenta = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("el stock"));

            var articulo = await articulos.ObtenerAsync(idArticulo, ct);
            var puntosDeVenta = await organizacion.ListarPuntosVentaAsync(ct);
            if (idPuntoVenta is { } pedido && puntosDeVenta.All(p => p.Id != pedido))
            {
                throw ErrorDominio.NoEncontrado($"No existe el punto de venta {pedido}.");
            }

            var sucursales = puntosDeVenta
                .Where(p => idPuntoVenta is null || p.Id == idPuntoVenta)
                .GroupBy(p => p.IdSucursal)
                .OrderBy(g => g.First().NombreSucursal, StringComparer.OrdinalIgnoreCase)
                .ToList();

            var filas = new List<string[]>();
            var tablasDeLotes = new List<(string Sucursal, IReadOnlyList<LoteListado> Lotes)>();
            var esCompuesto = false;
            foreach (var sucursal in sucursales.Take(TopeDeSucursales))
            {
                var caja = sucursal.First();
                var nombre = caja.NombreSucursal ?? "(sin sucursal)";
                var composicion = await composiciones.ObtenerAsync(idArticulo, caja.Id, ct);
                esCompuesto = composicion.EsCompuesto;
                filas.Add(
                [
                    nombre,
                    string.Join(", ", sucursal.OrderBy(p => p.Id).Select(p => $"{p.Nombre} (id {p.Id})")),
                    composicion.EsCompuesto
                        ? composicion.AlcanzaPara?.ToString(CultureInfo.InvariantCulture) ?? "sin estimación"
                        : Cantidad(await stock.ObtenerCantidadAsync(caja.Id, idArticulo, ct))
                ]);

                if (articulo.ControlaLote && !composicion.EsCompuesto)
                {
                    tablasDeLotes.Add((nombre, await lotes.ListarAsync(caja.Id, idArticulo, null, ct)));
                }
            }

            var lineas = new List<string> { $"Stock de {articulo.Nombre} (id {articulo.Id}, código {articulo.CodigoInterno})" };
            if (esCompuesto)
            {
                lineas.Add("Es un artículo compuesto: no tiene stock propio.");
            }

            Tabla(
                lineas, "Por sucursal", ["sucursal", "puntos de venta", esCompuesto ? "alcanza para" : "cantidad"], filas,
                TopeDeSucursales, sucursales.Count);

            foreach (var (sucursal, deLaSucursal) in tablasDeLotes)
            {
                Tabla(
                    lineas, $"Lotes en {sucursal}", ["lote", "vencimiento", "cantidad", "estado"],
                    deLaSucursal.Select(l => new[]
                    {
                        l.Codigo, Fecha(l.FechaVencimiento), Cantidad(l.Cantidad), $"{l.Estado}"
                    }).ToList(),
                    TopeDeLotes);
            }

            return string.Join(Environment.NewLine, lineas);
        }, log);

    [McpServerTool(
        Name = "movimientos_de_stock", Title = "Movimientos de stock",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "El libro de movimientos de stock, del más nuevo al más viejo: cuándo, qué artículo, cuánto entró o salió, por qué " +
        "motivo, en qué punto de venta y quién. Filtra por artículo, punto de venta, tipo y rango de fechas (desde y hasta " +
        "juntos, en la zona horaria de cada sucursal, separados como máximo 366 días). Devuelve 50 por defecto y hasta 100, " +
        "y avisa si recorta. Solo para Supervisor y Admin.")]
    public static Task<CallToolResult> MovimientosDeStockAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeMovimientosDeStock movimientos,
        ILogger<HerramientasDeStock> log,
        [Description("Id del artículo.")] int? idArticulo = null,
        [Description("Id del punto de venta que registró el movimiento.")] int? idPuntoVenta = null,
        [Description("Primer día, yyyy-MM-dd, inclusivo. Va junto con hasta.")] string? desde = null,
        [Description("Último día, yyyy-MM-dd, inclusivo. Va junto con desde.")] string? hasta = null,
        [Description("venta, compra, anulacion, ajuste, transferencia, inventario, decomiso, reclasificacion o remito.")]
        string? tipo = null,
        [Description("Cantidad máxima de movimientos, de 1 a 100. Por defecto 50.")] int limite = LimiteDeMovimientosPorDefecto,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(
                autorizacion, http, Politicas.LecturaDeReportes, SinPermiso("los movimientos de stock"));

            if (limite is < 1 or > LimiteDeMovimientos)
            {
                throw new ErrorDeHerramienta($"limite tiene que estar entre 1 y {LimiteDeMovimientos}.");
            }

            MotivoStock? motivo = tipo is null ? null : Enum.Parse<MotivoStock>(Elegir(tipo, "tipo", Motivos), ignoreCase: true);
            var resultado = await movimientos.ListarAsync(
                new FiltroDeMovimientosDeStock(idArticulo, idPuntoVenta, Dia(desde, "desde"), Dia(hasta, "hasta"), motivo, limite), ct);

            var lineas = new List<string> { $"Movimientos de stock: {resultado.Total} en total." };
            Tabla(
                lineas, "Movimientos",
                ["fecha y hora", "zona", "artículo", "tipo", "cantidad", "punto de venta", "sucursal", "lote", "usuario", "referencia", "observaciones"],
                resultado.Movimientos.Select(m => new[]
                {
                    Momento(m.Momento), m.Zona,
                    m.Articulo is null ? "(artículo dado de baja)" : $"{m.Articulo} (id {m.IdArticulo})",
                    m.Motivo.ToString().ToLowerInvariant(), Cantidad(m.Cantidad),
                    m.PuntoVenta ?? "(sin punto de venta)",
                    (m.Sucursal ?? "(sin sucursal)") +
                        (m.IdSucursalDestino is null || m.IdSucursalDestino == m.IdSucursal ? string.Empty : $" -> {m.SucursalDestino ?? "(sin sucursal)"}"),
                    Texto(m.Lote), m.Empleado ?? "(sin usuario)", Referencia(m), Texto(m.Observaciones)
                }).ToList(),
                LimiteDeMovimientos, resultado.Total);

            return string.Join(Environment.NewLine, lineas);
        }, log);

    private static string Referencia(MovimientoDeStockListado m) =>
        m.IdComprobanteVenta is { } venta ? $"venta id {venta}"
        : m.IdComprobanteCompra is { } compra ? $"compra id {compra}"
        : m.IdRemito is { } remito ? $"remito id {remito}"
        : "-";

    private static DateOnly? Dia(string? texto, string argumento) =>
        string.IsNullOrWhiteSpace(texto)
            ? null
            : DateOnly.TryParseExact(texto.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dia)
                ? dia
                : throw new ErrorDeHerramienta($"{argumento} tiene que ser una fecha yyyy-MM-dd.");
}
