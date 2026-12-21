using System.Text.Json;

namespace Ways.Application.Asistente;

/// <summary>
/// Una operación que el asistente puede proponer y una persona confirmar. El registro de ejecutores es el único lugar
/// que conoce los tipos: la base guarda <c>tipo</c> como texto libre.
/// </summary>
public interface IEjecutorDePropuesta
{
    /// <summary>La clave de la operación, la que se guarda en <c>propuestas_asistente.tipo</c>.</summary>
    string Tipo { get; }

    /// <summary>Nombre de la política de la API que cubre a la operación (<c>Politicas.*</c>): quien confirma la tiene que
    /// cumplir, y quien no la cumple tampoco ve la propuesta en la bandeja.</summary>
    string Politica { get; }

    /// <summary>Valida el payload SIN escribir nada y devuelve el payload normalizado y el resumen legible. Es la validación
    /// del alta; confirmar vuelve a validar todo con el servicio que ejecuta.</summary>
    Task<PropuestaValidada> ValidarAsync(JsonElement payload, CancellationToken ct);

    /// <summary>Ejecuta la operación con el mismo servicio que usa la web, bajo la sesión de quien confirma. Devuelve el id de
    /// la entidad que resultó, si la hay.</summary>
    Task<int?> EjecutarAsync(JsonElement payload, CancellationToken ct);
}

/// <summary>Lo que el alta guarda: el payload ya normalizado (JSON) y el texto de la bandeja.</summary>
public sealed record PropuestaValidada(string Payload, string Resumen);
