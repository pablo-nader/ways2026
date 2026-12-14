using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Stock;
using Ways.Domain.Articulos;
using Ways.Domain.Composicion;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeCompuestos;

namespace Ways.IntegrationTests;

/// <summary>Cómo se ve un compuesto en las vistas de stock: el reporte de existencias, la búsqueda del conteo y el conteo
/// mismo.</summary>
public class ComposicionStockVistasTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeCompuestos apoyo = new(fixture);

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

    private async Task StockEnAsync(Local local, int idSucursal, int idArticulo, decimal cantidad, decimal? minimo = null)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.Stock.Add(new Stock
        {
            IdTenant = local.E.IdTenant, IdSucursal = idSucursal, IdArticulo = idArticulo, Cantidad = cantidad,
            Minimo = minimo, Reposicion = minimo
        });
        await db.SaveChangesAsync();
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

    private sealed record Vista(Local Local, int Otra, Dictionary<string, int> Ids) : IDisposable
    {
        public void Dispose() => Local.Dispose();
    }

    /// <summary>En la sucursal de la caja: pan 5, feta 7 y negativo -2; "armado" (1 pan + 2 fetas) tiene fila propia en 0 y
    /// un mínimo escrito directo sobre la base, "conSaldo" tiene -1, "enNegativo" usa el componente en negativo,
    /// "sinFila" no tiene stock propio y "conceptos" no tiene componentes. En la otra sucursal hay 100 panes y 100 fetas, y
    /// "soloEnLaOtra" tiene ahí su único saldo.</summary>
    private async Task<Vista> SembrarAsync(string nombre)
    {
        var local = await apoyo.PrepararAsync(nombre);
        var otra = await SegundaSucursalAsync(local);
        var ids = new Dictionary<string, int>
        {
            ["pan"] = await apoyo.ArticuloAsync(local, "pan", stock: 5m),
            ["feta"] = await apoyo.ArticuloAsync(local, "feta", stock: 7m),
            ["negativo"] = await apoyo.ArticuloAsync(local, "negativo", stock: -2m),
            ["armado"] = await apoyo.ArticuloAsync(local, "armado"),
            ["conSaldo"] = await apoyo.ArticuloAsync(local, "conSaldo"),
            ["enNegativo"] = await apoyo.ArticuloAsync(local, "enNegativo"),
            ["sinFila"] = await apoyo.ArticuloAsync(local, "sinFila"),
            ["soloEnLaOtra"] = await apoyo.ArticuloAsync(local, "soloEnLaOtra"),
        };
        await StockEnAsync(local, otra, ids["pan"], 100m);
        await StockEnAsync(local, otra, ids["feta"], 100m);

        foreach (var compuesto in new[] { "armado", "conSaldo", "sinFila", "soloEnLaOtra" })
        {
            await RecetaAsync(local, ids[compuesto], (ids["pan"], 1m), (ids["feta"], 2m));
        }

        await RecetaAsync(local, ids["enNegativo"], (ids["negativo"], 1m));
        ids["conceptos"] = await CompuestoDeConceptosAsync(local, "conceptos");

        await StockEnAsync(local, local.IdSucursal, ids["armado"], 0m, minimo: 9m);
        await StockEnAsync(local, local.IdSucursal, ids["conSaldo"], -1m);
        await StockEnAsync(local, local.IdSucursal, ids["enNegativo"], 0m);
        await StockEnAsync(local, local.IdSucursal, ids["conceptos"], 0m);
        await StockEnAsync(local, otra, ids["soloEnLaOtra"], 4m);

        return new Vista(local, otra, ids);
    }

    private static async Task<Dictionary<string, JsonElement>> ExistenciasAsync(Local local, int idSucursal)
    {
        var respuesta = await local.Admin.GetAsync($"/api/reportes/stock/existencias?idSucursal={idSucursal}");
        await ExigirAsync(respuesta, HttpStatusCode.OK);

        return JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement.GetProperty("filas")
            .EnumerateArray().ToDictionary(f => f.GetProperty("nombre").GetString()!, f => f.Clone());
    }

    private static (bool, long?, decimal?, decimal?, string?) Compuesta(JsonElement f) =>
        (
            f.GetProperty("esCompuesto").GetBoolean(),
            f.GetProperty("alcanzaPara") is { ValueKind: JsonValueKind.Number } n ? n.GetInt64() : null,
            f.GetProperty("minimo") is { ValueKind: JsonValueKind.Number } m ? m.GetDecimal() : null,
            f.GetProperty("reposicion") is { ValueKind: JsonValueKind.Number } r ? r.GetDecimal() : null,
            f.GetProperty("estado").GetString());

    [Fact]
    public async Task LasExistenciasTraenCuantosSeArmanConElStockDeEsaSucursalYSinMinimos()
    {
        using var x = await SembrarAsync("ExistenciasCompuestos");

        var filas = await ExistenciasAsync(x.Local, x.Local.IdSucursal);

        Assert.Equal(
            ["armado", "conSaldo", "conceptos", "enNegativo", "feta", "negativo", "pan", "sinFila", "soloEnLaOtra"],
            filas.Keys.Order(StringComparer.Ordinal));
        Assert.Equal((true, (long?)3L, null, null, "SinMinimo"), Compuesta(filas["sinFila"]));
        Assert.Equal((true, (long?)3L, null, null, "SinMinimo"), Compuesta(filas["soloEnLaOtra"]));
        Assert.Equal(0m, filas["soloEnLaOtra"].GetProperty("cantidad").GetDecimal());
        Assert.Equal((true, (long?)3L, null, null, "SinMinimo"), Compuesta(filas["armado"]));
        Assert.Equal((true, (long?)3L, null, null, "SinMinimo"), Compuesta(filas["conSaldo"]));
        Assert.Equal((true, (long?)0L, null, null, "SinMinimo"), Compuesta(filas["enNegativo"]));
        Assert.Equal((true, (long?)null, null, null, "SinMinimo"), Compuesta(filas["conceptos"]));
        Assert.Equal((false, (long?)null, null, null, "SinMinimo"), Compuesta(filas["pan"]));
        Assert.Equal(5m, filas["pan"].GetProperty("cantidad").GetDecimal());

        var otra = await ExistenciasAsync(x.Local, x.Otra);
        Assert.Equal((true, (long?)50L, null, null, "SinMinimo"), Compuesta(otra["soloEnLaOtra"]));
    }

    [Fact]
    public async Task ElExportEscribeElEstimadoDeUnCompuestoComoTexto()
    {
        using var x = await SembrarAsync("ExistenciasCompuestosExport");

        var respuesta = await x.Local.Admin.GetAsync(
            $"/api/reportes/stock/existencias/export?idSucursal={x.Local.IdSucursal}&formato=xlsx");
        await ExigirAsync(respuesta, HttpStatusCode.OK);

        var hoja = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync())).Worksheets.First();
        var cantidades = hoja.RowsUsed()
            .Where(f => f.RowNumber() > 6)
            .ToDictionary(f => f.Cell(2).GetString(), f => f.Cell(3));

        Assert.Equal((XLDataType.Text, "~3"), (cantidades["armado"].DataType, cantidades["armado"].GetString()));
        Assert.Equal((XLDataType.Text, "~3"), (cantidades["conSaldo"].DataType, cantidades["conSaldo"].GetString()));
        Assert.Equal((XLDataType.Text, "~0"), (cantidades["enNegativo"].DataType, cantidades["enNegativo"].GetString()));
        Assert.Equal((XLDataType.Text, "~3"), (cantidades["sinFila"].DataType, cantidades["sinFila"].GetString()));
        Assert.Equal((XLDataType.Text, "~3"), (cantidades["soloEnLaOtra"].DataType, cantidades["soloEnLaOtra"].GetString()));
        Assert.True(cantidades["conceptos"].IsEmpty());

        var json = await ExistenciasAsync(x.Local, x.Local.IdSucursal);
        Assert.Equal(
            json.Values.Select(f => (f.GetProperty("idArticulo").GetInt32(), f.GetProperty("nombre").GetString()!)),
            hoja.RowsUsed().Where(f => f.RowNumber() > 6).Select(f => (f.Cell(1).GetValue<int>(), f.Cell(2).GetString())));
        Assert.Equal((XLDataType.Number, 5m), (cantidades["pan"].DataType, cantidades["pan"].GetValue<decimal>()));
    }

    private static async Task<List<(string Nombre, int Id)>> FilasEnOrdenAsync(Local local)
    {
        var respuesta = await local.Admin.GetAsync($"/api/reportes/stock/existencias?idSucursal={local.IdSucursal}");
        await ExigirAsync(respuesta, HttpStatusCode.OK);

        return [.. JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement.GetProperty("filas")
            .EnumerateArray().Select(f => (f.GetProperty("nombre").GetString()!, f.GetProperty("idArticulo").GetInt32()))];
    }

    [Fact]
    public async Task UnCompuestoDadoDeAltaQueNuncaTuvoStockFiguraConSuEstimadoEnOrdenDeArticulo()
    {
        using var local = await apoyo.PrepararAsync("ExistenciasAltaDeCompuesto");
        var vacio = await apoyo.ArticuloAsync(local, "vacio", stock: 0m);
        var alta = await ApoyoDeNombresDeArticulos.CrearArticuloAsync(
            local.Admin, ApoyoDeNombresDeArticulos.Alta(local.E, "agotado"));
        await RecetaAsync(local, alta.Id, (vacio, 1m));
        var pan = await apoyo.ArticuloAsync(local, "pan", stock: 5m);
        var armado = await apoyo.ArticuloAsync(local, "armado");
        await RecetaAsync(local, armado, (pan, 2m));
        var conceptos = await CompuestoDeConceptosAsync(local, "conceptos");
        await apoyo.ArticuloAsync(local, "comunSinFila");

        var filas = await ExistenciasAsync(local, local.IdSucursal);

        Assert.Equal((true, (long?)0L, null, null, "SinMinimo"), Compuesta(filas["agotado"]));
        Assert.Equal((true, (long?)2L, null, null, "SinMinimo"), Compuesta(filas["armado"]));
        Assert.Equal((true, (long?)null, null, null, "SinMinimo"), Compuesta(filas["conceptos"]));
        Assert.Equal(
            [("vacio", vacio), ("agotado", alta.Id), ("pan", pan), ("armado", armado), ("conceptos", conceptos)],
            await FilasEnOrdenAsync(local));
        Assert.Equal((0, 0), await EscriturasAsync(local, alta.Id));
        Assert.Equal((0, 0), await EscriturasAsync(local, armado));
    }

    /// <summary>Cláusulas bajo prueba sobre los compuestos sin fila de stock: la disponibilidad en la empresa de la
    /// sucursal y la baja lógica del artículo. Los inactivos figuran, como los demás artículos.</summary>
    [Fact]
    public async Task LosCompuestosSinFilaDeStockRespetanEmpresaBajaYTenant()
    {
        using var local = await apoyo.PrepararAsync("ExistenciasAlcanceDeCompuestos");
        using var ajeno = await apoyo.PrepararAsync("ExistenciasCompuestoAjeno");
        await CompuestoDeConceptosAsync(ajeno, "deOtroTenant");
        var propia = await CompuestoDeConceptosAsync(local, "deEstaEmpresa");
        var deOtra = await CompuestoDeConceptosAsync(local, "deOtraEmpresa");
        var dadoDeBaja = await CompuestoDeConceptosAsync(local, "dadoDeBaja");
        var inactivo = await CompuestoDeConceptosAsync(local, "inactivo");

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            var otraEmpresa = new Empresa
            {
                IdTenant = local.E.IdTenant, RazonSocial = "Segunda SA", CreatedAt = ahora, UpdatedAt = ahora
            };
            db.Empresas.Add(otraEmpresa);
            await db.SaveChangesAsync();

            foreach (var (id, idEmpresa) in new[] { (propia, local.E.IdEmpresa), (deOtra, otraEmpresa.Id) })
            {
                (await db.Articulos.SingleAsync(a => a.Id == id)).DisponibleParaTodas = false;
                db.ArticulosEmpresas.Add(new ArticuloEmpresa
                {
                    IdTenant = local.E.IdTenant, IdArticulo = id, IdEmpresa = idEmpresa
                });
            }

            (await db.Articulos.SingleAsync(a => a.Id == dadoDeBaja)).DeletedAt = ahora;
            (await db.Articulos.SingleAsync(a => a.Id == inactivo)).Activo = false;
            await db.SaveChangesAsync();
        }

        Assert.Equal([("deEstaEmpresa", propia), ("inactivo", inactivo)], await FilasEnOrdenAsync(local));
    }

    [Fact]
    public async Task LaReposicionYSuResumenNoTraenUnCompuestoSinFilaDeStock()
    {
        using var local = await apoyo.PrepararAsync("ReposicionSinCompuestos");
        var pan = await apoyo.ArticuloAsync(local, "pan");
        await StockEnAsync(local, local.IdSucursal, pan, 1m, minimo: 5m);
        var armado = await apoyo.ArticuloAsync(local, "armado");
        await RecetaAsync(local, armado, (pan, 1m));

        var reposicion = await local.Admin.GetAsync($"/api/reportes/stock/reposicion?idSucursal={local.IdSucursal}");
        await ExigirAsync(reposicion, HttpStatusCode.OK);
        var resumen = await local.Admin.GetAsync($"/api/reportes/stock/reposicion/resumen?idSucursal={local.IdSucursal}");
        await ExigirAsync(resumen, HttpStatusCode.OK);

        Assert.Equal(
            [pan],
            JsonDocument.Parse(await reposicion.Content.ReadAsStringAsync()).RootElement.GetProperty("filas")
                .EnumerateArray().Select(f => f.GetProperty("idArticulo").GetInt32()));
        Assert.Equal(
            1, JsonDocument.Parse(await resumen.Content.ReadAsStringAsync()).RootElement.GetProperty("bajoMinimo").GetInt32());
    }

    private static async Task<(string[] Nombres, int Total)> BuscarAsync(Local local, string query)
    {
        var respuesta = await local.Admin.GetAsync($"/api/articulos?{query}");
        await ExigirAsync(respuesta, HttpStatusCode.OK);
        var pagina = JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement;

        return (
            [.. pagina.GetProperty("items").EnumerateArray().Select(a => a.GetProperty("nombre").GetString()!)
                .Order(StringComparer.Ordinal)],
            pagina.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task LaBusquedaDelConteoDejaAfueraLosCompuestosSinSaldoEnLaSucursal()
    {
        using var x = await SembrarAsync("BusquedaDelConteo");
        var pv = x.Local.E.IdPuntoVenta;

        var conteo = await BuscarAsync(x.Local, $"tamanio=100&soloContables=true&idPuntoVenta={pv}");

        Assert.Equal(["conSaldo", "feta", "negativo", "pan"], conteo.Nombres);
        Assert.Equal(4, conteo.Total);

        // La página es posterior al filtro.
        var primera = await BuscarAsync(x.Local, $"soloContables=true&idPuntoVenta={pv}&tamanio=2&pagina=2");
        Assert.Equal((2, 4), (primera.Nombres.Length, primera.Total));

        var sinPunto = await BuscarAsync(x.Local, "soloContables=true");
        Assert.Equal(["feta", "negativo", "pan"], sinPunto.Nombres);

        var porDefecto = await BuscarAsync(x.Local, "tamanio=100");
        Assert.Equal(9, porDefecto.Total);
    }

    [Fact]
    public async Task UnCompuestoConSaldoSoloEnUnLoteNoEstaEnLaBusquedaDelConteo()
    {
        using var x = await SembrarAsync("BusquedaDelConteoLote");
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            foreach (var (nombre, idSucursal) in new[] { ("armado", x.Local.IdSucursal), ("sinFila", x.Otra) })
            {
                var lote = new Lote
                {
                    IdTenant = x.Local.E.IdTenant, IdArticulo = x.Ids[nombre], Codigo = "L1",
                    FechaVencimiento = new DateOnly(2030, 1, 1), CreatedAt = ahora, UpdatedAt = ahora
                };
                db.Lotes.Add(lote);
                await db.SaveChangesAsync();
                db.StockLotes.Add(new StockLote
                {
                    IdTenant = x.Local.E.IdTenant, IdSucursal = idSucursal, IdArticulo = x.Ids[nombre], IdLote = lote.Id,
                    Cantidad = 2m
                });
                await db.SaveChangesAsync();
            }
        }

        var conteo = await BuscarAsync(x.Local, $"soloContables=true&idPuntoVenta={x.Local.E.IdPuntoVenta}");

        // El saldo que se vacía contando es el agregado, que en "armado" es cero: el conteo lo rechazaría.
        Assert.Equal(["conSaldo", "feta", "negativo", "pan"], conteo.Nombres);
    }

    [Fact]
    public async Task ElPuntoDeVentaDeLaBusquedaSoloValeParaElConteoYTieneQueExistir()
    {
        using var local = await apoyo.PrepararAsync("BusquedaDelConteoRechazos");

        await ExigirRechazoAsync(
            await local.Admin.GetAsync($"/api/articulos?idPuntoVenta={local.E.IdPuntoVenta}"),
            HttpStatusCode.BadRequest, "punto_de_venta_sin_uso");
        await ExigirAsync(
            await local.Admin.GetAsync("/api/articulos?soloContables=true&idPuntoVenta=999999"), HttpStatusCode.NotFound);
    }

    private async Task<(int Filas, int Movimientos)> EscriturasAsync(Local local, int idArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return (
            await db.Stock.IgnoreQueryFilters().CountAsync(s => s.IdArticulo == idArticulo),
            await db.MovimientosStock.IgnoreQueryFilters().CountAsync(m => m.IdArticulo == idArticulo));
    }

    private static Task<HttpResponseMessage> ContarEnCeroAsync(Local local, int idArticulo) =>
        local.Admin.PostAsJsonAsync(
            "/api/stock/conteos", new SolicitudDeConteo(local.E.IdPuntoVenta, idArticulo, 0m, "limpieza"));

    /// <summary>Cláusula bajo prueba: el saldo cero de un compuesto se rechaza después de crear la fila, y el rechazo la
    /// deshace.</summary>
    [Theory]
    [InlineData("sinFila", 0)]
    [InlineData("armado", 1)]
    [InlineData("soloEnLaOtra", 1)]
    public async Task ContarEnCeroUnCompuestoSinSaldoSeRechazaYNoEscribeNada(string caso, int filasAntes)
    {
        using var x = await SembrarAsync($"ConteoSinSaldo{caso}");

        await ExigirRechazoAsync(
            await ContarEnCeroAsync(x.Local, x.Ids[caso]), HttpStatusCode.Conflict, "articulo_compuesto_sin_stock");

        Assert.Equal((filasAntes, 0), await EscriturasAsync(x.Local, x.Ids[caso]));
    }

    [Fact]
    public async Task ContarEnCeroUnCompuestoConSaldoLoVaciaYNoSeRepite()
    {
        using var x = await SembrarAsync("ConteoConSaldo");

        await ExigirAsync(await ContarEnCeroAsync(x.Local, x.Ids["conSaldo"]), HttpStatusCode.OK);

        Assert.Equal(0m, await apoyo.StockAsync(x.Local, x.Ids["conSaldo"]));
        Assert.Equal((1, 1), await EscriturasAsync(x.Local, x.Ids["conSaldo"]));

        await ExigirRechazoAsync(
            await ContarEnCeroAsync(x.Local, x.Ids["conSaldo"]), HttpStatusCode.Conflict, "articulo_compuesto_sin_stock");
        Assert.Equal((1, 1), await EscriturasAsync(x.Local, x.Ids["conSaldo"]));
    }

    [Fact]
    public async Task UnArticuloComunSinStockSeSigueContandoEnCero()
    {
        using var local = await apoyo.PrepararAsync("ConteoComunEnCero");
        var suelto = await apoyo.ArticuloAsync(local, "suelto");

        await ExigirAsync(await ContarEnCeroAsync(local, suelto), HttpStatusCode.OK);
    }
}
