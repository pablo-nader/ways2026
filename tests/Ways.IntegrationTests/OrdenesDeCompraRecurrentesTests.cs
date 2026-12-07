using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// Rediseño de órdenes de compra, S16: <c>POST /api/ordenes-compra/recurrentes</c> crea de una vez una orden por día elegido
/// del rango, todas en UNA transacción y ligadas a un lote (<c>ordenes_compra_recurrentes</c>), y las lecturas exponen el lote.
///
/// Atomicidad (decisión de la slice): los números se reservan aparte, en un bloque consecutivo comprometido ANTES de escribir —
/// igual que una orden común—, y el lote con todas sus órdenes y líneas se escribe en una sola transacción. Un fallo de la
/// escritura no deja nada y el bloque queda como hueco de la serie. Se fuerza con una orden plantada que ya usa uno de los
/// números del bloque (<c>ux_ordenes_compra_numero</c>, 23505), a mitad del lote.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesDeCompraRecurrentesTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, int IdPuntoVenta2, HttpClient Admin, HttpClient Vendedor, int IdProveedor,
        int IdArticulo, int IdAlicuota21, int IdAlicuota105, int IdEmpleado, string NombreProveedor);

    private async Task<Contexto> PrepararAsync(string nombre, WebApplicationFactory<Program>? factory = null)
    {
        var host = factory ?? fixture;

        using var root = host.CreateClient();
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

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == resultado.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
        var puntoVenta2 = new PuntoVenta
        {
            IdTenant = resultado.IdTenant, IdEmpresa = idEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta2);
        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "OC-rec-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var idAlicuota21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var idAlicuota105 = await db.AlicuotasIva.Where(a => a.Porcentaje == 10.5m).Select(a => a.Id).FirstAsync();

        var proveedor = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(), IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-prov",
            IdCondicionFiscal = condicionFiscal.Id, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.Add(proveedor);
        var articulo = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-a1-{Guid.NewGuid():N}", Nombre = "Articulo rec",
            IdArea = area.Id, IdAlicuotaIva = idAlicuota21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        var idEmpleado = await db.Usuarios.Where(u => u.Mail == mailAdmin).Select(u => u.Id).SingleAsync();

        var vendedor = host.CreateClient();
        var mailVendedor = $"{nombre.ToLowerInvariant()}-vend@ways.test";
        var alta = await admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("Vendedor rec", mailVendedor, (int)RolConocido.Vendedor, "vendedor-password-larga"));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var loginVendedor = await vendedor.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailVendedor, "vendedor-password-larga"));
        Assert.Equal(HttpStatusCode.OK, loginVendedor.StatusCode);

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, puntoVenta2.Id, admin, vendedor, proveedor.Id, articulo.Id,
            idAlicuota21, idAlicuota105, idEmpleado, proveedor.RazonSocial);
    }

    // ---- helpers --------------------------------------------------------------------------------------------------

    /// <summary>Un día seguro hacia adelante: la fecha UTC de hoy es igual o posterior a la local del punto de venta.</summary>
    private static DateOnly Hoy() => DateOnly.FromDateTime(DateTime.UtcNow);

    /// <summary>Las fechas esperadas calculadas a mano, sin el planificador: día ISO por <c>DayOfWeek</c>.</summary>
    private static List<DateOnly> Esperadas(DateOnly desde, DateOnly hasta, params int[] dias)
    {
        var resultado = new List<DateOnly>();
        for (var d = desde; d <= hasta; d = d.AddDays(1))
        {
            var iso = d.DayOfWeek == DayOfWeek.Sunday ? 7 : (int)d.DayOfWeek;
            if (dias.Contains(iso))
            {
                resultado.Add(d);
            }
        }

        return resultado;
    }

    private static IReadOnlyList<LineaDeOrdenSolicitada> Lineas(Contexto ctx) =>
    [
        new LineaDeOrdenSolicitada(ctx.IdArticulo, "Con bultos", 3m, 10m, Bultos: 2m, UnidadesPorBulto: 12m, DescuentoPorcentaje: 10m),
        new LineaDeOrdenSolicitada(null, "Flete", 1m, 500m, IdAlicuotaIva: ctx.IdAlicuota105)
    ];

    private static SolicitudDeLoteRecurrente Lote(
        Contexto ctx, DateOnly desde, DateOnly hasta, int[] dias, int? idPuntoVenta = null,
        IReadOnlyList<LineaDeOrdenSolicitada>? items = null, string? observaciones = null, int? idProveedor = null,
        string? clave = null) =>
        new(idProveedor ?? ctx.IdProveedor, idPuntoVenta ?? ctx.IdPuntoVenta, desde, hasta, dias, observaciones, items ?? Lineas(ctx),
            clave ?? Guid.NewGuid().ToString());

    private static async Task<LoteRecurrenteCreado> CrearLoteAsync(Contexto ctx, SolicitudDeLoteRecurrente solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<LoteRecurrenteCreado>(cuerpo, OpcionesJson)!;
    }

    private static async Task<string> RechazadaConAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{respuesta.StatusCode}: {cuerpo}");
        Assert.Contains(codigo, cuerpo);
        return cuerpo;
    }

    private static async Task<OrdenDeCompraDetalle> DetalleAsync(Contexto ctx, int id)
    {
        var respuesta = await ctx.Admin.GetAsync($"/api/ordenes-compra/{id}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<PaginaDeOrdenesDeCompra> ListarAsync(HttpClient cliente, string query)
    {
        var respuesta = await cliente.GetAsync($"/api/ordenes-compra{query}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<PaginaDeOrdenesDeCompra>(cuerpo, OpcionesJson)!;
    }

    private async Task<(int Lotes, int Ordenes, int Items)> ContarAsync(int idTenant)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return (
            await db.OrdenesCompraRecurrentes.CountAsync(l => l.IdTenant == idTenant),
            await db.OrdenesCompra.CountAsync(o => o.IdTenant == idTenant),
            await db.ItemsOrdenCompra.CountAsync(i => i.IdTenant == idTenant));
    }

    // ====================================================================================================
    // 1. Creación del lote
    // ====================================================================================================

    [Fact]
    public async Task UnLoteCreaUnaOrdenPendienteYNumeradaPorDiaElegidoConLasLineasCopiadasYLigadasAlLote()
    {
        var ctx = await PrepararAsync(
            nameof(UnLoteCreaUnaOrdenPendienteYNumeradaPorDiaElegidoConLasLineasCopiadasYLigadasAlLote));
        var desde = Hoy().AddDays(1);
        var hasta = desde.AddDays(20);
        var esperadas = Esperadas(desde, hasta, 1, 3, 5);

        var lote = await CrearLoteAsync(ctx, Lote(ctx, desde, hasta, [5, 1, 3, 3], observaciones: "  Pedido semanal  "));

        Assert.Equal(esperadas.Count, lote.Ordenes.Count);
        Assert.Equal(esperadas, lote.Ordenes.Select(o => o.FechaEsperada).ToList());
        Assert.Equal(Enumerable.Range(1, esperadas.Count).Select(n => (long?)n).ToList(), lote.Ordenes.Select(o => o.Numero).ToList());
        Assert.Equal([1, 3, 5], lote.Dias);
        Assert.Equal("Pedido semanal", lote.Observaciones);
        Assert.Equal((ctx.IdProveedor, ctx.IdPuntoVenta, desde, hasta), (lote.IdProveedor, lote.IdPuntoVenta, lote.Desde, lote.Hasta));

        var primera = await DetalleAsync(ctx, lote.Ordenes[0].Id);
        Assert.Equal(2, primera.Items.Count);
        var conBultos = primera.Items[0];
        Assert.Equal((ctx.IdArticulo, 27m, 2m, 12m, 10m, 3m), (conBultos.IdArticulo, conBultos.CantidadPedida, conBultos.Bultos, conBultos.UnidadesPorBulto, conBultos.DescuentoPorcentaje, conBultos.Unidades));
        var concepto = primera.Items[1];
        Assert.Equal((null, "Flete", ctx.IdAlicuota105, 10.5m, null), ((int?)concepto.IdArticulo, concepto.Descripcion, concepto.IdAlicuotaIva, concepto.PorcentajeIva, concepto.Bultos));

        foreach (var creada in lote.Ordenes)
        {
            var detalle = await DetalleAsync(ctx, creada.Id);
            Assert.Equal(EstadoOrdenCompra.Pendiente, detalle.Estado);
            Assert.Equal(lote.IdLote, detalle.IdLoteRecurrente);
            Assert.Equal(creada.FechaEsperada, detalle.FechaEsperada);
            Assert.Equal(creada.Numero, detalle.Numero);
            Assert.Equal("Pedido semanal", detalle.Observaciones);
            Assert.Equal(primera.Items, detalle.Items);
            Assert.Equal(detalle.Totales.TotalEstimado, creada.TotalEstimado);
            Assert.NotNull(creada.TotalEstimado);
        }

        // La lista trae el id y el resumen del lote que la grilla muestra en el tooltip; el filtro por lote trae solo las del lote.
        var otra = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra", new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, Lineas(ctx)));
        Assert.Equal(HttpStatusCode.Created, otra.StatusCode);
        var otraCreada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await otra.Content.ReadAsStringAsync(), OpcionesJson)!;
        Assert.Equal(esperadas.Count + 1, otraCreada.Numero);

        var delLote = await ListarAsync(ctx.Admin, $"?idLoteRecurrente={lote.IdLote}&tamanio=200");
        Assert.Equal(esperadas.Count, delLote.Total);
        Assert.All(delLote.Items, f =>
        {
            Assert.Equal(lote.IdLote, f.IdLoteRecurrente);
            var resumen = Assert.IsType<ResumenDeLoteRecurrente>(f.Lote);
            Assert.Equal((lote.IdLote, desde, hasta, ctx.NombreProveedor), (resumen.Id, resumen.Desde, resumen.Hasta, resumen.NombreProveedor));
            Assert.Equal([1, 3, 5], resumen.Dias);
        });

        var todas = await ListarAsync(ctx.Admin, "?tamanio=200");
        Assert.Equal(esperadas.Count + 1, todas.Total);
        var comun = Assert.Single(todas.Items, f => f.Id == otraCreada.Id);
        Assert.Null(comun.IdLoteRecurrente);
        Assert.Null(comun.Lote);
        Assert.Null((await DetalleAsync(ctx, otraCreada.Id)).IdLoteRecurrente);
    }

    [Fact]
    public async Task LaNumeracionEsPorPuntoDeVentaYCadaLoteContinuaLaSerieDeSuPuntoDeVenta()
    {
        var ctx = await PrepararAsync(nameof(LaNumeracionEsPorPuntoDeVentaYCadaLoteContinuaLaSerieDeSuPuntoDeVenta));
        var desde = Hoy().AddDays(1);

        var a = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(6), [1, 2, 3]));
        var b = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(6), [1, 2], ctx.IdPuntoVenta2));
        var c = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(6), [1, 2, 3, 4, 5, 6, 7]));

        Assert.Equal([1L, 2L, 3L], a.Ordenes.Select(o => o.Numero!.Value).ToList());
        Assert.Equal([1L, 2L], b.Ordenes.Select(o => o.Numero!.Value).ToList());
        Assert.Equal(Enumerable.Range(4, 7).Select(n => (long)n).ToList(), c.Ordenes.Select(o => o.Numero!.Value).ToList());
        Assert.Equal(c.Ordenes.OrderBy(o => o.FechaEsperada).Select(o => o.Numero).ToList(), c.Ordenes.Select(o => o.Numero).ToList());
    }

    [Fact]
    public async Task UnLoteDeExactamenteElTopeSeCreaYUnoMasSeRechazaSinCrearNada()
    {
        var ctx = await PrepararAsync(nameof(UnLoteDeExactamenteElTopeSeCreaYUnoMasSeRechazaSinCrearNada));
        var desde = Hoy().AddDays(1);
        var todos = new[] { 1, 2, 3, 4, 5, 6, 7 };

        var demasiado = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra/recurrentes", Lote(ctx, desde, desde.AddDays(120), todos));
        await RechazadaConAsync(demasiado, HttpStatusCode.BadRequest, "lote_demasiado_grande");
        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));

        var exacto = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(119), todos));

        Assert.Equal(120, exacto.Ordenes.Count);
        Assert.Equal(120, (await ContarAsync(ctx.IdTenant)).Ordenes);
    }

    // ====================================================================================================
    // 2. Atomicidad
    // ====================================================================================================

    [Fact]
    public async Task UnFalloAMitadDelLoteNoDejaNadaYElBloqueDeNumerosQuedaComoHueco()
    {
        var ctx = await PrepararAsync(nameof(UnFalloAMitadDelLoteNoDejaNadaYElBloqueDeNumerosQuedaComoHueco));
        var desde = Hoy().AddDays(1);

        // Una orden ya usa el número 2 de la serie del punto de venta: el lote de 3 recibe 1, 2 y 3 y la segunda choca.
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.OrdenesCompra.Add(new OrdenCompra
            {
                IdTenant = ctx.IdTenant, IdPuntoVenta = ctx.IdPuntoVenta, IdProveedor = ctx.IdProveedor,
                IdEmpleado = ctx.IdEmpleado, Numero = 2, FechaEmision = ahora, Estado = EstadoOrdenCompra.Pendiente,
                CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        var solicitud = Lote(ctx, desde, desde.AddDays(2), [1, 2, 3, 4, 5, 6, 7]);

        var fallido = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", solicitud);

        await RechazadaConAsync(fallido, HttpStatusCode.Conflict, "numero_de_orden_duplicado");
        Assert.Equal((0, 1, 0), await ContarAsync(ctx.IdTenant));

        // Reintentar reserva un bloque nuevo: los números 1 a 3 quedaron como hueco, nunca se repiten.
        var reintento = await CrearLoteAsync(ctx, solicitud);
        Assert.Equal([4L, 5L, 6L], reintento.Ordenes.Select(o => o.Numero!.Value).ToList());
        Assert.Equal((1, 4, 6), await ContarAsync(ctx.IdTenant));
    }

    // ====================================================================================================
    // 3. Validaciones y autorización
    // ====================================================================================================

    [Fact]
    public async Task LasSolicitudesInvalidasSeRechazanConSuCodigoYNoCreanNada()
    {
        var ctx = await PrepararAsync(nameof(LasSolicitudesInvalidasSeRechazanConSuCodigoYNoCreanNada));
        var manana = Hoy().AddDays(1);
        var lunesMasCercano = Esperadas(manana, manana.AddDays(6), 1).Single();
        var martes = lunesMasCercano.AddDays(1);

        async Task Rechaza(SolicitudDeLoteRecurrente solicitud, HttpStatusCode estado, string codigo) =>
            await RechazadaConAsync(
                await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", solicitud), estado, codigo);

        await Rechaza(Lote(ctx, manana, manana.AddDays(6), []), HttpStatusCode.BadRequest, "lote_sin_dias");
        await Rechaza(Lote(ctx, manana, manana.AddDays(6), [0]), HttpStatusCode.BadRequest, "lote_dias_invalidos");
        await Rechaza(Lote(ctx, manana, manana.AddDays(6), [1, 8]), HttpStatusCode.BadRequest, "lote_dias_invalidos");
        await Rechaza(Lote(ctx, manana.AddDays(3), manana, [1, 2, 3]), HttpStatusCode.BadRequest, "lote_rango_invalido");
        await Rechaza(Lote(ctx, martes, martes.AddDays(2), [1]), HttpStatusCode.BadRequest, "lote_sin_ordenes");
        await Rechaza(Lote(ctx, Hoy().AddDays(-3), manana, [1, 2, 3, 4, 5, 6, 7]), HttpStatusCode.BadRequest, "lote_desde_en_el_pasado");
        await Rechaza(Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7], items: []), HttpStatusCode.BadRequest, "orden_compra_sin_items");
        await Rechaza(
            Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7], items: [new LineaDeOrdenSolicitada(null, "Flete", 1m, 10m)]),
            HttpStatusCode.BadRequest, "concepto_sin_alicuota_iva");
        await Rechaza(
            Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7], items: [new LineaDeOrdenSolicitada(int.MaxValue, "x", 1m, 10m)]),
            HttpStatusCode.BadRequest, "referencia_invalida");
        await Rechaza(
            Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7], idProveedor: int.MaxValue), HttpStatusCode.NotFound, "no_encontrado");
        await Rechaza(
            Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7], idPuntoVenta: int.MaxValue), HttpStatusCode.NotFound, "no_encontrado");

        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));
    }

    [Theory]
    [InlineData("sin dias", "{\"claveDeIdempotencia\":\"{K}\",\"idProveedor\":{P},\"idPuntoVenta\":{V},\"desde\":\"{D}\",\"hasta\":\"{H}\",\"items\":[{I}]}", "lote_sin_dias")]
    [InlineData("dias nulo", "{\"claveDeIdempotencia\":\"{K}\",\"idProveedor\":{P},\"idPuntoVenta\":{V},\"desde\":\"{D}\",\"hasta\":\"{H}\",\"dias\":null,\"items\":[{I}]}", "lote_sin_dias")]
    [InlineData("sin items", "{\"claveDeIdempotencia\":\"{K}\",\"idProveedor\":{P},\"idPuntoVenta\":{V},\"desde\":\"{D}\",\"hasta\":\"{H}\",\"dias\":[1,2,3,4,5,6,7]}", "orden_compra_sin_items")]
    [InlineData("items nulo", "{\"claveDeIdempotencia\":\"{K}\",\"idProveedor\":{P},\"idPuntoVenta\":{V},\"desde\":\"{D}\",\"hasta\":\"{H}\",\"dias\":[1,2,3,4,5,6,7],\"items\":null}", "orden_compra_sin_items")]
    public async Task UnCuerpoSinDiasOSinItemsSeRechazaCon400YNoCon500(string caso, string plantilla, string codigo)
    {
        var ctx = await PrepararAsync(nameof(UnCuerpoSinDiasOSinItemsSeRechazaCon400YNoCon500) + caso.Replace(" ", ""));
        var manana = Hoy().AddDays(1);
        var json = plantilla
            .Replace("{K}", Guid.NewGuid().ToString())
            .Replace("{P}", ctx.IdProveedor.ToString())
            .Replace("{V}", ctx.IdPuntoVenta.ToString())
            .Replace("{D}", manana.ToString("yyyy-MM-dd"))
            .Replace("{H}", manana.AddDays(6).ToString("yyyy-MM-dd"))
            .Replace("{I}", $"{{\"idArticulo\":{ctx.IdArticulo},\"descripcion\":\"x\",\"cantidadPedida\":1,\"costoUnitarioEstimado\":10}}");

        var respuesta = await ctx.Admin.PostAsync(
            "/api/ordenes-compra/recurrentes", new StringContent(json, System.Text.Encoding.UTF8, "application/json"));

        await RechazadaConAsync(respuesta, HttpStatusCode.BadRequest, codigo);
        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));
    }

    private sealed class RelojControlable(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; set; } = ahora;
    }

    [Fact]
    public async Task ElDesdeSeComparaConHoyEnLaZonaDelPuntoDeVentaYNoConLaFechaUtc()
    {
        var reloj = new RelojControlable(DateTimeOffset.UtcNow);
        using var host = fixture.WithWebHostBuilder(
            b => b.ConfigureServices(s => s.AddSingleton<IRelojDelSistema>(reloj)));
        var ctx = await PrepararAsync(nameof(ElDesdeSeComparaConHoyEnLaZonaDelPuntoDeVentaYNoConLaFechaUtc), host);

        // 02:30 UTC del día U son las 23:30 del día U-1 en Buenos Aires (UTC-3): hoy local = U-1, hoy UTC = U.
        var utc = DateOnly.FromDateTime(DateTime.UtcNow);
        reloj.Ahora = new DateTimeOffset(utc.Year, utc.Month, utc.Day, 2, 30, 0, TimeSpan.Zero);
        var hoyLocal = utc.AddDays(-1);
        var todos = new[] { 1, 2, 3, 4, 5, 6, 7 };

        await RechazadaConAsync(
            await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", Lote(ctx, hoyLocal.AddDays(-1), hoyLocal.AddDays(2), todos)),
            HttpStatusCode.BadRequest, "lote_desde_en_el_pasado");
        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));

        // desde = hoy local es aceptado aunque en UTC sea "ayer".
        var aceptado = await CrearLoteAsync(ctx, Lote(ctx, hoyLocal, hoyLocal.AddDays(2), todos));
        Assert.Equal(hoyLocal, aceptado.Desde);
        Assert.Equal(3, aceptado.Ordenes.Count);
    }

    [Fact]
    public async Task ElLoteDadoDeBajaLogicaSigueApareciendoEnLaListaDeSusOrdenes()
    {
        var ctx = await PrepararAsync(nameof(ElLoteDadoDeBajaLogicaSigueApareciendoEnLaListaDeSusOrdenes));
        var desde = Hoy().AddDays(1);
        var lote = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(2), [1, 2, 3, 4, 5, 6, 7]));

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var filas = await db.OrdenesCompraRecurrentes.Where(l => l.Id == lote.IdLote)
                .ExecuteUpdateAsync(s => s.SetProperty(l => l.DeletedAt, DateTimeOffset.UtcNow));
            Assert.Equal(1, filas);
        }

        var pagina = await ListarAsync(ctx.Admin, $"?idLoteRecurrente={lote.IdLote}");

        Assert.Equal(3, pagina.Total);
        Assert.All(pagina.Items, f =>
        {
            Assert.Equal(lote.IdLote, f.IdLoteRecurrente);
            var resumen = Assert.IsType<ResumenDeLoteRecurrente>(f.Lote);
            Assert.Equal((lote.IdLote, desde), (resumen.Id, resumen.Desde));
        });
    }

    [Fact]
    public async Task SoloGestionDeCatalogoCreaUnLoteYElVendedorRecibe403SinCrearNada()
    {
        var ctx = await PrepararAsync(nameof(SoloGestionDeCatalogoCreaUnLoteYElVendedorRecibe403SinCrearNada));
        var manana = Hoy().AddDays(1);

        var vendedor = await ctx.Vendedor.PostAsJsonAsync(
            "/api/ordenes-compra/recurrentes", Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7]));

        Assert.Equal(HttpStatusCode.Forbidden, vendedor.StatusCode);

        using var anonimo = fixture.CreateClient();
        var sinSesion = await anonimo.PostAsJsonAsync(
            "/api/ordenes-compra/recurrentes", Lote(ctx, manana, manana.AddDays(6), [1, 2, 3, 4, 5, 6, 7]));
        Assert.Equal(HttpStatusCode.Unauthorized, sinSesion.StatusCode);
        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));
    }

    [Fact]
    public async Task ElVendedorLeeElLoteDeLaListaSinCostosNiProveedor()
    {
        var ctx = await PrepararAsync(nameof(ElVendedorLeeElLoteDeLaListaSinCostosNiProveedor));
        var desde = Hoy().AddDays(1);
        var lote = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(6), [1, 2, 3, 4, 5, 6, 7]));

        var pagina = await ListarAsync(ctx.Vendedor, $"?idLoteRecurrente={lote.IdLote}");

        Assert.Equal(7, pagina.Total);
        Assert.All(pagina.Items, f =>
        {
            Assert.Equal(lote.IdLote, f.IdLoteRecurrente);
            Assert.NotNull(f.Lote);
            Assert.Null(f.Lote.NombreProveedor);
            Assert.Null(f.TotalEstimado);
        });
    }

    // ====================================================================================================
    // 4. Aislamiento de tenant y backstops de base
    // ====================================================================================================

    [Fact]
    public async Task ElLoteDeUnTenantNoSeVeNiSeFiltraDesdeOtroTenantNiSeLigaConUnaOrdenAjena()
    {
        var a = await PrepararAsync(nameof(ElLoteDeUnTenantNoSeVeNiSeFiltraDesdeOtroTenantNiSeLigaConUnaOrdenAjena) + "A");
        var b = await PrepararAsync(nameof(ElLoteDeUnTenantNoSeVeNiSeFiltraDesdeOtroTenantNiSeLigaConUnaOrdenAjena) + "B");
        var desde = Hoy().AddDays(1);
        var lote = await CrearLoteAsync(a, Lote(a, desde, desde.AddDays(6), [1, 2, 3, 4, 5, 6, 7]));

        await using (var comoA = await fixture.AbrirConexionCrudaAsync("tenant", a.IdTenant))
        {
            Assert.Equal(1L, await EscalarAsync(comoA, "SELECT count(*) FROM ordenes_compra_recurrentes WHERE id_orden_compra_recurrente = $1", lote.IdLote));
        }

        await using var comoB = await fixture.AbrirConexionCrudaAsync("tenant", b.IdTenant);
        Assert.Equal(0L, await EscalarAsync(comoB, "SELECT count(*) FROM ordenes_compra_recurrentes WHERE id_orden_compra_recurrente = $1", lote.IdLote));
        Assert.Equal(0, (await ListarAsync(b.Admin, $"?idLoteRecurrente={lote.IdLote}")).Total);

        // WITH CHECK: B no puede escribir un lote a nombre de A.
        var rls = await Assert.ThrowsAsync<PostgresException>(() => InsertarLoteCrudoAsync(comoB, a, 7, new DateOnly(2030, 1, 1), new DateOnly(2030, 1, 2)));
        Assert.Equal("42501", rls.SqlState);

        // FK compuesta: una orden de B no puede apuntar al lote de A aunque el id exista.
        var fk = await Assert.ThrowsAsync<PostgresException>(async () =>
        {
            await using var insertar = comoB.CreateCommand();
            insertar.CommandText =
                "INSERT INTO ordenes_compra (id_tenant, id_punto_venta, id_proveedor, id_empleado, numero, fecha_emision, estado, " +
                "id_orden_compra_recurrente, created_at, updated_at) " +
                "VALUES ($1, $2, $3, $4, 1, now(), 'pendiente'::estado_orden_compra, $5, now(), now())";
            insertar.Parameters.Add(new NpgsqlParameter { Value = b.IdTenant });
            insertar.Parameters.Add(new NpgsqlParameter { Value = b.IdPuntoVenta });
            insertar.Parameters.Add(new NpgsqlParameter { Value = b.IdProveedor });
            insertar.Parameters.Add(new NpgsqlParameter { Value = b.IdEmpleado });
            insertar.Parameters.Add(new NpgsqlParameter { Value = lote.IdLote });
            await insertar.ExecuteNonQueryAsync();
        });
        Assert.Equal("23503", fk.SqlState);
        Assert.Equal("fk_ordenes_compra_orden_compra_recurrente", fk.ConstraintName);
    }

    [Theory]
    [InlineData(0, 1, 2, "ck_ordenes_compra_recurrentes_dias")]
    [InlineData(128, 1, 2, "ck_ordenes_compra_recurrentes_dias")]
    [InlineData(1, 3, 2, "ck_ordenes_compra_recurrentes_rango")]
    public async Task LasChecksDelLoteRechazanUnaEscrituraCrudaConSuNombre(int mascara, int diaDesde, int diaHasta, string constraint)
    {
        var ctx = await PrepararAsync(nameof(LasChecksDelLoteRechazanUnaEscrituraCrudaConSuNombre) + mascara + diaDesde);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant);

        var error = await Assert.ThrowsAsync<PostgresException>(() => InsertarLoteCrudoAsync(
            cruda, ctx, mascara, new DateOnly(2030, 1, diaDesde), new DateOnly(2030, 1, diaHasta)));

        Assert.Equal("23514", error.SqlState);
        Assert.Equal(constraint, error.ConstraintName);
    }

    [Fact]
    public async Task ElLoteConUnProveedorOUnPuntoDeVentaAjenoNoSeEscribeNiPorSqlCrudo()
    {
        var a = await PrepararAsync(nameof(ElLoteConUnProveedorOUnPuntoDeVentaAjenoNoSeEscribeNiPorSqlCrudo) + "A");
        var b = await PrepararAsync(nameof(ElLoteConUnProveedorOUnPuntoDeVentaAjenoNoSeEscribeNiPorSqlCrudo) + "B");
        await using var comoA = await fixture.AbrirConexionCrudaAsync("tenant", a.IdTenant);

        var error = await Assert.ThrowsAsync<PostgresException>(async () =>
        {
            await using var insertar = comoA.CreateCommand();
            insertar.CommandText =
                "INSERT INTO ordenes_compra_recurrentes (id_tenant, id_punto_venta, id_proveedor, id_empleado, desde, hasta, " +
                "dias_semana, created_at, updated_at) VALUES ($1, $2, $3, $4, '2030-01-01', '2030-01-02', 1, now(), now())";
            insertar.Parameters.Add(new NpgsqlParameter { Value = a.IdTenant });
            insertar.Parameters.Add(new NpgsqlParameter { Value = a.IdPuntoVenta });
            insertar.Parameters.Add(new NpgsqlParameter { Value = b.IdProveedor });
            insertar.Parameters.Add(new NpgsqlParameter { Value = a.IdEmpleado });
            await insertar.ExecuteNonQueryAsync();
        });

        Assert.Equal("23503", error.SqlState);
        Assert.Equal("fk_ordenes_compra_recurrentes_proveedor", error.ConstraintName);
    }

    // ====================================================================================================
    // 5. Idempotencia de la creación (S19)
    // ====================================================================================================

    private static readonly int[] TodosLosDias = [1, 2, 3, 4, 5, 6, 7];

    private static async Task<HttpResponseMessage> PostLoteAsync(HttpClient cliente, SolicitudDeLoteRecurrente solicitud) =>
        await cliente.PostAsJsonAsync("/api/ordenes-compra/recurrentes", solicitud);

    private static async Task<LoteRecurrenteCreado> LeerLoteAsync(HttpResponseMessage respuesta, HttpStatusCode estado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{respuesta.StatusCode}: {cuerpo}");
        return JsonSerializer.Deserialize<LoteRecurrenteCreado>(cuerpo, OpcionesJson)!;
    }

    [Fact]
    public async Task RepetirLaMismaClaveYSolicitudDevuelveElMismoLoteSinCrearOrdenesNiGastarNumeros()
    {
        var ctx = await PrepararAsync(nameof(RepetirLaMismaClaveYSolicitudDevuelveElMismoLoteSinCrearOrdenesNiGastarNumeros));
        var desde = Hoy().AddDays(1);
        var solicitud = Lote(ctx, desde, desde.AddDays(2), TodosLosDias);

        var primero = await LeerLoteAsync(await PostLoteAsync(ctx.Admin, solicitud), HttpStatusCode.Created);
        Assert.False(primero.Repetido);

        var repetido = await LeerLoteAsync(await PostLoteAsync(ctx.Admin, solicitud), HttpStatusCode.OK);

        Assert.True(repetido.Repetido);
        Assert.Equal(primero.IdLote, repetido.IdLote);
        Assert.Equal(primero.Ordenes, repetido.Ordenes);
        Assert.Equal((1, 3, 6), await ContarAsync(ctx.IdTenant));

        // El contador no avanzó con la repetición: el próximo lote sigue la serie sin hueco.
        var siguiente = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(1), TodosLosDias));
        Assert.Equal([4L, 5L], siguiente.Ordenes.Select(o => o.Numero!.Value).ToList());
    }

    [Fact]
    public async Task ElLoteGuardaLaClaveYLaHuellaDeLaSolicitud()
    {
        var ctx = await PrepararAsync(nameof(ElLoteGuardaLaClaveYLaHuellaDeLaSolicitud));
        var desde = Hoy().AddDays(1);
        var clave = Guid.NewGuid();

        var lote = await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(1), TodosLosDias, clave: clave.ToString().ToUpperInvariant()));

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var fila = await db.OrdenesCompraRecurrentes.AsNoTracking().SingleAsync(l => l.Id == lote.IdLote);
        Assert.Equal(clave, fila.ClaveDeIdempotencia);
        Assert.Matches("^[0-9a-f]{64}$", fila.HuellaDeSolicitud);
    }

    [Fact]
    public async Task LaRepeticionLeeLasOrdenesDeAhoraYNoLasDelPrimerIntento()
    {
        var ctx = await PrepararAsync(nameof(LaRepeticionLeeLasOrdenesDeAhoraYNoLasDelPrimerIntento));
        var desde = Hoy().AddDays(1);
        var solicitud = Lote(ctx, desde, desde.AddDays(2), TodosLosDias);
        var primero = await CrearLoteAsync(ctx, solicitud);

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var movida = desde.AddDays(40);
            await db.OrdenesCompra.Where(o => o.Id == primero.Ordenes[1].Id)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.FechaEsperada, movida));
            await db.ItemsOrdenCompra.Where(i => i.IdOrdenCompra == primero.Ordenes[1].Id && i.Orden == 2)
                .ExecuteUpdateAsync(s => s.SetProperty(i => i.CostoUnitarioEstimado, 1000m));
        }

        var repetido = await LeerLoteAsync(await PostLoteAsync(ctx.Admin, solicitud), HttpStatusCode.OK);

        Assert.Equal(primero.Ordenes.Select(o => o.Id), repetido.Ordenes.Select(o => o.Id));
        Assert.Equal(desde.AddDays(40), repetido.Ordenes[1].FechaEsperada);
        Assert.Equal(primero.Ordenes[0].TotalEstimado, repetido.Ordenes[0].TotalEstimado);
        Assert.NotEqual(primero.Ordenes[1].TotalEstimado, repetido.Ordenes[1].TotalEstimado);
    }

    [Fact]
    public async Task LaMismaClaveConOtraSolicitudSeRechazaConUn409YNoCreaNada()
    {
        var ctx = await PrepararAsync(nameof(LaMismaClaveConOtraSolicitudSeRechazaConUn409YNoCreaNada));
        var desde = Hoy().AddDays(1);
        var clave = Guid.NewGuid().ToString();
        await CrearLoteAsync(ctx, Lote(ctx, desde, desde.AddDays(2), TodosLosDias, clave: clave));

        var otrasLineas = new List<LineaDeOrdenSolicitada>(Lineas(ctx));
        otrasLineas.Reverse();
        var otras = new[]
        {
            Lote(ctx, desde, desde.AddDays(2), TodosLosDias, observaciones: "otra", clave: clave),
            Lote(ctx, desde, desde.AddDays(2), [1, 2], clave: clave),
            Lote(ctx, desde, desde.AddDays(1), TodosLosDias, clave: clave),
            Lote(ctx, desde, desde.AddDays(2), TodosLosDias, items: otrasLineas, clave: clave),
            Lote(ctx, desde, desde.AddDays(2), TodosLosDias, idPuntoVenta: ctx.IdPuntoVenta2, clave: clave)
        };

        foreach (var otra in otras)
        {
            await RechazadaConAsync(
                await PostLoteAsync(ctx.Admin, otra), HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        }

        Assert.Equal((1, 3, 6), await ContarAsync(ctx.IdTenant));
    }

    [Theory]
    [InlineData(null, "clave_de_idempotencia_requerida")]
    [InlineData("", "clave_de_idempotencia_requerida")]
    [InlineData("   ", "clave_de_idempotencia_requerida")]
    [InlineData("no-es-un-guid", "clave_de_idempotencia_invalida")]
    [InlineData("00000000-0000-0000-0000-000000000000", "clave_de_idempotencia_invalida")]
    public async Task LaClaveAusenteOInvalidaSeRechazaConUn400YNoCreaNada(string? clave, string codigo)
    {
        var ctx = await PrepararAsync(nameof(LaClaveAusenteOInvalidaSeRechazaConUn400YNoCreaNada) + (clave?.Length ?? -1));
        var desde = Hoy().AddDays(1);

        var respuesta = await PostLoteAsync(ctx.Admin, Lote(ctx, desde, desde.AddDays(2), TodosLosDias) with { ClaveDeIdempotencia = clave });

        await RechazadaConAsync(respuesta, HttpStatusCode.BadRequest, codigo);
        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));
    }

    /// <summary>Fuerza el intercalado que una carrera libre no garantiza: justo ANTES del primer INSERT del lote ejecuta
    /// <paramref name="competidor"/> (un pedido completo y comprometido con la misma clave), así que el INSERT del que está en
    /// curso choca sí o sí con el índice único. Solo el primer INSERT dispara: el del competidor pasa sin volver a disparar.</summary>
    private sealed class InterceptorQueCompiteAntesDelInsertDelLote(Func<Task> competidor)
        : DbCommandInterceptor
    {
        private int insertsVistos;

        public int InsertsVistos => Volatile.Read(ref insertsVistos);

        public override async ValueTask<InterceptionResult<DbDataReader>>
            ReaderExecutingAsync(
                DbCommand command, CommandEventData eventData,
                InterceptionResult<DbDataReader> result,
                CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("INSERT INTO ordenes_compra_recurrentes", StringComparison.Ordinal)
                && Interlocked.Increment(ref insertsVistos) == 1)
            {
                await competidor();
            }

            return await base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    [Fact]
    public async Task ElPerdedorDeLaCarreraRecibeElLoteDelGanadorTrasElChoqueDelIndiceYSuBloqueQuedaComoHueco()
    {
        var ctx = await PrepararAsync(nameof(ElPerdedorDeLaCarreraRecibeElLoteDelGanadorTrasElChoqueDelIndiceYSuBloqueQuedaComoHueco));
        var desde = Hoy().AddDays(1);
        var solicitud = Lote(ctx, desde, desde.AddDays(2), TodosLosDias);
        LoteRecurrenteCreado? ganador = null;
        var interceptor = new InterceptorQueCompiteAntesDelInsertDelLote(async () =>
            ganador = await LeerLoteAsync(await PostLoteAsync(ctx.Admin, solicitud), HttpStatusCode.Created));

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await PostLoteAsync(ctx.Admin, solicitud);
        }

        var perdedor = await LeerLoteAsync(respuesta, HttpStatusCode.OK);

        // El INSERT del perdedor (que dispara al competidor) y el del competidor mismo, que pasa sin disparar de nuevo.
        Assert.Equal(2, interceptor.InsertsVistos);
        Assert.NotNull(ganador);
        Assert.False(ganador.Repetido);
        Assert.True(perdedor.Repetido);
        Assert.Equal(ganador.IdLote, perdedor.IdLote);
        Assert.Equal(ganador.Ordenes, perdedor.Ordenes);

        // Sin huérfanos: solo existe el lote del ganador con sus 3 órdenes y 6 líneas. El perdedor reservó antes su bloque
        // (1-3), que queda como hueco: el ganador numeró 4-6 y el próximo lote sigue en 7.
        Assert.Equal((1, 3, 6), await ContarAsync(ctx.IdTenant));
        Assert.Equal([4L, 5L, 6L], perdedor.Ordenes.Select(o => o.Numero!.Value).ToList());
        var siguiente = await CrearLoteAsync(ctx, Lote(ctx, desde, desde, TodosLosDias));
        Assert.Equal([7L], siguiente.Ordenes.Select(o => o.Numero!.Value).ToList());
    }

    [Fact]
    public async Task ReintentarConLaClaveDeUnLoteDadoDeBajaSeRechazaConUn409SinGastarNumerosNiEscribir()
    {
        var ctx = await PrepararAsync(nameof(ReintentarConLaClaveDeUnLoteDadoDeBajaSeRechazaConUn409SinGastarNumerosNiEscribir));
        var desde = Hoy().AddDays(1);
        var solicitud = Lote(ctx, desde, desde.AddDays(1), TodosLosDias);
        var lote = await CrearLoteAsync(ctx, solicitud);

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.OrdenesCompraRecurrentes.IgnoreQueryFilters(["BajaLogica"]).Where(l => l.Id == lote.IdLote)
                .ExecuteUpdateAsync(s => s.SetProperty(l => l.DeletedAt, DateTimeOffset.UtcNow));
        }

        var cuerpo = await RechazadaConAsync(
            await PostLoteAsync(ctx.Admin, solicitud), HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        Assert.Contains("ya no existe", cuerpo);

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            Assert.Equal(1, await db.OrdenesCompraRecurrentes.IgnoreQueryFilters(["BajaLogica"]).CountAsync(l => l.IdTenant == ctx.IdTenant));
        }

        Assert.Equal((0, 2, 4), await ContarAsync(ctx.IdTenant));

        // El bloque no se gastó: una clave nueva sigue la serie sin hueco (1-2 ya eran del lote dado de baja).
        var otro = await CrearLoteAsync(ctx, Lote(ctx, desde, desde, TodosLosDias));
        Assert.Equal([3L], otro.Ordenes.Select(o => o.Numero!.Value).ToList());
    }

    /// <summary>Prueba de humo de la carrera libre por HTTP: no garantiza que los pedidos se intercalen —pueden serializarse
    /// todos por la búsqueda previa—, así que NO demuestra el camino del perdedor del índice único; ese lo fuerza de forma
    /// determinística <see cref="ElPerdedorDeLaCarreraRecibeElLoteDelGanadorTrasElChoqueDelIndiceYSuBloqueQuedaComoHueco"/>.</summary>
    [Fact]
    public async Task SeisPedidosSimultaneosConLaMismaClaveCreanUnSoloLoteYTodosRecibenElMismo()
    {
        var ctx = await PrepararAsync(nameof(SeisPedidosSimultaneosConLaMismaClaveCreanUnSoloLoteYTodosRecibenElMismo));
        var desde = Hoy().AddDays(1);
        var solicitud = Lote(ctx, desde, desde.AddDays(4), TodosLosDias);

        var respuestas = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Task.Run(() => PostLoteAsync(ctx.Admin, solicitud))));
        var cuerpos = await Task.WhenAll(respuestas.Select(r => r.Content.ReadAsStringAsync()));

        Assert.All(respuestas.Zip(cuerpos), par => Assert.True(
            par.First.StatusCode is HttpStatusCode.Created or HttpStatusCode.OK, $"{par.First.StatusCode}: {par.Second}"));
        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.Created));
        var lotes = cuerpos.Select(c => JsonSerializer.Deserialize<LoteRecurrenteCreado>(c, OpcionesJson)!).ToList();
        Assert.Single(lotes.Select(l => l.IdLote).Distinct());
        Assert.Single(lotes.Select(l => string.Join(',', l.Ordenes.Select(o => o.Id))).Distinct());
        Assert.Equal(5, lotes[0].Ordenes.Count);
        Assert.Equal((1, 5, 10), await ContarAsync(ctx.IdTenant));
    }

    [Fact]
    public async Task LaMismaClaveEnOtroTenantEsIndependiente()
    {
        var a = await PrepararAsync(nameof(LaMismaClaveEnOtroTenantEsIndependiente) + "A");
        var b = await PrepararAsync(nameof(LaMismaClaveEnOtroTenantEsIndependiente) + "B");
        var desde = Hoy().AddDays(1);
        var clave = Guid.NewGuid().ToString();

        var loteA = await CrearLoteAsync(a, Lote(a, desde, desde.AddDays(1), TodosLosDias, clave: clave));
        var loteB = await CrearLoteAsync(b, Lote(b, desde, desde.AddDays(1), TodosLosDias, clave: clave));

        Assert.NotEqual(loteA.IdLote, loteB.IdLote);
        Assert.Equal((1, 2, 4), await ContarAsync(a.IdTenant));
        Assert.Equal((1, 2, 4), await ContarAsync(b.IdTenant));
    }

    [Fact]
    public async Task UnPrimerIntentoQueFallaNoDejaLaClaveYElReintentoConLaMismaClaveCreaNormalmente()
    {
        var ctx = await PrepararAsync(nameof(UnPrimerIntentoQueFallaNoDejaLaClaveYElReintentoConLaMismaClaveCreaNormalmente));
        var desde = Hoy().AddDays(1);
        var solicitud = Lote(ctx, desde, desde.AddDays(2), TodosLosDias);

        // Con el dia 'desde' en el pasado el servidor rechaza antes de escribir: ninguna fila con la clave.
        var invalida = solicitud with { Desde = Hoy().AddDays(-5) };
        await RechazadaConAsync(await PostLoteAsync(ctx.Admin, invalida), HttpStatusCode.BadRequest, "lote_desde_en_el_pasado");
        Assert.Equal((0, 0, 0), await ContarAsync(ctx.IdTenant));

        var creado = await LeerLoteAsync(await PostLoteAsync(ctx.Admin, solicitud), HttpStatusCode.Created);
        Assert.False(creado.Repetido);
        Assert.Equal((1, 3, 6), await ContarAsync(ctx.IdTenant));
    }

    [Fact]
    public async Task ElIndiceDeLaClaveRechazaUnDuplicadoPorTenantConSuSqlStateYAdmiteLosNulosDeLosLotesViejos()
    {
        var ctx = await PrepararAsync(nameof(ElIndiceDeLaClaveRechazaUnDuplicadoPorTenantConSuSqlStateYAdmiteLosNulosDeLosLotesViejos));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant);

        await InsertarLoteCrudoAsync(cruda, ctx, 1, new DateOnly(2030, 1, 1), new DateOnly(2030, 1, 2));
        await InsertarLoteCrudoAsync(cruda, ctx, 1, new DateOnly(2030, 1, 1), new DateOnly(2030, 1, 2));

        var clave = Guid.NewGuid();
        await InsertarLoteCrudoAsync(cruda, ctx, 1, new DateOnly(2030, 1, 1), new DateOnly(2030, 1, 2), clave);
        var error = await Assert.ThrowsAsync<PostgresException>(() =>
            InsertarLoteCrudoAsync(cruda, ctx, 1, new DateOnly(2030, 1, 1), new DateOnly(2030, 1, 2), clave));

        Assert.Equal("23505", error.SqlState);
        Assert.Equal("ux_ordenes_compra_recurrentes_clave", error.ConstraintName);
    }

    private static async Task InsertarLoteCrudoAsync(
        NpgsqlConnection conexion, Contexto duenio, int mascara, DateOnly desde, DateOnly hasta, Guid? clave = null)
    {
        await using var insertar = conexion.CreateCommand();
        insertar.CommandText =
            "INSERT INTO ordenes_compra_recurrentes (id_tenant, id_punto_venta, id_proveedor, id_empleado, desde, hasta, " +
            "dias_semana, clave_de_idempotencia, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), now())";
        insertar.Parameters.Add(new NpgsqlParameter { Value = duenio.IdTenant });
        insertar.Parameters.Add(new NpgsqlParameter { Value = duenio.IdPuntoVenta });
        insertar.Parameters.Add(new NpgsqlParameter { Value = duenio.IdProveedor });
        insertar.Parameters.Add(new NpgsqlParameter { Value = duenio.IdEmpleado });
        insertar.Parameters.Add(new NpgsqlParameter { Value = desde });
        insertar.Parameters.Add(new NpgsqlParameter { Value = hasta });
        insertar.Parameters.Add(new NpgsqlParameter<short> { TypedValue = (short)mascara });
        insertar.Parameters.Add(new NpgsqlParameter { Value = (object?)clave ?? DBNull.Value, NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Uuid });
        await insertar.ExecuteNonQueryAsync();
    }

    private static async Task<long> EscalarAsync(NpgsqlConnection conexion, string sql, params object[] parametros)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var p in parametros)
        {
            comando.Parameters.Add(new NpgsqlParameter { Value = p });
        }

        return (long)(await comando.ExecuteScalarAsync())!;
    }
}
