using Ways.Domain.Common;

namespace Ways.Application.Catalogos;

/// <summary>Normalización de la abreviatura de presentaciones y unidades de medida (<c>varchar(20)</c>): recortada, y en
/// blanco cuenta como ausente.</summary>
internal static class AbreviaturaDeCatalogo
{
    public static string? Normalizar(string? valor)
    {
        var limpio = valor?.Trim();

        if (string.IsNullOrEmpty(limpio))
        {
            return null;
        }

        if (limpio.Length > 20)
        {
            throw new ErrorDominio("abreviatura_muy_larga", "La abreviatura no puede superar los 20 caracteres.", 400);
        }

        return limpio;
    }
}
