using System.Globalization;
using System.Text;

namespace Ways.Application.Proveedores;

/// <summary>
/// Cómo se muestra un proveedor en los selectores y cómo se ordena la lista: el nombre de fantasía (recortado) si hay
/// uno usable, la razón social si no —la misma regla que aplica la web—. El orden es alfabético sobre esa etiqueta,
/// sin distinguir mayúsculas ni acentos y con la ñ como letra propia entre la n y la o; es determinista y no depende
/// de la cultura ni de la collation de la base.
/// </summary>
public static class EtiquetaDeProveedor
{
    public static string De(string razonSocial, string? nombreFantasia)
    {
        var fantasia = nombreFantasia?.Trim();
        return string.IsNullOrEmpty(fantasia) ? razonSocial : fantasia;
    }

    public static string ClaveDeOrden(string etiqueta)
    {
        var sinN = etiqueta.Normalize(NormalizationForm.FormC).Replace("ñ", "n\uFFFF", StringComparison.Ordinal).Replace("Ñ", "n\uFFFF", StringComparison.Ordinal);
        var descompuesto = sinN.Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(descompuesto.Length);

        foreach (var c in descompuesto)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark)
            {
                sb.Append(char.ToLowerInvariant(c));
            }
        }

        return sb.ToString();
    }

    public static int Comparar(string etiquetaA, int idA, string etiquetaB, int idB)
    {
        var porClave = string.CompareOrdinal(ClaveDeOrden(etiquetaA), ClaveDeOrden(etiquetaB));
        if (porClave != 0)
        {
            return porClave;
        }

        var porEtiqueta = string.CompareOrdinal(etiquetaA, etiquetaB);
        return porEtiqueta != 0 ? porEtiqueta : idA.CompareTo(idB);
    }
}
