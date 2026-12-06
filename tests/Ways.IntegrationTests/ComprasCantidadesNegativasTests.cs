using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Stock;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// Líneas de compra con cantidad negativa (artículo y concepto), total siempre positivo, y la regla del proveedor con
/// razón social y CUIT para un comprobante fiscal. Cubre confirmar (stock, costo, lotes), anular, editar una confirmada,
/// el vínculo con una orden de compra y los códigos de rechazo, contra Postgres real.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ComprasCantidadesNegativasTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record SoloElEstado(EstadoOrdenCompra Estado);

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdProveedorSinCuit, int IdArticulo,
        int IdArticuloConLote, int IdArticulo2, int IdAlicuotaIva21, int IdTipoFA, int IdTipoRM, int IdTipoNCA);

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

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Neg-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = nombre, Cuit = "30-71234567-8", IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var sinCuit = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = $"{nombre} sin cuit", IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.AddRange(proveedor, sinCuit);
        await db.SaveChangesAsync();

        Articulo NuevoArticulo(string sufijo, bool controlaLote) => new()
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-{sufijo}-{Guid.NewGuid():N}", Nombre = $"Articulo {sufijo}",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            ControlaLote = controlaLote, CreatedAt = ahora, UpdatedAt = ahora
        };

        var articulo = NuevoArticulo("1", false);
        var articuloConLote = NuevoArticulo("lote", true);
        var articulo2 = NuevoArticulo("2", false);
        db.Articulos.AddRange(articulo, articuloConLote, articulo2);
        db.Parametros.Add(new Parametro
        {
            IdTenant = resultado.IdTenant, IdEmpresa = resultado.IdEmpresa, IdPuntoVenta = null,
            Clave = "lotes_habilitado", Valor = "true", CreatedAt = ahora, UpdatedAt = ahora
        });
        await db.SaveChangesAsync();

        async Task<int> TipoAsync(string codigo) =>
            await db.TiposComprobante.Where(t => t.Codigo == codigo).Select(t => t.Id).SingleAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, proveedor.Id, sinCuit.Id, articulo.Id,
            articuloConLote.Id, articulo2.Id, idAlicuotaIva21, await TipoAsync("C-FA"), await TipoAsync("C-RM"), await TipoAsync("C-NCA"));
    }

    private static LineaDeCompraSolicitada Articulo(
        Contexto ctx, decimal unidades, decimal costo = 100m, bool? actualizaCosto = null, int? idArticulo = null,
        string? codigoLote = null, DateOnly? vencimiento = null) =>
        new(idArticulo ?? ctx.IdArticulo, "Item", unidades, null, null, costo, 0m, ctx.IdAlicuotaIva21, actualizaCosto, codigoLote, vencimiento);

    private static LineaDeCompraSolicitada Concepto(Contexto ctx, decimal unidades, decimal costo) =>
        new(null, "Flete", unidades, null, null, costo, 0m, ctx.IdAlicuotaIva21);

    private static SolicitudDeCompra Compra(
        Contexto ctx, string numero, int? idProveedor = null, int? idTipo = null, params LineaDeCompraSolicitada[] lineas) =>
        new(
            idProveedor ?? ctx.IdProveedor, idTipo ?? ctx.IdTipoFA, ctx.IdPuntoVenta, numero,
            DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-1)), null, lineas);

    private static async Task<HttpResponseMessage> PostAsync(Contexto ctx, SolicitudDeCompra solicitud) =>
        await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);

    private static async Task<CompraDetalle> CrearAsync(Contexto ctx, SolicitudDeCompra solicitud)
    {
        var respuesta = await PostAsync(ctx, solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<HttpResponseMessage> ConfirmarHttpAsync(Contexto ctx, int id) =>
        await ctx.Admin.PostAsync($"/api/compras/{id}/confirmar", null);

    private static async Task<CompraDetalle> ConfirmarAsync(Contexto ctx, int id)
    {
        var respuesta = await ConfirmarHttpAsync(ctx, id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<CompraDetalle> CrearYConfirmarAsync(Contexto ctx, SolicitudDeCompra solicitud) =>
        await ConfirmarAsync(ctx, (await CrearAsync(ctx, solicitud)).Id);

    private static async Task<string> CodigoDeRechazoAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, cuerpo);
        return JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString()!;
    }

    private async Task<(decimal Stock, decimal? Costo)> EstadoAsync(Contexto ctx, int? idArticulo = null)
    {
        var id = idArticulo ?? ctx.IdArticulo;
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        var idSucursal = await SucursalDePrueba.DeAsync(db, ctx.IdPuntoVenta);
        var stock = await db.Stock.Where(s => s.IdArticulo == id && s.IdSucursal == idSucursal)
            .Select(s => (decimal?)s.Cantidad).FirstOrDefaultAsync() ?? 0m;
        var costo = await db.Articulos.Where(a => a.Id == id).Select(a => a.CostoNominal).SingleAsync();
        return (stock, costo);
    }

    private async Task<decimal> StockDelLoteAsync(Contexto ctx, int idArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        return await db.StockLotes.Where(s => s.IdArticulo == idArticulo).Select(s => s.Cantidad).SingleAsync();
    }

    // ---- confirmar: stock y costo ------------------------------------------------------------------

    [Fact]
    public async Task UnaLineaNegativaDeArticuloSacaStockNoActualizaElCostoYAnularLoDevuelve()
    {
        var ctx = await PrepararAsync(nameof(UnaLineaNegativaDeArticuloSacaStockNoActualizaElCostoYAnularLoDevuelve));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));
        Assert.Equal((10m, 121m), await EstadoAsync(ctx));

        // El costo 500 de la línea negativa es el más alto de la compra: si actualizara el costo se vería.
        var borrador = await CrearAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Concepto(ctx, 1m, 5000m), Articulo(ctx, -3m, costo: 500m)));
        Assert.Equal(-3m, borrador.Items.Single(i => i.IdArticulo is not null).Cantidad);
        Assert.False(borrador.Items.Single(i => i.IdArticulo is not null).ActualizaCosto);
        Assert.Null(borrador.Items.Single(i => i.IdArticulo is not null).PrecioSugerido);

        var confirmada = await ConfirmarAsync(ctx, borrador.Id);

        Assert.Equal((7m, 121m), await EstadoAsync(ctx));
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant)))
        {
            var movimiento = await db.MovimientosStock.SingleAsync(m => m.IdComprobanteCompra == confirmada.Id);
            Assert.Equal(-3m, movimiento.Cantidad);
            Assert.Equal(MotivoStock.Compra, movimiento.Motivo);
        }

        var anulada = await ctx.Admin.PostAsync($"/api/compras/{confirmada.Id}/anular", null);
        Assert.Equal(HttpStatusCode.OK, anulada.StatusCode);
        Assert.Equal((10m, 121m), await EstadoAsync(ctx));
    }

    [Fact]
    public async Task UnaLineaNegativaQueDejariaElStockNegativoEsRechazadaYNoCambiaNada()
    {
        var ctx = await PrepararAsync(nameof(UnaLineaNegativaQueDejariaElStockNegativoEsRechazadaYNoCambiaNada));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));
        var borrador = await CrearAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Concepto(ctx, 1m, 50000m), Articulo(ctx, -11m)));

        var respuesta = await ConfirmarHttpAsync(ctx, borrador.Id);

        Assert.Equal("compra_stock_negativo", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Equal(10m, (await EstadoAsync(ctx)).Stock);
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(EstadoCompra.Borrador, await db.ComprobantesCompra.Where(c => c.Id == borrador.Id).Select(c => c.Estado).SingleAsync());
    }

    [Fact]
    public async Task DosLineasDelMismoArticuloQueSumanPositivoNoRechazanPorUnSaldoIntermedio()
    {
        var ctx = await PrepararAsync(nameof(DosLineasDelMismoArticuloQueSumanPositivoNoRechazanPorUnSaldoIntermedio));

        // Sin stock previo: el asiento de -2 se escribe antes que el de +5 (mismo artículo) y pasa por un saldo de -2.
        var confirmada = await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, -2m), Articulo(ctx, 5m)));

        Assert.Equal(EstadoCompra.Confirmada, confirmada.Estado);
        Assert.Equal(3m, (await EstadoAsync(ctx)).Stock);
    }

    [Fact]
    public async Task UnaLineaNegativaDeUnLoteSinStockEsRechazadaYUnaConStockSacaDelLote()
    {
        var ctx = await PrepararAsync(nameof(UnaLineaNegativaDeUnLoteSinStockEsRechazadaYUnaConStockSacaDelLote));
        var vencimiento = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(90));
        var vencido = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-10));

        // Un lote que no existe se crea vacío y quedaría en negativo: se rechaza nombrando el lote.
        var sinLote = await CrearAsync(
            ctx, Compra(ctx, "0001-00000001", null, null, Concepto(ctx, 1m, 5000m),
                Articulo(ctx, -1m, idArticulo: ctx.IdArticuloConLote, codigoLote: "L-NUEVO", vencimiento: vencimiento)));
        Assert.Equal(
            "compra_stock_negativo", await CodigoDeRechazoAsync(await ConfirmarHttpAsync(ctx, sinLote.Id), HttpStatusCode.Conflict));

        await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000002", null, null,
                Articulo(ctx, 10m, idArticulo: ctx.IdArticuloConLote, codigoLote: "L-1", vencimiento: vencimiento)));
        Assert.Equal(10m, await StockDelLoteAsync(ctx, ctx.IdArticuloConLote));

        // Sacar de un lote ya vencido es válido (no es una recepción): la fecha en el pasado solo se rechaza en lo que ingresa.
        await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000003", null, null, Concepto(ctx, 1m, 5000m),
                Articulo(ctx, -4m, idArticulo: ctx.IdArticuloConLote, codigoLote: "L-1", vencimiento: vencimiento)));
        Assert.Equal(6m, await StockDelLoteAsync(ctx, ctx.IdArticuloConLote));

        var ingresoVencido = await PostAsync(
            ctx, Compra(ctx, "0001-00000004", null, null,
                Articulo(ctx, 1m, idArticulo: ctx.IdArticuloConLote, codigoLote: "L-V", vencimiento: vencido)));
        Assert.Equal("lote_vencido_en_recepcion", await CodigoDeRechazoAsync(ingresoVencido, HttpStatusCode.Conflict));

        var salidaVencida = await PostAsync(
            ctx, Compra(ctx, "0001-00000005", null, null, Concepto(ctx, 1m, 5000m),
                Articulo(ctx, -1m, idArticulo: ctx.IdArticuloConLote, codigoLote: "L-V", vencimiento: vencido)));
        Assert.Equal(HttpStatusCode.Created, salidaVencida.StatusCode);
    }

    // ---- total siempre positivo --------------------------------------------------------------------

    [Fact]
    public async Task UnTotalNegativoOEnCeroSeRechazaAlGuardarYAlEditarSinCrearNada()
    {
        var ctx = await PrepararAsync(nameof(UnTotalNegativoOEnCeroSeRechazaAlGuardarYAlEditarSinCrearNada));

        var negativo = await PostAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 1m), Articulo(ctx, -3m)));
        Assert.Equal("total_de_compra_no_positivo", await CodigoDeRechazoAsync(negativo, HttpStatusCode.BadRequest));

        var enCero = await PostAsync(ctx, Compra(ctx, "0001-00000002", null, null, Articulo(ctx, 2m), Articulo(ctx, -2m)));
        Assert.Equal("total_de_compra_no_positivo", await CodigoDeRechazoAsync(enCero, HttpStatusCode.BadRequest));

        var valido = await CrearAsync(ctx, Compra(ctx, "0001-00000003", null, null, Articulo(ctx, 5m), Articulo(ctx, -1m)));
        var editado = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{valido.Id}", Compra(ctx, "0001-00000003", null, null, Articulo(ctx, 1m), Articulo(ctx, -3m)));
        Assert.Equal("total_de_compra_no_positivo", await CodigoDeRechazoAsync(editado, HttpStatusCode.BadRequest));

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(1, await db.ComprobantesCompra.CountAsync());
    }

    [Fact]
    public async Task ElConfirmarRechazaUnBorradorCuyoTotalNoEsPositivoAunqueHayaPasadoElGuardado()
    {
        // Cláusula bajo prueba: la guarda de total de EjecutarConfirmarAsync (tras leer los ítems), por debajo del cálculo del
        // guardado. El total del borrador se pone en cero por SQL (un borrador vacío totaliza cero y el CHECK lo admite).
        var ctx = await PrepararAsync(nameof(ElConfirmarRechazaUnBorradorCuyoTotalNoEsPositivoAunqueHayaPasadoElGuardado));
        var borrador = await CrearAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 1m)));

        await using (var cruda = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant))
        {
            await using var comando = cruda.CreateCommand();
            comando.CommandText = "UPDATE comprobantes_compra SET total = 0 WHERE id_comprobante_compra = $1";
            comando.Parameters.Add(new Npgsql.NpgsqlParameter { Value = borrador.Id });
            Assert.Equal(1, await comando.ExecuteNonQueryAsync());
        }

        var respuesta = await ConfirmarHttpAsync(ctx, borrador.Id);

        Assert.Equal("total_de_compra_no_positivo", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.BadRequest));
        Assert.Equal(0m, (await EstadoAsync(ctx)).Stock);
    }

    [Fact]
    public async Task UnaNotaDeCreditoTambienExigeUnTotalPositivo()
    {
        var ctx = await PrepararAsync(nameof(UnaNotaDeCreditoTambienExigeUnTotalPositivo));

        var respuesta = await PostAsync(
            ctx, Compra(ctx, "0001-00000001", null, ctx.IdTipoNCA, Articulo(ctx, 1m, actualizaCosto: false), Articulo(ctx, -2m, actualizaCosto: false)));

        Assert.Equal("total_de_compra_no_positivo", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.BadRequest));
    }

    [Fact]
    public async Task UnaLineaNegativaConDescuentoOConCantidadCeroSeRechazaConSuCodigo()
    {
        var ctx = await PrepararAsync(nameof(UnaLineaNegativaConDescuentoOConCantidadCeroSeRechazaConSuCodigo));

        var conDescuento = await PostAsync(
            ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 5m), Articulo(ctx, -1m) with { Descuento = 10m }));
        Assert.Equal("descuento_de_item_invalido", await CodigoDeRechazoAsync(conDescuento, HttpStatusCode.BadRequest));

        var enCero = await PostAsync(ctx, Compra(ctx, "0001-00000002", null, null, Articulo(ctx, 5m), Articulo(ctx, 0m)));
        Assert.Equal("cantidad_de_item_invalida", await CodigoDeRechazoAsync(enCero, HttpStatusCode.BadRequest));
    }

    // ---- editar una confirmada ---------------------------------------------------------------------

    [Fact]
    public async Task EditarUnaCompraConfirmadaConUnaLineaNegativaAjustaElStockPorLaDiferencia()
    {
        var ctx = await PrepararAsync(nameof(EditarUnaCompraConfirmadaConUnaLineaNegativaAjustaElStockPorLaDiferencia));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));
        var compra = await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Concepto(ctx, 1m, 5000m), Articulo(ctx, -3m)));
        Assert.Equal(7m, (await EstadoAsync(ctx)).Stock);

        var respuesta = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{compra.Id}", Compra(ctx, "0001-00000002", null, null, Concepto(ctx, 1m, 5000m), Articulo(ctx, -4m)));

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        Assert.Equal((6m, 121m), await EstadoAsync(ctx));
    }

    // ---- orden de compra ---------------------------------------------------------------------------

    [Fact]
    public async Task UnaRecepcionQueNetaCeroPorLineasNegativasNoCuentaComoRecibidaYNoBloqueaAnularLaOrden()
    {
        var ctx = await PrepararAsync(nameof(UnaRecepcionQueNetaCeroPorLineasNegativasNoCuentaComoRecibidaYNoBloqueaAnularLaOrden));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));

        var respuestaOrden = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra",
            new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Pedido", 10m, 100m)]));
        Assert.Equal(HttpStatusCode.Created, respuestaOrden.StatusCode);
        var orden = (await respuestaOrden.Content.ReadFromJsonAsync<OrdenDeCompraBorrador>(OpcionesJson))!;
        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/ordenes-compra/{orden.Id}/enviar", null)).StatusCode);

        // Recepción ligada a la orden: +4 y -4 del mismo artículo, más un concepto para que el total sea positivo.
        await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Articulo(ctx, 4m), Articulo(ctx, -4m), Concepto(ctx, 1m, 1000m))
                with { IdOrdenCompra = orden.Id });

        var anulada = await ctx.Admin.PostAsync($"/api/ordenes-compra/{orden.Id}/anular", null);
        Assert.Equal(HttpStatusCode.OK, anulada.StatusCode);
    }

    [Fact]
    public async Task UnArticuloRecibidoEnNetoCuentaAunqueOtroArticuloDeLaMismaRecepcionSalgaPorMasQueEse()
    {
        // Cláusula bajo prueba: algo_recibido es por artículo. La suma de todo lo recibido (2 − 5 = −3) no puede
        // esconder que el artículo 1 sí se recibió.
        var ctx = await PrepararAsync(nameof(UnArticuloRecibidoEnNetoCuentaAunqueOtroArticuloDeLaMismaRecepcionSalgaPorMasQueEse));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m, idArticulo: ctx.IdArticulo2)));

        var respuestaOrden = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra",
            new SolicitudDeOrdenDeCompra(
                ctx.IdProveedor, ctx.IdPuntoVenta, null, null,
                [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Pedido 1", 10m, 100m), new LineaDeOrdenSolicitada(ctx.IdArticulo2, "Pedido 2", 10m, 100m)]));
        var orden = (await respuestaOrden.Content.ReadFromJsonAsync<OrdenDeCompraBorrador>(OpcionesJson))!;
        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/ordenes-compra/{orden.Id}/enviar", null)).StatusCode);

        await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Articulo(ctx, 2m), Articulo(ctx, -5m, idArticulo: ctx.IdArticulo2), Concepto(ctx, 1m, 5000m))
                with { IdOrdenCompra = orden.Id });

        var leida = await ctx.Admin.GetAsync($"/api/ordenes-compra/{orden.Id}");
        var cuerpo = await leida.Content.ReadAsStringAsync();
        Assert.True(leida.StatusCode == HttpStatusCode.OK, cuerpo);
        Assert.Equal(
            EstadoOrdenCompra.RecibidaParcial,
            JsonSerializer.Deserialize<SoloElEstado>(cuerpo, OpcionesJson)!.Estado);
    }

    [Fact]
    public async Task UnaRecepcionConNetoPositivoPorArticuloBloqueaAnularLaOrden()
    {
        var ctx = await PrepararAsync(nameof(UnaRecepcionConNetoPositivoPorArticuloBloqueaAnularLaOrden));

        var respuestaOrden = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra",
            new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Pedido", 10m, 100m)]));
        var orden = (await respuestaOrden.Content.ReadFromJsonAsync<OrdenDeCompraBorrador>(OpcionesJson))!;
        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/ordenes-compra/{orden.Id}/enviar", null)).StatusCode);

        await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 6m), Articulo(ctx, -1m)) with { IdOrdenCompra = orden.Id });

        var anulada = await ctx.Admin.PostAsync($"/api/ordenes-compra/{orden.Id}/anular", null);
        Assert.Equal(HttpStatusCode.Conflict, anulada.StatusCode);
    }

    // ---- proveedor con datos fiscales ----------------------------------------------------------------

    [Fact]
    public async Task UnComprobanteFiscalNoSeConfirmaSinCuitPeroUnBorradorSiSeGuardaYUnRemitoNoLoExige()
    {
        var ctx = await PrepararAsync(nameof(UnComprobanteFiscalNoSeConfirmaSinCuitPeroUnBorradorSiSeGuardaYUnRemitoNoLoExige));

        var borrador = await CrearAsync(ctx, Compra(ctx, "0001-00000001", ctx.IdProveedorSinCuit, null, Articulo(ctx, 1m)));
        var respuesta = await ConfirmarHttpAsync(ctx, borrador.Id);
        Assert.Equal("proveedor_sin_datos_fiscales", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Equal(0m, (await EstadoAsync(ctx)).Stock);

        var remito = await CrearYConfirmarAsync(
            ctx, Compra(ctx, "R-0001", ctx.IdProveedorSinCuit, ctx.IdTipoRM, Articulo(ctx, 1m)));
        Assert.Equal(EstadoCompra.Confirmada, remito.Estado);

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var proveedor = await db.Proveedores.SingleAsync(p => p.Id == ctx.IdProveedorSinCuit);
            proveedor.Cuit = "30-71234567-9";
            await db.SaveChangesAsync();
        }

        Assert.Equal(EstadoCompra.Confirmada, (await ConfirmarAsync(ctx, borrador.Id)).Estado);
    }

    [Fact]
    public async Task UnCuitQueNoTieneOnceDigitosTambienBloqueaLaConfirmacionDeUnComprobanteFiscal()
    {
        var ctx = await PrepararAsync(nameof(UnCuitQueNoTieneOnceDigitosTambienBloqueaLaConfirmacionDeUnComprobanteFiscal));
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            (await db.Proveedores.SingleAsync(p => p.Id == ctx.IdProveedor)).Cuit = "123";
            await db.SaveChangesAsync();
        }

        var borrador = await CrearAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 1m)));

        Assert.Equal(
            "proveedor_sin_datos_fiscales", await CodigoDeRechazoAsync(await ConfirmarHttpAsync(ctx, borrador.Id), HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task UnaNotaDeCreditoFiscalTambienExigeLosDatosDelProveedor()
    {
        var ctx = await PrepararAsync(nameof(UnaNotaDeCreditoFiscalTambienExigeLosDatosDelProveedor));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));

        var nota = await CrearAsync(
            ctx, Compra(ctx, "0001-00000050", ctx.IdProveedorSinCuit, ctx.IdTipoNCA, Articulo(ctx, 1m, actualizaCosto: false)));

        Assert.Equal("proveedor_sin_datos_fiscales", await CodigoDeRechazoAsync(await ConfirmarHttpAsync(ctx, nota.Id), HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task EditarUnaCompraConfirmadaTambienExigeLosDatosFiscalesDelProveedor()
    {
        var ctx = await PrepararAsync(nameof(EditarUnaCompraConfirmadaTambienExigeLosDatosFiscalesDelProveedor));
        var compra = await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            (await db.Proveedores.SingleAsync(p => p.Id == ctx.IdProveedor)).Cuit = null;
            await db.SaveChangesAsync();
        }

        var respuesta = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{compra.Id}", Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 8m)));

        Assert.Equal("proveedor_sin_datos_fiscales", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Equal(10m, (await EstadoAsync(ctx)).Stock);
    }

    /// <summary>Deja una transacción abierta que borra el CUIT del proveedor, lanza la operación, espera a que quede
    /// bloqueada contra esa fila y recién entonces comitea: la operación solo ve el CUIT borrado si lo lee bajo su lock.</summary>
    private async Task<HttpResponseMessage> EjecutarConElCuitBorradoPorUnaEdicionConcurrenteAsync(
        Contexto ctx, Func<Task<HttpResponseMessage>> operacion)
    {
        await using var edicion = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant);
        await using var transaccion = await edicion.BeginTransactionAsync();
        await using (var comando = edicion.CreateCommand())
        {
            comando.Transaction = transaccion;
            comando.CommandText = "UPDATE proveedores SET cuit = NULL WHERE id_proveedor = $1";
            comando.Parameters.Add(new Npgsql.NpgsqlParameter { Value = ctx.IdProveedor });
            Assert.Equal(1, await comando.ExecuteNonQueryAsync());
        }

        var pendiente = Task.Run(operacion);

        await using var observador = await fixture.AbrirConexionCrudaAsync("tenant", ctx.IdTenant);
        var limite = DateTime.UtcNow.AddSeconds(20);
        var bloqueada = false;
        while (!bloqueada && DateTime.UtcNow < limite)
        {
            await using var consulta = observador.CreateCommand();
            consulta.CommandText = "SELECT count(*) FROM pg_locks WHERE NOT granted";
            bloqueada = Convert.ToInt64(await consulta.ExecuteScalarAsync()) > 0;
            if (!bloqueada)
            {
                await Task.Delay(100);
            }
        }

        Assert.True(bloqueada, "La operación no llegó a esperar el lock del proveedor.");
        await transaccion.CommitAsync();
        return await pendiente;
    }

    [Fact]
    public async Task ElConfirmarEvaluaLosDatosFiscalesSobreLaFilaDelProveedorLeidaBajoSuLock()
    {
        // Cláusula bajo prueba: ExigirProveedorFiscalBajoLockAsync de EjecutarConfirmarAsync. Evaluar la regla sobre una
        // lectura previa al lock dejaría pasar este confirmar (el CUIT se borra mientras espera).
        var ctx = await PrepararAsync(nameof(ElConfirmarEvaluaLosDatosFiscalesSobreLaFilaDelProveedorLeidaBajoSuLock));
        var borrador = await CrearAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 1m)));

        var respuesta = await EjecutarConElCuitBorradoPorUnaEdicionConcurrenteAsync(ctx, () => ConfirmarHttpAsync(ctx, borrador.Id));

        Assert.Equal("proveedor_sin_datos_fiscales", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Equal(0m, (await EstadoAsync(ctx)).Stock);
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(EstadoCompra.Borrador, await db.ComprobantesCompra.Where(c => c.Id == borrador.Id).Select(c => c.Estado).SingleAsync());
    }

    [Fact]
    public async Task ElEditarUnaConfirmadaEvaluaLosDatosFiscalesSobreLaFilaDelProveedorLeidaBajoSuLock()
    {
        var ctx = await PrepararAsync(nameof(ElEditarUnaConfirmadaEvaluaLosDatosFiscalesSobreLaFilaDelProveedorLeidaBajoSuLock));
        var compra = await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));

        var respuesta = await EjecutarConElCuitBorradoPorUnaEdicionConcurrenteAsync(
            ctx, () => ctx.Admin.PutAsJsonAsync($"/api/compras/{compra.Id}", Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 8m))));

        Assert.Equal("proveedor_sin_datos_fiscales", await CodigoDeRechazoAsync(respuesta, HttpStatusCode.Conflict));
        Assert.Equal(10m, (await EstadoAsync(ctx)).Stock);
    }

    // ---- stock por lote: saldo final de cada clave ---------------------------------------------------

    [Fact]
    public async Task UnLoteQueQuedaEnNegativoEnNetoRechazaYNetearLineasDeLaMismaClaveNoRechazaDeMas()
    {
        // Cláusula bajo prueba: ExigirStockSuficienteParaLosAsientosQueSacan mira el saldo final de cada (artículo, lote).
        var ctx = await PrepararAsync(nameof(UnLoteQueQuedaEnNegativoEnNetoRechazaYNetearLineasDeLaMismaClaveNoRechazaDeMas));
        var vencimiento = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(90));
        LineaDeCompraSolicitada Lote(decimal unidades, string codigo) =>
            Articulo(ctx, unidades, idArticulo: ctx.IdArticuloConLote, codigoLote: codigo, vencimiento: vencimiento);

        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Lote(10m, "L-1")));

        // L-2 netea -1 (dos líneas: +2 y -3, el saldo intermedio es positivo) aunque el artículo en total sube; el lote se nombra en el rechazo.
        var rechazada = await CrearAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Lote(5m, "L-1"), Lote(2m, "L-2"), Lote(-3m, "L-2"), Articulo(ctx, 1m)));
        var respuesta = await ConfirmarHttpAsync(ctx, rechazada.Id);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        var documento = JsonDocument.Parse(cuerpo).RootElement;
        Assert.Equal("compra_stock_negativo", documento.GetProperty("codigo").GetString());
        Assert.Contains("lote", documento.GetProperty("title").GetString()!, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(10m, await StockDelLoteAsync(ctx, ctx.IdArticuloConLote));

        // L-3 nace con -2 y +5 (un saldo intermedio negativo que no es el final) y L-1 saca 2 de sus 10: netear dentro
        // de la misma clave no rechaza de más.
        var aceptada = await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000003", null, null, Lote(-2m, "L-3"), Lote(5m, "L-3"), Lote(-2m, "L-1"), Articulo(ctx, 1m)));
        Assert.Equal(EstadoCompra.Confirmada, aceptada.Estado);
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));
        Assert.Equal(11m, await db.StockLotes.Where(s => s.IdArticulo == ctx.IdArticuloConLote).SumAsync(s => s.Cantidad));
    }

    // ---- cobertura de una orden con neto negativo ----------------------------------------------------

    [Fact]
    public async Task LaCoberturaDeUnaOrdenConRecepcionNetaNegativaMuestraRecibidaCeroYPendienteLoPedido()
    {
        var ctx = await PrepararAsync(nameof(LaCoberturaDeUnaOrdenConRecepcionNetaNegativaMuestraRecibidaCeroYPendienteLoPedido));
        await CrearYConfirmarAsync(ctx, Compra(ctx, "0001-00000001", null, null, Articulo(ctx, 10m)));

        var respuestaOrden = await ctx.Admin.PostAsJsonAsync(
            "/api/ordenes-compra",
            new SolicitudDeOrdenDeCompra(ctx.IdProveedor, ctx.IdPuntoVenta, null, null, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Pedido", 10m, 100m)]));
        var orden = (await respuestaOrden.Content.ReadFromJsonAsync<OrdenDeCompraBorrador>(OpcionesJson))!;
        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/ordenes-compra/{orden.Id}/enviar", null)).StatusCode);

        await CrearYConfirmarAsync(
            ctx, Compra(ctx, "0001-00000002", null, null, Articulo(ctx, -3m), Concepto(ctx, 1m, 5000m)) with { IdOrdenCompra = orden.Id });

        var leida = await ctx.Admin.GetAsync($"/api/ordenes-compra/{orden.Id}");
        var cuerpo = await leida.Content.ReadAsStringAsync();
        Assert.True(leida.StatusCode == HttpStatusCode.OK, cuerpo);
        var cobertura = JsonSerializer.Deserialize<OrdenDeCompraDetalle>(cuerpo, OpcionesJson)!.Cobertura.Single();
        Assert.Equal(10m, cobertura.Pedida);
        Assert.Equal(0m, cobertura.Recibida);
        Assert.Equal(10m, cobertura.Pendiente);
    }
}
