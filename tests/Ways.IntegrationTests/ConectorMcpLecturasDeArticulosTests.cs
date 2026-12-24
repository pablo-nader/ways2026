using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Stock;
using Ways.Domain.Catalogos;
using Ways.Domain.Ofertas;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>Las lecturas de artículos, catálogos, ofertas, familias y stock del conector MCP, por rol.</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ConectorMcpLecturasDeArticulosTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const decimal Costo = 8642.13m;
    private const string CostoEnTexto = "8.642,13";
    private const string MargenEnTexto = "37,5";

    private readonly ApoyoDeConectorMcp _conector = new(fixture);

    private ApoyoDeConsultasMcp Apoyo => new(fixture, _conector);

    private sealed record Catalogo(ApoyoDeConsultasMcp.TenantDeVentas Tenant, int IdArticulo, int IdGrupo);

    private async Task<Catalogo> SembrarAsync(string nombre)
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync(nombre);
        var area = await apoyo.SembrarAreaAsync(tenant, "Almacén sembrado");
        var idArticulo = await apoyo.SembrarArticuloAsync(tenant, "Yerba sembrada", "LEC1", area);
        var idGrupo = await apoyo.SembrarGrupoDeArticuloAsync(tenant, "Grupo sembrado", idArticulo);
        await apoyo.SembrarPrecioAsync(
            tenant, idArticulo, await apoyo.IdDeLaListaGeneralAsync(tenant), 12345.5m, DateTimeOffset.UtcNow.AddDays(-2));
        await apoyo.SembrarStockAsync(tenant, idArticulo, tenant.IdPuntoVenta, 17m);

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant));
        await db.Articulos.Where(a => a.Id == idArticulo).ExecuteUpdateAsync(a => a
            .SetProperty(x => x.CostoLista, Costo).SetProperty(x => x.CostoNominal, Costo));
        await db.Grupos.Where(g => g.Id == idGrupo).ExecuteUpdateAsync(g => g.SetProperty(x => x.Margen, 37.5m));
        return new Catalogo(tenant, idArticulo, idGrupo);
    }

    private Task<SesionDeLecturas> AbrirAsync(Catalogo c) => SesionDeLecturas.AbrirAsync(Apoyo, _conector, c.Tenant);

    [Fact]
    public async Task ListarArticulosMuestraElCostoSoloAQuienPuedeVerloEnLasDosVistas()
    {
        var c = await SembrarAsync("lecturas-listar");
        await using var sesion = await AbrirAsync(c);

        foreach (var vista in new[] { "catalogo", "grilla" })
        {
            var admin = await sesion.LeerAsync(RolConocido.Admin, "listar_articulos", new { vista });
            var vendedor = await sesion.LeerAsync(RolConocido.Vendedor, "listar_articulos", new { vista });
            var supervisor = await sesion.LeerAsync(RolConocido.Supervisor, "listar_articulos", new { vista });

            Assert.Contains("Yerba sembrada", vendedor, StringComparison.Ordinal);
            Assert.Contains(CostoEnTexto, admin, StringComparison.Ordinal);
            Assert.Contains(CostoEnTexto, supervisor, StringComparison.Ordinal);
            Assert.DoesNotContain(CostoEnTexto, vendedor, StringComparison.Ordinal);
        }

        var grilla = await sesion.LeerAsync(RolConocido.Vendedor, "listar_articulos", new { vista = "grilla" });
        Assert.Contains("12.345,50", grilla, StringComparison.Ordinal);

        var ajeno = await sesion.LlamarAsync(RolConocido.Admin, "listar_articulos", new { codigo = "LEC1" });
        Assert.True(ajeno.EsError);
        Assert.Contains("vista=catalogo no admite: codigo.", ajeno.Texto, StringComparison.Ordinal);

        var desconocida = await sesion.LlamarAsync(RolConocido.Admin, "listar_articulos", new { vista = "tabla" });
        Assert.Contains("catalogo, grilla", desconocida.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ListarArticulosAvisaCuandoRecorta()
    {
        var c = await SembrarAsync("lecturas-listar-tope");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área de relleno");
        for (var i = 0; i < 50; i++)
        {
            await apoyo.SembrarArticuloAsync(c.Tenant, $"Relleno {i:00}", $"REL{i:00}", area);
        }

        await using var sesion = await AbrirAsync(c);

        var texto = await sesion.LeerAsync(RolConocido.Vendedor, "listar_articulos", new { });

        Assert.Contains("Recortado: se muestran 50 de 51.", texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DetalleDeArticuloAplicaLaPoliticaDeCadaSeccionYOcultaElCosto()
    {
        var c = await SembrarAsync("lecturas-detalle");
        await using var sesion = await AbrirAsync(c);
        var secciones = new[] { "ficha", "codigos_de_barra", "codigos_de_proveedor", "composicion", "precios" };

        var vendedor = await sesion.LeerAsync(RolConocido.Vendedor, "detalle_de_articulo", new { idArticulo = c.IdArticulo, secciones });
        var admin = await sesion.LeerAsync(RolConocido.Admin, "detalle_de_articulo", new { idArticulo = c.IdArticulo, secciones });

        Assert.Contains("Almacén sembrado", vendedor, StringComparison.Ordinal);
        Assert.Contains("grupo Grupo sembrado", vendedor, StringComparison.Ordinal);
        Assert.Contains("12.345,50", vendedor, StringComparison.Ordinal);
        Assert.Contains("no es un artículo compuesto", vendedor, StringComparison.Ordinal);
        Assert.DoesNotContain(CostoEnTexto, vendedor, StringComparison.Ordinal);
        Assert.Contains($"costo nominal: {CostoEnTexto}", admin, StringComparison.Ordinal);

        var conSugerencia = new { idArticulo = c.IdArticulo, secciones = new[] { "ficha", "sugerencia_de_precio" } };
        var negado = await sesion.LlamarAsync(RolConocido.Vendedor, "detalle_de_articulo", conSugerencia);
        Assert.True(negado.EsError);
        Assert.Contains("sugerencia_de_precio", negado.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Yerba sembrada", negado.Texto, StringComparison.Ordinal);
        var sugerencia = await sesion.LeerAsync(RolConocido.Supervisor, "detalle_de_articulo", conSugerencia);
        Assert.Contains("Sugerencia de precio:", sugerencia, StringComparison.Ordinal);
        Assert.Contains($"margen {MargenEnTexto}%", sugerencia, StringComparison.Ordinal);

        var sinLista = await sesion.LlamarAsync(
            RolConocido.Admin, "detalle_de_articulo",
            new { idArticulo = c.IdArticulo, secciones = new[] { "historial_de_precios" } });
        Assert.Contains("exige idListaPrecio", sinLista.Texto, StringComparison.Ordinal);

        var desconocida = await sesion.LlamarAsync(
            RolConocido.Admin, "detalle_de_articulo", new { idArticulo = c.IdArticulo, secciones = new[] { "ventas" } });
        Assert.Contains("codigos_de_barra", desconocida.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task UnArticuloDeOtroTenantRespondeIgualQueUnoInexistente()
    {
        var propio = await SembrarAsync("lecturas-aislamiento-a");
        var ajeno = await SembrarAsync("lecturas-aislamiento-b");
        await using var sesion = await AbrirAsync(propio);
        const int inexistente = 999_999_999;

        foreach (var herramienta in new[] { "detalle_de_articulo", "stock_de_articulo", "movimientos_de_stock" })
        {
            var deOtro = await sesion.LlamarAsync(RolConocido.Admin, herramienta, new { idArticulo = ajeno.IdArticulo });
            var falta = await sesion.LlamarAsync(RolConocido.Admin, herramienta, new { idArticulo = inexistente });

            Assert.True(deOtro.EsError, deOtro.Texto);
            Assert.Equal(
                falta.Texto.Replace($"{inexistente}", "N", StringComparison.Ordinal),
                deOtro.Texto.Replace($"{ajeno.IdArticulo}", "N", StringComparison.Ordinal));
        }
    }

    [Fact]
    public async Task CatalogosOcultaElMargenYLasComisionesYReservaLosArticulosBaseAlAdmin()
    {
        var c = await SembrarAsync("lecturas-catalogos");
        await using var sesion = await AbrirAsync(c);

        var vendedor = await sesion.LeerAsync(RolConocido.Vendedor, "catalogos", new { tipo = "grupos" });
        var supervisor = await sesion.LeerAsync(RolConocido.Supervisor, "catalogos", new { tipo = "grupos" });
        Assert.Contains("Grupo sembrado", vendedor, StringComparison.Ordinal);
        Assert.DoesNotContain("margen", vendedor, StringComparison.Ordinal);
        Assert.DoesNotContain(MargenEnTexto, vendedor, StringComparison.Ordinal);
        Assert.Contains(MargenEnTexto, supervisor, StringComparison.Ordinal);

        var mediosDelVendedor = await sesion.LeerAsync(RolConocido.Vendedor, "catalogos", new { tipo = "medios_de_pago" });
        var mediosDelSupervisor = await sesion.LeerAsync(RolConocido.Supervisor, "catalogos", new { tipo = "medios_de_pago" });
        var mediosDelAdmin = await sesion.LeerAsync(RolConocido.Admin, "catalogos", new { tipo = "medios_de_pago" });
        Assert.Contains(c.Tenant.NombreEfectivo, mediosDelVendedor, StringComparison.Ordinal);
        Assert.DoesNotContain("comisión", mediosDelVendedor, StringComparison.Ordinal);
        Assert.DoesNotContain("comisión", mediosDelSupervisor, StringComparison.Ordinal);
        Assert.Contains("comisión", mediosDelAdmin, StringComparison.Ordinal);

        var bases = await sesion.LlamarAsync(RolConocido.Supervisor, "catalogos", new { tipo = "articulos_base" });
        Assert.True(bases.EsError);
        Assert.Contains("articulos_base", bases.Texto, StringComparison.Ordinal);
        await sesion.LeerAsync(RolConocido.Admin, "catalogos", new { tipo = "articulos_base" });

        foreach (var tipo in new[]
        {
            "areas", "categorias", "marcas", "productos", "variantes", "presentaciones", "unidades_de_medida",
            "listas_de_precio", "listas_de_precio_asignables", "condiciones_fiscales", "alicuotas_de_iva",
            "tipos_de_comprobante"
        })
        {
            await sesion.LeerAsync(RolConocido.Vendedor, "catalogos", new { tipo });
        }

        var desconocido = await sesion.LlamarAsync(RolConocido.Vendedor, "catalogos", new { tipo = "rubros" });
        Assert.Contains("unidades_de_medida", desconocido.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task OfertasYCombosResuelveLosNombresYLasFamiliasSonSoloDelAdmin()
    {
        var c = await SembrarAsync("lecturas-ofertas");
        int idFamilia;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, c.Tenant.IdTenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Ofertas.Add(new Oferta
            {
                IdTenant = c.Tenant.IdTenant, Nombre = "Oferta sembrada", IdGrupo = c.IdGrupo, Porcentaje = 15m,
                CantidadMinima = 1m, Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            });
            var familia = new Familia
            {
                IdTenant = c.Tenant.IdTenant, Nombre = "Familia sembrada", Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            };
            db.Familias.Add(familia);
            await db.SaveChangesAsync();
            idFamilia = familia.Id;
        }

        await using var sesion = await AbrirAsync(c);

        var ofertas = await sesion.LeerAsync(RolConocido.Vendedor, "ofertas_y_combos", new { tipo = "ofertas" });
        Assert.Contains("grupo Grupo sembrado", ofertas, StringComparison.Ordinal);
        await sesion.LeerAsync(RolConocido.Vendedor, "ofertas_y_combos", new { tipo = "combos" });

        foreach (var rol in new[] { RolConocido.Vendedor, RolConocido.Supervisor })
        {
            var negado = await sesion.LlamarAsync(rol, "familias", new { });
            Assert.True(negado.EsError);
            Assert.DoesNotContain("Familia sembrada", negado.Texto, StringComparison.Ordinal);
        }

        var lista = await sesion.LeerAsync(RolConocido.Admin, "familias", new { });
        Assert.Contains("Familia sembrada", lista, StringComparison.Ordinal);
        await sesion.LeerAsync(RolConocido.Admin, "familias", new { idFamilia });
    }

    [Fact]
    public async Task StockYMovimientosMuestranCantidadesYFiltran()
    {
        var c = await SembrarAsync("lecturas-stock");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área de bajas");
        var idDeBaja = await apoyo.SembrarArticuloAsync(c.Tenant, "Artículo que se da de baja", "BAJA1", area);
        await using var sesion = await AbrirAsync(c);
        var idEmpleado = sesion.IdUsuario(RolConocido.Admin);

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, c.Tenant.IdTenant)))
        {
            var idSucursal = await SucursalDePrueba.DeAsync(db, c.Tenant.IdPuntoVenta);
            MovimientoStock Movimiento(int idArticulo, MotivoStock motivo, decimal cantidad, string nota, DateTimeOffset momento) =>
                new()
                {
                    IdTenant = c.Tenant.IdTenant, IdArticulo = idArticulo, IdPuntoVenta = c.Tenant.IdPuntoVenta,
                    IdSucursal = idSucursal, Cantidad = cantidad, Motivo = motivo, IdEmpleado = idEmpleado,
                    Observaciones = nota, CreadoEl = momento
                };

            // 02:00 UTC del 11 es todavía el 10 en Argentina (UTC-3).
            db.MovimientosStock.AddRange(
                Movimiento(c.IdArticulo, MotivoStock.Ajuste, 3m, "nota del día diez", new DateTimeOffset(2026, 3, 11, 2, 0, 0, TimeSpan.Zero)),
                Movimiento(c.IdArticulo, MotivoStock.Inventario, -1m, "nota del día once", new DateTimeOffset(2026, 3, 11, 15, 0, 0, TimeSpan.Zero)),
                Movimiento(idDeBaja, MotivoStock.Ajuste, 5m, "nota del dado de baja", new DateTimeOffset(2026, 3, 12, 15, 0, 0, TimeSpan.Zero)));
            await db.SaveChangesAsync();
        }

        await apoyo.DarDeBajaArticuloAsync(c.Tenant, idDeBaja);

        var stock = await sesion.LeerAsync(RolConocido.Vendedor, "stock_de_articulo", new { idArticulo = c.IdArticulo });
        Assert.Contains("| 17", stock, StringComparison.Ordinal);
        var otroPunto = await sesion.LlamarAsync(
            RolConocido.Vendedor, "stock_de_articulo", new { idArticulo = c.IdArticulo, idPuntoVenta = 999_999_999 });
        Assert.Contains("No existe el punto de venta", otroPunto.Texto, StringComparison.Ordinal);

        var negado = await sesion.LlamarAsync(RolConocido.Vendedor, "movimientos_de_stock", new { });
        Assert.True(negado.EsError);
        Assert.DoesNotContain("nota del", negado.Texto, StringComparison.Ordinal);

        var todos = await sesion.LeerAsync(RolConocido.Supervisor, "movimientos_de_stock", new { });
        Assert.Contains("3 en total", todos, StringComparison.Ordinal);
        Assert.Contains("(artículo dado de baja)", todos, StringComparison.Ordinal);
        Assert.Contains("2026-03-10 23:00", todos, StringComparison.Ordinal);
        Assert.True(
            todos.IndexOf("nota del día once", StringComparison.Ordinal) < todos.IndexOf("nota del día diez", StringComparison.Ordinal));

        var porTipo = await sesion.LeerAsync(RolConocido.Admin, "movimientos_de_stock", new { tipo = "inventario" });
        Assert.Contains("nota del día once", porTipo, StringComparison.Ordinal);
        Assert.DoesNotContain("nota del día diez", porTipo, StringComparison.Ordinal);

        var porDia = await sesion.LeerAsync(
            RolConocido.Admin, "movimientos_de_stock", new { desde = "2026-03-10", hasta = "2026-03-10" });
        Assert.Contains("nota del día diez", porDia, StringComparison.Ordinal);
        Assert.DoesNotContain("nota del día once", porDia, StringComparison.Ordinal);

        var porArticulo = await sesion.LeerAsync(
            RolConocido.Admin, "movimientos_de_stock", new { idArticulo = c.IdArticulo, idPuntoVenta = c.Tenant.IdPuntoVenta });
        Assert.DoesNotContain("nota del dado de baja", porArticulo, StringComparison.Ordinal);

        var recortado = await sesion.LeerAsync(RolConocido.Admin, "movimientos_de_stock", new { limite = 1 });
        Assert.Contains("Recortado: se muestran 1 de 3.", recortado, StringComparison.Ordinal);

        var desconocido = await sesion.LlamarAsync(RolConocido.Admin, "movimientos_de_stock", new { tipo = "regalo" });
        Assert.Contains("reclasificacion", desconocido.Texto, StringComparison.Ordinal);
    }
}
