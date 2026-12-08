using System.Globalization;
using System.Text;
using Ways.Domain.Common;

namespace Ways.Domain.Faltantes;

public enum EstadoDeFaltante
{
    Pendientes,
    Repuestos,
    Todos
}

/// <summary>Un alta ya validada: exactamente uno entre <see cref="IdArticulo"/> y <see cref="Texto"/>.</summary>
public sealed record PedidoDeFaltante(Guid IdLocal, int? IdArticulo, string? Texto, string? Observacion);

public static class ReglaDeFaltantes
{
    public const int LargoMaximoDeTexto = 150;
    public const int LargoMaximoDeObservacion = 255;

    public static PedidoDeFaltante Validar(Guid idLocal, int? idArticulo, string? texto, string? observacion)
    {
        if (idLocal == Guid.Empty)
        {
            throw new ErrorDominio("id_local_invalido", "Falta el identificador local del faltante.", 400);
        }

        var textoRecortado = Recortar(texto);
        ExigirArticuloOTexto(idArticulo, textoRecortado);

        if (textoRecortado?.Length > LargoMaximoDeTexto)
        {
            throw new ErrorDominio(
                "texto_demasiado_largo", $"El texto no puede superar {LargoMaximoDeTexto} caracteres.", 400);
        }

        var observacionRecortada = Recortar(observacion);

        if (observacionRecortada?.Length > LargoMaximoDeObservacion)
        {
            throw new ErrorDominio(
                "observacion_demasiado_larga",
                $"La observación no puede superar {LargoMaximoDeObservacion} caracteres.",
                400);
        }

        return new PedidoDeFaltante(idLocal, idArticulo, textoRecortado, observacionRecortada);
    }

    public static void ExigirArticuloOTexto(int? idArticulo, string? texto)
    {
        if (idArticulo is null == string.IsNullOrWhiteSpace(texto))
        {
            throw new ErrorDominio("faltante_articulo_o_texto", "Indicá un artículo o un texto, uno solo.", 400);
        }
    }

    /// <summary>Un reloj adelantado en la caja no puede anotar pedidos en el futuro.</summary>
    public static DateTimeOffset FechaDeCarga(DateTimeOffset? fecha, DateTimeOffset ahora) =>
        fecha is { } declarada && declarada < ahora ? declarada.ToUniversalTime() : ahora;

    public static EstadoDeFaltante LeerEstado(string? estado) => estado switch
    {
        null or "pendientes" => EstadoDeFaltante.Pendientes,
        "repuestos" => EstadoDeFaltante.Repuestos,
        "todos" => EstadoDeFaltante.Todos,
        _ => throw new ErrorDominio("estado_invalido", "El estado tiene que ser pendientes, repuestos o todos.", 400)
    };

    /// <summary>La forma con la que dos textos libres se consideran el mismo pedido: sin mayúsculas, sin acentos (la ñ se
    /// conserva) y con un solo espacio entre palabras.</summary>
    public static string NormalizarTexto(string texto)
    {
        var normalizado = new StringBuilder(texto.Length);
        var separar = false;

        foreach (var caracter in Sanear(texto).Normalize(NormalizationForm.FormD))
        {
            var esVirgulillaDeEnie = caracter == '̃' && !separar && normalizado is [.., 'n'];

            if (!esVirgulillaDeEnie && CharUnicodeInfo.GetUnicodeCategory(caracter) == UnicodeCategory.NonSpacingMark)
            {
                continue;
            }

            if (char.IsWhiteSpace(caracter))
            {
                separar = normalizado.Length > 0;
                continue;
            }

            if (separar)
            {
                normalizado.Append(' ');
                separar = false;
            }

            normalizado.Append(char.ToLowerInvariant(caracter));
        }

        return normalizado.ToString().Normalize(NormalizationForm.FormC);
    }

    /// <summary><see cref="string.Normalize(NormalizationForm)"/> lanza ante U+FFFE y ante un sustituto suelto: ambos pasan
    /// a U+FFFD, que <see cref="string.EnumerateRunes"/> ya usa para el segundo.</summary>
    private static string Sanear(string texto)
    {
        var saneado = new StringBuilder(texto.Length);

        foreach (var runa in texto.EnumerateRunes())
        {
            saneado.Append((runa.Value == 0xFFFE ? Rune.ReplacementChar : runa).ToString());
        }

        return saneado.ToString();
    }

    private static string? Recortar(string? valor) =>
        string.IsNullOrWhiteSpace(valor) ? null : valor.Trim();
}
