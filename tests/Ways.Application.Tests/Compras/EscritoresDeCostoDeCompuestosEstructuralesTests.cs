using System.Text.RegularExpressions;

namespace Ways.Application.Tests.Compras;

/// <summary>
/// Todo escritor de <c>articulos.costo_nominal</c> en <c>src/</c> recalcula los compuestos dentro de su transacción
/// (<c>RecalculadorDeCostoDeCompuestos.RecalcularCompuestosAsync</c>) o figura abajo con su razón y quien lo cubre. Usa el
/// mismo partido en miembros y el mismo seguimiento de delegantes que
/// <see cref="EscritoresDeCostoDeArticuloEstructuralesTests"/>, con las mismas limitaciones.
/// </summary>
public class EscritoresDeCostoDeCompuestosEstructuralesTests
{
    private static readonly TimeSpan LimiteDeTiempo = TimeSpan.FromSeconds(10);

    private static readonly Regex EscritorDeCostoNominal = new(
        string.Join(
            "|",
            @"\.CostoNominal\s*=[^=>]",
            @"\bnew\s+Articulo\b",
            @"\.AplicarA\(",
            @"(?i:\b(?:UPDATE|INSERT\s+INTO)\s+[\\""]*articulos\b[^;]*?\bcosto_nominal\b)",
            @"\.SetProperty\(\s*\w+\s*=>\s*\w+\.CostoNominal\b"),
        RegexOptions.None, LimiteDeTiempo);

    private static readonly Regex LlamaAlRecalculo = new(@"\bRecalcularCompuestosAsync\(", RegexOptions.None, LimiteDeTiempo);

    private sealed record Excepcion(string Razon, string[] CubiertoPor);

    private const string Compras = "Ways.Application/Compras/ServicioDeCompras";
    private const string Articulos = "Ways.Application/Articulos/ServicioDeArticulos";

    private static readonly Dictionary<string, Excepcion> Excepciones = new(StringComparer.Ordinal)
    {
        [$"{Articulos}.cs::AplicarEdicionAsync"] = new(
            "Aplica la edición en memoria; el recálculo va después del SaveChanges de quien abre la transacción.",
            [$"{Articulos}.cs::ActualizarAsync", $"{Articulos}.Guardado.cs::GuardarEdicionAsync"]),
        [$"{Articulos}.cs::InsertarAltaAsync"] = new(
            "Un artículo que recién se crea no puede ser componente ni compuesto: no hay receta que lo nombre.", []),
        [$"{Compras}.cs::ActualizarCostosNominalesAsync"] = new(
            "Primitiva SQL de la confirmación y de la edición confirmada: recalculan quienes la llaman.",
            [$"{Compras}.cs::EjecutarConfirmarAsync", $"{Compras}.Edicion.cs::EjecutarEdicionConfirmadaAsync"]),
        [$"{Compras}.Edicion.cs::ActualizarCostosDeLaEdicionAsync"] = new(
            "Delega en ActualizarCostosNominalesAsync; recalcula la transacción de la edición.",
            [$"{Compras}.Edicion.cs::EjecutarEdicionConfirmadaAsync"]),
        ["Ways.Domain/Articulos/ValoresCompartidosDeFamilia.cs::AplicarA"] = new(
            "Primitiva de Domain: no persiste nada, y cada llamador figura por su propio `.AplicarA(`.", [])
    };

    private static List<EscritoresDeCostoDeArticuloEstructuralesTests.Escritor> Analizar(
        IEnumerable<(string Ruta, string Fuente)> archivos) =>
        EscritoresDeCostoDeArticuloEstructuralesTests.Analizar(
            archivos, EscritorDeCostoNominal, LlamaAlRecalculo,
            Excepciones.Where(e => e.Value.CubiertoPor.Length == 0).Select(e => e.Key).ToHashSet(StringComparer.Ordinal));

    private static List<string> Incumplimientos(IReadOnlyList<(string Ruta, string Fuente)> archivos)
    {
        var escritores = Analizar(archivos);
        var problemas = new List<string>();

        foreach (var escritor in escritores.Where(e => !e.LlamaALaPropagacion))
        {
            if (!Excepciones.TryGetValue(escritor.Clave, out var excepcion))
            {
                problemas.Add($"{escritor.Clave} escribe costo_nominal y no recalcula los compuestos.");
                continue;
            }

            problemas.AddRange(excepcion.CubiertoPor
                .Where(cubridor => !Recalcula(cubridor, archivos))
                .Select(cubridor => $"{escritor.Clave} dice estar cubierto por {cubridor}, que no recalcula."));
        }

        return problemas;
    }

    private static bool Recalcula(string clave, IReadOnlyList<(string Ruta, string Fuente)> archivos)
    {
        var partes = clave.Split("::");
        var archivo = archivos.FirstOrDefault(a => a.Ruta == partes[0]);

        return archivo.Ruta is not null
            && EscritoresDeCostoDeArticuloEstructuralesTests
                .Miembros(EscritoresDeCostoDeArticuloEstructuralesTests.SinComentarios(archivo.Fuente))
                .Any(m => m.Nombre == partes[1] && LlamaAlRecalculo.IsMatch(m.Cuerpo));
    }

    [Fact]
    public void TodoEscritorDeCostoNominalRecalculaLosCompuestosOFiguraConSuRazon()
    {
        var archivos = EscritoresDeCostoDeArticuloEstructuralesTests.ArchivosDeSrc();

        Assert.Empty(Incumplimientos(archivos));

        var claves = Analizar(archivos).Select(e => e.Clave).ToHashSet(StringComparer.Ordinal);
        Assert.All(Excepciones.Keys, clave => Assert.Contains(clave, claves));
        Assert.Contains("Ways.Application/Familias/ServicioDeAgrupacionDeFamilias.cs::AgruparAsync", claves);
    }

    [Theory]
    [InlineData("ServicioDeArticulos.cs", "ActualizarAsync")]
    [InlineData("ServicioDeArticulos.Guardado.cs", "GuardarEdicionAsync")]
    [InlineData("ServicioDeCompras.cs", "EjecutarConfirmarAsync")]
    [InlineData("ServicioDeCompras.Edicion.cs", "EjecutarEdicionConfirmadaAsync")]
    [InlineData("ServicioDeAgrupacionDeFamilias.cs", "AgruparAsync")]
    public void QuitarElRecalculoDeUnEscritorHaceFallarLaRed(string archivo, string miembro)
    {
        var sinLlamada = EscritoresDeCostoDeArticuloEstructuralesTests.ArchivosDeSrc()
            .Select(a => a.Ruta.EndsWith($"/{archivo}", StringComparison.Ordinal)
                ? (a.Ruta, a.Fuente.Replace("RecalcularCompuestosAsync(", "OtraCosaAsync("))
                : a)
            .ToList();

        Assert.Contains(Incumplimientos(sinLlamada), p => p.Contains($"{archivo}::{miembro}"));
    }

    [Fact]
    public void UnEscritorNuevoQueNoRecalculaHaceFallarLaRed()
    {
        List<(string Ruta, string Fuente)> archivos =
        [
            ("Ways.Application/Compras/ImportadorDeCostos.cs",
                "public class ImportadorDeCostos\n{\n    public async Task ImportarAsync(Articulo articulo)\n    {\n" +
                "        articulo.CostoNominal = 1m;\n    }\n}\n")
        ];

        var problema = Assert.Single(Incumplimientos(archivos));

        Assert.StartsWith("Ways.Application/Compras/ImportadorDeCostos.cs::ImportarAsync", problema);
    }
}
