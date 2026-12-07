using System.Data;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>
/// La actualización automática del costo estimado de las órdenes de un lote recurrente cuando cambia el costo de un artículo
/// (doc 10 §5, <c>items_orden_compra.costo_estimado_manual</c>). Toda escritura que cambia el costo de un artículo la llama
/// DESPUÉS de comitear la suya: la prueba estructural <c>EscritoresDeCostoDeArticuloEstructuralesTests</c> exige que cada
/// camino que escribe esas columnas la llame o figure, con su razón, en una lista de excepciones.
///
/// Qué actualiza: las líneas con ese artículo, de órdenes PENDIENTES que pertenecen a un lote, que NO estén marcadas
/// como manuales. El costo nuevo es el que la web precarga en una línea (<see cref="CalculadorDeCostoEstimadoDeOrden"/>), sin
/// IVA y con la alícuota de la línea; el descuento de la línea no se toca. Los totales de una orden se derivan al leer, así
/// que no hay nada más que persistir.
///
/// POR QUÉ DESPUÉS DEL COMMIT Y NO DENTRO DE LA TRANSACCIÓN DEL COSTO: la edición de un artículo sin familia lo bloquea con
/// <c>FOR UPDATE</c>, que choca con el <c>FOR KEY SHARE</c> que toma la FK de <c>items_orden_compra.id_articulo</c> cuando una
/// orden inserta sus líneas. Una edición de orden (que ya tiene el lock de la orden y está insertando líneas) y la de
/// artículo (que ya tiene el artículo y ahora pide el lock de la orden) se esperarían en ciclo. Sin sostener el lock del artículo no hay ciclo posible.
/// El costo es que la propagación NO es atómica con el cambio de costo: es idempotente (calcula el valor nuevo desde el costo
/// vigente del artículo, no desde un delta), así que correrla dos veces, o correrla tarde, converge al mismo resultado, y un
/// fallo transitorio se reintenta por la estrategia de ejecución. Si falla del todo, el cambio de costo ya está comiteado: los
/// disparadores llaman a <see cref="PropagarSinFallarAsync"/>, que registra el error y no se lo devuelve a quien llamó (un
/// error acá haría reintentar una operación ya hecha). Las líneas quedan viejas hasta la próxima edición o guardado de ese
/// artículo, que propaga SIEMPRE, haya cambiado el costo o no: la propagación no depende de que el cambio se vuelva a detectar.
///
/// Carrera contra una edición de orden: la propagación toma el lock de TODAS las órdenes pendientes de lote con esos artículos
/// con UN <c>SELECT … ORDER BY id FOR UPDATE</c> (mismo orden ascendente que <c>ServicioDeOrdenesDeCompra</c>) y recién después
/// LEE las líneas, UNA vez y con foto propia: una edición que comitea antes se ve completa (con la línea ya marcada como manual,
/// si el usuario cambió su costo), y una que llega después espera este lock y mide el cambio de costo contra el valor ya
/// actualizado. Ninguna escritura se pierde en silencio.
///
/// Todo es SQL crudo sobre la conexión del llamador: no rastrea ninguna entidad de EF, así que el reintento de la estrategia no
/// arrastra estado del intento anterior.
/// </summary>
public static class PropagadorDeCostoAOrdenesDeCompra
{
    /// <summary>La propagación de DESPUÉS del commit de quien cambió el costo: un fallo (que no sea una cancelación) se registra y no se
    /// propaga, porque el cambio que la disparó ya está comiteado y devolverle un error a quien llamó lo haría reintentar una
    /// operación hecha (un reintento de la edición de un artículo ya no ve un cambio de costo, el de una confirmación de
    /// compra recibe 409). Las líneas que quedan sin actualizar las repara la próxima edición o guardado de ese artículo, que
    /// propaga siempre. El registro lleva los ids de artículo y el tenant, nada más.</summary>
    public static async Task PropagarSinFallarAsync(
        IWaysDbContext db, int idTenant, IReadOnlyCollection<int> idsArticulo, DateTimeOffset momento, ILogger? log,
        CancellationToken ct)
    {
        try
        {
            await PropagarAsync(db, idTenant, idsArticulo, momento, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log?.LogError(
                ex, "No se pudo actualizar el costo estimado de las órdenes de lote para los artículos {IdsArticulo} del tenant {IdTenant}; "
                    + "el cambio de costo ya está comiteado y la próxima edición del artículo lo repara.",
                string.Join(',', idsArticulo.Distinct().Order()), idTenant);
        }
    }

    /// <summary>Recalcula el costo estimado de las líneas automáticas de las órdenes pendientes de lote con alguno de
    /// <paramref name="idsArticulo"/> y devuelve cuántas líneas cambió. Nada que hacer sin artículos. No debe llamarse con una
    /// transacción abierta en <paramref name="db"/>: abre la suya. Antes de abrirla mira, con UNA consulta por el índice
    /// <c>ix_items_orden_compra_articulo</c> y sin locks, si hay alguna línea automática de una orden pendiente de lote con esos
    /// artículos: lo más común es que no (la propagación corre en toda edición de un artículo) y entonces no abre transacción ni
    /// toma ningún lock.</summary>
    public static async Task<int> PropagarAsync(
        IWaysDbContext db, int idTenant, IReadOnlyCollection<int> idsArticulo, DateTimeOffset momento, CancellationToken ct)
    {
        if (idsArticulo.Count == 0)
        {
            return 0;
        }

        var ids = idsArticulo.Distinct().Order().ToArray();
        if (!await HayLineasAutomaticasAsync(db, idTenant, ids, ct))
        {
            return 0;
        }

        var estrategia = db.Database.CreateExecutionStrategy();

        return await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            var conexion = db.Database.GetDbConnection();
            if (conexion.State != ConnectionState.Open)
            {
                await db.Database.OpenConnectionAsync(ct);
            }

            var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

            var ordenes = await BloquearOrdenesAsync(conexion, transaccionCruda, idTenant, ids, ct);
            if (ordenes.Length == 0)
            {
                await transaccion.CommitAsync(ct);
                return 0;
            }

            var lineas = await LeerLineasAutomaticasAsync(conexion, transaccionCruda, idTenant, ordenes, ids, ct);
            var articulos = await LeerCostosDeArticulosAsync(conexion, transaccionCruda, idTenant, ids, ct);

            var cambios = new List<(int IdItem, int IdOrden, decimal Costo)>();
            foreach (var linea in lineas)
            {
                if (!articulos.TryGetValue(linea.IdArticulo, out var articulo))
                {
                    continue;
                }

                var nuevo = CalculadorDeCostoEstimadoDeOrden.SinIva(articulo, linea.PorcentajeIva);
                if (nuevo is { } costo && costo != linea.CostoActual)
                {
                    cambios.Add((linea.IdItem, linea.IdOrden, costo));
                }
            }

            if (cambios.Count > 0)
            {
                await EscribirAsync(conexion, transaccionCruda, idTenant, cambios, momento, ct);
            }

            await transaccion.CommitAsync(ct);
            return cambios.Count;
        });
    }

    /// <summary>La consulta barata de entrada: ¿hay alguna línea automática de una orden pendiente de lote con esos artículos? Es solo
    /// un atajo para no tomar locks de balde; si dice que sí, la propagación vuelve a mirar todo bajo sus locks.</summary>
    private static async Task<bool> HayLineasAutomaticasAsync(
        IWaysDbContext db, int idTenant, int[] idsArticulo, CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();
        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        await using var comando = conexion.CreateCommand();
        comando.CommandText =
            "SELECT 1 FROM items_orden_compra i " +
            "JOIN ordenes_compra o ON o.id_orden_compra = i.id_orden_compra AND o.id_tenant = i.id_tenant " +
            "WHERE i.id_tenant = $1 AND i.id_articulo = ANY($2) AND i.deleted_at IS NULL AND NOT i.costo_estimado_manual " +
            "  AND o.id_orden_compra_recurrente IS NOT NULL AND o.deleted_at IS NULL " +
            "  AND o.estado = 'pendiente'::estado_orden_compra " +
            "LIMIT 1";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsArticulo);

        return await comando.ExecuteScalarAsync(ct) is not null;
    }

    /// <summary>Statement 1: el lock, por id ascendente. El predicado de las líneas (artículo) va en un <c>EXISTS</c> sin el filtro de
    /// la marca manual: si una edición concurrente cambia esa marca, el lock se toma igual y la marca se mira en el statement 2,
    /// con foto nueva.</summary>
    private static async Task<int[]> BloquearOrdenesAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int[] idsArticulo, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT o.id_orden_compra FROM ordenes_compra o " +
            "WHERE o.id_tenant = $1 AND o.id_orden_compra_recurrente IS NOT NULL AND o.deleted_at IS NULL " +
            "  AND o.estado = 'pendiente'::estado_orden_compra " +
            "  AND EXISTS (SELECT 1 FROM items_orden_compra i " +
            "              WHERE i.id_orden_compra = o.id_orden_compra AND i.id_tenant = o.id_tenant " +
            "                AND i.deleted_at IS NULL AND i.id_articulo = ANY($2)) " +
            "ORDER BY o.id_orden_compra FOR UPDATE OF o";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsArticulo);

        var resultado = new List<int>();
        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            resultado.Add(lector.GetInt32(0));
        }

        return [.. resultado];
    }

    private readonly record struct LineaAutomatica(
        int IdItem, int IdOrden, int IdArticulo, decimal PorcentajeIva, decimal? CostoActual);

    /// <summary>Statement 2, con foto nueva y bajo los locks del statement 1: las líneas que siguen al costo del artículo.</summary>
    private static async Task<List<LineaAutomatica>> LeerLineasAutomaticasAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int[] idsOrden, int[] idsArticulo, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT i.id_item, i.id_orden_compra, i.id_articulo, i.porcentaje_iva, i.costo_unitario_estimado " +
            "FROM items_orden_compra i " +
            "WHERE i.id_tenant = $1 AND i.id_orden_compra = ANY($2) AND i.id_articulo = ANY($3) " +
            "  AND i.deleted_at IS NULL AND NOT i.costo_estimado_manual " +
            "ORDER BY i.id_item";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsOrden);
        ParametrosDeComando.Agregar(comando, idsArticulo);

        var resultado = new List<LineaAutomatica>();
        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            resultado.Add(new LineaAutomatica(
                lector.GetInt32(0), lector.GetInt32(1), lector.GetInt32(2), lector.GetDecimal(3),
                lector.IsDBNull(4) ? null : lector.GetDecimal(4)));
        }

        return resultado;
    }

    /// <summary>El costo vigente de los artículos, leído comiteado y sin lock: es un insumo del cálculo y no se muta. Si cambia
    /// mientras esta transacción corre, la propagación de ese otro cambio llega después y lo reescribe.</summary>
    private static async Task<Dictionary<int, CalculadorDeCostoEstimadoDeOrden.CostoDelArticulo>> LeerCostosDeArticulosAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int[] idsArticulo, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT a.id_articulo, a.costo_lista, a.costo_lista_por, a.costo_lista_incluye_iva, a.unidades_por_bulto, " +
            "       a.impuesto_interno, a.costo_nominal, al.porcentaje " +
            "FROM articulos a " +
            "LEFT JOIN alicuotas_iva al ON al.id_alicuota_iva = a.id_alicuota_iva " +
            "WHERE a.id_tenant = $1 AND a.id_articulo = ANY($2)";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsArticulo);

        var resultado = new Dictionary<int, CalculadorDeCostoEstimadoDeOrden.CostoDelArticulo>();
        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            resultado[lector.GetInt32(0)] = new CalculadorDeCostoEstimadoDeOrden.CostoDelArticulo(
                lector.IsDBNull(1) ? null : lector.GetDecimal(1),
                Enum.Parse<CostoListaPor>(lector.GetString(2)),
                lector.GetBoolean(3),
                lector.IsDBNull(4) ? null : lector.GetDecimal(4),
                lector.GetDecimal(5),
                lector.IsDBNull(6) ? null : lector.GetDecimal(6),
                lector.IsDBNull(7) ? null : lector.GetDecimal(7));
        }

        return resultado;
    }

    /// <summary>Statement 3: un solo <c>UPDATE … FROM unnest</c> de las líneas, que ya están bloqueadas por esta transacción
    /// (sus órdenes lo están), y el sello de las órdenes tocadas. El <c>NOT costo_estimado_manual</c> repetido es defensa: una
    /// línea marcada nunca se pisa, ni siquiera por un error de este método.</summary>
    private static async Task EscribirAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant,
        List<(int IdItem, int IdOrden, decimal Costo)> cambios, DateTimeOffset momento, CancellationToken ct)
    {
        await using (var comando = conexion.CreateCommand())
        {
            comando.Transaction = transaccion;
            comando.CommandText =
                "UPDATE items_orden_compra SET costo_unitario_estimado = v.costo, updated_at = $1 " +
                "FROM unnest($2::int[], $3::numeric[]) AS v(id_item, costo) " +
                "WHERE items_orden_compra.id_item = v.id_item AND items_orden_compra.id_tenant = $4 " +
                "  AND NOT items_orden_compra.costo_estimado_manual";

            ParametrosDeComando.Agregar(comando, momento);
            ParametrosDeComando.Agregar(comando, cambios.Select(c => c.IdItem).ToArray());
            ParametrosDeComando.Agregar(comando, cambios.Select(c => c.Costo).ToArray());
            ParametrosDeComando.Agregar(comando, idTenant);
            await comando.ExecuteNonQueryAsync(ct);
        }

        await using var sello = conexion.CreateCommand();
        sello.Transaction = transaccion;
        sello.CommandText =
            "UPDATE ordenes_compra SET updated_at = $1 WHERE id_tenant = $2 AND id_orden_compra = ANY($3)";

        ParametrosDeComando.Agregar(sello, momento);
        ParametrosDeComando.Agregar(sello, idTenant);
        ParametrosDeComando.Agregar(sello, cambios.Select(c => c.IdOrden).Distinct().Order().ToArray());
        await sello.ExecuteNonQueryAsync(ct);
    }
}
