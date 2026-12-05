using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Usuarios;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// Autoservicio de perfil (<c>GET/PUT /api/auth/perfil</c>, <c>POST /api/auth/cambiar-password</c>) contra
/// Postgres real: el unique de <c>usuario</c> por tenant, el de <c>mail</c> global bajo RLS, el bloqueo por
/// intentos fallidos y que ninguna llamada pueda tocar otra cuenta.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PerfilEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Password = "una-contraseña-larga";

    private async Task<int> SembrarTenantAsync(string nombre)
    {
        using var _ = fixture.CreateClient();
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        var ahora = DateTimeOffset.UtcNow;
        var tenant = new Tenant { Nombre = nombre, Estado = EstadoTenant.Activo, CreatedAt = ahora, UpdatedAt = ahora };
        db.Tenants.Add(tenant);
        await db.SaveChangesAsync();
        return tenant.Id;
    }

    private async Task<int> SembrarUsuarioAsync(
        int idTenant, string usuario, string mail, RolConocido rol = RolConocido.Vendedor)
    {
        var hasheador = new HasheadorPbkdf2();
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        var ahora = DateTimeOffset.UtcNow.AddDays(-1);
        var entidad = new Usuario
        {
            IdTenant = idTenant,
            NombreUsuario = usuario,
            Mail = mail,
            RolId = (int)rol,
            PasswordHash = hasheador.Hashear(Password),
            PasswordAlgoritmo = hasheador.Algoritmo,
            PasswordActualizadoEl = ahora,
            CreatedAt = ahora,
            UpdatedAt = ahora
        };
        db.Usuarios.Add(entidad);
        await db.SaveChangesAsync();
        return entidad.Id;
    }

    private async Task<HttpClient> LoguearAsync(string mail, string password = Password)
    {
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private async Task<Usuario> LeerAsync(int id)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.Usuarios.IgnoreQueryFilters().AsNoTracking().SingleAsync(u => u.Id == id);
    }

    private static async Task<string?> CodigoAsync(HttpResponseMessage respuesta) =>
        (await respuesta.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString();

    [Fact]
    public async Task ElPerfilDevuelveLaCuentaEnSesion()
    {
        var tenant = await SembrarTenantAsync("PerfilGet");
        await SembrarUsuarioAsync(tenant, "ana", "perfil-get@ways.test", RolConocido.Supervisor);
        using var cliente = await LoguearAsync("perfil-get@ways.test");

        var respuesta = await cliente.GetAsync("/api/auth/perfil");

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var perfil = await respuesta.Content.ReadFromJsonAsync<PerfilDeUsuario>();
        Assert.NotNull(perfil);
        Assert.Equal("ana", perfil.Usuario);
        Assert.Equal("perfil-get@ways.test", perfil.Mail);
        Assert.Equal("supervisor", perfil.Rol);
        Assert.NotNull(perfil.UltimaConexion);
    }

    [Fact]
    public async Task SinSesionLasTresRutasDevuelven401()
    {
        using var cliente = fixture.CreateClient();

        var get = await cliente.GetAsync("/api/auth/perfil");
        var put = await cliente.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil("x", "x@ways.test"));
        var post = await cliente.PostAsJsonAsync("/api/auth/cambiar-password", new CambiarPasswordPropia(Password, "otra-contraseña-larga"));

        Assert.Equal(HttpStatusCode.Unauthorized, get.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, put.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, post.StatusCode);
    }

    [Fact]
    public async Task ElRootDePlataformaLeeYActualizaSuPerfilSinAuditoria()
    {
        using var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("test@test.com", "root"));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var perfil = await cliente.GetFromJsonAsync<PerfilDeUsuario>("/api/auth/perfil");
        Assert.NotNull(perfil);
        Assert.Equal("root", perfil.Rol);

        // Mismos valores: no se altera la cuenta semilla que usan las demás pruebas.
        var respuesta = await cliente.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil(perfil.Usuario, perfil.Mail));

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        var yo = await cliente.GetFromJsonAsync<UsuarioAutenticado>("/api/auth/me");
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        Assert.False(await db.Auditoria.AnyAsync(a => a.IdActor == yo!.Id && a.Accion == "usuario.actualizacion"));
    }

    [Fact]
    public async Task ActualizarElPerfilCambiaSoloLaCuentaPropiaYQuedaAuditado()
    {
        var tenant = await SembrarTenantAsync("PerfilPut");
        var idYo = await SembrarUsuarioAsync(tenant, "ana", "perfil-put@ways.test");
        var idOtro = await SembrarUsuarioAsync(tenant, "beto", "perfil-put-beto@ways.test");
        using var cliente = await LoguearAsync("perfil-put@ways.test");

        var respuesta = await cliente.PutAsJsonAsync(
            "/api/auth/perfil", new ActualizarPerfil("ana-nueva", "perfil-put-nuevo@ways.test"));

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        var perfil = await respuesta.Content.ReadFromJsonAsync<PerfilDeUsuario>();
        Assert.Equal("ana-nueva", perfil!.Usuario);
        Assert.Equal("perfil-put-nuevo@ways.test", perfil.Mail);
        Assert.Equal("ana-nueva", (await LeerAsync(idYo)).NombreUsuario);
        Assert.Equal("beto", (await LeerAsync(idOtro)).NombreUsuario);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var fila = await db.Auditoria.SingleAsync(a => a.IdEntidad == idYo && a.Accion == "usuario.actualizacion");
        Assert.Equal(tenant, fila.IdTenant);
        Assert.Equal(idYo, fila.IdActor);
    }

    [Fact]
    public async Task UnUsuarioYaTomadoEnElMismoTenantDevuelve409()
    {
        var tenant = await SembrarTenantAsync("PerfilDupUsuario");
        await SembrarUsuarioAsync(tenant, "beto", "perfil-dup-u-beto@ways.test");
        await SembrarUsuarioAsync(tenant, "ana", "perfil-dup-u@ways.test");
        using var cliente = await LoguearAsync("perfil-dup-u@ways.test");

        var respuesta = await cliente.PutAsJsonAsync(
            "/api/auth/perfil", new ActualizarPerfil("beto", "perfil-dup-u@ways.test"));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("usuario_duplicado", await CodigoAsync(respuesta));
    }

    [Fact]
    public async Task ElMismoUsuarioQueTieneOtroTenantEsPermitido()
    {
        var tenantA = await SembrarTenantAsync("PerfilMismoUsuarioA");
        var tenantB = await SembrarTenantAsync("PerfilMismoUsuarioB");
        await SembrarUsuarioAsync(tenantA, "compartido", "perfil-mismo-u-a@ways.test");
        await SembrarUsuarioAsync(tenantB, "ana", "perfil-mismo-u-b@ways.test");
        using var cliente = await LoguearAsync("perfil-mismo-u-b@ways.test");

        var respuesta = await cliente.PutAsJsonAsync(
            "/api/auth/perfil", new ActualizarPerfil("compartido", "perfil-mismo-u-b@ways.test"));

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
    }

    [Fact]
    public async Task UnMailQueTieneOtroTenantDevuelve409()
    {
        var tenantA = await SembrarTenantAsync("PerfilDupMailA");
        var tenantB = await SembrarTenantAsync("PerfilDupMailB");
        await SembrarUsuarioAsync(tenantA, "ana", "perfil-dup-m-a@ways.test");
        await SembrarUsuarioAsync(tenantB, "beto", "perfil-dup-m-b@ways.test");
        using var cliente = await LoguearAsync("perfil-dup-m-b@ways.test");

        var respuesta = await cliente.PutAsJsonAsync(
            "/api/auth/perfil", new ActualizarPerfil("beto", "perfil-dup-m-a@ways.test"));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("mail_duplicado", await CodigoAsync(respuesta));
    }

    /// <summary>Carrera real contra el índice único de <c>mail</c>: los dos pre-chequeos pasan porque ninguna
    /// de las dos escrituras hizo commit, y la que pierde recibe el 23505 de <c>ux_usuarios_mail</c> traducido
    /// por <c>ManejadorDeErrores</c>, no un 500.</summary>
    [Fact]
    public async Task DosPerfilesQueTomanElMismoMailALaVezDejanUnoSolo409()
    {
        var tenantA = await SembrarTenantAsync("PerfilCarreraMailA");
        var tenantB = await SembrarTenantAsync("PerfilCarreraMailB");
        await SembrarUsuarioAsync(tenantA, "ana", "perfil-carrera-m-a@ways.test");
        await SembrarUsuarioAsync(tenantB, "beto", "perfil-carrera-m-b@ways.test");
        using var clienteA = await LoguearAsync("perfil-carrera-m-a@ways.test");
        using var clienteB = await LoguearAsync("perfil-carrera-m-b@ways.test");

        var respuestas = await Task.WhenAll(
            clienteA.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil("ana", "perfil-carrera-m@ways.test")),
            clienteB.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil("beto", "perfil-carrera-m@ways.test")));

        Assert.Single(respuestas, r => r.StatusCode == HttpStatusCode.OK);
        var perdedora = Assert.Single(respuestas, r => r.StatusCode == HttpStatusCode.Conflict);
        Assert.Equal("mail_duplicado", await CodigoAsync(perdedora));
    }

    /// <summary>Misma carrera contra <c>ux_usuarios_usuario</c>: dos cuentas del MISMO tenant toman el mismo
    /// nombre con mails distintos.</summary>
    [Fact]
    public async Task DosPerfilesDelMismoTenantQueTomanElMismoUsuarioALaVezDejanUnoSolo409()
    {
        var tenant = await SembrarTenantAsync("PerfilCarreraUsuario");
        await SembrarUsuarioAsync(tenant, "ana", "perfil-carrera-u-a@ways.test");
        await SembrarUsuarioAsync(tenant, "beto", "perfil-carrera-u-b@ways.test");
        using var clienteA = await LoguearAsync("perfil-carrera-u-a@ways.test");
        using var clienteB = await LoguearAsync("perfil-carrera-u-b@ways.test");

        var respuestas = await Task.WhenAll(
            clienteA.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil("nombre-disputado", "perfil-carrera-u-a@ways.test")),
            clienteB.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil("nombre-disputado", "perfil-carrera-u-b@ways.test")));

        Assert.Single(respuestas, r => r.StatusCode == HttpStatusCode.OK);
        var perdedora = Assert.Single(respuestas, r => r.StatusCode == HttpStatusCode.Conflict);
        Assert.Equal("usuario_duplicado", await CodigoAsync(perdedora));
    }

    [Fact]
    public async Task CambiarLaPasswordPermiteEntrarConLaNuevaYActualizaLaFecha()
    {
        var tenant = await SembrarTenantAsync("PerfilPassOk");
        var id = await SembrarUsuarioAsync(tenant, "ana", "perfil-pass-ok@ways.test");
        var antes = (await LeerAsync(id)).PasswordActualizadoEl;
        using var cliente = await LoguearAsync("perfil-pass-ok@ways.test");

        var respuesta = await cliente.PostAsJsonAsync(
            "/api/auth/cambiar-password", new CambiarPasswordPropia(Password, "otra-contraseña-larga"));

        Assert.Equal(HttpStatusCode.NoContent, respuesta.StatusCode);
        Assert.True((await LeerAsync(id)).PasswordActualizadoEl > antes);
        var perfil = await cliente.GetFromJsonAsync<PerfilDeUsuario>("/api/auth/perfil");
        Assert.True(perfil!.PasswordActualizadaEl > antes);

        using var viejo = fixture.CreateClient();
        var conLaVieja = await viejo.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("perfil-pass-ok@ways.test", Password));
        Assert.Equal(HttpStatusCode.Unauthorized, conLaVieja.StatusCode);
        using var nuevo = await LoguearAsync("perfil-pass-ok@ways.test", "otra-contraseña-larga");

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var fila = await db.Auditoria.SingleAsync(a => a.IdEntidad == id && a.Accion == "usuario.password");
        Assert.Equal(tenant, fila.IdTenant);
    }

    [Fact]
    public async Task UnaPasswordNuevaCortaDevuelve400YNoCambiaNada()
    {
        var tenant = await SembrarTenantAsync("PerfilPassCorta");
        var id = await SembrarUsuarioAsync(tenant, "ana", "perfil-pass-corta@ways.test");
        var hashAntes = (await LeerAsync(id)).PasswordHash;
        using var cliente = await LoguearAsync("perfil-pass-corta@ways.test");

        var respuesta = await cliente.PostAsJsonAsync(
            "/api/auth/cambiar-password", new CambiarPasswordPropia(Password, "corta"));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("password_debil", await CodigoAsync(respuesta));
        Assert.Equal(hashAntes, (await LeerAsync(id)).PasswordHash);
    }

    [Fact]
    public async Task UnaPasswordActualIncorrectaSumaIntentosYAlQuintoBloqueaLaCuentaYCortaLaSesion()
    {
        var tenant = await SembrarTenantAsync("PerfilPassBloqueo");
        var id = await SembrarUsuarioAsync(tenant, "ana", "perfil-pass-bloqueo@ways.test");
        var hashAntes = (await LeerAsync(id)).PasswordHash;
        using var cliente = await LoguearAsync("perfil-pass-bloqueo@ways.test");

        var primera = await cliente.PostAsJsonAsync(
            "/api/auth/cambiar-password", new CambiarPasswordPropia("incorrecta", "otra-contraseña-larga"));

        Assert.Equal(HttpStatusCode.UnprocessableEntity, primera.StatusCode);
        Assert.Equal("credenciales_invalidas", await CodigoAsync(primera));
        Assert.Equal(1, (await LeerAsync(id)).IntentosFallidos);

        for (var i = 1; i < PoliticaDeRoles.UmbralBloqueoPorIntentosFallidos; i++)
        {
            await cliente.PostAsJsonAsync(
                "/api/auth/cambiar-password", new CambiarPasswordPropia("incorrecta", "otra-contraseña-larga"));
        }

        var luego = await LeerAsync(id);
        Assert.Equal(EstadoUsuario.Bloqueado, luego.Estado);
        Assert.Equal(PoliticaDeRoles.UmbralBloqueoPorIntentosFallidos, luego.IntentosFallidos);
        Assert.Equal(hashAntes, luego.PasswordHash);

        // La sesión abierta deja de valer y el login con la contraseña correcta ya no entra.
        Assert.Equal(HttpStatusCode.Unauthorized, (await cliente.GetAsync("/api/auth/perfil")).StatusCode);
        using var otro = fixture.CreateClient();
        var login = await otro.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("perfil-pass-bloqueo@ways.test", Password));
        Assert.Equal(HttpStatusCode.Forbidden, login.StatusCode);
        Assert.Equal("usuario_bloqueado", await CodigoAsync(login));
    }

    [Fact]
    public async Task CambiarLaPasswordNoAfectaLaCuentaDeOtroUsuario()
    {
        var tenant = await SembrarTenantAsync("PerfilAjena");
        await SembrarUsuarioAsync(tenant, "ana", "perfil-ajena-a@ways.test", RolConocido.Admin);
        var idOtro = await SembrarUsuarioAsync(tenant, "beto", "perfil-ajena-b@ways.test");
        var antes = await LeerAsync(idOtro);
        using var cliente = await LoguearAsync("perfil-ajena-a@ways.test");

        await cliente.PostAsJsonAsync("/api/auth/cambiar-password", new CambiarPasswordPropia("incorrecta", "otra-contraseña-larga"));
        await cliente.PostAsJsonAsync("/api/auth/cambiar-password", new CambiarPasswordPropia(Password, "otra-contraseña-larga"));
        await cliente.PutAsJsonAsync("/api/auth/perfil", new ActualizarPerfil("ana2", "perfil-ajena-a@ways.test"));

        var despues = await LeerAsync(idOtro);
        Assert.Equal(antes.PasswordHash, despues.PasswordHash);
        Assert.Equal(antes.NombreUsuario, despues.NombreUsuario);
        Assert.Equal(antes.Mail, despues.Mail);
        Assert.Equal(0, despues.IntentosFallidos);
    }
}
