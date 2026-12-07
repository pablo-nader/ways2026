using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Ofertas;
using Ways.Application.Precios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Combos;
using Ways.Domain.Common;
using Ways.Domain.Ofertas;
using Ways.Domain.Precios;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Ofertas;

/// <summary>
/// Una lista derivada aplica su porcentaje SOBRE las ofertas: estas se resuelven contra el precio de la lista base y el
/// resultado se lleva a la lista derivada (<c>round2(final × (1 + p/100))</c>). Pancho a 3000 en la base, lista derivada a
/// -10 % (2700) y la oferta "2 x 5000" (2500 la unidad): dos unidades cobran 4500. Sobre InMemory.
/// </summary>
public class ResolucionSobreListaDerivadaTests
{
    private const int IdTenant = 1;
    private const decimal PrecioBase = 3000m;
    private static readonly DateTimeOffset Ahora = new(2026, 8, 4, 12, 0, 0, TimeSpan.Zero);

    private sealed class RelojFijo : IRelojDelSistema
    {
        public DateTimeOffset Ahora => ResolucionSobreListaDerivadaTests.Ahora;
    }

    private sealed class ContextoFijo : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => 999;
        public string NombreUsuario => "actor-de-prueba";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant => ResolucionSobreListaDerivadaTests.IdTenant;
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

    private static async Task<(int Base, int Derivada)> SembrarListasAsync(string nombreDeBase, decimal porcentaje)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var baseFija = new ListaPrecio
        {
            IdTenant = IdTenant, Nombre = "General", EsDefault = true, Modo = ModoLista.Fija, CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.ListasPrecio.Add(baseFija);
        await siembra.SaveChangesAsync();

        var derivada = new ListaPrecio
        {
            IdTenant = IdTenant, Nombre = "Derivada", Modo = ModoLista.Derivada, IdListaBase = baseFija.Id,
            Porcentaje = porcentaje, CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.ListasPrecio.Add(derivada);
        await siembra.SaveChangesAsync();

        return (baseFija.Id, derivada.Id);
    }

    private static async Task<int> SembrarArticuloAsync(
        string nombreDeBase, int idListaBase, int? idFamilia = null, decimal precio = PrecioBase)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var articulo = new Articulo
        {
            IdTenant = IdTenant, CodigoInterno = $"art-{Guid.NewGuid():N}", Nombre = "Pancho",
            IdArea = 1, IdAlicuotaIva = 1, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            Activo = true, IdFamilia = idFamilia, CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.Articulos.Add(articulo);
        await siembra.SaveChangesAsync();

        siembra.Precios.Add(new Precio
        {
            IdTenant = IdTenant, IdArticulo = articulo.Id, IdListaPrecio = idListaBase, Monto = precio,
            VigenteDesde = Ahora.AddDays(-1), VigenteHasta = null, CreatedAt = Ahora, UpdatedAt = Ahora
        });
        await siembra.SaveChangesAsync();

        return articulo.Id;
    }

    private static async Task<int> SembrarOfertaAsync(
        string nombreDeBase, int? idArticulo = null, int? idFamilia = null, bool soloMultiplos = false,
        IReadOnlyList<int>? listas = null)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var oferta = new Oferta
        {
            IdTenant = IdTenant, Nombre = "2 x 5000", IdArticulo = idArticulo, IdFamilia = idFamilia,
            PrecioUnitario = 2500m, CantidadMinima = 2m, SoloMultiplos = soloMultiplos, Activo = true,
            CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.Ofertas.Add(oferta);
        await siembra.SaveChangesAsync();

        foreach (var idLista in listas ?? [])
        {
            siembra.OfertasListas.Add(new OfertaLista { IdOferta = oferta.Id, IdListaPrecio = idLista, IdTenant = IdTenant });
        }

        await siembra.SaveChangesAsync();

        return oferta.Id;
    }

    private static List<LineaDeResolucion> Lineas(int idLista, params (int IdArticulo, decimal Cantidad)[] lineas) =>
        [.. lineas.Select(l => new LineaDeResolucion(l.IdArticulo, null, idLista, l.Cantidad))];

    [Fact]
    public async Task LaOfertaSeResuelveContraLaBaseYLaListaDerivadaLeAplicaSuPorcentaje()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho);

