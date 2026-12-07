using System.Data;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.CuentaCorriente;
using Ways.Application.Pagos;
using Ways.Domain.Common;
using Ways.Domain.Pagos;
using Ways.Domain.Plantel;
using Ways.Domain.Usuarios;

namespace Ways.Application.Plantel;

/// <summary>
/// Pago a un empleado en una sola transacción: un asiento <c>pago</c> en el libro del personal (la cabecera),
/// el descuento opcional de la cuenta corriente del cliente vinculado, y un único pago de sueldos con un ítem por
/// línea de dinero, con su egreso de tesorería por el total o su impacto en el arqueo del turno según el origen elegido.
/// La autorización (<c>GestionDeCuentaDePersonal</c>: Admin y Supervisor) se aplica en la capa de API; además,
/// el origen tesorería es solo de Admin y se rechaza acá con 403. Un personal inexistente, dado de baja o de
/// otro tenant responde 404 antes de validar el cuerpo.
///
/// Forma (b) de ef-retry-safe-writes: <see cref="FabricaDeEstrategiaSinReintento"/>, porque la clave de idempotencia
/// es opcional y, sin ella, un reintento sobre un commit ambiguo pagaría dos veces.
///
/// Con <c>claveDeIdempotencia</c>, la clave y la huella de la solicitud quedan en el asiento del personal. Se busca
/// después del 404, de los 403 de la ruta y de la forma del cuerpo, y antes de los chequeos de estado. Las dos rutas
/// comparten el espacio de claves y la ruta entra en la huella, así que una nunca repite el pago de la otra. Un
/// <c>ErrorDominio</c> posterior a esa búsqueda, antes de la transacción o dentro de ella, la repite: con asiento responde
/// como un reintento y sin él sale el error original.
///
/// Orden de locks, en este orden y sin excepciones:
/// 1) turno <c>FOR SHARE</c> (solo origen cajón; mismo primer statement que el alta de pago del POS) →
/// 2) fila del personal (<c>UPDATE ... RETURNING</c>, que también lee el cliente vinculado bajo el lock) →
/// 3) fila del cliente (<c>UPDATE ... RETURNING</c> que además exige <c>deleted_at IS NULL</c>, solo con descuento;
///    sin fila viva responde 409 <c>personal_sin_cliente_vinculado</c> y todo el pago se revierte) →
/// 4) inserts sin lock explícito: asiento del personal, asiento de cuenta corriente y pagos →
/// 5) advisory de tesorería de la empresa, ÚLTIMO (solo origen tesorería).
/// Sin ciclo con los escritores existentes: el alta de pago, el pago de una compra y el cierre de turno usan
/// el mismo orden relativo (turno, filas de negocio, advisory al final); la edición y la baja de pagos toman
/// turno, pago, proveedor y advisory, y nunca lockean un pago de este pago porque lo rechazan antes de los
/// locks; las ventas y los pagos a cuenta toman turno y después el cliente, que acá viene después del turno;
/// la carga de horas, el ajuste y la baja del personal solo lockean la fila del personal, que acá es el primer
/// lock de fila; y ningún escritor toma la fila del cliente y después la del personal (la baja de un cliente,
/// <c>ServicioDeClientes.EliminarAsync</c>, es una baja lógica común: no toma lock explícito ni consulta
/// referencias, y solo escribe la fila del cliente). Como esa baja no está serializada con el pago por ningún lock
/// propio, el pago no confía en una lectura previa del cliente: el predicado <c>deleted_at IS NULL</c> del
/// <c>UPDATE</c> atómico espera la baja en curso y la reevalúa. Dos pagos al mismo personal se
/// serializan en el paso 2; dos pagos de personales distintos no comparten filas y solo se cruzan en el
/// advisory, que ambos toman al final.
/// </summary>
public sealed class ServicioDePagoDePersonal(
    IWaysDbContext db, ServicioDePagos servicioDePagos, ServicioDeTurnos servicioDeTurnos, IRelojDelSistema reloj,
    IContextoDeUsuario contexto)
{
    public Task<PagoDePersonalRegistrado> PagarAsync(
        int idPersonal, SolicitudDePagoDePersonal solicitud, CancellationToken ct = default) =>
        PagarAsync(idPersonal, solicitud, delPos: false, ct);

    /// <summary>
    /// Pago de personal desde el POS (<c>OperacionDePos</c>, que incluye al Vendedor): el cajero solo paga del cajón del
    /// turno abierto y no descuenta cuenta corriente. Es el mismo camino de escritura que el back office, con la
    /// restricción decidida acá y para cualquier rol que llegue por la ruta del POS; el personal inexistente responde 404
    /// antes que estos 403.
    /// </summary>
    public async Task<ReciboDePagoDePersonalDelPos> PagarDesdeElPosAsync(
        int idPersonal, SolicitudDePagoDePersonal solicitud, CancellationToken ct = default)
    {
        var movimiento = await PagarAsync(idPersonal, solicitud, delPos: true, ct);
        return new ReciboDePagoDePersonalDelPos(
            movimiento.IdMovimiento, movimiento.Fecha, movimiento.Importe, movimiento.Repetido);
    }

    private async Task<PagoDePersonalRegistrado> PagarAsync(
        int idPersonal, SolicitudDePagoDePersonal solicitud, bool delPos, CancellationToken ct)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var nombre = await db.Personal
            .Where(p => p.Id == idPersonal)
            .Select(p => p.Nombre)
            .FirstOrDefaultAsync(ct)
            ?? throw SinPersonal(idPersonal);

        if (delPos)
        {
            ExigirSoloCajonSinDescuento(solicitud);
        }

        // Pagar de la tesorería es de Admin, igual que el alta administrativa de pagos
        // (GestionDeCatalogo): el Supervisor de GestionDeCuentaDePersonal paga del cajón o descuenta de la cuenta
        // corriente. Se decide con el origen pedido y antes de cualquier 400 que dependa del resto del cuerpo.
        if (solicitud.OrigenFondos == OrigenFondosPago.Tesoreria && contexto.Rol != RolConocido.Admin)
        {
            throw ErrorDominio.Prohibido("Pagar de la tesorería requiere un administrador.");
        }

        var clave = HuellaDePagoDeAdministracion.LeerClave(solicitud.ClaveDeIdempotencia);

        // Desde el POS la fecha no la decide el cajero: es el día de hoy en la zona del punto de venta, y una fecha
        // distinta se rechaza al preparar el pago.
        if (!delPos && (solicitud.Fecha is not { } fechaPedida || fechaPedida == default))
        {
            throw new ErrorDominio("fecha_requerida", "La fecha del pago es obligatoria.", 400);
        }

        var plan = ReglaDePagoDePersonal.Planificar(
            solicitud.DescuentoDeCuentaCorriente,
            solicitud.Lineas?.Select(l => l is null ? null : new LineaDePagoDePersonal(l.IdMedioPago, l.Importe, l.Referencia)).ToList(),
            solicitud.OrigenFondos,
            solicitud.Detalle);
        ReglaDePagoDePersonal.ExigirUbicacion(plan, solicitud.IdEmpresa, solicitud.IdPuntoVenta);

        Idempotencia? idempotencia = null;
        if (clave is { } claveDelPedido)
        {
            idempotencia = new Idempotencia(
                claveDelPedido, HuellaDePagoDePersonal.Calcular(idPersonal, delPos, solicitud, plan));
            var existente = await LeerAsientoDeLaClaveAsync(idTenant, claveDelPedido, ct);
            if (existente is not null)
            {
                return await RepetirAsync(existente, idPersonal, idempotencia.Huella, ct);
            }
        }

        try
        {
            var entorno = await servicioDePagos.PrepararPagosDeSueldoAsync(
                plan.OrigenFondos, solicitud.IdEmpresa, solicitud.IdPuntoVenta, solicitud.Fecha, exigirHoy: delPos,
                plan.Lineas.Select(l => l.IdMedioPago).ToList(), ct);

            var idEmpleado = contexto.UsuarioId;
            var momento = reloj.Ahora;

            var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
            return new PagoDePersonalRegistrado(await estrategia.ExecuteAsync(async () =>
                await EjecutarAsync(idTenant, idPersonal, nombre, plan, entorno, idempotencia, idEmpleado, momento, ct)));
        }
        catch (Exception ex) when (idempotencia is not null && (ex is ErrorDominio || ex is DbException { SqlState: "23505" }))
        {
            // El perdedor de una carrera: lo rechazó un chequeo, previo a su transacción o dentro de ella, o el índice de la
            // clave. Sin asiento con esa clave sale el error original.
            db.ChangeTracker.Clear();
            var ganador = await LeerAsientoDeLaClaveAsync(idTenant, idempotencia.Clave, ct);
            if (ganador is null)
            {
                throw;
            }

            return await RepetirAsync(ganador, idPersonal, idempotencia.Huella, ct);
        }
    }

    private sealed record Idempotencia(Guid Clave, string Huella);

    private async Task<MovimientoPersonal?> LeerAsientoDeLaClaveAsync(int idTenant, Guid clave, CancellationToken ct) =>
        await db.MovimientosPersonal.AsNoTracking()
            .FirstOrDefaultAsync(m => m.IdTenant == idTenant && m.ClaveDeIdempotencia == clave, ct);

    /// <summary>La respuesta de un pago ya registrado con esa clave, con sus líneas como están AHORA, sin escribir nada. 409 si
    /// el pago se anuló (no se vuelve a pagar), si la huella no es la de esta solicitud o si el asiento ya no está en el libro
    /// de este empleado porque se reasignó.</summary>
    private async Task<PagoDePersonalRegistrado> RepetirAsync(
        MovimientoPersonal asiento, int idPersonal, string huella, CancellationToken ct)
    {
        if (await db.MovimientosPersonal.AnyAsync(m => m.IdMovimientoAnulado == asiento.Id, ct))
        {
            throw ClaveReutilizada(
                "Esa clave de idempotencia pertenece a un pago anulado. Generá una clave nueva para registrar otro.");
        }

        if (!string.Equals(asiento.HuellaDeSolicitud, huella, StringComparison.Ordinal))
        {
            throw ClaveReutilizada("Esa clave de idempotencia ya se usó con otra solicitud.");
        }

        if (asiento.IdPersonal != idPersonal)
        {
            throw ClaveReutilizada("Esa clave de idempotencia pertenece a un pago que se reasignó a otro empleado.");
        }

        var desgloses = await LectorDeDesgloseDePagos.LeerAsync(db, [asiento.Id], ct);

        return new PagoDePersonalRegistrado(new MovimientoDePersonal(
            asiento.Id, asiento.Fecha, asiento.Tipo, asiento.Horas, asiento.ValorHora, asiento.Importe, asiento.SaldoResultante,
            asiento.Detalle, asiento.CreatedAt, desgloses[asiento.Id]))
        {
            Repetido = true
        };
    }

    private static ErrorDominio ClaveReutilizada(string mensaje) =>
        ErrorDominio.Conflicto("clave_de_idempotencia_reutilizada", mensaje);

    private async Task<MovimientoDePersonal> EjecutarAsync(
        int idTenant, int idPersonal, string nombre, PlanDePagoDePersonal plan,
        EntornoDePagoDeSueldo entorno, Idempotencia? idempotencia, int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        var fecha = entorno.FechaDelPago;

        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // Solo el pago de sueldo entra al libro (el pago solo de descuento no tiene origen ni pago). La marca de conciliación es el
        // primer lock (ver GuardaDeConciliacion); el pago de cajón lleva el instante real y el de tesorería, la fecha de negocio.
        if (plan.OrigenFondos is { } origenDelPago)
        {
            var fechaDelPago = origenDelPago == OrigenFondosPago.Tesoreria ? entorno.FechaDeNegocio : momento;
            await GuardaDeConciliacion.ExigirNoConciliadoAsync(db, idTenant, entorno.IdEmpresa, fechaDelPago, ct);
        }

        if (entorno.IdTurnoCaja is { } idTurnoCaja)
        {
            await servicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync(idTurnoCaja, ct);
        }

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var personal = await EscriturasDePersonal.ActualizarSaldoYLeerVinculoAsync(
            conexion, transaccionCruda, idTenant, idPersonal, -plan.Total, ct)
            ?? throw SinPersonal(idPersonal);

        var idCliente = 0;
        var saldoDelCliente = 0m;
        if (plan.DescuentoDeCuentaCorriente is { } descuento)
        {
            // El vínculo se leyó bajo el lock del personal; que el cliente siga vivo y la deuda alcance se deciden
            // sobre lo que devuelve el UPDATE atómico, nunca sobre una lectura previa. Sin fila viva, el pago
            // entero se revierte.
            idCliente = personal.IdCliente ?? throw SinClienteVinculado();
            saldoDelCliente = await EscriturasDeCuentaCorriente.ActualizarSaldoDeClienteVivoAsync(
                conexion, transaccionCruda, idTenant, idCliente, -descuento, ct)
                ?? throw SinClienteVinculado();

            if (saldoDelCliente < 0m)
            {
                throw ErrorDominio.Conflicto(
                    "descuento_supera_la_deuda", "El descuento supera la deuda actual del cliente vinculado.");
            }
        }

        var idMovimiento = await EscriturasDePersonal.InsertarMovimientoAsync(
            conexion, transaccionCruda, idTenant, idPersonal, idEmpleado, fecha, TipoMovimientoPersonal.Pago,
            horas: null, valorHora: null, -plan.Total, personal.Saldo, plan.Detalle, momento, ct,
            idempotencia?.Clave, idempotencia?.Huella);

        if (plan.DescuentoDeCuentaCorriente is { } descuentoPagado)
        {
            await EscriturasDeCuentaCorriente.InsertarDescuentoDePersonalAsync(
                conexion, transaccionCruda, idTenant, idCliente, momento, entorno.IdPuntoVenta!.Value, idEmpleado,
                idMovimiento, -descuentoPagado, saldoDelCliente, $"Descuento por pago de personal: {nombre}", ct);
        }

        var lineas = new List<LineaDeDesglose>();
        if (plan.OrigenFondos is { } origenFondos)
        {
            var persistido = await servicioDePagos.PersistirPagoDeSueldoAsync(
                idTenant, entorno, origenFondos, nombre, idMovimiento, plan.Lineas, idEmpleado, momento, ct);

            lineas.AddRange(persistido.Items.Select(item => new LineaDeDesglose(
                persistido.Pago.Id, item.Id, item.IdMedioPago, entorno.NombresDeMedios.GetValueOrDefault(item.IdMedioPago),
                item.Importe, persistido.Pago.OrigenFondos, item.Referencia)));
        }

        await transaccion.CommitAsync(ct);

        return new MovimientoDePersonal(
            idMovimiento, fecha, TipoMovimientoPersonal.Pago, Horas: null, ValorHora: null, -plan.Total, personal.Saldo,
            plan.Detalle, momento, new DesgloseDePago(plan.DescuentoDeCuentaCorriente, lineas));
    }

    private static void ExigirSoloCajonSinDescuento(SolicitudDePagoDePersonal solicitud)
    {
        if (solicitud.OrigenFondos != OrigenFondosPago.CajaTurno)
        {
            throw ErrorDominio.Prohibido("Desde el POS solo se paga al personal del cajón del turno.");
        }

        if (solicitud.DescuentoDeCuentaCorriente is not null)
        {
            throw ErrorDominio.Prohibido("Descontar la cuenta corriente del personal no se hace desde el POS.");
        }
    }

    /// <summary>Un cliente dado de baja se trata como sin vincular.</summary>
    private static ErrorDominio SinClienteVinculado() =>
        ErrorDominio.Conflicto(
            "personal_sin_cliente_vinculado",
            "El personal no tiene un cliente vinculado para descontar de su cuenta corriente.");

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();

        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    private static ErrorDominio SinPersonal(int id) =>
        ErrorDominio.NoEncontrado($"No existe el personal {id}.");

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            ?? throw new InvalidOperationException(
                "ServicioDePagoDePersonal requiere un actor de tenant; las políticas de este servicio no admiten plataforma.");
}
