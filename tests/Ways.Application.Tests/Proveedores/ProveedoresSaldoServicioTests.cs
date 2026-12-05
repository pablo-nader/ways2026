using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Application.Organizacion;
using Ways.Application.Proveedores;
using Ways.Domain.Common;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Proveedores;

/// <summary>Filtro, orden y totales de saldo de <see cref="ServicioDeProveedores.ListarAsync"/> sobre InMemory.
/// Saldos por posición: -50 / 0 / 200 / 100 / -25 / 500 (el último está dado de baja lógica, no cuenta).</summary>
public class ProveedoresSaldoServicioTests
{
    private const int IdTenant = 7;
    private static readonly DateTimeOffset Ahora = new(2026, 8, 2, 12, 0, 0, TimeSpan.Zero);

    private sealed class RelojFijo : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ProveedoresSaldoServicioTests.Ahora;
    }

    private static WaysDbContext CrearContexto(string baseDeDatos, ITenantActual tenant) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(baseDeDatos).Options, tenant);

    private static async Task<(ServicioDeProveedores Servicio, List<int> Ids)> PrepararAsync(string baseDeDatos)
    {
        var ids = new List<int>();
        await using (var siembra = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            (string Razon, decimal Saldo, bool Baja)[] filas =
            [
                ("Alfa", -50m, false),
                ("Beta", 0m, false),
                ("Cima", 200m, false),
                ("Delta", 100m, false),
                ("Eco", -25m, false),
                ("Fox", 500m, true),
            ];

            foreach (var f in filas)
            {
                var proveedor = new Proveedor
                {
                    IdTenant = IdTenant, RazonSocial = f.Razon, Saldo = f.Saldo, IdCondicionFiscal = 1,
                    CreatedAt = Ahora, UpdatedAt = Ahora, DeletedAt = f.Baja ? Ahora : null
                };
                siembra.Proveedores.Add(proveedor);
                await siembra.SaveChangesAsync();
                ids.Add(proveedor.Id);
            }
        }

        var contexto = CrearContexto(baseDeDatos, new TenantActualFijo(ModoDeAcceso.Tenant, IdTenant));
        var servicio = new ServicioDeProveedores(
            contexto, new RelojFijo(), new GuardaDeReferencias(contexto, new InspectorDeUso(contexto)));

        return (servicio, ids);
    }

    private static List<int> Posiciones(List<int> ids, params int[] posiciones) => posiciones.Select(p => ids[p - 1]).ToList();

    [Theory]
    [InlineData("debo", "3,4")]
    [InlineData("a_favor", "1,5")]
    [InlineData("en_cero", "2")]
    public async Task ElFiltroDeSaldoSeparaLosQueSeDebenLosAFavorYLosEnCero(string saldo, string esperado)
    {
        var (servicio, ids) = await PrepararAsync($"proveedores-saldo-filtro-{saldo}");

        var pagina = await servicio.ListarAsync(filtros: new FiltrosDeProveedores(Saldo: saldo), orden: "saldo", direccion: "ascendente");

        var posiciones = esperado.Split(',').Select(int.Parse).ToArray();
        Assert.Equal(Posiciones(ids, posiciones).Order().ToList(), pagina.Items.Select(p => p.Id).Order().ToList());
        Assert.Equal(posiciones.Length, pagina.Total);
    }

    [Theory]
    [InlineData("ascendente", "1,5,2,4,3")]
    [InlineData("descendente", "3,4,2,5,1")]
    public async Task ElOrdenPorSaldoVaDeLosAFavorALosQueSeDeben(string direccion, string esperado)
    {
        var (servicio, ids) = await PrepararAsync($"proveedores-saldo-orden-{direccion}");

        var pagina = await servicio.ListarAsync(orden: "saldo", direccion: direccion);

        Assert.Equal(Posiciones(ids, esperado.Split(',').Select(int.Parse).ToArray()), pagina.Items.Select(p => p.Id).ToList());
        Assert.Equal([200m, 100m, 0m, -25m, -50m], pagina.Items.Select(p => p.Saldo).OrderDescending().ToList());
    }

    [Fact]
    public async Task LosTotalesCubrenTodasLasFilasFiltradasYNoSoloLaPagina()
    {
        var (servicio, _) = await PrepararAsync(nameof(LosTotalesCubrenTodasLasFilasFiltradasYNoSoloLaPagina));

        var primeraPagina = await servicio.ListarAsync(tamanio: 1, pagina: 1);

        Assert.Single(primeraPagina.Items);
        Assert.Equal(5, primeraPagina.Total);
        Assert.Equal(300m, primeraPagina.TotalDebo);
        Assert.Equal(75m, primeraPagina.TotalAFavor);
    }

    [Fact]
    public async Task LosTotalesExcluyenLosDadosDeBajaYLosIncluyenConIncluirEliminados()
    {
        var (servicio, _) = await PrepararAsync(nameof(LosTotalesExcluyenLosDadosDeBajaYLosIncluyenConIncluirEliminados));

        var vivos = await servicio.ListarAsync();
        var conBajas = await servicio.ListarAsync(incluirEliminados: true);

        Assert.Equal(300m, vivos.TotalDebo);
        Assert.Equal(800m, conBajas.TotalDebo);
        Assert.Equal(75m, conBajas.TotalAFavor);
        Assert.Equal(6, conBajas.Total);
    }

    [Fact]
    public async Task LosTotalesRespetanLosDemasFiltros()
    {
        var (servicio, _) = await PrepararAsync(nameof(LosTotalesRespetanLosDemasFiltros));

        var soloDebo = await servicio.ListarAsync(tamanio: 1, filtros: new FiltrosDeProveedores(Saldo: "debo"));
        var soloAFavor = await servicio.ListarAsync(filtros: new FiltrosDeProveedores(Saldo: "a_favor"));

        Assert.Equal(300m, soloDebo.TotalDebo);
        Assert.Equal(0m, soloDebo.TotalAFavor);
        Assert.Equal(0m, soloAFavor.TotalDebo);
        Assert.Equal(75m, soloAFavor.TotalAFavor);
    }

    [Fact]
    public async Task SinFilasLosTotalesSonCero()
    {
        var (servicio, _) = await PrepararAsync(nameof(SinFilasLosTotalesSonCero));

        var vacia = await servicio.ListarAsync(filtros: new FiltrosDeProveedores(MargenDesde: 999m));

        Assert.Equal(0, vacia.Total);
        Assert.Equal(0m, vacia.TotalDebo);
        Assert.Equal(0m, vacia.TotalAFavor);
    }

    [Fact]
    public async Task UnSaldoDesconocidoSeRechazaConCuatrocientos()
    {
        var (servicio, _) = await PrepararAsync(nameof(UnSaldoDesconocidoSeRechazaConCuatrocientos));

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.ListarAsync(filtros: new FiltrosDeProveedores(Saldo: "deudor")));

        Assert.Equal("saldo_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task ElListadoExponeElSaldoCacheadoDeCadaProveedor()
    {
        var (servicio, ids) = await PrepararAsync(nameof(ElListadoExponeElSaldoCacheadoDeCadaProveedor));

        var pagina = await servicio.ListarAsync();

        Assert.Equal(-50m, pagina.Items.Single(p => p.Id == ids[0]).Saldo);
        Assert.Equal(200m, pagina.Items.Single(p => p.Id == ids[2]).Saldo);
    }
}
