using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Organizacion;
using Ways.Application.Reportes;
using Ways.Application.Usuarios;
using Ways.Application.Ventas;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Organizacion;
using Ways.Domain.Precios;
using Ways.Domain.Usuarios;
using Ways.Domain.Ventas;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;
using ComprobanteEmitidoDto = Ways.Application.Ventas.ComprobanteEmitido;

namespace Ways.IntegrationTests;

/// <summary>
/// Piso de venta: ninguna línea se cobra por debajo de <c>costo nominal × (1 + margen %)</c> (parámetro
/// <c>margen_minimo_costo_porcentaje</c>, default 10), sea cual sea la lista, oferta, combo o ajuste manual. El servidor sube
/// el total de la línea y graba la diferencia en <c>items_comprobante_venta.ajuste_por_piso</c>; una venta offline graba el
/// piso que cobró el dispositivo. Mismo trámite de siembra que <c>VentaConEnvioTests</c> (no se comparte helper entre archivos).
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class VentaConPisoDeCostoTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordCajero = "una-contraseña-de-cajero";
    private const string CookieDispositivo = "ways.dispositivo";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, int IdTurno, HttpClient Cliente, int IdMedioEfectivo,
        int IdArea, int IdListaPrecio, int IdAlicuotaDe10Y5, int IdAlicuotaDe21);

    // ---- siembra ---------------------------------------------------------------------------

    private async Task<(int IdTenant, int IdEmpresa, int IdPuntoVenta, int IdUsuarioAdmin, HttpClient Admin)> AprovisionarAsync(
        string nombre, ModoPuntoVenta modo)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var alta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants", new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, modo));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var resultado = (await alta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        return (resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, resultado.IdUsuarioAdmin, admin);
    }

    private async Task<(int IdTurno, int IdMedioEfectivo, int IdArea, int IdListaPrecio, int IdAlicuotaDe10Y5, int IdAlicuotaDe21)>
        SembrarBaseAsync(int idTenant, int idPuntoVenta, int idEmpleadoApertura)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        var ahora = DateTimeOffset.UtcNow;
        var turno = new TurnoCaja
        {
            IdTenant = idTenant,
            IdPuntoVenta = idPuntoVenta,
            IdEmpleadoApertura = idEmpleadoApertura,
            FechaApertura = ahora,
            FondoInicial = 0m,
            Estado = EstadoTurno.Abierto,
            CreatedAt = ahora,
            UpdatedAt = ahora
        };
        db.TurnosCaja.Add(turno);

        var area = new Area
        {
            IdTenant = idTenant, Nombre = $"Ventas-{Guid.NewGuid():N}", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idMedioEfectivo = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var idListaGeneral = await db.ListasPrecio.Where(l => l.EsDefault).Select(l => l.Id).FirstAsync();
        var idAlicuotaDe10Y5 = await db.AlicuotasIva.Where(a => a.CodigoAfip == 4).Select(a => a.Id).SingleAsync();
        var idAlicuotaDe21 = await db.AlicuotasIva.Where(a => a.CodigoAfip == 5).Select(a => a.Id).SingleAsync();

        return (turno.Id, idMedioEfectivo, area.Id, idListaGeneral, idAlicuotaDe10Y5, idAlicuotaDe21);
    }

    private async Task<Contexto> PrepararOnlineAsync(string nombre)
    {
        var (idTenant, idEmpresa, idPuntoVenta, idUsuarioAdmin, admin) = await AprovisionarAsync(nombre, ModoPuntoVenta.Web);
        var (idTurno, idMedio, idArea, idLista, idAlicuota105, idAlicuota21) =
            await SembrarBaseAsync(idTenant, idPuntoVenta, idUsuarioAdmin);
        return new Contexto(idTenant, idEmpresa, idPuntoVenta, idTurno, admin, idMedio, idArea, idLista, idAlicuota105, idAlicuota21);
    }

    /// <summary>Tenant en modo Escritorio: vende un cajero de dispositivo, con un bloque de numeración ya reservado.</summary>
    private async Task<Contexto> PrepararOfflineAsync(string nombre)
    {
        var (idTenant, idEmpresa, idPuntoVenta, idUsuarioAdmin, admin) =
            await AprovisionarAsync(nombre, ModoPuntoVenta.Escritorio);
        var (idTurno, idMedio, idArea, idLista, idAlicuota105, idAlicuota21) =
            await SembrarBaseAsync(idTenant, idPuntoVenta, idUsuarioAdmin);

        var alta = await admin.PostAsJsonAsync(
            "/api/dispositivos", new Ways.Application.Dispositivos.AltaDispositivo(idPuntoVenta, $"Caja {nombre}"));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var prefijo = $"{CookieDispositivo}=";
        var setCookie = Assert.Single(
            alta.Headers.GetValues("Set-Cookie"), v => v.StartsWith(prefijo, StringComparison.Ordinal));
        var valorCookie = setCookie[prefijo.Length..];
        var cookieDispositivo = valorCookie[..valorCookie.IndexOf(';')];
        admin.Dispose();

        var hasheador = new HasheadorPbkdf2();
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Usuarios.Add(new Usuario
            {
                IdTenant = idTenant,
                NombreUsuario = "cajero",
                Mail = $"cajero-{idTenant}@ways.test",
                RolId = (int)RolConocido.Vendedor,
                PasswordHash = hasheador.Hashear(PasswordCajero),
                PasswordAlgoritmo = hasheador.Algoritmo,
                PasswordActualizadoEl = ahora,
                CreatedAt = ahora,
                UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        var cajero = fixture.CreateClient();
        using var solicitud = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login-dispositivo")
        {
            Content = JsonContent.Create(new SolicitudDeLoginDeDispositivo("cajero", PasswordCajero))
        };
        solicitud.Headers.Add("Cookie", $"{CookieDispositivo}={cookieDispositivo}");
        Assert.Equal(HttpStatusCode.OK, (await cajero.SendAsync(solicitud)).StatusCode);

        var reserva = await cajero.PostAsJsonAsync(
            "/api/ventas/reservas-numeracion", new SolicitudDeReservaDeNumeracion(idPuntoVenta, "TX", 10));
        Assert.Equal(HttpStatusCode.OK, reserva.StatusCode);

        return new Contexto(idTenant, idEmpresa, idPuntoVenta, idTurno, cajero, idMedio, idArea, idLista, idAlicuota105, idAlicuota21);
    }

    /// <summary>Artículo a <paramref name="precio"/> de lista HOY y con <paramref name="costo"/> nominal (null = sin costo).</summary>
    private async Task<int> SembrarArticuloAsync(Contexto ctx, decimal precio, decimal? costo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;

        var articulo = new Articulo
        {
            IdTenant = ctx.IdTenant,
            CodigoInterno = $"art-{Guid.NewGuid():N}",
            Nombre = "Pancho",
            IdArea = ctx.IdArea,
            IdAlicuotaIva = ctx.IdAlicuotaDe10Y5,
            UnidadVenta = UnidadVenta.Unidad,
            EsProducto = false,
            CostoNominal = costo,
            CreatedAt = ahora,
            UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        db.Precios.Add(new Precio
        {
            IdTenant = ctx.IdTenant,
            IdArticulo = articulo.Id,
            IdListaPrecio = ctx.IdListaPrecio,
            Monto = precio,
            VigenteDesde = ahora.AddDays(-1),
            VigenteHasta = null,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });
        await db.SaveChangesAsync();

        return articulo.Id;
    }

    private async Task SembrarMargenAsync(Contexto ctx, string valor, int? idPuntoVenta = null)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        db.Parametros.Add(new Parametro
        {
            IdTenant = ctx.IdTenant,
            IdEmpresa = ctx.IdEmpresa,
            IdPuntoVenta = idPuntoVenta,
            Clave = "margen_minimo_costo_porcentaje",
            Valor = valor,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });
        await db.SaveChangesAsync();
    }

    private static SolicitudDeVenta Venta(Contexto ctx, decimal pagado, long? numero, params LineaDeVenta[] lineas) =>
        new(ctx.IdPuntoVenta, null, "TX", null, lineas,
            [new PagoDeVenta(ctx.IdMedioEfectivo, pagado, null, 0m)], null, null, NumeroPreasignado: numero);

    private static async Task<ComprobanteEmitidoDto> EmitirOkAsync(HttpClient cliente, SolicitudDeVenta solicitud)
    {
        var respuesta = await cliente.PostAsJsonAsync("/api/ventas", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<ComprobanteEmitidoDto>(cuerpo, OpcionesJson)!;
    }

    private static async Task<string> CodigoDeRechazoAsync(HttpClient cliente, SolicitudDeVenta solicitud)
    {
        var respuesta = await cliente.PostAsJsonAsync("/api/ventas", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.BadRequest, cuerpo);
        return (await respuesta.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString()!;
    }

    private async Task<List<ItemComprobanteVenta>> LeerItemsAsync(int idTenant, int idComprobante)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        return await db.ItemsComprobanteVenta.AsNoTracking()
            .Where(i => i.IdComprobanteVenta == idComprobante).OrderBy(i => i.Orden).ToListAsync();
    }

    private async Task<ComprobanteVenta> LeerEncabezadoAsync(int idTenant, int idComprobante)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        return await db.ComprobantesVenta.AsNoTracking().SingleAsync(c => c.Id == idComprobante);
    }

    // ---- venta online --------------------------------------------------------------------------

    /// <summary>Pancho de costo 2500 a 3000 con -99 % manual: la línea valdría 30, el piso con el margen por defecto (10 %)
    /// es 2750 y esa es la venta; la diferencia queda en la columna.</summary>
    [Fact]
    public async Task UnaLineaBajoElPisoSeCobraAlPisoConElMargenPorDefectoYGrabaLaDiferencia()
    {
        var ctx = await PrepararOnlineAsync(nameof(UnaLineaBajoElPisoSeCobraAlPisoConElMargenPorDefectoYGrabaLaDiferencia));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var emitido = await EmitirOkAsync(
            ctx.Cliente, Venta(ctx, 2750m, null, new LineaDeVenta(idArticulo, 1m, null, AjusteManualPorcentaje: -99m)));

        Assert.Equal(2750m, emitido.Total);
        Assert.Equal(2750m, emitido.Items[0].Total);
        var item = Assert.Single(await LeerItemsAsync(ctx.IdTenant, emitido.Id));
        Assert.Equal(2750m, item.Total);
        Assert.Equal(-2970m, item.AjusteManual);
        Assert.Equal(2720m, item.AjustePorPiso);

        // El encabezado cierra: subtotal − descuento_total − descuento_manual_total + recargo_manual_total + ajuste_por_piso_total = total.
        var encabezado = await LeerEncabezadoAsync(ctx.IdTenant, emitido.Id);
        Assert.Equal(2720m, encabezado.AjustePorPisoTotal);
        Assert.Equal(2720m, emitido.AjustePorPisoTotal);
        Assert.Equal(
            encabezado.Total,
            encabezado.Subtotal - encabezado.DescuentoTotal - encabezado.DescuentoManualTotal + encabezado.RecargoManualTotal
                + encabezado.AjustePorPisoTotal);
    }

    /// <summary>Un pago que no alcanza al piso sigue rechazándose: el total ya es el del piso.</summary>
    [Fact]
    public async Task UnPagoPorDebajoDelPisoSeRechaza()
    {
        var ctx = await PrepararOnlineAsync(nameof(UnPagoPorDebajoDelPisoSeRechaza));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var respuesta = await ctx.Cliente.PostAsJsonAsync(
            "/api/ventas", Venta(ctx, 30m, null, new LineaDeVenta(idArticulo, 1m, null, AjusteManualPorcentaje: -99m)));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
    }

    /// <summary>El margen de la empresa gana al default y el del punto de venta gana al de la empresa.</summary>
    [Fact]
    public async Task ElMargenDelPuntoDeVentaGanaAlDeLaEmpresaYEsteAlDefault()
    {
        var ctx = await PrepararOnlineAsync(nameof(ElMargenDelPuntoDeVentaGanaAlDeLaEmpresaYEsteAlDefault));
        var idArticulo = await SembrarArticuloAsync(ctx, 4000m, costo: 2500m);
        await SembrarMargenAsync(ctx, "20");

        var conEmpresa = await EmitirOkAsync(
            ctx.Cliente, Venta(ctx, 3000m, null, new LineaDeVenta(idArticulo, 1m, null, AjusteManualPorcentaje: -99m)));
        Assert.Equal(3000m, conEmpresa.Total);

        await SembrarMargenAsync(ctx, "40", ctx.IdPuntoVenta);
        var conPuntoDeVenta = await EmitirOkAsync(
            ctx.Cliente, Venta(ctx, 3500m, null, new LineaDeVenta(idArticulo, 1m, null, AjusteManualPorcentaje: -99m)));
        Assert.Equal(3500m, conPuntoDeVenta.Total);
    }

    [Fact]
    public async Task SinCostoNoHayPisoYLaLineaSeCobraPorLoQueDa()
    {
        var ctx = await PrepararOnlineAsync(nameof(SinCostoNoHayPisoYLaLineaSeCobraPorLoQueDa));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: null);

        var emitido = await EmitirOkAsync(
            ctx.Cliente, Venta(ctx, 30m, null, new LineaDeVenta(idArticulo, 1m, null, AjusteManualPorcentaje: -99m)));

        Assert.Equal(30m, emitido.Total);
        Assert.Equal(0m, Assert.Single(await LeerItemsAsync(ctx.IdTenant, emitido.Id)).AjustePorPiso);
    }

    [Fact]
    public async Task UnaLineaPorEncimaDelPisoNoCambiaYSuAjustePorPisoEsCero()
    {
        var ctx = await PrepararOnlineAsync(nameof(UnaLineaPorEncimaDelPisoNoCambiaYSuAjustePorPisoEsCero));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var emitido = await EmitirOkAsync(ctx.Cliente, Venta(ctx, 3000m, null, new LineaDeVenta(idArticulo, 1m, null)));

        Assert.Equal(3000m, emitido.Total);
        Assert.Equal(0m, Assert.Single(await LeerItemsAsync(ctx.IdTenant, emitido.Id)).AjustePorPiso);
    }

    [Fact]
    public async Task UnaVentaOnlineNoAdmiteElAjustePorPisoDelDispositivo()
    {
        var ctx = await PrepararOnlineAsync(nameof(UnaVentaOnlineNoAdmiteElAjustePorPisoDelDispositivo));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var codigo = await CodigoDeRechazoAsync(
            ctx.Cliente, Venta(ctx, 3000m, null, new LineaDeVenta(idArticulo, 1m, null, AjustePorPiso: 10m)));

        Assert.Equal("precio_offline_incompleto", codigo);
    }

    // ---- venta offline -------------------------------------------------------------------------

    /// <summary>El dispositivo cobró 30 + 2720 de piso = 2750: el servidor graba tal cual, sin recalcular con el costo de hoy.</summary>
    [Fact]
    public async Task UnaVentaOfflineGrabaElPisoQueCobroElDispositivo()
    {
        var ctx = await PrepararOfflineAsync(nameof(UnaVentaOfflineGrabaElPisoQueCobroElDispositivo));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var emitido = await EmitirOkAsync(
            ctx.Cliente,
            Venta(ctx, 2750m, 1L, new LineaDeVenta(idArticulo, 1m, null, PrecioUnitario: 3000m, DescuentoUnitario: 0m,
                AjusteManualPorcentaje: -99m, AjustePorPiso: 2720m)));

        Assert.Equal(2750m, emitido.Total);
        var item = Assert.Single(await LeerItemsAsync(ctx.IdTenant, emitido.Id));
        Assert.Equal(2720m, item.AjustePorPiso);
        Assert.False(emitido.Items[0].PrecioDiscrepante);
    }

    /// <summary>Un dispositivo que no informa el piso (paquete anterior) cobró sin él y no se le inventa uno.</summary>
    [Fact]
    public async Task UnaVentaOfflineSinAjustePorPisoNoLoInventa()
    {
        var ctx = await PrepararOfflineAsync(nameof(UnaVentaOfflineSinAjustePorPisoNoLoInventa));
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var emitido = await EmitirOkAsync(
            ctx.Cliente,
            Venta(ctx, 30m, 1L, new LineaDeVenta(idArticulo, 1m, null, PrecioUnitario: 3000m, DescuentoUnitario: 0m,
                AjusteManualPorcentaje: -99m)));

        Assert.Equal(30m, emitido.Total);
        Assert.Equal(0m, Assert.Single(await LeerItemsAsync(ctx.IdTenant, emitido.Id)).AjustePorPiso);
    }

    [Theory]
    [InlineData("-1")]
    [InlineData("1.005")]
    [InlineData("10.5")]
    public async Task UnAjustePorPisoOfflineInvalidoSeRechaza(string ajuste)
    {
        var ctx = await PrepararOfflineAsync(nameof(UnAjustePorPisoOfflineInvalidoSeRechaza) + ajuste);
        var idArticulo = await SembrarArticuloAsync(ctx, 3000m, costo: 2500m);

        var codigo = await CodigoDeRechazoAsync(
            ctx.Cliente,
            Venta(ctx, 3000m, 1L, new LineaDeVenta(idArticulo, 1m, null, PrecioUnitario: 3000m, DescuentoUnitario: 0m,
                AjustePorPiso: decimal.Parse(ajuste, System.Globalization.CultureInfo.InvariantCulture))));

        Assert.Equal("precio_offline_invalido", codigo);
    }
}
