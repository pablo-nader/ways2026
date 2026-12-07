using System.Text.RegularExpressions;
using Ways.Application.Tests.Familias;
using Ways.Application.Tests.Infraestructura;

namespace Ways.Application.Tests.Compras;

/// <summary>
/// Una red de MEJOR ESFUERZO sobre el TEXTO FUENTE de <c>src/</c> para quién escribe las columnas de costo de <c>articulos</c>
/// (<c>costo_lista</c>, <c>costo_lista_por</c>, <c>costo_lista_incluye_iva</c>, <c>descuento_proveedor</c>, <c>impuesto_interno</c>
/// y <c>costo_nominal</c>). Cuando el costo de un artículo cambia, las líneas automáticas de las órdenes pendientes de un lote
/// recurrente tienen que seguirlo (<c>PropagadorDeCostoAOrdenesDeCompra</c>, doc 10 §5): un escritor nuevo que se olvide de llamarla deja
/// esas órdenes con un costo viejo, sin ningún error. La prueba exige, POR MÉTODO, que cada escritor llame a la propagación o figure
/// en <see cref="Excepciones"/> con su razón.
///
/// <para><b>Qué ve.</b> Cada <c>.cs</c> de <c>src/</c> (sin <c>bin</c>, <c>obj</c> ni <c>Migraciones</c>) sin comentarios, partido en
/// miembros de la clase (los que empiezan con exactamente cuatro espacios de sangría), con estas formas: la asignación de un campo
/// de costo de artículo sobre cualquier receptor, <c>new Articulo</c>, una llamada a <c>.AplicarA(</c> (la copia de los campos
/// compartidos de una familia, que incluye el costo), un <c>UPDATE</c> o <c>INSERT</c> SQL sobre <c>articulos</c> que nombra una
/// columna de costo y un <c>SetProperty</c> de un campo de costo.</para>
///
/// <para><b>Qué NO ve.</b> Lo mismo que <see cref="EscritoresDeFamiliasEstructuralesTests"/>: SQL armado por concatenación del nombre
/// de tabla, <c>new()</c> con el tipo inferido, un escritor que mute el costo con un método propio con otro nombre y que se llame
/// desde otro archivo, y todo lo que no sea un <c>.cs</c> de <c>src/</c>. Un escritor dentro de un tipo anidado cuenta como parte del
/// miembro que lo contiene. Es una red, no una garantía.</para>
/// </summary>
public class EscritoresDeCostoDeArticuloEstructuralesTests
{
    private static readonly TimeSpan LimiteDeTiempo = TimeSpan.FromSeconds(10);

    private const string CamposDeCosto =
        "CostoNominal|CostoLista|CostoListaPor|CostoListaIncluyeIva|DescuentoProveedor|ImpuestoInterno";

    private const string ColumnasDeCosto =
        "costo_nominal|costo_lista|costo_lista_por|costo_lista_incluye_iva|descuento_proveedor|impuesto_interno";

    internal static readonly Regex EscritorDeCosto = new(
        string.Join(
            "|",
            $@"\.(?:{CamposDeCosto})\s*=[^=>]",
            @"\bnew\s+Articulo\b",
            @"\.AplicarA\(",
            $@"(?i:\b(?:UPDATE|INSERT\s+INTO)\s+[\\""]*articulos\b[^;]*?\b(?:{ColumnasDeCosto})\b)",
            $@"\.SetProperty\(\s*\w+\s*=>\s*\w+\.(?:{CamposDeCosto})\b"),
        RegexOptions.None, LimiteDeTiempo);

    /// <summary>La llamada que cumple la regla: el propagador mismo o el método del servicio de artículos que lo envuelve (y que a
    /// su vez lo llama, lo que esta misma prueba verifica porque ese envoltorio contiene el nombre del propagador).</summary>
    internal static readonly Regex LlamaALaPropagacion = new(
        @"PropagadorDeCostoAOrdenesDeCompra\s*\.\s*PropagarAsync\(|\bPropagarCostoAOrdenesDeCompraAsync\(",
        RegexOptions.None, LimiteDeTiempo);

    /// <summary>Un escritor que no llama a la propagación por sí mismo, con la razón y los miembros que SÍ la llaman después de
    /// su commit. Los miembros que lo cubren se verifican: si dejan de llamarla, la prueba falla.</summary>
    private sealed record Excepcion(string Razon, string[] CubiertoPor);

