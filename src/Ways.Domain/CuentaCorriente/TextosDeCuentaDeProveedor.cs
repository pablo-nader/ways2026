namespace Ways.Domain.CuentaCorriente;

/// <summary>Los textos de las columnas Comprobante y Detalle del estado de cuenta de un proveedor. El servidor los arma para
/// que la pantalla muestre y ordene exactamente lo mismo.</summary>
public static class TextosDeCuentaDeProveedor
{
    public const string Mercaderia = "Mercadería";
    public const string AnulacionDeLaCompra = "Anulación de la compra";

    /// <summary>Un código de tipo sin abreviatura propia se muestra tal cual; sin tipo (la compra ya no es visible), "Compra".</summary>
    public static string Comprobante(string? codigoDeTipo, string? numeroExterno, int idComprobanteCompra)
    {
        if (codigoDeTipo is null)
        {
            return $"Compra #{idComprobanteCompra}";
        }

        var abreviatura = codigoDeTipo switch
        {
            "C-FA" => "FC-A",
            "C-FB" => "FC-B",
            "C-FC" => "FC-C",
            "C-NCA" => "NC-A",
            "C-NCB" => "NC-B",
            "C-NCC" => "NC-C",
            "C-RM" => "Remito",
            _ => codigoDeTipo,
        };

        return $"{abreviatura} {TextoONulo(numeroExterno) ?? $"#{idComprobanteCompra}"}";
    }

    public static string Pago(int idPago) => $"Pago #{idPago}";

    public static string? DetalleDeCompra(string? observaciones, bool tieneArticulos, IReadOnlyList<string> conceptos) =>
        TextoONulo(observaciones)
        ?? (tieneArticulos ? Mercaderia : TextoONulo(string.Join(", ", conceptos.Distinct())));

    public static string? DetalleDePago(
        IReadOnlyList<string> medios, IReadOnlyList<string> aplicadoA, string? detalle, string? concepto)
    {
        var destino = aplicadoA.Count > 0
            ? $"aplicado a {string.Join(", ", aplicadoA)}"
            : TextoONulo(detalle) ?? TextoONulo(concepto);

        return TextoONulo(string.Join(" · ", new[] { TextoONulo(string.Join(" + ", medios.Distinct())), destino }
            .Where(parte => parte is not null)));
    }

    private static string? TextoONulo(string? texto) => string.IsNullOrWhiteSpace(texto) ? null : texto.Trim();
}
