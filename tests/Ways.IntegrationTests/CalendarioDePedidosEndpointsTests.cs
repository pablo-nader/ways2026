using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Proveedores;
using Ways.Application.Usuarios;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDePadrones;

namespace Ways.IntegrationTests;

/// <summary>
/// Calendario de pedidos y entregas (<c>GET /api/ordenes-compra/calendario</c> y <c>/calendario/por-hacer-hoy</c>) contra
/// Postgres real, con reloj fijo: pedidos hechos y por hacer, entregas, importes por rol, alcance por punto de venta y
/// empresa, "hoy" en la zona de la empresa y aislamiento por tenant.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class CalendarioDePedidosEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Ruta = "/api/ordenes-compra/calendario";
    private const string RutaDeHoy = "/api/ordenes-compra/calendario/por-hacer-hoy";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    private static readonly DateOnly Lunes = new(2026, 11, 30);

    /// <summary>Sábado 5 de diciembre de 2026 a las 22:30 en Buenos Aires; en UTC ya es domingo.</summary>
    private static readonly DateTimeOffset SabadoANoche = new(2026, 12, 6, 1, 30, 0, TimeSpan.Zero);

    /// <summary>Domingo 6 de diciembre a las 22:30 en Buenos Aires; en UTC y en Tokio ya es lunes, otra semana.</summary>
    private static readonly DateTimeOffset DomingoANoche = new(2026, 12, 7, 1, 30, 0, TimeSpan.Zero);

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private static DateOnly Dia(int desdeElLunes) => Lunes.AddDays(desdeElLunes);

    private sealed record Semilla(
        Escenario E, int IdEmpresa, int IdEmpresaB, int IdPv, int IdPv2,
        int IdAlicuota, int Bebidas, int Lacteos, int Verduleria, int Libre, int Inactivo, int LibreInactivo, int DeBaja, int DeEmpresaB,
        int ParcialMartes, int RecibidaJueves, int AnuladaViernes, int FueraDeLaSemana, int DeOtroPv,
        int PendienteLibre, int PendienteLacteos, int SinCotizar, int DeProveedorDeBaja, int DeProveedorInactivo);

    private WebApplicationFactory<Program> FabricaConReloj(DateTimeOffset ahora) =>
        fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(servicios => servicios.AddSingleton<IRelojDelSistema>(new RelojFijo(ahora))));

    private static async Task<HttpClient> LoguearAsync(WebApplicationFactory<Program> fabrica, string mail, string password)
    {
        var cliente = fabrica.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private static async Task<T> LeerAsync<T>(HttpClient cliente, string url)
    {
        var respuesta = await cliente.GetAsync(url);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<T>(cuerpo, Json)!;
    }

    private static Task<CalendarioDePedidosSemanal> SemanaAsync(HttpClient cliente, string query) =>
        LeerAsync<CalendarioDePedidosSemanal>(cliente, $"{Ruta}?{query}");

    private async Task<Semilla> SembrarAsync(string nombre)
    {
        var e = await AprovisionarAsync(nombre, fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var momento = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var pv = await db.PuntosVenta.Where(x => x.IdTenant == e.IdTenant).SingleAsync();

        var idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 0m).Select(a => a.Id).FirstAsync();

        var empresaB = new Empresa
        {
            IdTenant = e.IdTenant, RazonSocial = $"{nombre} B SA", CreatedAt = momento, UpdatedAt = momento
        };
        var pv2 = new PuntoVenta
        {
            IdTenant = e.IdTenant, IdEmpresa = pv.IdEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = momento, UpdatedAt = momento
        };
        db.AddRange(empresaB, pv2);
        await db.SaveChangesAsync();

        Proveedor Nuevo(string razonSocial, params (int Pedido, int Entrega)[] dias)
        {
            var proveedor = new Proveedor
            {
                IdTenant = e.IdTenant, RazonSocial = razonSocial, IdCondicionFiscal = e.IdCondicionFiscalCf,
                SePideCualquierDia = dias.Length == 0, CreatedAt = momento, UpdatedAt = momento
            };
            foreach (var (pedido, entrega) in dias)
            {
                proveedor.DiasDePedido.Add(new ProveedorDiaPedido
                {
                    IdTenant = e.IdTenant, DiaPedido = pedido, DiaEntrega = entrega, CreatedAt = momento, UpdatedAt = momento
                });
            }

            db.Proveedores.Add(proveedor);
            return proveedor;
        }

        var bebidas = Nuevo("Zz Bebidas SRL", (1, 2), (4, 5), (6, 2));
        bebidas.NombreFantasia = "Bebidas Oeste";
        var lacteos = Nuevo("Lacteos del Sur", (3, 4), (6, 6), (5, 5));
        var verduleria = Nuevo("Verduleria", (6, 7));
        var libre = Nuevo("Distribuidora Norte");
        libre.DemoraEntregaDias = 3;
        var inactivo = Nuevo("Inactivo", (6, 6));
        inactivo.Activo = false;
        var libreInactivo = Nuevo("Libre inactivo");
        libreInactivo.Activo = false;
        var deBaja = Nuevo("De baja", (6, 6));
        var deEmpresaB = Nuevo("De empresa B", (6, 6));
        deEmpresaB.IdEmpresa = empresaB.Id;
        await db.SaveChangesAsync();

        // El renglón de los viernes de Lacteos queda dado de baja.
        lacteos.DiasDePedido.Single(d => d.DiaPedido == 5).DeletedAt = momento;
        await db.SaveChangesAsync();

        async Task<int> OrdenAsync(
            Proveedor proveedor, int dia, decimal cantidad, decimal? costo, int? idPuntoVenta = null,
            EstadoOrdenCompra estado = EstadoOrdenCompra.Pendiente)
        {
            var respuesta = await admin.PostAsJsonAsync("/api/ordenes-compra", new SolicitudDeOrdenDeCompra(
                proveedor.Id, idPuntoVenta ?? pv.Id, Dia(dia), null,
                [new LineaDeOrdenSolicitada(null, "Mercaderia", cantidad, costo, IdAlicuotaIva: idAlicuota)]));
            var cuerpo = await respuesta.Content.ReadAsStringAsync();
            Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
            var id = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, Json)!.Id;

            await db.OrdenesCompra.Where(o => o.Id == id)
                .ExecuteUpdateAsync(x => x.SetProperty(o => o.Estado, estado));
            return id;
        }

        var parcialMartes = await OrdenAsync(bebidas, 1, 1, 500m, estado: EstadoOrdenCompra.Parcial);
        var recibidaJueves = await OrdenAsync(lacteos, 3, 1, 700m, estado: EstadoOrdenCompra.Recibida);
        var anuladaViernes = await OrdenAsync(bebidas, 4, 1, 900m, estado: EstadoOrdenCompra.Anulada);
        var fueraDeLaSemana = await OrdenAsync(bebidas, 8, 1, 1100m);
        var deOtroPv = await OrdenAsync(lacteos, 5, 1, 13m, pv2.Id);
        await OrdenAsync(verduleria, 6, 1, 23m, pv2.Id);
        var pendienteLibre = await OrdenAsync(libre, 4, 2, 100m);
        var pendienteLacteos = await OrdenAsync(lacteos, 4, 3, 50m);
        var sinCotizar = await OrdenAsync(libre, 4, 1, null);
        var deProveedorDeBaja = await OrdenAsync(deBaja, 6, 1, 17m);
        var deProveedorInactivo = await OrdenAsync(inactivo, 6, 1, 19m);

        deBaja.DeletedAt = momento;
        await db.SaveChangesAsync();

        return new Semilla(
            e, pv.IdEmpresa, empresaB.Id, pv.Id, pv2.Id,
            idAlicuota, bebidas.Id, lacteos.Id, verduleria.Id, libre.Id, inactivo.Id, libreInactivo.Id, deBaja.Id, deEmpresaB.Id,
            parcialMartes, recibidaJueves, anuladaViernes, fueraDeLaSemana, deOtroPv,
            pendienteLibre, pendienteLacteos, sinCotizar, deProveedorDeBaja, deProveedorInactivo);
    }

    private async Task<long?> NumeroAsync(int idOrden)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.OrdenesCompra.Where(o => o.Id == idOrden).Select(o => o.Numero).SingleAsync();
    }

    private static IReadOnlyList<(int IdProveedor, DateOnly Entrega, int? IdOrden)> Pedidos(
        CalendarioDePedidosSemanal semana, int dia) =>
        semana.Dias[dia].Pedidos.Select(p => (p.IdProveedor, p.FechaEntrega, p.Orden?.Id)).ToList();

    [Fact]
    public async Task LaSemanaTraeLosPedidosHechosYPorHacerLasEntregasYLoQueHayQuePagar()
    {
        var s = await SembrarAsync("CalSemana");
        using var fabrica = FabricaConReloj(SabadoANoche);
        using var admin = await LoguearAsync(fabrica, s.E.MailAdmin, s.E.PasswordAdmin);

        var semana = await SemanaAsync(admin, $"fecha=2026-12-03&idPuntoVenta={s.IdPv}");

        Assert.Equal(new DateOnly(2026, 12, 5), semana.Hoy);
        Assert.Equal(Dia(0), semana.Desde);
        Assert.Equal(Dia(6), semana.Hasta);
        Assert.Equal(Enumerable.Range(0, 7).Select(Dia), semana.Dias.Select(d => d.Fecha));
        Assert.Equal([1, 2, 3, 4, 5, 6, 7], semana.Dias.Select(d => d.DiaSemana));

        Assert.Equal([(s.Bebidas, Dia(1), (int?)s.ParcialMartes)], Pedidos(semana, 0));
        Assert.Empty(Pedidos(semana, 1));
        Assert.Equal([(s.Lacteos, Dia(3), (int?)s.RecibidaJueves)], Pedidos(semana, 2));
        Assert.Equal([(s.Bebidas, Dia(4), (int?)null)], Pedidos(semana, 3));
        Assert.Empty(Pedidos(semana, 4));
        Assert.Equal(
            [
                (s.Bebidas, Dia(8), (int?)s.FueraDeLaSemana),
                (s.Lacteos, Dia(5), (int?)null),
                (s.Verduleria, Dia(6), (int?)null)
            ],
            Pedidos(semana, 5));
        Assert.Empty(Pedidos(semana, 6));

        Assert.Equal(
            new PedidoDelCalendario(
                s.Bebidas, "Bebidas Oeste", Dia(1), new OrdenDelPedido(s.ParcialMartes, await NumeroAsync(s.ParcialMartes))),
            semana.Dias[0].Pedidos[0]);

        Assert.Equal(
            [new EntregaDelCalendario(
                s.ParcialMartes, await NumeroAsync(s.ParcialMartes), s.Bebidas, "Bebidas Oeste", EstadoOrdenCompra.Parcial, 500m)],
            semana.Dias[1].Entregas);
        Assert.Equal(
            [
                new EntregaDelCalendario(
                    s.PendienteLibre, await NumeroAsync(s.PendienteLibre), s.Libre, "Distribuidora Norte",
                    EstadoOrdenCompra.Pendiente, 200m),
                new EntregaDelCalendario(
                    s.SinCotizar, await NumeroAsync(s.SinCotizar), s.Libre, "Distribuidora Norte",
                    EstadoOrdenCompra.Pendiente, null),
                new EntregaDelCalendario(
                    s.PendienteLacteos, await NumeroAsync(s.PendienteLacteos), s.Lacteos, "Lacteos del Sur",
                    EstadoOrdenCompra.Pendiente, 150m)
            ],
            semana.Dias[4].Entregas);
        Assert.Equal(
            [(s.DeProveedorDeBaja, (string?)null), (s.DeProveedorInactivo, "Inactivo")],
            semana.Dias[6].Entregas.Select(x => (x.Id, x.Proveedor)));
        Assert.All(new[] { 0, 2, 3, 5 }, dia => Assert.Empty(semana.Dias[dia].Entregas));

        Assert.Equal(new decimal?[] { 0m, 0m, 0m, 0m, 350m, 0m, 36m }, semana.Dias.Select(d => d.APagar));
        Assert.Equal(386m, semana.TotalAPagar);

        Assert.Equal([new ProveedorDeCualquierDia(s.Libre, "Distribuidora Norte", 3)], semana.ProveedoresDeCualquierDia);
    }

    [Fact]
    public async Task UnaCompraPersonalApareceEnSuDiaMarcadaComoCompraYLaDeCualquierDiaTambien()
    {
        var e = await AprovisionarAsync("CalCompraPers", fixture);
        using var fabrica = FabricaConReloj(SabadoANoche);
        using var admin = await LoguearAsync(fabrica, e.MailAdmin, e.PasswordAdmin);

        async Task<int> CrearAsync(string razonSocial, PedidosSolicitados pedidos)
        {
            var respuesta = await admin.PostAsJsonAsync("/api/proveedores", new Ways.Application.Proveedores.AltaProveedor(
                razonSocial, null, null, e.IdCondicionFiscalCf, null, null, null, null, null, null, null, null, null,
                Pedidos: pedidos));
            Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
            return (await respuesta.Content.ReadFromJsonAsync<Ways.Application.Proveedores.ProveedorListado>())!.Id;
        }

        var enPersona = await CrearAsync(
            "En persona", new PedidosSolicitados(false, null, [new DiaDePedido(3, 3)], true));
        var reparte = await CrearAsync("Reparte", new PedidosSolicitados(false, 1, [new DiaDePedido(3, 4)], false));
        var cualquiera = await CrearAsync("Cualquiera", new PedidosSolicitados(true, null, null, true));

        var semana = await SemanaAsync(admin, "fecha=2026-12-03");

        Assert.Equal(
            [
                (enPersona, Dia(2), true),
                (reparte, Dia(3), false)
            ],
            semana.Dias[2].Pedidos.Select(p => (p.IdProveedor, p.FechaEntrega, p.SeCompraPersonalmente)));
        Assert.Equal(
            [new ProveedorDeCualquierDia(cualquiera, "Cualquiera", 0, true)], semana.ProveedoresDeCualquierDia);
    }

    [Fact]
    public async Task ElPuntoDeVentaLimitaLasOrdenesYLaEmpresaDeLosProveedores()
    {
        var s = await SembrarAsync("CalAlcance");
        using var fabrica = FabricaConReloj(SabadoANoche);
        using var admin = await LoguearAsync(fabrica, s.E.MailAdmin, s.E.PasswordAdmin);

        var sinAlcance = await SemanaAsync(admin, "fecha=2026-12-05");
        var delPv2 = await SemanaAsync(admin, $"fecha=2026-12-05&idPuntoVenta={s.IdPv2}");
        var hoyPv = await LeerAsync<PedidosPorHacerHoy>(admin, $"{RutaDeHoy}?idPuntoVenta={s.IdPv}");
        var hoyPv2 = await LeerAsync<PedidosPorHacerHoy>(admin, $"{RutaDeHoy}?idPuntoVenta={s.IdPv2}");
        var hoySinAlcance = await LeerAsync<PedidosPorHacerHoy>(admin, RutaDeHoy);

        Assert.Equal(
            [
                (s.Bebidas, Dia(8), (int?)s.FueraDeLaSemana),
                (s.DeEmpresaB, Dia(5), (int?)null),
                (s.Lacteos, Dia(5), (int?)s.DeOtroPv),
                (s.Verduleria, Dia(6), sinAlcance.Dias[6].Entregas.Single(x => x.IdProveedor == s.Verduleria).Id)
            ],
            Pedidos(sinAlcance, 5));
        Assert.Equal([s.DeOtroPv], delPv2.Dias[5].Entregas.Select(x => x.Id));
        Assert.Equal(36m, delPv2.TotalAPagar);

        var hoy = new DateOnly(2026, 12, 5);
        // PV: faltan Lacteos y Verduleria. PV2: Bebidas. Todo el tenant: solo el de la empresa B.
        Assert.Equal(new PedidosPorHacerHoy(hoy, 2), hoyPv);
        Assert.Equal(new PedidosPorHacerHoy(hoy, 1), hoyPv2);
        Assert.Equal(new PedidosPorHacerHoy(hoy, 1), hoySinAlcance);
        Assert.Equal(
            [(s.Bebidas, false), (s.Lacteos, true), (s.Verduleria, true)],
            Pedidos(delPv2, 5).Select(p => (p.IdProveedor, p.IdOrden is not null)));
    }

    [Fact]
    public async Task ElConteoDeHoyIgnoraLosPedidosHechosYLosProveedoresExcluidos()
    {
        var s = await SembrarAsync("CalConteo");
        using var fabrica = FabricaConReloj(SabadoANoche);
        using var admin = await LoguearAsync(fabrica, s.E.MailAdmin, s.E.PasswordAdmin);

        var antes = await LeerAsync<PedidosPorHacerHoy>(admin, $"{RutaDeHoy}?idPuntoVenta={s.IdPv}");
        var alta = await admin.PostAsJsonAsync("/api/ordenes-compra", new SolicitudDeOrdenDeCompra(
            s.Verduleria, s.IdPv, Dia(6), null, [new LineaDeOrdenSolicitada(null, "Verdura", 1, 10m, IdAlicuotaIva: s.IdAlicuota)]));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var despues = await LeerAsync<PedidosPorHacerHoy>(admin, $"{RutaDeHoy}?idPuntoVenta={s.IdPv}");

        Assert.Equal(2, antes.Cantidad);
        Assert.Equal(1, despues.Cantidad);
    }

    [Fact]
    public async Task HoyYLaSemanaPorDefectoSeCuentanEnLaZonaDeLaEmpresaYNoEnUtc()
    {
        var s = await SembrarAsync("CalZona");
        using var fabrica = FabricaConReloj(DomingoANoche);
        using var admin = await LoguearAsync(fabrica, s.E.MailAdmin, s.E.PasswordAdmin);

        var enArgentina = await SemanaAsync(admin, $"idPuntoVenta={s.IdPv}");
        var sinAlcance = await SemanaAsync(admin, "");
        var conteoEnArgentina = await LeerAsync<PedidosPorHacerHoy>(admin, $"{RutaDeHoy}?idPuntoVenta={s.IdPv}");

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            db.Parametros.Add(new Parametro
            {
                IdTenant = s.E.IdTenant, IdEmpresa = s.IdEmpresa, Clave = ParametroConocido.ZonaHoraria.Clave,
                Valor = "\"Asia/Tokyo\"", CreatedAt = DomingoANoche, UpdatedAt = DomingoANoche
            });
            await db.SaveChangesAsync();
        }

        var enTokio = await SemanaAsync(admin, $"idPuntoVenta={s.IdPv}");
        var conteoEnTokio = await LeerAsync<PedidosPorHacerHoy>(admin, $"{RutaDeHoy}?idPuntoVenta={s.IdPv}");

        var domingo = new DateOnly(2026, 12, 6);
        var lunesSiguiente = new DateOnly(2026, 12, 7);
        Assert.Equal((domingo, Lunes), (enArgentina.Hoy, enArgentina.Desde));
        Assert.Equal((domingo, Lunes), (sinAlcance.Hoy, sinAlcance.Desde));
        Assert.Equal((lunesSiguiente, lunesSiguiente), (enTokio.Hoy, enTokio.Desde));
        // El domingo no toca ningún pedido; el lunes siguiente toca Bebidas, con entrega el martes 8 que ya está pedida.
        Assert.Equal(new PedidosPorHacerHoy(domingo, 0), conteoEnArgentina);
        Assert.Equal(new PedidosPorHacerHoy(lunesSiguiente, 0), conteoEnTokio);
        Assert.Equal([(s.Bebidas, lunesSiguiente.AddDays(1), (int?)s.FueraDeLaSemana)], Pedidos(enTokio, 0));
    }

    [Theory]
    [InlineData(RolConocido.Vendedor, false)]
    [InlineData(RolConocido.Supervisor, true)]
    public async Task VendedorYSupervisorLeenElCalendarioYSoloElSupervisorVeImportes(RolConocido rol, bool veImportes)
    {
        var s = await SembrarAsync($"CalRol{rol}");
        using var cliente = await ClienteConRolAsync(s.E, $"cal{rol}", rol, fixture);

        var semana = await SemanaAsync(cliente, $"fecha=2026-12-04&idPuntoVenta={s.IdPv}");
        var conteo = await cliente.GetAsync($"{RutaDeHoy}?idPuntoVenta={s.IdPv}");

        Assert.Equal(HttpStatusCode.OK, conteo.StatusCode);
        Assert.Equal(
            ["Distribuidora Norte", "Distribuidora Norte", "Lacteos del Sur"],
            semana.Dias[4].Entregas.Select(x => x.Proveedor));
        Assert.Equal(
            veImportes ? new decimal?[] { 200m, null, 150m } : [null, null, null],
            semana.Dias[4].Entregas.Select(x => x.TotalEstimado));
        Assert.Equal(veImportes ? 350m : null, semana.Dias[4].APagar);
        Assert.Equal(veImportes ? 386m : null, semana.TotalAPagar);
    }

    [Theory]
    [InlineData(Ruta)]
    [InlineData(RutaDeHoy)]
    public async Task RootYElAnonimoNoLeenElCalendario(string ruta)
    {
        using var root = await ClienteRootAsync(fixture);
        using var anonimo = fixture.CreateClient();

        Assert.Equal(HttpStatusCode.Forbidden, (await root.GetAsync(ruta)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonimo.GetAsync(ruta)).StatusCode);
    }

    [Fact]
    public async Task OtroTenantNoVeNadaDelCalendarioNiPuedeUsarElPuntoDeVentaAjeno()
    {
        var s = await SembrarAsync("CalTenantA");
        var ajeno = await AprovisionarAsync("CalTenantB", fixture);
        using var fabrica = FabricaConReloj(SabadoANoche);
        using var admin = await LoguearAsync(fabrica, ajeno.MailAdmin, ajeno.PasswordAdmin);

        var semana = await SemanaAsync(admin, "fecha=2026-12-05");
        var conteo = await LeerAsync<PedidosPorHacerHoy>(admin, RutaDeHoy);

        Assert.All(semana.Dias, d =>
        {
            Assert.Empty(d.Pedidos);
            Assert.Empty(d.Entregas);
        });
        Assert.Empty(semana.ProveedoresDeCualquierDia);
        Assert.Equal(0, conteo.Cantidad);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"{Ruta}?idPuntoVenta={s.IdPv}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"{RutaDeHoy}?idPuntoVenta={s.IdPv}")).StatusCode);
    }

    private sealed record Comando(string Sql, IReadOnlyList<object?> Parametros);

    private sealed class RegistroDeLecturas : DbCommandInterceptor
    {
        public List<Comando> Comandos { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Comandos.Add(new Comando(command.CommandText, command.Parameters.Cast<DbParameter>().Select(p => p.Value).ToList()));
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    private sealed class ContextoFijo(int idTenant) : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => 1;
        public string NombreUsuario => "contexto-fijo";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant => idTenant;
    }

    private async Task<(PedidosPorHacerHoy Resultado, IReadOnlyList<Comando> Comandos)> ContarRegistrandoAsync(
        int idTenant, int idPuntoVenta, DateTimeOffset ahora)
    {
        var registro = new RegistroDeLecturas();
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant), registro);
        var servicio = new ServicioDeOrdenesDeCompra(db, new RelojFijo(ahora), new ContextoFijo(idTenant));

        return (await servicio.ContarPedidosPorHacerHoyAsync(idPuntoVenta), registro.Comandos);
    }

    [Fact]
    public async Task UnaOrdenEsperadaSeisDiasDespuesDaElPedidoPorHechoEnLaSemanaYEnElConteo()
    {
        var e = await AprovisionarAsync("CalVentana", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var momento = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);
        int idPv, idProveedor, idAlicuota;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idPv = await db.PuntosVenta.Where(x => x.IdTenant == e.IdTenant).Select(x => x.Id).SingleAsync();
            idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 0m).Select(a => a.Id).FirstAsync();
            var proveedor = new Proveedor
            {
                IdTenant = e.IdTenant, RazonSocial = "Ventana", IdCondicionFiscal = e.IdCondicionFiscalCf,
                SePideCualquierDia = false, CreatedAt = momento, UpdatedAt = momento
            };
            // Sábado → viernes y domingo → sábado: las dos entregas caen seis días después del pedido.
            foreach (var (pedido, entrega) in new[] { (6, 5), (7, 6) })
            {
                proveedor.DiasDePedido.Add(new ProveedorDiaPedido
                {
                    IdTenant = e.IdTenant, DiaPedido = pedido, DiaEntrega = entrega, CreatedAt = momento, UpdatedAt = momento
                });
            }

            db.Proveedores.Add(proveedor);
            await db.SaveChangesAsync();
            idProveedor = proveedor.Id;
        }

        async Task<int> OrdenAsync(int dia)
        {
            var respuesta = await admin.PostAsJsonAsync("/api/ordenes-compra", new SolicitudDeOrdenDeCompra(
                idProveedor, idPv, Dia(dia), null,
                [new LineaDeOrdenSolicitada(null, "Mercaderia", 1, 10m, IdAlicuotaIva: idAlicuota)]));
            var cuerpo = await respuesta.Content.ReadAsStringAsync();
            Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
            return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, Json)!.Id;
        }

        var delSabado = await OrdenAsync(11);
        var delDomingo = await OrdenAsync(12);

        var semana = await SemanaAsync(admin, $"fecha=2026-12-06&idPuntoVenta={idPv}");
        var (sabado, _) = await ContarRegistrandoAsync(e.IdTenant, idPv, SabadoANoche);
        var (domingo, _) = await ContarRegistrandoAsync(e.IdTenant, idPv, DomingoANoche);

        Assert.Equal([(idProveedor, Dia(11), (int?)delSabado)], Pedidos(semana, 5));
        Assert.Equal([(idProveedor, Dia(12), (int?)delDomingo)], Pedidos(semana, 6));
        Assert.Equal(new PedidosPorHacerHoy(Dia(5), 0), sabado);
        Assert.Equal(new PedidosPorHacerHoy(Dia(6), 0), domingo);
    }

    /// <summary>Un día de pedido con dos entregas muestra dos tarjetas (una por entrega, por fecha) pero cuenta un solo
    /// pedido por hacer, y alcanza una orden en cualquiera de las entregas para darlo por hecho.</summary>
    [Fact]
    public async Task UnProveedorConDosEntregasEnElMismoDiaCuentaUnPedidoYLoDaPorHechoConUnaOrden()
    {
        var e = await AprovisionarAsync("CalVariasEntregas", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var momento = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);
        int idPv, idProveedor, idAlicuota;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idPv = await db.PuntosVenta.Where(x => x.IdTenant == e.IdTenant).Select(x => x.Id).SingleAsync();
            idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 0m).Select(a => a.Id).FirstAsync();
            var proveedor = new Proveedor
            {
                IdTenant = e.IdTenant, RazonSocial = "Dos entregas", IdCondicionFiscal = e.IdCondicionFiscalCf,
                SePideCualquierDia = false, CreatedAt = momento, UpdatedAt = momento
            };
            // Sábado → lunes y sábado → domingo, cargadas en orden inverso a propósito.
            foreach (var (pedido, entrega) in new[] { (6, 1), (6, 7) })
            {
                proveedor.DiasDePedido.Add(new ProveedorDiaPedido
                {
                    IdTenant = e.IdTenant, DiaPedido = pedido, DiaEntrega = entrega, CreatedAt = momento, UpdatedAt = momento
                });
            }

            db.Proveedores.Add(proveedor);
            await db.SaveChangesAsync();
            idProveedor = proveedor.Id;
        }

        var sinOrdenes = await SemanaAsync(admin, $"fecha=2026-12-05&idPuntoVenta={idPv}");
        var (conteoSinOrdenes, _) = await ContarRegistrandoAsync(e.IdTenant, idPv, SabadoANoche);

        var respuesta = await admin.PostAsJsonAsync("/api/ordenes-compra", new SolicitudDeOrdenDeCompra(
            idProveedor, idPv, Dia(6), null,
            [new LineaDeOrdenSolicitada(null, "Mercaderia", 1, 10m, IdAlicuotaIva: idAlicuota)]));
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var delDomingo = JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, Json)!.Id;

        var conUna = await SemanaAsync(admin, $"fecha=2026-12-05&idPuntoVenta={idPv}");
        var (conteoConUna, _) = await ContarRegistrandoAsync(e.IdTenant, idPv, SabadoANoche);

        Assert.Equal([(idProveedor, Dia(6), (int?)null), (idProveedor, Dia(7), null)], Pedidos(sinOrdenes, 5));
        Assert.Equal(new PedidosPorHacerHoy(Dia(5), 1), conteoSinOrdenes);
        Assert.Equal([(idProveedor, Dia(6), (int?)delDomingo), (idProveedor, Dia(7), null)], Pedidos(conUna, 5));
        Assert.Equal(new PedidosPorHacerHoy(Dia(5), 0), conteoConUna);
    }

    /// <summary>Cláusulas bajo prueba, todas de costo y no de resultado: el conteo resuelve el punto de venta una vez, lee solo
    /// los renglones del día y pide órdenes solo de esos proveedores y esas fechas de entrega.</summary>
    [Fact]
    public async Task ElConteoLeeSoloLosRenglonesDeHoyYLasOrdenesQuePodrianCumplirlos()
    {
        var s = await SembrarAsync("CalLecturas");

        var (resultado, comandos) = await ContarRegistrandoAsync(s.E.IdTenant, s.IdPv, SabadoANoche);

        Assert.Equal(2, resultado.Cantidad);
        Assert.Single(comandos, c => c.Sql.Contains("FROM puntos_venta"));
        var reglas = Assert.Single(comandos, c => c.Sql.Contains("FROM proveedores_dias_pedido"));
        Assert.Contains("dia_pedido = @", reglas.Sql);
        var ordenes = Assert.Single(comandos, c => c.Sql.Contains("FROM ordenes_compra"));
        Assert.Equal(
            new[] { s.Bebidas, s.Lacteos, s.Verduleria }.Order(),
            Assert.Single(ordenes.Parametros.OfType<IEnumerable<int>>()).Order());
        // Entregas de los renglones del sábado: martes 8, sábado 5 y domingo 6.
        Assert.Equal(
            [Dia(5), Dia(6), Dia(8)],
            Assert.Single(ordenes.Parametros.OfType<IEnumerable<DateOnly>>()).Order());
        // Y las nacidas de un pedido de hoy, aunque su entrega se haya movido.
        Assert.Contains(ordenes.Parametros, p => p is DateOnly fecha && fecha == Dia(5));
    }

    [Fact]
    public async Task SinRenglonesParaHoyElConteoNoConsultaOrdenes()
    {
        var s = await SembrarAsync("CalSinRenglones");

        // El domingo 6 ningún proveedor sembrado tiene renglón de pedido.
        var (resultado, comandos) = await ContarRegistrandoAsync(s.E.IdTenant, s.IdPv, DomingoANoche);

        Assert.Equal(new PedidosPorHacerHoy(Dia(6), 0), resultado);
        Assert.DoesNotContain(comandos, c => c.Sql.Contains("ordenes_compra"));
    }

    [Fact]
    public async Task UnaFechaFueraDeRangoResponde400()
    {
        var e = await AprovisionarAsync("CalFecha", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);

        var respuesta = await admin.GetAsync($"{Ruta}?fecha=9999-12-31");

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Contains("fecha_invalida", await respuesta.Content.ReadAsStringAsync());
    }

    private sealed record ProveedorConRegla(Escenario E, int IdPv, int IdAlicuota, int IdProveedor, int IdOtroProveedor);

    private async Task<ProveedorConRegla> SembrarProveedorDeSabadoAsync(string nombre)
    {
        var e = await AprovisionarAsync(nombre, fixture);
        var momento = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var idPv = await db.PuntosVenta.Where(x => x.IdTenant == e.IdTenant).Select(x => x.Id).SingleAsync();
        var idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 0m).Select(a => a.Id).FirstAsync();

        Proveedor Nuevo(string razonSocial, bool conRegla)
        {
            var proveedor = new Proveedor
            {
                IdTenant = e.IdTenant, RazonSocial = razonSocial, IdCondicionFiscal = e.IdCondicionFiscalCf,
                SePideCualquierDia = !conRegla, CreatedAt = momento, UpdatedAt = momento
            };
            if (conRegla)
            {
                // Sábado → lunes.
                proveedor.DiasDePedido.Add(new ProveedorDiaPedido
                {
                    IdTenant = e.IdTenant, DiaPedido = 6, DiaEntrega = 1, CreatedAt = momento, UpdatedAt = momento
                });
            }

            db.Proveedores.Add(proveedor);
            return proveedor;
        }

        var principal = Nuevo($"{nombre} Principal", true);
        var otro = Nuevo($"{nombre} Otro", true);
        await db.SaveChangesAsync();

        return new ProveedorConRegla(e, idPv, idAlicuota, principal.Id, otro.Id);
    }

    private static SolicitudDeOrdenDeCompra SolicitudDeSabado(
        ProveedorConRegla s, int idProveedor, DateOnly? esperada, DateOnly? pedido) =>
        new(idProveedor, s.IdPv, esperada, null,
            [new LineaDeOrdenSolicitada(null, "Mercaderia", 1, 10m, IdAlicuotaIva: s.IdAlicuota)],
            FechaPedido: pedido);

    private static async Task<OrdenDeCompraEscrita> CrearOrdenAsync(HttpClient admin, SolicitudDeOrdenDeCompra solicitud)
    {
        var respuesta = await admin.PostAsJsonAsync("/api/ordenes-compra", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, Json)!;
    }

    private static async Task<OrdenDeCompraEscrita> ActualizarOrdenAsync(
        HttpClient admin, int id, SolicitudDeOrdenDeCompra solicitud)
    {
        var respuesta = await admin.PutAsJsonAsync($"/api/ordenes-compra/{id}", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<OrdenDeCompraEscrita>(cuerpo, Json)!;
    }

    /// <summary>La orden se crea desde el pedido del sábado 5 pero la entrega se corre del lunes 7 al domingo 20 (fuera de la ventana de entregas de la semana): el calendario la
    /// sigue dando por hecha, en la semana y en el conteo, y la entrega aparece el día real.</summary>
    [Fact]
    public async Task UnaOrdenConFechaDePedidoYLaEntregaMovidaDaElPedidoPorHechoEnLaSemanaYEnElConteo()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalFechaPedido");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);
        var consulta = $"fecha=2026-12-05&idPuntoVenta={s.IdPv}";

        var antes = await SemanaAsync(admin, consulta);
        var (conteoAntes, _) = await ContarRegistrandoAsync(s.E.IdTenant, s.IdPv, SabadoANoche);

        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(20), Dia(5)));
        var semana = await SemanaAsync(admin, consulta);
        var (conteo, _) = await ContarRegistrandoAsync(s.E.IdTenant, s.IdPv, SabadoANoche);
        var siguiente = await SemanaAsync(admin, $"fecha=2026-12-14&idPuntoVenta={s.IdPv}");

        Assert.Equal(Dia(5), orden.FechaPedido);
        Assert.Equal(
            [(s.IdOtroProveedor, Dia(7), (int?)null), (s.IdProveedor, Dia(7), null)], Pedidos(antes, 5));
        Assert.Equal(new PedidosPorHacerHoy(Dia(5), 2), conteoAntes);
        Assert.Equal(
            [(s.IdOtroProveedor, Dia(7), (int?)null), (s.IdProveedor, Dia(7), orden.Id)], Pedidos(semana, 5));
        Assert.Equal(new PedidosPorHacerHoy(Dia(5), 1), conteo);
        // La entrega sigue en su día real, ya en la semana siguiente.
        Assert.Equal([orden.Id], siguiente.Dias.Single(d => d.Fecha == Dia(20)).Entregas.Select(x => x.Id));
        Assert.DoesNotContain(semana.Dias.SelectMany(d => d.Entregas), x => x.Id == orden.Id);
    }

    /// <summary>Una orden con fecha de pedido de otro día no se compara por la fecha esperada: aunque coincida con la entrega del
    /// sábado 5, el pedido sigue por hacer.</summary>
    [Fact]
    public async Task UnaOrdenConFechaDePedidoDeOtroDiaNoDaElPedidoPorHechoAunqueCoincidaLaEntrega()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalFechaOtroDia");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);

        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(7), Dia(-2)));
        var semana = await SemanaAsync(admin, $"fecha=2026-12-05&idPuntoVenta={s.IdPv}");
        var (conteo, _) = await ContarRegistrandoAsync(s.E.IdTenant, s.IdPv, SabadoANoche);

        Assert.Equal(Dia(-2), orden.FechaPedido);
        Assert.Equal(
            [(s.IdOtroProveedor, Dia(7), (int?)null), (s.IdProveedor, Dia(7), null)], Pedidos(semana, 5));
        Assert.Equal(new PedidosPorHacerHoy(Dia(5), 2), conteo);
    }

    /// <summary>Sin fecha de pedido la orden sigue comparándose por la fecha de entrega, como antes de la columna.</summary>
    [Fact]
    public async Task UnaOrdenSinFechaDePedidoSigueComparandoPorLaFechaDeEntrega()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalSinFechaPedido");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);

        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(7), null));
        var semana = await SemanaAsync(admin, $"fecha=2026-12-05&idPuntoVenta={s.IdPv}");

        Assert.Null(orden.FechaPedido);
        Assert.Equal(
            [(s.IdOtroProveedor, Dia(7), (int?)null), (s.IdProveedor, Dia(7), orden.Id)], Pedidos(semana, 5));
    }

    [Fact]
    public async Task LaFechaDePedidoSeGuardaYSeLeeEnElDetalle()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalFechaDetalle");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);

        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(9), Dia(5)));
        var detalle = await LeerAsync<OrdenDeCompraDetalle>(admin, $"/api/ordenes-compra/{orden.Id}");

        Assert.Equal(Dia(5), detalle.FechaPedido);
    }

    [Fact]
    public async Task ElPutConservaLaFechaDePedidoQueNoSeEnvia()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalPutConserva");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);
        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(9), Dia(5)));

        var editada = await ActualizarOrdenAsync(admin, orden.Id, SolicitudDeSabado(s, s.IdProveedor, Dia(10), null));

        Assert.Equal(Dia(5), editada.FechaPedido);
        Assert.Equal(Dia(10), editada.FechaEsperada);
    }

    [Fact]
    public async Task ElPutReemplazaLaFechaDePedidoQueSeEnvia()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalPutReemplaza");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);
        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(9), Dia(5)));

        var editada = await ActualizarOrdenAsync(admin, orden.Id, SolicitudDeSabado(s, s.IdProveedor, Dia(9), Dia(12)));
        var detalle = await LeerAsync<OrdenDeCompraDetalle>(admin, $"/api/ordenes-compra/{orden.Id}");

        Assert.Equal(Dia(12), editada.FechaPedido);
        Assert.Equal(Dia(12), detalle.FechaPedido);
    }

    [Fact]
    public async Task ElPutQueCambiaDeProveedorLimpiaLaFechaDePedidoQueNoSeEnvia()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalPutProveedor");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);
        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(9), Dia(5)));

        var editada = await ActualizarOrdenAsync(admin, orden.Id, SolicitudDeSabado(s, s.IdOtroProveedor, Dia(9), null));

        Assert.Equal(s.IdOtroProveedor, editada.IdProveedor);
        Assert.Null(editada.FechaPedido);
    }

    [Fact]
    public async Task UnaFechaDePedidoFueraDeRangoSeRechazaAlCrearYAlEditar()
    {
        var s = await SembrarProveedorDeSabadoAsync("CalFechaPedidoRango");
        using var admin = await ClienteAsync(s.E.MailAdmin, s.E.PasswordAdmin, fixture);
        var orden = await CrearOrdenAsync(admin, SolicitudDeSabado(s, s.IdProveedor, Dia(9), Dia(5)));
        var fuera = new DateOnly(1999, 12, 31);

        var alCrear = await admin.PostAsJsonAsync(
            "/api/ordenes-compra", SolicitudDeSabado(s, s.IdProveedor, Dia(9), fuera));
        var alEditar = await admin.PutAsJsonAsync(
            $"/api/ordenes-compra/{orden.Id}", SolicitudDeSabado(s, s.IdProveedor, Dia(9), fuera));
        var inexistente = await admin.PutAsJsonAsync(
            "/api/ordenes-compra/987654", SolicitudDeSabado(s, s.IdProveedor, Dia(9), fuera));

        Assert.Equal(HttpStatusCode.BadRequest, alCrear.StatusCode);
        Assert.Contains("fecha_pedido_invalida", await alCrear.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest, alEditar.StatusCode);
        Assert.Contains("fecha_pedido_invalida", await alEditar.Content.ReadAsStringAsync());
        // update-404-first: una orden que no existe responde 404 antes de validar el cuerpo.
        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);
    }
}
