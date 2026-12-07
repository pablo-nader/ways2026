using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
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

namespace Ways.IntegrationTests;

/// <summary>
/// Rediseño de órdenes de compra, S17: la edición de una orden de un lote recurrente con alcance (<c>SoloEsta</c> |
/// <c>TodasLasPendientesDelLote</c>), la marca por línea <c>costo_estimado_manual</c> y la actualización automática del costo
/// estimado cuando cambia el costo de un artículo (<c>PropagadorDeCostoAOrdenesDeCompra</c>).
///
/// Los importes de las líneas base: el artículo X tiene IVA 21% y entra dos veces (una con la alícuota del artículo y otra con 10,5%,
/// para ver la conversión por alícuota de la línea), el Y entra una vez y hay un concepto con IVA 10,5%.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesDeCompraRecurrentesEdicionTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, HttpClient Admin, HttpClient Vendedor, int IdProveedor, int IdProveedor2,
        int IdArticuloX, int IdArticuloY, int IdArea, int IdAlicuota21, int IdAlicuota105, int IdEmpleado);

    private async Task<Contexto> PrepararAsync(string nombre, WebApplicationFactory<Program>? factory = null)
    {
        var host = factory ?? fixture;

        using var root = host.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);
        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = host.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "OC-edic-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var idAlicuota21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var idAlicuota105 = await db.AlicuotasIva.Where(a => a.Porcentaje == 10.5m).Select(a => a.Id).FirstAsync();

        Proveedor NuevoProveedor(string sufijo) => new()
        {
            Cuit = CuitsDePrueba.Siguiente(), IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-{sufijo}",
            IdCondicionFiscal = condicionFiscal.Id, CreatedAt = ahora, UpdatedAt = ahora
        };

        Articulo NuevoArticulo(string sufijo) => new()
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-{sufijo}-{Guid.NewGuid():N}", Nombre = $"Articulo {sufijo}",
            IdArea = area.Id, IdAlicuotaIva = idAlicuota21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };

        var proveedor = NuevoProveedor("prov");
        var proveedor2 = NuevoProveedor("prov2");
        var articuloX = NuevoArticulo("x");
        var articuloY = NuevoArticulo("y");
        db.Proveedores.AddRange(proveedor, proveedor2);
        db.Articulos.AddRange(articuloX, articuloY);
        await db.SaveChangesAsync();

        var idEmpleado = await db.Usuarios.Where(u => u.Mail == mailAdmin).Select(u => u.Id).SingleAsync();

        var vendedor = host.CreateClient();
        var mailVendedor = $"{nombre.ToLowerInvariant()}-vend@ways.test";
        var alta = await admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("Vendedor edic", mailVendedor, (int)RolConocido.Vendedor, "vendedor-password-larga"));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var loginVendedor = await vendedor.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailVendedor, "vendedor-password-larga"));
        Assert.Equal(HttpStatusCode.OK, loginVendedor.StatusCode);

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, admin, vendedor, proveedor.Id, proveedor2.Id, articuloX.Id, articuloY.Id,
            area.Id, idAlicuota21, idAlicuota105, idEmpleado);
    }

    // ---- helpers --------------------------------------------------------------------------------------------------

    private static DateOnly Hoy() => DateOnly.FromDateTime(DateTime.UtcNow);

    /// <summary>X con la alícuota del artículo (21%), X con 10,5%, Y (21%) y un concepto con 10,5%.</summary>
    private static List<LineaDeOrdenSolicitada> LineasBase(Contexto ctx) =>
    [
        new(ctx.IdArticuloX, "X21", 10m, 100m),
        new(ctx.IdArticuloX, "X105", 10m, 100m, IdAlicuotaIva: ctx.IdAlicuota105),
        new(ctx.IdArticuloY, "Y", 5m, 50m),
        new(null, "Flete", 1m, 500m, IdAlicuotaIva: ctx.IdAlicuota105)
    ];

    private static List<LineaDeOrdenSolicitada> ConCosto(IEnumerable<LineaDeOrdenSolicitada> lineas, int indice, decimal costo) =>
        [.. lineas.Select((l, i) => i == indice ? l with { CostoUnitarioEstimado = costo } : l)];

    /// <summary>Un lote de <paramref name="cantidad"/> órdenes pendientes, una por día consecutivo desde mañana.</summary>
    private static async Task<LoteRecurrenteCreado> CrearLoteAsync(
        Contexto ctx, int cantidad = 3, IReadOnlyList<LineaDeOrdenSolicitada>? items = null)
    {
        var desde = Hoy().AddDays(1);
        var solicitud = new SolicitudDeLoteRecurrente(
            ctx.IdProveedor, ctx.IdPuntoVenta, desde, desde.AddDays(cantidad - 1), [1, 2, 3, 4, 5, 6, 7], "Obs original",
            items ?? LineasBase(ctx));
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var lote = JsonSerializer.Deserialize<LoteRecurrenteCreado>(cuerpo, OpcionesJson)!;
        Assert.Equal(cantidad, lote.Ordenes.Count);
        return lote;
    }

    private static async Task<OrdenDeCompraDetalle> DetalleAsync(HttpClient cliente, int id)
    {
        var respuesta = await cliente.GetAsync($"/api/ordenes-compra/{id}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraDetalle>(cuerpo, OpcionesJson)!;
    }

    /// <summary>El <c>PUT</c> con la misma fecha esperada y las mismas cabeceras de la orden, salvo lo que se pida cambiar.</summary>
    private static async Task<HttpResponseMessage> EditarAsync(
        Contexto ctx, int id, AlcanceDeEdicionDeOrden? alcance, IReadOnlyList<LineaDeOrdenSolicitada> items,
        string? observaciones = "Obs editada", int? idProveedor = null, HttpClient? cliente = null)
    {
        var actual = await DetalleAsync(ctx.Admin, id);
        var solicitud = new SolicitudDeOrdenDeCompra(
            idProveedor ?? actual.IdProveedor, actual.IdPuntoVenta, actual.FechaEsperada, observaciones, items, alcance);
        return await (cliente ?? ctx.Admin).PutAsync($"/api/ordenes-compra/{id}", JsonContent.Create(solicitud, options: OpcionesJson));
    }

    private static async Task<OrdenDeCompraEscrita> EditadaOkAsync(HttpResponseMessage respuesta)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;
    }

    private static async Task RechazadaConAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string? codigo = null)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{respuesta.StatusCode}: {cuerpo}");
        if (codigo is not null)
        {
            Assert.Contains(codigo, cuerpo);
        }
    }

    private async Task<List<ItemOrdenCompra>> LineasAsync(int idOrden)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.ItemsOrdenCompra.AsNoTracking().Where(i => i.IdOrdenCompra == idOrden).OrderBy(i => i.Orden).ToListAsync();
    }

    private async Task<OrdenCompra> OrdenAsync(int idOrden)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.OrdenesCompra.AsNoTracking().SingleAsync(o => o.Id == idOrden);
    }

    private async Task PonerEstadoAsync(int idOrden, EstadoOrdenCompra estado)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        await db.OrdenesCompra.Where(o => o.Id == idOrden).ExecuteUpdateAsync(s => s.SetProperty(o => o.Estado, estado));
    }

    private async Task PonerCostoDelArticuloAsync(
        int idArticulo, decimal costoLista, bool incluyeIva = true, decimal? nominal = null, decimal impuestoInterno = 0m)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        await db.Articulos.Where(a => a.Id == idArticulo).ExecuteUpdateAsync(s => s
            .SetProperty(a => a.CostoLista, costoLista)
            .SetProperty(a => a.CostoListaIncluyeIva, incluyeIva)
            .SetProperty(a => a.CostoNominal, nominal ?? costoLista)
            .SetProperty(a => a.ImpuestoInterno, impuestoInterno));
    }

    private async Task<int> PropagarAsync(Contexto ctx, params int[] idsArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        return await PropagadorDeCostoAOrdenesDeCompra.PropagarAsync(db, ctx.IdTenant, idsArticulo, DateTimeOffset.UtcNow, CancellationToken.None);
    }

    private static decimal?[] Costos(IEnumerable<ItemOrdenCompra> lineas) => [.. lineas.Select(l => l.CostoUnitarioEstimado)];

    private static bool[] Marcas(IEnumerable<ItemOrdenCompra> lineas) => [.. lineas.Select(l => l.CostoEstimadoManual)];

    // ====================================================================================================
    // 1. SoloEsta
    // ====================================================================================================

    [Fact]
    public async Task SoloEstaEditaUnicamenteEsaOrdenYMarcaComoManualLaLineaCuyoCostoCambio()
    {
        var ctx = await PrepararAsync(nameof(SoloEstaEditaUnicamenteEsaOrdenYMarcaComoManualLaLineaCuyoCostoCambio));
        var lote = await CrearLoteAsync(ctx);
        var (primera, segunda, tercera) = (lote.Ordenes[0].Id, lote.Ordenes[1].Id, lote.Ordenes[2].Id);

        Assert.All(await LineasAsync(primera), l => Assert.False(l.CostoEstimadoManual));

        var respuesta = await EditarAsync(ctx, primera, AlcanceDeEdicionDeOrden.SoloEsta, ConCosto(LineasBase(ctx), 0, 150m));

        var escrita = await EditadaOkAsync(respuesta);
        Assert.Null(escrita.Propagacion);
        Assert.Equal([true, false, false, false], escrita.Items.Select(i => i.CostoEstimadoManual).ToArray());
        Assert.Equal("Obs editada", escrita.Observaciones);

        var editadas = await LineasAsync(primera);
        Assert.Equal([150m, 100m, 50m, 500m], Costos(editadas));
        Assert.Equal([true, false, false, false], Marcas(editadas));

        foreach (var intacta in new[] { segunda, tercera })
        {
            var lineas = await LineasAsync(intacta);
            Assert.Equal([100m, 100m, 50m, 500m], Costos(lineas));
            Assert.All(lineas, l => Assert.False(l.CostoEstimadoManual));
            Assert.Equal("Obs original", (await OrdenAsync(intacta)).Observaciones);
        }

        // El detalle expone la marca por línea.
        var detalle = await DetalleAsync(ctx.Admin, primera);
        Assert.Equal([true, false, false, false], detalle.Items.Select(i => i.CostoEstimadoManual).ToArray());
    }

    [Fact]
    public async Task UnaEdicionQueNoCambiaElCostoConservaLasMarcasQueYaHabia()
    {
        var ctx = await PrepararAsync(nameof(UnaEdicionQueNoCambiaElCostoConservaLasMarcasQueYaHabia));
        var lote = await CrearLoteAsync(ctx);
        var primera = lote.Ordenes[0].Id;

        await EditadaOkAsync(await EditarAsync(ctx, primera, AlcanceDeEdicionDeOrden.SoloEsta, ConCosto(LineasBase(ctx), 0, 150m)));

        // Segunda edición: mismas líneas que quedaron (el costo de la marcada se reenvía igual) y otra observación.
        var mismas = ConCosto(LineasBase(ctx), 0, 150m);
        var escrita = await EditadaOkAsync(
            await EditarAsync(ctx, primera, AlcanceDeEdicionDeOrden.SoloEsta, mismas, observaciones: "Otra"));

        Assert.Equal([true, false, false, false], escrita.Items.Select(i => i.CostoEstimadoManual).ToArray());
        Assert.Equal("Otra", (await OrdenAsync(primera)).Observaciones);
    }

    // ====================================================================================================
    // 2. TodasLasPendientesDelLote
    // ====================================================================================================

    [Fact]
    public async Task TodasAplicaLasLineasYLasObservacionesATodaOrdenPendienteYRecalculaLosTotales()
    {
        var ctx = await PrepararAsync(nameof(TodasAplicaLasLineasYLasObservacionesATodaOrdenPendienteYRecalculaLosTotales));
        var lote = await CrearLoteAsync(ctx);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();

        foreach (var id in ids)
        {
            Assert.Equal(3170m, (await DetalleAsync(ctx.Admin, id)).Totales.TotalEstimado);
        }

        var fechasAntes = (await Task.WhenAll(ids.Select(OrdenAsync))).Select(o => o.FechaEsperada).ToList();

        var respuesta = await EditarAsync(
            ctx, ids[0], AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote, ConCosto(LineasBase(ctx), 0, 150m));

        var escrita = await EditadaOkAsync(respuesta);
        var propagacion = Assert.IsType<PropagacionDeLote>(escrita.Propagacion);
        Assert.Equal(ids.Order().ToList(), propagacion.Actualizadas);
        Assert.Empty(propagacion.Omitidas);

        for (var i = 0; i < ids.Count; i++)
        {
            var orden = await OrdenAsync(ids[i]);
            Assert.Equal("Obs editada", orden.Observaciones);
            Assert.Equal(fechasAntes[i], orden.FechaEsperada);
            Assert.Equal(lote.Ordenes[i].Numero, orden.Numero);
            Assert.Equal(ctx.IdProveedor, orden.IdProveedor);

            var lineas = await LineasAsync(ids[i]);
            Assert.Equal([150m, 100m, 50m, 500m], Costos(lineas));
            Assert.Equal([true, false, false, false], Marcas(lineas));
            Assert.Equal(3775m, (await DetalleAsync(ctx.Admin, ids[i])).Totales.TotalEstimado);
        }
    }

    [Fact]
    public async Task TodasNoTocaLasOrdenesQueYaNoEstanPendientesYLasInformaComoOmitidas()
    {
        var ctx = await PrepararAsync(nameof(TodasNoTocaLasOrdenesQueYaNoEstanPendientesYLasInformaComoOmitidas));
        var lote = await CrearLoteAsync(ctx, cantidad: 4);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();
        await PonerEstadoAsync(ids[1], EstadoOrdenCompra.Parcial);
        await PonerEstadoAsync(ids[2], EstadoOrdenCompra.Recibida);
        await PonerEstadoAsync(ids[3], EstadoOrdenCompra.Anulada);

        var escrita = await EditadaOkAsync(await EditarAsync(
            ctx, ids[0], AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote, ConCosto(LineasBase(ctx), 1, 123m)));

        var propagacion = Assert.IsType<PropagacionDeLote>(escrita.Propagacion);
        Assert.Equal([ids[0]], propagacion.Actualizadas);
        Assert.Equal(
            [
                (ids[1], EstadoOrdenCompra.Parcial, lote.Ordenes[1].Numero),
                (ids[2], EstadoOrdenCompra.Recibida, lote.Ordenes[2].Numero),
                (ids[3], EstadoOrdenCompra.Anulada, lote.Ordenes[3].Numero)
            ],
            propagacion.Omitidas.Select(o => (o.Id, o.Estado, o.Numero)).ToList());

        Assert.Equal([100m, 123m, 50m, 500m], Costos(await LineasAsync(ids[0])));
        foreach (var intacta in ids.Skip(1))
        {
            var lineas = await LineasAsync(intacta);
            Assert.Equal([100m, 100m, 50m, 500m], Costos(lineas));
            Assert.All(lineas, l => Assert.False(l.CostoEstimadoManual));
            Assert.Equal("Obs original", (await OrdenAsync(intacta)).Observaciones);
        }
    }

    [Fact]
    public async Task TodasEnLasOtrasOrdenesConservaSusMarcasPropiasYMarcaLoQueCambioLaEditada()
    {
        var ctx = await PrepararAsync(nameof(TodasEnLasOtrasOrdenesConservaSusMarcasPropiasYMarcaLoQueCambioLaEditada));
        var lote = await CrearLoteAsync(ctx);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();

        // La tercera orden ya tenía manual su línea de Y (editada antes solo ella).
        await EditadaOkAsync(await EditarAsync(ctx, ids[2], AlcanceDeEdicionDeOrden.SoloEsta, ConCosto(LineasBase(ctx), 2, 60m)));

        // Ahora, con alcance de lote, se cambia el costo de la primera línea de X desde la primera orden; Y viaja con su costo base.
        await EditadaOkAsync(await EditarAsync(
            ctx, ids[0], AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote, ConCosto(LineasBase(ctx), 0, 150m)));

        bool[] soloLaPrimera = [true, false, false, false];
        Assert.Equal(soloLaPrimera, Marcas(await LineasAsync(ids[0])));
        Assert.Equal(soloLaPrimera, Marcas(await LineasAsync(ids[1])));
        var tercera = await LineasAsync(ids[2]);
        Assert.Equal([true, false, true, false], Marcas(tercera));
        Assert.Equal([150m, 100m, 50m, 500m], Costos(tercera));
    }

    [Fact]
    public async Task UnFalloALaMitadDeUnaEdicionConAlcanceDeLoteNoDejaNadaEscritoYElMismoPedidoSinFalloEscribeTodo()
    {
        var ctx = await PrepararAsync(
            nameof(UnFalloALaMitadDeUnaEdicionConAlcanceDeLoteNoDejaNadaEscritoYElMismoPedidoSinFalloEscribeTodo));
        var lote = await CrearLoteAsync(ctx);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();
        var items = ConCosto(LineasBase(ctx), 0, 150m);
        var interceptor = new InterceptorQueRompeLaPrimeraEscritura("items_orden_compra", "40001");

        HttpResponseMessage fallida;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            fallida = await EditarAsync(ctx, ids[0], AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote, items);
        }

        await RechazadaConAsync(fallida, HttpStatusCode.ServiceUnavailable, "resultado_incierto");
        Assert.Equal(1, interceptor.Intentos);

        // Los DELETE y los UPDATE de las cabeceras que ya corrieron en la transacción se deshicieron: ninguna orden cambió.
        foreach (var id in ids)
        {
            var lineas = await LineasAsync(id);
            Assert.Equal([100m, 100m, 50m, 500m], Costos(lineas));
            Assert.All(lineas, l => Assert.False(l.CostoEstimadoManual));
            Assert.Equal(4, lineas.Count);
            Assert.Equal("Obs original", (await OrdenAsync(id)).Observaciones);
        }

        var propagacion = (await EditadaOkAsync(
            await EditarAsync(ctx, ids[0], AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote, items))).Propagacion!;
        Assert.Equal(ids.Order().ToList(), propagacion.Actualizadas);
    }

    // ====================================================================================================
    // 3. Matriz 400 / 404 / 409 y autorización
    // ====================================================================================================

    [Fact]
    public async Task ElAlcanceSeExigeEnUnaOrdenDeLoteYSeRechazaEnLasDemasSinDescartarseEnSilencio()
    {
        var ctx = await PrepararAsync(nameof(ElAlcanceSeExigeEnUnaOrdenDeLoteYSeRechazaEnLasDemasSinDescartarseEnSilencio));
        var lote = await CrearLoteAsync(ctx);
        var deLote = lote.Ordenes[0].Id;

        await RechazadaConAsync(
            await EditarAsync(ctx, deLote, alcance: null, LineasBase(ctx)), HttpStatusCode.BadRequest, "alcance_requerido");
        await RechazadaConAsync(
            await EditarAsync(ctx, deLote, (AlcanceDeEdicionDeOrden)9, LineasBase(ctx)), HttpStatusCode.BadRequest, "alcance_invalido");

        var cuerpoCrudo = JsonContent.Create(new
        {
            idProveedor = ctx.IdProveedor, idPuntoVenta = ctx.IdPuntoVenta, fechaEsperada = (DateOnly?)null, observaciones = "x",
            items = LineasBase(ctx), alcance = "Fruta"
        });
        await RechazadaConAsync(await ctx.Admin.PutAsync($"/api/ordenes-compra/{deLote}", cuerpoCrudo), HttpStatusCode.BadRequest);

        // Una orden común no tiene alcance: indicarlo es un error, nunca un valor ignorado.
        var comun = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra", new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, LineasBase(ctx)));
        Assert.Equal(HttpStatusCode.Created, comun.StatusCode);
        var idComun = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await comun.Content.ReadAsStringAsync(), OpcionesJson)!.Id;
        await RechazadaConAsync(
            await EditarAsync(ctx, idComun, AlcanceDeEdicionDeOrden.SoloEsta, LineasBase(ctx)), HttpStatusCode.BadRequest, "alcance_no_aplica");

        // El POST tampoco lo acepta.
        var conAlcance = await ctx.Admin.PostAsync(
            "/api/ordenes-compra",
            JsonContent.Create(
                new SolicitudDeOrdenDeCompra(
                    ctx.IdProveedor, ctx.IdPuntoVenta, null, null, LineasBase(ctx), AlcanceDeEdicionDeOrden.SoloEsta),
                options: OpcionesJson));
        await RechazadaConAsync(conAlcance, HttpStatusCode.BadRequest, "alcance_no_aplica");

        // Sin alcance, una orden común se edita como siempre y no lleva marcas.
        var editada = await EditadaOkAsync(await EditarAsync(ctx, idComun, alcance: null, ConCosto(LineasBase(ctx), 0, 77m)));
        Assert.Null(editada.Propagacion);
        Assert.All(await LineasAsync(idComun), l => Assert.False(l.CostoEstimadoManual));

        // Nada de lo rechazado escribió algo.
        Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(deLote)));
    }

    [Theory]
    [InlineData(AlcanceDeEdicionDeOrden.SoloEsta)]
    [InlineData(AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote)]
    public async Task UnaOrdenDeLoteQueYaNoEstaPendienteNoSePuedeEditarConNingunAlcance(AlcanceDeEdicionDeOrden alcance)
    {
        var ctx = await PrepararAsync($"{nameof(UnaOrdenDeLoteQueYaNoEstaPendienteNoSePuedeEditarConNingunAlcance)}{(int)alcance}");
        var lote = await CrearLoteAsync(ctx);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();
        await PonerEstadoAsync(ids[1], EstadoOrdenCompra.Parcial);

        await RechazadaConAsync(
            await EditarAsync(ctx, ids[1], alcance, ConCosto(LineasBase(ctx), 0, 150m)),
            HttpStatusCode.Conflict, "orden_compra_no_editable");

        foreach (var id in ids)
        {
            Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(id)));
            Assert.Equal("Obs original", (await OrdenAsync(id)).Observaciones);
        }
    }

    [Fact]
    public async Task UnaOrdenInexistenteODeOtroTenantResponde404AntesDeValidarElAlcance()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenInexistenteODeOtroTenantResponde404AntesDeValidarElAlcance));
        var otro = await PrepararAsync($"{nameof(UnaOrdenInexistenteODeOtroTenantResponde404AntesDeValidarElAlcance)}B");
        var loteDelOtro = await CrearLoteAsync(otro);

        var invalida = new SolicitudDeOrdenDeCompra(
            ctx.IdProveedor, ctx.IdPuntoVenta, null, null, [], (AlcanceDeEdicionDeOrden)9);

        await RechazadaConAsync(
            await ctx.Admin.PutAsync("/api/ordenes-compra/999999999", JsonContent.Create(invalida, options: OpcionesJson)),
            HttpStatusCode.NotFound);
        await RechazadaConAsync(
            await ctx.Admin.PutAsync(
                $"/api/ordenes-compra/{loteDelOtro.Ordenes[0].Id}", JsonContent.Create(invalida, options: OpcionesJson)),
            HttpStatusCode.NotFound);
        Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(loteDelOtro.Ordenes[0].Id)));
    }

    [Fact]
    public async Task ElProveedorDeUnaOrdenDeLoteNoSeCambiaPeroUnaOrdenComunSiSigueSiendoLibre()
    {
        var ctx = await PrepararAsync(nameof(ElProveedorDeUnaOrdenDeLoteNoSeCambiaPeroUnaOrdenComunSiSigueSiendoLibre));
        var lote = await CrearLoteAsync(ctx);

        await RechazadaConAsync(
            await EditarAsync(
                ctx, lote.Ordenes[0].Id, AlcanceDeEdicionDeOrden.SoloEsta, LineasBase(ctx), idProveedor: ctx.IdProveedor2),
            HttpStatusCode.BadRequest, "orden_lote_proveedor_inmutable");
        Assert.Equal(ctx.IdProveedor, (await OrdenAsync(lote.Ordenes[0].Id)).IdProveedor);

        var comun = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra", new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, LineasBase(ctx)));
        var idComun = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await comun.Content.ReadAsStringAsync(), OpcionesJson)!.Id;
        await EditadaOkAsync(await EditarAsync(ctx, idComun, alcance: null, LineasBase(ctx), idProveedor: ctx.IdProveedor2));
        Assert.Equal(ctx.IdProveedor2, (await OrdenAsync(idComun)).IdProveedor);
    }

    [Fact]
    public async Task SoloElAdminEditaConAlcanceYLaMarcaPorLineaLaLeenTodosLosRoles()
    {
        var ctx = await PrepararAsync(nameof(SoloElAdminEditaConAlcanceYLaMarcaPorLineaLaLeenTodosLosRoles));
        var lote = await CrearLoteAsync(ctx);
        var primera = lote.Ordenes[0].Id;

        await RechazadaConAsync(
            await EditarAsync(
                ctx, primera, AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote, ConCosto(LineasBase(ctx), 0, 150m), cliente: ctx.Vendedor),
            HttpStatusCode.Forbidden);
        Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(primera)));

        await EditadaOkAsync(await EditarAsync(ctx, primera, AlcanceDeEdicionDeOrden.SoloEsta, ConCosto(LineasBase(ctx), 0, 150m)));

        var delVendedor = await DetalleAsync(ctx.Vendedor, primera);
        Assert.Equal([true, false, false, false], delVendedor.Items.Select(i => i.CostoEstimadoManual).ToArray());
        Assert.All(delVendedor.Items, i => Assert.Null(i.CostoUnitarioEstimado));
    }

    // ====================================================================================================
    // 4. Actualización automática del costo
    // ====================================================================================================

    [Fact]
    public async Task UnCambioDeCostoDelArticuloActualizaSoloLasLineasAutomaticasDeOrdenesPendientesDeLote()
    {
        var ctx = await PrepararAsync(nameof(UnCambioDeCostoDelArticuloActualizaSoloLasLineasAutomaticasDeOrdenesPendientesDeLote));
        var lote = await CrearLoteAsync(ctx, cantidad: 4);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();

        // Una orden común con X (no es de un lote), una de lote con la línea de X marcada manual y una parcial.
        var comun = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra", new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, LineasBase(ctx)));
        var idComun = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await comun.Content.ReadAsStringAsync(), OpcionesJson)!.Id;
        await EditadaOkAsync(await EditarAsync(ctx, ids[1], AlcanceDeEdicionDeOrden.SoloEsta, ConCosto(LineasBase(ctx), 0, 321m)));
        await PonerEstadoAsync(ids[2], EstadoOrdenCompra.Parcial);

        // El costo de X pasa a 242 con IVA: sin IVA son 200 con la alícuota del artículo (21%) y 24200 / 110,5 con 10,5%.
        await PonerCostoDelArticuloAsync(ctx.IdArticuloX, 242m);
        var cambiadas = await PropagarAsync(ctx, ctx.IdArticuloX);

        // Orden 0 (automática): sus dos líneas de X cambian; Y y el concepto no. Orden 3: igual.
        Assert.Equal([200m, 219.0045m, 50m, 500m], Costos(await LineasAsync(ids[0])));
        Assert.Equal([200m, 219.0045m, 50m, 500m], Costos(await LineasAsync(ids[3])));

        // Orden 1: la primera línea de X es manual y no se toca; la segunda sí.
        var manual = await LineasAsync(ids[1]);
        Assert.Equal([321m, 219.0045m, 50m, 500m], Costos(manual));
        Assert.Equal([true, false, false, false], Marcas(manual));

        // Orden parcial y orden común: intactas.
        Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(ids[2])));
        Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(idComun)));

        Assert.Equal(5, cambiadas);

        // El descuento no se toca y los totales siguen la línea: la orden 0 con X a 200 y 219,0045.
        var detalle = await DetalleAsync(ctx.Admin, ids[0]);
        Assert.Equal(0m, detalle.Items[0].DescuentoPorcentaje);
        Assert.Equal(2000m, detalle.Items[0].Total);

        // Una segunda propagación sin cambios de costo no escribe nada.
        Assert.Equal(0, await PropagarAsync(ctx, ctx.IdArticuloX));
    }

    [Fact]
    public async Task ElCostoNominalSirveCuandoElArticuloNoTieneUnCostoDeListaUtilizableYElImpuestoInternoNoEntra()
    {
        var ctx = await PrepararAsync(nameof(ElCostoNominalSirveCuandoElArticuloNoTieneUnCostoDeListaUtilizableYElImpuestoInternoNoEntra));
        var lote = await CrearLoteAsync(ctx, cantidad: 2);
        var primera = lote.Ordenes[0].Id;

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.Articulos.Where(a => a.Id == ctx.IdArticuloY).ExecuteUpdateAsync(s => s
                .SetProperty(a => a.CostoLista, (decimal?)null)
                .SetProperty(a => a.CostoNominal, 121m)
                .SetProperty(a => a.ImpuestoInterno, 21m));
        }

        await PropagarAsync(ctx, ctx.IdArticuloY);

        // (121 - 21) / 1,21 = 82,6446
        Assert.Equal(82.6446m, (await LineasAsync(primera))[2].CostoUnitarioEstimado);
    }

    [Fact]
    public async Task EditarUnArticuloConUnCostoNuevoActualizaLasOrdenesDeLoteYUnaEdicionSinCambioDeCostoNoPisaLoTipeado()
    {
        var ctx = await PrepararAsync(
            nameof(EditarUnArticuloConUnCostoNuevoActualizaLasOrdenesDeLoteYUnaEdicionSinCambioDeCostoNoPisaLoTipeado));
        var lote = await CrearLoteAsync(ctx);
        var ids = lote.Ordenes.Select(o => o.Id).ToList();

        EdicionArticulo Edicion(string nombre, decimal? costoLista) => new(
            nombre, null, ctx.IdArea, null, null, null, null, ctx.IdAlicuota21, UnidadVenta.Unidad, null, true, costoLista, 0m,
            true, null, true, false, CostoListaPor: CostoListaPor.Unidad, CostoListaIncluyeIva: true);

        var alta = await ctx.Admin.PutAsync(
            $"/api/articulos/{ctx.IdArticuloX}", JsonContent.Create(Edicion("Articulo x", 121m), options: OpcionesJson));
        await RechazadaConAsync(alta, HttpStatusCode.OK);

        // La primera edición del costo de lista (de nada a 121) lleva X a 100 y 109,5023: las líneas ya valían 100.
        Assert.Equal([100m, 109.5023m, 50m, 500m], Costos(await LineasAsync(ids[0])));

        // Un valor tipeado a mano en una línea automática sobrevive a una edición que no toca el costo...
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.ItemsOrdenCompra
                .Where(i => i.IdOrdenCompra == ids[0] && i.Orden == 1)
                .ExecuteUpdateAsync(s => s.SetProperty(i => i.CostoUnitarioEstimado, 123m));
        }

        await RechazadaConAsync(
            await ctx.Admin.PutAsync(
                $"/api/articulos/{ctx.IdArticuloX}", JsonContent.Create(Edicion("Articulo x renombrado", 121m), options: OpcionesJson)),
            HttpStatusCode.OK);
        Assert.Equal(123m, (await LineasAsync(ids[0]))[0].CostoUnitarioEstimado);

        // ... y se reescribe cuando el costo sí cambia.
        await RechazadaConAsync(
            await ctx.Admin.PutAsync(
                $"/api/articulos/{ctx.IdArticuloX}", JsonContent.Create(Edicion("Articulo x renombrado", 242m), options: OpcionesJson)),
            HttpStatusCode.OK);
        foreach (var id in ids)
        {
            Assert.Equal([200m, 219.0045m], (await LineasAsync(id)).Take(2).Select(l => l.CostoUnitarioEstimado).ToArray());
        }
    }

    [Fact]
    public async Task LaPropagacionNoCruzaTenants()
    {
        var a = await PrepararAsync(nameof(LaPropagacionNoCruzaTenants));
        var b = await PrepararAsync($"{nameof(LaPropagacionNoCruzaTenants)}B");
        var loteA = await CrearLoteAsync(a, cantidad: 2);
        var loteB = await CrearLoteAsync(b, cantidad: 2);

        await PonerCostoDelArticuloAsync(a.IdArticuloX, 242m);
        await PonerCostoDelArticuloAsync(b.IdArticuloX, 484m);

        // Como el tenant A, aun pidiendo también el artículo del tenant B.
        await PropagarAsync(a, a.IdArticuloX, b.IdArticuloX);

        Assert.Equal([200m, 219.0045m, 50m, 500m], Costos(await LineasAsync(loteA.Ordenes[0].Id)));
        foreach (var orden in loteB.Ordenes)
        {
            Assert.Equal([100m, 100m, 50m, 500m], Costos(await LineasAsync(orden.Id)));
        }
    }

    // ====================================================================================================
    // 5. Carreras
    // ====================================================================================================

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task UnaPropagacionYUnaEdicionConcurrentesDeLaMismaOrdenNuncaPierdenLaEscrituraDeLaPersona(bool empiezaLaPropagacion)
    {
        var ctx = await PrepararAsync($"{nameof(UnaPropagacionYUnaEdicionConcurrentesDeLaMismaOrdenNuncaPierdenLaEscrituraDeLaPersona)}{empiezaLaPropagacion}");
        var lote = await CrearLoteAsync(ctx, cantidad: 2);
        var primera = lote.Ordenes[0].Id;
        await PonerCostoDelArticuloAsync(ctx.IdArticuloX, 242m);

        // Otra transacción sostiene el lock de la orden: la propagación y la edición tienen que ESPERARLO las dos.
        await using var conexion = new NpgsqlConnection(fixture.OwnerConnectionString);
        await conexion.OpenAsync();
        await using var transaccion = await conexion.BeginTransactionAsync();
        await using (var bloqueo = new NpgsqlCommand(
            "SELECT 1 FROM ordenes_compra WHERE id_orden_compra = @id FOR UPDATE", conexion, transaccion))
        {
            bloqueo.Parameters.AddWithValue("id", primera);
            await bloqueo.ExecuteScalarAsync();
        }

        Task<int> Propagacion() => Task.Run(() => PropagarAsync(ctx, ctx.IdArticuloX));
        Task<HttpResponseMessage> Edicion() => EditarAsync(
            ctx, primera, AlcanceDeEdicionDeOrden.SoloEsta, ConCosto(LineasBase(ctx), 0, 77m));

        Task<int> propagacion;
        Task<HttpResponseMessage> edicion;
        if (empiezaLaPropagacion)
        {
            propagacion = Propagacion();
            await Task.Delay(500);
            edicion = Edicion();
        }
        else
        {
            edicion = Edicion();
            await Task.Delay(500);
            propagacion = Propagacion();
        }

        await Task.Delay(1500);
        Assert.False(propagacion.IsCompleted, "La propagación tiene que esperar el lock de la orden.");
        Assert.False(edicion.IsCompleted, "La edición tiene que esperar el lock de la orden.");

        await transaccion.RollbackAsync();
        await Task.WhenAll(propagacion, edicion);
        await EditadaOkAsync(await edicion);

        // Gane quien gane el lock, la escritura de la persona queda: 77 y manual. Si la propagación fue primera, la edición ve el
        // costo ya actualizado y mide su cambio contra él; si fue segunda, la línea ya está marcada y no la pisa.
        var lineas = await LineasAsync(primera);
        Assert.Equal(77m, lineas[0].CostoUnitarioEstimado);
        Assert.True(lineas[0].CostoEstimadoManual);

        // La otra orden del lote, que nadie editó, sí sigue al costo nuevo.
        Assert.Equal(200m, (await LineasAsync(lote.Ordenes[1].Id))[0].CostoUnitarioEstimado);
    }

    // ====================================================================================================
    // 6. Baja de proveedor y de punto de venta
    // ====================================================================================================

    [Fact]
    public async Task UnProveedorReferenciadoSoloPorUnLoteNoSePuedeDarDeBaja()
    {
        var ctx = await PrepararAsync(nameof(UnProveedorReferenciadoSoloPorUnLoteNoSePuedeDarDeBaja));

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.OrdenesCompraRecurrentes.Add(new OrdenCompraRecurrente
            {
                IdTenant = ctx.IdTenant, IdPuntoVenta = ctx.IdPuntoVenta, IdProveedor = ctx.IdProveedor2, IdEmpleado = ctx.IdEmpleado,
                Desde = Hoy(), Hasta = Hoy(), DiasDeLaSemana = 1, CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        var respuesta = await ctx.Admin.DeleteAsync($"/api/proveedores/{ctx.IdProveedor2}");

        await RechazadaConAsync(respuesta, HttpStatusCode.Conflict, "proveedor_en_uso");
        Assert.Contains("órdenes de compra recurrentes", await respuesta.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }
}
