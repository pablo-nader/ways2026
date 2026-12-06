using System.Net;
using System.Net.Http.Json;
using Ways.Domain.Usuarios;
using static Ways.IntegrationTests.ApoyoDeFamilias;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>POST /api/articulos/{id}/reactivar</c> contra Postgres real. El 404 por id inexistente, dado de baja o de
/// otro tenant sale de la única lectura de <c>BuscarAsync</c>, bajo el lock de la fila. El método no registra
/// auditoría y la baja tampoco (<c>ServicioDeArticulos</c> no usa <c>ServicioDeAuditoria</c>), así que no hay
/// fila de auditoría que afirmar.
///
/// Mutation-proof-tests (corridas hechas, revertidas): (1) quitar el <c>if (!articulo.Activo)</c> y escribir siempre
/// hizo fallar <c>ReactivarUnArticuloYaActivoNoEscribeNada</c> (UpdatedAt movido); (2) reemplazar la lectura
/// <c>BuscarAsync</c> por una carga sin filtro de baja hizo fallar
/// <c>ReactivarUnArticuloDadoDeBajaDevuelve404</c>; (3) quitar <c>Activo = true</c> hizo fallar
/// <c>ReactivarUnArticuloInactivoLoDejaActivo</c>.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosReactivarTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeFamilias apoyo = new(fixture);

    [Fact]
    public async Task ReactivarUnArticuloInactivoLoDejaActivo()
    {
        using var e = await apoyo.PrepararAsync(nameof(ReactivarUnArticuloInactivoLoDejaActivo));
        var id = await apoyo.SembrarArticuloAsync(e, "Inactivo", ValoresBase(e), activo: false);
        var antes = await apoyo.LeerAsync(id);

        var respuesta = await e.Admin.PostAsync($"/api/articulos/{id}/reactivar", null);

        Assert.Equal(HttpStatusCode.NoContent, respuesta.StatusCode);
        var despues = await apoyo.LeerAsync(id);
        Assert.True(despues.Activo);
        Assert.True(despues.UpdatedAt > antes.UpdatedAt);
        Assert.Null(despues.DeletedAt);
    }

    [Fact]
    public async Task ReactivarUnArticuloYaActivoNoEscribeNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(ReactivarUnArticuloYaActivoNoEscribeNada));
        var id = await apoyo.SembrarArticuloAsync(e, "Activo", ValoresBase(e), activo: true);
        var antes = await apoyo.LeerAsync(id);

        var respuesta = await e.Admin.PostAsync($"/api/articulos/{id}/reactivar", null);

        Assert.Equal(HttpStatusCode.NoContent, respuesta.StatusCode);
        var despues = await apoyo.LeerAsync(id);
        Assert.True(despues.Activo);
        Assert.Equal(antes.UpdatedAt, despues.UpdatedAt);
    }

    [Fact]
    public async Task ReactivarUnIdInexistenteDevuelve404()
    {
        using var e = await apoyo.PrepararAsync(nameof(ReactivarUnIdInexistenteDevuelve404));

        var respuesta = await e.Admin.PostAsync("/api/articulos/2147000000/reactivar", null);

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
    }

    [Fact]
    public async Task ReactivarUnArticuloDadoDeBajaDevuelve404YNoLoReactiva()
    {
        using var e = await apoyo.PrepararAsync(nameof(ReactivarUnArticuloDadoDeBajaDevuelve404YNoLoReactiva));
        var id = await apoyo.SembrarArticuloAsync(e, "Baja", ValoresBase(e), activo: false, dadoDeBaja: true);

        var respuesta = await e.Admin.PostAsync($"/api/articulos/{id}/reactivar", null);

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
        Assert.False((await apoyo.LeerAsync(id)).Activo);
    }

    [Fact]
    public async Task ReactivarUnArticuloDeOtroTenantDevuelve404YNoLoToca()
    {
        using var propio = await apoyo.PrepararAsync(nameof(ReactivarUnArticuloDeOtroTenantDevuelve404YNoLoToca) + "A");
        using var ajeno = await apoyo.PrepararAsync(nameof(ReactivarUnArticuloDeOtroTenantDevuelve404YNoLoToca) + "B");
        var idAjeno = await apoyo.SembrarArticuloAsync(ajeno, "Ajeno", ValoresBase(ajeno), activo: false);

        var respuesta = await propio.Admin.PostAsync($"/api/articulos/{idAjeno}/reactivar", null);

        Assert.Equal(HttpStatusCode.NotFound, respuesta.StatusCode);
        Assert.False((await apoyo.LeerAsync(idAjeno)).Activo);
    }

    [Fact]
    public async Task UnVendedorNoPuedeReactivar()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnVendedorNoPuedeReactivar));
        var id = await apoyo.SembrarArticuloAsync(e, "Inactivo", ValoresBase(e), activo: false);
        using var vendedor = await apoyo.ClienteConRolAsync(e, RolConocido.Vendedor);

        var respuesta = await vendedor.PostAsync($"/api/articulos/{id}/reactivar", null);

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
        Assert.False((await apoyo.LeerAsync(id)).Activo);
    }

    [Fact]
    public async Task ReactivarUnMiembroDeFamiliaNoTocaALosDemasNiALosCamposCompartidos()
    {
        using var e = await apoyo.PrepararAsync(nameof(ReactivarUnMiembroDeFamiliaNoTocaALosDemasNiALosCamposCompartidos));
        var idFamilia = await apoyo.SembrarFamiliaAsync(e, "Familia");
        var valores = ValoresBase(e);
        var idObjetivo = await apoyo.SembrarArticuloAsync(e, "Objetivo", valores, idFamilia, activo: false);
        var idHermano = await apoyo.SembrarArticuloAsync(e, "Hermano", valores, idFamilia, activo: false);
        var objetivoAntes = await apoyo.LeerAsync(idObjetivo);
        var hermanoAntes = await apoyo.LeerAsync(idHermano);

        var respuesta = await e.Admin.PostAsync($"/api/articulos/{idObjetivo}/reactivar", null);

        Assert.Equal(HttpStatusCode.NoContent, respuesta.StatusCode);
        var objetivo = await apoyo.LeerAsync(idObjetivo);
        var hermano = await apoyo.LeerAsync(idHermano);
        Assert.True(objetivo.Activo);
        Assert.False(hermano.Activo);
        Assert.Equal(hermanoAntes.UpdatedAt, hermano.UpdatedAt);
        Assert.Equal(objetivoAntes.IdFamilia, objetivo.IdFamilia);
        Assert.Equal(objetivoAntes.IdArea, objetivo.IdArea);
        Assert.Equal(objetivoAntes.CostoLista, objetivo.CostoLista);
        Assert.Equal(objetivoAntes.CostoNominal, objetivo.CostoNominal);
        Assert.Equal(objetivoAntes.IdAlicuotaIva, objetivo.IdAlicuotaIva);
        Assert.Equal(objetivoAntes.Nombre, objetivo.Nombre);
    }
}
