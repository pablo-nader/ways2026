using System.Globalization;
using Microsoft.AspNetCore.Authorization;

namespace Ways.Api.ConectorMcp;

/// <summary>Lo que comparten las herramientas de lectura del conector: listados con tope que avisan el recorte,
/// argumentos de valores cerrados y secciones con su propia política.</summary>
internal static class TextosDeConsulta
{
    /// <summary>La página más alta que aceptan las herramientas paginadas: una mayor desbordaría el salto de filas.</summary>
    public const int MaximoDePagina = 10_000;

    public static int Pagina(int? pedida) => pedida > MaximoDePagina
        ? throw new ErrorDeHerramienta($"pagina no puede ser mayor que {MaximoDePagina}.")
        : Math.Max(pedida ?? 1, 1);

    /// <summary>Como <see cref="Tabla"/>, para una página de <paramref name="tamanio"/> filas de un total mayor.</summary>
    public static void TablaPaginada(
        List<string> lineas, string titulo, string[] encabezado, IReadOnlyList<string[]> filas, int tamanio, int total, int pagina)
    {
        Tabla(lineas, titulo, encabezado, filas, tamanio);
        if (total > filas.Count)
        {
            lineas.Add(
                $"Recortado: se muestran {filas.Count} de {total}." +
                ((long)pagina * tamanio < total ? $" Hay más páginas: pedí pagina={pagina + 1}." : " No hay más páginas."));
        }
    }

    /// <summary>Corta la llamada si llegó algún argumento que lo pedido no usa.</summary>
    public static void Rechazar(string pedido, params (string Argumento, object? Valor)[] ajenos)
    {
        var sobran = ajenos.Where(a => a.Valor is not null).Select(a => a.Argumento).ToList();
        if (sobran.Count > 0)
        {
            throw new ErrorDeHerramienta($"{pedido} no admite: {string.Join(", ", sobran)}.");
        }
    }

    /// <summary>Una tabla <c>a | b | c</c> con las primeras <paramref name="tope"/> filas. Si <paramref name="total"/>
    /// (por defecto, la cantidad de filas) es mayor que lo mostrado, lo avisa.</summary>
    public static void Tabla(
        List<string> lineas, string titulo, string[] encabezado, IReadOnlyList<string[]> filas, int tope, int? total = null)
    {
        lineas.Add(string.Empty);
        lineas.Add($"{titulo}:");
        if (filas.Count == 0)
        {
            lineas.Add("sin resultados");
        }
        else
        {
            lineas.Add(string.Join(" | ", encabezado));
            lineas.AddRange(filas.Take(tope).Select(fila => string.Join(" | ", fila.Select(Celda))));
        }

        var mostradas = Math.Min(filas.Count, tope);
        if ((total ?? filas.Count) > mostradas)
        {
            lineas.Add($"Recortado: se muestran {mostradas} de {total ?? filas.Count}.");
        }
    }

    /// <summary>Un salto de línea o una barra en un texto libre romperían la tabla.</summary>
    private static string Celda(string valor) => valor.ReplaceLineEndings(" ").Replace('|', '/');

    public static string Texto(string? valor) => string.IsNullOrWhiteSpace(valor) ? "-" : valor;

    public static string Dinero(decimal? importe) => importe is { } v ? HerramientasDeVentas.Dinero(v) : "-";

    public static string Cantidad(decimal? cantidad) => cantidad is { } v ? HerramientasDeVentas.Cantidad(v) : "-";

    public static string SiNo(bool valor) => valor ? "sí" : "no";

    public static string Fecha(DateOnly? fecha) => fecha is { } f ? HerramientasDeVentas.Fecha(f) : "-";

    public static string Momento(DateTimeOffset momento) => momento.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);

    /// <summary>El nombre de una referencia: <paramref name="sinValor"/> si no hay id o si la fila referenciada no está
    /// visible (dada de baja).</summary>
    public static string Nombre(IReadOnlyDictionary<int, string> nombres, int? id, string sinValor) =>
        id is { } valor && nombres.TryGetValue(valor, out var nombre) ? nombre : sinValor;

    public static string Elegir(string? valor, string argumento, IReadOnlyCollection<string> validos)
    {
        var pedido = valor?.Trim().ToLowerInvariant() ?? string.Empty;
        return validos.Contains(pedido)
            ? pedido
            : throw new ErrorDeHerramienta($"'{valor}' no es un valor de {argumento}. Valores válidos: {string.Join(", ", validos)}.");
    }

    /// <summary>Valida las secciones pedidas y exige la política de cada una antes de que se lea ningún dato: con una
    /// sola sin permiso no se devuelve nada.</summary>
    public static async Task<IReadOnlyList<string>> ExigirSeccionesAsync(
        IAuthorizationService autorizacion, IHttpContextAccessor http, IReadOnlyList<string>? pedidas,
        string? porDefecto, IReadOnlyList<(string Seccion, string Politica)> permitidas)
    {
        var validas = permitidas.Select(p => p.Seccion).ToList();
        IReadOnlyList<string> secciones = pedidas is { Count: > 0 }
            ? pedidas.Select(s => Elegir(s, "secciones", validas)).Distinct().ToList()
            : porDefecto is not null
                ? [porDefecto]
                : throw new ErrorDeHerramienta($"Indicá al menos una de las secciones: {string.Join(", ", validas)}.");

        foreach (var seccion in secciones)
        {
            await PermisoDelConector.ExigirAsync(
                autorizacion, http, permitidas.Single(p => p.Seccion == seccion).Politica, SinPermiso(seccion));
        }

        return secciones;
    }

    public static string SinPermiso(string que) => $"Tu rol no puede ver {que}. No se devuelve ningún dato.";
}
