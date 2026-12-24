using System.Text.RegularExpressions;
using Ways.Domain.Usuarios;

namespace Ways.IntegrationTests;

/// <summary>Un tenant sembrado con un usuario por rol y sus tokens, para llamar varias herramientas de lectura sobre el
/// mismo host.</summary>
internal sealed class SesionDeLecturas(
    HttpClient cliente, ApoyoDeConsultasMcp.TenantDeVentas tenant, IReadOnlyDictionary<RolConocido, string> tokens,
    IReadOnlyDictionary<RolConocido, int> usuarios, IAsyncDisposable host) : IAsyncDisposable
{
    public static readonly RolConocido[] Roles = [RolConocido.Vendedor, RolConocido.Supervisor, RolConocido.Admin];

    public ApoyoDeConsultasMcp.TenantDeVentas Tenant => tenant;

    public int IdUsuario(RolConocido rol) => usuarios[rol];

    public static async Task<SesionDeLecturas> AbrirAsync(
        ApoyoDeConsultasMcp apoyo, ApoyoDeConectorMcp conector, ApoyoDeConsultasMcp.TenantDeVentas tenant)
    {
        var sembrados = new Dictionary<RolConocido, ApoyoDeConectorMcp.UsuarioDeTenant>();
        foreach (var rol in Roles)
        {
            sembrados[rol] = await apoyo.SembrarUsuarioAsync(tenant, rol);
        }

        var host = conector.HostConConector(string.Join(';', sembrados.Values.Select(u => u.Mail)));
        var cliente = ApoyoDeConectorMcp.Cliente(host);
        var tokens = new Dictionary<RolConocido, string>();
        foreach (var (rol, usuario) in sembrados)
        {
            tokens[rol] = await ApoyoDeConsultasMcp.AccessTokenAsync(cliente, usuario.Mail);
        }

        return new SesionDeLecturas(cliente, tenant, tokens, sembrados.ToDictionary(u => u.Key, u => u.Value.IdUsuario), host);
    }

    public Task<ApoyoDeConsultasMcp.ResultadoDeHerramienta> LlamarAsync(RolConocido rol, string herramienta, object argumentos) =>
        ApoyoDeConsultasMcp.LlamarHerramientaAsync(cliente, tokens[rol], herramienta, argumentos);

    /// <summary>Llama y exige que no haya error; devuelve el texto.</summary>
    public async Task<string> LeerAsync(RolConocido rol, string herramienta, object argumentos)
    {
        var resultado = await LlamarAsync(rol, herramienta, argumentos);
        Assert.False(resultado.EsError, resultado.Texto);
        return resultado.Texto;
    }

    public async ValueTask DisposeAsync()
    {
        cliente.Dispose();
        await host.DisposeAsync();
    }
}

internal static class ComparacionDeIds
{
    private const int Inexistente = 987_654_321;

    /// <summary>La respuesta a un id de otro tenant es la misma, salvo el id mismo, que la de uno que no existe.</summary>
    public static async Task RespondeComoInexistenteAsync(
        SesionDeLecturas sesion, string herramienta, int idAjeno, Func<int, object> argumentos)
    {
        var deOtro = await sesion.LlamarAsync(RolConocido.Admin, herramienta, argumentos(idAjeno));
        var falta = await sesion.LlamarAsync(RolConocido.Admin, herramienta, argumentos(Inexistente));

        // Los ids ajenos pueden ser números chicos que también aparecen en otra parte del texto: si las dos respuestas
        // ya son idénticas no hay id que reemplazar.
        Assert.Equal(falta.EsError, deOtro.EsError);
        if (falta.Texto != deOtro.Texto)
        {
            Assert.Equal(Sin(falta.Texto, Inexistente), Sin(deOtro.Texto, idAjeno));
        }
    }

    private static string Sin(string texto, int id) => Regex.Replace(texto, $@"\b{id}\b", "N");
}
