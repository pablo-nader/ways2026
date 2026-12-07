using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Listados;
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
/// Rediseño de órdenes de compra, S12: las líneas de la orden con la forma de las de una compra (bultos, descuento, IVA, línea
/// por concepto), el listado con total estimado, sin recibir, atraso y pie de totales, el detalle por línea con costo real y
/// desvío, las compras ligadas y la precarga de faltantes.
///
/// Los costos reales usan C-FB (no discrimina IVA): el total de la compra es el precio final, así que un costo de 121 con IVA
/// 21% es un costo real de 100 sin IVA.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesDeCompraLineasDeCompraTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdPuntoVenta, int IdPuntoVenta2, HttpClient Admin, HttpClient Vendedor, int IdProveedor,
        int IdProveedor2, int IdArticulo, int IdArticulo2, int IdTipoCFB, int IdAlicuota21, int IdAlicuota105);

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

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

        var idEmpresa = await db.PuntosVenta.Where(pv => pv.Id == resultado.IdPuntoVenta).Select(pv => pv.IdEmpresa).FirstAsync();
        var puntoVenta2 = new PuntoVenta
        {
            IdTenant = resultado.IdTenant, IdEmpresa = idEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta2);
        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "OC-lineas-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var idAlicuota21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();
        var idAlicuota105 = await db.AlicuotasIva.Where(a => a.Porcentaje == 10.5m).Select(a => a.Id).FirstAsync();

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

        var vendedor = host.CreateClient();
        var mailVendedor = $"{nombre.ToLowerInvariant()}-vend@ways.test";
        var alta = await admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("Vendedor lineas", mailVendedor, (int)RolConocido.Vendedor, "vendedor-password-larga"));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var loginVendedor = await vendedor.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailVendedor, "vendedor-password-larga"));
        Assert.Equal(HttpStatusCode.OK, loginVendedor.StatusCode);

        return new Contexto(
            resultado.IdTenant, resultado.IdPuntoVenta, puntoVenta2.Id, admin, vendedor, proveedor1.Id, proveedor2.Id,
            articulo1.Id, articulo2.Id, idTipoCFB, idAlicuota21, idAlicuota105);
    }

    // ---- helpers --------------------------------------------------------------------------------------------------

    private static SolicitudDeOrdenDeCompra Orden(
        Contexto ctx, IReadOnlyList<LineaDeOrdenSolicitada> items, int? idProveedor = null, int? idPuntoVenta = null,
        DateOnly? esperada = null) =>
        new(idProveedor ?? ctx.IdProveedor, idPuntoVenta ?? ctx.IdPuntoVenta, esperada, null, items);

    private static async Task<OrdenDeCompraEscrita> CrearAsync(Contexto ctx, SolicitudDeOrdenDeCompra solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, OpcionesJson)!;
    }

    private static async Task<OrdenDeCompraDetalle> DetalleAsync(Contexto ctx, int id, HttpClient? cliente = null)
    {
        var respuesta = await (cliente ?? ctx.Admin).GetAsync($"/api/ordenes-compra/{id}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<PaginaDeOrdenesDeCompra> ListarAsync(Contexto ctx, string query, HttpClient? cliente = null)
    {
        var respuesta = await (cliente ?? ctx.Admin).GetAsync($"/api/ordenes-compra{query}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<PaginaDeOrdenesDeCompra>(cuerpo, OpcionesJson)!;
    }

    private static async Task<string> RechazadaConAsync(HttpResponseMessage respuesta, HttpStatusCode estado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{respuesta.StatusCode}: {cuerpo}");
        return cuerpo;
    }

    /// <summary>Recibe y confirma una compra ligada a la orden. <paramref name="costoFinal"/> es el precio final unitario
    /// (C-FB no discrimina IVA); una sola línea por artículo recibido.</summary>
    private static async Task<CompraDetalle> RecibirAsync(
        Contexto ctx, int idOrden, params (int IdArticulo, decimal Unidades, decimal CostoFinal)[] lineas)
    {
        var solicitud = new SolicitudDeCompra(
            ctx.IdProveedor, ctx.IdTipoCFB, ctx.IdPuntoVenta, DatosDePrueba.NumeroExternoUnico(),
            DateOnly.FromDateTime(DateTime.UtcNow), null,
            lineas.Select(l => new LineaDeCompraSolicitada(
                l.IdArticulo, "Recepción", l.Unidades, null, null, l.CostoFinal, 0m, ctx.IdAlicuota21, false)).ToList(),
            idOrden);
        var creada = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        var cuerpoCreada = await creada.Content.ReadAsStringAsync();
        Assert.True(creada.StatusCode == HttpStatusCode.Created, cuerpoCreada);
        var borrador = JsonSerializer.Deserialize<CompraDetalle>(cuerpoCreada, OpcionesJson)!;

        var confirmada = await ctx.Admin.PostAsync($"/api/compras/{borrador.Id}/confirmar", null);
        var cuerpo = await confirmada.Content.ReadAsStringAsync();
        Assert.True(confirmada.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    // ====================================================================================================
    // 1. Crear y editar con líneas por concepto, bultos, descuento e IVA
    // ====================================================================================================

    [Fact]
    public async Task UnaOrdenConLineaDeArticuloConBultosYUnConceptoPersisteCadaCampoYCalculaLosTotales()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenConLineaDeArticuloConBultosYUnConceptoPersisteCadaCampoYCalculaLosTotales));

        var creada = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "Con bultos", 3m, 10m, Bultos: 2m, UnidadesPorBulto: 12m, DescuentoPorcentaje: 10m),
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 500m, IdAlicuotaIva: ctx.IdAlicuota105)
        ]));

        var articulo = creada.Items[0];
        Assert.Equal(27m, articulo.CantidadPedida); // 3 sueltas + 2 bultos × 12
        Assert.Equal(3m, articulo.Unidades);
        Assert.Equal((2m, 12m, 10m), (articulo.Bultos, articulo.UnidadesPorBulto, articulo.DescuentoPorcentaje));
        Assert.Equal((ctx.IdAlicuota21, 21m), (articulo.IdAlicuotaIva, articulo.PorcentajeIva)); // la del artículo
        Assert.Equal(243m, articulo.Total); // 27 × 10 = 270, menos 10%
        Assert.Equal(294.03m, articulo.TotalConIva);

        var concepto = creada.Items[1];
        Assert.Null(concepto.IdArticulo);
        Assert.Equal("Flete", concepto.Descripcion);
        Assert.Equal((ctx.IdAlicuota105, 10.5m), (concepto.IdAlicuotaIva, concepto.PorcentajeIva));
        Assert.Equal(500m, concepto.Total);
        Assert.Equal(552.5m, concepto.TotalConIva);

        var detalle = await DetalleAsync(ctx, creada.Id);
        Assert.Equal(creada.Items.Select(i => (i.Orden, i.IdArticulo, i.CantidadPedida)), detalle.Items.Select(i => (i.Orden, i.IdArticulo, i.CantidadPedida)));
        Assert.Equal(743m, detalle.Totales.Neto);
        Assert.Equal(103.53m, detalle.Totales.Iva); // 51,03 al 21% + 52,50 al 10,5%
        Assert.Equal(846.53m, detalle.Totales.TotalEstimado);
        Assert.Equal(EstadoOrdenCompra.Pendiente, detalle.Estado);
    }

    [Fact]
    public async Task LaFormaAnteriorDeLaLineaSigueSiendoValidaYTomaLaAlicuotaDelArticulo()
    {
        // COMPATIBILIDAD_WEB_OC: la web anterior manda articulo + cantidad + costo, sin bultos, descuento ni alícuota.
        var ctx = await PrepararAsync(nameof(LaFormaAnteriorDeLaLineaSigueSiendoValidaYTomaLaAlicuotaDelArticulo));
        var cuerpo =
            $$"""{"idProveedor":{{ctx.IdProveedor}},"idPuntoVenta":{{ctx.IdPuntoVenta}},"fechaEsperada":null,"observaciones":null,"items":[{"idArticulo":{{ctx.IdArticulo}},"descripcion":"Vieja","cantidadPedida":5,"costoUnitarioEstimado":100}]}""";

        var respuesta = await ctx.Admin.PostAsync("/api/ordenes-compra", new StringContent(cuerpo, Encoding.UTF8, "application/json"));
        var texto = await RechazadaConAsync(respuesta, HttpStatusCode.Created);
        var creada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(texto, OpcionesJson)!;

        var item = Assert.Single(creada.Items);
        Assert.Equal((5m, 5m, ctx.IdAlicuota21, 0m), (item.CantidadPedida, item.Unidades, item.IdAlicuotaIva, item.DescuentoPorcentaje));
        Assert.Null(item.Bultos);
        Assert.Equal(500m, item.Total);
        Assert.Contains("\"estado\":\"Enviada\"", texto); // el estado con texto legado sigue viajando
        Assert.Contains("\"estadoOc\":\"Pendiente\"", texto);
    }

    [Fact]
    public async Task EditarReemplazaLasLineasYAdmiteConceptosYBultos()
    {
        var ctx = await PrepararAsync(nameof(EditarReemplazaLasLineasYAdmiteConceptosYBultos));
        var creada = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Original", 5m, 100m)]));

        var respuesta = await ctx.Admin.PutAsJsonAsync(
            $"/api/ordenes-compra/{creada.Id}",
            Orden(ctx,
            [
                new LineaDeOrdenSolicitada(ctx.IdArticulo2, "Otro", 0m, 20m, Bultos: 4m, UnidadesPorBulto: 6m, DescuentoPorcentaje: 50m),
                new LineaDeOrdenSolicitada(null, "Servicio", 2m, 30m, IdAlicuotaIva: ctx.IdAlicuota21)
            ]));
        var editada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await RechazadaConAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;

        Assert.Equal(2, editada.Items.Count);
        Assert.Equal((ctx.IdArticulo2, 24m, 0m, 240m), (editada.Items[0].IdArticulo, editada.Items[0].CantidadPedida, editada.Items[0].Unidades, editada.Items[0].Total));
        Assert.Null(editada.Items[1].IdArticulo);
        Assert.Equal(60m, editada.Items[1].Total);

        var detalle = await DetalleAsync(ctx, creada.Id);
        Assert.Equal(["Otro", "Servicio"], detalle.Items.Select(i => i.Descripcion).ToArray());
    }

    [Theory]
    [InlineData("concepto_sin_alicuota_iva")]
    [InlineData("concepto_con_bultos")]
    [InlineData("concepto_sin_descripcion")]
    [InlineData("descuento_de_item_invalido")]
    [InlineData("cantidad_de_item_invalida")]
    [InlineData("costo_de_item_invalido")]
    [InlineData("referencia_invalida")]
    public async Task LasLineasInvalidasSeRechazanConSuCodigoAlCrearYAlEditar(string codigo)
    {
        var ctx = await PrepararAsync(nameof(LasLineasInvalidasSeRechazanConSuCodigoAlCrearYAlEditar) + codigo);
        var linea = codigo switch
        {
            "concepto_sin_alicuota_iva" => new LineaDeOrdenSolicitada(null, "Flete", 1m, 10m),
            "concepto_con_bultos" => new LineaDeOrdenSolicitada(null, "Flete", 1m, 10m, 1m, 2m, null, ctx.IdAlicuota21),
            "concepto_sin_descripcion" => new LineaDeOrdenSolicitada(null, " ", 1m, 10m, IdAlicuotaIva: ctx.IdAlicuota21),
            "descuento_de_item_invalido" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, DescuentoPorcentaje: 100.5m),
            "cantidad_de_item_invalida" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 0m, 10m),
            "costo_de_item_invalido" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, -1m),
            _ => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, IdAlicuotaIva: 987_654)
        };
        var solicitud = Orden(ctx, [linea]);

        var alCrear = await RechazadaConAsync(await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", solicitud), HttpStatusCode.BadRequest);
        Assert.Contains(codigo, alCrear);

        var existente = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Ok", 1m, 10m)]));
        var alEditar = await RechazadaConAsync(
            await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{existente.Id}", solicitud), HttpStatusCode.BadRequest);
        Assert.Contains(codigo, alEditar);
    }

    [Fact]
    public async Task EditarUnaOrdenInexistenteResponde404AntesDeValidarLasLineas()
    {
        var ctx = await PrepararAsync(nameof(EditarUnaOrdenInexistenteResponde404AntesDeValidarLasLineas));
        var invalida = Orden(ctx, [new LineaDeOrdenSolicitada(null, " ", 0m, -1m)]);

        await RechazadaConAsync(await ctx.Admin.PutAsJsonAsync("/api/ordenes-compra/987654", invalida), HttpStatusCode.NotFound);
    }

    // ====================================================================================================
    // 2. Cobertura: los conceptos no cuentan y los bultos comparan en unidades
    // ====================================================================================================

    [Fact]
    public async Task UnaLineaPorConceptoNoImpideQueLaOrdenQuedeRecibidaCuandoElArticuloLlega()
    {
        var ctx = await PrepararAsync(nameof(UnaLineaPorConceptoNoImpideQueLaOrdenQuedeRecibidaCuandoElArticuloLlega));
        var orden = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "Mercadería", 10m, 100m),
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 50m, IdAlicuotaIva: ctx.IdAlicuota21)
        ]));

        await RecibirAsync(ctx, orden.Id, (ctx.IdArticulo, 10m, 121m));

        var detalle = await DetalleAsync(ctx, orden.Id);
        Assert.Equal(EstadoOrdenCompra.Recibida, detalle.Estado);
        Assert.Equal(0m, detalle.Totales.FaltanteUnidades);
    }

    [Theory]
    [InlineData(24, EstadoOrdenCompra.Recibida)]
    [InlineData(12, EstadoOrdenCompra.Parcial)]
    public async Task UnaLineaEnBultosSeCubreComparandoEnUnidades(int unidadesRecibidas, EstadoOrdenCompra esperado)
    {
        var ctx = await PrepararAsync($"{nameof(UnaLineaEnBultosSeCubreComparandoEnUnidades)}{unidadesRecibidas}");
        var orden = await CrearAsync(ctx, Orden(ctx,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Dos bultos", 0m, 10m, Bultos: 2m, UnidadesPorBulto: 12m)]));

        await RecibirAsync(ctx, orden.Id, (ctx.IdArticulo, unidadesRecibidas, 12.1m));

        Assert.Equal(esperado, (await DetalleAsync(ctx, orden.Id)).Estado);
    }

    // ====================================================================================================
    // 3. Detalle después de la recepción: por línea, con costo real sin IVA y desvío
    // ====================================================================================================

    private async Task<(Contexto Ctx, OrdenDeCompraEscrita Orden)> OrdenParcialAsync(string nombre)
    {
        var ctx = await PrepararAsync(nombre);
        var orden = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 10m, 100m, DescuentoPorcentaje: 10m), // neto 900, costo neto 90
            new LineaDeOrdenSolicitada(ctx.IdArticulo2, "B", 4m, 50m), // neto 200
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 100m, IdAlicuotaIva: ctx.IdAlicuota21)
        ]));

        await RecibirAsync(ctx, orden.Id, (ctx.IdArticulo, 6m, 121m)); // costo real 100 sin IVA
        return (ctx, orden);
    }

    [Fact]
    public async Task ElDetalleMuestraPorLineaPedidaRecibidaFaltanteCostoEstimadoCostoRealYDesvio()
    {
        var (ctx, orden) = await OrdenParcialAsync(nameof(ElDetalleMuestraPorLineaPedidaRecibidaFaltanteCostoEstimadoCostoRealYDesvio));

        var detalle = await DetalleAsync(ctx, orden.Id);

        Assert.Equal(EstadoOrdenCompra.Parcial, detalle.Estado);
        var (a, b, flete) = (detalle.Lineas[0], detalle.Lineas[1], detalle.Lineas[2]);
        Assert.Equal((10m, 6m, 4m, 90m, 100m, 11.11m), (a.Pedida, a.Recibida, a.Faltante, a.CostoEstimado, a.CostoReal, a.Desvio));
        Assert.Equal((4m, 0m, 4m, 50m), (b.Pedida, b.Recibida, b.Faltante, b.CostoEstimado));
        Assert.Null(b.CostoReal);
        Assert.Null(b.Desvio); // sin recibir no es comparable: nunca 0
        Assert.Null(flete.IdArticulo);
        Assert.Null(flete.Recibida);
        Assert.Null(flete.Faltante);
        Assert.Null(flete.CostoReal);
        Assert.Null(flete.Desvio);

        var t = detalle.Totales;
        Assert.Equal(1452m, t.TotalEstimado); // neto 1200 + IVA 252
        Assert.Equal(726m, t.Recibido); // 6 × 100 × 1,21
        Assert.Equal(798.6m, t.Faltante); // 1452 − 653,40 (6 de las 10 unidades de A a costo estimado)
        Assert.Equal(8m, t.FaltanteUnidades);
        Assert.Equal(11.11m, t.Desvio); // 726 contra 653,40 de las mismas 6 unidades al costo estimado
    }

    [Fact]
    public async Task ElVendedorVeLasCantidadesPeroNingunCostoNiTotalNiDesvio()
    {
        var (ctx, orden) = await OrdenParcialAsync(nameof(ElVendedorVeLasCantidadesPeroNingunCostoNiTotalNiDesvio));

        var detalle = await DetalleAsync(ctx, orden.Id, ctx.Vendedor);

        var a = detalle.Lineas[0];
        Assert.Equal((10m, 6m, 4m), (a.Pedida, a.Recibida, a.Faltante));
        Assert.Null(a.CostoEstimado);
        Assert.Null(a.CostoReal);
        Assert.Null(a.Desvio);
        Assert.Null(detalle.Totales.TotalEstimado);
        Assert.Null(detalle.Totales.Recibido);
        Assert.Null(detalle.Totales.Faltante);
        Assert.Null(detalle.Totales.Desvio);
        Assert.Equal(8m, detalle.Totales.FaltanteUnidades);
        Assert.All(detalle.Items, i => Assert.Null(i.CostoUnitarioEstimado));
        Assert.All(detalle.Items, i => Assert.Null(i.TotalConIva));
    }

    // ====================================================================================================
    // 4. Compras ligadas
    // ====================================================================================================

    [Fact]
    public async Task LasComprasLigadasSeListanConSuNumeroFechaEstadoYTotal()
    {
        var (ctx, orden) = await OrdenParcialAsync(nameof(LasComprasLigadasSeListanConSuNumeroFechaEstadoYTotal));
        var otraOrden = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Hermana", 1m, 10m)]));
        await RecibirAsync(ctx, otraOrden.Id, (ctx.IdArticulo, 1m, 12.1m));

        var respuesta = await ctx.Admin.GetAsync($"/api/ordenes-compra/{orden.Id}/compras");
        var compras = JsonSerializer.Deserialize<List<CompraLigadaAOrden>>(await RechazadaConAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;

        var compra = Assert.Single(compras);
        Assert.Equal(EstadoCompra.Confirmada, compra.Estado);
        Assert.Equal(726m, compra.Total);
        Assert.NotNull(compra.NumeroExterno);
        Assert.NotNull(compra.FechaRecepcion);
        Assert.NotNull(compra.FechaComprobante);

        var delVendedor = JsonSerializer.Deserialize<List<CompraLigadaAOrden>>(
            await RechazadaConAsync(await ctx.Vendedor.GetAsync($"/api/ordenes-compra/{orden.Id}/compras"), HttpStatusCode.OK), OpcionesJson)!;
        Assert.Null(Assert.Single(delVendedor).Total);
    }

    [Fact]
    public async Task LasComprasLigadasDeUnaOrdenInexistenteResponden404()
    {
        var ctx = await PrepararAsync(nameof(LasComprasLigadasDeUnaOrdenInexistenteResponden404));

        await RechazadaConAsync(await ctx.Admin.GetAsync("/api/ordenes-compra/987654/compras"), HttpStatusCode.NotFound);
    }

    // ====================================================================================================
    // 5. Volver a pedir faltantes
    // ====================================================================================================

    [Fact]
    public async Task LaPrecargaTraeLoQueFaltoRecibirConElCostoSinIvaYSePuedeCrearConElPostNormal()
    {
        var ctx = await PrepararAsync(nameof(LaPrecargaTraeLoQueFaltoRecibirConElCostoSinIvaYSePuedeCrearConElPostNormal));
        var orden = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A1", 6m, 100m),
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A2", 4m, 110m, DescuentoPorcentaje: 5m),
            new LineaDeOrdenSolicitada(ctx.IdArticulo2, "B", 4m, 50m),
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 100m, IdAlicuotaIva: ctx.IdAlicuota21)
        ]));
        await RecibirAsync(ctx, orden.Id, (ctx.IdArticulo, 7m, 121m));

        var respuesta = await ctx.Admin.GetAsync($"/api/ordenes-compra/{orden.Id}/faltantes");
        var precarga = JsonSerializer.Deserialize<PrecargaDeOrdenFaltante>(await RechazadaConAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;

        Assert.Equal((orden.Id, ctx.IdProveedor, ctx.IdPuntoVenta), (precarga.IdOrdenOrigen, precarga.IdProveedor, precarga.IdPuntoVenta));
        Assert.Equal(orden.Numero, precarga.NumeroOrdenOrigen);
        // El primer renglón de A quedó cubierto (6 de 6) y el segundo recibió 1 de 4; B no llegó; el concepto no se repite.
        Assert.Equal(2, precarga.Items.Count);
        var (a2, b) = (precarga.Items[0], precarga.Items[1]);
        Assert.Equal((ctx.IdArticulo, 3m, 110m, 5m, ctx.IdAlicuota21), (a2.IdArticulo, a2.CantidadPedida, a2.CostoUnitarioEstimado, a2.DescuentoPorcentaje, a2.IdAlicuotaIva));
        Assert.Equal((ctx.IdArticulo2, 4m, 50m), (b.IdArticulo, b.CantidadPedida, b.CostoUnitarioEstimado));

        // La web envía la precarga al POST normal: la orden nueva nace pendiente con esas líneas y no toca la de origen.
        var nueva = await CrearAsync(ctx, new SolicitudDeOrdenDeCompra(
            precarga.IdProveedor, precarga.IdPuntoVenta, null, null,
            precarga.Items.Select(i => new LineaDeOrdenSolicitada(
                i.IdArticulo, i.Descripcion, i.CantidadPedida, i.CostoUnitarioEstimado, null, null, i.DescuentoPorcentaje, i.IdAlicuotaIva)).ToList()));
        Assert.Equal(EstadoOrdenCompra.Pendiente, nueva.Estado);
        Assert.Equal([3m, 4m], nueva.Items.Select(i => i.CantidadPedida).ToArray());
        Assert.Equal(EstadoOrdenCompra.Parcial, (await DetalleAsync(ctx, orden.Id)).Estado);
    }

    [Fact]
    public async Task LaPrecargaSoloEsValidaParaUnaOrdenParcialYNoCreaNada()
    {
        var ctx = await PrepararAsync(nameof(LaPrecargaSoloEsValidaParaUnaOrdenParcialYNoCreaNada));
        var pendiente = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 5m, 10m)]));
        var recibida = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 5m, 10m)]));
        await RecibirAsync(ctx, recibida.Id, (ctx.IdArticulo, 5m, 12.1m));

        var cuerpoPendiente = await RechazadaConAsync(
            await ctx.Admin.GetAsync($"/api/ordenes-compra/{pendiente.Id}/faltantes"), HttpStatusCode.Conflict);
        var cuerpoRecibida = await RechazadaConAsync(
            await ctx.Admin.GetAsync($"/api/ordenes-compra/{recibida.Id}/faltantes"), HttpStatusCode.Conflict);
        Assert.Contains("orden_compra_no_parcial", cuerpoPendiente);
        Assert.Contains("orden_compra_no_parcial", cuerpoRecibida);

        await RechazadaConAsync(await ctx.Admin.GetAsync("/api/ordenes-compra/987654/faltantes"), HttpStatusCode.NotFound);
        Assert.Equal(2, (await ListarAsync(ctx, "")).Total);
    }

    [Fact]
    public async Task LaPrecargaDeFaltantesEsDeAdminYElVendedorRecibe403()
    {
        var (ctx, orden) = await OrdenParcialAsync(nameof(LaPrecargaDeFaltantesEsDeAdminYElVendedorRecibe403));

        await RechazadaConAsync(await ctx.Vendedor.GetAsync($"/api/ordenes-compra/{orden.Id}/faltantes"), HttpStatusCode.Forbidden);
        await RechazadaConAsync(
            await ctx.Vendedor.PostAsJsonAsync("/api/ordenes-compra", Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 1m)])),
            HttpStatusCode.Forbidden);
    }

    // ====================================================================================================
    // 6. Listado: totales, sin recibir, atraso, pie sobre todo el conjunto y orden por cada columna
    // ====================================================================================================

    private sealed record SembradoDeListado(
        Contexto Ctx, OrdenDeCompraEscrita Atrasada, OrdenDeCompraEscrita Hoy, OrdenDeCompraEscrita Descuento,
        OrdenDeCompraEscrita Anulada, WebApplicationFactory<Program> Factory);

    /// <summary>El reloj fijo es 2026-08-19 02:30 UTC: en la zona por defecto (Buenos Aires, UTC-3) todavía es 2026-08-18.</summary>
    private async Task<SembradoDeListado> SembrarListadoAsync(string nombre)
    {
        var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddSingleton<IRelojDelSistema>(new RelojFijo(new DateTimeOffset(2026, 8, 19, 2, 30, 0, TimeSpan.Zero)))));
        var ctx = await PrepararAsync(nombre, factory);

        var atrasada = await CrearAsync(ctx, Orden(ctx,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 10m, 100m)], esperada: new DateOnly(2026, 8, 17)));
        var hoy = await CrearAsync(ctx, Orden(ctx,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 3m, 100m)], idPuntoVenta: ctx.IdPuntoVenta2, esperada: new DateOnly(2026, 8, 18)));
        var descuento = await CrearAsync(ctx, Orden(ctx,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo2, "B", 5m, 50m, DescuentoPorcentaje: 20m)], idProveedor: ctx.IdProveedor2));
        var anulada = await CrearAsync(ctx, Orden(ctx,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 10m)], idProveedor: ctx.IdProveedor2, esperada: new DateOnly(2026, 8, 1)));
        await RechazadaConAsync(await ctx.Admin.PostAsync($"/api/ordenes-compra/{anulada.Id}/anular", null), HttpStatusCode.OK);

        return new SembradoDeListado(ctx, atrasada, hoy, descuento, anulada, factory);
    }

    [Fact]
    public async Task CadaFilaTraeTotalEstimadoSinRecibirAtrasoYCantidadDeCompras()
    {
        var s = await SembrarListadoAsync(nameof(CadaFilaTraeTotalEstimadoSinRecibirAtrasoYCantidadDeCompras));
        await using var _ = s.Factory;

        var pagina = await ListarAsync(s.Ctx, "?tamanio=50");

        var porId = pagina.Items.ToDictionary(i => i.Id);
        Assert.Equal((1210m, 1210m, 10m, true, 0), (porId[s.Atrasada.Id].TotalEstimado, porId[s.Atrasada.Id].SinRecibir, porId[s.Atrasada.Id].SinRecibirUnidades, porId[s.Atrasada.Id].Atrasada, porId[s.Atrasada.Id].CantidadDeCompras));
        // Esperada 2026-08-18: es "hoy" en Buenos Aires aunque la fecha UTC ya sea el 19, así que no está atrasada.
        Assert.False(porId[s.Hoy.Id].Atrasada);
        Assert.Equal(363m, porId[s.Hoy.Id].TotalEstimado);
        Assert.Equal(242m, porId[s.Descuento.Id].TotalEstimado); // 250 − 20% = 200, más 21%
        Assert.False(porId[s.Descuento.Id].Atrasada); // sin fecha esperada
        // Una anulada no espera nada: su sin recibir es 0 aunque su fecha esperada haya pasado.
        Assert.Equal((12.1m, 0m, 0m, false), (porId[s.Anulada.Id].TotalEstimado, porId[s.Anulada.Id].SinRecibir, porId[s.Anulada.Id].SinRecibirUnidades, porId[s.Anulada.Id].Atrasada));
        Assert.Equal(s.Ctx.IdPuntoVenta2, porId[s.Hoy.Id].IdPuntoVenta);
        Assert.False(string.IsNullOrEmpty(porId[s.Hoy.Id].NombrePuntoVenta));
        Assert.False(string.IsNullOrEmpty(porId[s.Hoy.Id].NombreProveedor));

        Assert.True((await DetalleAsync(s.Ctx, s.Atrasada.Id)).Atrasada);
        Assert.False((await DetalleAsync(s.Ctx, s.Hoy.Id)).Atrasada);
    }

    [Fact]
    public async Task ElPieSumaTodoElConjuntoFiltradoYNoSoloLaPagina()
    {
        var s = await SembrarListadoAsync(nameof(ElPieSumaTodoElConjuntoFiltradoYNoSoloLaPagina));
        await using var _ = s.Factory;

        var primera = await ListarAsync(s.Ctx, "?tamanio=1&pagina=1");
        var segunda = await ListarAsync(s.Ctx, "?tamanio=1&pagina=2");

        Assert.Single(primera.Items);
        Assert.Equal(4, primera.Total);
        // 1210 + 363 + 242 + 12,10 de la anulada; sin recibir 1210 + 363 + 242 + 0; unidades 10 + 3 + 5 + 0.
        Assert.Equal((1827.1m, 1815m, 18m), (primera.Totales!.TotalEstimado, primera.Totales.SinRecibir, primera.Totales.SinRecibirUnidades));
        Assert.Equal(primera.Totales, segunda.Totales);

        var soloPendientes = await ListarAsync(s.Ctx, "?estado=Pendiente&tamanio=1");
        Assert.Equal(1815m, soloPendientes.Totales!.TotalEstimado);

        var vacio = await ListarAsync(s.Ctx, $"?idProveedor={s.Ctx.IdProveedor2}&estado=Recibida");
        Assert.Empty(vacio.Items);
        Assert.Null(vacio.Totales!.TotalEstimado); // sin filas no hay total: nulo, nunca 0
    }

    [Fact]
    public async Task TodasLasColumnasDeDatosOrdenanEnElServidorYLasPaginasContinuanElOrdenDelConjunto()
    {
        var s = await SembrarListadoAsync(nameof(TodasLasColumnasDeDatosOrdenanEnElServidorYLasPaginasContinuanElOrdenDelConjunto));
        await using var _ = s.Factory;
        var todos = new HashSet<int>([s.Atrasada.Id, s.Hoy.Id, s.Descuento.Id, s.Anulada.Id]);

        foreach (var clave in ServicioDeOrdenesDeCompra.ClavesDeOrden.Keys)
        {
            foreach (var direccion in new[] { "ascendente", "descendente" })
            {
                var completa = await ListarAsync(s.Ctx, $"?orden={clave}&direccion={direccion}&tamanio=50");
                Assert.True(todos.SetEquals(completa.Items.Select(i => i.Id)), $"{clave} {direccion}");

                var porPaginas = new List<int>();
                for (var pagina = 1; pagina <= 4; pagina++)
                {
                    porPaginas.AddRange((await ListarAsync(s.Ctx, $"?orden={clave}&direccion={direccion}&tamanio=1&pagina={pagina}")).Items.Select(i => i.Id));
                }

                Assert.Equal(completa.Items.Select(i => i.Id), porPaginas);
            }
        }

        var porTotal = await ListarAsync(s.Ctx, "?orden=totalEstimado&direccion=ascendente&tamanio=50");
        Assert.Equal([12.1m, 242m, 363m, 1210m], porTotal.Items.Select(i => i.TotalEstimado!.Value).ToArray());

        var porSinRecibir = await ListarAsync(s.Ctx, "?orden=sinRecibir&direccion=descendente&tamanio=50");
        Assert.Equal([1210m, 363m, 242m, 0m], porSinRecibir.Items.Select(i => i.SinRecibir!.Value).ToArray());

        var porNumero = await ListarAsync(s.Ctx, "?orden=numero&direccion=ascendente&tamanio=50");
        Assert.Equal(porNumero.Items.Select(i => i.Numero).Order(), porNumero.Items.Select(i => i.Numero));
    }

    [Fact]
    public async Task ElVendedorNoVeImportesNiPuedeOrdenarPorEllos()
    {
        var s = await SembrarListadoAsync(nameof(ElVendedorNoVeImportesNiPuedeOrdenarPorEllos));
        await using var _ = s.Factory;

        var pagina = await ListarAsync(s.Ctx, "?tamanio=50", s.Ctx.Vendedor);

        Assert.All(pagina.Items, i => Assert.Null(i.TotalEstimado));
        Assert.All(pagina.Items, i => Assert.Null(i.SinRecibir));
        Assert.Null(pagina.Totales!.TotalEstimado);
        Assert.Null(pagina.Totales.SinRecibir);
        Assert.Equal(18m, pagina.Totales.SinRecibirUnidades);

        foreach (var clave in new[] { "totalEstimado", "sinRecibir" })
        {
            var cuerpo = await RechazadaConAsync(
                await s.Ctx.Vendedor.GetAsync($"/api/ordenes-compra?orden={clave}"), HttpStatusCode.BadRequest);
            Assert.Contains("orden_no_permitido", cuerpo);
        }

        // Una columna que no es de dinero sí se puede ordenar.
        Assert.Equal(4, (await ListarAsync(s.Ctx, "?orden=proveedor", s.Ctx.Vendedor)).Items.Count);
    }

    [Fact]
    public async Task LaCantidadDeComprasLigadasSeCuentaPorOrden()
    {
        var (ctx, orden) = await OrdenParcialAsync(nameof(LaCantidadDeComprasLigadasSeCuentaPorOrden));
        var sinCompras = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 10m)]));

        var pagina = await ListarAsync(ctx, "?tamanio=50");

        Assert.Equal(1, pagina.Items.Single(i => i.Id == orden.Id).CantidadDeCompras);
        Assert.Equal(0, pagina.Items.Single(i => i.Id == sinCompras.Id).CantidadDeCompras);
        // La orden parcial muestra lo que falta recibir y no está atrasada aunque su fecha esperada hubiera pasado.
        Assert.Equal(798.6m, pagina.Items.Single(i => i.Id == orden.Id).SinRecibir);
        Assert.Equal(EstadoOrdenCompra.Parcial, pagina.Items.Single(i => i.Id == orden.Id).Estado);
    }

    // ====================================================================================================
    // 7. Juicio S12: punto de venta sin zona, sin recibir consistente con el total, escala de las entradas
    // ====================================================================================================

    [Fact]
    public async Task UnaOrdenConPuntoDeVentaDadoDeBajaNoRompeElListadoYUsaLaZonaPorDefectoParaElAtraso()
    {
        var factory = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
                services.AddSingleton<IRelojDelSistema>(new RelojFijo(new DateTimeOffset(2026, 8, 19, 2, 30, 0, TimeSpan.Zero)))));
        await using var _ = factory;
        var ctx = await PrepararAsync(
            nameof(UnaOrdenConPuntoDeVentaDadoDeBajaNoRompeElListadoYUsaLaZonaPorDefectoParaElAtraso), factory);
        var normal = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 10m)]));
        // Esperada 2026-08-18: hoy en Buenos Aires (zona por defecto), ayer en UTC.
        var deBaja = await CrearAsync(ctx, Orden(ctx,
            [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 10m)], idPuntoVenta: ctx.IdPuntoVenta2, esperada: new DateOnly(2026, 8, 18)));
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            Assert.Equal(1, await db.PuntosVenta.Where(p => p.Id == ctx.IdPuntoVenta2).ExecuteUpdateAsync(p => p.SetProperty(x => x.DeletedAt, ahora)));
        }

        var pagina = await ListarAsync(ctx, "?tamanio=50");

        Assert.Equal(2, pagina.Total);
        Assert.False(pagina.Items.Single(i => i.Id == deBaja.Id).Atrasada);
        Assert.Equal(24.2m, pagina.Totales!.SinRecibir);
        Assert.Contains(pagina.Items, i => i.Id == normal.Id);
    }

    [Fact]
    public async Task ElSinRecibirDeUnaOrdenPendienteEsSuTotalEstimadoExactoConElIvaRedondeadoUnaVezPorAlicuota()
    {
        var ctx = await PrepararAsync(nameof(ElSinRecibirDeUnaOrdenPendienteEsSuTotalEstimadoExactoConElIvaRedondeadoUnaVezPorAlicuota));
        // Dos líneas de neto 0,50: el IVA del encabezado es 0,21 (1,21 en total); línea por línea sumarían 0,61 + 0,61 = 1,22.
        var orden = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 0.5m),
            new LineaDeOrdenSolicitada(ctx.IdArticulo2, "B", 1m, 0.5m)
        ]));

        var fila = (await ListarAsync(ctx, "?tamanio=50")).Items.Single(i => i.Id == orden.Id);
        var detalle = await DetalleAsync(ctx, orden.Id);
        var pie = (await ListarAsync(ctx, "?tamanio=50")).Totales!;

        Assert.Equal((1.21m, 1.21m), (fila.TotalEstimado, fila.SinRecibir));
        Assert.Equal((1.21m, 1.21m), (detalle.Totales.TotalEstimado, detalle.Totales.Faltante));
        Assert.Equal((1.21m, 1.21m), (pie.TotalEstimado, pie.SinRecibir));
    }

    [Fact]
    public async Task LaLineaPorConceptoEntraEnElSinRecibirDeUnaOrdenPendienteEnListadoPieYDetalle()
    {
        var ctx = await PrepararAsync(nameof(LaLineaPorConceptoEntraEnElSinRecibirDeUnaOrdenPendienteEnListadoPieYDetalle));
        var orden = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 10m, 100m),
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 100m, IdAlicuotaIva: ctx.IdAlicuota21)
        ]));

        var pagina = await ListarAsync(ctx, "?tamanio=50");
        var detalle = await DetalleAsync(ctx, orden.Id);

        Assert.Equal((1331m, 1331m), (pagina.Items.Single().TotalEstimado, pagina.Items.Single().SinRecibir));
        Assert.Equal(1331m, pagina.Totales!.SinRecibir);
        Assert.Equal((1331m, 1331m), (detalle.Totales.TotalEstimado, detalle.Totales.Faltante));
    }

    [Fact]
    public async Task UnaOrdenSoloDeConceptosTieneSinRecibirIgualAlTotalEstimado()
    {
        var ctx = await PrepararAsync(nameof(UnaOrdenSoloDeConceptosTieneSinRecibirIgualAlTotalEstimado));
        var orden = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(null, "Flete", 1m, 100m, IdAlicuotaIva: ctx.IdAlicuota21)]));

        var fila = (await ListarAsync(ctx, "?tamanio=50")).Items.Single();
        var detalle = await DetalleAsync(ctx, orden.Id);

        Assert.Equal((121m, 121m, 0m), (fila.TotalEstimado, fila.SinRecibir, fila.SinRecibirUnidades));
        Assert.Equal((121m, 121m), (detalle.Totales.TotalEstimado, detalle.Totales.Faltante));
    }

    [Fact]
    public async Task EnUnaOrdenParcialElFaltanteEsElTotalEstimadoMenosLoRecibidoDeLosArticulosYLosConceptosSiguenFaltando()
    {
        var ctx = await PrepararAsync(nameof(EnUnaOrdenParcialElFaltanteEsElTotalEstimadoMenosLoRecibidoDeLosArticulosYLosConceptosSiguenFaltando));
        // Neto 3,50: IVA del encabezado 0,74 (total 4,24); cada línea con IVA redondeado sola daría 1,82 + 1,82 + 0,61 = 4,25.
        var orden = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 3m, 0.5m),
            new LineaDeOrdenSolicitada(ctx.IdArticulo2, "B", 3m, 0.5m),
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 0.5m, IdAlicuotaIva: ctx.IdAlicuota21)
        ]));
        await RecibirAsync(ctx, orden.Id, (ctx.IdArticulo, 1m, 1.21m));

        var detalle = await DetalleAsync(ctx, orden.Id);
        var fila = (await ListarAsync(ctx, "?tamanio=50")).Items.Single();
        var pie = (await ListarAsync(ctx, "?tamanio=50")).Totales!;

        Assert.Equal(EstadoOrdenCompra.Parcial, detalle.Estado);
        Assert.Equal(4.24m, detalle.Totales.TotalEstimado);
        // Recibido a costo estimado: 1 de las 3 unidades de A, 1,82 / 3 = 0,61; el resto, concepto incluido, sigue faltando.
        Assert.Equal(3.63m, detalle.Totales.Faltante);
        Assert.Equal((4.24m, 3.63m), (fila.TotalEstimado, fila.SinRecibir));
        Assert.Equal((4.24m, 3.63m), (pie.TotalEstimado, pie.SinRecibir));
    }

    [Fact]
    public async Task EnUnaOrdenRecibidaElSinRecibirEsCeroPeroSuTotalEstimadoSigueEnElPie()
    {
        var ctx = await PrepararAsync(nameof(EnUnaOrdenRecibidaElSinRecibirEsCeroPeroSuTotalEstimadoSigueEnElPie));
        var recibida = await CrearAsync(ctx, Orden(ctx,
        [
            new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 10m, 100m),
            new LineaDeOrdenSolicitada(null, "Flete", 1m, 100m, IdAlicuotaIva: ctx.IdAlicuota21)
        ]));
        await RecibirAsync(ctx, recibida.Id, (ctx.IdArticulo, 10m, 121m));
        var pendiente = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "A", 1m, 10m)]));

        var pagina = await ListarAsync(ctx, "?tamanio=50");

        var filaRecibida = pagina.Items.Single(i => i.Id == recibida.Id);
        Assert.Equal((EstadoOrdenCompra.Recibida, 1331m, 0m, 0m), (filaRecibida.Estado, filaRecibida.TotalEstimado, filaRecibida.SinRecibir, filaRecibida.SinRecibirUnidades));
        Assert.Equal(12.1m, pagina.Items.Single(i => i.Id == pendiente.Id).SinRecibir);
        Assert.Equal((1343.1m, 12.1m, 1m), (pagina.Totales!.TotalEstimado, pagina.Totales.SinRecibir, pagina.Totales.SinRecibirUnidades));
        Assert.Equal(0m, (await DetalleAsync(ctx, recibida.Id)).Totales.Faltante);
    }

    [Fact]
    public async Task ElOrdenPorProveedorEstadoYFechaEsperadaRespetaLaDireccionPedida()
    {
        var s = await SembrarListadoAsync(nameof(ElOrdenPorProveedorEstadoYFechaEsperadaRespetaLaDireccionPedida));
        await using var _ = s.Factory;

        async Task<List<OrdenDeCompraListada>> Listar(string clave, string direccion) =>
            (await ListarAsync(s.Ctx, $"?orden={clave}&direccion={direccion}&tamanio=50")).Items.ToList();

        var proveedorAsc = await Listar("proveedor", "ascendente");
        var proveedorDesc = await Listar("proveedor", "descendente");
        Assert.Equal(proveedorAsc.Select(i => i.NombreProveedor).Order(StringComparer.CurrentCulture), proveedorAsc.Select(i => i.NombreProveedor));
        Assert.Equal(proveedorAsc.Select(i => i.NombreProveedor).Reverse(), proveedorDesc.Select(i => i.NombreProveedor));
        Assert.NotEqual(proveedorAsc.First().NombreProveedor, proveedorAsc.Last().NombreProveedor);

        var estadoAsc = await Listar("estado", "ascendente");
        var estadoDesc = await Listar("estado", "descendente");
        Assert.Equal("Anulada", EtiquetasDeEstadoDeDocumento.OrdenCompra[estadoAsc.First().Estado]);
        Assert.Equal(EstadoOrdenCompra.Anulada, estadoDesc.Last().Estado);
        Assert.NotEqual(EstadoOrdenCompra.Anulada, estadoDesc.First().Estado);

        // Sin fecha esperada va al final en las dos direcciones.
        Assert.Equal(
            [s.Anulada.Id, s.Atrasada.Id, s.Hoy.Id, s.Descuento.Id], (await Listar("fechaEsperada", "ascendente")).Select(i => i.Id).ToArray());
        Assert.Equal(
            [s.Hoy.Id, s.Atrasada.Id, s.Anulada.Id, s.Descuento.Id], (await Listar("fechaEsperada", "descendente")).Select(i => i.Id).ToArray());
    }

    [Theory]
    [InlineData("bultos_decimales", "cantidad_de_item_invalida")]
    [InlineData("unidades_por_bulto_decimales", "cantidad_de_item_invalida")]
    [InlineData("cantidad_decimales", "cantidad_de_item_invalida")]
    [InlineData("bultos_fuera_de_rango", "cantidad_de_item_invalida")]
    [InlineData("unidades_por_bulto_fuera_de_rango", "cantidad_de_item_invalida")]
    [InlineData("cantidad_fuera_de_rango", "cantidad_de_item_invalida")]
    [InlineData("total_con_mas_decimales_que_la_columna", "cantidad_de_item_invalida")]
    [InlineData("descuento_decimales", "descuento_de_item_invalido")]
    [InlineData("costo_decimales", "costo_de_item_invalido")]
    public async Task LasEntradasConMasDecimalesOMasRangoQueSuColumnaSeRechazanAlCrearYAlEditar(string caso, string codigo)
    {
        var ctx = await PrepararAsync(nameof(LasEntradasConMasDecimalesOMasRangoQueSuColumnaSeRechazanAlCrearYAlEditar) + caso);
        var linea = caso switch
        {
            "bultos_decimales" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, Bultos: 0.333m, UnidadesPorBulto: 3m),
            "unidades_por_bulto_decimales" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, Bultos: 3m, UnidadesPorBulto: 0.333m),
            "cantidad_decimales" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1.2345m, 10m),
            "bultos_fuera_de_rango" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, Bultos: 100_000_000m, UnidadesPorBulto: 1m),
            "unidades_por_bulto_fuera_de_rango" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, Bultos: 1m, UnidadesPorBulto: 100_000_000m),
            "cantidad_fuera_de_rango" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1_000_000_000m, 10m),
            "total_con_mas_decimales_que_la_columna" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, Bultos: 0.33m, UnidadesPorBulto: 0.33m),
            "descuento_decimales" => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10m, DescuentoPorcentaje: 10.555m),
            _ => new LineaDeOrdenSolicitada(ctx.IdArticulo, "L", 1m, 10.12345m)
        };
        var solicitud = Orden(ctx, [linea]);

        var alCrear = await RechazadaConAsync(await ctx.Admin.PostAsJsonAsync("/api/ordenes-compra", solicitud), HttpStatusCode.BadRequest);
        Assert.Contains(codigo, alCrear);

        var existente = await CrearAsync(ctx, Orden(ctx, [new LineaDeOrdenSolicitada(ctx.IdArticulo, "Ok", 1m, 10m)]));
        var alEditar = await RechazadaConAsync(
            await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{existente.Id}", solicitud), HttpStatusCode.BadRequest);
        Assert.Contains(codigo, alEditar);
    }

    [Fact]
    public async Task LaRespuestaDeCrearYDeEditarEsLaMismaQueElDetalleParaUnaLineaConBultos()
    {
        var ctx = await PrepararAsync(nameof(LaRespuestaDeCrearYDeEditarEsLaMismaQueElDetalleParaUnaLineaConBultos));
        var linea = new LineaDeOrdenSolicitada(
            ctx.IdArticulo, "Bultos fraccionados", 1m, 3.3333m, Bultos: 0.33m, UnidadesPorBulto: 3m, DescuentoPorcentaje: 12.5m);

        var creada = await CrearAsync(ctx, Orden(ctx, [linea]));
        var alCrear = await DetalleAsync(ctx, creada.Id);
        Assert.Equal(creada.Items, alCrear.Items);
        Assert.Equal(1.99m, creada.Items[0].CantidadPedida); // 1 suelta + 0,33 × 3

        var respuesta = await ctx.Admin.PutAsJsonAsync($"/api/ordenes-compra/{creada.Id}", Orden(ctx, [linea with { Descripcion = "Editada" }]));
        var editada = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(await RechazadaConAsync(respuesta, HttpStatusCode.OK), OpcionesJson)!;
        Assert.Equal(editada.Items, (await DetalleAsync(ctx, creada.Id)).Items);
    }
}
