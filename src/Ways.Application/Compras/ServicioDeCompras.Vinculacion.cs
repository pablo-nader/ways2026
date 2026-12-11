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
/// Ligar una orden de compra a una compra que ya se cargó por separado (<c>POST /api/ordenes-compra/{id}/vincular-compra</c>).
/// Es la contraparte, desde la orden, de lo que ya hace el editor de la compra: escribe el mismo
/// <c>comprobantes_compra.id_orden_compra</c> y reusa <see cref="ExigirOrdenLigableAsync"/> y la proyección de
/// <see cref="EscriturasDeOrdenDeCompra"/>.
///
/// <para><b>Orden de locks</b>, el mismo prefijo que <c>EjecutarEdicionConfirmadaAsync</c>: encabezado de la compra
/// <c>FOR UPDATE</c> → orden de compra <c>FOR UPDATE</c>. No toma el lock de membresía de familias, los lotes, el stock ni los
/// proveedores: ligar no mueve stock ni cuenta corriente ni cambia ningún costo, y el lock de membresía existe para el
/// reparto de costos a las familias.</para>
/// </summary>
public partial class ServicioDeCompras
{
    /// <summary>Liga la compra a la orden. Forma (b) de <c>ef-retry-safe-writes</c>: una sola transacción sin reintento, porque
    /// repetir la ligadura tras un commit ambiguo respondería 409 <c>compra_ya_vinculada</c> a una ligadura que sí tuvo éxito;
    /// ese residual lo cubre el 503 <c>resultado_incierto</c> central de <c>ManejadorDeErrores</c>.
    ///
    /// <para>Los rechazos, en este orden: 404 si la orden o la compra no existen para el tenant (antes de cualquier otra
    /// regla), 409 <c>compra_anulada</c>, 400 <c>nota_de_credito_sin_orden_de_compra</c>, 409 <c>compra_ya_vinculada</c> (con
    /// cualquier orden, también esta) y las reglas de <see cref="ExigirOrdenLigableAsync"/> con la orden como una recepción
    /// nueva: 409 <c>orden_compra_anulada</c>, 409 <c>orden_compra_ya_recibida</c> si no está pendiente, 400
    /// <c>proveedor_no_coincide_con_la_orden</c> y <c>punto_de_venta_no_coincide_con_la_orden</c>.</para>
    ///
    /// <para>Un borrador solo guarda la ligadura: no recibe nada hasta confirmarse, y su confirmación proyecta la orden. Una
    /// confirmada ya recibió, así que la orden se vuelve a proyectar y la ligadura queda auditada como <c>compra.edicion</c>.
    /// No se propaga ningún costo a las órdenes de lote: ligar no cambia el costo de ningún artículo.</para></summary>
    public async Task<CompraVinculadaAOrden> VincularCompraAsync(int idOrdenCompra, int idCompra, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        // update-404-first: un id que no existe (o de otro tenant) responde 404 antes de cualquier otra regla. La lectura que
        // manda es la del lock, dentro de la transacción; estas son proyecciones escalares sin entidad rastreada.
        if (!await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == idOrdenCompra, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");
        }

        if (!await db.ComprobantesCompra.AsNoTracking().AnyAsync(c => c.Id == idCompra, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {idCompra}.");
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarVinculacionAsync(idOrdenCompra, idCompra, idTenant, momento, ct));
    }

    private async Task<CompraVinculadaAOrden> EjecutarVinculacionAsync(
        int idOrdenCompra, int idCompra, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 1. Encabezado FOR UPDATE: la ÚNICA lectura de la compra, nacida bajo el lock. Una compra que otro anuló, descartó o
        // ligó entre el despacho y este lock se ve acá tal como quedó.
        var compra = await BloquearYLeerCompraAsync(conexion, transaccionCruda, idCompra, idTenant, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la compra {idCompra}.");

        if (compra.Estado == EstadoCompra.Anulada)
        {
            throw new ErrorDominio("compra_anulada", "La compra está anulada: no puede ligarse a una orden de compra.", 409);
        }

        ReglaDeNotaDeCredito.ExigirCoherenciaConElTipo(compra.SignoDelTipo, null, idOrdenCompra, []);

        if (compra.IdOrdenCompra is not null)
        {
            throw new ErrorDominio(
                "compra_ya_vinculada", "La compra ya está ligada a una orden de compra: no se puede cambiar desde la orden.", 409);
        }

        // 2. La orden, DESPUÉS del encabezado (el mismo orden de la edición): lock exclusivo y, bajo él, las reglas de la
        // ligadura. La compra pasa a ser una recepción nueva de la orden, que por eso tiene que estar pendiente.
        var estadoDeLaOrden = await EscriturasDeOrdenDeCompra.BloquearAsync(conexion, transaccionCruda, idTenant, idOrdenCompra, ct);
        await ExigirOrdenLigableAsync(
            idOrdenCompra, idTenant, compra.IdProveedor, compra.IdPuntoVenta, ct, esRecepcionNueva: true);

        // 3. La ligadura. El predicado id_orden_compra IS NULL repite bajo el lock lo que el paso 1 ya vio: 0 filas es un
        // invariante roto, no un rechazo.
        await using (var comando = conexion.CreateCommand())
        {
            comando.Transaction = transaccionCruda;
            comando.CommandText =
                "UPDATE comprobantes_compra SET id_orden_compra = $3, updated_at = $4 " +
                "WHERE id_comprobante_compra = $1 AND id_tenant = $2 AND id_orden_compra IS NULL";
            ParametrosDeComando.Agregar(comando, idCompra);
            ParametrosDeComando.Agregar(comando, idTenant);
            ParametrosDeComando.Agregar(comando, idOrdenCompra);
            ParametrosDeComando.Agregar(comando, momento);

            if (await comando.ExecuteNonQueryAsync(ct) != 1)
            {
                throw new InvalidOperationException(
                    $"La ligadura de la compra {idCompra} a la orden {idOrdenCompra} no afectó ninguna fila bajo el lock ya tomado.");
            }
        }

        if (compra.Estado == EstadoCompra.Confirmada)
        {
            // 4. Re-proyección con las líneas ya confirmadas de la compra, y 5. el rastro: mismo evento y mismo payload que la
            // edición de una confirmada, sin diferencias de stock ni de cuenta (ligar no asienta ninguna).
            estadoDeLaOrden = await EscriturasDeOrdenDeCompra.ProyectarEstadoAsync(
                conexion, transaccionCruda, idTenant, idOrdenCompra, momento, ct);

            var lineas = await db.ItemsComprobanteCompra
                .AsNoTracking()
                .Where(i => i.IdComprobanteCompra == idCompra)
                .OrderBy(i => i.Orden)
                .Select(i => new LineaAuditadaDeCompra(i.IdArticulo, i.Cantidad, i.Total))
                .ToListAsync(ct);

            var anterior = new ResumenDeCompraEditada(
                compra.IdProveedor, compra.IdPuntoVenta, compra.NumeroExterno, null, compra.Total, lineas);
            var nuevo = anterior with { IdOrdenCompra = idOrdenCompra };
            var (valorAnterior, valorNuevo) = PayloadDeAuditoria.EdicionDeCompra(anterior, nuevo, [], []);

            await new ServicioDeAuditoria(db, reloj, contexto).RegistrarAsync(
                conexion, transaccionCruda,
                new RegistroDeAuditoria(
                    idTenant, compra.IdPuntoVenta, AccionAuditada.CompraEdicion, idCompra, valorAnterior, valorNuevo),
                ct);
        }

        await transaccion.CommitAsync(ct);

        return new CompraVinculadaAOrden(idOrdenCompra, idCompra, estadoDeLaOrden);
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

    /// <summary>Lo que <see cref="VincularCompraAsync"/> necesita del encabezado, leído bajo su lock.</summary>
    private readonly record struct CompraBloqueadaParaVincular(
        EstadoCompra Estado, short SignoDelTipo, int IdProveedor, int IdPuntoVenta, int? IdOrdenCompra, string? NumeroExterno,
        decimal Total);
}
