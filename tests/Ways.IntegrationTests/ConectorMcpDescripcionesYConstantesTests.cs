using System.ComponentModel;
using System.Globalization;
using System.Reflection;
using System.Text.RegularExpressions;
using ModelContextProtocol.Server;
using Ways.Api.ConectorMcp;
using Ways.Application.Asistente;
using Ways.Application.Reportes;
using Ways.Domain.Asistente;
using Ways.Domain.Reportes;

namespace Ways.IntegrationTests;

/// <summary>
/// Los límites numéricos que las descripciones de las herramientas le prometen a Claude (candidatos, palabras,
/// letras, filas, días y líneas) salen de las constantes que el código aplica. Una <c>[Description]</c> solo
/// admite una expresión constante y un <c>int</c> no se interpola en una <c>const string</c>, así que el texto
/// sigue escrito a mano y esta prueba lo compara con la constante: cambiar el límite sin cambiar la prosa, o al
/// revés, la rompe.
/// </summary>
public partial class ConectorMcpDescripcionesYConstantesTests
{
    private static readonly MethodInfo[] Herramientas = [.. typeof(RegistroDelConectorMcp).Assembly.GetTypes()
        .Where(t => t.GetCustomAttribute<McpServerToolTypeAttribute>() is not null)
        .SelectMany(t => t.GetMethods(BindingFlags.Public | BindingFlags.Static))
        .Where(m => m.GetCustomAttribute<McpServerToolAttribute>() is not null)];

    /// <summary>El tope del rango de fechas lo aplica <c>RangoDeReporte</c> con una constante privada del dominio; se
    /// lee por reflexión para no publicarla solo por esta prueba.</summary>
    private static readonly int SpanMaximoEnDias = (int)typeof(RangoDeReporte)
        .GetField("SpanMaximoEnDias", BindingFlags.NonPublic | BindingFlags.Static)!
        .GetRawConstantValue()!;

    private static MethodInfo Herramienta(string nombre) =>
        Herramientas.Single(m => m.GetCustomAttribute<McpServerToolAttribute>()!.Name == nombre);

    private static string Descripcion(string herramienta, string? parametro = null)
    {
        var metodo = Herramienta(herramienta);
        var conDescripcion = parametro is null
            ? (ICustomAttributeProvider)metodo
            : metodo.GetParameters().Single(p => p.Name == parametro);
        return conDescripcion.GetCustomAttributes(typeof(DescriptionAttribute), false)
            .Cast<DescriptionAttribute>().Single().Description;
    }

    private static string Instrucciones() =>
        (string)typeof(RegistroDelConectorMcp)
            .GetField("Instrucciones", BindingFlags.NonPublic | BindingFlags.Static)!
            .GetRawConstantValue()!;

    /// <summary>El tope de página vive en una clase interna del conector.</summary>
    private static readonly int MaximoDePagina = (int)typeof(RegistroDelConectorMcp).Assembly
        .GetType("Ways.Api.ConectorMcp.TextosDeConsulta")!
        .GetField("MaximoDePagina")!
        .GetRawConstantValue()!;

