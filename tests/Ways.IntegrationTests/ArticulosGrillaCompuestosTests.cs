using System.Net;
using System.Net.Http.Json;
using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Articulos;
using Ways.Domain.Composicion;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeCompuestos;

namespace Ways.IntegrationTests;

/// <summary>El stock de un compuesto en la grilla de artículos: cuántos se arman con el stock total de sus componentes.</summary>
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

    /// <summary>Stock mostrado: N1 = -1, C0 = 0, N2 = 2, C3 = 3, N4 = 4, N9 = 9. <c>pan</c> suma 3 entre dos sucursales (1 en la del
    /// punto de venta) y <c>feta</c> 7, así que C3 (1 pan + 2 fetas) arma 3; C0 usa un componente en negativo.</summary>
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
            ["feta"] = await apoyo.ArticuloAsync(local, "feta", stock: 7m),
            ["C3"] = await apoyo.ArticuloAsync(local, "C3"),
            ["C0"] = await apoyo.ArticuloAsync(local, "C0"),
        };
        await StockEnAsync(local, otra, ids["pan"], 2m);

        await RecetaAsync(local, ids["C3"], (ids["pan"], 1m), (ids["feta"], 2m));
        await RecetaAsync(local, ids["C0"], (ids["N1"], 1m), (ids["pan"], 1m));

        return (local, ids);
    }

    private static string[] SinComponentes(PaginaDeArticulosGrilla pagina) =>
        [.. pagina.Items.Select(f => f.Nombre).Where(n => n is not ("pan" or "feta"))];

    [Fact]
    public async Task UnCompuestoTraeCuantosSeArmanConElStockTotalDeSusComponentes()
    {
        var (local, ids) = await SembrarAsync("GrillaCompuestoCalculo");
        using var _ = local;

        var filas = (await GrillaAsync(local)).Items.ToDictionary(f => f.Nombre);

        Assert.True(filas["C3"].EsCompuesto);
        Assert.Equal(3L, filas["C3"].AlcanzaPara);
        Assert.Equal(0m, filas["C3"].Stock);
        Assert.Equal(0L, filas["C0"].AlcanzaPara);
        Assert.False(filas["pan"].EsCompuesto);
        Assert.Null(filas["pan"].AlcanzaPara);
        Assert.Equal(3m, filas["pan"].Stock);
        Assert.Equal(-1m, filas["N1"].Stock);

        // La ficha mira la sucursal del punto de venta, donde hay un solo pan.
        Assert.Equal(1L, (await ComposicionAsync(local.Admin, ids["C3"], local.E.IdPuntoVenta)).AlcanzaPara);
    }

    [Theory]
    [InlineData("ascendente", "N1,C0,N2,C3,N4,N9")]
    [InlineData("descendente", "N9,N4,C3,N2,C0,N1")]
    public async Task OrdenarPorStockUsaCuantosSeArmanEnLosCompuestos(string direccion, string esperado)
    {
        var (local, ids) = await SembrarAsync($"GrillaCompuestoOrden{direccion}");
        using var _ = local;
        // Las páginas son de dos para que el orden tenga que resolverse antes de paginar; pan y feta se descartan del recorrido.
        var nombres = new List<string>();

        for (var pagina = 1; pagina <= 4; pagina++)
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
    [InlineData("con", "C3,N2,N4,N9")]
    [InlineData("sin", "C0")]
    [InlineData("negativo", "N1")]
    public async Task ElFiltroDeStockUsaCuantosSeArmanEnLosCompuestos(string filtro, string esperado)
    {
        var (local, ids) = await SembrarAsync($"GrillaCompuestoFiltro{filtro}");
        using var _ = local;

        var pagina = await GrillaAsync(local, $"&stock={filtro}");

        Assert.Equal(esperado, string.Join(',', SinComponentes(pagina)));
        Assert.Equal(pagina.Items.Count, pagina.Total);
    }

    [Fact]
    public async Task ElExportMuestraCuantosSeArmanEnLosCompuestos()
    {
        var (local, _) = await SembrarAsync("GrillaCompuestoExport");
        using var __ = local;

        var respuesta = await local.Admin.GetAsync("/api/articulos/grilla/export?orden=stock&direccion=descendente&formato=xlsx");
        await ExigirAsync(respuesta, HttpStatusCode.OK);

        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();
        var encabezado = hoja.RowsUsed().First(f => f.Cell(2).GetString() == "Nombre");
        var columnaStock = encabezado.CellsUsed().Single(c => c.GetString() == "Stock").Address.ColumnNumber;
        var stock = hoja.RowsUsed()
            .Where(f => f.RowNumber() > encabezado.RowNumber())
            .ToDictionary(f => f.Cell(2).GetString(), f => f.Cell(columnaStock).GetValue<decimal>());

        Assert.Equal(3m, stock["C3"]);
        Assert.Equal(0m, stock["C0"]);
        Assert.Equal(3m, stock["pan"]);
    }

    /// <summary>La API exige al menos un componente, así que la receta de solo conceptos se siembra sobre la base.</summary>
    [Fact]
    public async Task UnaRecetaSoloConConceptosNoTieneNumeroNiEntraEnLosFiltrosDeStock()
    {
        using var local = await apoyo.PrepararAsync("GrillaCompuestoConceptos");
        var compuesto = await apoyo.ArticuloAsync(local, "A-solo-conceptos");
        await apoyo.ArticuloAsync(local, "B-con", stock: 1m);
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            db.ArticulosComponentes.Add(new ArticuloComponente
            {
                IdTenant = local.E.IdTenant, IdArticulo = compuesto, Concepto = "film", CostoUnitario = 1m, Cantidad = 1m
            });
            await db.SaveChangesAsync();
        }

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
