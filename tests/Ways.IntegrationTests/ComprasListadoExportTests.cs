using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using ClosedXML.Excel;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.Compras;
using Ways.Application.Exportacion;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Pagos;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// stage-11-exportacion-reportes, Slice 3: <c>GET /api/compras/export</c> — mismo patrón de
/// <c>ConstruirQuery</c> compartido que <c>VentasListadoExportTests</c>, sin
/// <c>idPuntoVenta</c> (el listado JSON de compras tampoco lo tiene): Empresa/zona usan el
/// default de <c>AlcanceDeListadoHttp</c>. El backstop de carrera del <c>+1</c> se prueba una
/// sola vez para toda la slice, en <c>VentasListadoExportTests</c> (design decisión de la
/// slice: la única query real de tipo COUNT contra la que compras/estado-de-cuenta compartirían
/// el mismo mecanismo, ya cubierto).
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ComprasListadoExportTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string ContentTypeXlsx =
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, HttpClient Admin, HttpClient Root, int IdProveedor, int IdTipoCFA,
        int IdEmpleadoAdmin);

    private async Task<Contexto> PrepararAsync(string nombre, WebApplicationFactory<Program> factory)
    {
        var root = factory.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);
        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = factory.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        var rootLogueado = factory.CreateClient();
        var reloginRoot = await rootLogueado.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, reloginRoot.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(),
            IdTenant = resultado.IdTenant, RazonSocial = nombre, IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync();

        var idTipoCFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, admin, rootLogueado, proveedor.Id, idTipoCFA,
            resultado.IdUsuarioAdmin);
    }

    /// <summary>Siembra directo en estado <c>Confirmada</c> — sin pasar por
    /// <c>ServicioDeCompras</c>, mismo criterio que las siembras directas de reportes. Fecha fija
    /// a mediodía UTC.</summary>
    private async Task SembrarCompraAsync(Contexto ctx, DateOnly fecha, decimal total, string numeroExterno)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var mediodia = new DateTimeOffset(fecha.Year, fecha.Month, fecha.Day, 12, 0, 0, TimeSpan.Zero);

        db.ComprobantesCompra.Add(new ComprobanteCompra
        {
            IdTenant = ctx.IdTenant,
            IdProveedor = ctx.IdProveedor,
            IdTipoComprobante = ctx.IdTipoCFA,
            NumeroExterno = numeroExterno,
            FechaComprobante = fecha,
            FechaRecepcion = mediodia,
            IdPuntoVenta = ctx.IdPuntoVenta,
            IdEmpleado = ctx.IdEmpleadoAdmin,
            Subtotal = total,
            DescuentoTotal = 0m,
            Total = total,
            Estado = EstadoCompra.Confirmada,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });
        await db.SaveChangesAsync();
    }

    // judgment-day fix (Juez B, WARNING, residual cerrado): offset -03:00 REAL (no "Z") — así
    // revertir el call site de /api/compras/export al viejo `DateOnly.FromDateTime(...UtcDateTime)`
    // corre la fecha MOSTRADA (ver assert de nombre de archivo en
    // ElExportEsIgualAlListadoJsonParaLosMismosParametros), algo que un offset "Z" nunca discrimina.
    private static string ConstruirQuery(DateOnly desde, DateOnly hasta, string? formato) =>
        $"desde={desde:yyyy-MM-dd}T00:00:00-03:00&hasta={hasta:yyyy-MM-dd}T23:59:59-03:00" +
        (formato is null ? string.Empty : $"&formato={formato}");

    private static Task<HttpResponseMessage> LlamarListadoAsync(HttpClient cliente, DateOnly desde, DateOnly hasta) =>
        cliente.GetAsync($"/api/compras?{ConstruirQuery(desde, hasta, null)}&tamanio=200");

    private static Task<HttpResponseMessage> LlamarExportAsync(
        HttpClient cliente, DateOnly desde, DateOnly hasta, string formato = "xlsx") =>
        cliente.GetAsync($"/api/compras/export?{ConstruirQuery(desde, hasta, formato)}");

    // ---- task 3.5: la exportación es igual al listado JSON --------------------------------------

    [Fact]
    public async Task ElExportEsIgualAlListadoJsonParaLosMismosParametros()
    {
        var ctx = await PrepararAsync(nameof(ElExportEsIgualAlListadoJsonParaLosMismosParametros), fixture);
        var desde = new DateOnly(2026, 8, 1);
        var hasta = new DateOnly(2026, 8, 2);

        await SembrarCompraAsync(ctx, desde, 500m, "0001-00000001");
        await SembrarCompraAsync(ctx, hasta, 300m, "0001-00000002");

        var jsonRespuesta = await LlamarListadoAsync(ctx.Admin, desde, hasta);
        Assert.Equal(HttpStatusCode.OK, jsonRespuesta.StatusCode);
        var pagina = JsonSerializer.Deserialize<PaginaDeCompras>(await jsonRespuesta.Content.ReadAsStringAsync(), OpcionesJson)!;
        Assert.Equal(2, pagina.Items.Count);

        var exportRespuesta = await LlamarExportAsync(ctx.Admin, desde, hasta);
        var cuerpoError = exportRespuesta.IsSuccessStatusCode ? string.Empty : await exportRespuesta.Content.ReadAsStringAsync();
        Assert.True(exportRespuesta.StatusCode == HttpStatusCode.OK, cuerpoError);
        Assert.Equal(ContentTypeXlsx, exportRespuesta.Content.Headers.ContentType?.MediaType);

        // judgment-day fix (Juez B, WARNING, residual cerrado): nombre de archivo derivado de
        // FechaDelRango.De — con el offset -03:00 real de ConstruirQuery, revertir el call site de
        // ComprasEndpoints.cs al viejo `DateOnly.FromDateTime(hasta.UtcDateTime)` correría `hasta`
        // un día (23:59:59-03:00 cae en 02:59:59Z del día siguiente) y este assert lo atrapa.
        var nombreEsperado = NombreDeArchivo.Construir("compras_listado", "todas", desde, hasta);
        var disposicionExport = exportRespuesta.Content.Headers.ContentDisposition?.ToString() ?? string.Empty;
        Assert.Contains($"filename=\"{nombreEsperado}\"", disposicionExport);

        using var libro = new XLWorkbook(new MemoryStream(await exportRespuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();

        // Fila 6 = título de tabla (mutation-proof-tests regla 8): el header es lo que ata cada
        // celda de datos a su columna, sin este assert un swap de labels pasa inadvertido porque
        // el test de igualdad de abajo solo lee celdas por posición.
        const int filaDeEncabezados = 6;
        Assert.Equal(
            ["Comprobante", "Proveedor", "Nombre del proveedor", "Fecha del comprobante", "Fecha de carga", "Estado", "Estado de pago", "Total"],
            Enumerable.Range(1, 8).Select(c => hoja.Cell(filaDeEncabezados, c).GetString()));

        var zona = TimeZoneInfo.FindSystemTimeZoneById("America/Argentina/Buenos_Aires");
        const int primeraFilaDeDatos = 7;
        for (var i = 0; i < pagina.Items.Count; i++)
        {
            var item = pagina.Items[i];
            var fila = hoja.Row(primeraFilaDeDatos + i);
            Assert.Equal(item.NumeroExterno, fila.Cell(1).GetString());
            Assert.Equal(item.IdProveedor, fila.Cell(2).GetValue<int>());
            Assert.Equal(item.NombreProveedor, fila.Cell(3).GetString());
            Assert.Equal(item.FechaComprobante!.Value.ToDateTime(TimeOnly.MinValue), fila.Cell(4).GetValue<DateTime>());
            Assert.Equal(TimeZoneInfo.ConvertTime(item.FechaRecepcion!.Value, zona).DateTime, fila.Cell(5).GetValue<DateTime>());
            Assert.Equal(item.Estado.ToString(), fila.Cell(6).GetString());
            Assert.Equal(item.EstadoPago, fila.Cell(7).GetString());
            Assert.Equal(item.Total, fila.Cell(8).GetValue<decimal>());
        }
    }

    // ---- task 3.6: 403 para el rol excluido de OperacionDePos ------------------------------------

    [Fact]
    public async Task UnRootEsRechazadoDelExportDeCompras()
    {
        var ctx = await PrepararAsync(nameof(UnRootEsRechazadoDelExportDeCompras), fixture);
        var hoy = new DateOnly(2026, 8, 1);

        var respuesta = await LlamarExportAsync(ctx.Root, hoy, hoy);

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    // ---- task 3.7: rechazo por tope ---------------------------------------------------------------

    /// <summary>Discriminador real del PRIMER <c>GuardaDeTope.Exigir</c> (sobre el <c>COUNT(*)</c>):
    /// se siembra tope+2 (5, no tope+1) filas porque con solo 4 filas el <c>COUNT(*)</c> real y la
    /// lectura truncada por <c>.Take(tope + 1)</c> coinciden en "4" — borrar el primer <c>Exigir</c>
    /// sobrevive porque el segundo rechaza igual con el mismo número. Con 5 filas el <c>Take(4)</c>
    /// trunca: el mutante reporta "4" (el truncado) en vez de la cantidad REAL "5", y el assert de
    /// abajo lo discrimina.</summary>
    [Fact]
    public async Task UnaExportacionQueSuperaElTopeSeRechazaConLaCantidadReal()
    {
        using var factoryBajo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.Configure<OpcionesDeExportacion>(o => o.TopeDeFilas = 3)));

        var ctx = await PrepararAsync(nameof(UnaExportacionQueSuperaElTopeSeRechazaConLaCantidadReal), factoryBajo);
        var dia = new DateOnly(2026, 8, 1);

        for (var i = 0; i < 5; i++)
        {
            await SembrarCompraAsync(ctx, dia, 100m + i, $"0001-0000000{i}");
        }

        var respuesta = await LlamarExportAsync(ctx.Admin, dia, dia);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.NotEqual(ContentTypeXlsx, respuesta.Content.Headers.ContentType?.MediaType);

        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("exportacion_demasiado_grande", problema.GetProperty("codigo").GetString());
        Assert.Contains("tiene 5 filas", problema.GetProperty("title").GetString());
    }

    // ---- FormatoDeExportacion.Parsear en esta ruta (barrido de gaps compartidos) ------------------

    /// <summary>Sin este test, borrar la llamada a <see cref="FormatoDeExportacion.Parsear"/> en
    /// <c>/api/compras/export</c> sobrevive — un <c>formato=pdf</c> devolvería 200 XLSX en vez de
    /// 400.</summary>
    [Fact]
    public async Task UnFormatoNoSoportadoRechazaConProblemDetailsEnElExportDeCompras()
    {
        var ctx = await PrepararAsync(nameof(UnFormatoNoSoportadoRechazaConProblemDetailsEnElExportDeCompras), fixture);
        var hoy = new DateOnly(2026, 8, 1);

        var respuesta = await LlamarExportAsync(ctx.Admin, hoy, hoy, formato: "pdf");

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.NotEqual(ContentTypeXlsx, respuesta.Content.Headers.ContentType?.MediaType);

        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("formato_no_soportado", problema.GetProperty("codigo").GetString());
    }

    // ---- exportar exactamente el tope de filas es legítimo (barrido de gaps compartidos) ----------

    /// <summary>Discriminador real del SEGUNDO <c>GuardaDeTope.Exigir</c> del lado del ÉXITO: sin
    /// este test, mutar ese segundo <c>Exigir</c> a <c>Exigir(items.Count, tope - 1)</c> sobrevive
    /// — <c>UnaExportacionQueSuperaElTopeSeRechazaConLaCantidadReal</c> solo cubre el rechazo por
    /// ARRIBA del tope. Acá se exportan EXACTAMENTE <c>tope</c> filas y se espera 200 con el
    /// workbook completo.</summary>
    [Fact]
    public async Task UnaExportacionDeExactamenteElTopeDeFilasSeAceptaCompleta()
    {
        using var factoryBajo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.Configure<OpcionesDeExportacion>(o => o.TopeDeFilas = 3)));

        var ctx = await PrepararAsync(nameof(UnaExportacionDeExactamenteElTopeDeFilasSeAceptaCompleta), factoryBajo);
        var dia = new DateOnly(2026, 8, 1);

        for (var i = 0; i < 3; i++)
        {
            await SembrarCompraAsync(ctx, dia, 100m + i, $"0001-0000000{i}");
        }

        var respuesta = await LlamarExportAsync(ctx.Admin, dia, dia);
        var cuerpoError = respuesta.IsSuccessStatusCode ? string.Empty : await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpoError);
        Assert.Equal(ContentTypeXlsx, respuesta.Content.Headers.ContentType?.MediaType);

        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();

        // Encabezado en la fila 6, datos desde la 7 (mismo layout que
        // ElExportEsIgualAlListadoJsonParaLosMismosParametros): las tope=3 filas ocupan 7-9, la
        // fila 10 debe quedar vacía.
        const int primeraFilaDeDatos = 7;
        for (var i = 0; i < 3; i++)
        {
            Assert.False(hoja.Row(primeraFilaDeDatos + i).IsEmpty());
        }
        Assert.True(hoja.Row(primeraFilaDeDatos + 3).IsEmpty());
    }

    // ---- lista de compras: filtros, proveedor por fantasía y estado de pago --------------------

    private sealed record Escenario(
        int IdPagadaTotal, int IdParcial, int IdPagadaPorRedondeo, int IdSinPagos, int IdBorrador, int IdTipoCFB);

    private async Task<int> CrearProveedorAsync(Contexto ctx, string razonSocial, string? fantasia, bool deBaja = false)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var idCondicion = await db.CondicionesFiscales.Select(c => c.Id).FirstAsync();
        var proveedor = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(),
            IdTenant = ctx.IdTenant, RazonSocial = razonSocial, NombreFantasia = fantasia, IdCondicionFiscal = idCondicion,
            CreatedAt = ahora, UpdatedAt = ahora, DeletedAt = deBaja ? ahora : null
        };
        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync();
        return proveedor.Id;
    }

    private async Task<int> SembrarCompraAsync(
        Contexto ctx, int idProveedor, int idTipo, string? numero, DateOnly? fechaComprobante, decimal total,
        EstadoCompra estado = EstadoCompra.Confirmada)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var compra = new ComprobanteCompra
        {
            IdTenant = ctx.IdTenant, IdProveedor = idProveedor, IdTipoComprobante = idTipo, NumeroExterno = numero,
            FechaComprobante = fechaComprobante,
            FechaRecepcion = estado != EstadoCompra.Borrador ? ahora : null,
            IdPuntoVenta = ctx.IdPuntoVenta, IdEmpleado = ctx.IdEmpleadoAdmin,
            Subtotal = total, DescuentoTotal = 0m, Total = total, Estado = estado, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.ComprobantesCompra.Add(compra);
        await db.SaveChangesAsync();
        return compra.Id;
    }

    private async Task AplicarPagoAsync(
        Contexto ctx, int idTurno, int idCompra, int idProveedor, decimal importe, bool liberada = false)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var idEmpresa = await db.PuntosVenta.Where(p => p.Id == ctx.IdPuntoVenta).Select(p => p.IdEmpresa).FirstAsync();
        var idMedio = await db.MediosPago.Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var pago = new Pago
        {
            IdTenant = ctx.IdTenant, Fecha = ahora, IdEmpresa = idEmpresa, IdPuntoVenta = ctx.IdPuntoVenta, IdTurnoCaja = idTurno,
            IdEmpleado = ctx.IdEmpleadoAdmin, Categoria = CategoriaPago.Proveedor, OrigenFondos = OrigenFondosPago.CajaTurno,
            IdProveedor = idProveedor, Concepto = "Pago de prueba del listado", Importe = importe, IdComprobanteCompra = idCompra,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Pagos.Add(pago);
        await db.SaveChangesAsync();
        db.ItemsPago.Add(new ItemPago
        {
            IdTenant = ctx.IdTenant, IdPago = pago.Id, IdMedioPago = idMedio, Importe = importe, CreatedAt = ahora, UpdatedAt = ahora
        });
        db.AplicacionesPago.Add(new AplicacionPago
        {
            IdTenant = ctx.IdTenant, IdPago = pago.Id, IdComprobanteCompra = idCompra, Importe = importe,
            Origen = OrigenAplicacionPago.Migracion, IdEmpleado = ctx.IdEmpleadoAdmin, Fecha = ahora,
            CreatedAt = ahora, UpdatedAt = ahora, DeletedAt = liberada ? ahora : null
        });
        await db.SaveChangesAsync();
    }

    private async Task PerdonarPorRedondeoAsync(Contexto ctx, int idCompra, int idProveedor, decimal perdonado)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        db.MovimientosCuentaCorrienteProveedor.Add(new MovimientoCuentaCorrienteProveedor
        {
            IdTenant = ctx.IdTenant, IdProveedor = idProveedor, Fecha = DateTimeOffset.UtcNow, IdPuntoVenta = ctx.IdPuntoVenta,
            IdEmpleado = ctx.IdEmpleadoAdmin, Tipo = TipoMovimientoCcProveedor.Redondeo, IdComprobanteCompra = idCompra,
            Importe = -perdonado, SaldoResultante = 0m
        });
        await db.SaveChangesAsync();
    }

    /// <summary>Cinco compras con un estado de pago distinto cada una: pagada exacta, parcial, saldada por redondeo,
    /// sin pagos y un borrador. El proveedor de la última confirmada está dado de baja.</summary>
    private async Task<Escenario> SembrarEscenarioAsync(Contexto ctx)
    {
        var turno = await ctx.Admin.PostAsJsonAsync("/api/caja/turnos", new SolicitudDeApertura(ctx.IdPuntoVenta, 0m, "Apertura"));
        Assert.Equal(HttpStatusCode.Created, turno.StatusCode);
        var idTurno = JsonSerializer.Deserialize<TurnoResumen>(await turno.Content.ReadAsStringAsync(), OpcionesJson)!.Id;

        int idCFB;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            idCFB = await db.TiposComprobante.Where(t => t.Codigo == "C-FB").Select(t => t.Id).SingleAsync();
        }

        var conFantasia = await CrearProveedorAsync(ctx, "Razon Con Fantasia SA", "  Fantasia Uno  ");
        var sinFantasia = await CrearProveedorAsync(ctx, "Razon Sin Fantasia SA", "   ");
        var deBaja = await CrearProveedorAsync(ctx, "Razon De Baja SA", "Fantasia De Baja", deBaja: true);

        var pagada = await SembrarCompraAsync(ctx, conFantasia, ctx.IdTipoCFA, "0001-00000101", new DateOnly(2026, 8, 1), 1000m);
        await AplicarPagoAsync(ctx, idTurno, pagada, conFantasia, 1000m);

        var parcial = await SembrarCompraAsync(ctx, conFantasia, ctx.IdTipoCFA, "0001-00000102", new DateOnly(2026, 8, 10), 1000m);
        await AplicarPagoAsync(ctx, idTurno, parcial, conFantasia, 400m);

        var porRedondeo = await SembrarCompraAsync(ctx, sinFantasia, idCFB, "0002-00000103", new DateOnly(2026, 8, 20), 1000m);
        await AplicarPagoAsync(ctx, idTurno, porRedondeo, sinFantasia, 600m);
        await PerdonarPorRedondeoAsync(ctx, porRedondeo, sinFantasia, 400m);

        var sinPagos = await SembrarCompraAsync(ctx, deBaja, idCFB, "ABC-9", new DateOnly(2026, 9, 1), 500m);
        var borrador = await SembrarCompraAsync(
            ctx, conFantasia, ctx.IdTipoCFA, "0001-00000105", new DateOnly(2026, 8, 5), 700m, EstadoCompra.Borrador);

        return new Escenario(pagada, parcial, porRedondeo, sinPagos, borrador, idCFB);
    }

    private static async Task<PaginaDeCompras> ListarAsync(HttpClient cliente, string consulta, int tamanio = 200)
    {
        var respuesta = await cliente.GetAsync($"/api/compras?tamanio={tamanio}&{consulta}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<PaginaDeCompras>(cuerpo, OpcionesJson)!;
    }

    private static IReadOnlyList<int> Ids(PaginaDeCompras pagina) => pagina.Items.Select(i => i.Id).Order().ToList();

    [Fact]
    public async Task ElListadoTraeElProveedorPorFantasiaFechaDelComprobanteYEstadoDePago()
    {
        var ctx = await PrepararAsync(nameof(ElListadoTraeElProveedorPorFantasiaFechaDelComprobanteYEstadoDePago), fixture);
        var e = await SembrarEscenarioAsync(ctx);

        var pagina = await ListarAsync(ctx.Admin, "");
        var porId = pagina.Items.ToDictionary(i => i.Id);

        Assert.Equal("Fantasia Uno", porId[e.IdPagadaTotal].NombreProveedor);
        Assert.Equal("Razon Sin Fantasia SA", porId[e.IdPagadaPorRedondeo].NombreProveedor);
        Assert.Null(porId[e.IdSinPagos].NombreProveedor);
        Assert.Equal(new DateOnly(2026, 8, 1), porId[e.IdPagadaTotal].FechaComprobante);

        Assert.Equal("Pagada", porId[e.IdPagadaTotal].EstadoPago);
        Assert.Equal("Pendiente", porId[e.IdParcial].EstadoPago);
        Assert.Equal("Pagada", porId[e.IdPagadaPorRedondeo].EstadoPago);
        Assert.Equal("Pendiente", porId[e.IdSinPagos].EstadoPago);
        Assert.Null(porId[e.IdBorrador].EstadoPago);
    }

    [Fact]
    public async Task ElFiltroPorEstadoDePagoCoincideConLaFilaYElTotalEsElDelFiltro()
    {
        var ctx = await PrepararAsync(nameof(ElFiltroPorEstadoDePagoCoincideConLaFilaYElTotalEsElDelFiltro), fixture);
        var e = await SembrarEscenarioAsync(ctx);

        var pagadas = await ListarAsync(ctx.Admin, "estadoPago=pagada");
        var pendientes = await ListarAsync(ctx.Admin, "estadoPago=pendiente");

        Assert.Equal([e.IdPagadaTotal, e.IdPagadaPorRedondeo], Ids(pagadas));
        Assert.Equal([e.IdParcial, e.IdSinPagos], Ids(pendientes));
        Assert.Equal(2, pagadas.Total);
        Assert.Equal(2, pendientes.Total);
        Assert.All(pagadas.Items, i => Assert.Equal("Pagada", i.EstadoPago));
        Assert.All(pendientes.Items, i => Assert.Equal("Pendiente", i.EstadoPago));

        var paginada = await ListarAsync(ctx.Admin, "estadoPago=pendiente", tamanio: 1);
        Assert.Equal(2, paginada.Total);
        Assert.Single(paginada.Items);
    }

    [Fact]
    public async Task UnEstadoDePagoInvalidoEsUn400()
    {
        var ctx = await PrepararAsync(nameof(UnEstadoDePagoInvalidoEsUn400), fixture);

        var respuesta = await ctx.Admin.GetAsync("/api/compras?estadoPago=parcial");

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
    }

    [Fact]
    public async Task LosFiltrosDeNumeroTipoYFechaDelComprobanteAcotanElListado()
    {
        var ctx = await PrepararAsync(nameof(LosFiltrosDeNumeroTipoYFechaDelComprobanteAcotanElListado), fixture);
        var e = await SembrarEscenarioAsync(ctx);

        var porNumero = await ListarAsync(ctx.Admin, "numero=abc");
        Assert.Equal([e.IdSinPagos], Ids(porNumero));
        Assert.Equal(1, porNumero.Total);

        var porNumeroParcial = await ListarAsync(ctx.Admin, "numero=00000102");
        Assert.Equal([e.IdParcial], Ids(porNumeroParcial));

        var porTipo = await ListarAsync(ctx.Admin, $"idTipoComprobante={e.IdTipoCFB}");
        Assert.Equal([e.IdPagadaPorRedondeo, e.IdSinPagos], Ids(porTipo));

        var porRango = await ListarAsync(ctx.Admin, "fechaComprobanteDesde=2026-08-10&fechaComprobanteHasta=2026-08-20");
        Assert.Equal([e.IdParcial, e.IdPagadaPorRedondeo], Ids(porRango));

        var soloDesde = await ListarAsync(ctx.Admin, "fechaComprobanteDesde=2026-08-21");
        Assert.Equal([e.IdSinPagos], Ids(soloDesde));

        var soloHasta = await ListarAsync(ctx.Admin, "fechaComprobanteHasta=2026-08-01");
        Assert.Equal([e.IdPagadaTotal], Ids(soloHasta));
    }

    [Fact]
    public async Task ElExportRespetaLosNuevosFiltros()
    {
        var ctx = await PrepararAsync(nameof(ElExportRespetaLosNuevosFiltros), fixture);
        await SembrarEscenarioAsync(ctx);

        var respuesta = await ctx.Admin.GetAsync(
            "/api/compras/export?formato=xlsx&desde=2000-01-01T00:00:00-03:00&hasta=2100-01-01T00:00:00-03:00&estadoPago=pagada");
        var cuerpo = respuesta.IsSuccessStatusCode ? string.Empty : await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);

        using var libro = new XLWorkbook(new MemoryStream(await respuesta.Content.ReadAsByteArrayAsync()));
        var hoja = libro.Worksheets.First();
        var filas = Enumerable.Range(7, 5).Select(r => hoja.Row(r)).Where(f => !f.IsEmpty()).ToList();

        Assert.Equal(2, filas.Count);
        Assert.All(filas, f => Assert.Equal("Pagada", f.Cell(7).GetString()));
        Assert.Contains(filas, f => f.Cell(3).GetString() == "Fantasia Uno");
    }

    // ---- lista de compras: orden en el servidor, pendiente y totales --------------------------------

    /// <summary>El escenario base más una compra anulada (300, 2026-08-15) y una nota de crédito confirmada (200,
    /// 2026-08-25), en orden de alta: pagada, parcial, por redondeo, sin pagos, borrador, anulada, nota. Totales sin
    /// filtros (sin la anulada, nota restando): importe 4000, pendiente 1100 (parcial 600 y sin pagos 500).</summary>
    private sealed record EscenarioConTotales(Escenario Base, int IdAnulada, int IdNota, int IdTipoNota)
    {
        public int[] EnOrdenDeAlta =>
            [Base.IdPagadaTotal, Base.IdParcial, Base.IdPagadaPorRedondeo, Base.IdSinPagos, Base.IdBorrador, IdAnulada, IdNota];

        public List<int> Posiciones(string posiciones) =>
            [.. posiciones.Split(',').Select(p => EnOrdenDeAlta[int.Parse(p) - 1])];
    }

    private async Task<EscenarioConTotales> SembrarEscenarioConTotalesAsync(Contexto ctx)
    {
        var e = await SembrarEscenarioAsync(ctx);

        int idTipoNota;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            idTipoNota = await db.TiposComprobante.Where(t => t.Codigo == "C-NCA").Select(t => t.Id).SingleAsync();
        }

        var anulada = await SembrarCompraAsync(
            ctx, ctx.IdProveedor, ctx.IdTipoCFA, "0001-00000106", new DateOnly(2026, 8, 15), 300m, EstadoCompra.Anulada);
        var nota = await SembrarCompraAsync(ctx, ctx.IdProveedor, idTipoNota, "0001-00000107", new DateOnly(2026, 8, 25), 200m);

        // Un pago aplicado y después liberado a la compra sin pagos: no cuenta como pagado.
        int idTurno;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            idTurno = await db.TurnosCaja.Select(t => t.Id).FirstAsync();
        }

        await AplicarPagoAsync(ctx, idTurno, e.IdSinPagos, await IdProveedorDeAsync(ctx, e.IdSinPagos), 500m, liberada: true);

        return new EscenarioConTotales(e, anulada, nota, idTipoNota);
    }

    private async Task<int> IdProveedorDeAsync(Contexto ctx, int idCompra)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        return await db.ComprobantesCompra.Where(c => c.Id == idCompra).Select(c => c.IdProveedor).SingleAsync();
    }

    private static async Task<(List<CompraListada> Filas, PaginaDeCompras Primera)> RecorrerAsync(
        HttpClient cliente, string consulta)
    {
        var filas = new List<CompraListada>();
        PaginaDeCompras? primera = null;
        for (var numero = 1; ; numero++)
        {
            var pagina = await ListarAsync(cliente, $"pagina={numero}&{consulta}", tamanio: 2);
            primera ??= pagina;
            filas.AddRange(pagina.Items);
            if (numero * 2 >= pagina.Total)
            {
                break;
            }
        }

        return (filas, primera!);
    }

    [Theory]
    [InlineData("estadoPago", "ascendente", "1,3,2,4,5,6,7")]
    [InlineData("estadoPago", "descendente", "2,4,1,3,5,6,7")]
    [InlineData("fechaComprobante", "ascendente", "1,5,2,6,3,7,4")]
    [InlineData("fechaComprobante", "descendente", "4,7,3,6,2,5,1")]
    [InlineData("total", "ascendente", "7,6,4,5,1,2,3")]
    [InlineData("total", "descendente", "1,2,3,5,4,6,7")]
    [InlineData("pendiente", "ascendente", "1,3,5,6,7,4,2")]
    [InlineData("pendiente", "descendente", "2,4,1,3,5,6,7")]
    public async Task LasPaginasContinuanElOrdenDeEstadoDePagoFechaDelComprobanteTotalYPendiente(
        string orden, string direccion, string esperado)
    {
        var ctx = await PrepararAsync($"Ord{orden}{direccion[..3]}", fixture);
        var e = await SembrarEscenarioConTotalesAsync(ctx);

        var (filas, _) = await RecorrerAsync(ctx.Admin, $"orden={orden}&direccion={direccion}");

        Assert.Equal(e.Posiciones(esperado), filas.Select(f => f.Id).ToList());
    }

    [Fact]
    public async Task SinOrdenElListadoVaPorLaFechaDelComprobanteDescendente()
    {
        var ctx = await PrepararAsync(nameof(SinOrdenElListadoVaPorLaFechaDelComprobanteDescendente), fixture);
        var e = await SembrarEscenarioConTotalesAsync(ctx);

        var (filas, _) = await RecorrerAsync(ctx.Admin, "");

        Assert.Equal(e.Posiciones("4,7,3,6,2,5,1"), filas.Select(f => f.Id).ToList());
    }

    [Fact]
    public async Task ElPendienteYElEstadoDePagoDeLaFilaSalenDeLaMismaCuentaQueElOrdenYElFiltro()
    {
        var ctx = await PrepararAsync(nameof(ElPendienteYElEstadoDePagoDeLaFilaSalenDeLaMismaCuentaQueElOrdenYElFiltro), fixture);
        var e = await SembrarEscenarioConTotalesAsync(ctx);

        var pagina = await ListarAsync(ctx.Admin, "");
        var porId = pagina.Items.ToDictionary(i => i.Id);

        Assert.Equal(0m, porId[e.Base.IdPagadaTotal].SaldoPendiente);
        Assert.Equal(600m, porId[e.Base.IdParcial].SaldoPendiente);
        Assert.Equal(0m, porId[e.Base.IdPagadaPorRedondeo].SaldoPendiente);
        Assert.Equal(500m, porId[e.Base.IdSinPagos].SaldoPendiente);
        Assert.Equal(0m, porId[e.Base.IdBorrador].SaldoPendiente);
        Assert.Equal(0m, porId[e.IdAnulada].SaldoPendiente);
        Assert.Equal(0m, porId[e.IdNota].SaldoPendiente);
        Assert.Null(porId[e.IdNota].EstadoPago);
        Assert.Null(porId[e.IdAnulada].EstadoPago);

        var pendientes = await ListarAsync(ctx.Admin, "estadoPago=pendiente&orden=pendiente&direccion=descendente");
        Assert.Equal([e.Base.IdParcial, e.Base.IdSinPagos], pendientes.Items.Select(i => i.Id).ToList());
    }

    [Fact]
    public async Task LosTotalesSumanTodoElConjuntoFiltradoSinLasAnuladasYRestandoLasNotasDeCredito()
    {
        var ctx = await PrepararAsync(nameof(LosTotalesSumanTodoElConjuntoFiltradoSinLasAnuladasYRestandoLasNotasDeCredito), fixture);
        await SembrarEscenarioConTotalesAsync(ctx);

        var todas = await ListarAsync(ctx.Admin, "");
        Assert.Equal(7, todas.Total);
        Assert.Equal(4000m, todas.TotalImporte);
        Assert.Equal(1100m, todas.TotalPendiente);

        var pendientes = await ListarAsync(ctx.Admin, "estadoPago=pendiente");
        Assert.Equal(1500m, pendientes.TotalImporte);
        Assert.Equal(1100m, pendientes.TotalPendiente);

        var rango = await ListarAsync(ctx.Admin, "fechaComprobanteDesde=2026-08-10&fechaComprobanteHasta=2026-08-20");
        Assert.Equal(3, rango.Total);
        Assert.Equal(2000m, rango.TotalImporte);
        Assert.Equal(600m, rango.TotalPendiente);

        var soloAnuladas = await ListarAsync(ctx.Admin, "estado=Anulada");
        Assert.Equal(1, soloAnuladas.Total);
        Assert.Equal(0m, soloAnuladas.TotalImporte);
        Assert.Equal(0m, soloAnuladas.TotalPendiente);

        var vacio = await ListarAsync(ctx.Admin, "numero=no-existe");
        Assert.Equal(0, vacio.Total);
        Assert.Equal(0m, vacio.TotalImporte);
        Assert.Equal(0m, vacio.TotalPendiente);
    }

    [Fact]
    public async Task LosTotalesSonLosMismosEnCadaPaginaYCoincidenConLaSumaDeTodasLasFilas()
    {
        var ctx = await PrepararAsync(nameof(LosTotalesSonLosMismosEnCadaPaginaYCoincidenConLaSumaDeTodasLasFilas), fixture);
        var e = await SembrarEscenarioConTotalesAsync(ctx);

        for (var numero = 1; numero <= 4; numero++)
        {
            var pagina = await ListarAsync(ctx.Admin, $"pagina={numero}&orden=total&direccion=ascendente", tamanio: 2);
            Assert.Equal(4000m, pagina.TotalImporte);
            Assert.Equal(1100m, pagina.TotalPendiente);
        }

        var (filas, _) = await RecorrerAsync(ctx.Admin, "");
        var vigentes = filas.Where(f => f.Estado != EstadoCompra.Anulada).ToList();
        Assert.Equal(
            vigentes.Sum(f => f.IdTipoComprobante == e.IdTipoNota ? -f.Total : f.Total),
            (await ListarAsync(ctx.Admin, "")).TotalImporte);
        Assert.Equal(vigentes.Sum(f => f.SaldoPendiente), (await ListarAsync(ctx.Admin, "")).TotalPendiente);
    }
}
