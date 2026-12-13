using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Domain.Composicion;

namespace Ways.Application.Composicion;

/// <summary>
/// Persiste en <c>articulos.costo_nominal</c> el costo calculado de los compuestos. Todo escritor del costo de un artículo
/// lo llama dentro de SU transacción, después de haber escrito (lo exige
/// <c>EscritoresDeCostoDeCompuestosEstructuralesTests</c>), y también la escritura de una receta con el id del propio
/// compuesto.
///
/// <para><b>Dos statements, en este orden.</b> Primero bloquea las filas de los compuestos afectados, ascendentes por id;
/// recién después, en otro statement con foto nueva, lee los costos y escribe. Con un solo statement, dos cambios
/// concurrentes de dos componentes del mismo compuesto perderían uno: el que esperó escribiría con la foto anterior al
/// commit del otro.</para>
///
/// <para><b>Lock <c>FOR NO KEY UPDATE</c></b>, como los demás escritores del costo: serializa a los recalculadores entre sí
/// y con la edición del compuesto, sin chocar con el <c>FOR KEY SHARE</c> que toman las ventas por sus FK.</para>
///
/// <para><b>Orden de locks:</b> componentes antes que compuestos. Quien escriba una receta tiene que bloquear primero las
/// filas de los componentes (<c>FOR SHARE</c>, que choca con el lock de quien les cambia el costo), después la del
/// compuesto (<c>FOR UPDATE</c>, que espera a los documentos de stock en curso) y recién entonces llamar a este método; si no, un cambio de costo que no ve la receta sin comitear la dejaría con el costo viejo.</para>
/// </summary>
public static class RecalculadorDeCostoDeCompuestos
{
    /// <summary>Recalcula los compuestos que tienen alguno de <paramref name="idsArticulo"/> como componente, y los que
    /// estén entre esos ids. Devuelve los compuestos cuyo costo cambió. Exige una transacción abierta en
    /// <paramref name="db"/>.</summary>
    public static async Task<IReadOnlyList<int>> RecalcularCompuestosAsync(
        IWaysDbContext db, int idTenant, IReadOnlyCollection<int> idsArticulo, DateTimeOffset momento, CancellationToken ct)
    {
        if (idsArticulo.Count == 0)
        {
            return [];
        }

        var transaccion = db.Database.CurrentTransaction?.GetDbTransaction()
            ?? throw new InvalidOperationException("El recálculo de compuestos requiere la transacción del llamador.");
        var conexion = db.Database.GetDbConnection();

        var compuestos = await BloquearCompuestosAsync(conexion, transaccion, idTenant, [.. idsArticulo.Distinct()], ct);
        if (compuestos.Length == 0)
        {
            return [];
        }

        var renglones = await LeerRenglonesAsync(conexion, transaccion, idTenant, compuestos, ct);
        var ids = renglones.Keys.Order().ToArray();
        var costos = ids.Select(id => ReglaDeComposicion.CostoCalculado(renglones[id])).ToArray();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE articulos SET costo_nominal = v.costo, updated_at = $1 " +
            "FROM unnest($2::int[], $3::numeric[]) AS v(id_articulo, costo) " +
            "WHERE articulos.id_articulo = v.id_articulo AND articulos.id_tenant = $4 " +
            "  AND articulos.costo_nominal IS DISTINCT FROM v.costo " +
            "RETURNING articulos.id_articulo";

        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, ids);
        ParametrosDeComando.Agregar(comando, costos);
        ParametrosDeComando.Agregar(comando, idTenant);

        return await LeerIdsAsync(comando, ct);
    }

    private static async Task<int[]> BloquearCompuestosAsync(
        DbConnection conexion, DbTransaction transaccion, int idTenant, int[] idsArticulo, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT p.id_articulo FROM articulos p " +
            "WHERE p.id_tenant = $1 AND p.deleted_at IS NULL " +
            "  AND EXISTS (SELECT 1 FROM articulos_componentes c " +
            "              WHERE c.id_articulo = p.id_articulo AND c.id_tenant = p.id_tenant " +
            "                AND (c.id_componente = ANY($2) OR c.id_articulo = ANY($2))) " +
            "ORDER BY p.id_articulo FOR NO KEY UPDATE OF p";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsArticulo);

        return await LeerIdsAsync(comando, ct);
    }

    private static async Task<Dictionary<int, List<(decimal Cantidad, decimal? CostoUnitario)>>> LeerRenglonesAsync(
        DbConnection conexion, DbTransaction transaccion, int idTenant, int[] idsCompuesto, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT c.id_articulo, c.cantidad, " +
            "       CASE WHEN c.id_componente IS NULL THEN c.costo_unitario ELSE a.costo_nominal END " +
            "FROM articulos_componentes c " +
            "LEFT JOIN articulos a ON a.id_articulo = c.id_componente AND a.id_tenant = c.id_tenant " +
            "WHERE c.id_tenant = $1 AND c.id_articulo = ANY($2)";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsCompuesto);

        var renglones = new Dictionary<int, List<(decimal, decimal?)>>();

        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            var id = lector.GetInt32(0);
            if (!renglones.TryGetValue(id, out var lista))
            {
                renglones[id] = lista = [];
            }

            lista.Add((lector.GetDecimal(1), await lector.IsDBNullAsync(2, ct) ? null : lector.GetDecimal(2)));
        }

        return renglones;
    }

    private static async Task<int[]> LeerIdsAsync(DbCommand comando, CancellationToken ct)
    {
        var ids = new List<int>();

        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            ids.Add(lector.GetInt32(0));
        }

        return [.. ids];
    }
}
