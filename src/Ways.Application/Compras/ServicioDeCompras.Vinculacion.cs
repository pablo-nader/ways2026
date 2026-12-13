using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Domain.Auditoria;
using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

/// <summary>
/// Ligar una orden de compra a compras que ya se cargaron por separado (<c>POST /api/ordenes-compra/{id}/vincular-compras</c>)
/// y soltar una ligada (<c>POST /api/ordenes-compra/{id}/desvincular-compra</c>).
/// Es la contraparte, desde la orden, de lo que ya hace el editor de la compra: escribe el mismo
/// <c>comprobantes_compra.id_orden_compra</c> y reusa <see cref="ExigirOrdenLigableAsync"/> y la proyección de
/// <see cref="EscriturasDeOrdenDeCompra"/>.
///
/// <para><b>Orden de locks</b>, el mismo prefijo que <c>EjecutarEdicionConfirmadaAsync</c>: encabezados de las compras
/// <c>FOR UPDATE</c>, ascendentes por id → orden de compra <c>FOR UPDATE</c>. No toma el lock de membresía de familias, los
/// lotes, el stock ni los proveedores: ligar no mueve stock ni cuenta corriente ni cambia ningún costo, y el lock de membresía
/// existe para el reparto de costos a las familias.</para>
/// </summary>
public partial class ServicioDeCompras
{
    /// <summary>Liga las compras a la orden, todas o ninguna. Forma (b) de <c>ef-retry-safe-writes</c>: una sola transacción sin
    /// reintento, porque repetir la ligadura tras un commit ambiguo respondería 409 <c>compra_ya_vinculada</c> a una ligadura
    /// que sí tuvo éxito; ese residual lo cubre el 503 <c>resultado_incierto</c> central de <c>ManejadorDeErrores</c>.
    ///
    /// <para>Los rechazos, en este orden: 404 si la orden no existe para el tenant, 400 <c>compras_requeridas</c> si la lista
    /// viene vacía, 404 si alguna compra no existe (antes de cualquier otra regla) y, por cada compra en id ascendente, 409
    /// <c>compra_anulada</c>, 400 <c>nota_de_credito_sin_orden_de_compra</c>, 409 <c>compra_ya_vinculada</c> (con cualquier
    /// orden, también esta) y las reglas de <see cref="ExigirOrdenLigableAsync"/>: 409 <c>orden_compra_anulada</c>, 400
    /// <c>proveedor_no_coincide_con_la_orden</c> y <c>punto_de_venta_no_coincide_con_la_orden</c>. Los ids repetidos cuentan
    /// una vez. Una orden de cualquier estado salvo anulada admite otra compra: el estado sale de la suma de todas las confirmadas.</para>
    ///
    /// <para>Un borrador solo guarda la ligadura: no recibe nada hasta confirmarse, y su confirmación proyecta la orden. Las
    /// confirmadas ya recibieron, así que la orden se proyecta una vez con todas y cada ligadura queda auditada como
    /// <c>compra.edicion</c>. No se propaga ningún costo a las órdenes de lote: ligar no cambia el costo de ningún artículo.</para></summary>
    public async Task<ComprasVinculadasAOrden> VincularComprasAsync(
        int idOrdenCompra, IReadOnlyList<int>? idsCompra, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        // update-404-first: un id que no existe (o de otro tenant) responde 404 antes de cualquier otra regla. La lectura que
        // manda es la del lock, dentro de la transacción; estas son proyecciones escalares sin entidad rastreada.
        if (!await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == idOrdenCompra, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");
        }

        if (idsCompra is not { Count: > 0 })
        {
            throw new ErrorDominio("compras_requeridas", "Indicá al menos una compra para vincular.", 400);
        }

        var ids = idsCompra.Distinct().Order().ToList();
        var existentes = await db.ComprobantesCompra.AsNoTracking().Where(c => ids.Contains(c.Id)).Select(c => c.Id).ToListAsync(ct);
        var faltantes = ids.Except(existentes).ToList();
        if (faltantes.Count > 0)
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {faltantes[0]}.");
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarVinculacionAsync(idOrdenCompra, ids, idTenant, momento, ct));
    }

    private async Task<ComprasVinculadasAOrden> EjecutarVinculacionAsync(
        int idOrdenCompra, IReadOnlyList<int> ids, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 1. Encabezados FOR UPDATE, ascendentes por id: la ÚNICA lectura de cada compra, nacida bajo el lock. Una compra que
        // otro anuló, descartó o ligó entre el despacho y este lock se ve acá tal como quedó.
        var compras = new List<(int Id, CompraBloqueadaParaVincular Datos)>();
        foreach (var id in ids)
        {
            var datos = await BloquearYLeerCompraAsync(conexion, transaccionCruda, id, idTenant, ct)
                ?? throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
            compras.Add((id, datos));
        }

        // 2. La orden, DESPUÉS de los encabezados (el mismo orden de la edición): lock exclusivo y, bajo él, las reglas de
        // cada ligadura.
        var estadoDeLaOrden = await EscriturasDeOrdenDeCompra.BloquearAsync(conexion, transaccionCruda, idTenant, idOrdenCompra, ct);
        foreach (var (id, compra) in compras)
        {
            await ExigirCompraLigableAsync(idOrdenCompra, id, compra, idTenant, ct);
        }

        // 3. La ligadura. El predicado id_orden_compra IS NULL repite bajo el lock lo que el paso 1 ya vio: filas de menos es un
        // invariante roto, no un rechazo.
        await using (var comando = conexion.CreateCommand())
        {
            comando.Transaction = transaccionCruda;
            comando.CommandText =
                "UPDATE comprobantes_compra SET id_orden_compra = $3, updated_at = $4 " +
                "WHERE id_comprobante_compra = ANY($1) AND id_tenant = $2 AND id_orden_compra IS NULL";
            ParametrosDeComando.Agregar(comando, ids.ToArray());
            ParametrosDeComando.Agregar(comando, idTenant);
            ParametrosDeComando.Agregar(comando, idOrdenCompra);
            ParametrosDeComando.Agregar(comando, momento);

            if (await comando.ExecuteNonQueryAsync(ct) != ids.Count)
            {
                throw new InvalidOperationException(
                    $"La ligadura de las compras a la orden {idOrdenCompra} no afectó todas las filas bajo el lock ya tomado.");
            }
        }

        var confirmadas = compras.Where(c => c.Datos.Estado == EstadoCompra.Confirmada).ToList();
        if (confirmadas.Count > 0)
        {
            // 4. Una sola re-proyección con las líneas ya confirmadas de todas, y 5. el rastro de cada una: mismo evento y
            // mismo payload que la edición de una confirmada, sin diferencias de stock ni de cuenta (ligar no asienta ninguna).
            estadoDeLaOrden = await EscriturasDeOrdenDeCompra.ProyectarEstadoAsync(
                conexion, transaccionCruda, idTenant, idOrdenCompra, momento, ct);

            foreach (var (id, compra) in confirmadas)
            {
                await AuditarCambioDeOrdenAsync(conexion, transaccionCruda, idTenant, id, compra, idOrdenCompra, ct);
            }
        }

        await transaccion.CommitAsync(ct);

        return new ComprasVinculadasAOrden(idOrdenCompra, ids, estadoDeLaOrden);
    }

    /// <summary>Suelta una compra de la orden a la que está ligada: deshace <see cref="VincularComprasAsync"/> sin tocar el stock, la
    /// cuenta del proveedor, los pagos ni los costos. Misma forma transaccional y mismo orden de locks que la ligadura.
    ///
    /// <para>Los rechazos, en este orden: 404 si la orden o la compra no existen para el tenant, 409 <c>compra_no_vinculada</c> si
    /// la compra no está ligada a ESTA orden y 409 <c>compra_anulada</c>. El estado de la orden no la frena: soltar un borrador de
    /// una orden anulada es lo que le permite confirmarse. Una confirmada re-proyecta la orden y queda auditada como
    /// <c>compra.edicion</c>; un borrador nunca contó como recepción.</para></summary>
    public async Task<CompraDesvinculadaDeOrden> DesvincularCompraAsync(int idOrdenCompra, int idCompra, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        if (!await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == idOrdenCompra, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarDesvinculacionAsync(idOrdenCompra, idCompra, idTenant, momento, ct));
    }

    private async Task<CompraDesvinculadaDeOrden> EjecutarDesvinculacionAsync(
        int idOrdenCompra, int idCompra, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var compra = await BloquearYLeerCompraAsync(conexion, transaccionCruda, idCompra, idTenant, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la compra {idCompra}.");

        if (compra.IdOrdenCompra != idOrdenCompra)
        {
            throw new ErrorDominio(
                "compra_no_vinculada", $"La compra {Etiqueta(idCompra, compra)} ya no está vinculada a esta orden de compra.", 409);
        }

        if (compra.Estado == EstadoCompra.Anulada)
        {
            throw new ErrorDominio(
                "compra_anulada", $"La compra {Etiqueta(idCompra, compra)} está anulada: no se puede desvincular.", 409);
        }

        var estadoDeLaOrden = await EscriturasDeOrdenDeCompra.BloquearAsync(conexion, transaccionCruda, idTenant, idOrdenCompra, ct);

        await using (var comando = conexion.CreateCommand())
        {
            comando.Transaction = transaccionCruda;
            comando.CommandText =
                "UPDATE comprobantes_compra SET id_orden_compra = NULL, updated_at = $3 " +
                "WHERE id_comprobante_compra = $1 AND id_tenant = $2";
            ParametrosDeComando.Agregar(comando, idCompra);
            ParametrosDeComando.Agregar(comando, idTenant);
            ParametrosDeComando.Agregar(comando, momento);

            if (await comando.ExecuteNonQueryAsync(ct) != 1)
            {
                throw new InvalidOperationException(
                    $"Desvincular la compra {idCompra} no afectó ninguna fila bajo el lock ya tomado.");
            }
        }

        if (compra.Estado == EstadoCompra.Confirmada)
        {
            estadoDeLaOrden = await EscriturasDeOrdenDeCompra.ProyectarEstadoAsync(
                conexion, transaccionCruda, idTenant, idOrdenCompra, momento, ct);
            await AuditarCambioDeOrdenAsync(conexion, transaccionCruda, idTenant, idCompra, compra, null, ct);
        }

        await transaccion.CommitAsync(ct);

        return new CompraDesvinculadaDeOrden(idOrdenCompra, idCompra, estadoDeLaOrden);
    }

    /// <summary>El rastro de una confirmada que cambió de orden y de nada más: mismo evento y mismo payload que su edición, sin
    /// diferencias de stock ni de cuenta.</summary>
    private async Task AuditarCambioDeOrdenAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idCompra, CompraBloqueadaParaVincular compra,
        int? idOrdenNueva, CancellationToken ct)
    {
        var lineas = await db.ItemsComprobanteCompra
            .AsNoTracking()
            .Where(i => i.IdComprobanteCompra == idCompra)
            .OrderBy(i => i.Orden)
            .Select(i => new LineaAuditadaDeCompra(i.IdArticulo, i.Cantidad, i.Total))
            .ToListAsync(ct);

        var anterior = new ResumenDeCompraEditada(
            compra.IdProveedor, compra.IdPuntoVenta, compra.NumeroExterno, compra.IdOrdenCompra, compra.Total, lineas);
        var nuevo = anterior with { IdOrdenCompra = idOrdenNueva };
        var (valorAnterior, valorNuevo) = PayloadDeAuditoria.EdicionDeCompra(anterior, nuevo, [], []);

        await new ServicioDeAuditoria(db, reloj, contexto).RegistrarAsync(
            conexion, transaccion,
            new RegistroDeAuditoria(idTenant, compra.IdPuntoVenta, AccionAuditada.CompraEdicion, idCompra, valorAnterior, valorNuevo),
            ct);
    }

    private static string Etiqueta(int idCompra, CompraBloqueadaParaVincular compra) =>
        compra.NumeroExterno is { Length: > 0 } numero ? $"{numero} (#{idCompra})" : $"#{idCompra}";

    /// <summary>Las reglas de ligar UNA compra, ya bloqueada, a la orden ya bloqueada. Cada mensaje nombra la compra: con varias
    /// en el pedido, el rechazo tiene que decir cuál es.</summary>
    private async Task ExigirCompraLigableAsync(
        int idOrdenCompra, int idCompra, CompraBloqueadaParaVincular compra, int idTenant, CancellationToken ct)
    {
        var etiqueta = Etiqueta(idCompra, compra);

        if (compra.Estado == EstadoCompra.Anulada)
        {
            throw new ErrorDominio(
                "compra_anulada", $"La compra {etiqueta} está anulada: no puede ligarse a una orden de compra.", 409);
        }

        if (ReglaDeNotaDeCredito.EsNotaDeCredito(compra.SignoDelTipo))
        {
            throw new ErrorDominio(
                "nota_de_credito_sin_orden_de_compra", $"La compra {etiqueta} es una nota de crédito: no puede ligarse a una orden de compra.", 400);
        }

        if (compra.IdOrdenCompra is not null)
        {
            throw new ErrorDominio(
                "compra_ya_vinculada",
                $"La compra {etiqueta} ya está ligada a una orden de compra: no se puede cambiar desde la orden.", 409);
        }

        try
        {
            await ExigirOrdenLigableAsync(idOrdenCompra, idTenant, compra.IdProveedor, compra.IdPuntoVenta, ct);
        }
        catch (ErrorDominio e) when (e.Codigo is "proveedor_no_coincide_con_la_orden" or "punto_de_venta_no_coincide_con_la_orden")
        {
            throw new ErrorDominio(e.Codigo, $"{e.Message} Compra {etiqueta}.", e.EstadoHttp, e);
        }
    }

    /// <summary><c>SELECT … FOR UPDATE OF c</c> del encabezado de la compra, en cualquier estado, con el signo de su tipo
    /// (catálogo global, sin el filtro de baja lógica). <c>null</c> si la fila no existe para el tenant o se descartó.</summary>
    private static async Task<CompraBloqueadaParaVincular?> BloquearYLeerCompraAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT c.estado::text, t.signo, c.id_proveedor, c.id_punto_venta, c.id_orden_compra, c.numero_externo, c.total " +
            "FROM comprobantes_compra c " +
            "JOIN tipos_comprobante t ON t.id_tipo_comprobante = c.id_tipo_comprobante " +
            "WHERE c.id_comprobante_compra = $1 AND c.id_tenant = $2 AND c.deleted_at IS NULL " +
            "FOR UPDATE OF c";
        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        var estado = lector.GetString(0) switch
        {
            "borrador" => EstadoCompra.Borrador,
            "confirmada" => EstadoCompra.Confirmada,
            _ => EstadoCompra.Anulada
        };

        return new CompraBloqueadaParaVincular(
            estado, lector.GetInt16(1), lector.GetInt32(2), lector.GetInt32(3),
            lector.IsDBNull(4) ? null : lector.GetInt32(4),
            lector.IsDBNull(5) ? null : lector.GetString(5),
            lector.GetDecimal(6));
    }

    /// <summary>Lo que ligar y soltar necesitan del encabezado, leído bajo su lock.</summary>
    private readonly record struct CompraBloqueadaParaVincular(
        EstadoCompra Estado, short SignoDelTipo, int IdProveedor, int IdPuntoVenta, int? IdOrdenCompra, string? NumeroExterno,
        decimal Total);
}
