using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application.Composicion;
using Ways.Application.Compras;
using Ways.Application.Dispositivos;
using Ways.Application.Stock;
using Ways.Application.Usuarios;
using Ways.Application.Ventas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;
using static Ways.IntegrationTests.ApoyoDeCompuestos;
using static Ways.IntegrationTests.ApoyoDeFamilias;

namespace Ways.IntegrationTests;

/// <summary>El ABM de recetas, sus guardas y los locks que lo ordenan contra los demás escritores (doc 10 §3).</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ComposicionEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordCajero = "una-contraseña-de-cajero";

    private static long contadorDeFacturas;

    private readonly ApoyoDeCompuestos apoyo = new(fixture);

    private async Task<Articulo> LeerAsync(int idArticulo) => await new ApoyoDeFamilias(fixture).LeerAsync(idArticulo);

    private async Task EnLaBaseAsync(string sql, params object[] parametros)
    {
        await using var conexion = await fixture.AbrirConexionCrudaAsync("plataforma", null);
        await using var transaccion = await conexion.BeginTransactionAsync();
        await EjecutarAsync(conexion, transaccion, sql, parametros);
        await transaccion.CommitAsync();
    }

    private static Task<HttpResponseMessage> GuardarAsync(
        HttpClient cliente, int idArticulo, IReadOnlyList<ComponenteSolicitado>? componentes,
        IReadOnlyList<ConceptoSolicitado>? conceptos = null) =>
        cliente.PutAsJsonAsync(
            $"/api/articulos/{idArticulo}/composicion", new GuardadoDeComposicion(componentes, conceptos), OpcionesJson);

    [Fact]
    public async Task LaRecetaSeLeeConCostosStockDeLaSucursalYAlcanzaPara()
    {
        using var local = await apoyo.PrepararAsync(nameof(LaRecetaSeLeeConCostosStockDeLaSucursalYAlcanzaPara));
        var a = await apoyo.ArticuloAsync(local, "a", 7m);
        var b = await apoyo.ArticuloAsync(local, "b", 100m, costoNominal: 10m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");

        await ExigirAsync(
            await GuardarAsync(local.Admin, compuesto, [new(a, 2m), new(b, 3m)], [new("  Mano de obra ", 2m, 5m)]),
            HttpStatusCode.OK);

        var leida = await ComposicionAsync(local.Admin, compuesto, local.E.IdPuntoVenta);

        Assert.True(leida.EsCompuesto);
        Assert.Equal(130m, leida.CostoTotal);
        Assert.Equal(3, leida.AlcanzaPara);
        Assert.Equal(
            [(a, 2m, (decimal?)45m, (decimal?)90m, (decimal?)7m, (long?)3), (b, 3m, 10m, 30m, 100m, 33)],
            leida.Componentes.Select(c => (c.IdArticulo, c.Cantidad, c.CostoUnitario, c.Costo, c.Stock, c.AlcanzaPara)));
        var concepto = Assert.Single(leida.Conceptos);
        Assert.Equal(("Mano de obra", 2m, (decimal?)10m), (concepto.Nombre, concepto.Cantidad, concepto.Costo));

        var articulo = await LeerAsync(compuesto);
        Assert.Equal(((decimal?)null, (decimal?)130m), (articulo.CostoLista, articulo.CostoNominal));

        var sinCaja = await ComposicionAsync(local.Admin, compuesto, null);
        Assert.Null(sinCaja.AlcanzaPara);
        Assert.All(sinCaja.Componentes, c => Assert.Equal(((decimal?)null, (long?)null), (c.Stock, c.AlcanzaPara)));

        await ExigirRechazoAsync(
            await local.Admin.GetAsync($"/api/articulos/{compuesto}/composicion?idPuntoVenta=987654"),
            HttpStatusCode.BadRequest, "referencia_invalida");
        Assert.Equal(
            HttpStatusCode.NotFound, (await local.Admin.GetAsync("/api/articulos/987654/composicion")).StatusCode);
    }

    [Fact]
    public async Task UnArticuloDeOtroTenantNoExisteNiSiquieraConUnCuerpoInvalido()
    {
        using var local = await apoyo.PrepararAsync(nameof(UnArticuloDeOtroTenantNoExisteNiSiquieraConUnCuerpoInvalido));
        using var ajeno = await apoyo.PrepararAsync("otro-tenant-de-recetas");
        var deOtro = await apoyo.ArticuloAsync(ajeno, "ajeno");

        foreach (var id in new[] { deOtro, 987654 })
        {
            var respuesta = await GuardarAsync(local.Admin, id, [null!]);
            Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
        }
    }

    [Fact]
    public async Task UnRenglonVacioEnLaRecetaSeRechaza()
    {
        using var local = await apoyo.PrepararAsync(nameof(UnRenglonVacioEnLaRecetaSeRechaza));
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");

        await ExigirRechazoAsync(
            await GuardarAsync(local.Admin, compuesto, [null!]), HttpStatusCode.BadRequest, "solicitud_invalida");
    }

    [Theory]
    [InlineData("""{"componentes":[{"idArticulo":0,"cantidad":1}]}""")]
    [InlineData("""{"componentes":[{"cantidad":1}]}""")]
    public async Task UnComponenteSinArticuloEsUnaReferenciaInvalida(string cuerpo)
    {
        using var local = await apoyo.PrepararAsync($"componente-cero-{cuerpo.Length}");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");

        await ExigirRechazoAsync(
            await EnviarRecetaAsync(local.Admin, compuesto, cuerpo), HttpStatusCode.BadRequest, "referencia_invalida");
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("""{"componentes":null,"conceptos":null}""")]
    [InlineData("""{"componente":[{"idArticulo":1,"cantidad":1}]}""")]
    public async Task UnCuerpoSinNingunaListaNoQuitaLaReceta(string cuerpo)
    {
        using var local = await apoyo.PrepararAsync($"sin-listas-{cuerpo.Length}");
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 1m));

        await ExigirRechazoAsync(
            await EnviarRecetaAsync(local.Admin, compuesto, cuerpo), HttpStatusCode.BadRequest, "solicitud_invalida");

        Assert.True((await ComposicionAsync(local.Admin, compuesto, null)).EsCompuesto);
    }

    private static Task<HttpResponseMessage> EnviarRecetaAsync(HttpClient cliente, int idArticulo, string cuerpo) =>
        cliente.PutAsync(
            $"/api/articulos/{idArticulo}/composicion", new StringContent(cuerpo, Encoding.UTF8, "application/json"));

    [Theory]
    [InlineData(UnidadVenta.Unidad, false)]
    [InlineData(UnidadVenta.Peso, true)]
    public async Task PasarUnCompuestoAPesoExigeComponentesPorPeso(UnidadVenta delComponente, bool admitido)
    {
        using var local = await apoyo.PrepararAsync($"compuesto-a-peso-{delComponente}");
        var a = await apoyo.ArticuloAsync(local, "a", unidad: delComponente);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 1m));
        var edicion = EdicionIgualA(await LeerAsync(compuesto)) with
        {
            UnidadVenta = UnidadVenta.Peso, CostoLista = null, DescuentoProveedor = 0m
        };

        var respuesta = await PutArticuloAsync(local.Admin, compuesto, edicion);

        if (admitido)
        {
            await ExigirAsync(respuesta, HttpStatusCode.OK);
        }
        else
        {
            await ExigirRechazoAsync(respuesta, HttpStatusCode.BadRequest, "componente_no_es_por_peso");
        }

        Assert.Equal(admitido ? UnidadVenta.Peso : UnidadVenta.Unidad, (await LeerAsync(compuesto)).UnidadVenta);
    }

    /// <summary>El rechazo es anterior a la numeración: la orden siguiente toma el número 1.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UnaOrdenRechazadaPorUnCompuestoNoConsumeNumeros(bool recurrente)
    {
        using var local = await apoyo.PrepararAsync($"orden-sin-numero-{recurrente}");
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 1m));

        await ExigirRechazoAsync(
            recurrente
                ? await local.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", Lote(local, compuesto))
                : await local.Admin.PostAsJsonAsync("/api/ordenes-compra", Orden(local, compuesto)),
            HttpStatusCode.Conflict, "articulo_compuesto_sin_stock");

        var siguiente = await local.Admin.PostAsJsonAsync("/api/ordenes-compra", Orden(local, a));
        await ExigirAsync(siguiente, HttpStatusCode.Created);
        var numero = JsonDocument.Parse(await siguiente.Content.ReadAsStringAsync()).RootElement.GetProperty("numero");
        Assert.Equal(1L, numero.GetInt64());
    }

    private static SolicitudDeOrdenDeCompra Orden(Local local, int idArticulo) =>
        new(local.E.Proveedores[0], local.E.IdPuntoVenta, null, null, [new LineaDeOrdenSolicitada(idArticulo, "Línea", 1m, 100m)]);

    private static SolicitudDeLoteRecurrente Lote(Local local, int idArticulo)
    {
        var desde = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(1);

        return new SolicitudDeLoteRecurrente(
            local.E.Proveedores[0], local.E.IdPuntoVenta, desde, desde.AddDays(13), [1, 2, 3, 4, 5, 6, 7], null,
            [new LineaDeOrdenSolicitada(idArticulo, "Línea", 1m, 100m)], Guid.NewGuid().ToString());
    }

    [Fact]
    public async Task ElVendedorVeLaRecetaSinCostosYNoLaEscribe()
    {
        using var local = await apoyo.PrepararAsync(nameof(ElVendedorVeLaRecetaSinCostosYNoLaEscribe));
        var a = await apoyo.ArticuloAsync(local, "a", 10m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await ExigirAsync(
            await GuardarAsync(local.Admin, compuesto, [new(a, 1m)], [new("Armado", 1m, 3m)]), HttpStatusCode.OK);
        using var vendedor = await CajeroDeDispositivoAsync(local, "costos");

        var leida = await ComposicionAsync(vendedor, compuesto, local.E.IdPuntoVenta);

        Assert.Null(leida.CostoTotal);
        Assert.Equal(10, leida.AlcanzaPara);
        var componente = Assert.Single(leida.Componentes);
        Assert.Equal(
            ((decimal?)null, (decimal?)null, (decimal?)10m),
            (componente.CostoUnitario, componente.Costo, componente.Stock));
        var concepto = Assert.Single(leida.Conceptos);
        Assert.Equal(((decimal?)null, (decimal?)null), (concepto.CostoUnitario, concepto.Costo));

        Assert.Equal(HttpStatusCode.Forbidden, (await GuardarAsync(vendedor, compuesto, [new(a, 2m)])).StatusCode);
        Assert.Equal(
            HttpStatusCode.Forbidden,
            (await vendedor.GetAsync($"/api/articulos/{compuesto}/composicion/candidatos")).StatusCode);
    }

    [Fact]
    public async Task LosCandidatosExcluyenLoQueNoPuedeSerComponente()
    {
        using var local = await apoyo.PrepararAsync(nameof(LosCandidatosExcluyenLoQueNoPuedeSerComponente));
        var compuesto = await apoyo.ArticuloAsync(local, "zz-propio");
        var unidad = await apoyo.ArticuloAsync(local, "zz-unidad", 4m);
        var peso = await apoyo.ArticuloAsync(local, "zz-peso", unidad: UnidadVenta.Peso);
        await apoyo.ArticuloAsync(local, "zz-importe", unidad: UnidadVenta.Importe);
        var otroCompuesto = await apoyo.ArticuloAsync(local, "zz-compuesto");
        await RecetaAsync(local, otroCompuesto, (unidad, 1m));
        var servicio = await apoyo.ArticuloAsync(local, "zz-servicio");
        await EnLaBaseAsync("UPDATE articulos SET es_producto = false WHERE id_articulo = $1", servicio);

        async Task<IReadOnlyList<CandidatoAComponente>> BuscarAsync(string busqueda) =>
            (await local.Admin.GetFromJsonAsync<List<CandidatoAComponente>>(
                $"/api/articulos/{compuesto}/composicion/candidatos?busqueda={busqueda}&idPuntoVenta={local.E.IdPuntoVenta}",
                OpcionesJson))!;

        var porNombre = await BuscarAsync("zz-");
        Assert.Equal(new[] { unidad, peso }.Order(), porNombre.Select(c => c.IdArticulo).Order());
        var delDeUnidad = porNombre.Single(c => c.IdArticulo == unidad);
        Assert.Equal(((decimal?)45m, (decimal?)4m), (delDeUnidad.CostoUnitario, delDeUnidad.Stock));

        var porCodigo = await BuscarAsync(delDeUnidad.CodigoInterno);
        Assert.Equal(unidad, Assert.Single(porCodigo).IdArticulo);

        await EnLaBaseAsync("UPDATE articulos SET unidad_venta = 'peso' WHERE id_articulo = $1", compuesto);
        Assert.Equal(peso, Assert.Single(await BuscarAsync("zz-")).IdArticulo);
    }

    [Fact]
    public async Task LosCandidatosDeUnAltaExcluyenLoQueNoPuedeSerComponenteAntesDeLimitar()
    {
        using var local = await apoyo.PrepararAsync(nameof(LosCandidatosDeUnAltaExcluyenLoQueNoPuedeSerComponenteAntesDeLimitar));
        await apoyo.ArticuloAsync(local, "yy-a-importe", unidad: UnidadVenta.Importe);
        var servicio = await apoyo.ArticuloAsync(local, "yy-b-servicio");
        await EnLaBaseAsync("UPDATE articulos SET es_producto = false WHERE id_articulo = $1", servicio);
        var insumo = await apoyo.ArticuloAsync(local, "insumo");
        var compuesto = await apoyo.ArticuloAsync(local, "yy-c-compuesto");
        await RecetaAsync(local, compuesto, (insumo, 1m));
        var unidad = await apoyo.ArticuloAsync(local, "yy-d-unidad", 4m);
        var peso = await apoyo.ArticuloAsync(local, "yy-e-peso", unidad: UnidadVenta.Peso);

        async Task<IReadOnlyList<CandidatoAComponente>> BuscarAsync(string consulta) =>
            (await local.Admin.GetFromJsonAsync<List<CandidatoAComponente>>(
                $"/api/articulos/composicion/candidatos?{consulta}&idPuntoVenta={local.E.IdPuntoVenta}", OpcionesJson))!;

        var porUnidad = await BuscarAsync("unidadVenta=Unidad&busqueda=yy-");
        Assert.Equal([unidad, peso], porUnidad.Select(c => c.IdArticulo));
        Assert.Equal(((decimal?)45m, (decimal?)4m), (porUnidad[0].CostoUnitario, porUnidad[0].Stock));

        Assert.Equal(unidad, Assert.Single(await BuscarAsync("unidadVenta=Unidad&busqueda=yy-&limite=1")).IdArticulo);
        Assert.Equal(peso, Assert.Single(await BuscarAsync("unidadVenta=Peso&busqueda=yy-&limite=1")).IdArticulo);
    }

    [Fact]
    public async Task LosCandidatosDeUnAltaExigenUnidadYGestionDeCatalogo()
    {
        using var local = await apoyo.PrepararAsync(nameof(LosCandidatosDeUnAltaExigenUnidadYGestionDeCatalogo));
        using var vendedor = await CajeroDeDispositivoAsync(local, "candidatos");

        Assert.Equal(
            HttpStatusCode.Forbidden,
            (await vendedor.GetAsync("/api/articulos/composicion/candidatos?unidadVenta=Unidad")).StatusCode);
        Assert.Equal(
            HttpStatusCode.BadRequest, (await local.Admin.GetAsync("/api/articulos/composicion/candidatos")).StatusCode);
    }

    [Theory]
    [InlineData("con-stock", 409, "compuesto_con_stock")]
    [InlineData("con-lotes", 409, "compuesto_con_lote")]
    [InlineData("por-importe", 409, "compuesto_por_importe")]
    [InlineData("en-familia", 409, "articulo_compuesto_en_familia")]
    [InlineData("ya-es-componente", 409, "compuesto_ya_es_componente")]
    [InlineData("componente-compuesto", 409, "componente_compuesto")]
    [InlineData("componente-de-baja", 400, "referencia_invalida")]
    [InlineData("por-peso-con-unidades", 400, "componente_no_es_por_peso")]
    [InlineData("solo-conceptos", 400, "compuesto_sin_componentes")]
    [InlineData("costo-fuera-de-rango", 400, "costo_de_compuesto_fuera_de_rango")]
    public async Task UnaRecetaInvalidaNoSeGuarda(string caso, int estado, string codigo)
    {
        using var local = await apoyo.PrepararAsync($"receta-{caso}");
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(
            local, "compuesto",
            unidad: caso switch
            {
                "por-importe" => UnidadVenta.Importe,
                "por-peso-con-unidades" => UnidadVenta.Peso,
                _ => UnidadVenta.Unidad
            },
            controlaLote: caso == "con-lotes");
        var otro = await apoyo.ArticuloAsync(local, "otro");
        IReadOnlyList<ComponenteSolicitado> componentes = [new(a, 1m)];
        IReadOnlyList<ConceptoSolicitado>? conceptos = null;

        switch (caso)
        {
            case "con-stock":
                await apoyo.SembrarStockAsync(local, compuesto, -1m);
                break;
            case "en-familia":
                await EnLaBaseAsync(
                    "WITH f AS (INSERT INTO familias (id_tenant, nombre, created_at, updated_at) " +
                    "VALUES ($1, 'familia', now(), now()) RETURNING id_familia) " +
                    "UPDATE articulos SET id_familia = (SELECT id_familia FROM f) WHERE id_articulo = $2",
                    local.E.IdTenant, compuesto);
                break;
            case "ya-es-componente":
                await RecetaAsync(local, otro, (compuesto, 1m));
                break;
            case "componente-compuesto":
                await RecetaAsync(local, otro, (a, 1m));
                componentes = [new(otro, 1m)];
                break;
            case "componente-de-baja":
                await EnLaBaseAsync("UPDATE articulos SET deleted_at = now() WHERE id_articulo = $1", a);
                break;
            case "solo-conceptos":
                componentes = [];
                conceptos = [new("Armado", 1m, 1m)];
                break;
            case "costo-fuera-de-rango":
                conceptos = [new("Caro", 999_999m, 999_999_999m)];
                break;
        }

        await ExigirRechazoAsync(
            await GuardarAsync(local.Admin, compuesto, componentes, conceptos), (HttpStatusCode)estado, codigo);
        Assert.False((await ComposicionAsync(local.Admin, compuesto, null)).EsCompuesto);
    }

    [Fact]
    public async Task ConvertirBorraLosMinimosYQuitarLaRecetaDejaElUltimoCostoCargado()
    {
        using var local = await apoyo.PrepararAsync(
            nameof(ConvertirBorraLosMinimosYQuitarLaRecetaDejaElUltimoCostoCargado));
        var a = await apoyo.ArticuloAsync(local, "a", 50m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto", 0m);
        await ExigirAsync(
            await local.Admin.PutAsJsonAsync(
                "/api/stock/minimos", new SolicitudDeMinimos(local.E.IdPuntoVenta, compuesto, 1m, 2m)),
            HttpStatusCode.OK);

        await RecetaAsync(local, compuesto, (a, 2m));

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var fila = await db.Stock.IgnoreQueryFilters().SingleAsync(s => s.IdArticulo == compuesto);
            Assert.Equal(((decimal?)null, (decimal?)null), (fila.Minimo, fila.Reposicion));
        }

        await ExigirAsync(await GuardarAsync(local.Admin, compuesto, [], []), HttpStatusCode.OK);

        Assert.False((await ComposicionAsync(local.Admin, compuesto, null)).EsCompuesto);
        var articulo = await LeerAsync(compuesto);
        Assert.Equal(
            ((decimal?)90m, CostoListaPor.Unidad, true, 0m, (decimal?)90m),
            (articulo.CostoLista, articulo.CostoListaPor, articulo.CostoListaIncluyeIva, articulo.DescuentoProveedor,
                articulo.CostoNominal));

        await VenderAsync(local, new LineaDeVenta(compuesto, 1m, null));
        Assert.Equal((-1m, 50m), (await apoyo.StockAsync(local, compuesto), await apoyo.StockAsync(local, a)));
    }

    /// <summary>La compra es anterior a la receta: editar solo su costo no toca el costo calculado.</summary>
    [Fact]
    public async Task EditarElCostoDeUnaCompraDeUnArticuloYaCompuestoNoEscribeSuCosto()
    {
        using var local = await apoyo.PrepararAsync(nameof(EditarElCostoDeUnaCompraDeUnArticuloYaCompuestoNoEscribeSuCosto));
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        var compra = await CompraAsync(local, compuesto, 100m);
        var idCompra = await BorradorAsync(local, compra);
        await ExigirAsync(await local.Admin.PostAsync($"/api/compras/{idCompra}/confirmar", null), HttpStatusCode.OK);
        await ExigirAsync(
            await local.Admin.PostAsJsonAsync(
                "/api/stock/conteos", new SolicitudDeConteo(local.E.IdPuntoVenta, compuesto, 0m, "antes de la receta")),
            HttpStatusCode.OK);
        await RecetaAsync(local, compuesto, (a, 1m));

        var edicion = compra with { Items = [compra.Items[0] with { CostoUnitario = 200m }] };
        await ExigirAsync(await local.Admin.PutAsJsonAsync($"/api/compras/{idCompra}", edicion), HttpStatusCode.OK);

        var articulo = await LeerAsync(compuesto);
        Assert.Equal(((decimal?)null, (decimal?)45m), (articulo.CostoLista, articulo.CostoNominal));

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var registro = await db.Set<Ways.Domain.Auditoria.Auditoria>().IgnoreQueryFilters()
            .Where(x => x.IdTenant == local.E.IdTenant && x.Accion == "compra.edicion"
                && x.IdEntidad == idCompra)
            .Select(x => x.ValorNuevo)
            .SingleAsync();
        var costos = JsonDocument.Parse(registro).RootElement;
        Assert.True(
            !costos.TryGetProperty("costos_actualizados", out var actualizados) || actualizados.GetArrayLength() == 0,
            registro);
    }

    private async Task<SolicitudDeCompra> CompraAsync(Local local, int idArticulo, decimal costoUnitario)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return new SolicitudDeCompra(
            local.E.Proveedores[0], await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync(),
            local.E.IdPuntoVenta, $"0002-{Interlocked.Increment(ref contadorDeFacturas):D8}",
            DateOnly.FromDateTime(DateTime.UtcNow), null,
            [
                new LineaDeCompraSolicitada(
                    idArticulo, "Línea de prueba", 2m, null, null, costoUnitario, 0m,
                    await db.AlicuotasIva.Where(x => x.Nombre == "21%").Select(x => x.Id).FirstAsync())
            ]);
    }

    private static async Task<int> BorradorAsync(Local local, SolicitudDeCompra solicitud)
    {
        var respuesta = await local.Admin.PostAsJsonAsync("/api/compras", solicitud);
        await ExigirAsync(respuesta, HttpStatusCode.Created);

        return (await respuesta.Content.ReadFromJsonAsync<CompraDetalle>(OpcionesJson))!.Id;
    }

    // ---- Locks --------------------------------------------------------------------------------------------

    private static async Task HacerCompuestoAsync(
        NpgsqlConnection conexion, NpgsqlTransaction transaccion, int idTenant, int idCompuesto, int idComponente)
    {
        await EjecutarAsync(conexion, transaccion, "SELECT 1 FROM articulos WHERE id_articulo = $1 FOR UPDATE", idCompuesto);
        await EjecutarAsync(
            conexion, transaccion,
            "INSERT INTO articulos_componentes (id_tenant, id_articulo, id_componente, cantidad) VALUES ($1, $2, $3, 1)",
            idTenant, idCompuesto, idComponente);
    }

    /// <summary>Cada escritor de stock o de documentos con stock ya había aceptado el artículo cuando se volvió
    /// compuesto: tiene que volver a mirarlo con la fila del artículo tomada.</summary>
    [Theory]
    [InlineData("ajuste")]
    [InlineData("decomiso")]
    [InlineData("transferencia")]
    [InlineData("conteo")]
    [InlineData("conteo-por-lote")]
    [InlineData("minimos")]
    [InlineData("lote")]
    [InlineData("compra-alta")]
    [InlineData("compra-edicion")]
    [InlineData("orden-alta")]
    [InlineData("orden-edicion")]
    [InlineData("orden-recurrente")]
    public async Task QuienIbaAMoverStockEsperaYRechazaElArticuloQueSeVolvioCompuesto(string escritor)
    {
        using var local = await apoyo.PrepararAsync($"escritor-{escritor}");
        var conLote = escritor is "conteo-por-lote" or "lote";
        var a = await apoyo.ArticuloAsync(local, "a");
        var otro = await apoyo.ArticuloAsync(local, "otro");
        var destino = await apoyo.ArticuloAsync(local, "destino", conLote ? null : 5m, controlaLote: conLote);
        var pv = local.E.IdPuntoVenta;
        var proveedor = local.E.Proveedores[0];
        var idLote = 0;
        var idSucursalDestino = 0;
        var idDocumento = 0;

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            var sucursal = new Sucursal
            {
                IdTenant = local.E.IdTenant, IdEmpresa = local.E.IdEmpresa, Nombre = "Depósito", CreatedAt = ahora,
                UpdatedAt = ahora
            };
            db.Sucursales.Add(sucursal);
            if (conLote)
            {
                db.Parametros.Add(new Parametro
                {
                    IdTenant = local.E.IdTenant, IdEmpresa = local.E.IdEmpresa, Clave = "lotes_habilitado", Valor = "true",
                    CreatedAt = ahora, UpdatedAt = ahora
                });
            }

            await db.SaveChangesAsync();
            idSucursalDestino = sucursal.Id;
            db.PuntosVenta.Add(new PuntoVenta
            {
                IdTenant = local.E.IdTenant, IdEmpresa = local.E.IdEmpresa, IdSucursal = sucursal.Id, Nombre = "Caja depósito",
                Modo = ModoPuntoVenta.Web, CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();

            if (conLote)
            {
                var lote = new Lote
                {
                    IdTenant = local.E.IdTenant, IdArticulo = destino, Codigo = "L1", CreatedAt = ahora, UpdatedAt = ahora,
                    FechaVencimiento = DateOnly.FromDateTime(ahora.UtcDateTime).AddDays(30)
                };
                db.Lotes.Add(lote);
                await db.SaveChangesAsync();
                idLote = lote.Id;
            }
        }

        var compra = await CompraAsync(local, destino, 100m);
        var orden = new SolicitudDeOrdenDeCompra(
            proveedor, pv, null, null, [new LineaDeOrdenSolicitada(destino, "Destino", 1m, 100m)]);

        if (escritor == "compra-edicion")
        {
            idDocumento = await BorradorAsync(local, await CompraAsync(local, otro, 100m));
        }
        else if (escritor == "orden-edicion")
        {
            var creada = await local.Admin.PostAsJsonAsync(
                "/api/ordenes-compra", orden with { Items = [new LineaDeOrdenSolicitada(otro, "Otro", 1m, 100m)] });
            await ExigirAsync(creada, HttpStatusCode.Created);
            idDocumento = JsonDocument.Parse(await creada.Content.ReadAsStringAsync()).RootElement.GetProperty("id").GetInt32();
        }

        Func<Task<HttpResponseMessage>> pedido = escritor switch
        {
            "ajuste" => () => local.Admin.PostAsJsonAsync(
                "/api/stock/ajustes", new SolicitudDeAjusteDeStock(pv, destino, 1m, "x")),
            "decomiso" => () => local.Admin.PostAsJsonAsync(
                "/api/stock/decomiso", new SolicitudDeDecomiso(pv, destino, null, 1m, "x")),
            "transferencia" => () => local.Admin.PostAsJsonAsync(
                "/api/stock/transferencias",
                new SolicitudDeTransferencia(
                    null, null, "x", [new LineaDeTransferencia(destino, 1m)], local.IdSucursal, idSucursalDestino)),
            "conteo" => () => local.Admin.PostAsJsonAsync("/api/stock/conteos", new SolicitudDeConteo(pv, destino, 1m, "x")),
            "conteo-por-lote" => () => local.Admin.PostAsJsonAsync(
                "/api/stock/conteos", new SolicitudDeConteo(pv, destino, null, "x", [new ConteoDeLote(idLote, 1m)])),
            "minimos" => () => local.Admin.PutAsJsonAsync("/api/stock/minimos", new SolicitudDeMinimos(pv, destino, 1m, 2m)),
            "lote" => () => local.Admin.PostAsJsonAsync(
                "/api/stock/lotes",
                new SolicitudDeLote(destino, "L2", DateOnly.FromDateTime(DateTime.UtcNow).AddDays(60))),
            "compra-alta" => () => local.Admin.PostAsJsonAsync("/api/compras", compra),
            "compra-edicion" => () => local.Admin.PutAsJsonAsync($"/api/compras/{idDocumento}", compra),
            "orden-alta" => () => local.Admin.PostAsJsonAsync("/api/ordenes-compra", orden),
            "orden-recurrente" => () => local.Admin.PostAsJsonAsync("/api/ordenes-compra/recurrentes", Lote(local, destino)),
            _ => () => local.Admin.PutAsJsonAsync($"/api/ordenes-compra/{idDocumento}", orden)
        };

        var respuesta = await apoyo.ConElLockTomadoAsync(
            local.E.IdTenant,
            (conexion, transaccion) => HacerCompuestoAsync(conexion, transaccion, local.E.IdTenant, destino, a),
            pedido);

        await ExigirRechazoAsync(respuesta, HttpStatusCode.Conflict, "articulo_compuesto_sin_stock");
    }

    [Fact]
    public async Task LasEscriturasDeRecetasDeUnTenantSeSerializan()
    {
        using var local = await apoyo.PrepararAsync(nameof(LasEscriturasDeRecetasDeUnTenantSeSerializan));
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");

        var respuesta = await apoyo.ConElLockTomadoAsync(
            local.E.IdTenant,
            (conexion, transaccion) => EjecutarAsync(
                conexion, transaccion, "SELECT pg_advisory_xact_lock($1)", (0x434F4D50L << 32) | (uint)local.E.IdTenant),
            () => GuardarAsync(local.Admin, compuesto, [new(a, 1m)]));

        await ExigirAsync(respuesta, HttpStatusCode.OK);
    }

    [Fact]
    public async Task LaRecetaEsperaElCambioDeUnComponenteYCalculaConElCostoNuevo()
    {
        using var local = await apoyo.PrepararAsync(nameof(LaRecetaEsperaElCambioDeUnComponenteYCalculaConElCostoNuevo));
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");

        var respuesta = await apoyo.ConElLockTomadoAsync(
            local.E.IdTenant,
            (conexion, transaccion) => EjecutarAsync(
                conexion, transaccion, "UPDATE articulos SET costo_nominal = 60 WHERE id_articulo = $1", a),
            () => GuardarAsync(local.Admin, compuesto, [new(a, 2m)]));

        await ExigirAsync(respuesta, HttpStatusCode.OK);
        Assert.Equal(120m, (await LeerAsync(compuesto)).CostoNominal);
    }

    [Fact]
    public async Task LaConversionMiraElStockDespuesDeTomarLaFila()
    {
        using var local = await apoyo.PrepararAsync(nameof(LaConversionMiraElStockDespuesDeTomarLaFila));
        var a = await apoyo.ArticuloAsync(local, "a");
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");

        var respuesta = await apoyo.ConElLockTomadoAsync(
            local.E.IdTenant,
            (conexion, transaccion) => EjecutarAsync(
                conexion, transaccion, "SELECT 1 FROM articulos WHERE id_articulo = $1 FOR NO KEY UPDATE", compuesto),
            () => GuardarAsync(local.Admin, compuesto, [new(a, 1m)]),
            (conexion, transaccion) => EjecutarAsync(
                conexion, transaccion,
                "INSERT INTO stock (id_articulo, id_sucursal, id_tenant, cantidad) VALUES ($1, $2, $3, 1)",
                compuesto, local.IdSucursal, local.E.IdTenant));

        await ExigirRechazoAsync(respuesta, HttpStatusCode.Conflict, "compuesto_con_stock");
    }

    [Fact]
    public async Task DosRecetasCruzadasSimultaneasDejanUnaSola()
    {
        using var local = await apoyo.PrepararAsync(nameof(DosRecetasCruzadasSimultaneasDejanUnaSola));

        for (var i = 0; i < 4; i++)
        {
            var x = await apoyo.ArticuloAsync(local, $"x{i}");
            var y = await apoyo.ArticuloAsync(local, $"y{i}");

            var respuestas = await Task.WhenAll(
                GuardarAsync(local.Admin, x, [new(y, 1m)]), GuardarAsync(local.Admin, y, [new(x, 1m)]));

            Assert.Equal(
                [HttpStatusCode.OK, HttpStatusCode.Conflict], respuestas.Select(r => r.StatusCode).Order());
        }
    }

    // ---- Caja offline -------------------------------------------------------------------------------------

    [Fact]
    public async Task LaVentaOfflineSincronizadaDescuentaLosComponentes()
    {
        using var local = await apoyo.PrepararAsync(nameof(LaVentaOfflineSincronizadaDescuentaLosComponentes));
        var a = await apoyo.ArticuloAsync(local, "a", 10m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 3m));
        using var cajero = await CajeroDeDispositivoAsync(local, "offline");
        var reserva = await cajero.PostAsJsonAsync(
            "/api/ventas/reservas-numeracion", new SolicitudDeReservaDeNumeracion(local.E.IdPuntoVenta, "TX", 5));
        await ExigirAsync(reserva, HttpStatusCode.OK);
        var desde = JsonDocument.Parse(await reserva.Content.ReadAsStringAsync()).RootElement.GetProperty("desde").GetInt64();

        var venta = Venta(local, new LineaDeVenta(compuesto, 2m, null, PrecioUnitario: ApoyoDeCompuestos.Precio)) with
        {
            NumeroPreasignado = desde
        };
        await ExigirAsync(await cajero.PostAsJsonAsync("/api/ventas", venta), HttpStatusCode.Created);

        Assert.Equal(4m, await apoyo.StockAsync(local, a));

        // El reintento de la cola devuelve el mismo ticket sin volver a descontar.
        var repetida = await cajero.PostAsJsonAsync("/api/ventas", venta);
        Assert.True(repetida.IsSuccessStatusCode, await repetida.Content.ReadAsStringAsync());
        Assert.Equal(4m, await apoyo.StockAsync(local, a));
    }

    /// <summary>Un cajero Vendedor en el dispositivo de la caja; la caja pasa a modo escritorio.</summary>
    private async Task<HttpClient> CajeroDeDispositivoAsync(Local local, string sufijo)
    {
        await EnLaBaseAsync("UPDATE puntos_venta SET modo = 'escritorio' WHERE id_punto_venta = $1", local.E.IdPuntoVenta);
        var alta = await local.Admin.PostAsJsonAsync(
            "/api/dispositivos", new AltaDispositivo(local.E.IdPuntoVenta, $"Caja {sufijo}"));
        await ExigirAsync(alta, HttpStatusCode.Created);
        var cookie = Assert.Single(
            alta.Headers.GetValues("Set-Cookie"), v => v.StartsWith("ways.dispositivo=", StringComparison.Ordinal));
        var usuario = $"cajero-{sufijo}-{local.E.IdTenant}";
        var hasheador = new HasheadorPbkdf2();

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Usuarios.Add(new Usuario
            {
                IdTenant = local.E.IdTenant, NombreUsuario = usuario, Mail = $"{usuario}@ways.test",
                RolId = (int)RolConocido.Vendedor, PasswordHash = hasheador.Hashear(PasswordCajero),
                PasswordAlgoritmo = hasheador.Algoritmo, PasswordActualizadoEl = ahora, CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        var cajero = fixture.CreateClient();
        using var solicitud = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login-dispositivo")
        {
            Content = JsonContent.Create(new SolicitudDeLoginDeDispositivo(usuario, PasswordCajero))
        };
        solicitud.Headers.Add("Cookie", cookie[..cookie.IndexOf(';')]);
        await ExigirAsync(await cajero.SendAsync(solicitud), HttpStatusCode.OK);

        return cajero;
    }
}
