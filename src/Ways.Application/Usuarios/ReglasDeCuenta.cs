using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Common;

namespace Ways.Application.Usuarios;

/// <summary>
/// Reglas de cuenta que comparten el ABM de usuarios y el perfil propio: el mismo texto, los
/// mismos topes y los mismos códigos de error en los dos caminos.
/// </summary>
internal static class ReglasDeCuenta
{
    public const int LargoMinimoPassword = 8;

    public static string Normalizar(string? valor, string campo, int largoMaximo)
    {
        var limpio = valor?.Trim() ?? string.Empty;

        if (limpio.Length == 0)
        {
            throw new ErrorDominio($"{campo}_requerido", $"El campo {campo} es obligatorio.", 400);
        }

        if (limpio.Length > largoMaximo)
        {
            throw new ErrorDominio(
                $"{campo}_muy_largo",
                $"El campo {campo} no puede superar los {largoMaximo} caracteres.", 400);
        }

        return limpio;
    }

    public static void ValidarPassword(string? password)
    {
        if (string.IsNullOrWhiteSpace(password) || password.Length < LargoMinimoPassword)
        {
            throw new ErrorDominio(
                "password_debil",
                $"La contraseña debe tener al menos {LargoMinimoPassword} caracteres.", 400);
        }
    }

    /// <summary>
    /// `usuario` es único por tenant, no global (doc 09, ADR-7); la agrupación de plataforma
    /// (`id_tenant IS NULL`) cuenta como un tenant más. El `mail` es único GLOBAL y se chequea
    /// contra el contexto de plataforma: el filtro de EF no alcanza, RLS le oculta a un actor de
    /// tenant las filas de otro. Es una cortesía de UX: el contrato es el índice único y su
    /// traducción en <c>ManejadorDeErrores</c>.
    /// </summary>
    public static async Task ExigirDisponibilidadAsync(
        IWaysDbContext db,
        IWaysDbContext dbPlataforma,
        string usuario,
        string mail,
        int? idTenantScope,
        int? excluirId,
        CancellationToken ct)
    {
        // citext: la comparación ya es case-insensitive en el motor.
        var tomadoUsuario = await db.Usuarios.AnyAsync(
            u => u.NombreUsuario == usuario && u.IdTenant == idTenantScope && u.Id != excluirId, ct);

        if (tomadoUsuario)
        {
            throw ErrorDominio.Conflicto("usuario_duplicado", $"El usuario '{usuario}' ya existe.");
        }

        var tomadoMail = await dbPlataforma.Usuarios.AnyAsync(
            u => u.Mail == mail && u.Id != excluirId, ct);

        if (tomadoMail)
        {
            throw ErrorDominio.Conflicto("mail_duplicado", $"El mail '{mail}' ya está en uso.");
        }
    }
}
