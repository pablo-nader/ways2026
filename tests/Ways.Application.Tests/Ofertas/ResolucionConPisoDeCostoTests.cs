using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Ofertas;
using Ways.Application.Precios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Precios;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Ofertas;

/// <summary>
/// La vista previa del carrito (<c>/resolver-con-combos</c>) trae el piso de venta por unidad de cada línea: costo del artículo
/// más el margen mínimo de la empresa (default 10 %). Sin costo no hay piso, y el costo nunca viaja. Sobre InMemory.
/// </summary>
public class ResolucionConPisoDeCostoTests
{
    private const int IdTenant = 1;
    private const int IdEmpresa = 1;
    private static readonly DateTimeOffset Ahora = new(2026, 8, 4, 12, 0, 0, TimeSpan.Zero);

    private sealed class RelojFijo : IRelojDelSistema
    {
        public DateTimeOffset Ahora => ResolucionConPisoDeCostoTests.Ahora;
    }

    private sealed class ContextoFijo : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => 999;
        public string NombreUsuario => "actor-de-prueba";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant => ResolucionConPisoDeCostoTests.IdTenant;
    }

    private static WaysDbContext CrearContexto(string nombreDeBase, ITenantActual tenantActual) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(nombreDeBase).Options, tenantActual);

    private static ServicioDeOfertas CrearServicio(string nombreDeBase)
    {
        var tenantActual = new TenantActualFijo(ModoDeAcceso.Tenant, IdTenant);

        return new ServicioDeOfertas(
            CrearContexto(nombreDeBase, tenantActual),
            new RelojFijo(),
            new ContextoFijo(),
            new ServicioDePrecios(CrearContexto(nombreDeBase, tenantActual), new RelojFijo(), new ContextoFijo()));
    }

    private static async Task<int> SembrarListaAsync(string nombreDeBase)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var lista = new ListaPrecio
        {
            IdTenant = IdTenant, Nombre = "General", EsDefault = true, Modo = ModoLista.Fija, CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.ListasPrecio.Add(lista);
        await siembra.SaveChangesAsync();
        return lista.Id;
    }

    private static async Task<int> SembrarArticuloAsync(string nombreDeBase, int idLista, decimal? costo)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var articulo = new Articulo
        {
            IdTenant = IdTenant, CodigoInterno = $"art-{Guid.NewGuid():N}", Nombre = "Pancho",
            IdArea = 1, IdAlicuotaIva = 1, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            Activo = true, CostoNominal = costo, CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.Articulos.Add(articulo);
        await siembra.SaveChangesAsync();

        siembra.Precios.Add(new Precio
        {
            IdTenant = IdTenant, IdArticulo = articulo.Id, IdListaPrecio = idLista, Monto = 3000m,
            VigenteDesde = Ahora.AddDays(-1), VigenteHasta = null, CreatedAt = Ahora, UpdatedAt = Ahora
        });
        await siembra.SaveChangesAsync();
        return articulo.Id;
    }

    private static async Task SembrarMargenAsync(string nombreDeBase, string valor)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        siembra.Parametros.Add(new Parametro
        {
            IdTenant = IdTenant, IdEmpresa = IdEmpresa, Clave = "margen_minimo_costo_porcentaje", Valor = valor,
            CreatedAt = Ahora, UpdatedAt = Ahora
        });
        await siembra.SaveChangesAsync();
    }

    private static async Task<int> SembrarPuntoDeVentaConMargenAsync(string nombreDeBase, string margenDelPuntoDeVenta)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var punto = new Ways.Domain.Organizacion.PuntoVenta
        {
            IdTenant = IdTenant, IdEmpresa = IdEmpresa, IdSucursal = 1, Nombre = "Caja 1", CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.PuntosVenta.Add(punto);
        await siembra.SaveChangesAsync();
        siembra.Parametros.Add(new Parametro
        {
            IdTenant = IdTenant, IdEmpresa = IdEmpresa, IdPuntoVenta = punto.Id, Clave = "margen_minimo_costo_porcentaje",
            Valor = margenDelPuntoDeVenta, CreatedAt = Ahora, UpdatedAt = Ahora
        });
        await siembra.SaveChangesAsync();
        return punto.Id;
    }

    private static SolicitudDeResolucion Pedido(int idLista, int idArticulo) =>
        new([new LineaDeResolucion(idArticulo, IdEmpresa, idLista, 1m)], null, AgregacionDeResolucion.Documento);

    [Fact]
    public async Task LaVistaPreviaTraeElPisoConElMargenPorDefecto()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idLista = await SembrarListaAsync(nombreDeBase);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idLista, costo: 2500m);

        var resolucion = await CrearServicio(nombreDeBase).ResolverConCombosAsync(Pedido(idLista, pancho));

        Assert.Equal(2750m, Assert.Single(resolucion.Lineas).PrecioMinimoUnitario);
    }

    [Fact]
    public async Task ElMargenDeLaEmpresaGanaAlDefault()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idLista = await SembrarListaAsync(nombreDeBase);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idLista, costo: 2500m);
        await SembrarMargenAsync(nombreDeBase, "20");

        var resolucion = await CrearServicio(nombreDeBase).ResolverConCombosAsync(Pedido(idLista, pancho));

        Assert.Equal(3000m, Assert.Single(resolucion.Lineas).PrecioMinimoUnitario);
    }

    [Fact]
    public async Task SinCostoLaLineaNoTienePiso()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idLista = await SembrarListaAsync(nombreDeBase);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idLista, costo: null);

        var resolucion = await CrearServicio(nombreDeBase).ResolverConCombosAsync(Pedido(idLista, pancho));

        Assert.Null(Assert.Single(resolucion.Lineas).PrecioMinimoUnitario);
    }

    [Fact]
    public async Task ConPuntoDeVentaYLineasSinEmpresaElMargenSeResuelveComoEnElCheckout()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idLista = await SembrarListaAsync(nombreDeBase);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idLista, costo: 2500m);
        await SembrarMargenAsync(nombreDeBase, "20");
        var idPunto = await SembrarPuntoDeVentaConMargenAsync(nombreDeBase, "40");

        var resolucion = await CrearServicio(nombreDeBase).ResolverConCombosAsync(new SolicitudDeResolucion(
            [new LineaDeResolucion(pancho, null, idLista, 1m)], null, AgregacionDeResolucion.Documento, idPunto));

        Assert.Equal(3500m, Assert.Single(resolucion.Lineas).PrecioMinimoUnitario);
    }

    [Fact]
    public async Task ConPuntoDeVentaSinFilaPropiaCaeAlMargenDeSuEmpresaAunSinEmpresaEnLasLineas()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idLista = await SembrarListaAsync(nombreDeBase);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idLista, costo: 2500m);
        await SembrarMargenAsync(nombreDeBase, "20");
        await using (var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma))
        {
            var otro = new Ways.Domain.Organizacion.PuntoVenta
            {
                IdTenant = IdTenant, IdEmpresa = IdEmpresa, IdSucursal = 1, Nombre = "Caja 2", CreatedAt = Ahora, UpdatedAt = Ahora
            };
            siembra.PuntosVenta.Add(otro);
            await siembra.SaveChangesAsync();
            var resolucion = await CrearServicio(nombreDeBase).ResolverConCombosAsync(new SolicitudDeResolucion(
                [new LineaDeResolucion(pancho, null, idLista, 1m)], null, AgregacionDeResolucion.Documento, otro.Id));

            Assert.Equal(3000m, Assert.Single(resolucion.Lineas).PrecioMinimoUnitario);
        }
    }
}
