using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Application.Organizacion;
using Ways.Application.Proveedores;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Proveedores;

/// <summary>
/// <see cref="ServicioDeProveedores"/> sobre el proveedor InMemory. A diferencia de
/// <c>ServicioDeClientesTests</c>, acá SÍ se cubre <see cref="ServicioDeProveedores.CrearAsync"/>
/// completo: no hay contador atómico ni <c>Database.BeginTransactionAsync</c> de por medio
/// (design.md: proveedores no reusa <c>AsignadorDeNumeroCliente</c>), así que el INSERT +
/// <c>SaveChangesAsync</c> corre sin problema contra InMemory.
///
/// <see cref="ServicioDeProveedores.EliminarAsync"/> DEJÓ de cubrirse acá desde
/// fix/bajas-catalogos-guarda-de-uso: ahora abre <c>Database.BeginTransactionAsync</c> y
/// <c>GuardaDeReferencias.BloquearFilaAsync</c> emite ADO crudo (<c>SELECT ... FOR UPDATE</c>) —
/// mismo "transaction-blocked-provider caveat" que ya documentan
/// <c>ServicioDeOfertasTests</c>/<c>ServicioDeListasPrecioTests</c>. Su cobertura completa (guard
/// de referencias, lock, 204/404) vive en <c>BajasDeCatalogosTests</c>
/// (<c>Ways.IntegrationTests</c>, Postgres real). Donde este archivo necesita un proveedor YA
/// dado de baja como dato de siembra (no como comportamiento bajo prueba), lo marca directo con
/// <see cref="MarcarComoEliminadoAsync"/>, sin pasar por el servicio.
/// </summary>
public class ServicioDeProveedoresTests
{
    private static readonly DateTimeOffset Ahora = new(2026, 8, 2, 12, 0, 0, TimeSpan.Zero);

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private static WaysDbContext CrearContexto(string nombreDeBase, ITenantActual tenantActual) =>
        new(new DbContextOptionsBuilder<WaysDbContext>().UseInMemoryDatabase(nombreDeBase).Options, tenantActual);

