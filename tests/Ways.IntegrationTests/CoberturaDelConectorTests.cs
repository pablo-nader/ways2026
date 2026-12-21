using System.Reflection;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol.Server;
using Ways.Api.ConectorMcp;
using static Ways.IntegrationTests.CatalogoDeCoberturaDelConector;

namespace Ways.IntegrationTests;

/// <summary>
/// "100% gestionable por MCP" se mide así: cada endpoint de la API figura en el catálogo, cubierto por una herramienta
/// publicada, excluido con su motivo o pendiente de una etapa del plan. Un endpoint nuevo sin clasificar rompe esta prueba.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class CoberturaDelConectorTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private static readonly string[] EtapasValidas = ["E1", "E2", "E3", "E4", "E5", "E6", "E7", "E8", "E9"];

    private static readonly HashSet<string> HerramientasPublicadas =
    [
        .. typeof(RegistroDelConectorMcp).Assembly.GetTypes()
            .SelectMany(t => t.GetMethods(BindingFlags.Public | BindingFlags.Static | BindingFlags.Instance))
            .Select(m => m.GetCustomAttribute<McpServerToolAttribute>()?.Name)
            .OfType<string>()
    ];

    private HashSet<(string Metodo, string Plantilla)> EndpointsReales()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();
        var reales = new HashSet<(string, string)>();

        foreach (var endpoint in fuente.Endpoints.OfType<RouteEndpoint>())
        {
            var metodos = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods;
            if (metodos is null)
            {
                continue;
            }

            reales.Add((metodos.Single(), endpoint.RoutePattern.RawText ?? string.Empty));
        }

        return reales;
    }

    [Fact]
    public void TodoEndpointDeLaApiEstaClasificado()
    {
        var sinClasificar = EndpointsReales()
            .Where(e => !Entradas.ContainsKey(e))
            .Select(e => $"{e.Metodo} {e.Plantilla}")
            .Order(StringComparer.Ordinal)
            .ToList();

        Assert.True(
            sinClasificar.Count == 0,
            $"Endpoint(s) sin clasificar en CatalogoDeCoberturaDelConector: {string.Join(", ", sinClasificar)}");
    }

    [Fact]
    public void NingunaEntradaDelCatalogoApuntaAUnEndpointQueNoExiste()
    {
        var reales = EndpointsReales();
        var huerfanas = Entradas.Keys
            .Where(k => !reales.Contains(k))
            .Select(k => $"{k.Metodo} {k.Plantilla}")
            .Order(StringComparer.Ordinal)
            .ToList();

        Assert.True(huerfanas.Count == 0, $"Entradas sin endpoint: {string.Join(", ", huerfanas)}");
    }

    [Fact]
    public void TodaHerramientaCubiertaSePublicaYTodaPendienteTieneEtapaYTodaExclusionMotivo()
    {
        var problemas = new List<string>();

        foreach (var (clave, clasificacion) in Entradas)
        {
            var nombre = $"{clave.Metodo} {clave.Plantilla}";
            switch (clasificacion)
            {
                case CubiertoPor c when !HerramientasPublicadas.Contains(c.Herramienta):
                    problemas.Add($"{nombre}: la herramienta {c.Herramienta} no se publica");
                    break;
                case PendienteEn p when !EtapasValidas.Contains(p.Etapa):
                    problemas.Add($"{nombre}: etapa {p.Etapa} inválida");
                    break;
                case ExcluidoPor x when string.IsNullOrWhiteSpace(x.Motivo):
                    problemas.Add($"{nombre}: exclusión sin motivo");
                    break;
            }
        }

        Assert.True(problemas.Count == 0, string.Join("; ", problemas));
    }

    [Fact]
    public void TodaHerramientaPublicadaCubreAlMenosUnEndpointDelCatalogo()
    {
        var usadas = Entradas.Values.OfType<CubiertoPor>().Select(c => c.Herramienta).ToHashSet();

        // Las que no operan ningún endpoint se declaran con su motivo: ni sobra ni falta ninguna.
        Assert.Equal(
            HerramientasSinEndpoint.Keys.Order(StringComparer.Ordinal),
            HerramientasPublicadas.Except(usadas).Order(StringComparer.Ordinal));
        Assert.All(HerramientasSinEndpoint.Values, motivo => Assert.False(string.IsNullOrWhiteSpace(motivo)));
    }
}
