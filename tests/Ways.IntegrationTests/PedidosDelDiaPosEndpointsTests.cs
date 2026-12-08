using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.Compras;
using Ways.Application.Dispositivos;
using Ways.Application.Organizacion;
using Ways.Application.Pagos;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Pagos;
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
                    Cuit = CuitsDePrueba.Siguiente(), CreatedAt = momento, UpdatedAt = momento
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

    private static Task<HttpResponseMessage> MarcarSinPedidoAsync(Semilla s, int idProveedor) =>
        s.Admin.PostAsJsonAsync(
            "/api/ordenes-compra/calendario/sin-pedido", new { idProveedor, idPuntoVenta = s.IdPuntoVenta, fecha = Lunes });

    [Fact]
    public async Task UnProveedorMarcadoSinPedidoEseDiaLoExponeElPosYUnaMarcaDadaDeBajaNoCuenta()
    {
        var s = await SembrarAsync("PedidosDelDiaSinPedido");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "sinpedido");

        var antes = await LeerAsync(cajero, "fecha=2026-12-07");
        Assert.All(antes.Proveedores, p => Assert.False(p.SinPedido));

        Assert.Equal(HttpStatusCode.Created, (await MarcarSinPedidoAsync(s, s.IdLacteos)).StatusCode);
        var marcado = await LeerAsync(cajero, "fecha=2026-12-07");
        var lacteos = marcado.Proveedores.Single(p => p.IdProveedor == s.IdLacteos);
        Assert.True(lacteos.SinPedido);
        Assert.Null(lacteos.Orden);

        var otroDia = await LeerAsync(cajero, "fecha=2026-12-14");
        Assert.All(otroDia.Proveedores, p => Assert.False(p.SinPedido));

        var baja = await s.Admin.DeleteAsync(
            $"/api/ordenes-compra/calendario/sin-pedido?idProveedor={s.IdLacteos}&idPuntoVenta={s.IdPuntoVenta}&fecha=2026-12-07");
        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);
        var desmarcado = await LeerAsync(cajero, "fecha=2026-12-07");
        Assert.All(desmarcado.Proveedores, p => Assert.False(p.SinPedido));
    }

    [Fact]
    public async Task UnProveedorMarcadoSinPedidoQueTieneOrdenConservaLaOrdenYNoSeMarcaSinPedido()
    {
        var s = await SembrarAsync("PedidosDelDiaSinPedidoConOrden");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "sinpedidoorden");

        Assert.Equal(HttpStatusCode.Created, (await MarcarSinPedidoAsync(s, s.IdBebidas)).StatusCode);

        var dia = await LeerAsync(cajero, "fecha=2026-12-07");
        var bebidas = dia.Proveedores.Single(p => p.IdProveedor == s.IdBebidas);
        Assert.False(bebidas.SinPedido);
        Assert.Equal(s.IdOrden, bebidas.Orden!.Id);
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

    // ---- marcar / desmarcar recibida (S2) ---------------------------------------------------------

    private static string RutaRecibida(int idOrden) => $"{Ruta}/ordenes/{idOrden}/recibida";

    private static async Task<OrdenDelDiaDePos> LeerOrdenAsync(HttpResponseMessage respuesta)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<OrdenDelDiaDePos>(cuerpo, Json)!;
    }

    private static async Task<string> LeerCodigoDeErrorAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString()!;
    }

    private async Task<(DateTimeOffset? Fecha, int? IdUsuario, string Estado)> LeerMarcaAsync(Semilla s)
    {
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", s.IdTenant);
        await using var comando = cruda.CreateCommand();
        comando.CommandText =
            "SELECT fecha_recibida_manual, id_usuario_recibio_manual, estado::text FROM ordenes_compra WHERE id_orden_compra = $1";
        comando.Parameters.Add(new NpgsqlParameter { Value = s.IdOrden });
        await using var lector = await comando.ExecuteReaderAsync();
        Assert.True(await lector.ReadAsync());
        return (
            lector.IsDBNull(0) ? null : lector.GetFieldValue<DateTimeOffset>(0),
            lector.IsDBNull(1) ? null : lector.GetInt32(1),
            lector.GetString(2));
    }

    /// <summary>Crea y confirma una compra ligada a la orden; con <paramref name="completa"/> cubre las dos líneas de artículo
    /// pedidas (la orden queda recibida), sin ella solo el agua (la orden queda parcial).</summary>
    private async Task<int> ConfirmarCompraLigadaAsync(Semilla s, bool completa)
    {
        int idTipo;
        int idAlicuota;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idTipo = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
            idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 21m).Select(a => a.Id).FirstAsync();
        }

        var lineas = new List<LineaDeCompraSolicitada>
        {
            new(s.IdArticuloSinCodigoDeProveedor, "Agua", 3m, null, null, 10m, 0m, idAlicuota, false)
        };
        if (completa)
        {
            lineas.Add(new(s.IdArticuloConCodigoDeProveedor, "Gaseosa", 32m, null, null, 100m, 0m, idAlicuota, false));
        }

        var alta = await s.Admin.PostAsJsonAsync("/api/compras", new SolicitudDeCompra(
            s.IdBebidas, idTipo, s.IdPuntoVenta, DatosDePrueba.NumeroExternoUnico(), DateOnly.FromDateTime(DateTime.UtcNow), null,
            lineas, s.IdOrden));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var id = (await alta.Content.ReadFromJsonAsync<CompraDetalle>(Json))!.Id;

        var confirmada = await s.Admin.PostAsync($"/api/compras/{id}/confirmar", null);
        Assert.True(confirmada.StatusCode == HttpStatusCode.OK, await confirmada.Content.ReadAsStringAsync());
        return id;
    }

    [Fact]
    public async Task MarcarRecibidaDejaLaOrdenRecibidaConLaMarcaYLaListaLaMuestra()
    {
        var s = await SembrarAsync("PedidosMarcar");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "marcar");

        var orden = await LeerOrdenAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null));

        Assert.Equal(s.IdOrden, orden.Id);
        Assert.Equal(EstadoOrdenCompra.Recibida, orden.Estado);
        Assert.True(orden.RecibidaManual);
        Assert.Equal(4, orden.Lineas.Count);

        var dia = await LeerAsync(cajero, "fecha=2026-12-07");
        var leida = dia.Proveedores[0].Orden!;
        Assert.Equal(EstadoOrdenCompra.Recibida, leida.Estado);
        Assert.True(leida.RecibidaManual);

        var (fecha, idUsuario, estado) = await LeerMarcaAsync(s);
        Assert.NotNull(fecha);
        Assert.NotNull(idUsuario);
        Assert.Equal("recibida", estado);
    }

    [Fact]
    public async Task MarcarDosVecesEsIdempotenteYNoMueveLaMarca()
    {
        var s = await SembrarAsync("PedidosMarcarDos");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "marcar-dos");

        await LeerOrdenAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null));
        var primera = await LeerMarcaAsync(s);
        var segunda = await LeerOrdenAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null));

        Assert.True(segunda.RecibidaManual);
        Assert.Equal(primera, await LeerMarcaAsync(s));
    }

    [Fact]
    public async Task DosMarcasConcurrentesTerminanLasDosEnOkConUnaSolaMarca()
    {
        var s = await SembrarAsync("PedidosMarcarCarrera");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "marcar-carrera");

        var respuestas = await Task.WhenAll(
            cajero.PostAsync(RutaRecibida(s.IdOrden), null), cajero.PostAsync(RutaRecibida(s.IdOrden), null));

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.NotNull((await LeerMarcaAsync(s)).Fecha);
    }

    [Fact]
    public async Task DesmarcarVuelveAlEstadoDerivadoDeLasCompras()
    {
        var s = await SembrarAsync("PedidosDesmarcar");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "desmarcar");

        await LeerOrdenAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null));
        var orden = await LeerOrdenAsync(await cajero.DeleteAsync(RutaRecibida(s.IdOrden)));

        Assert.Equal(EstadoOrdenCompra.Pendiente, orden.Estado);
        Assert.False(orden.RecibidaManual);
        Assert.Equal((null, null, "pendiente"), await LeerMarcaAsync(s));
    }

    [Fact]
    public async Task DesmarcarUnaOrdenParcialLaDejaParcial()
    {
        var s = await SembrarAsync("PedidosDesmarcarParcial");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "desmarcar-parcial");
        await ConfirmarCompraLigadaAsync(s, completa: false);

        var marcada = await LeerOrdenAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null));
        Assert.Equal(EstadoOrdenCompra.Recibida, marcada.Estado);
        Assert.True(marcada.RecibidaManual);

        var desmarcada = await LeerOrdenAsync(await cajero.DeleteAsync(RutaRecibida(s.IdOrden)));
        Assert.Equal(EstadoOrdenCompra.Parcial, desmarcada.Estado);
        Assert.False(desmarcada.RecibidaManual);
    }

    [Fact]
    public async Task UnaCompraQueSeAnulaDespuesDeLaMarcaNoLaBorra()
    {
        var s = await SembrarAsync("PedidosMarcaYCompra");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "marca-compra");
        var idCompra = await ConfirmarCompraLigadaAsync(s, completa: false);
        await LeerOrdenAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null));

        var anulada = await s.Admin.PostAsync($"/api/compras/{idCompra}/anular", null);
        Assert.Equal(HttpStatusCode.OK, anulada.StatusCode);

        var (fecha, _, estado) = await LeerMarcaAsync(s);
        Assert.NotNull(fecha);
        Assert.Equal("recibida", estado);

        var desmarcada = await LeerOrdenAsync(await cajero.DeleteAsync(RutaRecibida(s.IdOrden)));
        Assert.Equal(EstadoOrdenCompra.Pendiente, desmarcada.Estado);
    }

    [Fact]
    public async Task UnaOrdenRecibidaPorComprasNoSeMarcaNiSeDesmarca()
    {
        var s = await SembrarAsync("PedidosRecibidaPorCompras");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "por-compras");
        await ConfirmarCompraLigadaAsync(s, completa: true);

        Assert.Equal(
            "orden_ya_recibida",
            await LeerCodigoDeErrorAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null), HttpStatusCode.Conflict));
        Assert.Equal(
            "orden_no_marcada",
            await LeerCodigoDeErrorAsync(await cajero.DeleteAsync(RutaRecibida(s.IdOrden)), HttpStatusCode.Conflict));
        Assert.Null((await LeerMarcaAsync(s)).Fecha);
    }

    [Fact]
    public async Task UnaOrdenAnuladaNoSeMarca()
    {
        var s = await SembrarAsync("PedidosMarcarAnulada");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "anulada");
        var anulada = await s.Admin.PostAsync($"/api/ordenes-compra/{s.IdOrden}/anular", null);
        Assert.Equal(HttpStatusCode.OK, anulada.StatusCode);

        Assert.Equal(
            "orden_anulada",
            await LeerCodigoDeErrorAsync(await cajero.PostAsync(RutaRecibida(s.IdOrden), null), HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task DesmarcarUnaOrdenNoMarcadaDa409()
    {
        var s = await SembrarAsync("PedidosDesmarcarSinMarca");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "sin-marca");

        Assert.Equal(
            "orden_no_marcada",
            await LeerCodigoDeErrorAsync(await cajero.DeleteAsync(RutaRecibida(s.IdOrden)), HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task LaOrdenDeOtroTenantOInexistenteDa404EnAmbosVerbos()
    {
        var a = await SembrarAsync("PedidosMarcarTenantA");
        var b = await SembrarAsync("PedidosMarcarTenantB");
        using var cajeroA = await LoguearComoCajeroDeDispositivoAsync(a.Admin, a.IdTenant, a.IdPuntoVenta, "marcar-a");

        foreach (var idOrden in new[] { b.IdOrden, 999_999_999 })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await cajeroA.PostAsync(RutaRecibida(idOrden), null)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await cajeroA.DeleteAsync(RutaRecibida(idOrden))).StatusCode);
        }

        Assert.Null((await LeerMarcaAsync(b)).Fecha);
    }

    [Fact]
    public async Task UnaSesionSinDispositivoNoMarcaNiDesmarca()
    {
        var s = await SembrarAsync("PedidosMarcarSinDispositivo");
        using var vendedor = await LoguearVendedorSinDispositivoAsync(s.IdTenant, "marcar-sin-disp");

        Assert.Equal(HttpStatusCode.Forbidden, (await vendedor.PostAsync(RutaRecibida(s.IdOrden), null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await vendedor.DeleteAsync(RutaRecibida(s.IdOrden))).StatusCode);
        Assert.Null((await LeerMarcaAsync(s)).Fecha);
    }

    [Theory]
    [InlineData("UPDATE ordenes_compra SET fecha_recibida_manual = now(), estado = 'recibida' WHERE id_orden_compra = $1", "ck_ordenes_compra_recibida_manual_par")]
    [InlineData("UPDATE ordenes_compra SET id_usuario_recibio_manual = id_empleado, estado = 'recibida' WHERE id_orden_compra = $1", "ck_ordenes_compra_recibida_manual_par")]
    [InlineData("UPDATE ordenes_compra SET fecha_recibida_manual = now(), id_usuario_recibio_manual = id_empleado WHERE id_orden_compra = $1", "ck_ordenes_compra_recibida_manual_estado")]
    public async Task LaBaseRechazaUnaMarcaIncompletaOSobreUnEstadoQueNoEsRecibida(string sentencia, string restriccion)
    {
        var s = await SembrarAsync("PedidosCheck" + Guid.NewGuid().ToString("N")[..8]);

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", s.IdTenant);
        await using var comando = cruda.CreateCommand();
        comando.CommandText = sentencia;
        comando.Parameters.Add(new NpgsqlParameter { Value = s.IdOrden });

        var excepcion = await Assert.ThrowsAsync<PostgresException>(() => comando.ExecuteNonQueryAsync());
        Assert.Equal("23514", excepcion.SqlState);
        Assert.Equal(restriccion, excepcion.ConstraintName);
    }

    // ---- pagar la orden (S3) ----------------------------------------------------------------------

    private static string RutaPago(int idOrden) => $"{Ruta}/ordenes/{idOrden}/pago";

    private static async Task<int> AbrirTurnoAsync(Semilla s)
    {
        var respuesta = await s.Admin.PostAsJsonAsync(
            "/api/caja/turnos", new SolicitudDeApertura(s.IdPuntoVenta, 0m, "Apertura de prueba"));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement.GetProperty("id").GetInt32();
    }

    private async Task<(int Efectivo, int Electronico)> MediosAsync(Semilla s)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, s.IdTenant));
        var efectivo = await db.MediosPago.Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var electronico = await db.MediosPago.Where(m => m.Comportamiento == ComportamientoMedioPago.Electronico).Select(m => m.Id).FirstAsync();
        return (efectivo, electronico);
    }

    private static object CuerpoDePago(Guid? clave, params (int Medio, decimal Importe)[] lineas) => new
    {
        claveDeIdempotencia = clave?.ToString(),
        lineas = lineas.Select(l => new { idMedioPago = l.Medio, importe = l.Importe, referencia = (string?)null }).ToArray()
    };

    private async Task<List<Pago>> PagosDeLaOrdenAsync(Semilla s)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, s.IdTenant));
        return await db.Pagos.AsNoTracking().Where(p => p.IdOrdenCompra == s.IdOrden).OrderBy(p => p.Id).ToListAsync();
    }

    private async Task<int> CantidadDePagosAsync(Semilla s)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, s.IdTenant));
        return await db.Pagos.CountAsync();
    }

    [Fact]
    public async Task PagarConDosMediosCreaUnPagoDeProveedorLigadoALaOrdenDelCajonDelTurno()
    {
        var s = await SembrarAsync("PedidosPagar");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "pagar");
        var idTurno = await AbrirTurnoAsync(s);
        var (efectivo, electronico) = await MediosAsync(s);

        var orden = await LeerOrdenAsync(await cajero.PostAsJsonAsync(
            RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 2000m), (electronico, 1500.50m))));

        Assert.Equal(s.IdOrden, orden.Id);
        Assert.Equal(3500.50m, orden.Pagado);
        Assert.Equal(3968.80m, orden.Total);

        var pago = Assert.Single(await PagosDeLaOrdenAsync(s));
        Assert.Equal(CategoriaPago.Proveedor, pago.Categoria);
        Assert.Equal(s.IdBebidas, pago.IdProveedor);
        Assert.Equal(OrigenFondosPago.CajaTurno, pago.OrigenFondos);
        Assert.Equal(idTurno, pago.IdTurnoCaja);
        Assert.Equal(s.IdPuntoVenta, pago.IdPuntoVenta);
        Assert.Equal(3500.50m, pago.Importe);
        Assert.Equal($"OC-{s.NumeroDeOrden:0000}", pago.Concepto);
        Assert.Null(pago.IdComprobanteCompra);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, s.IdTenant));
        var lineas = await db.ItemsPago.AsNoTracking().Where(i => i.IdPago == pago.Id).OrderBy(i => i.Id).ToListAsync();
        Assert.Equal([(efectivo, 2000m), (electronico, 1500.50m)], lineas.Select(l => (l.IdMedioPago, l.Importe)));
        Assert.Equal(-3500.50m, await db.Proveedores.Where(p => p.Id == s.IdBebidas).Select(p => p.Saldo).SingleAsync());
        Assert.Equal(1, await db.MovimientosCuentaCorrienteProveedor.CountAsync(m => m.IdProveedor == s.IdBebidas && m.IdPago == pago.Id));

        var dia = await LeerAsync(cajero, "fecha=2026-12-07");
        Assert.Equal(3500.50m, dia.Proveedores[0].Orden!.Pagado);
    }

    [Fact]
    public async Task UnaOrdenSinPagosNoTienePagado()
    {
        var s = await SembrarAsync("PedidosSinPagado");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "sin-pagado");

        var dia = await LeerAsync(cajero, "fecha=2026-12-07");

        Assert.Null(dia.Proveedores[0].Orden!.Pagado);
    }

    [Fact]
    public async Task UnaOrdenYaPagadaNoSePagaOtraVezAunqueLaClaveSeaOtra()
    {
        var s = await SembrarAsync("PedidosYaPagada");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "ya-pagada");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m))));

        var segunda = await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m)));

        Assert.Equal("orden_ya_pagada", await LeerCodigoDeErrorAsync(segunda, HttpStatusCode.Conflict));
        Assert.Single(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task DosPagosConcurrentesDeLaMismaOrdenCreanExactamenteUno()
    {
        var s = await SembrarAsync("PedidosPagarCarrera");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "pagar-carrera");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);

        var respuestas = await Task.WhenAll(
            cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m))),
            cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m))));

        Assert.Equal(
            [HttpStatusCode.OK, HttpStatusCode.Conflict], respuestas.Select(r => r.StatusCode).Order().ToList());
        Assert.Single(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task ReenviarLaMismaClaveDevuelveLaOrdenSinCrearOtroPago()
    {
        var s = await SembrarAsync("PedidosPagarReintento");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "reintento");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        var clave = Guid.NewGuid();

        var primera = await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 250m))));
        var segunda = await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 250m))));

        Assert.Equal(250m, primera.Pagado);
        Assert.Equal(250m, segunda.Pagado);
        Assert.Single(await PagosDeLaOrdenAsync(s));
        Assert.Equal(1, await CantidadDePagosAsync(s));
    }

    [Fact]
    public async Task DosEnviosConcurrentesConLaMismaClaveTerminanEnOkConUnSoloPago()
    {
        var s = await SembrarAsync("PedidosPagarMismaClave");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "misma-clave");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        var clave = Guid.NewGuid();

        var respuestas = await Task.WhenAll(
            cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 80m))),
            cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 80m))));

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Single(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task LaMismaClaveConOtrasLineasEs409ClaveReutilizada()
    {
        var s = await SembrarAsync("PedidosPagarClaveOtra");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "clave-otra");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        var clave = Guid.NewGuid();
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 250m))));

        var otra = await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 251m)));

        Assert.Equal("clave_de_idempotencia_reutilizada", await LeerCodigoDeErrorAsync(otra, HttpStatusCode.Conflict));
        Assert.Single(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task UnaOrdenAnuladaNoSePaga()
    {
        var s = await SembrarAsync("PedidosPagarAnulada");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "pagar-anulada");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        Assert.Equal(HttpStatusCode.OK, (await s.Admin.PostAsync($"/api/ordenes-compra/{s.IdOrden}/anular", null)).StatusCode);

        var respuesta = await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m)));

        Assert.Equal("orden_anulada", await LeerCodigoDeErrorAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Empty(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task SinTurnoAbiertoElPagoDa409TurnoNoAbiertoYNoEscribeNada()
    {
        var s = await SembrarAsync("PedidosPagarSinTurno");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "sin-turno");
        var (efectivo, _) = await MediosAsync(s);

        var respuesta = await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m)));

        Assert.Equal("turno_no_abierto", await LeerCodigoDeErrorAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Equal(0, await CantidadDePagosAsync(s));
    }

    [Fact]
    public async Task LaOrdenDeOtroTenantOInexistenteDa404AunqueElCuerpoSeaInvalido()
    {
        var a = await SembrarAsync("PedidosPagarTenantA");
        var b = await SembrarAsync("PedidosPagarTenantB");
        using var cajeroA = await LoguearComoCajeroDeDispositivoAsync(a.Admin, a.IdTenant, a.IdPuntoVenta, "pagar-a");
        await AbrirTurnoAsync(b);
        var (efectivo, _) = await MediosAsync(b);

        foreach (var idOrden in new[] { b.IdOrden, 999_999_999 })
        {
            Assert.Equal(
                HttpStatusCode.NotFound,
                (await cajeroA.PostAsJsonAsync(RutaPago(idOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m)))).StatusCode);
            Assert.Equal(
                HttpStatusCode.NotFound, (await cajeroA.PostAsJsonAsync(RutaPago(idOrden), CuerpoDePago(null))).StatusCode);
        }

        Assert.Empty(await PagosDeLaOrdenAsync(b));
    }

    [Fact]
    public async Task UnaSesionSinDispositivoNoPagaLaOrden()
    {
        var s = await SembrarAsync("PedidosPagarSinDispositivo");
        using var vendedor = await LoguearVendedorSinDispositivoAsync(s.IdTenant, "pagar-sin-disp");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);

        var respuesta = await vendedor.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m)));

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
        Assert.Empty(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task LaClaveYLasLineasSeValidan()
    {
        var s = await SembrarAsync("PedidosPagarValida");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "valida");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);

        Assert.Equal(
            "clave_de_idempotencia_invalida",
            await LeerCodigoDeErrorAsync(
                await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(null, (efectivo, 100m))), HttpStatusCode.BadRequest));
        Assert.Equal(
            "clave_de_idempotencia_invalida",
            await LeerCodigoDeErrorAsync(
                await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), new { claveDeIdempotencia = "no-es-un-guid", lineas = Array.Empty<object>() }),
                HttpStatusCode.BadRequest));
        Assert.Equal(
            "pago_sin_lineas",
            await LeerCodigoDeErrorAsync(
                await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid())), HttpStatusCode.BadRequest));
        Assert.Empty(await PagosDeLaOrdenAsync(s));
    }

    [Fact]
    public async Task DarDeBajaElPagoDevuelveLaOrdenAPagarYPermiteUnoNuevo()
    {
        var s = await SembrarAsync("PedidosPagarBaja");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "baja");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m))));
        var idPago = Assert.Single(await PagosDeLaOrdenAsync(s)).Id;

        var baja = await s.Admin.DeleteAsync($"/api/pagos/administracion/{idPago}");
        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);

        var dia = await LeerAsync(cajero, "fecha=2026-12-07");
        Assert.Null(dia.Proveedores[0].Orden!.Pagado);

        var nuevo = await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 120m))));
        Assert.Equal(120m, nuevo.Pagado);
    }

    [Fact]
    public async Task ElAltaDePagosNoPermiteLigarUnaOrdenPorElCuerpo()
    {
        var s = await SembrarAsync("PedidosPagarPagosNoLiga");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "pagos-no-liga");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);

        var alta = await cajero.PostAsJsonAsync("/api/pagos", new
        {
            idPuntoVenta = s.IdPuntoVenta,
            categoria = "Proveedor",
            idProveedor = s.IdBebidas,
            concepto = "Pago suelto",
            idOrdenCompra = s.IdOrden,
            lineas = new[] { new { idMedioPago = efectivo, importe = 50m, referencia = (string?)null } }
        });
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);

        Assert.Empty(await PagosDeLaOrdenAsync(s));
        var dia = await LeerAsync(cajero, "fecha=2026-12-07");
        Assert.Null(dia.Proveedores[0].Orden!.Pagado);
    }

    [Fact]
    public async Task LaBaseTieneLaFkYElIndiceDelPagoDeLaOrden()
    {
        var s = await SembrarAsync("PedidosPagarEsquema" + Guid.NewGuid().ToString("N")[..6]);

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", s.IdTenant);
        await using var comando = cruda.CreateCommand();
        comando.CommandText =
            "SELECT (SELECT confdeltype::text FROM pg_constraint WHERE conname = 'fk_pagos_orden_compra'), " +
            "(SELECT count(*) FROM pg_indexes WHERE tablename = 'pagos' AND indexname = 'ix_pagos_orden_compra'), " +
            "(SELECT indexdef FROM pg_indexes WHERE tablename = 'pagos' AND indexname = 'ux_pagos_orden_compra_viva')";
        await using var lector = await comando.ExecuteReaderAsync();
        Assert.True(await lector.ReadAsync());
        Assert.Equal("r", lector.GetString(0));
        Assert.Equal(1L, lector.GetInt64(1));
        var definicion = lector.GetString(2);
        Assert.Contains("UNIQUE", definicion);
        Assert.Contains("id_orden_compra IS NOT NULL", definicion);
        Assert.Contains("deleted_at IS NULL", definicion);
    }

    [Fact]
    public async Task ElIndiceUnicoRechazaUnSegundoPagoVivoDeLaOrdenConSqlState23505()
    {
        var s = await SembrarAsync("PedidosIndiceUnico" + Guid.NewGuid().ToString("N")[..6]);
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "indice-unico");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 100m))));
        var original = Assert.Single(await PagosDeLaOrdenAsync(s));

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, s.IdTenant));
        original.Id = 0;
        original.ClaveDeIdempotencia = null;
        db.Pagos.Add(original);

        var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        var postgres = Assert.IsType<PostgresException>(error.InnerException);
        Assert.Equal(("23505", "ux_pagos_orden_compra_viva"), (postgres.SqlState, postgres.ConstraintName));
    }

    /// <summary>El perdedor pasó la búsqueda de la clave y el ganador comiteó (y cerró el turno) antes de su transacción: su chequeo de
    /// turno lo rechaza, así que el 200 con el pago del ganador solo puede venir de volver a buscar la clave tras ese rechazo.</summary>
    [Fact]
    public async Task ElReintentoQuePierdeLaCarreraYEsRechazadoPorElEstadoRecibeElPagoDelGanador()
    {
        var s = await SembrarAsync("PedidosReplayCarrera" + Guid.NewGuid().ToString("N")[..6]);
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "replay-carrera");
        var idTurno = await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        var clave = Guid.NewGuid();
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 100m))));
            var cierre = await s.Admin.PostAsJsonAsync(
                $"/api/caja/turnos/{idTurno}/cierre-por-retiro", new SolicitudDeCierrePorRetiro(0m, null));
            Assert.True(cierre.IsSuccessStatusCode, await cierre.Content.ReadAsStringAsync());
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(clave, (efectivo, 100m)));
        }

        Assert.True(interceptor.Transacciones >= 2);
        var orden = await LeerOrdenAsync(respuesta);
        Assert.Equal(100m, orden.Pagado);
        Assert.Single(await PagosDeLaOrdenAsync(s));
    }

    // ---- el pago de la orden se edita y anula como cualquier pago (S3) -----------------------------

    private static async Task<int> AbrirTurnoConFondoAsync(Semilla s, decimal fondo)
    {
        var respuesta = await s.Admin.PostAsJsonAsync(
            "/api/caja/turnos", new SolicitudDeApertura(s.IdPuntoVenta, fondo, "Apertura de prueba"));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement.GetProperty("id").GetInt32();
    }

    private static async Task CerrarTurnoAsync(Semilla s, int idTurno, int idMedio, decimal declarado)
    {
        var respuesta = await s.Admin.PostAsJsonAsync(
            $"/api/caja/turnos/{idTurno}/cierre", new SolicitudDeCierre([new ConteoDeclarado(idMedio, declarado)], null));
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
    }

    private static SolicitudDeEdicionDePagoConLineas EdicionDelPagoDeLaOrden(
        Semilla s, OrigenFondosPago? origen, params (int Medio, decimal Importe)[] lineas) =>
        new(
            CategoriaPago.Proveedor, s.IdBebidas, null, $"OC-{s.NumeroDeOrden:0000}", null, null,
            lineas.Select(l => new LineaDePago(l.Medio, l.Importe, null)).ToList(), null, origen);

    private async Task<Pago> PagoDeLaOrdenAsync(Semilla s) => Assert.Single(await PagosDeLaOrdenAsync(s));

    private async Task<ArqueoTurno> ArqueoAsync(Semilla s, int idTurno, int idMedio)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, s.IdTenant));
        return await db.ArqueosTurno.AsNoTracking().SingleAsync(a => a.IdTurnoCaja == idTurno && a.IdMedioPago == idMedio);
    }

    private static async Task<decimal?> PagadoEnElDiaAsync(HttpClient cajero) =>
        (await LeerAsync(cajero, "fecha=2026-12-07")).Proveedores.Single(p => p.Orden is not null).Orden!.Pagado;

    [Fact]
    public async Task ElPosEditaElPagoDeLaOrdenConElTurnoAbiertoYQuedaLigadoAEllaSinChocarConElIndice()
    {
        var s = await SembrarAsync("PedidosEditarPos");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "editar-pos");
        await AbrirTurnoAsync(s);
        var (efectivo, electronico) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 2000m))));
        var idPago = (await PagoDeLaOrdenAsync(s)).Id;

        var respuesta = await cajero.PutAsJsonAsync(
            $"/api/pagos/{idPago}", EdicionDelPagoDeLaOrden(s, null, (efectivo, 1000m), (electronico, 750m)));

        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
        var pago = await PagoDeLaOrdenAsync(s);
        Assert.Equal(idPago, pago.Id);
        Assert.Equal(1750m, pago.Importe);
        Assert.Equal(1750m, await PagadoEnElDiaAsync(cajero));

        var segundoPago = await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 10m)));
        Assert.Equal("orden_ya_pagada", await LeerCodigoDeErrorAsync(segundoPago, HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task LaAdministracionEditaElPagoDeLaOrdenConElTurnoAbierto()
    {
        var s = await SembrarAsync("PedidosEditarAdminAbierto");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "editar-admin-ab");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 2000m))));
        var idPago = (await PagoDeLaOrdenAsync(s)).Id;

        var respuesta = await s.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{idPago}", EdicionDelPagoDeLaOrden(s, null, (efectivo, 2600m)));

        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
        var pago = await PagoDeLaOrdenAsync(s);
        Assert.Equal(idPago, pago.Id);
        Assert.Equal(2600m, pago.Importe);
        Assert.Equal(2600m, await PagadoEnElDiaAsync(cajero));
    }

    [Fact]
    public async Task LaAdministracionEditaElPagoDeLaOrdenConElTurnoCerradoYRecalculaElArqueo()
    {
        var s = await SembrarAsync("PedidosEditarAdminCerrado");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "editar-admin-ce");
        var idTurno = await AbrirTurnoConFondoAsync(s, 5000m);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 1000m))));
        var idPago = (await PagoDeLaOrdenAsync(s)).Id;
        await CerrarTurnoAsync(s, idTurno, efectivo, 4000m);
        Assert.Equal(4000m, (await ArqueoAsync(s, idTurno, efectivo)).ImporteEsperado);

        var respuesta = await s.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{idPago}", EdicionDelPagoDeLaOrden(s, null, (efectivo, 1500m)));

        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
        var pago = await PagoDeLaOrdenAsync(s);
        Assert.Equal(1500m, pago.Importe);
        Assert.Equal(1500m, await PagadoEnElDiaAsync(cajero));
        var arqueo = await ArqueoAsync(s, idTurno, efectivo);
        Assert.Equal(3500m, arqueo.ImporteEsperado);
        Assert.Equal(4000m, arqueo.ImporteEsperadoOriginal);
    }

    [Fact]
    public async Task ElCambioDeOrigenDelPagoDeLaOrdenConservaElVinculoYReingresaElEfectivoAlArqueo()
    {
        var s = await SembrarAsync("PedidosCambioDeOrigen");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "cambio-origen");
        var idTurno = await AbrirTurnoConFondoAsync(s, 5000m);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 1000m))));
        var idPago = (await PagoDeLaOrdenAsync(s)).Id;
        await CerrarTurnoAsync(s, idTurno, efectivo, 4000m);

        var respuesta = await s.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{idPago}", EdicionDelPagoDeLaOrden(s, OrigenFondosPago.Tesoreria, (efectivo, 1000m)));

        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
        var pago = await PagoDeLaOrdenAsync(s);
        Assert.Equal(idPago, pago.Id);
        Assert.Equal(OrigenFondosPago.Tesoreria, pago.OrigenFondos);
        Assert.Equal(1000m, await PagadoEnElDiaAsync(cajero));
        Assert.Equal(5000m, (await ArqueoAsync(s, idTurno, efectivo)).ImporteEsperado);

        var vuelta = await s.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{idPago}", EdicionDelPagoDeLaOrden(s, OrigenFondosPago.CajaTurno, (efectivo, 1000m)));

        Assert.True(vuelta.StatusCode == HttpStatusCode.OK, await vuelta.Content.ReadAsStringAsync());
        Assert.Equal(OrigenFondosPago.CajaTurno, (await PagoDeLaOrdenAsync(s)).OrigenFondos);
        Assert.Equal(4000m, (await ArqueoAsync(s, idTurno, efectivo)).ImporteEsperado);
    }

    [Fact]
    public async Task LaAdministracionAnulaElPagoDeLaOrdenYLaOrdenVuelveAPoderPagarseDesdeElPos()
    {
        var s = await SembrarAsync("PedidosAnularPago");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "anular-pago");
        await AbrirTurnoAsync(s);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 500m))));
        var idPago = (await PagoDeLaOrdenAsync(s)).Id;

        var baja = await s.Admin.DeleteAsync($"/api/pagos/administracion/{idPago}");

        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);
        Assert.Empty(await PagosDeLaOrdenAsync(s));
        Assert.Null(await PagadoEnElDiaAsync(cajero));

        var nuevo = await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 700m))));
        Assert.Equal(700m, nuevo.Pagado);
        Assert.NotEqual(idPago, (await PagoDeLaOrdenAsync(s)).Id);
    }

    [Fact]
    public async Task AnularElPagoDeLaOrdenDeUnTurnoCerradoRecalculaElArqueoYLiberaLaOrden()
    {
        var s = await SembrarAsync("PedidosAnularPagoCerrado");
        using var cajero = await LoguearComoCajeroDeDispositivoAsync(s.Admin, s.IdTenant, s.IdPuntoVenta, "anular-cerrado");
        var idTurno = await AbrirTurnoConFondoAsync(s, 5000m);
        var (efectivo, _) = await MediosAsync(s);
        await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 1000m))));
        var idPago = (await PagoDeLaOrdenAsync(s)).Id;
        await CerrarTurnoAsync(s, idTurno, efectivo, 4000m);

        Assert.Equal(HttpStatusCode.NoContent, (await s.Admin.DeleteAsync($"/api/pagos/administracion/{idPago}")).StatusCode);

        var arqueo = await ArqueoAsync(s, idTurno, efectivo);
        Assert.Equal(5000m, arqueo.ImporteEsperado);
        Assert.Equal(4000m, arqueo.ImporteEsperadoOriginal);
        Assert.Null(await PagadoEnElDiaAsync(cajero));

        await AbrirTurnoAsync(s);
        var nuevo = await LeerOrdenAsync(await cajero.PostAsJsonAsync(RutaPago(s.IdOrden), CuerpoDePago(Guid.NewGuid(), (efectivo, 300m))));
        Assert.Equal(300m, nuevo.Pagado);
    }

    private sealed class InterceptorQueCompiteAntesDeLaTransaccion(Func<Task> competidor) : DbTransactionInterceptor
    {
        private int transacciones;

        public int Transacciones => Volatile.Read(ref transacciones);

        public override async ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
            DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
            CancellationToken cancellationToken = default)
        {
            if (Interlocked.Increment(ref transacciones) == 1)
            {
                await competidor();
            }

            return await base.TransactionStartingAsync(connection, eventData, result, cancellationToken);
        }
    }
}
