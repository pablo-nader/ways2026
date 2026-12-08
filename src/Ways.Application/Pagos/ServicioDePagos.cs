using System.Data;
using System.Data.Common;
using System.Linq.Expressions;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Caja;
using Ways.Application.Compras;
using Ways.Application.CuentaCorriente;
using Ways.Application.Parametros;
using Ways.Application.Plantel;
using Ways.Domain.Auditoria;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Compras;
using Ways.Domain.Pagos;
using Ways.Domain.Organizacion;
using Ways.Domain.Plantel;
using Ways.Domain.Proveedores;

namespace Ways.Application.Pagos;

/// <summary>
/// Captura de pagos contra un turno abierto (design: Table Shapes — write path C; tasks.md
/// Slice 3). Reutiliza <see cref="ServicioDeTurnos.ResolverTurnoAbiertoAsync"/> (tasks.md,
/// Orchestrator Decision 3) en vez de escribir su propia consulta de turno abierto — mismo
/// criterio que <c>ServicioDeVentas.EmitirAsync</c> (Slice 5).
///
/// stage-8-compras-transferencias-inventario, Slice 4 (design decisión 7): cuando la solicitud
/// trae <c>idComprobanteCompra</c>, un <c>SELECT ... FOR UPDATE</c> crudo (E3-S1b: exclusivo, el tope de la aplicación se calcula bajo él) sobre el header de la
/// compra — DESPUÉS del lock de turno existente — cierra el TOCTOU contra una anulación
/// concurrente de la misma compra (el mismo statement crudo/sibling raw SQL que
/// <c>ServicioDeCompras</c>, ver su doc-comment de clase).
/// </summary>
public partial class ServicioDePagos(
    IWaysDbContext db, ServicioDeTurnos servicioDeTurnos, ServicioDeParametros servicioDeParametros,
    IRelojDelSistema reloj, IContextoDeUsuario contexto, LectorDeMovimientosDelTurno lectorDeMovimientos,
    ServicioDeAuditoria auditoria, ServicioDeAplicacionesDeNotasDeCredito notasDeCredito)
{
    /// <summary>Alta del POS con líneas por medio: el importe del pago es la suma de las líneas y el medio
    /// de compatibilidad es el de la primera. Resuelve el punto de venta (404 ADR-8) antes que el turno abierto (spec: Pago
    /// Requires An Open Turno) — mismo orden que <c>ServicioDeVentas.EmitirAsync</c> (design decisión 11): un punto de venta
    /// apócrifo tiene que dar 404, nunca el 409 de "sin turno abierto" de un punto de venta que ni siquiera existe. Cada medio
    /// se valida como en el alta administrativa.</summary>
    public async Task<PagoRegistrado> RegistrarAsync(ComandoDePago solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var plan = ReglaDeLineasDePago.Planificar(solicitud.Lineas);
        ExigirConceptoValido(solicitud.Concepto);
        // spec: pagos / A Comprobante Compra Link Requires Categoria Proveedor — "rejected
        // before reaching the database": chequeo de dominio puro, ANTES de cualquier consulta.
        ExigirCategoriaCoherenteConLaCompra(solicitud.Categoria, solicitud.IdComprobanteCompra is not null);

        var puntoVenta = await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        var turno = await servicioDeTurnos.ResolverTurnoAbiertoAsync(solicitud.IdPuntoVenta, ct);

        await ExigirMediosDeLasLineasValidosAsync(plan.Lineas.Select(l => l.IdMedioPago), ct);

        // judgment-day PR3 follow-up: sin compra ligada, id_proveedor es un input crudo que
        // ActualizarSaldoProveedorAsync solo descubre inválido con un InvalidOperationException
        // (500) — mismo criterio 404 que ResolverProveedorAsync de ServicioDeCompras, ANTES de
        // abrir la transacción de escritura. Con compra ligada, ExigirCompraLigableAsync (abajo,
        // ya bajo lock) deriva/valida el proveedor contra la compra — ese YA es un proveedor
        // existente (viene de la fila de comprobantes_compra), así que este chequeo solo aplica
        // cuando NO hay compra.
        if (solicitud.IdComprobanteCompra is null && solicitud.IdProveedor is { } idProveedorSolicitado)
        {
            await ResolverProveedorAsync(idProveedorSolicitado, ct);
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        var insertado = await estrategia.ExecuteAsync(async () =>
            await InsertarPagoAsync(
                idTenant, puntoVenta.IdEmpresa, turno.Id, solicitud, plan, idEmpleado, momento, ct));

        return Proyectar(insertado.Pago, plan.IdMedioPagoDeCompatibilidad);
    }

    /// <summary>stage-gastos-admin-retroactivos (PR3), owner's use case 2: alta administrativa de
    /// un pago SIN turno, pagado directo de la tesorería de la empresa — puede llevar una
    /// <see cref="ComandoDePagoDeAdministracion.Fecha"/> retroactiva. A diferencia de <see
    /// cref="RegistrarAsync(ComandoDePago, CancellationToken)"/> (que resuelve el punto de venta y DESPUÉS el turno abierto), acá no
    /// hay ningún turno que resolver: el orden de validación es empresa (404 ADR-8) → punto de
    /// venta opcional (404 si no existe, 400 si es de otra empresa) → medio de pago (excluye
    /// cuenta corriente, mismo criterio que el POS) → fecha (nunca futura, resuelta en la zona
    /// horaria de la empresa/punto de venta) — recién ahí se abre la transacción de
    /// escritura. Cada medio DISTINTO se valida en orden ascendente de id.
    ///
    /// Idempotencia (solo con <see cref="ComandoDePagoDeAdministracion.ClaveDeIdempotencia"/>; sin ella nada cambia). Precedencia:
    /// 1) la clave es un GUID (400); 2) la forma de la solicitud (líneas, concepto, categoría, punto de venta y aplicaciones, sin
    /// base de datos); 3) se busca el pago de esa clave: si existe se responde ahí mismo —el mismo pago con
    /// <see cref="PagoRegistrado.Repetido"/>, o 409 <c>clave_de_idempotencia_reutilizada</c> si se eliminó o la huella es otra— sin
    /// escribir nada y sin que vuelvan a regir los chequeos de estado (referencias, saldos, fecha, conciliación); 4) si no existe,
    /// el alta de siempre. El árbitro de dos pedidos simultáneos con la misma clave es el índice único <c>ux_pagos_clave</c>: el que
    /// pierde recibe 23505 al insertar el pago, antes de que se calculen los topes de sus aplicaciones, o un
    /// <see cref="ErrorDominio"/> de un chequeo de su transacción previo a ese INSERT (conciliación, compra anulada). En los dos
    /// casos, con la transacción ya deshecha, vuelve a buscar la clave: si el pago está responde igual que en 3 y si no propaga el
    /// error original. Los chequeos anteriores a la transacción no repiten la búsqueda. Un intento que falla no deja la clave
    /// tomada.</summary>
    public async Task<PagoRegistrado> RegistrarDeAdministracionAsync(
        ComandoDePagoDeAdministracion solicitud, CancellationToken ct = default)
    {
        var clave = HuellaDePagoDeAdministracion.LeerClave(solicitud.ClaveDeIdempotencia);
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var plan = ReglaDeLineasDePago.Planificar(solicitud.Lineas);
        ExigirConceptoValido(solicitud.Concepto);
        ExigirCategoriaCoherenteConLaCompra(solicitud.Categoria, solicitud.IdComprobanteCompra is not null);
        ExigirPuntoVentaParaElPagoAProveedor(solicitud.Categoria, solicitud.IdPuntoVenta);
        var aplicaciones = ExigirAplicacionesDelAlta(solicitud);

        Idempotencia? idempotencia = null;
        if (clave is { } claveDelPedido)
        {
            idempotencia = new Idempotencia(claveDelPedido, HuellaDePagoDeAdministracion.Calcular(solicitud, plan, aplicaciones));
            var existente = await LeerPagoDeLaClaveAsync(idTenant, claveDelPedido, ct);
            if (existente is not null)
            {
                return await RepetirPagoAsync(existente, idempotencia.Huella, ct);
            }
        }

        // judgment-day PR3 follow-up: mismo guard 404 que RegistrarAsync arriba — ver ese
        // doc-comment para el análisis completo.
        if (solicitud.IdComprobanteCompra is null && solicitud.IdProveedor is { } idProveedorSolicitado)
        {
            await ResolverProveedorAsync(idProveedorSolicitado, ct);
        }

        await ExigirComprasExistentesAsync(aplicaciones.Select(a => a.IdComprobanteCompra), ct);

        var empresa = await ResolverEmpresaAsync(solicitud.IdEmpresa, ct);
        if (solicitud.IdPuntoVenta is { } idPuntoVenta)
        {
            await ExigirPuntoVentaDeLaEmpresaAsync(idPuntoVenta, empresa.Id, ct);
        }

        await ExigirMediosDeLasLineasValidosAsync(plan.Lineas.Select(l => l.IdMedioPago), ct);

        var zona = await ResolverZonaAsync(empresa.Id, solicitud.IdPuntoVenta, ct);
        ExigirFechaNoFutura(solicitud.Fecha, momento, zona);
        var fechaDeNegocio = FechaDeNegocioAInstante(solicitud.Fecha, zona, momento);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        try
        {
            var pago = await estrategia.ExecuteAsync(async () =>
                await InsertarPagoDeAdministracionAsync(
                    idTenant, empresa.Id, fechaDeNegocio, solicitud, plan, aplicaciones, idempotencia, idEmpleado, momento, ct));

            return Proyectar(pago, plan.IdMedioPagoDeCompatibilidad);
        }
        catch (Exception ex) when (idempotencia is not null
            && (ex is ErrorDominio || ex is DbUpdateException choque && EsChoqueDelInsertDelPago(choque)))
        {
            db.ChangeTracker.Clear();
            var ganador = await LeerPagoDeLaClaveAsync(idTenant, idempotencia.Clave, ct);
            if (ganador is null)
            {
                throw;
            }

            return await RepetirPagoAsync(ganador, idempotencia.Huella, ct);
        }
    }

    /// <summary>dto-contract-honesty: las aplicaciones del alta se usan o se rechazan. Una lista vacía equivale a ninguna; con
    /// aplicaciones, el pago tiene que ser de categoría proveedor con un proveedor explícito (<c>400
    /// aplicaciones_requieren_proveedor</c>), no puede traer además <c>idComprobanteCompra</c> (<c>400
    /// aplicaciones_con_compra_ligada</c>: esa compra ya recibe la aplicación del pago) y cada entrada cumple las reglas de
    /// <c>POST /api/pagos/{id}/aplicaciones</c> (de 1 a 20, sin repetidas, importes positivos de hasta dos decimales). A
    /// diferencia de ese endpoint, el alta admite aplicar de más que el saldo de una compra dentro de la tolerancia de redondeo:
    /// se aplica hasta el saldo y el resto se absorbe como redondeo del lado del pago (igual que
    /// <c>PUT /api/pagos/{id}/aplicaciones/{idAplicacion}</c>). La tolerancia es por pago: lo absorbido en todas las compras del
    /// pedido, sumado, no puede superarla; pasada la tolerancia es <c>409 aplicacion_excede_saldo</c>.</summary>
    private static IReadOnlyList<AplicacionSolicitada> ExigirAplicacionesDelAlta(ComandoDePagoDeAdministracion solicitud)
    {
        if (solicitud.Aplicaciones is null || solicitud.Aplicaciones.Count == 0)
        {
            return [];
        }

        if (solicitud.Categoria != CategoriaPago.Proveedor || solicitud.IdProveedor is null)
        {
            throw new ErrorDominio(
                "aplicaciones_requieren_proveedor",
                "Solo un pago de categoría proveedor, con proveedor, se aplica a compras al darlo de alta.", 400);
        }

        if (solicitud.IdComprobanteCompra is not null)
        {
            throw new ErrorDominio(
                "aplicaciones_con_compra_ligada",
                "Un pago ligado a una compra ya se aplica a ella: indicá la compra o las aplicaciones, no las dos.", 400);
        }

        var pedidas = ExigirAplicacionesSolicitadas(new SolicitudDeAplicarPago(solicitud.Aplicaciones));
        ExigirImportesDeAplicacionValidos(pedidas);
        return pedidas;
    }

    /// <summary>Paga una compra confirmada en UNA transacción: crea el pago administrativo (categoría
    /// proveedor, origen tesorería, punto de venta y proveedor de la compra, fecha de negocio del
    /// pedido) y, por el mismo camino de escritura del alta administrativa, el movimiento
    /// <c>pago</c> de cuenta corriente imputado a la compra y el egreso de tesorería. El importe no
    /// puede superar el saldo pendiente de ESA compra.
    ///
    /// Forma (b) de ef-retry-safe-writes: <see cref="FabricaDeEstrategiaSinReintento"/>, porque el
    /// pago no tiene clave de idempotencia y un reintento sobre un commit ambiguo pagaría dos veces.
    ///
    /// Orden de locks: 1) header de la compra <c>FOR UPDATE</c> (lock y lectura en una sola
    /// sentencia, sin entidad: es la ÚNICA lectura del total y del estado) → 2) pagado de la compra,
    /// leído después del lock → 3) fila del pago (insert, sin lock) y su aplicación (insert, tope = saldo de la
    /// compra según sus aplicaciones vivas) → 4) fila del proveedor
    /// (<c>UPDATE saldo</c>, último lock de fila) → 5) advisory de tesorería de la empresa, ÚLTIMO.
    /// Es el mismo orden que el alta administrativa (<see cref="InsertarPagoDeAdministracionAsync"/>).
    /// Sin ciclo: la anulación toma el header exclusivo como primer lock; la confirmación lo toma
    /// exclusivo después del lock de membresía de familias compartido, que este método no pide; y los
    /// demás escritores que tocan la compra (alta ligada, vinculación) también la toman <c>FOR UPDATE</c> (E3-S1b),
    /// así que todos se serializan contra el paso 1 y ninguno retiene algo que este método necesite antes de ese
    /// lock.</summary>
    public Task<ResultadoDePagoDeCompra> PagarCompraAsync(
        int idComprobanteCompra, SolicitudDePagoDeCompra solicitud, CancellationToken ct = default) =>
        ConImporteDeUnSoloMedioAsync(
            solicitud.Importe, () => PagarCompraAsync(idComprobanteCompra, ComandoDePagoDeCompra.Desde(solicitud), ct));

    /// <summary>Paga una compra con líneas por medio: el saldo pendiente se compara contra la SUMA de las líneas.</summary>
    public async Task<ResultadoDePagoDeCompra> PagarCompraAsync(
        int idComprobanteCompra, ComandoDePagoDeCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var plan = ReglaDeLineasDePago.Planificar(solicitud.Lineas);
        var concepto = string.IsNullOrWhiteSpace(solicitud.Concepto) ? null : solicitud.Concepto.Trim();

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarPagoDeCompraAsync(idTenant, idComprobanteCompra, solicitud, plan, concepto, idEmpleado, momento, ct));
    }

    private async Task<ResultadoDePagoDeCompra> EjecutarPagoDeCompraAsync(
        int idTenant, int idComprobanteCompra, ComandoDePagoDeCompra solicitud, PlanDeLineasDePago plan, string? concepto,
        int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // La marca de conciliación es el primer lock y su clave es la empresa, que sale del punto de venta de la compra: se pre-lee
        // sin lock y se verifica de nuevo contra el punto de venta leído bajo el lock de la compra.
        var idEmpresaPreLeida = await (
            from c in db.ComprobantesCompra
            join pv in db.PuntosVenta on c.IdPuntoVenta equals pv.Id
            where c.Id == idComprobanteCompra
            select (int?)pv.IdEmpresa).FirstOrDefaultAsync(ct);
        if (idEmpresaPreLeida is { } idEmpresaAProteger)
        {
            await GuardaDeConciliacion.TomarCompartidoAsync(db, idTenant, idEmpresaAProteger, ct);
        }

        var compra = await BloquearCompraAsync(idComprobanteCompra, idTenant, ct);

        var pagado = (await LectorDePagadoPorCompra.LeerAsync(db, [idComprobanteCompra], ct))
            .GetValueOrDefault(idComprobanteCompra, 0m);
        var saldoPendiente = ReglaDePagoDeCompra.SaldoPendiente(EstadoCompra.Confirmada, compra.Total, pagado);
        ReglaDePagoDeCompra.ExigirPagoValido(plan.Total, saldoPendiente);

        var puntoVenta = await ResolverPuntoVentaAsync(compra.IdPuntoVenta, ct);
        if (puntoVenta.IdEmpresa != idEmpresaPreLeida)
        {
            throw PagoCambioConcurrente();
        }

        await ExigirMediosDeLasLineasValidosAsync(plan.Lineas.Select(l => l.IdMedioPago), ct);

        var zona = await ResolverZonaAsync(puntoVenta.IdEmpresa, puntoVenta.Id, ct);
        ExigirFechaNoFutura(solicitud.Fecha, momento, zona);
        var fechaDeNegocio = FechaDeNegocioAInstante(solicitud.Fecha, zona, momento);
        await GuardaDeConciliacion.ExigirNoConciliadoAsync(db, idTenant, puntoVenta.IdEmpresa, fechaDeNegocio, ct);

        concepto ??= await ConceptoPorDefectoDelPagoAsync(idComprobanteCompra, ct);

        var pago = await PersistirPagoDeAdministracionAsync(
            idTenant, puntoVenta.IdEmpresa, fechaDeNegocio,
            new ComandoDePagoDeAdministracion(
                solicitud.Fecha, puntoVenta.IdEmpresa, puntoVenta.Id, CategoriaPago.Proveedor, compra.IdProveedor,
                IdArea: null, concepto, Detalle: null, plan.Lineas, NumeroFactura: null, idComprobanteCompra),
            plan, compra.IdProveedor, compra, idEmpleado, momento, ct);

        await transaccion.CommitAsync(ct);

        return new ResultadoDePagoDeCompra(
            Proyectar(pago, plan.IdMedioPagoDeCompatibilidad), pagado + plan.Total, saldoPendiente - plan.Total);
    }

    private async Task<string> ConceptoPorDefectoDelPagoAsync(int idComprobanteCompra, CancellationToken ct)
    {
        var datos = await db.ComprobantesCompra
            .Where(c => c.Id == idComprobanteCompra)
            .Select(c => new
            {
                c.NumeroExterno,
                NombreDelTipo = db.TiposComprobante
                    .Where(t => t.Id == c.IdTipoComprobante).Select(t => t.Nombre).FirstOrDefault()
            })
            .FirstAsync(ct);

        return ReglaDePagoDeCompra.ConceptoPorDefecto(datos.NombreDelTipo, datos.NumeroExterno, idComprobanteCompra);
    }

    /// <summary>stage-gasto-a-compra (PR4), owner requirement: cualquier pago (POS o admin) se
    /// puede ligar a una compra DESPUÉS de creado — a diferencia de
    /// <see cref="ComandoDePago.IdComprobanteCompra"/>/<see
    /// cref="ComandoDePagoDeAdministracion.IdComprobanteCompra"/>, que solo aplican en el alta.
    ///
    /// Orden de locks de la transacción (single-read-under-lock + deadlock-safe ordering):
    /// 1) compra <c>FOR UPDATE</c> (E3-S1b; mismo statement/orden relativo que <see
    ///    cref="ExigirCompraLigableAsync"/> en el alta: PRIMER lock, así que un alta concurrente
    ///    con <c>idComprobanteCompra</c> y esta vinculación nunca se ordenan al revés; exclusivo porque el tope de
    ///    la aplicación se calcula contra las aplicaciones vivas de la compra) →
    /// 2) pago <c>FOR UPDATE</c> (lock-only, mismo patrón que <c>ServicioDeOrganizacion.
    ///    TomarLockDePuntoVentaAsync</c> — la ÚNICA lectura EF de la fila nace DESPUÉS, bajo este
    ///    lock) → 3) fila de proveedor/movimiento de CC (adentro de <see
    ///    cref="EscribirPagoAProveedorAsync"/>/<see
    ///    cref="EscriturasDeCuentaCorrienteProveedor.ImputarMovimientoDePagoAsync"/>, ÚLTIMO lock,
    ///    mismo criterio "el ledger de proveedor es el último lock de fila" que el resto de esta
    ///    clase). La aplicación (origen <c>aplicacion</c>) se inserta después del 3, justo antes del commit: no toma locks de fila.
    ///
    /// Análisis de ciclo: la anulación de compra (<c>ServicioDeCompras.MarcarAnuladaAsync</c>) toma
    /// el header EXCLUSIVO como su ÚNICO y primer lock — nunca toca <c>pagos</c> ni el ledger de
    /// proveedor, así que no puede formar un ciclo con el orden 1→2→3 de acá (se serializa contra
    /// el paso 1, nunca espera detrás del 2 o el 3). La confirmación de compra
    /// (<c>ServicioDeCompras.ConfirmarAsync</c>) tampoco toca <c>pagos</c>: su único lock
    /// compartido con esta transacción es el propio header de la compra (paso 1 acá; allá viene
    /// justo después del lock de membresía de familias, que esta transacción no toma) — mismo
    /// orden relativo entre los locks que comparten, sin ciclo. El cierre de turno
    /// (<c>ServicioDeTurnos</c>) no lockea ni compras ni pagos existentes (solo el turno mismo y,
    /// al insertar, filas nuevas de tesorería/CC) — no comparte ningún recurso con este método,
    /// así que tampoco puede ciclar. Los caminos de alta de pago (<see cref="InsertarPagoAsync"/>/
    /// <see cref="InsertarPagoDeAdministracionAsync"/>) toman compra (paso 1, mismo orden) y DESPUÉS
    /// insertan una fila NUEVA de <c>pagos</c> (sin lock: es un insert) — nunca lockean una fila de
    /// <c>pagos</c> EXISTENTE, así que no compiten con el paso 2 de acá.</summary>
    public async Task<PagoRegistrado> VincularCompraAsync(
        int idPago, SolicitudDeVincularCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        var pago = await estrategia.ExecuteAsync(async () =>
            await EjecutarVincularCompraAsync(idTenant, idPago, solicitud.IdComprobanteCompra, idEmpleado, momento, ct));

        return Proyectar(pago, await MedioDeCompatibilidadAsync(pago.Id, ct));
    }

    /// <summary>Ver el doc-comment de <see cref="VincularCompraAsync"/> para el orden de locks y el
    /// análisis de ciclo completos.</summary>
    private async Task<Pago> EjecutarVincularCompraAsync(
        int idTenant, int idPago, int idComprobanteCompra, int idEmpleado, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // Paso 1 — compra FOR UPDATE, PRIMER lock (mismo statement que ExigirCompraLigableAsync).
        var compra = await BloquearCompraAsync(idComprobanteCompra, idTenant, ct);
        var idProveedorDeLaCompra = compra.IdProveedor;
        var idPuntoVentaDeLaCompra = compra.IdPuntoVenta;

        // Paso 2 — pago FOR UPDATE (lock-only), y la ÚNICA lectura EF de la fila, DESPUÉS del
        // lock (single-read-under-lock).
        await TomarLockDePagoAsync(idPago, idTenant, ct);
        var pago = await db.Pagos.FirstAsync(g => g.Id == idPago, ct);
        ExigirPagoSinPagoDePersonal(pago.IdMovimientoPersonal);

        if (pago.IdComprobanteCompra is not null)
        {
            throw new ErrorDominio(
                "gasto_ya_vinculado", "El gasto ya está vinculado a una compra.", 409);
        }

        await ExigirCompraDeLaEmpresaAsync(compra, pago.IdEmpresa, ct);

        // E3-S3: vincular es aplicar min(disponible, saldo) a esa compra; sin disponible no hay nada que aplicar.
        var aplicadoDelPago = (await LectorDeDisponiblePorPago.LeerAplicadoAsync(db, [pago.Id], ct))
            .GetValueOrDefault(pago.Id, 0m);
        var redondeoDelPago = (await LectorDeDisponiblePorPago.LeerRedondeoAsync(db, [pago.Id], ct))
            .GetValueOrDefault(pago.Id, 0m);
        var disponibleDelPago = LectorDeDisponiblePorPago.Disponible(pago.Importe, aplicadoDelPago, redondeoDelPago);
        if (disponibleDelPago <= 0m)
        {
            throw new ErrorDominio("pago_sin_disponible", "El pago no tiene importe disponible para aplicar.", 409);
        }

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        if (pago.Categoria == CategoriaPago.Proveedor && pago.IdProveedor is { } idProveedorDelPago)
        {
            // El pago YA tiene proveedor: solo se admite si coincide con el de la compra —
            // reusa el mismo código que ExigirCompraLigableAsync para el mismo caso en el alta.
            if (idProveedorDelPago != idProveedorDeLaCompra)
            {
                throw new ErrorDominio(
                    "proveedor_no_coincide_con_la_compra",
                    "El proveedor indicado no coincide con el proveedor de la compra.", 400);
            }

            // El pago ya se escribió al crear el pago (saldo ya descontado) — solo se imputa
            // la compra en el movimiento existente, el saldo NO cambia.
            pago.IdComprobanteCompra = idComprobanteCompra;
            pago.UpdatedAt = momento;
            await db.SaveChangesAsync(ct);

            await EscriturasDeCuentaCorrienteProveedor.ImputarMovimientoDePagoAsync(
                conexion, transaccionCruda, idTenant, pago.Id, idComprobanteCompra, ct);
        }
        else
        {
            // Conversión: el pago (categoría distinta de Proveedor, o Proveedor sin proveedor
            // asignado) nunca escribió un Pago al crearse — se convierte y se escribe AHORA, con
            // el importe reduciendo el saldo del proveedor por primera vez.
            pago.Categoria = CategoriaPago.Proveedor;
            pago.IdProveedor = idProveedorDeLaCompra;
            pago.IdComprobanteCompra = idComprobanteCompra;
            pago.UpdatedAt = momento;
            await db.SaveChangesAsync(ct);

            // El ledger de CC exige un punto de venta (ValidarFormaPorTipo): un pago admin sin
            // punto de venta propio usa el de la compra (las compras siempre tienen uno) — nunca
            // al revés, el punto de venta DEL PAGO manda cuando existe (es el que realmente pagó).
            var idPuntoVentaDelPago = pago.IdPuntoVenta ?? idPuntoVentaDeLaCompra;

            await EscribirPagoAProveedorAsync(
                idTenant, idProveedorDeLaCompra, idPuntoVentaDelPago, pago.Importe, pago, idEmpleado, momento, ct);
        }

        await AplicarPagoALaCompraAsync(
            idTenant, pago, idComprobanteCompra, compra, OrigenAplicacionPago.Aplicacion, idEmpleado, momento, ct,
            disponibleDelPago);

        await transaccion.CommitAsync(ct);

        return pago;
    }

    /// <summary>Lock del header de la compra, mismos códigos 404/409 que
    /// <see cref="ExigirCompraLigableAsync"/> (compra no encontrada/anulada/no confirmada), y la ÚNICA
    /// lectura de la fila: expone <c>id_punto_venta</c> para el fallback de PV y la resolución de
    /// empresa, y el total para el saldo pendiente. Siempre <c>FOR UPDATE</c> (E3-S1b): todo escritor que liga un
    /// pago a la compra calcula el tope de su aplicación contra lo ya aplicado, y dos de ellos concurrentes tienen que
    /// verse el uno al otro: con <c>FOR SHARE</c> los dos leerían el mismo saldo. La edición de un pago ya vinculado
    /// pasa <paramref name="exigirConfirmada"/> en falso: editar un pago cuya compra se anuló sigue siendo válido (sus
    /// aplicaciones ya se liberaron) y el llamador lee <see cref="CompraBloqueada.Confirmada"/>.</summary>
    private async Task<CompraBloqueada> BloquearCompraAsync(
        int idComprobanteCompra, int idTenant, CancellationToken ct, bool exigirConfirmada = true)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccionCruda;
        comando.CommandText =
            "SELECT c.estado::text, c.id_proveedor, c.id_punto_venta, c.total, t.signo FROM comprobantes_compra c " +
            "JOIN tipos_comprobante t ON t.id_tipo_comprobante = c.id_tipo_comprobante " +
            "WHERE c.id_comprobante_compra = $1 AND c.id_tenant = $2 FOR UPDATE OF c";
        ParametrosDeComando.Agregar(comando, idComprobanteCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {idComprobanteCompra}.");
        }

        var estado = lector.GetString(0);
        var idProveedor = lector.GetInt32(1);
        var idPuntoVenta = lector.GetInt32(2);
        var total = lector.GetDecimal(3);

        // Una nota de crédito es un crédito, no una deuda: no se paga, no recibe aplicaciones ni redondeo.
        if (ReglaDeNotaDeCredito.EsNotaDeCredito(lector.GetInt16(4)))
        {
            throw new ErrorDominio(
                "compra_es_nota_de_credito", "La compra es una nota de crédito: no admite pagos ni aplicaciones.", 400);
        }

        if (exigirConfirmada)
        {
            if (estado == "anulada")
            {
                throw new ErrorDominio("compra_anulada", "La compra ligada está anulada.", 409);
            }

            if (estado != "confirmada")
            {
                throw new ErrorDominio(
                    "compra_no_confirmada", "La compra ligada todavía no está confirmada.", 409);
            }
        }

        return new CompraBloqueada(idProveedor, idPuntoVenta, total, estado == "confirmada");
    }

    /// <summary>Datos de la compra leídos en la misma sentencia que su lock (única lectura del total).</summary>
    private sealed record CompraBloqueada(int IdProveedor, int IdPuntoVenta, decimal Total, bool Confirmada);

    /// <summary>Lock-only, mismo patrón que <c>ServicioDeOrganizacion.TomarLockDePuntoVentaAsync</c>
    /// (<c>SELECT 1 ... FOR UPDATE</c>): nunca materializa una entidad — la ÚNICA lectura EF de la
    /// fila nace DESPUÉS, en <see cref="EjecutarVincularCompraAsync"/> (single-read-under-lock). Filtra
    /// <c>deleted_at IS NULL</c> igual que el filtro global de EF: un pago dado de baja es 404.</summary>
    private async Task TomarLockDePagoAsync(int idPago, int idTenant, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccionCruda;
        comando.CommandText = "SELECT 1 FROM pagos WHERE id_pago = $1 AND id_tenant = $2 AND deleted_at IS NULL FOR UPDATE";
        ParametrosDeComando.Agregar(comando, idPago);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            throw ErrorDominio.NoEncontrado($"No existe el gasto {idPago}.");
        }
    }

    // ---- edición y baja -----------------------------------------------------------------------

    /// <summary>update-404-first: un id inexistente (o de otro tenant o dado de baja) responde 404 antes de validar el cuerpo.</summary>
    private async Task ExigirPagoExistenteAsync(int idPago, CancellationToken ct)
    {
        if (!await db.Pagos.AnyAsync(g => g.Id == idPago, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el gasto {idPago}.");
        }
    }

    /// <summary>Edición desde el POS con líneas por medio (reemplaza el conjunto de líneas del pago): solo mientras el turno
    /// del pago siga abierto, decidido bajo el lock del turno (un pago sin turno, o con el turno ya cerrado, es <c>409
    /// gasto_turno_cerrado</c>). Ver <see cref="EjecutarEscrituraAsync"/> para el orden de locks y el análisis de ciclo.</summary>
    public async Task<PagoRegistrado> EditarAsync(
        int idPago, ComandoDeEdicionDePago solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var inmutables = await LeerDatosInmutablesAsync(idPago, ct);
        if (solicitud.OrigenFondos is not null)
        {
            throw new ErrorDominio(
                "origen_solo_administracion", "El origen de los fondos de un pago solo lo cambia la administración.", 400);
        }

        await ExigirPersonalDeLaConversionAsync(solicitud.IdPersonal, ct);
        var plan = ReglaDeLineasDePago.Planificar(solicitud.Lineas);
        ExigirDatosDeLaEdicion(solicitud);

        ExigirPagoSinPagoDePersonal(inmutables.IdMovimientoPersonal);
        if (inmutables.IdTurnoCaja is null)
        {
            throw PagoTurnoCerrado();
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        var pago = await estrategia.ExecuteAsync(async () =>
            await EjecutarEscrituraAsync(
                idTenant, idPago, inmutables, solicitud, plan, ModoDeEscritura.Pos, idEmpleado, momento, ct));

        return Proyectar(pago, plan.IdMedioPagoDeCompatibilidad);
    }

    /// <summary>Edición administrativa de cualquier pago con líneas por medio (reemplaza el conjunto de líneas del pago): con
    /// turno abierto, cerrado (recalcula el arqueo si cambia algo que el arqueo cuenta) o sin turno.</summary>
    public async Task<PagoDeAdministracionListado> EditarDeAdministracionAsync(
        int idPago, ComandoDeEdicionDePago solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var inmutables = await LeerDatosInmutablesAsync(idPago, ct);
        await ExigirPersonalDeLaConversionAsync(solicitud.IdPersonal, ct);
        var plan = ReglaDeLineasDePago.Planificar(solicitud.Lineas);
        ExigirDatosDeLaEdicion(solicitud);

        ExigirPagoSinPagoDePersonal(inmutables.IdMovimientoPersonal);
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
            await EjecutarEscrituraAsync(
                idTenant, idPago, inmutables, solicitud, plan, ModoDeEscritura.Administracion, idEmpleado, momento, ct));

        return await ObtenerDeAdministracionAsync(idPago, ct);
    }

    /// <summary>Baja lógica administrativa de cualquier pago: revierte su pago a proveedor y su
    /// egreso de tesorería con ajustes, y recalcula el arqueo si era un pago de caja de un turno
    /// cerrado.</summary>
    public async Task EliminarDeAdministracionAsync(int idPago, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var inmutables = await LeerDatosInmutablesAsync(idPago, ct);
        ExigirPagoSinPagoDePersonal(inmutables.IdMovimientoPersonal);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
            await EjecutarEscrituraAsync(
                idTenant, idPago, inmutables, solicitud: null, plan: null, ModoDeEscritura.Administracion, idEmpleado, momento, ct));
    }

    /// <summary><see cref="LineasDePersonal"/> es la corrección administrativa de las líneas de un pago de personal: lockea el
    /// turno como la administración y exige, bajo el lock del pago, que siga siendo el del mismo asiento.</summary>
    private enum ModoDeEscritura
    {
        Pos,
        Administracion,
        LineasDePersonal
    }

    /// <summary>Columnas que ninguna escritura cambia después del alta, así que se pueden leer
    /// antes de los locks (single-read-under-lock regla 6): el turno es la clave del primer lock.
    /// <c>id_comprobante_compra</c> NO está acá: la vinculación posterior lo cambia.
    /// <c>id_movimiento_personal</c> sí lo está solo como lectura rápida: la conversión de un pago de sueldos común en pago de
    /// personal lo cambia, así que cada escritura lo vuelve a decidir sobre el pago leído bajo su lock.</summary>
    private sealed record DatosInmutablesDePago(
        int? IdTurnoCaja, int IdEmpresa, int? IdMovimientoPersonal);

    private async Task<DatosInmutablesDePago> LeerDatosInmutablesAsync(int idPago, CancellationToken ct) =>
        await db.Pagos
            .Where(g => g.Id == idPago)
            .Select(g => new DatosInmutablesDePago(g.IdTurnoCaja, g.IdEmpresa, g.IdMovimientoPersonal))
            .FirstOrDefaultAsync(ct)
        // ADR-8: mismo 404 para "no existe", "es de otro tenant" y "está dado de baja".
        ?? throw ErrorDominio.NoEncontrado($"No existe el gasto {idPago}.");

    /// <summary>Mismas validaciones de referencias que el alta, pero solo para las referencias NUEVAS
    /// (OD4: una referencia que el pago ya tenía puede estar dada de baja y la edición sigue siendo
    /// válida): medio de pago visible y que no sea cuenta corriente, proveedor visible (404). Se compara
    /// contra el pago leído bajo el lock. El área sigue el criterio del alta: sin pre-chequeo, la FK
    /// compuesta es el respaldo.</summary>
    private async Task ExigirReferenciasNuevasDeLaEdicionAsync(
        Pago pago, ComandoDeEdicionDePago solicitud, PlanDeLineasDePago plan, IReadOnlyList<ItemPago> itemsVivos,
        CancellationToken ct)
    {
        await ExigirMediosNuevosDeLaEdicionAsync(plan, itemsVivos, ct);

        if (solicitud.IdProveedor is { } idProveedor && idProveedor != pago.IdProveedor)
        {
            await ResolverProveedorAsync(idProveedor, ct);
        }
    }

    private async Task ExigirMediosNuevosDeLaEdicionAsync(
        PlanDeLineasDePago plan, IReadOnlyList<ItemPago> itemsVivos, CancellationToken ct)
    {
        var mediosQueYaTenia = itemsVivos.Select(i => i.IdMedioPago).ToHashSet();
        await ExigirMediosDeLasLineasValidosAsync(
            plan.Lineas.Select(l => l.IdMedioPago).Where(id => !mediosQueYaTenia.Contains(id)), ct);
    }

    /// <summary>Un pago que nació de un pago de personal se mueve junto con los libros de ese pago (saldo del
    /// personal, cuenta corriente del cliente, tesorería o cajón): tocarlo por separado los desalinearía. Corregir sus
    /// líneas con el mismo total y anular el pago entero son operaciones propias
    /// (<see cref="EditarLineasDePagoDePersonalAsync"/>, <see cref="AnularPagoDePersonalAsync"/>).</summary>
    private static void ExigirPagoSinPagoDePersonal(int? idMovimientoPersonal)
    {
        if (idMovimientoPersonal is not null)
        {
            throw new ErrorDominio(
                "gasto_de_pago_de_personal",
                "El gasto pertenece a un pago de personal y no se puede modificar por separado.", 409);
        }
    }

    /// <summary>update-404-first: asignar un empleado inexistente (o de otro tenant, o dado de baja) responde 404 antes de
    /// validar el cuerpo. La lectura es solo la respuesta rápida: el <c>UPDATE</c> atómico del saldo bajo el lock decide.</summary>
    private async Task ExigirPersonalDeLaConversionAsync(int? idPersonal, CancellationToken ct)
    {
        if (idPersonal is { } id && !await db.Personal.AnyAsync(p => p.Id == id, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el personal {id}.");
        }
    }

    /// <summary>Validaciones puras del cuerpo de la edición. Con empleado, el pago pasa a ser un pago de personal: tiene que ser de
    /// sueldos, sin proveedor, y su concepto lo genera el servidor, así que el enviado tiene que venir vacío (un campo
    /// aceptado y descartado sería una promesa falsa).</summary>
    private static void ExigirDatosDeLaEdicion(ComandoDeEdicionDePago solicitud)
    {
        if (solicitud.IdPersonal is null)
        {
            ExigirConceptoValido(solicitud.Concepto);
            return;
        }

        if (solicitud.Categoria != CategoriaPago.Sueldos)
        {
            throw new ErrorDominio(
                "pago_personal_requiere_sueldos", "Solo un pago de categoría sueldos se asigna a un empleado.", 400);
        }

        if (solicitud.IdProveedor is not null)
        {
            throw new ErrorDominio(
                "pago_personal_sin_proveedor", "Un pago de personal no lleva proveedor.", 400);
        }

        if (!string.IsNullOrWhiteSpace(solicitud.Concepto))
        {
            throw new ErrorDominio(
                "concepto_de_pago_de_personal",
                "El concepto de un pago de personal lo genera el sistema; dejalo vacío al asignar un empleado.", 400);
        }
    }

    private static ErrorDominio PagoTurnoCerrado() =>
        new("gasto_turno_cerrado", "El gasto solo se puede editar mientras su turno siga abierto.", 409);

    /// <summary>
    /// Edición (<paramref name="solicitud"/> no nula), corrección de las líneas de un pago de personal (solo
    /// <paramref name="plan"/>, <see cref="ModoDeEscritura.LineasDePersonal"/>) o baja de un pago, en una sola transacción.
    ///
    /// Orden de locks:
    /// 1) turno del pago (si tiene): POS <c>FOR SHARE</c> con el estado leído bajo el lock (mismo
    ///    criterio que <see cref="ServicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync"/> en el alta, con
    ///    su propio <c>409 gasto_turno_cerrado</c>); administración <c>FOR UPDATE</c>, que además
    ///    serializa entre sí los recálculos del arqueo de un turno cerrado →
    /// 2) TODAS las compras a las que el pago está aplicado, más la del vínculo, <c>FOR UPDATE</c> en id ascendente
    ///    (la edición recorta o agranda aplicaciones y la baja las libera; el conjunto se pre-lee sin lock y se
    ///    verifica de nuevo bajo el lock del pago: si cambió, <c>409 pago_cambio_concurrente</c>). Nunca se lockea el
    ///    pago de otro: lo liberado vuelve al saldo de la compra y nada se reaplica solo →
    /// 2b) pago <c>FOR UPDATE</c> (lock-only, <see cref="TomarLockDePagoAsync"/>) y la ÚNICA lectura
    ///    EF de la fila, después del lock →
    /// 3) filas de proveedor de los ajustes de cuenta corriente, en orden ascendente de id →
    /// 4) filas de <c>arqueos_turno</c> y la marca del turno (ya cubiertas por el lock 1) →
    /// 5) advisory de tesorería de la empresa, ÚLTIMO.
    ///
    /// Análisis de ciclo: el cierre (<see cref="ServicioDeTurnos"/>, los dos modos) toma el turno
    /// EXCLUSIVO como primer statement y después solo el advisory de tesorería; nunca lockea pagos
    /// ni proveedores, y su orden turno → advisory es el mismo relativo que el de acá. El alta de
    /// pago toma el turno <c>FOR SHARE</c> primero y después compra/proveedor/advisory, sin lockear
    /// ningún pago existente. <see cref="VincularCompraAsync"/> no toca turnos y toma pago →
    /// proveedor, el mismo orden relativo que los pasos 2 → 3. Dos ediciones que mueven pagos entre
    /// los mismos dos proveedores en sentidos opuestos no se cruzan porque las dos lockean en orden
    /// ascendente de id.
    ///
    /// Carrera con el cierre: si la edición del POS gana el <c>FOR SHARE</c>, el cierre espera y
    /// deriva el arqueo con el pago ya editado; si el cierre gana, la edición lee <c>cerrado</c> y
    /// responde 409. La edición administrativa: si gana el cierre, lee <c>cerrado</c> bajo su
    /// <c>FOR UPDATE</c> y recalcula; si gana la edición, el cierre deriva con el pago ya editado.
    /// En ningún orden queda un arqueo persistido que no refleje el pago comiteado.
    /// </summary>
    private async Task<Pago> EjecutarEscrituraAsync(
        int idTenant, int idPago, DatosInmutablesDePago inmutables, ComandoDeEdicionDePago? solicitud,
        PlanDeLineasDePago? plan, ModoDeEscritura modo, int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // La marca de conciliación es el primer lock (ver GuardaDeConciliacion); la empresa del pago es inmutable. La fecha se
        // decide más abajo, con el pago leído bajo su lock.
        await GuardaDeConciliacion.TomarCompartidoAsync(db, idTenant, inmutables.IdEmpresa, ct);

        TurnoBloqueado? turnoCerrado = null;
        if (inmutables.IdTurnoCaja is { } idTurnoCaja)
        {
            var turno = await BloquearTurnoAsync(idTurnoCaja, idTenant, modo, ct);
            if (!turno.Abierto)
            {
                if (modo == ModoDeEscritura.Pos)
                {
                    throw PagoTurnoCerrado();
                }

                turnoCerrado = turno;
            }
        }

        var idMovimientoPersonalEsperado = modo == ModoDeEscritura.LineasDePersonal ? inmutables.IdMovimientoPersonal : null;
        var pago = await EscribirBajoElLockDelTurnoAsync(
            idTenant, idPago, turnoCerrado, solicitud, plan, idMovimientoPersonalEsperado, idEmpleado, momento, ct);

        await transaccion.CommitAsync(ct);

        return pago;
    }

    /// <summary>
    /// El resto de <see cref="EjecutarEscrituraAsync"/>, desde el paso 2 de su orden de locks, dentro de una transacción que
    /// el llamador ya abrió con la marca de conciliación y el turno del pago tomados, y que el llamador comitea.
    /// <paramref name="solicitud"/> y <paramref name="plan"/> no nulos editan el pago entero; solo <paramref name="plan"/>
    /// reemplaza nada más que sus líneas, con el mismo total; los dos nulos lo dan de baja.
    /// <paramref name="idMovimientoPersonalEsperado"/> nulo exige un pago común; con valor, exige que el pago siga siendo el
    /// de ese asiento del personal (la corrección de líneas y la anulación de un pago de personal).
    /// </summary>
    private async Task<Pago> EscribirBajoElLockDelTurnoAsync(
        int idTenant, int idPago, TurnoBloqueado? turnoCerrado, ComandoDeEdicionDePago? solicitud,
        PlanDeLineasDePago? plan, int? idMovimientoPersonalEsperado, int idEmpleado, DateTimeOffset momento,
        CancellationToken ct)
    {
        var esBaja = plan is null;

        // La edición y la baja recortan, agrandan o liberan las aplicaciones del pago, así que toman el lock de TODAS sus
        // compras (las aplicadas y la del vínculo) en id ascendente ANTES que el del pago (turno → compras → pago, el
        // mismo orden que el alta, la vinculación y aplicar). Los conjuntos se pre-leen sin lock solo para saber qué
        // compras bloquear y se vuelven a leer bajo el lock del pago.
        var idCompraPreLeida = await db.Pagos
            .Where(g => g.Id == idPago)
            .Select(g => g.IdComprobanteCompra)
            .FirstOrDefaultAsync(ct);

        var idsDeComprasAbloquear = await db.AplicacionesPago
            .Where(a => a.IdPago == idPago)
            .Select(a => a.IdComprobanteCompra)
            .ToListAsync(ct);
        if (idCompraPreLeida is { } idCompraDelVinculoPreLeida)
        {
            idsDeComprasAbloquear.Add(idCompraDelVinculoPreLeida);
        }

        var comprasBloqueadas = new Dictionary<int, CompraBloqueada>();
        foreach (var idCompraAbloquear in idsDeComprasAbloquear.Distinct().OrderBy(i => i))
        {
            comprasBloqueadas[idCompraAbloquear] =
                await BloquearCompraAsync(idCompraAbloquear, idTenant, ct, exigirConfirmada: false);
        }

        await TomarLockDePagoAsync(idPago, idTenant, ct);
        var pago = await db.Pagos.FirstOrDefaultAsync(g => g.Id == idPago, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el gasto {idPago}.");

        if (pago.IdComprobanteCompra != idCompraPreLeida)
        {
            throw PagoCambioConcurrente();
        }

        // La conversión en pago de personal es la única escritura que cambia id_movimiento_personal después del alta: la
        // lectura previa a los locks pudo quedar vieja, así que el chequeo definitivo se hace acá, sobre el pago leído bajo su lock.
        if (idMovimientoPersonalEsperado is null)
        {
            ExigirPagoSinPagoDePersonal(pago.IdMovimientoPersonal);
        }
        else if (pago.IdMovimientoPersonal != idMovimientoPersonalEsperado)
        {
            throw PagoCambioConcurrente();
        }

        // El pago cuenta para el libro en su fecha; el cierre de su turno, en la del cierre (normalmente la fecha del pago es
        // anterior, y la menor de las dos es la que decide).
        var fechaQueCuentaParaElLibro =
            ReglaDePagosAplicadosALaCompra.FechaQueCuentaParaElLibro(pago.Fecha, turnoCerrado?.FechaCierre);
        await GuardaDeConciliacion.ExigirNoConciliadoAsync(db, idTenant, pago.IdEmpresa, fechaQueCuentaParaElLibro, ct);

        // Los ítems vivos se leen UNA vez, después del lock del pago (single-read-under-lock): la edición los reutiliza
        // y la baja los da de baja.
        var itemsVivos = await db.ItemsPago
            .Where(i => i.IdPago == pago.Id && i.DeletedAt == null)
            .OrderBy(i => i.Id)
            .ToListAsync(ct);

        // Las aplicaciones vivas se leen UNA vez, bajo el lock del pago: la edición las recorta o agranda y la baja las
        // libera. Si aparece una a una compra que no se bloqueó arriba, el conjunto cambió entre la pre-lectura y el lock.
        var aplicaciones = await db.AplicacionesPago
            .Where(a => a.IdPago == pago.Id)
            .ToListAsync(ct);
        if (aplicaciones.Any(a => !comprasBloqueadas.ContainsKey(a.IdComprobanteCompra)))
        {
            throw PagoCambioConcurrente();
        }

        // E4: lo aplicado a cada compra ANTES de la edición o la baja, para compensar el redondeo de las compras que pierdan lugar.
        var aplicadoAntesPorCompra = aplicaciones
            .GroupBy(a => a.IdComprobanteCompra)
            .ToDictionary(g => g.Key, g => g.Sum(a => a.Importe));

        int? idMovimientoDeLaConversion = null;
        var anterior = await EstadoContableAsync(pago, ct);
        var origenAnterior = pago.OrigenFondos;
        var medioAnterior = itemsVivos.FirstOrDefault()?.IdMedioPago;
        var valorAnterior = PayloadDeEdicion(pago, medioAnterior, anterior.ImportePorMedio);

        if (plan is not null && solicitud is null)
        {
            // Solo las líneas: el total se decide sobre el pago leído bajo su lock, así que categoría, concepto, origen e
            // importe quedan como están y las aplicaciones no cambian (un pago de sueldos no se aplica a compras).
            ReglaDeLineasDePagoDePersonal.ExigirMismoTotal(plan, pago.Importe);
            await ExigirMediosNuevosDeLaEdicionAsync(plan, itemsVivos, ct);
            ReemplazarItemsDelPago(pago, itemsVivos, plan.Lineas, momento);
        }
        else if (solicitud is not null && plan is not null)
        {
            if (solicitud.OrigenFondos is { } origenPedido)
            {
                if (origenPedido == OrigenFondosPago.CajaTurno && pago.IdTurnoCaja is null)
                {
                    throw new ErrorDominio(
                        "pago_sin_turno", "Un pago sin turno no puede pasar a caja: no hay cajón del que descontarlo.", 409);
                }

                pago.OrigenFondos = origenPedido;
            }

            await ExigirReferenciasNuevasDeLaEdicionAsync(pago, solicitud, plan, itemsVivos, ct);
            ExigirEdicionCoherenteConLaCompra(pago, solicitud, tieneAplicaciones: aplicaciones.Count > 0);

            if (pago.IdComprobanteCompra is null)
            {
                ExigirPuntoVentaParaElPagoAProveedor(solicitud.Categoria, pago.IdPuntoVenta);
            }

            pago.Categoria = solicitud.Categoria;
            pago.IdProveedor = solicitud.IdProveedor;
            pago.IdArea = solicitud.IdArea;
            pago.Concepto = solicitud.Concepto;
            pago.Detalle = solicitud.Detalle;
            pago.NumeroFactura = solicitud.NumeroFactura;
            pago.Importe = plan.Total;
            ReemplazarItemsDelPago(pago, itemsVivos, plan.Lineas, momento);

            await AjustarAplicacionesAlNuevoImporteAsync(
                pago, anterior.Importe, aplicaciones, comprasBloqueadas, momento, ct);

            if (solicitud.IdPersonal is { } idPersonal)
            {
                idMovimientoDeLaConversion = await ConvertirEnPagoDePersonalAsync(
                    idTenant, pago, idPersonal, plan.Total, idEmpleado, momento, ct);
            }
        }
        else
        {
            pago.DeletedAt = momento;

            foreach (var aplicacion in aplicaciones)
            {
                aplicacion.DeletedAt = momento;
                aplicacion.UpdatedAt = momento;
            }

            foreach (var item in itemsVivos)
            {
                item.DeletedAt = momento;
                item.UpdatedAt = momento;
            }
        }

        pago.UpdatedAt = momento;
        await db.SaveChangesAsync(ct);

        var nuevo = esBaja ? null : await EstadoContableAsync(pago, ct);
        var detalle = esBaja ? $"Baja del gasto #{pago.Id}" : $"Edición del gasto #{pago.Id}";

        await EscribirAjustesDeProveedorAsync(
            idTenant, pago, CalculadorDeAjustesDePago.AjustesDeProveedor(anterior, nuevo), detalle, idEmpleado,
            momento, ct);

        await CompensarElRedondeoAsync(
            idTenant, pago, anterior.Importe, aplicadoAntesPorCompra, comprasBloqueadas, esBaja,
            cambiaLaCuenta: anterior.IdProveedor != pago.IdProveedor || anterior.Categoria != pago.Categoria,
            detalle, idEmpleado, momento, ct);

        if (turnoCerrado is not null && CalculadorDeAjustesDePago.AfectaElArqueo(origenAnterior, pago.OrigenFondos, anterior, nuevo))
        {
            await RecalculoDeArqueoDeTurnoCerrado.RecalcularAsync(
                db, lectorDeMovimientos, idTenant, turnoCerrado.Id, turnoCerrado.IdMedioPagoEfectivo, idEmpleado, momento, ct);
        }

        if (CalculadorDeAjustesDePago.AjusteDeTesoreriaPara(origenAnterior, pago.OrigenFondos, anterior.Importe, nuevo?.Importe)
            is { } ajusteDeTesoreria)
        {
            var conexion = await ObtenerConexionAbiertaAsync(ct);
            var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();
            await EscriturasDeTesoreria.TomarLockDeEmpresaAsync(conexion, transaccionCruda, idTenant, pago.IdEmpresa, ct);

            await EscriturasDeTesoreria.ApendearAsync(
                db, idTenant, pago.IdEmpresa, pago.IdPuntoVenta, momento, TipoMovimientoTesoreria.Ajuste,
                pago.IdTurnoCaja, idPago: null, detalle, ajusteDeTesoreria.Ingreso, ajusteDeTesoreria.Egreso,
                idEmpleado, ct);
        }

        await ReconciliarDebitosEnCuentasAsync(idTenant, pago, idEmpleado, momento, ct);

        var valorNuevo = PayloadDeEdicion(
            pago, plan?.IdMedioPagoDeCompatibilidad ?? medioAnterior, nuevo?.ImportePorMedio ?? anterior.ImportePorMedio);
        if (esBaja)
        {
            valorNuevo["deleted_at"] = pago.DeletedAt;
        }

        if (idMovimientoDeLaConversion is { } idMovimientoConvertido)
        {
            valorNuevo["id_personal"] = solicitud!.IdPersonal;
            valorNuevo["id_movimiento_personal"] = idMovimientoConvertido;
        }

        auditoria.Registrar(new RegistroDeAuditoria(
            idTenant, pago.IdPuntoVenta, esBaja ? AccionAuditada.PagoBaja : AccionAuditada.PagoEdicion,
            pago.Id, valorAnterior, valorNuevo));
        await db.SaveChangesAsync(ct);

        return pago;
    }

    /// <summary>
    /// Convierte el pago de sueldos que se está editando en un pago de personal, dentro de la transacción de la edición y sin
    /// volver a escribir el dinero: el pago y sus ítems conservan medios, importes, origen, turno y fecha, así que el arqueo y la
    /// tesorería no se mueven. Escribe lo mismo que <c>ServicioDePagoDePersonal</c> para un pago nuevo: el saldo del personal
    /// baja por el total (<c>UPDATE ... RETURNING</c> crudo, que toma el lock de la fila y responde 404 si el empleado no
    /// existe, es de otro tenant o está dado de baja) y el asiento de tipo <c>pago</c> lleva la fecha de negocio del pago.
    /// Después apunta el pago a ese asiento y le pone el concepto de un pago de personal.
    /// Orden de locks: la fila del personal es posterior al lock del pago. Sin ciclo con la reasignación, que lockea
    /// personal y después pago: solo opera sobre pagos que ya tienen asiento, y esta conversión rechaza esos pagos bajo el lock
    /// del pago, antes de tomar el del personal.
    /// </summary>
    private async Task<int> ConvertirEnPagoDePersonalAsync(
        int idTenant, Pago pago, int idPersonal, decimal total, int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var personal = await EscriturasDePersonal.ActualizarSaldoYLeerVinculoAsync(
            conexion, transaccionCruda, idTenant, idPersonal, -total, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el personal {idPersonal}.");

        var nombre = await db.Personal.Where(p => p.Id == idPersonal).Select(p => p.Nombre).FirstAsync(ct);
        var zona = await ResolverZonaAsync(pago.IdEmpresa, pago.IdPuntoVenta, ct);
        var fecha = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(pago.Fecha, zona).DateTime);

        var idMovimiento = await EscriturasDePersonal.InsertarMovimientoAsync(
            conexion, transaccionCruda, idTenant, idPersonal, idEmpleado, fecha, TipoMovimientoPersonal.Pago,
            horas: null, valorHora: null, -total, personal.Saldo, detalle: null, momento, ct);

        pago.IdMovimientoPersonal = idMovimiento;
        pago.Concepto = $"Pago de personal: {nombre}";

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccionCruda;
        comando.CommandText = "UPDATE movimientos_tesoreria SET concepto = $1 WHERE id_pago = $2 AND id_tenant = $3";
        ParametrosDeComando.Agregar(comando, pago.Concepto);
        ParametrosDeComando.Agregar(comando, pago.Id);
        ParametrosDeComando.Agregar(comando, idTenant);
        await comando.ExecuteNonQueryAsync(ct);

        return idMovimiento;
    }

    private static ErrorDominio PagoCambioConcurrente() =>
        new("pago_cambio_concurrente", "El pago cambió mientras se editaba; reintentá.", 409);

    private sealed record TurnoBloqueado(int Id, bool Abierto, int? IdMedioPagoEfectivo, DateTimeOffset? FechaCierre);

    /// <summary>POS: <c>FOR SHARE</c>, excluye al cierre sin serializar entre sí las ediciones del
    /// mismo turno. Administración: <c>FOR UPDATE</c>, porque sobre un turno cerrado lo que sigue es
    /// un recálculo del arqueo, y dos recálculos concurrentes tienen que verse uno al otro.</summary>
    private async Task<TurnoBloqueado> BloquearTurnoAsync(
        int idTurnoCaja, int idTenant, ModoDeEscritura modo, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccionCruda;
        comando.CommandText =
            "SELECT estado::text, id_medio_pago_efectivo, fecha_cierre FROM turnos_caja " +
            "WHERE id_turno_caja = $1 AND id_tenant = $2 " +
            (modo == ModoDeEscritura.Pos ? "FOR SHARE" : "FOR UPDATE");
        ParametrosDeComando.Agregar(comando, idTurnoCaja);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            throw new InvalidOperationException(
                $"El turno {idTurnoCaja} de un gasto existente no es visible — invariante de FK violado.");
        }

        return new TurnoBloqueado(
            idTurnoCaja, lector.GetString(0) == "abierto", lector.IsDBNull(1) ? null : lector.GetInt32(1),
            lector.IsDBNull(2) ? null : lector.GetFieldValue<DateTimeOffset>(2));
    }

    /// <summary>Mismos códigos que el alta para un pago ligado a una compra o aplicado a alguna: sigue siendo de
    /// categoría proveedor y con el mismo proveedor, porque sus aplicaciones y su movimiento de cuenta corriente
    /// son de ese proveedor.</summary>
    private static void ExigirEdicionCoherenteConLaCompra(Pago pago, ComandoDeEdicionDePago solicitud, bool tieneAplicaciones)
    {
        var atado = pago.IdComprobanteCompra is not null || tieneAplicaciones;
        ExigirCategoriaCoherenteConLaCompra(solicitud.Categoria, atado);

        if (atado && solicitud.IdProveedor != pago.IdProveedor)
        {
            throw new ErrorDominio(
                "proveedor_no_coincide_con_la_compra",
                "El proveedor indicado no coincide con el proveedor de la compra.", 400);
        }
    }

    /// <summary>Ajustes de cuenta corriente de proveedor (<see cref="TipoMovimientoCcProveedor.Ajuste"/>
    /// no admite <c>id_pago</c>: el pago queda referenciado en el detalle). El punto de venta es el
    /// del pago; un pago administrativo sin punto de venta solo pudo pagar a un proveedor al
    /// vincularse a una compra, y ese pago usó el punto de venta de la compra.</summary>
    private async Task EscribirAjustesDeProveedorAsync(
        int idTenant, Pago pago, IReadOnlyList<AjusteDeSaldoDeProveedor> ajustes, string detalle, int idEmpleado,
        DateTimeOffset momento, CancellationToken ct)
    {
        if (ajustes.Count == 0)
        {
            return;
        }

        // Un pago desvinculado por la edición de una compra puede quedar sin punto de venta (el de la compra no era de su
        // empresa): el asiento toma entonces el primer punto de venta activo de la empresa del pago.
        var idPuntoVenta = pago.IdPuntoVenta
            ?? await PuntoVentaDeLaCompraAsync(pago.IdComprobanteCompra, ct)
            ?? await db.PuntosVenta
                .Where(p => p.IdEmpresa == pago.IdEmpresa)
                .OrderBy(p => p.Id)
                .Select(p => (int?)p.Id)
                .FirstOrDefaultAsync(ct)
            ?? throw new ErrorDominio(
                "pago_sin_punto_de_venta", "La empresa del pago no tiene ningún punto de venta activo para asentar el ajuste.", 409);
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        foreach (var ajuste in ajustes)
        {
            var nuevoSaldo = await EscriturasDeCuentaCorrienteProveedor.ActualizarSaldoProveedorAsync(
                conexion, transaccionCruda, idTenant, ajuste.IdProveedor, ajuste.Importe, ct);

            await EscriturasDeCuentaCorrienteProveedor.InsertarMovimientoCcProveedorAsync(
                conexion, transaccionCruda, idTenant, ajuste.IdProveedor, momento, idPuntoVenta, idEmpleado,
                TipoMovimientoCcProveedor.Ajuste, idComprobanteCompra: null, idPago: null, ajuste.Importe, nuevoSaldo,
                detalle, ct);
        }
    }

    private async Task<int?> PuntoVentaDeLaCompraAsync(int? idComprobanteCompra, CancellationToken ct) =>
        idComprobanteCompra is null
            ? null
            : await db.ComprobantesCompra
                .Where(c => c.Id == idComprobanteCompra)
                .Select(c => (int?)c.IdPuntoVenta)
                .FirstOrDefaultAsync(ct);

    /// <summary>Un ítem por línea, en el orden de las líneas (el primero es el de menor id).</summary>
    private async Task EscribirItemsDelPagoAsync(
        Pago pago, IReadOnlyList<LineaDePago> lineas, DateTimeOffset momento, CancellationToken ct)
    {
        db.ItemsPago.AddRange(lineas.Select(linea => NuevoItem(pago, linea, momento)));
        await db.SaveChangesAsync(ct);
    }

    private static ItemPago NuevoItem(Pago pago, LineaDePago linea, DateTimeOffset momento) => new()
    {
        IdTenant = pago.IdTenant,
        IdPago = pago.Id,
        IdMedioPago = linea.IdMedioPago,
        Importe = linea.Importe,
        Referencia = linea.Referencia,
        CreatedAt = momento,
        UpdatedAt = momento
    };

    /// <summary>Reemplaza el conjunto de líneas del pago en el mismo <c>SaveChanges</c> que la cabecera. Los ítems
    /// vivos (ya leídos bajo el lock del pago, por id) se reutilizan por posición; los sobrantes se dan de baja
    /// lógica y las líneas nuevas se agregan. La baja lógica conserva el historial y no necesita una excepción en
    /// la guarda de borrados físicos; el constraint trigger diferido suma solo los ítems vivos.</summary>
    private void ReemplazarItemsDelPago(
        Pago pago, IReadOnlyList<ItemPago> itemsVivos, IReadOnlyList<LineaDePago> lineas,
        DateTimeOffset momento)
    {
        for (var i = 0; i < lineas.Count; i++)
        {
            if (i >= itemsVivos.Count)
            {
                db.ItemsPago.Add(NuevoItem(pago, lineas[i], momento));
                continue;
            }

            var item = itemsVivos[i];
            item.IdMedioPago = lineas[i].IdMedioPago;
            item.Importe = lineas[i].Importe;
            item.Referencia = lineas[i].Referencia;
            item.UpdatedAt = momento;
        }

        for (var i = lineas.Count; i < itemsVivos.Count; i++)
        {
            itemsVivos[i].DeletedAt = momento;
            itemsVivos[i].UpdatedAt = momento;
        }
    }

    /// <summary>Estado contable del pago con el reparto por medio leído de sus ítems vivos. Se llama dos veces por
    /// escritura: antes de mutar (bajo el lock del pago) y después del <c>SaveChanges</c> que sincroniza el ítem, así que
    /// la lectura va sin seguimiento y refleja lo persistido en cada momento.</summary>
    private async Task<EstadoContableDePago> EstadoContableAsync(Pago pago, CancellationToken ct)
    {
        var porMedio = await db.ItemsPago
            .AsNoTracking()
            .Where(i => i.IdPago == pago.Id)
            .GroupBy(i => i.IdMedioPago)
            .Select(g => new { IdMedioPago = g.Key, Importe = g.Sum(i => i.Importe) })
            .ToDictionaryAsync(x => x.IdMedioPago, x => x.Importe, ct);

        return new EstadoContableDePago(pago.Categoria, pago.IdProveedor, porMedio, pago.Importe);
    }

    /// <summary>La clave <c>id_medio_pago</c> conserva la forma del payload: lleva el medio de compatibilidad (el del ítem
    /// vivo de menor id) y el reparto completo va en <c>lineas</c>.</summary>
    private static Dictionary<string, object?> PayloadDeEdicion(
        Pago pago, int? idMedioPagoDeCompatibilidad, IReadOnlyDictionary<int, decimal> importePorMedio) => new()
    {
        ["categoria"] = pago.Categoria,
        ["id_proveedor"] = pago.IdProveedor,
        ["id_area"] = pago.IdArea,
        ["concepto"] = pago.Concepto,
        ["detalle"] = pago.Detalle,
        ["id_medio_pago"] = idMedioPagoDeCompatibilidad,
        ["lineas"] = importePorMedio
            .OrderBy(par => par.Key)
            .Select(par => new Dictionary<string, object?> { ["id_medio_pago"] = par.Key, ["importe"] = par.Value })
            .ToList(),
        ["numero_factura"] = pago.NumeroFactura,
        ["importe"] = pago.Importe,
        ["origen_fondos"] = pago.OrigenFondos
    };

    /// <summary>Historial paginado (design: API Surface, <c>GET /api/pagos</c>) — mismo criterio
    /// de paginado que <c>ServicioDeTurnos.ListarAsync</c>.</summary>
    public async Task<PaginaDePagos> ListarAsync(
        int? idPuntoVenta = null,
        DateTimeOffset? desde = null,
        DateTimeOffset? hasta = null,
        int pagina = 1,
        int tamanio = 25,
        CancellationToken ct = default)
    {
        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        var query = db.Pagos.AsQueryable();

        if (idPuntoVenta is { } pv)
        {
            query = query.Where(g => g.IdPuntoVenta == pv);
        }

        if (desde is { } d)
        {
            query = query.Where(g => g.Fecha >= d);
        }

        if (hasta is { } h)
        {
            query = query.Where(g => g.Fecha <= h);
        }

        var total = await query.CountAsync(ct);

        var items = await query
            .OrderByDescending(g => g.Fecha)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .Select(ProyeccionesDePago.Listado(db))
            .ToListAsync(ct);

        return new PaginaDePagos(await ProyeccionesDePago.ConLineasAsync(db, items, ct), total, pagina, tamanio);
    }

    /// <summary>Detalle de un pago del POS con sus líneas: misma proyección y mismo alcance que <see cref="ListarAsync"/>
    /// (el tenant de la sesión, sin más filtro), para que el <c>Location</c> de <c>POST /api/pagos</c> resuelva.</summary>
    public async Task<PagoListado> ObtenerAsync(int id, CancellationToken ct = default)
    {
        var fila = await db.Pagos.Where(g => g.Id == id).Select(ProyeccionesDePago.Listado(db)).FirstOrDefaultAsync(ct)
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            ?? throw ErrorDominio.NoEncontrado($"No existe el gasto {id}.");

        return (await ProyeccionesDePago.ConLineasAsync(db, [fila], ct))[0];
    }

    /// <summary>stage-gasto-a-compra (PR4), judgment follow-up: <c>GET
    /// /api/pagos/administracion/{id}</c> — mismo shape/joins que <see
    /// cref="ListarDeAdministracionAsync"/> (dangling-fk-read-models), pero de una sola fila. Nace
    /// para que <c>POST /api/pagos/administracion</c> tenga un <c>Location</c> que realmente
    /// resuelve (la ruta del POS exige <c>OperacionDePos</c> y devuelve el shape reducido de
    /// <see cref="PagoListado"/> — un mismatch de contrato para un cliente que siguiera el header).</summary>
    public async Task<PagoDeAdministracionListado> ObtenerDeAdministracionAsync(int id, CancellationToken ct = default)
    {
        var fila = await db.Pagos.Where(g => g.Id == id).Select(ProyeccionDeAdministracion()).FirstOrDefaultAsync(ct)
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            ?? throw ErrorDominio.NoEncontrado($"No existe el gasto {id}.");

        return (await ProyeccionesDePago.ConLineasAsync(db, [fila], ct))[0];
    }

    /// <summary>Lo que el pago absorbió como redondeo de su lado (positivo): lo que se pidió aplicar de más que el saldo de las compras
    /// y entró en la tolerancia.</summary>
    public async Task<decimal> RedondeoAbsorbidoDelPagoAsync(int idPago, CancellationToken ct = default) =>
        (await LectorDeDisponiblePorPago.LeerRedondeoAsync(db, [idPago], ct)).GetValueOrDefault(idPago, 0m);

    /// <summary>Respuesta del contrato nuevo: el pago ya persistido con sus líneas vivas leídas de los ítems.</summary>
    public async Task<PagoConLineas> ConLineasAsync(PagoRegistrado pago, CancellationToken ct = default)
    {
        var lineas = await db.ItemsPago
            .Where(i => i.IdPago == pago.Id && i.DeletedAt == null)
            .OrderBy(i => i.Id)
            .Select(i => new LineaDePagoListada(
                i.Id,
                i.IdMedioPago,
                db.MediosPago.Where(m => m.Id == i.IdMedioPago).Select(m => m.Nombre).FirstOrDefault(),
                i.Importe,
                i.Referencia))
            .ToListAsync(ct);

        return PagoConLineas.Desde(pago, lineas);
    }

    private Expression<Func<Pago, PagoDeAdministracionListado>> ProyeccionDeAdministracion() => g =>
        new PagoDeAdministracionListado(
            g.Id,
            g.Fecha,
            g.IdEmpresa,
            g.IdPuntoVenta,
            g.IdTurnoCaja,
            g.Categoria,
            g.IdProveedor,
            g.IdProveedor == null ? null : db.Proveedores.Where(p => p.Id == g.IdProveedor).Select(p => p.RazonSocial).FirstOrDefault(),
            g.IdArea,
            g.IdArea == null ? null : db.Areas.Where(a => a.Id == g.IdArea).Select(a => a.Nombre).FirstOrDefault(),
            g.Concepto,
            g.Detalle,
            db.ItemsPago.Where(i => i.IdPago == g.Id && i.DeletedAt == null).OrderBy(i => i.Id)
                .Select(i => i.IdMedioPago).FirstOrDefault(),
            db.ItemsPago.Where(i => i.IdPago == g.Id && i.DeletedAt == null).OrderBy(i => i.Id)
                .Select(i => db.MediosPago.Where(m => m.Id == i.IdMedioPago).Select(m => m.Nombre).FirstOrDefault())
                .FirstOrDefault(),
            g.NumeroFactura,
            g.Importe,
            g.OrigenFondos,
            g.IdComprobanteCompra,
            g.IdTurnoCaja != null && db.TurnosCaja.Any(t => t.Id == g.IdTurnoCaja && t.Estado == EstadoTurno.Abierto),
            g.IdMovimientoPersonal,
            null!);

    // ---- validación de dominio -------------------------------------------------------------

    /// <summary>Adaptador de <c>POST /api/compras/{id}/pagos</c> (un solo medio): conserva el código <c>gasto_importe_invalido</c> de su
    /// contrato antes de pasar a la regla de líneas, y falla dentro de la tarea como cualquier método asíncrono.</summary>
    private static async Task<T> ConImporteDeUnSoloMedioAsync<T>(
        decimal importe, Func<Task<T>> siguiente)
    {
        ExigirImporteValido(importe);
        var redondeado = ImporteDeUnSoloMedio.Redondear(importe);
        ExigirImporteValido(redondeado);
        if (redondeado > ReglaDeLineasDePago.ImporteMaximo)
        {
            throw new ErrorDominio("valor_fuera_de_rango", "El valor numérico está fuera de rango.", 400);
        }

        return await siguiente();
    }

    /// <summary>Mismo código que la CHECK de esquema <c>ck_pagos_importe_positivo</c> (design:
    /// Backstop Map, Slice 1 task 1.7): esta validación de servicio es la UX rápida, la CHECK es
    /// el contrato real (db-error-backstops — nunca tratar el pre-check como la protección).
    /// (spec: Importe Must Be Positive).</summary>
    private static void ExigirImporteValido(decimal importe)
    {
        if (importe <= 0m)
        {
            throw new ErrorDominio("gasto_importe_invalido", "El importe del gasto tiene que ser positivo.", 400);
        }
    }

    /// <summary>stage-gastos-turno-carga-simple (web slice — Ways.Web va a mandar
    /// <c>concepto = observaciones.trim() || "Gasto del turno"</c>, así que un blanco/espacios
    /// nunca debería llegar desde el POS, pero el contrato HTTP no lo impide): chequeo de dominio
    /// puro, ANTES de cualquier consulta, mismo criterio que <see cref="ExigirImporteValido"/> —
    /// nunca dejar que un <c>concepto</c> en blanco/espacios llegue a persistirse.</summary>
    private static void ExigirConceptoValido(string concepto)
    {
        if (string.IsNullOrWhiteSpace(concepto))
        {
            throw new ErrorDominio(
                "gasto_concepto_requerido", "El concepto del gasto es obligatorio.", 400);
        }
    }

    /// <summary>spec: pagos / A Comprobante Compra Link Requires Categoria Proveedor — chequeo de
    /// dominio puro, sin DB: un pago ligado a una compra SIEMPRE tiene que ser de categoría
    /// proveedor (la compra la paga un proveedor, nunca sueldos/viáticos/etc.).</summary>
    private static void ExigirCategoriaCoherenteConLaCompra(CategoriaPago categoria, bool ligadoAUnaCompra)
    {
        if (ligadoAUnaCompra && categoria != CategoriaPago.Proveedor)
        {
            throw new ErrorDominio(
                "gasto_de_compra_debe_ser_de_proveedor",
                "Un gasto ligado a una compra tiene que ser de categoría proveedor.", 400);
        }
    }

    /// <summary>stage-gastos-admin-retroactivos (PR3): <see
    /// cref="EscriturasDeCuentaCorrienteProveedor.ValidarFormaPorTipo"/> exige <c>id_punto_venta</c>
    /// no nulo para CUALQUIER movimiento de CC de proveedor que no sea <c>Apertura</c> — un pago
    /// administrativo de categoría <see cref="CategoriaPago.Proveedor"/> siempre escribe un
    /// <c>Pago</c> (<see cref="EscribirPagoAProveedorAsync"/>), así que el punto de venta deja de
    /// ser opcional en ESTE caso puntual (a diferencia del resto de las categorías, donde el
    /// pago administrativo nunca lo necesita). Chequeo de dominio puro, antes de tocar la base —
    /// mismo criterio que <see cref="ExigirCategoriaCoherenteConLaCompra"/>.</summary>
    private static void ExigirPuntoVentaParaElPagoAProveedor(CategoriaPago categoria, int? idPuntoVenta)
    {
        if (categoria == CategoriaPago.Proveedor && idPuntoVenta is null)
        {
            throw new ErrorDominio(
                "gasto_de_proveedor_requiere_punto_de_venta",
                "Un gasto de categoría proveedor tiene que indicar un punto de venta.", 400);
        }
    }

    /// <summary>stage-gastos-admin-retroactivos (PR3): "hoy" SIEMPRE resuelto en la zona horaria
    /// de la empresa/punto de venta (mismo criterio que <c>ServicioDePresupuestos.
    /// EjecutarEnvioAsync</c>, design decisión 10/11 de esa etapa) — jamás <c>reloj.Ahora.
    /// UtcDateTime</c> directo, que compararía contra el día UTC del servidor, no el día que el
    /// admin ve en su reloj local.</summary>
    private static void ExigirFechaNoFutura(DateOnly fecha, DateTimeOffset momento, TimeZoneInfo zona)
    {
        var hoy = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(momento, zona).DateTime);
        if (fecha > hoy)
        {
            throw new ErrorDominio(
                "gasto_fecha_futura", "La fecha del gasto no puede ser futura.", 400);
        }
    }

    /// <summary>Mismo criterio que <c>Ways.Domain.Stock.ReglaDeReposicion.InstanteLocal</c>
    /// (privado a esa clase, no reusable acá): medianoche LOCAL de la fecha de negocio, resuelta
    /// con <see cref="TimeZoneInfo.GetUtcOffset(DateTime)"/> — nunca <c>ConvertTimeToUtc</c>, que
    /// tira <c>ArgumentException</c> sobre una medianoche local inválida (un salto de DST exacto a
    /// las 24:00). El resultado es el <see cref="Pago.Fecha"/> que persiste — la ÚNICA columna
    /// que lleva la fecha de negocio elegida por el admin; los movimientos de ledger (tesorería,
    /// pago a proveedor) llevan <c>momento</c> (ver <see cref="InsertarPagoDeAdministracionAsync"/>),
    /// nunca esta fecha retroactiva. Cuando la fecha elegida es el día de hoy en la zona (el mismo "hoy" de
    /// <see cref="ExigirFechaNoFutura"/>) el instante es <paramref name="momento"/> y no la medianoche: un pago de hoy
    /// no puede quedar fechado antes de una marca de conciliación puesta hoy.</summary>
    private static DateTimeOffset FechaDeNegocioAInstante(DateOnly fecha, TimeZoneInfo zona, DateTimeOffset momento)
    {
        if (fecha == DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(momento, zona).DateTime))
        {
            return momento;
        }

        var local = fecha.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var offset = zona.GetUtcOffset(local);
        return new DateTimeOffset(local, offset).ToUniversalTime();
    }

    /// <summary>ADR-13: precedencia punto de venta &gt; empresa &gt; default declarado, misma
    /// resolución que <c>AlcanceDeListadoHttp.ResolverAsync</c> pero reusando <see
    /// cref="ServicioDeParametros"/> directo (esta clase ya conoce <paramref name="idEmpresa"/>,
    /// resuelto arriba con su propio 404 — no hace falta la variante HTTP que resuelve desde un
    /// punto de venta).</summary>
    private async Task<TimeZoneInfo> ResolverZonaAsync(int idEmpresa, int? idPuntoVenta, CancellationToken ct)
    {
        var resuelto = await servicioDeParametros.ResolverAsync(
            ParametroConocido.ZonaHoraria.Clave, idEmpresa, idPuntoVenta, ct);
        var zonaId = JsonSerializer.Deserialize<string>(resuelto.Valor)!;
        return TimeZoneInfo.FindSystemTimeZoneById(zonaId);
    }

    /// <summary>spec: "exclude cuenta-corriente medios like the POS does" — el POS (<see
    /// cref="RegistrarAsync"/>) solo lo filtra client-side (<c>mediosValidosParaPago</c>,
    /// Ways.Web); este es el primer camino de alta de pago expuesto directo a un cliente HTTP sin
    /// ese filtro de UI garantizado (un admin puede llamar la API a mano), así que acá el guard es
    /// de servidor: cuenta corriente es el crédito del CLIENTE en una venta, nunca una salida real
    /// de dinero de una caja/tesorería.</summary>
    private async Task<MedioPago> ExigirMedioPagoValidoAsync(int idMedioPago, CancellationToken ct)
    {
        var medioPago = await db.MediosPago.FirstOrDefaultAsync(m => m.Id == idMedioPago, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el medio de pago {idMedioPago}.");

        if (medioPago.Comportamiento == ComportamientoMedioPago.CuentaCorriente)
        {
            throw new ErrorDominio(
                "gasto_medio_pago_cuenta_corriente_invalido",
                "Un gasto no puede pagarse con un medio de cuenta corriente.", 400);
        }

        return medioPago;
    }

    /// <summary>Valida cada medio DISTINTO una sola vez, en orden ascendente de id, con la misma regla que el alta
    /// administrativa (existe, visible y no es cuenta corriente).</summary>
    private async Task ExigirMediosDeLasLineasValidosAsync(IEnumerable<int> idsMedioPago, CancellationToken ct)
    {
        foreach (var idMedioPago in idsMedioPago.Distinct().Order())
        {
            await ExigirMedioPagoValidoAsync(idMedioPago, ct);
        }
    }

    private async Task<Empresa> ResolverEmpresaAsync(int idEmpresa, CancellationToken ct) =>
        await db.Empresas.FirstOrDefaultAsync(e => e.Id == idEmpresa, ct)
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant" — mismo criterio que
            // ResolverPuntoVentaAsync.
            ?? throw ErrorDominio.NoEncontrado($"No existe la empresa {idEmpresa}.");

    /// <summary>400, no 404: el punto de venta SÍ existe (ya pasó <see
    /// cref="ResolverPuntoVentaAsync"/>, que da 404 si no) — lo que está mal es la combinación con
    /// la empresa del pago, mismo criterio 400 que <c>proveedor_no_coincide_con_la_compra</c> en
    /// <see cref="ExigirCompraLigableAsync"/>.</summary>
    private async Task ExigirPuntoVentaDeLaEmpresaAsync(int idPuntoVenta, int idEmpresa, CancellationToken ct)
    {
        var puntoVenta = await ResolverPuntoVentaAsync(idPuntoVenta, ct);
        if (puntoVenta.IdEmpresa != idEmpresa)
        {
            throw new ErrorDominio(
                "punto_venta_no_pertenece_a_la_empresa",
                "El punto de venta indicado no pertenece a la empresa del gasto.", 400);
        }
    }

    // ---- persistencia -------------------------------------------------------------------------

    /// <summary>task 4.17 (mismo guard que <c>ServicioDeTurnos.RegistrarMovimientoAsync</c>, reusado
    /// vía <see cref="ServicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync"/> como PRIMER statement
    /// de esta transacción de escritura): el turno ya vino resuelto como abierto (<see
    /// cref="ServicioDeTurnos.ResolverTurnoAbiertoAsync"/>, arriba, ANTES de abrir esta
    /// transacción) — sin este re-chequeo bajo <c>FOR SHARE</c>, un pago concurrente a un
    /// cierre podría comitear dentro de un turno cuyo arqueo YA se derivó (design decisión 1).
    ///
    /// Slice 4 (design decisión 7): el guard de la compra ligada corre DESPUÉS de ese lock de
    /// turno — mismo orden que el design pseudocódigo (Transactions — PAGO LIGADO A UNA
    /// COMPRA).
    ///
    /// E3-S1b, orden total de locks de los escritores de pagos: turno → compra <c>FOR UPDATE</c> → pago (insert, o
    /// <c>FOR UPDATE</c> de uno existente en vincular/edición/baja) → proveedor → tesorería. Cada escritor toma una sola
    /// compra, así que el "ascendente" entre compras no se ejercita acá. La edición y la baja de un pago también
    /// toman todas sus compras (aplicadas y vinculada, en id ascendente, antes que el pago): recortan, agrandan o liberan
    /// sus aplicaciones y nada se reaplica a otros pagos.
    ///
    /// stage-gastos-origen-fondos-pos (PR2): cuando <see cref="ComandoDePago.OrigenFondos"/> es
    /// <see cref="OrigenFondosPago.Tesoreria"/>, <see cref="EscribirMovimientoDeTesoreriaAsync"/>
    /// corre COMO ÚLTIMO paso antes del commit — después del turno <c>FOR SHARE</c>, la compra
    /// ligada <c>FOR UPDATE</c> (si aplica) y el pago a proveedor (si aplica): mismo orden relativo
    /// que <c>ServicioDeTurnos.InsertarArqueosYTesoreriaAsync</c> (locks de fila primero, advisory
    /// de tesorería de la empresa al final) — ver el doc-comment de clase de
    /// <see cref="EscriturasDeTesoreria"/> para el análisis completo de por qué esto no puede
    /// formar un ciclo con el cierre.</summary>
    private async Task<PagoInsertado> InsertarPagoAsync(
        int idTenant, int idEmpresa, int idTurnoCaja, ComandoDePago solicitud, PlanDeLineasDePago plan, int idEmpleado,
        DateTimeOffset momento, CancellationToken ct, Idempotencia? idempotencia = null)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // La marca de conciliación es el primer lock (ver GuardaDeConciliacion). El alta del POS lleva el instante real, así que
        // solo puede chocar con una marca puesta entre la fijación de `momento` y este punto.
        await GuardaDeConciliacion.ExigirNoConciliadoAsync(db, idTenant, idEmpresa, momento, ct);

        await servicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync(idTurnoCaja, ct);

        // El pago de una orden de compra del POS toma el lock de la orden después del turno y antes de tocar al proveedor: el mismo
        // orden relativo que la confirmación y la anulación de una compra ligada (orden primero, saldo del proveedor último).
        if (solicitud.IdOrdenCompra is { } idOrdenCompra)
        {
            var existente = await ExigirOrdenPagableBajoLockAsync(idTenant, idOrdenCompra, idempotencia, ct);
            if (existente is not null)
            {
                return new PagoInsertado(existente, Repetido: true);
            }
        }

        var idProveedor = solicitud.IdProveedor;
        CompraBloqueada? compra = null;
        if (solicitud.IdComprobanteCompra is { } idComprobanteCompra)
        {
            compra = await ExigirCompraLigableAsync(idComprobanteCompra, idTenant, idEmpresa, solicitud.IdProveedor, ct);
            idProveedor = compra.IdProveedor;
        }

        var pago = new Pago
        {
            IdTenant = idTenant,
            IdEmpresa = idEmpresa,
            Fecha = momento,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            IdTurnoCaja = idTurnoCaja,
            IdEmpleado = idEmpleado,
            Categoria = solicitud.Categoria,
            OrigenFondos = solicitud.OrigenFondos,
            IdProveedor = idProveedor,
            IdArea = solicitud.IdArea,
            Concepto = solicitud.Concepto,
            Detalle = solicitud.Detalle,
            NumeroFactura = solicitud.NumeroFactura,
            Importe = plan.Total,
            IdComprobanteCompra = solicitud.IdComprobanteCompra,
            IdOrdenCompra = solicitud.IdOrdenCompra,
            ClaveDeIdempotencia = idempotencia?.Clave,
            HuellaDeSolicitud = idempotencia?.Huella,
            CreatedAt = momento,
            UpdatedAt = momento
        };

        db.Pagos.Add(pago);
        await db.SaveChangesAsync(ct);
        await EscribirItemsDelPagoAsync(pago, plan.Lineas, momento, ct);

        if (compra is not null && solicitud.IdComprobanteCompra is { } idCompraAplicada)
        {
            await AplicarPagoALaCompraAsync(
                idTenant, pago, idCompraAplicada, compra, OrigenAplicacionPago.PagoDeCompra, idEmpleado, momento, ct);
        }

        // stage-15-cc-proveedores-ledger, Slice 3 (design decisión 7, tasks.md task 3.1): el
        // movimiento `pago` va DESPUÉS de SaveChangesAsync — id_pago es identity, recién existe
        // acá — y es el ÚLTIMO lock de fila (for update) antes del commit. El predicado es
        // ServicioDeSaldoDeProveedor.cs:39-43 VERBATIM (la fórmula retirada que este ledger
        // reemplaza): categoría proveedor Y id_proveedor no nulo. `idProveedor` ya es el valor
        // RESUELTO (derivado por ExigirCompraLigableAsync cuando la solicitud no lo trae) — el
        // movimiento usa el mismo valor que la fila guarda, nunca el crudo de la solicitud.
        if (solicitud.Categoria == CategoriaPago.Proveedor && idProveedor is { } idProveedorDelPago)
        {
            await EscribirPagoAProveedorAsync(
                idTenant, idProveedorDelPago, solicitud.IdPuntoVenta, plan.Total, pago, idEmpleado, momento, ct);
        }

        if (solicitud.OrigenFondos == OrigenFondosPago.Tesoreria)
        {
            await EscribirMovimientoDeTesoreriaAsync(idTenant, idEmpresa, pago, idEmpleado, momento, ct);
        }

        await ReconciliarDebitosEnCuentasAsync(idTenant, pago, idEmpleado, momento, ct);

        await transaccion.CommitAsync(ct);

        return new PagoInsertado(pago, Repetido: false);
    }

    /// <summary>stage-gastos-admin-retroactivos (PR3): mismo protocolo exacto que <see
    /// cref="InsertarPagoAsync"/> (locks de fila primero, advisory de tesorería de la empresa al
    /// final) MENOS el turno — acá no hay ningún turno que lockear/re-chequear (owner's use case
    /// 2: el pago administrativo nunca pasa por un turno). Orden: compra ligada <c>FOR UPDATE</c>
    /// (si aplica) → insert del pago → pago a proveedor (si aplica, su propio lock de fila) →
    /// movimiento de tesorería (advisory de empresa, ÚLTIMO) → commit. <see
    /// cref="Pago.OrigenFondos"/> es SIEMPRE <see cref="OrigenFondosPago.Tesoreria"/> acá (spec:
    /// "never from a POS drawer") — nunca condicional como en <see cref="InsertarPagoAsync"/>.
    ///
    /// <paramref name="fechaDeNegocio"/> (posiblemente retroactiva) es la ÚNICA que persiste en
    /// <c>Pago.Fecha</c>; el movimiento de tesorería y el pago a proveedor llevan <paramref
    /// name="momento"/> (el instante REAL del alta) — decisión documentada en el doc-comment de
    /// clase de este método más abajo y en <see cref="FechaDeNegocioAInstante"/>: los dos ledgers
    /// se LEEN por <c>fecha</c> (tesorería: por <c>id</c> de cadena, irrelevante; cuenta corriente
    /// de proveedor: <c>ORDER BY fecha DESC, id DESC</c>, <see
    /// cref="Ways.Application.CuentaCorriente.ServicioDeCuentaCorrienteDeProveedor"/>) y el
    /// <c>saldo</c>/<c>final</c> que cada fila graba es el acumulado en el momento REAL del
    /// insert, nunca recalculado para su posición cronológica — grabar una fecha retroactiva en
    /// esos ledgers dejaría un saldo/final "del futuro" apareciendo entre filas más viejas.
    /// <c>Pago.Fecha</c> no tiene ese problema (no es un ledger acumulado, es un documento de
    /// autoría) y por eso sí lleva la fecha real elegida por el admin.</summary>
    private async Task<Pago> InsertarPagoDeAdministracionAsync(
        int idTenant, int idEmpresa, DateTimeOffset fechaDeNegocio, ComandoDePagoDeAdministracion solicitud,
        PlanDeLineasDePago plan, IReadOnlyList<AplicacionSolicitada> aplicaciones, Idempotencia? idempotencia, int idEmpleado,
        DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        await GuardaDeConciliacion.ExigirNoConciliadoAsync(db, idTenant, idEmpresa, fechaDeNegocio, ct);

        var idProveedor = solicitud.IdProveedor;
        CompraBloqueada? compra = null;
        if (solicitud.IdComprobanteCompra is { } idComprobanteCompra)
        {
            compra = await ExigirCompraLigableAsync(idComprobanteCompra, idTenant, idEmpresa, solicitud.IdProveedor, ct);
            idProveedor = compra.IdProveedor;
        }

        // Con aplicaciones las compras se bloquean ANTES de insertar el pago (mismo orden que el alta ligada: compras →
        // proveedor → tesorería) y se aplican después de persistirlo, en esta misma transacción: un fallo deshace también el pago.
        Dictionary<int, CompraBloqueada>? comprasAAplicar = null;
        var idProveedorDeLasCompras = 0;
        if (aplicaciones.Count > 0)
        {
            (comprasAAplicar, idProveedorDeLasCompras) = await BloquearComprasDeLasAplicacionesAsync(aplicaciones, idTenant, ct);
        }

        var pago = await PersistirPagoDeAdministracionAsync(
            idTenant, idEmpresa, fechaDeNegocio, solicitud, plan, idProveedor, compra, idEmpleado, momento, ct, idempotencia);

        if (comprasAAplicar is not null)
        {
            await AplicarSobreComprasBloqueadasAsync(
                idTenant, pago, comprasAAplicar, idProveedorDeLasCompras, aplicaciones, fechaDeNegocio, momento, idEmpleado,
                absorbeRedondeo: true, ct);
        }

        await transaccion.CommitAsync(ct);

        return pago;
    }

    /// <summary>Escrituras del pago administrativo dentro de la transacción del llamador, que ya
    /// tomó el lock de la compra (si hay) y es quien comitea. Las comparten el alta administrativa y
    /// <see cref="PagarCompraAsync"/>: un solo camino de escritura del pago, del pago a proveedor y
    /// del egreso de tesorería. <paramref name="idProveedor"/> ya viene resuelto contra la
    /// compra.</summary>
    private async Task<Pago> PersistirPagoDeAdministracionAsync(
        int idTenant, int idEmpresa, DateTimeOffset fechaDeNegocio, ComandoDePagoDeAdministracion solicitud,
        PlanDeLineasDePago plan, int? idProveedor, CompraBloqueada? compra, int idEmpleado, DateTimeOffset momento,
        CancellationToken ct, Idempotencia? idempotencia = null)
    {
        var pago = new Pago
        {
            IdTenant = idTenant,
            IdEmpresa = idEmpresa,
            Fecha = fechaDeNegocio,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            IdTurnoCaja = null,
            IdEmpleado = idEmpleado,
            Categoria = solicitud.Categoria,
            OrigenFondos = OrigenFondosPago.Tesoreria,
            IdProveedor = idProveedor,
            IdArea = solicitud.IdArea,
            Concepto = solicitud.Concepto,
            Detalle = solicitud.Detalle,
            NumeroFactura = solicitud.NumeroFactura,
            Importe = plan.Total,
            IdComprobanteCompra = solicitud.IdComprobanteCompra,
            ClaveDeIdempotencia = idempotencia?.Clave,
            HuellaDeSolicitud = idempotencia?.Huella,
            CreatedAt = momento,
            UpdatedAt = momento
        };

        db.Pagos.Add(pago);
        await db.SaveChangesAsync(ct);
        await EscribirItemsDelPagoAsync(pago, plan.Lineas, momento, ct);

        if (compra is not null && solicitud.IdComprobanteCompra is { } idCompraAplicada)
        {
            await AplicarPagoALaCompraAsync(
                idTenant, pago, idCompraAplicada, compra, OrigenAplicacionPago.PagoDeCompra, idEmpleado, momento, ct);
        }

        if (solicitud.Categoria == CategoriaPago.Proveedor && idProveedor is { } idProveedorDelPago)
        {
            await EscribirPagoAProveedorAsync(
                idTenant, idProveedorDelPago, solicitud.IdPuntoVenta, plan.Total, pago, idEmpleado, momento, ct);
        }

        // ÚLTIMO lock de esta transacción (mismo criterio que InsertarPagoAsync) — acá no hay
        // ningún lock de turno antes: la compra ligada FOR UPDATE (si aplica) y el pago a proveedor
        // (si aplica) son los únicos locks de fila que pueden preceder a este advisory.
        await EscribirMovimientoDeTesoreriaAsync(idTenant, idEmpresa, pago, idEmpleado, momento, ct);

        await ReconciliarDebitosEnCuentasAsync(idTenant, pago, idEmpleado, momento, ct);

        return pago;
    }

    /// <summary>stage-gastos-origen-fondos-pos (PR2): un pago de origen
    /// <see cref="OrigenFondosPago.Tesoreria"/> se paga DIRECTO del fondo de tesorería de la
    /// empresa, sin pasar por el efectivo del cajón — sigue atado al turno abierto
    /// (<c>pago.IdTurnoCaja</c>, trazabilidad) pero NO afecta ningún arqueo (<see
    /// cref="Ways.Application.Caja.LectorDeMovimientosDelTurno"/> excluye este origen de
    /// <c>pagosPorMedio</c>). Reusa <see cref="EscriturasDeTesoreria"/> — el mismo protocolo
    /// lock+lectura+insert que el cierre — para que la cadena de tesorería tenga un solo escritor
    /// real. <c>Ingreso = 0</c>/<c>Egreso = pago.Importe</c> (design: la tesorería se reduce en el
    /// momento del pago, no se difiere al cierre); <c>Tipo = Pago</c>, <c>IdPago = pago.Id</c>
    /// (único por <c>ux_movimientos_tesoreria_id_pago</c> — este es el ÚNICO call site que puebla
    /// esa columna).</summary>
    private async Task EscribirMovimientoDeTesoreriaAsync(
        int idTenant, int idEmpresa, Pago pago, int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // Último lock de esta transacción, después del turno/compra/proveedor (ver el doc-comment
        // de InsertarPagoAsync) — mismo orden relativo que el cierre, nunca puede formar un ciclo.
        await EscriturasDeTesoreria.TomarLockDeEmpresaAsync(conexion, transaccionCruda, idTenant, idEmpresa, ct);

        await EscriturasDeTesoreria.ApendearAsync(
            db, idTenant, idEmpresa, pago.IdPuntoVenta, momento, TipoMovimientoTesoreria.Pago, pago.IdTurnoCaja,
            pago.Id, pago.Concepto, ingreso: 0m, egreso: pago.Importe, idEmpleado, ct);
    }

    /// <summary>stage-15-cc-proveedores-ledger, Slice 3: el ÚNICO call site de
    /// <see cref="EscriturasDeCuentaCorrienteProveedor"/> para pagos — <c>importe = −importe</c>
    /// (el pago REDUCE el saldo), <c>id_pago</c> = la fila recién flusheada,
    /// <c>id_comprobante_compra</c> = el vínculo del pago (puede ser null: la imputación es
    /// opcional, spec: An Unlinked Proveedor Pago Reduces The Saldo Without Imputación). Misma
    /// conexión/transacción cruda que <see cref="ExigirCompraLigableAsync"/> reutiliza — nunca una
    /// segunda transacción.
    ///
    /// stage-gastos-admin-retroactivos (PR3): parámetros primitivos (no el <c>ComandoDePago</c>
    /// del POS) para que <see cref="InsertarPagoDeAdministracionAsync"/> lo reuse sin duplicar el
    /// SQL — <paramref name="idPuntoVenta"/> viaja nullable (el camino administrativo no siempre
    /// trae uno).</summary>
    private async Task EscribirPagoAProveedorAsync(
        int idTenant, int idProveedor, int? idPuntoVenta, decimal importe, Pago pago, int idEmpleado,
        DateTimeOffset momento, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var nuevoSaldo = await EscriturasDeCuentaCorrienteProveedor.ActualizarSaldoProveedorAsync(
            conexion, transaccionCruda, idTenant, idProveedor, -importe, ct);

        await EscriturasDeCuentaCorrienteProveedor.InsertarMovimientoCcProveedorAsync(
            conexion, transaccionCruda, idTenant, idProveedor, momento, idPuntoVenta, idEmpleado,
            TipoMovimientoCcProveedor.Pago, pago.IdComprobanteCompra, pago.Id, -importe, nuevoSaldo,
            detalle: null, ct);
    }

    /// <summary>design decisión 7: <c>SELECT ... FOR UPDATE</c> crudo sobre el header de la compra
    /// (<see cref="BloquearCompraAsync"/>; exclusivo desde E3-S1b porque el alta calcula el tope de su aplicación
    /// contra las aplicaciones vivas) — cierra el TOCTOU contra una anulación concurrente de la MISMA compra. La
    /// anulación toma el lock EXCLUSIVO del header como su propio primer statement (<c>ServicioDeCompras.
    /// MarcarAnuladaAsync</c>): este pago o bien bloquea y retoma viendo <c>anulada</c> ya
    /// comiteada (<c>409 compra_anulada</c>), o gana la carrera y queda simplemente visible para
    /// la anulación que llega después — ambos estados representables, ninguno corrupto. Devuelve la compra: su
    /// <c>id_proveedor</c> se usa para derivarlo cuando el request no lo trae (spec:
    /// pagos / A Comprobante Compra Link — <c>id_proveedor</c> ausente se deriva, distinto se
    /// rechaza), y el total y el punto de venta para el tope de la aplicación.</summary>
    private async Task<CompraBloqueada> ExigirCompraLigableAsync(
        int idComprobanteCompra, int idTenant, int idEmpresaDelPago, int? idProveedorSolicitado, CancellationToken ct)
    {
        var compra = await BloquearCompraAsync(idComprobanteCompra, idTenant, ct);
        await ExigirCompraDeLaEmpresaAsync(compra, idEmpresaDelPago, ct);

        if (idProveedorSolicitado is { } solicitado && solicitado != compra.IdProveedor)
        {
            throw new ErrorDominio(
                "proveedor_no_coincide_con_la_compra",
                "El proveedor indicado no coincide con el proveedor de la compra.", 400);
        }

        return compra;
    }

    /// <summary>Todo vínculo NUEVO de un pago a una compra (alta del POS, alta administrativa y vinculación posterior)
    /// exige que la compra sea de la empresa del pago: <c>400 compra_de_otra_empresa</c>. Los vínculos heredados entre
    /// empresas siguen siendo válidos y cuentan en lo pagado (la función de la base ya no exige la misma empresa).
    /// dangling-fk-read-models no aplica: <c>PuntosVenta</c> no tiene baja lógica sobre <c>id_empresa</c> y toda compra
    /// confirmada ya validó su punto de venta al crearse.</summary>
    private async Task ExigirCompraDeLaEmpresaAsync(CompraBloqueada compra, int idEmpresaDelPago, CancellationToken ct)
    {
        var idEmpresaDeLaCompra = await db.PuntosVenta
            .Where(pv => pv.Id == compra.IdPuntoVenta)
            .Select(pv => pv.IdEmpresa)
            .FirstAsync(ct);

        if (idEmpresaDeLaCompra != idEmpresaDelPago)
        {
            throw new ErrorDominio(
                "compra_de_otra_empresa", "La compra indicada pertenece a otra empresa.", 400);
        }
    }

    /// <summary>E3-S1b, doble escritura: junto con cada vínculo <c>pagos.id_comprobante_compra</c> se escribe la
    /// aplicación del pago a la compra, con tope en el saldo de la compra según sus aplicaciones VIVAS (único cálculo
    /// del saldo: la lectura nace acá, después del lock exclusivo de la compra que tomó el llamador). Un tope en 0 no
    /// escribe nada: el vínculo queda y el excedente del pago queda disponible; si la compra libera lugar después, el
    /// administrador lo aplica de forma explícita (nada se reaplica solo). Un pago que no es de categoría proveedor o es de
    /// otro proveedor no escribe aplicación: el vínculo heredado se conserva, sin aplicación. La empresa no es una
    /// condición: los vínculos heredados entre empresas se aplican igual.</summary>
    private async Task AplicarPagoALaCompraAsync(
        int idTenant, Pago pago, int idComprobanteCompra, CompraBloqueada compra, OrigenAplicacionPago origen,
        int idEmpleado, DateTimeOffset momento, CancellationToken ct, decimal? disponibleDelPago = null)
    {
        if (pago.Categoria != CategoriaPago.Proveedor || pago.IdProveedor != compra.IdProveedor)
        {
            return;
        }

        // Lo pagado incluye lo perdonado por redondeo: una compra cerrada en cero no tiene lugar.
        var pagado = (await LectorDePagadoPorCompra.LeerAsync(db, [idComprobanteCompra], ct))
            .GetValueOrDefault(idComprobanteCompra, 0m);

        var importe = Math.Min(disponibleDelPago ?? pago.Importe, compra.Total - pagado);
        if (importe <= 0m)
        {
            return;
        }

        // Solo la vinculación de un pago existente (que ya pudo aplicarse a esta misma compra) pasa el disponible: hay una
        // sola aplicación viva por par, así que se la agranda en vez de insertar otra.
        if (disponibleDelPago is not null)
        {
            var existente = await db.AplicacionesPago
                .FirstOrDefaultAsync(a => a.IdPago == pago.Id && a.IdComprobanteCompra == idComprobanteCompra, ct);
            if (existente is not null)
            {
                existente.Importe += importe;
                existente.UpdatedAt = momento;
                await db.SaveChangesAsync(ct);
                return;
            }
        }

        db.AplicacionesPago.Add(new AplicacionPago
        {
            IdTenant = idTenant,
            IdPago = pago.Id,
            IdComprobanteCompra = idComprobanteCompra,
            Importe = importe,
            Origen = origen,
            IdEmpleado = idEmpleado,
            Fecha = momento,
            CreatedAt = momento,
            UpdatedAt = momento
        });
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Edición de un pago con el importe nuevo ya asignado y todas sus compras bloqueadas por el llamador.
    /// Si las aplicaciones vivas superan el importe nuevo se recortan, la más nueva primero (fecha y id descendentes):
    /// se dan de baja las que entran enteras y se achica la última. Si no hay exceso y el importe subió, la aplicación
    /// del vínculo <c>pagos.id_comprobante_compra</c> crece hasta el aumento, el disponible y el lugar de la compra
    /// (mismas reglas de elegibilidad que <see cref="AplicarPagoALaCompraAsync"/>); crece solo por el aumento para no
    /// rehacer sin querer una desaplicación hecha a propósito. Lo que se libera vuelve al saldo de la compra y no se
    /// reaplica a otros pagos.</summary>
    private async Task AjustarAplicacionesAlNuevoImporteAsync(
        Pago pago, decimal importeAnterior, IReadOnlyList<AplicacionPago> aplicaciones,
        IReadOnlyDictionary<int, CompraBloqueada> comprasBloqueadas, DateTimeOffset momento, CancellationToken ct)
    {
        var aplicado = aplicaciones.Sum(a => a.Importe);
        var exceso = aplicado - pago.Importe;
        if (exceso > 0m)
        {
            var plan = RecorteDeAplicaciones.Planificar(
                aplicaciones.Select(a => new AplicacionARecortar(a.Id, a.Fecha, a.Importe)), pago.Importe);

            foreach (var recorte in plan)
            {
                var aplicacion = aplicaciones.First(a => a.Id == recorte.Id);
                aplicacion.UpdatedAt = momento;

                if (recorte.Baja)
                {
                    aplicacion.DeletedAt = momento;
                }
                else
                {
                    aplicacion.Importe = recorte.ImporteNuevo;
                }
            }

            return;
        }

        var aumento = pago.Importe - importeAnterior;
        if (aumento <= 0m
            || pago.IdComprobanteCompra is not { } idCompraDelVinculo
            || !comprasBloqueadas.TryGetValue(idCompraDelVinculo, out var compra)
            || !compra.Confirmada
            || pago.Categoria != CategoriaPago.Proveedor
            || pago.IdProveedor != compra.IdProveedor)
        {
            return;
        }

        var aplicadoPorOtros = await db.AplicacionesPago
            .Where(a => a.IdComprobanteCompra == idCompraDelVinculo && a.IdPago != pago.Id)
            .SumAsync(a => (decimal?)a.Importe, ct) ?? 0m;

        // Solo crece una aplicación viva: si no hay (se desaplicó o nunca tuvo lugar), la edición no
        // la recrea; el aumento queda disponible y se aplica con la ruta explícita.
        var existente = aplicaciones.FirstOrDefault(a => a.IdComprobanteCompra == idCompraDelVinculo);
        if (existente is null)
        {
            return;
        }

        var perdonadoPorRedondeo = -await RedondeoDeProveedor.NetoDeLaCompraAsync(db, idCompraDelVinculo, ct);
        var aplicadoPorNotas = (await LectorDeAplicacionesDeNotaDeCredito.LeerAplicadoALasFacturasAsync(
            db, [idCompraDelVinculo], ct)).GetValueOrDefault(idCompraDelVinculo, 0m);
        var lugar = compra.Total - aplicadoPorOtros - aplicadoPorNotas - existente.Importe - perdonadoPorRedondeo;
        var agregado = Math.Min(Math.Min(aumento, pago.Importe - aplicado), lugar);
        if (agregado <= 0m)
        {
            return;
        }

        existente.Importe += agregado;
        existente.UpdatedAt = momento;
    }

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();

        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    // ---- pagos de sueldo de un pago de personal -------------------------------------------

    /// <summary>Validaciones previas a la transacción de un pago de personal, con las mismas reglas y los
    /// mismos códigos que los pagos que el pago reemplaza: con origen tesorería, las del alta administrativa
    /// (empresa 404, punto de venta opcional de esa empresa, medio de pago visible y que no sea cuenta
    /// corriente, fecha no futura en la zona de la empresa); con origen cajón, las del alta del POS (punto de
    /// venta 404 y turno abierto 409). El pago solo de descuento no tiene origen y solo resuelve el punto de
    /// venta y la fecha. Este método no escribe nada.</summary>
    public async Task<EntornoDePagoDeSueldo> PrepararPagosDeSueldoAsync(
        OrigenFondosPago? origenFondos, int? idEmpresa, int? idPuntoVenta, DateOnly? fecha, bool exigirHoy,
        IReadOnlyCollection<int> idsMedioPago, CancellationToken ct = default)
    {
        var momento = reloj.Ahora;
        int idEmpresaResuelta;
        int? idPuntoVentaResuelto = null;

        if (origenFondos == OrigenFondosPago.Tesoreria)
        {
            idEmpresaResuelta = (await ResolverEmpresaAsync(idEmpresa!.Value, ct)).Id;
            if (idPuntoVenta is { } idPuntoVentaPedido)
            {
                await ExigirPuntoVentaDeLaEmpresaAsync(idPuntoVentaPedido, idEmpresaResuelta, ct);
                idPuntoVentaResuelto = idPuntoVentaPedido;
            }
        }
        else
        {
            var puntoVenta = await ResolverPuntoVentaAsync(idPuntoVenta!.Value, ct);
            idEmpresaResuelta = puntoVenta.IdEmpresa;
            idPuntoVentaResuelto = puntoVenta.Id;
        }

        int? idTurnoCaja = null;
        if (origenFondos == OrigenFondosPago.CajaTurno)
        {
            idTurnoCaja = (await servicioDeTurnos.ResolverTurnoAbiertoAsync(idPuntoVentaResuelto!.Value, ct)).Id;
        }

        var nombresDeMedios = new Dictionary<int, string>();
        foreach (var idMedioPago in idsMedioPago.Distinct())
        {
            nombresDeMedios[idMedioPago] = (await ExigirMedioPagoValidoAsync(idMedioPago, ct)).Nombre;
        }

        var zona = await ResolverZonaAsync(idEmpresaResuelta, idPuntoVentaResuelto, ct);
        var hoy = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(momento, zona).DateTime);
        var fechaDelPago = fecha ?? hoy;
        if (exigirHoy && fechaDelPago != hoy)
        {
            throw new ErrorDominio(
                "fecha_no_es_hoy", "Un pago de personal desde el POS se registra siempre con la fecha de hoy.", 400);
        }

        ExigirFechaNoFutura(fechaDelPago, momento, zona);

        return new EntornoDePagoDeSueldo(
            idEmpresaResuelta, idPuntoVentaResuelto, idTurnoCaja, fechaDelPago,
            FechaDeNegocioAInstante(fechaDelPago, zona, momento), nombresDeMedios);
    }

    /// <summary>Un solo pago de categoría sueldos con un ítem por línea de dinero, dentro de la transacción del
    /// llamador, que ya tomó el lock del turno (origen cajón) y es quien comitea. Es el mismo camino de escritura que
    /// el alta del POS y el alta administrativa: el pago del cajón entra al arqueo del turno por sus ítems y su origen
    /// (<see cref="LectorDeMovimientosDelTurno"/>) y el de tesorería escribe un único egreso por el total encadenado con
    /// <see cref="EscribirMovimientoDeTesoreriaAsync"/>, cuyo advisory de la empresa es el ÚLTIMO lock de la
    /// transacción. El pago de cajón lleva el instante real como fecha, igual que el del POS; el de tesorería, la
    /// fecha de negocio elegida. El pago apunta al movimiento <c>pago</c> del libro de personal y la referencia de cada
    /// línea vive solo en su ítem; la cabecera no lleva detalle.</summary>
    public async Task<PagoDeSueldoPersistido> PersistirPagoDeSueldoAsync(
        int idTenant, EntornoDePagoDeSueldo entorno, OrigenFondosPago origenFondos, string nombreDelPersonal,
        int idMovimientoPersonal, IReadOnlyList<LineaDePagoDePersonal> lineas, int idEmpleado, DateTimeOffset momento,
        CancellationToken ct = default)
    {
        var pago = new Pago
        {
            IdTenant = idTenant,
            IdEmpresa = entorno.IdEmpresa,
            Fecha = origenFondos == OrigenFondosPago.Tesoreria ? entorno.FechaDeNegocio : momento,
            IdPuntoVenta = entorno.IdPuntoVenta,
            IdTurnoCaja = entorno.IdTurnoCaja,
            IdEmpleado = idEmpleado,
            Categoria = CategoriaPago.Sueldos,
            OrigenFondos = origenFondos,
            Concepto = $"Pago de personal: {nombreDelPersonal}",
            Detalle = null,
            Importe = lineas.Sum(l => l.Importe),
            IdMovimientoPersonal = idMovimientoPersonal,
            CreatedAt = momento,
            UpdatedAt = momento
        };

        db.Pagos.Add(pago);
        await db.SaveChangesAsync(ct);

        var items = lineas.Select(linea => new ItemPago
        {
            IdTenant = idTenant,
            IdPago = pago.Id,
            IdMedioPago = linea.IdMedioPago,
            Importe = linea.Importe,
            Referencia = linea.Referencia,
            CreatedAt = momento,
            UpdatedAt = momento
        }).ToList();

        db.ItemsPago.AddRange(items);
        await db.SaveChangesAsync(ct);

        if (origenFondos == OrigenFondosPago.Tesoreria)
        {
            await EscribirMovimientoDeTesoreriaAsync(idTenant, entorno.IdEmpresa, pago, idEmpleado, momento, ct);
        }

        await ReconciliarDebitosEnCuentasAsync(idTenant, pago, idEmpleado, momento, ct);

        return new PagoDeSueldoPersistido(pago, items);
    }

    // ---- resolución interna ---------------------------------------------------------------

    private async Task<PuntoVenta> ResolverPuntoVentaAsync(int idPuntoVenta, CancellationToken ct) =>
        await db.PuntosVenta.FirstOrDefaultAsync(pv => pv.Id == idPuntoVenta, ct)
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant" — mismo criterio que
            // ServicioDeTurnos.ResolverPuntoVentaAsync/ServicioDeStock.ResolverPuntoVentaAsync/
            // ServicioDeVentas.ResolverPuntoVentaAsync.
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");

    /// <summary>judgment-day PR3 follow-up: mismo criterio EXACTO que
    /// <c>ServicioDeCompras.ResolverProveedorAsync</c> — <c>db.Proveedores</c> ya trae el filtro
    /// global de baja lógica, así que un proveedor dado de baja también da 404 acá (OD4: una
    /// referencia NUEVA solo puede apuntar a una fila VISIBLE).</summary>
    private async Task<Proveedor> ResolverProveedorAsync(int idProveedor, CancellationToken ct) =>
        await db.Proveedores.FirstOrDefaultAsync(p => p.Id == idProveedor, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el proveedor {idProveedor}.");

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            // OperacionDePos (capa de API) ya exige un actor de tenant — un actor de plataforma
            // (root) nunca llega hasta acá. Defensa en profundidad, mismo criterio que
            // ServicioDeTurnos.ExigirTenantDeLaSesion.
            ?? throw new InvalidOperationException(
                "ServicioDePagos requiere un actor de tenant; OperacionDePos no admite plataforma.");

    // ---- proyecciones -----------------------------------------------------------------------

    private async Task<int> MedioDeCompatibilidadAsync(int idPago, CancellationToken ct) =>
        await db.ItemsPago
            .Where(i => i.IdPago == idPago && i.DeletedAt == null)
            .OrderBy(i => i.Id)
            .Select(i => i.IdMedioPago)
            .FirstOrDefaultAsync(ct);

    /// <summary>El medio de compatibilidad del pago es el de su ítem vivo de menor id: el de la primera línea.</summary>
    private static PagoRegistrado Proyectar(Pago pago, int idMedioPagoDeCompatibilidad) => new(
        pago.Id,
        pago.IdTurnoCaja,
        pago.IdPuntoVenta,
        pago.Fecha,
        pago.Categoria,
        pago.IdProveedor,
        pago.IdArea,
        pago.Concepto,
        pago.Detalle,
        idMedioPagoDeCompatibilidad,
        pago.NumeroFactura,
        pago.Importe,
        pago.IdEmpleado,
        pago.IdComprobanteCompra,
        pago.OrigenFondos);
}
