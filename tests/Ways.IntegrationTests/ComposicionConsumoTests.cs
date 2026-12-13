using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Ventas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeCompuestos;
using static Ways.IntegrationTests.ApoyoDeFamilias;

namespace Ways.IntegrationTests;

/// <summary>El stock de los artículos compuestos en cada camino que vende, repone o remite (doc 10 §3).</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ComposicionConsumoTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeCompuestos apoyo = new(fixture);

    private sealed record Escenario(Local Local, int Compuesto, int A, int B) : IDisposable
    {
        public void Dispose() => Local.Dispose();
    }

    /// <summary>Un compuesto de 2 A y 3 B, con 100 de cada componente.</summary>
    private async Task<Escenario> PrepararAsync(string nombre)
    {
        var local = await apoyo.PrepararAsync(nombre);
        var a = await apoyo.ArticuloAsync(local, "a", 100m);
        var b = await apoyo.ArticuloAsync(local, "b", 100m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 2m), (b, 3m));

        return new Escenario(local, compuesto, a, b);
    }

    private async Task ExigirStockAsync(Local local, params (int Id, decimal Cantidad)[] esperados)
    {
        foreach (var (id, cantidad) in esperados)
        {
            Assert.Equal(cantidad, await apoyo.StockAsync(local, id));
        }
    }

    private async Task<int> FilasDeStockAsync(int idArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return await db.Stock.IgnoreQueryFilters().CountAsync(s => s.IdArticulo == idArticulo);
    }

    [Fact]
    public async Task LaVentaDescuentaLosComponentesSumandoLineasYLaAnulacionLosRepone()
    {
        using var x = await PrepararAsync(nameof(LaVentaDescuentaLosComponentesSumandoLineasYLaAnulacionLosRepone));

        var venta = await VenderAsync(
            x.Local, new LineaDeVenta(x.Compuesto, 2m, null), new LineaDeVenta(x.A, 1m, null),
            new LineaDeVenta(x.Compuesto, 1m, null));

        await ExigirStockAsync(x.Local, (x.A, 93m), (x.B, 91m));
        Assert.Equal(0, await FilasDeStockAsync(x.Compuesto));
        var consumos = await apoyo.ConsumosDeVentaAsync(venta.Id);
        Assert.Equal(6m, consumos.Where(c => c.IdArticulo == x.A).Sum(c => c.Cantidad));
        Assert.Equal(9m, consumos.Where(c => c.IdArticulo == x.B).Sum(c => c.Cantidad));

        await RecetaAsync(x.Local, x.Compuesto, (x.B, 1m));
        await ExigirAsync(await x.Local.Admin.PostAsync($"/api/ventas/{venta.Id}/anulacion", null), HttpStatusCode.OK);

        await ExigirStockAsync(x.Local, (x.A, 100m), (x.B, 100m));
        Assert.Equal(0, await FilasDeStockAsync(x.Compuesto));
    }

    /// <summary>La devolución repone lo que consumió la venta, no la receta vigente, en partes y entera.</summary>
    [Fact]
    public async Task LaDevolucionReponeLoConsumidoAunqueLaRecetaCambie()
    {
        using var x = await PrepararAsync(nameof(LaDevolucionReponeLoConsumidoAunqueLaRecetaCambie));
        var c = await apoyo.ArticuloAsync(x.Local, "c", 100m);
        var venta = await VenderAsync(x.Local, new LineaDeVenta(x.Compuesto, 3m, null));
        await RecetaAsync(x.Local, x.Compuesto, (c, 5m));

        var primera = await DevolverAsync(x.Local, venta.Id, x.Compuesto, 1m);

        await ExigirStockAsync(x.Local, (x.A, 96m), (x.B, 94m), (c, 100m));
        Assert.Equal([(x.A, (int?)null, 2m), (x.B, null, 3m)], await apoyo.ConsumosDeVentaAsync(primera.Id));

        await DevolverAsync(x.Local, venta.Id, x.Compuesto, 2m);

        await ExigirStockAsync(x.Local, (x.A, 100m), (x.B, 100m), (c, 100m));
        Assert.Equal(0, await FilasDeStockAsync(x.Compuesto));
    }

    [Fact]
    public async Task UnaDevolucionAnuladaNoCuentaEnLaSiguiente()
    {
        using var x = await PrepararAsync(nameof(UnaDevolucionAnuladaNoCuentaEnLaSiguiente));
        var venta = await VenderAsync(x.Local, new LineaDeVenta(x.Compuesto, 3m, null));
        var parcial = await DevolverAsync(x.Local, venta.Id, x.Compuesto, 1m);
        await ExigirAsync(await x.Local.Admin.PostAsync($"/api/ventas/{parcial.Id}/anulacion", null), HttpStatusCode.OK);
        await ExigirStockAsync(x.Local, (x.A, 94m), (x.B, 91m));

        await DevolverAsync(x.Local, venta.Id, x.Compuesto, 3m);

        await ExigirStockAsync(x.Local, (x.A, 100m), (x.B, 100m));
    }

    [Fact]
    public async Task LoVendidoAntesDeSerCompuestoSeReponeSobreElPropioArticuloYElConteoEnCeroLoLimpia()
    {
        using var local = await apoyo.PrepararAsync(
            nameof(LoVendidoAntesDeSerCompuestoSeReponeSobreElPropioArticuloYElConteoEnCeroLoLimpia));
        var a = await apoyo.ArticuloAsync(local, "a", 100m);
        var luego = await apoyo.ArticuloAsync(local, "luego", 2m);
        var venta = await VenderAsync(local, new LineaDeVenta(luego, 2m, null));
        await RecetaAsync(local, luego, (a, 1m));

        await DevolverAsync(local, venta.Id, luego, 1m);

        await ExigirStockAsync(local, (luego, 1m), (a, 100m));

        object Conteo(decimal contada) =>
            new { IdPuntoVenta = local.E.IdPuntoVenta, IdArticulo = luego, Contada = contada, Observaciones = "limpieza" };
        await ExigirRechazoAsync(
            await local.Admin.PostAsJsonAsync("/api/stock/conteos", Conteo(1m)), HttpStatusCode.Conflict,
            "articulo_compuesto_sin_stock");
        await ExigirAsync(await local.Admin.PostAsJsonAsync("/api/stock/conteos", Conteo(0m)), HttpStatusCode.OK);
        await ExigirStockAsync(local, (luego, 0m));
    }

    [Fact]
    public async Task ElRemitoDescuentaLosComponentesYAnularloReponeLoConsumido()
    {
        using var x = await PrepararAsync(nameof(ElRemitoDescuentaLosComponentesYAnularloReponeLoConsumido));
        var remito = await EmitirRemitoAsync(x, 2m);

        await ExigirStockAsync(x.Local, (x.A, 96m), (x.B, 94m));
        Assert.Equal(0, await FilasDeStockAsync(x.Compuesto));
        Assert.Equal([(x.A, 4m), (x.B, 6m)], await apoyo.ConsumosDeRemitoAsync(remito.Id));

        await RecetaAsync(x.Local, x.Compuesto, (x.B, 7m));
        await ExigirAsync(await x.Local.Admin.PostAsync($"/api/remitos/{remito.Id}/anular", null), HttpStatusCode.OK);

        await ExigirStockAsync(x.Local, (x.A, 100m), (x.B, 100m));
    }

    /// <summary>La factura de remitos no tiene items propios: no mueve stock, el consumo queda en el remito y no admite
    /// devolución.</summary>
    [Fact]
    public async Task FacturarElRemitoNoMueveStockYLaFacturaNoAdmiteDevolucion()
    {
        using var x = await PrepararAsync(nameof(FacturarElRemitoNoMueveStockYLaFacturaNoAdmiteDevolucion));
        var remito = await EmitirRemitoAsync(x, 1m);

        var respuesta = await x.Local.Admin.PostAsJsonAsync(
            "/api/remitos/facturacion",
            new SolicitudDeFacturacionDeRemitos(
                x.Local.E.IdPuntoVenta, [remito.Id], [new PagoDeVenta(x.Local.IdMedioEfectivo, remito.Total, null, 0m)], null));
        await ExigirAsync(respuesta, HttpStatusCode.Created);

        await ExigirStockAsync(x.Local, (x.A, 98m), (x.B, 97m));
        Assert.Equal([(x.A, 2m), (x.B, 3m)], await apoyo.ConsumosDeRemitoAsync(remito.Id));

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var idFactura = await db.Remitos.IgnoreQueryFilters()
            .Where(r => r.Id == remito.Id).Select(r => r.IdComprobanteVenta!.Value).SingleAsync();

        await ExigirRechazoAsync(
            await x.Local.Admin.PostAsJsonAsync(
                "/api/ventas",
                new SolicitudDeVenta(
                    x.Local.E.IdPuntoVenta, null, "NCX", idFactura, [new LineaDeVenta(x.Compuesto, 1m, null)], [], null, null)),
            HttpStatusCode.BadRequest, "comprobante_asociado_invalido");
    }

    private static async Task<RemitoDetalle> EmitirRemitoAsync(Escenario x, decimal cantidad)
    {
        var creado = await x.Local.Admin.PostAsJsonAsync(
            "/api/remitos",
            new SolicitudDeRemito(
                x.Local.E.IdPuntoVenta, null, "Calle 1", null, [new LineaDeRemito(x.Compuesto, cantidad, null)]));
        await ExigirAsync(creado, HttpStatusCode.Created);
        var borrador = (await creado.Content.ReadFromJsonAsync<RemitoDetalle>(OpcionesJson))!;

        var emitido = await x.Local.Admin.PostAsync($"/api/remitos/{borrador.Id}/emitir", null);
        await ExigirAsync(emitido, HttpStatusCode.OK);

        return (await emitido.Content.ReadFromJsonAsync<RemitoDetalle>(OpcionesJson))!;
    }

    [Fact]
    public async Task LaVentaDeUnPresupuestoConvertidoDescuentaLosComponentes()
    {
        using var x = await PrepararAsync(nameof(LaVentaDeUnPresupuestoConvertidoDescuentaLosComponentes));
        var creado = await x.Local.Admin.PostAsJsonAsync(
            "/api/presupuestos",
            new SolicitudDePresupuesto(x.Local.E.IdPuntoVenta, null, null, [new LineaDePresupuesto(x.Compuesto, 2m)]));
        await ExigirAsync(creado, HttpStatusCode.Created);
        var idPresupuesto = System.Text.Json.JsonDocument.Parse(await creado.Content.ReadAsStringAsync())
            .RootElement.GetProperty("id").GetInt32();
        await ExigirAsync(
            await x.Local.Admin.PostAsJsonAsync(
                $"/api/presupuestos/{idPresupuesto}/enviar",
                new SolicitudDeEnvio(DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30))),
            HttpStatusCode.OK);

        var venta = Venta(x.Local, new LineaDeVenta(x.Compuesto, 2m, null)) with
        {
            Lineas = null, IdPresupuestoOrigen = idPresupuesto
        };
        await ExigirAsync(await x.Local.Admin.PostAsJsonAsync("/api/ventas", venta), HttpStatusCode.Created);

        await ExigirStockAsync(x.Local, (x.A, 96m), (x.B, 94m));
    }

    [Fact]
    public async Task UnComponenteConLoteSaleDelPrimeroPorVencerYVuelveAEse()
    {
        using var local = await apoyo.PrepararAsync(nameof(UnComponenteConLoteSaleDelPrimeroPorVencerYVuelveAEse));
        var a = await apoyo.ArticuloAsync(local, "a", 10m, controlaLote: true);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 2m));
        int idViejo;
        int idNuevo;

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            var hoy = DateOnly.FromDateTime(ahora.UtcDateTime);
            db.Parametros.Add(new Parametro
            {
                IdTenant = local.E.IdTenant, IdEmpresa = local.E.IdEmpresa, Clave = "lotes_habilitado", Valor = "true",
                CreatedAt = ahora, UpdatedAt = ahora
            });
            var nuevo = new Lote
            {
                IdTenant = local.E.IdTenant, IdArticulo = a, Codigo = "NUEVO", FechaVencimiento = hoy.AddDays(90),
                CreatedAt = ahora, UpdatedAt = ahora
            };
            var viejo = new Lote
            {
                IdTenant = local.E.IdTenant, IdArticulo = a, Codigo = "VIEJO", FechaVencimiento = hoy.AddDays(10),
                CreatedAt = ahora, UpdatedAt = ahora
            };
            db.Lotes.AddRange(nuevo, viejo);
            await db.SaveChangesAsync();
            db.StockLotes.AddRange(
                new StockLote { IdTenant = local.E.IdTenant, IdArticulo = a, IdSucursal = local.IdSucursal, IdLote = nuevo.Id, Cantidad = 5m },
                new StockLote { IdTenant = local.E.IdTenant, IdArticulo = a, IdSucursal = local.IdSucursal, IdLote = viejo.Id, Cantidad = 5m });
            await db.SaveChangesAsync();
            (idViejo, idNuevo) = (viejo.Id, nuevo.Id);
        }

        var venta = await VenderAsync(local, new LineaDeVenta(compuesto, 1m, null));

        Assert.Equal([(a, (int?)idViejo, 2m)], await apoyo.ConsumosDeVentaAsync(venta.Id));
        Assert.Equal((3m, 5m), await SaldosAsync(a, idViejo, idNuevo));

        await DevolverAsync(local, venta.Id, compuesto, 1m);

        Assert.Equal((5m, 5m), await SaldosAsync(a, idViejo, idNuevo));
        await ExigirStockAsync(local, (a, 10m));
    }

    private async Task<(decimal, decimal)> SaldosAsync(int idArticulo, int idViejo, int idNuevo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var saldos = await db.StockLotes.IgnoreQueryFilters()
            .Where(s => s.IdArticulo == idArticulo)
            .ToDictionaryAsync(s => s.IdLote, s => s.Cantidad);

        return (saldos[idViejo], saldos[idNuevo]);
    }

    [Fact]
    public async Task VentasSimultaneasQueComparteComponentesEnOrdenOpuestoCompletanTodas()
    {
        using var x = await PrepararAsync(nameof(VentasSimultaneasQueComparteComponentesEnOrdenOpuestoCompletanTodas));
        var otro = await apoyo.ArticuloAsync(x.Local, "otro");
        await RecetaAsync(x.Local, otro, (x.B, 1m), (x.A, 1m));

        var ventas = Enumerable.Range(0, 16).Select(i => x.Local.Admin.PostAsJsonAsync(
            "/api/ventas",
            i % 2 == 0
                ? Venta(x.Local, new LineaDeVenta(x.Compuesto, 1m, null), new LineaDeVenta(otro, 1m, null))
                : Venta(x.Local, new LineaDeVenta(otro, 1m, null), new LineaDeVenta(x.Compuesto, 1m, null))));

        foreach (var respuesta in await Task.WhenAll(ventas))
        {
            await ExigirAsync(respuesta, HttpStatusCode.Created);
        }

        // Por venta: 3 de A (2 + 1) y 4 de B (3 + 1).
        await ExigirStockAsync(x.Local, (x.A, 100m - 48m), (x.B, 100m - 64m));
    }

    /// <summary>La venta ya leyó la receta y espera el stock: cambiar la receta tiene que esperarla.</summary>
    [Fact]
    public async Task CambiarLaRecetaEsperaALaVentaEnCurso()
    {
        using var x = await PrepararAsync(nameof(CambiarLaRecetaEsperaALaVentaEnCurso));
        Task<HttpResponseMessage>? cambio = null;

        var venta = await apoyo.ConElLockTomadoAsync(
            x.Local.E.IdTenant,
            (conexion, transaccion) => EjecutarAsync(
                conexion, transaccion, "SELECT cantidad FROM stock WHERE id_articulo = $1 FOR UPDATE", x.A),
            () => x.Local.Admin.PostAsJsonAsync("/api/ventas", Venta(x.Local, new LineaDeVenta(x.Compuesto, 1m, null))),
            async (_, _) =>
            {
                cambio = GuardarRecetaAsync(x.Local.Admin, x.Compuesto, (x.B, 10m));
                await Task.Delay(1500);
                Assert.False(cambio.IsCompleted, "La receta cambió con una venta del compuesto en curso.");
            });

        await ExigirAsync(venta, HttpStatusCode.Created);
        await ExigirAsync(await cambio!, HttpStatusCode.OK);
        await ExigirStockAsync(x.Local, (x.A, 98m), (x.B, 97m));

        await VenderAsync(x.Local, new LineaDeVenta(x.Compuesto, 1m, null));
        await ExigirStockAsync(x.Local, (x.A, 98m), (x.B, 87m));
    }

    /// <summary>Con la receta cambiando, la venta espera y consume la nueva: la lee después de tener la fila del
    /// compuesto.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LaVentaQueEsperaUnCambioDeRecetaConsumeLaNueva(bool porRemito)
    {
        using var x = await PrepararAsync($"{nameof(LaVentaQueEsperaUnCambioDeRecetaConsumeLaNueva)}-{porRemito}");
        var idRemito = 0;

        if (porRemito)
        {
            var creado = await x.Local.Admin.PostAsJsonAsync(
                "/api/remitos",
                new SolicitudDeRemito(x.Local.E.IdPuntoVenta, null, "Calle 1", null, [new LineaDeRemito(x.Compuesto, 1m, null)]));
            await ExigirAsync(creado, HttpStatusCode.Created);
            idRemito = (await creado.Content.ReadFromJsonAsync<RemitoDetalle>(OpcionesJson))!.Id;
        }

        var respuesta = await apoyo.ConElLockTomadoAsync(
            x.Local.E.IdTenant,
            async (conexion, transaccion) =>
            {
                await EjecutarAsync(
                    conexion, transaccion, "SELECT 1 FROM articulos WHERE id_articulo = $1 FOR UPDATE", x.Compuesto);
                await EjecutarAsync(
                    conexion, transaccion, "UPDATE articulos_componentes SET cantidad = 10 WHERE id_articulo = $1", x.Compuesto);
            },
            () => porRemito
                ? x.Local.Admin.PostAsync($"/api/remitos/{idRemito}/emitir", null)
                : x.Local.Admin.PostAsJsonAsync("/api/ventas", Venta(x.Local, new LineaDeVenta(x.Compuesto, 1m, null))));

        await ExigirAsync(respuesta, porRemito ? HttpStatusCode.OK : HttpStatusCode.Created);
        await ExigirStockAsync(x.Local, (x.A, 90m), (x.B, 90m));
    }

    [Fact]
    public async Task UnCompuestoQueSeVendeSinStockDejaLosComponentesEnNegativo()
    {
        using var x = await PrepararAsync(nameof(UnCompuestoQueSeVendeSinStockDejaLosComponentesEnNegativo));

        await VenderAsync(x.Local, new LineaDeVenta(x.Compuesto, 60m, null));

        await ExigirStockAsync(x.Local, (x.A, -20m), (x.B, -80m));
    }
}
