using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.Usuarios;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Parametros;
using Ways.Application.Pagos;
using Ways.Domain.Articulos;
using Ways.Domain.Auditoria;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// E4: redondeo del proveedor. Cerrar en cero al pagar una compra de más o de menos (1503,50 pagada con 1500; 1430,25 con
/// 1500), los dos ajustes explícitos, la tolerancia configurable y las compensaciones (anulación de la compra, baja, edición
/// y desaplicación). El invariante que todas comparten: el saldo del proveedor y lo pagado/disponible no se desfasan, y un
/// redondeo revertido pesa 0. Requieren Docker: la prueba es el job <c>backend-integration</c> de CI.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class RedondeoDePagosTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdArea, int IdEfectivo);

    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var idEfectivo = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();

        await using var plataforma = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var area = new Area { IdTenant = resultado.IdTenant, Nombre = $"{nombre}-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        var condicion = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        plataforma.Areas.Add(area);
        plataforma.CondicionesFiscales.Add(condicion);
        await plataforma.SaveChangesAsync();
        var proveedor = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(),
            IdTenant = resultado.IdTenant, RazonSocial = nombre, IdCondicionFiscal = condicion.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        plataforma.Proveedores.Add(proveedor);
        await plataforma.SaveChangesAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, proveedor.Id, area.Id, idEfectivo);
    }

    private WaysDbContext Db(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    private static async Task<T> LeerAsync<T>(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, cuerpo);
        return JsonSerializer.Deserialize<T>(cuerpo, OpcionesJson)!;
    }

    private static async Task<string> CodigoAsync(HttpResponseMessage respuesta) =>
        JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement.GetProperty("codigo").GetString()!;

    private static DateOnly Ayer() => FechaDelNegocio.Hoy().AddDays(-1);

    private async Task<(int IdCompra, decimal Total)> CrearYConfirmarCompraAsync(Contexto ctx)
    {
        await using var plataforma = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var idAlicuota = await plataforma.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var idTipo = await plataforma.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
        var articulo = new Articulo
        {
            IdTenant = ctx.IdTenant, CodigoInterno = $"redondeo-{Guid.NewGuid():N}", Nombre = "Articulo",
            IdArea = ctx.IdArea, IdAlicuotaIva = idAlicuota, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        plataforma.Articulos.Add(articulo);
        await plataforma.SaveChangesAsync();

        var alta = await ctx.Admin.PostAsJsonAsync("/api/compras", new SolicitudDeCompra(
            ctx.IdProveedor, idTipo, ctx.IdPuntoVenta, "0001-00000001", DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(articulo.Id, "Item", 10m, null, null, 100m, 0m, idAlicuota, true)]));
        var idCompra = (await LeerAsync<CompraDetalle>(alta, HttpStatusCode.Created)).Id;
        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/compras/{idCompra}/confirmar", null)).StatusCode);

        await using var db = Db(ctx);
        return (idCompra, await db.ComprobantesCompra.Where(c => c.Id == idCompra).Select(c => c.Total).SingleAsync());
    }

    private static async Task<HttpResponseMessage> PagarAsync(
        Contexto ctx, int idCompra, decimal importe, bool cerrarEnCero) =>
        await ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/de-compra/{idCompra}",
            new SolicitudDePagoDeCompraConLineas(
                Ayer(), [new LineaDePago(ctx.IdEfectivo, importe, null)], null, null, cerrarEnCero));

    private static async Task<decimal> SaldoDelProveedorAsync(Contexto ctx) =>
        (await ctx.Admin.GetFromJsonAsync<SaldoDeProveedor>($"/api/proveedores/{ctx.IdProveedor}/saldo", OpcionesJson))!.Saldo;

    private static async Task<decimal> SaldoPendienteAsync(Contexto ctx, int idCompra) =>
        (await ctx.Admin.GetFromJsonAsync<CompraDetalle>($"/api/compras/{idCompra}", OpcionesJson))!.SaldoPendiente;

    private static async Task<decimal?> DisponibleAsync(Contexto ctx, int idPago) =>
        (await ctx.Admin.GetFromJsonAsync<PagoDeAdministracionListado>($"/api/pagos/administracion/{idPago}", OpcionesJson))!.Disponible;

    private async Task<List<MovimientoCuentaCorrienteProveedor>> RedondeosAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        return await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.IdProveedor == ctx.IdProveedor && m.Tipo == TipoMovimientoCcProveedor.Redondeo)
            .OrderBy(m => m.Id)
            .ToListAsync();
    }

    private static async Task EstablecerToleranciaAsync(Contexto ctx, string valor)
    {
        var respuesta = await ctx.Admin.PutAsJsonAsync(
            $"/api/parametros?idEmpresa={ctx.IdEmpresa}", new ParametroAlta("tolerancia_redondeo_pago_proveedor", valor, null));
        Assert.True(respuesta.IsSuccessStatusCode, await respuesta.Content.ReadAsStringAsync());
    }

    private static async Task<PagoRegistrado> AltaDePagoAAplicarAsync(Contexto ctx, decimal importe)
    {
        var solicitud = PagoDeUnMedio.Administracion(
            Ayer(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Proveedor, ctx.IdProveedor, null,
            "Pago a cuenta", null, ctx.IdEfectivo, null, importe, null);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);
        return await LeerAsync<PagoRegistrado>(respuesta, HttpStatusCode.Created);
    }

    private static async Task<HttpResponseMessage> PagarSoloConAplicacionesAsync(
        Contexto ctx, int idCompra, bool cerrarEnCero, params (int IdPago, decimal Importe)[] aplicaciones) =>
        await ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/de-compra/{idCompra}",
            new SolicitudDePagoDeCompraConLineas(
                Ayer(), null, null, aplicaciones.Select(a => new AplicacionDePagoExistente(a.IdPago, a.Importe)).ToList(),
                cerrarEnCero));

    // ---- aplicar pagos existentes por encima del saldo, dentro de la tolerancia ---------------------------------

    [Fact]
    public async Task AplicarUnPagoExistenteQueSePasaDelSaldoDentroDeLaToleranciaCerrandoEnCeroAbsorbeElExceso()
    {
        var ctx = await PrepararAsync(nameof(AplicarUnPagoExistenteQueSePasaDelSaldoDentroDeLaToleranciaCerrandoEnCeroAbsorbeElExceso));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = await AltaDePagoAAplicarAsync(ctx, total + 500m);

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (pago.Id, total + 500m)), HttpStatusCode.OK);

        Assert.Null(resultado.Pago);
        Assert.Equal(-500m, resultado.Redondeo);
        Assert.Equal(total, resultado.Pagado);
        Assert.Equal(0m, resultado.SaldoPendiente);
        Assert.Equal(total, Assert.Single(resultado.Aplicaciones).Importe);
        Assert.Equal(0m, await DisponibleAsync(ctx, pago.Id));
        Assert.Equal(0m, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));
        var redondeo = Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal((500m, (int?)null, (int?)pago.Id), (redondeo.Importe, redondeo.IdComprobanteCompra, redondeo.IdPago));
    }

    [Fact]
    public async Task ElExcesoDeAplicacionesSeTomaDelUltimoPagoYElOtroQuedaCompleto()
    {
        var ctx = await PrepararAsync(nameof(ElExcesoDeAplicacionesSeTomaDelUltimoPagoYElOtroQuedaCompleto));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var primero = await AltaDePagoAAplicarAsync(ctx, 600m);
        var segundo = await AltaDePagoAAplicarAsync(ctx, total - 300m);

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (primero.Id, 600m), (segundo.Id, total - 300m)),
            HttpStatusCode.OK);

        Assert.Equal(0m, resultado.SaldoPendiente);
        Assert.Equal(-300m, resultado.Redondeo);
        Assert.Equal(600m, resultado.Aplicaciones.Single(a => a.IdPago == primero.Id).Importe);
        Assert.Equal(total - 600m, resultado.Aplicaciones.Single(a => a.IdPago == segundo.Id).Importe);
        Assert.Equal(0m, await DisponibleAsync(ctx, primero.Id));
        Assert.Equal(0m, await DisponibleAsync(ctx, segundo.Id));
    }

    private static async Task<PagoRegistrado> AltaDePagoSinProveedorAsync(Contexto ctx, decimal importe)
    {
        var solicitud = PagoDeUnMedio.Administracion(
            Ayer(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Otros, null, null,
            "Pago sin proveedor", null, ctx.IdEfectivo, null, importe, null);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);
        return await LeerAsync<PagoRegistrado>(respuesta, HttpStatusCode.Created);
    }

    private static async Task<HttpResponseMessage> PagarConAplicacionesYLineasAsync(
        Contexto ctx, int idCompra, decimal lineas, params (int IdPago, decimal Importe)[] aplicaciones) =>
        await ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/de-compra/{idCompra}",
            new SolicitudDePagoDeCompraConLineas(
                Ayer(), [new LineaDePago(ctx.IdEfectivo, lineas, null)], null,
                aplicaciones.Select(a => new AplicacionDePagoExistente(a.IdPago, a.Importe)).ToList(), true));

    /// <summary>Cláusula bajo prueba: <c>plan is not null &amp;&amp; totalExistente &gt;= saldo</c>. Con un exceso dentro de la
    /// tolerancia el crédito existente ya salda la compra: no hay dónde aplicar el pago nuevo (con <c>==</c> el pedido pasaría).</summary>
    [Fact]
    public async Task UnExcesoDentroDeLaToleranciaMasLineasNuevasEsCompraSinSaldoPendienteYNoEscribeNada()
    {
        var ctx = await PrepararAsync(nameof(UnExcesoDentroDeLaToleranciaMasLineasNuevasEsCompraSinSaldoPendienteYNoEscribeNada));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = await AltaDePagoAAplicarAsync(ctx, total + 100m);

        var respuesta = await PagarConAplicacionesYLineasAsync(ctx, idCompra, 10m, (pago.Id, total + 100m));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("compra_sin_saldo_pendiente", await CodigoAsync(respuesta));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(total + 100m, await DisponibleAsync(ctx, pago.Id));
        Assert.Empty(await RedondeosAsync(ctx));
        await using var db = Db(ctx);
        Assert.Empty(await db.AplicacionesPago.Where(a => a.IdPago == pago.Id).ToListAsync());
    }

    [Fact]
    public async Task UnPagoDeProveedorQueCedeTodoNoCreaAplicacionNiAuditoriaPeroAbsorbeLoCedido()
    {
        var ctx = await PrepararAsync(nameof(UnPagoDeProveedorQueCedeTodoNoCreaAplicacionNiAuditoriaPeroAbsorbeLoCedido));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var primero = await AltaDePagoAAplicarAsync(ctx, total);
        var segundo = await AltaDePagoAAplicarAsync(ctx, 100m);

        await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (primero.Id, total), (segundo.Id, 100m)), HttpStatusCode.OK);

        Assert.Equal(0m, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(0m, await DisponibleAsync(ctx, segundo.Id));
        var redondeo = Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal((100m, (int?)segundo.Id), (redondeo.Importe, redondeo.IdPago));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));
        await using var db = Db(ctx);
        Assert.Empty(await db.AplicacionesPago.Where(a => a.IdPago == segundo.Id).ToListAsync());
        Assert.Equal(0, await db.Auditoria.CountAsync(
            a => a.Accion == AccionAuditada.PagoAplicacion.Accion && a.IdEntidad == segundo.Id));
        Assert.Equal(1, await db.Auditoria.CountAsync(
            a => a.Accion == AccionAuditada.PagoAplicacion.Accion && a.IdEntidad == primero.Id));
    }

    [Fact]
    public async Task UnPagoSinProveedorQueCedeTodoNoSeAdoptaNiEscribeMovimientoNiRedondeo()
    {
        var ctx = await PrepararAsync(nameof(UnPagoSinProveedorQueCedeTodoNoSeAdoptaNiEscribeMovimientoNiRedondeo));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var primero = await AltaDePagoAAplicarAsync(ctx, total);
        var sinProveedor = await AltaDePagoSinProveedorAsync(ctx, 100m);

        await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (primero.Id, total), (sinProveedor.Id, 100m)),
            HttpStatusCode.OK);

        Assert.Equal(0m, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Empty(await RedondeosAsync(ctx));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));
        await using var db = Db(ctx);
        var pago = await db.Pagos.SingleAsync(p => p.Id == sinProveedor.Id);
        Assert.Equal((CategoriaPago.Otros, (int?)null, (int?)null), (pago.Categoria, pago.IdProveedor, pago.IdComprobanteCompra));
        Assert.Empty(await db.AplicacionesPago.Where(a => a.IdPago == sinProveedor.Id).ToListAsync());
        Assert.Empty(await db.MovimientosCuentaCorrienteProveedor.Where(m => m.IdPago == sinProveedor.Id).ToListAsync());
        Assert.Equal(0, await db.Auditoria.CountAsync(a => a.IdEntidad == sinProveedor.Id
            && (a.Accion == AccionAuditada.PagoAplicacion.Accion || a.Accion == AccionAuditada.PagoRedondeo.Accion)));
    }

    /// <summary>Desaplicar un pago cuyo redondeo del lado del pago absorbía lo cedido: el disponible vuelve a ser importe − aplicado.</summary>
    [Fact]
    public async Task DesaplicarUnPagoQueCedioExcesoRevierteSuRedondeoYDevuelveTodoElDisponible()
    {
        var ctx = await PrepararAsync(nameof(DesaplicarUnPagoQueCedioExcesoRevierteSuRedondeoYDevuelveTodoElDisponible));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = await AltaDePagoAAplicarAsync(ctx, total + 300m);
        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (pago.Id, total + 300m)), HttpStatusCode.OK);
        var idAplicacion = Assert.Single(resultado.Aplicaciones).IdAplicacion;
        Assert.Equal(0m, await DisponibleAsync(ctx, pago.Id));

        var respuesta = await ctx.Admin.DeleteAsync($"/api/pagos/{pago.Id}/aplicaciones/{idAplicacion}");

        Assert.Equal(HttpStatusCode.NoContent, respuesta.StatusCode);
        Assert.Equal(total + 300m, await DisponibleAsync(ctx, pago.Id));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(-300m, await SaldoDelProveedorAsync(ctx));
        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(r => r.Importe));
    }

    [Theory]
    [InlineData("500.00", true)]
    [InlineData("500.01", false)]
    public async Task ElExcesoDeAplicacionesAdmiteLaToleranciaExactaYRechazaUnCentavoMas(string exceso, bool aceptado)
    {
        var ctx = await PrepararAsync(nameof(ElExcesoDeAplicacionesAdmiteLaToleranciaExactaYRechazaUnCentavoMas) + exceso.Replace(".", ""));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var importe = total + decimal.Parse(exceso, System.Globalization.CultureInfo.InvariantCulture);
        var pago = await AltaDePagoAAplicarAsync(ctx, importe);

        var respuesta = await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (pago.Id, importe));

        if (aceptado)
        {
            Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
            return;
        }

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoAsync(respuesta));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(importe, await DisponibleAsync(ctx, pago.Id));
        Assert.Empty(await RedondeosAsync(ctx));
    }

    [Fact]
    public async Task ElExcesoDeAplicacionesSinCerrarEnCeroSigueSiendoConflicto()
    {
        var ctx = await PrepararAsync(nameof(ElExcesoDeAplicacionesSinCerrarEnCeroSigueSiendoConflicto));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = await AltaDePagoAAplicarAsync(ctx, total + 1m);

        var respuesta = await PagarSoloConAplicacionesAsync(ctx, idCompra, false, (pago.Id, total + 1m));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoAsync(respuesta));
        Assert.Empty(await RedondeosAsync(ctx));
    }

    [Fact]
    public async Task PagarSoloConUnaAplicacionParcialSinLineasEsValidoYUnPedidoVacioEsBadRequest()
    {
        var ctx = await PrepararAsync(nameof(PagarSoloConUnaAplicacionParcialSinLineasEsValidoYUnPedidoVacioEsBadRequest));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = await AltaDePagoAAplicarAsync(ctx, 400m);

        var parcial = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, false, (pago.Id, 400m)), HttpStatusCode.OK);
        var vacio = await PagarSoloConAplicacionesAsync(ctx, idCompra, false);

        Assert.Equal((400m, total - 400m), (parcial.Pagado, parcial.SaldoPendiente));
        Assert.Equal(HttpStatusCode.BadRequest, vacio.StatusCode);
        Assert.Equal("pago_sin_lineas", await CodigoAsync(vacio));
    }

    // ---- cerrarEnCero al pagar ---------------------------------------------------------------------------------

    [Fact]
    public async Task PagarDeMenosCerrandoEnCeroPerdonaLaDiferenciaYDejaLaCompraPagadaYElSaldoEnCero()
    {
        var ctx = await PrepararAsync(nameof(PagarDeMenosCerrandoEnCeroPerdonaLaDiferenciaYDejaLaCompraPagadaYElSaldoEnCero));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total - 3.50m, cerrarEnCero: true), HttpStatusCode.Created);

        Assert.Equal(3.50m, resultado.Redondeo);
        Assert.Equal(total, resultado.Pagado);
        Assert.Equal(0m, resultado.SaldoPendiente);
        Assert.Equal(0m, resultado.DisponibleDelPago);
        Assert.Equal(0m, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));

        var redondeo = Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal((-3.50m, (int?)idCompra, (int?)null), (redondeo.Importe, redondeo.IdComprobanteCompra, redondeo.IdPago));
    }

    [Fact]
    public async Task PagarDeMasCerrandoEnCeroAbsorbeElExcedenteEnElPagoYNoQuedaCreditoNiSaldo()
    {
        var ctx = await PrepararAsync(nameof(PagarDeMasCerrandoEnCeroAbsorbeElExcedenteEnElPagoYNoQuedaCreditoNiSaldo));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total + 69.75m, cerrarEnCero: true), HttpStatusCode.Created);

        Assert.Equal(-69.75m, resultado.Redondeo);
        Assert.Equal(total, resultado.Pagado);
        Assert.Equal(0m, resultado.SaldoPendiente);
        Assert.Equal(0m, resultado.DisponibleDelPago);
        Assert.Equal(0m, await DisponibleAsync(ctx, resultado.Pago!.Id));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));

        var redondeo = Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal((69.75m, (int?)null, (int?)resultado.Pago.Id), (redondeo.Importe, redondeo.IdComprobanteCompra, redondeo.IdPago));
    }

    [Fact]
    public async Task PagarSinCerrarEnCeroConservaElComportamientoDeSiempreYNoEscribeRedondeo()
    {
        var ctx = await PrepararAsync(nameof(PagarSinCerrarEnCeroConservaElComportamientoDeSiempreYNoEscribeRedondeo));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total - 3.50m, cerrarEnCero: false), HttpStatusCode.Created);

        Assert.Null(resultado.Redondeo);
        Assert.Equal(3.50m, resultado.SaldoPendiente);
        Assert.Empty(await RedondeosAsync(ctx));
    }

    [Theory]
    [InlineData(-600)]
    [InlineData(600)]
    public async Task UnaDiferenciaMayorQueLaToleranciaEsConflictoYNoEscribeNada(int diferencia)
    {
        var ctx = await PrepararAsync(nameof(UnaDiferenciaMayorQueLaToleranciaEsConflictoYNoEscribeNada) + diferencia);
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var saldoAntes = await SaldoDelProveedorAsync(ctx);

        var respuesta = await PagarAsync(ctx, idCompra, total + diferencia, cerrarEnCero: true);

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("redondeo_excede_tolerancia", await CodigoAsync(respuesta));
        Assert.Equal(saldoAntes, await SaldoDelProveedorAsync(ctx));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        await using var db = Db(ctx);
        Assert.Equal(0, await db.Pagos.CountAsync(p => p.IdProveedor == ctx.IdProveedor));
        Assert.Empty(await RedondeosAsync(ctx));
    }

    [Fact]
    public async Task LaToleranciaConfigurableSeRespetaAlCerrarEnCero()
    {
        var ctx = await PrepararAsync(nameof(LaToleranciaConfigurableSeRespetaAlCerrarEnCero));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        await EstablecerToleranciaAsync(ctx, "10");

        var excedida = await PagarAsync(ctx, idCompra, total + 69.75m, cerrarEnCero: true);
        Assert.Equal(HttpStatusCode.Conflict, excedida.StatusCode);
        Assert.Equal("redondeo_excede_tolerancia", await CodigoAsync(excedida));

        var dentro = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total - 3.50m, cerrarEnCero: true), HttpStatusCode.Created);
        Assert.Equal(3.50m, dentro.Redondeo);
        Assert.Equal(0m, dentro.SaldoPendiente);
    }

    [Theory]
    [InlineData("-1")]
    [InlineData("1.005")]
    [InlineData("\"abc\"")]
    public async Task UnaToleranciaInvalidaSeRechazaAlConfigurarla(string valor)
    {
        var ctx = await PrepararAsync(nameof(UnaToleranciaInvalidaSeRechazaAlConfigurarla) + valor.GetHashCode().ToString("x"));

        var respuesta = await ctx.Admin.PutAsJsonAsync(
            $"/api/parametros?idEmpresa={ctx.IdEmpresa}", new ParametroAlta("tolerancia_redondeo_pago_proveedor", valor, null));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
    }

    [Fact]
    public async Task LosPagosAplicablesInformanLaToleranciaVigente()
    {
        var ctx = await PrepararAsync(nameof(LosPagosAplicablesInformanLaToleranciaVigente));
        var (idCompra, _) = await CrearYConfirmarCompraAsync(ctx);

        var porDefecto = await ctx.Admin.GetFromJsonAsync<PagosAplicables>($"/api/compras/{idCompra}/pagos-aplicables", OpcionesJson);
        Assert.Equal(500m, porDefecto!.ToleranciaRedondeo);

        await EstablecerToleranciaAsync(ctx, "25.5");
        var configurada = await ctx.Admin.GetFromJsonAsync<PagosAplicables>($"/api/compras/{idCompra}/pagos-aplicables", OpcionesJson);
        Assert.Equal(25.5m, configurada!.ToleranciaRedondeo);
    }

    // ---- ajustes explícitos ------------------------------------------------------------------------------------

    [Fact]
    public async Task AjustarElRedondeoDeUnaCompraConSaldoChicoLaDejaPagadaYLaSegundaVezNoTieneSaldo()
    {
        var ctx = await PrepararAsync(nameof(AjustarElRedondeoDeUnaCompraConSaldoChicoLaDejaPagadaYLaSegundaVezNoTieneSaldo));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        await LeerAsync<ResultadoDePagoDeCompraConLineas>(await PagarAsync(ctx, idCompra, total - 3.50m, false), HttpStatusCode.Created);

        var resultado = await LeerAsync<ResultadoDeRedondeoDeCompra>(
            await ctx.Admin.PostAsync($"/api/compras/{idCompra}/ajuste-de-redondeo", null), HttpStatusCode.OK);

        Assert.Equal((idCompra, 3.50m, total, 0m), (resultado.IdCompra, resultado.Redondeo, resultado.Pagado, resultado.SaldoPendiente));
        Assert.Equal(0m, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));

        var otra = await ctx.Admin.PostAsync($"/api/compras/{idCompra}/ajuste-de-redondeo", null);
        Assert.Equal(HttpStatusCode.Conflict, otra.StatusCode);
        Assert.Equal("compra_sin_saldo_pendiente", await CodigoAsync(otra));
    }

    [Fact]
    public async Task AjustarElRedondeoDeUnaCompraConMasSaldoQueLaToleranciaOInexistenteRespondeLosCodigos()
    {
        var ctx = await PrepararAsync(nameof(AjustarElRedondeoDeUnaCompraConMasSaldoQueLaToleranciaOInexistenteRespondeLosCodigos));
        var (idCompra, _) = await CrearYConfirmarCompraAsync(ctx);
        await EstablecerToleranciaAsync(ctx, "10");

        var excedida = await ctx.Admin.PostAsync($"/api/compras/{idCompra}/ajuste-de-redondeo", null);
        Assert.Equal(HttpStatusCode.Conflict, excedida.StatusCode);
        Assert.Equal("redondeo_excede_tolerancia", await CodigoAsync(excedida));

        var inexistente = await ctx.Admin.PostAsync("/api/compras/999999999/ajuste-de-redondeo", null);
        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);
        Assert.Empty(await RedondeosAsync(ctx));
    }

    [Fact]
    public async Task AjustarElRedondeoDeUnPagoConDisponibleChicoLoDejaEnCeroYLaSegundaVezNoTieneDisponible()
    {
        var ctx = await PrepararAsync(nameof(AjustarElRedondeoDeUnPagoConDisponibleChicoLoDejaEnCeroYLaSegundaVezNoTieneDisponible));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total + 69.75m, false), HttpStatusCode.Created)).Pago!;
        Assert.Equal(69.75m, await DisponibleAsync(ctx, pago.Id));

        var resultado = await LeerAsync<ResultadoDeRedondeoDePago>(
            await ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null), HttpStatusCode.OK);

        Assert.Equal((pago.Id, 69.75m, 0m), (resultado.IdPago, resultado.Redondeo, resultado.Disponible));
        Assert.Equal(0m, await DisponibleAsync(ctx, pago.Id));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));

        var otra = await ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null);
        Assert.Equal(HttpStatusCode.Conflict, otra.StatusCode);
        Assert.Equal("pago_sin_disponible", await CodigoAsync(otra));
    }

    [Fact]
    public async Task AjustarElRedondeoDeUnPagoSinProveedorODeMasQueLaToleranciaRespondeConflicto()
    {
        var ctx = await PrepararAsync(nameof(AjustarElRedondeoDeUnPagoSinProveedorODeMasQueLaToleranciaRespondeConflicto));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var conCredito = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total + 69.75m, false), HttpStatusCode.Created)).Pago!;
        await EstablecerToleranciaAsync(ctx, "10");

        var excedida = await ctx.Admin.PostAsync($"/api/pagos/{conCredito.Id}/ajuste-de-redondeo", null);
        Assert.Equal("redondeo_excede_tolerancia", await CodigoAsync(excedida));

        var sinProveedor = await LeerAsync<PagoConLineas>(
            await ctx.Admin.PostAsJsonAsync(
                "/api/pagos/administracion",
                new SolicitudDePagoDeAdministracionConLineas(
                    Ayer(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Otros, null, null, "Sin proveedor", null, null,
                    [new LineaDePago(ctx.IdEfectivo, 5m, null)])),
            HttpStatusCode.Created);
        var respuesta = await ctx.Admin.PostAsync($"/api/pagos/{sinProveedor.Id}/ajuste-de-redondeo", null);
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("pago_sin_proveedor", await CodigoAsync(respuesta));
        Assert.Empty(await RedondeosAsync(ctx));
    }

    // ---- compensaciones ----------------------------------------------------------------------------------------

    [Fact]
    public async Task AnularUnaCompraConRedondeoLoRevierteYElSaldoDelProveedorQuedaSoloConElCreditoDelPago()
    {
        var ctx = await PrepararAsync(nameof(AnularUnaCompraConRedondeoLoRevierteYElSaldoDelProveedorQuedaSoloConElCreditoDelPago));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total - 3.50m, cerrarEnCero: true), HttpStatusCode.Created)).Pago!;

        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/compras/{idCompra}/anular", null)).StatusCode);

        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(2, (await RedondeosAsync(ctx)).Count);
        Assert.Equal(-(total - 3.50m), await SaldoDelProveedorAsync(ctx));
        Assert.Equal(total - 3.50m, await DisponibleAsync(ctx, pago.Id));
    }

    [Fact]
    public async Task LaBajaDeUnPagoConRedondeoDelLadoDelPagoLoRevierteYLaCompraVuelveADeberElTotal()
    {
        var ctx = await PrepararAsync(nameof(LaBajaDeUnPagoConRedondeoDelLadoDelPagoLoRevierteYLaCompraVuelveADeberElTotal));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total + 69.75m, cerrarEnCero: true), HttpStatusCode.Created)).Pago!;

        var baja = await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{pago.Id}");
        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);

        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(total, await SaldoDelProveedorAsync(ctx));
    }

    [Fact]
    public async Task LaBajaDeUnPagoConRedondeoDelLadoDeLaCompraLoRevierteYLaCompraVuelveADeberElTotal()
    {
        var ctx = await PrepararAsync(nameof(LaBajaDeUnPagoConRedondeoDelLadoDeLaCompraLoRevierteYLaCompraVuelveADeberElTotal));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total - 3.50m, cerrarEnCero: true), HttpStatusCode.Created)).Pago!;

        Assert.Equal(HttpStatusCode.NoContent, (await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{pago.Id}")).StatusCode);

        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(total, await SaldoDelProveedorAsync(ctx));
    }

    [Fact]
    public async Task DesaplicarElPagoDeUnaCompraConRedondeoRevierteElRedondeoDeLaCompra()
    {
        var ctx = await PrepararAsync(nameof(DesaplicarElPagoDeUnaCompraConRedondeoRevierteElRedondeoDeLaCompra));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total - 3.50m, cerrarEnCero: true), HttpStatusCode.Created);
        var aplicacion = Assert.Single(resultado.Aplicaciones);
        var previsto = Assert.Single(
            (await ctx.Admin.GetFromJsonAsync<PagosAplicadosALaCompra>($"/api/compras/{idCompra}/pagos", OpcionesJson))!.Pagos);

        var desaplicar = await ctx.Admin.DeleteAsync($"/api/pagos/{resultado.Pago!.Id}/aplicaciones/{aplicacion.IdAplicacion}");
        Assert.Equal(HttpStatusCode.NoContent, desaplicar.StatusCode);

        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(total, previsto.SaldoTrasQuitarlo);
        Assert.Equal(3.50m, await SaldoDelProveedorAsync(ctx));
    }

    [Fact]
    public async Task EditarElImporteDeUnPagoConRedondeoDelLadoDelPagoLoRevierte()
    {
        var ctx = await PrepararAsync(nameof(EditarElImporteDeUnPagoConRedondeoDelLadoDelPagoLoRevierte));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total + 69.75m, cerrarEnCero: true), HttpStatusCode.Created)).Pago!;

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{pago.Id}",
            new SolicitudDeEdicionDePagoConLineas(
                CategoriaPago.Proveedor, ctx.IdProveedor, null, "Concepto editado", null, null,
                [new LineaDePago(ctx.IdEfectivo, total, null)]));
        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());

        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(0m, await DisponibleAsync(ctx, pago.Id));
        Assert.Equal(0m, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));
    }

    [Fact]
    public async Task SacarDeLaCuentaDelProveedorUnPagoConRedondeoLoRevierte()
    {
        var ctx = await PrepararAsync(nameof(SacarDeLaCuentaDelProveedorUnPagoConRedondeoLoRevierte));
        var suelto = await LeerAsync<PagoConLineas>(
            await ctx.Admin.PostAsJsonAsync(
                "/api/pagos/administracion",
                new SolicitudDePagoDeAdministracionConLineas(
                    Ayer(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Proveedor, ctx.IdProveedor, null,
                    "A cuenta", null, null, [new LineaDePago(ctx.IdEfectivo, 50m, null)])),
            HttpStatusCode.Created);
        await LeerAsync<ResultadoDeRedondeoDePago>(
            await ctx.Admin.PostAsync($"/api/pagos/{suelto.Id}/ajuste-de-redondeo", null), HttpStatusCode.OK);
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{suelto.Id}",
            new SolicitudDeEdicionDePagoConLineas(
                CategoriaPago.Otros, null, null, "Ya no es del proveedor", null, null,
                [new LineaDePago(ctx.IdEfectivo, 50m, null)]));
        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());

        Assert.Equal(0m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(0m, await SaldoDelProveedorAsync(ctx));
    }

    [Fact]
    public async Task EditarElConceptoDeUnPagoConRedondeoNoLoRevierte()
    {
        var ctx = await PrepararAsync(nameof(EditarElConceptoDeUnPagoConRedondeoNoLoRevierte));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = (await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarAsync(ctx, idCompra, total + 69.75m, cerrarEnCero: true), HttpStatusCode.Created)).Pago!;

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{pago.Id}",
            new SolicitudDeEdicionDePagoConLineas(
                CategoriaPago.Proveedor, ctx.IdProveedor, null, "Solo el concepto", null, null,
                [new LineaDePago(ctx.IdEfectivo, total + 69.75m, null)]));
        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());

        Assert.Equal(69.75m, (await RedondeosAsync(ctx)).Sum(m => m.Importe));
        Assert.Equal(0m, await DisponibleAsync(ctx, pago.Id));
    }

    // ---- ajuste de un pago y conciliación de tesorería ----------------------------------------------------------

    private async Task SembrarMarcaAsync(Contexto ctx, DateTimeOffset hasta)
    {
        await using var db = Db(ctx);
        var idAdmin = await db.Usuarios.Select(u => u.Id).FirstAsync();
        db.ConciliacionesTesoreria.Add(new ConciliacionTesoreria
        {
            IdTenant = ctx.IdTenant, IdEmpresa = ctx.IdEmpresa, Hasta = hasta, IdUsuario = idAdmin, CreadoEl = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync();
    }

    private async Task<DateTimeOffset> FechaDelPagoAsync(Contexto ctx, int idPago)
    {
        await using var db = Db(ctx);
        return await db.Pagos.Where(p => p.Id == idPago).Select(p => p.Fecha).SingleAsync();
    }

    private async Task<int> AuditoriasDeRedondeoDelPagoAsync(Contexto ctx, int idPago)
    {
        await using var db = Db(ctx);
        return await db.Auditoria.CountAsync(a => a.Accion == AccionAuditada.PagoRedondeo.Accion && a.IdEntidad == idPago);
    }

    /// <summary>Cláusula bajo prueba: la guarda de conciliación del ajuste de un pago, con límite inclusivo (la marca igual a la
    /// fecha del pago congela; un milisegundo menos, no).</summary>
    [Theory]
    [InlineData(0, true)]
    [InlineData(-1, false)]
    public async Task AjustarElRedondeoDeUnPagoConciliadoEsConflictoYNoEscribeNada(int milisegundosDeLaMarca, bool conciliado)
    {
        var ctx = await PrepararAsync(
            nameof(AjustarElRedondeoDeUnPagoConciliadoEsConflictoYNoEscribeNada) + (conciliado ? "Si" : "No"));
        var pago = await AltaDePagoAAplicarAsync(ctx, 50m);
        await SembrarMarcaAsync(ctx, (await FechaDelPagoAsync(ctx, pago.Id)).AddMilliseconds(milisegundosDeLaMarca));

        var respuesta = await ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null);

        if (conciliado)
        {
            Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
            Assert.Equal("periodo_conciliado", await CodigoAsync(respuesta));
            Assert.Empty(await RedondeosAsync(ctx));
            Assert.Equal(0, await AuditoriasDeRedondeoDelPagoAsync(ctx, pago.Id));
            Assert.Equal(50m, await DisponibleAsync(ctx, pago.Id));
            Assert.Equal(-50m, await SaldoDelProveedorAsync(ctx));
            return;
        }

        var resultado = await LeerAsync<ResultadoDeRedondeoDePago>(respuesta, HttpStatusCode.OK);
        Assert.Equal((50m, 0m), (resultado.Redondeo, resultado.Disponible));
        Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal(1, await AuditoriasDeRedondeoDelPagoAsync(ctx, pago.Id));
    }

    /// <summary>Observa en <c>pg_locks</c> al pedido que espera el lock compartido de la marca. La clave <c>bigint</c> se ve con su
    /// mitad alta en <c>classid</c> y la baja en <c>objid</c>, ambas sin signo.</summary>
    private async Task EsperarAlQueAguardaLaMarcaAsync(Contexto ctx)
    {
        var clave = GuardaDeConciliacion.ClaveDe(ctx.IdTenant, ctx.IdEmpresa);
        await using var poll = await fixture.AbrirConexionCrudaAsync("plataforma", null);

        await ApoyoDeFamilias.EsperarAsync(
            async () => (await ApoyoDeFamilias.CandadosAdvisoryAsync(
                poll,
                "NOT granted AND mode = 'ShareLock' AND objsubid = 1 AND classid::bigint = $1 AND objid::bigint = $2",
                (long)unchecked((uint)(clave >> 32)), (long)unchecked((uint)clave))).SingleOrDefault(),
            "Ningún pedido quedó esperando el lock de la marca de conciliación.");
    }

    [Fact]
    public async Task AjustarElRedondeoDeUnPagoConciliadoYPasadoDeToleranciaRespondePeriodoConciliado()
    {
        var ctx = await PrepararAsync(nameof(AjustarElRedondeoDeUnPagoConciliadoYPasadoDeToleranciaRespondePeriodoConciliado));
        var pago = await AltaDePagoAAplicarAsync(ctx, 600m);
        await SembrarMarcaAsync(ctx, DateTimeOffset.UtcNow.AddDays(1));

        var respuesta = await ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null);

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("periodo_conciliado", await CodigoAsync(respuesta));
        Assert.Empty(await RedondeosAsync(ctx));
    }

    [Fact]
    public async Task AjustarElRedondeoDeUnPagoInexistenteEs404AunConLaEmpresaConciliada()
    {
        var ctx = await PrepararAsync(nameof(AjustarElRedondeoDeUnPagoInexistenteEs404AunConLaEmpresaConciliada));
        await SembrarMarcaAsync(ctx, DateTimeOffset.UtcNow.AddDays(1));

        var respuesta = await ctx.Admin.PostAsync("/api/pagos/999999999/ajuste-de-redondeo", null);

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>Cláusulas bajo prueba: el lock compartido de la marca es el PRIMER lock (mientras espera al escritor de la marca,
    /// la fila del pago sigue libre) y la marca se lee después de obtenerlo (una creada durante la espera frena el ajuste).</summary>
    [Fact]
    public async Task ElAjusteDeUnPagoEsperaLaMarcaSinRetenerElPagoYLaVeAlContinuar()
    {
        var ctx = await PrepararAsync(nameof(ElAjusteDeUnPagoEsperaLaMarcaSinRetenerElPagoYLaVeAlContinuar));
        var pago = await AltaDePagoAAplicarAsync(ctx, 50m);
        Task<HttpResponseMessage> ajuste;

        await using (var conexion = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant))
        await using (var transaccion = await conexion.BeginTransactionAsync())
        {
            await ApoyoDeFamilias.EjecutarAsync(
                conexion, transaccion, "SELECT pg_advisory_xact_lock($1)", GuardaDeConciliacion.ClaveDe(ctx.IdTenant, ctx.IdEmpresa));

            ajuste = ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null);
            await EsperarAlQueAguardaLaMarcaAsync(ctx);

            await using (var fila = new NpgsqlCommand(
                "SELECT 1 FROM pagos WHERE id_pago = $1 FOR UPDATE NOWAIT", conexion, transaccion))
            {
                fila.Parameters.Add(new NpgsqlParameter { Value = pago.Id });
                Assert.Equal(1, await fila.ExecuteScalarAsync());
            }

            await SembrarMarcaAsync(ctx, DateTimeOffset.UtcNow.AddDays(1));
            await transaccion.RollbackAsync();
        }

        var respuesta = await ajuste;
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("periodo_conciliado", await CodigoAsync(respuesta));
        Assert.Empty(await RedondeosAsync(ctx));
    }

    // ---- pagar una compra con pagos existentes conciliados ------------------------------------------------------

    private static async Task<PagoRegistrado> AltaDePagoFechadoAsync(Contexto ctx, decimal importe, DateOnly fecha)
    {
        var solicitud = PagoDeUnMedio.Administracion(
            fecha, ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Proveedor, ctx.IdProveedor, null,
            "Pago a cuenta", null, ctx.IdEfectivo, null, importe, null);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);
        return await LeerAsync<PagoRegistrado>(respuesta, HttpStatusCode.Created);
    }

    private async Task AssertNadaEscritoAsync(Contexto ctx, int idCompra, decimal total, params (int IdPago, decimal Importe)[] pagos)
    {
        Assert.Equal(total, await SaldoPendienteAsync(ctx, idCompra));
        Assert.Empty(await RedondeosAsync(ctx));
        await using var db = Db(ctx);
        foreach (var (idPago, importe) in pagos)
        {
            Assert.Equal(importe, await DisponibleAsync(ctx, idPago));
            Assert.Empty(await db.AplicacionesPago.Where(a => a.IdPago == idPago).ToListAsync());
            Assert.Equal(0, await db.Auditoria.CountAsync(
                a => (a.Accion == AccionAuditada.PagoAplicacion.Accion || a.Accion == AccionAuditada.PagoRedondeo.Accion)
                    && a.IdEntidad == idPago));
        }
    }

    /// <summary>Cláusula bajo prueba: el pago existente que absorbe el exceso no puede ser de un periodo conciliado, con límite
    /// inclusivo. El primer pago (libre) ya se aplicó dentro de la transacción cuando salta la guarda: tampoco queda.</summary>
    [Theory]
    [InlineData(0, true)]
    [InlineData(-1, false)]
    public async Task PagarUnaCompraNoRedondeaUnPagoExistenteConciliado(int milisegundosDeLaMarca, bool conciliado)
    {
        var ctx = await PrepararAsync(nameof(PagarUnaCompraNoRedondeaUnPagoExistenteConciliado) + (conciliado ? "Si" : "No"));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var libre = await AltaDePagoFechadoAsync(ctx, 600m, Ayer());
        var viejo = await AltaDePagoFechadoAsync(ctx, total - 500m, Ayer().AddDays(-2));
        await SembrarMarcaAsync(ctx, (await FechaDelPagoAsync(ctx, viejo.Id)).AddMilliseconds(milisegundosDeLaMarca));

        var respuesta = await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (libre.Id, 600m), (viejo.Id, total - 500m));

        if (conciliado)
        {
            Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
            Assert.Equal("periodo_conciliado", await CodigoAsync(respuesta));
            await AssertNadaEscritoAsync(ctx, idCompra, total, (libre.Id, 600m), (viejo.Id, total - 500m));
            return;
        }

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(respuesta, HttpStatusCode.OK);
        Assert.Equal((-100m, 0m), (resultado.Redondeo, resultado.SaldoPendiente));
        var redondeo = Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal((100m, (int?)viejo.Id), (redondeo.Importe, redondeo.IdPago));
    }

    [Fact]
    public async Task PagarUnaCompraAplicaUnPagoConciliadoQueNoAbsorbeAunqueOtroPagoLibreSiAbsorba()
    {
        var ctx = await PrepararAsync(nameof(PagarUnaCompraAplicaUnPagoConciliadoQueNoAbsorbeAunqueOtroPagoLibreSiAbsorba));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var viejo = await AltaDePagoFechadoAsync(ctx, 600m, Ayer().AddDays(-2));
        var libre = await AltaDePagoFechadoAsync(ctx, total - 500m, Ayer());
        await SembrarMarcaAsync(ctx, await FechaDelPagoAsync(ctx, viejo.Id));

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (viejo.Id, 600m), (libre.Id, total - 500m)), HttpStatusCode.OK);

        Assert.Equal(0m, resultado.SaldoPendiente);
        Assert.Equal(600m, resultado.Aplicaciones.Single(a => a.IdPago == viejo.Id).Importe);
        Assert.Equal(libre.Id, Assert.Single(await RedondeosAsync(ctx)).IdPago);
    }

    [Fact]
    public async Task PagarUnaCompraPerdonandoSuSaldoAplicaUnPagoConciliado()
    {
        var ctx = await PrepararAsync(nameof(PagarUnaCompraPerdonandoSuSaldoAplicaUnPagoConciliado));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var viejo = await AltaDePagoFechadoAsync(ctx, total - 100m, Ayer());
        await SembrarMarcaAsync(ctx, DateTimeOffset.UtcNow.AddDays(1));

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (viejo.Id, total - 100m)), HttpStatusCode.OK);

        Assert.Equal((100m, 0m), (resultado.Redondeo, resultado.SaldoPendiente));
        var redondeo = Assert.Single(await RedondeosAsync(ctx));
        Assert.Equal(((int?)idCompra, (int?)null), (redondeo.IdComprobanteCompra, redondeo.IdPago));
    }

    /// <summary>Cláusula bajo prueba: la guarda mira los pagos que reciben redondeo, no los que ceden: uno sin proveedor que cede
    /// todo queda intacto.</summary>
    [Fact]
    public async Task PagarUnaCompraNoFrenaPorUnPagoSinProveedorConciliadoQueCedeTodo()
    {
        var ctx = await PrepararAsync(nameof(PagarUnaCompraNoFrenaPorUnPagoSinProveedorConciliadoQueCedeTodo));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var primero = await AltaDePagoAAplicarAsync(ctx, total);
        var sinProveedor = await AltaDePagoSinProveedorAsync(ctx, 100m);
        await SembrarMarcaAsync(ctx, DateTimeOffset.UtcNow.AddDays(1));

        var resultado = await LeerAsync<ResultadoDePagoDeCompraConLineas>(
            await PagarSoloConAplicacionesAsync(ctx, idCompra, true, (primero.Id, total), (sinProveedor.Id, 100m)),
            HttpStatusCode.OK);

        Assert.Equal(0m, resultado.SaldoPendiente);
        Assert.Empty(await RedondeosAsync(ctx));
    }

    /// <summary>Cláusulas bajo prueba: al cerrar en cero con pagos existentes, el lock compartido de la marca va antes que los de
    /// la compra y el pago, y la marca se lee después de obtenerlo.</summary>
    [Fact]
    public async Task PagarUnaCompraCerrandoEnCeroEsperaLaMarcaSinRetenerLaCompraNiElPago()
    {
        var ctx = await PrepararAsync(nameof(PagarUnaCompraCerrandoEnCeroEsperaLaMarcaSinRetenerLaCompraNiElPago));
        var (idCompra, total) = await CrearYConfirmarCompraAsync(ctx);
        var pago = await AltaDePagoAAplicarAsync(ctx, total + 100m);
        Task<HttpResponseMessage> pedido;

        await using (var conexion = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant))
        await using (var transaccion = await conexion.BeginTransactionAsync())
        {
            await ApoyoDeFamilias.EjecutarAsync(
                conexion, transaccion, "SELECT pg_advisory_xact_lock($1)", GuardaDeConciliacion.ClaveDe(ctx.IdTenant, ctx.IdEmpresa));

            pedido = PagarSoloConAplicacionesAsync(ctx, idCompra, true, (pago.Id, total + 100m));
            await EsperarAlQueAguardaLaMarcaAsync(ctx);

            foreach (var (sql, id) in new[]
            {
                ("SELECT 1 FROM comprobantes_compra WHERE id_comprobante_compra = $1 FOR UPDATE NOWAIT", idCompra),
                ("SELECT 1 FROM pagos WHERE id_pago = $1 FOR UPDATE NOWAIT", pago.Id)
            })
            {
                await using var fila = new NpgsqlCommand(sql, conexion, transaccion);
                fila.Parameters.Add(new NpgsqlParameter { Value = id });
                Assert.Equal(1, await fila.ExecuteScalarAsync());
            }

            await SembrarMarcaAsync(ctx, DateTimeOffset.UtcNow.AddDays(1));
            await transaccion.RollbackAsync();
        }

        var respuesta = await pedido;
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("periodo_conciliado", await CodigoAsync(respuesta));
        await AssertNadaEscritoAsync(ctx, idCompra, total, (pago.Id, total + 100m));
    }
}
