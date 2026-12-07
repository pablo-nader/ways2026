using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Compras;
using Ways.Application.Usuarios;
using Ways.Domain.Compras;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeConsultasMcp;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>GET /api/articulos/{id}/resumen</c> de punta a punta con Postgres como <c>ways_app</c> (RLS activo): stock por
/// sucursal para todos los roles y última compra confirmada solo para admin y supervisor.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosResumenTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeConsultasMcp _apoyo = new(fixture, new ApoyoDeConectorMcp(fixture));

    private sealed record Escenario(TenantDeVentas Tenant, int IdArticulo, int IdEmpleado, int IdProveedorNorte, int IdProveedorSur, int IdArea);

    private async Task<Escenario> SembrarAsync(string nombre)
    {
        var t = await _apoyo.SembrarTenantAsync(nombre);
        var admin = await _apoyo.SembrarUsuarioAsync(t, RolConocido.Admin);
        var area = await _apoyo.SembrarAreaAsync(t, "Bebidas");
        var norte = await _apoyo.SembrarProveedorAsync(t, "Distribuidora Norte");
        var sur = await _apoyo.SembrarProveedorAsync(t, "Mayorista Sur");
        var idArticulo = await _apoyo.SembrarArticuloAsync(t, "Cola 2L", "COLA-2L", area);
        return new Escenario(t, idArticulo, admin.IdUsuario, norte, sur, area);
    }

    private async Task<HttpClient> ClienteAsync(TenantDeVentas t, RolConocido rol)
    {
        var usuario = await _apoyo.SembrarUsuarioAsync(t, rol);
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(usuario.Mail, ApoyoDeConectorMcp.Password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private static async Task<(HttpStatusCode Estado, string Cuerpo)> ResumenAsync(HttpClient cliente, int idArticulo)
    {
        var respuesta = await cliente.GetAsync($"/api/articulos/{idArticulo}/resumen");
        return (respuesta.StatusCode, await respuesta.Content.ReadAsStringAsync());
    }

    private async Task SembrarComprasAsync(Escenario e)
    {
        var t = e.Tenant;
        await _apoyo.SembrarCompraAsync(t, e.IdProveedorSur, e.IdEmpleado, EstadoCompra.Confirmada, new(2026, 10, 1, 15, 0, 0, TimeSpan.Zero),
            new(2026, 10, 1), "0001-0000100", [new(e.IdArticulo, 10m, 50m)]);
        // La más reciente confirmada: IVA discriminado y no incluido, así que el costo efectivo (102,85) no es el unitario (90).
        await _apoyo.SembrarCompraAsync(t, e.IdProveedorNorte, e.IdEmpleado, EstadoCompra.Confirmada, new(2026, 10, 12, 15, 0, 0, TimeSpan.Zero),
            new(2026, 10, 11), "0001-0000200", [new(e.IdArticulo, 20m, 90m, 100m, 21m)], discriminaIva: true);
        // Posteriores pero fuera de la historia: un borrador, una anulada y una nota de crédito.
        await _apoyo.SembrarCompraAsync(t, e.IdProveedorSur, e.IdEmpleado, EstadoCompra.Borrador, default, default, "x", [new(e.IdArticulo, 1m, 7777m)]);
        await _apoyo.SembrarCompraAsync(t, e.IdProveedorSur, e.IdEmpleado, EstadoCompra.Anulada, new(2026, 10, 20, 15, 0, 0, TimeSpan.Zero),
            new(2026, 10, 20), "0001-0000300", [new(e.IdArticulo, 1m, 8888m)]);
        var idNota = await _apoyo.SembrarCompraAsync(t, e.IdProveedorSur, e.IdEmpleado, EstadoCompra.Confirmada,
            new(2026, 10, 25, 15, 0, 0, TimeSpan.Zero), new(2026, 10, 25), "0001-0000400", [new(e.IdArticulo, 1m, 9999m)]);
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var idTipoNota = await db.TiposComprobante.Where(x => x.Codigo == "C-NCA").Select(x => x.Id).SingleAsync();
        Assert.Equal(1, await db.ComprobantesCompra.IgnoreQueryFilters().Where(c => c.Id == idNota)
            .ExecuteUpdateAsync(c => c.SetProperty(x => x.IdTipoComprobante, idTipoNota)));
    }

    [Theory]
    [InlineData(RolConocido.Admin)]
    [InlineData(RolConocido.Supervisor)]
    public async Task UnRolDeBackOfficeVeElStockYLaUltimaCompraConfirmadaConSuCostoEfectivo(RolConocido rol)
    {
        var e = await SembrarAsync($"ResumenVisible{rol}");
        var deposito = await _apoyo.SembrarPuntoVentaAsync(e.Tenant, "Depósito");
        await _apoyo.SembrarStockAsync(e.Tenant, e.IdArticulo, e.Tenant.IdPuntoVenta, 12m);
        await _apoyo.SembrarStockAsync(e.Tenant, e.IdArticulo, deposito, 3.5m);
        await SembrarComprasAsync(e);
        using var cliente = await ClienteAsync(e.Tenant, rol);

        var (estado, cuerpo) = await ResumenAsync(cliente, e.IdArticulo);

        Assert.Equal(HttpStatusCode.OK, estado);
        using var json = JsonDocument.Parse(cuerpo);
        var raiz = json.RootElement;
        Assert.Equal(["Local 1", "Depósito"], raiz.GetProperty("stock").EnumerateArray().Select(s => s.GetProperty("sucursal").GetString()).ToArray());
        Assert.Equal([12m, 3.5m], raiz.GetProperty("stock").EnumerateArray().Select(s => s.GetProperty("cantidad").GetDecimal()).ToArray());
        Assert.All(raiz.GetProperty("stock").EnumerateArray(), s => Assert.True(s.GetProperty("idSucursal").GetInt32() > 0));
        var ultima = raiz.GetProperty("ultimaCompra");
        Assert.Equal("2026-10-11", ultima.GetProperty("fecha").GetString());
        Assert.Equal("Distribuidora Norte", ultima.GetProperty("proveedor").GetString());
        Assert.Equal(102.85m, ultima.GetProperty("costo").GetDecimal());
        Assert.False(raiz.GetProperty("costosOcultos").GetBoolean());
    }

    [Fact]
    public async Task ElVendedorVeElStockPeroNuncaLaCompraNiSuProveedorNiSuCosto()
    {
        var e = await SembrarAsync(nameof(ElVendedorVeElStockPeroNuncaLaCompraNiSuProveedorNiSuCosto));
        await _apoyo.SembrarStockAsync(e.Tenant, e.IdArticulo, e.Tenant.IdPuntoVenta, 12m);
        await SembrarComprasAsync(e);
        using var cliente = await ClienteAsync(e.Tenant, RolConocido.Vendedor);

        var (estado, cuerpo) = await ResumenAsync(cliente, e.IdArticulo);

        Assert.Equal(HttpStatusCode.OK, estado);
        using var json = JsonDocument.Parse(cuerpo);
        Assert.Equal(12m, Assert.Single(json.RootElement.GetProperty("stock").EnumerateArray()).GetProperty("cantidad").GetDecimal());
        Assert.Equal(JsonValueKind.Null, json.RootElement.GetProperty("ultimaCompra").ValueKind);
        Assert.True(json.RootElement.GetProperty("costosOcultos").GetBoolean());
        Assert.DoesNotContain("Distribuidora", cuerpo);
        Assert.DoesNotContain("Mayorista", cuerpo);
        Assert.DoesNotContain("102.85", cuerpo);
        Assert.DoesNotContain("2026-10-11", cuerpo);
    }

    /// <summary>Confirma la compra por la API, que es quien escribe <c>costo_nominal</c>: la cabecera y la columna Costo de
    /// la grilla tienen que decir el mismo importe, con IVA, aunque la línea se haya cargado neta.</summary>
    [Fact]
    public async Task ElCostoDeLaUltimaCompraEsElMismoQueLaGrillaMuestraTrasConfirmarla()
    {
        var e = await SembrarAsync(nameof(ElCostoDeLaUltimaCompraEsElMismoQueLaGrillaMuestraTrasConfirmarla));
        int idAlicuota21;
        int idTipoFacturaA;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idAlicuota21 = await db.AlicuotasIva.Where(a => a.Porcentaje == 21m).Select(a => a.Id).FirstAsync();
            idTipoFacturaA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
            Assert.Equal(1, await db.Proveedores.IgnoreQueryFilters().Where(p => p.Id == e.IdProveedorNorte)
                .ExecuteUpdateAsync(p => p.SetProperty(x => x.Cuit, CuitsDePrueba.Siguiente())));
        }

        using var cliente = await ClienteAsync(e.Tenant, RolConocido.Admin);
        var creada = await cliente.PostAsJsonAsync("/api/compras", new SolicitudDeCompra(
            e.IdProveedorNorte, idTipoFacturaA, e.Tenant.IdPuntoVenta, "0001-00000123", new DateOnly(2026, 10, 11), null,
            [new LineaDeCompraSolicitada(e.IdArticulo, "Cola 2L", 40m, null, null, 1890m, 0m, idAlicuota21, true)]));
        Assert.True(creada.StatusCode == HttpStatusCode.Created, await creada.Content.ReadAsStringAsync());
        using var compra = JsonDocument.Parse(await creada.Content.ReadAsStringAsync());
        var confirmada = await cliente.PostAsync($"/api/compras/{compra.RootElement.GetProperty("id").GetInt32()}/confirmar", null);
        Assert.True(confirmada.StatusCode == HttpStatusCode.OK, await confirmada.Content.ReadAsStringAsync());

        using var resumen = JsonDocument.Parse(await cliente.GetStringAsync($"/api/articulos/{e.IdArticulo}/resumen"));
        using var grilla = JsonDocument.Parse(await cliente.GetStringAsync("/api/articulos/grilla?codigo=COLA-2L"));

        var costoDeLaGrilla = Assert.Single(grilla.RootElement.GetProperty("items").EnumerateArray()).GetProperty("costoNominal").GetDecimal();
        Assert.Equal(2286.90m, costoDeLaGrilla);
        Assert.Equal(costoDeLaGrilla, resumen.RootElement.GetProperty("ultimaCompra").GetProperty("costo").GetDecimal());
    }

    [Fact]
    public async Task SinComprasConfirmadasLaUltimaCompraEsNullYLosCostosNoEstanOcultos()
    {
        var e = await SembrarAsync(nameof(SinComprasConfirmadasLaUltimaCompraEsNullYLosCostosNoEstanOcultos));
        await _apoyo.SembrarCompraAsync(e.Tenant, e.IdProveedorSur, e.IdEmpleado, EstadoCompra.Borrador, default, default, "x", [new(e.IdArticulo, 1m, 7777m)]);
        using var cliente = await ClienteAsync(e.Tenant, RolConocido.Admin);

        var (estado, cuerpo) = await ResumenAsync(cliente, e.IdArticulo);

        Assert.Equal(HttpStatusCode.OK, estado);
        using var json = JsonDocument.Parse(cuerpo);
        Assert.Empty(json.RootElement.GetProperty("stock").EnumerateArray());
        Assert.Equal(JsonValueKind.Null, json.RootElement.GetProperty("ultimaCompra").ValueKind);
        Assert.False(json.RootElement.GetProperty("costosOcultos").GetBoolean());
    }

    [Fact]
    public async Task UnaSucursalDadaDeBajaQueConservaStockSeMuestraConSuIdYElFiltroDeEmpresaLaOculta()
    {
        var e = await SembrarAsync(nameof(UnaSucursalDadaDeBajaQueConservaStockSeMuestraConSuIdYElFiltroDeEmpresaLaOculta));
        var cerrado = await _apoyo.SembrarPuntoVentaAsync(e.Tenant, "Cerrado");
        await _apoyo.SembrarStockAsync(e.Tenant, e.IdArticulo, cerrado, 7m);
        var idSucursal = await _apoyo.DarDeBajaPuntoVentaAsync(e.Tenant, cerrado);
        using var cliente = await ClienteAsync(e.Tenant, RolConocido.Admin);

        var (_, cuerpo) = await ResumenAsync(cliente, e.IdArticulo);
        using var json = JsonDocument.Parse(cuerpo);
        var fila = Assert.Single(json.RootElement.GetProperty("stock").EnumerateArray());
        Assert.Equal($"(sucursal id {idSucursal})", fila.GetProperty("sucursal").GetString());

        var acotado = await cliente.GetStringAsync($"/api/articulos/{e.IdArticulo}/resumen?idEmpresa={e.Tenant.IdEmpresa}");
        using var jsonAcotado = JsonDocument.Parse(acotado);
        Assert.Empty(jsonAcotado.RootElement.GetProperty("stock").EnumerateArray());
    }

    [Fact]
    public async Task LaUltimaCompraSeAcotaALaEmpresaIndicadaYSinFiltroEsLaMasReciente()
    {
        var e = await SembrarAsync(nameof(LaUltimaCompraSeAcotaALaEmpresaIndicadaYSinFiltroEsLaMasReciente));
        var idEmpresaB = await _apoyo.SembrarEmpresaAsync(e.Tenant, "Empresa B");
        var puntoB = await _apoyo.SembrarPuntoVentaAsync(e.Tenant, "Local B", idEmpresaB);
        await _apoyo.SembrarCompraAsync(e.Tenant, e.IdProveedorNorte, e.IdEmpleado, EstadoCompra.Confirmada, new(2026, 10, 5, 15, 0, 0, TimeSpan.Zero),
            new(2026, 10, 4), "0001-0000500", [new(e.IdArticulo, 10m, 40m)]);
        await _apoyo.SembrarCompraAsync(e.Tenant, e.IdProveedorSur, e.IdEmpleado, EstadoCompra.Confirmada, new(2026, 10, 9, 15, 0, 0, TimeSpan.Zero),
            new(2026, 10, 8), "0001-0000600", [new(e.IdArticulo, 10m, 60m)], puntoB);
        using var cliente = await ClienteAsync(e.Tenant, RolConocido.Admin);

        async Task<JsonElement> UltimaAsync(string consulta)
        {
            using var json = JsonDocument.Parse(await cliente.GetStringAsync($"/api/articulos/{e.IdArticulo}/resumen{consulta}"));
            return json.RootElement.GetProperty("ultimaCompra").Clone();
        }

        var deA = await UltimaAsync($"?idEmpresa={e.Tenant.IdEmpresa}");
        Assert.Equal("2026-10-04", deA.GetProperty("fecha").GetString());
        Assert.Equal("Distribuidora Norte", deA.GetProperty("proveedor").GetString());
        Assert.Equal(40m, deA.GetProperty("costo").GetDecimal());

        var deB = await UltimaAsync($"?idEmpresa={idEmpresaB}");
        Assert.Equal("2026-10-08", deB.GetProperty("fecha").GetString());
        Assert.Equal("Mayorista Sur", deB.GetProperty("proveedor").GetString());
        Assert.Equal(60m, deB.GetProperty("costo").GetDecimal());

        var global = await UltimaAsync("");
        Assert.Equal("2026-10-08", global.GetProperty("fecha").GetString());
        Assert.Equal("Mayorista Sur", global.GetProperty("proveedor").GetString());
    }

    [Fact]
    public async Task UnArticuloDeOtroTenantOInexistenteDa404SinFiltrarNada()
    {
        var a = await SembrarAsync(nameof(UnArticuloDeOtroTenantOInexistenteDa404SinFiltrarNada) + "-a");
        var b = await SembrarAsync(nameof(UnArticuloDeOtroTenantOInexistenteDa404SinFiltrarNada) + "-b");
        await _apoyo.SembrarStockAsync(b.Tenant, b.IdArticulo, b.Tenant.IdPuntoVenta, 31337m);
        await SembrarComprasAsync(b);
        using var clienteA = await ClienteAsync(a.Tenant, RolConocido.Admin);

        var (estadoAjeno, cuerpoAjeno) = await ResumenAsync(clienteA, b.IdArticulo);
        var (estadoInexistente, _) = await ResumenAsync(clienteA, int.MaxValue);

        Assert.Equal(HttpStatusCode.NotFound, estadoAjeno);
        Assert.Equal(HttpStatusCode.NotFound, estadoInexistente);
        Assert.DoesNotContain("31337", cuerpoAjeno);
        Assert.DoesNotContain("Distribuidora", cuerpoAjeno);
    }
}
