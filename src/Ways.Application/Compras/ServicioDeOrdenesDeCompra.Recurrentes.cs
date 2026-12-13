using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Organizacion;
using Ways.Application.Ventas;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Reportes;

namespace Ways.Application.Compras;

public partial class ServicioDeOrdenesDeCompra
{
    /// <summary>Crea el lote de una orden recurrente: UNA orden pendiente y numerada por cada día elegido del rango, todas con
    /// las mismas líneas, ligadas al lote nuevo. No hay tarea en segundo plano: todo se genera acá.
    ///
    /// Atomicidad: el lote, sus órdenes y sus líneas se escriben en UNA transacción — o están todas o no hay ninguna. Los
    /// números van aparte, como en <see cref="CrearAsync"/>: un bloque consecutivo de N reservado y comprometido en su propia
    /// transacción chica ANTES de la que escribe. Si la escritura falla, la transacción deshace todo, el error llega a quien
    /// llamó (ningún lote a medias) y el bloque queda como hueco de la serie —aceptado, nunca un número repetido—. Reintentar
    /// reserva un bloque nuevo. Los números salen en orden cronológico de la fecha esperada.
    ///
    /// Validaciones, en este orden: 404 de proveedor y punto de venta, guarda de dispositivo, líneas presentes (400
    /// <c>orden_compra_sin_items</c>), días, rango y tope (<see cref="PlanificadorDeOrdenRecurrente"/>), <c>desde</c> no
    /// anterior a hoy en la zona del punto de venta (400 <c>lote_desde_en_el_pasado</c>) y las líneas contra el catálogo.
    ///
    /// Idempotencia (S19): la clave del cliente es lo primero que se valida (400). Con proveedor, punto de venta, guarda de
    /// dispositivo, líneas y días ya válidos, se busca el lote de esa clave ANTES de reservar números: si existe y su huella es la
    /// de esta solicitud se devuelve ese lote (<see cref="LoteRecurrenteCreado.Repetido"/>) sin escribir nada ni gastar un bloque
    /// —tampoco vuelven a regir <c>lote_desde_en_el_pasado</c> ni el catálogo: es el mismo pedido—; con otra huella es 409
    /// <c>clave_de_idempotencia_reutilizada</c>. El árbitro de dos pedidos simultáneos con la misma clave es el índice único
    /// <c>ux_ordenes_compra_recurrentes_clave</c>: el que pierde recibe 23505 al insertar el lote, deshace su transacción, relee
    /// el lote del ganador y lo devuelve igual. Ese perdedor sí había reservado su bloque, que queda como hueco de la serie.
    /// La búsqueda ve también los lotes dados de baja (el índice único los cubre): con la clave de uno de ellos es 409
    /// <c>clave_de_idempotencia_reutilizada</c> sin reservar números ni escribir nada.
    /// Un primer intento que falla no deja fila de clave (la transacción la deshace), así que reintentar crea normalmente.</summary>
    public async Task<LoteRecurrenteCreado> CrearLoteRecurrenteAsync(
        SolicitudDeLoteRecurrente solicitud, CancellationToken ct = default)
    {
        var clave = HuellaDeLoteRecurrente.ExigirClave(solicitud.ClaveDeIdempotencia);
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        ExigirItemsPresentes(solicitud.Items);

        var mascara = PlanificadorDeOrdenRecurrente.CodificarDias(solicitud.Dias);
        var huella = HuellaDeLoteRecurrente.Calcular(solicitud, mascara, NormalizarOpcional(solicitud.Observaciones));

        var existente = await LeerLoteDeLaClaveAsync(idTenant, clave, ct);
        if (existente is not null)
        {
            return await RepetirLoteAsync(existente, huella, ct);
        }

        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(solicitud.Desde, solicitud.Hasta, mascara);

        var zonas = await ResolverZonasAsync([solicitud.IdPuntoVenta], ct);
        var hoy = PeriodoDeConsulta.HoyLocal(momento, zonas.GetValueOrDefault(solicitud.IdPuntoVenta) ?? ZonaPorDefecto());
        if (solicitud.Desde < hoy)
        {
            throw new ErrorDominio(
                "lote_desde_en_el_pasado", "La fecha desde no puede ser anterior a hoy.", 400);
        }

        var lineas = await ResolverLineasAsync(solicitud.Items, ct);

        var estrategiaNumeracion = db.Database.CreateExecutionStrategy();
        var primerNumero = await estrategiaNumeracion.ExecuteAsync(async () =>
            await AsignadorDeNumeroComprobante.AsignarBloqueComprometidoAsync(
                db, idTenant, solicitud.IdPuntoVenta, "OC", fechas.Count, ct));

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        try
        {
            return await estrategia.ExecuteAsync(async () =>
                await EjecutarCreacionDeLoteAsync(
                    idTenant, idEmpleado, solicitud, mascara, fechas, lineas, primerNumero, momento, clave, huella, ct));
        }
        catch (DbUpdateException ex) when (EsChoqueDeLaClaveDelLote(ex))
        {
            db.ChangeTracker.Clear();
            var ganador = await LeerLoteDeLaClaveAsync(idTenant, clave, ct);
            if (ganador is null)
            {
                throw;
            }

            return await RepetirLoteAsync(ganador, huella, ct);
        }
    }

    /// <summary>Violación de unicidad (23505) cuyo escritor fue el INSERT del lote. El lote se guarda solo en el primer
    /// <c>SaveChanges</c> de la transacción, así que las entidades del fallo lo identifican sin leer el texto del mensaje: un
    /// 23505 de las órdenes o de las líneas (por ejemplo el número) no entra acá y se propaga.</summary>
    private static bool EsChoqueDeLaClaveDelLote(DbUpdateException ex) =>
        ex.InnerException is DbException { SqlState: "23505" }
        && ex.Entries.Any(e => e.Entity is OrdenCompraRecurrente);

