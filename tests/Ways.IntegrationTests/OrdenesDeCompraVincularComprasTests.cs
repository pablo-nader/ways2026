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

namespace Ways.IntegrationTests;

/// <summary>
/// Ligar una orden de compra a varias compras ya cargadas: <c>POST /api/ordenes-compra/{id}/vincular-compras</c> y la lectura
/// <c>GET /api/ordenes-compra/{id}/compras-vinculables</c>, y soltarlas con
/// <c>POST /api/ordenes-compra/{id}/desvincular-compra</c>. Cada rechazo deja todas las compras sin ligar y la orden como estaba.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesDeCompraVincularComprasTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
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
        int IdTenant, int IdPuntoVenta, int IdPuntoVenta2, HttpClient Admin, HttpClient Vendedor, string MailAdmin,
        string PasswordAdmin, int IdEmpleadoAdmin, int IdProveedor, int IdProveedor2, int IdArticulo, int IdArticulo2,
        int IdTipoCFB, int IdTipoNCA, int IdAlicuota21);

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

        var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == resultado.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
        var puntoVenta2 = new PuntoVenta
        {
            IdTenant = resultado.IdTenant, IdEmpresa = idEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta2);
        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Vincular-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var idAlicuota21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var proveedor1 = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(), IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-prov1",
            IdCondicionFiscal = condicionFiscal.Id, CreatedAt = ahora, UpdatedAt = ahora
        };
        var proveedor2 = new Proveedor
        {
            Cuit = CuitsDePrueba.Siguiente(), IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-prov2",
            IdCondicionFiscal = condicionFiscal.Id, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.AddRange(proveedor1, proveedor2);

        Articulo NuevoArticulo(string sufijo) => new()
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-{sufijo}-{Guid.NewGuid():N}", Nombre = $"Articulo {sufijo}",
            IdArea = area.Id, IdAlicuotaIva = idAlicuota21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var articulo1 = NuevoArticulo("a1");
        var articulo2 = NuevoArticulo("a2");
        db.Articulos.AddRange(articulo1, articulo2);
        await db.SaveChangesAsync();

        var idTipoCFB = await db.TiposComprobante.Where(t => t.Codigo == "C-FB").Select(t => t.Id).SingleAsync();
        var idTipoNCA = await db.TiposComprobante.Where(t => t.Codigo == "C-NCA").Select(t => t.Id).SingleAsync();
        var idEmpleadoAdmin = await db.Usuarios.Where(u => u.Mail == mailAdmin).Select(u => u.Id).FirstAsync();

        var vendedor = fixture.CreateClient();
        var mailVendedor = $"{nombre.ToLowerInvariant()}-vend@ways.test";
        var alta = await admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("Vendedor vincular", mailVendedor, (int)RolConocido.Vendedor, PasswordVendedor));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var loginVendedor = await vendedor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailVendedor, PasswordVendedor));
        Assert.Equal(HttpStatusCode.OK, loginVendedor.StatusCode);

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, puntoVenta2.Id, admin, vendedor, mailAdmin, resultado.PasswordTemporal,
            idEmpleadoAdmin, proveedor1.Id, proveedor2.Id, articulo1.Id, articulo2.Id, idTipoCFB, idTipoNCA, idAlicuota21);
    }

    // ---- helpers --------------------------------------------------------------------------------------------------

    private WaysDbContext Db(Contexto ctx) => fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    private static async Task<string> CuerpoAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, $"{respuesta.StatusCode}: {cuerpo}");
        return cuerpo;
    }

    private static async Task<string?> CodigoAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await CuerpoAsync(respuesta, esperado);
        return JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString();
    }

    private static async Task<OrdenDeCompraEscrita> CrearOrdenAsync(
        Contexto ctx, decimal unidades = 10m, int? idProveedor = null, int? idPuntoVenta = null)
    {
        var solicitud = new SolicitudDeOrdenDeCompra(
            idProveedor ?? ctx.IdProveedor, idPuntoVenta ?? ctx.IdPuntoVenta, null, null,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Pedido", unidades, 100m)]);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", solicitud);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await CuerpoAsync(respuesta, HttpStatusCode.Created), OpcionesJson)!;
    }

    private static SolicitudDeCompra Compra(
        Contexto ctx, decimal unidades = 10m, int? idProveedor = null, int? idPuntoVenta = null, DateOnly? fecha = null,
        int? idOrdenCompra = null) =>
        new(
            idProveedor ?? ctx.IdProveedor, ctx.IdTipoCFB, idPuntoVenta ?? ctx.IdPuntoVenta, DatosDePrueba.NumeroExternoUnico(),
            fecha ?? DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Recepción", unidades, null, null, 100m, 0m, ctx.IdAlicuota21, false)],
            idOrdenCompra);

    private static async Task<CompraDetalle> CrearBorradorAsync(Contexto ctx, SolicitudDeCompra solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        return JsonSerializer.Deserialize<CompraDetalle>(await CuerpoAsync(respuesta, HttpStatusCode.Created), OpcionesJson)!;
    }

    private static async Task<CompraDetalle> CrearConfirmadaAsync(Contexto ctx, SolicitudDeCompra solicitud)
    {
        var borrador = await CrearBorradorAsync(ctx, solicitud);
        var respuesta = await ctx.Admin.PostAsync($"/api/compras/{borrador.Id}/confirmar", null);
        return JsonSerializer.Deserialize<CompraDetalle>(await CuerpoAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;
    }

    private static async Task<CompraDetalle> CrearAnuladaAsync(Contexto ctx, SolicitudDeCompra solicitud)
    {
        var confirmada = await CrearConfirmadaAsync(ctx, solicitud);
        await CuerpoAsync(await ctx.Admin.PostAsync($"/api/compras/{confirmada.Id}/anular", null), HttpStatusCode.OK);
        return confirmada;
    }

    /// <summary>Un borrador de nota de crédito sembrado por EF: el rechazo de la nota sale antes que cualquier regla de la orden,
    /// así que no hace falta una factura asociada ni una nota completa.</summary>
    private async Task<int> SembrarNotaDeCreditoAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        var ahora = DateTimeOffset.UtcNow;
        var nota = new ComprobanteCompra
        {
            IdTenant = ctx.IdTenant, IdProveedor = ctx.IdProveedor, IdTipoComprobante = ctx.IdTipoNCA,
            IdPuntoVenta = ctx.IdPuntoVenta, IdEmpleado = ctx.IdEmpleadoAdmin, Estado = EstadoCompra.Borrador,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.ComprobantesCompra.Add(nota);
        await db.SaveChangesAsync();
        return nota.Id;
    }

    private async Task<int> SembrarOrdenAnuladaAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        var ahora = DateTimeOffset.UtcNow;
        var orden = new OrdenCompra
        {
            IdTenant = ctx.IdTenant, IdPuntoVenta = ctx.IdPuntoVenta, IdProveedor = ctx.IdProveedor, IdEmpleado = ctx.IdEmpleadoAdmin,
            Numero = 998, FechaEmision = ahora, Estado = EstadoOrdenCompra.Anulada, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.OrdenesCompra.Add(orden);
        await db.SaveChangesAsync();
        return orden.Id;
    }

    private async Task PonerEstadoDeOrdenAsync(Contexto ctx, int idOrden, EstadoOrdenCompra estado)
    {
        await using var db = Db(ctx);
        await db.OrdenesCompra.Where(o => o.Id == idOrden).ExecuteUpdateAsync(x => x.SetProperty(o => o.Estado, estado));
    }

    private static Task<HttpResponseMessage> VincularAsync(HttpClient cliente, int idOrden, params int[] idsCompra) =>
        cliente.PostAsJsonAsync($"/api/ordenes-compra/{idOrden}/vincular-compras", new SolicitudDeVinculacionDeCompras(idsCompra));

    private static async Task<ComprasVinculadasAOrden> ResultadoAsync(HttpResponseMessage respuesta) =>
        JsonSerializer.Deserialize<ComprasVinculadasAOrden>(await CuerpoAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;

    private async Task<int> AuditoriasDeLigaduraAsync(Contexto ctx, params int[] idsCompra)
    {
        await using var db = Db(ctx);
        return await db.Auditoria.CountAsync(a => a.Accion == "compra.edicion" && idsCompra.Contains(a.IdEntidad));
    }

    private async Task MarcarRecibidaAMano(Contexto ctx, int idOrden)
    {
        await using var db = Db(ctx);
        await db.OrdenesCompra.Where(o => o.Id == idOrden).ExecuteUpdateAsync(x => x
            .SetProperty(o => o.Estado, EstadoOrdenCompra.Recibida)
            .SetProperty(o => o.FechaRecibidaManual, DateTimeOffset.UtcNow)
            .SetProperty(o => o.IdUsuarioRecibioManual, ctx.IdEmpleadoAdmin));
    }

    private async Task<int?> OrdenLigadaAsync(Contexto ctx, int idCompra)
    {
        await using var db = Db(ctx);
        return await db.ComprobantesCompra.AsNoTracking().Where(c => c.Id == idCompra).Select(c => c.IdOrdenCompra).SingleAsync();
    }

    private async Task<EstadoOrdenCompra> EstadoDeOrdenAsync(Contexto ctx, int idOrden)
    {
        await using var db = Db(ctx);
        return await db.OrdenesCompra.AsNoTracking().Where(o => o.Id == idOrden).Select(o => o.Estado).SingleAsync();
    }

    private static async Task<List<CompraVinculableAOrden>> VinculablesAsync(HttpClient cliente, int idOrden)
    {
        var respuesta = await cliente.GetAsync($"/api/ordenes-compra/{idOrden}/compras-vinculables");
        return JsonSerializer.Deserialize<List<CompraVinculableAOrden>>(await CuerpoAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;
    }

    private static async Task<List<CompraLigadaAOrden>> LigadasAsync(HttpClient cliente, int idOrden)
    {
        var respuesta = await cliente.GetAsync($"/api/ordenes-compra/{idOrden}/compras");
        return JsonSerializer.Deserialize<List<CompraLigadaAOrden>>(await CuerpoAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;
    }

    // ====================================================================================================
    // Ligar: caminos felices
    // ====================================================================================================

    [Fact]
    public async Task UnBorradorSeLigaALaOrdenSinProyectarlaNiAuditar()
    {
        var ctx = await PrepararAsync(nameof(UnBorradorSeLigaALaOrdenSinProyectarlaNiAuditar));
        var orden = await CrearOrdenAsync(ctx);
        var otraOrden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx, unidades: 10m));

        var respuesta = await VincularAsync(ctx.Admin, orden.Id, borrador.Id);

        var resultado = await ResultadoAsync(respuesta);
        Assert.Equal((orden.Id, EstadoOrdenCompra.Pendiente), (resultado.IdOrdenCompra, resultado.EstadoDeLaOrden));
        Assert.Equal([borrador.Id], resultado.IdsCompra);
        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, borrador.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await EstadoDeOrdenAsync(ctx, orden.Id));
        Assert.Equal([borrador.Id], (await LigadasAsync(ctx.Admin, orden.Id)).Select(c => c.Id));
        Assert.Empty(await LigadasAsync(ctx.Admin, otraOrden.Id));

        await using var db = Db(ctx);
        Assert.Equal(0, await db.Auditoria.CountAsync(a => a.Accion == "compra.edicion" && a.IdEntidad == borrador.Id));
    }

    /// <summary>Una confirmada ya recibió: ligarla proyecta la orden (parcial si no cubre lo pedido, recibida si lo cubre), la
    /// audita con el mismo evento que la edición y no toca su total, su estado ni su stock.</summary>
    [Theory]
    [InlineData(4, EstadoOrdenCompra.Parcial)]
    [InlineData(10, EstadoOrdenCompra.Recibida)]
    public async Task UnaConfirmadaSeLigaProyectaLaOrdenYQuedaAuditada(int unidadesRecibidas, EstadoOrdenCompra estadoEsperado)
    {
        var ctx = await PrepararAsync(nameof(UnaConfirmadaSeLigaProyectaLaOrdenYQuedaAuditada) + unidadesRecibidas);
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var confirmada = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: unidadesRecibidas));

        var respuesta = await VincularAsync(ctx.Admin, orden.Id, confirmada.Id);

        var resultado = await ResultadoAsync(respuesta);
        Assert.Equal((orden.Id, estadoEsperado), (resultado.IdOrdenCompra, resultado.EstadoDeLaOrden));
        Assert.Equal([confirmada.Id], resultado.IdsCompra);
        Assert.Equal(estadoEsperado, await EstadoDeOrdenAsync(ctx, orden.Id));
        var ligada = Assert.Single(await LigadasAsync(ctx.Admin, orden.Id));
        Assert.Equal((confirmada.Id, EstadoCompra.Confirmada, confirmada.Total), (ligada.Id, ligada.Estado, ligada.Total));

        await using var db = Db(ctx);
        var compra = await db.ComprobantesCompra.AsNoTracking().SingleAsync(c => c.Id == confirmada.Id);
        Assert.Equal((orden.Id, EstadoCompra.Confirmada, confirmada.Total), (compra.IdOrdenCompra, compra.Estado, compra.Total));

        var fila = await db.Auditoria.SingleAsync(a => a.Accion == "compra.edicion" && a.IdEntidad == confirmada.Id);
        Assert.Equal(ctx.IdPuntoVenta, fila.IdPuntoVenta);
        var anterior = JsonDocument.Parse(fila.ValorAnterior!).RootElement;
        var nuevo = JsonDocument.Parse(fila.ValorNuevo).RootElement;
        Assert.Equal(JsonValueKind.Null, anterior.GetProperty("id_orden_compra").ValueKind);
        Assert.Equal(orden.Id, nuevo.GetProperty("id_orden_compra").GetInt32());
        Assert.Equal(confirmada.Total, nuevo.GetProperty("total").GetDecimal());
        Assert.Equal(unidadesRecibidas, Assert.Single(nuevo.GetProperty("items").EnumerateArray()).GetProperty("cantidad").GetDecimal());
        Assert.Empty(nuevo.GetProperty("diferencias_de_stock").EnumerateArray());
        Assert.Empty(nuevo.GetProperty("diferencias_de_cuenta").EnumerateArray());
    }

    // ====================================================================================================
    // Ligar: rechazos
    // ====================================================================================================

    [Fact]
    public async Task UnaOrdenOUnaCompraQueNoExistenResponden404()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenOUnaCompraQueNoExistenResponden404));
        var orden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx));

        await CuerpoAsync(await VincularAsync(ctx.Admin, 987654, borrador.Id), HttpStatusCode.NotFound);
        await CuerpoAsync(await VincularAsync(ctx.Admin, orden.Id, 987654), HttpStatusCode.NotFound);
        await CuerpoAsync(await VincularAsync(ctx.Admin, 987654, 987655), HttpStatusCode.NotFound);

        Assert.Null(await OrdenLigadaAsync(ctx, borrador.Id));
    }

    /// <summary>update-404-first: un id que no existe responde 404 aunque el otro lado ya tenga un rechazo propio (una compra
    /// anulada o ya ligada, una orden anulada).</summary>
    [Fact]
    public async Task ElNoExisteGanaSobreCualquierOtroRechazo()
    {
        var ctx = await PrepararAsync(nameof(ElNoExisteGanaSobreCualquierOtroRechazo));
        var orden = await CrearOrdenAsync(ctx);
        var anulada = await CrearAnuladaAsync(ctx, Compra(ctx));
        var ligada = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: orden.Id));
        var idOrdenAnulada = await SembrarOrdenAnuladaAsync(ctx);

        await CuerpoAsync(await VincularAsync(ctx.Admin, 987654, anulada.Id), HttpStatusCode.NotFound);
        await CuerpoAsync(await VincularAsync(ctx.Admin, 987654, ligada.Id), HttpStatusCode.NotFound);
        await CuerpoAsync(await VincularAsync(ctx.Admin, idOrdenAnulada, 987654), HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task UnaOrdenOUnaCompraDeOtroTenantResponden404()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenOUnaCompraDeOtroTenantResponden404) + "A");
        var otro = await PrepararAsync(nameof(UnaOrdenOUnaCompraDeOtroTenantResponden404) + "B");
        var orden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx));
        var ordenAjena = await CrearOrdenAsync(otro);
        var compraAjena = await CrearBorradorAsync(otro, Compra(otro));

        await CuerpoAsync(await VincularAsync(ctx.Admin, ordenAjena.Id, borrador.Id), HttpStatusCode.NotFound);
        await CuerpoAsync(await VincularAsync(ctx.Admin, orden.Id, compraAjena.Id), HttpStatusCode.NotFound);

        Assert.Null(await OrdenLigadaAsync(ctx, borrador.Id));
        Assert.Null(await OrdenLigadaAsync(otro, compraAjena.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await EstadoDeOrdenAsync(otro, ordenAjena.Id));
    }

    [Fact]
    public async Task UnaCompraAnuladaNoSeLigaYElRechazoDeLaCompraGanaSobreElDeLaOrden()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraAnuladaNoSeLigaYElRechazoDeLaCompraGanaSobreElDeLaOrden));
        var orden = await CrearOrdenAsync(ctx);
        var idOrdenAnulada = await SembrarOrdenAnuladaAsync(ctx);
        var anulada = await CrearAnuladaAsync(ctx, Compra(ctx));

        Assert.Equal("compra_anulada", await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, anulada.Id), HttpStatusCode.Conflict));
        Assert.Equal(
            "compra_anulada", await CodigoAsync(await VincularAsync(ctx.Admin, idOrdenAnulada, anulada.Id), HttpStatusCode.Conflict));

        Assert.Null(await OrdenLigadaAsync(ctx, anulada.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await EstadoDeOrdenAsync(ctx, orden.Id));
    }

    [Fact]
    public async Task UnaNotaDeCreditoNoSeLigaAUnaOrden()
    {
        var ctx = await PrepararAsync(nameof(UnaNotaDeCreditoNoSeLigaAUnaOrden));
        var orden = await CrearOrdenAsync(ctx);
        var idNota = await SembrarNotaDeCreditoAsync(ctx);

        Assert.Equal(
            "nota_de_credito_sin_orden_de_compra",
            await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, idNota), HttpStatusCode.BadRequest));
        Assert.Null(await OrdenLigadaAsync(ctx, idNota));
    }

    /// <summary>Una compra con orden ligada (cualquiera, también esta) no se re-liga desde la orden.</summary>
    [Fact]
    public async Task UnaCompraYaLigadaNoSeVuelveALigarNiALaMismaOrdenNiAOtra()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraYaLigadaNoSeVuelveALigarNiALaMismaOrdenNiAOtra));
        var propia = await CrearOrdenAsync(ctx);
        var otra = await CrearOrdenAsync(ctx);
        var recibida = await CrearOrdenAsync(ctx);
        await PonerEstadoDeOrdenAsync(ctx, recibida.Id, EstadoOrdenCompra.Recibida);
        var ligada = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: propia.Id));

        Assert.Equal("compra_ya_vinculada", await CodigoAsync(await VincularAsync(ctx.Admin, propia.Id, ligada.Id), HttpStatusCode.Conflict));
        Assert.Equal("compra_ya_vinculada", await CodigoAsync(await VincularAsync(ctx.Admin, otra.Id, ligada.Id), HttpStatusCode.Conflict));
        Assert.Equal(
            "compra_ya_vinculada", await CodigoAsync(await VincularAsync(ctx.Admin, recibida.Id, ligada.Id), HttpStatusCode.Conflict));

        Assert.Equal(propia.Id, await OrdenLigadaAsync(ctx, ligada.Id));
        Assert.Empty(await LigadasAsync(ctx.Admin, otra.Id));
    }

    [Fact]
    public async Task UnaOrdenAnuladaNoRecibeCompras()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenAnuladaNoRecibeCompras));
        var idOrdenAnulada = await SembrarOrdenAnuladaAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx));

        var confirmada = await CrearConfirmadaAsync(ctx, Compra(ctx));

        Assert.Equal("orden_compra_anulada", await CodigoAsync(await VincularAsync(ctx.Admin, idOrdenAnulada, borrador.Id), HttpStatusCode.Conflict));
        Assert.Equal(
            "orden_compra_anulada",
            await CodigoAsync(await VincularAsync(ctx.Admin, idOrdenAnulada, borrador.Id, confirmada.Id), HttpStatusCode.Conflict));
        Assert.Null(await OrdenLigadaAsync(ctx, borrador.Id));
        Assert.Null(await OrdenLigadaAsync(ctx, confirmada.Id));
        Assert.Equal(0, await AuditoriasDeLigaduraAsync(ctx, confirmada.Id));
    }

    /// <summary>Una orden parcial o recibida admite más compras: un borrador se liga sin tocar el estado de la orden.</summary>
    [Theory]
    [InlineData(EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Recibida)]
    public async Task UnaOrdenQueYaTuvoRecepcionesAdmiteOtroBorrador(EstadoOrdenCompra estadoDeLaOrden)
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenQueYaTuvoRecepcionesAdmiteOtroBorrador) + estadoDeLaOrden);
        var orden = await CrearOrdenAsync(ctx);
        await PonerEstadoDeOrdenAsync(ctx, orden.Id, estadoDeLaOrden);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx));

        var resultado = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, borrador.Id));

        Assert.Equal(estadoDeLaOrden, resultado.EstadoDeLaOrden);
        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, borrador.Id));
        Assert.Equal(estadoDeLaOrden, await EstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Dos confirmadas que juntas cubren lo pedido, ligadas en un solo pedido: una proyección con las dos las deja
    /// recibida, el resultado trae los ids ascendentes (aunque lleguen al revés) y cada una queda auditada una vez.</summary>
    [Fact]
    public async Task DosConfirmadasQueJuntasCubrenLaOrdenLaDejanRecibida()
    {
        var ctx = await PrepararAsync(nameof(DosConfirmadasQueJuntasCubrenLaOrdenLaDejanRecibida));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var a = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 6m));
        var b = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));

        var resultado = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, b.Id, a.Id));

        Assert.Equal(EstadoOrdenCompra.Recibida, resultado.EstadoDeLaOrden);
        Assert.Equal([a.Id, b.Id], resultado.IdsCompra);
        Assert.Equal(EstadoOrdenCompra.Recibida, await EstadoDeOrdenAsync(ctx, orden.Id));
        Assert.Equal(1, await AuditoriasDeLigaduraAsync(ctx, a.Id));
        Assert.Equal(1, await AuditoriasDeLigaduraAsync(ctx, b.Id));
    }

    /// <summary>Una parte de lo pedido deja la orden parcial; ligar después una tercera compra que completa lo que falta la deja
    /// recibida: el estado sale siempre de la suma de todas las confirmadas ligadas.</summary>
    [Fact]
    public async Task UnaParteDejaLaOrdenParcialYUnaTerceraCompraLaCompleta()
    {
        var ctx = await PrepararAsync(nameof(UnaParteDejaLaOrdenParcialYUnaTerceraCompraLaCompleta));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var a = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 3m));
        var b = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 3m));
        var c = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));

        var primera = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, a.Id, b.Id));
        Assert.Equal(EstadoOrdenCompra.Parcial, primera.EstadoDeLaOrden);

        var segunda = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, c.Id));
        Assert.Equal(EstadoOrdenCompra.Recibida, segunda.EstadoDeLaOrden);
        Assert.Equal(EstadoOrdenCompra.Recibida, await EstadoDeOrdenAsync(ctx, orden.Id));
        Assert.Equal([a.Id, b.Id, c.Id], (await LigadasAsync(ctx.Admin, orden.Id)).Select(x => x.Id).Order());
    }

    /// <summary>Dos borradores ligados a la vez no reciben nada: la orden sigue pendiente y cada uno se confirma después, aun
    /// cuando el primero ya cubrió todo lo pedido.</summary>
    [Fact]
    public async Task DosBorradoresLigadosSeConfirmanAmbosAunqueElPrimeroYaCubraLaOrden()
    {
        var ctx = await PrepararAsync(nameof(DosBorradoresLigadosSeConfirmanAmbosAunqueElPrimeroYaCubraLaOrden));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var a = await CrearBorradorAsync(ctx, Compra(ctx, unidades: 10m));
        var b = await CrearBorradorAsync(ctx, Compra(ctx, unidades: 10m));

        var resultado = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, a.Id, b.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, resultado.EstadoDeLaOrden);
        Assert.Equal(0, await AuditoriasDeLigaduraAsync(ctx, a.Id, b.Id));

        await CuerpoAsync(await ctx.Admin.PostAsync($"/api/compras/{a.Id}/confirmar", null), HttpStatusCode.OK);
        Assert.Equal(EstadoOrdenCompra.Recibida, await EstadoDeOrdenAsync(ctx, orden.Id));

        await CuerpoAsync(await ctx.Admin.PostAsync($"/api/compras/{b.Id}/confirmar", null), HttpStatusCode.OK);
        Assert.Equal(EstadoOrdenCompra.Recibida, await EstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Una orden ya recibida por sus compras admite otra confirmada y sigue recibida.</summary>
    [Fact]
    public async Task UnaOrdenRecibidaPorSusComprasAdmiteOtraConfirmada()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenRecibidaPorSusComprasAdmiteOtraConfirmada));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 10m, idOrdenCompra: orden.Id));
        Assert.Equal(EstadoOrdenCompra.Recibida, await EstadoDeOrdenAsync(ctx, orden.Id));
        var otra = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 2m));

        var resultado = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, otra.Id));

        Assert.Equal(EstadoOrdenCompra.Recibida, resultado.EstadoDeLaOrden);
        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, otra.Id));
        Assert.Equal(1, await AuditoriasDeLigaduraAsync(ctx, otra.Id));
    }

    /// <summary>La marca manual de recibida pesa sobre el libro: una orden marcada a mano admite la factura que nunca pudo
    /// ligar y sigue recibida.</summary>
    [Fact]
    public async Task UnaOrdenMarcadaRecibidaAManoAdmiteSuFacturaYSigueRecibida()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenMarcadaRecibidaAManoAdmiteSuFacturaYSigueRecibida));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        await MarcarRecibidaAMano(ctx, orden.Id);
        var confirmada = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));

        var resultado = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, confirmada.Id));

        Assert.Equal(EstadoOrdenCompra.Recibida, resultado.EstadoDeLaOrden);
        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, confirmada.Id));
        await using var db = Db(ctx);
        Assert.NotNull((await db.OrdenesCompra.AsNoTracking().SingleAsync(o => o.Id == orden.Id)).FechaRecibidaManual);
    }

    // ====================================================================================================
    // Ligar varias: lista, atomicidad y mensajes
    // ====================================================================================================

    [Fact]
    public async Task UnaListaVaciaOSinCamposEs400ComprasRequeridasYElNoExisteDeLaOrdenGana()
    {
        var ctx = await PrepararAsync(nameof(UnaListaVaciaOSinCamposEs400ComprasRequeridasYElNoExisteDeLaOrdenGana));
        var orden = await CrearOrdenAsync(ctx);

        Assert.Equal("compras_requeridas", await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id), HttpStatusCode.BadRequest));
        Assert.Equal(
            "compras_requeridas",
            await CodigoAsync(
                await ctx.Admin.PostAsJsonAsync($"/api/ordenes-compra/{orden.Id}/vincular-compras", new { }), HttpStatusCode.BadRequest));
        await CuerpoAsync(await VincularAsync(ctx.Admin, 987654), HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task LosIdsRepetidosCuentanUnaVez()
    {
        var ctx = await PrepararAsync(nameof(LosIdsRepetidosCuentanUnaVez));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var confirmada = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 10m));

        var resultado = await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, confirmada.Id, confirmada.Id));

        Assert.Equal([confirmada.Id], resultado.IdsCompra);
        Assert.Equal(1, await AuditoriasDeLigaduraAsync(ctx, confirmada.Id));
    }

    /// <summary>Todas o ninguna: con una compra buena (confirmada) y otra que no se puede ligar, no queda ligada ni auditada
    /// ninguna y la orden no se proyecta. Cada regla se prueba con la mala delante o detrás de la buena.</summary>
    [Fact]
    public async Task UnaCompraQueNoSePuedeLigarDejaTodasSinLigarNiAuditar()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraQueNoSePuedeLigarDejaTodasSinLigarNiAuditar));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var otraOrden = await CrearOrdenAsync(ctx, unidades: 10m);
        var buena = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 10m));
        var buena2 = await CrearBorradorAsync(ctx, Compra(ctx, unidades: 1m));
        var anulada = await CrearAnuladaAsync(ctx, Compra(ctx));
        var yaLigada = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: otraOrden.Id));
        var deOtroProveedor = await CrearBorradorAsync(ctx, Compra(ctx, idProveedor: ctx.IdProveedor2));
        var nota = await SembrarNotaDeCreditoAsync(ctx);

        Assert.Equal("compra_anulada", await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, buena.Id, anulada.Id), HttpStatusCode.Conflict));
        Assert.Equal("compra_ya_vinculada", await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, yaLigada.Id, buena.Id), HttpStatusCode.Conflict));
        Assert.Equal(
            "proveedor_no_coincide_con_la_orden",
            await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, buena.Id, buena2.Id, deOtroProveedor.Id), HttpStatusCode.BadRequest));
        Assert.Equal(
            "nota_de_credito_sin_orden_de_compra",
            await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, buena.Id, nota), HttpStatusCode.BadRequest));
        await CuerpoAsync(await VincularAsync(ctx.Admin, orden.Id, buena.Id, 987654), HttpStatusCode.NotFound);

        Assert.Null(await OrdenLigadaAsync(ctx, buena.Id));
        Assert.Null(await OrdenLigadaAsync(ctx, buena2.Id));
        Assert.Equal(otraOrden.Id, await OrdenLigadaAsync(ctx, yaLigada.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await EstadoDeOrdenAsync(ctx, orden.Id));
        Assert.Equal(0, await AuditoriasDeLigaduraAsync(ctx, buena.Id, buena2.Id));
    }

    /// <summary>Con varias compras en el pedido, el rechazo nombra la que lo causó (número externo y id).</summary>
    [Fact]
    public async Task ElRechazoNombraLaCompraQueLoCausa()
    {
        var ctx = await PrepararAsync(nameof(ElRechazoNombraLaCompraQueLoCausa));
        var orden = await CrearOrdenAsync(ctx);
        var buena = await CrearBorradorAsync(ctx, Compra(ctx));
        var anulada = await CrearAnuladaAsync(ctx, Compra(ctx));
        var deOtroProveedor = await CrearBorradorAsync(ctx, Compra(ctx, idProveedor: ctx.IdProveedor2));

        var porAnulada = await CuerpoAsync(await VincularAsync(ctx.Admin, orden.Id, buena.Id, anulada.Id), HttpStatusCode.Conflict);
        var porProveedor = await CuerpoAsync(await VincularAsync(ctx.Admin, orden.Id, buena.Id, deOtroProveedor.Id), HttpStatusCode.BadRequest);

        Assert.Contains($"{anulada.NumeroExterno} (#{anulada.Id})", porAnulada);
        Assert.DoesNotContain(buena.NumeroExterno!, porAnulada);
        Assert.Contains($"{deOtroProveedor.NumeroExterno} (#{deOtroProveedor.Id})", porProveedor);
    }

    /// <summary>Dos pedidos concurrentes con compras distintas de la misma orden: el lock de la orden los serializa, los dos
    /// ganan y la proyección del segundo ve las dos.</summary>
    [Fact]
    public async Task DosLigadurasConcurrentesDeComprasDistintasGananYLaOrdenVeAmbas()
    {
        var ctx = await PrepararAsync(nameof(DosLigadurasConcurrentesDeComprasDistintasGananYLaOrdenVeAmbas));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var a = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 6m));
        var b = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));

        var respuestas = await Task.WhenAll(VincularAsync(ctx.Admin, orden.Id, a.Id), VincularAsync(ctx.Admin, orden.Id, b.Id));

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Equal(EstadoOrdenCompra.Recibida, await EstadoDeOrdenAsync(ctx, orden.Id));
        Assert.Equal(2, (await LigadasAsync(ctx.Admin, orden.Id)).Count);
        Assert.Equal(1, await AuditoriasDeLigaduraAsync(ctx, a.Id));
        Assert.Equal(1, await AuditoriasDeLigaduraAsync(ctx, b.Id));
    }

    [Fact]
    public async Task UnProveedorOUnPuntoDeVentaDistintosDeLosDeLaOrdenNoSeLigan()
    {
        var ctx = await PrepararAsync(nameof(UnProveedorOUnPuntoDeVentaDistintosDeLosDeLaOrdenNoSeLigan));
        var orden = await CrearOrdenAsync(ctx);
        var deOtroProveedor = await CrearBorradorAsync(ctx, Compra(ctx, idProveedor: ctx.IdProveedor2));
        var deOtroPuntoDeVenta = await CrearBorradorAsync(ctx, Compra(ctx, idPuntoVenta: ctx.IdPuntoVenta2));

        Assert.Equal(
            "proveedor_no_coincide_con_la_orden",
            await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, deOtroProveedor.Id), HttpStatusCode.BadRequest));
        Assert.Equal(
            "punto_de_venta_no_coincide_con_la_orden",
            await CodigoAsync(await VincularAsync(ctx.Admin, orden.Id, deOtroPuntoDeVenta.Id), HttpStatusCode.BadRequest));

        Assert.Null(await OrdenLigadaAsync(ctx, deOtroProveedor.Id));
        Assert.Null(await OrdenLigadaAsync(ctx, deOtroPuntoDeVenta.Id));
    }

    [Fact]
    public async Task SoloUnAdminLigaYLaCompraQuedaSinLigarParaElVendedor()
    {
        var ctx = await PrepararAsync(nameof(SoloUnAdminLigaYLaCompraQuedaSinLigarParaElVendedor));
        var orden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx));

        await CuerpoAsync(await VincularAsync(ctx.Vendedor, orden.Id, borrador.Id), HttpStatusCode.Forbidden);

        Assert.Null(await OrdenLigadaAsync(ctx, borrador.Id));
    }

    // ====================================================================================================
    // Ligar: carreras (rendezvous determinístico en TransactionStartedAsync: la lectura que manda es la del lock)
    // ====================================================================================================

    private async Task<(HttpClient Cliente, WebApplicationFactory<Program> Fabrica, TaskCompletionSource Iniciada, TaskCompletionSource Continuar)>
        ClientePausadoAsync(Contexto ctx)
    {
        var iniciada = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var continuar = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var interceptor = new InterceptorDePausaTrasIniciarLaTransaccion(iniciada, continuar);

        var fabrica = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddDbContext<WaysDbContext>((_, options) => options.AddInterceptors(interceptor))));
        var cliente = fabrica.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(ctx.MailAdmin, ctx.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return (cliente, fabrica, iniciada, continuar);
    }

    /// <summary>La compra se anula mientras la ligadura espera su lock: el estado que cuenta es el que ve bajo él.</summary>
    [Fact]
    public async Task UnaAnulacionQueGanaLaCarreraHaceQueLaLigaduraResponda409CompraAnulada()
    {
        var ctx = await PrepararAsync(nameof(UnaAnulacionQueGanaLaCarreraHaceQueLaLigaduraResponda409CompraAnulada));
        var orden = await CrearOrdenAsync(ctx);
        var confirmada = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));

        var (cliente, fabrica, iniciada, continuar) = await ClientePausadoAsync(ctx);
        await using var _ = fabrica;
        using var __ = cliente;

        var tareaLigadura = VincularAsync(cliente, orden.Id, confirmada.Id);
        await iniciada.Task;

        await CuerpoAsync(await ctx.Admin.PostAsync($"/api/compras/{confirmada.Id}/anular", null), HttpStatusCode.OK);
        continuar.TrySetResult();

        Assert.Equal("compra_anulada", await CodigoAsync(await tareaLigadura, HttpStatusCode.Conflict));
        Assert.Null(await OrdenLigadaAsync(ctx, confirmada.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, await EstadoDeOrdenAsync(ctx, orden.Id));
    }

    /// <summary>Otra orden liga la misma compra mientras la primera espera su lock: la que pierde ve la ligadura ya escrita y no
    /// la pisa.</summary>
    [Fact]
    public async Task UnaLigaduraQueGanaLaCarreraHaceQueLaOtraResponda409CompraYaVinculada()
    {
        var ctx = await PrepararAsync(nameof(UnaLigaduraQueGanaLaCarreraHaceQueLaOtraResponda409CompraYaVinculada));
        var ordenPerdedora = await CrearOrdenAsync(ctx);
        var ordenGanadora = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx));

        var (cliente, fabrica, iniciada, continuar) = await ClientePausadoAsync(ctx);
        await using var _ = fabrica;
        using var __ = cliente;

        var tareaPerdedora = VincularAsync(cliente, ordenPerdedora.Id, borrador.Id);
        await iniciada.Task;

        await CuerpoAsync(await VincularAsync(ctx.Admin, ordenGanadora.Id, borrador.Id), HttpStatusCode.OK);
        continuar.TrySetResult();

        Assert.Equal("compra_ya_vinculada", await CodigoAsync(await tareaPerdedora, HttpStatusCode.Conflict));
        Assert.Equal(ordenGanadora.Id, await OrdenLigadaAsync(ctx, borrador.Id));
    }

    // ====================================================================================================
    // Desvincular
    // ====================================================================================================

    private static Task<HttpResponseMessage> DesvincularAsync(HttpClient cliente, int idOrden, int idCompra) =>
        cliente.PostAsJsonAsync($"/api/ordenes-compra/{idOrden}/desvincular-compra", new SolicitudDeDesvinculacionDeCompra(idCompra));

    private static async Task<CompraDesvinculadaDeOrden> DesvinculadaAsync(HttpResponseMessage respuesta) =>
        JsonSerializer.Deserialize<CompraDesvinculadaDeOrden>(await CuerpoAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;

    /// <summary>Dos confirmadas cubren la orden: al soltar una queda parcial y al soltar la otra, pendiente. La compra soltada
    /// conserva total, estado y movimientos de stock, se audita y vuelve a ser vinculable.</summary>
    [Fact]
    public async Task SoltarConfirmadasReproyectaLaOrdenYNoTocaLaCompra()
    {
        var ctx = await PrepararAsync(nameof(SoltarConfirmadasReproyectaLaOrdenYNoTocaLaCompra));
        var orden = await CrearOrdenAsync(ctx, unidades: 10m);
        var primera = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 6m));
        var segunda = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));
        Assert.Equal(
            EstadoOrdenCompra.Recibida, (await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, primera.Id, segunda.Id))).EstadoDeLaOrden);

        await using var db = Db(ctx);
        var movimientosAntes = await db.MovimientosStock.CountAsync();
        var cuentaAntes = await db.MovimientosCuentaCorrienteProveedor.CountAsync();

        var resultado = await DesvinculadaAsync(await DesvincularAsync(ctx.Admin, orden.Id, segunda.Id));

        Assert.Equal(new CompraDesvinculadaDeOrden(orden.Id, segunda.Id, EstadoOrdenCompra.Parcial), resultado);
        Assert.Equal(EstadoOrdenCompra.Parcial, await EstadoDeOrdenAsync(ctx, orden.Id));
        Assert.Equal([primera.Id], (await LigadasAsync(ctx.Admin, orden.Id)).Select(c => c.Id));
        Assert.Contains(segunda.Id, (await VinculablesAsync(ctx.Admin, orden.Id)).Select(c => c.Id));

        var compra = await db.ComprobantesCompra.AsNoTracking().SingleAsync(c => c.Id == segunda.Id);
        Assert.Equal((null, EstadoCompra.Confirmada, segunda.Total), (compra.IdOrdenCompra, compra.Estado, compra.Total));
        Assert.Equal(movimientosAntes, await db.MovimientosStock.CountAsync());
        Assert.Equal(cuentaAntes, await db.MovimientosCuentaCorrienteProveedor.CountAsync());

        var fila = await db.Auditoria.Where(a => a.Accion == "compra.edicion" && a.IdEntidad == segunda.Id).OrderBy(a => a.Id).LastAsync();
        Assert.Equal(orden.Id, JsonDocument.Parse(fila.ValorAnterior!).RootElement.GetProperty("id_orden_compra").GetInt32());
        Assert.Equal(JsonValueKind.Null, JsonDocument.Parse(fila.ValorNuevo).RootElement.GetProperty("id_orden_compra").ValueKind);

        var ultima = await DesvinculadaAsync(await DesvincularAsync(ctx.Admin, orden.Id, primera.Id));
        Assert.Equal(EstadoOrdenCompra.Pendiente, ultima.EstadoDeLaOrden);
    }

    /// <summary>Un borrador se suelta aunque su orden esté anulada, sin auditoría ni cambio de estado.</summary>
    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Anulada)]
    public async Task UnBorradorSeSueltaSinAuditar(EstadoOrdenCompra estadoDeLaOrden)
    {
        var ctx = await PrepararAsync(nameof(UnBorradorSeSueltaSinAuditar) + estadoDeLaOrden);
        var orden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: orden.Id));
        await PonerEstadoDeOrdenAsync(ctx, orden.Id, estadoDeLaOrden);

        var resultado = await DesvinculadaAsync(await DesvincularAsync(ctx.Admin, orden.Id, borrador.Id));

        Assert.Equal(estadoDeLaOrden, resultado.EstadoDeLaOrden);
        Assert.Null(await OrdenLigadaAsync(ctx, borrador.Id));
        Assert.Equal(0, await AuditoriasDeLigaduraAsync(ctx, borrador.Id));
    }

    [Fact]
    public async Task UnaOrdenMarcadaRecibidaAManoSigueRecibidaAlSoltarSuCompra()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenMarcadaRecibidaAManoSigueRecibidaAlSoltarSuCompra));
        var orden = await CrearOrdenAsync(ctx);
        await MarcarRecibidaAMano(ctx, orden.Id);
        var confirmada = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 4m));
        await ResultadoAsync(await VincularAsync(ctx.Admin, orden.Id, confirmada.Id));

        var resultado = await DesvinculadaAsync(await DesvincularAsync(ctx.Admin, orden.Id, confirmada.Id));

        Assert.Equal(EstadoOrdenCompra.Recibida, resultado.EstadoDeLaOrden);
    }

    [Fact]
    public async Task UnaCompraSinOrdenODeOtraOrdenNoSeSuelta()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraSinOrdenODeOtraOrdenNoSeSuelta));
        var orden = await CrearOrdenAsync(ctx);
        var otraOrden = await CrearOrdenAsync(ctx);
        var suelta = await CrearBorradorAsync(ctx, Compra(ctx));
        var deOtra = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: otraOrden.Id));

        Assert.Equal("compra_no_vinculada", await CodigoAsync(await DesvincularAsync(ctx.Admin, orden.Id, suelta.Id), HttpStatusCode.Conflict));
        Assert.Equal("compra_no_vinculada", await CodigoAsync(await DesvincularAsync(ctx.Admin, orden.Id, deOtra.Id), HttpStatusCode.Conflict));
        Assert.Equal(otraOrden.Id, await OrdenLigadaAsync(ctx, deOtra.Id));
    }

    [Fact]
    public async Task UnaCompraAnuladaConservaSuOrden()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraAnuladaConservaSuOrden));
        var orden = await CrearOrdenAsync(ctx);
        var anulada = await CrearAnuladaAsync(ctx, Compra(ctx, idOrdenCompra: orden.Id));

        Assert.Equal("compra_anulada", await CodigoAsync(await DesvincularAsync(ctx.Admin, orden.Id, anulada.Id), HttpStatusCode.Conflict));
        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, anulada.Id));
    }

    [Fact]
    public async Task SoltarConOrdenOCompraInexistentesODeOtroTenantResponde404()
    {
        var ctx = await PrepararAsync(nameof(SoltarConOrdenOCompraInexistentesODeOtroTenantResponde404));
        var ajeno = await PrepararAsync(nameof(SoltarConOrdenOCompraInexistentesODeOtroTenantResponde404) + "B");
        var orden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: orden.Id));
        var ordenAjena = await CrearOrdenAsync(ajeno);

        await CuerpoAsync(await DesvincularAsync(ctx.Admin, 999_999, borrador.Id), HttpStatusCode.NotFound);
        await CuerpoAsync(await DesvincularAsync(ctx.Admin, orden.Id, 999_999), HttpStatusCode.NotFound);
        await CuerpoAsync(await DesvincularAsync(ajeno.Admin, orden.Id, borrador.Id), HttpStatusCode.NotFound);
        await CuerpoAsync(await DesvincularAsync(ajeno.Admin, ordenAjena.Id, borrador.Id), HttpStatusCode.NotFound);
        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, borrador.Id));
    }

    [Fact]
    public async Task SoloUnAdminSuelta()
    {
        var ctx = await PrepararAsync(nameof(SoloUnAdminSuelta));
        var orden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: orden.Id));

        await CuerpoAsync(await DesvincularAsync(ctx.Vendedor, orden.Id, borrador.Id), HttpStatusCode.Forbidden);

        Assert.Equal(orden.Id, await OrdenLigadaAsync(ctx, borrador.Id));
    }

    /// <summary>La compra pasa a otra orden mientras la primera espera su lock: la ligadura nueva no se pisa.</summary>
    [Fact]
    public async Task UnCambioDeOrdenQueGanaLaCarreraNoSePierde()
    {
        var ctx = await PrepararAsync(nameof(UnCambioDeOrdenQueGanaLaCarreraNoSePierde));
        var orden = await CrearOrdenAsync(ctx);
        var otraOrden = await CrearOrdenAsync(ctx);
        var borrador = await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: orden.Id));

        var (cliente, fabrica, iniciada, continuar) = await ClientePausadoAsync(ctx);
        await using var _ = fabrica;
        using var __ = cliente;

        var tarea = DesvincularAsync(cliente, orden.Id, borrador.Id);
        await iniciada.Task;

        await DesvinculadaAsync(await DesvincularAsync(ctx.Admin, orden.Id, borrador.Id));
        await ResultadoAsync(await VincularAsync(ctx.Admin, otraOrden.Id, borrador.Id));
        continuar.TrySetResult();

        Assert.Equal("compra_no_vinculada", await CodigoAsync(await tarea, HttpStatusCode.Conflict));
        Assert.Equal(otraOrden.Id, await OrdenLigadaAsync(ctx, borrador.Id));
    }

    // ====================================================================================================
    // Compras vinculables
    // ====================================================================================================

    /// <summary>Una orden y siete compras: solo las dos sin orden, vivas, no nota de crédito, del mismo proveedor y punto de
    /// venta son vinculables, de la más reciente a la más vieja y con el borrador sin fecha al final. Cada una de las otras cinco
    /// falla exactamente una cláusula.</summary>
    [Fact]
    public async Task LasVinculablesSonSoloLasDelMismoProveedorYPuntoDeVentaSinOrdenVivasYQueNoSonNota()
    {
        var ctx = await PrepararAsync(nameof(LasVinculablesSonSoloLasDelMismoProveedorYPuntoDeVentaSinOrdenVivasYQueNoSonNota));
        var orden = await CrearOrdenAsync(ctx);
        var otraOrden = await CrearOrdenAsync(ctx);
        var hoy = DateOnly.FromDateTime(DateTime.UtcNow);

        var viejaConfirmada = await CrearConfirmadaAsync(ctx, Compra(ctx, unidades: 3m, fecha: hoy.AddDays(-5)));
        var recienteBorrador = await CrearBorradorAsync(ctx, Compra(ctx, unidades: 7m, fecha: hoy.AddDays(-1)));
        var sinFecha = await CrearBorradorAsync(ctx, Compra(ctx, unidades: 5m) with { NumeroExterno = null, FechaComprobante = null });
        await CrearBorradorAsync(ctx, Compra(ctx, idOrdenCompra: otraOrden.Id));
        await CrearAnuladaAsync(ctx, Compra(ctx));
        await CrearBorradorAsync(ctx, Compra(ctx, idProveedor: ctx.IdProveedor2));
        await CrearBorradorAsync(ctx, Compra(ctx, idPuntoVenta: ctx.IdPuntoVenta2));
        await SembrarNotaDeCreditoAsync(ctx);

        var vinculables = await VinculablesAsync(ctx.Admin, orden.Id);

        Assert.Equal([recienteBorrador.Id, viejaConfirmada.Id, sinFecha.Id], vinculables.Select(c => c.Id));

        string nombreDelTipo;
        await using (var db = Db(ctx))
        {
            nombreDelTipo = await db.TiposComprobante.Where(t => t.Id == ctx.IdTipoCFB).Select(t => t.Nombre).SingleAsync();
        }

        Assert.Equal(
            [
                new CompraVinculableAOrden(
                    recienteBorrador.Id, recienteBorrador.NumeroExterno, nombreDelTipo, hoy.AddDays(-1), EstadoCompra.Borrador,
                    recienteBorrador.Total),
                new CompraVinculableAOrden(
                    viejaConfirmada.Id, viejaConfirmada.NumeroExterno, nombreDelTipo, hoy.AddDays(-5), EstadoCompra.Confirmada,
                    viejaConfirmada.Total),
                new CompraVinculableAOrden(sinFecha.Id, null, nombreDelTipo, null, EstadoCompra.Borrador, sinFecha.Total)
            ],
            vinculables);
        Assert.Equal(3, vinculables.Select(c => c.Total).Distinct().Count());
    }

    [Fact]
    public async Task UnaCompraLigadaDejaDeSerVinculableYElVendedorLeeSinTotales()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraLigadaDejaDeSerVinculableYElVendedorLeeSinTotales));
        var orden = await CrearOrdenAsync(ctx);
        var a = await CrearBorradorAsync(ctx, Compra(ctx, fecha: DateOnly.FromDateTime(DateTime.UtcNow)));
        var b = await CrearBorradorAsync(ctx, Compra(ctx, fecha: DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-1)));

        var delVendedor = await VinculablesAsync(ctx.Vendedor, orden.Id);
        Assert.Equal([a.Id, b.Id], delVendedor.Select(c => c.Id));
        Assert.All(delVendedor, c => Assert.Null(c.Total));

        await CuerpoAsync(await VincularAsync(ctx.Admin, orden.Id, a.Id), HttpStatusCode.OK);

        Assert.Equal([b.Id], (await VinculablesAsync(ctx.Admin, orden.Id)).Select(c => c.Id));
    }

    [Fact]
    public async Task LasVinculablesDeUnaOrdenInexistenteODeOtroTenantResponden404()
    {
        var ctx = await PrepararAsync(nameof(LasVinculablesDeUnaOrdenInexistenteODeOtroTenantResponden404) + "A");
        var otro = await PrepararAsync(nameof(LasVinculablesDeUnaOrdenInexistenteODeOtroTenantResponden404) + "B");
        var ordenAjena = await CrearOrdenAsync(otro);

        await CuerpoAsync(await ctx.Admin.GetAsync("/api/ordenes-compra/987654/compras-vinculables"), HttpStatusCode.NotFound);
        await CuerpoAsync(await ctx.Admin.GetAsync($"/api/ordenes-compra/{ordenAjena.Id}/compras-vinculables"), HttpStatusCode.NotFound);
    }
}
