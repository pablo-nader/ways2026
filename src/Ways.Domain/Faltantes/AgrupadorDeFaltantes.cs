namespace Ways.Domain.Faltantes;

/// <summary>El artículo vigente de un renglón. Uno dado de baja no llega: ese renglón se trata como texto libre.</summary>
public sealed record ArticuloDeFaltante(int Id, string Codigo, string Nombre);

public sealed record RenglonDeFaltante(
    int Id,
    int IdEmpresa,
    ArticuloDeFaltante? Articulo,
    string Descripcion,
    string? Observacion,
    DateTimeOffset Fecha,
    string? PuntoDeVenta,
    bool Repuesto);

public sealed record GrupoDeFaltantes(
    int IdEmpresa,
    int? IdArticulo,
    string? Codigo,
    string Descripcion,
    int Pedidos,
    DateTimeOffset UltimoPedido,
    IReadOnlyList<string> PuntosDeVenta,
    IReadOnlyList<string> Observaciones,
    bool Pendiente);

/// <summary>Agrupa por empresa y artículo; el texto libre, por <see cref="ReglaDeFaltantes.NormalizarTexto"/>.</summary>
public static class AgrupadorDeFaltantes
{
    /// <summary>Busca en la descripción que se muestra y en el código del artículo. A diferencia del agrupado, la ñ
    /// se busca como n, igual que el resto de las búsquedas del sistema.</summary>
    public static bool Coincide(RenglonDeFaltante renglon, string? buscar)
    {
        var buscado = ParaBuscar(buscar ?? string.Empty);

        return Contiene(renglon.Articulo?.Nombre ?? renglon.Descripcion, buscado)
            || (renglon.Articulo is { } articulo && Contiene(articulo.Codigo, buscado));
    }

    public static IReadOnlyList<GrupoDeFaltantes> Agrupar(IEnumerable<RenglonDeFaltante> renglones) =>
        renglones
            .OrderByDescending(r => r.Fecha)
            .ThenByDescending(r => r.Id)
            .GroupBy(r => (
                r.IdEmpresa,
                IdArticulo: r.Articulo?.Id,
                Texto: r.Articulo is null ? ReglaDeFaltantes.NormalizarTexto(r.Descripcion) : null))
            .Select(Resumir)
            .ToList();

    private static bool Contiene(string texto, string buscado) =>
        ParaBuscar(texto).Contains(buscado, StringComparison.Ordinal);

    private static string ParaBuscar(string texto) => ReglaDeFaltantes.NormalizarTexto(texto).Replace('ñ', 'n');

    private static GrupoDeFaltantes Resumir(
        IGrouping<(int IdEmpresa, int? IdArticulo, string? Texto), RenglonDeFaltante> grupo)
    {
        var masNuevo = grupo.First();

        return new GrupoDeFaltantes(
            grupo.Key.IdEmpresa,
            grupo.Key.IdArticulo,
            masNuevo.Articulo?.Codigo,
            masNuevo.Articulo?.Nombre ?? masNuevo.Descripcion,
            grupo.Count(),
            masNuevo.Fecha,
            grupo.Select(r => r.PuntoDeVenta).OfType<string>().Distinct(StringComparer.Ordinal)
                .Order(StringComparer.OrdinalIgnoreCase).ToList(),
            grupo.Select(r => r.Observacion).Where(o => !string.IsNullOrWhiteSpace(o)).OfType<string>()
                .Distinct(StringComparer.Ordinal).ToList(),
            grupo.Any(r => !r.Repuesto));
    }
}