    public static TheoryData<string, string?, string> Fragmentos()
    {
        var datos = new TheoryData<string, string?, string>
        {
            {
                "buscar_articulos", null,
                $"las primeras {HerramientasDeCompras.MaximoDePalabras} de al menos " +
                $"{HerramientasDeCompras.MinimoDeLetrasPorPalabra} letras"
            },
            { "buscar_articulos", null, $"hasta {HerramientasDeCompras.MaximoDeCandidatosPorLinea} candidatos" },
            { "buscar_articulos", null, $"Hasta {HerramientasDeCompras.MaximoDeLineas} líneas." },
            { "crear_borrador_de_compra", "lineas", $"hasta {ArmadoDelBorradorDeCompra.MaximoDeLineas}." },
            {
                "articulo_info", null,
                $"devuelve hasta {ServicioDeConsultasDeVentas.MaximoDeOpcionesListadasEnUnError} para que se elija"
            },
            { "articulo_info", null, $"de los últimos {ServicioDeFichaDeArticulo.DiasDeVentas} días contando hoy" },
            {
                "articulo_info", "compras",
                $"de 1 a {ServicioDeFichaDeArticulo.ComprasMaximas}. " +
                $"Por defecto {ServicioDeFichaDeArticulo.ComprasPorDefecto}."
            },
            {
                "ventas_resumen", null,
                $"abarca {ServicioDeConsultasDeVentas.DiasMaximosDeLaTablaPorDia} días distintos o menos"
            }
        };

        datos.Add("listar_articulos", null, $"páginas de {HerramientasDeArticulos.TopeDeArticulos} artículos");
        datos.Add("detalle_de_articulo", null, $"hasta {HerramientasDeArticulos.TopeDeFilasDeDetalle} filas");
        datos.Add("catalogos", null, $"hasta {HerramientasDeTablasDeCatalogo.TopeDeElementos} elementos");
        datos.Add("ofertas_y_combos", null, $"hasta {HerramientasDeTablasDeCatalogo.TopeDeOfertas} ofertas o combos");
        datos.Add("familias", null, $"hasta {HerramientasDeTablasDeCatalogo.TopeDeFamilias} familias o artículos");
        datos.Add(
            "stock_de_articulo", null,
            $"hasta {HerramientasDeStock.TopeDeSucursales} sucursales y {HerramientasDeStock.TopeDeLotes} lotes");
        datos.Add(
            "movimientos_de_stock", null,
            $"Devuelve {HerramientasDeStock.LimiteDeMovimientosPorDefecto} por defecto y hasta {HerramientasDeStock.LimiteDeMovimientos}");
        datos.Add("movimientos_de_stock", null, $"como máximo {SpanMaximoEnDias} días");
        datos.Add(
            "movimientos_de_stock", "limite",
            $"de 1 a {HerramientasDeStock.LimiteDeMovimientos}. Por defecto {HerramientasDeStock.LimiteDeMovimientosPorDefecto}.");
        datos.Add("proveedor_info", null, $"hasta {HerramientasDeTerceros.TopeDeMovimientos} filas");
        datos.Add("cliente_info", null, $"hasta {HerramientasDeTerceros.TopeDeMovimientos} filas");
        datos.Add("buscar_clientes", null, $"páginas de {HerramientasDeTerceros.TopeDeClientes} clientes");
        datos.Add(
            "organizacion", null,
            $"hasta {HerramientasDeOrganizacion.TopeDeFilas} filas, o páginas de {HerramientasDeOrganizacion.TopeDeUsuarios} usuarios");

        datos.Add("proveedor_info", null, $"lista hasta {HerramientasDeTerceros.TopeDeProveedoresCandidatos} para elegir");
        foreach (var paginada in new[] { "listar_articulos", "buscar_clientes", "proveedor_info", "organizacion" })
        {
            datos.Add(paginada, "pagina", $"desde 1 y hasta {MaximoDePagina}.");
        }

        foreach (var ventas in new[] { "ventas_resumen", "ventas_agrupadas", "ventas_por_articulo" })
        {
            datos.Add(ventas, null, $"como máximo {SpanMaximoEnDias} días");
            datos.Add(ventas, "desde", $"como máximo {SpanMaximoEnDias} días después.");
        }

        foreach (var conLimite in new[] { "ventas_agrupadas", "ventas_por_articulo" })
        {
            datos.Add(
                conLimite, "limite",
                $"de 1 a {HerramientasDeVentas.LimiteMaximo}. Por defecto {HerramientasDeVentas.LimitePorDefecto}.");
        }

        return datos;
    }

    [Theory]
    [MemberData(nameof(Fragmentos))]
    public void LaDescripcionDiceElNumeroDeSuConstante(string herramienta, string? parametro, string fragmento) =>
        Assert.Contains(fragmento, Descripcion(herramienta, parametro), StringComparison.Ordinal);

    /// <summary>Cada "N días" de las instrucciones es el tope del rango de las consultas de ventas o la ventana de
    /// ventas de la ficha, y cada uno aparece.</summary>
    [Fact]
    public void LosDiasQueNombranLasInstruccionesSalenDeSusConstantes()
    {
        var dias = DiasNombrados().Matches(Instrucciones())
            .Select(m => int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture))
            .ToHashSet();

        Assert.Equal(
            new[] { ServicioDeFichaDeArticulo.DiasDeVentas, SpanMaximoEnDias }.Order(),
            dias.Order());
    }

    [GeneratedRegex(@"(\d+) días")]
    private static partial Regex DiasNombrados();
}
