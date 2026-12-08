using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Proveedores;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Proveedores;

/// <summary>
/// Pedidos y entregas de <see cref="ServicioDeProveedores"/> sobre InMemory: alta con y sin <c>pedidos</c>, el cuerpo
/// inválido sin dejar filas, la edición que omite <c>pedidos</c>, el DTO del listado y el filtro y el orden por día de
/// pedido. El reemplazo del conjunto en la edición abre transacción y <c>FOR UPDATE</c>, que InMemory no tiene: lo cubre
/// <c>ProveedoresPedidosEndpointsTests</c> contra Postgres, igual que la traducción a SQL del filtro y del orden.
/// </summary>
public class ProveedoresPedidosServicioTests
{
    private const int IdTenant = 7;

    // Miércoles 12 de agosto de 2026 a las 22:30 en Buenos Aires: jueves 13 a la 01:30 UTC y jueves 11:30 en Tokio.
    private static readonly DateTimeOffset MiercolesANoche = new(2026, 8, 13, 1, 30, 0, TimeSpan.Zero);

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private static WaysDbContext CrearContexto(string baseDeDatos, ITenantActual tenant) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(baseDeDatos).Options, tenant);

    private static ServicioDeProveedores CrearServicio(string baseDeDatos, DateTimeOffset? ahora = null) =>
        FabricaDeServicioDeProveedores.Crear(
            CrearContexto(baseDeDatos, new TenantActualFijo(ModoDeAcceso.Tenant, IdTenant)),
            new RelojFijo(ahora ?? MiercolesANoche),
            IdTenant);

    private static AltaProveedor Alta(string razonSocial, PedidosSolicitados? pedidos) =>
        new(razonSocial, null, null, 1, null, null, null, null, null, null, null, null, null, Pedidos: pedidos);

    private static PedidosSolicitados ConDias(params (int Pedido, int Entrega)[] dias) =>
        new(false, 1, [.. dias.Select(d => new DiaDePedido(d.Pedido, d.Entrega))]);

    private static PedidosSolicitados CualquierDia(int demora = 1) => new(true, demora, []);

    private static async Task<string> BaseConCondicionFiscalAsync()
    {
        var baseDeDatos = Guid.NewGuid().ToString();
        await using var siembra = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma);
        siembra.CondicionesFiscales.Add(new CondicionFiscal
        {
            Codigo = "CF", Nombre = "Consumidor Final", CreatedAt = MiercolesANoche, UpdatedAt = MiercolesANoche
        });
        await siembra.SaveChangesAsync();
        return baseDeDatos;
    }

    private static async Task<List<string>> NombresAsync(ServicioDeProveedores servicio, FiltrosDeProveedores? filtros = null,
        string? orden = null, string? direccion = null, int? idEmpresa = null) =>
        [.. (await servicio.ListarAsync(filtros: filtros, orden: orden, direccion: direccion, idEmpresa: idEmpresa))
            .Items.Select(p => p.RazonSocial)];

    [Fact]
    public async Task UnAltaSinPedidosQuedaConLosDefaultsYSinDias()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);

        var creado = await servicio.CrearAsync(Alta("Sin pedidos", null));

        Assert.True(creado.Pedidos.CualquierDia);
        Assert.Equal(1, creado.Pedidos.DemoraDias);
        Assert.Empty(creado.Pedidos.Dias!);

        await using var db = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma);
        Assert.Empty(db.ProveedoresDiasPedido.IgnoreQueryFilters());
    }

    [Fact]
    public async Task UnAltaConDiasLosPersisteConElTenantYLosDevuelveOrdenadosPorDiaDePedido()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);

        var creado = await servicio.CrearAsync(Alta("Con días", ConDias((5, 1), (1, 3), (3, 3))));
        var releido = await servicio.ObtenerAsync(creado.Id);

        Assert.False(releido.Pedidos.CualquierDia);
        Assert.Equal(
            [new DiaDePedido(1, 3), new DiaDePedido(3, 3), new DiaDePedido(5, 1)], releido.Pedidos.Dias);
        Assert.Equal(creado.Pedidos.Dias, releido.Pedidos.Dias);

        await using var db = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma);
        var filas = await db.ProveedoresDiasPedido.IgnoreQueryFilters().ToListAsync();
        Assert.Equal(3, filas.Count);
        Assert.All(filas, f => Assert.Equal((creado.Id, IdTenant), (f.IdProveedor, f.IdTenant)));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(3)]
    [InlineData(7)]
    public async Task UnAltaConCualquierDiaGuardaLaDemoraPedida(int demora)
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);

        var creado = await servicio.CrearAsync(Alta("Cualquier día", CualquierDia(demora)));

        var releido = await servicio.ObtenerAsync(creado.Id);
        Assert.True(releido.Pedidos.CualquierDia);
        Assert.Equal(demora, releido.Pedidos.DemoraDias);
        Assert.Empty(releido.Pedidos.Dias!);
    }

    [Theory]
    [InlineData("demora_entrega_invalida", true, 4, new int[0])]
    [InlineData("dias_pedido_no_corresponden", true, 1, new[] { 1, 2 })]
    [InlineData("dias_pedido_requeridos", false, 1, new int[0])]
    [InlineData("dia_invalido", false, 1, new[] { 0, 2 })]
    [InlineData("dia_invalido", false, 1, new[] { 1, 8 })]
    [InlineData("dia_pedido_repetido", false, 1, new[] { 1, 2, 3, 4, 1, 2 })]
    public async Task UnAltaConPedidosInvalidosSeRechazaYNoDejaNada(
        string codigoEsperado, bool cualquierDia, int demora, int[] paresPedidoEntrega)
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        var dias = paresPedidoEntrega.Chunk(2).Select(p => new DiaDePedido(p[0], p[1])).ToList();

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(Alta("Inválido", new PedidosSolicitados(cualquierDia, demora, dias))));

        Assert.Equal(codigoEsperado, error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
        await using var db = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma);
        Assert.Empty(db.Proveedores.IgnoreQueryFilters());
        Assert.Empty(db.ProveedoresDiasPedido.IgnoreQueryFilters());
    }

    [Fact]
    public async Task UnRenglonNuloEnLosDiasSeRechazaConDiaInvalido()
    {
        var servicio = CrearServicio(await BaseConCondicionFiscalAsync());

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(Alta("Nulo", new PedidosSolicitados(false, 1, [null]))));

        Assert.Equal("dia_invalido", error.Codigo);
    }

    [Fact]
    public async Task UnaDemoraOmitidaVale1YUnCeroExplicitoSeGuardaComoCero()
    {
        var servicio = CrearServicio(await BaseConCondicionFiscalAsync());

        var omitida = await servicio.CrearAsync(Alta("Omitida", new PedidosSolicitados(true, null, null)));
        var cero = await servicio.CrearAsync(Alta("Cero", new PedidosSolicitados(true, 0, null)));

        Assert.Equal(1, omitida.Pedidos.DemoraDias);
        Assert.Equal(0, cero.Pedidos.DemoraDias);
    }

    [Fact]
    public async Task UnaEdicionQueOmitePedidosCambiaLosDatosYDejaLosDiasComoEstaban()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        var creado = await servicio.CrearAsync(Alta("Original", ConDias((2, 4), (6, 6))));

        var editado = await servicio.ActualizarAsync(
            creado.Id,
            new EdicionProveedor("Renombrado", null, null, 1, null, null, null, null, null, null, null, null, null, null, true));

        Assert.Equal("Renombrado", editado.RazonSocial);
        Assert.False(editado.Pedidos.CualquierDia);
        Assert.Equal([new DiaDePedido(2, 4), new DiaDePedido(6, 6)], editado.Pedidos.Dias);
        Assert.Equal(editado.Pedidos.Dias, (await servicio.ObtenerAsync(creado.Id)).Pedidos.Dias);
    }

    private static async Task SembrarCatalogoAsync(ServicioDeProveedores servicio)
    {
        await servicio.CrearAsync(Alta("Alfa cualquier", CualquierDia(2)));
        await servicio.CrearAsync(Alta("Beta lu-mi", ConDias((1, 2), (3, 5))));
        await servicio.CrearAsync(Alta("Cima ma", ConDias((2, 4))));
        await servicio.CrearAsync(Alta("Delta mi", ConDias((3, 3))));
        await servicio.CrearAsync(Alta("Eco cualquier", CualquierDia(0)));
    }

    [Theory]
    [InlineData("1", "Alfa cualquier,Beta lu-mi,Eco cualquier")]
    [InlineData("2", "Alfa cualquier,Cima ma,Eco cualquier")]
    [InlineData("3", "Alfa cualquier,Beta lu-mi,Delta mi,Eco cualquier")]
    [InlineData("7", "Alfa cualquier,Eco cualquier")]
    public async Task ElFiltroDeDiaDejaLosDeCualquierDiaYLosQueTienenEseDiaDePedido(string dia, string esperado)
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);

        Assert.Equal(esperado.Split(','), await NombresAsync(servicio, new FiltrosDeProveedores(DiaPedido: dia)));
    }

    [Fact]
    public async Task ElDiaDeEntregaNoCuentaParaElFiltro()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);

        // Beta entrega el 2 y el 5, pero solo se le pide el 1 y el 3.
        Assert.DoesNotContain("Beta lu-mi", await NombresAsync(servicio, new FiltrosDeProveedores(DiaPedido: "5")));
    }

    [Fact]
    public async Task UnDiaDadoDeBajaNoHaceCoincidirAlProveedor()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);
        await using (var db = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            var dia = await db.ProveedoresDiasPedido.IgnoreQueryFilters().SingleAsync(d => d.DiaPedido == 2);
            dia.DeletedAt = MiercolesANoche;
            await db.SaveChangesAsync();
        }

        Assert.Equal(
            ["Alfa cualquier", "Eco cualquier"], await NombresAsync(servicio, new FiltrosDeProveedores(DiaPedido: "2")));
    }

    [Theory]
    [InlineData("0")]
    [InlineData("8")]
    [InlineData("lunes")]
    [InlineData("Hoy")]
    [InlineData("1,2")]
    public async Task UnDiaDePedidoInvalidoSeRechazaAunqueNoHayaFilas(string dia)
    {
        var servicio = CrearServicio(Guid.NewGuid().ToString());

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.ListarAsync(filtros: new FiltrosDeProveedores(DiaPedido: dia)));

        Assert.Equal("dia_pedido_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task HoySeResuelveEnLaZonaPorDefectoDeArgentinaYNoEnUtc()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);
        await servicio.CrearAsync(Alta("Fin jueves", ConDias((4, 4))));

        // En Buenos Aires es miércoles (3): coincide Delta mi y no Fin jueves, que sí coincidiría si se contara en UTC.
        Assert.Equal(
            ["Alfa cualquier", "Beta lu-mi", "Delta mi", "Eco cualquier"],
            await NombresAsync(servicio, new FiltrosDeProveedores(DiaPedido: "hoy")));
    }

    [Fact]
    public async Task HoySeResuelveEnLaZonaDeLaEmpresaCuandoSePideUna()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);
        await servicio.CrearAsync(Alta("Fin jueves", ConDias((4, 4))));
        await using (var db = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            db.Parametros.Add(new Parametro
            {
                IdTenant = IdTenant, IdEmpresa = 5, Clave = ParametroConocido.ZonaHoraria.Clave,
                Valor = "\"Asia/Tokyo\"", CreatedAt = MiercolesANoche, UpdatedAt = MiercolesANoche
            });
            await db.SaveChangesAsync();
        }

        // En Tokio ya es jueves (4).
        Assert.Equal(
            ["Alfa cualquier", "Eco cualquier", "Fin jueves"],
            await NombresAsync(servicio, new FiltrosDeProveedores(DiaPedido: "hoy"), idEmpresa: 5));
    }

    [Fact]
    public async Task ElOrdenPorPedidoVaPrimeroConLosDeCualquierDiaYDespuesPorElDiaMasTempranoConDesempatePorRazonSocial()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);
        await servicio.CrearAsync(Alta("Zeta mi", ConDias((3, 3), (7, 7))));

        // Cualquier día (Alfa, Eco); lunes (Beta); martes (Cima); miércoles (Delta, Zeta).
        Assert.Equal(
            ["Alfa cualquier", "Eco cualquier", "Beta lu-mi", "Cima ma", "Delta mi", "Zeta mi"],
            await NombresAsync(servicio, orden: "pedido", direccion: "ascendente"));
        Assert.Equal(
            ["Delta mi", "Zeta mi", "Cima ma", "Beta lu-mi", "Alfa cualquier", "Eco cualquier"],
            await NombresAsync(servicio, orden: "pedido", direccion: "descendente"));
    }

    [Fact]
    public async Task ElListadoTraeLosPedidosDeCadaProveedor()
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        await SembrarCatalogoAsync(servicio);

        var items = (await servicio.ListarAsync()).Items.ToDictionary(p => p.RazonSocial);

        Assert.True(items["Alfa cualquier"].Pedidos.CualquierDia);
        Assert.Equal(2, items["Alfa cualquier"].Pedidos.DemoraDias);
        Assert.Empty(items["Alfa cualquier"].Pedidos.Dias!);
        Assert.Equal(0, items["Eco cualquier"].Pedidos.DemoraDias);
        Assert.Equal([new DiaDePedido(1, 2), new DiaDePedido(3, 5)], items["Beta lu-mi"].Pedidos.Dias);
        Assert.Equal([new DiaDePedido(2, 4)], items["Cima ma"].Pedidos.Dias);
    }

    [Fact]
    public async Task UnaCompraPersonalConDiasFijosSeGuardaYSeDevuelve()
    {
        var servicio = CrearServicio(await BaseConCondicionFiscalAsync());

        var creado = await servicio.CrearAsync(Alta(
            "En persona", new PedidosSolicitados(false, null, [new DiaDePedido(3, 3), new DiaDePedido(5, 5)], true)));

        Assert.True(creado.Pedidos.SeCompraPersonalmente);
        Assert.Equal([new DiaDePedido(3, 3), new DiaDePedido(5, 5)], creado.Pedidos.Dias);
    }

    [Fact]
    public async Task UnaCompraPersonalDeCualquierDiaConDemoraOmitidaQuedaEnCero()
    {
        var servicio = CrearServicio(await BaseConCondicionFiscalAsync());

        var creado = await servicio.CrearAsync(Alta("Cualquiera", new PedidosSolicitados(true, null, null, true)));

        Assert.True(creado.Pedidos.SeCompraPersonalmente);
        Assert.Equal(0, creado.Pedidos.DemoraDias);
    }

    [Theory]
    [InlineData(false, 1, 3, 4)]
    [InlineData(true, 2, 0, 0)]
    public async Task UnaCompraPersonalConEntregaAparteSeRechazaYNoDejaNada(bool cualquierDia, int demora, int pedido, int entrega)
    {
        var baseDeDatos = await BaseConCondicionFiscalAsync();
        var servicio = CrearServicio(baseDeDatos);
        IReadOnlyList<DiaDePedido?> dias = cualquierDia ? [] : [new DiaDePedido(pedido, entrega)];

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(Alta("Rechazado", new PedidosSolicitados(cualquierDia, demora, dias, true))));

        Assert.Equal("entrega_en_compra_personal", error.Codigo);
        await using var db = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma);
        Assert.Empty(db.Proveedores.IgnoreQueryFilters());
    }

    [Fact]
    public async Task SinElTildeElProveedorNoSeCompraPersonalmente()
    {
        var servicio = CrearServicio(await BaseConCondicionFiscalAsync());

        var creado = await servicio.CrearAsync(Alta("Reparte", ConDias((2, 4))));
        var sinPedidos = await servicio.CrearAsync(Alta("Sin pedidos", null));

        Assert.False(creado.Pedidos.SeCompraPersonalmente);
        Assert.False(sinPedidos.Pedidos.SeCompraPersonalmente);
    }
}
