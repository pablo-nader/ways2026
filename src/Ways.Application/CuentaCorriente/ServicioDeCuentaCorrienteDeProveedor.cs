using System.Data;
using System.Data.Common;
using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Listados;
using Ways.Application.Pagos;
using Ways.Application.Parametros;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Common;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;

namespace Ways.Application.CuentaCorriente;

/// <summary>
/// El ledger de proveedores: lectura (design.md: Interfaces / Contracts — Application, tasks
/// 4.3-4.4) y el ajuste manual (Slice 5, tasks 5.4, design decisiones 12-15). Header + página de
/// movimientos en un único <c>GET</c>, sin lock (lectura pura) — <c>saldo_resultante</c> es la
/// ÚNICA fuente de la corrida, JAMÁS re-derivada al leer (design decisión 11); solo un ajuste fechado en el pasado
/// la desplaza (<see cref="EscriturasDeCuentaCorrienteProveedor.IntercalarPorFechaAsync"/>). <c>historico</c> gana sobre
/// <c>desde</c>/<c>hasta</c>; si ninguno de los tres viene, aplica el default de último mes —
/// mismo criterio pinneado por <c>ServicioDeCuentaCorriente.ObtenerEstadoDeCuentaAsync</c>
/// (cliente, stage 7). PAGINADA (design decisión 10, <c>state.yaml</c> OD9): <c>CountAsync</c> +
/// <c>Skip/Take</c>, mismo patrón que <c>ServicioDeConsultaDeAuditoria.ConsultarAsync</c> (etapa
/// 14). <see cref="RegistrarAjusteAsync"/> es la ÚNICA escritura de este servicio — el resto de la
/// clase sigue siendo lectura pura.
/// </summary>
public sealed class ServicioDeCuentaCorrienteDeProveedor(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDeParametros parametros)
{
    private static readonly StringComparer ComparadorDeTextos =
        StringComparer.Create(CultureInfo.InvariantCulture, CompareOptions.IgnoreCase | CompareOptions.NumericOrdering);

