using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using ClosedXML.Excel;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Exportacion;
using Ways.Domain.Usuarios;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>GET /api/articulos/grilla/export</c> contra Postgres real, sobre la siembra de
/// <see cref="ArticulosGrillaFamiliaStockApoyo"/>. Compara TODAS las celdas de TODAS las filas y el encabezado.
///
/// mutation-proof-tests, evidencia: (1) se quitó <c>GuardaDeTope.Exigir</c> de
/// <c>ListarParaExportacionAsync</c>: falló <c>UnaExportacionQueSuperaElTopeSeRechazaAntesDeGenerarElArchivo</c>
/// (200 en vez de 400). (2) se invirtió la dirección del orden en el export: fallaron <c>ElExportHonraFiltrosYOrden</c>,
/// <c>ElVendedorRecibeElExportSinLaColumnaDeCosto</c> y <c>ElExportMuestraUnaRayaSinFamiliaYLaFamiliaDadaDeBajaTambien</c>.
/// Revertidas ambas, la clase pasa entera.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosGrillaExportTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string TipoXlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    private const int FilaDeEncabezados = 6;
    private const int PrimeraFilaDeDatos = 7;

    private readonly ArticulosGrillaFamiliaStockApoyo _apoyo = new(fixture);

    [Fact]
    public async Task ElExportHonraFiltrosYOrden()
    {
        var e = await _apoyo.AprovisionarAsync(nameof(ElExportHonraFiltrosYOrden));
        using var admin = await _apoyo.ClienteAsync(e.MailAdmin, e.PasswordAdmin);
        var s = await _apoyo.SembrarAsync(e);

        // Lácteos (artículos 1 y 5), stock descendente: primero el 1 (8) y después el 5 (1).
        var respuesta = await admin.GetAsync(
            $"/api/articulos/grilla/export?idFamilia={s.IdLacteos}&orden=stock&direccion=descendente&formato=xlsx");

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        Assert.Equal(TipoXlsx, respuesta.Content.Headers.ContentType?.MediaType);
        Assert.Contains("filename=\"articulos_grilla_", respuesta.Content.Headers.ContentDisposition?.ToString() ?? string.Empty);

        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();

        Assert.Equal(
            ["Código", "Nombre", "Familia", "Proveedor", "Costo", "Precio", "Stock", "Estado"],
            Enumerable.Range(1, 8).Select(c => hoja.Cell(FilaDeEncabezados, c).GetString()));

        var esperado = new (string Codigo, string Nombre, string Familia, string Proveedor, decimal Costo, decimal Precio, decimal Stock)[]
        {
            ("K1", "1", "Lácteos", "PA", 10m, 100m, 8m),
            ("K5", "5", "Lácteos", "", 50m, 500m, 1m),
        };
        for (var i = 0; i < esperado.Length; i++)
        {
            var fila = hoja.Row(PrimeraFilaDeDatos + i);
            Assert.Equal(esperado[i].Codigo, fila.Cell(1).GetString());
            Assert.Equal(esperado[i].Nombre, fila.Cell(2).GetString());
            Assert.Equal(esperado[i].Familia, fila.Cell(3).GetString());
            Assert.Equal(esperado[i].Proveedor, fila.Cell(4).GetString());
            Assert.Equal(esperado[i].Costo, fila.Cell(5).GetValue<decimal>());
            Assert.Equal(esperado[i].Precio, fila.Cell(6).GetValue<decimal>());
            Assert.Equal(esperado[i].Stock, fila.Cell(7).GetValue<decimal>());
            Assert.Equal("Activo", fila.Cell(8).GetString());
        }

        Assert.True(hoja.Row(PrimeraFilaDeDatos + esperado.Length).IsEmpty());
    }

    [Fact]
    public async Task ElExportMuestraUnaRayaSinFamiliaYLaFamiliaDadaDeBajaTambien()
    {
        var e = await _apoyo.AprovisionarAsync(nameof(ElExportMuestraUnaRayaSinFamiliaYLaFamiliaDadaDeBajaTambien));
        using var admin = await _apoyo.ClienteAsync(e.MailAdmin, e.PasswordAdmin);
        await _apoyo.SembrarAsync(e);

        var respuesta = await admin.GetAsync("/api/articulos/grilla/export?sinFamilia=true&orden=codigo&direccion=ascendente&formato=xlsx");

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();
        Assert.Equal("K3", hoja.Cell(PrimeraFilaDeDatos, 1).GetString());
        Assert.Equal("—", hoja.Cell(PrimeraFilaDeDatos, 3).GetString());
        Assert.Equal(0m, hoja.Cell(PrimeraFilaDeDatos, 7).GetValue<decimal>());
        Assert.Equal("K4", hoja.Cell(PrimeraFilaDeDatos + 1, 1).GetString());
        Assert.Equal("—", hoja.Cell(PrimeraFilaDeDatos + 1, 3).GetString());
        Assert.Equal(300m, hoja.Cell(PrimeraFilaDeDatos, 6).GetValue<decimal>());
        Assert.Equal(400m, hoja.Cell(PrimeraFilaDeDatos + 1, 6).GetValue<decimal>());
    }

    [Fact]
    public async Task UnaExportacionQueSuperaElTopeSeRechazaAntesDeGenerarElArchivo()
    {
        using var factoryBajo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.Configure<OpcionesDeExportacion>(o => o.TopeDeFilas = 3)));
        var apoyoBajo = new ArticulosGrillaFamiliaStockApoyo(fixture);
        var e = await apoyoBajo.AprovisionarAsync(nameof(UnaExportacionQueSuperaElTopeSeRechazaAntesDeGenerarElArchivo));
        using var admin = await apoyoBajo.ClienteAsync(e.MailAdmin, e.PasswordAdmin, factoryBajo);
        await apoyoBajo.SembrarAsync(e);

        var rechazada = await admin.GetAsync("/api/articulos/grilla/export?formato=xlsx");

        Assert.Equal(HttpStatusCode.BadRequest, rechazada.StatusCode);
        Assert.NotEqual(TipoXlsx, rechazada.Content.Headers.ContentType?.MediaType);
        var problema = await rechazada.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("exportacion_demasiado_grande", problema.GetProperty("codigo").GetString());
        Assert.Contains("tiene 5 filas", problema.GetProperty("title").GetString());

        // El tope se evalúa sobre el conjunto ya filtrado: con filtros que dejan 2 filas se exporta.
        var filtrada = await admin.GetAsync("/api/articulos/grilla/export?sinFamilia=true&formato=xlsx");
        Assert.Equal(HttpStatusCode.OK, filtrada.StatusCode);
    }

    [Fact]
    public async Task ElVendedorRecibeElExportSinLaColumnaDeCosto()
    {
        var e = await _apoyo.AprovisionarAsync(nameof(ElVendedorRecibeElExportSinLaColumnaDeCosto));
        var s = await _apoyo.SembrarAsync(e);
        using var vendedor = await _apoyo.ClienteConRolAsync(e, "vendedor", RolConocido.Vendedor);

        var respuesta = await vendedor.GetAsync("/api/articulos/grilla/export?orden=codigo&direccion=ascendente&formato=xlsx");

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();
        Assert.Equal(
            ["Código", "Nombre", "Familia", "Proveedor", "Precio", "Stock", "Estado"],
            Enumerable.Range(1, 7).Select(c => hoja.Cell(FilaDeEncabezados, c).GetString()));
        for (var i = 0; i < s.Ids.Length; i++)
        {
            Assert.Equal(100m * (i + 1), hoja.Cell(PrimeraFilaDeDatos + i, 5).GetValue<decimal>());
        }

        var costo = await vendedor.GetAsync("/api/articulos/grilla/export?orden=costo&direccion=ascendente&formato=xlsx");
        Assert.Equal(HttpStatusCode.BadRequest, costo.StatusCode);
    }

    [Theory]
    [InlineData("formato=csv", "formato_no_soportado")]
    [InlineData("stock=todos&formato=xlsx", "filtro_stock_invalido")]
    [InlineData("idFamilia=1&sinFamilia=true&formato=xlsx", "filtro_familia_ambiguo")]
    [InlineData("orden=acciones&formato=xlsx", "orden_invalido")]
    public async Task UnParametroInvalidoSeRechazaConCuatrocientos(string query, string codigoEsperado)
    {
        var e = await _apoyo.AprovisionarAsync($"ExportRechazo{codigoEsperado}{query.Length}");
        using var admin = await _apoyo.ClienteAsync(e.MailAdmin, e.PasswordAdmin);

        var respuesta = await admin.GetAsync($"/api/articulos/grilla/export?{query}");

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(codigoEsperado, problema.GetProperty("codigo").GetString());
    }
}
