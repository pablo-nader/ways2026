using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Npgsql;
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
}
