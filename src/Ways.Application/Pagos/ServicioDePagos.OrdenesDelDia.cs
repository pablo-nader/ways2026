using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Pagos;

namespace Ways.Application.Pagos;

public partial class ServicioDePagos
{
    /// <summary>El resultado de insertar el pago del turno: <see cref="Repetido"/> es que la orden ya tenía el pago de esa clave y no se escribió nada.</summary>
    private sealed record PagoInsertado(Pago Pago, bool Repetido);

    /// <summary>
    /// Paga desde el POS la orden de compra del día: un pago de categoría proveedor, del proveedor de la orden, del punto de venta del
    /// dispositivo y del cajón del turno abierto, por el mismo camino de escritura que el alta del POS (<see cref="InsertarPagoAsync"/>), así
    /// que la caja, el arqueo y la cuenta corriente del proveedor lo ven como cualquier pago de "Pagos". El importe es la suma de las líneas y
    /// puede diferir del total de la orden. Precedencia: 404 (la orden no existe, es de otro tenant o de otro punto de venta que el del
    /// dispositivo) antes que cualquier validación del cuerpo; la clave de idempotencia y las líneas; si la clave ya creó un pago se responde
    /// con él sin que rijan los chequeos de estado; después 409 <c>turno_no_abierto</c>, los medios, y bajo el lock de la orden 409
    /// <c>orden_anulada</c> / <c>orden_ya_pagada</c>. El lock de la orden serializa dos pagos de la misma orden: el segundo ve el primero.
    /// </summary>
    public async Task<PagoRegistrado> RegistrarDeOrdenDelDiaDePosAsync(
        int idOrdenCompra, SolicitudDePagoDeOrdenDelDiaDePos solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var idDispositivo = contexto.IdDispositivo
            ?? throw new ErrorDominio("prohibido", "Esta operación requiere un dispositivo autenticado.", 403);
        var idPuntoVenta = await db.Dispositivos.AsNoTracking()
            .Where(d => d.Id == idDispositivo)
            .Select(d => (int?)d.IdPuntoVenta)
            .FirstOrDefaultAsync(ct)
            ?? throw new ErrorDominio("prohibido", "Este dispositivo ya no está vigente.", 403);

        var orden = await db.OrdenesCompra.AsNoTracking()
            .Where(o => o.Id == idOrdenCompra && o.IdPuntoVenta == idPuntoVenta)
            .Select(o => new { o.Numero, o.IdProveedor })
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");

        var clave = HuellaDePagoDeAdministracion.LeerClave(solicitud.ClaveDeIdempotencia)
            ?? throw new ErrorDominio("clave_de_idempotencia_invalida", "La clave de idempotencia es obligatoria.", 400);
        var plan = ReglaDeLineasDePago.Planificar(solicitud.Lineas);
        var idempotencia = new Idempotencia(clave, HuellaDePagoDeOrdenDeCompra.Calcular(idOrdenCompra, plan));

        var existente = await LeerPagoDeLaClaveAsync(idTenant, clave, ct);
        if (existente is not null)
        {
            return await RepetirPagoAsync(existente, idempotencia.Huella, ct);
        }

        var puntoVenta = await ResolverPuntoVentaAsync(idPuntoVenta, ct);
        var turno = await servicioDeTurnos.ResolverTurnoAbiertoAsync(idPuntoVenta, ct);
        await ExigirMediosDeLasLineasValidosAsync(plan.Lineas.Select(l => l.IdMedioPago), ct);

        var comando = new ComandoDePago(
            idPuntoVenta, CategoriaPago.Proveedor, orden.IdProveedor, null, ConceptoDelPagoDeLaOrden(idOrdenCompra, orden.Numero), null,
            plan.Lineas, null, IdOrdenCompra: idOrdenCompra);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        try
        {
            var insertado = await estrategia.ExecuteAsync(async () =>
                await InsertarPagoAsync(
                    idTenant, puntoVenta.IdEmpresa, turno.Id, comando, plan, idEmpleado, momento, ct, idempotencia));

            return insertado.Repetido
                ? await RepetirPagoAsync(insertado.Pago, idempotencia.Huella, ct)
                : Proyectar(insertado.Pago, plan.IdMedioPagoDeCompatibilidad);
        }
        catch (Exception ex) when (ex is ErrorDominio || ex is DbUpdateException choque && EsChoqueDelInsertDelPago(choque))
        {
            // Un reintento que perdió la carrera puede ser rechazado por un chequeo de estado (turno, conciliación, orden ya pagada) o por
            // el índice único antes de releer la clave: ya con la transacción deshecha, si el pago de la clave está se responde con él (la
            // huella decide si es un reintento o una reutilización), y si no se propaga el error original.
            db.ChangeTracker.Clear();
            var ganador = await LeerPagoDeLaClaveAsync(idTenant, clave, ct);
            if (ganador is null)
            {
                throw;
            }

            return await RepetirPagoAsync(ganador, idempotencia.Huella, ct);
        }
    }

    private static string ConceptoDelPagoDeLaOrden(int idOrdenCompra, long? numero) =>
        numero is { } n ? $"OC-{n:0000}" : $"OC #{idOrdenCompra}";

    /// <summary>Con la transacción abierta: toma el lock de la orden y, ya bajo él, decide. Devuelve el pago que esa clave ya creó (el
    /// reintento que perdió la carrera contra su propio original), o <c>null</c> si la orden se puede pagar. 409 <c>orden_anulada</c> si
    /// está anulada y 409 <c>orden_ya_pagada</c> si ya tiene un pago vivo: un pago dado de baja no cuenta, así que la orden vuelve a poder
    /// pagarse. El pago vivo se busca DESPUÉS del lock — el ganador de una carrera ya comiteó y este statement lo ve.</summary>
    private async Task<Pago?> ExigirOrdenPagableBajoLockAsync(
        int idTenant, int idOrdenCompra, Idempotencia? idempotencia, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();
        var estado = await EscriturasDeOrdenDeCompra.BloquearAsync(conexion, transaccionCruda, idTenant, idOrdenCompra, ct);

        if (idempotencia is not null)
        {
            var ganador = await LeerPagoDeLaClaveAsync(idTenant, idempotencia.Clave, ct);
            if (ganador is not null)
            {
                return ganador;
            }
        }

        if (estado == EstadoOrdenCompra.Anulada)
        {
            throw new ErrorDominio("orden_anulada", "La orden de compra está anulada.", 409);
        }

        if (await db.Pagos.AsNoTracking().AnyAsync(p => p.IdOrdenCompra == idOrdenCompra, ct))
        {
            throw new ErrorDominio("orden_ya_pagada", "La orden de compra ya está pagada.", 409);
        }

        return null;
    }
}