        var resultado = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (pancho, 2m)), momento: null));

        Assert.Equal(2700m, resultado.PrecioOriginal);
        Assert.Equal(2250m, resultado.PrecioFinal);
        Assert.Equal(450m, resultado.DescuentoUnitario);
        Assert.Equal(450m, Assert.Single(resultado.Aplicadas).DescuentoUnitario);
        Assert.Equal(-10m, resultado.PorcentajeDeLista);
    }

    [Fact]
    public async Task SinOfertaLaListaDerivadaDaElPrecioDeSiempre()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho);

        var resultado = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (pancho, 1m)), momento: null));

        Assert.Equal((2700m, 2700m, 0m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
        Assert.Empty(resultado.Aplicadas);
    }

    [Fact]
    public async Task UnaListaFijaNoCambia()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, _) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho);

        var resultado = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idBase, (pancho, 2m)), momento: null));

        Assert.Equal((3000m, 2500m, 500m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
        Assert.Null(resultado.PorcentajeDeLista);
    }

    [Fact]
    public async Task UnRecargoDeLaListaTambienSeAplicaSobreLaOferta()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, 10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho);

        var resultado = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (pancho, 2m)), momento: null));

        Assert.Equal((3300m, 2750m, 550m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
    }

    [Fact]
    public async Task LaOfertaDeUnaListaApuntaALaListaPropiaDeLaLineaNoALaBase()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho, listas: [idBase]);

        var soloDeLaBase = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (pancho, 2m)), momento: null));
        Assert.Empty(soloDeLaBase.Aplicadas);

        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho, listas: [idDerivada]);

        var deLaDerivada = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (pancho, 2m)), momento: null));
        Assert.Equal(450m, deLaDerivada.DescuentoUnitario);
    }

    [Fact]
    public async Task LaOfertaSoloMultiplosDaElDescuentoDeLineaEscaladoPorLaLista()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho, soloMultiplos: true);

        var resultado = Assert.Single(await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (pancho, 2m)), momento: null));

        Assert.Equal(900m, resultado.DescuentoDeLinea);
        Assert.Equal(2700m, resultado.PrecioOriginal);
    }

    [Fact]
    public async Task LaOfertaDeFamiliaSoloMultiplosRepartidaEntreLineasTambienDa4500()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var a = await SembrarArticuloAsync(nombreDeBase, idBase, idFamilia: 7);
        var b = await SembrarArticuloAsync(nombreDeBase, idBase, idFamilia: 7);
        await SembrarOfertaAsync(nombreDeBase, idFamilia: 7, soloMultiplos: true);

        var resultado = await CrearServicio(nombreDeBase).ResolverDocumentoAsync(
            Lineas(idDerivada, (a, 1m), (b, 1m)), momento: null);

        Assert.Equal([450m, 450m], resultado.Select(r => r.DescuentoDeLinea));
    }

    [Fact]
    public async Task LaCurvaDeLaInstantaneaTrabajaSobreLaBaseYLlevaCadaEscalonALaListaDerivada()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        await SembrarOfertaAsync(nombreDeBase, idArticulo: pancho);

        var resolucion = Assert.Single(await CrearServicio(nombreDeBase).ResolverConEscalonesAsync(
            Lineas(idDerivada, (pancho, 1m)), momento: null));

        Assert.Equal((2700m, 2700m), (resolucion.Resultado.PrecioOriginal, resolucion.Resultado.PrecioFinal));
        var escalon = Assert.Single(resolucion.Escalones);
        Assert.Equal(2m, escalon.CantidadDesde);
        Assert.Equal((2250m, 450m), (escalon.PrecioFinal, escalon.DescuentoUnitario));
    }

    [Fact]
    public async Task ElComboCobraSuPrecioConElPorcentajeDeLaListaDerivada()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var (idBase, idDerivada) = await SembrarListasAsync(nombreDeBase, -10m);
        var pancho = await SembrarArticuloAsync(nombreDeBase, idBase);
        var coca = await SembrarArticuloAsync(nombreDeBase, idBase, precio: 2500m);
        await using (var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma))
        {
            var combo = new Combo { IdTenant = IdTenant, Codigo = 1, Nombre = "Pancho + Coca", Precio = 5000m };
            siembra.Combos.Add(combo);
            await siembra.SaveChangesAsync();
            siembra.CombosComponentes.AddRange(
                new ComboComponente { IdTenant = IdTenant, IdCombo = combo.Id, IdArticulo = pancho, Cantidad = 1m },
                new ComboComponente { IdTenant = IdTenant, IdCombo = combo.Id, IdArticulo = coca, Cantidad = 1m });
            await siembra.SaveChangesAsync();
        }

        var resolucion = await CrearServicio(nombreDeBase).ResolverConCombosAsync(
            new SolicitudDeResolucion(Lineas(idDerivada, (pancho, 1m), (coca, 1m)), null, AgregacionDeResolucion.Documento));

        var combosAplicados = Assert.Single(resolucion.Combos);
        Assert.Equal(450m, combosAplicados.Ahorro);
        Assert.Equal([245m, 205m], resolucion.Lineas.Select(l => l.Combo!.Ahorro));
    }
}
