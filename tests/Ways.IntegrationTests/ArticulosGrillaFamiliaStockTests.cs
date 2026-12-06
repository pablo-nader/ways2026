using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Ways.Application.Articulos;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>GET /api/articulos/grilla</c> con familia y stock contra Postgres real. La siembra está en
/// <see cref="ArticulosGrillaFamiliaStockApoyo"/> (cinco artículos; el 4 apunta a una familia dada de baja con una
/// baja lógica real y el 3 no tiene filas de stock).
///
/// mutation-proof-tests, evidencia, cada mutación por separado: (1) se quitó <c>db.Familias.Any(...)</c> del filtro
/// <c>idFamilia</c>: falló <c>UnaFamiliaDadaDeBajaEsComoNoTenerFamilia</c>. (2) se quitó <c>!db.Familias.Any(...)</c>
/// del filtro <c>sinFamilia</c>: falló <c>SinFamiliaIncluyeLaFamiliaDadaDeBajaYElTotalCoincideConLasFilas</c>.
/// (3) <c>stock=sin</c> pasó a <c>&lt;= 0</c>: falló <c>ElFiltroDeStockSeparaConSinYNegativoSobreLaSumaDeTodasLasSucursales</c>.
/// (4) <c>stock=con</c> pasó a <c>&gt;= 0</c>: falló una prueba de la clase (1 de 13). Revertidas todas, la clase pasa entera.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosGrillaFamiliaStockTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private static readonly JsonSerializerOptions OpcionesJson = new() { PropertyNameCaseInsensitive = true };

    private readonly ArticulosGrillaFamiliaStockApoyo _apoyo = new(fixture);

    private async Task<(HttpClient Admin, ArticulosGrillaFamiliaStockApoyo.Sembrado S)> PrepararAsync(string nombre)
    {
        var e = await _apoyo.AprovisionarAsync(nombre);
        var admin = await _apoyo.ClienteAsync(e.MailAdmin, e.PasswordAdmin);
        return (admin, await _apoyo.SembrarAsync(e));
    }

    private static async Task<PaginaDeArticulosGrilla> PedirAsync(HttpClient cliente, string query) =>
        (await cliente.GetFromJsonAsync<PaginaDeArticulosGrilla>($"/api/articulos/grilla?{query}", OpcionesJson))!;

    private static List<int> PorPosicion(int[] ids, string posiciones) =>
        [.. posiciones.Split(',').Select(p => ids[int.Parse(p) - 1])];

    private static async Task<List<int>> RecorrerAsync(HttpClient cliente, string query, int tamanio = 2)
    {
        var ids = new List<int>();
        for (var pagina = 1; pagina <= 10; pagina++)
        {
            var p = await PedirAsync(cliente, $"{(query.Length == 0 ? "" : query + "&")}pagina={pagina}&tamanio={tamanio}");
            ids.AddRange(p.Items.Select(i => i.Id));
            if (pagina * tamanio >= p.Total)
            {
                break;
            }
        }

        return ids;
    }

    [Fact]
    public async Task CadaFilaTraeSuFamiliaYElStockTotalDeTodasLasSucursales()
    {
        var (admin, s) = await PrepararAsync(nameof(CadaFilaTraeSuFamiliaYElStockTotalDeTodasLasSucursales));

        var pagina = await PedirAsync(admin, "orden=codigo&direccion=ascendente");

        var esperado = new (int? IdFamilia, string? Familia, decimal Stock)[]
        {
            (s.IdLacteos, "Lácteos", 8m),
            (s.IdBebidas, "Bebidas", -2m),
            (null, null, 0m),
            (null, null, 0m),
            (s.IdLacteos, "Lácteos", 1m),
        };
        Assert.Equal(5, pagina.Total);
        Assert.Equal(s.Ids, pagina.Items.Select(i => i.Id));
        Assert.Equal(esperado, pagina.Items.Select(i => (i.IdFamilia, i.Familia, i.Stock)));
    }

    [Fact]
    public async Task UnaFamiliaDadaDeBajaEsComoNoTenerFamilia()
    {
        var (admin, s) = await PrepararAsync(nameof(UnaFamiliaDadaDeBajaEsComoNoTenerFamilia));

        var porId = await PedirAsync(admin, $"idFamilia={s.IdFamiliaDeBaja}");
        var fila = (await PedirAsync(admin, "nombre=4")).Items.Single();

        Assert.Equal(0, porId.Total);
        Assert.Empty(porId.Items);
        Assert.Null(fila.IdFamilia);
        Assert.Null(fila.Familia);
    }

    [Fact]
    public async Task SinFamiliaIncluyeLaFamiliaDadaDeBajaYElTotalCoincideConLasFilas()
    {
        var (admin, s) = await PrepararAsync(nameof(SinFamiliaIncluyeLaFamiliaDadaDeBajaYElTotalCoincideConLasFilas));

        var pagina = await PedirAsync(admin, "sinFamilia=true&orden=codigo&direccion=ascendente&tamanio=25");

        Assert.Equal(PorPosicion(s.Ids, "3,4"), pagina.Items.Select(i => i.Id));
        Assert.Equal(pagina.Items.Count, pagina.Total);
    }

    [Fact]
    public async Task IdFamiliaTraeSoloLosMiembrosDeEsaFamiliaVisible()
    {
        var (admin, s) = await PrepararAsync(nameof(IdFamiliaTraeSoloLosMiembrosDeEsaFamiliaVisible));

        var pagina = await PedirAsync(admin, $"idFamilia={s.IdLacteos}&orden=codigo&direccion=ascendente");

        Assert.Equal(PorPosicion(s.Ids, "1,5"), pagina.Items.Select(i => i.Id));
        Assert.Equal(2, pagina.Total);
    }

    [Fact]
    public async Task ElFiltroDeStockSeparaConSinYNegativoSobreLaSumaDeTodasLasSucursales()
    {
        var (admin, s) = await PrepararAsync(nameof(ElFiltroDeStockSeparaConSinYNegativoSobreLaSumaDeTodasLasSucursales));

        var con = await PedirAsync(admin, "stock=con&orden=codigo&direccion=ascendente");
        var sin = await PedirAsync(admin, "stock=sin&orden=codigo&direccion=ascendente");
        var negativo = await PedirAsync(admin, "stock=negativo&orden=codigo&direccion=ascendente");

        // La fila 4 tiene filas de stock (4 y -4) que suman 0: es "sin"; la 3 no tiene filas: también "sin".
        Assert.Equal(PorPosicion(s.Ids, "1,5"), con.Items.Select(i => i.Id));
        Assert.Equal(2, con.Total);
        Assert.Equal(PorPosicion(s.Ids, "3,4"), sin.Items.Select(i => i.Id));
        Assert.Equal(2, sin.Total);
        Assert.Equal(PorPosicion(s.Ids, "2"), negativo.Items.Select(i => i.Id));
        Assert.Equal(1, negativo.Total);
    }

    [Fact]
    public async Task ElFiltroDeStockSeCombinaConFamilia()
    {
        var (admin, s) = await PrepararAsync(nameof(ElFiltroDeStockSeCombinaConFamilia));

        var pagina = await PedirAsync(admin, $"stock=con&idFamilia={s.IdBebidas}");

        Assert.Empty(pagina.Items);
        Assert.Equal(0, pagina.Total);
    }

    [Theory]
    [InlineData("familia", "ascendente", "2,1,5,3,4")]
    [InlineData("familia", "descendente", "1,5,2,3,4")]
    [InlineData("stock", "ascendente", "2,3,4,5,1")]
    [InlineData("stock", "descendente", "1,5,3,4,2")]
    public async Task OrdenarPorFamiliaOStockOrdenaTodoElConjuntoAtravesDeLasPaginas(string orden, string direccion, string esperado)
    {
        var (admin, s) = await PrepararAsync($"Orden{orden}{direccion}");

        var obtenido = await RecorrerAsync(admin, $"orden={orden}&direccion={direccion}");

        Assert.Equal(PorPosicion(s.Ids, esperado), obtenido);
    }

    [Theory]
    [InlineData("idFamilia=1&sinFamilia=true", "filtro_familia_ambiguo")]
    [InlineData("stock=todos", "filtro_stock_invalido")]
    [InlineData("stock=CON", "filtro_stock_invalido")]
    public async Task UnFiltroInvalidoSeRechazaConCuatrocientos(string query, string codigoEsperado)
    {
        var e = await _apoyo.AprovisionarAsync($"Rechazo{codigoEsperado}{query.Length}");
        using var admin = await _apoyo.ClienteAsync(e.MailAdmin, e.PasswordAdmin);

        var respuesta = await admin.GetAsync($"/api/articulos/grilla?{query}");

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(codigoEsperado, problema.GetProperty("codigo").GetString());
    }
}
