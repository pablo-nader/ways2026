using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Proveedores;
using Ways.Domain.Common;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Proveedores;

/// <summary>
/// <see cref="ServicioDeProveedores.ListarOpcionesDeCompraAsync"/> sobre InMemory: orden por la etiqueta mostrada, sin
/// tope de filas, tildes de percepción con la alícuota de la empresa resuelta y 404 de empresa. La baja lógica y el
/// alcance de tenant (filtros de EF/RLS) los cubre <c>ProveedoresOpcionesDeCompraEndpointsTests</c> contra Postgres.
/// </summary>
public class ProveedoresOpcionesDeCompraServicioTests
{
    private const int IdTenant = 7;
    private static readonly DateTimeOffset Ahora = new(2026, 12, 6, 12, 0, 0, TimeSpan.Zero);

    private sealed class RelojFijo : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ProveedoresOpcionesDeCompraServicioTests.Ahora;
    }

    private static WaysDbContext CrearContexto(string baseDeDatos, ITenantActual tenant) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(baseDeDatos).Options, tenant);

    private static Proveedor Proveedor(
        string razon, string? fantasia = null, string? cuit = "30-12345678-9", bool percibeIva = false,
        bool percibeIibb = false) =>
        new()
        {
            IdTenant = IdTenant, RazonSocial = razon, NombreFantasia = fantasia, Cuit = cuit, IdCondicionFiscal = 1,
            PercibeIva = percibeIva, PercibeIibb = percibeIibb, CreatedAt = Ahora, UpdatedAt = Ahora
        };

    private static async Task<(ServicioDeProveedores Servicio, int IdEmpresa)> PrepararAsync(
        string baseDeDatos, decimal? alicuotaIva, decimal? alicuotaIibb, params Proveedor[] proveedores)
    {
        int idEmpresa;
        await using (var siembra = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            var empresa = new Empresa
            {
                IdTenant = IdTenant, RazonSocial = "Empresa", AlicuotaPercepcionIva = alicuotaIva,
                AlicuotaPercepcionIibb = alicuotaIibb, CreatedAt = Ahora, UpdatedAt = Ahora
            };
            siembra.Empresas.Add(empresa);
            siembra.Proveedores.AddRange(proveedores);
            await siembra.SaveChangesAsync();
            idEmpresa = empresa.Id;
        }

        var contexto = CrearContexto(baseDeDatos, new TenantActualFijo(ModoDeAcceso.Tenant, IdTenant));
        return (FabricaDeServicioDeProveedores.Crear(contexto, new RelojFijo(), IdTenant), idEmpresa);
    }

    [Fact]
    public async Task OrdenaPorLaEtiquetaQueSeMuestraNoPorLaRazonSocial()
    {
        var (servicio, idEmpresa) = await PrepararAsync(
            nameof(OrdenaPorLaEtiquetaQueSeMuestraNoPorLaRazonSocial), null, null,
            Proveedor("Zeta Hnos SA", fantasia: "Almacén Central"),
            Proveedor("Beta SA"),
            Proveedor("Alfa SA", fantasia: "  Zorro  "));

        var respuesta = await servicio.ListarOpcionesDeCompraAsync(idEmpresa);

        Assert.Equal(["Almacén Central", "Beta SA", "Zorro"], respuesta.Items.Select(i => i.Etiqueta));
        Assert.Equal("Zeta Hnos SA", respuesta.Items[0].RazonSocial);
    }

    [Fact]
    public async Task NoTruncaA200Filas()
    {
        var proveedores = Enumerable.Range(1, 215).Select(n => Proveedor($"Proveedor {n:D3}")).ToArray();
        var (servicio, idEmpresa) = await PrepararAsync(nameof(NoTruncaA200Filas), null, null, proveedores);

        var respuesta = await servicio.ListarOpcionesDeCompraAsync(idEmpresa);

        Assert.Equal(215, respuesta.Items.Count);
        Assert.Equal("Proveedor 001", respuesta.Items[0].Etiqueta);
        Assert.Equal("Proveedor 215", respuesta.Items[^1].Etiqueta);
    }

    [Fact]
    public async Task LaAlicuotaPorDefectoSoloLaRecibeQuienTieneElTilde()
    {
        var (servicio, idEmpresa) = await PrepararAsync(
            nameof(LaAlicuotaPorDefectoSoloLaRecibeQuienTieneElTilde), 3m, 2.5m,
            Proveedor("Ambos", percibeIva: true, percibeIibb: true),
            Proveedor("Solo IVA", percibeIva: true),
            Proveedor("Solo IIBB", percibeIibb: true),
            Proveedor("Ninguno"));

        var respuesta = await servicio.ListarOpcionesDeCompraAsync(idEmpresa);
        var porEtiqueta = respuesta.Items.ToDictionary(i => i.Etiqueta);

        Assert.Equal(3m, respuesta.AlicuotaPercepcionIvaDeLaEmpresa);
        Assert.Equal(2.5m, respuesta.AlicuotaPercepcionIibbDeLaEmpresa);
        Assert.Equal((3m, 2.5m), (porEtiqueta["Ambos"].AlicuotaPercepcionIvaPorDefecto, porEtiqueta["Ambos"].AlicuotaPercepcionIibbPorDefecto));
        Assert.Equal((3m, (decimal?)null), (porEtiqueta["Solo IVA"].AlicuotaPercepcionIvaPorDefecto, porEtiqueta["Solo IVA"].AlicuotaPercepcionIibbPorDefecto));
        Assert.Equal(((decimal?)null, 2.5m), (porEtiqueta["Solo IIBB"].AlicuotaPercepcionIvaPorDefecto, porEtiqueta["Solo IIBB"].AlicuotaPercepcionIibbPorDefecto));
        Assert.Null(porEtiqueta["Ninguno"].AlicuotaPercepcionIvaPorDefecto);
        Assert.Null(porEtiqueta["Ninguno"].AlicuotaPercepcionIibbPorDefecto);
        Assert.True(porEtiqueta["Ambos"].PercibeIva && porEtiqueta["Ambos"].PercibeIibb);
        Assert.False(porEtiqueta["Ninguno"].PercibeIva || porEtiqueta["Ninguno"].PercibeIibb);
    }

    [Fact]
    public async Task UnaEmpresaSinAlicuotasDejaVaciasLasDeTodosLosProveedores()
    {
        var (servicio, idEmpresa) = await PrepararAsync(
            nameof(UnaEmpresaSinAlicuotasDejaVaciasLasDeTodosLosProveedores), null, null,
            Proveedor("Ambos", percibeIva: true, percibeIibb: true));

        var respuesta = await servicio.ListarOpcionesDeCompraAsync(idEmpresa);

        Assert.Null(respuesta.AlicuotaPercepcionIvaDeLaEmpresa);
        Assert.Null(respuesta.Items[0].AlicuotaPercepcionIvaPorDefecto);
        Assert.Null(respuesta.Items[0].AlicuotaPercepcionIibbPorDefecto);
    }

    [Fact]
    public async Task TieneDatosFiscalesSigueLaRegla()
    {
        var (servicio, idEmpresa) = await PrepararAsync(
            nameof(TieneDatosFiscalesSigueLaRegla), null, null,
            Proveedor("Completo"),
            Proveedor("Sin CUIT", cuit: null),
            Proveedor("CUIT corto", cuit: "123"));

        var respuesta = await servicio.ListarOpcionesDeCompraAsync(idEmpresa);
        var porEtiqueta = respuesta.Items.ToDictionary(i => i.Etiqueta, i => i.TieneDatosFiscales);

        Assert.True(porEtiqueta["Completo"]);
        Assert.False(porEtiqueta["Sin CUIT"]);
        Assert.False(porEtiqueta["CUIT corto"]);
    }

    [Fact]
    public async Task UnaEmpresaInexistenteEs404()
    {
        var (servicio, idEmpresa) = await PrepararAsync(nameof(UnaEmpresaInexistenteEs404), null, null);

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.ListarOpcionesDeCompraAsync(idEmpresa + 99));

        Assert.Equal(404, error.EstadoHttp);
    }
}
