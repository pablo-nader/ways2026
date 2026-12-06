namespace Ways.Domain.Precios;

/// <summary>De dónde sale el margen de una sugerencia: <c>grupos.margen</c> gana sobre <c>proveedores.margen</c>.</summary>
public enum OrigenDelMargen
{
    Grupo,
    Proveedor,
}

/// <summary>Margen resuelto (porcentaje, escala 0-100) y su origen.</summary>
public sealed record MargenResuelto(decimal Porcentaje, OrigenDelMargen Origen);

/// <summary>Sugerencia completa: <see cref="PrecioExacto"/> es costo × (1 + margen / 100) a 2 decimales y
/// <see cref="PrecioSugerido"/> el mismo precio llevado HACIA ARRIBA al múltiplo de redondeo.</summary>
public sealed record DetalleDeSugerencia(
    decimal PrecioExacto,
    decimal PrecioSugerido,
    MargenResuelto Margen,
    decimal MultiploDeRedondeo);

/// <summary>
/// Sugerencia de precio a partir de costo + margen (design decision 8, spec: precios /
/// Margin-Based Price Suggestion) — función pura, sin acceso a base de datos. Quien llama
/// resuelve el costo base ya normalizado (por unidad, con IVA incluido y neto del descuento del
/// proveedor, ver <see cref="Ways.Domain.Articulos.CalculadorDeCostoNominal"/>), los márgenes
/// desde sus referencias (<c>grupos.margen</c>/<c>proveedores.margen</c>) y el múltiplo de
/// redondeo del parámetro <c>redondeo_sugerencia_precio</c>. La sugerencia NUNCA se aplica sola:
/// el llamador solo la muestra; el alta/edición de un precio real pasa siempre por
/// <c>ServicioDePrecios</c>.
/// </summary>
public static class SugeridorDePrecio
{
    /// <summary><paramref name="margenGrupo"/> cuando está presente y, si no, <paramref name="margenProveedor"/>;
    /// <c>null</c> sin ninguno de los dos.</summary>
    public static MargenResuelto? ResolverMargen(decimal? margenGrupo, decimal? margenProveedor) =>
        margenGrupo is { } grupo
            ? new MargenResuelto(grupo, OrigenDelMargen.Grupo)
            : margenProveedor is { } proveedor
                ? new MargenResuelto(proveedor, OrigenDelMargen.Proveedor)
                : null;

    /// <summary>Precio sugerido: ver <see cref="Detallar"/>.</summary>
    public static decimal? Sugerir(
        decimal? costoBase,
        decimal? margenGrupo,
        decimal? margenProveedor,
        decimal multiploDeRedondeo) =>
        Detallar(costoBase, margenGrupo, margenProveedor, multiploDeRedondeo)?.PrecioSugerido;

    /// <summary>El precio exacto es <paramref name="costoBase"/> × (1 + margen / 100) redondeado a 2 decimales
    /// (<see cref="MidpointRounding.AwayFromZero"/>, mismo criterio de punto de venta que
    /// <c>ResolverPrecioDerivado</c>). Con <paramref name="multiploDeRedondeo"/> mayor que cero la sugerencia
    /// SIEMPRE sube al múltiplo siguiente (2801 con múltiplo 100 es 2900); un precio exacto que ya es múltiplo
    /// queda igual. Con un múltiplo menor o igual que cero la sugerencia es el precio exacto.</summary>
    /// <returns><c>null</c> cuando no hay costo base o no hay margen: sin información suficiente no hay
    /// sugerencia, es ausencia de dato y no un error de negocio.</returns>
    public static DetalleDeSugerencia? Detallar(
        decimal? costoBase,
        decimal? margenGrupo,
        decimal? margenProveedor,
        decimal multiploDeRedondeo)
    {
        if (costoBase is not { } costo || ResolverMargen(margenGrupo, margenProveedor) is not { } margen)
        {
            return null;
        }

        var exacto = Math.Round(costo * (1 + margen.Porcentaje / 100m), 2, MidpointRounding.AwayFromZero);
        var sugerido = exacto;

        if (multiploDeRedondeo > 0m)
        {
            var multiplos = Math.Ceiling(exacto / multiploDeRedondeo);

            if (multiplos != 0m)
            {
                sugerido = multiplos * multiploDeRedondeo;
            }
        }

        return new DetalleDeSugerencia(exacto, sugerido, margen, multiploDeRedondeo);
    }
}
