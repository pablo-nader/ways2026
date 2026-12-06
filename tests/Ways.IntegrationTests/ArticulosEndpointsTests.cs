using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
using Ways.Application.Organizacion;
using Ways.Application.Usuarios; // PaginaDe<T>, SolicitudDeLogin
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// Slice 2 (tasks 2.5, 2.8-2.12, db-error-backstops skill): <c>ServicioDeArticulos</c>/
/// <c>ArticulosEndpoints</c> punta a punta contra Postgres real — carreras genuinas de
/// <c>codigo_interno</c> (autogenerado y provisto por el cliente) y <c>codigos_barra</c>,
/// resolución de disponibilidad por empresa, FKs nuevas de esta slice, ABM completo con la
/// policy <c>GestionDeCatalogo</c> (admin-only), y el 404 uniforme cross-tenant (ADR-8).
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordVendedor = "una-contraseña-larga";

    // Mismo motivo que CatalogosTests.OpcionesJson/OrganizacionTests.OpcionesJson: el server
    // registra JsonStringEnumConverter (Program.cs, "los enums viajan como texto") pero
    // ReadFromJsonAsync<T>()/GetFromJsonAsync<T>() sin opciones usa las opciones DEFAULT de
    // System.Text.Json del lado cliente, que no lo traen — ArticuloListado.UnidadVenta (NUNCA
    // null, a diferencia de TipoDocumento? de Cliente) revienta la deserialización sin esto.
    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter() }
    };

    private async Task<(int IdTenant, int IdArea, int IdAlicuotaIva, string MailAdmin, string PasswordAdmin)>
        AprovisionarTenantAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);

        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>();
        Assert.NotNull(resultado);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var area = new Area
        {
            IdTenant = resultado!.IdTenant, Nombre = $"{nombre}-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaIva = await db.AlicuotasIva.Select(a => a.Id).FirstAsync();

        return (resultado.IdTenant, area.Id, idAlicuotaIva, mailAdmin, resultado.PasswordTemporal);
    }

    private async Task<HttpClient> ClienteLogueadoAsync(string mail, string password)
    {
        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private async Task<string> SembrarVendedorAsync(int idTenant, string nombre)
    {
        var hasheador = new HasheadorPbkdf2();
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var mail = $"{nombre.ToLowerInvariant()}-vendedor@ways.test";

        db.Usuarios.Add(new Usuario
        {
            IdTenant = idTenant,
            NombreUsuario = "vendedor",
            Mail = mail,
            RolId = (int)RolConocido.Vendedor,
            PasswordHash = hasheador.Hashear(PasswordVendedor),
            PasswordAlgoritmo = hasheador.Algoritmo,
            PasswordActualizadoEl = ahora,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });
        await db.SaveChangesAsync();

        return mail;
    }

    private async Task<int> SembrarEmpresaAsync(int idTenant, string nombre)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var empresa = new Empresa { IdTenant = idTenant, RazonSocial = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.Empresas.Add(empresa);
        await db.SaveChangesAsync();

        return empresa.Id;
    }

    private static AltaArticulo AltaValida(int idArea, int idAlicuotaIva, string? codigoInterno = null) =>
        new(
            CodigoInterno: codigoInterno,
            Nombre: "Coca Cola 500ml",
            Descripcion: null,
            IdArea: idArea,
            IdCategoria: null,
            IdMarca: null,
            IdGrupo: null,
            IdProveedorHabitual: null,
            IdAlicuotaIva: idAlicuotaIva,
            UnidadVenta: UnidadVenta.Unidad,
            UnidadesPorBulto: null,
            EsProducto: true,
            CostoLista: null,
            DescuentoProveedor: null);

    // ---- task 2.8: codigo_interno ----------------------------------------------------------

    /// <summary>Spec: Concurrent autogeneration yields no gaps or duplicates. Sin interceptor
    /// de rendezvous (mismo criterio que <c>ClientesEndpointsTests</c>): el lock de fila de
    /// <c>numeraciones_articulos</c> ya serializa la carrera por construcción.</summary>
    [Fact]
    public async Task LaCreacionConcurrenteSinCodigoInternoAsignaValoresDistintosSinExponerElBackstop()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(LaCreacionConcurrenteSinCodigoInternoAsignaValoresDistintosSinExponerElBackstop));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var altaA = AltaValida(idArea, idAlicuotaIva) with { Nombre = "Artículo A" };
        var altaB = AltaValida(idArea, idAlicuotaIva) with { Nombre = "Artículo B" };

        var tareaA = admin.PostAsJsonAsync("/api/articulos", altaA);
        var tareaB = admin.PostAsJsonAsync("/api/articulos", altaB);

        var respuestas = await Task.WhenAll(tareaA, tareaB);

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.Created, r.StatusCode));

        var creados = await Task.WhenAll(respuestas.Select(r => r.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson)));
        var codigos = creados.Select(a => a!.CodigoInterno).Distinct().ToList();

        Assert.Equal(2, codigos.Count);
    }

    /// <summary>Spec: User-supplied codigo_interno is honored when unique.</summary>
    [Fact]
    public async Task CrearConCodigoInternoProvistoLoRespeta()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(CrearConCodigoInternoProvistoLoRespeta));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var alta = AltaValida(idArea, idAlicuotaIva, codigoInterno: "COD-100");

        var respuesta = await admin.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);

        var creado = await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);
        Assert.Equal("COD-100", creado!.CodigoInterno);
    }

    /// <summary>Spec: Duplicate user-supplied codigo_interno is rejected.</summary>
    [Fact]
    public async Task CrearConCodigoInternoDuplicadoDevuelve409()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(CrearConCodigoInternoDuplicadoDevuelve409));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var alta = AltaValida(idArea, idAlicuotaIva, codigoInterno: "COD-200");
        var primera = await admin.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, primera.StatusCode);

        var segunda = await admin.PostAsJsonAsync("/api/articulos", alta with { Nombre = "Otro nombre" });

        Assert.Equal(HttpStatusCode.Conflict, segunda.StatusCode);
        var problema = await segunda.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("codigo_interno_duplicado", problema.GetProperty("codigo").GetString());
    }

    /// <summary>Spec: Duplicate user-supplied codigo_interno is rejected — carrera genuina: a
    /// diferencia del camino autogenerado (contador con lock de fila), acá no hay ningún lock
    /// que serialice la carrera por construcción (mismo criterio que
    /// <c>ProveedoresEndpointsTests.LaCreacionConcurrenteConElMismoCuitDaExactamenteUnGanador</c>)
    /// — dos POST con el mismo <c>codigo_interno</c> provisto, lanzados con
    /// <c>Task.WhenAll</c>, compiten de verdad.</summary>
    [Fact]
    public async Task LaCreacionConcurrenteConElMismoCodigoInternoProvistoDaExactamenteUnGanador()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(LaCreacionConcurrenteConElMismoCodigoInternoProvistoDaExactamenteUnGanador));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        const string codigoCompartido = "COD-RACE";
        var altaA = AltaValida(idArea, idAlicuotaIva, codigoCompartido) with { Nombre = "Artículo A" };
        var altaB = AltaValida(idArea, idAlicuotaIva, codigoCompartido) with { Nombre = "Artículo B" };

        var tareaA = admin.PostAsJsonAsync("/api/articulos", altaA);
        var tareaB = admin.PostAsJsonAsync("/api/articulos", altaB);

        var respuestas = await Task.WhenAll(tareaA, tareaB);
        var estados = respuestas.Select(r => r.StatusCode).ToList();

        Assert.Contains(HttpStatusCode.Created, estados);
        Assert.Contains(HttpStatusCode.Conflict, estados);

        var respuestaConflicto = respuestas.Single(r => r.StatusCode == HttpStatusCode.Conflict);
        var problema = await respuestaConflicto.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("codigo_interno_duplicado", problema.GetProperty("codigo").GetString());
    }

    // ---- task 2.9: codigos_barra -----------------------------------------------------------

    /// <summary>Spec: Same barcode across different tenants is allowed.</summary>
    [Fact]
    public async Task ElMismoCodigoDeBarraEnDosTenantsEsPermitido()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(ElMismoCodigoDeBarraEnDosTenantsEsPermitido) + "-A");
        var (_, idAreaB, idAlicuotaIvaB, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(ElMismoCodigoDeBarraEnDosTenantsEsPermitido) + "-B");

        const string codigoCompartido = "7791234567890";

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);
        var respuestaA = await adminA.PostAsJsonAsync(
            $"/api/articulos/{articuloA.Id}/codigos-barra", new AltaCodigoBarra(codigoCompartido));
        Assert.Equal(HttpStatusCode.Created, respuestaA.StatusCode);

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var articuloB = await CrearArticuloAsync(adminB, idAreaB, idAlicuotaIvaB);
        var respuestaB = await adminB.PostAsJsonAsync(
            $"/api/articulos/{articuloB.Id}/codigos-barra", new AltaCodigoBarra(codigoCompartido));
        Assert.Equal(HttpStatusCode.Created, respuestaB.StatusCode);
    }

    /// <summary>Spec: Duplicate barcode within the same tenant is rejected.</summary>
    [Fact]
    public async Task AgregarUnCodigoDeBarraDuplicadoEnElMismoTenantDevuelve409()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(AgregarUnCodigoDeBarraDuplicadoEnElMismoTenantDevuelve409));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var articuloUno = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "Artículo 1");
        var articuloDos = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "Artículo 2");

        const string codigo = "7791234567890";
        var primero = await admin.PostAsJsonAsync($"/api/articulos/{articuloUno.Id}/codigos-barra", new AltaCodigoBarra(codigo));
        Assert.Equal(HttpStatusCode.Created, primero.StatusCode);

        var segundo = await admin.PostAsJsonAsync($"/api/articulos/{articuloDos.Id}/codigos-barra", new AltaCodigoBarra(codigo));

        Assert.Equal(HttpStatusCode.Conflict, segundo.StatusCode);
        var problema = await segundo.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("codigo_barra_duplicado", problema.GetProperty("codigo").GetString());
    }

    /// <summary>Spec: Concurrent creation race yields exactly one winner — carrera genuina:
    /// <c>codigo</c> es un valor provisto por el cliente HTTP, sin lock de fila que la
    /// serialice por construcción.</summary>
    [Fact]
    public async Task LaCreacionConcurrenteConElMismoCodigoDeBarraDaExactamenteUnGanador()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(LaCreacionConcurrenteConElMismoCodigoDeBarraDaExactamenteUnGanador));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var articuloUno = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "Artículo 1");
        var articuloDos = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "Artículo 2");

        const string codigoCompartido = "7799999999999";

        var tareaA = admin.PostAsJsonAsync($"/api/articulos/{articuloUno.Id}/codigos-barra", new AltaCodigoBarra(codigoCompartido));
        var tareaB = admin.PostAsJsonAsync($"/api/articulos/{articuloDos.Id}/codigos-barra", new AltaCodigoBarra(codigoCompartido));

        var respuestas = await Task.WhenAll(tareaA, tareaB);
        var estados = respuestas.Select(r => r.StatusCode).ToList();

        Assert.Contains(HttpStatusCode.Created, estados);
        Assert.Contains(HttpStatusCode.Conflict, estados);

        var respuestaConflicto = respuestas.Single(r => r.StatusCode == HttpStatusCode.Conflict);
        var problema = await respuestaConflicto.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("codigo_barra_duplicado", problema.GetProperty("codigo").GetString());
    }

    /// <summary>Spec: Admin removes a barcode without affecting the articulo.</summary>
    [Fact]
    public async Task UnAdminRemueveUnCodigoDeBarraSinAfectarElArticulo()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnAdminRemueveUnCodigoDeBarraSinAfectarElArticulo));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var codigoUno = await AgregarCodigoBarraAsync(admin, articulo.Id, "7791111111111");
        await AgregarCodigoBarraAsync(admin, articulo.Id, "7792222222222");

        var baja = await admin.DeleteAsync($"/api/articulos/{articulo.Id}/codigos-barra/{codigoUno.Id}");
        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);

        var articuloTrasBaja = await admin.GetFromJsonAsync<ArticuloListado>($"/api/articulos/{articulo.Id}", OpcionesJson);
        Assert.NotNull(articuloTrasBaja);
        Assert.Equal(articulo.Nombre, articuloTrasBaja!.Nombre);
    }

    /// <summary>Spec: Barcode Add/Remove Management — el GET expone los códigos activos
    /// persistidos (incluidos los cargados en un request anterior, no solo en la sesión de
    /// cliente actual) y excluye los dados de baja, mismo filtro <c>BajaLogica</c> que el
    /// resto del ABM.</summary>
    [Fact]
    public async Task ListarCodigosDeBarraDevuelveLosActivosYExcluyeLosDadosDeBaja()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(ListarCodigosDeBarraDevuelveLosActivosYExcluyeLosDadosDeBaja));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var codigoUno = await AgregarCodigoBarraAsync(admin, articulo.Id, "7791111111111");
        var codigoDos = await AgregarCodigoBarraAsync(admin, articulo.Id, "7792222222222");

        var baja = await admin.DeleteAsync($"/api/articulos/{articulo.Id}/codigos-barra/{codigoUno.Id}");
        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);

        var listado = await admin.GetFromJsonAsync<List<CodigoBarraListado>>($"/api/articulos/{articulo.Id}/codigos-barra");

        Assert.NotNull(listado);
        Assert.DoesNotContain(listado!, c => c.Id == codigoUno.Id);
        Assert.Contains(listado, c => c.Id == codigoDos.Id && c.Codigo == "7792222222222");
    }

    // ---- task 2.10: disponibilidad ---------------------------------------------------------

    /// <summary>Spec: Default-true articulo is visible to a later empresa.</summary>
    [Fact]
    public async Task UnArticuloDisponibleParaTodasEsVisibleParaUnaEmpresaCreadaDespues()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnArticuloDisponibleParaTodasEsVisibleParaUnaEmpresaCreadaDespues));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(UnArticuloDisponibleParaTodasEsVisibleParaUnaEmpresaCreadaDespues));

        var listado = await admin.GetFromJsonAsync<PaginaDe<ArticuloListado>>($"/api/articulos?idEmpresa={idEmpresa}", OpcionesJson);

        Assert.NotNull(listado);
        Assert.Contains(listado!.Items, a => a.Id == articulo.Id);
    }

    /// <summary>Spec: Explicit subset excludes other empresas.</summary>
    [Fact]
    public async Task UnArticuloRestringidoNoEsVisibleParaUnaEmpresaFueraDelSubset()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnArticuloRestringidoNoEsVisibleParaUnaEmpresaFueraDelSubset));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var idEmpresaIncluida = await SembrarEmpresaAsync(idTenant, nameof(UnArticuloRestringidoNoEsVisibleParaUnaEmpresaFueraDelSubset) + "-incluida");
        var idEmpresaExcluida = await SembrarEmpresaAsync(idTenant, nameof(UnArticuloRestringidoNoEsVisibleParaUnaEmpresaFueraDelSubset) + "-excluida");

        var alta = AltaValida(idArea, idAlicuotaIva) with
        {
            DisponibleParaTodas = false,
            IdsEmpresas = [idEmpresaIncluida]
        };
        var respuesta = await admin.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var creado = await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);

        var listadoIncluida = await admin.GetFromJsonAsync<PaginaDe<ArticuloListado>>($"/api/articulos?idEmpresa={idEmpresaIncluida}", OpcionesJson);
        Assert.Contains(listadoIncluida!.Items, a => a.Id == creado!.Id);

        var listadoExcluida = await admin.GetFromJsonAsync<PaginaDe<ArticuloListado>>($"/api/articulos?idEmpresa={idEmpresaExcluida}", OpcionesJson);
        Assert.DoesNotContain(listadoExcluida!.Items, a => a.Id == creado!.Id);
    }

    /// <summary>judgment-day ronda 1 (item 1d, companion HTTP del root cause CRITICAL): un
    /// artículo YA restringido que se edita con <c>IdsEmpresas</c> en <c>null</c> (sin cambiar
    /// <c>DisponibleParaTodas</c>) tiene que rechazarse con 400 — antes de este fix reventaba
    /// con un 500 (<see cref="NullReferenceException"/> sin traducir) porque
    /// <c>ReglaDeArticulos</c> solo validaba la transición <c>true -&gt; false</c>, no el
    /// estado resultante.</summary>
    [Fact]
    public async Task UnPutSobreUnArticuloYaRestringidoConIdsEmpresasNuloDevuelve400()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnPutSobreUnArticuloYaRestringidoConIdsEmpresasNuloDevuelve400));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(UnPutSobreUnArticuloYaRestringidoConIdsEmpresasNuloDevuelve400));

        var alta = AltaValida(idArea, idAlicuotaIva) with { DisponibleParaTodas = false, IdsEmpresas = [idEmpresa] };
        var respuestaAlta = await admin.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, respuestaAlta.StatusCode);
        var creado = await respuestaAlta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);

        var edicion = EdicionDesde(creado!) with { DisponibleParaTodas = false, IdsEmpresas = null };
        var respuesta = await admin.PutAsJsonAsync($"/api/articulos/{creado!.Id}", edicion);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("subset_de_empresas_requerido", problema.GetProperty("codigo").GetString());
    }

    /// <summary>db-error-backstops (judgment-day ronda 2, item 1): la forma "preferida" (dos PUT
    /// concurrentes restringiendo el MISMO artículo a la MISMA empresa, arrancando sin subset
    /// previo) se probó honestamente primero y resultó NO reproducible: <c>ActualizarAsync</c>
    /// también hace <c>UPDATE</c> sobre la fila del propio <c>articulo</c> (mismo <c>id</c>) antes
    /// del DELETE+INSERT del subset, así que esa fila actúa como mutex de facto — la segunda
    /// transacción bloquea en el <c>UPDATE</c>, y cuando retoma (tras el commit de la primera) su
    /// DELETE ya ve —y borra— la fila recién comiteada por la otra, evitando la colisión de la PK
    /// por completo (~17/18 corridas manuales: 200/200 sin 409). Cuando sí hubo colisión, fue un
    /// deadlock retryable (<c>EnableRetryOnFailure</c>, <c>DependencyInjection.cs</c>) que EF
    /// reintentó transparentemente hasta converger — nunca un 23505 expuesto. Fallback (según
    /// contrato de la skill): duplicar la fila de <c>articulos_empresas</c> por SQL directo,
    /// bypasseando <c>ServicioDeArticulos</c> por completo (mismo criterio que
    /// <c>BackstopClientesYProveedoresTests.UnaFilaConNumeroDuplicadoInsertadaPorFueraDelContadorViolaLaUnicidad</c>):
    /// no hay forma de ejercer este 409 a través de <c>PUT /api/articulos/{id}</c> —
    /// <c>ActualizarAsync</c> siempre borra el subset completo del artículo ANTES de reinsertarlo
    /// (scoped por <c>IdArticulo</c>), así que ninguna secuencia de requests HTTP puede dejar dos
    /// filas con la misma PK compuesta para el mismo artículo; el bypass solo es alcanzable con
    /// SQL directo, como hace esta prueba.</summary>
    [Fact]
    public async Task UnaFilaDeSubsetDuplicadaInsertadaPorFueraDelServicioViolaLaPk()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnaFilaDeSubsetDuplicadaInsertadaPorFueraDelServicioViolaLaPk));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(UnaFilaDeSubsetDuplicadaInsertadaPorFueraDelServicioViolaLaPk));

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", idTenant);

        await using (var primero = cruda.CreateCommand())
        {
            primero.CommandText =
                "INSERT INTO articulos_empresas (id_articulo, id_empresa, id_tenant) VALUES ($1, $2, $3)";
            primero.Parameters.Add(new NpgsqlParameter { Value = articulo.Id });
            primero.Parameters.Add(new NpgsqlParameter { Value = idEmpresa });
            primero.Parameters.Add(new NpgsqlParameter { Value = idTenant });
            await primero.ExecuteNonQueryAsync();
        }

        await using var segundo = cruda.CreateCommand();
        segundo.CommandText =
            "INSERT INTO articulos_empresas (id_articulo, id_empresa, id_tenant) VALUES ($1, $2, $3)";
        segundo.Parameters.Add(new NpgsqlParameter { Value = articulo.Id });
        segundo.Parameters.Add(new NpgsqlParameter { Value = idEmpresa });
        segundo.Parameters.Add(new NpgsqlParameter { Value = idTenant });

        var excepcion = await Assert.ThrowsAsync<PostgresException>(() => segundo.ExecuteNonQueryAsync());
        Assert.Equal("23505", excepcion.SqlState);
        Assert.Equal("PK_articulos_empresas", excepcion.ConstraintName);
    }

    /// <summary>judgment-day ronda 2 (item 2, sugerencia): recorrido end-to-end del escenario
    /// documentado en <c>ServicioDeArticulos.ObtenerAsync</c> — un cliente HTTP arma el PUT de
    /// no-op tomando <c>IdsEmpresas</c> verbatim del detalle GET, sin perder ni duplicar el
    /// subset.</summary>
    [Fact]
    public async Task UnPutDeNoOpConLosIdsEmpresasDelGetPreservaElSubset()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnPutDeNoOpConLosIdsEmpresasDelGetPreservaElSubset));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(UnPutDeNoOpConLosIdsEmpresasDelGetPreservaElSubset));

        var alta = AltaValida(idArea, idAlicuotaIva) with { DisponibleParaTodas = false, IdsEmpresas = [idEmpresa] };
        var respuestaAlta = await admin.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, respuestaAlta.StatusCode);
        var creado = await respuestaAlta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);

        var detalle = await admin.GetFromJsonAsync<ArticuloListado>($"/api/articulos/{creado!.Id}", OpcionesJson);
        Assert.NotNull(detalle);
        Assert.Equal([idEmpresa], detalle!.IdsEmpresas);

        var edicion = EdicionDesde(detalle) with { IdsEmpresas = detalle.IdsEmpresas };
        var respuestaPut = await admin.PutAsJsonAsync($"/api/articulos/{detalle.Id}", edicion);

        Assert.Equal(HttpStatusCode.OK, respuestaPut.StatusCode);
        var actualizado = await respuestaPut.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);
        Assert.Equal([idEmpresa], actualizado!.IdsEmpresas);

        var detalleTrasPut = await admin.GetFromJsonAsync<ArticuloListado>($"/api/articulos/{detalle.Id}", OpcionesJson);
        Assert.Equal([idEmpresa], detalleTrasPut!.IdsEmpresas);
    }

    /// <summary>Movido desde <c>ServicioDeArticulosTests.EditarUnArticuloFunciona</c>
    /// (fix/articulos-lock-referencias): <c>ActualizarAsync</c> ahora abre transacción explícita
    /// (envuelve los 5 chequeos de referencia lockeados de <c>GuardaDeReferencias</c>), fuera del
    /// alcance del proveedor InMemory. Cubre la edición de campos básicos.</summary>
    [Fact]
    public async Task EditarActualizaCamposBasicosDelArticulo()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(EditarActualizaCamposBasicosDelArticulo));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var edicion = EdicionDesde(creado) with { Nombre = "Nombre Editado" };

        var respuesta = await admin.PutAsJsonAsync($"/api/articulos/{creado.Id}", edicion);
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        var editado = await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);
        Assert.Equal("Nombre Editado", editado!.Nombre);
    }

    /// <summary>Movido desde <c>ServicioDeArticulosTests.EditarConDisponibleParaTodasFalseConSubsetFunciona</c>
    /// (fix/articulos-lock-referencias) — mismo motivo que <c>EditarActualizaCamposBasicosDelArticulo</c>.
    /// Spec: Explicit subset excludes other empresas — afirma el estado PERSISTIDO (lectura
    /// independiente de <c>articulos_empresas</c>), no solo el eco del PUT.</summary>
    [Fact]
    public async Task EditarConSubsetDeEmpresasPersisteElSubconjunto()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(EditarConSubsetDeEmpresasPersisteElSubconjunto));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(EditarConSubsetDeEmpresasPersisteElSubconjunto));

        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var edicion = EdicionDesde(creado) with { DisponibleParaTodas = false, IdsEmpresas = [idEmpresa] };

        var respuesta = await admin.PutAsJsonAsync($"/api/articulos/{creado.Id}", edicion);
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        var editado = await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);
        Assert.False(editado!.DisponibleParaTodas);
        Assert.Equal([idEmpresa], editado.IdsEmpresas);

        await using var lectura = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        var filas = await lectura.ArticulosEmpresas.Where(ae => ae.IdArticulo == creado.Id).ToListAsync();
        Assert.Single(filas);
        Assert.Equal(idEmpresa, filas[0].IdEmpresa);
    }

    /// <summary>Movido desde <c>ServicioDeArticulosTests.EditarConIdsEmpresasDuplicadosInsertaUnaSolaFila</c>
    /// (fix/articulos-lock-referencias) — mismo motivo que las de arriba. judgment-day ronda 1
    /// (item 3): un payload con un id repetido no debe generar dos filas de subset ni ningún
    /// error — <c>.Distinct()</c> corre antes de validar/insertar.</summary>
    [Fact]
    public async Task EditarConIdsEmpresasDuplicadosPersisteUnaSolaFila()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(EditarConIdsEmpresasDuplicadosPersisteUnaSolaFila));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(EditarConIdsEmpresasDuplicadosPersisteUnaSolaFila));

        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var edicion = EdicionDesde(creado) with
        {
            DisponibleParaTodas = false,
            IdsEmpresas = [idEmpresa, idEmpresa]
        };

        var respuesta = await admin.PutAsJsonAsync($"/api/articulos/{creado.Id}", edicion);
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        var editado = await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);
        Assert.Equal([idEmpresa], editado!.IdsEmpresas);

        await using var lectura = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        var filas = await lectura.ArticulosEmpresas.Where(ae => ae.IdArticulo == creado.Id).ToListAsync();
        Assert.Single(filas);
    }

    /// <summary>Spec: Cross-tenant empresa reference is blocked.</summary>
    [Fact]
    public async Task CrearConEmpresaDeOtroTenantEnElSubsetDevuelve400()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(CrearConEmpresaDeOtroTenantEnElSubsetDevuelve400) + "-A");
        var (idTenantB, _, _, _, _) =
            await AprovisionarTenantAsync(nameof(CrearConEmpresaDeOtroTenantEnElSubsetDevuelve400) + "-B");
        var idEmpresaDeB = await SembrarEmpresaAsync(idTenantB, nameof(CrearConEmpresaDeOtroTenantEnElSubsetDevuelve400) + "-empresa");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);

        var alta = AltaValida(idAreaA, idAlicuotaIvaA) with
        {
            DisponibleParaTodas = false,
            IdsEmpresas = [idEmpresaDeB]
        };
        var respuesta = await adminA.PostAsJsonAsync("/api/articulos", alta);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("referencia_invalida", problema.GetProperty("codigo").GetString());
    }

    /// <summary>judgment-day ronda 1 (item 4b): mismo criterio que
    /// <c>UnVendedorNoPuedeAgregarCodigosDeBarra</c>, para el sub-route DELETE.</summary>
    [Fact]
    public async Task UnVendedorNoPuedeEliminarCodigosDeBarra()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnVendedorNoPuedeEliminarCodigosDeBarra));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var codigoBarra = await AgregarCodigoBarraAsync(admin, articulo.Id, "7791234567890");

        var mailVendedor = await SembrarVendedorAsync(idTenant, nameof(UnVendedorNoPuedeEliminarCodigosDeBarra));
        using var vendedor = await ClienteLogueadoAsync(mailVendedor, PasswordVendedor);

        var respuesta = await vendedor.DeleteAsync($"/api/articulos/{articulo.Id}/codigos-barra/{codigoBarra.Id}");

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    // ---- task 2.11: FK smoke tests ---------------------------------------------------------

    [Fact]
    public async Task CrearConIdAreaInexistenteDevuelve400()
    {
        var (_, _, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(CrearConIdAreaInexistenteDevuelve400));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var respuesta = await admin.PostAsJsonAsync("/api/articulos", AltaValida(idArea: 999_999, idAlicuotaIva));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("referencia_invalida", problema.GetProperty("codigo").GetString());
    }

    /// <summary>Movido desde <c>ServicioDeArticulosTests.CrearConIdAreaDeOtroTenantEsRechazado</c>
    /// (fix/articulos-lock-referencias): el chequeo de área ahora corre DENTRO de la transacción
    /// explícita de <c>CrearAsync</c>, fuera del alcance del proveedor InMemory — mismo criterio
    /// que <c>CrearConIdCategoriaDeOtroTenantDevuelve400</c> de abajo. El filtro de EF (+ RLS por
    /// debajo) ya deja afuera un área de otro tenant, así que da el mismo 400 que "no existe".</summary>
    [Fact]
    public async Task CrearConIdAreaDeOtroTenantDevuelve400()
    {
        var (_, _, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(CrearConIdAreaDeOtroTenantDevuelve400) + "-A");
        var (_, idAreaB, _, _, _) =
            await AprovisionarTenantAsync(nameof(CrearConIdAreaDeOtroTenantDevuelve400) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var alta = AltaValida(idAreaB, idAlicuotaIvaA);
        var respuesta = await adminA.PostAsJsonAsync("/api/articulos", alta);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("referencia_invalida", problema.GetProperty("codigo").GetString());
    }

    [Fact]
    public async Task CrearConIdCategoriaDeOtroTenantDevuelve400()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(CrearConIdCategoriaDeOtroTenantDevuelve400) + "-A");
        var (idTenantB, _, _, _, _) =
            await AprovisionarTenantAsync(nameof(CrearConIdCategoriaDeOtroTenantDevuelve400) + "-B");

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var categoriaDeB = new Categoria { IdTenant = idTenantB, Nombre = "Categoría de B", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Categorias.Add(categoriaDeB);
        await db.SaveChangesAsync();

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var alta = AltaValida(idAreaA, idAlicuotaIvaA) with { IdCategoria = categoriaDeB.Id };
        var respuesta = await adminA.PostAsJsonAsync("/api/articulos", alta);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("referencia_invalida", problema.GetProperty("codigo").GetString());
    }

    [Fact]
    public async Task CrearConIdAlicuotaIvaInexistenteDevuelve400()
    {
        var (_, idArea, _, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(CrearConIdAlicuotaIvaInexistenteDevuelve400));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var respuesta = await admin.PostAsJsonAsync("/api/articulos", AltaValida(idArea, idAlicuotaIva: 999_999));

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        var problema = await respuesta.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("referencia_invalida", problema.GetProperty("codigo").GetString());
    }

    /// <summary>fk_codigos_barra_articulo: agregar un código de barras a un artículo
    /// inexistente da el mismo 404 uniforme (ADR-8), no un 400 — el artículo padre se resuelve
    /// primero por <c>BuscarAsync</c>.</summary>
    [Fact]
    public async Task AgregarCodigoBarraAUnArticuloInexistenteDevuelve404()
    {
        var (_, _, _, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(AgregarCodigoBarraAUnArticuloInexistenteDevuelve404));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var respuesta = await admin.PostAsJsonAsync("/api/articulos/999999/codigos-barra", new AltaCodigoBarra("7791234567890"));

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>judgment-day ronda 1 (item 4c): ADR-8 — agregar un código de barras a un
    /// artículo de OTRO tenant da el mismo 404 uniforme que "no existe" (el filtro de EF/RLS
    /// deja la fila invisible antes de que <c>BuscarAsync</c> decida nada).</summary>
    [Fact]
    public async Task AgregarCodigoBarraAUnArticuloDeOtroTenantDevuelve404()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(AgregarCodigoBarraAUnArticuloDeOtroTenantDevuelve404) + "-A");
        var (_, _, _, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(AgregarCodigoBarraAUnArticuloDeOtroTenantDevuelve404) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloDeA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var respuesta = await adminB.PostAsJsonAsync(
            $"/api/articulos/{articuloDeA.Id}/codigos-barra", new AltaCodigoBarra("7791234567890"));

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>judgment-day ronda 1 (item 4c): mismo criterio que
    /// <c>AgregarCodigoBarraAUnArticuloDeOtroTenantDevuelve404</c>, para el DELETE.</summary>
    [Fact]
    public async Task EliminarCodigoBarraDeUnArticuloDeOtroTenantDevuelve404()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(EliminarCodigoBarraDeUnArticuloDeOtroTenantDevuelve404) + "-A");
        var (_, _, _, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(EliminarCodigoBarraDeUnArticuloDeOtroTenantDevuelve404) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloDeA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);
        var codigoBarraDeA = await AgregarCodigoBarraAsync(adminA, articuloDeA.Id, "7791234567890");

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var respuesta = await adminB.DeleteAsync($"/api/articulos/{articuloDeA.Id}/codigos-barra/{codigoBarraDeA.Id}");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>ADR-8: mismo 404 uniforme que <see cref="AgregarCodigoBarraAUnArticuloInexistenteDevuelve404"/>,
    /// para el GET de listado.</summary>
    [Fact]
    public async Task ListarCodigosDeBarraDeUnArticuloInexistenteDevuelve404()
    {
        var (_, _, _, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(ListarCodigosDeBarraDeUnArticuloInexistenteDevuelve404));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var respuesta = await admin.GetAsync("/api/articulos/999999/codigos-barra");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>ADR-8: mismo 404 uniforme que <see cref="AgregarCodigoBarraAUnArticuloDeOtroTenantDevuelve404"/>,
    /// para el GET de listado.</summary>
    [Fact]
    public async Task ListarCodigosDeBarraDeUnArticuloDeOtroTenantDevuelve404()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(ListarCodigosDeBarraDeUnArticuloDeOtroTenantDevuelve404) + "-A");
        var (_, _, _, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(ListarCodigosDeBarraDeUnArticuloDeOtroTenantDevuelve404) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloDeA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var respuesta = await adminB.GetAsync($"/api/articulos/{articuloDeA.Id}/codigos-barra");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    // ---- task 2.12: ABM round trip + autorización ------------------------------------------

    [Fact]
    public async Task UnAdminCreaYDaDeBajaUnArticulo()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnAdminCreaYDaDeBajaUnArticulo));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "De alta y baja");

        var baja = await admin.DeleteAsync($"/api/articulos/{creado.Id}");
        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);

        var listado = await admin.GetFromJsonAsync<PaginaDe<ArticuloListado>>("/api/articulos?busqueda=De+alta+y+baja", OpcionesJson);
        Assert.DoesNotContain(listado!.Items, a => a.Id == creado.Id);

        // (judgment-day, los dos jueces) El GET de DETALLE, no solo el listado: es la aserción que
        // tenía ServicioDeArticulosTests.EliminarUnArticuloFunciona —el test InMemory que se retiró
        // porque el proveedor no abre la transacción que EliminarAsync ahora usa— y sin ella la baja
        // quedaba cubierta únicamente por la vía del listado. Son dos proyecciones distintas sobre
        // el mismo filtro BajaLogica; que las dos lo respeten se afirma por separado.
        var detalle = await admin.GetAsync($"/api/articulos/{creado.Id}");
        Assert.Equal(HttpStatusCode.NotFound, detalle.StatusCode);
    }

    /// <summary>(judgment-day, hallazgo CRITICAL) La PRECEDENCIA del PUT: un id que no existe rinde
    /// 404 AUNQUE el body sea inválido. Cuando la lectura del artículo se mudó adentro de la
    /// transacción (skill <c>single-read-under-lock</c>), el <c>EXISTS</c> que la reemplazó quedó
    /// DESPUÉS de los validadores de payload y de dos idas a la base, así que ese caso pasó a 400:
    /// el contrato cambió en silencio y ningún test lo fijaba. Es la SEGUNDA vez que esta misma
    /// inversión aparece en el programa —la primera fue <c>ServicioDeOfertas.ActualizarAsync</c>—,
    /// de ahí que acá quede fijada.
    ///
    /// LA CLÁUSULA es que ese <c>EXISTS</c> sea la PRIMERA sentencia de
    /// <see cref="ServicioDeArticulos.ActualizarAsync"/>: basta bajarlo debajo de
    /// <c>NormalizarRequerido</c> para que la primera mitad devuelva 400.
    ///
    /// Las dos mitades son la MISMA afirmación y las dos hacen falta: sin la segunda, un body que
    /// resultara VÁLIDO haría pasar la primera por la razón equivocada (cualquier PUT a un id
    /// inexistente da 404). La segunda prueba que ese mismo body es de verdad un 400 cuando el
    /// artículo existe, así que el 404 de la primera solo puede venir de la precedencia.</summary>
    [Fact]
    public async Task UnPutConBodyInvalidoSobreUnArticuloInexistenteDa404YNo400()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnPutConBodyInvalidoSobreUnArticuloInexistenteDa404YNo400));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "Precedencia del 404");
        var bodyInvalido = EdicionDesde(creado) with { Nombre = "   " };

        var inexistente = await admin.PutAsJsonAsync($"/api/articulos/{creado.Id + 100_000}", bodyInvalido);
        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);

        var existente = await admin.PutAsJsonAsync($"/api/articulos/{creado.Id}", bodyInvalido);
        Assert.Equal(HttpStatusCode.BadRequest, existente.StatusCode);
        var problema = await existente.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("nombre_requerido", problema.GetProperty("codigo").GetString());
    }

    [Fact]
    public async Task UnVendedorNoPuedeCrearArticulos()
    {
        var (idTenant, idArea, idAlicuotaIva, _, _) =
            await AprovisionarTenantAsync(nameof(UnVendedorNoPuedeCrearArticulos));
        var mailVendedor = await SembrarVendedorAsync(idTenant, nameof(UnVendedorNoPuedeCrearArticulos));
        using var vendedor = await ClienteLogueadoAsync(mailVendedor, PasswordVendedor);

        var respuesta = await vendedor.PostAsJsonAsync("/api/articulos", AltaValida(idArea, idAlicuotaIva));

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    [Fact]
    public async Task UnVendedorNoPuedeAgregarCodigosDeBarra()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnVendedorNoPuedeAgregarCodigosDeBarra));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);

        var mailVendedor = await SembrarVendedorAsync(idTenant, nameof(UnVendedorNoPuedeAgregarCodigosDeBarra));
        using var vendedor = await ClienteLogueadoAsync(mailVendedor, PasswordVendedor);

        var respuesta = await vendedor.PostAsJsonAsync(
            $"/api/articulos/{articulo.Id}/codigos-barra", new AltaCodigoBarra("7791234567890"));

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    /// <summary>INVERSIÓN INTENCIONAL (stage-5-pos-ventas, Slice 1, design: Authorization
    /// Surface — "Two shipped tests invert"): el grupo de <c>ArticulosEndpoints</c> pasa de
    /// <c>GestionDeCatalogo</c> a <c>Politicas.OperacionDePos</c> (decisión 6) — un Vendedor
    /// necesita leer los códigos de barra para el escaneo del POS. La escritura (agregar/quitar)
    /// sigue admin-only vía <see cref="UnVendedorNoPuedeAgregarCodigosDeBarra"/> (apila
    /// <c>GestionDeCatalogo</c> sobre el grupo).</summary>
    [Fact]
    public async Task UnVendedorPuedeListarCodigosDeBarra()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnVendedorPuedeListarCodigosDeBarra));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);

        var mailVendedor = await SembrarVendedorAsync(idTenant, nameof(UnVendedorPuedeListarCodigosDeBarra));
        using var vendedor = await ClienteLogueadoAsync(mailVendedor, PasswordVendedor);

        var respuesta = await vendedor.GetAsync($"/api/articulos/{articulo.Id}/codigos-barra");

        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
    }

    /// <summary>Confirmed issue (judgment-day, stage-5-pos-ventas Slice 1): Root-403 en una
    /// superficie de lectura re-gateada — root no está en OperacionDePos (design decisión 6,
    /// "root administra tenants, no opera ninguno"), mismo criterio que
    /// <c>CatalogosTests.UnaSesionDeRootRecibe403EnUnCatalogoDeTenant</c>.</summary>
    [Fact]
    public async Task UnaSesionDeRootRecibe403AlListarArticulos()
    {
        using var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("test@test.com", "root"));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var respuesta = await cliente.GetAsync("/api/articulos");

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    /// <summary>Spec: articulos / Availability Model — un vendedor tampoco puede cambiar la
    /// disponibilidad de un artículo (la disponibilidad viaja en el PUT de edición, no en un
    /// endpoint propio).</summary>
    [Fact]
    public async Task UnVendedorNoPuedeCambiarLaDisponibilidad()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(UnVendedorNoPuedeCambiarLaDisponibilidad));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var articulo = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        var idEmpresa = await SembrarEmpresaAsync(idTenant, nameof(UnVendedorNoPuedeCambiarLaDisponibilidad));

        var mailVendedor = await SembrarVendedorAsync(idTenant, nameof(UnVendedorNoPuedeCambiarLaDisponibilidad));
        using var vendedor = await ClienteLogueadoAsync(mailVendedor, PasswordVendedor);

        var edicion = EdicionDesde(articulo) with { DisponibleParaTodas = false, IdsEmpresas = [idEmpresa] };
        var respuesta = await vendedor.PutAsJsonAsync($"/api/articulos/{articulo.Id}", edicion);

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
    }

    /// <summary>ADR-8: mismo 404 para "no existe" y "es de otro tenant".</summary>
    [Fact]
    public async Task UnArticuloDeOtroTenantDevuelve404()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(UnArticuloDeOtroTenantDevuelve404) + "-A");
        var (_, _, _, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(UnArticuloDeOtroTenantDevuelve404) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloDeA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var respuesta = await adminB.GetAsync($"/api/articulos/{articuloDeA.Id}");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    [Fact]
    public async Task UnPutSobreUnArticuloDeOtroTenantDevuelve404()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(UnPutSobreUnArticuloDeOtroTenantDevuelve404) + "-A");
        var (_, idAreaB, idAlicuotaIvaB, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(UnPutSobreUnArticuloDeOtroTenantDevuelve404) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloDeA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var edicion = EdicionDesde(articuloDeA) with { IdArea = idAreaB, IdAlicuotaIva = idAlicuotaIvaB };
        var respuesta = await adminB.PutAsJsonAsync($"/api/articulos/{articuloDeA.Id}", edicion);

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    [Fact]
    public async Task UnDeleteSobreUnArticuloDeOtroTenantDevuelve404()
    {
        var (_, idAreaA, idAlicuotaIvaA, mailAdminA, passwordAdminA) =
            await AprovisionarTenantAsync(nameof(UnDeleteSobreUnArticuloDeOtroTenantDevuelve404) + "-A");
        var (_, _, _, mailAdminB, passwordAdminB) =
            await AprovisionarTenantAsync(nameof(UnDeleteSobreUnArticuloDeOtroTenantDevuelve404) + "-B");

        using var adminA = await ClienteLogueadoAsync(mailAdminA, passwordAdminA);
        var articuloDeA = await CrearArticuloAsync(adminA, idAreaA, idAlicuotaIvaA);

        using var adminB = await ClienteLogueadoAsync(mailAdminB, passwordAdminB);
        var respuesta = await adminB.DeleteAsync($"/api/articulos/{articuloDeA.Id}");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    /// <summary>Spec: Margin-Based Price Suggestion, "Suggestion requires explicit apply" —
    /// el endpoint de sugerencia nunca escribe un <c>precios</c> row.</summary>
    [Fact]
    public async Task LaSugerenciaDePrecioNoPersisteNada()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(LaSugerenciaDePrecioNoPersisteNada));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var alta = AltaValida(idArea, idAlicuotaIva) with { CostoLista = 100m };
        var respuestaAlta = await admin.PostAsJsonAsync("/api/articulos", alta);
        var creado = await respuestaAlta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);

        var respuesta = await admin.GetAsync($"/api/articulos/{creado!.Id}/sugerencia-precio");
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);

        var sugerencia = await respuesta.Content.ReadFromJsonAsync<SugerenciaDePrecio>();
        // Sin grupo/proveedor con margen: no hay sugerencia posible (spec no cubre el caso con
        // un escenario propio — ausencia de dato, no un error).
        Assert.Null(sugerencia!.PrecioSugerido);
    }

    /// <summary>Un artículo de 2000 con grupo de margen 44.8% suma 2896: la sugerencia es 2900 con el default
    /// (100), 3000 con múltiplo 500 en la empresa indicada, y 2896 si el múltiplo de esa empresa es 0.</summary>
    [Fact]
    public async Task LaSugerenciaDePrecioSeRedondeaAlMultiploDeLaEmpresaIndicada()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(LaSugerenciaDePrecioSeRedondeaAlMultiploDeLaEmpresaIndicada));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        int idGrupo;
        int idEmpresa;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            var ahora = DateTimeOffset.UtcNow;
            var grupo = new Grupo { IdTenant = idTenant, Nombre = "Con margen", Margen = 44.8m, CreatedAt = ahora, UpdatedAt = ahora };
            db.Grupos.Add(grupo);
            await db.SaveChangesAsync();
            idGrupo = grupo.Id;
            idEmpresa = await db.Empresas.Where(e => e.IdTenant == idTenant).Select(e => e.Id).FirstAsync();
        }

        var alta = AltaValida(idArea, idAlicuotaIva) with { CostoLista = 2000m, IdGrupo = idGrupo };
        var respuestaAlta = await admin.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, respuestaAlta.StatusCode);
        var creado = await respuestaAlta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson);

        var sinEmpresa = await admin.GetFromJsonAsync<SugerenciaDePrecio>($"/api/articulos/{creado!.Id}/sugerencia-precio");
        Assert.Equal(new SugerenciaDePrecio(2900m, 2896m, 44.8m, "grupo", 100m), sinEmpresa);

        var conEmpresaSinFila = await admin.GetFromJsonAsync<SugerenciaDePrecio>(
            $"/api/articulos/{creado.Id}/sugerencia-precio?idEmpresa={idEmpresa}");
        Assert.Equal(2900m, conEmpresaSinFila!.PrecioSugerido);

        await EstablecerRedondeoAsync(admin, idEmpresa, "500");
        var conMultiplo500 = await admin.GetFromJsonAsync<SugerenciaDePrecio>(
            $"/api/articulos/{creado.Id}/sugerencia-precio?idEmpresa={idEmpresa}");
        Assert.Equal(3000m, conMultiplo500!.PrecioSugerido);

        var sinEmpresaDespues = await admin.GetFromJsonAsync<SugerenciaDePrecio>($"/api/articulos/{creado.Id}/sugerencia-precio");
        Assert.Equal(2900m, sinEmpresaDespues!.PrecioSugerido);

        await EstablecerRedondeoAsync(admin, idEmpresa, "0");
        var sinRedondeo = await admin.GetFromJsonAsync<SugerenciaDePrecio>(
            $"/api/articulos/{creado.Id}/sugerencia-precio?idEmpresa={idEmpresa}");
        Assert.Equal(2896m, sinRedondeo!.PrecioSugerido);
    }

    [Fact]
    public async Task LaSugerenciaDePrecioConUnaEmpresaInexistenteDevuelve404()
    {
        var (_, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(LaSugerenciaDePrecioConUnaEmpresaInexistenteDevuelve404));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);

        var respuesta = await admin.GetAsync($"/api/articulos/{creado.Id}/sugerencia-precio?idEmpresa=999999");

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    private static async Task EstablecerRedondeoAsync(HttpClient cliente, int idEmpresa, string valor)
    {
        var respuesta = await cliente.PutAsJsonAsync(
            $"/api/parametros?idEmpresa={idEmpresa}",
            new Ways.Application.Parametros.ParametroAlta(ParametroConocido.RedondeoSugerenciaPrecio.Clave, valor, null));
        Assert.Equal(HttpStatusCode.OK, respuesta.StatusCode);
    }

    // ---- acumula_en_venta ---------------------------------------------------------------------

    private async Task<bool> LeerAcumulaEnVentaPersistidoAsync(int idTenant, int idArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        return await db.Articulos.Where(a => a.Id == idArticulo).Select(a => a.AcumulaEnVenta).SingleAsync();
    }

    /// <summary>LA CLÁUSULA es el default <c>true</c> de <c>AltaArticulo.AcumulaEnVenta</c>: el cuerpo
    /// se manda SIN el campo (un cliente que no lo conoce) y tanto la respuesta, como el listado y la
    /// fila guardada tienen que decir <c>true</c>. Con el default del record cambiado a <c>false</c>
    /// esta prueba falla.</summary>
    [Fact]
    public async Task CrearSinAcumulaEnVentaGuardaTrue()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(CrearSinAcumulaEnVentaGuardaTrue));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var respuesta = await admin.PostAsJsonAsync("/api/articulos", new
        {
            nombre = "Sin el campo",
            idArea,
            idAlicuotaIva,
            unidadVenta = "Unidad",
            esProducto = true
        });
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var creado = (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!;

        Assert.True(creado.AcumulaEnVenta);
        Assert.True(await LeerAcumulaEnVentaPersistidoAsync(idTenant, creado.Id));
        var listado = await admin.GetFromJsonAsync<PaginaDe<ArticuloListado>>("/api/articulos?busqueda=Sin+el+campo", OpcionesJson);
        Assert.True(Assert.Single(listado!.Items, a => a.Id == creado.Id).AcumulaEnVenta);
    }

    [Fact]
    public async Task CrearConAcumulaEnVentaFalseLoGuardaYLoDevuelveEnElListadoSinTocarAlHermano()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(CrearConAcumulaEnVentaFalseLoGuardaYLoDevuelveEnElListadoSinTocarAlHermano));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);

        var respuesta = await admin.PostAsJsonAsync(
            "/api/articulos", AltaValida(idArea, idAlicuotaIva) with { Nombre = "No acumula", AcumulaEnVenta = false });
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var noAcumula = (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!;
        var acumula = await CrearArticuloAsync(admin, idArea, idAlicuotaIva, "Si acumula");

        Assert.False(noAcumula.AcumulaEnVenta);
        Assert.False(await LeerAcumulaEnVentaPersistidoAsync(idTenant, noAcumula.Id));
        Assert.True(await LeerAcumulaEnVentaPersistidoAsync(idTenant, acumula.Id));

        var listado = await admin.GetFromJsonAsync<PaginaDe<ArticuloListado>>("/api/articulos?tamanio=100", OpcionesJson);
        Assert.False(Assert.Single(listado!.Items, a => a.Id == noAcumula.Id).AcumulaEnVenta);
        Assert.True(Assert.Single(listado.Items, a => a.Id == acumula.Id).AcumulaEnVenta);
    }

    /// <summary>La edición apaga y vuelve a prender el campo, y un PUT que no lo manda (<c>null</c>)
    /// deja el valor guardado como estaba: no lo pisa con el default.</summary>
    [Fact]
    public async Task EditarCambiaAcumulaEnVentaYUnPutSinElCampoLoConserva()
    {
        var (idTenant, idArea, idAlicuotaIva, mailAdmin, passwordAdmin) =
            await AprovisionarTenantAsync(nameof(EditarCambiaAcumulaEnVentaYUnPutSinElCampoLoConserva));
        using var admin = await ClienteLogueadoAsync(mailAdmin, passwordAdmin);
        var creado = await CrearArticuloAsync(admin, idArea, idAlicuotaIva);
        Assert.True(creado.AcumulaEnVenta);

        var apagado = await admin.PutAsJsonAsync(
            $"/api/articulos/{creado.Id}", EdicionDesde(creado) with { AcumulaEnVenta = false });
        Assert.Equal(HttpStatusCode.OK, apagado.StatusCode);
        Assert.False((await apagado.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!.AcumulaEnVenta);
        Assert.False(await LeerAcumulaEnVentaPersistidoAsync(idTenant, creado.Id));

        var sinElCampo = await admin.PutAsJsonAsync(
            $"/api/articulos/{creado.Id}", EdicionDesde(creado) with { Nombre = "Renombrado", AcumulaEnVenta = null });
        Assert.Equal(HttpStatusCode.OK, sinElCampo.StatusCode);
        Assert.False((await sinElCampo.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!.AcumulaEnVenta);
        Assert.False(await LeerAcumulaEnVentaPersistidoAsync(idTenant, creado.Id));

        var prendido = await admin.PutAsJsonAsync(
            $"/api/articulos/{creado.Id}", EdicionDesde(creado) with { AcumulaEnVenta = true });
        Assert.Equal(HttpStatusCode.OK, prendido.StatusCode);
        Assert.True((await prendido.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!.AcumulaEnVenta);
        Assert.True(await LeerAcumulaEnVentaPersistidoAsync(idTenant, creado.Id));
    }

    // ---- helpers ----------------------------------------------------------------------------

    private static async Task<ArticuloListado> CrearArticuloAsync(
        HttpClient cliente, int idArea, int idAlicuotaIva, string nombre = "Artículo de prueba")
    {
        var alta = AltaValida(idArea, idAlicuotaIva) with { Nombre = nombre };
        var respuesta = await cliente.PostAsJsonAsync("/api/articulos", alta);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        return (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!;
    }

    private static async Task<CodigoBarraListado> AgregarCodigoBarraAsync(HttpClient cliente, int idArticulo, string codigo)
    {
        var respuesta = await cliente.PostAsJsonAsync($"/api/articulos/{idArticulo}/codigos-barra", new AltaCodigoBarra(codigo));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        return (await respuesta.Content.ReadFromJsonAsync<CodigoBarraListado>())!;
    }

    private static EdicionArticulo EdicionDesde(ArticuloListado articulo) => new(
        Nombre: articulo.Nombre,
        Descripcion: articulo.Descripcion,
        IdArea: articulo.IdArea,
        IdCategoria: articulo.IdCategoria,
        IdMarca: articulo.IdMarca,
        IdGrupo: articulo.IdGrupo,
        IdProveedorHabitual: articulo.IdProveedorHabitual,
        IdAlicuotaIva: articulo.IdAlicuotaIva,
        UnidadVenta: articulo.UnidadVenta,
        UnidadesPorBulto: articulo.UnidadesPorBulto,
        EsProducto: articulo.EsProducto,
        CostoLista: articulo.CostoLista,
        DescuentoProveedor: articulo.DescuentoProveedor,
        DisponibleParaTodas: articulo.DisponibleParaTodas,
        IdsEmpresas: null,
        Activo: articulo.Activo,
        ControlaLote: articulo.ControlaLote,
        AcumulaEnVenta: articulo.AcumulaEnVenta);
}
