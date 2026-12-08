using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Proveedores;

/// <summary>Cómo arma <c>ListarAsync</c> el <c>EnUso</c> de cada fila. Que la consulta en lote coincida con la baja lo
/// prueba <c>ProveedoresEnUsoEndpointTests</c> contra Postgres.</summary>
public class ProveedoresEnUsoServicioTests
{
    private const int IdTenant = 7;
    private static readonly DateTimeOffset Ahora = new(2026, 8, 2, 12, 0, 0, TimeSpan.Zero);

    private sealed class RelojFijo : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ProveedoresEnUsoServicioTests.Ahora;
    }

    private sealed class UsoQueAnota(string razonEnUso) : IUsoEnLote
    {
        public List<(int Cantidad, string Excluidas)> Pedidos { get; } = [];

        public Task<IReadOnlySet<T>> ReferenciadasAsync<T>(
            IReadOnlyList<T> entidades, IReadOnlySet<string>? tablasQueNoBloquean = null, CancellationToken ct = default)
            where T : class
        {
            Pedidos.Add((entidades.Count, string.Join(",", tablasQueNoBloquean ?? new HashSet<string>())));

            return Task.FromResult<IReadOnlySet<T>>(
                entidades.Where(e => (e as Proveedor)!.RazonSocial == razonEnUso).ToHashSet());
        }
    }

    private static WaysDbContext CrearContexto(string baseDeDatos, ITenantActual tenant) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(baseDeDatos).Options, tenant);

    [Fact]
    public async Task CadaFilaLlevaSuEnUsoConUnaSolaConsultaPorPaginaYSinContarLosDiasDePedido()
    {
        const string baseDeDatos = "proveedores-en-uso";
        await using (var siembra = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            foreach (var razon in new[] { "Alfa", "Beta", "Cima" })
            {
                siembra.Proveedores.Add(new Proveedor
                {
                    IdTenant = IdTenant, RazonSocial = razon, IdCondicionFiscal = 1, CreatedAt = Ahora, UpdatedAt = Ahora
                });
            }

            await siembra.SaveChangesAsync();
        }

        var uso = new UsoQueAnota("Beta");
        var contexto = CrearContexto(baseDeDatos, new TenantActualFijo(ModoDeAcceso.Tenant, IdTenant));
        var servicio = FabricaDeServicioDeProveedores.Crear(contexto, new RelojFijo(), IdTenant, uso);

        var pagina = await servicio.ListarAsync();

        Assert.Equal(
            [("Alfa", false), ("Beta", true), ("Cima", false)],
            pagina.Items.Select(p => (p.RazonSocial, p.EnUso)));
        Assert.Equal([(3, "proveedores_dias_pedido,proveedores_dias_sin_pedido")], uso.Pedidos);
    }
}
