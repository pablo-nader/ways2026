using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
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
/// Anulación de la orden de compra (solo pendiente) y su interacción con la recepción: una orden con una compra confirmada
/// ligada no se anula, un borrador de compra ligado tampoco, y las carreras anular × confirmar y anular × ligar se resuelven
/// siempre del lado del libro. Incluye la matriz de autorización de las tres rutas de escritura.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesCompraAnulacionTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordUsuario = "una-contraseña-larga";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, HttpClient Admin, string MailAdmin, string PasswordAdmin,
        int IdProveedor, int IdArticulo, int IdArticulo2, int IdAlicuotaIva21, int IdTipoCFA, int IdEmpleadoAdmin);

    /// <summary>Decisión 13 (tasks.md): ids deliberadamente desincronizados.</summary>
    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);
        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Cierre-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();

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

        var articulo1 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-cie-1-{Guid.NewGuid():N}", Nombre = "Cierre Articulo 1",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var articulo2 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-cie-2-{Guid.NewGuid():N}", Nombre = "Cierre Articulo 2",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.AddRange(articulo1, articulo2);
        await db.SaveChangesAsync();

        var idTipoCFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
        var idEmpleadoAdmin = await db.Usuarios.Where(u => u.Mail == mailAdmin).Select(u => u.Id).FirstAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, admin, mailAdmin, resultado.PasswordTemporal,
            proveedor.Id, articulo1.Id, articulo2.Id, idAlicuotaIva21, idTipoCFA, idEmpleadoAdmin);
    }

    private async Task<HttpClient> CrearUsuarioConRolAsync(Contexto ctx, string nombre, RolConocido rol)
    {
        var mail = $"{nombre.ToLowerInvariant()}@ways.test";
        var alta = await ctx.Admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario(nombre, mail, (int)rol, PasswordUsuario));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);

        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, PasswordUsuario));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    // ---- helpers: órdenes de compra ----------------------------------------------------------------

    private static SolicitudDeOrdenDeCompra SolicitudDeOrdenSimple(
        Contexto ctx, decimal cantidad = 10m, decimal? costo = 100m, int? idArticulo = null) =>
        new(
            ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
            [new LineaDeOrdenSolicitada(idArticulo ?? ctx.IdArticulo, "Item de orden", cantidad, costo)]);

    private static async Task<OrdenDeCompraEscrita> CrearBorradorDeOrdenAsync(
        Contexto ctx, SolicitudDeOrdenDeCompra? solicitud = null, HttpClient? cliente = null)
    {
        var respuesta = await (cliente ?? ctx.Admin).PostAsJsonAsync("/api/ordenes-compra", solicitud ?? SolicitudDeOrdenSimple(ctx));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;
    }

    private static async Task<OrdenDeCompraEscrita> CrearOrdenAsync(
        Contexto ctx, decimal cantidad = 10m, decimal? costo = 100m, int? idArticulo = null) =>
        await CrearBorradorDeOrdenAsync(ctx, SolicitudDeOrdenSimple(ctx, cantidad, costo, idArticulo));

    private static async Task<HttpResponseMessage> AnularHttpAsync(Contexto ctx, int id, HttpClient? cliente = null) =>
        await (cliente ?? ctx.Admin).PostAsync($"/api/ordenes-compra/{id}/anular", null);

    // ---- helpers: comprobantes de compra (ligadura, slices 1-3) --------------------------------------

    private static SolicitudDeCompra SolicitudDeCompraSimple(
        Contexto ctx, decimal unidades, int? idOrdenCompra, int? idArticulo = null) =>
        new(
            ctx.IdProveedor, ctx.IdTipoCFA, ctx.IdPuntoVenta, DatosDePrueba.NumeroExternoUnico(), DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(idArticulo ?? ctx.IdArticulo, "Item de recepción", unidades, null, null, 100m, 0m, ctx.IdAlicuotaIva21, false)],
            idOrdenCompra);

    private static async Task<(HttpStatusCode Estado, CompraDetalle? Compra)> CrearBorradorDeCompraAsync(
        Contexto ctx, SolicitudDeCompra solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        if (respuesta.StatusCode != HttpStatusCode.Created)
        {
            return (respuesta.StatusCode, null);
        }

        return (respuesta.StatusCode, await respuesta.Content.ReadFromJsonAsync<CompraDetalle>(OpcionesJson));
    }

    private static async Task<HttpResponseMessage> ConfirmarCompraHttpAsync(Contexto ctx, int id, HttpClient? cliente = null) =>
        await (cliente ?? ctx.Admin).PostAsync($"/api/compras/{id}/confirmar", null);

    private static async Task<CompraDetalle> ConfirmarCompraAsync(Contexto ctx, int id)
    {
        var respuesta = await ConfirmarCompraHttpAsync(ctx, id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<HttpResponseMessage> AnularCompraHttpAsync(Contexto ctx, int id) =>
        await ctx.Admin.PostAsync($"/api/compras/{id}/anular", null);

    private async Task<OrdenCompra> LeerOrdenAsync(Contexto ctx, int idOrdenCompra)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        return await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == idOrdenCompra);
    }

    /// <summary>Siembra directa por EF una orden anulada: el estado de la fila es lo que el guard interpreta, no el camino
    /// que la produjo.</summary>
    private async Task<int> SembrarOrdenAnuladaAsync(Contexto ctx)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var orden = new OrdenCompra
        {
            IdTenant = ctx.IdTenant, IdPuntoVenta = ctx.IdPuntoVenta, IdProveedor = ctx.IdProveedor,
            IdEmpleado = ctx.IdEmpleadoAdmin, Numero = 901L, FechaEmision = ahora,
            Estado = EstadoOrdenCompra.Anulada, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.OrdenesCompra.Add(orden);
        await db.SaveChangesAsync();
        return orden.Id;
    }

    // ================================================================================================
    // task 4.7/4.9/4.16: anulación gobernada por el libro
    // ================================================================================================

    [Fact]
    public async Task UnaOrdenCuyaUnicaRecepcionFueAnuladaPuedeAnularseElla()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenCuyaUnicaRecepcionFueAnuladaPuedeAnularseElla));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);

        var (estadoCreacion, creada) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idOrdenCompra: orden.Id));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);
        var confirmada = await ConfirmarCompraAsync(ctx, creada!.Id);
        Assert.Equal(EstadoOrdenCompra.Recibida, (await LeerOrdenAsync(ctx, orden.Id)).Estado);

        var anulacionCompra = await AnularCompraHttpAsync(ctx, confirmada.Id);
        Assert.Equal(HttpStatusCode.OK, anulacionCompra.StatusCode);
        // Sin recepción confirmada la proyección la devuelve a `pendiente`.
        Assert.Equal(EstadoOrdenCompra.Pendiente, (await LeerOrdenAsync(ctx, orden.Id)).Estado);

        var respuesta = await AnularHttpAsync(ctx, orden.Id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        var anulada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;
        Assert.Equal(EstadoOrdenCompra.Anulada, anulada.Estado);

        Assert.Equal(EstadoOrdenCompra.Anulada, (await LeerOrdenAsync(ctx, orden.Id)).Estado);
    }

    [Fact]
    public async Task UnaOrdenConRecepcionEfectivaNoPuedeAnularse409()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenConRecepcionEfectivaNoPuedeAnularse409));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);

        var (estadoCreacion, creada) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 4m, idOrdenCompra: orden.Id));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);
        await ConfirmarCompraAsync(ctx, creada!.Id);
        Assert.Equal(EstadoOrdenCompra.Parcial, (await LeerOrdenAsync(ctx, orden.Id)).Estado);

        var respuesta = await AnularHttpAsync(ctx, orden.Id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Conflict, cuerpo);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpo, OpcionesJson);
        Assert.Equal("orden_compra_con_recepciones", problema.GetProperty("codigo").GetString());

        Assert.Equal(EstadoOrdenCompra.Parcial, (await LeerOrdenAsync(ctx, orden.Id)).Estado);
    }

    [Fact]
    public async Task UnaOrdenConBorradorLigadoConfirmableNoPuedeAnularse409()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenConBorradorLigadoConfirmableNoPuedeAnularse409));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);

        var (estadoCreacion, creada) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 4m, idOrdenCompra: orden.Id));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);

        var respuesta = await AnularHttpAsync(ctx, orden.Id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Conflict, cuerpo);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpo, OpcionesJson);
        Assert.Equal("orden_compra_con_recepciones", problema.GetProperty("codigo").GetString());

        Assert.Equal(EstadoOrdenCompra.Pendiente, (await LeerOrdenAsync(ctx, orden.Id)).Estado);

        // El borrador sigue confirmable — anular no lo tocó.
        var confirmar = await ConfirmarCompraHttpAsync(ctx, creada!.Id);
        Assert.Equal(HttpStatusCode.OK, confirmar.StatusCode);
    }

    [Fact]
    public async Task AnularUnaOrdenYaAnuladaEsRechazada409()
    {
        var ctx = await PrepararAsync(nameof(AnularUnaOrdenYaAnuladaEsRechazada409));
        var id = await SembrarOrdenAnuladaAsync(ctx);

        var respuesta = await AnularHttpAsync(ctx, id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Conflict, cuerpo);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpo, OpcionesJson);
        Assert.Equal("orden_compra_con_recepciones", problema.GetProperty("codigo").GetString());
    }

    /// <summary>Verifica el guard existente de slice 3
    /// (<c>EscriturasDeOrdenDeCompra.BloquearYExigirRecibibleAsync</c>,
    /// <c>ServicioDeComprasLigaduraTests.ConfirmarContraUnaOrdenAnuladaEsRechazada409SinEscribirNada</c>)
    /// contra una OC REALMENTE anulada por el endpoint nuevo de esta slice (<c>POST /anular</c>),
    /// no sembrada por EF como hace el test de slice 3 — el primer camino end-to-end que puede
    /// producir esta combinación sin bypass. Igual que en slice 3, el comprobante ligado-borrador
    /// tiene que sembrarse por EF porque no hay forma honesta de ligar un borrador a una OC ya
    /// anulada (<c>ExigirOrdenLigableAsync</c> lo rechaza en el link).</summary>
    [Fact]
    public async Task ConfirmarUnaRecepcionLigadaAUnaOrdenRealmenteAnuladaPorElEndpointEsRechazada409()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaRecepcionLigadaAUnaOrdenRealmenteAnuladaPorElEndpointEsRechazada409));
        var creada = await CrearBorradorDeOrdenAsync(ctx);

        var anular = await AnularHttpAsync(ctx, creada.Id);
        Assert.Equal(HttpStatusCode.OK, anular.StatusCode);
        Assert.Equal(EstadoOrdenCompra.Anulada, (await LeerOrdenAsync(ctx, creada.Id)).Estado);

        int idComprobante;
        var ahora = DateTimeOffset.UtcNow;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var comprobante = new ComprobanteCompra
            {
                IdTenant = ctx.IdTenant, IdProveedor = ctx.IdProveedor, IdTipoComprobante = ctx.IdTipoCFA,
                NumeroExterno = DatosDePrueba.NumeroExternoUnico(), FechaComprobante = DateOnly.FromDateTime(DateTime.UtcNow),
                IdPuntoVenta = ctx.IdPuntoVenta, IdEmpleado = ctx.IdEmpleadoAdmin,
                Subtotal = 1000m, DescuentoTotal = 0m, Total = 1000m, IvaTotal = 210m,
                Estado = EstadoCompra.Borrador, IdOrdenCompra = creada.Id, CreatedAt = ahora, UpdatedAt = ahora
            };
            db.ComprobantesCompra.Add(comprobante);
            await db.SaveChangesAsync();
            idComprobante = comprobante.Id;

            db.ItemsComprobanteCompra.Add(new ItemComprobanteCompra
            {
                IdTenant = ctx.IdTenant, IdComprobanteCompra = idComprobante, Orden = 1, IdArticulo = ctx.IdArticulo,
                Descripcion = "Item de recepción (OC anulada de verdad)", Cantidad = 5m,
                CostoUnitario = 100m, Descuento = 0m, IdAlicuotaIva = ctx.IdAlicuotaIva21, PorcentajeIva = 21m,
                Total = 605m
            });
            await db.SaveChangesAsync();
        }

        var respuesta = await ConfirmarCompraHttpAsync(ctx, idComprobante);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Conflict, cuerpo);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpo, OpcionesJson);
        Assert.Equal("orden_compra_anulada", problema.GetProperty("codigo").GetString());
    }

    // ================================================================================================
    // task 4.10 / mutation target #33 (segunda cláusula) / decisión 20.2: RACE 1 — anular OC ×
    // confirmar el comprobante ligado, en AMBOS órdenes (interceptor). Ver doc-comment de la clase.
    // ================================================================================================

    /// <summary>Orden 1: <c>anular</c> pausada justo tras abrir su transacción — <c>confirmar</c>
    /// corre y comitea PRIMERO (mueve la OC vía <see cref="EscriturasDeOrdenDeCompra"/>). Al
    /// reanudar, el statement 1 de <c>anular</c> ve el estado YA proyectado (fuera de
    /// <c>('borrador','enviada')</c>) y rechaza.</summary>
    [Fact]
    public async Task AnularPierdeCuandoConfirmarComitePrimeroMientrasAnularEstaPausada()
    {
        var ctx = await PrepararAsync(nameof(AnularPierdeCuandoConfirmarComitePrimeroMientrasAnularEstaPausada));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);
        var (estadoCreacion, creada) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idOrdenCompra: orden.Id));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);

        var transaccionIniciada = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var puedeContinuar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var interceptor = new InterceptorDePausaTrasIniciarLaTransaccion(transaccionIniciada, puedeContinuar);

        await using var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(interceptor))));

        using var clienteAnular = factory.CreateClient();
        var login = await clienteAnular.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var tareaAnular = clienteAnular.PostAsync($"/api/ordenes-compra/{orden.Id}/anular", null);
        await transaccionIniciada.Task;

        var respuestaConfirmar = await ConfirmarCompraHttpAsync(ctx, creada!.Id);
        var cuerpoConfirmar = await respuestaConfirmar.Content.ReadAsStringAsync();
        Assert.True(respuestaConfirmar.StatusCode == HttpStatusCode.OK, cuerpoConfirmar);

        puedeContinuar.TrySetResult();

        var respuestaAnular = await tareaAnular;
        var cuerpoAnular = await respuestaAnular.Content.ReadAsStringAsync();
        Assert.True(respuestaAnular.StatusCode == HttpStatusCode.Conflict, cuerpoAnular);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpoAnular, OpcionesJson);
        Assert.Equal("orden_compra_con_recepciones", problema.GetProperty("codigo").GetString());

        Assert.Equal(EstadoOrdenCompra.Recibida, (await LeerOrdenAsync(ctx, orden.Id)).Estado);
    }

    /// <summary>Orden 2: <c>confirmar</c> pausada justo tras abrir su transacción —
    /// <c>anular</c> corre PRIMERO, completa sus 4 statements. Su statement 3 (EXISTS lock-free)
    /// encuentra el comprobante TODAVÍA 'borrador' (el UPDATE de confirmar sigue sin comitear,
    /// invisible bajo READ COMMITTED) y rechaza — <c>anular</c> hace rollback, libera el lock. Al
    /// reanudar, <c>confirmar</c> ve el estado SIN CAMBIOS (todavía enviada, nunca anulada) y
    /// completa con éxito.</summary>
    [Fact]
    public async Task AnularPierdeCuandoIntentaPrimeroMientrasConfirmarEstaPausada()
    {
        var ctx = await PrepararAsync(nameof(AnularPierdeCuandoIntentaPrimeroMientrasConfirmarEstaPausada));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);
        var (estadoCreacion, creada) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idOrdenCompra: orden.Id));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);

        var transaccionIniciada = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var puedeContinuar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var interceptor = new InterceptorDePausaTrasIniciarLaTransaccion(transaccionIniciada, puedeContinuar);

        await using var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(interceptor))));

        using var clienteConfirmar = factory.CreateClient();
        var login = await clienteConfirmar.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var tareaConfirmar = clienteConfirmar.PostAsync($"/api/compras/{creada!.Id}/confirmar", null);
        await transaccionIniciada.Task;

        var respuestaAnular = await AnularHttpAsync(ctx, orden.Id);
        var cuerpoAnular = await respuestaAnular.Content.ReadAsStringAsync();
        Assert.True(respuestaAnular.StatusCode == HttpStatusCode.Conflict, cuerpoAnular);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpoAnular, OpcionesJson);
        Assert.Equal("orden_compra_con_recepciones", problema.GetProperty("codigo").GetString());

        puedeContinuar.TrySetResult();

        var respuestaConfirmar = await tareaConfirmar;
        var cuerpoConfirmar = await respuestaConfirmar.Content.ReadAsStringAsync();
        Assert.True(respuestaConfirmar.StatusCode == HttpStatusCode.OK, cuerpoConfirmar);

        Assert.Equal(EstadoOrdenCompra.Recibida, (await LeerOrdenAsync(ctx, orden.Id)).Estado);
    }

    // ================================================================================================
    // decisión 20.2: RACE 2 — ligar un borrador (PUT, ExigirOrdenLigableAsync FOR SHARE) × anular
    // la OC (FOR UPDATE, statement 1). Genuinamente bidireccional: quien tome el lock de la fila
    // primero decide, nunca deadlock (SHARE/UPDATE sobre la MISMA fila — un solo recurso, sin ciclo).
    // ================================================================================================

    /// <summary>Orden A: el PUT que liga (bajo <c>ActualizarBorradorAsync</c>'s transacción, real
    /// TOCTOU guard — design T3) pausado justo tras abrir su transacción. <c>anular</c> corre
    /// PRIMERO y comitea sin contención (nada ligado todavía) — luego el PUT reanuda, su
    /// <c>ExigirOrdenLigableAsync</c> ve <c>estado='anulada'</c> fresco y rechaza.</summary>
    [Fact]
    public async Task AnularGanaLaCarreraCuandoElPutQueLigaEstaPausado()
    {
        var ctx = await PrepararAsync(nameof(AnularGanaLaCarreraCuandoElPutQueLigaEstaPausado));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);
        var (estadoCreacion, borrador) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 5m, idOrdenCompra: null));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);

        var transaccionIniciada = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var puedeContinuar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var interceptor = new InterceptorDePausaTrasIniciarLaTransaccion(transaccionIniciada, puedeContinuar);

        await using var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(interceptor))));

        using var clientePut = factory.CreateClient();
        var login = await clientePut.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var solicitudRelink = SolicitudDeCompraSimple(ctx, unidades: 5m, idOrdenCompra: orden.Id);
        var tareaPut = clientePut.PutAsJsonAsync($"/api/compras/{borrador!.Id}", solicitudRelink);
        await transaccionIniciada.Task;

        var respuestaAnular = await AnularHttpAsync(ctx, orden.Id);
        var cuerpoAnular = await respuestaAnular.Content.ReadAsStringAsync();
        Assert.True(respuestaAnular.StatusCode == HttpStatusCode.OK, cuerpoAnular);

        puedeContinuar.TrySetResult();

        var respuestaPut = await tareaPut;
        var cuerpoPut = await respuestaPut.Content.ReadAsStringAsync();
        Assert.True(respuestaPut.StatusCode == HttpStatusCode.Conflict, cuerpoPut);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpoPut, OpcionesJson);
        Assert.Equal("orden_compra_anulada", problema.GetProperty("codigo").GetString());

        Assert.Equal(EstadoOrdenCompra.Anulada, (await LeerOrdenAsync(ctx, orden.Id)).Estado);
    }

    /// <summary>Orden B: <c>anular</c> pausada justo tras abrir su transacción. El PUT que liga
    /// corre PRIMERO — su <c>FOR SHARE</c> ve <c>estado='enviada'</c> (todavía), liga, comitea,
    /// libera el <c>FOR SHARE</c>. Al reanudar, <c>anular</c> toma el <c>FOR UPDATE</c> (ahora
    /// libre) y su statement 3 encuentra el comprobante recién ligado, todavía 'borrador' →
    /// rechaza.</summary>
    [Fact]
    public async Task ElPutQueLigaGanaLaCarreraCuandoAnularEstaPausada()
    {
        var ctx = await PrepararAsync(nameof(ElPutQueLigaGanaLaCarreraCuandoAnularEstaPausada));
        var orden = await CrearOrdenAsync(ctx, cantidad: 10m);
        var (estadoCreacion, borrador) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 5m, idOrdenCompra: null));
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);

        var transaccionIniciada = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var puedeContinuar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var interceptor = new InterceptorDePausaTrasIniciarLaTransaccion(transaccionIniciada, puedeContinuar);

        await using var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(interceptor))));

        using var clienteAnular = factory.CreateClient();
        var login = await clienteAnular.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var tareaAnular = clienteAnular.PostAsync($"/api/ordenes-compra/{orden.Id}/anular", null);
        await transaccionIniciada.Task;

        var solicitudRelink = SolicitudDeCompraSimple(ctx, unidades: 5m, idOrdenCompra: orden.Id);
        var respuestaPut = await ctx.Admin.PutAsJsonAsync($"/api/compras/{borrador!.Id}", solicitudRelink);
        var cuerpoPut = await respuestaPut.Content.ReadAsStringAsync();
        Assert.True(respuestaPut.StatusCode == HttpStatusCode.OK, cuerpoPut);

        puedeContinuar.TrySetResult();

        var respuestaAnular = await tareaAnular;
        var cuerpoAnular = await respuestaAnular.Content.ReadAsStringAsync();
        Assert.True(respuestaAnular.StatusCode == HttpStatusCode.Conflict, cuerpoAnular);
        var problema = JsonSerializer.Deserialize<JsonElement>(cuerpoAnular, OpcionesJson);
        Assert.Equal("orden_compra_con_recepciones", problema.GetProperty("codigo").GetString());

        Assert.Equal(EstadoOrdenCompra.Pendiente, (await LeerOrdenAsync(ctx, orden.Id)).Estado);
    }

    // ================================================================================================
    // matriz de autorización — las TRES rutas de escritura
    // ================================================================================================

    [Fact]
    public async Task VendedorEsRechazadoEnLasTresRutasDeEscrituraDeOrdenesDeCompra()
    {
        var ctx = await PrepararAsync(nameof(VendedorEsRechazadoEnLasTresRutasDeEscrituraDeOrdenesDeCompra));
        using var vendedor = await CrearUsuarioConRolAsync(ctx, "vendedor-matriz-oc", RolConocido.Vendedor);
        var creada = await CrearBorradorDeOrdenAsync(ctx);

        var crear = await vendedor.PostAsJsonAsync("/api/ordenes-compra", SolicitudDeOrdenSimple(ctx));
        Assert.Equal(HttpStatusCode.Forbidden, crear.StatusCode);

        var editar = await vendedor.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", SolicitudDeOrdenSimple(ctx));
        Assert.Equal(HttpStatusCode.Forbidden, editar.StatusCode);

        var anular = await vendedor.PostAsync($"/api/ordenes-compra/{creada.Id}/anular", null);
        Assert.Equal(HttpStatusCode.Forbidden, anular.StatusCode);
    }

    [Fact]
    public async Task SupervisorEsRechazadoEnLasTresRutasDeEscrituraDeOrdenesDeCompra()
    {
        var ctx = await PrepararAsync(nameof(SupervisorEsRechazadoEnLasTresRutasDeEscrituraDeOrdenesDeCompra));
        using var supervisor = await CrearUsuarioConRolAsync(ctx, "supervisor-matriz-oc", RolConocido.Supervisor);
        var creada = await CrearBorradorDeOrdenAsync(ctx);

        var crear = await supervisor.PostAsJsonAsync("/api/ordenes-compra", SolicitudDeOrdenSimple(ctx));
        Assert.Equal(HttpStatusCode.Forbidden, crear.StatusCode);

        var editar = await supervisor.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", SolicitudDeOrdenSimple(ctx));
        Assert.Equal(HttpStatusCode.Forbidden, editar.StatusCode);

        var anular = await supervisor.PostAsync($"/api/ordenes-compra/{creada.Id}/anular", null);
        Assert.Equal(HttpStatusCode.Forbidden, anular.StatusCode);
    }

    [Fact]
    public async Task AdminEjerceElCicloCompletoDeEscrituraDeOrdenesDeCompra()
    {
        var ctx = await PrepararAsync(nameof(AdminEjerceElCicloCompletoDeEscrituraDeOrdenesDeCompra));

        var creada = await CrearBorradorDeOrdenAsync(ctx);

        var editar = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", SolicitudDeOrdenSimple(ctx));
        Assert.Equal(HttpStatusCode.OK, editar.StatusCode);

        var anular = await ctx.Admin.PostAsync($"/api/ordenes-compra/{creada.Id}/anular", null);
        Assert.Equal(HttpStatusCode.OK, anular.StatusCode);
    }

    private static async Task<OrdenDeCompraEscrita> CrearBorradorDeOrdenAsync(Contexto ctx, int? idArticulo) =>
        await CrearBorradorDeOrdenAsync(ctx, SolicitudDeOrdenSimple(ctx, idArticulo: idArticulo));

    // ================================================================================================
    // aislamiento entre tenants — editar/anular una OC de OTRO tenant es 404 (ADR-8)
    // ================================================================================================

    [Fact]
    public async Task EditarYAnularUnaOrdenDeOtroTenantEsRechazadaComo404()
    {
        var tenantA = await PrepararAsync(nameof(EditarYAnularUnaOrdenDeOtroTenantEsRechazadaComo404) + "-A");
        var tenantB = await PrepararAsync(nameof(EditarYAnularUnaOrdenDeOtroTenantEsRechazadaComo404) + "-B");
        var ordenDeA = await CrearOrdenAsync(tenantA);

        var editar = await tenantB.Admin.PutAsJsonAsync($"/api/ordenes-compra/{ordenDeA.Id}", SolicitudDeOrdenSimple(tenantB));
        Assert.Equal(HttpStatusCode.NotFound, editar.StatusCode);

        var anular = await tenantB.Admin.PostAsync($"/api/ordenes-compra/{ordenDeA.Id}/anular", null);
        Assert.Equal(HttpStatusCode.NotFound, anular.StatusCode);
    }

    // ================================================================================================
    // task 4.12: no-regresión — ComprasLifecycleTests/ComprasAnulacionYConcurrenciaTests intactos.
    // Verificado por git diff --stat, no por un assert acá (ver PR body).
    // ================================================================================================

    // task 4.13: cuenta-corriente-de-proveedores untouched — verificado por git diff --stat.

    // ================================================================================================
    // task 4.18: gate guard — ninguna DDL nueva
    // ================================================================================================

    [Fact]
    public async Task NoHayCambiosPendientesDeModeloEnLaSlice4()
    {
        using var _ = fixture.CreateClient();
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        Assert.False(db.Database.HasPendingModelChanges());
    }
}
