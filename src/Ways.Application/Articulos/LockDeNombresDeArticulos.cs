using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;

namespace Ways.Application.Articulos;

/// <summary>
/// Lock de NOMBRES de artículos (doc 10 §3): un lock de lectores y escritores por tenant, variante de UNA clave
/// <c>bigint</c> de <c>pg_advisory_xact_lock</c>, que impide que quede guardado un nombre automático viejo.
///
/// <para><b>Compartido</b>: toda alta y edición de artículos, que puede componer un nombre o fijar sus partes.
/// <b>Exclusivo</b>: la edición de un artículo base y la de un catálogo que participa del nombre (producto, marca,
/// variante, presentación, unidad de medida), que recomponen nombres ajenos.</para>
///
/// <para>Es SIEMPRE la primera sentencia de la transacción, antes que el lock de membresía de familias
/// (<c>LockDeMembresiaDeFamilias</c>) y que cualquier lock de fila. Ningún escritor lo pide con otro lock ya tomado, así
/// que no puede cerrar un ciclo.</para>
/// </summary>
public static class LockDeNombresDeArticulos
{
    /// <summary>"NOMB" en ASCII: la mitad alta de la clave de 64 bits.</summary>
    private const int PrefijoDeClave = 0x4E4F4D42;

    /// <summary>Pública para que las pruebas puedan sostener o buscar este mismo lock desde otra conexión.</summary>
    public static long ClaveDe(int idTenant) => ((long)PrefijoDeClave << 32) | unchecked((uint)idTenant);

    public static Task TomarCompartidoAsync(IWaysDbContext db, int idTenant, CancellationToken ct) =>
        TomarAsync(db, "SELECT pg_advisory_xact_lock_shared($1)", idTenant, ct);

    public static Task TomarExclusivoAsync(IWaysDbContext db, int idTenant, CancellationToken ct) =>
        TomarAsync(db, "SELECT pg_advisory_xact_lock($1)", idTenant, ct);

    private static async Task TomarAsync(IWaysDbContext db, string sql, int idTenant, CancellationToken ct)
    {
        // Fuera de una transacción el lock se libera al terminar la propia sentencia: no protegería nada.
        var transaccion = db.Database.CurrentTransaction
            ?? throw new InvalidOperationException(
                "El lock de nombres de artículos es de alcance de transacción: tomarlo fuera de una no protege nada.");

        await using var comando = db.Database.GetDbConnection().CreateCommand();
        comando.Transaction = transaccion.GetDbTransaction();
        comando.CommandText = sql;
        ParametrosDeComando.Agregar(comando, ClaveDe(idTenant));
        await comando.ExecuteNonQueryAsync(ct);
    }
}
