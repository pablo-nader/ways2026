using System.Data.Common;
using Ways.Application.Abstracciones;
using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>
/// stage-16-ordenes-de-compra, Slice 3 (design decisiones 1-2, Interfaces/Contracts — "Application
/// — the one projection authority"). Copia estructural de
/// <see cref="Ways.Application.CuentaCorriente.EscriturasDeCuentaCorrienteProveedor"/>: <c>static</c>,
/// misma postura de conexión/transacción del llamador (nunca abre/flushea/comitea nada), todos los
/// parámetros por <see cref="ParametrosDeComando"/>. La ÚNICA clase que escribe
/// <c>ordenes_compra.estado</c> a partir del libro de recepción — llamada desde
/// <c>ServicioDeCompras.EjecutarConfirmarAsync</c> y <c>EjecutarAnulacionAsync</c>, nunca desde
/// <c>ServicioDeOrdenesDeCompra</c> directamente (design decisión 1: la contención es el producto —
/// un DI seam acá solo invitaría a una segunda implementación, y <c>ServicioDeCompras</c> no puede
/// depender de <c>ServicioDeOrdenesDeCompra</c> sin ciclo).
///
/// TRES statements como mínimo, nunca uno (design decisión 2): bajo READ COMMITTED, un
/// <c>UPDATE ... FROM (SELECT ...)</c> que bloquea en la fila de la OC re-evalúa SOLO la fila
/// lockeada (EvalPlanQual) cuando el ganador comitea — su subconsulta conserva el snapshot que
/// tenía al arrancar el statement. Dos confirmaciones concurrentes de la MISMA OC proyectarían
/// desde un libro viejo y la perdedora sobreescribiría el estado de la ganadora. El fix es el lock
/// primero (<c>SELECT ... FOR UPDATE</c>), la derivación en un statement SEPARADO (snapshot nuevo,
/// ve el commit del ganador) y recién después el <c>UPDATE ... RETURNING</c>.
/// </summary>
public static class EscriturasDeOrdenDeCompra
{
        /// <summary><see cref="ProyectarEstadoAsync"/>/<see cref="BloquearYExigirRecibibleAsync"/> comparten esta lectura cruda
    /// bajo lock — el ÚNICO <c>SELECT ... FOR UPDATE</c> de esta clase. 0 filas es un invariante roto (la FK
    /// <c>fk_comprobantes_compra_orden_compra</c> ya garantiza que la fila existe para este tenant): nunca un
    /// <see cref="ErrorDominio"/> — el 404 de "no existe la OC" vive aguas arriba, en <c>ExigirOrdenLigableAsync</c>.</summary>
    private static async Task<EstadoOrdenCompra> BloquearYLeerAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, CancellationToken ct) =>
        (await BloquearYLeerConMarcaAsync(conexion, transaccion, idTenant, idOrdenCompra, ct)
            ?? throw new InvalidOperationException(
                $"La orden de compra {idOrdenCompra} no existe para el tenant {idTenant} — invariante de FK roto.")).Estado;

    /// <summary>El estado almacenado de la orden y si lleva la marca manual de recibida, tal como los lee el statement 1.</summary>
    private readonly record struct OrdenLeida(EstadoOrdenCompra Estado, bool RecibidaManual);

    /// <summary>El <c>SELECT ... FOR UPDATE</c> de verdad; <c>null</c> si la fila no existe para el tenant.</summary>
    private static async Task<OrdenLeida?> BloquearYLeerConMarcaAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT estado::text, fecha_recibida_manual IS NOT NULL FROM ordenes_compra " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 FOR UPDATE";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return new OrdenLeida(ParsearEstado(lector.GetString(0)), lector.GetBoolean(1));
    }

    /// <summary>Statement 2 — la derivación, en su PROPIO statement (snapshot nuevo: ve el commit del ganador de una carrera).
    /// Agrupa por <c>id_articulo</c> en AMBOS lados (un artículo puede repetirse en cualquiera de las dos tablas); una línea
    /// por concepto (<c>id_articulo IS NULL</c>), de la orden o de la compra, no cuenta en la cobertura, no recibe mercadería:
    /// sin el filtro del lado pedido, el grupo nulo nunca se une con ningún recibido y la orden jamás quedaría completa —
    /// <c>completa</c> exige que
    /// TODO artículo pedido esté cubierto por el neto recibido, así que un neto negativo (líneas de devolución) nunca cubre
    /// de más. <c>hayRecepcion</c> es que algún artículo tenga neto recibido positivo, cubra o no lo pedido: esa compra ES la
    /// recepción, incluso una por sustitución (recibido no pedido). Una compra solo por concepto, o cuyas líneas negativas
    /// dejan el neto en cero, no recibió mercadería y no termina la orden.</summary>
    private static async Task<(bool Completa, bool HayRecepcion)> DerivarAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "WITH pedido AS (" +
            "    SELECT i.id_articulo, SUM(i.cantidad_pedida) AS pedida " +
            "    FROM items_orden_compra i " +
            "    WHERE i.id_orden_compra = $1 AND i.id_tenant = $2 AND i.deleted_at IS NULL AND i.id_articulo IS NOT NULL " +
            "    GROUP BY i.id_articulo), " +
            "recibido AS (" +
            "    SELECT ic.id_articulo, SUM(ic.cantidad) AS recibida " +
            "    FROM items_comprobante_compra ic " +
            "    JOIN comprobantes_compra c " +
            "      ON c.id_comprobante_compra = ic.id_comprobante_compra AND c.id_tenant = ic.id_tenant " +
            "    WHERE c.id_orden_compra = $1 AND c.id_tenant = $2 " +
            "      AND c.estado = 'confirmada'::estado_compra " +
            "      AND c.deleted_at IS NULL AND ic.deleted_at IS NULL AND ic.id_articulo IS NOT NULL " +
            "    GROUP BY ic.id_articulo) " +
            "SELECT " +
            "    NOT EXISTS (SELECT 1 FROM pedido p " +
            "                LEFT JOIN recibido r ON r.id_articulo = p.id_articulo " +
            "                WHERE p.pedida > COALESCE(r.recibida, 0)) AS completa, " +
            "    EXISTS (SELECT 1 FROM recibido WHERE recibida > 0) AS hay_recepcion";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        await lector.ReadAsync(ct);
        return (lector.GetBoolean(0), lector.GetBoolean(1));
    }

    /// <summary>Statement 3 — la ÚNICA autoridad de transición de <c>ordenes_compra.estado</c> desde el libro de
    /// recepción. El <c>WHERE estado = $5</c> pinea el estado leído bajo el lock.</summary>
    private static async Task<EstadoOrdenCompra> ActualizarAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, DateTimeOffset momento,
        EstadoOrdenCompra estadoAnterior, EstadoOrdenCompra nuevoEstado, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE ordenes_compra " +
            "SET estado = $3::estado_orden_compra, updated_at = $4 " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 AND estado = $5::estado_orden_compra " +
            "RETURNING estado::text";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, nuevoEstado);
        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, estadoAnterior);

        var resultado = await comando.ExecuteScalarAsync(ct)
            ?? throw new InvalidOperationException(
                $"La proyección de la orden de compra {idOrdenCompra} no afectó ninguna fila bajo el lock ya tomado.");

        return ParsearEstado((string)resultado);
    }

    /// <summary>Lock → cortocircuito → derivación → UPDATE condicional. Llamada desde los caminos de escritura de la compra
    /// (confirmar, anular, editar confirmada) — es la ÚNICA autoridad que muta <c>ordenes_compra.estado</c> desde el libro
    /// de recepción. El cortocircuito de <c>anulada</c> (terminal) es un early-return BAJO EL LOCK, imposible de esquivar.
    /// Saltear el UPDATE no-op hace la idempotencia observable: una re-proyección que no cambia nada no emite el statement 3.
    /// Si la derivación se pliega en un solo <c>UPDATE ... FROM (SELECT ...)</c>, la carrera confirm×confirm vuelve a ser
    /// posible — ver el doc-comment de la clase.</summary>
    public static async Task<EstadoOrdenCompra> ProyectarEstadoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra,
        DateTimeOffset momento, CancellationToken ct)
    {
        var leida = await BloquearYLeerConMarcaAsync(conexion, transaccion, idTenant, idOrdenCompra, ct)
            ?? throw new InvalidOperationException(
                $"La orden de compra {idOrdenCompra} no existe para el tenant {idTenant} — invariante de FK roto.");
        var estadoActual = leida.Estado;

        // El lock de statement 1 ya está tomado: el cortocircuito corta ACÁ, sin statements 2 ni 3.
        if (estadoActual == EstadoOrdenCompra.Anulada)
        {
            return estadoActual;
        }

        var (completa, hayRecepcion) = await DerivarAsync(conexion, transaccion, idTenant, idOrdenCompra, ct);
        var nuevoEstado = ProyectorDeEstadoDeOrden.Proyectar(estadoActual, hayRecepcion, completa, leida.RecibidaManual);

        if (nuevoEstado == estadoActual)
        {
            // Idempotencia observable: cero statements extra cuando la proyección no cambia nada.
            return estadoActual;
        }

        return await ActualizarAsync(conexion, transaccion, idTenant, idOrdenCompra, momento, estadoActual, nuevoEstado, ct);
    }

    /// <summary>Marca la orden recibida a mano, sin cotejar cantidades. Lock → lectura única bajo el lock → decisión pura
    /// (<see cref="ProyectorDeEstadoDeOrden.DecidirMarca"/>) → UPDATE condicionado al estado leído. <c>false</c> si ya estaba marcada
    /// (idempotente, nada cambia). La marca y <c>estado = recibida</c> se escriben en el mismo statement
    /// (<c>ck_ordenes_compra_recibida_manual_estado</c>).</summary>
    public static async Task<bool> MarcarRecibidaManualAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, int idUsuario,
        DateTimeOffset momento, CancellationToken ct)
    {
        var leida = await BloquearYLeerConMarcaAsync(conexion, transaccion, idTenant, idOrdenCompra, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");

        switch (ProyectorDeEstadoDeOrden.DecidirMarca(leida.Estado, leida.RecibidaManual))
        {
            case DecisionDeMarcaManual.YaMarcada:
                return false;
            case DecisionDeMarcaManual.Anulada:
                throw new ErrorDominio("orden_anulada", "La orden de compra está anulada.", 409);
            case DecisionDeMarcaManual.YaRecibidaPorCompras:
                throw new ErrorDominio("orden_ya_recibida", "La orden de compra ya está recibida por sus compras.", 409);
        }

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE ordenes_compra " +
            "SET estado = 'recibida'::estado_orden_compra, fecha_recibida_manual = $3, id_usuario_recibio_manual = $4, updated_at = $3 " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 AND estado = $5::estado_orden_compra AND fecha_recibida_manual IS NULL";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, idUsuario);
        ParametrosDeComando.Agregar(comando, leida.Estado);

        if (await comando.ExecuteNonQueryAsync(ct) != 1)
        {
            throw new InvalidOperationException(
                $"La marca de la orden de compra {idOrdenCompra} no afectó ninguna fila bajo el lock ya tomado.");
        }

        return true;
    }

    /// <summary>Saca la marca manual y deja el estado que dicen las compras ligadas: lock → lectura única → derivación en su propio
    /// statement → un solo UPDATE que limpia la marca y escribe el estado derivado.</summary>
    public static async Task DesmarcarRecibidaManualAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, DateTimeOffset momento,
        CancellationToken ct)
    {
        var leida = await BloquearYLeerConMarcaAsync(conexion, transaccion, idTenant, idOrdenCompra, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");

        if (!ProyectorDeEstadoDeOrden.AdmiteDesmarcar(leida.RecibidaManual))
        {
            throw new ErrorDominio("orden_no_marcada", "La orden de compra no está marcada como recibida a mano.", 409);
        }

        var (completa, hayRecepcion) = await DerivarAsync(conexion, transaccion, idTenant, idOrdenCompra, ct);
        var derivado = ProyectorDeEstadoDeOrden.Proyectar(leida.Estado, hayRecepcion, completa);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE ordenes_compra " +
            "SET estado = $3::estado_orden_compra, fecha_recibida_manual = NULL, id_usuario_recibio_manual = NULL, updated_at = $4 " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 AND fecha_recibida_manual IS NOT NULL";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, derivado);
        ParametrosDeComando.Agregar(comando, momento);

        if (await comando.ExecuteNonQueryAsync(ct) != 1)
        {
            throw new InvalidOperationException(
                $"Sacar la marca de la orden de compra {idOrdenCompra} no afectó ninguna fila bajo el lock ya tomado.");
        }
    }

    /// <summary>Guard del camino de confirmación: una orden anulada no recibe, y una sola recepción termina la orden — con
    /// otro estado que no sea pendiente ya hubo una. Toma el MISMO statement 1 (<see cref="BloquearYLeerAsync"/>) y rechaza
    /// ANTES de que <see cref="ProyectarEstadoAsync"/> corra, así quien confirma no interpreta el estado devuelto.</summary>
    public static async Task<EstadoOrdenCompra> BloquearYExigirRecibibleAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, CancellationToken ct)
    {
        var estado = await BloquearYLeerAsync(conexion, transaccion, idTenant, idOrdenCompra, ct);
        ExigirRecibible(estado);
        return estado;
    }

    /// <summary>Rechazo de ligar o confirmar una recepción contra una orden que ya no puede recibirla.</summary>
    internal static void ExigirRecibible(EstadoOrdenCompra estado)
    {
        if (estado == EstadoOrdenCompra.Anulada)
        {
            throw new ErrorDominio("orden_compra_anulada", "La orden de compra ligada está anulada.", 409);
        }

        if (!ProyectorDeEstadoDeOrden.AdmiteNuevaRecepcion(estado))
        {
            throw new ErrorDominio(
                "orden_compra_ya_recibida", "La orden de compra ya tiene una recepción: una sola recepción la termina.", 409);
        }
    }

    /// <summary>Toma el lock exclusivo de la orden (el mismo statement 1 de <see cref="ProyectarEstadoAsync"/>) sin exigir
    /// nada de su estado y devuelve el estado. La edición de una compra confirmada lo usa para tomar, en orden ascendente
    /// de id, el lock de cada orden que va a re-proyectar —la que deja y la que toma—, aunque la que deja esté anulada:
    /// dejar una orden anulada no puede impedir editar la compra.</summary>
    public static Task<EstadoOrdenCompra> BloquearAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idOrdenCompra, CancellationToken ct) =>
        BloquearYLeerAsync(conexion, transaccion, idTenant, idOrdenCompra, ct);

    internal static EstadoOrdenCompra ParsearEstado(string estado) => estado switch
    {
        "pendiente" => EstadoOrdenCompra.Pendiente,
        "parcial" => EstadoOrdenCompra.Parcial,
        "recibida" => EstadoOrdenCompra.Recibida,
        "anulada" => EstadoOrdenCompra.Anulada,
        _ => throw new InvalidOperationException($"Estado de orden de compra desconocido: '{estado}'.")
    };
}