    /// <summary>El índice único de la clave cubre también los lotes dados de baja, así que la búsqueda los ve (el filtro de baja
    /// lógica se ignora; el de tenant sigue activo): <see cref="RepetirLoteAsync"/> decide qué hacer con uno dado de baja.</summary>
    private async Task<OrdenCompraRecurrente?> LeerLoteDeLaClaveAsync(int idTenant, Guid clave, CancellationToken ct) =>
        await db.OrdenesCompraRecurrentes.IgnoreQueryFilters(["BajaLogica"]).AsNoTracking()
            .FirstOrDefaultAsync(l => l.IdTenant == idTenant && l.ClaveDeIdempotencia == clave, ct);

    /// <summary>La respuesta de un lote ya creado con esa clave: el mismo lote, con sus órdenes de AHORA (número, id y fecha
    /// esperada actuales) y el total de cada una recalculado de sus líneas vigentes, así que una orden editada después de crearse
    /// muestra su total actual y no el del primer intento. 409 si la huella no es la de esta solicitud.</summary>
    private async Task<LoteRecurrenteCreado> RepetirLoteAsync(OrdenCompraRecurrente lote, string huella, CancellationToken ct)
    {
        if (lote.DeletedAt is not null)
        {
            throw ErrorDominio.Conflicto(
                "clave_de_idempotencia_reutilizada",
                "Esa clave de idempotencia pertenece a un lote que ya no existe. Generá una clave nueva para crear otro.");
        }

        if (!string.Equals(lote.HuellaDeSolicitud, huella, StringComparison.Ordinal))
        {
            throw ErrorDominio.Conflicto(
                "clave_de_idempotencia_reutilizada",
                "Esa clave de idempotencia ya se usó con otra solicitud.");
        }

        var ordenes = await db.OrdenesCompra.AsNoTracking()
            .Where(o => o.IdOrdenCompraRecurrente == lote.Id && o.DeletedAt == null)
            .OrderBy(o => o.Numero).ThenBy(o => o.Id)
            .ToListAsync(ct);
        var idsDeOrden = ordenes.Select(o => o.Id).ToList();
        var items = (await db.ItemsOrdenCompra.AsNoTracking()
                .Where(i => idsDeOrden.Contains(i.IdOrdenCompra) && i.DeletedAt == null)
                .ToListAsync(ct))
            .ToLookup(i => i.IdOrdenCompra);

        return new LoteRecurrenteCreado(
            lote.Id, lote.IdProveedor, lote.IdPuntoVenta, lote.Desde, lote.Hasta,
            PlanificadorDeOrdenRecurrente.DecodificarDias(lote.DiasDeLaSemana), lote.Observaciones,
            ordenes
                .Select(o => new OrdenDeLoteCreada(
                    o.Id, o.Numero, o.FechaEsperada!.Value, CalcularDeItems(items[o.Id].ToList()).Total))
                .ToList(),
            Repetido: true);
    }

    private async Task<LoteRecurrenteCreado> EjecutarCreacionDeLoteAsync(
        int idTenant, int idEmpleado, SolicitudDeLoteRecurrente solicitud, short mascara, IReadOnlyList<DateOnly> fechas,
        LineasResueltas lineas, long primerNumero, DateTimeOffset momento, Guid clave, string huella, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var observaciones = NormalizarOpcional(solicitud.Observaciones);

        var lote = new OrdenCompraRecurrente
        {
            IdTenant = idTenant,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            IdProveedor = solicitud.IdProveedor,
            IdEmpleado = idEmpleado,
            Desde = solicitud.Desde,
            Hasta = solicitud.Hasta,
            DiasDeLaSemana = mascara,
            Observaciones = observaciones,
            ClaveDeIdempotencia = clave,
            HuellaDeSolicitud = huella,
            CreatedAt = momento,
            UpdatedAt = momento
        };
        db.OrdenesCompraRecurrentes.Add(lote);
        await db.SaveChangesAsync(ct);

        var ordenes = fechas
            .Select((fecha, indice) => new OrdenCompra
            {
                IdTenant = idTenant,
                IdPuntoVenta = solicitud.IdPuntoVenta,
                IdProveedor = solicitud.IdProveedor,
                IdEmpleado = idEmpleado,
                Numero = primerNumero + indice,
                FechaEmision = momento,
                FechaEsperada = fecha,
                Observaciones = observaciones,
                Estado = EstadoOrdenCompra.Pendiente,
                IdOrdenCompraRecurrente = lote.Id,
                CreatedAt = momento,
                UpdatedAt = momento
            })
            .ToList();
        db.OrdenesCompra.AddRange(ordenes);
        await db.SaveChangesAsync(ct);

        foreach (var orden in ordenes)
        {
            db.ItemsOrdenCompra.AddRange(MaterializarItems(orden.Id, idTenant, lineas, momento));
        }

        await db.SaveChangesAsync(ct);
        await ExigirLineasSinCompuestosAsync(lineas, ct);
        await transaccion.CommitAsync(ct);

        return new LoteRecurrenteCreado(
            lote.Id, lote.IdProveedor, lote.IdPuntoVenta, lote.Desde, lote.Hasta,
            PlanificadorDeOrdenRecurrente.DecodificarDias(mascara), observaciones,
            ordenes
                .Select(o => new OrdenDeLoteCreada(o.Id, o.Numero, o.FechaEsperada!.Value, lineas.Calculada.Total))
                .ToList());
    }
}
