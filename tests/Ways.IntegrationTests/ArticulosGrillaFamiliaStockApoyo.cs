using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Precios;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// Siembra compartida de las pruebas de familia, stock y export de la grilla de artículos. Escenario de cinco
/// artículos (nombre = posición), con costo, precio y proveedor distintos por fila para que ningún intercambio de
/// celdas pase inadvertido:
/// <code>
/// pos familia              stock (suc1 / suc2)  total  costo precio proveedor
///  1  Lácteos              5 / 3                   8     10    100    PA
///  2  Bebidas              -2 / -                 -2     20    200    PB
///  3  (ninguna)            sin filas               0      -    300    -
///  4  Zeta (dada de baja)  4 / -4                  0     40    400    PA
///  5  Lácteos              1 / -                   1     50    500    -
/// </code>
/// </summary>
internal sealed class ArticulosGrillaFamiliaStockApoyo(WaysApiFixture fixture)
{
    public const string PasswordRoot = "root";
    public const string MailRoot = "test@test.com";
    public const string PasswordSecundario = "una-contraseña-larga";

    private static readonly DateTimeOffset MomentoDePrecioFijo = new(2024, 1, 1, 0, 0, 0, TimeSpan.Zero);

    public sealed record Escenario(
        int IdTenant, int IdArea, int IdAlicuotaIva, int IdCondicionFiscalCf, int IdListaGeneral, int IdEmpresa,
        string MailAdmin, string PasswordAdmin);

    public sealed record Sembrado(
        Escenario E, int[] Ids, int IdLacteos, int IdBebidas, int IdFamiliaDeBaja);

    public async Task<Escenario> AprovisionarAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var area = new Area { IdTenant = resultado.IdTenant, Nombre = $"{nombre}-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        return new Escenario(
            resultado.IdTenant,
            area.Id,
            await db.AlicuotasIva.Select(a => a.Id).FirstAsync(),
            await db.CondicionesFiscales.Where(c => c.Codigo == "CF").Select(c => c.Id).SingleAsync(),
            await db.ListasPrecio.Where(l => l.IdTenant == resultado.IdTenant && l.EsDefault).Select(l => l.Id).SingleAsync(),
            await db.Empresas.Where(x => x.IdTenant == resultado.IdTenant).Select(x => x.Id).FirstAsync(),
            mailAdmin,
            resultado.PasswordTemporal);
    }

    public async Task<HttpClient> ClienteAsync(string mail, string password, WebApplicationFactory<Program>? factory = null)
    {
        var cliente = (factory ?? fixture).CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    public async Task<HttpClient> ClienteConRolAsync(Escenario e, string sufijo, RolConocido rol)
    {
        var mail = $"{sufijo.ToLowerInvariant()}-{e.IdTenant}@ways.test";
        var hasheador = new HasheadorPbkdf2();
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Usuarios.Add(new Usuario
            {
                IdTenant = e.IdTenant,
                NombreUsuario = rol.ToString().ToLowerInvariant(),
                Mail = mail,
                RolId = (int)rol,
                PasswordHash = hasheador.Hashear(PasswordSecundario),
                PasswordAlgoritmo = hasheador.Algoritmo,
                PasswordActualizadoEl = ahora,
                CreatedAt = ahora,
                UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        return await ClienteAsync(mail, PasswordSecundario);
    }

    public async Task<Sembrado> SembrarAsync(Escenario e)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var lacteos = new Familia { IdTenant = e.IdTenant, Nombre = "Lácteos", CreatedAt = ahora, UpdatedAt = ahora };
        var bebidas = new Familia { IdTenant = e.IdTenant, Nombre = "Bebidas", CreatedAt = ahora, UpdatedAt = ahora };
        var zeta = new Familia { IdTenant = e.IdTenant, Nombre = "Zeta", CreatedAt = ahora, UpdatedAt = ahora };
        var pa = new Proveedor { IdTenant = e.IdTenant, RazonSocial = "PA", IdCondicionFiscal = e.IdCondicionFiscalCf, CreatedAt = ahora, UpdatedAt = ahora };
        var pb = new Proveedor { IdTenant = e.IdTenant, RazonSocial = "PB", IdCondicionFiscal = e.IdCondicionFiscalCf, CreatedAt = ahora, UpdatedAt = ahora };
        var sucursal2 = new Sucursal { IdTenant = e.IdTenant, IdEmpresa = e.IdEmpresa, Nombre = "Sucursal 2", CreatedAt = ahora, UpdatedAt = ahora };
        db.Familias.AddRange(lacteos, bebidas, zeta);
        db.Proveedores.AddRange(pa, pb);
        db.Sucursales.Add(sucursal2);
        await db.SaveChangesAsync();

        var sucursal1 = await db.Sucursales.Where(s => s.IdTenant == e.IdTenant && s.Id != sucursal2.Id).Select(s => s.Id).FirstAsync();

        var ids = new[]
        {
            await SembrarArticuloAsync(e, "1", "K1", 10m, pa.Id, lacteos.Id, 100m),
            await SembrarArticuloAsync(e, "2", "K2", 20m, pb.Id, bebidas.Id, 200m),
            await SembrarArticuloAsync(e, "3", "K3", null, null, null, 300m),
            await SembrarArticuloAsync(e, "4", "K4", 40m, pa.Id, zeta.Id, 400m),
            await SembrarArticuloAsync(e, "5", "K5", 50m, null, lacteos.Id, 500m),
        };

        await SembrarStockAsync(e, ids[0], sucursal1, 5m);
        await SembrarStockAsync(e, ids[0], sucursal2.Id, 3m);
        await SembrarStockAsync(e, ids[1], sucursal1, -2m);
        await SembrarStockAsync(e, ids[3], sucursal1, 4m);
        await SembrarStockAsync(e, ids[3], sucursal2.Id, -4m);
        await SembrarStockAsync(e, ids[4], sucursal1, 1m);

        // Baja lógica real de una fila ya referenciada (dangling-fk-read-models, regla 5): el artículo conserva su FK.
        var familiaDeBaja = await db.Familias.SingleAsync(f => f.Id == zeta.Id);
        familiaDeBaja.DeletedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();

        return new Sembrado(e, ids, lacteos.Id, bebidas.Id, zeta.Id);
    }

    private async Task<int> SembrarArticuloAsync(
        Escenario e, string nombre, string codigo, decimal? costo, int? idProveedor, int? idFamilia, decimal precio)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var articulo = new Articulo
        {
            IdTenant = e.IdTenant, CodigoInterno = codigo, Nombre = nombre, IdArea = e.IdArea, IdAlicuotaIva = e.IdAlicuotaIva,
            IdProveedorHabitual = idProveedor, IdFamilia = idFamilia, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            Activo = true, CostoNominal = costo, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        db.Precios.Add(new Precio
        {
            IdTenant = e.IdTenant, IdArticulo = articulo.Id, IdListaPrecio = e.IdListaGeneral, Monto = precio,
            VigenteDesde = MomentoDePrecioFijo, CreatedAt = MomentoDePrecioFijo, UpdatedAt = MomentoDePrecioFijo
        });
        await db.SaveChangesAsync();
        return articulo.Id;
    }

    private async Task SembrarStockAsync(Escenario e, int idArticulo, int idSucursal, decimal cantidad)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.Stock.Add(new Ways.Domain.Stock.Stock
        {
            IdTenant = e.IdTenant, IdArticulo = idArticulo, IdSucursal = idSucursal, Cantidad = cantidad
        });
        await db.SaveChangesAsync();
    }
}
