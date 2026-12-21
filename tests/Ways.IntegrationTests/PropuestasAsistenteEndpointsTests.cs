using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Asistente;
using Ways.Application.Auditoria;
using Ways.Domain.Common;
using Ways.Application.Organizacion;
using Ways.Application.Stock;
using Ways.Application.Usuarios;
using Ways.Domain.Asistente;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// La bandeja de propuestas del asistente (<c>/api/propuestas-asistente</c>) con sesiones reales y Postgres como
/// <c>ways_app</c>: confirmar ejecuta el ajuste de stock con la sesión de quien confirma, una segunda confirmación no lo
/// repite, una ejecución fallida deja la propuesta pendiente y cada rol ve solo lo que su política permite.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PropuestasAsistenteEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Password = "una-contraseña-de-prueba";
    private const string Base = "/api/propuestas-asistente";

    private static readonly JsonSerializerOptions OpcionesJson = new(JsonSerializerDefaults.Web);

    private sealed record Escenario(
        int IdTenant, int IdPuntoVenta, int IdArticulo, int IdAdmin, HttpClient Admin, HttpClient Supervisor,
        HttpClient Vendedor);

    private WaysDbContext Db(int idTenant) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));

    private async Task<Escenario> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("test@test.com", "root"));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var alta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var resultado = (await alta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var login = await admin.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var articulo = await new ApoyoDeHerramientasDeCompras(fixture).SembrarArticuloAsync(resultado.IdTenant, $"Yerba {nombre}");

        return new Escenario(
            resultado.IdTenant, resultado.IdPuntoVenta, articulo.Id, resultado.IdUsuarioAdmin, admin,
            await LoguearAsync(resultado.IdTenant, "supervisora", RolConocido.Supervisor),
            await LoguearAsync(resultado.IdTenant, "vendedor", RolConocido.Vendedor));
    }

    private async Task<HttpClient> LoguearAsync(int idTenant, string usuario, RolConocido rol)
    {
        var hasheador = new HasheadorPbkdf2();
        var ahora = DateTimeOffset.UtcNow;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            db.Usuarios.Add(new Usuario
            {
                IdTenant = idTenant,
                NombreUsuario = usuario,
                Mail = $"{usuario}-{idTenant}@ways.test",
                RolId = (int)rol,
                PasswordHash = hasheador.Hashear(Password),
                PasswordAlgoritmo = hasheador.Algoritmo,
                PasswordActualizadoEl = ahora,
                CreatedAt = ahora,
                UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin($"{usuario}-{idTenant}@ways.test", Password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private static string PayloadDeAjuste(Escenario e, decimal cantidad = 5m, int? idArticulo = null) =>
        JsonSerializer.Serialize(
            new SolicitudDeAjusteDeStock(e.IdPuntoVenta, idArticulo ?? e.IdArticulo, cantidad, "Reposición contada", null),
            OpcionesJson);

    /// <summary>Siembra la propuesta tal como la deja el alta del conector. <paramref name="vencida"/> la arma con un alta
    /// de hace un mes, o sea con el plazo cumplido.</summary>
    private async Task<int> SembrarPropuestaAsync(
        Escenario e, string? payload = null, string tipo = EjecutorDeAjusteDeStock.TipoDeAjuste, bool vencida = false,
        int? idAutor = null)
    {
        var alta = vencida ? DateTimeOffset.UtcNow.AddDays(-30) : DateTimeOffset.UtcNow;
        var propuesta = PropuestaAsistente.Crear(
            e.IdTenant, tipo, payload ?? PayloadDeAjuste(e), "Ajuste de stock +5 de Yerba en Local 1", idAutor ?? e.IdAdmin, alta);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.PropuestasAsistente.Add(propuesta);
        await db.SaveChangesAsync();
        return propuesta.Id;
    }

    private async Task<PropuestaAsistente> LeerAsync(int idTenant, int id)
    {
        await using var db = Db(idTenant);
        return await db.PropuestasAsistente.AsNoTracking().SingleAsync(p => p.Id == id);
    }

    private async Task<decimal> StockAsync(int idTenant, int idArticulo)
    {
        await using var db = Db(idTenant);
        return await db.Stock.Where(s => s.IdArticulo == idArticulo).SumAsync(s => s.Cantidad);
    }

    private async Task<List<string>> AccionesAsync(int idTenant, string entidad, int idEntidad)
    {
        await using var db = Db(idTenant);
        return await db.Auditoria
            .Where(a => a.Entidad == entidad && a.IdEntidad == idEntidad)
            .OrderBy(a => a.Id)
            .Select(a => a.Accion)
            .ToListAsync();
    }

    private static async Task<JsonElement> JsonDeAsync(HttpResponseMessage respuesta) =>
        (await respuesta.Content.ReadFromJsonAsync<JsonElement>())!;

    // ---- confirmar ----------------------------------------------------------------------------

    [Fact]
    public async Task ConfirmarEjecutaElAjusteConLaSesionDeQuienConfirmaYLoDejaAuditado()
    {
        var e = await PrepararAsync("PropConfirma");
        var id = await SembrarPropuestaAsync(e);

        var respuesta = await e.Admin.PostAsync($"{Base}/{id}/confirmacion", null);

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var cuerpo = await JsonDeAsync(respuesta);
        Assert.Equal("confirmada", cuerpo.GetProperty("estado").GetString());
        Assert.Equal(5m, await StockAsync(e.IdTenant, e.IdArticulo));

        var fila = await LeerAsync(e.IdTenant, id);
        Assert.Equal(EstadosDePropuesta.Confirmada, fila.Estado);
        Assert.Equal(e.IdAdmin, fila.IdUsuarioResolvio);
        Assert.NotNull(fila.ResueltaEl);

        Assert.Equal(["propuesta.confirmada"], await AccionesAsync(e.IdTenant, "propuesta_asistente", id));
        Assert.Contains("stock.ajuste", await AccionesAsync(e.IdTenant, "articulo", e.IdArticulo));
    }

    [Fact]
    public async Task UnaSegundaConfirmacionResponde409YNoRepiteElAjuste()
    {
        var e = await PrepararAsync("PropDoble");
        var id = await SembrarPropuestaAsync(e);
        Assert.Equal(HttpStatusCode.OK, (await e.Admin.PostAsync($"{Base}/{id}/confirmacion", null)).StatusCode);

        var segunda = await e.Admin.PostAsync($"{Base}/{id}/confirmacion", null);

        Assert.Equal(HttpStatusCode.Conflict, segunda.StatusCode);
        Assert.Equal("propuesta_no_pendiente", (await JsonDeAsync(segunda)).GetProperty("codigo").GetString());
        Assert.Equal(5m, await StockAsync(e.IdTenant, e.IdArticulo));
    }

    [Fact]
    public async Task ConfirmacionesSimultaneasEjecutanUnaSolaYLasDemasRecibenElConflicto()
    {
        var e = await PrepararAsync("PropCarrera");
        var id = await SembrarPropuestaAsync(e);

        var respuestas = await Task.WhenAll(
            e.Admin.PostAsync($"{Base}/{id}/confirmacion", null),
            e.Admin.PostAsync($"{Base}/{id}/confirmacion", null));

        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.OK));
        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.Conflict));
        Assert.Equal(5m, await StockAsync(e.IdTenant, e.IdArticulo));
        Assert.Single(await AccionesAsync(e.IdTenant, "propuesta_asistente", id), "propuesta.confirmada");
    }

    [Fact]
    public async Task SiLaEjecucionFallaLaPropuestaVuelveAPendienteYElErrorSeInformaTalCual()
    {
        var e = await PrepararAsync("PropFalla");
        var id = await SembrarPropuestaAsync(e, PayloadDeAjuste(e, idArticulo: 99_999_999));

        var respuesta = await e.Admin.PostAsync($"{Base}/{id}/confirmacion", null);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("referencia_invalida", (await JsonDeAsync(respuesta)).GetProperty("codigo").GetString());
        var fila = await LeerAsync(e.IdTenant, id);
        Assert.Equal(EstadosDePropuesta.Pendiente, fila.Estado);
        Assert.Null(fila.IdUsuarioResolvio);
        Assert.Null(fila.ResueltaEl);
        Assert.Empty(await AccionesAsync(e.IdTenant, "propuesta_asistente", id));
    }

    private const string TipoDeAjusteSimulado = "ajuste_simulado";

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private sealed class ContextoFijo(int idTenant, int usuarioId) : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => usuarioId;
        public string NombreUsuario => "contexto-fijo";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant => idTenant;
    }

    private sealed class EjecutorQueFalla(Func<Exception>? falla) : IEjecutorDePropuesta
    {
        public int Ejecuciones { get; private set; }
        public string Tipo => TipoDeAjusteSimulado;
        public string Politica => Ways.Api.Seguridad.Politicas.GestionDeCatalogo;

        public Task<PropuestaValidada> ValidarAsync(JsonElement payload, CancellationToken ct) =>
            throw new NotSupportedException();

        public Task<int?> EjecutarAsync(JsonElement payload, CancellationToken ct)
        {
            Ejecuciones++;
            return falla is null ? Task.FromResult<int?>(null) : throw falla();
        }
    }

    private ServicioDePropuestasAsistente ServicioConEjecutor(
        Escenario e, EjecutorQueFalla ejecutor, params IInterceptor[] interceptores)
    {
        var db = fixture.CrearContextoDeAplicacionConReintentos(
            new TenantActualFijo(ModoDeAcceso.Tenant, e.IdTenant), interceptores);
        var reloj = new RelojFijo(DateTimeOffset.UtcNow);
        var contexto = new ContextoFijo(e.IdTenant, e.IdAdmin);
        return new ServicioDePropuestasAsistente(
            db, reloj, contexto, new ServicioDeAuditoria(db, reloj, contexto), [ejecutor],
            NullLogger<ServicioDePropuestasAsistente>.Instance);
    }

    private static PostgresException FalloDePostgres(string sqlState) =>
        new("falla inyectada por la prueba", "ERROR", "ERROR", sqlState);

    // Cláusula bajo prueba: el catch de ConfirmarAsync solo revierte un rechazo determinístico. Un fallo transitorio del
    // ejecutor pudo llegar después de su commit: devolver la fila a pendiente haría que una segunda confirmación
    // aplique el efecto otra vez.
    [Fact]
    public async Task UnFalloTransitorioDelEjecutorDejaLaPropuestaConfirmadaYSubeElFallo()
    {
        var e = await PrepararAsync("PropIncierta");
        var id = await SembrarPropuestaAsync(e, tipo: TipoDeAjusteSimulado);
        var ejecutor = new EjecutorQueFalla(() => FalloDePostgres("40001"));

        await Assert.ThrowsAsync<PostgresException>(() => ServicioConEjecutor(e, ejecutor).ConfirmarAsync(id));

        var fila = await LeerAsync(e.IdTenant, id);
        Assert.Equal(1, ejecutor.Ejecuciones);
        Assert.Equal(EstadosDePropuesta.Confirmada, fila.Estado);
        Assert.Equal(e.IdAdmin, fila.IdUsuarioResolvio);
        Assert.NotNull(fila.ResueltaEl);

        // Una segunda confirmación no vuelve a ejecutar: la fila ya no está pendiente.
        var segunda = await Assert.ThrowsAsync<ErrorDominio>(() => ServicioConEjecutor(e, ejecutor).ConfirmarAsync(id));
        Assert.Equal(409, segunda.EstadoHttp);
        Assert.Equal(1, ejecutor.Ejecuciones);
    }

    [Theory]
    [InlineData("dominio")]
    [InlineData("restriccion")]
    public async Task UnRechazoDeterministicoDelEjecutorDevuelveLaPropuestaAPendiente(string forma)
    {
        var e = await PrepararAsync("PropRechazo" + forma);
        var id = await SembrarPropuestaAsync(e, tipo: TipoDeAjusteSimulado);
        Func<Exception> falla = forma == "dominio"
            ? () => new ErrorDominio("regla_de_prueba", "rechazada", 422)
            : () => new DbUpdateException("rechazo", FalloDePostgres("23503"));

        await Assert.ThrowsAnyAsync<Exception>(() => ServicioConEjecutor(e, new EjecutorQueFalla(falla)).ConfirmarAsync(id));

        var fila = await LeerAsync(e.IdTenant, id);
        Assert.Equal(EstadosDePropuesta.Pendiente, fila.Estado);
        Assert.Null(fila.IdUsuarioResolvio);
        Assert.Null(fila.ResueltaEl);
    }

    // Cláusula bajo prueba: el reclamo corre bajo la estrategia sin reintento. Con reintento, un fallo transitorio del
    // UPDATE se reejecutaría y el segundo intento reclamaría y ejecutaría; sin él el UPDATE se ve una sola vez y no se ejecuta.
    [Fact]
    public async Task ElReclamoDeLaConfirmacionNoSeReintentaAnteUnFalloTransitorio()
    {
        var e = await PrepararAsync("PropReclamo");
        var id = await SembrarPropuestaAsync(e, tipo: TipoDeAjusteSimulado);
        var ejecutor = new EjecutorQueFalla(null);
        var interceptor = new InterceptorQueRompeLaPrimeraEscritura("propuestas_asistente", "40001", ClaseDeSentencia.Update);

        await Assert.ThrowsAsync<PostgresException>(() => ServicioConEjecutor(e, ejecutor, interceptor).ConfirmarAsync(id));

        Assert.Equal(1, interceptor.Intentos);
        Assert.Equal(0, ejecutor.Ejecuciones);
        Assert.Equal(EstadosDePropuesta.Pendiente, (await LeerAsync(e.IdTenant, id)).Estado);
    }

    [Fact]
    public async Task UnaPropuestaVencidaNoSeConfirmaYQuedaMarcadaVencida()
    {
        var e = await PrepararAsync("PropVence");
        var id = await SembrarPropuestaAsync(e, vencida: true);

        var respuesta = await e.Admin.PostAsync($"{Base}/{id}/confirmacion", null);

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("propuesta_vencida", (await JsonDeAsync(respuesta)).GetProperty("codigo").GetString());
        Assert.Equal(EstadosDePropuesta.Vencida, (await LeerAsync(e.IdTenant, id)).Estado);
        Assert.Equal(0m, await StockAsync(e.IdTenant, e.IdArticulo));
    }

    // ---- descartar ----------------------------------------------------------------------------

    [Fact]
    public async Task DescartarCierraLaPropuestaSinEjecutarlaYLaConfirmacionPosteriorResponde409()
    {
        var e = await PrepararAsync("PropDescarta");
        var id = await SembrarPropuestaAsync(e);

        var respuesta = await e.Admin.PostAsync($"{Base}/{id}/descarte", null);

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var fila = await LeerAsync(e.IdTenant, id);
        Assert.Equal(EstadosDePropuesta.Descartada, fila.Estado);
        Assert.Equal(e.IdAdmin, fila.IdUsuarioResolvio);
        Assert.Equal(["propuesta.descartada"], await AccionesAsync(e.IdTenant, "propuesta_asistente", id));
        Assert.Equal(0m, await StockAsync(e.IdTenant, e.IdArticulo));
        Assert.Equal(
            HttpStatusCode.Conflict, (await e.Admin.PostAsync($"{Base}/{id}/confirmacion", null)).StatusCode);
    }

    [Fact]
    public async Task ConfirmarYDescartarUnaPropuestaInexistenteResponde404()
    {
        var e = await PrepararAsync("PropNoExiste");

        Assert.Equal(HttpStatusCode.NotFound, (await e.Admin.PostAsync($"{Base}/99999999/confirmacion", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await e.Admin.PostAsync($"{Base}/99999999/descarte", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await e.Admin.GetAsync($"{Base}/99999999")).StatusCode);
    }

    [Fact]
    public async Task UnaPropuestaDeOtroTenantResponde404()
    {
        var a = await PrepararAsync("PropTenantA");
        var b = await PrepararAsync("PropTenantB");
        var idDeB = await SembrarPropuestaAsync(b);

        Assert.Equal(HttpStatusCode.NotFound, (await a.Admin.GetAsync($"{Base}/{idDeB}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await a.Admin.PostAsync($"{Base}/{idDeB}/confirmacion", null)).StatusCode);
        Assert.Equal(EstadosDePropuesta.Pendiente, (await LeerAsync(b.IdTenant, idDeB)).Estado);
    }

    // ---- quién ve qué -------------------------------------------------------------------------

    [Fact]
    public async Task UnSupervisorNoVeNiResuelveLosTiposQueExigenLaPoliticaDelAdmin()
    {
        var e = await PrepararAsync("PropSupervisor");
        var id = await SembrarPropuestaAsync(e);

        var lista = await JsonDeAsync(await e.Supervisor.GetAsync(Base));

        Assert.Equal(0, lista.GetProperty("total").GetInt32());
        Assert.Equal(HttpStatusCode.NotFound, (await e.Supervisor.GetAsync($"{Base}/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await e.Supervisor.PostAsync($"{Base}/{id}/confirmacion", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await e.Supervisor.PostAsync($"{Base}/{id}/descarte", null)).StatusCode);
        Assert.Equal(EstadosDePropuesta.Pendiente, (await LeerAsync(e.IdTenant, id)).Estado);
        Assert.Equal(0m, await StockAsync(e.IdTenant, e.IdArticulo));
    }

    [Fact]
    public async Task UnSupervisorEntraALaBandejaPeroUnVendedorNo()
    {
        var e = await PrepararAsync("PropRoles");

        Assert.Equal(HttpStatusCode.OK, (await e.Supervisor.GetAsync(Base)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await e.Vendedor.GetAsync(Base)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await e.Vendedor.PostAsync($"{Base}/1/confirmacion", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await e.Vendedor.PostAsync($"{Base}/1/descarte", null)).StatusCode);
    }

    [Fact]
    public async Task UnTipoSinEjecutorRegistradoNoApareceParaNadie()
    {
        var e = await PrepararAsync("PropTipoViejo");
        var id = await SembrarPropuestaAsync(e, tipo: "operacion_retirada");

        var lista = await JsonDeAsync(await e.Admin.GetAsync(Base));

        Assert.Equal(0, lista.GetProperty("total").GetInt32());
        Assert.Equal(HttpStatusCode.NotFound, (await e.Admin.GetAsync($"{Base}/{id}")).StatusCode);
    }

    // ---- grilla -------------------------------------------------------------------------------

    [Fact]
    public async Task LaGrillaFiltraPorEstadoInformaVencidaLaPendienteConElPlazoCumplidoYOrdenaPorCadaColumna()
    {
        var e = await PrepararAsync("PropGrilla");
        var pendiente = await SembrarPropuestaAsync(e);
        var vencida = await SembrarPropuestaAsync(e, vencida: true);
        var descartada = await SembrarPropuestaAsync(e);
        await e.Admin.PostAsync($"{Base}/{descartada}/descarte", null);

        static int[] Ids(JsonElement pagina) =>
            [.. pagina.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetInt32())];

        Assert.Equal([pendiente], Ids(await JsonDeAsync(await e.Admin.GetAsync($"{Base}?estado=pendiente"))));
        Assert.Equal([vencida], Ids(await JsonDeAsync(await e.Admin.GetAsync($"{Base}?estado=vencida"))));
        Assert.Equal([descartada], Ids(await JsonDeAsync(await e.Admin.GetAsync($"{Base}?estado=descartada"))));
        Assert.Empty(Ids(await JsonDeAsync(await e.Admin.GetAsync($"{Base}?estado=confirmada"))));
        Assert.Equal(3, (await JsonDeAsync(await e.Admin.GetAsync(Base))).GetProperty("total").GetInt32());

        var estadoDeLaVencida = (await JsonDeAsync(await e.Admin.GetAsync($"{Base}/{vencida}"))).GetProperty("estado").GetString();
        Assert.Equal("vencida", estadoDeLaVencida);

        foreach (var columna in ServicioDePropuestasAsistente.ColumnasDeOrden.Keys)
        {
            var ascendente = await JsonDeAsync(await e.Admin.GetAsync($"{Base}?orden={columna}&direccion=ascendente"));
            var descendente = await JsonDeAsync(await e.Admin.GetAsync($"{Base}?orden={columna}&direccion=descendente"));
            Assert.Equal(3, ascendente.GetProperty("total").GetInt32());
            Assert.Equal(3, descendente.GetProperty("total").GetInt32());
        }

        var porId = Ids(await JsonDeAsync(await e.Admin.GetAsync($"{Base}?orden=id&direccion=descendente")));
        Assert.Equal([descartada, vencida, pendiente], porId);
    }

    [Fact]
    public async Task LaGrillaOrdenaPorAutorPorSuNombreDeUsuarioEnAmbosSentidos()
    {
        var e = await PrepararAsync("PropAutor");
        int idSupervisor;
        await using (var db = Db(e.IdTenant))
        {
            idSupervisor = await db.Usuarios.Where(u => u.NombreUsuario == "supervisora").Select(u => u.Id).SingleAsync();
        }

        var delSupervisor = await SembrarPropuestaAsync(e, idAutor: idSupervisor);
        var delAdmin = await SembrarPropuestaAsync(e);
        string nombreAdmin;
        await using (var db = Db(e.IdTenant))
        {
            nombreAdmin = await db.Usuarios.Where(u => u.Id == e.IdAdmin).Select(u => u.NombreUsuario).SingleAsync();
        }

        var primeroAsc = (await JsonDeAsync(await e.Admin.GetAsync($"{Base}?orden=autor&direccion=ascendente")))
            .GetProperty("items")[0].GetProperty("id").GetInt32();
        var primeroDesc = (await JsonDeAsync(await e.Admin.GetAsync($"{Base}?orden=autor&direccion=descendente")))
            .GetProperty("items")[0].GetProperty("id").GetInt32();

        var esperadoAsc = string.CompareOrdinal(nombreAdmin, "supervisora") < 0 ? delAdmin : delSupervisor;
        var esperadoDesc = esperadoAsc == delAdmin ? delSupervisor : delAdmin;
        Assert.Equal(esperadoAsc, primeroAsc);
        Assert.Equal(esperadoDesc, primeroDesc);
    }

    [Fact]
    public async Task LaGrillaRechazaUnOrdenUnEstadoOUnLimiteInvalidos()
    {
        var e = await PrepararAsync("PropInvalidos");

        Assert.Equal(HttpStatusCode.BadRequest, (await e.Admin.GetAsync($"{Base}?orden=rara")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await e.Admin.GetAsync($"{Base}?estado=rara")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await e.Admin.GetAsync($"{Base}?limite=0")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await e.Admin.GetAsync($"{Base}?limite=101")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await e.Admin.GetAsync($"{Base}?pagina=0")).StatusCode);
    }

    [Fact]
    public async Task LaGrillaPaginaYFiltraPorResumenYTipo()
    {
        var e = await PrepararAsync("PropPagina");
        await SembrarPropuestaAsync(e);
        await SembrarPropuestaAsync(e);
        await SembrarPropuestaAsync(e);

        var pagina = await JsonDeAsync(await e.Admin.GetAsync($"{Base}?limite=2&pagina=2"));

        Assert.Equal(3, pagina.GetProperty("total").GetInt32());
        Assert.Single(pagina.GetProperty("items").EnumerateArray());
        Assert.Equal(
            3, (await JsonDeAsync(await e.Admin.GetAsync($"{Base}?resumen=yerba&tipo=ajuste_de_stock"))).GetProperty("total").GetInt32());
        Assert.Equal(
            0, (await JsonDeAsync(await e.Admin.GetAsync($"{Base}?resumen=cafe"))).GetProperty("total").GetInt32());
        Assert.Equal(
            0, (await JsonDeAsync(await e.Admin.GetAsync($"{Base}?tipo=otro"))).GetProperty("total").GetInt32());
    }
}