    public async Task<PaginaDeEstadoDeCuentaDeProveedor> ObtenerEstadoDeCuentaAsync(
        int idProveedor, DateTimeOffset? desde, DateTimeOffset? hasta, bool historico,
        int pagina, int tamanio, string? orden = null, string? direccion = null,
        IReadOnlyCollection<string>? tipos = null, CancellationToken ct = default)
    {
        var ordenPedido = OrdenDeListado.Interpretar(orden, direccion, ClavesDeOrden);
        var tiposPedidos = InterpretarTipos(tipos);

        var saldo = await ResolverSaldoDeProveedorAsync(idProveedor, ct);

        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        DateTimeOffset? desdeEfectivo = null;
        DateTimeOffset? hastaEfectivo = null;
        if (!historico)
        {
            // Un hasta explícito sin desde también recorta la ventana a un mes — mismo criterio
            // que ServicioDeCuentaCorriente.ObtenerEstadoDeCuentaAsync (cliente).
            desdeEfectivo = desde ?? (hasta is { } hastaSinDesde ? hastaSinDesde.AddMonths(-1) : reloj.Ahora.AddMonths(-1));
            hastaEfectivo = hasta;
        }

        var query = ConstruirQuery(idProveedor, desdeEfectivo, hastaEfectivo);
        if (tiposPedidos is not null)
        {
            query = await FiltrarPorTipoAsync(query, tiposPedidos, ct);
        }

        var total = await query.CountAsync(ct);

        var (filas, textos) = ordenPedido is { } pedido && OrdenaPorTexto(pedido.Columna)
            ? await LeerPaginaOrdenadaPorTextoAsync(query, idProveedor, pedido, pagina, tamanio, ct)
            : await LeerPaginaAsync(query, idProveedor, ordenPedido, pagina, tamanio, ct);

        var saldosPendientes = await LeerSaldosPendientesDeComprasAsync(
            filas.Where(f => f.Tipo == TipoMovimientoCcProveedor.Compra && f.IdComprobanteCompra != null)
                .Select(f => f.IdComprobanteCompra!.Value)
                .Distinct()
                .ToList(),
            ct);

        // E6: una compra editada tiene varios asientos `compra` (el de la confirmación y uno por cada edición que cambió
        // su total). El saldo pendiente es de la compra, no de cada asiento: se muestra solo en el más nuevo de cada una.
        var idsDeLosAsientosMasNuevos = await LeerAsientosMasNuevosDeComprasAsync(
            filas.Where(f => f.Tipo == TipoMovimientoCcProveedor.Compra && f.IdComprobanteCompra != null)
                .Select(f => f.IdComprobanteCompra!.Value)
                .Distinct()
                .ToList(),
            ct);

        // Un pago que pasó a otro proveedor deja su asiento en este libro: lo que le queda sin aplicar no es de este.
        var idsDePagos = filas.Where(f => f.Tipo == TipoMovimientoCcProveedor.Pago && f.IdPago != null)
            .Select(f => f.IdPago!.Value)
            .Distinct()
            .ToList();
        var idsDePagosDelProveedor = await db.Pagos
            .Where(p => idsDePagos.Contains(p.Id) && p.Categoria == CategoriaPago.Proveedor && p.IdProveedor == idProveedor)
            .Select(p => p.Id)
            .ToListAsync(ct);
        var disponiblePorPago = await LectorDeDisponiblePorPago.LeerDisponibleAsync(db, idsDePagosDelProveedor, ct);

        var items = filas
            .Select(f =>
            {
                (decimal Pendiente, bool Parcial)? deLaCompra =
                    f.Tipo == TipoMovimientoCcProveedor.Compra && f.IdComprobanteCompra is { } idCompra
                        && idsDeLosAsientosMasNuevos.Contains(f.Id)
                        ? saldosPendientes.GetValueOrDefault(idCompra)
                        : null;
                var texto = textos[f.Id];

                return new MovimientoDeCuentaDeProveedor(
                    f.Id, f.Fecha, f.Tipo, f.Importe, f.SaldoResultante, texto.Detalle, f.IdComprobanteCompra, f.IdPago,
                    f.Tipo == TipoMovimientoCcProveedor.Ajuste
                        ? CalculadorDeEstadoDeCuentaDeProveedor.EtiquetarAjuste(f.IdComprobanteCompra)
                        : null,
                    deLaCompra?.Pendiente,
                    f.Tipo == TipoMovimientoCcProveedor.Pago && f.IdPago is { } idPago
                        && disponiblePorPago.TryGetValue(idPago, out var disponible)
                        ? disponible
                        : null,
                    texto.Comprobante, texto.EsNotaDeCredito, deLaCompra?.Parcial);
            })
            .ToList();

        var disponibleEnPagos = await LectorDeDisponiblePorPago.LeerDisponibleDelProveedorAsync(db, idProveedor, ct);
        var header = new EstadoDeCuentaDeProveedorHeader(idProveedor, saldo, Math.Max(0m, -saldo), disponibleEnPagos);
        return new PaginaDeEstadoDeCuentaDeProveedor(
            header, items, total, pagina, tamanio, historico, desdeEfectivo, hastaEfectivo);
    }

    /// <summary>El id del asiento <c>compra</c> más nuevo, del proveedor actual de la compra, de cada compra de <paramref name="idsCompras"/>, sin importar si
    /// cae dentro de la página que se está leyendo: el saldo pendiente se muestra en ese y no en los anteriores.</summary>
    private async Task<HashSet<int>> LeerAsientosMasNuevosDeComprasAsync(
        IReadOnlyCollection<int> idsCompras, CancellationToken ct)
    {
        if (idsCompras.Count == 0)
        {
            return [];
        }

        // Solo los asientos del proveedor ACTUAL de la compra: tras un cambio de proveedor, la reversa del anterior puede
        // ser la fila más nueva y no debe llevar el saldo pendiente.
        var ids = await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Compra && m.IdComprobanteCompra != null
                && idsCompras.Contains(m.IdComprobanteCompra.Value)
                && db.ComprobantesCompra.Any(c => c.Id == m.IdComprobanteCompra.Value && c.IdProveedor == m.IdProveedor))
            .GroupBy(m => m.IdComprobanteCompra!.Value)
            .Select(grupo => grupo.Max(m => m.Id))
            .ToListAsync(ct);

