using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Dispositivos;
using Ways.Application.Faltantes;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Faltantes;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// Faltantes: alta y listado del POS (<c>/api/pos/faltantes</c>) y gestión del back office (<c>/api/faltantes</c>).
/// Requieren Docker.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class FaltantesEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Password = "una-contraseña-de-prueba";
    private const string CookieDispositivo = "ways.dispositivo";

    private static readonly JsonSerializerOptions OpcionesJson = new() { PropertyNameCaseInsensitive = true };

    private sealed record Caja(HttpClient Cliente, int IdPuntoVenta, int IdDispositivo, string Usuario, int IdUsuario);

    private sealed record Escenario(int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, Caja Caja);

    // ---- siembra --------------------------------------------------------------------------------

    private async Task<Escenario> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("test@test.com", "root"));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var alta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Escritorio));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var resultado = (await alta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var login = await admin.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var caja = await VincularCajaAsync(admin, resultado.IdTenant, resultado.IdPuntoVenta, "uno");

        return new Escenario(resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, caja);
    }

    private async Task<int> SembrarUsuarioAsync(int idTenant, string usuario, RolConocido rol)
    {
        var hasheador = new HasheadorPbkdf2();
        var ahora = DateTimeOffset.UtcNow;
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var nuevo = new Usuario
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
        };
        db.Usuarios.Add(nuevo);
        await db.SaveChangesAsync();
        return nuevo.Id;
    }

    private async Task<HttpClient> LoguearAsync(int idTenant, string usuario, RolConocido rol)
    {
        await SembrarUsuarioAsync(idTenant, usuario, rol);
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin($"{usuario}-{idTenant}@ways.test", Password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private async Task<Caja> VincularCajaAsync(HttpClient admin, int idTenant, int idPuntoVenta, string sufijo)
    {
        var alta = await admin.PostAsJsonAsync("/api/dispositivos", new AltaDispositivo(idPuntoVenta, $"Caja {sufijo}"));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var prefijo = $"{CookieDispositivo}=";
        var setCookie = Assert.Single(
            alta.Headers.GetValues("Set-Cookie"), v => v.StartsWith(prefijo, StringComparison.Ordinal));
        var secreto = setCookie[prefijo.Length..setCookie.IndexOf(';')];

        var usuario = $"cajero-{sufijo}";
        var idUsuario = await SembrarUsuarioAsync(idTenant, usuario, RolConocido.Vendedor);

        var cliente = fixture.CreateClient();
        using var solicitud = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login-dispositivo")
        {
            Content = JsonContent.Create(new SolicitudDeLoginDeDispositivo(usuario, Password))
        };
        solicitud.Headers.Add("Cookie", $"{CookieDispositivo}={secreto}");
        var login = await cliente.SendAsync(solicitud);
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        await using var db = Db(idTenant);
        var idDispositivo = await db.Dispositivos.Where(d => d.IdPuntoVenta == idPuntoVenta).Select(d => d.Id).SingleAsync();

        return new Caja(cliente, idPuntoVenta, idDispositivo, usuario, idUsuario);
    }

    private WaysDbContext Db(int idTenant) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));

    private async Task<int> SembrarPuntoVentaAsync(int idTenant, int idEmpresa, string nombre)
    {
        var ahora = DateTimeOffset.UtcNow;
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var puntoVenta = new PuntoVenta
        {
            IdTenant = idTenant, IdEmpresa = idEmpresa, Nombre = nombre, Modo = ModoPuntoVenta.Escritorio,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta);
        await db.SaveChangesAsync();
        return puntoVenta.Id;
    }

    private async Task<int> SembrarEmpresaAsync(int idTenant, string nombre)
    {
        var ahora = DateTimeOffset.UtcNow;
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var empresa = new Empresa { IdTenant = idTenant, RazonSocial = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.Empresas.Add(empresa);
        await db.SaveChangesAsync();
        return empresa.Id;
    }

    private async Task<Articulo> SembrarArticuloAsync(
        int idTenant, string nombre, string codigo, bool disponibleParaTodas = true)
    {
        var ahora = DateTimeOffset.UtcNow;
        await using var db = Db(idTenant);
        var area = new Area { IdTenant = idTenant, Nombre = $"Area-{Guid.NewGuid():N}", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var articulo = new Articulo
        {
            IdTenant = idTenant, CodigoInterno = codigo, Nombre = nombre, IdArea = area.Id,
            IdAlicuotaIva = await db.AlicuotasIva.Select(a => a.Id).FirstAsync(), UnidadVenta = UnidadVenta.Unidad,
            EsProducto = true, DisponibleParaTodas = disponibleParaTodas, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();
        return articulo;
    }

    private async Task DarDeBajaArticuloAsync(int idTenant, int idArticulo)
    {
        await using var db = Db(idTenant);
        var articulo = await db.Articulos.SingleAsync(a => a.Id == idArticulo);
        articulo.DeletedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    // ---- ayudas ---------------------------------------------------------------------------------

    private static SolicitudDeFaltante Texto(string texto, string? observacion = null, DateTimeOffset? fecha = null) =>
        new(Guid.NewGuid(), null, texto, observacion, fecha);

    private static SolicitudDeFaltante DeArticulo(int idArticulo, string? observacion = null, DateTimeOffset? fecha = null) =>
        new(Guid.NewGuid(), idArticulo, null, observacion, fecha);

    private static async Task<T> LeerAsync<T>(HttpResponseMessage respuesta, HttpStatusCode esperado = HttpStatusCode.OK)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, $"{respuesta.StatusCode}: {cuerpo}");
        return JsonSerializer.Deserialize<T>(cuerpo, OpcionesJson)!;
    }

    private static async Task RechazadaAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{respuesta.StatusCode}: {cuerpo}");
        Assert.Equal(codigo, JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString());
    }

    private static Task<HttpResponseMessage> AltaAsync(Caja caja, SolicitudDeFaltante solicitud) =>
        caja.Cliente.PostAsJsonAsync("/api/pos/faltantes", solicitud);

    private static async Task<FaltanteDePos> CrearAsync(Caja caja, SolicitudDeFaltante solicitud) =>
        await LeerAsync<FaltanteDePos>(await AltaAsync(caja, solicitud), HttpStatusCode.Created);

    private static async Task<ListadoDeFaltantesDePos> ListarPosAsync(Caja caja, string consulta = "") =>
        await LeerAsync<ListadoDeFaltantesDePos>(await caja.Cliente.GetAsync($"/api/pos/faltantes{consulta}"));

    private static async Task<IReadOnlyList<GrupoDeFaltantes>> ListarAsync(HttpClient cliente, string consulta = "") =>
        (await LeerAsync<ListadoDeFaltantes>(await cliente.GetAsync($"/api/faltantes{consulta}"))).Grupos;

    private static Task<HttpResponseMessage> ReponerAsync(HttpClient cliente, SolicitudDeRepuesto solicitud) =>
        cliente.PostAsJsonAsync("/api/faltantes/repuesto", solicitud);

    private async Task<List<Faltante>> FilasAsync(int idTenant)
    {
        await using var db = Db(idTenant);
        return await db.Faltantes.IgnoreQueryFilters(["BajaLogica"]).OrderBy(f => f.Id).ToListAsync();
    }

    // ---- alta -----------------------------------------------------------------------------------

    [Fact]
    public async Task ElCajeroAnotaUnArticuloYSeGuardaConLoQueSaleDeSuDispositivo()
    {
        var e = await PrepararAsync("FaltAlta");
        var articulo = await SembrarArticuloAsync(e.IdTenant, "Yerba Suave 1kg", "YER-1");
        var fecha = new DateTimeOffset(2025, 3, 9, 22, 30, 0, TimeSpan.FromHours(-3));
        var solicitud = DeArticulo(articulo.Id, "  de la verde  ", fecha);

        var creado = await CrearAsync(e.Caja, solicitud);

        var fila = Assert.Single(await FilasAsync(e.IdTenant));
        Assert.Equal(
            (e.IdEmpresa, e.IdPuntoVenta, e.Caja.IdDispositivo, e.Caja.IdUsuario, (int?)articulo.Id, "Yerba Suave 1kg",
                "de la verde", solicitud.IdLocal),
            (fila.IdEmpresa, fila.IdPuntoVenta, fila.IdDispositivo, fila.IdUsuario, fila.IdArticulo, fila.Descripcion,
                fila.Observacion, fila.IdLocal));
        Assert.Equal(fecha, fila.Fecha);
        Assert.Null(fila.FechaRepuesto);
        Assert.Equal(
            new FaltanteDePos(
                fila.Id, solicitud.IdLocal, fila.Fecha, articulo.Id, "YER-1", "Yerba Suave 1kg", "de la verde",
                e.Caja.Usuario, false),
            creado);
    }

    [Fact]
    public async Task ElTextoLibreSeGuardaRecortadoYUnaFechaFuturaQuedaEnAhora()
    {
        var e = await PrepararAsync("FaltTexto");
        var antes = DateTimeOffset.UtcNow.AddSeconds(-5);

        var creado = await CrearAsync(e.Caja, Texto("  Pilas AAA  ", fecha: DateTimeOffset.UtcNow.AddDays(3)));

        var fila = Assert.Single(await FilasAsync(e.IdTenant));
        Assert.Equal(("Pilas AAA", (int?)null, (string?)null), (fila.Descripcion, fila.IdArticulo, fila.Observacion));
        Assert.InRange(fila.Fecha, antes, DateTimeOffset.UtcNow.AddSeconds(5));
        Assert.Equal(("Pilas AAA", (int?)null, (string?)null), (creado.Descripcion, creado.IdArticulo, creado.Codigo));
    }

    [Fact]
    public async Task UnaSolicitudMalFormadaSeRechazaSinEscribir()
    {
        var e = await PrepararAsync("FaltInvalida");

        await RechazadaAsync(await AltaAsync(e.Caja, new(Guid.NewGuid(), null, null, null, null)), HttpStatusCode.BadRequest, "faltante_articulo_o_texto");
        await RechazadaAsync(await AltaAsync(e.Caja, new(Guid.NewGuid(), 1, "x", null, null)), HttpStatusCode.BadRequest, "faltante_articulo_o_texto");
        await RechazadaAsync(await AltaAsync(e.Caja, Texto(new string('a', 151))), HttpStatusCode.BadRequest, "texto_demasiado_largo");
        await RechazadaAsync(await AltaAsync(e.Caja, Texto("x", new string('a', 256))), HttpStatusCode.BadRequest, "observacion_demasiado_larga");
        await RechazadaAsync(
            await e.Caja.Cliente.PostAsJsonAsync("/api/pos/faltantes", new { texto = "x" }),
            HttpStatusCode.BadRequest, "id_local_invalido");
        var noGuid = await e.Caja.Cliente.PostAsJsonAsync("/api/pos/faltantes", new { idLocal = "abc", texto = "x" });
        Assert.Equal(HttpStatusCode.BadRequest, noGuid.StatusCode);

        Assert.Empty(await FilasAsync(e.IdTenant));
    }

    [Fact]
    public async Task UnArticuloInexistenteDeOtroTenantONoDisponibleEnLaEmpresaSeRechaza()
    {
        var e = await PrepararAsync("FaltRef");
        var otro = await PrepararAsync("FaltRefOtro");
        var ajeno = await SembrarArticuloAsync(otro.IdTenant, "Ajeno", "AJ-1");
        var deOtraEmpresa = await SembrarArticuloAsync(e.IdTenant, "Reservado", "RES-1", disponibleParaTodas: false);

        foreach (var idArticulo in new[] { 999_999, ajeno.Id, deOtraEmpresa.Id })
        {
            await RechazadaAsync(await AltaAsync(e.Caja, DeArticulo(idArticulo)), HttpStatusCode.BadRequest, "referencia_invalida");
        }

        Assert.Empty(await FilasAsync(e.IdTenant));
    }

    [Fact]
    public async Task UnArticuloDadoDeBajaSeAceptaYSeLeeComoTextoLibre()
    {
        var e = await PrepararAsync("FaltBaja");
        var articulo = await SembrarArticuloAsync(e.IdTenant, "Galletitas surtidas", "GAL-1");
        await DarDeBajaArticuloAsync(e.IdTenant, articulo.Id);

        var creado = await CrearAsync(e.Caja, DeArticulo(articulo.Id));

        Assert.Equal(((int?)null, (string?)null, "Galletitas surtidas"), (creado.IdArticulo, creado.Codigo, creado.Descripcion));
        Assert.Equal(articulo.Id, Assert.Single(await FilasAsync(e.IdTenant)).IdArticulo);
    }

    [Fact]
    public async Task UnDispositivoRevocadoOUnaSesionSinDispositivoNoEntranAlPos()
    {
        var e = await PrepararAsync("FaltRevocado");

        Assert.Equal(HttpStatusCode.Forbidden, (await e.Admin.PostAsJsonAsync("/api/pos/faltantes", Texto("x"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await e.Admin.GetAsync("/api/pos/faltantes")).StatusCode);

        await using (var db = Db(e.IdTenant))
        {
            var dispositivo = await db.Dispositivos.SingleAsync(d => d.Id == e.Caja.IdDispositivo);
            dispositivo.DeletedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        var alta = await AltaAsync(e.Caja, Texto("x"));
        Assert.True(alta.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden, alta.StatusCode.ToString());
        var listado = await e.Caja.Cliente.GetAsync("/api/pos/faltantes");
        Assert.True(listado.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden, listado.StatusCode.ToString());
        Assert.Empty(await FilasAsync(e.IdTenant));
    }

    [Fact]
    public async Task ElUsuarioQueLoAnotoSeConservaAunqueLoEnvieOtraSesionYEsteDadoDeBaja()
    {
        var e = await PrepararAsync("FaltAutor");
        var idAutor = await SembrarUsuarioAsync(e.IdTenant, "turno-manana", RolConocido.Vendedor);
        var idDeBaja = await SembrarUsuarioAsync(e.IdTenant, "ya-no-esta", RolConocido.Vendedor);
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var usuario = await db.Usuarios.SingleAsync(u => u.Id == idDeBaja);
            usuario.DeletedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        var delAutor = Texto("Hielo") with { IdUsuario = idAutor };
        var creado = await CrearAsync(e.Caja, delAutor);
        var deBaja = await CrearAsync(e.Caja, Texto("Carbón") with { IdUsuario = idDeBaja });
        await CrearAsync(e.Caja, Texto("Leña"));

        Assert.Equal([idAutor, idDeBaja, e.Caja.IdUsuario], (await FilasAsync(e.IdTenant)).Select(f => f.IdUsuario));
        Assert.Equal(("turno-manana", (string?)null), (creado.Cargo, deBaja.Cargo));

        // El autor no forma parte de la comparación de idempotencia.
        var repetido = await LeerAsync<FaltanteDePos>(await AltaAsync(e.Caja, delAutor with { IdUsuario = null }));
        Assert.Equal((creado.Id, "turno-manana"), (repetido.Id, repetido.Cargo));
    }

    [Fact]
    public async Task UnAutorInexistenteDeOtroTenantOdePlataformaSeRechaza()
    {
        var e = await PrepararAsync("FaltAutorAjeno");
        var otro = await PrepararAsync("FaltAutorAjenoB");
        int idRoot;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idRoot = await db.Usuarios.Where(u => u.IdTenant == null).Select(u => u.Id).FirstAsync();
        }

        foreach (var idUsuario in new[] { 999_999, otro.Caja.IdUsuario, idRoot })
        {
            await RechazadaAsync(
                await AltaAsync(e.Caja, Texto("x") with { IdUsuario = idUsuario }), HttpStatusCode.BadRequest, "referencia_invalida");
        }

        Assert.Empty(await FilasAsync(e.IdTenant));
    }

    // ---- idempotencia ---------------------------------------------------------------------------

    [Fact]
    public async Task ReenviarElMismoIdLocalDevuelve200ConLaMismaFilaAunqueElArticuloYaNoEsteDisponible()
    {
        var e = await PrepararAsync("FaltReenvio");
        var articulo = await SembrarArticuloAsync(e.IdTenant, "Aceite", "ACE-1");
        var solicitud = DeArticulo(articulo.Id, "1 litro");
        var creado = await CrearAsync(e.Caja, solicitud);

        await using (var db = Db(e.IdTenant))
        {
            var guardado = await db.Articulos.SingleAsync(a => a.Id == articulo.Id);
            guardado.DisponibleParaTodas = false;
            guardado.Nombre = "Aceite renombrado";
            await db.SaveChangesAsync();
        }

        var repetido = await LeerAsync<FaltanteDePos>(
            await AltaAsync(e.Caja, solicitud with { Observacion = "  1 litro  ", Fecha = DateTimeOffset.UtcNow.AddDays(-1) }));

        Assert.Equal(creado.Id, repetido.Id);
        var fila = Assert.Single(await FilasAsync(e.IdTenant));
        Assert.Equal(fila.Fecha, repetido.Fecha);
    }

    [Fact]
    public async Task ElMismoIdLocalConOtrosDatosRecibe409()
    {
        var e = await PrepararAsync("FaltOtrosDatos");
        var articulo = await SembrarArticuloAsync(e.IdTenant, "Arroz", "ARR-1");
        var otro = await SembrarArticuloAsync(e.IdTenant, "Fideos", "FID-1");
        var deTexto = Texto("Pilas", "AAA");
        var deArticulo = DeArticulo(articulo.Id);
        await CrearAsync(e.Caja, deTexto);
        await CrearAsync(e.Caja, deArticulo);

        SolicitudDeFaltante[] cambiadas =
        [
            deTexto with { Texto = "Pilas AA" },
            deTexto with { Observacion = "AA" },
            deTexto with { Observacion = null },
            deTexto with { Texto = null, IdArticulo = articulo.Id },
            deArticulo with { IdArticulo = otro.Id },
            deArticulo with { IdArticulo = null, Texto = "Arroz" }
        ];

        foreach (var cambiada in cambiadas)
        {
            await RechazadaAsync(await AltaAsync(e.Caja, cambiada), HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        }

        Assert.Equal(2, (await FilasAsync(e.IdTenant)).Count);
    }

    [Fact]
    public async Task ReenviarUnFaltanteDadoDeBajaNoCreaOtro()
    {
        var e = await PrepararAsync("FaltReenvioBaja");
        var solicitud = Texto("Fósforos");
        var creado = await CrearAsync(e.Caja, solicitud);
        await using (var db = Db(e.IdTenant))
        {
            var fila = await db.Faltantes.SingleAsync();
            fila.DeletedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync();
        }

        var repetido = await LeerAsync<FaltanteDePos>(await AltaAsync(e.Caja, solicitud));

        Assert.Equal(creado.Id, repetido.Id);
        Assert.Single(await FilasAsync(e.IdTenant));
    }

    /// <summary>Ejecuta otra alta justo antes del primer guardado de un faltante: el pedido interceptado ya no encontró la
    /// clave y su INSERT choca contra <c>ux_faltantes_id_local</c>.</summary>
    private sealed class InterceptorQueCompiteAntesDeGuardar(Func<Task> competidor) : SaveChangesInterceptor
    {
        private int _guardados;

        public int Guardados => _guardados;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context!.ChangeTracker.Entries<Faltante>().Any(f => f.State == EntityState.Added)
                && Interlocked.Increment(ref _guardados) == 1)
            {
                await competidor();
            }

            return result;
        }
    }

    [Theory]
    [InlineData("Velas", HttpStatusCode.OK)]
    [InlineData("Velas largas", HttpStatusCode.Conflict)]
    public async Task ElPerdedorDeLaCarreraSeResuelveContraLaFilaDelGanador(string textoDelPerdedor, HttpStatusCode esperado)
    {
        var e = await PrepararAsync($"FaltCarrera{(int)esperado}");
        var solicitud = Texto("Velas");
        FaltanteDePos? ganador = null;
        var interceptor = new InterceptorQueCompiteAntesDeGuardar(async () => ganador = await CrearAsync(e.Caja, solicitud));

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AltaAsync(e.Caja, solicitud with { Texto = textoDelPerdedor });
        }

        Assert.Equal(2, interceptor.Guardados);

        if (esperado == HttpStatusCode.OK)
        {
            Assert.Equal(ganador!.Id, (await LeerAsync<FaltanteDePos>(respuesta)).Id);
        }
        else
        {
            await RechazadaAsync(respuesta, esperado, "clave_de_idempotencia_reutilizada");
        }

        Assert.Single(await FilasAsync(e.IdTenant));
    }

    [Theory]
    [InlineData("ux_faltantes_id_local", "23505")]
    [InlineData("ck_faltantes_repuesto_completo", "23514")]
    public async Task LaBaseRechazaPorSiSolaLoQueElServicioNoDebeEscribir(string restriccion, string sqlState)
    {
        var e = await PrepararAsync($"FaltBase{sqlState}");
        await CrearAsync(e.Caja, Texto("Sal"));

        await using var db = Db(e.IdTenant);
        var original = await db.Faltantes.AsNoTracking().SingleAsync();
        db.Faltantes.Add(new Faltante
        {
            IdTenant = e.IdTenant, IdEmpresa = e.IdEmpresa, IdPuntoVenta = e.IdPuntoVenta,
            IdDispositivo = e.Caja.IdDispositivo, IdUsuario = e.Caja.IdUsuario, Descripcion = "Sal",
            Fecha = original.Fecha, CreatedAt = original.CreatedAt, UpdatedAt = original.UpdatedAt,
            IdLocal = sqlState == "23505" ? original.IdLocal : Guid.NewGuid(),
            FechaRepuesto = sqlState == "23514" ? original.Fecha : null
        });

        var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());

        var postgres = Assert.IsType<PostgresException>(error.InnerException);
        Assert.Equal((sqlState, restriccion), (postgres.SqlState, postgres.ConstraintName));
    }

    // ---- listado del POS ------------------------------------------------------------------------

    [Fact]
    public async Task ElPosVeTodasLasCajasDeSuEmpresaYNingunaOtraDelMasNuevoAlMasViejo()
    {
        var e = await PrepararAsync("FaltListaPos");
        var otraCaja = await VincularCajaAsync(
            e.Admin, e.IdTenant, await SembrarPuntoVentaAsync(e.IdTenant, e.IdEmpresa, "Local 2"), "dos");
        var idOtraEmpresa = await SembrarEmpresaAsync(e.IdTenant, "Otra SA");
        var cajaAjena = await VincularCajaAsync(
            e.Admin, e.IdTenant, await SembrarPuntoVentaAsync(e.IdTenant, idOtraEmpresa, "Ajeno"), "tres");
        var dia = new DateTimeOffset(2025, 4, 1, 12, 0, 0, TimeSpan.Zero);

        await CrearAsync(e.Caja, Texto("Viejo", fecha: dia));
        await CrearAsync(otraCaja, Texto("Nuevo", fecha: dia.AddHours(2)));
        await CrearAsync(e.Caja, Texto("Medio", fecha: dia.AddHours(1)));
        await CrearAsync(cajaAjena, Texto("De otra empresa", fecha: dia.AddHours(3)));
        await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(e.Admin, new(e.IdEmpresa, null, "medio")));

        var pendientes = await ListarPosAsync(e.Caja);
        var repuestos = await ListarPosAsync(e.Caja, "?estado=repuestos");
        var todos = await ListarPosAsync(e.Caja, "?estado=todos");

        Assert.Equal(["Nuevo", "Viejo"], pendientes.Items.Select(i => i.Descripcion));
        Assert.Equal(["cajero-dos", "cajero-uno"], pendientes.Items.Select(i => i.Cargo));
        Assert.Equal(("Medio", true), (Assert.Single(repuestos.Items).Descripcion, repuestos.Items[0].Repuesto));
        Assert.Equal(["Nuevo", "Medio", "Viejo"], todos.Items.Select(i => i.Descripcion));
        Assert.All(new[] { pendientes, repuestos, todos }, l => Assert.Equal((2, 1), (l.Pendientes, l.Repuestos)));
        Assert.Equal("De otra empresa", Assert.Single((await ListarPosAsync(cajaAjena)).Items).Descripcion);
        await RechazadaAsync(await e.Caja.Cliente.GetAsync("/api/pos/faltantes?estado=otros"), HttpStatusCode.BadRequest, "estado_invalido");
    }

    [Fact]
    public async Task ElListadoDelPosSeCortaEn500PeroCuentaTodos()
    {
        var e = await PrepararAsync("FaltTope");
        var dia = new DateTimeOffset(2025, 4, 1, 0, 0, 0, TimeSpan.Zero);
        await using (var db = Db(e.IdTenant))
        {
            db.Faltantes.AddRange(Enumerable.Range(1, 501).Select(n => new Faltante
            {
                IdTenant = e.IdTenant, IdEmpresa = e.IdEmpresa, IdPuntoVenta = e.IdPuntoVenta,
                IdDispositivo = e.Caja.IdDispositivo, IdUsuario = e.Caja.IdUsuario, Descripcion = $"n{n}",
                Fecha = dia.AddMinutes(n), IdLocal = Guid.NewGuid(), CreatedAt = dia, UpdatedAt = dia
            }));
            await db.SaveChangesAsync();
        }

        var listado = await ListarPosAsync(e.Caja);

        Assert.Equal((500, 501), (listado.Items.Count, listado.Pendientes));
        Assert.Equal(("n501", "n2"), (listado.Items[0].Descripcion, listado.Items[^1].Descripcion));
    }

    // ---- back office ----------------------------------------------------------------------------

    [Fact]
    public async Task ElBackOfficeAgrupaPorArticuloVigenteYPorTexto()
    {
        var e = await PrepararAsync("FaltGrupos");
        var segundo = await SembrarPuntoVentaAsync(e.IdTenant, e.IdEmpresa, "Local 2");
        var otraCaja = await VincularCajaAsync(e.Admin, e.IdTenant, segundo, "dos");
        var yerba = await SembrarArticuloAsync(e.IdTenant, "Yerba", "YER-9");
        var baja = await SembrarArticuloAsync(e.IdTenant, "Azúcar Rubia", "AZU-9");
        var dia = new DateTimeOffset(2025, 4, 1, 12, 0, 0, TimeSpan.Zero);
        await CrearAsync(e.Caja, DeArticulo(yerba.Id, "suave", dia));
        await CrearAsync(otraCaja, DeArticulo(yerba.Id, "con palo", dia.AddHours(1)));
        await CrearAsync(e.Caja, DeArticulo(baja.Id, fecha: dia.AddMinutes(1)));
        await CrearAsync(e.Caja, Texto("  azucar   rubia ", fecha: dia.AddMinutes(2)));
        await DarDeBajaArticuloAsync(e.IdTenant, baja.Id);
        var primerLocal = (await FilasAsync(e.IdTenant)).First().IdPuntoVenta;
        string nombreDelPrimero;
        await using (var db = Db(e.IdTenant))
        {
            nombreDelPrimero = await db.PuntosVenta.Where(p => p.Id == primerLocal).Select(p => p.Nombre).SingleAsync();
        }

        var grupos = await ListarAsync(e.Admin);

        Assert.Equal(2, grupos.Count);
        var deYerba = grupos[0];
        Assert.Equal(
            (e.IdEmpresa, (int?)yerba.Id, "YER-9", "Yerba", 2, dia.AddHours(1), true),
            (deYerba.IdEmpresa, deYerba.IdArticulo, deYerba.Codigo, deYerba.Descripcion, deYerba.Pedidos, deYerba.UltimoPedido, deYerba.Pendiente));
        Assert.Equal(new[] { nombreDelPrimero, "Local 2" }.Order(StringComparer.OrdinalIgnoreCase), deYerba.PuntosDeVenta);
        Assert.Equal(["con palo", "suave"], deYerba.Observaciones);
        var deTexto = grupos[1];
        Assert.Equal(
            ((int?)null, (string?)null, "azucar   rubia", 2),
            (deTexto.IdArticulo, deTexto.Codigo, deTexto.Descripcion, deTexto.Pedidos));

        Assert.Equal(yerba.Id, Assert.Single(await ListarAsync(e.Admin, "?buscar=yer-9")).IdArticulo);
        Assert.Equal(2, Assert.Single(await ListarAsync(e.Admin, "?buscar=AZUCAR")).Pedidos);
        var delSegundo = Assert.Single(await ListarAsync(e.Admin, $"?idPuntoVenta={segundo}"));
        Assert.Equal(((int?)yerba.Id, 1), (delSegundo.IdArticulo, delSegundo.Pedidos));
    }

    [Fact]
    public async Task DesdeYHastaSonDiasLocalesDeLaEmpresa()
    {
        var e = await PrepararAsync("FaltFechas");
        // 01:30 UTC del 10/03 es 22:30 del 09/03 en Argentina.
        await CrearAsync(e.Caja, Texto("anoche", fecha: new DateTimeOffset(2025, 3, 10, 1, 30, 0, TimeSpan.Zero)));
        await CrearAsync(e.Caja, Texto("hoy", fecha: new DateTimeOffset(2025, 3, 10, 15, 0, 0, TimeSpan.Zero)));

        async Task<string[]> DescripcionesAsync(string consulta) =>
            (await ListarAsync(e.Admin, consulta)).Select(g => g.Descripcion).ToArray();

        Assert.Equal(["anoche"], await DescripcionesAsync("?desde=2025-03-09&hasta=2025-03-09"));
        Assert.Equal(["hoy"], await DescripcionesAsync("?desde=2025-03-10"));
        Assert.Equal(["anoche"], await DescripcionesAsync("?hasta=2025-03-09"));
        Assert.Equal(["hoy"], await DescripcionesAsync($"?desde=2025-03-10&hasta=2025-03-10&idPuntoVenta={e.IdPuntoVenta}"));
        await RechazadaAsync(
            await e.Admin.GetAsync("/api/faltantes?desde=2025-03-10&hasta=2025-03-09"), HttpStatusCode.BadRequest, "rango_invalido");

        foreach (var extremo in new[] { "hasta=9999-12-31", "desde=9999-12-31", "desde=0001-01-01", "hasta=0001-01-01" })
        {
            await RechazadaAsync(
                await e.Admin.GetAsync($"/api/faltantes?{extremo}"), HttpStatusCode.BadRequest, "rango_invalido");
        }
    }

    [Fact]
    public async Task MarcarRepuestoAlcanzaTodosLosPendientesDelGrupoDeEsaEmpresaYNadaMas()
    {
        var e = await PrepararAsync("FaltReponer");
        var supervisor = await LoguearAsync(e.IdTenant, "supervisor", RolConocido.Supervisor);
        var segundo = await SembrarPuntoVentaAsync(e.IdTenant, e.IdEmpresa, "Local 2");
        var otraCaja = await VincularCajaAsync(e.Admin, e.IdTenant, segundo, "dos");
        var idOtraEmpresa = await SembrarEmpresaAsync(e.IdTenant, "Otra SA");
        var cajaAjena = await VincularCajaAsync(
            e.Admin, e.IdTenant, await SembrarPuntoVentaAsync(e.IdTenant, idOtraEmpresa, "Ajeno"), "tres");
        var yerba = await SembrarArticuloAsync(e.IdTenant, "Yerba", "YER-8");
        await CrearAsync(e.Caja, Texto("Café", fecha: new DateTimeOffset(2025, 1, 1, 12, 0, 0, TimeSpan.Zero)));
        await CrearAsync(otraCaja, Texto("cafe"));
        await CrearAsync(cajaAjena, Texto("cafe"));
        await CrearAsync(e.Caja, Texto("Té"));
        await CrearAsync(e.Caja, DeArticulo(yerba.Id));
        await CrearAsync(cajaAjena, DeArticulo(yerba.Id));

        var deTexto = await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(supervisor, new(e.IdEmpresa, null, " CAFE ")));

        Assert.Equal(2, deTexto.Marcados);
        var filas = await FilasAsync(e.IdTenant);
        var marcadas = filas.Where(f => f.FechaRepuesto is not null).ToList();
        Assert.Equal(["Café", "cafe"], marcadas.Select(f => f.Descripcion));
        Assert.All(marcadas, f => Assert.Equal(e.IdEmpresa, f.IdEmpresa));
        int idSupervisor;
        await using (var db = Db(e.IdTenant))
        {
            idSupervisor = await db.Usuarios.Where(u => u.NombreUsuario == "supervisor").Select(u => u.Id).SingleAsync();
        }

        Assert.All(marcadas, f => Assert.Equal(idSupervisor, f.IdUsuarioRepuso));

        // Repetir no reescribe lo ya repuesto.
        var otraVez = await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(e.Admin, new(e.IdEmpresa, null, "cafe")));
        Assert.Equal(0, otraVez.Marcados);
        Assert.Equal(
            marcadas.Select(f => (f.FechaRepuesto, f.IdUsuarioRepuso)),
            (await FilasAsync(e.IdTenant)).Where(f => f.FechaRepuesto is not null).Select(f => (f.FechaRepuesto, f.IdUsuarioRepuso)));

        var deArticulo = await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(e.Admin, new(e.IdEmpresa, yerba.Id, null)));
        Assert.Equal(1, deArticulo.Marcados);
        Assert.Equal(3, (await FilasAsync(e.IdTenant)).Count(f => f.FechaRepuesto is not null));
        var articuloOtraVez = await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(e.Admin, new(e.IdEmpresa, yerba.Id, null)));
        Assert.Equal(0, articuloOtraVez.Marcados);

        var pendientes = await ListarAsync(supervisor, "?estado=pendientes");
        Assert.Equal(3, pendientes.Count);
        Assert.All(pendientes, g => Assert.True(g.Pendiente));
        Assert.All(await ListarAsync(supervisor, "?estado=repuestos"), g => Assert.False(g.Pendiente));
        Assert.Equal(5, (await ListarAsync(supervisor, "?estado=todos")).Count);
    }

    /// <summary>Ejecuta otra marca justo antes del primer UPDATE de faltantes: el pedido interceptado ya los leyó como
    /// pendientes.</summary>
    private sealed class InterceptorQueCompiteAntesDeMarcar(Func<Task> competidor) : DbCommandInterceptor
    {
        private int _marcas;

        public int Marcas => _marcas;

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("UPDATE faltantes", StringComparison.Ordinal)
                && Interlocked.Increment(ref _marcas) == 1)
            {
                await competidor();
            }

            return result;
        }
    }

    [Fact]
    public async Task DosMarcasSimultaneasNoSePisanYCadaUnaCuentaSoloLoQueEscribio()
    {
        var e = await PrepararAsync("FaltCarreraMarca");
        await CrearAsync(e.Caja, Texto("Harina"));
        ResultadoDeRepuesto? primera = null;
        DateTimeOffset? fechaDeLaPrimera = null;
        var interceptor = new InterceptorQueCompiteAntesDeMarcar(async () =>
        {
            primera = await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(e.Admin, new(e.IdEmpresa, null, "Harina")));
            fechaDeLaPrimera = Assert.Single(await FilasAsync(e.IdTenant)).FechaRepuesto;
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await ReponerAsync(e.Admin, new(e.IdEmpresa, null, "Harina"));
        }

        Assert.Equal(2, interceptor.Marcas);
        Assert.Equal((1, 0), (primera!.Marcados, (await LeerAsync<ResultadoDeRepuesto>(respuesta)).Marcados));
        Assert.Equal(fechaDeLaPrimera, Assert.Single(await FilasAsync(e.IdTenant)).FechaRepuesto);
    }

    private sealed class InterceptorDeLecturasDeFaltantes : DbCommandInterceptor
    {
        public List<string> Lecturas { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FROM faltantes", StringComparison.Ordinal))
            {
                Lecturas.Add(command.CommandText);
            }

            return ValueTask.FromResult(result);
        }
    }

    /// <summary>Cláusula: con pendientes en el grupo, la única lectura de faltantes los filtra en SQL.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task MarcarRepuestoLeeSoloLosPendientes(bool porArticulo)
    {
        var e = await PrepararAsync($"FaltLectura{porArticulo}");
        var articulo = await SembrarArticuloAsync(e.IdTenant, "Fideos", "FID-1");
        await CrearAsync(e.Caja, porArticulo ? DeArticulo(articulo.Id) : Texto("Fideos"));
        var interceptor = new InterceptorDeLecturasDeFaltantes();

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await ReponerAsync(
                e.Admin, porArticulo ? new(e.IdEmpresa, articulo.Id, null) : new(e.IdEmpresa, null, "Fideos"));
        }

        Assert.Equal(1, (await LeerAsync<ResultadoDeRepuesto>(respuesta)).Marcados);
        Assert.Contains("fecha_repuesto IS NULL", Assert.Single(interceptor.Lecturas), StringComparison.Ordinal);
    }

    [Fact]
    public async Task MarcarRepuestoDeUnArticuloDadoDeBajaSeHaceComoTexto()
    {
        var e = await PrepararAsync("FaltReponerBaja");
        var articulo = await SembrarArticuloAsync(e.IdTenant, "Mermelada", "MER-1");
        await CrearAsync(e.Caja, DeArticulo(articulo.Id));
        await CrearAsync(e.Caja, Texto("mermelada"));
        await DarDeBajaArticuloAsync(e.IdTenant, articulo.Id);

        await RechazadaAsync(await ReponerAsync(e.Admin, new(e.IdEmpresa, articulo.Id, null)), HttpStatusCode.NotFound, "no_encontrado");

        var marcado = await LeerAsync<ResultadoDeRepuesto>(await ReponerAsync(e.Admin, new(e.IdEmpresa, null, "Mermelada")));
        Assert.Equal(2, marcado.Marcados);
    }

    [Fact]
    public async Task OtroTenantNoVeNiMarcaLosFaltantesYUnGrupoSinFilasDa404()
    {
        var e = await PrepararAsync("FaltTenantA");
        var otro = await PrepararAsync("FaltTenantB");
        await CrearAsync(e.Caja, Texto("Leche"));

        Assert.Empty(await ListarAsync(otro.Admin, "?estado=todos"));
        Assert.Empty((await ListarPosAsync(otro.Caja, "?estado=todos")).Items);
        await RechazadaAsync(await ReponerAsync(otro.Admin, new(e.IdEmpresa, null, "Leche")), HttpStatusCode.NotFound, "no_encontrado");
        await RechazadaAsync(await ReponerAsync(e.Admin, new(e.IdEmpresa, null, "Manteca")), HttpStatusCode.NotFound, "no_encontrado");
        await RechazadaAsync(await ReponerAsync(e.Admin, new(e.IdEmpresa, null, null)), HttpStatusCode.BadRequest, "faltante_articulo_o_texto");
        await RechazadaAsync(await ReponerAsync(e.Admin, new(e.IdEmpresa, 1, "Leche")), HttpStatusCode.BadRequest, "faltante_articulo_o_texto");
        Assert.Null(Assert.Single(await FilasAsync(e.IdTenant)).FechaRepuesto);
    }

    [Fact]
    public async Task ElCajeroNoEntraAlBackOffice()
    {
        var e = await PrepararAsync("FaltRol");
        await CrearAsync(e.Caja, Texto("Pan"));

        Assert.Equal(HttpStatusCode.Forbidden, (await e.Caja.Cliente.GetAsync("/api/faltantes")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await ReponerAsync(e.Caja.Cliente, new(e.IdEmpresa, null, "Pan"))).StatusCode);
        Assert.Null(Assert.Single(await FilasAsync(e.IdTenant)).FechaRepuesto);
    }
}
