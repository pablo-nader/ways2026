using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Articulos;
using Ways.Application.Compras;
using Ways.Application.Familias;
using Ways.Application.Organizacion;
using Ways.Application.Precios;
using Ways.Application.Stock;
using Ways.Domain.Articulos;
using Ways.Domain.Composicion;
using Ways.Domain.Organizacion;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeFamilias;

namespace Ways.IntegrationTests;

/// <summary>
/// Artículos compuestos (doc 10 §3) contra Postgres real: el costo calculado sigue al costo de los componentes por cada
/// escritor, y las guardas de stock, familias, baja y edición. Las recetas se siembran directo en la base: todavía no hay
/// endpoint que las escriba.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosCompuestosTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeFamilias apoyo = new(fixture);

    private static int contadorDeFacturas;

    // =================================================================================================
    // Siembra
    // =================================================================================================

    /// <summary>Compuesto = 3 × A + 1 × B + 2 × concepto de 5. A y B nacen con costo nominal 45 (lista 50, 10% de
    /// descuento).</summary>
    private sealed record Receta(int A, int B, int Compuesto);

    private Task<int> SimpleAsync(Entorno e, string nombre) => apoyo.SembrarArticuloAsync(e, nombre, ValoresBase(e));

    private Task<int> SinCostoCargadoAsync(Entorno e, string nombre, decimal? costoNominal = null) =>
        apoyo.SembrarArticuloAsync(
            e, nombre, ValoresBase(e) with { CostoLista = null, DescuentoProveedor = 0m, CostoNominal = costoNominal });

    private async Task SembrarRecetaAsync(Entorno e, int idCompuesto, params (int Componente, decimal Cantidad)[] componentes)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        db.ArticulosComponentes.AddRange(componentes.Select(c => new ArticuloComponente
        {
            IdTenant = e.IdTenant, IdArticulo = idCompuesto, IdComponente = c.Componente, Cantidad = c.Cantidad
        }));
        db.ArticulosComponentes.Add(new ArticuloComponente
        {
            IdTenant = e.IdTenant, IdArticulo = idCompuesto, Concepto = "Armado", CostoUnitario = 5m, Cantidad = 2m
        });
        await db.SaveChangesAsync();
    }

    private async Task<Receta> SembrarAsync(Entorno e)
    {
        var a = await SimpleAsync(e, "a");
        var b = await SimpleAsync(e, "b");
        var compuesto = await SinCostoCargadoAsync(e, "compuesto");
        await SembrarRecetaAsync(e, compuesto, (a, 3m), (b, 1m));

        return new Receta(a, b, compuesto);
    }

    private async Task<decimal?> CostoAsync(int idArticulo) => (await apoyo.LeerAsync(idArticulo)).CostoNominal;

    private async Task<int> RenglonesDeRecetaAsync(int idCompuesto)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return await db.ArticulosComponentes.IgnoreQueryFilters().CountAsync(c => c.IdArticulo == idCompuesto);
    }

    private async Task<HttpResponseMessage> EditarAsync(Entorno e, int id, Func<EdicionArticulo, EdicionArticulo> cambio) =>
        await PutArticuloAsync(e.Admin, id, cambio(EdicionIgualA(await apoyo.LeerAsync(id))));

    private static async Task ExigirAsync(HttpResponseMessage respuesta, HttpStatusCode estado) =>
        Assert.True(respuesta.StatusCode == estado, $"{(int)respuesta.StatusCode}: {await respuesta.Content.ReadAsStringAsync()}");

    private static async Task ExigirRechazoAsync(HttpResponseMessage respuesta, string codigo)
    {
        await ExigirAsync(respuesta, HttpStatusCode.Conflict);
        Assert.Equal(codigo, (await ProblemaAsync(respuesta)).Codigo);
    }

    // =================================================================================================
    // Esquema
    // =================================================================================================

    [Theory]
    [InlineData("componente-y-concepto", "23514", "ck_articulos_componentes_alcance_exclusivo")]
    [InlineData("concepto-sin-costo", "23514", "ck_articulos_componentes_costo_de_concepto")]
    [InlineData("cantidad-cero", "23514", "ck_articulos_componentes_cantidad_positiva")]
    [InlineData("costo-negativo", "23514", "ck_articulos_componentes_costo_no_negativo")]
    [InlineData("si-mismo", "23514", "ck_articulos_componentes_no_si_mismo")]
    [InlineData("concepto-en-blanco", "23514", "ck_articulos_componentes_concepto_valido")]
    [InlineData("repetido", "23505", "ux_articulos_componentes_componente")]
    public async Task ElEsquemaRechazaUnRenglonInvalido(string caso, string estado, string constraint)
    {
        using var e = await apoyo.PrepararAsync($"esquema-{caso}");
        var r = await SembrarAsync(e);
        var otro = await SimpleAsync(e, "otro");
        var fila = new ArticuloComponente { IdTenant = e.IdTenant, IdArticulo = r.Compuesto, IdComponente = otro, Cantidad = 1m };
        var concepto = new ArticuloComponente
        {
            IdTenant = e.IdTenant, IdArticulo = r.Compuesto, Concepto = "Film", CostoUnitario = 1m, Cantidad = 1m
        };

        var mala = caso switch
        {
            "componente-y-concepto" => Con(fila, f => { f.Concepto = "Film"; f.CostoUnitario = 1m; }),
            "concepto-sin-costo" => Con(concepto, f => f.CostoUnitario = null),
            "cantidad-cero" => Con(fila, f => f.Cantidad = 0m),
            "costo-negativo" => Con(concepto, f => f.CostoUnitario = -1m),
            "si-mismo" => Con(fila, f => f.IdComponente = r.Compuesto),
            "concepto-en-blanco" => Con(concepto, f => f.Concepto = " Film"),
            _ => Con(fila, f => f.IdComponente = r.A)
        };

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.ArticulosComponentes.Add(mala);
        var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());

        var postgres = Assert.IsType<Npgsql.PostgresException>(error.InnerException);
        Assert.Equal((estado, constraint), (postgres.SqlState, postgres.ConstraintName));
    }

    private static ArticuloComponente Con(ArticuloComponente fila, Action<ArticuloComponente> cambio)
    {
        cambio(fila);
        return fila;
    }

    // =================================================================================================
    // Costo calculado
    // =================================================================================================

    [Fact]
    public async Task EditarElCostoDeUnComponenteRecalculaElCompuesto()
    {
        using var e = await apoyo.PrepararAsync(nameof(EditarElCostoDeUnComponenteRecalculaElCompuesto));
        var r = await SembrarAsync(e);
        var antes = await apoyo.LeerAsync(r.Compuesto);

        await ExigirAsync(await EditarAsync(e, r.A, x => x with { CostoLista = 60m }), HttpStatusCode.OK);

        // 3 × 54 + 1 × 45 + 2 × 5.
        var despues = await apoyo.LeerAsync(r.Compuesto);
        Assert.Equal(217m, despues.CostoNominal);
        Assert.True(despues.UpdatedAt > antes.UpdatedAt);
        Assert.Null(despues.CostoLista);
    }

    [Fact]
    public async Task ElGuardadoCompletoDeUnComponenteRecalculaElCompuesto()
    {
        using var e = await apoyo.PrepararAsync(nameof(ElGuardadoCompletoDeUnComponenteRecalculaElCompuesto));
        var r = await SembrarAsync(e);
        var edicion = EdicionIgualA(await apoyo.LeerAsync(r.A)) with { CostoLista = 60m };

        var respuesta = await e.Admin.PutAsJsonAsync(
            $"/api/articulos/{r.A}/guardado", new GuardadoDeEdicionDeArticulo(edicion), OpcionesJson);

        await ExigirAsync(respuesta, HttpStatusCode.OK);
        Assert.Equal(217m, await CostoAsync(r.Compuesto));
    }

    [Fact]
    public async Task UnComponenteQuePierdeSuCostoDejaElCompuestoSinCosto()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnComponenteQuePierdeSuCostoDejaElCompuestoSinCosto));
        var r = await SembrarAsync(e);
        await ExigirAsync(await EditarAsync(e, r.A, x => x with { CostoLista = 60m }), HttpStatusCode.OK);
        Assert.Equal(217m, await CostoAsync(r.Compuesto));

        await ExigirAsync(await EditarAsync(e, r.A, x => x with { CostoLista = null }), HttpStatusCode.OK);

        Assert.Null(await CostoAsync(r.Compuesto));
    }

    [Fact]
    public async Task AgruparUnComponenteConOtroCostoRecalculaElCompuesto()
    {
        using var e = await apoyo.PrepararAsync(nameof(AgruparUnComponenteConOtroCostoRecalculaElCompuesto));
        var r = await SembrarAsync(e);
        var referencia = await apoyo.SembrarArticuloAsync(
            e, "referencia", ValoresBase(e) with { CostoLista = 60m, CostoNominal = 54m });

        var respuesta = await e.Admin.PostAsJsonAsync(
            "/api/familias", new AltaDeFamilia("Familia del componente", referencia, [r.A]), OpcionesJson);

        await ExigirAsync(respuesta, HttpStatusCode.Created);
        Assert.Equal(217m, await CostoAsync(r.Compuesto));
    }

    private async Task<(int TipoCFA, int Alicuota21)> PrepararComprasAsync()
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return (
            await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync(),
            await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync());
    }

    private async Task<SolicitudDeCompra> SolicitudAsync(Entorno e, int idArticulo, decimal unidades, decimal costoUnitario)
    {
        var (tipo, alicuota) = await PrepararComprasAsync();
        var numero = $"0001-{Interlocked.Increment(ref contadorDeFacturas):D8}";

        return new SolicitudDeCompra(
            e.Proveedores[0], tipo, e.IdPuntoVenta, numero, DateOnly.FromDateTime(DateTime.UtcNow), null,
            [new LineaDeCompraSolicitada(idArticulo, "Línea de prueba", unidades, null, null, costoUnitario, 0m, alicuota)]);
    }

    private static async Task<int> BorradorAsync(Entorno e, SolicitudDeCompra solicitud)
    {
        var respuesta = await e.Admin.PostAsJsonAsync("/api/compras", solicitud);
        await ExigirAsync(respuesta, HttpStatusCode.Created);

        return (await respuesta.Content.ReadFromJsonAsync<CompraDetalle>(OpcionesJson))!.Id;
    }

    private static Task<HttpResponseMessage> ConfirmarAsync(Entorno e, int idCompra) =>
        e.Admin.PostAsync($"/api/compras/{idCompra}/confirmar", null);

    [Fact]
    public async Task ConfirmarYDespuesEditarUnaCompraDeUnComponenteRecalculaElCompuesto()
    {
        using var e = await apoyo.PrepararAsync(nameof(ConfirmarYDespuesEditarUnaCompraDeUnComponenteRecalculaElCompuesto));
        var r = await SembrarAsync(e);
        var solicitud = await SolicitudAsync(e, r.A, 10m, 100m);
        var idCompra = await BorradorAsync(e, solicitud);

        await ExigirAsync(await ConfirmarAsync(e, idCompra), HttpStatusCode.OK);

        // 3 × 121 + 1 × 45 + 10.
        Assert.Equal(418m, await CostoAsync(r.Compuesto));

        var edicion = solicitud with { Items = [solicitud.Items[0] with { CostoUnitario = 200m }] };
        await ExigirAsync(await e.Admin.PutAsJsonAsync($"/api/compras/{idCompra}", edicion), HttpStatusCode.OK);

        // 3 × 242 + 1 × 45 + 10.
        Assert.Equal(781m, await CostoAsync(r.Compuesto));
    }

    /// <summary>Dos componentes del mismo compuesto cambian a la vez. La fila del compuesto está tomada por otra
    /// transacción, así que las dos ediciones llegan a recalcular sin ver todavía la otra; al soltarla, la que entra
    /// segunda tiene que leer con una foto posterior al commit de la primera.</summary>
    [Fact]
    public async Task DosCambiosConcurrentesDeDosComponentesNoPierdenNinguno()
    {
        using var e = await apoyo.PrepararAsync(nameof(DosCambiosConcurrentesDeDosComponentesNoPierdenNinguno));
        var r = await SembrarAsync(e);
        var edicionA = EdicionIgualA(await apoyo.LeerAsync(r.A)) with { CostoLista = 60m };
        var edicionB = EdicionIgualA(await apoyo.LeerAsync(r.B)) with { CostoLista = 70m };

        var (poll, sostenedor, transaccion) = await apoyo.AbrirSostenedorAsync(e.IdTenant);
        await using var _poll = poll;
        await using var _sostenedor = sostenedor;
        await using var _transaccion = transaccion;
        await EjecutarAsync(sostenedor, transaccion, "SELECT 1 FROM articulos WHERE id_articulo = $1 FOR NO KEY UPDATE", r.Compuesto);

        var cambioA = PutArticuloAsync(e.Admin, r.A, edicionA);
        var cambioB = PutArticuloAsync(e.Admin, r.B, edicionB);

        await EsperarAsync(
            async () =>
            {
                await using var comando = new Npgsql.NpgsqlCommand(
                    "SELECT count(*) FROM pg_stat_activity " +
                    "WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%articulos%'",
                    poll);

                return (long)(await comando.ExecuteScalarAsync())! == 2 ? "dos esperando" : null;
            },
            "Las dos ediciones no quedaron esperando la fila del compuesto.");
        await transaccion.CommitAsync();

        await ExigirAsync(await cambioA, HttpStatusCode.OK);
        await ExigirAsync(await cambioB, HttpStatusCode.OK);

        // 3 × 54 + 1 × 63 + 10.
        Assert.Equal(235m, await CostoAsync(r.Compuesto));
    }

    // =================================================================================================
    // Edición del compuesto
    // =================================================================================================

    [Theory]
    [InlineData("costo-lista", "costo_de_compuesto_calculado")]
    [InlineData("descuento", "costo_de_compuesto_calculado")]
    [InlineData("impuesto-interno", "costo_de_compuesto_calculado")]
    [InlineData("por-importe", "compuesto_por_importe")]
    [InlineData("con-lote", "compuesto_con_lote")]
    public async Task UnCompuestoNoAdmiteCostoCargadoNiVentaPorImporteNiLotes(string caso, string codigo)
    {
        using var e = await apoyo.PrepararAsync($"compuesto-edicion-{caso}");
        var r = await SembrarAsync(e);
        var antes = await apoyo.LeerAsync(r.Compuesto);

        var respuesta = await EditarAsync(e, r.Compuesto, x => caso switch
        {
            "costo-lista" => x with { CostoLista = 10m },
            "descuento" => x with { DescuentoProveedor = 5m },
            "impuesto-interno" => x with { ImpuestoInterno = 1m },
            "por-importe" => x with { UnidadVenta = UnidadVenta.Importe },
            _ => x with { ControlaLote = true }
        });

        await ExigirRechazoAsync(respuesta, codigo);
        Assert.Equal(antes.UpdatedAt, (await apoyo.LeerAsync(r.Compuesto)).UpdatedAt);
    }

    /// <summary>La edición recalcula el nominal cuando cambia un dato del cálculo (acá la alícuota y el bulto); en un
    /// compuesto ese cálculo da <c>null</c> y el recálculo desde la receta lo repone. La respuesta tiene que traer el costo
    /// que quedó guardado, no el <c>null</c> intermedio.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EditarUnCompuestoConservaYDevuelveSuCostoCalculado(bool guardadoCompleto)
    {
        using var e = await apoyo.PrepararAsync($"compuesto-respuesta-{guardadoCompleto}");
        var a = await SimpleAsync(e, "a");
        var compuesto = await SinCostoCargadoAsync(e, "compuesto", costoNominal: 145m);
        await SembrarRecetaAsync(e, compuesto, (a, 3m));
        var edicion = EdicionIgualA(await apoyo.LeerAsync(compuesto)) with
        {
            Nombre = "Otro nombre", IdAlicuotaIva = e.Alicuotas[1], CostoListaIncluyeIva = false
        };

        var respuesta = guardadoCompleto
            ? await e.Admin.PutAsJsonAsync(
                $"/api/articulos/{compuesto}/guardado", new GuardadoDeEdicionDeArticulo(edicion), OpcionesJson)
            : await PutArticuloAsync(e.Admin, compuesto, edicion);

        await ExigirAsync(respuesta, HttpStatusCode.OK);
        Assert.Equal(145m, await CostoAsync(compuesto));
        Assert.Equal(145m, (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!.CostoNominal);
    }

    // =================================================================================================
    // El componente en uso
    // =================================================================================================

    [Fact]
    public async Task UnComponenteNoSeDaDeBajaNiCambiaDeUnidadNiDejaDeSerProductoPeroSiSeDesactiva()
    {
        using var e = await apoyo.PrepararAsync(
            nameof(UnComponenteNoSeDaDeBajaNiCambiaDeUnidadNiDejaDeSerProductoPeroSiSeDesactiva));
        var r = await SembrarAsync(e);

        await ExigirRechazoAsync(await e.Admin.DeleteAsync($"/api/articulos/{r.A}"), "articulo_en_uso");
        await ExigirRechazoAsync(await EditarAsync(e, r.A, x => x with { UnidadVenta = UnidadVenta.Peso }), "articulo_en_uso");
        await ExigirRechazoAsync(await EditarAsync(e, r.A, x => x with { EsProducto = false }), "articulo_en_uso");

        var a = await apoyo.LeerAsync(r.A);
        Assert.Null(a.DeletedAt);
        Assert.Equal((UnidadVenta.Unidad, true), (a.UnidadVenta, a.EsProducto));

        await ExigirAsync(await EditarAsync(e, r.A, x => x with { Activo = false }), HttpStatusCode.OK);
    }

    [Fact]
    public async Task UnaEdicionDeTodaLaFamiliaNoCambiaLaUnidadDeUnMiembroQueEsComponente()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaEdicionDeTodaLaFamiliaNoCambiaLaUnidadDeUnMiembroQueEsComponente));
        var familia = await apoyo.SembrarFamiliaAsync(e, "Con componente");
        var editado = await apoyo.SembrarArticuloAsync(e, "editado", ValoresBase(e), familia);
        var componente = await apoyo.SembrarArticuloAsync(e, "componente", ValoresBase(e), familia);
        var compuesto = await SinCostoCargadoAsync(e, "compuesto");
        await SembrarRecetaAsync(e, compuesto, (componente, 1m));

        var respuesta = await PutArticuloAsync(
            e.Admin, editado,
            EdicionIgualA(await apoyo.LeerAsync(editado), AlcanceDeFamilia.Familia) with { UnidadVenta = UnidadVenta.Peso });

        await ExigirRechazoAsync(respuesta, "articulo_en_uso");
        Assert.Equal(UnidadVenta.Unidad, (await apoyo.LeerAsync(editado)).UnidadVenta);
    }

    [Fact]
    public async Task AgruparNoCambiaLaUnidadDeUnComponenteYLaPrevisualizacionLoAvisa()
    {
        using var e = await apoyo.PrepararAsync(nameof(AgruparNoCambiaLaUnidadDeUnComponenteYLaPrevisualizacionLoAvisa));
        var r = await SembrarAsync(e);
        var porPeso = await apoyo.SembrarArticuloAsync(e, "por-peso", ValoresBase(e) with { UnidadVenta = UnidadVenta.Peso });

        var previa = await e.Admin.PostAsJsonAsync(
            "/api/familias/previsualizacion", new SolicitudDePrevisualizacion(porPeso, [r.A]), OpcionesJson);
        var alta = await e.Admin.PostAsJsonAsync("/api/familias", new AltaDeFamilia("Por peso", porPeso, [r.A]), OpcionesJson);

        await ExigirAsync(previa, HttpStatusCode.OK);
        var problemas = (await previa.Content.ReadFromJsonAsync<PrevisualizacionDeAgrupacion>(OpcionesJson))!.Problemas;
        Assert.Contains(problemas, p => p.Codigo == "articulo_en_uso" && p.IdArticulo == r.A);
        await ExigirRechazoAsync(alta, "articulo_en_uso");
        Assert.Null((await apoyo.LeerAsync(r.A)).IdFamilia);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task UnCompuestoNoEntraEnUnaFamilia(bool comoReferencia)
    {
        using var e = await apoyo.PrepararAsync($"compuesto-en-familia-{comoReferencia}");
        var r = await SembrarAsync(e);
        var suelto = await SimpleAsync(e, "suelto");
        var (referencia, destino) = comoReferencia ? (r.Compuesto, suelto) : (suelto, r.Compuesto);

        var previa = await e.Admin.PostAsJsonAsync(
            "/api/familias/previsualizacion", new SolicitudDePrevisualizacion(referencia, [destino]), OpcionesJson);
        var alta = await e.Admin.PostAsJsonAsync(
            "/api/familias", new AltaDeFamilia("Con compuesto", referencia, [destino]), OpcionesJson);

        await ExigirAsync(previa, HttpStatusCode.OK);
        var problemas = (await previa.Content.ReadFromJsonAsync<PrevisualizacionDeAgrupacion>(OpcionesJson))!.Problemas;
        Assert.Contains(problemas, p => p.Codigo == "articulo_compuesto_en_familia" && p.IdArticulo == r.Compuesto);
        await ExigirRechazoAsync(alta, "articulo_compuesto_en_familia");
        Assert.Null((await apoyo.LeerAsync(r.Compuesto)).IdFamilia);
        Assert.Null((await apoyo.LeerAsync(suelto)).IdFamilia);
    }

    [Fact]
    public async Task DarDeBajaUnCompuestoBorraSuRecetaYLiberaLosComponentes()
    {
        using var e = await apoyo.PrepararAsync(nameof(DarDeBajaUnCompuestoBorraSuRecetaYLiberaLosComponentes));
        var r = await SembrarAsync(e);
        Assert.Equal(3, await RenglonesDeRecetaAsync(r.Compuesto));

        await ExigirAsync(await e.Admin.DeleteAsync($"/api/articulos/{r.Compuesto}"), HttpStatusCode.NoContent);

        Assert.Equal(0, await RenglonesDeRecetaAsync(r.Compuesto));
        await ExigirAsync(await e.Admin.DeleteAsync($"/api/articulos/{r.A}"), HttpStatusCode.NoContent);
    }

    // =================================================================================================
    // Un compuesto no tiene stock
    // =================================================================================================

    private async Task<int> FilasDeStockAsync(int idArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return await db.MovimientosStock.IgnoreQueryFilters().CountAsync(m => m.IdArticulo == idArticulo)
            + await db.Stock.IgnoreQueryFilters().CountAsync(s => s.IdArticulo == idArticulo)
            + await db.Lotes.IgnoreQueryFilters().CountAsync(l => l.IdArticulo == idArticulo);
    }

    [Theory]
    [InlineData("ajuste")]
    [InlineData("decomiso")]
    [InlineData("conteo")]
    [InlineData("minimos")]
    [InlineData("lote")]
    [InlineData("transferencia")]
    public async Task UnCompuestoNoAdmiteDocumentosDeStock(string documento)
    {
        using var e = await apoyo.PrepararAsync($"compuesto-stock-{documento}");
        var r = await SembrarAsync(e);
        var pv = e.IdPuntoVenta;
        var id = r.Compuesto;

        var respuesta = documento switch
        {
            "ajuste" => await e.Admin.PostAsJsonAsync("/api/stock/ajustes", new SolicitudDeAjusteDeStock(pv, id, 1m, "prueba")),
            "decomiso" => await e.Admin.PostAsJsonAsync("/api/stock/decomiso", new SolicitudDeDecomiso(pv, id, null, 1m, "prueba")),
            "conteo" => await e.Admin.PostAsJsonAsync("/api/stock/conteos", new SolicitudDeConteo(pv, id, 1m, "prueba")),
            "minimos" => await e.Admin.PutAsJsonAsync("/api/stock/minimos", new SolicitudDeMinimos(pv, id, 1m, 2m)),
            "lote" => await e.Admin.PostAsJsonAsync(
                "/api/stock/lotes", new SolicitudDeLote(id, "L1", DateOnly.FromDateTime(DateTime.UtcNow.AddDays(30)))),
            _ => await TransferirAsync(e, id)
        };

        await ExigirRechazoAsync(respuesta, "articulo_compuesto_sin_stock");
        Assert.Equal(0, await FilasDeStockAsync(id));
    }

    private static async Task<HttpResponseMessage> TransferirAsync(Entorno e, int idArticulo)
    {
        var sucursal = await e.Admin.PostAsJsonAsync("/api/sucursales", new SucursalAlta(e.IdEmpresa, "Destino"));
        await ExigirAsync(sucursal, HttpStatusCode.Created);
        var idSucursal = (await sucursal.Content.ReadFromJsonAsync<SucursalListado>(OpcionesJson))!.Id;
        var puntoVenta = await e.Admin.PostAsJsonAsync(
            "/api/puntos-venta", new PuntoVentaAlta(e.IdEmpresa, "Local 2", ModoPuntoVenta.Web, IdSucursal: idSucursal));
        await ExigirAsync(puntoVenta, HttpStatusCode.Created);
        var idDestino = JsonDocument.Parse(await puntoVenta.Content.ReadAsStringAsync()).RootElement.GetProperty("id").GetInt32();

        return await e.Admin.PostAsJsonAsync(
            "/api/stock/transferencias",
            new SolicitudDeTransferencia(e.IdPuntoVenta, idDestino, "prueba", [new LineaDeTransferencia(idArticulo, 1m)]));
    }

    [Fact]
    public async Task UnCompuestoNoEntraEnUnaLineaDeCompraNiDeOrdenDeCompra()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnCompuestoNoEntraEnUnaLineaDeCompraNiDeOrdenDeCompra));
        var r = await SembrarAsync(e);
        var deCompuesto = await SolicitudAsync(e, r.Compuesto, 1m, 100m);
        var idBorrador = await BorradorAsync(e, await SolicitudAsync(e, r.A, 1m, 100m));

        await ExigirRechazoAsync(await e.Admin.PostAsJsonAsync("/api/compras", deCompuesto), "articulo_compuesto_sin_stock");
        await ExigirRechazoAsync(
            await e.Admin.PutAsJsonAsync($"/api/compras/{idBorrador}", deCompuesto), "articulo_compuesto_sin_stock");

        var orden = await e.Admin.PostAsJsonAsync(
            "/api/ordenes-compra",
            new SolicitudDeOrdenDeCompra(
                e.Proveedores[0], e.IdPuntoVenta, null, null,
                [new LineaDeOrdenSolicitada(r.Compuesto, "Compuesto", 1m, 100m)]));
        await ExigirRechazoAsync(orden, "articulo_compuesto_sin_stock");
    }

    [Fact]
    public async Task UnBorradorAnteriorALaRecetaNoSeConfirma()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnBorradorAnteriorALaRecetaNoSeConfirma));
        var a = await SimpleAsync(e, "a");
        var luegoCompuesto = await SinCostoCargadoAsync(e, "compuesto");
        var idCompra = await BorradorAsync(e, await SolicitudAsync(e, luegoCompuesto, 1m, 100m));
        await SembrarRecetaAsync(e, luegoCompuesto, (a, 1m));

        await ExigirRechazoAsync(await ConfirmarAsync(e, idCompra), "articulo_compuesto_sin_stock");

        Assert.Equal(0, await FilasDeStockAsync(luegoCompuesto));
    }

    /// <summary>La compra se confirmó antes de que el artículo pasara a ser compuesto: ya no se mueve su stock desde
    /// ella, pero se la puede editar sin moverlo y anular.</summary>
    [Fact]
    public async Task UnaCompraConfirmadaAnteriorALaRecetaNoMueveStockAlEditarlaPeroSeAnula()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaCompraConfirmadaAnteriorALaRecetaNoMueveStockAlEditarlaPeroSeAnula));
        var a = await SimpleAsync(e, "a");
        var luegoCompuesto = await SinCostoCargadoAsync(e, "compuesto");
        var solicitud = await SolicitudAsync(e, luegoCompuesto, 5m, 100m);
        solicitud = solicitud with { Items = [solicitud.Items[0] with { ActualizaCosto = false }] };
        var idCompra = await BorradorAsync(e, solicitud);
        await ExigirAsync(await ConfirmarAsync(e, idCompra), HttpStatusCode.OK);
        await SembrarRecetaAsync(e, luegoCompuesto, (a, 1m));
        var filas = await FilasDeStockAsync(luegoCompuesto);

        var conOtraCantidad = solicitud with { Items = [solicitud.Items[0] with { Unidades = 7m }] };
        await ExigirRechazoAsync(
            await e.Admin.PutAsJsonAsync($"/api/compras/{idCompra}", conOtraCantidad), "articulo_compuesto_sin_stock");
        Assert.Equal(filas, await FilasDeStockAsync(luegoCompuesto));

        await ExigirAsync(
            await e.Admin.PutAsJsonAsync($"/api/compras/{idCompra}", solicitud with { Observaciones = "solo la nota" }),
            HttpStatusCode.OK);
        await ExigirAsync(await e.Admin.PostAsync($"/api/compras/{idCompra}/anular", null), HttpStatusCode.OK);
    }
}
