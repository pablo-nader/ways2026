namespace Ways.Domain.Compras;

/// <summary>
/// Cuándo el costo estimado de una línea de una orden de un lote recurrente deja de seguir al costo del artículo
/// (<c>costo_estimado_manual</c>). Una línea se marca cuando quien edita la orden cambia SU costo estimado respecto del guardado;
/// las demás conservan la marca que tenían. Regla pura, sin base de datos.
///
/// Como el guardado de una orden reemplaza todas sus líneas y el cuerpo no trae el id de cada una, una línea nueva se empareja con
/// la guardada que tiene la misma clave —el artículo, o la descripción en una línea por concepto— tomando la n-ésima aparición
/// de cada clave en un lado con la n-ésima del otro. Una línea sin pareja es nueva: no hay costo guardado contra el cual
/// compararla ni marca que conservar.
/// </summary>
public static class ReglaDeCostoManualDeOrden
{
    /// <summary>Una línea ya guardada de una orden.</summary>
    public readonly record struct LineaGuardada(
        int? IdArticulo, string Descripcion, decimal? CostoUnitarioEstimado, bool CostoEstimadoManual);

    /// <summary>Una línea del cuerpo del guardado. <paramref name="CostoCargado"/> es, si el cliente lo manda, el costo que cargó
    /// para esa línea: la línea cambió cuando el cuerpo difiere de ese valor, no del guardado (que pudo moverse por una
    /// actualización automática entre que el cliente leyó y guardó). Ausente: se compara con el guardado.</summary>
    public readonly record struct LineaNueva(
        int? IdArticulo, string Descripcion, decimal? CostoUnitarioEstimado, decimal? CostoCargado = null);

    /// <summary>El costo estimado con la escala de la columna (4 decimales, mitad lejos de cero): lo que se compara y se guarda.</summary>
    public static decimal? Redondear(decimal? costo) =>
        costo is { } valor ? Math.Round(valor, 4, MidpointRounding.AwayFromZero) : null;

    /// <summary>Por cada línea nueva, si su costo estimado cambió: difiere de <see cref="LineaNueva.CostoCargado"/> si el cliente lo
    /// mandó, y si no del de su pareja guardada de la orden de referencia. <c>false</c> en una línea sin pareja. Comparar dos
    /// costos es comparar valores: <c>10</c> y <c>10.0000</c> son iguales, y <c>null</c> solo es igual a <c>null</c>.</summary>
    public static IReadOnlyList<bool> CostoCambiado(
        IReadOnlyList<LineaGuardada> guardadasDeReferencia, IReadOnlyList<LineaNueva> nuevas)
    {
        var parejas = Emparejar(guardadasDeReferencia, nuevas);
        return [.. nuevas.Select((n, i) =>
            parejas[i] is { } p
            && (n.CostoCargado is { } cargado
                ? Redondear(cargado) != Redondear(n.CostoUnitarioEstimado)
                : guardadasDeReferencia[p].CostoUnitarioEstimado != n.CostoUnitarioEstimado))];
    }

    /// <summary>El costo estimado que se escribe en cada línea nueva de una orden: el del cuerpo si su costo cambió o si no tiene
    /// pareja en <paramref name="guardadasDeLaOrden"/>; si no cambió, el que su pareja ya tenía en esa orden. Así una línea que la
    /// persona no tocó no revierte una actualización automática (la suya, ni la de otra orden del lote que tiene su propio costo).</summary>
    public static IReadOnlyList<decimal?> Costos(
        IReadOnlyList<bool> costoCambiado, IReadOnlyList<LineaGuardada> guardadasDeLaOrden, IReadOnlyList<LineaNueva> nuevas)
    {
        if (costoCambiado.Count != nuevas.Count)
        {
            throw new ArgumentException("Hace falta un valor de costo cambiado por cada línea nueva.", nameof(costoCambiado));
        }

        var parejas = Emparejar(guardadasDeLaOrden, nuevas);
        return [.. nuevas.Select((n, i) =>
            !costoCambiado[i] && parejas[i] is { } p ? guardadasDeLaOrden[p].CostoUnitarioEstimado : n.CostoUnitarioEstimado)];
    }

    /// <summary>La marca de cada línea nueva al guardarla en una orden: <c>true</c> si su costo cambió (según
    /// <paramref name="costoCambiado"/>, calculado contra la orden donde se editó) o si su pareja guardada en
    /// <paramref name="guardadasDeLaOrden"/> ya estaba marcada; <c>false</c> en otro caso, incluida una línea nueva.</summary>
    public static IReadOnlyList<bool> Marcas(
        IReadOnlyList<bool> costoCambiado, IReadOnlyList<LineaGuardada> guardadasDeLaOrden, IReadOnlyList<LineaNueva> nuevas)
    {
        if (costoCambiado.Count != nuevas.Count)
        {
            throw new ArgumentException("Hace falta un valor de costo cambiado por cada línea nueva.", nameof(costoCambiado));
        }

        var parejas = Emparejar(guardadasDeLaOrden, nuevas);
        return [.. nuevas.Select((_, i) => costoCambiado[i] || (parejas[i] is { } p && guardadasDeLaOrden[p].CostoEstimadoManual))];
    }

    private static int?[] Emparejar(IReadOnlyList<LineaGuardada> guardadas, IReadOnlyList<LineaNueva> nuevas)
    {
        var porClave = new Dictionary<string, Queue<int>>(StringComparer.Ordinal);
        for (var i = 0; i < guardadas.Count; i++)
        {
            var clave = Clave(guardadas[i].IdArticulo, guardadas[i].Descripcion);
            if (!porClave.TryGetValue(clave, out var cola))
            {
                porClave[clave] = cola = new Queue<int>();
            }

            cola.Enqueue(i);
        }

        var resultado = new int?[nuevas.Count];
        for (var i = 0; i < nuevas.Count; i++)
        {
            if (porClave.TryGetValue(Clave(nuevas[i].IdArticulo, nuevas[i].Descripcion), out var cola) && cola.Count > 0)
            {
                resultado[i] = cola.Dequeue();
            }
        }

        return resultado;
    }

    private static string Clave(int? idArticulo, string descripcion) =>
        idArticulo is { } id ? $"a:{id}" : $"c:{descripcion.Trim()}";
}
