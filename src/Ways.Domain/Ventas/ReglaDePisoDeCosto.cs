using Ways.Domain.Common;

namespace Ways.Domain.Ventas;

/// <summary>
/// Piso de venta: una línea nunca se cobra por debajo de <c>costo nominal × (1 + margen %)</c>, sea cual sea la lista, la
/// oferta, el combo o el ajuste manual que la bajó. Solo rige con costo positivo, en una línea con artículo y con
/// cantidad positiva (una devolución acredita lo que se cobró y el envío no tiene costo). El margen es el parámetro
/// <c>margen_minimo_costo_porcentaje</c>.
/// </summary>
public static class ReglaDePisoDeCosto
{
    /// <summary>Precio unitario mínimo, con dos decimales; <c>null</c> sin costo positivo (no hay piso que aplicar).</summary>
    public static decimal? PrecioMinimoUnitario(decimal? costoNominal, decimal margenPorcentaje) =>
        costoNominal is > 0m
            ? Math.Round(costoNominal.Value * (1m + (margenPorcentaje / 100m)), 2, MidpointRounding.AwayFromZero)
            : null;

    /// <summary>Total mínimo de la línea: cantidad por precio mínimo, redondeado HACIA ARRIBA al peso entero para que el
    /// redondeo nunca deje el total por debajo del piso. <c>null</c> sin precio mínimo o con cantidad no positiva.</summary>
    public static decimal? TotalMinimoDeLinea(decimal cantidadConSigno, decimal? precioMinimoUnitario) =>
        precioMinimoUnitario is { } precio && cantidadConSigno > 0m
            ? Math.Ceiling(cantidadConSigno * precio)
            : null;

    /// <summary>Un margen negativo permitiría vender bajo el costo: se rechaza.</summary>
    public static void ValidarMargen(decimal margenPorcentaje)
    {
        if (margenPorcentaje < 0m)
        {
            throw new ErrorDominio(
                "margen_minimo_invalido", "El margen mínimo sobre el costo no puede ser negativo.", 400);
        }
    }
}
