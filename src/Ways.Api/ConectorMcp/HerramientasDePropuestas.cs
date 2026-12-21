using System.ComponentModel;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Seguridad;
using Ways.Api.Spa;
using Ways.Application.Abstracciones;
using Ways.Application.Asistente;
using Ways.Application.Stock;
using Ways.Domain.Asistente;
using Ways.Domain.Common;

namespace Ways.Api.ConectorMcp;

/// <summary>
/// Escrituras del conector que NO se ejecutan solas: el asistente deja una propuesta y una persona la confirma en la web
/// (<c>/asistente/propuestas</c>). Ninguna herramienta confirma. Las tres exigen la política de la operación en la API
/// (<see cref="Politicas.GestionDeCatalogo"/>, solo Admin), de modo que el conector no sea más permisivo que la web.
/// </summary>
[McpServerToolType]
public sealed class HerramientasDePropuestas
{
    public const int LimitePorDefecto = 20;
    public const int LimiteMaximo = 50;

    public const string MensajeSinPermisoParaProponer =
        "Tu usuario de Ways no tiene permiso para proponer cambios: estas herramientas son solo para administradores. No se creó nada.";

    internal const string ResultadoIncierto =
        "No se pudo confirmar si la propuesta quedó creada. Revisá mis_propuestas antes de volver a proponerla.";

    [McpServerTool(
        Name = "proponer_ajuste_de_stock",
        Title = "Proponer ajuste de stock",
        ReadOnly = false,
        Destructive = false,
        Idempotent = false,
        OpenWorld = false)]
    [Description(
        "Propone un ajuste manual de stock de un artículo en un punto de venta. NO mueve stock: crea una propuesta " +
        "pendiente y devuelve el link para que el usuario la revise y la confirme en la web; mientras no la confirme, el " +
        "stock no cambia. La propuesta vence a los 7 días. La cantidad lleva signo: positiva suma, negativa resta, nunca " +
        "cero, con hasta 3 decimales. Las observaciones son el motivo del ajuste y son obligatorias. Los ids salen de " +
        "articulo_info (artículo) y contexto_de_compras (punto de venta). Un artículo compuesto no tiene stock propio y se " +
        "rechaza. No es idempotente: repetir la llamada crea otra propuesta. Solo para administradores.")]
    public static Task<CallToolResult> ProponerAjusteDeStockAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor accesor,
        ServicioDePropuestasAsistente propuestas,
        UrlsDelConector urls,
        ILogger<HerramientasDePropuestas> log,
        [Description("Id del artículo (el de articulo_info).")]
        int idArticulo,
        [Description("Id del punto de venta cuyo stock se ajusta (el de contexto_de_compras).")]
        int idPuntoVenta,
        [Description("Cantidad a sumar (positiva) o restar (negativa) al stock. No puede ser cero; hasta 3 decimales.")]
        decimal cantidad,
        [Description("El motivo del ajuste, por ejemplo 'Rotura detectada en góndola'. Obligatorio, hasta 300 caracteres.")]
        string observaciones,
        [Description("Id del lote, solo para un artículo que controla lote. Si no corresponde, se omite.")]
        int? idLote = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(
                autorizacion, accesor, Politicas.GestionDeCatalogo, MensajeSinPermisoParaProponer);

            var payload = JsonSerializer.SerializeToElement(
                new SolicitudDeAjusteDeStock(idPuntoVenta, idArticulo, cantidad, observaciones, idLote),
                new JsonSerializerOptions(JsonSerializerDefaults.Web));

            PropuestaDeAsistente propuesta;
            try
            {
                propuesta = await propuestas.CrearAsync(EjecutorDeAjusteDeStock.TipoDeAjuste, payload, ct);
            }
            catch (Exception error) when (FallosTransitorios.EsTransitorioEnLaCadena(error))
            {
                // Sin reintento automático: el alta no tiene clave de idempotencia y el commit pudo haber llegado.
                log.LogError(error, "Conector MCP: no se pudo confirmar si quedó creada la propuesta de ajuste de stock.");
                throw new ErrorDeHerramienta(ResultadoIncierto);
            }

