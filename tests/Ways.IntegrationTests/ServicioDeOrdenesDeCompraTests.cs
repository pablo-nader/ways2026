using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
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
using Ways.Infrastructure.Persistencia;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// Ciclo de escritura de las órdenes de compra: creación ya numerada (serie <c>'OC'</c>) y pendiente, replace-set de la
/// edición, anulación, y que las rutas de enviar y de cerrar a mano ya no existen. Todo pasa por HTTP contra Postgres real.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ServicioDeOrdenesDeCompraTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordVendedor = "vendedor-password-larga";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, int IdPuntoVenta2, HttpClient Admin, HttpClient Vendedor,
        int IdProveedor, int IdArticulo, int IdArticulo2, string MailAdmin, string PasswordAdmin);

    /// <summary>Decisión 13 (tasks.md): ids deliberadamente desincronizados — <c>PrepararAsync</c>
    /// nunca produce tenant/proveedor/PV/artículo numéricamente alineados entre sí (cada entidad
    /// nace en su propia tabla con su propia identidad autoincremental, nunca forzada a coincidir).</summary>
    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var passwordAdmin = default(string);
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);
        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;
        passwordAdmin = resultado.PasswordTemporal;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        // Un segundo punto de venta de la MISMA empresa — task 2.16 (el relink concurrente mueve
        // la orden acá).
        var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == resultado.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
        var puntoVenta2 = new PuntoVenta
        {
            IdTenant = resultado.IdTenant, IdEmpresa = idEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta2);
        await db.SaveChangesAsync();

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "OC-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = nombre, IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync();

        var articulo1 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-oc-1-{Guid.NewGuid():N}", Nombre = "OC Articulo 1",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var articulo2 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-oc-2-{Guid.NewGuid():N}", Nombre = "OC Articulo 2",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.AddRange(articulo1, articulo2);
        await db.SaveChangesAsync();

        var hasheador = new HasheadorPbkdf2();
        var mailVendedor = $"{nombre.ToLowerInvariant()}-vend@ways.test";
        db.Usuarios.Add(new Usuario
        {
            IdTenant = resultado.IdTenant, NombreUsuario = "oc-vendedor", Mail = mailVendedor, RolId = (int)RolConocido.Vendedor,
            PasswordHash = hasheador.Hashear(PasswordVendedor), PasswordAlgoritmo = hasheador.Algoritmo,
            PasswordActualizadoEl = ahora, CreatedAt = ahora, UpdatedAt = ahora
        });
        await db.SaveChangesAsync();

        var vendedor = fixture.CreateClient();
        var loginVendedor = await vendedor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailVendedor, PasswordVendedor));
        Assert.Equal(HttpStatusCode.OK, loginVendedor.StatusCode);

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, puntoVenta2.Id, admin, vendedor,
            proveedor.Id, articulo1.Id, articulo2.Id, mailAdmin, passwordAdmin!);
    }

    private static SolicitudDeOrdenDeCompra SolicitudSimple(
        Contexto ctx, decimal cantidad = 10m, decimal? costo = 100m, int? idPuntoVenta = null, int? idArticulo = null) =>
        new(
            ctx.IdProveedor, idPuntoVenta ?? ctx.IdPuntoVenta, null, null,
            [new LineaDeOrdenSolicitada(idArticulo ?? ctx.IdArticulo, "Item de prueba", cantidad, costo)]);

    private static SolicitudDeOrdenDeCompra SolicitudSinItems(Contexto ctx, int? idPuntoVenta = null) =>
        new(ctx.IdProveedor, idPuntoVenta ?? ctx.IdPuntoVenta, null, null, []);

    private static async Task<OrdenDeCompraEscrita> CrearAsync(
        HttpClient cliente, SolicitudDeOrdenDeCompra solicitud)
    {
        var respuesta = await cliente.PostAsJsonAsync("/api/ordenes-compra", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;
    }

    // ---- replace-set de la edición ----------------------------------------------------

    [Fact]
    public async Task ItemsSeReemplazanCompletosEnUnRequestAgregandoYQuitando()
    {
        var ctx = await PrepararAsync(nameof(ItemsSeReemplazanCompletosEnUnRequestAgregandoYQuitando));
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        Assert.Single(creada.Items);

        // Regla 12c: una OC HERMANA del mismo tenant con items propios discriminantes — el
        // replace-set de "creada" nunca debe tocarla (el DELETE del replace-set debe seguir
        // scopeado a IdOrdenCompra == creada.Id, jamás ensanchado a toda la tabla).
        var hermana = await CrearAsync(
            ctx.Admin,
            new SolicitudDeOrdenDeCompra(
                ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
                [
                    new LineaDeOrdenSolicitada(ctx.IdArticulo, "Hermana item 1", 77m, 770m),
                    new LineaDeOrdenSolicitada(ctx.IdArticulo2, "Hermana item 2", 88m, 880m)
                ]));
        Assert.Equal(2, hermana.Items.Count);

        var conDosItems = new SolicitudDeOrdenDeCompra(
            ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
            [
                new LineaDeOrdenSolicitada(ctx.IdArticulo, "Item 1", 5m, 50m),
                new LineaDeOrdenSolicitada(ctx.IdArticulo2, "Item 2", 3m, 30m)
            ]);
        var respuestaPut = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", conDosItems);
        var cuerpoPut = await respuestaPut.Content.ReadAsStringAsync();
        Assert.True(respuestaPut.StatusCode == HttpStatusCode.OK, cuerpoPut);
        var actualizada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpoPut, OpcionesJson)!;
        Assert.Equal(2, actualizada.Items.Count);
        Assert.Equal([1, 2], actualizada.Items.Select(i => i.Orden));

        var conUnItemDistinto = new SolicitudDeOrdenDeCompra(
            ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo2, "Solo item 2", 9m, 90m)]);
        var respuestaPut2 = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", conUnItemDistinto);
        Assert.Equal(HttpStatusCode.OK, respuestaPut2.StatusCode);
        var final = (await respuestaPut2.Content.ReadFromJsonAsync<OrdenDeCompraEscrita>(OpcionesJson))!;
        Assert.Single(final.Items);
        Assert.Equal(ctx.IdArticulo2, final.Items[0].IdArticulo);
        Assert.Equal(1, final.Items[0].Orden); // server-reasignado, nunca hereda el 2 del request anterior

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(1, await db.ItemsOrdenCompra.CountAsync(i => i.IdOrdenCompra == creada.Id));

        // Regla 12c: los DOS replace-sets de arriba sobre "creada" (agregar+quitar) no tocaron a
        // la hermana — sus items siguen siendo exactamente los dos originales, con las mismas
        // cantidades discriminantes.
        var itemsHermana = await db.ItemsOrdenCompra
            .Where(i => i.IdOrdenCompra == hermana.Id)
            .OrderBy(i => i.Orden)
            .ToListAsync();
        Assert.Equal(2, itemsHermana.Count);
        Assert.Equal(ctx.IdArticulo, itemsHermana[0].IdArticulo);
        Assert.Equal(77m, itemsHermana[0].CantidadPedida);
        Assert.Equal(ctx.IdArticulo2, itemsHermana[1].IdArticulo);
        Assert.Equal(88m, itemsHermana[1].CantidadPedida);
    }

    // ---- task 2.8/2.9: FechaEsperada/Observaciones sobreviven el ciclo completo (dto-contract-honesty) ----

    /// <summary>dto-contract-honesty regla 1: <c>FechaEsperada</c>/<c>Observaciones</c> no son
    /// relleno — se persisten y se leen de vuelta con el valor exacto enviado, y el replace-set
    /// del PUT los CAMBIA (incluida la limpieza explícita a <c>null</c>), nunca los ignora ni los
    /// fuerza a <c>null</c> por default.</summary>
    [Fact]
    public async Task FechaEsperadaYObservacionesSePersistenYSeActualizanEnElReplaceSet()
    {
        var ctx = await PrepararAsync(nameof(FechaEsperadaYObservacionesSePersistenYSeActualizanEnElReplaceSet));
        var fechaEsperadaInicial = new DateOnly(2026, 9, 15);
        var solicitudInicial = new SolicitudDeOrdenDeCompra(
            ctx.IdProveedor, ctx.IdPuntoVenta, fechaEsperadaInicial, "Observación inicial discriminante",
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Item de prueba", 10m, 100m)]);

        var creada = await CrearAsync(ctx.Admin, solicitudInicial);
        Assert.Equal(fechaEsperadaInicial, creada.FechaEsperada);
        Assert.Equal("Observación inicial discriminante", creada.Observaciones);

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var persistida = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == creada.Id);
            Assert.Equal(fechaEsperadaInicial, persistida.FechaEsperada);
            Assert.Equal("Observación inicial discriminante", persistida.Observaciones);
        }

        var fechaEsperadaNueva = new DateOnly(2026, 12, 24);
        var solicitudActualizada = new SolicitudDeOrdenDeCompra(
            ctx.IdProveedor, ctx.IdPuntoVenta, fechaEsperadaNueva, "Observación actualizada distinta",
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Item de prueba", 10m, 100m)]);
        var respuestaPut = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", solicitudActualizada);
        var cuerpoPut = await respuestaPut.Content.ReadAsStringAsync();
        Assert.True(respuestaPut.StatusCode == HttpStatusCode.OK, cuerpoPut);
        var actualizada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpoPut, OpcionesJson)!;
        Assert.Equal(fechaEsperadaNueva, actualizada.FechaEsperada);
        Assert.Equal("Observación actualizada distinta", actualizada.Observaciones);

        var solicitudLimpiando = new SolicitudDeOrdenDeCompra(
            ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Item de prueba", 10m, 100m)]);
        var respuestaPutLimpiando = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", solicitudLimpiando);
        var cuerpoPutLimpiando = await respuestaPutLimpiando.Content.ReadAsStringAsync();
        Assert.True(respuestaPutLimpiando.StatusCode == HttpStatusCode.OK, cuerpoPutLimpiando);
        var limpia = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpoPutLimpiando, OpcionesJson)!;
        Assert.Null(limpia.FechaEsperada);
        Assert.Null(limpia.Observaciones);

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var final = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == creada.Id);
            Assert.Null(final.FechaEsperada);
            Assert.Null(final.Observaciones);
        }
    }

    // ---- creación: numerada y pendiente ------------------------------------------------------------

    [Fact]
    public async Task LaOrdenNaceNumeradaYPendienteConNumeroPropioPorPuntoDeVenta()
    {
        var ctx = await PrepararAsync(nameof(LaOrdenNaceNumeradaYPendienteConNumeroPropioPorPuntoDeVenta));

        var primera = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        var segunda = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        var otroPuntoDeVenta = await CrearAsync(ctx.Admin, SolicitudSimple(ctx, idPuntoVenta: ctx.IdPuntoVenta2));

        Assert.Equal(EstadoOrdenCompra.Pendiente, primera.Estado);
        Assert.Equal(1, primera.Numero);
        Assert.Equal(2, segunda.Numero);
        Assert.Equal(1, otroPuntoDeVenta.Numero);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var persistida = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == primera.Id);
        Assert.Equal(1, persistida.Numero);
        Assert.Equal(EstadoOrdenCompra.Pendiente, persistida.Estado);
    }

    [Fact]
    public async Task DosCreacionesConcurrentesEnElMismoPuntoDeVentaDanNumerosDistintosSin409()
    {
        var ctx = await PrepararAsync(nameof(DosCreacionesConcurrentesEnElMismoPuntoDeVentaDanNumerosDistintosSin409));

        var respuestas = await Task.WhenAll(
            ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", SolicitudSimple(ctx)),
            ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", SolicitudSimple(ctx)));

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.Created, r.StatusCode));
        var numeros = new List<long?>();
        foreach (var respuesta in respuestas)
        {
            numeros.Add((await respuesta.Content.ReadFromJsonAsync<OrdenDeCompraEscrita>(OpcionesJson))!.Numero);
        }

        Assert.Equal(2, numeros.Distinct().Count());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UnaOrdenSinLineasEsRechazadaConOrdenCompraSinItems400(bool alEditar)
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenSinLineasEsRechazadaConOrdenCompraSinItems400) + alEditar);
        var existente = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        var respuesta = alEditar
            ? await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{existente.Id}", SolicitudSinItems(ctx))
            : await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", SolicitudSinItems(ctx));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("orden_compra_sin_items", problema.GetProperty("codigo").GetString());
    }

    /// <summary>Un reloj con offset real <c>-03:00</c>: si la inserción construyera <c>fecha_emision</c> sin pasar por la
    /// normalización a UTC, Npgsql rechazaría escribir un <c>timestamptz</c> con offset distinto de cero.</summary>
    [Fact]
    public async Task CrearConOffsetMenosTresPersisteElInstanteFijoExacto()
    {
        var instanteFijo = new DateTimeOffset(2026, 8, 19, 12, 0, 0, TimeSpan.Zero);
        var mismoInstanteConOffset = new DateTimeOffset(2026, 8, 19, 9, 0, 0, TimeSpan.FromHours(-3));
        Assert.Equal(instanteFijo, mismoInstanteConOffset);

        using var factoryConRelojFijo = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddSingleton<IRelojDelSistema>(new RelojFijo(mismoInstanteConOffset))));

        var ctx = await PrepararAsyncConFactory(
            nameof(CrearConOffsetMenosTresPersisteElInstanteFijoExacto), factoryConRelojFijo);
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var actual = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == creada.Id);
        Assert.Equal(instanteFijo, actual.FechaEmision);
    }

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    // ---- editar y anular: solo pendiente -----------------------------------------------------------

    private async Task ForzarEstadoAsync(Contexto ctx, int id, EstadoOrdenCompra estado)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var filas = await db.OrdenesCompra.Where(o => o.Id == id)
            .ExecuteUpdateAsync(s => s.SetProperty(o => o.Estado, estado));
        Assert.Equal(1, filas);
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Recibida)]
    [InlineData(EstadoOrdenCompra.Anulada)]
    public async Task EditarOAnularUnaOrdenQueNoEstaPendienteEsRechazada409(EstadoOrdenCompra estado)
    {
        var ctx = await PrepararAsync(nameof(EditarOAnularUnaOrdenQueNoEstaPendienteEsRechazada409) + estado);
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        await ForzarEstadoAsync(ctx, creada.Id, estado);

        var editar = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", SolicitudSimple(ctx, cantidad: 99m));
        Assert.Equal(HttpStatusCode.Conflict, editar.StatusCode);
        Assert.Equal(
            "orden_compra_no_editable",
            (await editar.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString());

        var anular = await ctx.Admin.PostAsync($"/api/ordenes-compra/{creada.Id}/anular", null);
        Assert.Equal(HttpStatusCode.Conflict, anular.StatusCode);
        Assert.Equal(
            "orden_compra_con_recepciones",
            (await anular.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString());

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(estado, (await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == creada.Id)).Estado);
        Assert.Equal(10m, (await db.ItemsOrdenCompra.AsNoTracking().FirstAsync(i => i.IdOrdenCompra == creada.Id)).CantidadPedida);
    }

    [Fact]
    public async Task AnularUnaOrdenPendienteConservaSuNumeroYLaDejaAnulada()
    {
        var ctx = await PrepararAsync(nameof(AnularUnaOrdenPendienteConservaSuNumeroYLaDejaAnulada));
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        var respuesta = await ctx.Admin.PostAsync($"/api/ordenes-compra/{creada.Id}/anular", null);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        var anulada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;

        Assert.Equal(EstadoOrdenCompra.Anulada, anulada.Estado);
        Assert.Equal(creada.Numero, anulada.Numero);
    }

    /// <summary>update-404-first: una orden inexistente responde 404 aunque el cuerpo sea inválido (sin líneas).</summary>
    [Fact]
    public async Task EditarUnaOrdenInexistenteResponde404AunqueElCuerpoSeaInvalido()
    {
        var ctx = await PrepararAsync(nameof(EditarUnaOrdenInexistenteResponde404AunqueElCuerpoSeaInvalido));

        var respuesta = await ctx.Admin.PutAsJsonAsync("/api/ordenes-compra/987654", SolicitudSinItems(ctx));

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    // ---- autorización — spot-check ------------------------------------------------------------------

    [Fact]
    public async Task VendedorEsBloqueadoEnElCicloDeEscrituraDeOrdenesDeCompra()
    {
        var ctx = await PrepararAsync(nameof(VendedorEsBloqueadoEnElCicloDeEscrituraDeOrdenesDeCompra));
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        var crear = await ctx.Vendedor.PostAsJsonAsync("/api/ordenes-compra", SolicitudSimple(ctx));
        Assert.Equal(HttpStatusCode.Forbidden, crear.StatusCode);

        var editar = await ctx.Vendedor.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", SolicitudSimple(ctx));
        Assert.Equal(HttpStatusCode.Forbidden, editar.StatusCode);

        var anular = await ctx.Vendedor.PostAsync($"/api/ordenes-compra/{creada.Id}/anular", null);
        Assert.Equal(HttpStatusCode.Forbidden, anular.StatusCode);
    }

    /// <summary>El punto de venta de una orden no se edita: su número es de la serie de ese punto de venta. Lo que llega en el
    /// cuerpo se rechaza, nunca se descarta en silencio.</summary>
    [Fact]
    public async Task EditarElPuntoDeVentaDeUnaOrdenEsRechazadoConOrdenCompraPuntoVentaInmutable400()
    {
        var ctx = await PrepararAsync(nameof(EditarElPuntoDeVentaDeUnaOrdenEsRechazadoConOrdenCompraPuntoVentaInmutable400));
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        var respuesta = await ctx.Admin.PutAsJsonAsync(
            $"/api/ordenes-compra/{creada.Id}", SolicitudSimple(ctx, cantidad: 99m, idPuntoVenta: ctx.IdPuntoVenta2));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal(
            "orden_compra_punto_venta_inmutable",
            (await respuesta.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString());

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var orden = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == creada.Id);
        Assert.Equal(ctx.IdPuntoVenta, orden.IdPuntoVenta);
        Assert.Equal(10m, (await db.ItemsOrdenCompra.AsNoTracking().FirstAsync(i => i.IdOrdenCompra == creada.Id)).CantidadPedida);
    }

    // ---- COMPATIBILIDAD_WEB_OC: la web anterior sigue funcionando; estas pruebas se retiran junto con la capa (S13-S15) ----

    private static async Task<JsonElement> LeerJsonAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement;
    }

    /// <summary>COMPATIBILIDAD_WEB_OC: `estado` viaja con el texto legado en escritura, detalle y listado, y el valor nuevo
    /// en `estadoOc`.</summary>
    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, "Enviada")]
    [InlineData(EstadoOrdenCompra.Parcial, "RecibidaParcial")]
    [InlineData(EstadoOrdenCompra.Recibida, "Cerrada")]
    [InlineData(EstadoOrdenCompra.Anulada, "Anulada")]
    public async Task CompatibilidadWebOcElEstadoViajaConTextoLegadoYElNuevoEnEstadoOc(EstadoOrdenCompra estado, string legado)
    {
        var ctx = await PrepararAsync(nameof(CompatibilidadWebOcElEstadoViajaConTextoLegadoYElNuevoEnEstadoOc) + estado);
        var creada = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", SolicitudSimple(ctx));
        var cuerpoCreada = await LeerJsonAsync(creada, HttpStatusCode.Created);
        var id = cuerpoCreada.GetProperty("id").GetInt32();
        Assert.Equal("Enviada", cuerpoCreada.GetProperty("estado").GetString());
        Assert.Equal("Pendiente", cuerpoCreada.GetProperty("estadoOc").GetString());
        await ForzarEstadoAsync(ctx, id, estado);

        var detalle = await LeerJsonAsync(await ctx.Admin.GetAsync($"/api/ordenes-compra/{id}"), HttpStatusCode.OK);
        Assert.Equal(legado, detalle.GetProperty("estado").GetString());
        Assert.Equal(estado.ToString(), detalle.GetProperty("estadoOc").GetString());

        var listado = await LeerJsonAsync(await ctx.Admin.GetAsync("/api/ordenes-compra"), HttpStatusCode.OK);
        var fila = listado.GetProperty("items").EnumerateArray().Single(o => o.GetProperty("id").GetInt32() == id);
        Assert.Equal(legado, fila.GetProperty("estado").GetString());
        Assert.Equal(estado.ToString(), fila.GetProperty("estadoOc").GetString());
    }

    /// <summary>COMPATIBILIDAD_WEB_OC: el filtro del listado acepta los nombres legados y los nuevos; Borrador ya no existe y no
    /// encuentra nada; un texto desconocido es 400.</summary>
    [Fact]
    public async Task CompatibilidadWebOcElFiltroDeEstadoAceptaNombresLegadosYNuevos()
    {
        var ctx = await PrepararAsync(nameof(CompatibilidadWebOcElFiltroDeEstadoAceptaNombresLegadosYNuevos));
        var pendiente = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        var recibida = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        await ForzarEstadoAsync(ctx, recibida.Id, EstadoOrdenCompra.Recibida);

        async Task<int[]> IdsAsync(string estado)
        {
            var pagina = await LeerJsonAsync(await ctx.Admin.GetAsync($"/api/ordenes-compra?estado={estado}"), HttpStatusCode.OK);
            return [.. pagina.GetProperty("items").EnumerateArray().Select(o => o.GetProperty("id").GetInt32())];
        }

        Assert.Equal([pendiente.Id], await IdsAsync("Enviada"));
        Assert.Equal([pendiente.Id], await IdsAsync("Pendiente"));
        Assert.Equal([recibida.Id], await IdsAsync("Cerrada"));
        Assert.Equal([recibida.Id], await IdsAsync("Recibida"));
        Assert.Empty(await IdsAsync("RecibidaParcial"));
        Assert.Empty(await IdsAsync("Borrador"));

        var invalido = await ctx.Admin.GetAsync("/api/ordenes-compra?estado=inventado");
        Assert.Equal(HttpStatusCode.BadRequest, invalido.StatusCode);
        Assert.Equal("estado_invalido", (await invalido.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString());
    }

    /// <summary>COMPATIBILIDAD_WEB_OC: enviar es un no-op idempotente mientras la orden está pendiente; no cambia nada.</summary>
    [Fact]
    public async Task CompatibilidadWebOcEnviarEsUnNoOpIdempotenteMientrasEstaPendiente()
    {
        var ctx = await PrepararAsync(nameof(CompatibilidadWebOcEnviarEsUnNoOpIdempotenteMientrasEstaPendiente));
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        for (var i = 0; i < 2; i++)
        {
            var cuerpo = await LeerJsonAsync(
                await ctx.Admin.PostAsync($"/api/ordenes-compra/{creada.Id}/enviar", null), HttpStatusCode.OK);
            Assert.Equal(creada.Id, cuerpo.GetProperty("id").GetInt32());
            Assert.Equal("Enviada", cuerpo.GetProperty("estado").GetString());
            Assert.Equal(creada.Numero, cuerpo.GetProperty("numero").GetInt64());
        }

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(EstadoOrdenCompra.Pendiente, (await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == creada.Id)).Estado);
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Recibida)]
    [InlineData(EstadoOrdenCompra.Anulada)]
    public async Task CompatibilidadWebOcEnviarUnaOrdenQueNoEstaPendienteEs409(EstadoOrdenCompra estado)
    {
        var ctx = await PrepararAsync(nameof(CompatibilidadWebOcEnviarUnaOrdenQueNoEstaPendienteEs409) + estado);
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));
        await ForzarEstadoAsync(ctx, creada.Id, estado);

        var cuerpo = await LeerJsonAsync(
            await ctx.Admin.PostAsync($"/api/ordenes-compra/{creada.Id}/enviar", null), HttpStatusCode.Conflict);

        Assert.Equal("orden_compra_no_enviable", cuerpo.GetProperty("codigo").GetString());
    }

    /// <summary>COMPATIBILIDAD_WEB_OC: el cierre manual se retiró: 409 con código claro, no 404; una orden inexistente sigue
    /// siendo 404 y el vendedor sigue bloqueado.</summary>
    [Fact]
    public async Task CompatibilidadWebOcCerrarResponde409CierreManualRetirado()
    {
        var ctx = await PrepararAsync(nameof(CompatibilidadWebOcCerrarResponde409CierreManualRetirado));
        var creada = await CrearAsync(ctx.Admin, SolicitudSimple(ctx));

        var cuerpo = await LeerJsonAsync(
            await ctx.Admin.PostAsync($"/api/ordenes-compra/{creada.Id}/cerrar", null), HttpStatusCode.Conflict);
        Assert.Equal("cierre_manual_retirado", cuerpo.GetProperty("codigo").GetString());

        Assert.Equal(HttpStatusCode.NotFound, (await ctx.Admin.PostAsync("/api/ordenes-compra/987654/cerrar", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await ctx.Admin.PostAsync("/api/ordenes-compra/987654/enviar", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await ctx.Vendedor.PostAsync($"/api/ordenes-compra/{creada.Id}/cerrar", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await ctx.Vendedor.PostAsync($"/api/ordenes-compra/{creada.Id}/enviar", null)).StatusCode);
    }

    [Fact]
    public async Task NoHayCambiosPendientesDeModeloRespectoDeLaMigracion()
    {
        using var _ = fixture.CreateClient();
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        Assert.False(db.Database.HasPendingModelChanges());
    }

    /// <summary>Variante de <see cref="PrepararAsync"/> que arranca el host desde un
    /// <c>WebApplicationFactory</c> ya configurado (p. ej. con <see cref="RelojFijo"/> inyectado) en
    /// vez del <see cref="fixture"/> por defecto — mismo criterio que
    /// <c>VencimientosReporteTests.PrepararAsync</c>.</summary>
    private async Task<Contexto> PrepararAsyncConFactory(
        string nombre, WebApplicationFactory<Program> factory)
    {
        using var root = factory.CreateClient();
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

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == resultado.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
        var puntoVenta2 = new PuntoVenta
        {
            IdTenant = resultado.IdTenant, IdEmpresa = idEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta2);
        await db.SaveChangesAsync();

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "OC-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = nombre, IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync();

        var articulo1 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-oc-1-{Guid.NewGuid():N}", Nombre = "OC Articulo 1",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo1);
        await db.SaveChangesAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, puntoVenta2.Id, admin, admin,
            proveedor.Id, articulo1.Id, articulo1.Id, mailAdmin, resultado.PasswordTemporal);
    }
}
