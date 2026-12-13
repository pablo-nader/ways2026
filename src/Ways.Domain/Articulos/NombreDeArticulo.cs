using System.Globalization;

namespace Ways.Domain.Articulos;

/// <summary>
/// El nombre automático de un artículo: producto, marca, variante, abreviatura de la presentación y tamaño con la
/// abreviatura de su unidad, en ese orden, sin las partes vacías y separados por un espacio.
///
/// El tamaño se escribe con coma decimal, sin separador de miles ni ceros de más, y la unidad va pegada
/// (<c>354ml</c>, <c>1,5L</c>). La unidad <c>un</c> (sin distinguir mayúsculas) se escribe <c>x12</c>. Sin tamaño, o
/// con tamaño cero, la unidad no aparece; sin unidad queda el número solo.
/// </summary>
public static class NombreDeArticulo
{
    public static string Componer(
        string? producto, string? marca, string? variante, string? abreviaturaPresentacion, decimal? tamano,
        string? abreviaturaUnidad)
    {
        string?[] partes = [producto, marca, variante, abreviaturaPresentacion, TamanoConUnidad(tamano, abreviaturaUnidad)];

        return string.Join(' ', partes.Select(p => p?.Trim()).Where(p => !string.IsNullOrEmpty(p)));
    }

    private static string? TamanoConUnidad(decimal? tamano, string? abreviaturaUnidad)
    {
        if (tamano is not { } valor || valor == 0m)
        {
            return null;
        }

        var numero = valor.ToString("0.############################", CultureInfo.InvariantCulture).Replace('.', ',');
        var unidad = abreviaturaUnidad?.Trim() ?? string.Empty;

        return string.Equals(unidad, "un", StringComparison.OrdinalIgnoreCase) ? "x" + numero : numero + unidad;
    }
}
