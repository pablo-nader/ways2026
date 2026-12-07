namespace Ways.Application.Bajas;

/// <summary>La pregunta del guard de bajas hecha de una vez para varias entidades: cuáles tienen al menos una fila que
/// las referencia. Lo implementa <see cref="GuardaDeReferencias"/>, con el mismo inventario que usa la baja.</summary>
public interface IUsoEnLote
{
    /// <summary>Subconjunto de <paramref name="entidades"/> (las mismas instancias) que está en uso.
    /// <paramref name="tablasQueNoBloquean"/> significa lo mismo que en
    /// <see cref="GuardaDeReferencias.ExigirSinReferenciasAsync{T}"/>.</summary>
    Task<IReadOnlySet<T>> ReferenciadasAsync<T>(
        IReadOnlyList<T> entidades, IReadOnlySet<string>? tablasQueNoBloquean = null, CancellationToken ct = default)
        where T : class;
}