    /// <summary>Clave <c>ruta relativa a src/ :: miembro</c>.</summary>
    private static readonly Dictionary<string, Excepcion> Excepciones = new(StringComparer.Ordinal)
    {
        ["Ways.Application/Articulos/ServicioDeArticulos.cs::AplicarEdicionAsync"] = new(
            "Aplica la edición dentro de la transacción del artículo; la propagación corre después del commit, fuera de la transacción " +
            "(ver PropagadorDeCostoAOrdenesDeCompra) y la llama quien abre esa transacción.",
            [
                "Ways.Application/Articulos/ServicioDeArticulos.cs::ActualizarAsync",
                "Ways.Application/Articulos/ServicioDeArticulos.Guardado.cs::GuardarEdicionAsync"
            ]),
        ["Ways.Application/Articulos/ServicioDeArticulos.cs::InsertarAltaAsync"] = new(
            "Un artículo que recién se crea no puede estar en ninguna línea de orden de compra (FK de items_orden_compra.id_articulo): " +
            "no hay nada que propagar.",
            []),
        ["Ways.Application/Compras/ServicioDeCompras.cs::ActualizarCostosNominalesAsync"] = new(
            "Escribe costo_nominal dentro de la transacción de la compra; la propagación corre después del commit y la llaman la " +
            "confirmación y la edición de una compra confirmada.",
            [
                "Ways.Application/Compras/ServicioDeCompras.cs::ConfirmarAsync",
                "Ways.Application/Compras/ServicioDeCompras.Edicion.cs::ActualizarConfirmadaAsync"
            ]),
        ["Ways.Domain/Articulos/ValoresCompartidosDeFamilia.cs::AplicarA"] = new(
            "Es la primitiva de Domain que copia los campos compartidos sobre un artículo: no persiste nada, y todo llamador en src/ " +
            "figura como escritor por su propio `.AplicarA(`.",
            [])
    };

    internal sealed record Escritor(string Ruta, string Miembro, bool LlamaALaPropagacion)
    {
        public string Clave => $"{Ruta}::{Miembro}";
    }

    private static readonly string[] CarpetasIgnoradas = ["Migraciones", "obj", "bin"];

    private static string SinComentarios(string fuente) =>
        Regex.Replace(fuente, @"//[^\r\n]*|/\*.*?\*/", string.Empty, RegexOptions.Singleline, LimiteDeTiempo);

    /// <summary>Parte la fuente en miembros: cada línea con exactamente cuatro espacios de sangría y una letra después abre uno, que
    /// llega hasta el siguiente. El nombre es el primer identificador seguido de <c>(</c> en su cabecera.</summary>
    internal static IEnumerable<(string Nombre, string Cuerpo)> Miembros(string fuenteSinComentarios)
    {
        var lineas = fuenteSinComentarios.Replace("\r\n", "\n").Split('\n');
        var inicio = new List<int>();
        for (var i = 0; i < lineas.Length; i++)
        {
            if (Regex.IsMatch(lineas[i], @"^ {4}[A-Za-z]", RegexOptions.None, LimiteDeTiempo))
            {
                inicio.Add(i);
            }
        }

        for (var m = 0; m < inicio.Count; m++)
        {
            var hasta = m + 1 < inicio.Count ? inicio[m + 1] : lineas.Length;
            var cuerpo = string.Join('\n', lineas[inicio[m]..hasta]);
            var nombre = Regex.Match(cuerpo, @"(\w+)\s*(?:<[^>()]*>)?\s*\(", RegexOptions.None, LimiteDeTiempo);
            yield return (nombre.Success ? nombre.Groups[1].Value : cuerpo.Trim().Split('\n')[0], cuerpo);
        }
    }

    /// <summary>Los miembros de <paramref name="archivos"/> (ruta relativa a <c>src/</c> con <c>/</c> y su texto) que escriben un
    /// campo de costo, y si cada uno llama a la propagación.</summary>
    internal static List<Escritor> Analizar(IEnumerable<(string Ruta, string Fuente)> archivos)
    {
        var resultado = new List<Escritor>();

        foreach (var (ruta, fuente) in archivos)
        {
            foreach (var (nombre, cuerpo) in Miembros(SinComentarios(fuente)))
            {
                if (EscritorDeCosto.IsMatch(cuerpo))
                {
                    resultado.Add(new Escritor(ruta, nombre, LlamaALaPropagacion.IsMatch(cuerpo)));
                }
            }
        }

        return [.. resultado.OrderBy(e => e.Clave, StringComparer.Ordinal)];
    }

