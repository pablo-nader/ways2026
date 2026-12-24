using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Stock;
using Ways.Domain.Catalogos;
using Ways.Domain.Composicion;
using Ways.Domain.Combos;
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

    [Fact]
    public async Task StockMuestraLosLotesYLoQueSePuedeArmarDeUnCompuesto()
    {
        var c = await SembrarAsync("lecturas-stock-lotes");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área de lotes");
        var idConLotes = await apoyo.SembrarArticuloAsync(c.Tenant, "Leche con lote", "LOTE1", area);
        var idCompuesto = await apoyo.SembrarArticuloAsync(c.Tenant, "Combo armado", "ARM1", area);
        await apoyo.SembrarStockAsync(c.Tenant, idConLotes, c.Tenant.IdPuntoVenta, 6m);

        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            await db.Articulos.Where(a => a.Id == idConLotes).ExecuteUpdateAsync(a => a.SetProperty(x => x.ControlaLote, true));
            var lote = new Lote
            {
                IdTenant = c.Tenant.IdTenant, IdArticulo = idConLotes, Codigo = "L-SEMBRADO",
                FechaVencimiento = new DateOnly(2031, 5, 20), CreatedAt = ahora, UpdatedAt = ahora
            };
            db.Lotes.Add(lote);
            await db.SaveChangesAsync();
            db.StockLotes.Add(new StockLote
            {
                IdTenant = c.Tenant.IdTenant, IdArticulo = idConLotes, IdLote = lote.Id,
                IdSucursal = await SucursalDePrueba.DeAsync(db, c.Tenant.IdPuntoVenta), Cantidad = 6m
            });
            // El componente tiene 17 en stock y el compuesto lleva 2: alcanza para 8.
            db.ArticulosComponentes.Add(new ArticuloComponente
            {
                IdTenant = c.Tenant.IdTenant, IdArticulo = idCompuesto, IdComponente = c.IdArticulo, Cantidad = 2m
            });
            await db.SaveChangesAsync();
        }

        await using var sesion = await AbrirAsync(c);

        foreach (var rol in SesionDeLecturas.Roles)
        {
            var conLotes = await sesion.LeerAsync(rol, "stock_de_articulo", new { idArticulo = idConLotes });
            Assert.Contains("L-SEMBRADO | 2031-05-20 | 6", conLotes, StringComparison.Ordinal);

            var compuesto = await sesion.LeerAsync(rol, "stock_de_articulo", new { idArticulo = idCompuesto });
            Assert.Contains("no tiene stock propio", compuesto, StringComparison.Ordinal);
            Assert.Contains("| alcanza para", compuesto, StringComparison.Ordinal);
            Assert.Contains("| 8", compuesto, StringComparison.Ordinal);
            Assert.DoesNotContain("| cantidad", compuesto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task MovimientosCortanElDiaEnLaZonaDeCadaSucursalYCadaFiltroExcluyeLoSuyo()
    {
        var c = await SembrarAsync("lecturas-movimientos-zonas");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área de zonas");
        var idOtroArticulo = await apoyo.SembrarArticuloAsync(c.Tenant, "Otro artículo", "OTRO1", area);
        var idPuntoTokio = await apoyo.SembrarPuntoVentaAsync(c.Tenant, "Caja Tokio");
        var idPuntoDeBaja = await apoyo.SembrarPuntoVentaAsync(c.Tenant, "Caja cerrada");
        await using var sesion = await AbrirAsync(c);
        var idEmpleado = sesion.IdUsuario(RolConocido.Admin);
        // 10 de marzo 21:00 en Lima, 11 de marzo 11:00 en Tokio.
        var instante = new DateTimeOffset(2026, 3, 11, 2, 0, 0, TimeSpan.Zero);
        int idSucursalDeBaja;

        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            var idSucursalPrincipal = await SucursalDePrueba.DeAsync(db, c.Tenant.IdPuntoVenta);
            var idSucursalTokio = await SucursalDePrueba.DeAsync(db, idPuntoTokio);
            idSucursalDeBaja = await SucursalDePrueba.DeAsync(db, idPuntoDeBaja);
            Parametro Zona(string zona, int? idSucursal) => new()
            {
                IdTenant = c.Tenant.IdTenant, IdEmpresa = c.Tenant.IdEmpresa, IdSucursal = idSucursal, Clave = "zona_horaria",
                Valor = $"\"{zona}\"", CreatedAt = ahora, UpdatedAt = ahora
            };
            var deEmpresa = await db.Parametros.Where(p => p.Clave == "zona_horaria").ToListAsync();
            db.Parametros.RemoveRange(deEmpresa);
            db.Parametros.AddRange(
                Zona("America/Lima", null), Zona("Asia/Tokyo", idSucursalTokio), Zona("Asia/Tokyo", idSucursalDeBaja));
            MovimientoStock Movimiento(int idArticulo, int idPuntoVenta, int idSucursal, string nota) => new()
            {
                IdTenant = c.Tenant.IdTenant, IdArticulo = idArticulo, IdPuntoVenta = idPuntoVenta, IdSucursal = idSucursal,
                Cantidad = 1m, Motivo = MotivoStock.Ajuste, IdEmpleado = idEmpleado, Observaciones = nota, CreadoEl = instante
            };
            db.MovimientosStock.AddRange(
                Movimiento(c.IdArticulo, c.Tenant.IdPuntoVenta, idSucursalPrincipal, "fila principal"),
                Movimiento(idOtroArticulo, c.Tenant.IdPuntoVenta, idSucursalPrincipal, "fila de otro artículo"),
                Movimiento(c.IdArticulo, idPuntoTokio, idSucursalTokio, "fila de Tokio"),
                Movimiento(c.IdArticulo, idPuntoDeBaja, idSucursalDeBaja, "fila de sucursal cerrada"));
            await db.SaveChangesAsync();
        }

        await SucursalDePrueba.DarDeBajaAsync(fixture, idSucursalDeBaja);

        var dia = await sesion.LeerAsync(
            RolConocido.Admin, "movimientos_de_stock", new { desde = "2026-03-10", hasta = "2026-03-10" });
        Assert.Contains("fila principal", dia, StringComparison.Ordinal);
        Assert.DoesNotContain("fila de Tokio", dia, StringComparison.Ordinal);
        // La sucursal dada de baja sigue en el libro, con la zona de la empresa y no con la que tenía.
        Assert.Contains("fila de sucursal cerrada", dia, StringComparison.Ordinal);
        Assert.DoesNotContain("Asia/Tokyo", dia, StringComparison.Ordinal);
        Assert.Contains("(sin sucursal)", dia, StringComparison.Ordinal);

        var siguiente = await sesion.LeerAsync(
            RolConocido.Admin, "movimientos_de_stock", new { desde = "2026-03-11", hasta = "2026-03-11" });
        Assert.Contains("fila de Tokio", siguiente, StringComparison.Ordinal);
        Assert.DoesNotContain("fila principal", siguiente, StringComparison.Ordinal);

        var porArticulo = await sesion.LeerAsync(RolConocido.Admin, "movimientos_de_stock", new { idArticulo = c.IdArticulo });
        Assert.Contains("fila principal", porArticulo, StringComparison.Ordinal);
        Assert.DoesNotContain("fila de otro artículo", porArticulo, StringComparison.Ordinal);

        var porPunto = await sesion.LeerAsync(
            RolConocido.Admin, "movimientos_de_stock", new { idPuntoVenta = c.Tenant.IdPuntoVenta });
        Assert.Contains("fila de otro artículo", porPunto, StringComparison.Ordinal);
        Assert.DoesNotContain("fila de Tokio", porPunto, StringComparison.Ordinal);

        foreach (var incompleto in new object[] { new { desde = "2026-03-10" }, new { hasta = "2026-03-10" } })
        {
            var sinPar = await sesion.LlamarAsync(RolConocido.Admin, "movimientos_de_stock", incompleto);
            Assert.True(sinPar.EsError);
            Assert.Contains("'desde' y 'hasta' van juntos.", sinPar.Texto, StringComparison.Ordinal);
        }

        await sesion.LeerAsync(RolConocido.Admin, "movimientos_de_stock", new { desde = "2025-01-01", hasta = "2026-01-02" });
        var amplio = await sesion.LlamarAsync(
            RolConocido.Admin, "movimientos_de_stock", new { desde = "2025-01-01", hasta = "2026-01-03" });
        Assert.True(amplio.EsError);
        Assert.Contains("366 días", amplio.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task CadaLecturaDeArticulosRespondeSegunElRol()
    {
        var c = await SembrarAsync("lecturas-matriz-articulos");
        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Ofertas.Add(new Oferta
            {
                IdTenant = c.Tenant.IdTenant, Nombre = "Oferta de la matriz", IdArticulo = c.IdArticulo, Porcentaje = 10m,
                CantidadMinima = 1m, Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            });
            db.Familias.Add(new Familia
            {
                IdTenant = c.Tenant.IdTenant, Nombre = "Familia de la matriz", Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        await using var sesion = await AbrirAsync(c);
        var detalle = new { idArticulo = c.IdArticulo };

        foreach (var rol in SesionDeLecturas.Roles)
        {
            var esVendedor = rol == RolConocido.Vendedor;
            var lista = await sesion.LeerAsync(rol, "listar_articulos", new { });
            var ficha = await sesion.LeerAsync(rol, "detalle_de_articulo", detalle);
            Assert.Contains("Yerba sembrada", lista, StringComparison.Ordinal);
            Assert.Contains("Yerba sembrada", ficha, StringComparison.Ordinal);
            Assert.Equal(!esVendedor, lista.Contains(CostoEnTexto, StringComparison.Ordinal));
            Assert.Equal(!esVendedor, ficha.Contains(CostoEnTexto, StringComparison.Ordinal));

            var grupos = await sesion.LeerAsync(rol, "catalogos", new { tipo = "grupos" });
            Assert.Equal(!esVendedor, grupos.Contains(MargenEnTexto, StringComparison.Ordinal));

            var ofertas = await sesion.LeerAsync(rol, "ofertas_y_combos", new { tipo = "ofertas" });
            Assert.Contains("Oferta de la matriz | artículo Yerba sembrada | 10% de descuento", ofertas, StringComparison.Ordinal);
            Assert.DoesNotContain(CostoEnTexto, ofertas, StringComparison.Ordinal);

            var familias = await sesion.LlamarAsync(rol, "familias", new { });
            Assert.Equal(rol != RolConocido.Admin, familias.EsError);
            Assert.Equal(rol == RolConocido.Admin, familias.Texto.Contains("Familia de la matriz", StringComparison.Ordinal));

            var stock = await sesion.LeerAsync(rol, "stock_de_articulo", detalle);
            Assert.Contains("| 17", stock, StringComparison.Ordinal);

            var movimientos = await sesion.LlamarAsync(rol, "movimientos_de_stock", new { });
            Assert.Equal(esVendedor, movimientos.EsError);
            Assert.Contains(
                esVendedor ? "Tu rol no puede ver" : "Movimientos de stock: 0 en total.", movimientos.Texto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task ListarArticulosNoMuestraLosDeOtroTenant()
    {
        var propio = await SembrarAsync("lecturas-listar-propio");
        var ajeno = await SembrarAsync("lecturas-listar-ajeno");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(ajeno.Tenant, "Área ajena");
        await apoyo.SembrarArticuloAsync(ajeno.Tenant, "Artículo del otro tenant", "AJENO1", area);
        await using var sesion = await AbrirAsync(propio);

        foreach (var vista in new[] { "catalogo", "grilla" })
        {
            var texto = await sesion.LeerAsync(RolConocido.Admin, "listar_articulos", new { vista });

            Assert.Contains("Artículos: 1 en total", texto, StringComparison.Ordinal);
            Assert.DoesNotContain("Artículo del otro tenant", texto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task LasReferenciasDadasDeBajaSeMuestranSinAsignar()
    {
        var c = await SembrarAsync("lecturas-referencias-de-baja");
        var apoyo = Apoyo;
        var idCategoria = await apoyo.SembrarCategoriaAsync(c.Tenant, "Categoría borrada");
        var idMarca = await apoyo.SembrarMarcaAsync(c.Tenant, "Marca borrada");
        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            await db.Articulos.Where(a => a.Id == c.IdArticulo).ExecuteUpdateAsync(a => a
                .SetProperty(x => x.IdCategoria, (int?)idCategoria).SetProperty(x => x.IdMarca, (int?)idMarca));
            await db.Areas.ExecuteUpdateAsync(a => a.SetProperty(x => x.DeletedAt, ahora));
            await db.Categorias.ExecuteUpdateAsync(a => a.SetProperty(x => x.DeletedAt, ahora));
            await db.Marcas.ExecuteUpdateAsync(a => a.SetProperty(x => x.DeletedAt, ahora));
            await db.Grupos.ExecuteUpdateAsync(a => a.SetProperty(x => x.DeletedAt, ahora));
        }

        await using var sesion = await AbrirAsync(c);

        var lista = await sesion.LeerAsync(RolConocido.Vendedor, "listar_articulos", new { });
        Assert.Contains("(sin área) | (sin categoría) | (sin marca)", lista, StringComparison.Ordinal);
        var ficha = await sesion.LeerAsync(RolConocido.Vendedor, "detalle_de_articulo", new { idArticulo = c.IdArticulo });
        Assert.Contains(
            "área (sin área) | grupo (sin grupo) | categoría (sin categoría) | marca (sin marca)", ficha,
            StringComparison.Ordinal);
    }

    [Fact]
    public async Task UnIdDeOtroTenantRespondeIgualQueUnoInexistenteEnCadaArgumento()
    {
        var propio = await SembrarAsync("lecturas-ids-propios");
        var ajeno = await SembrarAsync("lecturas-ids-ajenos");
        int idOferta, idCombo, idFamilia, idMarca;
        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(ajeno.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            var oferta = new Oferta
            {
                IdTenant = ajeno.Tenant.IdTenant, Nombre = "Oferta ajena", IdArticulo = ajeno.IdArticulo, Porcentaje = 10m,
                CantidadMinima = 1m, Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            };
            var combo = new Combo
            {
                IdTenant = ajeno.Tenant.IdTenant, Codigo = 1, Nombre = "Combo ajeno", Precio = 10m, CreatedAt = ahora,
                UpdatedAt = ahora
            };
            var familia = new Familia
            {
                IdTenant = ajeno.Tenant.IdTenant, Nombre = "Familia ajena", Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            };
            var marca = new Marca { IdTenant = ajeno.Tenant.IdTenant, Nombre = "Marca ajena", CreatedAt = ahora, UpdatedAt = ahora };
            db.AddRange(oferta, combo, familia, marca);
            await db.SaveChangesAsync();
            (idOferta, idCombo, idFamilia, idMarca) = (oferta.Id, combo.Id, familia.Id, marca.Id);
        }

        var idListaAjena = await Apoyo.IdDeLaListaGeneralAsync(ajeno.Tenant);
        var idListaPropia = await Apoyo.IdDeLaListaGeneralAsync(propio.Tenant);
        await using var sesion = await AbrirAsync(propio);
        var idArticulo = propio.IdArticulo;

        var casos = new (string Herramienta, int Ajeno, Func<int, object> Argumentos)[]
        {
            ("ofertas_y_combos", idOferta, id => new { tipo = "ofertas", id }),
            ("ofertas_y_combos", idCombo, id => new { tipo = "combos", id }),
            ("ofertas_y_combos", ajeno.IdArticulo, id => new { tipo = "ofertas", idArticulo = id }),
            ("familias", idFamilia, id => new { idFamilia = id }),
            ("catalogos", idMarca, id => new { tipo = "marcas", id }),
            ("stock_de_articulo", ajeno.Tenant.IdPuntoVenta, id => new { idArticulo, idPuntoVenta = id }),
            ("movimientos_de_stock", ajeno.Tenant.IdPuntoVenta, id => new { idPuntoVenta = id }),
            ("detalle_de_articulo", idListaAjena, id => new { idArticulo, secciones = new[] { "precios" }, idListaPrecio = id }),
            ("detalle_de_articulo", idListaAjena,
                id => new { idArticulo, secciones = new[] { "historial_de_precios" }, idListaPrecio = id }),
            ("detalle_de_articulo", ajeno.Tenant.IdPuntoVenta,
                id => new { idArticulo, secciones = new[] { "composicion" }, idPuntoVenta = id }),
            ("detalle_de_articulo", ajeno.Tenant.IdEmpresa,
                id => new { idArticulo, secciones = new[] { "sugerencia_de_precio" }, idEmpresa = id })
        };

        foreach (var (herramienta, idAjeno, argumentos) in casos)
        {
            await ComparacionDeIds.RespondeComoInexistenteAsync(sesion, herramienta, idAjeno, argumentos);
        }
    }

    private static TenantActualFijo DeTenant(ApoyoDeConsultasMcp.TenantDeVentas tenant) =>
        new(ModoDeAcceso.Tenant, tenant.IdTenant);

    [Fact]
    public async Task ListarArticulosConUnFiltroDeOtroTenantNoDevuelveFilas()
    {
        var propio = await SembrarAsync("lecturas-filtros-propios");
        var ajeno = await SembrarAsync("lecturas-filtros-ajenos");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(ajeno.Tenant, "Área del otro");
        var categoria = await apoyo.SembrarCategoriaAsync(ajeno.Tenant, "Categoría del otro");
        var marca = await apoyo.SembrarMarcaAsync(ajeno.Tenant, "Marca del otro");
        var proveedor = await apoyo.SembrarProveedorAsync(ajeno.Tenant, "Proveedor del otro");
        int familia;
        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(ajeno.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            var sembrada = new Familia
            {
                IdTenant = ajeno.Tenant.IdTenant, Nombre = "Familia del otro", Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            };
            db.Familias.Add(sembrada);
            await db.SaveChangesAsync();
            familia = sembrada.Id;
        }

        var listaAjena = await apoyo.IdDeLaListaGeneralAsync(ajeno.Tenant);
        var listaPropia = await apoyo.IdDeLaListaGeneralAsync(propio.Tenant);
        await using var sesion = await AbrirAsync(propio);

        foreach (var filtro in new object[]
        {
            new { idArea = area }, new { idCategoria = categoria }, new { idMarca = marca },
            new { vista = "grilla", idProveedor = proveedor }, new { vista = "grilla", idFamilia = familia }
        })
        {
            var texto = await sesion.LeerAsync(RolConocido.Admin, "listar_articulos", filtro);
            Assert.Contains("Artículos: 0 en total", texto, StringComparison.Ordinal);
            Assert.DoesNotContain("Yerba sembrada", texto, StringComparison.Ordinal);
        }

        foreach (var filtro in new object[]
        {
            new { vista = "grilla", conOfertaVigente = true, idPuntoVenta = ajeno.Tenant.IdPuntoVenta, idListaPrecio = listaPropia },
            new { vista = "grilla", conOfertaVigente = true, idPuntoVenta = propio.Tenant.IdPuntoVenta, idListaPrecio = listaAjena }
        })
        {
            var resultado = await sesion.LlamarAsync(RolConocido.Admin, "listar_articulos", filtro);
            Assert.DoesNotContain("Yerba sembrada", resultado.Texto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task ElProveedorFiltraSoloEnLaGrillaYElCatalogoLoRechaza()
    {
        var c = await SembrarAsync("lecturas-filtro-proveedor");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área de proveedores");
        var propio = await apoyo.SembrarProveedorAsync(c.Tenant, "Proveedor elegido");
        var otro = await apoyo.SembrarProveedorAsync(c.Tenant, "Proveedor descartado");
        await apoyo.SembrarArticuloAsync(c.Tenant, "Del elegido", "PRV1", area, idProveedor: propio);
        await apoyo.SembrarArticuloAsync(c.Tenant, "Del descartado", "PRV2", area, idProveedor: otro);
        await using var sesion = await AbrirAsync(c);

        var grilla = await sesion.LeerAsync(RolConocido.Admin, "listar_articulos", new { vista = "grilla", idProveedor = propio });
        Assert.Contains("Del elegido", grilla, StringComparison.Ordinal);
        Assert.DoesNotContain("Del descartado", grilla, StringComparison.Ordinal);

        var rechazo = await sesion.LlamarAsync(RolConocido.Admin, "listar_articulos", new { idProveedor = propio });
        Assert.True(rechazo.EsError, rechazo.Texto);
        Assert.Contains("vista=catalogo no admite: idProveedor.", rechazo.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task OfertasYCombosMuestranAlcanceListasPrioridadDiasYElArticuloDeLaOfertaLeidaPorId()
    {
        var c = await SembrarAsync("lecturas-ofertas-detalle");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área de ofertas");
        var idDeBaja = await apoyo.SembrarArticuloAsync(c.Tenant, "Artículo retirado", "OFB1", area);
        int idOferta, idOfertaDeBaja;
        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            Oferta Nueva(string nombre, int idArticulo) => new()
            {
                IdTenant = c.Tenant.IdTenant, Nombre = nombre, IdArticulo = idArticulo, Porcentaje = 10m, CantidadMinima = 1m,
                Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            };
            var oferta = Nueva("Oferta de fin de semana", c.IdArticulo);
            oferta.IdEmpresa = c.Tenant.IdEmpresa;
            oferta.DiasSemana = [6, 7];
            oferta.Prioridad = 4;
            oferta.DisponibleOnline = false;
            var retirada = Nueva("Oferta del retirado", idDeBaja);
            db.Ofertas.AddRange(oferta, retirada);
            db.Combos.Add(new Combo
            {
                IdTenant = c.Tenant.IdTenant, IdEmpresa = c.Tenant.IdEmpresa, Codigo = 1, Nombre = "Combo de la empresa",
                Precio = 10m, CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
            (idOferta, idOfertaDeBaja) = (oferta.Id, retirada.Id);
        }

        await apoyo.DarDeBajaArticuloAsync(c.Tenant, idDeBaja);
        await using var sesion = await AbrirAsync(c);
        var alcance = $"empresa id {c.Tenant.IdEmpresa}";

        var una = await sesion.LeerAsync(RolConocido.Vendedor, "ofertas_y_combos", new { tipo = "ofertas", id = idOferta });
        Assert.Contains("artículo Yerba sembrada", una, StringComparison.Ordinal);
        Assert.Contains("sábado, domingo", una, StringComparison.Ordinal);
        Assert.DoesNotContain("0 = domingo", una, StringComparison.Ordinal);
        Assert.Contains($"| 4 | no | {alcance} | todas", una, StringComparison.Ordinal);

        var retiradaLeida = await sesion.LeerAsync(
            RolConocido.Vendedor, "ofertas_y_combos", new { tipo = "ofertas", id = idOfertaDeBaja });
        Assert.Contains("artículo (sin artículo)", retiradaLeida, StringComparison.Ordinal);

        var lista = await sesion.LeerAsync(RolConocido.Vendedor, "ofertas_y_combos", new { tipo = "ofertas" });
        Assert.Contains($"| 4 | no | {alcance}", lista, StringComparison.Ordinal);
        Assert.DoesNotContain("todas", lista, StringComparison.Ordinal);
        Assert.Contains("solo se muestran al leer una por id", lista, StringComparison.Ordinal);

        var combos = await sesion.LeerAsync(RolConocido.Vendedor, "ofertas_y_combos", new { tipo = "combos" });
        Assert.Contains(alcance, combos, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LaFichaMuestraLasCaracteristicasYLosCostosAunSinCostoCargado()
    {
        var c = await SembrarAsync("lecturas-ficha-completa");
        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            var idTenant = c.Tenant.IdTenant;
            var producto = new Producto { IdTenant = idTenant, Nombre = "Producto sembrado", CreatedAt = ahora, UpdatedAt = ahora };
            var variante = new Variante { IdTenant = idTenant, Nombre = "Variante sembrada", CreatedAt = ahora, UpdatedAt = ahora };
            var presentacion = new Presentacion
            {
                IdTenant = idTenant, Nombre = "Paquete sembrado", CreatedAt = ahora, UpdatedAt = ahora
            };
            var unidad = new UnidadMedida
            {
                IdTenant = idTenant, Nombre = "Gramos sembrados", Abreviatura = "grs", CreatedAt = ahora, UpdatedAt = ahora
            };
            db.AddRange(producto, variante, presentacion, unidad);
            await db.SaveChangesAsync();
            var baseSembrada = new ArticuloBase
            {
                IdTenant = idTenant, IdProducto = producto.Id, IdVariante = variante.Id,
                CreatedAt = ahora, UpdatedAt = ahora
            };
            db.ArticulosBase.Add(baseSembrada);
            await db.SaveChangesAsync();
            await db.Articulos.Where(a => a.Id == c.IdArticulo).ExecuteUpdateAsync(a => a
                .SetProperty(x => x.IdArticuloBase, (int?)baseSembrada.Id)
                .SetProperty(x => x.IdProducto, (int?)producto.Id)
                .SetProperty(x => x.IdVariante, (int?)variante.Id)
                .SetProperty(x => x.IdPresentacion, (int?)presentacion.Id)
                .SetProperty(x => x.IdUnidadMedida, (int?)unidad.Id)
                .SetProperty(x => x.Tamano, (decimal?)500m)
                .SetProperty(x => x.UnidadVenta, UnidadVenta.Importe)
                .SetProperty(x => x.AcumulaEnVenta, false)
                .SetProperty(x => x.TeclaAtajo, (TeclaAtajo?)TeclaAtajo.F6)
                .SetProperty(x => x.CostoLista, (decimal?)null)
                .SetProperty(x => x.CostoNominal, (decimal?)null)
                .SetProperty(x => x.DescuentoProveedor, (decimal?)12.25m)
                .SetProperty(x => x.ImpuestoInterno, 33.75m));
        }

        await using var sesion = await AbrirAsync(c);
        var argumentos = new { idArticulo = c.IdArticulo };

        var admin = await sesion.LeerAsync(RolConocido.Admin, "detalle_de_articulo", argumentos);
        var supervisor = await sesion.LeerAsync(RolConocido.Supervisor, "detalle_de_articulo", argumentos);
        var vendedor = await sesion.LeerAsync(RolConocido.Vendedor, "detalle_de_articulo", argumentos);

        Assert.Contains("Artículo base: Producto sembrado", admin, StringComparison.Ordinal);
        Assert.DoesNotContain("Artículo base: Producto sembrado", vendedor, StringComparison.Ordinal);
        Assert.Contains("Artículo base: id ", vendedor, StringComparison.Ordinal);
        Assert.Contains(
            "producto Producto sembrado | variante Variante sembrada | presentación Paquete sembrado | tamaño 500",
            vendedor, StringComparison.Ordinal);
        Assert.Contains("grs", vendedor, StringComparison.Ordinal);
        Assert.Contains("Tecla de atajo: F6 | tiene imagen: no", vendedor, StringComparison.Ordinal);
        foreach (var texto in new[] { admin, supervisor })
        {
            Assert.Contains("33,75", texto, StringComparison.Ordinal);
            Assert.Contains("12,25%", texto, StringComparison.Ordinal);
        }

        Assert.DoesNotContain("impuesto interno", vendedor, StringComparison.Ordinal);
        Assert.DoesNotContain("descuento del proveedor", vendedor, StringComparison.Ordinal);
    }

    [Fact]
    public async Task CatalogosRechazaLosArgumentosQueElTipoNoUsa()
    {
        var c = await SembrarAsync("lecturas-catalogos-argumentos");
        await using var sesion = await AbrirAsync(c);

        foreach (var (argumentos, rechazado) in new (object, string)[]
        {
            (new { tipo = "condiciones_fiscales", id = 1 }, "id"),
            (new { tipo = "alicuotas_de_iva", incluirInactivos = true }, "incluirInactivos"),
            (new { tipo = "articulos_base", incluirInactivos = true }, "incluirInactivos"),
            (new { tipo = "areas", id = 1, incluirInactivos = false }, "incluirInactivos")
        })
        {
            var resultado = await sesion.LlamarAsync(RolConocido.Admin, "catalogos", argumentos);
            Assert.True(resultado.EsError, resultado.Texto);
            Assert.Contains($"no admite: {rechazado}.", resultado.Texto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task UnaPaginaDesbordanteSeRechazaYLaSegundaInformaElTotal()
    {
        var c = await SembrarAsync("lecturas-paginas");
        var apoyo = Apoyo;
        var area = await apoyo.SembrarAreaAsync(c.Tenant, "Área paginada");
        for (var i = 0; i < 119; i++)
        {
            await apoyo.SembrarArticuloAsync(c.Tenant, $"Paginado {i:000}", $"PAG{i:000}", area);
        }

        await using var sesion = await AbrirAsync(c);

        var segunda = await sesion.LeerAsync(RolConocido.Vendedor, "listar_articulos", new { pagina = 2 });
        Assert.Contains("Recortado: se muestran 50 de 120. Hay más páginas: pedí pagina=3.", segunda, StringComparison.Ordinal);
        var tercera = await sesion.LeerAsync(RolConocido.Vendedor, "listar_articulos", new { pagina = 3 });
        Assert.Contains("Recortado: se muestran 20 de 120. No hay más páginas.", tercera, StringComparison.Ordinal);

        foreach (var (herramienta, argumentos) in new (string, object)[]
        {
            ("listar_articulos", new { pagina = int.MaxValue }),
            ("buscar_clientes", new { pagina = int.MaxValue }),
            ("proveedor_info", new { idProveedor = 1, secciones = new[] { "cuenta_corriente" }, pagina = int.MaxValue }),
            ("organizacion", new { seccion = "usuarios", pagina = int.MaxValue })
        })
        {
            var resultado = await sesion.LlamarAsync(RolConocido.Admin, herramienta, argumentos);
            Assert.True(resultado.EsError, resultado.Texto);
            Assert.Contains("pagina no puede ser mayor que 10000.", resultado.Texto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task UnaTransferenciaMuestraLaFlechaSoloEnLaFilaDeOtraSucursal()
    {
        var c = await SembrarAsync("lecturas-transferencia");
        var apoyo = Apoyo;
        var idDestino = await apoyo.SembrarPuntoVentaAsync(c.Tenant, "Caja destino");
        await using var sesion = await AbrirAsync(c);
        var idEmpleado = sesion.IdUsuario(RolConocido.Admin);

        await using (var db = fixture.CrearContextoDeAplicacion(DeTenant(c.Tenant)))
        {
            var origen = await SucursalDePrueba.DeAsync(db, c.Tenant.IdPuntoVenta);
            var destino = await SucursalDePrueba.DeAsync(db, idDestino);
            MovimientoStock Fila(int idPuntoVenta, int idSucursal, decimal cantidad, string nota) => new()
            {
                IdTenant = c.Tenant.IdTenant, IdArticulo = c.IdArticulo, IdPuntoVenta = idPuntoVenta, IdSucursal = idSucursal,
                IdPuntoVentaDestino = idDestino, IdSucursalDestino = destino, Cantidad = cantidad,
                Motivo = MotivoStock.Transferencia, IdEmpleado = idEmpleado, Observaciones = nota,
                CreadoEl = DateTimeOffset.UtcNow
            };
            db.MovimientosStock.AddRange(
                Fila(c.Tenant.IdPuntoVenta, origen, -2m, "salida"), Fila(idDestino, destino, 2m, "entrada"));
            await db.SaveChangesAsync();
        }

        var texto = await sesion.LeerAsync(RolConocido.Admin, "movimientos_de_stock", new { tipo = "transferencia" });

        var filas = texto.Split('\n').Where(l => l.Contains("| transferencia |", StringComparison.Ordinal)).ToList();
        Assert.Contains("->", filas.Single(f => f.Contains("salida", StringComparison.Ordinal)), StringComparison.Ordinal);
        Assert.DoesNotContain("->", filas.Single(f => f.Contains("entrada", StringComparison.Ordinal)), StringComparison.Ordinal);
    }
}
