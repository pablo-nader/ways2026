using System.Text.Json;

namespace Ways.Application.Asistente;

/// <summary><see cref="Estado"/> es el vigente: una pendiente con el plazo cumplido se informa vencida aunque nadie la haya
/// marcado todavía.</summary>
public sealed record PropuestaDeAsistente(
    int Id,
    string Tipo,
    string Resumen,
    string Estado,
    int IdUsuarioAutor,
    string? NombreAutor,
    DateTimeOffset CreadaEl,
    DateTimeOffset VenceEl,
    int? IdUsuarioResolvio,
    DateTimeOffset? ResueltaEl,
    int? IdEntidadResultante,
    JsonElement Payload);

public sealed record PaginaDePropuestas(IReadOnlyList<PropuestaDeAsistente> Items, int Total, int Pagina, int Limite);

/// <summary>Los filtros de la grilla: uno por columna de texto. <see cref="Estado"/> admite los cuatro estados vigentes.</summary>
public sealed record FiltroDePropuestas(string? Estado, string? Tipo, string? Resumen);

/// <summary>Tipo de operación que el asistente sabe proponer y la política que la cubre.</summary>
public sealed record TipoDePropuesta(string Tipo, string Politica);