    internal static List<(string Ruta, string Fuente)> ArchivosDeSrc()
    {
        var raiz = RaizDelRepositorio.Resolver();
        var src = Path.Combine(raiz, "src");

        return EscritoresDeFamiliasEstructuralesTests.ArchivosFuente(raiz)
            .Select(ruta => (Path.GetRelativePath(src, ruta).Replace('\\', '/'), File.ReadAllText(ruta)))
            .ToList();
    }

    /// <summary>Los escritores que no llaman a la propagación y no tienen excepción, o cuya excepción dejó de tener sentido.</summary>
    internal static List<string> Incumplimientos(
        IReadOnlyList<Escritor> escritores, IReadOnlyList<(string Ruta, string Fuente)> archivos, bool conExcepciones = true)
    {
        var problemas = new List<string>();
        var porClave = escritores.ToDictionary(e => e.Clave, StringComparer.Ordinal);

        foreach (var escritor in escritores.Where(e => !e.LlamaALaPropagacion))
        {
            if (!Excepciones.TryGetValue(escritor.Clave, out var excepcion))
            {
                problemas.Add(
                    $"{escritor.Clave} escribe el costo de un artículo y no llama a PropagadorDeCostoAOrdenesDeCompra.PropagarAsync: " +
                    "llamala después del commit, o agregalo a Excepciones con su razón.");
                continue;
            }

            foreach (var cubridor in excepcion.CubiertoPor.Where(c => !LlamaElMiembro(c, archivos)))
            {
                problemas.Add($"{escritor.Clave} dice estar cubierto por {cubridor}, que no llama a la propagación.");
            }
        }

        if (conExcepciones)
        {
            foreach (var clave in Excepciones.Keys.Where(k => !porClave.ContainsKey(k)))
            {
                problemas.Add($"La excepción {clave} ya no corresponde a ningún escritor: quitala.");
            }

            foreach (var clave in Excepciones.Keys.Where(k => porClave.TryGetValue(k, out var e) && e.LlamaALaPropagacion))
            {
                problemas.Add($"La excepción {clave} ya llama a la propagación: no necesita figurar.");
            }
        }

        return problemas;
    }

    private static bool LlamaElMiembro(string clave, IReadOnlyList<(string Ruta, string Fuente)> archivos)
    {
        var partes = clave.Split("::");
        var archivo = archivos.FirstOrDefault(a => a.Ruta == partes[0]);

        return archivo.Ruta is not null
            && Miembros(SinComentarios(archivo.Fuente)).Any(m => m.Nombre == partes[1] && LlamaALaPropagacion.IsMatch(m.Cuerpo));
    }

    // =================================================================================================
    // El código real
    // =================================================================================================

    [Fact]
    public void TodoEscritorDelCostoDeUnArticuloLlamaALaPropagacionOFiguraConSuRazon()
    {
        var archivos = ArchivosDeSrc();

        Assert.Empty(Incumplimientos(Analizar(archivos), archivos));
    }

    /// <summary>Anti-vacuidad: la red ve los escritores conocidos. Si el patrón o el partido en miembros dejan de ver alguno, la
    /// prueba anterior pasaría sin mirar nada.</summary>
    [Fact]
    public void LaRedVeLosEscritoresConocidosYLosQueLlamanALaPropagacion()
    {
        var escritores = Analizar(ArchivosDeSrc());
        var claves = escritores.Select(e => e.Clave).ToHashSet(StringComparer.Ordinal);

        foreach (var esperado in Excepciones.Keys)
        {
            Assert.Contains(esperado, claves);
        }

        var queLlaman = escritores.Where(e => e.LlamaALaPropagacion).Select(e => e.Clave).ToList();
        Assert.Contains("Ways.Application/Familias/ServicioDeAgrupacionDeFamilias.cs::AgruparAsync", queLlaman);
    }

    // =================================================================================================
    // La red falla ante un escritor que se olvida (mutación hecha prueba)
    // =================================================================================================