            return string.Join(
                Environment.NewLine,
                $"Propuesta #{propuesta.Id} creada, pendiente de confirmación. No se movió stock.",
                propuesta.Resumen,
                $"Vence: {Fecha(propuesta.VenceEl)}",
                $"Para confirmarla o descartarla, el usuario la abre en: {Link(urls, accesor, propuesta.Id)}");
        }, log);

    [McpServerTool(
        Name = "mis_propuestas",
        Title = "Mis propuestas",
        ReadOnly = true,
        Destructive = false,
        Idempotent = true,
        OpenWorld = false)]
    [Description(
        "Lista las propuestas que armó este usuario desde el conector, de la más nueva a la más vieja, con su estado " +
        "(pendiente, confirmada, descartada o vencida), su resumen, cuándo vence y el link para abrirla en la web. Sirve " +
        "para ver qué falta confirmar y si una propuesta ya se aplicó. Solo para administradores.")]
    public static Task<CallToolResult> MisPropuestasAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor accesor,
        ServicioDePropuestasAsistente propuestas,
        UrlsDelConector urls,
        ILogger<HerramientasDePropuestas> log,
        [Description("Filtra por estado: pendiente, confirmada, descartada o vencida. Si se omite, todas.")]
        string? estado = null,
        [Description("Cantidad máxima de propuestas, de 1 a 50. Por defecto 20.")]
        int? limite = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(
                autorizacion, accesor, Politicas.GestionDeCatalogo, MensajeSinPermisoParaProponer);

            var tope = limite ?? LimitePorDefecto;
            if (tope is < 1 or > LimiteMaximo)
            {
                throw new ErrorDeHerramienta($"limite tiene que estar entre 1 y {LimiteMaximo}.");
            }

            var lista = await propuestas.ListarPropiasAsync(estado, tope, ct);
            if (lista.Count == 0)
            {
                return "No hay propuestas" + (string.IsNullOrWhiteSpace(estado) ? "." : $" en estado {estado.Trim()}.");
            }

            var texto = new StringBuilder();
            foreach (var propuesta in lista)
            {
                texto.AppendLine(string.Create(
                    CultureInfo.InvariantCulture,
                    $"#{propuesta.Id} | {propuesta.Estado} | {propuesta.Resumen} | vence {Fecha(propuesta.VenceEl)} | {Link(urls, accesor, propuesta.Id)}"));
            }

            return texto.ToString().TrimEnd();
        }, log);

    [McpServerTool(
        Name = "descartar_propuesta",
        Title = "Descartar propuesta",
        ReadOnly = false,
        Destructive = false,
        Idempotent = true,
        OpenWorld = false)]
    [Description(
        "Descarta una propuesta propia que sigue pendiente, sin ejecutarla. No toca ningún dato del sistema: solo cierra la " +
        "propuesta. Una propuesta ya descartada se informa y no cambia nada; una confirmada o vencida no se puede " +
        "descartar, y una de otro usuario responde como inexistente. Solo para administradores.")]
    public static Task<CallToolResult> DescartarPropuestaAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor accesor,
        ServicioDePropuestasAsistente propuestas,
        ILogger<HerramientasDePropuestas> log,
        [Description("Id de la propuesta, el de mis_propuestas.")]
        int idPropuesta,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(
                autorizacion, accesor, Politicas.GestionDeCatalogo, MensajeSinPermisoParaProponer);

            var actual = (await propuestas.ListarPropiasAsync(estado: null, ServicioDePropuestasAsistente.LimiteMaximo, ct))
                .FirstOrDefault(p => p.Id == idPropuesta);
            if (actual is { Estado: EstadosDePropuesta.Descartada })
            {
                return $"La propuesta #{idPropuesta} ya estaba descartada. No se cambió nada.";
            }

            var descartada = await propuestas.DescartarPropiaAsync(idPropuesta, ct);
            return $"Propuesta #{descartada.Id} descartada. No se ejecutó nada.";
        }, log);

    private static string Link(UrlsDelConector urls, IHttpContextAccessor accesor, int id) =>
        $"{urls.Base(accesor.HttpContext!)}{RutasDeLaSpa.PrefijoAdmin}/asistente/propuestas?id={id}";

    private static string Fecha(DateTimeOffset momento) =>
        momento.ToString("yyyy-MM-dd HH:mm 'UTC'", CultureInfo.InvariantCulture);
}
