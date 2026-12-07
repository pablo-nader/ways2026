using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Application.Organizacion;
using Ways.Application.Parametros;
using Ways.Application.Proveedores;
using Ways.Application.Stock;
using Ways.Application.Usuarios;
using Ways.Domain.Catalogos;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDePadrones;

namespace Ways.IntegrationTests;

/// <summary>
/// Pedidos y entregas de proveedores (<c>proveedores_dias_pedido</c> y las dos columnas de <c>proveedores</c>) contra
/// Postgres real: alta y edición por HTTP, el reemplazo atómico del conjunto, el 404 antes que el cuerpo, el filtro y el
/// orden por día de pedido traducidos a SQL, "hoy" en la zona de la empresa con un reloj fijo, las ediciones simultáneas,
/// el aislamiento por tenant bajo <c>ways_app</c> y los respaldos de esquema con su SQLSTATE.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ProveedoresPedidosEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Ruta = "/api/proveedores";

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private sealed class RelojReal : IRelojDelSistema
    {
        public DateTimeOffset Ahora => DateTimeOffset.UtcNow;
    }

    private sealed class ContextoFijo(int idTenant) : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => 1;
        public string NombreUsuario => "contexto-fijo";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant => idTenant;
    }

    private static PedidosSolicitados ConDias(params (int Pedido, int Entrega)[] dias) =>
        new(false, 1, [.. dias.Select(d => new DiaDePedido(d.Pedido, d.Entrega))]);

    private static PedidosSolicitados CualquierDia(int demora = 1) => new(true, demora, []);

    private static AltaProveedor Alta(Escenario e, string razonSocial, PedidosSolicitados? pedidos = null) =>
        new(razonSocial, null, null, e.IdCondicionFiscalCf, null, null, null, null, null, null, null, null, null, Pedidos: pedidos);

    private static EdicionProveedor Edicion(Escenario e, string razonSocial, PedidosSolicitados? pedidos) =>
        new(razonSocial, null, null, e.IdCondicionFiscalCf, null, null, null, null, null, null, null, null, null, null, true,
            Pedidos: pedidos);

    private static async Task<ProveedorListado> CrearAsync(
        HttpClient admin, Escenario e, string razonSocial, PedidosSolicitados? pedidos = null)
    {
        var respuesta = await admin.PostAsJsonAsync(Ruta, Alta(e, razonSocial, pedidos));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        return (await respuesta.Content.ReadFromJsonAsync<ProveedorListado>())!;
    }

    private static async Task<ProveedorListado> LeerAsync(HttpClient admin, int id) =>
        (await admin.GetFromJsonAsync<ProveedorListado>($"{Ruta}/{id}"))!;

    private async Task<List<ProveedorDiaPedido>> FilasAsync(int idProveedor)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.ProveedoresDiasPedido.IgnoreQueryFilters()
            .Where(d => d.IdProveedor == idProveedor).OrderBy(d => d.Id).ToListAsync();
    }

    private static string DiasComoTexto(PedidosDeProveedor pedidos) =>
        string.Join(" ", (pedidos.Dias ?? []).Select(d => $"{d.DiaPedido}>{d.DiaEntrega}"));

    private static string DiasComoTexto(PedidosSolicitados pedidos) =>
        string.Join(" ", (pedidos.Dias ?? []).Select(d => $"{d!.DiaPedido}>{d.DiaEntrega}"));

    // ---- alta -------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task UnAltaSinPedidosQuedaConLosDefaultsYUnaConDiasLosDevuelveYLosPersiste()
    {
        var e = await AprovisionarAsync(nameof(UnAltaSinPedidosQuedaConLosDefaultsYUnaConDiasLosDevuelveYLosPersiste), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var sin = await CrearAsync(admin, e, "Sin pedidos");
        var con = await CrearAsync(admin, e, "Con pedidos", ConDias((3, 4), (1, 2)));

        Assert.True(sin.Pedidos.CualquierDia);
        Assert.Equal(1, sin.Pedidos.DemoraDias);
        Assert.Empty(sin.Pedidos.Dias!);
        Assert.Empty(await FilasAsync(sin.Id));

        Assert.False(con.Pedidos.CualquierDia);
        Assert.Equal("1>2 3>4", DiasComoTexto(con.Pedidos));
        Assert.Equal("1>2 3>4", DiasComoTexto((await LeerAsync(admin, con.Id)).Pedidos));
        Assert.All(await FilasAsync(con.Id), f => Assert.Equal(e.IdTenant, f.IdTenant));
    }

    [Theory]
    [InlineData("demora_entrega_invalida", true, 4, "")]
    [InlineData("dias_pedido_no_corresponden", true, 1, "1>2")]
    [InlineData("dias_pedido_requeridos", false, 1, "")]
    [InlineData("dia_invalido", false, 1, "9>2")]
    [InlineData("dia_pedido_repetido", false, 1, "1>2 3>4 1>2")]
    public async Task UnAltaConPedidosInvalidosSeRechazaConSuCodigoYNoCreaElProveedor(
        string codigo, bool cualquierDia, int demora, string dias)
    {
        var e = await AprovisionarAsync($"PedInv{codigo}{dias.Length}", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var renglones = dias.Length == 0
            ? []
            : dias.Split(' ').Select(p => p.Split('>')).Select(p => new DiaDePedido(int.Parse(p[0]), int.Parse(p[1]))).ToList();

        var respuesta = await admin.PostAsJsonAsync(Ruta, Alta(e, "Inválido", new PedidosSolicitados(cualquierDia, demora, renglones)));

        Assert.Equal(codigo, await CodigoDeRechazoAsync(respuesta));
        Assert.Equal(0, (await PedirAsync(admin, Ruta, string.Empty)).GetProperty("total").GetInt32());
    }

    // ---- edición ----------------------------------------------------------------------------------------------------

    /// <summary>Cláusula bajo prueba: <c>ReemplazarDiasAsync</c> toca lo mínimo. El día que sigue y cambia de entrega
    /// conserva su fila (misma id), el que sale queda dado de baja, el nuevo es una fila nueva, y el conjunto vuelve a
    /// poder tener un día que ya se dio de baja (el único es parcial sobre las filas vivas).</summary>
    [Fact]
    public async Task UnaEdicionConPedidosReemplazaElConjuntoDandoDeBajaLosQueSalenYReusandoLosQueSiguen()
    {
        var e = await AprovisionarAsync(nameof(UnaEdicionConPedidosReemplazaElConjuntoDandoDeBajaLosQueSalenYReusandoLosQueSiguen), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Original", ConDias((1, 2), (3, 4)));
        var antes = await FilasAsync(creado.Id);
        var idDelTres = antes.Single(f => f.DiaPedido == 3).Id;

        var respuesta = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Editado", ConDias((3, 4), (6, 6))));

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var editado = (await respuesta.Content.ReadFromJsonAsync<ProveedorListado>())!;
        Assert.Equal("Editado", editado.RazonSocial);
        Assert.Equal("3>4 6>6", DiasComoTexto(editado.Pedidos));
        Assert.Equal("3>4 6>6", DiasComoTexto((await LeerAsync(admin, creado.Id)).Pedidos));

        var filas = await FilasAsync(creado.Id);
        Assert.NotNull(filas.Single(f => f.DiaPedido == 1).DeletedAt);
        var tres = filas.Single(f => f.DiaPedido == 3);
        Assert.Equal((idDelTres, 4), (tres.Id, tres.DiaEntrega));
        Assert.Null(tres.DeletedAt);
        Assert.Null(filas.Single(f => f.DiaPedido == 6).DeletedAt);

        var vuelta = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Editado", ConDias((1, 1))));
        Assert.Equal(HttpStatusCode.OK, vuelta.StatusCode);
        Assert.Equal("1>1", DiasComoTexto((await LeerAsync(admin, creado.Id)).Pedidos));
        Assert.Equal(1, (await FilasAsync(creado.Id)).Count(f => f.DeletedAt is null));
    }

    /// <summary>Un día de pedido admite varias entregas: el diff es por par (pedido, entrega), así que pasar de
    /// miércoles→jueves a miércoles→jueves + miércoles→viernes conserva la fila existente, y pasar a solo
    /// miércoles→viernes da de baja la vieja y agrega la nueva sin chocar con el único parcial.</summary>
    [Fact]
    public async Task UnDiaDePedidoAdmiteVariasEntregasYLaEdicionHaceElDiffPorPar()
    {
        var e = await AprovisionarAsync(nameof(UnDiaDePedidoAdmiteVariasEntregasYLaEdicionHaceElDiffPorPar), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Varias entregas", ConDias((3, 4)));
        var idMiercolesJueves = (await FilasAsync(creado.Id)).Single().Id;

        var agrega = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Varias entregas", ConDias((3, 5), (3, 4))));

        Assert.Equal(HttpStatusCode.OK, agrega.StatusCode);
        Assert.Equal("3>4 3>5", DiasComoTexto((await LeerAsync(admin, creado.Id)).Pedidos));
        var filas = await FilasAsync(creado.Id);
        Assert.Equal(2, filas.Count(f => f.DeletedAt is null));
        Assert.Null(filas.Single(f => f.Id == idMiercolesJueves).DeletedAt);

        var reemplaza = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Varias entregas", ConDias((3, 5))));

        Assert.Equal(HttpStatusCode.OK, reemplaza.StatusCode);
        Assert.Equal("3>5", DiasComoTexto((await LeerAsync(admin, creado.Id)).Pedidos));
        var final = await FilasAsync(creado.Id);
        Assert.Single(final, f => f.DeletedAt is null);
        Assert.NotNull(final.Single(f => f.Id == idMiercolesJueves).DeletedAt);

        var vuelta = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Varias entregas", ConDias((3, 4), (3, 5))));
        Assert.Equal(HttpStatusCode.OK, vuelta.StatusCode);
        Assert.Equal("3>4 3>5", DiasComoTexto((await LeerAsync(admin, creado.Id)).Pedidos));
    }

    [Fact]
    public async Task PasarACualquierDiaDaDeBajaTodosLosDiasYGuardaLaDemoraPedida()
    {
        var e = await AprovisionarAsync(nameof(PasarACualquierDiaDaDeBajaTodosLosDiasYGuardaLaDemoraPedida), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Proveedor", ConDias((1, 2), (3, 4)));

        var respuesta = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Proveedor", CualquierDia(5)));

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var releido = await LeerAsync(admin, creado.Id);
        Assert.True(releido.Pedidos.CualquierDia);
        Assert.Equal(5, releido.Pedidos.DemoraDias);
        Assert.Empty(releido.Pedidos.Dias!);
        Assert.All(await FilasAsync(creado.Id), f => Assert.NotNull(f.DeletedAt));
    }

    [Fact]
    public async Task UnProveedorQueSeCompraPersonalmenteSeCreaSeEditaYSeDevuelveConElTilde()
    {
        var e = await AprovisionarAsync(nameof(UnProveedorQueSeCompraPersonalmenteSeCreaSeEditaYSeDevuelveConElTilde), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var creado = await CrearAsync(
            admin, e, "En persona", new PedidosSolicitados(false, null, [new DiaDePedido(3, 3), new DiaDePedido(5, 5)], true));

        Assert.True(creado.Pedidos.SeCompraPersonalmente);
        Assert.Equal("3>3 5>5", DiasComoTexto(creado.Pedidos));
        Assert.True((await LeerAsync(admin, creado.Id)).Pedidos.SeCompraPersonalmente);

        var aCualquierDia = await admin.PutAsJsonAsync(
            $"{Ruta}/{creado.Id}", Edicion(e, "En persona", new PedidosSolicitados(true, null, null, true)));
        Assert.Equal(HttpStatusCode.OK, aCualquierDia.StatusCode);
        var cualquiera = await LeerAsync(admin, creado.Id);
        Assert.True(cualquiera.Pedidos.SeCompraPersonalmente);
        Assert.True(cualquiera.Pedidos.CualquierDia);
        Assert.Equal(0, cualquiera.Pedidos.DemoraDias);

        var reparte = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "En persona", ConDias((3, 4))));
        Assert.Equal(HttpStatusCode.OK, reparte.StatusCode);
        Assert.False((await LeerAsync(admin, creado.Id)).Pedidos.SeCompraPersonalmente);

        var sinPedidos = await admin.PutAsJsonAsync(
            $"{Ruta}/{creado.Id}", Edicion(e, "En persona", new PedidosSolicitados(false, 1, [new DiaDePedido(2, 2)], true)));
        Assert.Equal(HttpStatusCode.OK, sinPedidos.StatusCode);
        var renombrado = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Renombrado", null));
        Assert.Equal(HttpStatusCode.OK, renombrado.StatusCode);
        Assert.True((await LeerAsync(admin, creado.Id)).Pedidos.SeCompraPersonalmente);
    }

    [Theory]
    [InlineData(false, 1, "3>4")]
    [InlineData(true, 2, "")]
    public async Task UnaCompraPersonalConEntregaAparteSeRechazaConSuCodigoEnElAltaYEnLaEdicionSinCambiarNada(
        bool cualquierDia, int demora, string dias)
    {
        var e = await AprovisionarAsync($"PedCompraPers{dias.Length}", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var renglones = dias.Length == 0
            ? []
            : dias.Split(' ').Select(p => p.Split('>')).Select(p => new DiaDePedido(int.Parse(p[0]), int.Parse(p[1]))).ToList();
        var pedidos = new PedidosSolicitados(cualquierDia, demora, renglones, true);

        var alta = await admin.PostAsJsonAsync(Ruta, Alta(e, "Rechazado", pedidos));
        Assert.Equal("entrega_en_compra_personal", await CodigoDeRechazoAsync(alta));
        Assert.Equal(0, (await PedirAsync(admin, Ruta, string.Empty)).GetProperty("total").GetInt32());

        var existente = await CrearAsync(admin, e, "Existente", ConDias((1, 2)));
        var edicion = await admin.PutAsJsonAsync($"{Ruta}/{existente.Id}", Edicion(e, "Existente", pedidos));
        Assert.Equal("entrega_en_compra_personal", await CodigoDeRechazoAsync(edicion));
        var releido = await LeerAsync(admin, existente.Id);
        Assert.False(releido.Pedidos.SeCompraPersonalmente);
        Assert.Equal("1>2", DiasComoTexto(releido.Pedidos));
    }

    [Fact]
    public async Task UnaEdicionQueOmitePedidosDejaElConjuntoComoEstaba()
    {
        var e = await AprovisionarAsync(nameof(UnaEdicionQueOmitePedidosDejaElConjuntoComoEstaba), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Original", ConDias((2, 3), (5, 6)));
        var antes = await FilasAsync(creado.Id);

        // Cuerpo sin la propiedad pedidos: no es lo mismo que pedidos nulo serializado por el cliente de .NET.
        var cuerpo = new StringContent(
            $$"""{"razonSocial":"Solo nombre","idCondicionFiscal":{{e.IdCondicionFiscalCf}},"activo":true}""",
            System.Text.Encoding.UTF8, "application/json");
        var respuesta = await admin.PutAsync($"{Ruta}/{creado.Id}", cuerpo);

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var releido = await LeerAsync(admin, creado.Id);
        Assert.Equal("Solo nombre", releido.RazonSocial);
        Assert.Equal("2>3 5>6", DiasComoTexto(releido.Pedidos));
        Assert.Equal(antes.Select(f => (f.Id, f.DeletedAt)), (await FilasAsync(creado.Id)).Select(f => (f.Id, f.DeletedAt)));
    }

    [Fact]
    public async Task UnaEdicionConPedidosInvalidosOConCuitInvalidoNoCambiaNadaDelProveedorNiDeSusDias()
    {
        var e = await AprovisionarAsync(nameof(UnaEdicionConPedidosInvalidosOConCuitInvalidoNoCambiaNadaDelProveedorNiDeSusDias), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Intacto", ConDias((2, 3)));

        var pedidosMalos = await admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Cambiado", ConDias((1, 2), (1, 2))));
        var cuitMalo = await admin.PutAsJsonAsync(
            $"{Ruta}/{creado.Id}", Edicion(e, "Cambiado", ConDias((4, 4))) with { Cuit = "30712345678" });

        Assert.Equal("dia_pedido_repetido", await CodigoDeRechazoAsync(pedidosMalos));
        Assert.Equal("cuit_invalido", await CodigoDeRechazoAsync(cuitMalo));
        var releido = await LeerAsync(admin, creado.Id);
        Assert.Equal("Intacto", releido.RazonSocial);
        Assert.Equal("2>3", DiasComoTexto(releido.Pedidos));
        Assert.Single(await FilasAsync(creado.Id));
    }

    /// <summary>update-404-first: un id que no existe (inexistente, dado de baja o de otro tenant) responde 404 aunque el
    /// cuerpo sea inválido, con y sin <c>pedidos</c> (cada forma recorre un camino distinto del servicio).</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task UnaEdicionDeUnIdQueNoExisteRespondeCuatrocientosCuatroAntesQueElCuerpo(bool conPedidos)
    {
        var e = await AprovisionarAsync($"Ped404{conPedidos}", fixture);
        var otro = await AprovisionarAsync($"Ped404Otro{conPedidos}", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        using var adminOtro = await ClienteAsync(otro.MailAdmin, otro.PasswordAdmin, fixture);
        var ajeno = await CrearAsync(adminOtro, otro, "De otro tenant");
        var dadoDeBaja = await CrearAsync(admin, e, "Dado de baja");
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"{Ruta}/{dadoDeBaja.Id}")).StatusCode);
        var cuerpoInvalido = Edicion(e, string.Empty, conPedidos ? ConDias((9, 9)) : null) with { Cuit = "1" };

        foreach (var id in new[] { int.MaxValue, dadoDeBaja.Id, ajeno.Id })
        {
            var respuesta = await admin.PutAsJsonAsync($"{Ruta}/{id}", cuerpoInvalido);

            Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
        }
    }

    /// <summary>Los días de pedido son parte del proveedor: su baja no responde 409 por ellos y los da de baja en la misma
    /// transacción, mientras que otra referencia viva (un código de proveedor) sigue bloqueándola.</summary>
    [Fact]
    public async Task LaBajaDeUnProveedorConDiasNoSeBloqueaPorEllosYLosDaDeBaja()
    {
        var e = await AprovisionarAsync(nameof(LaBajaDeUnProveedorConDiasNoSeBloqueaPorEllosYLosDaDeBaja), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Con días", ConDias((1, 2), (4, 5)));

        var baja = await admin.DeleteAsync($"{Ruta}/{creado.Id}");

        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);
        Assert.All(await FilasAsync(creado.Id), f => Assert.NotNull(f.DeletedAt));
        Assert.Equal(2, (await FilasAsync(creado.Id)).Count);
    }

    // ---- filtro y orden ---------------------------------------------------------------------------------------------

    /// <summary>Índices (en orden de alta): 0 Alfa cualquier día, 1 Beta lu>ma mi>vi, 2 Cima ma>ju, 3 Delta mi>mi,
    /// 4 Eco cualquier día (demora 0), 5 Fox lu>lu dado de baja lógica.</summary>
    private static async Task<int[]> SembrarCatalogoAsync(HttpClient admin, Escenario e)
    {
        var ids = new List<int>
        {
            (await CrearAsync(admin, e, "Alfa", CualquierDia(2))).Id,
            (await CrearAsync(admin, e, "Beta", ConDias((1, 2), (3, 5)))).Id,
            (await CrearAsync(admin, e, "Cima", ConDias((2, 4)))).Id,
            (await CrearAsync(admin, e, "Delta", ConDias((3, 3)))).Id,
            (await CrearAsync(admin, e, "Eco", CualquierDia(0))).Id,
        };
        var fox = await CrearAsync(admin, e, "Fox", ConDias((1, 1)));
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"{Ruta}/{fox.Id}")).StatusCode);
        ids.Add(fox.Id);

        return [.. ids];
    }

    /// <summary>Cláusula bajo prueba: <c>p.SePideCualquierDia || dias.Any(d => d.DiaPedido == dia)</c> traducida a SQL.</summary>
    [Theory]
    [InlineData("1", "0,1,4")]
    [InlineData("2", "0,2,4")]
    [InlineData("3", "0,1,3,4")]
    [InlineData("5", "0,4")]
    [InlineData("7", "0,4")]
    public async Task ElFiltroDeDiaDeUnoAlSieteDejaLosDeCualquierDiaYLosQueTienenEseDia(string dia, string esperado)
    {
        var e = await AprovisionarAsync($"PedFiltro{dia}", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarCatalogoAsync(admin, e);

        var pagina = await PedirAsync(admin, Ruta, $"diaPedido={dia}");

        Assert.Equal(PorIndice(ids, esperado).Order().ToList(), IdsDe(pagina).Order().ToList());
        Assert.Equal(esperado.Split(',').Length, pagina.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task ElFiltroDeDiaConviveConLosDemasFiltrosYConIncluirEliminados()
    {
        var e = await AprovisionarAsync(nameof(ElFiltroDeDiaConviveConLosDemasFiltrosYConIncluirEliminados), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarCatalogoAsync(admin, e);

        var conBusqueda = await PedirAsync(admin, Ruta, "diaPedido=3&busqueda=beta");
        var conEliminados = await PedirAsync(admin, Ruta, "diaPedido=1&incluirEliminados=true");

        Assert.Equal(PorIndice(ids, "1"), IdsDe(conBusqueda));
        // Fox (índice 5) está dado de baja y sus días con él: solo cuentan los días vivos, así que no coincide.
        Assert.Equal(PorIndice(ids, "0,1,4").Order().ToList(), IdsDe(conEliminados).Order().ToList());
    }

    [Theory]
    [InlineData("8")]
    [InlineData("0")]
    [InlineData("lunes")]
    [InlineData("HOY")]
    public async Task UnDiaDePedidoInvalidoSeRechazaConCuatrocientos(string dia)
    {
        var e = await AprovisionarAsync($"PedDiaInv{dia}", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var respuesta = await admin.GetAsync($"{Ruta}?diaPedido={dia}");

        Assert.Equal("dia_pedido_invalido", await CodigoDeRechazoAsync(respuesta));
    }

    /// <summary>Cláusula bajo prueba: la clave de orden <c>pedido</c> (cualquier día primero, después el día de pedido más
    /// temprano, desempate por razón social) traducida a SQL con la subconsulta <c>MIN</c>, recorriendo las páginas.</summary>
    [Theory]
    [InlineData("ascendente", "0,4,1,2,3")]
    [InlineData("descendente", "3,2,1,0,4")]
    public async Task ElOrdenPorPedidoAtraviesaLasPaginasEnSql(string direccion, string esperado)
    {
        var e = await AprovisionarAsync($"PedOrden{direccion}", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarCatalogoAsync(admin, e);

        var obtenido = await RecorrerAsync(admin, Ruta, $"orden=pedido&direccion={direccion}");

        Assert.Equal(PorIndice(ids, esperado), obtenido);
    }

    [Fact]
    public async Task ElListadoTraeLosPedidosDeCadaFilaYSoloLosDiasVivos()
    {
        var e = await AprovisionarAsync(nameof(ElListadoTraeLosPedidosDeCadaFilaYSoloLosDiasVivos), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarCatalogoAsync(admin, e);
        Assert.Equal(
            HttpStatusCode.OK,
            (await admin.PutAsJsonAsync($"{Ruta}/{ids[1]}", Edicion(e, "Beta", ConDias((3, 5))))).StatusCode);

        var pagina = await PedirAsync(admin, Ruta, "tamanio=50");
        var porId = pagina.GetProperty("items").EnumerateArray().ToDictionary(i => i.GetProperty("id").GetInt32());

        var beta = porId[ids[1]].GetProperty("pedidos");
        Assert.False(beta.GetProperty("cualquierDia").GetBoolean());
        Assert.Equal(1, beta.GetProperty("demoraDias").GetInt32());
        var dia = beta.GetProperty("dias").EnumerateArray().Single();
        Assert.Equal((3, 5), (dia.GetProperty("diaPedido").GetInt32(), dia.GetProperty("diaEntrega").GetInt32()));
        Assert.True(porId[ids[4]].GetProperty("pedidos").GetProperty("cualquierDia").GetBoolean());
        Assert.Equal(0, porId[ids[4]].GetProperty("pedidos").GetProperty("demoraDias").GetInt32());
        Assert.Empty(porId[ids[4]].GetProperty("pedidos").GetProperty("dias").EnumerateArray());
    }

    /// <summary>Con <c>incluirEliminados</c> se levanta la baja lógica de la consulta, pero los días dados de baja no
    /// cuentan ni para el filtro ni para el orden por pedido.</summary>
    [Fact]
    public async Task ConIncluirEliminadosElFiltroYElOrdenPorPedidoIgnoranLosDiasDadosDeBaja()
    {
        var e = await AprovisionarAsync(nameof(ConIncluirEliminadosElFiltroYElOrdenPorPedidoIgnoranLosDiasDadosDeBaja), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var reemplazado = await CrearAsync(admin, e, "Aaa reemplazado", ConDias((1, 2)));
        var otro = await CrearAsync(admin, e, "Bbb lunes", ConDias((1, 1)));
        Assert.Equal(
            HttpStatusCode.OK,
            (await admin.PutAsJsonAsync($"{Ruta}/{reemplazado.Id}", Edicion(e, "Aaa reemplazado", ConDias((2, 3))))).StatusCode);

        var filtrado = await PedirAsync(admin, Ruta, "diaPedido=1&incluirEliminados=true");
        var ordenado = await RecorrerAsync(admin, Ruta, "orden=pedido&direccion=ascendente&incluirEliminados=true");

        Assert.Equal([otro.Id], IdsDe(filtrado));
        Assert.Equal([otro.Id, reemplazado.Id], ordenado);
    }

    private static StringContent CuerpoDeAlta(Escenario e, string razonSocial, string pedidos) =>
        new(
            "{\"razonSocial\":\"" + razonSocial + "\",\"idCondicionFiscal\":" + e.IdCondicionFiscalCf +
            ",\"activo\":true,\"pedidos\":" + pedidos + "}",
            System.Text.Encoding.UTF8, "application/json");

    [Fact]
    public async Task UnaDemoraOmitidaVale1YUnCeroExplicitoSeGuardaComoCero()
    {
        var e = await AprovisionarAsync(nameof(UnaDemoraOmitidaVale1YUnCeroExplicitoSeGuardaComoCero), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var omitida = await admin.PostAsync(Ruta, CuerpoDeAlta(e, "Omitida", """{"cualquierDia":true}"""));
        var cero = await admin.PostAsync(Ruta, CuerpoDeAlta(e, "Cero", """{"cualquierDia":true,"demoraDias":0}"""));

        Assert.Equal(HttpStatusCode.Created, omitida.StatusCode);
        Assert.Equal(HttpStatusCode.Created, cero.StatusCode);
        var idOmitida = (await omitida.Content.ReadFromJsonAsync<ProveedorListado>())!.Id;
        var idCero = (await cero.Content.ReadFromJsonAsync<ProveedorListado>())!.Id;
        Assert.Equal(1, (await LeerAsync(admin, idOmitida)).Pedidos.DemoraDias);
        Assert.Equal(0, (await LeerAsync(admin, idCero)).Pedidos.DemoraDias);

        var edicion = CuerpoDeAlta(e, "Cero", """{"cualquierDia":true}""");
        Assert.Equal(HttpStatusCode.OK, (await admin.PutAsync($"{Ruta}/{idCero}", edicion)).StatusCode);
        Assert.Equal(1, (await LeerAsync(admin, idCero)).Pedidos.DemoraDias);
    }

    [Fact]
    public async Task UnRenglonNuloEnLosDiasSeRechazaConDiaInvalidoYNoConCincoCientos()
    {
        var e = await AprovisionarAsync(nameof(UnRenglonNuloEnLosDiasSeRechazaConDiaInvalidoYNoConCincoCientos), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var respuesta = await admin.PostAsync(Ruta, CuerpoDeAlta(e, "Nulo", """{"cualquierDia":false,"dias":[null]}"""));

        Assert.Equal("dia_invalido", await CodigoDeRechazoAsync(respuesta));
    }

    // ---- "hoy" en la zona de la empresa ----------------------------------------------------------------------------

    /// <summary>12 de agosto de 2026 a las 22:30 en Buenos Aires: es miércoles (3) allá y jueves (4) en UTC. Cláusula bajo
    /// prueba: <c>hoy</c> se cuenta en la zona de la empresa y no en UTC.</summary>
    private static readonly DateTimeOffset MiercolesANoche = new(2026, 8, 13, 1, 30, 0, TimeSpan.Zero);

    private WebApplicationFactory<Program> FabricaConReloj(DateTimeOffset ahora) =>
        fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(servicios => servicios.AddSingleton<IRelojDelSistema>(new RelojFijo(ahora))));

    private static async Task<HttpClient> LoguearAsync(WebApplicationFactory<Program> fabrica, Escenario e)
    {
        var cliente = fabrica.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(e.MailAdmin, e.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    [Fact]
    public async Task HoySeResuelveEnLaZonaPorDefectoYNoEnUtc()
    {
        var e = await AprovisionarAsync(nameof(HoySeResuelveEnLaZonaPorDefectoYNoEnUtc), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarCatalogoAsync(admin, e);
        var jueves = await CrearAsync(admin, e, "Zeta jueves", ConDias((4, 4)));
        using var fabrica = FabricaConReloj(MiercolesANoche);
        using var conReloj = await LoguearAsync(fabrica, e);

        var pagina = await PedirAsync(conReloj, Ruta, "diaPedido=hoy");

        // Miércoles: los de cualquier día y los que se piden el 3; Zeta jueves coincidiría si se contara en UTC.
        Assert.Equal(PorIndice(ids, "0,1,3,4").Order().ToList(), IdsDe(pagina).Order().ToList());
        Assert.DoesNotContain(jueves.Id, IdsDe(pagina));
    }

    [Fact]
    public async Task HoySeResuelveEnLaZonaHorariaConfiguradaEnLaEmpresaDelPuntoDeVenta()
    {
        var e = await AprovisionarAsync(nameof(HoySeResuelveEnLaZonaHorariaConfiguradaEnLaEmpresaDelPuntoDeVenta), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarCatalogoAsync(admin, e);
        var jueves = await CrearAsync(admin, e, "Zeta jueves", ConDias((4, 4)));
        int idEmpresa, idPuntoVenta;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idEmpresa = await db.Empresas.Where(x => x.IdTenant == e.IdTenant).Select(x => x.Id).FirstAsync();
            idPuntoVenta = await db.PuntosVenta.Where(x => x.IdTenant == e.IdTenant).Select(x => x.Id).FirstAsync();
            db.Parametros.Add(new Parametro
            {
                IdTenant = e.IdTenant, IdEmpresa = idEmpresa, Clave = ParametroConocido.ZonaHoraria.Clave,
                Valor = "\"Asia/Tokyo\"", CreatedAt = MiercolesANoche, UpdatedAt = MiercolesANoche
            });
            await db.SaveChangesAsync();
        }

        using var fabrica = FabricaConReloj(MiercolesANoche);
        using var conReloj = await LoguearAsync(fabrica, e);

        var porEmpresa = await PedirAsync(conReloj, Ruta, $"diaPedido=hoy&idEmpresa={idEmpresa}");
        var porPuntoDeVenta = await PedirAsync(conReloj, Ruta, $"diaPedido=hoy&idPuntoVenta={idPuntoVenta}");
        var sinAlcance = await PedirAsync(conReloj, Ruta, "diaPedido=hoy");

        // En Tokio ya es jueves (4); sin alcance rige la zona por defecto de Argentina (miércoles).
        var enTokio = PorIndice(ids, "0,4").Append(jueves.Id).Order().ToList();
        Assert.Equal(enTokio, IdsDe(porEmpresa).Order().ToList());
        Assert.Equal(enTokio, IdsDe(porPuntoDeVenta).Order().ToList());
        Assert.DoesNotContain(jueves.Id, IdsDe(sinAlcance));
    }

    [Fact]
    public async Task UnPuntoDeVentaQueNoExisteAlResolverHoyResponde404()
    {
        var e = await AprovisionarAsync(nameof(UnPuntoDeVentaQueNoExisteAlResolverHoyResponde404), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var respuesta = await admin.GetAsync($"{Ruta}?diaPedido=hoy&idPuntoVenta={int.MaxValue}");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    // ---- concurrencia y sin reintento -------------------------------------------------------------------------------

    /// <summary>Dos ediciones simultáneas del mismo proveedor con conjuntos distintos se serializan bajo el
    /// <c>FOR UPDATE</c> del proveedor: las dos responden 200 (nunca 409 ni 500 por el único parcial) y queda exactamente
    /// el conjunto de la edición que escribió última, completo, sin filas vivas mezcladas ni repetidas.</summary>
    [Fact]
    public async Task DosEdicionesSimultaneasDelMismoProveedorSeSerializanYQuedaUnConjuntoCoherente()
    {
        var e = await AprovisionarAsync(nameof(DosEdicionesSimultaneasDelMismoProveedorSeSerializanYQuedaUnConjuntoCoherente), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Disputado", ConDias((1, 1)));

        var conjuntoA = ConDias((2, 3), (4, 5), (6, 7));
        var conjuntoB = ConDias((2, 2), (5, 5));
        var respuestas = await Task.WhenAll(
            admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Disputado A", conjuntoA)),
            admin.PutAsJsonAsync($"{Ruta}/{creado.Id}", Edicion(e, "Disputado B", conjuntoB)));

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        var final = await LeerAsync(admin, creado.Id);
        var vivas = (await FilasAsync(creado.Id)).Where(f => f.DeletedAt is null).ToList();
        Assert.Equal(vivas.Count, vivas.Select(f => f.DiaPedido).Distinct().Count());
        Assert.Equal(
            final.RazonSocial == "Disputado A" ? DiasComoTexto(conjuntoA) : DiasComoTexto(conjuntoB),
            DiasComoTexto(final.Pedidos));
        Assert.Equal(
            DiasComoTexto(final.Pedidos),
            string.Join(" ", vivas.OrderBy(f => f.DiaPedido).Select(f => $"{f.DiaPedido}>{f.DiaEntrega}")));
    }

    private ServicioDeProveedores ServicioConReintentos(
        Escenario e, params Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor[] interceptores)
    {
        var db = fixture.CrearContextoDeAplicacionConReintentos(new TenantActualFijo(ModoDeAcceso.Tenant, e.IdTenant), interceptores);
        var reloj = new RelojReal();

        return new ServicioDeProveedores(
            db, reloj, new GuardaDeReferencias(db, new InspectorDeUso(db)),
            new ServicioDeParametros(db, reloj, new ServicioDeLotes(db, reloj, new ContextoFijo(e.IdTenant))),
            new GuardaDeReferencias(db, new InspectorDeUso(db)));
    }

    /// <summary>ef-retry-safe-writes, forma (b): la edición con pedidos no se reintenta ante un fallo transitorio. El
    /// interceptor rompe el primer <c>UPDATE proveedores</c> con 40001: el error llega, la escritura se intentó UNA vez y
    /// ni el proveedor ni sus días cambiaron. (Con la estrategia reintentable el segundo intento comitearía y
    /// <c>Intentos</c> sería 2.)</summary>
    [Fact]
    public async Task UnFalloTransitorioAlEditarConPedidosNoSeReintentaYNoDejaMediaEscritura()
    {
        var e = await AprovisionarAsync(nameof(UnFalloTransitorioAlEditarConPedidosNoSeReintentaYNoDejaMediaEscritura), fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var creado = await CrearAsync(admin, e, "Estable", ConDias((2, 3)));
        var interceptor = new InterceptorQueRompeLaPrimeraEscritura("proveedores", "40001", ClaseDeSentencia.Update);
        var servicio = ServicioConReintentos(e, interceptor);

        var error = await Assert.ThrowsAnyAsync<Exception>(
            () => servicio.ActualizarAsync(creado.Id, Edicion(e, "Nuevo", ConDias((5, 5)))));

        Assert.Equal("40001", ErrorDePostgres(error).SqlState);
        Assert.Equal(1, interceptor.Intentos);
        var releido = await LeerAsync(admin, creado.Id);
        Assert.Equal("Estable", releido.RazonSocial);
        Assert.Equal("2>3", DiasComoTexto(releido.Pedidos));
        Assert.Single(await FilasAsync(creado.Id));

        var editado = await servicio.ActualizarAsync(creado.Id, Edicion(e, "Nuevo", ConDias((5, 5))));

        Assert.Equal("5>5", DiasComoTexto(editado.Pedidos));
        Assert.Equal(2, (await FilasAsync(creado.Id)).Count);
    }

    private static PostgresException ErrorDePostgres(Exception error)
    {
        for (Exception? actual = error; actual is not null; actual = actual.InnerException)
        {
            if (actual is PostgresException postgres)
            {
                return postgres;
            }
        }

        throw new InvalidOperationException($"La excepción no envuelve ninguna PostgresException: {error}");
    }

    // ---- aislamiento por tenant (ways_app, RLS) ---------------------------------------------------------------------

    /// <summary>Cláusula bajo prueba: la política RLS de <c>proveedores_dias_pedido</c>, sobre la conexión <c>ways_app</c>
    /// (NOBYPASSRLS) con el tenant fijado a mano y sin ningún filtro de EF por delante.</summary>
    [Fact]
    public async Task LosDiasDeUnTenantNoSeVenNiSeEscribenDesdeOtroBajoWaysApp()
    {
        var a = await AprovisionarAsync(nameof(LosDiasDeUnTenantNoSeVenNiSeEscribenDesdeOtroBajoWaysApp) + "A", fixture);
        var b = await AprovisionarAsync(nameof(LosDiasDeUnTenantNoSeVenNiSeEscribenDesdeOtroBajoWaysApp) + "B", fixture);
        using var adminA = await ClienteAsync(a.MailAdmin, a.PasswordAdmin, fixture);
        var proveedorA = await CrearAsync(adminA, a, "De A", ConDias((1, 2), (3, 4)));

        await using var comoA = await fixture.AbrirConexionCrudaAsync("tenant", a.IdTenant);
        await using var comoB = await fixture.AbrirConexionCrudaAsync("tenant", b.IdTenant);

        Assert.Equal(2L, await EscalarAsync<long>(comoA, "SELECT count(*) FROM proveedores_dias_pedido WHERE id_proveedor = $1", proveedorA.Id));
        Assert.Equal(0L, await EscalarAsync<long>(comoB, "SELECT count(*) FROM proveedores_dias_pedido"));
        Assert.Equal(
            0L,
            await EscalarAsync<long>(
                comoB,
                "WITH borradas AS (DELETE FROM proveedores_dias_pedido WHERE id_proveedor = $1 RETURNING 1) SELECT count(*) FROM borradas",
                proveedorA.Id));
        Assert.Equal(2L, await EscalarAsync<long>(comoA, "SELECT count(*) FROM proveedores_dias_pedido WHERE id_proveedor = $1", proveedorA.Id));

        var intrusion = await Assert.ThrowsAsync<PostgresException>(() => EjecutarAsync(
            comoB,
            "INSERT INTO proveedores_dias_pedido (id_tenant, id_proveedor, dia_pedido, dia_entrega, created_at, updated_at) " +
            "VALUES ($1, $2, 5, 5, now(), now())",
            a.IdTenant, proveedorA.Id));
        Assert.Equal("42501", intrusion.SqlState);
    }

    // ---- respaldos de esquema ---------------------------------------------------------------------------------------

    private async Task<int> SembrarProveedorCrudoAsync(Escenario e)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var proveedor = new Proveedor
        {
            IdTenant = e.IdTenant, RazonSocial = $"Crudo {Guid.NewGuid():N}", IdCondicionFiscal = e.IdCondicionFiscalCf,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync();
        return proveedor.Id;
    }

    private const string InsertarDia =
        "INSERT INTO proveedores_dias_pedido (id_tenant, id_proveedor, dia_pedido, dia_entrega, created_at, updated_at) " +
        "VALUES ($1, $2, $3, $4, now(), now())";

    [Fact]
    public async Task UnMismoParPedidoEntregaVivoDelMismoProveedorViolaLaUnicidadConSqlstate23505()
    {
        var e = await AprovisionarAsync(nameof(UnMismoParPedidoEntregaVivoDelMismoProveedorViolaLaUnicidadConSqlstate23505), fixture);
        var idProveedor = await SembrarProveedorCrudoAsync(e);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await EjecutarAsync(cruda, InsertarDia, e.IdTenant, idProveedor, 2, 3);
        // El mismo día de pedido con otra entrega es válido.
        await EjecutarAsync(cruda, InsertarDia, e.IdTenant, idProveedor, 2, 5);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => EjecutarAsync(cruda, InsertarDia, e.IdTenant, idProveedor, 2, 3));

        Assert.Equal("23505", excepcion.SqlState);
        Assert.Equal("ux_proveedores_dias_pedido_proveedor_dia_entrega", excepcion.ConstraintName);

        // Dado de baja el primero, el mismo par vuelve a poder cargarse: el único es parcial sobre las filas vivas.
        await EjecutarAsync(
            cruda,
            "UPDATE proveedores_dias_pedido SET deleted_at = now() WHERE id_proveedor = $1 AND dia_pedido = 2 AND dia_entrega = 3",
            idProveedor);
        await EjecutarAsync(cruda, InsertarDia, e.IdTenant, idProveedor, 2, 3);
    }

    [Fact]
    public async Task UnDiaDePedidoDeUnProveedorQueNoExisteViolaLaForeignKeyConSqlstate23503()
    {
        var e = await AprovisionarAsync(nameof(UnDiaDePedidoDeUnProveedorQueNoExisteViolaLaForeignKeyConSqlstate23503), fixture);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => EjecutarAsync(cruda, InsertarDia, e.IdTenant, int.MaxValue, 1, 1));

        Assert.Equal("23503", excepcion.SqlState);
        Assert.Equal("fk_proveedores_dias_pedido_proveedor", excepcion.ConstraintName);
    }

    [Theory]
    [InlineData(0, 3, "ck_proveedores_dias_pedido_dia_pedido")]
    [InlineData(8, 3, "ck_proveedores_dias_pedido_dia_pedido")]
    [InlineData(2, 0, "ck_proveedores_dias_pedido_dia_entrega")]
    [InlineData(2, 8, "ck_proveedores_dias_pedido_dia_entrega")]
    public async Task UnDiaFueraDeUnoASieteViolaLaCheckConSqlstate23514(int diaPedido, int diaEntrega, string constraint)
    {
        var e = await AprovisionarAsync($"PedCk{diaPedido}{diaEntrega}", fixture);
        var idProveedor = await SembrarProveedorCrudoAsync(e);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => EjecutarAsync(cruda, InsertarDia, e.IdTenant, idProveedor, diaPedido, diaEntrega));

        Assert.Equal("23514", excepcion.SqlState);
        Assert.Equal(constraint, excepcion.ConstraintName);
    }

    [Theory]
    [InlineData(4)]
    [InlineData(6)]
    [InlineData(-1)]
    public async Task UnaDemoraFueraDeLaListaViolaLaCheckDelProveedorConSqlstate23514(int demora)
    {
        var e = await AprovisionarAsync($"PedDemora{demora}", fixture);
        var idProveedor = await SembrarProveedorCrudoAsync(e);
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(() => EjecutarAsync(
            cruda, "UPDATE proveedores SET demora_entrega_dias = $1 WHERE id_proveedor = $2", demora, idProveedor));

        Assert.Equal("23514", excepcion.SqlState);
        Assert.Equal("ck_proveedores_demora_entrega", excepcion.ConstraintName);
    }

    private static async Task EjecutarAsync(NpgsqlConnection conexion, string sql, params object[] parametros)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var valor in parametros)
        {
            comando.Parameters.Add(new NpgsqlParameter { Value = valor });
        }

        await comando.ExecuteNonQueryAsync();
    }

    private static async Task<T> EscalarAsync<T>(NpgsqlConnection conexion, string sql, params object[] parametros)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var valor in parametros)
        {
            comando.Parameters.Add(new NpgsqlParameter { Value = valor });
        }

        return (T)(await comando.ExecuteScalarAsync())!;
    }
}
