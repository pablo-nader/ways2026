using System.Data.Common;
using Ways.Application.Abstracciones;

namespace Ways.Application.Familias;

/// <summary>
/// Lock de MEMBRESÍA de familias (doc 10 §3, "Familias de artículos"): un lock de lectores y
/// escritores, uno por tenant, que hace estable la pertenencia a las familias mientras dura una
/// transacción. Es un <c>pg_advisory_xact_lock</c> de la variante de UNA clave <c>bigint</c>, cuyo
/// espacio de claves no se superpone nunca con el de la variante de dos <c>int</c> que usan los demás
/// locks advisory del repo (par artículo-lista de <c>ServicioDePrecios</c>, ofertas, bajas de
/// organización y usuarios, tesorería).
///
/// <para><b>Protocolo.</b> Toda transacción que escribe campos compartidos de una familia o precios
/// toma, en este orden global: (1) este lock, (2) las filas de <c>articulos</c> en orden ascendente
/// de <c>id_articulo</c> —las de los miembros o, en "solo este", la del propio artículo— (<c>SELECT …
/// ORDER BY id_articulo FOR NO KEY UPDATE</c>, nunca <c>FOR UPDATE</c> sobre varias filas: choca con
/// el <c>FOR KEY SHARE</c> que toman las ventas por sus FK y puede formar un deadlock), (3) los locks
/// de pares artículo-lista en orden ascendente de su CLAVE
/// (<c>ServicioDePrecios.OrdenDeLocksDePares</c>), no de <c>id_articulo</c>: la clave de dos pares de
/// listas distintas puede coincidir, y por id dos escrituras podrían tomar las mismas dos claves en
/// orden opuesto. La confirmación de una compra (<c>ServicioDeCompras.ConfirmarAsync</c>) agrega dos
/// tramos que ningún otro escritor de familias toma: entre (1) y (2), las filas de la compra y de lo
/// que mueve —encabezado, orden de compra, lotes y stock, en el orden propio de esa transacción—, y al
/// final la fila del proveedor, el último lock de fila de su transacción. No toma pares: no escribe
/// precios.</para>
///
/// <para><b>Por qué no hay ciclo.</b> Dos escritores de familias no se esperan en ciclo porque ninguno
/// toma un lock de un tramo anterior después de uno de un tramo posterior —el orden de los tramos es (1),
/// el de la compra, (2), (3) y el del proveedor— y, dentro de un mismo tramo, todos los que lo toman lo
/// hacen en el mismo orden. Esa garantía depende de dos condiciones que hay que conservar: que los dos
/// tramos de la confirmación sean solo de la confirmación (ningún otro escritor de familias toma filas de
/// compra, de stock ni de lotes, ni escribe la fila del proveedor) y que este lock siga siendo la primera
/// sentencia de cada transacción. No cubre a las transacciones que no toman este lock. Los chequeos de
/// catálogo (<c>FOR KEY SHARE</c>, también el del proveedor habitual de la edición, del alta y de agrupar, que no
/// choca con el <c>UPDATE</c> de la confirmación) no chocan con ningún lock que tomen estos escritores y no
/// entran en el orden. La fila de la familia sí entra: el alta de un artículo la lee <c>FOR SHARE</c> después de
/// los chequeos de catálogo y antes de los locks de par; agregar artículos a una familia, la misma lectura, justo
/// después de este lock y antes de las filas de los artículos; y la disolución la toma <c>FOR UPDATE</c> justo
/// después de este lock y antes de las filas de los miembros. Las tres toman antes este lock en modo exclusivo,
/// así que no pueden esperarse entre sí por esa fila. La edición de la familia no toma este lock: toma solo esa
/// fila (<c>FOR UPDATE</c>), sin ningún otro lock de este protocolo, y por eso queda fuera del orden.</para>
///
/// <para><b>Compartido o exclusivo.</b> <see cref="TomarCompartidoAsync"/> es para quien escribe
/// sin cambiar la pertenencia: varios escritores conviven, y todos excluyen a quien la cambia.
/// <see cref="TomarExclusivoAsync"/> es para quien entra, sale o mueve artículos entre familias
/// ("solo este"). Cada transacción elige UNA vez, antes de leer nada: PostgreSQL no promueve un lock
/// compartido a exclusivo, y dos transacciones que lo intentaran a la vez se bloquearían entre sí.
/// La pertenencia que se lee DESPUÉS de tomar este lock es estable hasta el commit.</para>
///
/// <para>Tiene que ser la PRIMERA sentencia de la transacción; la única excepción es que el alta y la edición de artículos
/// toman antes <c>LockDeNombresDeArticulos</c>, que nadie pide con este lock ya tomado. Recibe la conexión y la transacción
/// del llamador (misma forma que <c>EscriturasDeTesoreria.TomarLockDeEmpresaAsync</c>) para que los
/// servicios con SQL crudo puedan usarlo sin pasar por <c>IWaysDbContext</c>.</para>
/// </summary>
public static class LockDeMembresiaDeFamilias
{
    /// <summary>"FAMI" en ASCII: la mitad alta de la clave de 64 bits.</summary>
    private const int PrefijoDeClave = 0x46414D49;

    /// <summary>La clave <c>bigint</c> del lock de un tenant: <c>"FAMI"</c> en los 32 bits altos y el
    /// <paramref name="idTenant"/> en los bajos. Pública para que las pruebas puedan sostener o
    /// buscar este mismo lock desde otra conexión.</summary>
    public static long ClaveDe(int idTenant) => ((long)PrefijoDeClave << 32) | unchecked((uint)idTenant);

    /// <summary><c>pg_advisory_xact_lock_shared(bigint)</c>: compatible con otros compartidos,
    /// incompatible con <see cref="TomarExclusivoAsync"/>. Se libera solo al commit o rollback.</summary>
    public static Task TomarCompartidoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, CancellationToken ct) =>
        TomarAsync("SELECT pg_advisory_xact_lock_shared($1)", conexion, transaccion, idTenant, ct);

    /// <summary><c>pg_advisory_xact_lock(bigint)</c>: incompatible con cualquier otro tomador, sea
    /// compartido o exclusivo. Se libera solo al commit o rollback.</summary>
    public static Task TomarExclusivoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, CancellationToken ct) =>
        TomarAsync("SELECT pg_advisory_xact_lock($1)", conexion, transaccion, idTenant, ct);

    private static async Task TomarAsync(
        string sql, DbConnection conexion, DbTransaction? transaccion, int idTenant, CancellationToken ct)
    {
        // Un lock de alcance de transacción tomado en autocommit se libera al terminar la propia
        // sentencia: no protegería nada y nadie se enteraría. Fallar fuerte, como
        // ServicioDeAuditoria.RegistrarAsync.
        if (transaccion is null)
        {
            throw new InvalidOperationException(
                "El lock de membresía de familias es de alcance de transacción: tomarlo fuera de una no protege nada.");
        }

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText = sql;
        ParametrosDeComando.Agregar(comando, ClaveDe(idTenant));
        await comando.ExecuteNonQueryAsync(ct);
    }
}
