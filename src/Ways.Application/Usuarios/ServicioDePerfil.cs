using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Domain.Auditoria;
using Ways.Domain.Common;
using Ways.Domain.Usuarios;

namespace Ways.Application.Usuarios;

/// <summary>
/// Autoservicio del usuario en sesión sobre su PROPIA cuenta. Ningún método recibe un id: la
/// cuenta sale siempre de <see cref="IContextoDeUsuario.UsuarioId"/>, así que no hay forma de
/// apuntar a otra. Las reglas de texto y unicidad son las del ABM (<see cref="ReglasDeCuenta"/>);
/// la auditoría se escribe bajo el tenant de la cuenta y se omite para una cuenta de plataforma
/// (<c>id_tenant</c> es NOT NULL en <c>auditoria</c>), igual que <see cref="ServicioDeUsuarios"/>.
/// </summary>
public class ServicioDePerfil(
    IWaysDbContext db,
    [FromKeyedServices(ClavesDeContexto.Plataforma)] IWaysDbContext dbPlataforma,
    IHasheadorDeContrasenas hasheador,
    IRelojDelSistema reloj,
    IContextoDeUsuario contexto,
    ServicioDeAuditoria auditoria)
{
    public async Task<PerfilDeUsuario> ObtenerAsync(CancellationToken ct = default) =>
        Mapear(await BuscarPropioAsync(ct));

    public async Task<PerfilDeUsuario> ActualizarAsync(ActualizarPerfil datos, CancellationToken ct = default)
    {
        var usuario = await BuscarPropioAsync(ct);

        var nombre = ReglasDeCuenta.Normalizar(datos.Usuario, "usuario", 40);
        var mail = ReglasDeCuenta.Normalizar(datos.Mail, "mail", 255);
        await ReglasDeCuenta.ExigirDisponibilidadAsync(db, dbPlataforma, nombre, mail, usuario.IdTenant, usuario.Id, ct);

        var usuarioAnterior = usuario.NombreUsuario;
        var mailAnterior = usuario.Mail;

        usuario.NombreUsuario = nombre;
        usuario.Mail = mail;
        usuario.UpdatedAt = reloj.Ahora;

        if (usuario.IdTenant is int idTenantSujeto)
        {
            var (valorAnterior, valorNuevo) = PayloadDeAuditoria.ActualizacionDeUsuario(
                usuarioAnterior, mailAnterior, usuario.RolId, usuario.Estado,
                usuario.NombreUsuario, usuario.Mail, usuario.RolId, usuario.Estado);

            auditoria.Registrar(new RegistroDeAuditoria(
                idTenantSujeto, idPuntoVenta: null, AccionAuditada.UsuarioActualizacion, usuario.Id,
                valorAnterior, valorNuevo));
        }

        await db.SaveChangesAsync(ct);
        return Mapear(usuario);
    }

    /// <summary>
    /// Una contraseña actual equivocada cuenta como un intento fallido igual que en el login: suma
    /// al contador y, al llegar al umbral, bloquea la cuenta (<c>ValidadorDeSesion</c> corta la
    /// sesión en la request siguiente porque el estado deja de ser activo). Sin eso este endpoint
    /// sería un oráculo de contraseñas sin límite para quien robe una sesión abierta.
    /// </summary>
    public async Task CambiarPasswordAsync(CambiarPasswordPropia datos, CancellationToken ct = default)
    {
        var usuario = await BuscarPropioAsync(ct);

        // Un solo Verificar: el resultado decide tanto el rechazo como si hacía falta rehashear,
        // y como la contraseña se reemplaza igual, el rehash queda cubierto.
        var resultado = hasheador.Verificar(usuario.PasswordHash, datos.PasswordActual ?? string.Empty);

        if (resultado == ResultadoVerificacion.Invalida)
        {
            usuario.RegistrarIntentoFallido(reloj.Ahora, PoliticaDeRoles.UmbralBloqueoPorIntentosFallidos);
            await db.SaveChangesAsync(ct);

            // 422 y no 401: la sesión es válida, y el cliente web trata todo 401 como sesión vencida
            // (cierra la sesión y descarta el código del error).
            throw new ErrorDominio("credenciales_invalidas", "La contraseña actual es incorrecta.");
        }

        ReglasDeCuenta.ValidarPassword(datos.PasswordNueva);

        var ahora = reloj.Ahora;
        usuario.CambiarPassword(hasheador.Hashear(datos.PasswordNueva), hasheador.Algoritmo, ahora);

        // Una contraseña actual correcta prueba al dueño: el contador de intentos vuelve a cero
        // sin tocar el estado ni el último ingreso.
        usuario.IntentosFallidos = 0;
        usuario.UltimoIntentoFallido = null;

        if (usuario.IdTenant is int idTenantSujeto)
        {
            // JAMÁS el hash: solo el hecho de quién lo cambió.
            var (valorAnterior, valorNuevo) = PayloadDeAuditoria.CambioDePassword(porElPropioUsuario: true);

            auditoria.Registrar(new RegistroDeAuditoria(
                idTenantSujeto, idPuntoVenta: null, AccionAuditada.UsuarioPassword, usuario.Id,
                valorAnterior, valorNuevo));
        }

        await db.SaveChangesAsync(ct);
    }

    private async Task<Usuario> BuscarPropioAsync(CancellationToken ct) =>
        await db.Usuarios.Include(u => u.Rol).FirstOrDefaultAsync(u => u.Id == contexto.UsuarioId, ct)
        ?? throw ErrorDominio.NoEncontrado("No existe la cuenta de la sesión.");

    private static PerfilDeUsuario Mapear(Usuario u) => new(
        u.NombreUsuario,
        u.Mail,
        u.Rol?.Nombre ?? ((RolConocido)u.RolId).ToString(),
        u.UltimaConexion,
        u.PasswordActualizadoEl);
}
