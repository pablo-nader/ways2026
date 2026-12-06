using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Organizacion;
using Ways.Application.Proveedores;
using Ways.Application.Usuarios; // SolicitudDeLogin
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>GET /api/proveedores/opciones-de-compra?idEmpresa=</c> punta a punta (S7): el selector del editor de compras
/// lee todos los proveedores vivos sin el tope de 200 de la grilla, ordenados por la etiqueta que se muestra, con los
/// tildes de percepción y las alícuotas por defecto resueltas contra la empresa. <c>GestionDeCatalogo</c>
/// (un Vendedor recibe 403), baja lógica excluida y sin fuga de otro tenant.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ProveedoresOpcionesDeCompraEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordVendedor = "una-contraseña-larga";

    private async Task<(int IdTenant, int IdEmpresa, int IdCondicionFiscal, string MailAdmin, string PasswordAdmin)>
        AprovisionarAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>();
        Assert.NotNull(resultado);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var idCondicion = await db.CondicionesFiscales.Where(c => c.Codigo == "CF").Select(c => c.Id).SingleAsync();
        var idEmpresa = await db.Empresas.IgnoreQueryFilters()
            .Where(e => e.IdTenant == resultado!.IdTenant).Select(e => e.Id).FirstAsync();

        return (resultado!.IdTenant, idEmpresa, idCondicion, mailAdmin, resultado.PasswordTemporal);
    }

    private async Task<HttpClient> ClienteAsync(string mail, string password)
    {
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private async Task FijarAlicuotasDeLaEmpresaAsync(int idEmpresa, decimal? iva, decimal? iibb)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var empresa = await db.Empresas.IgnoreQueryFilters().SingleAsync(e => e.Id == idEmpresa);
        empresa.AlicuotaPercepcionIva = iva;
        empresa.AlicuotaPercepcionIibb = iibb;
        await db.SaveChangesAsync();
    }

    /// <summary>CUIT "30-NNNNNNNN-V" con el dígito verificador correcto: el alta de proveedores lo valida al escribir.</summary>
    private static string CuitValido(int cuerpo)
    {
        var diez = $"30{cuerpo:D8}";
        int[] pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
        var suma = diez.Select((c, i) => (c - '0') * pesos[i]).Sum();
        var verificador = 11 - suma % 11;
        verificador = verificador switch { 11 => 0, 10 => 9, _ => verificador };
        return $"{diez}{verificador}";
    }

    private static AltaProveedor Alta(
        int idCondicion, string razon, string? fantasia = null, string? cuit = null, bool percibeIva = false,
        bool percibeIibb = false) =>
        new(razon, fantasia, cuit, idCondicion, null, null, null, null, null, null, null, null, null,
            PercibeIibb: percibeIibb, PercibeIva: percibeIva);

    private static async Task<int> CrearAsync(HttpClient admin, AltaProveedor alta)
    {
        var respuesta = await admin.PostAsJsonAsync("/api/proveedores", alta);
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, await respuesta.Content.ReadAsStringAsync());
        var creado = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        return creado.GetProperty("id").GetInt32();
    }

    private static async Task<JsonElement> LeerAsync(HttpClient cliente, int idEmpresa)
    {
        var respuesta = await cliente.GetAsync($"/api/proveedores/opciones-de-compra?idEmpresa={idEmpresa}");
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
        return await respuesta.Content.ReadFromJsonAsync<JsonElement>();
    }

    [Fact]
    public async Task ListaPorLaEtiquetaMostradaYElContratoTraeLosCamposDelEditor()
    {
        var (_, idEmpresa, idCondicion, mail, password) = await AprovisionarAsync(
            nameof(ListaPorLaEtiquetaMostradaYElContratoTraeLosCamposDelEditor));
        using var admin = await ClienteAsync(mail, password);
        await FijarAlicuotasDeLaEmpresaAsync(idEmpresa, 3m, 2.5m);

        var idZeta = await CrearAsync(admin, Alta(idCondicion, "Zeta Hnos SA", fantasia: "Almacén Central", cuit: CuitValido(11111111)));
        await CrearAsync(admin, Alta(idCondicion, "Beta SA", percibeIva: true));
        await CrearAsync(admin, Alta(idCondicion, "Alfa SA", fantasia: "Zorro", percibeIibb: true, percibeIva: true, cuit: CuitValido(22222222)));

        var cuerpo = await LeerAsync(admin, idEmpresa);
        var items = cuerpo.GetProperty("items").EnumerateArray().ToList();

        Assert.Equal(["Almacén Central", "Beta SA", "Zorro"], items.Select(i => i.GetProperty("etiqueta").GetString()));
        Assert.Equal(3m, cuerpo.GetProperty("alicuotaPercepcionIvaDeLaEmpresa").GetDecimal());
        Assert.Equal(2.5m, cuerpo.GetProperty("alicuotaPercepcionIibbDeLaEmpresa").GetDecimal());

        var central = items[0];
        Assert.Equal(idZeta, central.GetProperty("id").GetInt32());
        Assert.Equal("Zeta Hnos SA", central.GetProperty("razonSocial").GetString());
        Assert.Equal("Almacén Central", central.GetProperty("nombreFantasia").GetString());
        Assert.True(central.GetProperty("activo").GetBoolean());
        Assert.True(central.GetProperty("tieneDatosFiscales").GetBoolean());
        Assert.False(central.GetProperty("percibeIva").GetBoolean());
        Assert.Equal(JsonValueKind.Null, central.GetProperty("alicuotaPercepcionIvaPorDefecto").ValueKind);
        Assert.Equal(JsonValueKind.Null, central.GetProperty("alicuotaPercepcionIibbPorDefecto").ValueKind);

        var beta = items[1];
        Assert.False(beta.GetProperty("tieneDatosFiscales").GetBoolean());
        Assert.True(beta.GetProperty("percibeIva").GetBoolean());
        Assert.Equal(3m, beta.GetProperty("alicuotaPercepcionIvaPorDefecto").GetDecimal());
        Assert.Equal(JsonValueKind.Null, beta.GetProperty("alicuotaPercepcionIibbPorDefecto").ValueKind);

        var zorro = items[2];
        Assert.Equal(3m, zorro.GetProperty("alicuotaPercepcionIvaPorDefecto").GetDecimal());
        Assert.Equal(2.5m, zorro.GetProperty("alicuotaPercepcionIibbPorDefecto").GetDecimal());

        Assert.False(central.TryGetProperty("cuit", out _));
        Assert.False(central.TryGetProperty("saldo", out _));
        Assert.False(central.TryGetProperty("margen", out _));
    }

    /// <summary>Cláusula bajo prueba: la lista no tiene el tope de 200 de <c>ServicioDeProveedores.ListarAsync</c>.
    /// Mutación verificada (mutation-proof-tests): con <c>.Take(200)</c> en la lectura el test falla por el conteo.</summary>
    [Fact]
    public async Task NoTruncaA200ProveedoresYLaGrillaSigueTeniendoSuTope()
    {
        var (idTenant, idEmpresa, idCondicion, mail, password) = await AprovisionarAsync(
            nameof(NoTruncaA200ProveedoresYLaGrillaSigueTeniendoSuTope));
        using var admin = await ClienteAsync(mail, password);

        var ahora = DateTimeOffset.UtcNow;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            db.Proveedores.AddRange(Enumerable.Range(1, 230).Select(n => new Proveedor
            {
                IdTenant = idTenant, RazonSocial = $"Proveedor {n:D3}", IdCondicionFiscal = idCondicion,
                CreatedAt = ahora, UpdatedAt = ahora
            }));
            await db.SaveChangesAsync();
        }

        var items = (await LeerAsync(admin, idEmpresa)).GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(230, items.Count);
        Assert.Equal("Proveedor 001", items[0].GetProperty("etiqueta").GetString());
        Assert.Equal("Proveedor 230", items[^1].GetProperty("etiqueta").GetString());

        var grilla = await admin.GetFromJsonAsync<JsonElement>("/api/proveedores?tamanio=1000");
        Assert.Equal(200, grilla.GetProperty("items").GetArrayLength());
        Assert.Equal(230, grilla.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task UnProveedorDadoDeBajaNoApareceYUnoInactivoSiConSuFlag()
    {
        var (_, idEmpresa, idCondicion, mail, password) = await AprovisionarAsync(
            nameof(UnProveedorDadoDeBajaNoApareceYUnoInactivoSiConSuFlag));
        using var admin = await ClienteAsync(mail, password);

        var idBaja = await CrearAsync(admin, Alta(idCondicion, "Dado de baja"));
        await CrearAsync(admin, Alta(idCondicion, "Vivo"));
        var idInactivo = await CrearAsync(admin, Alta(idCondicion, "Inactivo"));

        var baja = await admin.DeleteAsync($"/api/proveedores/{idBaja}");
        Assert.True(baja.IsSuccessStatusCode, await baja.Content.ReadAsStringAsync());

        var detalle = await admin.GetFromJsonAsync<EdicionProveedor>($"/api/proveedores/{idInactivo}");
        var edicion = await admin.PutAsJsonAsync($"/api/proveedores/{idInactivo}", detalle! with { Activo = false });
        Assert.True(edicion.IsSuccessStatusCode, await edicion.Content.ReadAsStringAsync());

        var items = (await LeerAsync(admin, idEmpresa)).GetProperty("items").EnumerateArray().ToList();

        Assert.Equal(["Inactivo", "Vivo"], items.Select(i => i.GetProperty("etiqueta").GetString()));
        Assert.False(items[0].GetProperty("activo").GetBoolean());
        Assert.True(items[1].GetProperty("activo").GetBoolean());
    }

    [Fact]
    public async Task NoFiltraProveedoresDeOtroTenantNiResuelveUnaEmpresaAjena()
    {
        var (_, idEmpresaA, idCondicionA, mailA, passwordA) = await AprovisionarAsync(
            nameof(NoFiltraProveedoresDeOtroTenantNiResuelveUnaEmpresaAjena) + "-A");
        var (_, idEmpresaB, idCondicionB, mailB, passwordB) = await AprovisionarAsync(
            nameof(NoFiltraProveedoresDeOtroTenantNiResuelveUnaEmpresaAjena) + "-B");
        using var adminA = await ClienteAsync(mailA, passwordA);
        using var adminB = await ClienteAsync(mailB, passwordB);
        await CrearAsync(adminA, Alta(idCondicionA, "Solo de A"));
        await CrearAsync(adminB, Alta(idCondicionB, "Solo de B"));

        var deB = (await LeerAsync(adminB, idEmpresaB)).GetProperty("items").EnumerateArray()
            .Select(i => i.GetProperty("etiqueta").GetString()).ToList();
        Assert.Equal(["Solo de B"], deB);

        var ajena = await adminB.GetAsync($"/api/proveedores/opciones-de-compra?idEmpresa={idEmpresaA}");
        Assert.Equal(HttpStatusCode.NotFound, ajena.StatusCode);
    }

    [Fact]
    public async Task UnaEmpresaInexistenteEs404YSinIdEmpresaEs400()
    {
        var (_, _, _, mail, password) = await AprovisionarAsync(nameof(UnaEmpresaInexistenteEs404YSinIdEmpresaEs400));
        using var admin = await ClienteAsync(mail, password);

        var inexistente = await admin.GetAsync("/api/proveedores/opciones-de-compra?idEmpresa=99999999");
        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);

        var sinParametro = await admin.GetAsync("/api/proveedores/opciones-de-compra");
        Assert.Equal(HttpStatusCode.BadRequest, sinParametro.StatusCode);
    }

    [Fact]
    public async Task UnVendedorNoPuedeLeerlaPeroLaProyeccionMinimaSigueDisponible()
    {
        var (idTenant, idEmpresa, idCondicion, mailAdmin, passwordAdmin) = await AprovisionarAsync(
            nameof(UnVendedorNoPuedeLeerlaPeroLaProyeccionMinimaSigueDisponible));
        using var admin = await ClienteAsync(mailAdmin, passwordAdmin);
        await CrearAsync(admin, Alta(idCondicion, "Visible"));

        var hasheador = new HasheadorPbkdf2();
        var mailVendedor = $"{nameof(UnVendedorNoPuedeLeerlaPeroLaProyeccionMinimaSigueDisponible).ToLowerInvariant()}-v@ways.test";
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            db.Usuarios.Add(new Usuario
            {
                IdTenant = idTenant, NombreUsuario = "vendedor", Mail = mailVendedor, RolId = (int)RolConocido.Vendedor,
                PasswordHash = hasheador.Hashear(PasswordVendedor), PasswordAlgoritmo = hasheador.Algoritmo,
                PasswordActualizadoEl = ahora, CreatedAt = ahora, UpdatedAt = ahora
            });
            await db.SaveChangesAsync();
        }

        using var vendedor = await ClienteAsync(mailVendedor, PasswordVendedor);

        var respuesta = await vendedor.GetAsync($"/api/proveedores/opciones-de-compra?idEmpresa={idEmpresa}");
        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);

        var minima = await vendedor.GetAsync("/api/proveedores/opciones");
        Assert.Equal(HttpStatusCode.OK, minima.StatusCode);
    }
}
