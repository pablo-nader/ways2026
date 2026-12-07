using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Ways.Application.Abstracciones;

/// <summary>El texto canónico del que sale una huella de solicitud. Cambiar cómo se escribe un campo cambia las huellas ya
/// guardadas.</summary>
internal static class TextoDeHuella
{
    public static string? Entero(int? valor) => valor?.ToString(CultureInfo.InvariantCulture);

    public static string Importe(decimal valor) => valor.ToString("0.############################", CultureInfo.InvariantCulture);

    /// <summary>El largo por delante evita que dos campos se confundan; un campo ausente (<c>~</c>) no es uno vacío (<c>0:</c>).</summary>
    public static void Campo(StringBuilder texto, string? valor) =>
        texto.Append(valor is null ? "~" : $"{valor.Length}:{valor}").Append(';');

    public static string Sha256(StringBuilder texto) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(texto.ToString())));
}
