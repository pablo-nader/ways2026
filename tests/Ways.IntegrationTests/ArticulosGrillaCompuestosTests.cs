using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Ways.Application.Articulos;
using Ways.Domain.Composicion;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeCompuestos;

namespace Ways.IntegrationTests;

/// <summary>El stock de un compuesto en la grilla de artículos: cuántos se arman en cada sucursal con su stock,
/// sumados.</summary>
public class ArticulosGrillaCompuestosTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeCompuestos apoyo = new(fixture);

    private static async Task<PaginaDeArticulosGrilla> GrillaAsync(Local local, string query = "")
    {
        var respuesta = await local.Admin.GetAsync($"/api/articulos/grilla?tamanio=100{query}");
        await ExigirAsync(respuesta, HttpStatusCode.OK);
        return (await respuesta.Content.ReadFromJsonAsync<PaginaDeArticulosGrilla>(ApoyoDeFamilias.OpcionesJson))!;
    }

    private async Task<int> SegundaSucursalAsync(Local local)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var idEmpresa = await db.Sucursales.Where(s => s.Id == local.IdSucursal).Select(s => s.IdEmpresa).SingleAsync();
        var ahora = DateTimeOffset.UtcNow;
        var sucursal = new Sucursal
        {
            IdTenant = local.E.IdTenant, IdEmpresa = idEmpresa, Nombre = "Sucursal 2", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Sucursales.Add(sucursal);
        await db.SaveChangesAsync();
        return sucursal.Id;
    }

    private async Task StockEnAsync(Local local, int idSucursal, int idArticulo, decimal cantidad)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.Stock.Add(new Stock
        {
            IdTenant = local.E.IdTenant, IdSucursal = idSucursal, IdArticulo = idArticulo, Cantidad = cantidad
        });
        await db.SaveChangesAsync();
    }

    /// <summary>Stock mostrado: N1 = -1, C0 = 0, CR = 0, N2 = 2, C3 = 3, N4 = 4, CN = 6, N9 = 9. C3 (1 pan + 2 fetas) arma 1
    /// en la sucursal del punto de venta y 2 en la otra. C0 usa un componente en negativo. CR tiene 40 <c>miga</c> solo en
    /// la primera y 20 <c>jamon</c> solo en la otra. CN usa <c>queso</c>: -5 en la primera y 6 en la otra.</summary>
    private async Task<(Local Local, Dictionary<string, int> Ids)> SembrarAsync(string nombre)
    {
        var local = await apoyo.PrepararAsync(nombre);
        var otra = await SegundaSucursalAsync(local);

        var ids = new Dictionary<string, int>
        {
            ["N1"] = await apoyo.ArticuloAsync(local, "N1", stock: -1m),
            ["N2"] = await apoyo.ArticuloAsync(local, "N2", stock: 2m),
            ["N4"] = await apoyo.ArticuloAsync(local, "N4", stock: 4m),
            ["N9"] = await apoyo.ArticuloAsync(local, "N9", stock: 9m),
            ["pan"] = await apoyo.ArticuloAsync(local, "pan", stock: 1m),
            ["feta"] = await apoyo.ArticuloAsync(local, "feta", stock: 3m),
            ["C3"] = await apoyo.ArticuloAsync(local, "C3"),
            ["C0"] = await apoyo.ArticuloAsync(local, "C0"),
            ["miga"] = await apoyo.ArticuloAsync(local, "miga", stock: 40m),
            ["jamon"] = await apoyo.ArticuloAsync(local, "jamon"),
            ["CR"] = await apoyo.ArticuloAsync(local, "CR"),
            ["queso"] = await apoyo.ArticuloAsync(local, "queso", stock: -5m),
            ["CN"] = await apoyo.ArticuloAsync(local, "CN"),
        };
        await StockEnAsync(local, otra, ids["pan"], 2m);
        await StockEnAsync(local, otra, ids["feta"], 4m);
        await StockEnAsync(local, otra, ids["jamon"], 20m);
        await StockEnAsync(local, otra, ids["queso"], 6m);

        await RecetaAsync(local, ids["C3"], (ids["pan"], 1m), (ids["feta"], 2m));
        await RecetaAsync(local, ids["C0"], (ids["N1"], 1m), (ids["pan"], 1m));
        await RecetaAsync(local, ids["CR"], (ids["miga"], 1m), (ids["jamon"], 1m));
        await RecetaAsync(local, ids["CN"], (ids["queso"], 1m));

        return (local, ids);
    }

    private static string[] SinComponentes(PaginaDeArticulosGrilla pagina) =>
        [.. pagina.Items.Select(f => f.Nombre).Where(n => n is not ("pan" or "feta" or "miga" or "jamon" or "queso"))];

    [Fact]
    public async Task UnCompuestoTraeLaSumaDeLoQueSeArmaEnCadaSucursal()
    {
        var (local, ids) = await SembrarAsync("GrillaCompuestoCalculo");
        using var _ = local;

        var filas = (await GrillaAsync(local)).Items.ToDictionary(f => f.Nombre);

        Assert.True(filas["C3"].EsCompuesto);
        Assert.Equal(3L, filas["C3"].AlcanzaPara);
        Assert.Equal(0m, filas["C3"].Stock);
        Assert.Equal(0L, filas["C0"].AlcanzaPara);
        Assert.Equal(0L, filas["CR"].AlcanzaPara);
        Assert.Equal(6L, filas["CN"].AlcanzaPara);
        Assert.False(filas["pan"].EsCompuesto);
        Assert.Null(filas["pan"].AlcanzaPara);
        Assert.Equal(3m, filas["pan"].Stock);
        Assert.Equal(-1m, filas["N1"].Stock);

        // La ficha mira la sucursal del punto de venta, donde hay un solo pan.
        Assert.Equal(1L, (await ComposicionAsync(local.Admin, ids["C3"], local.E.IdPuntoVenta)).AlcanzaPara);
    }

    [Theory]
    [InlineData("ascendente", "N1,C0,CR,N2,C3,N4,CN,N9")]
    [InlineData("descendente", "N9,CN,N4,C3,N2,C0,CR,N1")]
    public async Task OrdenarPorStockUsaCuantosSeArmanEnLosCompuestos(string direccion, string esperado)
    {
        var (local, ids) = await SembrarAsync($"GrillaCompuestoOrden{direccion}");
        using var _ = local;
        // Las páginas son de dos para que el orden tenga que resolverse antes de paginar; los componentes por los que no se
        // pregunta se descartan del recorrido.
        var nombres = new List<string>();

        for (var pagina = 1; pagina <= 7; pagina++)
        {
            var respuesta = await local.Admin.GetAsync(
                $"/api/articulos/grilla?orden=stock&direccion={direccion}&tamanio=2&pagina={pagina}");
            await ExigirAsync(respuesta, HttpStatusCode.OK);
            var leida = (await respuesta.Content.ReadFromJsonAsync<PaginaDeArticulosGrilla>(ApoyoDeFamilias.OpcionesJson))!;
            nombres.AddRange(SinComponentes(leida));
        }

        Assert.Equal(esperado, string.Join(',', nombres));
    }

    [Theory]
    [InlineData("con", "C3,CN,N2,N4,N9")]
    [InlineData("sin", "C0,CR")]
    [InlineData("negativo", "N1")]
    public async Task ElFiltroDeStockUsaCuantosSeArmanEnLosCompuestos(string filtro, string esperado)
    {
        var (local, ids) = await SembrarAsync($"GrillaCompuestoFiltro{filtro}");
        using var _ = local;

        var pagina = await GrillaAsync(local, $"&stock={filtro}");

        Assert.Equal(esperado, string.Join(',', SinComponentes(pagina)));
        Assert.Equal(pagina.Items.Count, pagina.Total);
    }

    /// <summary>Los filtros y el orden por precio se resuelven en memoria. Todos los precios son iguales, así que el orden
    /// por precio desempata por id.</summary>
    [Theory]
    [InlineData("&orden=precio", "N1,N2,N4,N9,C3,C0,CR,CN")]
    [InlineData("&precioDesde=1", "C0,C3,CN,CR,N1,N2,N4,N9")]
    [InlineData("&orden=precio&stock=con", "N2,N4,N9,C3,CN")]
    public async Task ElCaminoEnMemoriaTraeCuantosSeArmanEnLosCompuestos(string consulta, string esperado)
    {
        var (local, _) = await SembrarAsync("GrillaCompuestoPrecio");
        using var __ = local;

        var pagina = await GrillaAsync(local, consulta);

        Assert.Equal(esperado, string.Join(',', SinComponentes(pagina)));
        var filas = pagina.Items.ToDictionary(f => f.Nombre);
        Assert.True(filas["C3"].EsCompuesto);
        Assert.Equal(3L, filas["C3"].AlcanzaPara);
        Assert.False(filas["N2"].EsCompuesto);
        Assert.Null(filas["N2"].AlcanzaPara);
        if (filas.TryGetValue("C0", out var sinStock))
        {
            Assert.True(sinStock.EsCompuesto);
            Assert.Equal(0L, sinStock.AlcanzaPara);
        }
    }

    [Fact]
    public async Task ElExportMuestraCuantosSeArmanEnLosCompuestos()
    {
        var (local, _) = await SembrarAsync("GrillaCompuestoExport");
        using var __ = local;

        var respuesta = await local.Admin.GetAsync("/api/articulos/grilla/export?orden=stock&direccion=descendente&formato=xlsx");
        await ExigirAsync(respuesta, HttpStatusCode.OK);

        var stock = await CeldasDeStockAsync(respuesta);

        Assert.Equal(3m, stock["C3"].GetValue<decimal>());
        Assert.Equal(0m, stock["C0"].GetValue<decimal>());
        Assert.Equal(0m, stock["CR"].GetValue<decimal>());
        Assert.Equal(6m, stock["CN"].GetValue<decimal>());
        Assert.Equal(3m, stock["pan"].GetValue<decimal>());

        var sinStock = await local.Admin.GetAsync("/api/articulos/grilla/export?stock=sin&formato=xlsx");
        await ExigirAsync(sinStock, HttpStatusCode.OK);
        Assert.Equal(["C0", "CR"], (await CeldasDeStockAsync(sinStock)).Keys.Order(StringComparer.Ordinal));
    }

    private static async Task<Dictionary<string, IXLCell>> CeldasDeStockAsync(HttpResponseMessage respuesta)
    {
        var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();
        var encabezado = hoja.RowsUsed().First(f => f.Cell(2).GetString() == "Nombre");
        var columnaStock = encabezado.CellsUsed().Single(c => c.GetString() == "Stock").Address.ColumnNumber;
        return hoja.RowsUsed()
            .Where(f => f.RowNumber() > encabezado.RowNumber())
            .ToDictionary(f => f.Cell(2).GetString(), f => f.Cell(columnaStock));
    }

    [Fact]
    public async Task ConUnaSolaSucursalLaGrillaCoincideConLaFicha()
    {
        using var local = await apoyo.PrepararAsync("GrillaCompuestoUnaSucursal");
        var pan = await apoyo.ArticuloAsync(local, "pan", stock: 5m);
        var feta = await apoyo.ArticuloAsync(local, "feta", stock: 7m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (pan, 1m), (feta, 2m));

        var fila = (await GrillaAsync(local)).Items.Single(f => f.Id == compuesto);

        Assert.Equal(3L, fila.AlcanzaPara);
        Assert.Equal(3L, (await ComposicionAsync(local.Admin, compuesto, local.E.IdPuntoVenta)).AlcanzaPara);
    }

    /// <summary>La API exige al menos un componente, así que la receta de solo conceptos se siembra sobre la base.</summary>
    private async Task<int> CompuestoDeConceptosAsync(Local local, string nombre)
    {
        var compuesto = await apoyo.ArticuloAsync(local, nombre);
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.ArticulosComponentes.Add(new ArticuloComponente
        {
            IdTenant = local.E.IdTenant, IdArticulo = compuesto, Concepto = "film", CostoUnitario = 1m, Cantidad = 1m
        });
        await db.SaveChangesAsync();
        return compuesto;
    }

    [Fact]
    public async Task ElExportDejaVaciaLaCeldaDeStockDeUnaRecetaSoloConConceptos()
    {
        using var local = await apoyo.PrepararAsync("GrillaCompuestoExportConceptos");
        await CompuestoDeConceptosAsync(local, "A-solo-conceptos");
        await apoyo.ArticuloAsync(local, "B-con", stock: 1m);

        var respuesta = await local.Admin.GetAsync("/api/articulos/grilla/export?formato=xlsx");
        await ExigirAsync(respuesta, HttpStatusCode.OK);
        var stock = await CeldasDeStockAsync(respuesta);

        Assert.True(stock["A-solo-conceptos"].IsEmpty());
        Assert.Equal(1m, stock["B-con"].GetValue<decimal>());
    }

    /// <summary>Anota los comandos de lectura y, de los que leen recetas, los enteros que reciben como parámetro.</summary>
    private sealed class RegistroDeLecturas : DbCommandInterceptor
    {
        public int Lecturas { get; private set; }

        public HashSet<int> ParametrosDeRecetas { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Lecturas++;
            if (command.CommandText.Contains("articulos_componentes", StringComparison.Ordinal))
            {
                foreach (DbParameter parametro in command.Parameters)
                {
                    ParametrosDeRecetas.UnionWith(parametro.Value switch
                    {
                        int uno => [uno],
                        IEnumerable<int> varios => varios,
                        _ => []
                    });
                }
            }

            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    [Theory]
    [InlineData("/api/articulos/grilla?tamanio=1")]
    [InlineData("/api/articulos/grilla?tamanio=1&orden=precio")]
    [InlineData("/api/articulos/grilla/export?formato=xlsx&nombre=dentro")]
    public async Task SinFiltroNiOrdenDeStockSoloSeLeenLasRecetasDeLasFilasDevueltas(string url)
    {
        using var local = await apoyo.PrepararAsync("GrillaCompuestoRecetasDePagina");
        // La consulta de recetas también recibe el id del tenant: los ids de artículo tienen que quedar por encima para no
        // confundirse con él.
        var relleno = 0;
        while (await apoyo.ArticuloAsync(local, $"R-relleno-{relleno++}") <= local.E.IdTenant)
        {
        }

        var componente = await apoyo.ArticuloAsync(local, "M-componente", stock: 5m);
        var dentro = await apoyo.ArticuloAsync(local, "A-dentro");
        var fuera = await apoyo.ArticuloAsync(local, "Z-fuera");
        // El orden por precio desempata por id: "A-dentro" tiene que ir antes que el componente en la primera página.
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.Precios.Where(p => p.IdArticulo == dentro).ExecuteUpdateAsync(s => s.SetProperty(p => p.Monto, 1m));
        }

        await RecetaAsync(local, fuera, (componente, 1m));
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            db.ArticulosComponentes.Add(new ArticuloComponente
            {
                IdTenant = local.E.IdTenant, IdArticulo = dentro, IdComponente = componente, Cantidad = 1m
            });
            await db.SaveChangesAsync();
        }

        var registro = new RegistroDeLecturas();
        var (host, cliente) = await ApoyoDeAgrupacion.ClienteDeUnHostConAsync(fixture, local.E, registro);
        await using var _ = host;
        using var __ = cliente;

        await ExigirAsync(await cliente.GetAsync(url), HttpStatusCode.OK);

        Assert.Contains(dentro, registro.ParametrosDeRecetas);
        Assert.DoesNotContain(fuera, registro.ParametrosDeRecetas);
    }

    [Theory]
    [InlineData("/api/articulos/grilla?tamanio=100")]
    [InlineData("/api/articulos/grilla?tamanio=100&orden=stock")]
    [InlineData("/api/articulos/grilla?tamanio=100&orden=precio")]
    [InlineData("/api/articulos/grilla/export?formato=xlsx")]
    public async Task LasLecturasNoCrecenConLaCantidadDeCompuestos(string url)
    {
        using var local = await apoyo.PrepararAsync("GrillaCompuestoLecturas");
        var componente = await apoyo.ArticuloAsync(local, "componente", stock: 5m);
        await RecetaAsync(local, await apoyo.ArticuloAsync(local, "C1"), (componente, 1m));
        var registro = new RegistroDeLecturas();
        var (host, cliente) = await ApoyoDeAgrupacion.ClienteDeUnHostConAsync(fixture, local.E, registro);
        await using var _ = host;
        using var __ = cliente;

        async Task<int> MedirAsync()
        {
            var antes = registro.Lecturas;
            await ExigirAsync(await cliente.GetAsync(url), HttpStatusCode.OK);
            return registro.Lecturas - antes;
        }

        var conUno = await MedirAsync();
        foreach (var nombre in new[] { "C2", "C3", "C4" })
        {
            await RecetaAsync(local, await apoyo.ArticuloAsync(local, nombre), (componente, 1m));
        }

        Assert.True(conUno > 0, "El interceptor no vio ninguna lectura.");
        Assert.Equal(conUno, await MedirAsync());
    }

    [Fact]
    public async Task UnaRecetaSoloConConceptosNoTieneNumeroNiEntraEnLosFiltrosDeStock()
    {
        using var local = await apoyo.PrepararAsync("GrillaCompuestoConceptos");
        var compuesto = await CompuestoDeConceptosAsync(local, "A-solo-conceptos");
        await apoyo.ArticuloAsync(local, "B-con", stock: 1m);

        var fila = (await GrillaAsync(local)).Items.Single(f => f.Id == compuesto);
        Assert.True(fila.EsCompuesto);
        Assert.Null(fila.AlcanzaPara);
        Assert.Null((await ComposicionAsync(local.Admin, compuesto, local.E.IdPuntoVenta)).AlcanzaPara);

        foreach (var direccion in new[] { "ascendente", "descendente" })
        {
            var ordenadas = await GrillaAsync(local, $"&orden=stock&direccion={direccion}");
            Assert.Equal(compuesto, ordenadas.Items[^1].Id);
        }

        foreach (var filtro in new[] { "con", "sin", "negativo" })
        {
            Assert.DoesNotContain((await GrillaAsync(local, $"&stock={filtro}")).Items, f => f.Id == compuesto);
        }
    }
}
