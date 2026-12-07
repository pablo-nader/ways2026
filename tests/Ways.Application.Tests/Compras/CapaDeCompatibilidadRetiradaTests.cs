using Ways.Application.Tests.Infraestructura;

namespace Ways.Application.Tests.Compras;

/// <summary>
/// La capa transitoria de compatibilidad de las órdenes de compra (S11) se retiró cuando la web dejó de depender de ella. Esta
/// prueba estructural impide que reaparezca: el marcador con el que se etiquetaba no puede existir en ningún archivo de <c>src/</c>.
/// </summary>
public class CapaDeCompatibilidadRetiradaTests
{
    private const string Marcador = "COMPATIBILIDAD_WEB_" + "OC";

    private static readonly string[] CarpetasAjenas = ["bin", "obj", "node_modules", "dist", "target", ".vite", "coverage"];

    private static readonly string[] ExtensionesDeFuente =
        [".cs", ".ts", ".tsx", ".json", ".md", ".csproj", ".css", ".html", ".sql", ".yml"];

    [Fact]
    public void NingunArchivoDeSrcLlevaElMarcadorDeLaCapaDeCompatibilidadDeOrdenesDeCompra()
    {
        var src = Path.Combine(RaizDelRepositorio.Resolver(), "src");
        Assert.True(Directory.Exists(src), src);

        var escaneados = 0;
        var conMarcador = new List<string>();
        foreach (var ruta in ArchivosDeFuente(src))
        {
            escaneados++;
            if (File.ReadAllText(ruta).Contains(Marcador, StringComparison.Ordinal))
            {
                conMarcador.Add(Path.GetRelativePath(src, ruta));
            }
        }

        Assert.True(escaneados > 0, "El guard no encontró archivos de fuente bajo src/; no puede pasar en vacío.");
        Assert.True(conMarcador.Count == 0, $"La capa de compatibilidad ya se retiró; archivos con el marcador: {string.Join(", ", conMarcador)}");
    }

    // Recorre src/ podando las carpetas de build y dependencias al bajar: nunca las enumera ni lee sus binarios. Solo cuentan
    // los archivos de texto de fuente.
    private static IEnumerable<string> ArchivosDeFuente(string src)
    {
        var opciones = new EnumerationOptions { IgnoreInaccessible = true, RecurseSubdirectories = false };
        var pendientes = new Stack<string>();
        pendientes.Push(src);

        while (pendientes.Count > 0)
        {
            var directorio = pendientes.Pop();

            foreach (var archivo in Directory.EnumerateFiles(directorio, "*", opciones))
            {
                if (ExtensionesDeFuente.Contains(Path.GetExtension(archivo), StringComparer.OrdinalIgnoreCase))
                {
                    yield return archivo;
                }
            }

            foreach (var subdirectorio in Directory.EnumerateDirectories(directorio, "*", opciones))
            {
                if (!CarpetasAjenas.Contains(Path.GetFileName(subdirectorio), StringComparer.OrdinalIgnoreCase))
                {
                    pendientes.Push(subdirectorio);
                }
            }
        }
    }
}
