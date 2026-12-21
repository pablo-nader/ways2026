using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Composicion;
using Ways.Application.Stock;
using Ways.Domain.Common;

namespace Ways.Application.Asistente;

/// <summary>
/// <c>ajuste_de_stock</c>: <see cref="ServicioDeStock.AjustarAsync"/> con el cuerpo de <c>POST /api/stock/ajustes</c>. La
/// política es la del endpoint (<c>GestionDeCatalogo</c>, solo Admin). El alta valida lo que se puede sin escribir (artículo y
/// punto de venta del tenant, cantidad y observaciones); el lote y el resto los resuelve el servicio al confirmar.
/// </summary>
public sealed class EjecutorDeAjusteDeStock(IWaysDbContext db, ServicioDeStock stock) : IEjecutorDePropuesta
{
    public const string TipoDeAjuste = "ajuste_de_stock";

    /// <summary>El nombre de <c>Politicas.GestionDeCatalogo</c>: Application no referencia a la API, y un test de la API fija
    /// que sean el mismo texto.</summary>
    public const string PoliticaDeAjuste = "gestion_catalogo";

    public const int LargoMaximoDeObservaciones = 300;

    private static readonly JsonSerializerOptions OpcionesJson = new(JsonSerializerDefaults.Web);

    public string Tipo => TipoDeAjuste;

    public string Politica => PoliticaDeAjuste;

    public async Task<PropuestaValidada> ValidarAsync(JsonElement payload, CancellationToken ct)
    {
        var solicitud = Leer(payload);

        if (solicitud.Cantidad == 0)
        {
            throw new ErrorDominio("cantidad_de_ajuste_invalida", "La cantidad del ajuste no puede ser cero.", 400);
        }

        if (decimal.Round(solicitud.Cantidad, 3, MidpointRounding.AwayFromZero) != solicitud.Cantidad)
        {
            throw new ErrorDominio("cantidad_invalida", "La cantidad del ajuste admite hasta 3 decimales.", 400);
        }

        var observaciones = solicitud.Observaciones?.Trim();
        if (string.IsNullOrEmpty(observaciones))
        {
            throw new ErrorDominio(
                "observaciones_requeridas", "El ajuste manual de stock requiere una observación/motivo.", 400);
        }

        if (observaciones.Length > LargoMaximoDeObservaciones)
        {
            throw new ErrorDominio(
                "observaciones_demasiado_largas",
                $"Las observaciones admiten hasta {LargoMaximoDeObservaciones} caracteres.",
                400);
        }

        var articulo = await db.Articulos
            .AsNoTracking()
            .Where(a => a.Id == solicitud.IdArticulo)
            .Select(a => new { a.Nombre, a.CodigoInterno })
            .FirstOrDefaultAsync(ct)
            ?? throw new ErrorDominio("referencia_invalida", $"No existe el artículo {solicitud.IdArticulo}.", 400);

        var puntoVenta = await db.PuntosVenta
            .AsNoTracking()
            .Where(pv => pv.Id == solicitud.IdPuntoVenta)
            .Select(pv => pv.Nombre)
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {solicitud.IdPuntoVenta}.");

        await ConsultasDeComposicion.ExigirSinCompuestosAsync(db, [solicitud.IdArticulo], ct);

        var normalizada = solicitud with { Observaciones = observaciones };
        var signo = solicitud.Cantidad > 0 ? "+" : string.Empty;
        var resumen =
            $"Ajuste de stock {signo}{solicitud.Cantidad.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)} " +
            $"de {articulo.Nombre} ({articulo.CodigoInterno}) en {puntoVenta}: {observaciones}";

        return new PropuestaValidada(JsonSerializer.Serialize(normalizada, OpcionesJson), Recortar(resumen));
    }

    /// <summary><c>AjustarAsync</c> informa la cantidad resultante, que no es una entidad: no hay id que devolver y el
    /// movimiento queda en la auditoría de <c>stock.ajuste</c>.</summary>
    public async Task<int?> EjecutarAsync(JsonElement payload, CancellationToken ct)
    {
        await stock.AjustarAsync(Leer(payload), ct);
        return null;
    }

    private static SolicitudDeAjusteDeStock Leer(JsonElement payload)
    {
        try
        {
            return payload.Deserialize<SolicitudDeAjusteDeStock>(OpcionesJson)
                ?? throw new ErrorDominio("payload_invalido", "El payload del ajuste de stock está vacío.", 400);
        }
        catch (JsonException)
        {
            throw new ErrorDominio("payload_invalido", "El payload del ajuste de stock no tiene la forma esperada.", 400);
        }
    }

    private static string Recortar(string texto) =>
        texto.Length <= Domain.Asistente.PropuestaAsistente.LargoMaximoDeResumen
            ? texto
            : texto[..(Domain.Asistente.PropuestaAsistente.LargoMaximoDeResumen - 1)] + "…";
}
