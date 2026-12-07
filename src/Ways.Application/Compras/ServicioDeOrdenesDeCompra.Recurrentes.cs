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
    /// anterior a hoy en la zona del punto de venta (400 <c>lote_desde_en_el_pasado</c>) y las líneas contra el catálogo.</summary>
    public async Task<LoteRecurrenteCreado> CrearLoteRecurrenteAsync(
        SolicitudDeLoteRecurrente solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        ExigirItemsPresentes(solicitud.Items);

        var mascara = PlanificadorDeOrdenRecurrente.CodificarDias(solicitud.Dias);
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
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarCreacionDeLoteAsync(
                idTenant, idEmpleado, solicitud, mascara, fechas, lineas, primerNumero, momento, ct));
    }

    private async Task<LoteRecurrenteCreado> EjecutarCreacionDeLoteAsync(
        int idTenant, int idEmpleado, SolicitudDeLoteRecurrente solicitud, short mascara, IReadOnlyList<DateOnly> fechas,
        LineasResueltas lineas, long primerNumero, DateTimeOffset momento, CancellationToken ct)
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
        await transaccion.CommitAsync(ct);

        return new LoteRecurrenteCreado(
            lote.Id, lote.IdProveedor, lote.IdPuntoVenta, lote.Desde, lote.Hasta,
            PlanificadorDeOrdenRecurrente.DecodificarDias(mascara), observaciones,
            ordenes
                .Select(o => new OrdenDeLoteCreada(o.Id, o.Numero, o.FechaEsperada!.Value, lineas.Calculada.Total))
                .ToList());
    }
}
