using Ways.Domain.Faltantes;

namespace Ways.Application.Faltantes;

/// <summary>El punto de venta, la empresa y el dispositivo salen de la sesión, nunca del cuerpo.
/// <paramref name="IdUsuario"/> es quién lo anotó, para una cola que se envía bajo la sesión de otro cajero; sin él, el
/// usuario de la sesión.</summary>
public sealed record SolicitudDeFaltante(
    Guid IdLocal, int? IdArticulo, string? Texto, string? Observacion, DateTimeOffset? Fecha, int? IdUsuario = null);

public sealed record FaltanteDePos(
    int Id,
    Guid IdLocal,
    DateTimeOffset Fecha,
    int? IdArticulo,
    string? Codigo,
    string Descripcion,
    string? Observacion,
    string? Cargo,
    bool Repuesto);

/// <summary><paramref name="Repetido"/>: el <c>idLocal</c> ya estaba registrado y no se escribió nada.</summary>
public sealed record FaltanteRegistrado(FaltanteDePos Faltante, bool Repetido);

/// <summary>Los totales son de la empresa entera, no del filtro ni del tope de renglones.</summary>
public sealed record ListadoDeFaltantesDePos(IReadOnlyList<FaltanteDePos> Items, int Pendientes, int Repuestos);

public sealed record ListadoDeFaltantes(IReadOnlyList<GrupoDeFaltantes> Grupos);

public sealed record SolicitudDeRepuesto(int IdEmpresa, int? IdArticulo, string? Texto);

public sealed record ResultadoDeRepuesto(int Marcados);
