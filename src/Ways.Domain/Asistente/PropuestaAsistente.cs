using Ways.Domain.Common;

namespace Ways.Domain.Asistente;

/// <summary>
/// Una escritura riesgosa que el asistente propone y una persona confirma en la web (doc 10 §12). Tenant-scoped.
/// Las transiciones son puras: solo se sale de <c>pendiente</c>, una sola vez; la persistencia las arbitra con un
/// UPDATE condicional (<c>ServicioDePropuestasAsistente</c>), no con esta clase.
/// </summary>
public class PropuestaAsistente : EntidadTenant
{
    public const int DiasDeVigencia = 7;
    public const int LargoMaximoDeTipo = 64;
    public const int LargoMaximoDeResumen = 500;

    public int Id { get; set; }

    /// <summary>La operación que ejecuta al confirmar; la valida el registro de ejecutores, no la base.</summary>
    public required string Tipo { get; set; }

    /// <summary>Lo que se ejecuta al confirmar, como JSON.</summary>
    public required string Payload { get; set; }

    /// <summary>Texto legible para la bandeja.</summary>
    public required string Resumen { get; set; }

    public string Estado { get; set; } = EstadosDePropuesta.Pendiente;

    public int IdUsuarioAutor { get; set; }

    public DateTimeOffset VenceEl { get; set; }

    public int? IdUsuarioResolvio { get; set; }

    public DateTimeOffset? ResueltaEl { get; set; }

    /// <summary>La entidad que creó la ejecución, si la hay (el ajuste de stock deja el id del movimiento).</summary>
    public int? IdEntidadResultante { get; set; }

    public static PropuestaAsistente Crear(
        int idTenant, string tipo, string payload, string resumen, int idUsuarioAutor, DateTimeOffset ahora)
    {
        tipo = (tipo ?? string.Empty).Trim();
        resumen = (resumen ?? string.Empty).Trim();

        if (tipo.Length == 0 || tipo.Length > LargoMaximoDeTipo || string.IsNullOrWhiteSpace(payload)
            || resumen.Length == 0 || resumen.Length > LargoMaximoDeResumen)
        {
            throw new ErrorDominio(
                "propuesta_invalida",
                $"La propuesta necesita tipo (hasta {LargoMaximoDeTipo} caracteres), payload y resumen (hasta {LargoMaximoDeResumen}).",
                400);
        }

        return new PropuestaAsistente
        {
            IdTenant = idTenant,
            Tipo = tipo,
            Payload = payload,
            Resumen = resumen,
            Estado = EstadosDePropuesta.Pendiente,
            IdUsuarioAutor = idUsuarioAutor,
            VenceEl = ahora.AddDays(DiasDeVigencia),
            CreatedAt = ahora,
            UpdatedAt = ahora
        };
    }

    /// <summary>Pendiente con el plazo cumplido. Una propuesta ya resuelta nunca está vencida.</summary>
    public bool EstaVencida(DateTimeOffset ahora) => Estado == EstadosDePropuesta.Pendiente && ahora >= VenceEl;

    /// <summary>El estado que ve quien consulta: una pendiente con el plazo cumplido se informa como vencida aunque
    /// nadie la haya marcado todavía.</summary>
    public string EstadoVigente(DateTimeOffset ahora) => EstaVencida(ahora) ? EstadosDePropuesta.Vencida : Estado;

    public void Confirmar(int idUsuario, DateTimeOffset ahora) =>
        Resolver(EstadosDePropuesta.Confirmada, idUsuario, ahora);

    public void Descartar(int idUsuario, DateTimeOffset ahora) =>
        Resolver(EstadosDePropuesta.Descartada, idUsuario, ahora);

    /// <summary>Marca como vencida una pendiente cuyo plazo se cumplió. Sin resolutor: nadie la resolvió.</summary>
    public void Vencer(DateTimeOffset ahora)
    {
        ExigirPendiente();

        if (!EstaVencida(ahora))
        {
            throw new ErrorDominio("propuesta_no_vencida", "La propuesta todavía está dentro de su plazo.", 409);
        }

        Estado = EstadosDePropuesta.Vencida;
        ResueltaEl = ahora;
        UpdatedAt = ahora;
    }

    public void AsentarResultado(int? idEntidadResultante)
    {
        if (Estado != EstadosDePropuesta.Confirmada)
        {
            throw new ErrorDominio(
                "propuesta_no_confirmada", "Solo una propuesta confirmada registra la entidad que ejecutó.", 409);
        }

        IdEntidadResultante = idEntidadResultante;
    }

    private void Resolver(string nuevoEstado, int idUsuario, DateTimeOffset ahora)
    {
        ExigirPendiente();

        if (EstaVencida(ahora))
        {
            throw new ErrorDominio("propuesta_vencida", "La propuesta venció y ya no se puede resolver.", 409);
        }

        Estado = nuevoEstado;
        IdUsuarioResolvio = idUsuario;
        ResueltaEl = ahora;
        UpdatedAt = ahora;
    }

    private void ExigirPendiente()
    {
        if (Estado != EstadosDePropuesta.Pendiente)
        {
            throw new ErrorDominio(
                "propuesta_no_pendiente", $"La propuesta ya está {Estado}: solo una pendiente se resuelve.", 409);
        }
    }
}
