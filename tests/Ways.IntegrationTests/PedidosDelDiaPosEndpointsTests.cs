using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Compras;
using Ways.Application.Dispositivos;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>GET /api/pos/pedidos-del-dia</c> contra Postgres real: el cajero (Vendedor) de un dispositivo ve los proveedores del
/// día con la orden a costo final, mientras el detalle de la orden sigue ocultándole los importes. Mismo trámite de siembra
/// que <c>InstantaneaDePosEndpointsTests</c>: no se comparte helper entre archivos (convención del repo).
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PedidosDelDiaPosEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordCajero = "una-contraseña-de-cajero";
    private const string CookieDispositivo = "ways.dispositivo";
    private const string Ruta = "/api/pos/pedidos-del-dia";

    private static readonly DateOnly Lunes = new(2026, 12, 7);

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    private sealed record Semilla(
        HttpClient Admin, int IdTenant, int IdPuntoVenta, int IdBebidas, int IdLacteos, int IdOrden, long? NumeroDeOrden,
        int IdArticuloConCodigoDeProveedor, int IdArticuloSinCodigoDeProveedor, string CodigoInternoSinProveedor);

    private async Task<(HttpClient Admin, int IdTenant, int IdPuntoVenta)> AprovisionarComoAdminAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(
            nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Escritorio);
        var alta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var resultado = (await alta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        return (admin, resultado.IdTenant, resultado.IdPuntoVenta);
    }

    private static string ExtraerCookieDeDispositivo(HttpResponseMessage respuesta)
    {
        var prefijo = $"{CookieDispositivo}=";
        var setCookie = Assert.Single(
            respuesta.Headers.GetValues("Set-Cookie"),
            v => v.StartsWith(prefijo, StringComparison.Ordinal));
        var valor = setCookie[prefijo.Length..];
        return valor[..valor.IndexOf(';')];
    }

    private async Task SembrarVendedorAsync(int idTenant, string sufijo)
    {
        var hasheador = new HasheadorPbkdf2();
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        db.Usuarios.Add(new Usuario
        {
            IdTenant = idTenant,
            NombreUsuario = $"cajero-{sufijo}",
            Mail = $"cajero-{sufijo}-{idTenant}@ways.test",
            RolId = (int)RolConocido.Vendedor,
            PasswordHash = hasheador.Hashear(PasswordCajero),
            PasswordAlgoritmo = hasheador.Algoritmo,
            PasswordActualizadoEl = ahora,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });
        await db.SaveChangesAsync();
    }

    private async Task<HttpClient> LoguearComoCajeroDeDispositivoAsync(
        HttpClient admin, int idTenant, int idPuntoVenta, string sufijo)
    {
        var alta = await admin.PostAsJsonAsync("/api/dispositivos", new AltaDispositivo(idPuntoVenta, $"Caja {sufijo}"));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var cookieDispositivo = ExtraerCookieDeDispositivo(alta);
        await SembrarVendedorAsync(idTenant, sufijo);

        var cajero = fixture.CreateClient();
        using var solicitud = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login-dispositivo")
        {
            Content = JsonContent.Create(new SolicitudDeLoginDeDispositivo($"cajero-{sufijo}", PasswordCajero))
        };
        solicitud.Headers.Add("Cookie", $"{CookieDispositivo}={cookieDispositivo}");
        var login = await cajero.SendAsync(solicitud);
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        return cajero;
    }

    private async Task<HttpClient> LoguearVendedorSinDispositivoAsync(int idTenant, string sufijo)
    {
        await SembrarVendedorAsync(idTenant, sufijo);
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin($"cajero-{sufijo}-{idTenant}@ways.test", PasswordCajero));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    /// <summary>Un proveedor que pide los lunes y recibe los martes (Bebidas) y otro que pide los lunes y recibe los
    /// miércoles (Lacteos, sin orden); la orden de Bebidas tiene tres líneas de importes distintos.</summary>
    private async Task<Semilla> SembrarAsync(string nombre)
    {
        var (admin, idTenant, idPuntoVenta) = await AprovisionarComoAdminAsync(nombre);
        var momento = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

        int idBebidas;
        int idLacteos;
        int idArticuloA;
        int idArticuloB;
        const string codigoInternoB = "ART-B-INT";
        int idAlicuota;

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var idCondicionFiscal = await db.CondicionesFiscales.Where(c => c.Codigo == "CF").Select(c => c.Id).SingleAsync();
            idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 21m).Select(a => a.Id).FirstAsync();

            Proveedor Nuevo(string razonSocial, int dia, int entrega)
            {
                var proveedor = new Proveedor
                {
                    IdTenant = idTenant, RazonSocial = razonSocial, IdCondicionFiscal = idCondicionFiscal,
                    CreatedAt = momento, UpdatedAt = momento
                };
                proveedor.DiasDePedido.Add(new ProveedorDiaPedido
                {
                    IdTenant = idTenant, DiaPedido = dia, DiaEntrega = entrega, CreatedAt = momento, UpdatedAt = momento
                });
                db.Proveedores.Add(proveedor);
                return proveedor;
            }

            var bebidas = Nuevo("Bebidas Oeste", 1, 2);
            var lacteos = Nuevo("Lacteos del Sur", 1, 3);

            var area = new Area { IdTenant = idTenant, Nombre = $"Area-{nombre}", Orden = 1, CreatedAt = momento, UpdatedAt = momento };
            db.Areas.Add(area);
            await db.SaveChangesAsync();

            Articulo NuevoArticulo(string codigo, string descripcion) => new()
            {
                IdTenant = idTenant, CodigoInterno = codigo, Nombre = descripcion, IdArea = area.Id, IdAlicuotaIva = idAlicuota,
                UnidadVenta = UnidadVenta.Unidad, EsProducto = true, Activo = true, CreatedAt = momento, UpdatedAt = momento
            };
            var articuloA = NuevoArticulo("ART-A-INT", "Gaseosa cola 2 L");
            var articuloB = NuevoArticulo(codigoInternoB, "Agua mineral 500 ml");
            db.Articulos.AddRange(articuloA, articuloB);
            await db.SaveChangesAsync();

            db.CodigosProveedor.Add(new CodigoProveedor
            {
                IdTenant = idTenant, IdArticulo = articuloA.Id, IdProveedor = bebidas.Id, Codigo = "PRV-77",
                CreatedAt = momento, UpdatedAt = momento
            });
            await db.SaveChangesAsync();

            idBebidas = bebidas.Id;
            idLacteos = lacteos.Id;
            idArticuloA = articuloA.Id;
            idArticuloB = articuloB.Id;
        }

        var respuesta = await admin.PostAsJsonAsync("/api/ordenes-compra", new SolicitudDeOrdenDeCompra(
            idBebidas, idPuntoVenta, Lunes.AddDays(1), null,
            [
                new LineaDeOrdenSolicitada(idArticuloA, "Gaseosa cola 2 L", 0m, 100m, Bultos: 4m, UnidadesPorBulto: 8m, IdAlicuotaIva: idAlicuota),
                new LineaDeOrdenSolicitada(idArticuloB, "Agua mineral 500 ml", 3m, 10m, IdAlicuotaIva: idAlicuota),
                new LineaDeOrdenSolicitada(null, "Flete", 1m, 50m, IdAlicuotaIva: idAlicuota),
                new LineaDeOrdenSolicitada(null, "Sin cotizar", 2m, null, IdAlicuotaIva: idAlicuota)
            ]));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var orden = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, Json)!;

        return new Semilla(
            admin, idTenant, idPuntoVenta, idBebidas, idLacteos, orden.Id, orden.Numero, idArticuloA, idArticuloB, codigoInternoB);
    }

    private static async Task<PedidosDelDiaDePos> LeerAsync(HttpClient cliente, string query)
    {
        var respuesta = await cliente.GetAsync($"{Ruta}?{query}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<PedidosDelDiaDePos>(cuerpo, Json)!;
    }

    [Fact]
    public async Task ElCajeroVeLosProveedoresDelDiaConLaOrdenACostoFinalConIva()
    {
        var s = await SembrarAsync("PedidosDelDia");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "dia");

        var dia = await LeerAsync(cajero, "fecha=2026-12-07");

        Assert.Equal(Lunes, dia.Fecha);
        Assert.Equal(["Bebidas Oeste", "Lacteos del Sur"], dia.Proveedores.Select(p => p.Proveedor));

        var bebidas = dia.Proveedores[0];
        Assert.Equal(s.IdBebidas, bebidas.IdProveedor);
        Assert.Equal(Lunes.AddDays(1), bebidas.FechaEntrega);
        Assert.False(bebidas.SeCompraPersonalmente);

        var orden = bebidas.Orden!;
        Assert.Equal(s.IdOrden, orden.Id);
        Assert.Equal(s.NumeroDeOrden, orden.Numero);
        Assert.Equal(EstadoOrdenCompra.Pendiente, orden.Estado);
        Assert.Equal(Lunes.AddDays(1), orden.FechaEsperada);
        Assert.Equal(3968.80m, orden.Total);

        Assert.Equal(
            [
                new LineaDeOrdenDelDiaDePos("Gaseosa cola 2 L", "PRV-77", 4m, 8m, 32m, 121.00m, 3872.00m),
                new LineaDeOrdenDelDiaDePos("Agua mineral 500 ml", s.CodigoInternoSinProveedor, null, null, 3m, 12.10m, 36.30m),
                new LineaDeOrdenDelDiaDePos("Flete", null, null, null, 1m, 60.50m, 60.50m),
                new LineaDeOrdenDelDiaDePos("Sin cotizar", null, null, null, 2m, null, null)
            ],
            orden.Lineas);

        Assert.Null(dia.Proveedores[1].Orden);
        Assert.Equal(s.IdLacteos, dia.Proveedores[1].IdProveedor);
    }

    [Fact]
    public async Task LaExcepcionDeImportesEsSoloDelPosElDetalleDeLaOrdenSigueSinImportesParaElMismoCajero()
    {
        var s = await SembrarAsync("PedidosDelDiaDetalle");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "detalle");

        var porPos = await LeerAsync(cajero, "fecha=2026-12-07");
        Assert.NotNull(porPos.Proveedores[0].Orden!.Total);

        var detalle = await cajero.GetAsync($"/api/ordenes-compra/{s.IdOrden}");
        Assert.Equal(HttpStatusCode.OK, detalle.StatusCode);
        var cuerpo = await detalle.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(JsonValueKind.Null, cuerpo.GetProperty("totales").GetProperty("totalEstimado").ValueKind);
        Assert.All(
            cuerpo.GetProperty("items").EnumerateArray(),
            item => Assert.Equal(JsonValueKind.Null, item.GetProperty("totalConIva").ValueKind));
    }

    [Fact]
    public async Task UnDiaSinPedidosDevuelveLaListaVacia()
    {
        var s = await SembrarAsync("PedidosDelDiaVacio");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "vacio");

        var dia = await LeerAsync(cajero, "fecha=2026-12-08");

        Assert.Equal(new DateOnly(2026, 12, 8), dia.Fecha);
        Assert.Empty(dia.Proveedores);
    }

    [Fact]
    public async Task SinFechaDevuelveHoyEnLaZonaDelPuntoDeVenta()
    {
        var s = await SembrarAsync("PedidosDelDiaHoy");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "hoy");

        var dia = await LeerAsync(cajero, string.Empty);

        Assert.Equal(dia.Hoy, dia.Fecha);
    }

    [Fact]
    public async Task UnaSesionSinDispositivoNoLeeLosPedidosDelDia()
    {
        var s = await SembrarAsync("PedidosDelDiaSinDispositivo");
        using var vendedor = await LoguearVendedorSinDispositivoAsync(s.IdTenant, "sin-disp");

        var respuesta = await vendedor.GetAsync($"{Ruta}?fecha=2026-12-07");

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    [Fact]
    public async Task LaOrdenDeOtroTenantNuncaAparece()
    {
        var a = await SembrarAsync("PedidosDelDiaTenantA");
        var b = await SembrarAsync("PedidosDelDiaTenantB");
        using var cajeroA = await LoguearComoCajeroDeDispositivoAsync(a.Admin, a.IdTenant, a.IdPuntoVenta, "tenant-a");

        var dia = await LeerAsync(cajeroA, "fecha=2026-12-07");

        Assert.NotEqual(a.IdOrden, b.IdOrden);
        Assert.Equal([a.IdBebidas, a.IdLacteos], dia.Proveedores.Select(p => p.IdProveedor));
        Assert.Equal([a.IdOrden], dia.Proveedores.Where(p => p.Orden is not null).Select(p => p.Orden!.Id));
    }
}
