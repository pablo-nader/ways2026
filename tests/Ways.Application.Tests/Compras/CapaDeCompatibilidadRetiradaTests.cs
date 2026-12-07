using Ways.Application.Tests.Infraestructura;

namespace Ways.Application.Tests.Compras;

/// <summary>
/// La capa transitoria de compatibilidad de las órdenes de compra (S11) se retiró cuando la web dejó de depender de ella. Esta
/// prueba estructural impide que reaparezca: el marcador con el que se etiquetaba no puede existir en ningún archivo de <c>src/</c>.
/// </summary>
public class CapaDeCompatibilidadRetiradaTests
{
    private const string Marcador = "COMPATIBILIDAD_WEB_" + "OC";

    private static readonly string[] CarpetasAjenas = ["bin", "obj", "node_modules", "dist"];

    [Fact]
    public void NingunArchivoDeSrcLlevaElMarcadorDeLaCapaDeCompatibilidadDeOrdenesDeCompra()
    {
        var src = Path.Combine(RaizDelRepositorio.Resolver(), "src");
        Assert.True(Directory.Exists(src), src);

        var conMarcador = Directory.EnumerateFiles(src, "*", SearchOption.AllDirectories)
            .Where(ruta => !ruta.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar).Any(CarpetasAjenas.Contains))
            .Where(ruta => File.ReadAllText(ruta).Contains(Marcador, StringComparison.Ordinal))
            .Select(ruta => Path.GetRelativePath(src, ruta))
            .ToList();

        Assert.True(conMarcador.Count == 0, $"La capa de compatibilidad ya se retiró; archivos con el marcador: {string.Join(", ", conMarcador)}");
    }
}