        return [.. ids];
    }

    /// <summary>Saldo pendiente de las compras de una página, y si ya tiene algo cancelado, con UNA consulta de
    /// total/estado y las de <see cref="LectorDePagadoPorCompra"/> para todas.</summary>
    private async Task<Dictionary<int, (decimal Pendiente, bool Parcial)>> LeerSaldosPendientesDeComprasAsync(
        IReadOnlyCollection<int> idsCompras, CancellationToken ct)
    {
        if (idsCompras.Count == 0)
        {
            return [];
        }

        var compras = await db.ComprobantesCompra
            .Where(c => idsCompras.Contains(c.Id))
            .Select(c => new
            {
                c.Id, c.Estado, c.Total,
                EsNotaDeCredito = db.TiposComprobante.IgnoreQueryFilters(new[] { "BajaLogica" })
                    .Any(t => t.Id == c.IdTipoComprobante && t.Signo < 0)
            })
            .ToListAsync(ct);

        var pagadoPorCompra = await LectorDePagadoPorCompra.LeerAsync(
            db, compras.Where(c => c.Estado == EstadoCompra.Confirmada).Select(c => c.Id).ToList(), ct);

        return compras.ToDictionary(
            c => c.Id,
            c =>
            {
                var pagado = pagadoPorCompra.GetValueOrDefault(c.Id, 0m);
                var pendiente = ReglaDePagoDeCompra.SaldoPendiente(c.Estado, c.EsNotaDeCredito, c.Total, pagado);
                return (pendiente, pendiente > 0m && pagado > 0m);
            });
    }

    /// <summary>
    /// Cláusulas bajo prueba (<c>mutation-proof-tests</c>, design.md:164-172), en orden de daño si
    /// se pierden:
    ///   <c>Where(m => m.IdProveedor == idProveedor)</c> → sin él, el ledger de un proveedor
    ///                                                      filtra otros (cross-tenant/cross-proveedor)
    ///   <c>ThenByDescending(Id)</c> (en <see cref="Ordenar"/>) → con <c>fecha</c> empatada (<c>RelojFijo</c>,
    ///                                                      o confirmar + contramovimiento) la
    ///                                                      paginación duplica y saltea (mutation
    ///                                                      target #25, task 4.16)
    ///   cada <c>if (desde/hasta is { } x)</c>            → un filtro ignorado devuelve de más, en
    ///                                                      silencio (mutation target #26, task 4.17)
    /// El branch <c>historico</c> vs. default de último mes vive en el llamador (no toma
    /// <paramref name="desde"/>/<paramref name="hasta"/> crudos, ya resueltos ahí).
    /// </summary>
    private IQueryable<MovimientoCuentaCorrienteProveedor> ConstruirQuery(
        int idProveedor, DateTimeOffset? desde, DateTimeOffset? hasta)
    {
        var consulta = db.MovimientosCuentaCorrienteProveedor.Where(m => m.IdProveedor == idProveedor);

        if (desde is { } desdeAplicado)
        {
            consulta = consulta.Where(m => m.Fecha >= desdeAplicado);
        }

        if (hasta is { } hastaAplicado)
        {
            consulta = consulta.Where(m => m.Fecha <= hastaAplicado);
        }

        return consulta;
    }

    private static readonly IReadOnlyList<string> TiposFiltrables =
        ["compra", "pago", "notaDeCredito", "ajuste", "redondeo"];

    private static HashSet<string>? InterpretarTipos(IReadOnlyCollection<string>? tipos)
    {
        if (tipos is not { Count: > 0 })
        {
            return null;
        }

        return tipos.All(TiposFiltrables.Contains)
            ? [.. tipos]
            : throw new ErrorDominio(
                "tipo_invalido", $"El tipo de movimiento debe ser uno de: {string.Join(", ", TiposFiltrables)}.", 400);
    }

    /// <summary><c>compra</c> y <c>notaDeCredito</c> se reparten los asientos <c>compra</c> según el signo del tipo del
    /// comprobante. La apertura no tiene filtro propio y queda siempre, cualesquiera sean los pedidos.</summary>
    private async Task<IQueryable<MovimientoCuentaCorrienteProveedor>> FiltrarPorTipoAsync(
        IQueryable<MovimientoCuentaCorrienteProveedor> query, HashSet<string> tipos, CancellationToken ct)
    {
        var tiposDeNotaDeCredito = await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Where(t => t.Signo < 0)
            .Select(t => t.Id)
            .ToListAsync(ct);

        var compra = tipos.Contains("compra");
        var notaDeCredito = tipos.Contains("notaDeCredito");
        var pago = tipos.Contains("pago");
        var ajuste = tipos.Contains("ajuste");
        var redondeo = tipos.Contains("redondeo");

        return query.Where(m =>
            m.Tipo == TipoMovimientoCcProveedor.Apertura
            || (compra && m.Tipo == TipoMovimientoCcProveedor.Compra
                && !db.ComprobantesCompra.Any(c =>
                    c.Id == m.IdComprobanteCompra && tiposDeNotaDeCredito.Contains(c.IdTipoComprobante)))
            || (notaDeCredito && m.Tipo == TipoMovimientoCcProveedor.Compra
                && db.ComprobantesCompra.Any(c =>
                    c.Id == m.IdComprobanteCompra && tiposDeNotaDeCredito.Contains(c.IdTipoComprobante)))
            || (pago && m.Tipo == TipoMovimientoCcProveedor.Pago)
            || (ajuste && m.Tipo == TipoMovimientoCcProveedor.Ajuste)
            || (redondeo && m.Tipo == TipoMovimientoCcProveedor.Redondeo));
    }

    private sealed record Fila(
        int Id, DateTimeOffset Fecha, TipoMovimientoCcProveedor Tipo, decimal Importe, decimal SaldoResultante,
        string? Detalle, int? IdComprobanteCompra, int? IdPago);

    private static IQueryable<Fila> Proyectar(IQueryable<MovimientoCuentaCorrienteProveedor> query) =>
        query.Select(m => new Fila(
            m.Id, m.Fecha, m.Tipo, m.Importe, m.SaldoResultante, m.Detalle, m.IdComprobanteCompra, m.IdPago));

    private Task<IReadOnlyDictionary<int, TextosDeMovimiento>> LeerTextosAsync(
        int idProveedor, IEnumerable<Fila> filas, CancellationToken ct) =>
        LectorDeTextosDeCuentaDeProveedor.LeerAsync(
            db, idProveedor,
            [.. filas.Select(f => new MovimientoARotular(f.Id, f.Tipo, f.Detalle, f.IdComprobanteCompra, f.IdPago))],
            ct);

    private async Task<(List<Fila> Filas, IReadOnlyDictionary<int, TextosDeMovimiento> Textos)> LeerPaginaAsync(
        IQueryable<MovimientoCuentaCorrienteProveedor> query, int idProveedor,
        OrdenDeListado<ColumnaDeOrdenDeCuentaDeProveedor>? orden, int pagina, int tamanio, CancellationToken ct)
    {
        var filas = await Proyectar(Ordenar(query, orden).Skip((pagina - 1) * tamanio).Take(tamanio)).ToListAsync(ct);

        return (filas, await LeerTextosAsync(idProveedor, filas, ct));
    }

    private static bool OrdenaPorTexto(ColumnaDeOrdenDeCuentaDeProveedor columna) => columna
        is ColumnaDeOrdenDeCuentaDeProveedor.Tipo
        or ColumnaDeOrdenDeCuentaDeProveedor.Referencia
        or ColumnaDeOrdenDeCuentaDeProveedor.Detalle;

    /// <summary>Tipo, Comprobante y Detalle son textos armados con varias tablas: para ordenar por lo que la pantalla muestra
    /// se leen TODOS los movimientos filtrados de este proveedor, se arman sus textos y se pagina en memoria. El costo crece
    /// con el libro de un proveedor; las demás columnas ordenan y paginan en la base. Los números dentro del texto ordenan
    /// como números, las celdas vacías van al final en las dos direcciones y el desempate es <c>Id</c> ascendente.</summary>
    private async Task<(List<Fila> Filas, IReadOnlyDictionary<int, TextosDeMovimiento> Textos)> LeerPaginaOrdenadaPorTextoAsync(
        IQueryable<MovimientoCuentaCorrienteProveedor> query, int idProveedor,
        OrdenDeListado<ColumnaDeOrdenDeCuentaDeProveedor> orden, int pagina, int tamanio, CancellationToken ct)
    {
        var todas = await Proyectar(query).ToListAsync(ct);
        var textos = await LeerTextosAsync(idProveedor, todas, ct);

        string? Celda(Fila f) => orden.Columna switch
        {
            ColumnaDeOrdenDeCuentaDeProveedor.Tipo => EtiquetasDeMovimientoDeCuenta.TextoDeTipoDeProveedor(
                f.Tipo, f.IdComprobanteCompra, textos[f.Id].EsNotaDeCredito),
            ColumnaDeOrdenDeCuentaDeProveedor.Referencia => textos[f.Id].Comprobante,
            _ => textos[f.Id].Detalle,
        };

        var vaciasAlFinal = todas.OrderBy(f => Celda(f) is null);
        var ordenadas = orden.Descendente
            ? vaciasAlFinal.ThenByDescending(Celda, ComparadorDeTextos)
            : vaciasAlFinal.ThenBy(Celda, ComparadorDeTextos);

        return (ordenadas.ThenBy(f => f.Id).Skip((pagina - 1) * tamanio).Take(tamanio).ToList(), textos);
    }

    /// <summary>Sin orden pedido: fecha e <c>Id</c> descendentes (el orden de siempre del libro). Por fecha, <c>Id</c> desempata
    /// en la misma dirección, así se sigue la corrida del saldo; por cualquier otra columna, <c>Id</c> ascendente. Ordenar
    /// nunca recalcula nada, cada fila conserva el saldo resultante guardado. Debe es el importe positivo y Haber el valor absoluto del negativo; la celda vacía va al final en las dos
    /// direcciones. Las columnas de texto no pasan por acá (<see cref="LeerPaginaOrdenadaPorTextoAsync"/>).</summary>
    private static IOrderedQueryable<MovimientoCuentaCorrienteProveedor> Ordenar(
        IQueryable<MovimientoCuentaCorrienteProveedor> query, OrdenDeListado<ColumnaDeOrdenDeCuentaDeProveedor>? orden)
    {
        if (orden is not { } pedido)
        {
            return query.OrderByDescending(m => m.Fecha).ThenByDescending(m => m.Id);
        }

        var desc = pedido.Descendente;
        if (pedido.Columna == ColumnaDeOrdenDeCuentaDeProveedor.Fecha)
        {
            var porFecha = OrdenarPor.Clave(query, m => m.Fecha, desc);
            return desc ? porFecha.ThenByDescending(m => m.Id) : porFecha.ThenBy(m => m.Id);
        }

        var ordenado = pedido.Columna switch
        {
            ColumnaDeOrdenDeCuentaDeProveedor.Importe => OrdenarPor.Clave(query, m => m.Importe, desc),
            ColumnaDeOrdenDeCuentaDeProveedor.Debe => OrdenarPor.ClaveConVacios(
                query, m => m.Importe > 0m ? (decimal?)m.Importe : null, desc),
            ColumnaDeOrdenDeCuentaDeProveedor.Haber => OrdenarPor.ClaveConVacios(
                query, m => m.Importe < 0m ? (decimal?)-m.Importe : null, desc),
            ColumnaDeOrdenDeCuentaDeProveedor.SaldoResultante => OrdenarPor.Clave(query, m => m.SaldoResultante, desc),
            _ => query.OrderByDescending(m => m.Fecha),
        };

        return ordenado.ThenBy(m => m.Id);
    }

    public static readonly IReadOnlyDictionary<string, ColumnaDeOrdenDeCuentaDeProveedor> ClavesDeOrden =
        new Dictionary<string, ColumnaDeOrdenDeCuentaDeProveedor>(StringComparer.Ordinal)
        {
            ["fecha"] = ColumnaDeOrdenDeCuentaDeProveedor.Fecha,
            ["tipo"] = ColumnaDeOrdenDeCuentaDeProveedor.Tipo,
            ["referencia"] = ColumnaDeOrdenDeCuentaDeProveedor.Referencia,
            ["detalle"] = ColumnaDeOrdenDeCuentaDeProveedor.Detalle,
            ["importe"] = ColumnaDeOrdenDeCuentaDeProveedor.Importe,
            ["debe"] = ColumnaDeOrdenDeCuentaDeProveedor.Debe,
            ["haber"] = ColumnaDeOrdenDeCuentaDeProveedor.Haber,
            ["saldoResultante"] = ColumnaDeOrdenDeCuentaDeProveedor.SaldoResultante,
        };

    /// <summary>ADR-8: mismo 404 para "no existe" y "es de otro tenant" — mismo criterio que
    /// <c>ServicioDeSaldoDeProveedor.ResolverProveedorAsync</c>, pero trae <c>Saldo</c> en la misma
    /// consulta (esta lectura lo necesita para el header; aquella solo necesita existencia).
    /// <see cref="RegistrarAjusteAsync"/> REUSA este mismo método para su propio 404 de proveedor
    /// (misma clase, mismo guard — nunca un segundo <c>ResolverProveedorAsync</c> paralelo).</summary>
    private async Task<decimal> ResolverSaldoDeProveedorAsync(int idProveedor, CancellationToken ct)
    {
        var proveedor = await db.Proveedores
            .Where(p => p.Id == idProveedor)
            .Select(p => new { p.Saldo })
            .FirstOrDefaultAsync(ct);

        if (proveedor is null)
        {
            throw ErrorDominio.NoEncontrado($"No existe el proveedor {idProveedor}.");
        }

        return proveedor.Saldo;
    }

    // ==== Ajuste manual (Slice 5, design decisiones 12-15, Transactions — AJUSTE MANUAL) =========

    /// <summary>
    /// Design: Transactions — AJUSTE MANUAL (orden pineado: "fuera: ReglaDeAjusteDeCuenta …
    /// proveedor (404 ADR-8) … PV (404)"). Sin turno (design decisión 14: no mueve plata física ni
    /// aporta término al arqueo — mismo criterio que <c>ServicioDeCuentaCorriente.RegistrarAjusteAsync</c>,
    /// cliente, stage 7). El DTO no tiene <c>tipo</c> ni <c>idComprobanteCompra</c> — el movimiento
    /// escrito SIEMPRE lleva <c>id_comprobante_compra IS NULL</c> (spec: "Manual Ajuste Requires A
    /// Detalle Under A Dedicated Policy" — la marca estructural que lo distingue del
    /// contramovimiento de anulación, que sí lo lleva).</summary>
    public async Task<MovimientoDeCuentaDeProveedor> RegistrarAjusteAsync(
        int idProveedor, SolicitudDeAjusteDeProveedor solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        // 1. ReglaDeAjusteDeCuenta — pura, corre ANTES de cualquier consulta a la base (spec:
        // "A manual ajuste with no detalle is rejected" — "rejected before any write").
        ReglaDeAjusteDeCuenta.Validar(solicitud.Importe, solicitud.Detalle);
        var detalleNormalizado = solicitud.Detalle!.Trim();

        // 2. Proveedor — 404 ADR-8, reusando el mismo guard que el estado de cuenta.
        await ResolverSaldoDeProveedorAsync(idProveedor, ct);

        // 3. Punto de venta — provenance, no autoridad (design decisión 14); 404 ANTES de la
        // transacción sin turno (mismo orden que ServicioDePagos.cs:28-31 / ServicioDeCuentaCorriente,
        // cliente: un PV apócrifo tiene que dar 404, nunca abrir una transacción para nada).
        var puntoVenta = await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);

        // 4. Fecha elegida, juzgada en la zona del punto de venta; sin ella, el instante actual.
        var fecha = solicitud.Fecha is { } elegida
            ? ReglaDeFechaDeAjuste.Instante(elegida, momento, await ResolverZonaAsync(puntoVenta, ct))
            : momento;

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarAjusteAsync(
                idTenant, idEmpleado, fecha, retroactivo: fecha < momento, idProveedor, puntoVenta.Id, solicitud.Importe,
                detalleNormalizado, ct));
    }

    private async Task<TimeZoneInfo> ResolverZonaAsync(PuntoVenta puntoVenta, CancellationToken ct)
    {
        var resuelto = await parametros.ResolverAsync(
            ParametroConocido.ZonaHoraria.Clave, puntoVenta.IdEmpresa, puntoVenta.Id, ct);

        return TimeZoneInfo.FindSystemTimeZoneById(JsonSerializer.Deserialize<string>(resuelto.Valor)!);
    }

    private async Task<MovimientoDeCuentaDeProveedor> EjecutarAjusteAsync(
        int idTenant, int idEmpleado, DateTimeOffset fecha, bool retroactivo, int idProveedor, int idPuntoVenta,
        decimal importe, string detalle, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 1. Saldo — el único lock de la transacción (design: Transactions, AJUSTE MANUAL — "sin
        // turno_caja/comprobantes_compra/lotes/stock que lockear antes, proveedores es el único").
        var nuevoSaldo = await EscriturasDeCuentaCorrienteProveedor.ActualizarSaldoProveedorAsync(
            conexion, transaccionCruda, idTenant, idProveedor, importe, ct);

        var saldoResultante = retroactivo
            ? await EscriturasDeCuentaCorrienteProveedor.IntercalarPorFechaAsync(
                conexion, transaccionCruda, idTenant, idProveedor, fecha, importe, nuevoSaldo, ct)
            : nuevoSaldo;

        // 2. Movimiento — id_comprobante_compra e id_pago NULL (marca estructural: es un ajuste
        // manual, nunca un contramovimiento de anulación ni un pago).
        var idMovimiento = await EscriturasDeCuentaCorrienteProveedor.InsertarMovimientoCcProveedorAsync(
            conexion, transaccionCruda, idTenant, idProveedor, fecha, idPuntoVenta, idEmpleado,
            TipoMovimientoCcProveedor.Ajuste, idComprobanteCompra: null, idPago: null, importe, saldoResultante,
            detalle, ct);

        await transaccion.CommitAsync(ct);

        return new MovimientoDeCuentaDeProveedor(
            idMovimiento, fecha, TipoMovimientoCcProveedor.Ajuste, importe, saldoResultante, detalle,
            IdComprobanteCompra: null, IdPago: null, Etiqueta: EtiquetaDeAjuste.Manual);
    }

    /// <summary>ADR-8: mismo 404 para "no existe" y "es de otro tenant" — mismo criterio que
    /// <c>ServicioDePagos.ResolverPuntoVentaAsync</c>/<c>ServicioDeCuentaCorriente.ResolverPuntoVentaAsync</c>
    /// (cliente).</summary>
    private async Task<PuntoVenta> ResolverPuntoVentaAsync(int idPuntoVenta, CancellationToken ct) =>
        await db.PuntosVenta.FirstOrDefaultAsync(pv => pv.Id == idPuntoVenta, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();

        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            // OperacionDePos/SupervisionDeCuentaDeProveedor (capa de API) ya exigen un actor de
            // tenant — un actor de plataforma (root) nunca llega hasta acá. Defensa en
            // profundidad, mismo criterio que ServicioDePagos.ExigirTenantDeLaSesion.
            ?? throw new InvalidOperationException(
                "ServicioDeCuentaCorrienteDeProveedor requiere un actor de tenant; las policies de este servicio no admiten plataforma.");
}
