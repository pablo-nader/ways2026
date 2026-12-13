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
/// stage-16-ordenes-de-compra, Slice 3 (tasks 3.12-3.38; design: Transactions — CONFIRMAR
/// COMPRA/ANULAR COMPRA; decisiones 1, 2, 3, 5, 8, 9). La ligadura OC↔comprobante +
/// <c>EscriturasDeOrdenDeCompra.ProyectarEstadoAsync</c>/<c>BloquearYExigirNoAnuladaAsync</c>
/// llamadas desde <c>ServicioDeCompras.EjecutarConfirmarAsync</c>/<c>EjecutarAnulacionAsync</c>.
///
/// DEVIATION registrada (decisión 15 de tasks.md): la mitad "anular OC × confirmar reception" del
/// binding gate test (c) (task 3.22) NO puede implementarse en esta slice — <c>POST
/// /api/ordenes-compra/{id}/anular</c> y <c>ServicioDeOrdenesDeCompra.AnularAsync</c> son tareas de
/// la SLICE 4 (tasks.md, Slice 4, task 4.2/4.3); no existe ningún camino de escritura de anulación
/// de OC en el árbol de esta slice para correr esa carrera. La mitad "confirm × confirm" SÍ se
/// implementa acá (es la prueba central de decisión 2: dos statements separados bajo
/// <c>READ COMMITTED</c>). Los escenarios que necesitan una OC ya <c>anulada</c> (tasks 3.15, 3.19)
/// se siembran directo por EF — el estado de la fila, no el camino que la produjo, es lo que
/// <c>ExigirOrdenLigableAsync</c>/<c>BloquearYExigirNoAnuladaAsync</c> interpretan.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ServicioDeComprasLigaduraTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdProveedor2, int IdArticulo,
        int IdArticulo2, int IdAlicuotaIva21, int IdTipoCFA, int IdEmpleadoAdmin, string MailAdmin, string PasswordAdmin);

    /// <summary>Decisión 13 (tasks.md): ids deliberadamente desincronizados — cada entidad nace en
    /// su propia tabla, ninguna forzada a alinearse con otra.</summary>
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

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Ligadura-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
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
        var proveedor2 = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(),
            IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-otro", IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.AddRange(proveedor, proveedor2);
        await db.SaveChangesAsync();

        var articulo1 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-lig-1-{Guid.NewGuid():N}", Nombre = "Ligadura Articulo 1",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var articulo2 = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-lig-2-{Guid.NewGuid():N}", Nombre = "Ligadura Articulo 2",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.AddRange(articulo1, articulo2);
        await db.SaveChangesAsync();

        var idTipoCFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
        var idEmpleadoAdmin = await db.Usuarios.Where(u => u.Mail == mailAdmin).Select(u => u.Id).FirstAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, admin, proveedor.Id, proveedor2.Id, articulo1.Id, articulo2.Id,
            idAlicuotaIva21, idTipoCFA, idEmpleadoAdmin, mailAdmin, resultado.PasswordTemporal);
    }

    // ---- helpers: órdenes de compra (slice 2, vía HTTP) ------------------------------------------

    private static SolicitudDeOrdenDeCompra SolicitudDeOrdenSimple(
        Contexto ctx, decimal cantidad = 10m, decimal? costo = 100m, int? idArticulo = null, int? idProveedor = null) =>
        new(
            idProveedor ?? ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
            [new LineaDeOrdenSolicitada(idArticulo ?? ctx.IdArticulo, "Item de orden", cantidad, costo)]);

    private static async Task<OrdenDeCompraEscrita> CrearBorradorDeOrdenAsync(Contexto ctx, SolicitudDeOrdenDeCompra solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;
    }

    private static async Task<OrdenDeCompraEscrita> CrearYEnviarOrdenAsync(
        Contexto ctx, decimal cantidad = 10m, decimal? costo = 100m, int? idArticulo = null, int? idProveedor = null) =>
        await CrearBorradorDeOrdenAsync(ctx, SolicitudDeOrdenSimple(ctx, cantidad, costo, idArticulo, idProveedor));

    /// <summary>Simula un dato heredado del modelo anterior: la orden vuelve a pendiente por fuera de la proyección.</summary>
    private async Task ReabrirOrdenAsync(Contexto ctx, int idOrdenCompra)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        await db.OrdenesCompra.Where(o => o.Id == idOrdenCompra)
            .ExecuteUpdateAsync(x => x.SetProperty(o => o.Estado, EstadoOrdenCompra.Pendiente));
    }

    /// <summary>Siembra directa por EF — el único camino disponible en esta slice para una OC
    /// <c>anulada</c> (<c>POST /{id}/anular</c> es slice 4, ver el doc-comment de la clase). El
    /// estado de la fila es lo que el guard interpreta, no el camino que la produjo.</summary>
    private async Task<int> SembrarOrdenAnuladaAsync(Contexto ctx)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var ahora = DateTimeOffset.UtcNow;
        var orden = new OrdenCompra
        {
            IdTenant = ctx.IdTenant, IdPuntoVenta = ctx.IdPuntoVenta, IdProveedor = ctx.IdProveedor,
            IdEmpleado = ctx.IdEmpleadoAdmin, Numero = 999, FechaEmision = ahora,
            Estado = EstadoOrdenCompra.Anulada, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.OrdenesCompra.Add(orden);
        await db.SaveChangesAsync();
        return orden.Id;
    }

    // ---- helpers: comprobantes de compra (slices 1-2, ya existentes; el link es esta slice) ------

    private static SolicitudDeCompra SolicitudDeCompraSimple(
        Contexto ctx, decimal unidades = 10m, decimal costoUnitario = 100m, int? idArticulo = null,
        int? idOrdenCompra = null, string? numeroExterno = null) =>
        new(
            ctx.IdProveedor, ctx.IdTipoCFA, ctx.IdPuntoVenta, numeroExterno ?? DatosDePrueba.NumeroExternoUnico(), DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(idArticulo ?? ctx.IdArticulo, "Item de recepción", unidades, null, null, costoUnitario, 0m, ctx.IdAlicuotaIva21, false)],
            idOrdenCompra);

    private static async Task<(HttpStatusCode Estado, CompraDetalle? Compra, JsonElement? Problema)> CrearBorradorDeCompraAsync(
        Contexto ctx, SolicitudDeCompra solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        if (respuesta.StatusCode != HttpStatusCode.Created)
        {
            return (respuesta.StatusCode, null, await respuesta.Content.ReadFromJsonAsync<JsonElement>());
        }

        return (respuesta.StatusCode, await respuesta.Content.ReadFromJsonAsync<CompraDetalle>(OpcionesJson), null);
    }

    private static async Task<HttpResponseMessage> ConfirmarCompraHttpAsync(Contexto ctx, int id) =>
        await ctx.Admin.PostAsync($"/api/compras/{id}/confirmar", null);

    private static async Task<CompraDetalle> ConfirmarCompraAsync(Contexto ctx, int id)
    {
        var respuesta = await ConfirmarCompraHttpAsync(ctx, id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<HttpResponseMessage> AnularCompraHttpAsync(Contexto ctx, int id) =>
        await ctx.Admin.PostAsync($"/api/compras/{id}/anular", null);

    /// <summary>Crea + confirma una recepción ligada a <paramref name="idOrdenCompra"/> en un solo
    /// paso — la forma que casi todos los tests de proyección necesitan.</summary>
    private static async Task<CompraDetalle> CrearYConfirmarRecepcionAsync(
        Contexto ctx, int idOrdenCompra, decimal unidades, int? idArticulo = null)
    {
        var (estado, creada, problema) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades, idArticulo: idArticulo, idOrdenCompra: idOrdenCompra));
        Assert.True(estado == HttpStatusCode.Created, problema?.ToString() ?? estado.ToString());
        return await ConfirmarCompraAsync(ctx, creada!.Id);
    }

    private async Task<EstadoOrdenCompra> LeerEstadoDeOrdenAsync(Contexto ctx, int idOrdenCompra)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        return (await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == idOrdenCompra)).Estado;
    }

    private async Task<OrdenCompra> LeerOrdenAsync(Contexto ctx, int idOrdenCompra)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        return await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == idOrdenCompra);
    }

    // ================================================================================================
    // task 3.13-3.16: ligadura happy/blocked paths + state-gating + freeze + round-trip
    // ================================================================================================

    [Fact]
    public async Task UnBorradorLigaAUnaOrdenEnviadaYPersiste()
    {
        var ctx = await PrepararAsync(nameof(UnBorradorLigaAUnaOrdenEnviadaYPersiste));
        var orden = await CrearYEnviarOrdenAsync(ctx);

        var (estado, creada, problema) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id));
        Assert.True(estado == HttpStatusCode.Created, problema?.ToString());
        Assert.Equal(orden.Id, creada!.IdOrdenCompra);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var persistido = await db.ComprobantesCompra.AsNoTracking().FirstAsync(c => c.Id == creada.Id);
        Assert.Equal(orden.Id, persistido.IdOrdenCompra);
    }

    [Fact]
    public async Task UnProveedorNoCoincidenteNoPuedeLigar()
    {
        var ctx = await PrepararAsync(nameof(UnProveedorNoCoincidenteNoPuedeLigar));
        var orden = await CrearYEnviarOrdenAsync(ctx); // dueña de ctx.IdProveedor

        var (estado, creada, problema) = await CrearBorradorDeCompraAsync(
            ctx,
            SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id) with { IdProveedor = ctx.IdProveedor2 });

        Assert.Equal(HttpStatusCode.BadRequest, estado);
        Assert.Null(creada);
        Assert.Equal("proveedor_no_coincide_con_la_orden", problema!.Value.GetProperty("codigo").GetString());

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(0, await db.ComprobantesCompra.CountAsync());
    }

    [Fact]
    public async Task UnPuntoDeVentaNoCoincidenteNoPuedeLigar()
    {
        var ctx = await PrepararAsync(nameof(UnPuntoDeVentaNoCoincidenteNoPuedeLigar));
        var orden = await CrearYEnviarOrdenAsync(ctx);

        // Segundo PV de la misma empresa — la fila de la OC quedó en ctx.IdPuntoVenta.
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == ctx.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
        var ahora = DateTimeOffset.UtcNow;
        var pv2 = new PuntoVenta { IdTenant = ctx.IdTenant, IdEmpresa = idEmpresa, Nombre = "PV2", CreatedAt = ahora, UpdatedAt = ahora };
        db.PuntosVenta.Add(pv2);
        await db.SaveChangesAsync();

        var (estado, creada, problema) = await CrearBorradorDeCompraAsync(
            ctx,
            SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id) with { IdPuntoVenta = pv2.Id });

        Assert.Equal(HttpStatusCode.BadRequest, estado);
        Assert.Null(creada);
        Assert.Equal("punto_de_venta_no_coincide_con_la_orden", problema!.Value.GetProperty("codigo").GetString());
    }

    [Fact]
    public async Task LigarAUnaOrdenAnuladaEsRechazada409()
    {
        var ctx = await PrepararAsync(nameof(LigarAUnaOrdenAnuladaEsRechazada409));
        var idOrdenAnulada = await SembrarOrdenAnuladaAsync(ctx);

        var (estado, creada, problema) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, idOrdenCompra: idOrdenAnulada));

        Assert.Equal(HttpStatusCode.Conflict, estado);
        Assert.Null(creada);
        Assert.Equal("orden_compra_anulada", problema!.Value.GetProperty("codigo").GetString());
    }

    /// <summary>Una orden admite más compras en cualquier estado salvo anulada: también se liga un borrador a una parcial o recibida.</summary>
    [Theory]
    [InlineData(EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Recibida)]
    public async Task LigarAUnaOrdenQueYaTuvoRecepcionesEsPosible(EstadoOrdenCompra estadoDeLaOrden)
    {
        var ctx = await PrepararAsync(nameof(LigarAUnaOrdenQueYaTuvoRecepcionesEsPosible) + estadoDeLaOrden);
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 5m);
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            await db.OrdenesCompra.Where(o => o.Id == orden.Id)
                .ExecuteUpdateAsync(x => x.SetProperty(o => o.Estado, estadoDeLaOrden));
        }

        var (estado, creada, problema) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id));

        Assert.Equal(HttpStatusCode.Created, estado);
        Assert.Null(problema);
        Assert.Equal(orden.Id, creada!.IdOrdenCompra);
        Assert.Equal(estadoDeLaOrden, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    [Fact]
    public async Task ElLinkHaceRoundTripYEditarLaCompraConfirmadaLoPuedeQuitar()
    {
        var ctx = await PrepararAsync(nameof(ElLinkHaceRoundTripYEditarLaCompraConfirmadaLoPuedeQuitar));
        var orden = await CrearYEnviarOrdenAsync(ctx);

        var (_, creada, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id));
        Assert.Equal(orden.Id, creada!.IdOrdenCompra);

        var confirmada = await ConfirmarCompraAsync(ctx, creada.Id);
        Assert.Equal(orden.Id, confirmada.IdOrdenCompra); // round-trip exacto (conflicto #4, dto-contract-honesty)

        // Desde E6 una compra confirmada se edita: quitar la orden la desliga y la orden se reproyecta.
        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{creada.Id}", SolicitudDeCompraSimple(ctx, idOrdenCompra: null) with { NumeroExterno = confirmada.NumeroExterno });
        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());
        var editada = JsonDocument.Parse(await edicion.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(JsonValueKind.Null, editada.GetProperty("idOrdenCompra").ValueKind);
        Assert.Equal(EstadoOrdenCompra.Pendiente, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    // ================================================================================================
    // task 3.17-3.20: los escenarios de proyección del propio spec
    // ================================================================================================

    [Fact]
    public async Task ConfirmarUnaRecepcionLigadaMueveLaOrdenARecibidaParcial()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaRecepcionLigadaMueveLaOrdenARecibidaParcial));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);

        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 40m);

        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    [Fact]
    public async Task UnaRecepcionQueCubreTodoLoPedidoDejaLaOrdenRecibida()
    {
        var ctx = await PrepararAsync(nameof(UnaRecepcionQueCubreTodoLoPedidoDejaLaOrdenRecibida));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 100m);
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Las compras se suman: la segunda, ligada mientras la orden seguía pendiente, se confirma después de la primera
    /// (que la dejó parcial) y entre las dos la dejan recibida.</summary>
    [Fact]
    public async Task ConfirmarUnaSegundaRecepcionDeLaMismaOrdenLaCompletaYLaDejaRecibida()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaSegundaRecepcionDeLaMismaOrdenLaCompletaYLaDejaRecibida));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        var (_, primera, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 40m, idOrdenCompra: orden.Id));
        var (_, segunda, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 60m, idOrdenCompra: orden.Id));
        await ConfirmarCompraAsync(ctx, primera!.Id);
        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        var respuesta = await ConfirmarCompraHttpAsync(ctx, segunda!.Id);

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(EstadoCompra.Confirmada, (await db.ComprobantesCompra.AsNoTracking().FirstAsync(c => c.Id == segunda.Id)).Estado);
    }

    [Fact]
    public async Task ConfirmarContraUnaOrdenAnuladaEsRechazada409SinEscribirNada()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarContraUnaOrdenAnuladaEsRechazada409SinEscribirNada));
        var idOrdenAnulada = await SembrarOrdenAnuladaAsync(ctx);

        // El link en sí se rechaza al crear el borrador (LigarAUnaOrdenAnuladaEsRechazada409) —
        // para llegar al guard de CONFIRMAR hace falta que la orden se anule DESPUÉS de que el
        // borrador ya está ligado: se liga a una orden viva, se anula por EF, y recién ahí se
        // confirma.
        var orden = await CrearYEnviarOrdenAsync(ctx);
        var (_, creada, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id));

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var fila = await db.OrdenesCompra.FirstAsync(o => o.Id == orden.Id);
            fila.Estado = EstadoOrdenCompra.Anulada;
            await db.SaveChangesAsync();
        }

        var respuesta = await ConfirmarCompraHttpAsync(ctx, creada!.Id);
        var cuerpo = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("orden_compra_anulada", cuerpo.GetProperty("codigo").GetString());

        await using var dbVerif = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var compraTrasElIntento = await dbVerif.ComprobantesCompra.AsNoTracking().FirstAsync(c => c.Id == creada.Id);
        Assert.Equal(EstadoCompra.Borrador, compraTrasElIntento.Estado); // no write: sigue borrador
        Assert.Equal(0, await dbVerif.MovimientosStock.CountAsync(m => m.IdComprobanteCompra == creada.Id));
    }

    [Fact]
    public async Task AnularLaUnicaRecepcionDeUnaOrdenRecibidaLaDevuelveAPendiente()
    {
        var ctx = await PrepararAsync(nameof(AnularLaUnicaRecepcionDeUnaOrdenRecibidaLaDevuelveAPendiente));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 30m);
        var recepcion = await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 30m);
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        var anulacion = await AnularCompraHttpAsync(ctx, recepcion.Id);
        Assert.Equal(HttpStatusCode.OK, anulacion.StatusCode);

        var final = await LeerOrdenAsync(ctx, orden.Id);
        Assert.Equal(EstadoOrdenCompra.Pendiente, final.Estado);
    }

    /// <summary>Mutation target #27: <c>anulada</c> es terminal — el camino de ANULAR (no el de
    /// confirmar) también tiene que respetarlo. Se llega a una OC ya anulada por EF (el endpoint es
    /// slice 4); lo importante es que <c>ProyectarEstadoAsync</c>, llamado desde
    /// <c>EjecutarAnulacionAsync</c>, nunca la resucite.</summary>
    [Fact]
    public async Task AnularUnaRecepcionLigadaAUnaOrdenYaAnuladaNoLaResucita()
    {
        var ctx = await PrepararAsync(nameof(AnularUnaRecepcionLigadaAUnaOrdenYaAnuladaNoLaResucita));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 30m);
        var recepcion = await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 10m);
        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var fila = await db.OrdenesCompra.FirstAsync(o => o.Id == orden.Id);
            fila.Estado = EstadoOrdenCompra.Anulada;
            await db.SaveChangesAsync();
        }

        var anulacion = await AnularCompraHttpAsync(ctx, recepcion.Id);
        Assert.Equal(HttpStatusCode.OK, anulacion.StatusCode);

        Assert.Equal(EstadoOrdenCompra.Anulada, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    // ================================================================================================
    // task 3.21: fidelidad de la derivación (rule 11 — cantidades/fixtures discriminantes)
    // ================================================================================================

    [Fact]
    public async Task DosLineasDelMismoArticuloSeAgrupanYUnaSobreEntregaNoBloqueaNiErrorea()
    {
        var ctx = await PrepararAsync(nameof(DosLineasDelMismoArticuloSeAgrupanYUnaSobreEntregaNoBloqueaNiErrorea));

        // Server-asigna `orden` 1/2 dentro del mismo replace-set: dos líneas de UN artículo, 3+4=7.
        var creadaOrden = await CrearBorradorDeOrdenAsync(
            ctx,
            new SolicitudDeOrdenDeCompra(
                ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
                [
                    new LineaDeOrdenSolicitada(ctx.IdArticulo, "Linea A", 3m, 100m),
                    new LineaDeOrdenSolicitada(ctx.IdArticulo, "Linea B", 4m, 100m)
                ]));
        var orden = creadaOrden;

        // Una recepción de 8 unidades — sobre-entrega contra las 7 pedidas (grupo por artículo).
        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 8m);

        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Mutation target #24, versión DISCRIMINANTE: 3+4=7 pedidos, se reciben 5 — mayor
    /// que CUALQUIER línea individual (3 y 4) pero MENOR que la suma agrupada (7). Si el <c>GROUP
    /// BY</c> del lado pedido matcheara línea a línea en vez de por artículo, cada línea
    /// individual (3 y 4) leería "cubierta" contra 5 recibidos y la orden cerraría de más — el
    /// agrupado correcto exige comparar contra la SUMA (7 &gt; 5, sigue pendiente).</summary>
    [Fact]
    public async Task DosLineasDelMismoArticuloComparanContraLaSumaNoContraCadaLineaIndividual()
    {
        var ctx = await PrepararAsync(nameof(DosLineasDelMismoArticuloComparanContraLaSumaNoContraCadaLineaIndividual));

        var creadaOrden = await CrearBorradorDeOrdenAsync(
            ctx,
            new SolicitudDeOrdenDeCompra(
                ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
                [
                    new LineaDeOrdenSolicitada(ctx.IdArticulo, "Linea A", 3m, 100m),
                    new LineaDeOrdenSolicitada(ctx.IdArticulo, "Linea B", 4m, 100m)
                ]));
        var orden = creadaOrden;

        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 5m);

        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Mutation target #25: <c>algoRecibido</c> tiene que salir del lado RECEPCIÓN. Un
    /// artículo NUNCA pedido, recibido por sustitución, no cubre lo pedido (sigue
    /// <c>recibida_parcial</c>, nunca <c>enviada</c>) — si <c>algoRecibido</c> se derivara (mal) del
    /// lado pedido, este fixture leería 0 recibido y la orden quedaría stale en <c>enviada</c>.</summary>
    [Fact]
    public async Task UnaEntregaPorSustitucionNuncaPedidaMuevaAOrdenARecibidaParcial()
    {
        var ctx = await PrepararAsync(nameof(UnaEntregaPorSustitucionNuncaPedidaMuevaAOrdenARecibidaParcial));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);

        // La recepción trae el OTRO artículo — nada del pedido original llega.
        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 5m, idArticulo: ctx.IdArticulo2);

        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Mutation target #22: solo comprobantes <c>confirmada</c> cuentan. Un borrador
    /// ligado con cantidad suficiente para cubrir todo el pedido NO debe cerrarlo — la orden se
    /// mantiene <c>recibida_parcial</c> tras una recepción chica de OTRO artículo (que solo sirve
    /// para disparar una re-proyección observable).</summary>
    [Fact]
    public async Task UnaRecepcionEnBorradorLigadaNoCuentaParaLaDerivacion()
    {
        var ctx = await PrepararAsync(nameof(UnaRecepcionEnBorradorLigadaNoCuentaParaLaDerivacion));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);

        // Ligada, pero JAMÁS confirmada.
        await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idOrdenCompra: orden.Id));

        // Dispara una re-proyección real con una recepción chica de otro artículo.
        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 1m, idArticulo: ctx.IdArticulo2);

        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Mutation target #23: filas con <c>deleted_at</c> (en cualquiera de las dos tablas
    /// del join) se excluyen de la derivación. Cierra automático con la primera recepción; tras
    /// soft-deletar su item, una segunda recepción (de otro artículo, para re-disparar la
    /// proyección) debe REGRESAR la orden a <c>recibida_parcial</c> — probando que la cantidad
    /// soft-deleteada dejó de contar.</summary>
    [Fact]
    public async Task UnItemDeRecepcionSoftDeleteadoDejaDeContarEnLaDerivacion()
    {
        var ctx = await PrepararAsync(nameof(UnItemDeRecepcionSoftDeleteadoDejaDeContarEnLaDerivacion));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);

        var recepcion = await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 10m, idArticulo: ctx.IdArticulo);
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var item = await db.ItemsComprobanteCompra.FirstAsync(i => i.IdComprobanteCompra == recepcion.Id);
            item.DeletedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        // Re-dispara la proyección con una recepción chica de otro artículo (la orden vuelve a pendiente por fuera de la
        // proyección: dato heredado del modelo anterior, que admitía varias recepciones).
        await ReabrirOrdenAsync(ctx, orden.Id);
        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 1m, idArticulo: ctx.IdArticulo2);

        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Regla 12c aplicada a la derivación: una recepción de OTRA orden del MISMO proveedor
    /// no debe filtrarse hacia esta — cada OC solo ve su propio libro.</summary>
    [Fact]
    public async Task UnaRecepcionDeOtraOrdenDelMismoProveedorNoCuenta()
    {
        var ctx = await PrepararAsync(nameof(UnaRecepcionDeOtraOrdenDelMismoProveedorNoCuenta));
        var ordenA = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);
        var ordenB = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);

        await CrearYConfirmarRecepcionAsync(ctx, ordenB.Id, unidades: 10m, idArticulo: ctx.IdArticulo);

        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, ordenB.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await LeerEstadoDeOrdenAsync(ctx, ordenA.Id)); // intacta
    }

    // ================================================================================================
    // task 3.22: la carrera confirm × confirm de dos recepciones de UNA orden (binding gate test c)
    // ================================================================================================

    /// <summary>Dos recepciones ligadas a la misma orden se confirman a la vez: el lock de la orden las serializa, las dos
    /// ganan (200) y la proyección de la segunda ve las dos, así que la orden queda recibida.</summary>
    [Fact]
    public async Task DosConfirmacionesConcurrentesDeRecepcionesDeUnaOrdenDan200YLaDejanRecibida()
    {
        var ctx = await PrepararAsync(nameof(DosConfirmacionesConcurrentesDeRecepcionesDeUnaOrdenDan200YLaDejanRecibida));
        var orden = await CrearBorradorDeOrdenAsync(
            ctx,
            new SolicitudDeOrdenDeCompra(
                ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
                [
                    new LineaDeOrdenSolicitada(ctx.IdArticulo, "Linea A", 10m, 100m),
                    new LineaDeOrdenSolicitada(ctx.IdArticulo2, "Linea B", 10m, 100m)
                ]));

        var (_, compraA, _) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idArticulo: ctx.IdArticulo, idOrdenCompra: orden.Id));
        var (_, compraB, _) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idArticulo: ctx.IdArticulo2, idOrdenCompra: orden.Id));

        var respuestas = await Task.WhenAll(
            ConfirmarCompraHttpAsync(ctx, compraA!.Id), ConfirmarCompraHttpAsync(ctx, compraB!.Id));

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    [Fact]
    public async Task UnaFallaDespuesDeLaProyeccionEnConfirmarDejaLaOrdenSinCambios()
    {
        var ctx = await PrepararAsync(nameof(UnaFallaDespuesDeLaProyeccionEnConfirmarDejaLaOrdenSinCambios));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m);

        // Artículo con control de lote efectivo (controla_lote AND lotes_habilitado) — una línea
        // SIN codigo_lote/fecha_vencimiento pasa la validación de borrador (ValidarVencimientosDe
        // Recepcion solo rechaza un codigo sin fecha, o una fecha pasada; ninguno de los dos aplica
        // acá) pero dispara `lote_requerido` (400) en el paso 2.b de EjecutarConfirmarAsync —
        // DESPUÉS de que el paso 1.b (proyección de la OC, cantidad real, transición real
        // enviada→recibida_parcial) ya corrió sus tres statements DENTRO de la misma transacción.
        // El rollback tiene que deshacer también esa proyección ya ejecutada.
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var articulo = await db.Articulos.FirstAsync(a => a.Id == ctx.IdArticulo);
            articulo.ControlaLote = true;
            var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == ctx.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
            db.Parametros.Add(new Parametro
            {
                IdTenant = ctx.IdTenant, IdEmpresa = idEmpresa, IdPuntoVenta = null,
                Clave = "lotes_habilitado", Valor = "true", CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow
            });
            await db.SaveChangesAsync();
        }

        var solicitud = new SolicitudDeCompra(
            ctx.IdProveedor, ctx.IdTipoCFA, ctx.IdPuntoVenta, "0001-99999999", DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Item sin lote", 10m, null, null, 100m, 0m, ctx.IdAlicuotaIva21, false)],
            orden.Id);

        var (estadoCreacion, creada, _) = await CrearBorradorDeCompraAsync(ctx, solicitud);
        Assert.Equal(HttpStatusCode.Created, estadoCreacion);

        var respuesta = await ConfirmarCompraHttpAsync(ctx, creada!.Id);
        var cuerpoFalla = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(respuesta.StatusCode == HttpStatusCode.BadRequest, cuerpoFalla.ToString());
        Assert.Equal("lote_requerido", cuerpoFalla.GetProperty("codigo").GetString());

        // La orden nunca se movió de `enviada` — el rollback deshizo la proyección junto con todo
        // lo demás, aunque el UPDATE de 1.b ya había corrido dentro de la transacción abortada.
        Assert.Equal(EstadoOrdenCompra.Pendiente, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    // ================================================================================================
    // task 3.12: binding gate test (a) — zero-extra-statements (proxy comportamental, ver
    // EscriturasDeOrdenDeCompraLockOrderTests para la prueba de texto fuente complementaria).
    //
    // Judgment-day (ronda 2, hallazgo WARNING del juez B, decisión 21 de tasks.md): el criterio
    // cero-statements-extra tiene DOS redes, ninguna sola alcanza. (1) El guard estructural de
    // EscriturasDeOrdenDeCompraLockOrderTests caza el mutante LITERAL (llamada incondicional con
    // `?? 0`) — pero ese mutante NUNCA llega a los asserts byte-idénticos de acá abajo: revienta
    // antes con un 500 (invariante de FK roto en BloquearYLeerAsync, "orden 0 no existe"), y
    // ConfirmarCompraAsync ya falla por el StatusCode != OK. (2) Los asserts byte-idénticos de
    // esta prueba cazan el mutante REALISTA — uno que resuelve la OC "por coincidencia"
    // (proveedor + PV del encabezado) en vez del FK real y encuentra una fila legítima — algo que
    // el guard estructural, por definición, no puede ver (no hay texto fuente que lo delate: la
    // llamada SÍ tiene un argumento válido). Verificado por mutación real: con la hermana en el
    // MISMO proveedor/PV que "creada" pero SIN el landmine de abajo, ese mutante pasa la prueba
    // en silencio (ProyectarEstadoAsync sobre la hermana es un no-op idempotente — nada que
    // comparar). El landmine lo convierte en observable.
    // ================================================================================================

    [Fact]
    public async Task UnConfirmSinOrdenLigadaNoTocaNingunaOrdenDeCompraExistente()
    {
        var ctx = await PrepararAsync(nameof(UnConfirmSinOrdenLigadaNoTocaNingunaOrdenDeCompraExistente));

        // Regla 12c: una OC hermana, completamente ajena a la compra que se va a confirmar — del
        // MISMO proveedor y MISMO PV que "creada" (default de CrearYEnviarOrdenAsync/
        // SolicitudDeCompraSimple, ambos ctx.IdProveedor/ctx.IdPuntoVenta). A propósito: es lo que
        // hace que el mutante "por coincidencia" (proveedor/PV) encuentre justo esta fila en vez
        // de ninguna.
        var hermana = await CrearYEnviarOrdenAsync(ctx);

        // Landmine: una recepción YA confirmada, ligada a la hermana por FK REAL, sembrada directo
        // por EF — bypass total de ServicioDeCompras/EscriturasDeOrdenDeCompra (el único camino
        // para dejar ordenes_compra.estado deliberadamente stale respecto de lo que una
        // re-derivación en vivo calcularía; mismo criterio que SembrarOrdenAnuladaAsync: el estado
        // de la fila es lo que importa, no el camino que lo produjo). Cubre exactamente la
        // cantidad pedida (10) → una re-derivación en vivo vería completa=true y CERRARÍA la
        // hermana. Bajo la producción correcta (id_orden_compra de "creada" es NULL → el bloque
        // 1.b entero saltea, mutation target #29) esa re-derivación JAMÁS corre — la hermana se
        // queda 'enviada' tal cual, stale, para siempre en este test.
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            var comprobante = new ComprobanteCompra
            {
                IdTenant = ctx.IdTenant, IdProveedor = ctx.IdProveedor, IdTipoComprobante = ctx.IdTipoCFA,
                NumeroExterno = DatosDePrueba.NumeroExternoUnico(), FechaComprobante = DateOnly.FromDateTime(DateTime.UtcNow),
                FechaRecepcion = ahora, IdPuntoVenta = ctx.IdPuntoVenta, IdEmpleado = ctx.IdEmpleadoAdmin,
                Subtotal = 1000m, DescuentoTotal = 0m, Total = 1000m, IvaTotal = 210m,
                Estado = EstadoCompra.Confirmada, IdOrdenCompra = hermana.Id, CreatedAt = ahora, UpdatedAt = ahora
            };
            db.ComprobantesCompra.Add(comprobante);
            await db.SaveChangesAsync();

            db.ItemsComprobanteCompra.Add(new ItemComprobanteCompra
            {
                IdTenant = ctx.IdTenant, IdComprobanteCompra = comprobante.Id, Orden = 1, IdArticulo = ctx.IdArticulo,
                Descripcion = "Item de recepción (landmine, ver doc-comment de la clase)", Cantidad = 10m,
                CostoUnitario = 100m, Descuento = 0m, IdAlicuotaIva = ctx.IdAlicuotaIva21, PorcentajeIva = 21m,
                Total = 1000m
            });
            await db.SaveChangesAsync();
        }

        var hermanaAntes = await LeerOrdenAsync(ctx, hermana.Id);

        var (_, creada, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, idOrdenCompra: null));
        Assert.Null(creada!.IdOrdenCompra);
        await ConfirmarCompraAsync(ctx, creada.Id);

        var hermanaDespues = await LeerOrdenAsync(ctx, hermana.Id);
        Assert.Equal(hermanaAntes.Estado, hermanaDespues.Estado);
        Assert.Equal(hermanaAntes.UpdatedAt, hermanaDespues.UpdatedAt); // ni un statement la tocó
    }

    // ================================================================================================
    // task 3.27 / mutation target #20: id_orden_compra tiene que venir del RETURNING del lock, nunca
    // de preLectura — una carrera de relink concurrente lo hace discriminante.
    // ================================================================================================

    /// <summary>Mutation target #20: si <c>encabezado.IdOrdenCompra</c> se leyera de
    /// <c>preLectura</c> (capturada ANTES de la transacción) en vez del <c>RETURNING</c> ensanchado
    /// de <c>ConfirmarHeaderAsync</c>, esta prueba lo detecta. Pausa <c>EjecutarConfirmarAsync</c>
    /// justo tras <c>BeginTransactionAsync</c> (vía
    /// <see cref="InterceptorDePausaTrasIniciarLaTransaccion"/>); mientras
    /// está pausado, un <c>PUT</c> concurrente relinkea el borrador de OC-A a OC-B y COMMITEA. Con
    /// el valor correcto (leído bajo el lock), la proyección opera sobre OC-B; con el mutante,
    /// operaría sobre la OC-A stale de <c>preLectura</c> — discriminado por cuál OC efectivamente
    /// se mueve.</summary>
    [Fact]
    public async Task ConfirmarUsaElIdOrdenCompraVistoBajoElLockNoElDePreLectura()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUsaElIdOrdenCompraVistoBajoElLockNoElDePreLectura));
        var ordenA = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);
        var ordenB = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m, idArticulo: ctx.IdArticulo);

        var (_, creada, _) = await CrearBorradorDeCompraAsync(
            ctx, SolicitudDeCompraSimple(ctx, unidades: 10m, idArticulo: ctx.IdArticulo, idOrdenCompra: ordenA.Id));

        var transaccionIniciada = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var puedeContinuar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var interceptor = new InterceptorDePausaTrasIniciarLaTransaccion(transaccionIniciada, puedeContinuar);

        await using var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(interceptor))));

        using var clienteConfirmar = factory.CreateClient();
        var login = await clienteConfirmar.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var tareaConfirmar = clienteConfirmar.PostAsync($"/api/compras/{creada!.Id}/confirmar", null);

        await transaccionIniciada.Task;

        var solicitudRelink = SolicitudDeCompraSimple(ctx, unidades: 10m, idArticulo: ctx.IdArticulo, idOrdenCompra: ordenB.Id);
        var respuestaPut = await ctx.Admin.PutAsJsonAsync($"/api/compras/{creada.Id}", solicitudRelink);
        var cuerpoPut = await respuestaPut.Content.ReadAsStringAsync();
        Assert.True(respuestaPut.StatusCode == HttpStatusCode.OK, cuerpoPut);

        puedeContinuar.TrySetResult();

        var respuestaConfirmar = await tareaConfirmar;
        var cuerpoConfirmar = await respuestaConfirmar.Content.ReadAsStringAsync();
        Assert.True(respuestaConfirmar.StatusCode == HttpStatusCode.OK, cuerpoConfirmar);

        // La OC efectivamente movida es OC-B (los 10 recibidos cubren sus 10 pedidos ⇒ cierre
        // automático): si el código leyera preLectura en vez del RETURNING bajo lock, la
        // proyección operaría sobre OC-A en su lugar, y esta aserción fallaría.
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, ordenB.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await LeerEstadoDeOrdenAsync(ctx, ordenA.Id));
    }

    // ================================================================================================
    // task 3.38: FK 9 (fk_comprobantes_compra_orden_compra) client-reachable — backstop genérico
    // ================================================================================================

    [Fact]
    public async Task LigarAUnaOrdenInexistenteEsRechazadaComo404()
    {
        var ctx = await PrepararAsync(nameof(LigarAUnaOrdenInexistenteEsRechazadaComo404));

        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", SolicitudDeCompraSimple(ctx, idOrdenCompra: 999_999_999));
        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    // ================================================================================================
    // Varias compras por orden: editar sin cambiar la ligadura, y guardar un borrador ya ligado
    // ================================================================================================

    private static SolicitudDeCompra SolicitudSoloConcepto(Contexto ctx, int idOrdenCompra) =>
        SolicitudDeCompraSimple(ctx, idOrdenCompra: idOrdenCompra) with
        {
            Items = [new LineaDeCompraSolicitada(null, "Flete", 1m, null, null, 500m, 0m, ctx.IdAlicuotaIva21, false)]
        };

    private static async Task<JsonElement> CodigoDeProblemaAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement;
    }

    /// <summary>Una compra confirmada solo por concepto ligada a la orden no recibe nada. Aunque otra compra ya haya dejado la
    /// orden recibida, agregarle líneas de artículo, sin tocar la ligadura, es posible: las compras se suman.</summary>
    [Fact]
    public async Task EditarUnaCompraConfirmadaSoloPorConceptoParaQueRecibaMercaderiaConLaOrdenYaRecibidaEsPosible()
    {
        var ctx = await PrepararAsync(nameof(EditarUnaCompraConfirmadaSoloPorConceptoParaQueRecibaMercaderiaConLaOrdenYaRecibidaEsPosible));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        var (_, conceptual, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudSoloConcepto(ctx, orden.Id));
        var confirmadaConceptual = await ConfirmarCompraAsync(ctx, conceptual!.Id);
        Assert.Equal(EstadoOrdenCompra.Pendiente, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
        await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 100m);
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{conceptual.Id}",
            SolicitudDeCompraSimple(ctx, unidades: 5m, idOrdenCompra: orden.Id) with { NumeroExterno = confirmadaConceptual.NumeroExterno });

        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(1, await db.ItemsComprobanteCompra.CountAsync(i => i.IdComprobanteCompra == conceptual.Id && i.IdArticulo != null));
    }

    /// <summary>Si la orden se anuló después de ligarse, la compra que antes no recibía mercadería no puede empezar a recibirla
    /// (la ligadura intacta no alcanza para saltear el guard).</summary>
    [Fact]
    public async Task EditarUnaCompraSoloPorConceptoParaQueRecibaConLaOrdenAnuladaEs409()
    {
        var ctx = await PrepararAsync(nameof(EditarUnaCompraSoloPorConceptoParaQueRecibaConLaOrdenAnuladaEs409));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        var (_, conceptual, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudSoloConcepto(ctx, orden.Id));
        var confirmadaConceptual = await ConfirmarCompraAsync(ctx, conceptual!.Id);
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            await db.OrdenesCompra.Where(o => o.Id == orden.Id)
                .ExecuteUpdateAsync(x => x.SetProperty(o => o.Estado, EstadoOrdenCompra.Anulada));
        }

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{conceptual.Id}",
            SolicitudDeCompraSimple(ctx, unidades: 5m, idOrdenCompra: orden.Id) with { NumeroExterno = confirmadaConceptual.NumeroExterno });

        var problema = await CodigoDeProblemaAsync(edicion, HttpStatusCode.Conflict);
        Assert.Equal("orden_compra_anulada", problema.GetProperty("codigo").GetString());
        Assert.Equal(EstadoOrdenCompra.Anulada, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>La compra que YA es la recepción puede editarse con la ligadura intacta aunque la orden ya no esté pendiente.</summary>
    [Fact]
    public async Task EditarLaCompraConfirmadaQueYaEsLaRecepcionConLaLigaduraIntactaSigueSiendoPosible()
    {
        var ctx = await PrepararAsync(nameof(EditarLaCompraConfirmadaQueYaEsLaRecepcionConLaLigaduraIntactaSigueSiendoPosible));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        var recepcion = await CrearYConfirmarRecepcionAsync(ctx, orden.Id, unidades: 40m);
        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{recepcion.Id}",
            SolicitudDeCompraSimple(ctx, unidades: 100m, idOrdenCompra: orden.Id) with { NumeroExterno = recepcion.NumeroExterno });

        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Un borrador ya ligado puede guardarse aunque otra compra haya movido la orden a parcial, y confirmarlo la completa.</summary>
    [Fact]
    public async Task GuardarYConfirmarUnBorradorYaLigadoConLaOrdenParcialPorOtraCompraLaDejaRecibida()
    {
        var ctx = await PrepararAsync(nameof(GuardarYConfirmarUnBorradorYaLigadoConLaOrdenParcialPorOtraCompraLaDejaRecibida));
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        var (_, primera, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 40m, idOrdenCompra: orden.Id));
        var (_, segunda, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx, unidades: 60m, idOrdenCompra: orden.Id));
        await ConfirmarCompraAsync(ctx, primera!.Id);
        Assert.Equal(EstadoOrdenCompra.Parcial, await LeerEstadoDeOrdenAsync(ctx, orden.Id));

        var guardado = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{segunda!.Id}",
            SolicitudDeCompraSimple(ctx, unidades: 60m, idOrdenCompra: orden.Id) with
            {
                NumeroExterno = segunda.NumeroExterno, Observaciones = "nota nueva"
            });
        Assert.True(guardado.IsSuccessStatusCode, await guardado.Content.ReadAsStringAsync());

        var confirmacion = await ConfirmarCompraHttpAsync(ctx, segunda.Id);
        Assert.Equal(HttpStatusCode.OK, confirmacion.StatusCode);
        Assert.Equal(EstadoOrdenCompra.Recibida, await LeerEstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Cambiar la ligadura de un borrador hacia una orden ya recibida es posible; hacia una anulada, 409.</summary>
    [Fact]
    public async Task LigarUnBorradorExistenteAOtraOrdenYaRecibidaEsPosibleYAUnaAnuladaEs409()
    {
        var ctx = await PrepararAsync(nameof(LigarUnBorradorExistenteAOtraOrdenYaRecibidaEsPosibleYAUnaAnuladaEs409));
        var ordenRecibida = await CrearYEnviarOrdenAsync(ctx, cantidad: 100m);
        await CrearYConfirmarRecepcionAsync(ctx, ordenRecibida.Id, unidades: 100m);
        var idOrdenAnulada = await SembrarOrdenAnuladaAsync(ctx);
        var (_, borrador, _) = await CrearBorradorDeCompraAsync(ctx, SolicitudDeCompraSimple(ctx));

        var aRecibida = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{borrador!.Id}",
            SolicitudDeCompraSimple(ctx, idOrdenCompra: ordenRecibida.Id) with { NumeroExterno = borrador.NumeroExterno });
        Assert.True(aRecibida.IsSuccessStatusCode, await aRecibida.Content.ReadAsStringAsync());

        var aAnulada = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{borrador.Id}",
            SolicitudDeCompraSimple(ctx, idOrdenCompra: idOrdenAnulada) with { NumeroExterno = borrador.NumeroExterno });
        var problema = await CodigoDeProblemaAsync(aAnulada, HttpStatusCode.Conflict);
        Assert.Equal("orden_compra_anulada", problema.GetProperty("codigo").GetString());
    }

    // ================================================================================================
    // Editar el proveedor de una orden pendiente con compras ligadas
    // ================================================================================================

    private static SolicitudDeOrdenDeCompra SolicitudDeOrdenConProveedor(Contexto ctx, int idProveedor, decimal cantidad = 10m) =>
        SolicitudDeOrdenSimple(ctx, cantidad: cantidad, idProveedor: idProveedor);

    /// <summary>Una orden pendiente con una compra ligada, borrador o confirmada solo por concepto, no puede cambiar de proveedor:
    /// la compra exige el mismo proveedor que la orden. Lo demás de la orden sí se edita.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CambiarElProveedorDeUnaOrdenPendienteConComprasLigadasEs409(bool compraConfirmada)
    {
        var ctx = await PrepararAsync(nameof(CambiarElProveedorDeUnaOrdenPendienteConComprasLigadasEs409) + compraConfirmada);
        var orden = await CrearYEnviarOrdenAsync(ctx, cantidad: 10m);
        var (_, compra, _) = await CrearBorradorDeCompraAsync(
            ctx, compraConfirmada ? SolicitudSoloConcepto(ctx, orden.Id) : SolicitudDeCompraSimple(ctx, idOrdenCompra: orden.Id));
        if (compraConfirmada)
        {
            await ConfirmarCompraAsync(ctx, compra!.Id);
        }

        var cambio = await ctx.Admin.PutAsJsonAsync(
            $"/api/ordenes-compra/{orden.Id}", SolicitudDeOrdenConProveedor(ctx, ctx.IdProveedor2, cantidad: 77m));
        var problema = await CodigoDeProblemaAsync(cambio, HttpStatusCode.Conflict);
        Assert.Equal("orden_compra_proveedor_con_compras_ligadas", problema.GetProperty("codigo").GetString());

        var persistida = await LeerOrdenAsync(ctx, orden.Id);
        Assert.Equal(ctx.IdProveedor, persistida.IdProveedor);
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            Assert.Equal(10m, (await db.ItemsOrdenCompra.AsNoTracking().FirstAsync(i => i.IdOrdenCompra == orden.Id)).CantidadPedida);
        }

        var mismoProveedor = await ctx.Admin.PutAsJsonAsync(
            $"/api/ordenes-compra/{orden.Id}", SolicitudDeOrdenConProveedor(ctx, ctx.IdProveedor, cantidad: 77m));
        Assert.True(mismoProveedor.IsSuccessStatusCode, await mismoProveedor.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task CambiarElProveedorDeUnaOrdenPendienteSinComprasLigadasSigueSiendoPosible()
    {
        var ctx = await PrepararAsync(nameof(CambiarElProveedorDeUnaOrdenPendienteSinComprasLigadasSigueSiendoPosible));
        var orden = await CrearYEnviarOrdenAsync(ctx);

        var cambio = await ctx.Admin.PutAsJsonAsync(
            $"/api/ordenes-compra/{orden.Id}", SolicitudDeOrdenConProveedor(ctx, ctx.IdProveedor2));

        Assert.True(cambio.IsSuccessStatusCode, await cambio.Content.ReadAsStringAsync());
        Assert.Equal(ctx.IdProveedor2, (await LeerOrdenAsync(ctx, orden.Id)).IdProveedor);
    }
}
