using Ways.Domain.Common;

namespace Ways.Domain.Composicion;

/// <summary>Cuánto stock de un componente mueve una línea de un artículo compuesto, al venderla y al devolverla. Las
/// cantidades son positivas: el signo lo pone quien asienta.</summary>
public static class ReglaDeConsumo
{
    /// <summary>El tope de <c>numeric(12,3)</c> de las tablas de consumo.</summary>
    private const decimal ConsumoMaximo = 999_999_999.999m;

    /// <summary>El total de la línea: cantidad de la receta por cantidad vendida, a 3 decimales.</summary>
    public static decimal DeLaLinea(decimal cantidadDeReceta, decimal cantidadDeLinea)
    {
        var consumo = Redondear(cantidadDeReceta * Math.Abs(cantidadDeLinea));

        return consumo <= ConsumoMaximo
            ? consumo
            : throw new ErrorDominio(
                "consumo_fuera_de_rango", "La cantidad que consume la línea es demasiado grande.", 400);
    }

    /// <summary>
    /// Lo que repone una devolución de <paramref name="devueltas"/> unidades de una línea que vendió
    /// <paramref name="vendidas"/> y consumió <paramref name="consumido"/>. Es proporcional a las unidades devueltas
    /// acumuladas menos lo ya repuesto, así que devolver toda la línea repone exactamente lo consumido sin importar en
    /// cuántas notas de crédito se haga.
    /// </summary>
    public static decimal AReponer(
        decimal consumido, decimal vendidas, decimal devueltasAntes, decimal devueltas, decimal repuestoAntes)
    {
        var acumuladas = devueltasAntes + devueltas;
        var objetivo = acumuladas >= vendidas ? consumido : Redondear(consumido * acumuladas / vendidas);

        return Math.Max(0m, objetivo - repuestoAntes);
    }

    private static decimal Redondear(decimal cantidad) => Math.Round(cantidad, 3, MidpointRounding.AwayFromZero);
}
