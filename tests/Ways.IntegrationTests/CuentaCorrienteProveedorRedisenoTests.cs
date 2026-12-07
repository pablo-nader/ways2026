using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Pagos;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>Lo que la pantalla rediseñada de cuenta corriente de proveedor lee de <c>GET …/cuenta-corriente</c> (notas de
/// crédito, filtro por tipo, comprobante, detalle, pendientes, Debe/Haber) y el ajuste manual con fecha, contra Postgres.</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class CuentaCorrienteProveedorRedisenoTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdProveedor2, int IdArticulo,
        int IdAlicuotaIva21, int IdTipoFA, int IdTipoNCA, int IdEfectivo, int IdEmpleado, string NombreEfectivo);

    private sealed record Escenario(
        Contexto Ctx, CompraDetalle Factura, CompraDetalle FacturaSinPagar, CompraDetalle Nota, PagoRegistrado Pago,
        PagoRegistrado Anticipo, int IdApertura);

    private async Task<Contexto> PrepararAsync()
    {
        var nombre = $"ccr{Guid.NewGuid():N}"[..14];
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var login = await admin.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "ccr-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        Proveedor NuevoProveedor(string razon) => new()
        {
            IdTenant = resultado.IdTenant, RazonSocial = razon, Cuit = CuitsDePrueba.Siguiente(),
            IdCondicionFiscal = condicionFiscal.Id, CreatedAt = ahora, UpdatedAt = ahora
        };

        var proveedor = NuevoProveedor(nombre);
        var proveedor2 = NuevoProveedor($"{nombre}-otro");
        db.Proveedores.AddRange(proveedor, proveedor2);

        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var articulo = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = nombre, Nombre = "Articulo", IdArea = area.Id,
            IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        var efectivo = await db.MediosPago
            .Where(m => m.IdTenant == resultado.IdTenant && m.Comportamiento == ComportamientoMedioPago.Efectivo)
            .Select(m => new { m.Id, m.Nombre })
            .FirstAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, proveedor.Id, proveedor2.Id, articulo.Id,
            idAlicuotaIva21,
            await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync(),
            await db.TiposComprobante.Where(t => t.Codigo == "C-NCA").Select(t => t.Id).SingleAsync(),
            efectivo.Id,
            await db.Usuarios.Where(u => u.IdTenant == resultado.IdTenant).Select(u => u.Id).FirstAsync(),
            efectivo.Nombre);
    }

    /// <summary>Apertura sembrada; factura de 12100 pagada en parte por un pago de 5000; factura de 2420 sin pagar y con
    /// observaciones; nota de crédito de 1210; anticipo sin aplicar de 700 con detalle; ajuste manual de -50.</summary>
    private async Task<Escenario> SembrarEscenarioAsync()
    {
        var ctx = await PrepararAsync();

        var idApertura = await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Apertura, DateTimeOffset.UtcNow.AddDays(-20), 0m, 0m);

        var factura = await CompraAsync(ctx, ctx.IdTipoFA, "0003-00000009", 10m);
        var sinPagar = await CompraAsync(ctx, ctx.IdTipoFA, "0003-00000010", 2m, "Pedido de fin de mes");
        var nota = await CompraAsync(ctx, ctx.IdTipoNCA, "0003-00000002", 1m);
        var pago = await PagoAsync(ctx, 5000m, factura.Id, detalle: null);
        var anticipo = await PagoAsync(ctx, 700m, null, "Anticipo de diciembre");
        var ajuste = await AjustarAsync(ctx, new { idPuntoVenta = ctx.IdPuntoVenta, importe = -50m, detalle = "Diferencia de lista" });
        Assert.Equal(HttpStatusCode.Created, ajuste.StatusCode);

        return new Escenario(ctx, factura, sinPagar, nota, pago, anticipo, idApertura);
    }

    private static async Task<CompraDetalle> CompraAsync(
        Contexto ctx, int idTipo, string numero, decimal unidades, string? observaciones = null)
    {
        var solicitud = new SolicitudDeCompra(
            ctx.IdProveedor, idTipo, ctx.IdPuntoVenta, numero, FechaDelNegocio.Hoy().AddDays(-1), observaciones,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Item", unidades, null, null, 1000m, 0m, ctx.IdAlicuotaIva21, null)]);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var creada = JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;

        var confirmada = await ctx.Admin.PostAsync($"/api/compras/{creada.Id}/confirmar", null);
        var cuerpoConfirmada = await confirmada.Content.ReadAsStringAsync();
        Assert.True(confirmada.StatusCode == HttpStatusCode.OK, cuerpoConfirmada);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpoConfirmada, OpcionesJson)!;
    }

    private static async Task<PagoRegistrado> PagoAsync(
        Contexto ctx, decimal importe, int? idCompra, string? detalle, int? idProveedor = null)
    {
        var solicitud = PagoDeUnMedio.Administracion(
            FechaDelNegocio.Hoy(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Proveedor, idProveedor ?? ctx.IdProveedor, null,
            "Pago de prueba", detalle, ctx.IdEfectivo, null, importe, idCompra);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<PagoRegistrado>(cuerpo, OpcionesJson)!;
    }

    private static Task<HttpResponseMessage> AjustarAsync(Contexto ctx, object solicitud) =>
        ctx.Admin.PostAsJsonAsync($"/api/proveedores/{ctx.IdProveedor}/cuenta-corriente/ajustes", solicitud);

    private async Task<int> SembrarMovimientoAsync(
        Contexto ctx, int idProveedor, TipoMovimientoCcProveedor tipo, DateTimeOffset fecha, decimal importe, decimal saldo,
        int? idPago = null)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var esApertura = tipo == TipoMovimientoCcProveedor.Apertura;
        var movimiento = new MovimientoCuentaCorrienteProveedor
        {
            IdTenant = ctx.IdTenant, IdProveedor = idProveedor, Fecha = fecha, Tipo = tipo,
            IdPuntoVenta = esApertura ? null : ctx.IdPuntoVenta, IdEmpleado = esApertura ? null : ctx.IdEmpleado,
            IdPago = idPago, Importe = importe, SaldoResultante = saldo
        };
        db.MovimientosCuentaCorrienteProveedor.Add(movimiento);
        await db.SaveChangesAsync();
        return movimiento.Id;
    }

    private static async Task<JsonElement> LeerAsync(Contexto ctx, string query = "", int? idProveedor = null)
    {
        var respuesta = await ctx.Admin.GetAsync(
            $"/api/proveedores/{idProveedor ?? ctx.IdProveedor}/cuenta-corriente?historico=true&tamanio=100{query}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement;
    }

    private static List<JsonElement> Filas(JsonElement pagina) => [.. pagina.GetProperty("items").EnumerateArray()];

    private static string? Texto(JsonElement fila, string propiedad) =>
        fila.GetProperty(propiedad) is { ValueKind: not JsonValueKind.Null } valor ? valor.GetString() : null;

    private static int? Entero(JsonElement fila, string propiedad) =>
        fila.GetProperty(propiedad) is { ValueKind: not JsonValueKind.Null } valor ? valor.GetInt32() : null;

    private static int IdMovimiento(JsonElement fila) => fila.GetProperty("idMovimiento").GetInt32();

    private static JsonElement FilaDeCompra(JsonElement pagina, int idCompra) =>
        Filas(pagina).Single(f => Texto(f, "tipo") == "Compra" && Entero(f, "idComprobanteCompra") == idCompra);

    private static JsonElement FilaDePago(JsonElement pagina, int idPago) =>
        Filas(pagina).Single(f => Texto(f, "tipo") == "Pago" && Entero(f, "idGasto") == idPago);

    [Fact]
    public async Task CadaFilaTraeElComprobanteElDetalleYLaMarcaDeNotaDeCreditoQueSeMuestran()
    {
        var e = await SembrarEscenarioAsync();

        var pagina = await LeerAsync(e.Ctx);

        var factura = FilaDeCompra(pagina, e.Factura.Id);
        Assert.Equal($"FC-A {e.Factura.NumeroExterno}", Texto(factura, "comprobante"));
        Assert.Equal("Mercadería", Texto(factura, "detalle"));
        Assert.False(factura.GetProperty("esNotaDeCredito").GetBoolean());

        Assert.Equal("Pedido de fin de mes", Texto(FilaDeCompra(pagina, e.FacturaSinPagar.Id), "detalle"));

        var nota = FilaDeCompra(pagina, e.Nota.Id);
        Assert.Equal($"NC-A {e.Nota.NumeroExterno}", Texto(nota, "comprobante"));
        Assert.True(nota.GetProperty("esNotaDeCredito").GetBoolean());

        var pago = FilaDePago(pagina, e.Pago.Id);
        Assert.Equal($"Pago #{e.Pago.Id}", Texto(pago, "comprobante"));
        Assert.Equal($"{e.Ctx.NombreEfectivo} · aplicado a FC-A {e.Factura.NumeroExterno}", Texto(pago, "detalle"));

        Assert.Equal($"{e.Ctx.NombreEfectivo} · Anticipo de diciembre", Texto(FilaDePago(pagina, e.Anticipo.Id), "detalle"));

        var ajuste = Filas(pagina).Single(f => Texto(f, "tipo") == "Ajuste");
        Assert.Null(Texto(ajuste, "comprobante"));
        Assert.Equal("Diferencia de lista", Texto(ajuste, "detalle"));
    }

    [Fact]
    public async Task LasFilasInformanLoQueFaltaPagarSiEsParcialYLoQueElPagoNoAplico()
    {
        var e = await SembrarEscenarioAsync();

        var pagina = await LeerAsync(e.Ctx);

        var parcial = FilaDeCompra(pagina, e.Factura.Id);
        Assert.Equal(e.Factura.Total - 5000m, parcial.GetProperty("saldoPendienteDeLaCompra").GetDecimal());
        Assert.True(parcial.GetProperty("pagoParcialDeLaCompra").GetBoolean());

        var sinPagar = FilaDeCompra(pagina, e.FacturaSinPagar.Id);
        Assert.Equal(e.FacturaSinPagar.Total, sinPagar.GetProperty("saldoPendienteDeLaCompra").GetDecimal());
        Assert.False(sinPagar.GetProperty("pagoParcialDeLaCompra").GetBoolean());

        var anticipo = FilaDePago(pagina, e.Anticipo.Id);
        Assert.Equal(JsonValueKind.Null, anticipo.GetProperty("pagoParcialDeLaCompra").ValueKind);
        Assert.Equal(700m, anticipo.GetProperty("disponibleDelPago").GetDecimal());
    }

    [Fact]
    public async Task UnPagoQueYaNoEsDelProveedorNoMuestraImporteSinAplicarEnSuLibro()
    {
        var ctx = await PrepararAsync();
        var pagoDeOtro = await PagoAsync(ctx, 300m, null, null, ctx.IdProveedor2);
        await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Pago, DateTimeOffset.UtcNow, -300m, -300m, pagoDeOtro.Id);

        var fila = FilaDePago(await LeerAsync(ctx), pagoDeOtro.Id);

        Assert.Equal(JsonValueKind.Null, fila.GetProperty("disponibleDelPago").ValueKind);
    }

    [Theory]
    [InlineData("&tipos=compra", "apertura,factura,sinPagar")]
    [InlineData("&tipos=notaDeCredito", "apertura,nota")]
    [InlineData("&tipos=pago", "apertura,pago,anticipo")]
    [InlineData("&tipos=ajuste", "apertura,ajuste")]
    [InlineData("&tipos=redondeo", "apertura")]
    [InlineData("&tipos=compra&tipos=notaDeCredito", "apertura,factura,sinPagar,nota")]
    [InlineData("", "apertura,factura,sinPagar,nota,pago,anticipo,ajuste")]
    public async Task ElFiltroDeTiposRecortaElLibroYNoLosTotalesDelEncabezado(string query, string esperadas)
    {
        var e = await SembrarEscenarioAsync();
        var completo = await LeerAsync(e.Ctx);

        var filtrado = await LeerAsync(e.Ctx, query);

        var ids = new Dictionary<string, int>
        {
            ["apertura"] = e.IdApertura,
            ["factura"] = IdMovimiento(FilaDeCompra(completo, e.Factura.Id)),
            ["sinPagar"] = IdMovimiento(FilaDeCompra(completo, e.FacturaSinPagar.Id)),
            ["nota"] = IdMovimiento(FilaDeCompra(completo, e.Nota.Id)),
            ["pago"] = IdMovimiento(FilaDePago(completo, e.Pago.Id)),
            ["anticipo"] = IdMovimiento(FilaDePago(completo, e.Anticipo.Id)),
            ["ajuste"] = IdMovimiento(Filas(completo).Single(f => Texto(f, "tipo") == "Ajuste")),
        };

        Assert.Equal(
            esperadas.Split(',').Select(n => ids[n]).Order().ToList(),
            Filas(filtrado).Select(IdMovimiento).Order().ToList());
        Assert.Equal(esperadas.Split(',').Length, filtrado.GetProperty("total").GetInt32());
        Assert.Equal(completo.GetProperty("header").GetRawText(), filtrado.GetProperty("header").GetRawText());
    }

    [Fact]
    public async Task UnTipoDesconocidoEnElFiltroDa400()
    {
        var ctx = await PrepararAsync();

        await SembradoDeDocumentos.AssertCuatrocientosAsync(
            ctx.Admin, $"/api/proveedores/{ctx.IdProveedor}/cuenta-corriente", "tipos=apertura", "tipo_invalido");
    }

    [Fact]
    public async Task OrdenarPorComprobanteSigueElTextoMostrado()
    {
        var e = await SembrarEscenarioAsync();

        var pagina = await LeerAsync(e.Ctx, "&orden=referencia&direccion=ascendente");

        Assert.Equal(
            [
                $"FC-A {e.Factura.NumeroExterno}", $"FC-A {e.FacturaSinPagar.NumeroExterno}", $"NC-A {e.Nota.NumeroExterno}",
                $"Pago #{e.Pago.Id}", $"Pago #{e.Anticipo.Id}", null, null
            ],
            Filas(pagina).Select(f => Texto(f, "comprobante")).ToList());
    }

    [Fact]
    public async Task OrdenarPorDetalleSigueElTextoMostradoYDejaLosVaciosAlFinal()
    {
        var e = await SembrarEscenarioAsync();

        var pagina = await LeerAsync(e.Ctx, "&orden=detalle&direccion=ascendente");

        Assert.Equal(
            [
                "Diferencia de lista",
                $"{e.Ctx.NombreEfectivo} · Anticipo de diciembre",
                $"{e.Ctx.NombreEfectivo} · aplicado a FC-A {e.Factura.NumeroExterno}",
                "Mercadería", "Mercadería", "Pedido de fin de mes", null
            ],
            Filas(pagina).Select(f => Texto(f, "detalle")).ToList());
    }

    [Theory]
    [InlineData("debe", "ascendente", "2,1,3,4")]
    [InlineData("debe", "descendente", "1,2,3,4")]
    [InlineData("haber", "ascendente", "4,3,1,2")]
    [InlineData("haber", "descendente", "3,4,1,2")]
    public async Task DebeYHaberOrdenanSuColumnaConLasCeldasVaciasAlFinal(string orden, string direccion, string esperado)
    {
        var ctx = await PrepararAsync();
        var importes = new[] { 300m, 100m, -500m, -20m };
        var ids = new int[importes.Length];
        for (var i = 0; i < importes.Length; i++)
        {
            ids[i] = await SembrarMovimientoAsync(
                ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddMinutes(i - 10), importes[i], 0m);
        }

        var pagina = await LeerAsync(ctx, $"&orden={orden}&direccion={direccion}");

        Assert.Equal(SembradoDeDocumentos.PorPosicion(ids, esperado), Filas(pagina).Select(IdMovimiento).ToList());
    }

    // ---- ajuste manual con fecha ------------------------------------------------------------------------------

    private async Task<List<(decimal Importe, decimal Saldo)>> CadenaPorFechaAsync(Contexto ctx, int? idProveedor = null)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var id = idProveedor ?? ctx.IdProveedor;
        var filas = await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.IdProveedor == id)
            .OrderBy(m => m.Fecha).ThenBy(m => m.Id)
            .Select(m => new { m.Importe, m.SaldoResultante })
            .ToListAsync();
        return [.. filas.Select(f => (f.Importe, f.SaldoResultante))];
    }

    private async Task<decimal> SaldoAsync(Contexto ctx)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync();
    }

    private async Task DarSaldoAsync(Contexto ctx, decimal saldo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).ExecuteUpdateAsync(s => s.SetProperty(p => p.Saldo, saldo));
    }

    [Fact]
    public async Task UnAjusteConFechaPasadaSeIntercalaYCorreElSaldoDeLasFilasPosteriores()
    {
        var ctx = await PrepararAsync();
        var hoy = FechaDelNegocio.Hoy();
        await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddDays(-10), 1000m, 1000m);
        await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddDays(-2), 500m, 1500m);
        await DarSaldoAsync(ctx, 1500m);

        var respuesta = await AjustarAsync(
            ctx, new { idPuntoVenta = ctx.IdPuntoVenta, importe = -200m, detalle = "Nota atrasada", fecha = hoy.AddDays(-5) });

        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var movimiento = JsonDocument.Parse(cuerpo).RootElement;
        Assert.Equal(800m, movimiento.GetProperty("saldoResultante").GetDecimal());
        var medianocheLocal = new DateTimeOffset(hoy.AddDays(-5).ToDateTime(TimeOnly.MinValue), TimeSpan.FromHours(-3));
        Assert.Equal(medianocheLocal, movimiento.GetProperty("fecha").GetDateTimeOffset());
        Assert.Equal([(1000m, 1000m), (-200m, 800m), (500m, 1300m)], await CadenaPorFechaAsync(ctx));
        Assert.Equal(1300m, await SaldoAsync(ctx));
    }

    [Fact]
    public async Task DosAjustesDelMismoDiaPasadoSeEncadenanEnOrdenDeAltaYElOrdenPorFechaLosDesempataPorId()
    {
        var ctx = await PrepararAsync();
        var anterior = await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddDays(-10), 1000m, 1000m);
        var posterior = await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddDays(-2), 500m, 1500m);
        await DarSaldoAsync(ctx, 1500m);
        var dia = FechaDelNegocio.Hoy().AddDays(-5);

        var ids = new List<int>();
        foreach (var importe in new[] { -200m, 50m })
        {
            var respuesta = await AjustarAsync(
                ctx, new { idPuntoVenta = ctx.IdPuntoVenta, importe, detalle = "Mismo día", fecha = dia });
            var cuerpo = await respuesta.Content.ReadAsStringAsync();
            Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
            ids.Add(IdMovimiento(JsonDocument.Parse(cuerpo).RootElement));
        }

        Assert.Equal([(1000m, 1000m), (-200m, 800m), (50m, 850m), (500m, 1350m)], await CadenaPorFechaAsync(ctx));
        Assert.Equal(
            [anterior, ids[0], ids[1], posterior],
            Filas(await LeerAsync(ctx, "&orden=fecha&direccion=ascendente")).Select(IdMovimiento).ToList());
        Assert.Equal(
            [posterior, ids[1], ids[0], anterior],
            Filas(await LeerAsync(ctx, "&orden=fecha&direccion=descendente")).Select(IdMovimiento).ToList());
    }

    [Fact]
    public async Task UnAjusteAnteriorATodoElLibroQuedaPrimeroYNoTocaElLibroDeOtroProveedor()
    {
        var ctx = await PrepararAsync();
        await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddDays(-2), 500m, 500m);
        await DarSaldoAsync(ctx, 500m);
        await SembrarMovimientoAsync(
            ctx, ctx.IdProveedor2, TipoMovimientoCcProveedor.Ajuste, DateTimeOffset.UtcNow.AddDays(-2), 70m, 70m);

        var respuesta = await AjustarAsync(
            ctx,
            new { idPuntoVenta = ctx.IdPuntoVenta, importe = 40m, detalle = "Saldo viejo", fecha = FechaDelNegocio.Hoy().AddDays(-30) });

        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        Assert.Equal([(40m, 40m), (500m, 540m)], await CadenaPorFechaAsync(ctx));
        Assert.Equal([(70m, 70m)], await CadenaPorFechaAsync(ctx, ctx.IdProveedor2));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SinFechaOConLaDeHoyElAjusteLlevaElInstanteActual(bool conFecha)
    {
        var ctx = await PrepararAsync();
        var antes = DateTimeOffset.UtcNow.AddSeconds(-5);

        var respuesta = await AjustarAsync(
            ctx,
            new
            {
                idPuntoVenta = ctx.IdPuntoVenta, importe = 10m, detalle = "De hoy",
                fecha = conFecha ? FechaDelNegocio.Hoy() : (DateOnly?)null
            });

        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var fecha = JsonDocument.Parse(cuerpo).RootElement.GetProperty("fecha").GetDateTimeOffset();
        Assert.InRange(fecha, antes, DateTimeOffset.UtcNow.AddSeconds(5));
    }

    [Fact]
    public async Task LaFechaFuturaSeJuzgaEnLaZonaHorariaDeLaEmpresa()
    {
        var ctx = await PrepararAsync();
        // Kiritimati va 25 horas adelante de Pago Pago: su "hoy" es siempre un día futuro en Pago Pago.
        var hoyEnKiritimati = DateOnly.FromDateTime(
            TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, TimeZoneInfo.FindSystemTimeZoneById("Pacific/Kiritimati")).DateTime);
        var solicitud = new { idPuntoVenta = ctx.IdPuntoVenta, importe = 10m, detalle = "Con zona", fecha = hoyEnKiritimati };

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Parametros.Add(new Parametro
            {
                IdTenant = ctx.IdTenant, IdEmpresa = ctx.IdEmpresa, Clave = ParametroConocido.ZonaHoraria.Clave,
                Valor = "\"Pacific/Pago_Pago\"", CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        var rechazado = await AjustarAsync(ctx, solicitud);
        var cuerpo = await rechazado.Content.ReadAsStringAsync();
        Assert.True(rechazado.StatusCode == HttpStatusCode.BadRequest, cuerpo);
        Assert.Equal("ajuste_fecha_futura", JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString());
        Assert.Empty(await CadenaPorFechaAsync(ctx));
        Assert.Equal(0m, await SaldoAsync(ctx));

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.Parametros.Where(p => p.IdTenant == ctx.IdTenant && p.Clave == ParametroConocido.ZonaHoraria.Clave)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.Valor, "\"Pacific/Kiritimati\""));
        }

        Assert.Equal(HttpStatusCode.Created, (await AjustarAsync(ctx, solicitud)).StatusCode);
    }
}