    private static ServicioDeProveedores CrearServicio(string nombreDeBase, int idTenant)
    {
        var contexto = CrearContexto(nombreDeBase, new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));
        return new ServicioDeProveedores(
            contexto, new RelojFijo(Ahora), new GuardaDeReferencias(contexto, new InspectorDeUso(contexto)));
    }

    /// <summary>Siembra una baja lógica sin pasar por <see cref="ServicioDeProveedores.EliminarAsync"/>
    /// (ver el doc-comment de la clase): esta suite es InMemory y ese método ahora necesita una
    /// transacción real.</summary>
    private static async Task MarcarComoEliminadoAsync(string nombreDeBase, int idProveedor)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);

        var proveedor = await siembra.Proveedores.FirstAsync(p => p.Id == idProveedor);
        proveedor.DeletedAt = Ahora;
        proveedor.UpdatedAt = Ahora;

        await siembra.SaveChangesAsync();
    }

    private static async Task<int> SembrarCondicionFiscalAsync(string nombreDeBase)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);

        var condicionFiscal = new CondicionFiscal
        {
            Codigo = "CF", Nombre = "Consumidor Final", CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.CondicionesFiscales.Add(condicionFiscal);

        await siembra.SaveChangesAsync();
        return condicionFiscal.Id;
    }

    private static async Task<int> SembrarEmpresaAsync(string nombreDeBase, int idTenant)
    {
        await using var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma);

        var empresa = new Empresa
        {
            IdTenant = idTenant, RazonSocial = "Empresa de prueba", CreatedAt = Ahora, UpdatedAt = Ahora
        };
        siembra.Empresas.Add(empresa);

        await siembra.SaveChangesAsync();
        return empresa.Id;
    }

    private static AltaProveedor AltaValida(int idCondicionFiscal, string razonSocial = "Distribuidora SA", string? cuit = null) =>
        new(
            RazonSocial: razonSocial,
            NombreFantasia: null,
            Cuit: cuit,
            IdCondicionFiscal: idCondicionFiscal,
            Domicilio: null,
            Telefono: null,
            Email: null,
            Vendedor: null,
            CelularVendedor: null,
            Supervisor: null,
            CelularSupervisor: null,
            Margen: null,
            Observaciones: null);

    private static EdicionProveedor EdicionValida(int idCondicionFiscal, string razonSocial = "Editado SA", string? cuit = null) =>
        new(
            RazonSocial: razonSocial,
            NombreFantasia: null,
            Cuit: cuit,
            IdCondicionFiscal: idCondicionFiscal,
            Domicilio: null,
            Telefono: null,
            Email: null,
            Vendedor: null,
            CelularVendedor: null,
            Supervisor: null,
            CelularSupervisor: null,
            Margen: null,
            Observaciones: null,
            IdEmpresa: null,
            Activo: true);

    [Fact]
    public async Task CrearSinCuitFunciona()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var creado = await servicio.CrearAsync(AltaValida(idCondicionFiscal));

        Assert.Null(creado.Cuit);
        Assert.Equal("Distribuidora SA", creado.RazonSocial);
    }

    [Fact]
    public async Task CrearSinIdCondicionFiscalEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(AltaValida(idCondicionFiscal: 0)));

        Assert.Equal("id_condicion_fiscal_requerido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task CrearSinRazonSocialEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(AltaValida(idCondicionFiscal, razonSocial: "   ")));

        Assert.Equal("razon_social_requerido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    /// <summary>Spec: Duplicate cuit within the same tenant is rejected (pre-chequeo de
    /// servicio; el backstop real de 23505 se prueba contra Postgres real en
    /// ProveedoresEndpointsTests).</summary>
    [Fact]
    public async Task CrearConCuitDuplicadoEnElMismoTenantEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        await servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));
        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(AltaValida(idCondicionFiscal, razonSocial: "Otra SA", cuit: "30712345671")));

        Assert.Equal("cuit_duplicado", error.Codigo);
        Assert.Equal(409, error.EstadoHttp);
    }

    /// <summary>Spec: Same cuit across different tenants is allowed.</summary>
    [Fact]
    public async Task CrearConElMismoCuitEnDosTenantsEsPermitido()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicioTenant1 = CrearServicio(nombreDeBase, idTenant: 1);
        var servicioTenant2 = CrearServicio(nombreDeBase, idTenant: 2);

        var creadoEnTenant1 = await servicioTenant1.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));
        var creadoEnTenant2 = await servicioTenant2.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));

        Assert.Equal("30712345671", creadoEnTenant1.Cuit);
        Assert.Equal("30712345671", creadoEnTenant2.Cuit);
    }

    /// <summary>Spec: NULL cuit never collides.</summary>
    [Fact]
    public async Task CrearDosProveedoresSinCuitEnElMismoTenantEsPermitido()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var primero = await servicio.CrearAsync(AltaValida(idCondicionFiscal, razonSocial: "Primero SA"));
        var segundo = await servicio.CrearAsync(AltaValida(idCondicionFiscal, razonSocial: "Segundo SA"));

        Assert.Null(primero.Cuit);
        Assert.Null(segundo.Cuit);
    }

    /// <summary>Spec: Soft-deleted cuit is reusable.</summary>
    [Fact]
    public async Task CrearConElCuitDeUnProveedorDadoDeBajaEsPermitido()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var original = await servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));
        await MarcarComoEliminadoAsync(nombreDeBase, original.Id);

        var nuevo = await servicio.CrearAsync(
            AltaValida(idCondicionFiscal, razonSocial: "Reemplazo SA", cuit: "30712345671"));

        Assert.Equal("30712345671", nuevo.Cuit);
    }

    [Fact]
    public async Task CrearConCuitDemasiadoLargoEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: new string('1', 14))));

        Assert.Equal("cuit_muy_largo", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Theory]
    [InlineData("30712345670")]
    [InlineData("30-71234567-9")]
    public async Task CrearConDigitoVerificadorDeCuitIncorrectoEsRechazado(string cuit)
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: cuit)));

        Assert.Equal("cuit_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task EditarConDigitoVerificadorDeCuitIncorrectoEsRechazadoYSinCuitSigueSiendoValido()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var creado = await servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.ActualizarAsync(creado.Id, EdicionValida(idCondicionFiscal, cuit: "30712345670")));
        var sinCuit = await servicio.ActualizarAsync(creado.Id, EdicionValida(idCondicionFiscal, cuit: null));

        Assert.Equal("cuit_invalido", error.Codigo);
        Assert.Null(sinCuit.Cuit);
    }

    [Fact]
    public async Task EditarOtrosCamposConElCuitInvalidoYaGuardadoSinCambiarloEsPermitido()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var creado = await servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));

        await using (var siembra = CrearContexto(nombreDeBase, TenantActualFijo.Plataforma))
        {
            var heredado = await siembra.Proveedores.FirstAsync(p => p.Id == creado.Id);
            heredado.Cuit = "30712345670";
            await siembra.SaveChangesAsync();
        }

        var servicioNuevo = CrearServicio(nombreDeBase, idTenant: 1);
        var editado = await servicioNuevo.ActualizarAsync(
            creado.Id, EdicionValida(idCondicionFiscal, razonSocial: "Renombrado SA", cuit: "30712345670"));
        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicioNuevo.ActualizarAsync(creado.Id, EdicionValida(idCondicionFiscal, cuit: "30712345680")));

        Assert.Equal("Renombrado SA", editado.RazonSocial);
        Assert.Equal("30712345670", editado.Cuit);
        Assert.Equal("cuit_invalido", error.Codigo);
    }

    [Fact]
    public async Task EditarUnProveedorInexistenteConCuitInvalidoResponde404AntesQueLaValidacion()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.ActualizarAsync(999_999, EdicionValida(idCondicionFiscal, cuit: "30712345670")));

        Assert.Equal(404, error.EstadoHttp);
    }

    [Fact]
    public async Task CrearConEmailDemasiadoLargoEsRechazadoConElCodigoDelCampo()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var emailDemasiadoLargo = new string('a', 256) + "@ways.test";
        var datos = AltaValida(idCondicionFiscal) with { Email = emailDemasiadoLargo };

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.CrearAsync(datos));

        Assert.Equal("email_muy_largo", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task CrearConMargenNegativoEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var datos = AltaValida(idCondicionFiscal) with { Margen = -1 };

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.CrearAsync(datos));

        Assert.Equal("margen_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    /// <summary>Judgment-day ronda 1 (Slice 3): un margen que desborda <c>numeric(5,2)</c>
    /// (mayor o igual a 1000) también se rechaza con 400 a nivel de servicio, en vez de dejar
    /// que Postgres lo rechace con 22003 en el <c>SaveChangesAsync</c>.</summary>
    [Fact]
    public async Task CrearConMargenQueDesbordaNumericEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var datos = AltaValida(idCondicionFiscal) with { Margen = 1000 };

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.CrearAsync(datos));

        Assert.Equal("margen_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    /// <summary>Spec: Invalid condicion fiscal reference maps to 400 (pre-chequeo de
    /// servicio, adelanta el mismo código que el backstop 23503).</summary>
    [Fact]
    public async Task CrearConIdCondicionFiscalInexistenteEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(
            () => servicio.CrearAsync(AltaValida(idCondicionFiscal: 999_999)));

        Assert.Equal("referencia_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task CrearConIdEmpresaInexistenteEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var datos = AltaValida(idCondicionFiscal) with { IdEmpresa = 999_999 };

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.CrearAsync(datos));

        Assert.Equal("referencia_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    /// <summary>Slice 2 INFO carried into Slice 3 (state.yaml): mismo criterio que
    /// <see cref="CrearConIdEmpresaInexistenteEsRechazado"/>, pero con una empresa que EXISTE
    /// de verdad y pertenece a OTRO tenant — el filtro de EF ya la deja afuera de
    /// <c>db.Empresas</c> para el tenant actual, así que da el mismo 400 (correcto por
    /// construcción, misma paridad que el par de lista-precio de
    /// <c>ServicioDeClientesTests.CrearConIdListaPrecioDeOtroTenantEsRechazado</c>).</summary>
    [Fact]
    public async Task CrearConIdEmpresaDeOtroTenantEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var idEmpresaDeOtroTenant = await SembrarEmpresaAsync(nombreDeBase, idTenant: 2);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);

        var datos = AltaValida(idCondicionFiscal) with { IdEmpresa = idEmpresaDeOtroTenant };

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.CrearAsync(datos));

        Assert.Equal("referencia_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public async Task EditarUnProveedorFunciona()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var creado = await servicio.CrearAsync(AltaValida(idCondicionFiscal));

        var editado = await servicio.ActualizarAsync(
            creado.Id, EdicionValida(idCondicionFiscal, razonSocial: "Nombre Editado"));

        Assert.Equal("Nombre Editado", editado.RazonSocial);
    }

    /// <summary>Editar sin cambiar el cuit propio no debe autocolisionar contra sí
    /// mismo (<c>excluirId</c> en <c>ExigirCuitDisponibleAsync</c>).</summary>
    [Fact]
    public async Task EditarUnProveedorConservandoSuPropioCuitFunciona()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var creado = await servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));

        var editado = await servicio.ActualizarAsync(
            creado.Id, EdicionValida(idCondicionFiscal, razonSocial: "Sigue igual", cuit: "30712345671"));

        Assert.Equal("30712345671", editado.Cuit);
    }

    [Fact]
    public async Task EditarConCuitYaUsadoPorOtroProveedorEsRechazado()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        await servicio.CrearAsync(AltaValida(idCondicionFiscal, cuit: "30712345671"));
        var segundo = await servicio.CrearAsync(AltaValida(idCondicionFiscal, razonSocial: "Segundo SA"));

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.ActualizarAsync(
            segundo.Id, EdicionValida(idCondicionFiscal, cuit: "30712345671")));

        Assert.Equal("cuit_duplicado", error.Codigo);
        Assert.Equal(409, error.EstadoHttp);
    }

    // EliminarUnProveedorFunciona se movió a BajasDeCatalogosTests (Ways.IntegrationTests): ver
    // el doc-comment de la clase.

    /// <summary>ADR-8: mismo 404 para "no existe" y "es de otro tenant" — el filtro de EF ya
    /// deja invisible la fila de otro tenant antes de que el servicio decida nada.</summary>
    [Fact]
    public async Task ObtenerUnProveedorDeOtroTenantDevuelve404()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicioTenant2 = CrearServicio(nombreDeBase, idTenant: 2);
        var ajeno = await servicioTenant2.CrearAsync(AltaValida(idCondicionFiscal));
        var servicioTenant1 = CrearServicio(nombreDeBase, idTenant: 1);

        var error = await Assert.ThrowsAsync<ErrorDominio>(() => servicioTenant1.ObtenerAsync(ajeno.Id));

        Assert.Equal("no_encontrado", error.Codigo);
        Assert.Equal(404, error.EstadoHttp);
    }

    // ---- búsqueda por CUIT: igualdad exacta sobre los dígitos ----------------------------------------

    /// <summary>La cláusula bajo prueba es la comparación de DÍGITOS del lado guardado: sin ella
    /// <c>30-71234567-1</c> no matchea el pedido sin guiones. La traducción a SQL la cubre
    /// <c>ProveedoresEndpointsTests</c>; acá se prueba la regla sobre InMemory.</summary>
    [Theory]
    [InlineData("30712345671")]
    [InlineData("30-71234567-1")]
    [InlineData("30 71234567 1")]
    [InlineData("30.71234567.1")]
    [InlineData("  30-71234567-1 ")]
    public async Task BuscarPorCuitComparaSoloLosDigitosDeAmbosLados(string pedido)
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var conGuiones = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Beta con guiones", "30-71234567-1"));
        var sinGuiones = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Alfa sin guiones", "30712345671"));
        await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Otro cuit", "30-71234568-9"));
        await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Sin cuit"));

        var encontrados = await servicio.BuscarPorCuitAsync(pedido);

        Assert.Equal([sinGuiones.Id, conGuiones.Id], encontrados.Select(p => p.Id));
    }

    [Fact]
    public async Task BuscarPorCuitNoDevuelveProveedoresDeOtroTenantNiDadosDeBaja()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var vivo = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Vivo", "30-71234567-1"));
        var dadoDeBaja = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Dado de baja", "30712345671"));
        await MarcarComoEliminadoAsync(nombreDeBase, dadoDeBaja.Id);
        await CrearServicio(nombreDeBase, idTenant: 2).CrearAsync(AltaValida(idCondicionFiscal, "De otro tenant", "30 71234567 1"));

        var encontrados = await servicio.BuscarPorCuitAsync("30712345671");

        Assert.Equal([vivo.Id], encontrados.Select(p => p.Id));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("3071234567")]
    [InlineData("307123456710")]
    [InlineData("30-7123456-9")]
    [InlineData("abcdefghijk")]
    public async Task UnCuitSinOnceDigitosEsRechazadoConCodigoEstable(string pedido)
    {
        var servicio = CrearServicio(Guid.NewGuid().ToString(), idTenant: 1);

        var errorDeBusqueda = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.BuscarPorCuitAsync(pedido));
        var errorDeListado = await Assert.ThrowsAsync<ErrorDominio>(() => servicio.ListarAsync(cuit: pedido));

        foreach (var error in new[] { errorDeBusqueda, errorDeListado })
        {
            Assert.Equal("cuit_invalido", error.Codigo);
            Assert.Equal(400, error.EstadoHttp);
        }
    }

    [Fact]
    public async Task ElListadoFiltraPorCuitYRespetaLosEliminados()
    {
        var nombreDeBase = Guid.NewGuid().ToString();
        var idCondicionFiscal = await SembrarCondicionFiscalAsync(nombreDeBase);
        var servicio = CrearServicio(nombreDeBase, idTenant: 1);
        var alfa = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Alfa", "30-71234567-1"));
        var beta = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Beta", "30712345671"));
        var gamma = await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Gamma", "30 71234567 1"));
        await servicio.CrearAsync(AltaValida(idCondicionFiscal, "Delta", "20-11111111-2"));
        await MarcarComoEliminadoAsync(nombreDeBase, gamma.Id);

        var porCuit = await servicio.ListarAsync(cuit: "30712345671");
        var conEliminados = await servicio.ListarAsync(incluirEliminados: true, cuit: "30712345671");

        Assert.Equal([alfa.Id, beta.Id], porCuit.Items.Select(p => p.Id));
        Assert.Equal(2, porCuit.Total);
        Assert.Equal([alfa.Id, beta.Id, gamma.Id], conEliminados.Items.Select(p => p.Id));
    }
}