    private const string EscritorPlantadoSinLlamada =
        "namespace Ways.Application.Compras;\n\npublic class ImportadorDeCostos\n{\n" +
        "    public async Task ImportarAsync(Articulo articulo, decimal costo)\n    {\n" +
        "        articulo.CostoNominal = costo;\n        await db.SaveChangesAsync();\n    }\n}\n";

    [Fact]
    public void UnEscritorNuevoQueNoLlamaALaPropagacionHaceFallarLaRed()
    {
        List<(string Ruta, string Fuente)> archivos = [("Ways.Application/Compras/ImportadorDeCostos.cs", EscritorPlantadoSinLlamada)];

        var problema = Assert.Single(Incumplimientos(Analizar(archivos), archivos, conExcepciones: false));

        Assert.StartsWith("Ways.Application/Compras/ImportadorDeCostos.cs::ImportarAsync", problema);
        Assert.Contains("no llama a PropagadorDeCostoAOrdenesDeCompra.PropagarAsync", problema);
    }

    [Fact]
    public void UnEscritorNuevoQueSiLlamaALaPropagacionPasa()
    {
        var conLlamada = EscritorPlantadoSinLlamada.Replace(
            "await db.SaveChangesAsync();",
            "await db.SaveChangesAsync();\n        await PropagadorDeCostoAOrdenesDeCompra.PropagarAsync(db, 1, [articulo.Id], ahora, ct);");
        List<(string Ruta, string Fuente)> archivos = [("Ways.Application/Compras/ImportadorDeCostos.cs", conLlamada)];

        var escritores = Analizar(archivos);

        Assert.True(Assert.Single(escritores).LlamaALaPropagacion);
        Assert.Empty(Incumplimientos(escritores, archivos, conExcepciones: false));
    }

    [Fact]
    public void UnaExcepcionCubiertaPorUnMiembroQueYaNoLlamaALaPropagacionHaceFallarLaRed()
    {
        // ServicioDeArticulos.cs::AplicarEdicionAsync dice estar cubierto por ActualizarAsync: sin esa llamada, la excepción miente.
        var real = ArchivosDeSrc();
        var sinLlamada = real
            .Select(a => a.Ruta == "Ways.Application/Articulos/ServicioDeArticulos.cs"
                ? (a.Ruta, a.Fuente.Replace("PropagarCostoAOrdenesDeCompraAsync(idsConCostoCambiado", "OtraCosaAsync(idsConCostoCambiado"))
                : a)
            .ToList();

        var problemas = Incumplimientos(Analizar(sinLlamada), sinLlamada);

        Assert.Contains(problemas, p => p.Contains("cubierto por Ways.Application/Articulos/ServicioDeArticulos.cs::ActualizarAsync"));
    }

    [Theory]
    [InlineData("articulo.CostoNominal = costo;")]
    [InlineData("articulo.CostoLista = lista;")]
    [InlineData("destino.DescuentoProveedor = 0m;")]
    [InlineData("var nuevo = new Articulo { Nombre = n };")]
    [InlineData("valores.AplicarA(destino);")]
    [InlineData("comando.CommandText = \"UPDATE articulos SET costo_nominal = v.costo, updated_at = $1 \" +")]
    [InlineData("comando.CommandText = \"update articulos set descuento_proveedor = 0\";")]
    [InlineData("await q.ExecuteUpdateAsync(s => s.SetProperty(a => a.CostoNominal, 3m), ct);")]
    public void ElPatronVeCadaFormaDeEscrituraDeCosto(string fuente)
    {
        Assert.Matches(EscritorDeCosto, fuente);
    }

    [Theory]
    [InlineData("var igual = articulo.CostoNominal == costo;")]
    [InlineData("var x = articulo.CostoNominal ?? 0m;")]
    [InlineData("comando.CommandText = \"UPDATE articulos SET id_familia = NULL, updated_at = $1\";")]
    [InlineData("comando.CommandText = \"UPDATE items_orden_compra SET costo_unitario_estimado = v.costo\";")]
    [InlineData("var fila = new ArticuloEmpresa { IdArticulo = id };")]
    public void ElPatronNoVeLecturasNiOtrasColumnas(string fuente)
    {
        Assert.DoesNotMatch(EscritorDeCosto, fuente);
    }
}
