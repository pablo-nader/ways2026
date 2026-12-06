using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Articulos;
using Ways.Application.Organizacion;
using Ways.Application.Precios;
using Ways.Application.Usuarios; // SolicitudDeLogin
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// Alta de un artículo con código de barras y precio en la lista General (S7), punta a punta contra Postgres: todo en
/// la misma transacción, así que un rechazo no deja ni el artículo, ni el código, ni el precio, ni su auditoría.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosAltaConCodigoYPrecioTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter() }
    };

    private async Task<(int IdTenant, int IdArea, int IdAlicuotaIva, string Mail, string Password)> AprovisionarAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mail = $"{nombre.ToLowerInvariant()}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mail, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>();
        Assert.NotNull(resultado);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var area = new Area { IdTenant = resultado!.IdTenant, Nombre = $"{nombre}-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();
        var idAlicuota = await db.AlicuotasIva.Select(a => a.Id).FirstAsync();

        return (resultado.IdTenant, area.Id, idAlicuota, mail, resultado.PasswordTemporal);
    }

    private async Task<HttpClient> ClienteAsync(string mail, string password)
    {
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private static AltaArticulo Alta(int idArea, int idAlicuota, string nombre) =>
        new(
            CodigoInterno: null, Nombre: nombre, Descripcion: null, IdArea: idArea, IdCategoria: null, IdMarca: null,
            IdGrupo: null, IdProveedorHabitual: null, IdAlicuotaIva: idAlicuota, UnidadVenta: UnidadVenta.Unidad,
            UnidadesPorBulto: null, EsProducto: true, CostoLista: null, DescuentoProveedor: null);

    private async Task<int> IdDeLaListaGeneralAsync(int idTenant)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.ListasPrecio.IgnoreQueryFilters()
            .Where(l => l.IdTenant == idTenant && l.IdEmpresa == null && l.EsDefault)
            .Select(l => l.Id)
            .SingleAsync();
    }

    private async Task<(int Articulos, int Codigos, int Precios, int Auditorias)> ContarAsync(int idTenant, string nombre)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return (
            await db.Articulos.IgnoreQueryFilters().CountAsync(a => a.IdTenant == idTenant && a.Nombre == nombre),
            await db.CodigosBarra.IgnoreQueryFilters().CountAsync(c => c.IdTenant == idTenant),
            await db.Precios.IgnoreQueryFilters().CountAsync(p => p.IdTenant == idTenant),
            await db.Auditoria.IgnoreQueryFilters().CountAsync(a => a.IdTenant == idTenant && a.Accion == "precio.cambio"));
    }

    private static async Task<string> CodigoDeErrorAsync(HttpResponseMessage respuesta) =>
        (await respuesta.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("codigo").GetString()!;

    [Fact]
    public async Task ElAltaConCodigoDeBarrasYPrecioGeneralEscribeTodoEnLaMismaOperacion()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(ElAltaConCodigoDeBarrasYPrecioGeneralEscribeTodoEnLaMismaOperacion));
        using var admin = await ClienteAsync(mail, password);
        var idLista = await IdDeLaListaGeneralAsync(idTenant);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Con todo") with { CodigoBarra = "  7791234500011 ", PrecioGeneral = 1234.5m });
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var creado = (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!;

        var codigos = await admin.GetFromJsonAsync<List<CodigoBarraListado>>($"/api/articulos/{creado.Id}/codigos-barra");
        Assert.Equal(["7791234500011"], codigos!.Select(c => c.Codigo));

        var precios = await admin.GetFromJsonAsync<List<PrecioVigente>>($"/api/articulos/{creado.Id}/precios");
        var general = Assert.Single(precios!, p => p.IdListaPrecio == idLista);
        Assert.Equal(1234.5m, general.Precio);

        var (_, _, filasDePrecio, auditorias) = await ContarAsync(idTenant, "Con todo");
        Assert.Equal(1, filasDePrecio);
        Assert.Equal(1, auditorias);
    }

    [Fact]
    public async Task SinCodigoNiPrecioElAltaNoEscribeNingunoDeLosDos()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(SinCodigoNiPrecioElAltaNoEscribeNingunoDeLosDos));
        using var admin = await ClienteAsync(mail, password);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Pelado") with { CodigoBarra = "   " });
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);

        Assert.Equal((1, 0, 0, 0), await ContarAsync(idTenant, "Pelado"));
    }

    /// <summary>Cláusula bajo prueba: el código de barras y el precio se escriben dentro de la transacción del alta. El
    /// precio ya está escrito (y auditado) cuando el código choca, así que si alguno de los dos estuviera fuera de la
    /// transacción este test vería filas huérfanas. Mutación verificada (mutation-proof-tests): confirmando la
    /// transacción antes de insertar el código, el artículo y el precio quedan y el test falla.</summary>
    [Fact]
    public async Task UnCodigoDeBarrasRepetidoRechazaElAltaEnteraConSuPrecioYSuAuditoria()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(UnCodigoDeBarrasRepetidoRechazaElAltaEnteraConSuPrecioYSuAuditoria));
        using var admin = await ClienteAsync(mail, password);

        var primero = await admin.PostAsJsonAsync("/api/articulos", Alta(idArea, idAlicuota, "Primero") with { CodigoBarra = "7790000000017" });
        Assert.Equal(HttpStatusCode.Created, primero.StatusCode);
        var antes = await ContarAsync(idTenant, "Segundo");

        var segundo = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Segundo") with { CodigoBarra = "7790000000017", PrecioGeneral = 50m });

        Assert.Equal(HttpStatusCode.Conflict, segundo.StatusCode);
        Assert.Equal("codigo_barra_duplicado", await CodigoDeErrorAsync(segundo));
        var despues = await ContarAsync(idTenant, "Segundo");
        Assert.Equal(0, despues.Articulos);
        Assert.Equal(antes.Codigos, despues.Codigos);
        Assert.Equal(antes.Precios, despues.Precios);
        Assert.Equal(antes.Auditorias, despues.Auditorias);
    }

    /// <summary>Dos altas simultáneas con el mismo código dan un ganador y un 409 <c>codigo_barra_duplicado</c>, y el
    /// perdedor no deja su artículo. Lo que prueba: el contador del código interno serializa las dos transacciones, así
    /// que la segunda llega al pre-chequeo después del commit de la primera y responde por esa vía. NO ejercita el
    /// SQLSTATE 23505 de <c>ux_codigos_barra_codigo_tenant</c>: ese respaldo lo prueba <c>ModeloDeArticulosYPreciosTests</c>.</summary>
    [Fact]
    public async Task DosAltasConcurrentesConElMismoCodigoDeBarrasSerializadasDanUnGanadorYElPerdedorNoDejaArticulo()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(DosAltasConcurrentesConElMismoCodigoDeBarrasSerializadasDanUnGanadorYElPerdedorNoDejaArticulo));
        using var admin = await ClienteAsync(mail, password);

        var respuestas = await Task.WhenAll(
            admin.PostAsJsonAsync("/api/articulos", Alta(idArea, idAlicuota, "Carrera A") with { CodigoBarra = "7791111111116", PrecioGeneral = 10m }),
            admin.PostAsJsonAsync("/api/articulos", Alta(idArea, idAlicuota, "Carrera B") with { CodigoBarra = "7791111111116", PrecioGeneral = 20m }));

        var estados = respuestas.Select(r => r.StatusCode).ToList();
        Assert.Contains(HttpStatusCode.Created, estados);
        Assert.Contains(HttpStatusCode.Conflict, estados);
        Assert.Equal("codigo_barra_duplicado", await CodigoDeErrorAsync(respuestas.Single(r => r.StatusCode == HttpStatusCode.Conflict)));

        var a = await ContarAsync(idTenant, "Carrera A");
        var b = await ContarAsync(idTenant, "Carrera B");
        Assert.Equal(1, a.Articulos + b.Articulos);
        Assert.Equal(1, a.Codigos);
        Assert.Equal(1, a.Precios);
        Assert.Equal(1, a.Auditorias);
    }

    [Theory]
    [InlineData(-1, "precio_invalido")]
    [InlineData(1_000_000_000_000, "precio_invalido")]
    public async Task UnPrecioInvalidoEs400YNoDejaNada(long precio, string codigo)
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(UnPrecioInvalidoEs400YNoDejaNada) + precio);
        using var admin = await ClienteAsync(mail, password);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Precio malo") with { CodigoBarra = "7792222222225", PrecioGeneral = precio });

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal(codigo, await CodigoDeErrorAsync(respuesta));
        Assert.Equal((0, 0, 0, 0), await ContarAsync(idTenant, "Precio malo"));
    }

    [Fact]
    public async Task UnCodigoDeMasDe50CaracteresEs400()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(nameof(UnCodigoDeMasDe50CaracteresEs400));
        using var admin = await ClienteAsync(mail, password);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Codigo largo") with { CodigoBarra = new string('7', 51) });

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("codigo_barra_muy_largo", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(0, (await ContarAsync(idTenant, "Codigo largo")).Articulos);
    }

    [Fact]
    public async Task ElPrecioGeneralNoSeAdmiteConUnaFamiliaExistente()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(ElPrecioGeneralNoSeAdmiteConUnaFamiliaExistente));
        using var admin = await ClienteAsync(mail, password);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Con familia") with { IdFamilia = 1, PrecioGeneral = 10m });

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("precio_general_con_familia", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(0, (await ContarAsync(idTenant, "Con familia")).Articulos);
    }

    [Fact]
    public async Task ElPrecioGeneralConUnaFamiliaNuevaSiSeAdmiteYEsElPrecioDelArticulo()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(ElPrecioGeneralConUnaFamiliaNuevaSiSeAdmiteYEsElPrecioDelArticulo));
        using var admin = await ClienteAsync(mail, password);
        var idLista = await IdDeLaListaGeneralAsync(idTenant);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Con familia nueva") with { NombreFamiliaNueva = "Familia S7", PrecioGeneral = 77m });
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var creado = (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!;

        var precios = await admin.GetFromJsonAsync<List<PrecioVigente>>($"/api/articulos/{creado.Id}/precios");
        Assert.Equal(77m, Assert.Single(precios!, p => p.IdListaPrecio == idLista).Precio);
    }

    [Fact]
    public async Task SinListaDefaultElPrecioGeneralEs409YNoDejaNada()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(SinListaDefaultElPrecioGeneralEs409YNoDejaNada));
        using var admin = await ClienteAsync(mail, password);

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var lista = await db.ListasPrecio.IgnoreQueryFilters().SingleAsync(l => l.IdTenant == idTenant && l.IdEmpresa == null && l.EsDefault);
            lista.EsDefault = false;
            await db.SaveChangesAsync();
        }

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Sin lista") with { PrecioGeneral = 10m });

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("lista_precio_default_inexistente", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(0, (await ContarAsync(idTenant, "Sin lista")).Articulos);
    }

    /// <summary>Cláusula bajo prueba: una lista default inactiva se rechaza igual que una inexistente, bajo el lock de
    /// la lista. Mutación verificada (mutation-proof-tests): sacando <c>&amp;&amp; l.Activo</c> de la lectura bajo lock
    /// el alta responde 201 y el test falla.</summary>
    [Fact]
    public async Task UnaListaDefaultInactivaElPrecioGeneralEs409YNoDejaNada()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(
            nameof(UnaListaDefaultInactivaElPrecioGeneralEs409YNoDejaNada));
        using var admin = await ClienteAsync(mail, password);

        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var lista = await db.ListasPrecio.IgnoreQueryFilters().SingleAsync(l => l.IdTenant == idTenant && l.IdEmpresa == null && l.EsDefault);
            lista.Activo = false;
            await db.SaveChangesAsync();
        }

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", Alta(idArea, idAlicuota, "Lista inactiva") with { PrecioGeneral = 10m });

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("lista_precio_default_inexistente", await CodigoDeErrorAsync(respuesta));
        Assert.Equal((0, 0, 0, 0), await ContarAsync(idTenant, "Lista inactiva"));
    }

    [Fact]
    public async Task UnPrecioEnCeroEsUnPrecioValidoYSeEscribe()
    {
        var (idTenant, idArea, idAlicuota, mail, password) = await AprovisionarAsync(nameof(UnPrecioEnCeroEsUnPrecioValidoYSeEscribe));
        using var admin = await ClienteAsync(mail, password);

        var respuesta = await admin.PostAsJsonAsync("/api/articulos", Alta(idArea, idAlicuota, "En cero") with { PrecioGeneral = 0m });

        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        Assert.Equal(1, (await ContarAsync(idTenant, "En cero")).Precios);
    }
}
