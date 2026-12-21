namespace Ways.Domain.Asistente;

/// <summary>Los estados de <see cref="PropuestaAsistente"/> tal como se guardan (el CHECK de la tabla los repite).</summary>
public static class EstadosDePropuesta
{
    public const string Pendiente = "pendiente";
    public const string Confirmada = "confirmada";
    public const string Descartada = "descartada";
    public const string Vencida = "vencida";

    public static readonly IReadOnlyList<string> Todos = [Pendiente, Confirmada, Descartada, Vencida];
}
