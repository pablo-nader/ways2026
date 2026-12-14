using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using ClosedXML.Excel;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Abstracciones;
using Ways.Application.Exportacion;
using Ways.Application.Organizacion;
using Ways.Application.Reportes;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Composicion;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// stage-11-exportacion-reportes, Slice 9: <c>GET /api/reportes/stock/existencias/export</c> —
/// equality fila-por-fila con DOS filas de valores distintos y TODAS las columnas comparadas
/// (mutation-proof-tests regla 6: un test de igualdad con una sola fila o con columnas salteadas
/// deja pasar mutaciones de mapeo, hallazgo repetido cinco veces en esta misma etapa), más el rol
/// un escalón debajo del gate y el nombre de archivo determinístico del spec (A Supervisor Exports
/// Existencias).
///
/// stage-13-stock-inteligente, Slice 2 (task 2.9, spec: "The existencias export carries the same
/// reorder columns"): agrega la igualdad de las tres columnas nuevas — mínimo, reposición y estado
/// — celda por celda contra el JSON.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ExistenciasExportTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordOtroRol = "otro-rol-password-larga";
    private const string ContentTypeXlsx =
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, int IdArea, int IdAlicuotaIva,
        HttpClient Admin, HttpClient Supervisor, HttpClient Vendedor);

    private async Task<Contexto> PrepararAsync(string nombre, WebApplicationFactory<Program>? factory = null)
    {
        var host = factory ?? fixture;
        var root = host.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);
        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = host.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        var supervisor = await CrearYLoguearAsync(admin, host, nombre, "supervisor", RolConocido.Supervisor);
        var vendedor = await CrearYLoguearAsync(admin, host, nombre, "vendedor", RolConocido.Vendedor);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var idAlicuotaIva = await db.AlicuotasIva.Select(a => a.Id).FirstAsync();

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Area existencias export", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, area.Id, idAlicuotaIva, admin, supervisor, vendedor);
    }

    private static async Task<HttpClient> CrearYLoguearAsync(
        HttpClient admin, WebApplicationFactory<Program> host, string nombre, string sufijo, RolConocido rol)
    {
        var corto = Guid.NewGuid().ToString("N")[..8];
        var mail = $"{nombre.ToLowerInvariant()}-{sufijo}@ways.test";
        var alta = await admin.PostAsJsonAsync("/api/usuarios", new CrearUsuario($"{sufijo}-{corto}", mail, (int)rol, PasswordOtroRol));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);

        var cliente = host.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, PasswordOtroRol));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private async Task<int> SembrarArticuloAsync(Contexto ctx, string nombre)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;

        var articulo = new Articulo
        {
            IdTenant = ctx.IdTenant, CodigoInterno = $"{nombre}-{Guid.NewGuid():N}", Nombre = nombre,
            IdArea = ctx.IdArea, IdAlicuotaIva = ctx.IdAlicuotaIva, UnidadVenta = UnidadVenta.Unidad,
            EsProducto = true, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();
        return articulo.Id;
    }

    private async Task SembrarStockAsync(
        Contexto ctx, int idArticulo, decimal cantidad, decimal? minimo = null, decimal? reposicion = null)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var idSucursal = await SucursalDePrueba.DeAsync(db, ctx.IdPuntoVenta);
        db.Stock.Add(new Ways.Domain.Stock.Stock
        {
            IdTenant = ctx.IdTenant, IdSucursal = idSucursal, IdArticulo = idArticulo, Cantidad = cantidad,
            Minimo = minimo, Reposicion = reposicion
        });
        await db.SaveChangesAsync();
    }

    private static Task<HttpResponseMessage> LlamarExportAsync(HttpClient cliente, int idPuntoVenta, string formato = "xlsx") =>
        cliente.GetAsync($"/api/reportes/stock/existencias/export?idPuntoVenta={idPuntoVenta}&formato={formato}");

    // ---- task 9.9: equality test — 2+ filas con valores distintos, TODAS las columnas ------------

    /// <summary>Nombra el objetivo de mutación (mutation-proof-tests regla 6): el call site de
    /// <c>ExportacionDeReportes.De(Existencias, ContextoDeExportacion)</c> dentro del endpoint
    /// <c>/stock/existencias/export</c>. Dos artículos con TODOS los campos distintos (nombre,
    /// cantidad, mínimo, reposición, estado), ambas filas con las SEIS columnas comparadas contra
    /// el workbook — un test de una sola fila o de columnas salteadas no habría detectado un
    /// <c>.Reverse()</c> ni un swap de columnas. Mutación aplicada (<c>.Reverse()</c> antes del
    /// <c>.Select</c> en el mapper de <c>Existencias</c>): este test pasó de FALLAR (fila 7
    /// esperada = artículo A, fila 7 real = artículo B) a pasar al revertir — evidencia registrada
    /// en el resumen de apply.
    ///
    /// stage-13-stock-inteligente, Slice 2 (task 2.9, spec: "The existencias export carries the
    /// same reorder columns"): el artículo A queda <c>SinMinimo</c> (mínimo/reposición ambos
    /// <c>null</c> — celda vacía, nunca <c>0</c>) y el artículo B queda <c>Bajo</c> con ambos
    /// campos poblados, así que las dos ramas de <c>Celda.Cantidad(decimal?)</c> quedan
    /// ejercidas.</summary>
    [Fact]
    public async Task ElExportEsIgualAlEndpointJsonParaLasDosFilas()
    {
        var ctx = await PrepararAsync(nameof(ElExportEsIgualAlEndpointJsonParaLasDosFilas));

        var idArticuloA = await SembrarArticuloAsync(ctx, "Aceite de girasol 900ml");
        await SembrarStockAsync(ctx, idArticuloA, 12m);
        var idArticuloB = await SembrarArticuloAsync(ctx, "Fideos guiseros 500g");
        await SembrarStockAsync(ctx, idArticuloB, 87.5m, minimo: 90m, reposicion: 150m);

        var jsonRespuesta = await ctx.Admin.GetAsync($"/api/reportes/stock/existencias?idPuntoVenta={ctx.IdPuntoVenta}");
        Assert.Equal(HttpStatusCode.OK, jsonRespuesta.StatusCode);
        var existencias = JsonSerializer.Deserialize<Existencias>(await jsonRespuesta.Content.ReadAsStringAsync(), OpcionesJson)!;
        Assert.Equal(2, existencias.Filas.Count);

        var exportRespuesta = await LlamarExportAsync(ctx.Admin, ctx.IdPuntoVenta);
        var cuerpoError = exportRespuesta.IsSuccessStatusCode ? string.Empty : await exportRespuesta.Content.ReadAsStringAsync();
        Assert.True(exportRespuesta.StatusCode == HttpStatusCode.OK, cuerpoError);
        Assert.Equal(ContentTypeXlsx, exportRespuesta.Content.Headers.ContentType?.MediaType);

        using var libro = new XLWorkbook(new MemoryStream(await exportRespuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();

        // Fila 6 = título de tabla (headers), los datos empiezan en la fila 7 — EN ORDEN
        // (OrderBy(IdArticulo) del lado del servicio), ambas filas con TODAS sus columnas
        // comparadas. El header es lo que ata cada celda de datos a su columna: sin este assert un
        // swap de labels ("Mínimo"/"Reposición") pasa inadvertido porque el test de igualdad de
        // abajo solo lee celdas por posición.
        const int filaDeEncabezados = 6;
        Assert.Equal(
            ["Artículo", "Nombre", "Cantidad", "Mínimo", "Reposición", "Estado"],
            Enumerable.Range(1, 6).Select(c => hoja.Cell(filaDeEncabezados, c).GetString()));

        const int primeraFilaDeDatos = 7;
        for (var i = 0; i < existencias.Filas.Count; i++)
        {
            var esperado = existencias.Filas[i];
            var fila = hoja.Row(primeraFilaDeDatos + i);
            Assert.Equal(esperado.IdArticulo, fila.Cell(1).GetValue<int>());
            Assert.Equal(esperado.Nombre, fila.Cell(2).GetString());
            Assert.Equal(esperado.Cantidad, fila.Cell(3).GetValue<decimal>());
            AssertCeldaDecimalNullable(fila.Cell(4), esperado.Minimo);
            AssertCeldaDecimalNullable(fila.Cell(5), esperado.Reposicion);
            Assert.Equal(esperado.Estado.ToString(), fila.Cell(6).GetString());
        }

        // Sin fila de totales (design: existencias no suma cantidades de artículos distintos) — la
        // fila siguiente a la última fila de datos tiene que estar vacía.
        Assert.True(hoja.Cell(primeraFilaDeDatos + existencias.Filas.Count, 1).Value.IsBlank);
    }

    /// <summary>Celda vacía para <c>null</c> (nunca <c>0</c> — design decisión 2), valor exacto en
    /// caso contrario.</summary>
    private static void AssertCeldaDecimalNullable(IXLCell celda, decimal? esperado)
    {
        if (esperado is null)
        {
            Assert.True(celda.Value.IsBlank);
            return;
        }

        Assert.Equal(esperado.Value, celda.GetValue<decimal>());
    }

    // ---- spec: A Supervisor Exports Existencias — 200 con nombre de archivo determinístico -------

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    /// <summary>Reloj fijado a las 22:30 ART del 5/8 (01:30 UTC del 6/8): si el nombre de archivo
    /// usara el día UTC crudo en lugar del día de la zona resuelta del punto de venta, caería en
    /// el 6/8 — un día que todavía no empezó para ese punto de venta. Discrimina en cualquier
    /// horario real de ejecución, a diferencia de comparar contra <c>DateTime.UtcNow</c> (que
    /// reproduce el mismo bug que intenta probar).</summary>
    [Fact]
    public async Task UnSupervisorExportaLasExistenciasConUnNombreDeArchivoDeterministico()
    {
        using var factoryConRelojFijo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddSingleton<IRelojDelSistema>(
                    new RelojFijo(new DateTimeOffset(2026, 8, 6, 1, 30, 0, TimeSpan.Zero)))));

        var ctx = await PrepararAsync(
            nameof(UnSupervisorExportaLasExistenciasConUnNombreDeArchivoDeterministico), factoryConRelojFijo);
        var idArticulo = await SembrarArticuloAsync(ctx, "Yerba mate 1kg");
        await SembrarStockAsync(ctx, idArticulo, 5m);

        var respuesta = await LlamarExportAsync(ctx.Supervisor, ctx.IdPuntoVenta);
        var cuerpoError = respuesta.IsSuccessStatusCode ? string.Empty : await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpoError);

        await using var dbSucursal = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var idSucursal = await SucursalDePrueba.DeAsync(dbSucursal, ctx.IdPuntoVenta);

        var diaDelPuntoDeVenta = new DateOnly(2026, 8, 5);
        var nombreEsperado = NombreDeArchivo.Construir("existencias", $"sucursal{idSucursal}", diaDelPuntoDeVenta, diaDelPuntoDeVenta);
        var diaUtcIncorrecto = new DateOnly(2026, 8, 6);
        var nombreConDiaUtc = NombreDeArchivo.Construir("existencias", $"sucursal{idSucursal}", diaUtcIncorrecto, diaUtcIncorrecto);

        var disposicion = respuesta.Content.Headers.ContentDisposition?.ToString() ?? string.Empty;
        Assert.DoesNotContain(nombreConDiaUtc, disposicion);
        Assert.Contains($"filename=\"{nombreEsperado}\"", disposicion);
        Assert.Contains($"filename*=UTF-8''{nombreEsperado}", disposicion);
    }

    /// <summary>stage-14: prueba la conversión de <c>reloj.Ahora</c> a la zona resuelta del PV en
    /// <c>ContextoDeExportacionHttp.Construir</c> — el mismo reloj fijado que
    /// <see cref="UnSupervisorExportaLasExistenciasConUnNombreDeArchivoDeterministico"/> usa para
    /// el nombre de archivo (22:30 ART del 5/8, 01:30 UTC del 6/8), acá aplicado al encabezado del
    /// XLSX. Día Y hora discriminan: si <c>GeneradoEl</c> quedara en UTC crudo, la fila 4
    /// imprimiría "2026-08-06 01:30" en lugar de "2026-08-05 22:30".</summary>
    [Fact]
    public async Task ElEncabezadoImprimeLaHoraDeParedDeLaZonaDelPuntoDeVenta()
    {
        using var factoryConRelojFijo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddSingleton<IRelojDelSistema>(
                    new RelojFijo(new DateTimeOffset(2026, 8, 6, 1, 30, 0, TimeSpan.Zero)))));

        var ctx = await PrepararAsync(
            nameof(ElEncabezadoImprimeLaHoraDeParedDeLaZonaDelPuntoDeVenta), factoryConRelojFijo);
        var idArticulo = await SembrarArticuloAsync(ctx, "Yerba mate 1kg");
        await SembrarStockAsync(ctx, idArticulo, 5m);

        var respuesta = await LlamarExportAsync(ctx.Supervisor, ctx.IdPuntoVenta);
        var cuerpoError = respuesta.IsSuccessStatusCode ? string.Empty : await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpoError);

        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var texto = libro.Worksheets.First().Cell(4, 1).GetString();

        Assert.Contains("Generado el 2026-08-05 22:30", texto);
        Assert.DoesNotContain("2026-08-06", texto);
    }

    // ---- task 9.10: rol un escalón debajo del gate, mitad export ---------------------------------

    [Fact]
    public async Task UnVendedorEsRechazadoDelExportDeExistencias()
    {
        var ctx = await PrepararAsync(nameof(UnVendedorEsRechazadoDelExportDeExistencias));

        var respuesta = await LlamarExportAsync(ctx.Vendedor, ctx.IdPuntoVenta);

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    // ---- cap guard test — mismo patrón que TesoreriaExportTests: tope acotado vía
    // WithWebHostBuilder, cantidad real de filas en el mensaje de rechazo ---------------------------

    [Fact]
    public async Task UnaExportacionQueSuperaElTopeSeRechazaConLaCantidadReal()
    {
        using var factoryBajo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.Configure<OpcionesDeExportacion>(o => o.TopeDeFilas = 3)));

        var ctx = await PrepararAsync(nameof(UnaExportacionQueSuperaElTopeSeRechazaConLaCantidadReal), factoryBajo);

        for (var i = 0; i < 4; i++)
        {
            var idArticulo = await SembrarArticuloAsync(ctx, $"articulo-tope-{i}");
            await SembrarStockAsync(ctx, idArticulo, 1m);
        }

        var respuesta = await LlamarExportAsync(ctx.Admin, ctx.IdPuntoVenta);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.NotEqual(ContentTypeXlsx, respuesta.Content.Headers.ContentType?.MediaType);

        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("exportacion_demasiado_grande", problema.GetProperty("codigo").GetString());
        Assert.Contains("tiene 4 filas", problema.GetProperty("title").GetString());
    }

    [Fact]
    public async Task LosCompuestosSinFilaDeStockCuentanParaElTopeDeLaExportacion()
    {
        using var factoryBajo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.Configure<OpcionesDeExportacion>(o => o.TopeDeFilas = 3)));

        var ctx = await PrepararAsync(nameof(LosCompuestosSinFilaDeStockCuentanParaElTopeDeLaExportacion), factoryBajo);

        for (var i = 0; i < 2; i++)
        {
            await SembrarStockAsync(ctx, await SembrarArticuloAsync(ctx, $"articulo-tope-comun-{i}"), 1m);
            var idCompuesto = await SembrarArticuloAsync(ctx, $"articulo-tope-compuesto-{i}");
            await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
            db.ArticulosComponentes.Add(new ArticuloComponente
            {
                IdTenant = ctx.IdTenant, IdArticulo = idCompuesto, Concepto = "film", CostoUnitario = 1m, Cantidad = 1m
            });
            await db.SaveChangesAsync();
        }

        var respuesta = await LlamarExportAsync(ctx.Admin, ctx.IdPuntoVenta);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("exportacion_demasiado_grande", problema.GetProperty("codigo").GetString());
        Assert.Contains("tiene 4 filas", problema.GetProperty("title").GetString());
    }

    // ---- barrido export: FormatoDeExportacion.Parsear en esta ruta -------------------------------

    /// <summary>Sin la llamada a <see cref="FormatoDeExportacion.Parsear"/> dentro de
    /// <c>/stock/existencias/export</c>, un <c>formato=pdf</c> devolvería 200 XLSX en vez de 400 —
    /// mismo patrón que <c>ReportesVentasResumenExportTests</c>. No necesita datos sembrados: el
    /// parseo del formato corre antes de cualquier lectura.</summary>
    [Fact]
    public async Task UnFormatoNoSoportadoRechazaConProblemDetailsEnElExportDeExistencias()
    {
        var ctx = await PrepararAsync(nameof(UnFormatoNoSoportadoRechazaConProblemDetailsEnElExportDeExistencias));

        var respuesta = await LlamarExportAsync(ctx.Admin, ctx.IdPuntoVenta, formato: "pdf");

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.NotEqual(ContentTypeXlsx, respuesta.Content.Headers.ContentType?.MediaType);

        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("formato_no_soportado", problema.GetProperty("codigo").GetString());
    }

    // ---- barrido export: borde EXACTO del tope (200, no 400) --------------------------------------

    /// <summary>Discriminador real del ÚNICO <c>GuardaDeTope.Exigir</c> de esta ruta AGREGADA del
    /// lado del ÉXITO: sin este test, mutar <c>Exigir(tabla.Filas.Count, tope)</c> a
    /// <c>Exigir(tabla.Filas.Count, tope - 1)</c> sobrevive — <c>UnaExportacionQueSuperaElTopeSeRechazaConLaCantidadReal</c>
    /// solo cubre el rechazo por ARRIBA del tope. Acá se exportan EXACTAMENTE <c>tope</c> filas
    /// (un artículo con stock = una fila, sin fila de totales) y se espera 200 con el workbook
    /// completo.</summary>
    [Fact]
    public async Task UnaExportacionDeExactamenteElTopeDeFilasSeAceptaCompleta()
    {
        using var factoryBajo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.Configure<OpcionesDeExportacion>(o => o.TopeDeFilas = 3)));

        var ctx = await PrepararAsync(nameof(UnaExportacionDeExactamenteElTopeDeFilasSeAceptaCompleta), factoryBajo);

        for (var i = 0; i < 3; i++)
        {
            var idArticulo = await SembrarArticuloAsync(ctx, $"articulo-tope-existencias-{i}");
            await SembrarStockAsync(ctx, idArticulo, 1m);
        }

        var respuesta = await LlamarExportAsync(ctx.Admin, ctx.IdPuntoVenta);
        var cuerpoError = respuesta.IsSuccessStatusCode ? string.Empty : await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpoError);
        Assert.Equal(ContentTypeXlsx, respuesta.Content.Headers.ContentType?.MediaType);

        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();

        // Header en la fila 6, datos desde la 7 (mismo layout que el test de igualdad de arriba):
        // las tope=3 filas ocupan 7-9, y la fila 10 tiene que quedar vacía.
        const int primeraFilaDeDatos = 7;
        for (var i = 0; i < 3; i++)
        {
            Assert.False(hoja.Row(primeraFilaDeDatos + i).IsEmpty());
        }
        Assert.True(hoja.Row(primeraFilaDeDatos + 3).IsEmpty());
    }
}
