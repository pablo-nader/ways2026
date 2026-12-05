using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Usuarios;
using Ways.Domain.Common;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;
using Ways.Infrastructure.Seguridad;

namespace Ways.Application.Tests.Usuarios;

/// <summary>
/// Autoservicio de perfil (<see cref="ServicioDePerfil"/>) sobre InMemory: sin transacciones ni locks,
/// así que corre completo acá. La separación real de RLS y las unicidades contra Postgres se prueban en
/// <c>PerfilEndpointsTests</c>.
/// </summary>
public class ServicioDePerfilTests
{
    private static readonly DateTimeOffset Ahora = new(2026, 8, 1, 12, 0, 0, TimeSpan.Zero);
    private const string Password = "una-contraseña-larga";

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private sealed class ContextoFijo(RolConocido rol, int usuarioId, int? idTenant) : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId { get; } = usuarioId;
        public string NombreUsuario => "actor-de-prueba";
        public RolConocido Rol { get; } = rol;
        public int? IdTenant { get; } = idTenant;
    }

    private static WaysDbContext CrearContexto(string nombreDeBase, ITenantActual tenantActual) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(nombreDeBase).Options, tenantActual);

    private static ServicioDePerfil CrearServicio(string nombreDeBase, Usuario actor)
    {
        ITenantActual tenantActual = actor.IdTenant is int idTenant
            ? new TenantActualFijo(ModoDeAcceso.Tenant, idTenant)
            : TenantActualFijo.Plataforma;
        var contexto = new ContextoFijo((RolConocido)actor.RolId, actor.Id, actor.IdTenant);
        var db = CrearContexto(nombreDeBase, tenantActual);
        var reloj = new RelojFijo(Ahora.AddMinutes(5));

        return new ServicioDePerfil(
            db,
            CrearContexto(nombreDeBase, TenantActualFijo.Plataforma),
            new HasheadorPbkdf2(),
            reloj,
            contexto,
            new ServicioDeAuditoria(db, reloj, contexto));
    }

    private static async Task<Usuario> SembrarUsuarioAsync(
        string nombreDeBase, int? idTenant, string usuario, string mail, RolConocido rol = RolConocido.Vendedor)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        var hasheador = new HasheadorPbkdf2();

        if (!await siembra.Roles.AnyAsync())
        {
            foreach (var r in Enum.GetValues<RolConocido>())
            {
                siembra.Roles.Add(new Rol { Id = (int)r, Nombre = r.ToString(), CreatedAt = Ahora, UpdatedAt = Ahora });
            }
        }

        var entidad = new Usuario
        {
            IdTenant = idTenant,
            NombreUsuario = usuario,
            Mail = mail,
            RolId = (int)rol,
            PasswordHash = hasheador.Hashear(Password),
            PasswordAlgoritmo = hasheador.Algoritmo,
            PasswordActualizadoEl = Ahora,
            CreatedAt = Ahora,
            UpdatedAt = Ahora
        };

        siembra.Usuarios.Add(entidad);
        await siembra.SaveChangesAsync();
        return entidad;
    }

    private static async Task<Usuario> LeerAsync(string nombreDeBase, int id)
    {
        await using var db = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);
        return await db.Usuarios.IgnoreQueryFilters().SingleAsync(u => u.Id == id);
    }

    [Fact]
    public async Task ElPerfilDevuelveLosDatosDeLaCuentaEnSesion()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test", RolConocido.Supervisor);

        var perfil = await CrearServicio(bd, yo).ObtenerAsync();

        Assert.Equal("ana", perfil.Usuario);
        Assert.Equal("ana@t1.test", perfil.Mail);
        Assert.Equal("Supervisor", perfil.Rol);
        Assert.Null(perfil.UltimaConexion);
        Assert.Equal(Ahora, perfil.PasswordActualizadaEl);
    }

    [Fact]
    public async Task ActualizarCambiaUsuarioYMailSoloDeLaCuentaPropiaYAudita()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var otro = await SembrarUsuarioAsync(bd, 1, "beto", "beto@t1.test");

        var perfil = await CrearServicio(bd, yo).ActualizarAsync(new ActualizarPerfil("  ana2  ", " ana2@t1.test "));

        Assert.Equal("ana2", perfil.Usuario);
        Assert.Equal("ana2@t1.test", perfil.Mail);
        Assert.Equal("ana2", (await LeerAsync(bd, yo.Id)).NombreUsuario);
        Assert.Equal("beto", (await LeerAsync(bd, otro.Id)).NombreUsuario);

        await using var db = CrearContexto(bd, TenantActualFijo.Plataforma);
        var fila = await db.Auditoria.SingleAsync(a => a.IdEntidad == yo.Id);
        Assert.Equal("usuario.actualizacion", fila.Accion);
        Assert.Equal(1, fila.IdTenant);
    }

    [Fact]
    public async Task UnaCuentaDePlataformaActualizaSuPerfilSinFilaDeAuditoria()
    {
        var bd = Guid.NewGuid().ToString();
        var root = await SembrarUsuarioAsync(bd, null, "root", "root@ways.test", RolConocido.Root);

        var perfil = await CrearServicio(bd, root).ActualizarAsync(new ActualizarPerfil("root", "root2@ways.test"));

        Assert.Equal("root2@ways.test", perfil.Mail);
        await using var db = CrearContexto(bd, TenantActualFijo.Plataforma);
        Assert.False(await db.Auditoria.AnyAsync());
    }

    [Theory]
    [InlineData("", "a@b.test", "usuario_requerido")]
    [InlineData("   ", "a@b.test", "usuario_requerido")]
    [InlineData("ana", "", "mail_requerido")]
    public async Task ActualizarExigeUsuarioYMail(string usuario, string mail, string codigo)
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => CrearServicio(bd, yo).ActualizarAsync(new ActualizarPerfil(usuario, mail)));

        Assert.Equal(codigo, error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task ActualizarRechazaUsuarioYMailMuyLargos()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var servicio = CrearServicio(bd, yo);

        var usuarioLargo = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.ActualizarAsync(new ActualizarPerfil(new string('u', 41), "ana@t1.test")));
        var mailLargo = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.ActualizarAsync(new ActualizarPerfil("ana", new string('m', 256))));

        Assert.Equal("usuario_muy_largo", usuarioLargo.Codigo);
        Assert.Equal("mail_muy_largo", mailLargo.Codigo);
    }

    [Fact]
    public async Task ActualizarRechazaUnUsuarioYaTomadoEnElMismoTenant()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        await SembrarUsuarioAsync(bd, 1, "beto", "beto@t1.test");

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => CrearServicio(bd, yo).ActualizarAsync(new ActualizarPerfil("beto", "ana@t1.test")));

        Assert.Equal("usuario_duplicado", error.Codigo);
        Assert.Equal(409, error.EstadoHttp);
    }

    [Fact]
    public async Task ActualizarPermiteUnUsuarioQueOtroTenantYaTiene()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        await SembrarUsuarioAsync(bd, 2, "beto", "beto@t2.test");

        var perfil = await CrearServicio(bd, yo).ActualizarAsync(new ActualizarPerfil("beto", "ana@t1.test"));

        Assert.Equal("beto", perfil.Usuario);
    }

    [Fact]
    public async Task ActualizarRechazaUnMailQueTieneOtroTenant()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        await SembrarUsuarioAsync(bd, 2, "beto", "beto@t2.test");

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => CrearServicio(bd, yo).ActualizarAsync(new ActualizarPerfil("ana", "beto@t2.test")));

        Assert.Equal("mail_duplicado", error.Codigo);
        Assert.Equal(409, error.EstadoHttp);
    }

    [Fact]
    public async Task ConservarMiPropioUsuarioYMailNoEsUnDuplicado()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");

        var perfil = await CrearServicio(bd, yo).ActualizarAsync(new ActualizarPerfil("ana", "ana@t1.test"));

        Assert.Equal("ana", perfil.Usuario);
    }

    [Fact]
    public async Task CambiarPasswordConLaActualCorrectaReemplazaElHashYAudita()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var servicio = CrearServicio(bd, yo);

        await servicio.CambiarPasswordAsync(new CambiarPasswordPropia(Password, "otra-contraseña-larga"));

        var luego = await LeerAsync(bd, yo.Id);
        var hasheador = new HasheadorPbkdf2();
        Assert.NotEqual(ResultadoVerificacion.Invalida, hasheador.Verificar(luego.PasswordHash, "otra-contraseña-larga"));
        Assert.Equal(ResultadoVerificacion.Invalida, hasheador.Verificar(luego.PasswordHash, Password));
        Assert.Equal(Ahora.AddMinutes(5), luego.PasswordActualizadoEl);

        await using var db = CrearContexto(bd, TenantActualFijo.Plataforma);
        var fila = await db.Auditoria.SingleAsync(a => a.IdEntidad == yo.Id);
        Assert.Equal("usuario.password", fila.Accion);
        Assert.DoesNotContain(luego.PasswordHash, fila.ValorNuevo);
    }

    [Fact]
    public async Task CambiarPasswordConLaActualCorrectaDejaElContadorEnCero()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var servicio = CrearServicio(bd, yo);

        await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CambiarPasswordAsync(new CambiarPasswordPropia("incorrecta", "otra-contraseña-larga")));
        Assert.Equal(1, (await LeerAsync(bd, yo.Id)).IntentosFallidos);

        await servicio.CambiarPasswordAsync(new CambiarPasswordPropia(Password, "otra-contraseña-larga"));

        var luego = await LeerAsync(bd, yo.Id);
        Assert.Equal(0, luego.IntentosFallidos);
        Assert.Null(luego.UltimoIntentoFallido);
    }

    [Fact]
    public async Task UnaPasswordActualIncorrectaCuentaComoIntentoFallidoYNoCambiaNada()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var antes = await LeerAsync(bd, yo.Id);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => CrearServicio(bd, yo).CambiarPasswordAsync(new CambiarPasswordPropia("incorrecta", "otra-contraseña-larga")));

        Assert.Equal("credenciales_invalidas", error.Codigo);
        Assert.Equal("La contraseña actual es incorrecta.", error.Message);
        var luego = await LeerAsync(bd, yo.Id);
        Assert.Equal(1, luego.IntentosFallidos);
        Assert.Equal(antes.PasswordHash, luego.PasswordHash);
        Assert.Equal(EstadoUsuario.Activo, luego.Estado);

        await using var db = CrearContexto(bd, TenantActualFijo.Plataforma);
        Assert.False(await db.Auditoria.AnyAsync());
    }

    [Fact]
    public async Task ElQuintoIntentoFallidoBloqueaLaCuenta()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var servicio = CrearServicio(bd, yo);

        for (var i = 0; i < PoliticaDeRoles.UmbralBloqueoPorIntentosFallidos; i++)
        {
            await Assert.ThrowsAsync<ErrorDominio>(
                () => servicio.CambiarPasswordAsync(new CambiarPasswordPropia("incorrecta", "otra-contraseña-larga")));
        }

        var luego = await LeerAsync(bd, yo.Id);
        Assert.Equal(EstadoUsuario.Bloqueado, luego.Estado);
        Assert.Equal(PoliticaDeRoles.UmbralBloqueoPorIntentosFallidos, luego.IntentosFallidos);
    }

    [Theory]
    [InlineData("")]
    [InlineData("corta")]
    [InlineData("1234567")]
    public async Task UnaPasswordNuevaDeMenosDeOchoCaracteresEsDebil(string nueva)
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var antes = await LeerAsync(bd, yo.Id);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => CrearServicio(bd, yo).CambiarPasswordAsync(new CambiarPasswordPropia(Password, nueva)));

        Assert.Equal("password_debil", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
        Assert.Equal(antes.PasswordHash, (await LeerAsync(bd, yo.Id)).PasswordHash);
    }

    [Fact]
    public async Task LaPasswordNuevaPuedeSerIgualALaActual()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");

        await CrearServicio(bd, yo).CambiarPasswordAsync(new CambiarPasswordPropia(Password, Password));

        Assert.Equal(Ahora.AddMinutes(5), (await LeerAsync(bd, yo.Id)).PasswordActualizadoEl);
    }

    [Fact]
    public async Task CambiarPasswordNoTocaLaCuentaDeOtroUsuario()
    {
        var bd = Guid.NewGuid().ToString();
        var yo = await SembrarUsuarioAsync(bd, 1, "ana", "ana@t1.test");
        var otro = await SembrarUsuarioAsync(bd, 1, "beto", "beto@t1.test");
        var hashDelOtro = otro.PasswordHash;

        await CrearServicio(bd, yo).CambiarPasswordAsync(new CambiarPasswordPropia(Password, "otra-contraseña-larga"));

        Assert.Equal(hashDelOtro, (await LeerAsync(bd, otro.Id)).PasswordHash);
    }

    [Fact]
    public async Task UnaCuentaDePlataformaCambiaSuPasswordSinFilaDeAuditoria()
    {
        var bd = Guid.NewGuid().ToString();
        var root = await SembrarUsuarioAsync(bd, null, "root", "root@ways.test", RolConocido.Root);

        await CrearServicio(bd, root).CambiarPasswordAsync(new CambiarPasswordPropia(Password, "otra-contraseña-larga"));

        await using var db = CrearContexto(bd, TenantActualFijo.Plataforma);
        Assert.False(await db.Auditoria.AnyAsync());
    }
}
