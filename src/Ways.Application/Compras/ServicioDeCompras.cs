using System.Data;
using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Composicion;
using Ways.Application.CuentaCorriente;
using Ways.Application.Exportacion;
using Ways.Application.Familias;
using Ways.Application.Listados;
using Ways.Application.Pagos;
using Ways.Application.Parametros;
using Ways.Application.Precios;
using Ways.Application.Stock;
using Ways.Domain.Articulos;
using Ways.Domain.Auditoria;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Stock;
using Ways.Domain.Usuarios;

namespace Ways.Application.Compras;

/// <summary>
/// Ciclo de vida del comprobante de compra — el centerpiece de stage-8 (design: Technical
/// Approach, "the document header row is the serialization point of every state transition of
/// una compra"). Dedicado (no reusa ningún ABM), mismo criterio que
/// <see cref="Ways.Application.Ventas.ServicioDeVentas"/>: <see cref="ConfirmarAsync"/> y
/// <see cref="AnularAsync"/> son el único punto de escritura de <c>movimientos_stock</c>
/// (<c>motivo = compra/anulacion</c>) y de <c>articulos.costo_nominal</c> de esta etapa.
///
/// El stock (movimiento, agregado y lote) se escribe con <see cref="EscritorDeStock"/>, el único escritor del sistema,
/// sobre la sucursal de la caja de recepción.
///
/// stage-12-lotes-vencimientos, Slice 5 (design: Write site 2 — recepción): <see
/// cref="ServicioDeLotes"/> se consume por su API pública ESTÁTICA
/// (<c>ServicioDeLotes.ResolverOCrearAsync</c>, mismo criterio que el APPLY-RUN NOTE de la task
/// 3.1 — no requiere una instancia inyectada) bajo la misma <c>conexion</c>/<c>transaccionCruda</c>
/// que ya sostiene el lock del header (design decisión 3: lotes antes que stock). <c>ServicioDeLotes</c>
/// NO se modifica desde acá — API pública tal como quedó en Slice 3.
///
/// Familias de artículos (doc 10 §3): <see cref="ConfirmarAsync"/> toma el lock de membresía de familias
/// compartido como primera sentencia de su transacción y replica el costo de cada línea que lo actualiza a todos
/// los miembros vivos de la familia de su artículo; <see cref="AplicarPrecioSugeridoAsync"/> intenta aplicar, de
/// las líneas de una misma familia, solo la de mayor orden.
/// </summary>
public partial class ServicioDeCompras(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDePrecios servicioDePrecios,
    ServicioDeParametros servicioDeParametros, ILogger<ServicioDeCompras>? log = null)
{
    // ---- lectura --------------------------------------------------------------------------------

    public async Task<CompraDetalle> ObtenerAsync(int id, CancellationToken ct = default)
    {
        var comprobante = await BuscarComprobanteAsync(id, ct);
        var items = await db.ItemsComprobanteCompra
            .Where(i => i.IdComprobanteCompra == id)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);
        var alicuotas = await db.AlicuotasComprobanteCompra
            .Where(a => a.IdComprobanteCompra == id)
            .ToListAsync(ct);
        var percepciones = await db.PercepcionesComprobanteCompra
            .Where(x => x.IdComprobanteCompra == id)
            .ToListAsync(ct);

        var pagado = (await LectorDePagadoPorCompra.LeerAsync(db, [id], ct)).GetValueOrDefault(id, 0m);
        var esNotaDeCredito = await EsNotaDeCreditoAsync(comprobante.IdTipoComprobante, ct);

        return Proyectar(comprobante, items, alicuotas, percepciones, pagado, esNotaDeCredito);
    }

    /// <summary>El signo es del tipo, un catálogo global: se lee sin el filtro de baja lógica para que dar de baja un
    /// tipo no devuelva sus notas de crédito al signo positivo.</summary>
    private async Task<bool> EsNotaDeCreditoAsync(int idTipoComprobante, CancellationToken ct) =>
        await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Where(t => t.Id == idTipoComprobante)
            .Select(t => t.Signo < 0)
            .FirstOrDefaultAsync(ct);

    public async Task<PaginaDeCompras> ListarAsync(
        FiltrosDeListadoDeCompras? filtros = null,
        int pagina = 1,
        int tamanio = 25,
        string? orden = null,
        string? direccion = null,
        CancellationToken ct = default)
    {
        var ordenPedido = OrdenDeListado.Interpretar(orden, direccion, ClavesDeOrden);

        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        var filas = await ConstruirFilasAsync(filtros ?? new FiltrosDeListadoDeCompras(), ct);

        var total = await filas.CountAsync(ct);

        var vigentes = filas.Where(f => f.Estado != EstadoCompra.Anulada);
        var totalImporte = await vigentes.SumAsync(f => f.TotalConSigno, ct);
        var totalPendiente = await vigentes.SumAsync(f => f.Saldo, ct);

        var filasDePagina = await Ordenar(filas, ordenPedido)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .ToListAsync(ct);

        return new PaginaDeCompras(await CompletarAsync(filasDePagina, ct), total, pagina, tamanio, totalImporte, totalPendiente);
    }

    /// <summary>Sin orden pedido: fecha del comprobante descendente (las compras sin fecha, al final) e <c>Id</c>
    /// descendente. Con orden: la columna pedida y SIEMPRE <c>Id</c> ascendente como desempate. El número ordena por
    /// el número externo (una compra sin número, que la pantalla rotula con su id, va al final en las dos
    /// direcciones); proveedor y tipo, por lo que muestra la celda (nombre de fantasía o razón social, código); un
    /// proveedor dado de baja o con FK colgante no entra en la clave (<c>db.Proveedores</c> ya excluye las bajas) y
    /// va al final; el estado, por su etiqueta. El total ordena por el importe con signo que muestra la pantalla (la
    /// nota de crédito resta); el estado de pago (pagada, pendiente, y al final lo que no lo tiene) y el pendiente,
    /// por los valores calculados en la consulta, los mismos que devuelve la fila.</summary>
    private IOrderedQueryable<FilaDeCompra> Ordenar(
        IQueryable<FilaDeCompra> query, OrdenDeListado<ColumnaDeOrdenDeCompras>? orden)
    {
        if (orden is not { } pedido)
        {
            return OrdenarPor.ClaveConVacios(query, f => f.FechaComprobante, descendente: true)
                .ThenByDescending(f => f.Id);
        }

        var desc = pedido.Descendente;
        var ordenado = pedido.Columna switch
        {
            ColumnaDeOrdenDeCompras.Numero => OrdenarPor.ClaveConVacios(query, f => f.NumeroExterno, desc),
            ColumnaDeOrdenDeCompras.Proveedor => OrdenarPor.ClaveConVacios(
                query,
                f => db.Proveedores.Where(p => p.Id == f.IdProveedor)
                    .Select(p => p.NombreFantasia != null && p.NombreFantasia.Trim() != "" ? p.NombreFantasia.Trim() : p.RazonSocial)
                    .FirstOrDefault(),
                desc),
            ColumnaDeOrdenDeCompras.Tipo => OrdenarPor.ClaveConVacios(
                query,
                f => db.TiposComprobante.Where(t => t.Id == f.IdTipoComprobante).Select(t => t.Codigo).FirstOrDefault(),
                desc),
            ColumnaDeOrdenDeCompras.Estado => OrdenarPor.Clave(
                query, EtiquetaPorCaso.Selector((FilaDeCompra f) => f.Estado, EtiquetasDeEstadoDeDocumento.Compra), desc),
            ColumnaDeOrdenDeCompras.EstadoPago => OrdenarPor.ClaveConVacios(query, f => f.RangoDePago, desc),
            ColumnaDeOrdenDeCompras.FechaComprobante => OrdenarPor.ClaveConVacios(query, f => f.FechaComprobante, desc),
            ColumnaDeOrdenDeCompras.FechaRecepcion => OrdenarPor.ClaveConVacios(query, f => f.FechaRecepcion, desc),
            ColumnaDeOrdenDeCompras.Total => OrdenarPor.Clave(query, f => f.TotalConSigno, desc),
            ColumnaDeOrdenDeCompras.Pendiente => OrdenarPor.Clave(query, f => f.Saldo, desc),
            _ => OrdenarPor.ClaveConVacios(query, f => f.FechaComprobante, descendente: true),
        };

        return ordenado.ThenBy(f => f.Id);
    }

    public static readonly IReadOnlyDictionary<string, ColumnaDeOrdenDeCompras> ClavesDeOrden =
        new Dictionary<string, ColumnaDeOrdenDeCompras>(StringComparer.Ordinal)
        {
            ["numero"] = ColumnaDeOrdenDeCompras.Numero,
            ["proveedor"] = ColumnaDeOrdenDeCompras.Proveedor,
            ["tipo"] = ColumnaDeOrdenDeCompras.Tipo,
            ["estado"] = ColumnaDeOrdenDeCompras.Estado,
            ["estadoPago"] = ColumnaDeOrdenDeCompras.EstadoPago,
            ["fechaComprobante"] = ColumnaDeOrdenDeCompras.FechaComprobante,
            ["fechaRecepcion"] = ColumnaDeOrdenDeCompras.FechaRecepcion,
            ["total"] = ColumnaDeOrdenDeCompras.Total,
            ["pendiente"] = ColumnaDeOrdenDeCompras.Pendiente,
        };

    /// <summary>stage-11-exportacion-reportes (Slice 3, design decisión 7): mismo criterio que
    /// <c>ServicioDeVentas.ListarParaExportacionAsync</c> — <see cref="ConstruirFilasAsync"/>
    /// compartido, <c>Contar → refuse → lectura única con <c>.Take(topeDeFilas + 1)</c></c>. El
    /// segundo <see cref="GuardaDeTope.Exigir"/> es el backstop de carrera contra un
    /// <c>COUNT(*)</c> desactualizado.</summary>
    public async Task<IReadOnlyList<CompraListada>> ListarParaExportacionAsync(
        FiltrosDeListadoDeCompras filtros, int topeDeFilas, CancellationToken ct = default)
    {
        var filas = await ConstruirFilasAsync(filtros, ct);

        var cantidad = await filas.CountAsync(ct);
        GuardaDeTope.Exigir(cantidad, topeDeFilas);

        var items = await filas
            .OrderByDescending(f => f.Id)
            .Take(topeDeFilas + 1)
            .ToListAsync(ct);

        GuardaDeTope.Exigir(items.Count, topeDeFilas);

        return await CompletarAsync(items, ct);
    }

    /// <summary>Una compra del listado con lo que se calcula en la consulta: el importe con signo (la nota de crédito
    /// resta), el saldo pendiente y el rango del estado de pago (0 pagada, 1 pendiente, <c>null</c> si no es una compra
    /// confirmada que se paga). Es la definición que usa el listado para esos tres valores: el filtro, el orden, los
    /// totales y la fila leen de acá. La regla de dominio (<c>ReglaDePagoDeCompra</c>) sigue siendo la del detalle.</summary>
    private sealed class FilaDeCompra
    {
        public int Id { get; init; }
        public int IdProveedor { get; init; }
        public int IdTipoComprobante { get; init; }
        public string? NumeroExterno { get; init; }
        public EstadoCompra Estado { get; init; }
        public DateTimeOffset? FechaRecepcion { get; init; }
        public DateOnly? FechaComprobante { get; init; }
        public OrigenCompra Origen { get; init; }
        public decimal Total { get; init; }
        public decimal TotalConSigno { get; init; }
        public decimal Saldo { get; init; }
        public int? RangoDePago { get; init; }
        public int CantidadDePagos { get; init; }
        public decimal ImportePagado { get; init; }
        public bool TieneArticulos { get; init; }
    }

    /// <summary>Filtros de <see cref="ConstruirQuery"/> más el estado de pago, ya proyectados a
    /// <see cref="FilaDeCompra"/>. Mismo pagado que <see cref="LectorDePagadoPorCompra"/> (aplicaciones vivas de pagos y de
    /// notas de crédito más lo perdonado por redondeo, que se guarda con importe negativo) y la misma resta que
    /// <see cref="ReglaDePagoDeCompra"/>; la baja lógica de las aplicaciones la filtra el modelo también dentro de la
    /// subconsulta. Los tipos de nota de crédito se leen aparte, sin la baja lógica, para que una nota de un tipo dado de
    /// baja siga restando: <c>IgnoreQueryFilters</c> dentro de la consulta principal desactivaría el filtro de baja de
    /// todas sus tablas, y una aplicación liberada contaría como pagada.</summary>
    private async Task<IQueryable<FilaDeCompra>> ConstruirFilasAsync(FiltrosDeListadoDeCompras filtros, CancellationToken ct)
    {
        var estadoDePago = InterpretarEstadoDePago(filtros.EstadoPago);
        var idsTipoDeCredito = await IdsDeTiposDeCreditoAsync(ct);

        var filas =
            from c in ConstruirQuery(filtros)
            let esNotaDeCredito = idsTipoDeCredito.Contains(c.IdTipoComprobante)
            let sePaga = c.Estado == EstadoCompra.Confirmada && !esNotaDeCredito
            let importePagado = db.AplicacionesPago.Where(a => a.IdComprobanteCompra == c.Id).Sum(a => (decimal?)a.Importe) ?? 0m
            let faltante = c.Total
                - importePagado
                - (db.AplicacionesNotaCreditoCompra.Where(a => a.IdComprobanteCompra == c.Id).Sum(a => (decimal?)a.Importe) ?? 0m)
                + (db.MovimientosCuentaCorrienteProveedor
                    .Where(m => m.Tipo == TipoMovimientoCcProveedor.Redondeo && m.IdComprobanteCompra == c.Id)
                    .Sum(m => (decimal?)m.Importe) ?? 0m)
            select new FilaDeCompra
            {
                Id = c.Id,
                IdProveedor = c.IdProveedor,
                IdTipoComprobante = c.IdTipoComprobante,
                NumeroExterno = c.NumeroExterno,
                Estado = c.Estado,
                FechaRecepcion = c.FechaRecepcion,
                FechaComprobante = c.FechaComprobante,
                Origen = c.Origen,
                Total = c.Total,
                TotalConSigno = esNotaDeCredito ? -c.Total : c.Total,
                Saldo = sePaga && faltante > 0m ? faltante : 0m,
                RangoDePago = sePaga ? (faltante <= 0m ? 0 : 1) : (int?)null,
                CantidadDePagos = db.AplicacionesPago.Count(a => a.IdComprobanteCompra == c.Id),
                ImportePagado = importePagado,
                TieneArticulos = db.ItemsComprobanteCompra.Any(i => i.IdComprobanteCompra == c.Id && i.IdArticulo != null)
            };

        return estadoDePago is { } ep
            ? filas.Where(f => f.RangoDePago == (ep == EstadoDePagoDeCompra.Pagada ? 0 : 1))
            : filas;
    }

    private async Task<List<int>> IdsDeTiposDeCreditoAsync(CancellationToken ct) =>
        await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Where(t => t.Clase == ClaseComprobante.Compra && t.Signo < 0)
            .Select(t => t.Id)
            .ToListAsync(ct);

    /// <summary>Pasa las filas de la consulta al contrato y completa el nombre del proveedor con UNA consulta por
    /// página: el saldo y el estado de pago ya vienen calculados en la consulta.</summary>
    private async Task<List<CompraListada>> CompletarAsync(List<FilaDeCompra> filas, CancellationToken ct)
    {
        var nombres = await NombresDeProveedorAsync(filas.Select(f => f.IdProveedor).ToList(), ct);

        return filas
            .Select(f => new CompraListada(
                f.Id, f.IdProveedor, f.IdTipoComprobante, f.NumeroExterno, f.Estado, f.FechaRecepcion, f.Total,
                f.Saldo, f.Origen, nombres.GetValueOrDefault(f.IdProveedor), f.FechaComprobante,
                f.RangoDePago switch
                {
                    0 => nameof(EstadoDePagoDeCompra.Pagada),
                    1 => nameof(EstadoDePagoDeCompra.Pendiente),
                    _ => null
                },
                f.CantidadDePagos, f.ImportePagado, f.TieneArticulos))
            .ToList();
    }

    /// <summary>Nombre de fantasía recortado si no está en blanco, si no la razón social. Igual que
    /// <see cref="ReferenciasDeListado.ProveedoresVisiblesAsync"/>, solo Admin lo recibe y un proveedor dado de baja o
    /// colgante llega vacío (la pantalla rotula la fila por su id).</summary>
    private async Task<IReadOnlyDictionary<int, string>> NombresDeProveedorAsync(
        IReadOnlyCollection<int> ids, CancellationToken ct)
    {
        if (contexto.Rol != RolConocido.Admin || ids.Count == 0)
        {
            return new Dictionary<int, string>();
        }

        var distintos = ids.Distinct().ToList();
        var filas = await db.Proveedores.AsNoTracking()
            .Where(p => distintos.Contains(p.Id))
            .Select(p => new { p.Id, p.NombreFantasia, p.RazonSocial })
            .ToListAsync(ct);

        return filas.ToDictionary(
            p => p.Id,
            p => string.IsNullOrWhiteSpace(p.NombreFantasia) ? p.RazonSocial : p.NombreFantasia.Trim());
    }

    /// <summary>Filtro compartido de <see cref="ListarAsync"/> y
    /// <see cref="ListarParaExportacionAsync"/> (design decisión 7). El estado de pago se aplica en
    /// <see cref="ConstruirFilasAsync"/>, donde se calcula para el listado.</summary>
    private IQueryable<ComprobanteCompra> ConstruirQuery(FiltrosDeListadoDeCompras filtros)
    {
        var (idProveedor, estado, desde, hasta, idEmpresa, origen) =
            (filtros.IdProveedor, filtros.Estado, filtros.Desde, filtros.Hasta, filtros.IdEmpresa, filtros.Origen);
        var query = db.ComprobantesCompra.AsQueryable();

        if (idProveedor is { } p)
        {
            query = query.Where(c => c.IdProveedor == p);
        }

        if (estado is { } e)
        {
            query = query.Where(c => c.Estado == e);
        }

        if (origen is { } o)
        {
            query = query.Where(c => c.Origen == o);
        }

        if (desde is { } d)
        {
            query = query.Where(c => c.FechaRecepcion >= d);
        }

        if (hasta is { } h)
        {
            query = query.Where(c => c.FechaRecepcion <= h);
        }

        // stage-tesoreria-por-empresa (PR5): una compra no tiene IdEmpresa propio — solo su punto
        // de venta lo tiene (dangling-fk-read-models: un PV dado de baja lógica ya no matchea
        // ningún `Any`, así que una compra de un PV de baja queda legítimamente afuera de un
        // filtro por empresa — no rompe nada, esa compra sigue visible sin el filtro).
        if (idEmpresa is { } emp)
        {
            query = query.Where(c => db.PuntosVenta.Any(pv => pv.Id == c.IdPuntoVenta && pv.IdEmpresa == emp));
        }

        if (!string.IsNullOrWhiteSpace(filtros.Numero))
        {
            var patron = "%" + filtros.Numero.Trim().ToLowerInvariant().Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            query = query.Where(c => c.NumeroExterno != null && EF.Functions.Like(c.NumeroExterno.ToLower(), patron));
        }

        if (filtros.IdTipoComprobante is { } tipo)
        {
            query = query.Where(c => c.IdTipoComprobante == tipo);
        }

        if (filtros.FechaComprobanteDesde is { } fd)
        {
            query = query.Where(c => c.FechaComprobante >= fd);
        }

        if (filtros.FechaComprobanteHasta is { } fh)
        {
            query = query.Where(c => c.FechaComprobante <= fh);
        }

        return query;
    }

    private static EstadoDePagoDeCompra? InterpretarEstadoDePago(string? valor) =>
        string.IsNullOrWhiteSpace(valor)
            ? null
            : valor.Trim().ToLowerInvariant() switch
            {
                "pagada" => EstadoDePagoDeCompra.Pagada,
                "pendiente" => EstadoDePagoDeCompra.Pendiente,
                _ => throw new ErrorDominio(
                    "estado_pago_invalido", "estadoPago debe ser pagada o pendiente.", 400)
            };

    // ---- borrador: crear + replace-set (design decisión 2) ---------------------------------------

    public Task<CompraDetalle> CrearBorradorAsync(SolicitudDeCompra solicitud, CancellationToken ct = default) =>
        CrearBorradorAsync(solicitud, OrigenCompra.Manual, ct);

    /// <summary>El origen lo fija solo quien llama a este método (la API REST siempre crea
    /// <see cref="OrigenCompra.Manual"/>); <see cref="ActualizarBorradorAsync"/> no lo toca.</summary>
    public async Task<CompraDetalle> CrearBorradorAsync(
        SolicitudDeCompra solicitud, OrigenCompra origen, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        ValidarLineasDeConcepto(solicitud.Items);
        var codigosDeProveedor = NormalizarCodigosDeProveedor(solicitud.Items);

        var (tipo, _, puntoVenta, _, porcentajePorAlicuota, margenes, redondeoDeSugerencia) = await ResolverContextoAsync(solicitud, ct);
        var esNotaDeCredito = await ValidarSegunElTipoAsync(tipo, solicitud, puntoVenta, momento, ct);

        // El asistente carga facturas de proveedor: no tiene dónde indicar la factura que una nota corrige ni sabe
        // de devoluciones, así que una nota de crédito se carga a mano.
        if (esNotaDeCredito && origen == OrigenCompra.Asistente)
        {
            throw new ErrorDominio(
                "nota_de_credito_solo_manual", "Las notas de crédito se cargan a mano en Ways, no con el asistente.", 400);
        }

        var numeroExterno = NormalizarNumeroExterno(tipo, solicitud.NumeroExterno);
        var discriminaIva = ReglaDeDiscriminacionDeIva.Resolver(tipo.RegistraLibroIva, tipo.DiscriminaIva, solicitud.DiscriminaIva);
        var percepciones = ConvertirPercepciones(solicitud.Percepciones);
        ReglaDePercepciones.Validar(tipo.RegistraLibroIva, discriminaIva, percepciones);
        var (lineas, calculada) = Calcular(
            solicitud.Items, discriminaIva, porcentajePorAlicuota, margenes, ConvertirIvaImpreso(solicitud.IvaImpreso),
            solicitud.PreciosIncluyenIva, percepciones, redondeoDeSugerencia, esNotaDeCredito);

        // Una sola transacción sin reintento (forma (b) de ef-retry-safe-writes): encabezado, líneas,
        // alícuotas y percepciones se confirman juntos o ninguno. Sin reintento, porque repetir el alta
        // tras un commit ambiguo duplicaría la compra; ese residual lo cubre el 503 resultado_incierto
        // central de ManejadorDeErrores.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarAltaDeBorradorAsync(
                idTenant, idEmpleado, solicitud, origen, numeroExterno, discriminaIva, lineas, calculada, codigosDeProveedor, momento, ct));
    }

    /// <summary>Un artículo compuesto no tiene documentos de stock: no entra en una línea de compra. Se llama después de
    /// insertar las líneas, cuya FK bloqueó las filas de sus artículos.</summary>
    private Task ExigirLineasSinCompuestosAsync(SolicitudDeCompra solicitud, CancellationToken ct) =>
        ConsultasDeComposicion.ExigirSinCompuestosAsync(
            db, [.. solicitud.Items.Where(i => i.IdArticulo is not null).Select(i => i.IdArticulo!.Value).Distinct()], ct);

    private async Task<CompraDetalle> EjecutarAltaDeBorradorAsync(
        int idTenant, int idEmpleado, SolicitudDeCompra solicitud, OrigenCompra origen, string? numeroExterno, bool discriminaIva,
        IReadOnlyList<LineaDeCompra> lineas,
        CompraCalculada calculada, IReadOnlyList<string?> codigosDeProveedor, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // stage-16-ordenes-de-compra, Slice 3 (design decisión 8, spec ordenes-de-compra: "Ligadura
        // Invariant"): DENTRO de la transacción, así que el FOR SHARE de ExigirOrdenLigableAsync se
        // sostiene hasta el commit y es un guard TOCTOU real contra una anulación concurrente de la OC
        // (la anulación toma su propio lock EXCLUSIVO como primer statement). Misma garantía que el PUT.
        if (solicitud.IdOrdenCompra is { } idOrdenCompraSolicitada)
        {
            await ExigirOrdenLigableAsync(idOrdenCompraSolicitada, idTenant, solicitud.IdProveedor, solicitud.IdPuntoVenta, ct);
        }

        var comprobante = new ComprobanteCompra
        {
            IdTenant = idTenant,
            IdProveedor = solicitud.IdProveedor,
            IdTipoComprobante = solicitud.IdTipoComprobante,
            NumeroExterno = numeroExterno,
            FechaComprobante = solicitud.FechaComprobante,
            FechaRecepcion = null,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            IdEmpleado = idEmpleado,
            Subtotal = calculada.Subtotal,
            DescuentoTotal = calculada.DescuentoTotal,
            ImpuestosInternos = calculada.ImpuestosInternos,
            DiscriminaIva = discriminaIva,
            PreciosIncluyenIva = solicitud.PreciosIncluyenIva,
            IvaTotal = calculada.IvaTotal,
            Total = calculada.Total,
            Observaciones = NormalizarOpcional(solicitud.Observaciones),
            Estado = EstadoCompra.Borrador,
            Origen = origen,
            IdOrdenCompra = solicitud.IdOrdenCompra,
            IdComprobanteCompraAsociado = solicitud.IdComprobanteCompraAsociado,
            CreatedAt = momento,
            UpdatedAt = momento
        };
        db.ComprobantesCompra.Add(comprobante);
        await db.SaveChangesAsync(ct);

        var itemsEntidad = MaterializarItems(comprobante.Id, idTenant, lineas, calculada, solicitud.Items, codigosDeProveedor, momento);
        db.ItemsComprobanteCompra.AddRange(itemsEntidad);
        var alicuotasEntidad = MaterializarAlicuotas(comprobante.Id, idTenant, calculada, momento);
        db.AlicuotasComprobanteCompra.AddRange(alicuotasEntidad);
        var percepcionesEntidad = MaterializarPercepciones(comprobante.Id, idTenant, calculada, momento);
        db.PercepcionesComprobanteCompra.AddRange(percepcionesEntidad);
        await db.SaveChangesAsync(ct);
        await ExigirLineasSinCompuestosAsync(solicitud, ct);
        await transaccion.CommitAsync(ct);

        return Proyectar(comprobante, itemsEntidad, alicuotasEntidad, percepcionesEntidad, pagado: 0m);
    }

    /// <summary>Design decisión 2: replace-set completo bajo <c>SELECT … FOR UPDATE … WHERE
    /// estado='borrador'</c> — el lock de fila hace que "el último committer gana" sea una
    /// garantía real (no una carrera) y el predicado de estado en el mismo statement hace que
    /// editar una confirmada sea estructuralmente imposible, no solo chequeado.</summary>
    public async Task<CompraDetalle> ActualizarBorradorAsync(int id, SolicitudDeCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();

        // update-404-first: una compra inexistente, de otro tenant o dada de baja responde 404 antes de
        // validar el cuerpo. La lectura que manda sigue siendo la de EjecutarActualizacionAsync, bajo el lock.
        var existe = await db.ComprobantesCompra.AsNoTracking().AnyAsync(c => c.Id == id, ct);
        if (!existe)
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
        }

        var momento = reloj.Ahora;

        // Mismo chequeo que CrearBorradorAsync — un PUT también es un "save".
        ValidarLineasDeConcepto(solicitud.Items);
        var codigosDeProveedor = NormalizarCodigosDeProveedor(solicitud.Items);

        var (tipo, _, puntoVenta, _, porcentajePorAlicuota, margenes, redondeoDeSugerencia) = await ResolverContextoAsync(solicitud, ct);
        var esNotaDeCredito = await ValidarSegunElTipoAsync(tipo, solicitud, puntoVenta, momento, ct);
        var numeroExterno = NormalizarNumeroExterno(tipo, solicitud.NumeroExterno);
        var discriminaIva = ReglaDeDiscriminacionDeIva.Resolver(tipo.RegistraLibroIva, tipo.DiscriminaIva, solicitud.DiscriminaIva);
        var percepciones = ConvertirPercepciones(solicitud.Percepciones);
        ReglaDePercepciones.Validar(tipo.RegistraLibroIva, discriminaIva, percepciones);
        var (lineas, calculada) = Calcular(
            solicitud.Items, discriminaIva, porcentajePorAlicuota, margenes, ConvertirIvaImpreso(solicitud.IvaImpreso),
            solicitud.PreciosIncluyenIva, percepciones, redondeoDeSugerencia, esNotaDeCredito);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarActualizacionAsync(
                id, idTenant, solicitud, numeroExterno, discriminaIva, lineas, calculada, codigosDeProveedor, momento, ct));
    }

    private async Task<CompraDetalle> EjecutarActualizacionAsync(
        int id, int idTenant, SolicitudDeCompra solicitud, string? numeroExterno, bool discriminaIva,
        IReadOnlyList<LineaDeCompra> lineas, CompraCalculada calculada, IReadOnlyList<string?> codigosDeProveedor,
        DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var bloqueado = await BloquearBorradorAsync(conexion, transaccionCruda, id, idTenant, ct);
        if (!bloqueado)
        {
            var existe = await db.ComprobantesCompra.AsNoTracking().AnyAsync(c => c.Id == id, ct);
            if (!existe)
            {
                throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
            }

            throw new ErrorDominio(
                "compra_cambio_concurrente", "La compra cambió de estado mientras se editaba. Recargala y volvé a intentar.", 409);
        }

        // El lock de fila crudo de arriba ya serializa cualquier escritor concurrente sobre este
        // header — esta lectura vía EF (sin FOR UPDATE propio) es segura, ve el estado ya
        // comiteado bajo el mismo lock (mismo criterio que ServicioDePrecios.BuscarFilaAbiertaAsync
        // tras TomarLockDelParAsync).
        var comprobante = await db.ComprobantesCompra.FirstAsync(c => c.Id == id, ct);

        // stage-16-ordenes-de-compra, Slice 3 (design decisión 8): DENTRO de esta transacción — acá
        // el FOR SHARE de ExigirOrdenLigableAsync SÍ es un guard TOCTOU real contra una anulación
        // concurrente de la OC (la anulación toma su propio lock EXCLUSIVO como primer statement,
        // slice 4). Unlink permitido mientras borrador (solicitud.IdOrdenCompra == null).
        // Un borrador cuya ligadura no cambia no es una recepción nueva: que otra compra ya haya movido la orden a parcial o
        // recibida no le impide guardar (confirmar sigue exigiendo la orden pendiente).
        if (solicitud.IdOrdenCompra is { } idOrdenCompraSolicitada)
        {
            await ExigirOrdenLigableAsync(
                idOrdenCompraSolicitada, idTenant, solicitud.IdProveedor, solicitud.IdPuntoVenta, ct,
                esRecepcionNueva: idOrdenCompraSolicitada != comprobante.IdOrdenCompra);
        }

        var itemsExistentes = await db.ItemsComprobanteCompra.Where(i => i.IdComprobanteCompra == id).ToListAsync(ct);
        db.ItemsComprobanteCompra.RemoveRange(itemsExistentes);

        var alicuotasExistentes = await db.AlicuotasComprobanteCompra.Where(a => a.IdComprobanteCompra == id).ToListAsync(ct);
        db.AlicuotasComprobanteCompra.RemoveRange(alicuotasExistentes);

        var percepcionesExistentes = await db.PercepcionesComprobanteCompra.Where(x => x.IdComprobanteCompra == id).ToListAsync(ct);
        db.PercepcionesComprobanteCompra.RemoveRange(percepcionesExistentes);

        comprobante.IdProveedor = solicitud.IdProveedor;
        comprobante.IdTipoComprobante = solicitud.IdTipoComprobante;
        comprobante.NumeroExterno = numeroExterno;
        comprobante.FechaComprobante = solicitud.FechaComprobante;
        comprobante.IdPuntoVenta = solicitud.IdPuntoVenta;
        comprobante.Observaciones = NormalizarOpcional(solicitud.Observaciones);
        comprobante.IdOrdenCompra = solicitud.IdOrdenCompra;
        comprobante.IdComprobanteCompraAsociado = solicitud.IdComprobanteCompraAsociado;
        comprobante.Subtotal = calculada.Subtotal;
        comprobante.DescuentoTotal = calculada.DescuentoTotal;
        comprobante.ImpuestosInternos = calculada.ImpuestosInternos;
        comprobante.DiscriminaIva = discriminaIva;
        comprobante.PreciosIncluyenIva = solicitud.PreciosIncluyenIva;
        comprobante.IvaTotal = calculada.IvaTotal;
        comprobante.Total = calculada.Total;
        comprobante.UpdatedAt = momento;

        var itemsNuevos = MaterializarItems(id, idTenant, lineas, calculada, solicitud.Items, codigosDeProveedor, momento);
        db.ItemsComprobanteCompra.AddRange(itemsNuevos);
        var alicuotasNuevas = MaterializarAlicuotas(id, idTenant, calculada, momento);
        db.AlicuotasComprobanteCompra.AddRange(alicuotasNuevas);
        var percepcionesNuevas = MaterializarPercepciones(id, idTenant, calculada, momento);
        db.PercepcionesComprobanteCompra.AddRange(percepcionesNuevas);

        await db.SaveChangesAsync(ct);
        await ExigirLineasSinCompuestosAsync(solicitud, ct);
        await transaccion.CommitAsync(ct);

        return Proyectar(comprobante, itemsNuevos, alicuotasNuevas, percepcionesNuevas, pagado: 0m);
    }

    // ---- chequeo de duplicado por número normalizado -----------------------------------------------

    /// <summary>Compras no anuladas del mismo proveedor y tipo cuyo número es el pedido. Mismo alcance que
    /// <c>ux_comprobantes_compra_numero_externo</c>, pero en tipos que registran el libro IVA compara el valor
    /// numérico de cada segmento (<see cref="NumeroDeComprobanteDeCompra.TryObtenerSegmentos"/>), así que
    /// <c>3-12345</c> encuentra una fila vieja guardada como <c>0003-00012345</c>; el número guardado como
    /// texto libre sin guion no es comparable y no aparece. En los demás tipos (remito) compara el texto
    /// recortado sin distinguir mayúsculas. Un número vacío no tiene duplicados; un número fiscal que no se
    /// puede interpretar es 400 <c>numero_comprobante_invalido</c>. <paramref name="excluirIdCompra"/> deja
    /// afuera la compra que se está editando.</summary>
    public async Task<IReadOnlyList<CompraDuplicada>> BuscarDuplicadosAsync(
        int idProveedor, int idTipoComprobante, string? numeroExterno, int? excluirIdCompra, CancellationToken ct = default)
    {
        var tipo = await ResolverTipoDeCompraAsync(idTipoComprobante, ct);

        var pedido = NormalizarOpcional(numeroExterno);
        if (pedido is null)
        {
            return [];
        }

        Func<string, bool> coincide;
        if (tipo.RegistraLibroIva)
        {
            var canonico = NormalizarNumeroExterno(tipo, pedido)!;
            NumeroDeComprobanteDeCompra.TryObtenerSegmentos(canonico, out var buscados);
            coincide = guardado =>
                NumeroDeComprobanteDeCompra.TryObtenerSegmentos(guardado, out var segmentos) && segmentos == buscados;
        }
        else
        {
            coincide = guardado => string.Equals(guardado.Trim(), pedido, StringComparison.OrdinalIgnoreCase);
        }

        var candidatos = await db.ComprobantesCompra
            .AsNoTracking()
            .Where(c => c.IdProveedor == idProveedor && c.IdTipoComprobante == idTipoComprobante
                && c.Estado != EstadoCompra.Anulada && c.NumeroExterno != null
                && (excluirIdCompra == null || c.Id != excluirIdCompra))
            .OrderBy(c => c.Id)
            .Select(c => new CompraDuplicada(c.Id, c.Estado, c.NumeroExterno!, c.FechaComprobante, c.Origen))
            .ToListAsync(ct);

        return candidatos.Where(c => coincide(c.NumeroExterno)).ToList();
    }

    /// <summary>Número listo para guardar: en los tipos que registran el libro IVA, la forma canónica
    /// <c>PPPPP-NNNNNNNN</c> o 400 <c>numero_comprobante_invalido</c>; en los demás, el texto libre recortado.
    /// Sin número devuelve <c>null</c>.</summary>
    private static string? NormalizarNumeroExterno(TipoComprobante tipo, string? numero)
    {
        var limpio = NormalizarOpcional(numero);
        if (limpio is null || !tipo.RegistraLibroIva)
        {
            return limpio;
        }

        if (!NumeroDeComprobanteDeCompra.TryNormalizar(limpio, out var canonico))
        {
            throw new ErrorDominio(
                "numero_comprobante_invalido",
                "El número del comprobante no es válido. Se espera punto de venta y número separados por un guion, " +
                "por ejemplo 0003-00012345 (hasta 5 dígitos de punto de venta y 8 de número, ninguno en cero).",
                400);
        }

        return canonico;
    }

    // ---- descartar un borrador (borrado físico) -----------------------------------------------------

    /// <summary>Borra de verdad un borrador con sus líneas, alícuotas y percepciones, y deja la fila de
    /// auditoría <c>compra.descarte</c> en la misma transacción. Solo un borrador puede descartarse: una
    /// confirmada o anulada ya movió stock y cuenta corriente, y su historia no se borra.
    ///
    /// <para>Ninguna otra tabla puede referenciar un borrador: los pagos se ligan únicamente a una compra
    /// confirmada (<c>ServicioDePagos.ExigirCompraLigableAsync</c>, bajo <c>FOR UPDATE</c> sobre este mismo
    /// encabezado), y los movimientos de stock y de cuenta corriente nacen en <c>EjecutarConfirmarAsync</c>,
    /// después de pasar el estado a confirmada, que nunca vuelve a borrador. Por eso no hay un rechazo
    /// previo por referencias y la baja no necesita un código propio para la FK.</para></summary>
    public async Task DescartarBorradorAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();

        var existe = await db.ComprobantesCompra.AsNoTracking().AnyAsync(c => c.Id == id, ct);
        if (!existe)
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () => await EjecutarDescarteAsync(id, idTenant, ct));
    }

    private async Task EjecutarDescarteAsync(int id, int idTenant, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var bloqueado = await BloquearBorradorAsync(conexion, transaccionCruda, id, idTenant, ct);
        if (!bloqueado)
        {
            var existe = await db.ComprobantesCompra.AsNoTracking().AnyAsync(c => c.Id == id, ct);
            if (!existe)
            {
                throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
            }

            throw new ErrorDominio("compra_no_descartable", "Solo una compra en borrador puede descartarse.", 409);
        }

        // Única lectura del encabezado, nacida después del lock: ya no puede cambiar hasta el commit.
        var encabezado = await db.ComprobantesCompra
            .AsNoTracking()
            .Where(c => c.Id == id)
            .Select(c => new { c.IdPuntoVenta, c.IdProveedor, c.NumeroExterno, c.Total })
            .SingleAsync(ct);

        // Hijos primero: las FK compuestas al encabezado son Restrict.
        var cantidadDeItems = await BorrarAsync(
            conexion, transaccionCruda,
            "DELETE FROM items_comprobante_compra WHERE id_comprobante_compra = $1 AND id_tenant = $2", id, idTenant, ct);
        await BorrarAsync(
            conexion, transaccionCruda,
            "DELETE FROM alicuotas_comprobante_compra WHERE id_comprobante_compra = $1 AND id_tenant = $2", id, idTenant, ct);
        await BorrarAsync(
            conexion, transaccionCruda,
            "DELETE FROM percepciones_comprobante_compra WHERE id_comprobante_compra = $1 AND id_tenant = $2", id, idTenant, ct);
        await BorrarAsync(
            conexion, transaccionCruda,
            "DELETE FROM comprobantes_compra WHERE id_comprobante_compra = $1 AND id_tenant = $2", id, idTenant, ct);

        var servicioDeAuditoria = new ServicioDeAuditoria(db, reloj, contexto);
        var (valorAnterior, valorNuevo) = PayloadDeAuditoria.DescarteDeCompra(
            encabezado.IdProveedor, encabezado.NumeroExterno, encabezado.Total, cantidadDeItems);
        await servicioDeAuditoria.RegistrarAsync(
            conexion, transaccionCruda,
            new RegistroDeAuditoria(
                idTenant, encabezado.IdPuntoVenta, AccionAuditada.CompraDescarte, id, valorAnterior, valorNuevo),
            ct);

        await transaccion.CommitAsync(ct);
    }

    private static async Task<int> BorrarAsync(
        DbConnection conexion, DbTransaction? transaccion, string sql, int id, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText = sql;
        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);
        return await comando.ExecuteNonQueryAsync(ct);
    }

    // ---- confirmar (design: Transactions — CONFIRMAR COMPRA) --------------------------------------

    public async Task<CompraDetalle> ConfirmarAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        // Camino secuencial (spec: canónico) — una compra visiblemente ya procesada se rechaza
        // ACÁ, antes de entrar a la transacción, con el código que el spec pinea
        // (compra_ya_procesada). El UPDATE...RETURNING atómico de abajo sigue siendo la única
        // autoridad race-safe: si otro confirmar gana la carrera entre esta lectura y ese UPDATE,
        // la rama de 0 filas lo atrapa con el código genérico del backstop
        // (compra_no_es_borrador, design: Transactions — "double confirm... the loser").
        var preLectura = await db.ComprobantesCompra.AsNoTracking().FirstOrDefaultAsync(c => c.Id == id, ct);
        if (preLectura is null)
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
        }

        if (preLectura.Estado != EstadoCompra.Borrador)
        {
            throw new ErrorDominio("compra_ya_procesada", "La compra ya fue procesada.", 409);
        }

        // spec: "Confirming without a numero_externo is rejected... before any write" — chequeo
        // de servicio explícito, distinto del backstop de esquema
        // (ck_comprobantes_compra_confirmada_completa → compra_incompleta_para_confirmar), que
        // queda como defensa de una escritura fuera de banda. fecha_comprobante comparte la
        // misma CHECK de esquema (sin código propio pineado por el spec), así que reusa el
        // código del backstop.
        if (preLectura.NumeroExterno is null)
        {
            throw new ErrorDominio(
                "compra_numero_externo_requerido",
                "La compra necesita un número de comprobante del proveedor para confirmarse.",
                400);
        }

        if (preLectura.FechaComprobante is null)
        {
            throw new ErrorDominio(
                "compra_incompleta_para_confirmar",
                "La compra necesita una fecha de comprobante para confirmarse.",
                400);
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        List<int> idsConCostoCambiado = [];
        var detalle = await estrategia.ExecuteAsync(async () =>
            await EjecutarConfirmarAsync(id, idTenant, idEmpleado, momento, idsConCostoCambiado, ct));

        // Después del commit y fuera de la transacción de la compra: ver PropagadorDeCostoAOrdenesDeCompra.
        await PropagadorDeCostoAOrdenesDeCompra.PropagarSinFallarAsync(db, idTenant, idsConCostoCambiado, reloj.Ahora, log, ct);
        return detalle;
    }

    private async Task<CompraDetalle> EjecutarConfirmarAsync(
        int id, int idTenant, int idEmpleado, DateTimeOffset momento, List<int> idsConCostoCambiado, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 0. Lock de membresía de familias, COMPARTIDO y PRIMERA sentencia de la transacción (doc 10 §3): el
        // paso 4 replica el costo a todos los miembros vivos de la familia de cada línea, y ningún alta ni salida
        // de una familia puede intercalarse hasta el commit. Compartido porque confirmar no cambia ninguna
        // pertenencia: convive con otras confirmaciones y con las escrituras de precios y de campos compartidos
        // de las familias, y solo espera a quien entra o sale de una familia. Va ANTES del UPDATE del
        // encabezado: el orden global de locks de las familias es membresía → filas de articulos → pares de
        // precios, y la membresía no puede tomarse después de haber tomado ningún otro lock de la transacción.
        await LockDeMembresiaDeFamilias.TomarCompartidoAsync(conexion, transaccionCruda, idTenant, ct);

        // 1. UPDATE ... RETURNING — autoridad única de la transición (design decisión 1). El
        // lock de fila serializa dos confirmar concurrentes: el que pierde re-evalúa el WHERE
        // contra el estado YA COMITEADO por el ganador, 0 filas, nunca un 500 ni una doble
        // escritura de stock. La RETURNING trae id_tipo_comprobante — el valor que ESTE lock
        // vio, nunca el leído antes de entrar a la transacción (design: Transactions — CONFIRMAR
        // COMPRA): un PUT concurrente puede cambiarlo entre el pre-chequeo de ConfirmarAsync y
        // este lock, y discrimina_iva se resuelve recién acá adentro con ese valor. El
        // WHERE de este UPDATE exige además numero_externo/fecha_comprobante NOT NULL (ver el
        // doc-comment de ConfirmarHeaderAsync), así que 0 filas puede deberse a dos motivos
        // distintos que hay que reclasificar bajo lock: la compra ya no está en borrador, o
        // sigue en borrador pero un PUT concurrente la dejó incompleta.
        if (await ConfirmarHeaderAsync(conexion, transaccionCruda, id, idTenant, momento, ct) is not { } encabezado)
        {
            var actual = await db.ComprobantesCompra.AsNoTracking()
                .Where(c => c.Id == id)
                .Select(c => (EstadoCompra?)c.Estado)
                .FirstOrDefaultAsync(ct);

            if (actual is null)
            {
                throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
            }

            if (actual == EstadoCompra.Borrador)
            {
                throw new ErrorDominio(
                    "compra_incompleta_para_confirmar",
                    "La compra necesita número de comprobante y fecha para confirmarse.",
                    400);
            }

            throw new ErrorDominio("compra_no_es_borrador", "La compra ya no está en borrador.", 409);
        }

        // 1.b. stage-16-ordenes-de-compra, Slice 3 (design decisiones 6/9; Transactions —
        // CONFIRMAR COMPRA): si la compra está ligada a una OC, su lock va en POSICIÓN 2 —
        // inmediatamente después del header y ANTES de lotes/stock/proveedores (decisión 3 del
        // design: "proveedores es el ÚLTIMO row lock", mutation target #21). Con
        // encabezado.IdOrdenCompra IS NULL (100% del tráfico anterior a esta etapa) este bloque no
        // emite NINGÚN statement extra (mutation target #29). BloquearYExigirRecibibleAsync tira
        // 409 orden_compra_anulada/orden_compra_ya_recibida (una sola recepción termina la orden) ANTES de que ProyectarEstadoAsync escriba nada (decisión 9,
        // defensa en profundidad); ProyectarEstadoAsync hace su propio lock → cortocircuito →
        // derivación → UPDATE condicional (design decisión 2, EscriturasDeOrdenDeCompra).
        if (encabezado.IdOrdenCompra is { } idOc)
        {
            await EscriturasDeOrdenDeCompra.BloquearYExigirRecibibleAsync(conexion, transaccionCruda, idTenant, idOc, ct);
            await EscriturasDeOrdenDeCompra.ProyectarEstadoAsync(conexion, transaccionCruda, idTenant, idOc, momento, ct);
        }

        // 1.c. Nota de crédito (signo del tipo que ESTE lock vio): si corrige una factura, esa factura se relee
        // FOR SHARE ahora y no más tarde, en la posición 2 del orden de locks, antes de lotes y stock. Una anulación
        // de la factura toma su header exclusivo y después mueve stock: leerla después de tomar lotes cerraría un
        // ciclo con ella. El FOR SHARE se sostiene hasta el commit, así que la factura no puede anularse entre este
        // chequeo y el asiento de la nota. Tampoco puede cambiar su saldo: todo escritor de aplicaciones a la factura
        // (pagos, otra nota aplicada a mano) la toma FOR UPDATE y espera a esta transacción, y otra nota de ese
        // proveedor que se confirma a la vez espera en el lock de la fila del proveedor (paso 5), que está ANTES de la
        // lectura del saldo de la aplicación automática (paso 7).
                var tipoDelLock = await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Where(t => t.Id == encabezado.IdTipoComprobante)
            .Select(t => new { t.Signo, t.RegistraLibroIva })
            .FirstAsync(ct);
        var esNotaDeCredito = ReglaDeNotaDeCredito.EsNotaDeCredito(tipoDelLock.Signo);

        var idEmpresa = await db.PuntosVenta
            .Where(pv => pv.Id == encabezado.IdPuntoVenta)
            .Select(pv => pv.IdEmpresa)
            .FirstAsync(ct);

        if (esNotaDeCredito && encabezado.IdComprobanteCompraAsociado is { } idFactura)
        {
            var factura = await BloquearFacturaAsociadaAsync(conexion, transaccionCruda, idFactura, idTenant, ct);
            ReglaDeNotaDeCredito.ExigirFacturaAsociable(factura, idFactura, encabezado.IdProveedor, idEmpresa);
        }

        // 2. El read set de items queda congelado bajo el lock del header (design decisión 1).
        var todosLosItems = await db.ItemsComprobanteCompra
            .Where(i => i.IdComprobanteCompra == id)
            .OrderBy(i => i.IdArticulo)
            .ToListAsync(ct);

        if (todosLosItems.Count == 0)
        {
            throw new ErrorDominio("compra_sin_items", "La compra no tiene items para confirmar.", 400);
        }

        // Una compra nunca se confirma en cero ni en negativo (ver CalculadorDeCompra.Calcular): este chequeo cubre un
        // borrador que llegó acá por un camino que no pasó por el cálculo.
        if (encabezado.Total <= 0m)
        {
            throw new ErrorDominio(
                CalculadorDeCompra.CodigoDeTotalNoPositivo,
                "El total de la compra tiene que ser mayor a cero. Para un total negativo cargá una nota de crédito.",
                400);
        }

        // Las líneas por concepto (sin artículo) ya cuentan en el total del header y de la cuenta
        // corriente, pero no tienen stock, lote ni costo que mover: todo lo que sigue opera solo
        // sobre las líneas con artículo.
        var items = todosLosItems.Where(i => i.IdArticulo is not null).ToList();

        // discriminaIva del comprobante QUE VIO este lock (viene en el RETURNING del paso 1), nunca
        // el resuelto antes de entrar a la transacción — un PUT concurrente que cambia el tipo o el
        // flag (p.ej. C-FB → C-FA) entre el pre-chequeo y este lock no puede corromper costo_nominal
        // con un discriminaIva stale (design: Transactions — CONFIRMAR COMPRA, paso 1).
        var discriminaIva = encabezado.DiscriminaIva;
        var preciosIncluyenIva = encabezado.PreciosIncluyenIva;

        // 2.b Resolución de lotes (etapa 12, slice 5; design decisión 3: lotes ANTES que stock) —
        // bajo el MISMO lock del header que el paso 1 ya tomó, antes del primer lock de stock del
        // paso 3. Orden ascendente (id_articulo, código RESUELTO, ordinal) — el mismo código con el
        // que ServicioDeLotes toma el lock, y el mismo orden de la edición — para que dos
        // escritores concurrentes que comparten lotes tomen esas filas en el mismo orden.
        var idsArticulo = items.Select(i => i.IdArticulo!.Value).Distinct().ToList();

        // EsLoteEfectivo necesita controla_lote por artículo y lotes_habilitado de la empresa del
        // encabezado — ambos FUERA del presupuesto de comandos del checkout (design: Write site
        // 2), esta clase no comparte ese presupuesto. La empresa ya se resolvió en el paso 1.c.
        var controlaLotePorArticulo = await db.Articulos
            .Where(a => idsArticulo.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, a => a.ControlaLote, ct);
        var lotesHabilitado = await ResolverLotesHabilitadoAsync(idEmpresa, encabezado.IdPuntoVenta, ct);

        // Honestidad documental: "hoy" acá es UTC naive (interino por diseño, mismo criterio que
        // ServicioDeLotes.ListarAsync/CrearAsync — slice 3) y no la zona_horaria del PV. El
        // reporte de vencimientos (slice 13) SÍ resuelve "hoy" en la zona_horaria del PV; este
        // rechequeo de confirmación no necesita esa precisión.
        var hoy = DateOnly.FromDateTime(momento.UtcDateTime);

        var itemsLoteEfectivos = items
            .Where(i => ReglaDeLotes.ControlEfectivo(controlaLotePorArticulo.GetValueOrDefault(i.IdArticulo!.Value), lotesHabilitado))
            .OrderBy(i => i.IdArticulo)
            .ThenBy(i => ServicioDeLotes.CodigoResuelto(i.CodigoLote, i.FechaVencimiento), StringComparer.Ordinal);

        foreach (var item in itemsLoteEfectivos)
        {
            if (item.FechaVencimiento is null)
            {
                throw new ErrorDominio(
                    "lote_requerido",
                    $"El artículo {item.IdArticulo} controla lote; la línea necesita codigo_lote/fecha_vencimiento para confirmarse.",
                    400);
            }

            // Rechequeo al confirmar (spec: "This check MUST fire when the line is saved or
            // edited, not only at confirm") — el guardado del borrador ya lo probó una vez, pero
            // el reloj pudo avanzar entre el último save y este confirm. Una nota de crédito devuelve mercadería:
            // el lote vencido puede salir, y una línea negativa también (saca stock en vez de ingresarlo).
            if (!esNotaDeCredito && item.Cantidad > 0m && ReglaDeLotes.EstaVencido(item.FechaVencimiento, hoy))
            {
                throw new ErrorDominio(
                    "lote_vencido_en_recepcion",
                    $"La fecha de vencimiento del artículo {item.IdArticulo} ya pasó; una recepción no puede " +
                    "ingresar mercadería vencida.",
                    409);
            }

            item.IdLote = await ServicioDeLotes.ResolverOCrearAsync(
                conexion, transaccionCruda, idTenant, item.IdArticulo!.Value, item.CodigoLote, item.FechaVencimiento.Value,
                momento, ct);
        }

        // Congela item.IdLote (entidades trackeadas por el read set del paso 2) antes del loop de
        // stock, que lo lee en memoria para el orden y el upsert — sin esto los UPDATEs de
        // id_lote nunca se emitirían.
        await db.SaveChangesAsync(ct);

        // 3. Un movimiento + upsert de stock por item, orden ascendente (id_articulo, id_lote)
        // (design decisión 8/9; Transactions — lock order discipline). El upsert agregado corre
        // SIEMPRE, lot-effective o no (byte-idéntico al camino previo a esta etapa cuando no lo
        // es); el upsert de stock_lotes solo cuando el item resolvió un lote.
        // La mercadería entra al stock de la sucursal de la caja de recepción, resuelta acá, dentro de la transacción.
        // Una nota de crédito la saca: el asiento lleva la cantidad con signo negativo (las líneas se guardan en positivo) y
        // no puede dejar el stock del artículo ni el de su lote por debajo de cero, igual que la anulación de una compra.
        // Una línea de cantidad negativa de una compra también saca stock, con la misma exigencia.
        if (items.Count > 0)
        {
            var idSucursal = await EscritorDeStock.ResolverSucursalAsync(conexion, transaccionCruda, encabezado.IdPuntoVenta, ct);

            var asentados = await EscritorDeStock.AsentarAsync(
                conexion, transaccionCruda,
                items.Select(item => new AsientoDeStock(
                    idTenant, idSucursal, encabezado.IdPuntoVenta, item.IdArticulo!.Value,
                    esNotaDeCredito ? -item.Cantidad : item.Cantidad, MotivoStock.Compra, idEmpleado, momento)
                {
                    IdLote = item.IdLote,
                    IdComprobanteCompra = id
                }),
                ct);

            ExigirStockSuficienteParaLosAsientosQueSacan(asentados, esNotaDeCredito);

            // Después de los movimientos: su FK ya tomó FOR KEY SHARE sobre cada artículo hasta el commit, así que una
            // receta que se esté escribiendo (FOR UPDATE sobre el artículo) o ya comiteó y se ve, o espera.
            await ConsultasDeComposicion.ExigirSinCompuestosAsync(db, [.. items.Select(i => i.IdArticulo!.Value).Distinct()], ct);
        }

        // 4. costo_nominal — solo las líneas que CalculadorDeCompra.ActualizaElCosto admite (actualiza_costo,
        // costo_unitario > 0 y costo efectivo > 0), deduplicado con el mayor orden ganando (design decisión 4;
        // CalculadorDeCompra.ResolverActualizacionesDeCosto) y POR FAMILIA (doc 10 §3): los artículos de una
        // familia son idénticos en costo_nominal, así que de las líneas de una misma familia gana una sola y su
        // costo se escribe en TODOS los miembros vivos, que se bloquean ascendentes por id —paso (2) del
        // protocolo de locks de las familias— y recién entonces se escriben, con UN solo UPDATE. Con el lock de
        // membresía compartido ya tomado, ningún alta ni salida de una familia cambia la pertenencia que se lee
        // acá. Si ninguna línea actualiza el costo no hay pertenencia que leer, filas que bloquear ni costo que
        // escribir: el paso entero se salta, sin ninguna ida a la base.
        var itemsParaCosto = items
            .Select(i => (
                i.Orden, i.IdArticulo, i.ActualizaCosto, i.CostoUnitario,
                CostoEfectivo: CalculadorDeCompra.CalcularCostoEfectivoDesdeItem(
                    i.Total, i.Cantidad, i.PorcentajeIva, discriminaIva, preciosIncluyenIva, i.ImpuestoInterno)))
            .ToList();
        // Una nota de crédito nunca actualiza el costo, aunque una línea llegara con actualiza_costo verdadero.
        var idsConCosto = esNotaDeCredito
            ? []
            : itemsParaCosto
                .Where(CalculadorDeCompra.ActualizaElCosto)
                .Select(i => i.IdArticulo!.Value)
                .Distinct()
                .ToList();

        if (idsConCosto.Count > 0)
        {
            var familiaPorArticulo = await LeerFamiliasDeLosArticulosAsync(
                conexion, transaccionCruda, idTenant, idsConCosto, ct);
            var costosAActualizar = CalculadorDeCompra.ResolverActualizacionesDeCosto(itemsParaCosto, familiaPorArticulo);

            var articulosConCosto = await BloquearArticulosConCostoAsync(
                conexion, transaccionCruda, idTenant, costosAActualizar, ct);
            var costosAnteriores = await LeerCostosNominalesAsync(
                conexion, transaccionCruda, idTenant, [.. articulosConCosto.Select(a => a.IdArticulo)], ct);
            await ActualizarCostosNominalesAsync(conexion, transaccionCruda, idTenant, articulosConCosto, momento, ct);
            idsConCostoCambiado.AddRange(await RecalculadorDeCostoDeCompuestos.RecalcularCompuestosAsync(
                db, idTenant, [.. articulosConCosto.Select(a => a.IdArticulo)], momento, ct));

            idsConCostoCambiado.AddRange(
                articulosConCosto
                    .Where(a => !costosAnteriores.TryGetValue(a.IdArticulo, out var previo)
                        || previo != Math.Round(a.Costo, 2, MidpointRounding.AwayFromZero))
                    .Select(a => a.IdArticulo));
        }

        // 4.b. Códigos de proveedor de las líneas con artículo (doc 10 §3, codigos_proveedor): se asocian dentro de
        // esta transacción y antes del lock de proveedores. Un código que ya pertenece a otro artículo del proveedor
        // no frena la confirmación: queda solo en la línea. El EXISTS de artículo vivo no bloquea, y no hace falta que
        // lo haga: el paso 3 ya insertó movimientos_stock de cada artículo de las líneas, y su FK toma FOR KEY SHARE
        // sobre la fila del artículo hasta el commit. Ese lock choca con el FOR UPDATE de la baja, así que una baja
        // en curso hace esperar al paso 3 y este statement, con foto propia, ya la ve comiteada; una baja posterior
        // espera a esta transacción y luego da de baja también el código asociado. Mover este paso antes del 3
        // reabre la carrera.
        // Una nota de crédito no asocia códigos: solo mueve stock y cuenta corriente.
        var lineasConCodigo = esNotaDeCredito
            ? []
            : items.Select(i => new LineaConCodigoDeProveedor(i.Orden, i.IdArticulo, i.CodigoProveedor)).ToList();
        foreach (var candidata in AsociacionDeCodigosDeProveedor.Seleccionar(lineasConCodigo))
        {
            await AsociarCodigoDeProveedorSiEstaLibreAsync(
                conexion, transaccionCruda, idTenant, candidata.IdArticulo, encabezado.IdProveedor, candidata.Codigo,
                momento, ct);
        }

        // 5. proveedores — ÚLTIMO lock de fila for update de esta transacción (stage-15-cc-
        // proveedores-ledger, design decisión 5): recién acá, después de items/lotes/stock/costo,
        // nunca antes — moverlo invertiría el orden total pineado (mutation target #19) y podría
        // reintroducir el deadlock que ese orden existe para evitar.
        // Una nota de crédito baja la deuda: el total se guarda en positivo y el asiento lo lleva con signo negativo.
        var importeDelAsiento = esNotaDeCredito ? -encabezado.Total : encabezado.Total;
        var nuevoSaldoProveedor = await EscriturasDeCuentaCorrienteProveedor.ActualizarSaldoProveedorAsync(
            conexion, transaccionCruda, idTenant, encabezado.IdProveedor, importeDelAsiento, ct);

        // Un comprobante fiscal exige razón social y CUIT del proveedor: se evalúa sobre la fila leída ahora, con el
        // lock del proveedor ya tomado, así una edición concurrente que borra el CUIT no deja pasar la confirmación.
        await ExigirProveedorFiscalBajoLockAsync(
            conexion, transaccionCruda, idTenant, encabezado.IdProveedor, tipoDelLock.RegistraLibroIva, ct);

        // 6. El ÚNICO movimiento `compra` de esta confirmación — importe = total, positivo,
        // origen = esta compra (design decisión 5). saldo_resultante viene del RETURNING del
        // UPDATE de arriba, nunca recalculado (mutation target #16: si el orden de estos dos pasos
        // se invirtiera, saldo_resultante dejaría de coincidir con el saldo post-UPDATE).
        await EscriturasDeCuentaCorrienteProveedor.InsertarMovimientoCcProveedorAsync(
            conexion, transaccionCruda, idTenant, encabezado.IdProveedor, momento, encabezado.IdPuntoVenta, idEmpleado,
            TipoMovimientoCcProveedor.Compra, id, idPago: null, importeDelAsiento, nuevoSaldoProveedor, detalle: null, ct);

        // 7. Una nota que corrige una factura se aplica a ella: min(total de la nota, saldo pendiente de la factura), con
        // origen automática. No toca proveedores.saldo ni el libro (el asiento de arriba ya bajó la deuda): solo dice qué
        // factura cancela. Va DESPUÉS del lock del proveedor (paso 5): dos notas del mismo proveedor que se confirman a la
        // vez se serializan ahí, así que la segunda lee el saldo que dejó la primera. Moverla antes reabre esa carrera.
        if (esNotaDeCredito && encabezado.IdComprobanteCompraAsociado is { } idFacturaAsociada)
        {
            await AplicarLaNotaALaFacturaAsociadaAsync(
                conexion, transaccionCruda, id, idFacturaAsociada, encabezado.Total, idTenant, idEmpleado, momento, ct);
        }

        await transaccion.CommitAsync(ct);

        return await ObtenerAsync(id, ct);
    }

    /// <summary>Aplicación automática de una nota recién confirmada a su factura asociada. El saldo se lee con
    /// <see cref="LectorDePagadoPorCompra"/> (pagos, redondeo y notas ya aplicadas) bajo el lock de la factura, y el total
    /// con una proyección escalar sin entidad rastreada. Si la factura ya no tiene saldo no escribe nada.</summary>
    private async Task AplicarLaNotaALaFacturaAsociadaAsync(
        DbConnection conexion, DbTransaction? transaccion, int idNota, int idFactura, decimal totalDeLaNota, int idTenant,
        int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        var totalDeLaFactura = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.Id == idFactura)
            .Select(c => c.Total)
            .FirstAsync(ct);
        var pagado = (await LectorDePagadoPorCompra.LeerAsync(db, [idFactura], ct)).GetValueOrDefault(idFactura, 0m);
        var importe = Math.Min(
            totalDeLaNota, ReglaDePagoDeCompra.SaldoPendiente(EstadoCompra.Confirmada, totalDeLaFactura, pagado));
        if (importe <= 0m)
        {
            return;
        }

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "INSERT INTO aplicaciones_nota_credito_compra " +
            "(id_tenant, id_nota_credito, id_comprobante_compra, importe, origen, id_empleado, fecha, created_at, updated_at) " +
            "VALUES ($1, $2, $3, $4, 'automatica', $5, $6, $6, $6)";
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idNota);
        ParametrosDeComando.Agregar(comando, idFactura);
        ParametrosDeComando.Agregar(comando, importe);
        ParametrosDeComando.Agregar(comando, idEmpleado);
        ParametrosDeComando.Agregar(comando, momento);
        await comando.ExecuteNonQueryAsync(ct);
    }

    // ---- anular (design: Transactions — ANULAR COMPRA; decisión 6, la regla invertida) -----------

    public async Task<ResultadoAnulacion> AnularAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        var preLectura = await db.ComprobantesCompra.AsNoTracking().FirstOrDefaultAsync(c => c.Id == id, ct);
        if (preLectura is null)
        {
            throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
        }

        // spec: "Anulando a borrador is rejected... 409 compra_no_procesada — a borrador has no
        // ledger effect to reverse" — el código canónico del scenario, distinto del backstop
        // atómico genérico de abajo.
        if (preLectura.Estado == EstadoCompra.Borrador)
        {
            throw new ErrorDominio(
                "compra_no_procesada", "Una compra en borrador no tiene movimientos que revertir.", 409);
        }

        if (preLectura.Estado == EstadoCompra.Anulada)
        {
            throw new ErrorDominio("compra_no_confirmada", "La compra ya está anulada.", 409);
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () => await EjecutarAnulacionAsync(id, idTenant, idEmpleado, momento, ct));
    }

    private async Task<ResultadoAnulacion> EjecutarAnulacionAsync(
        int id, int idTenant, int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 1. UPDATE ... RETURNING — misma autoridad única que confirmar.
        var encabezadoAnulado = await MarcarAnuladaAsync(conexion, transaccionCruda, id, idTenant, momento, ct);
        if (encabezadoAnulado is null)
        {
            var existe = await db.ComprobantesCompra.AsNoTracking().AnyAsync(c => c.Id == id, ct);
            if (!existe)
            {
                throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");
            }

            throw new ErrorDominio("compra_no_confirmada", "La compra no está confirmada.", 409);
        }

        var idPuntoVenta = encabezadoAnulado.Value.IdPuntoVenta;

        // 1.1. Una factura que tiene notas de crédito confirmadas no se anula: la nota seguiría apuntando a una factura
        // anulada. Se anula primero la nota. Se lee después del lock exclusivo del header de arriba: una nota que se
        // confirmaba a la vez ya terminó, porque su FOR SHARE sobre este header la obligaba a coordinarse con él.
        if (await ContarNotasDeCreditoConfirmadasAsync(id, ct) > 0)
        {
            throw new ErrorDominio(
                "compra_con_notas_de_credito",
                "La factura tiene notas de crédito confirmadas: anulá primero las notas de crédito.", 409);
        }

        // 1.4. E3-S1b: las aplicaciones vivas de los pagos a esta compra se liberan en la misma transacción. El
        // trigger diferido de aplicaciones_pago exige que una compra no confirmada no tenga ninguna viva y se evalúa
        // en el commit. El header exclusivo de arriba ya serializa contra cualquier escritor de aplicaciones de la
        // compra. Los pagos y sus movimientos no se tocan: lo liberado queda como crédito a favor.
        await LiberarAplicacionesDeLaCompraAsync(conexion, transaccionCruda, id, idTenant, momento, ct);

        // 1.4.b. Lo mismo con las aplicaciones de notas de crédito: las que esta compra hizo como nota (anular una nota
        // libera todo lo que aplicó a facturas) y las que recibió como factura (el crédito vuelve a su nota). El trigger
        // diferido exige que una compra no confirmada no tenga ninguna viva. Las de una nota asociada a esta factura no
        // llegan acá: la anulación se rechazó arriba (compra_con_notas_de_credito).
        await LiberarAplicacionesDeNotasDeLaCompraAsync(conexion, transaccionCruda, id, idTenant, momento, ct);

        // 1.5. Auditoría (stage-14-auditoria-trazabilidad, Slice 3; spec auditoria-de-operaciones;
        // design call site 8) — MISMA transacción cruda; id_punto_venta sale del RETURNING que
        // MarcarAnuladaAsync YA devuelve (sin cambios en ese método), nunca de una lectura extra.
        // ServicioDeAuditoria se instancia local con los mismos db/reloj/contexto de este
        // servicio, mismo criterio que ServicioDeVentas.EjecutarAnulacionAsync.
        var servicioDeAuditoriaAnulacionCompra = new ServicioDeAuditoria(db, reloj, contexto);
        var (valorAnteriorCompraAnulacion, valorNuevoCompraAnulacion) =
            PayloadDeAuditoria.AnulacionDeCompra(EstadoCompra.Confirmada, EstadoCompra.Anulada);
        await servicioDeAuditoriaAnulacionCompra.RegistrarAsync(
            conexion, transaccionCruda,
            new RegistroDeAuditoria(
                idTenant, idPuntoVenta, AccionAuditada.CompraAnulacion, id,
                valorAnteriorCompraAnulacion, valorNuevoCompraAnulacion),
            ct);

        // 1.6. stage-16-ordenes-de-compra, Slice 3 (design decisión 9; Transactions — ANULAR
        // COMPRA): si la compra anulada estaba ligada a una OC, re-proyectar su estado — MISMA
        // posición 2, MISMA transacción que la reversa de stock (design: "Failure semantics: any
        // throw rolls the comprobante and the OC estado back together"). Puede REGRESAR
        // recibida→parcial→pendiente; nunca sale de `anulada` (cortocircuito de
        // EscriturasDeOrdenDeCompra.ProyectarEstadoAsync). Con
        // encabezadoAnulado.Value.IdOrdenCompra IS NULL este bloque no emite ningún statement
        // extra (mismo criterio que el confirm, mutation target #29).
        if (encabezadoAnulado.Value.IdOrdenCompra is { } idOc)
        {
            await EscriturasDeOrdenDeCompra.ProyectarEstadoAsync(conexion, transaccionCruda, idTenant, idOc, momento, ct);
        }

        // 2. El ledger ORIGINAL, nunca recalculado desde items (design: doc-comment de
        // ServicioDeVentas.AnularAsync, mismo criterio acá). Orden ascendente (id_articulo,
        // id_lote) — etapa 12, slice 6, mismo criterio de lock que el confirmar (decisión 8/9).
        var movimientosOriginales = (await db.MovimientosStock
                .Where(m => m.IdComprobanteCompra == id && m.Motivo == MotivoStock.Compra)
                .Select(m => new { m.IdArticulo, m.IdSucursal, m.IdPuntoVenta, m.IdLote, m.Cantidad })
                .ToListAsync(ct))
            .Select(m => new CantidadDeStockDeCompra(m.IdArticulo, m.IdSucursal, m.IdPuntoVenta, m.IdLote, m.Cantidad))
            .ToList();
        var sucursalDeReversa = await EscritorDeStock.ResolverSucursalesDeReversaAsync(
            conexion, transaccionCruda, movimientosOriginales.Select(m => m.IdPuntoVenta),
            movimientosOriginales.Select(m => m.IdSucursal), ct);
        movimientosOriginales = [.. movimientosOriginales.Select(m => m with { IdSucursal = sucursalDeReversa[m.IdSucursal] })];

        // E6: una compra editada tiene en su libro, además del movimiento de la confirmación, los de cada edición (con
        // signo). La reversa es la NETA por (artículo, sucursal, punto de venta, lote): revertir cada asiento por separado
        // rechazaría con un falso stock negativo una compra cuyo libro tiene +10 y después −4 de la misma clave. La
        // clave que ya netea a cero no se revierte. La sucursal es la guardada en cada movimiento original, o la que la
        // absorbió si se fusionó, nunca la que el punto de venta tenga hoy. Reversa EXACTA por lote: el movimiento original ya trae su propio id_lote y la
        // reversa lo copia estructuralmente (design: "Exactness is structural, not derived").
        var reversas = await EscritorDeStock.AsentarAsync(
            conexion, transaccionCruda,
            CalculadorDeEdicionDeCompra.DiferenciasDeStock(movimientosOriginales, [])
                .Select(original => new AsientoDeStock(
                    idTenant, original.IdSucursal, original.IdPuntoVenta, original.IdArticulo, original.Delta,
                    MotivoStock.Anulacion, idEmpleado, momento)
                {
                    IdLote = original.IdLote,
                    IdComprobanteCompra = id
                }),
            ct);

        // Chequeo por lote además del agregado (spec comprobantes-compra: "the negative-balance refusal MUST also apply
        // at the lot level... even if the articulo's aggregate stock.cantidad would stay non-negative") — un agregado
        // suficiente puede esconder un lote específico ya vendido por debajo de la cantidad que esta anulación intenta
        // devolverle.
        foreach (var reversa in reversas)
        {
            if (reversa.CantidadAgregada < 0m)
            {
                throw new ErrorDominio(
                    "compra_anulacion_stock_negativo",
                    $"El artículo {reversa.Asiento.IdArticulo} quedaría con stock negativo al anular esta compra.",
                    409);
            }

            if (reversa.CantidadDelLote < 0m)
            {
                throw new ErrorDominio(
                    "compra_anulacion_stock_negativo",
                    $"El lote {reversa.Asiento.IdLote} del artículo {reversa.Asiento.IdArticulo} quedaría con stock " +
                    "negativo al anular esta compra.",
                    409);
            }
        }

        // 4. Informativo — la regla invertida (design decisión 6): NUNCA bloquea.
        var pagosLigados = await db.Pagos.CountAsync(g => g.IdComprobanteCompra == id, ct);

        // 5. El ledger ES la autoridad del importe a revertir (stage-15-cc-proveedores-ledger,
        // design decisión 6) — nunca recalculado desde items/total salvo el fallback explícito de
        // abajo. 0 filas ⇒ compra confirmada ANTES del cutover (su deuda vive en el `apertura` del
        // backfill, sin `compra` movement propio, decisión 1 del proposal): el fallback usa
        // `total` del mismo RETURNING que ya lockeó el header (mutation target #20 — sin este
        // fallback una anulación pre-cutover dejaría la deuda en los libros).
        var movimientosCompraOriginales = await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.IdComprobanteCompra == id && m.Tipo == TipoMovimientoCcProveedor.Compra)
            .Select(m => m.Importe)
            .ToListAsync(ct);

        var esPreCutover = movimientosCompraOriginales.Count == 0;
        var importeOriginal = esPreCutover ? encabezadoAnulado.Value.Total : movimientosCompraOriginales.Sum();
        var detalleAjuste = esPreCutover
            ? "Contramovimiento de anulación (etapa 15): compra confirmada antes del ledger de " +
              "proveedores; importe tomado del total del comprobante (no existe movimiento compra propio)."
            : null;

        // 5.5. E4: el redondeo vigente de la compra (lo que se perdonó de su saldo) se revierte con otro movimiento de
        // redondeo de signo opuesto: las aplicaciones se liberaron arriba, así que esa diferencia ya no tiene de qué
        // depender. Sin esta reversa el contramovimiento de abajo dejaría el saldo del proveedor a favor por lo perdonado.
        await RedondeoDeProveedor.RevertirDeLaCompraAsync(
            db, conexion, transaccionCruda, idTenant, encabezadoAnulado.Value.IdProveedor, id, idPuntoVenta, idEmpleado,
            momento, "anulación de la compra", ct);

        // 6. proveedores — ÚLTIMO lock de fila for update de esta transacción, igual que en
        // confirmar (design decisión 5/9, mutation target #19 — el mismo orden total aplica acá).
        var nuevoSaldoProveedor = await EscriturasDeCuentaCorrienteProveedor.ActualizarSaldoProveedorAsync(
            conexion, transaccionCruda, idTenant, encabezadoAnulado.Value.IdProveedor, -importeOriginal, ct);

        // 7. El ÚNICO movimiento `ajuste` reversor de esta anulación — solo la deuda se revierte,
        // los pagos (`pagos`/movimientos `pago`) NUNCA se tocan ("sin motor de reversión de
        // pagos" sobrevive verbatim, design decisión 5).
        await EscriturasDeCuentaCorrienteProveedor.InsertarMovimientoCcProveedorAsync(
            conexion, transaccionCruda, idTenant, encabezadoAnulado.Value.IdProveedor, momento, idPuntoVenta, idEmpleado,
            TipoMovimientoCcProveedor.Ajuste, id, idPago: null, -importeOriginal, nuevoSaldoProveedor, detalleAjuste, ct);

        await transaccion.CommitAsync(ct);

        var detalle = await ObtenerAsync(id, ct);
        return new ResultadoAnulacion(detalle, pagosLigados);
    }

    private static async Task LiberarAplicacionesDeLaCompraAsync(
        DbConnection conexion, DbTransaction? transaccion, int idCompra, int idTenant, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE aplicaciones_pago SET deleted_at = $1, updated_at = $1 " +
            "WHERE id_comprobante_compra = $2 AND id_tenant = $3 AND deleted_at IS NULL";
        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, idCompra);
        ParametrosDeComando.Agregar(comando, idTenant);
        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>Libera las aplicaciones vivas de notas de crédito de una compra, miradas de los dos lados: como nota
    /// (<c>id_nota_credito</c>) y como factura (<c>id_comprobante_compra</c>). Una compra es una cosa o la otra, pero el
    /// mismo statement cubre las dos anulaciones.</summary>
    private static async Task LiberarAplicacionesDeNotasDeLaCompraAsync(
        DbConnection conexion, DbTransaction? transaccion, int idCompra, int idTenant, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE aplicaciones_nota_credito_compra SET deleted_at = $1, updated_at = $1 " +
            "WHERE (id_nota_credito = $2 OR id_comprobante_compra = $2) AND id_tenant = $3 AND deleted_at IS NULL";
        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, idCompra);
        ParametrosDeComando.Agregar(comando, idTenant);
        await comando.ExecuteNonQueryAsync(ct);
    }

    // ---- aplicar precio sugerido (design decisión 8) -----------------------------------------------

    /// <summary>Loop de <c>AbrirNuevoPrecioAsync</c>, cada llamada su PROPIA transacción — un
    /// rechazo de una línea (p.ej. <c>precio_pendiente_existe</c>) no aborta las demás (design
    /// decisión 8: partial success es el contrato honesto).
    ///
    /// <para>Cada llamada pide <see cref="ModoDeAlcanceDeFamilia.FamiliaSiCorresponde"/>: si el
    /// artículo de la línea es miembro de una familia, el precio sugerido se aplica a toda la
    /// familia; si no, solo a él. No hay a quién preguntar el alcance. Como aplicar una línea de una
    /// familia ya llega a todos sus miembros, de las líneas de una misma familia SOLO se aplica la de mayor
    /// <c>orden</c> (<see cref="CalculadorDeCompra.ResolverLineasSuperadasDePrecio"/>): las demás no se
    /// intentan y salen en el resultado como no aplicadas, con la línea que las supera. Las líneas de
    /// artículos sueltos se aplican todas, en orden.</para>
    ///
    /// <para>La pertenencia con que se arma ese plan es una lectura previa a las escrituras, sin lock: cada
    /// escritura de una línea es su propia transacción y resuelve la pertenencia de nuevo bajo el lock de
    /// membresía. Si la pertenencia cambia entre esa lectura y la escritura, el plan puede no coincidir con ella.
    /// Una línea superada nunca se intenta: si la que la supera se rechaza, o su artículo salió de la familia, el
    /// precio de la compra no llega al artículo de la superada. Y una línea que se intenta se aplica con el alcance
    /// que su artículo tenga AL ESCRIBIRLA —a toda su familia si ya es miembro, aunque fuera suelto al armar el
    /// plan, o solo a él si dejó de serlo—. Cada escritura deja a la familia idéntica en cualquier caso.</para></summary>
    public async Task<IReadOnlyList<ResultadoAplicarPrecio>> AplicarPrecioSugeridoAsync(
        int id, SolicitudDeAplicarPrecios solicitud, CancellationToken ct = default)
    {
        var comprobante = await BuscarComprobanteAsync(id, ct);
        if (comprobante.Estado != EstadoCompra.Confirmada)
        {
            throw new ErrorDominio(
                "compra_no_confirmada", "Solo una compra confirmada tiene precio_sugerido para aplicar.", 409);
        }

        if (await EsNotaDeCreditoAsync(comprobante.IdTipoComprobante, ct))
        {
            throw new ErrorDominio(
                "nota_de_credito_no_aplica_precios", "Una nota de crédito no tiene precios para aplicar.", 400);
        }

        var items = await db.ItemsComprobanteCompra
            .Where(i => i.IdComprobanteCompra == id && i.IdArticulo != null && i.PrecioSugerido != null)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

        var idsArticulo = items.Select(i => i.IdArticulo!.Value).Distinct().ToList();
        var familiaPorArticulo = await db.Articulos
            .Where(a => idsArticulo.Contains(a.Id) && a.IdFamilia != null)
            .Select(a => new { a.Id, IdFamilia = a.IdFamilia!.Value })
            .ToDictionaryAsync(a => a.Id, a => a.IdFamilia, ct);
        var superadas = CalculadorDeCompra.ResolverLineasSuperadasDePrecio(
            [.. items.Select(i => (i.Orden, i.IdArticulo!.Value))], familiaPorArticulo);

        var resultados = new List<ResultadoAplicarPrecio>(items.Count);

        foreach (var item in items)
        {
            if (superadas.TryGetValue(item.Orden, out var ordenQueLaSupera))
            {
                var articuloQueLaSupera = items.First(i => i.Orden == ordenQueLaSupera).IdArticulo!.Value;

                resultados.Add(new ResultadoAplicarPrecio(
                    item.Orden, item.IdArticulo!.Value, false, null,
                    $"No se intentó: la línea {ordenQueLaSupera} (artículo #{articuloQueLaSupera}) es de la misma " +
                    "familia y de las líneas de una familia solo se intenta la de mayor orden. Si esa línea se " +
                    "aplica y su artículo sigue siendo miembro, su precio llega a toda la familia; ver el " +
                    "resultado de esa línea."));
                continue;
            }

            try
            {
                var precio = await servicioDePrecios.AbrirNuevoPrecioAsync(
                    item.IdArticulo!.Value,
                    solicitud.IdListaPrecio,
                    item.PrecioSugerido!.Value,
                    vigenteDesde: null,
                    solicitud.ConfirmarReemplazo,
                    ModoDeAlcanceDeFamilia.FamiliaSiCorresponde,
                    ct);

                resultados.Add(new ResultadoAplicarPrecio(item.Orden, item.IdArticulo.Value, true, precio.Precio, null));
            }
            catch (ErrorDominio error)
            {
                resultados.Add(new ResultadoAplicarPrecio(item.Orden, item.IdArticulo!.Value, false, null, error.Message));
            }
        }

        return resultados;
    }

    // ---- statements crudos: confirmar/anular (sibling raw SQL, ver el doc-comment de la clase) ----

    /// <summary>Fila devuelta por el UPDATE...RETURNING de <see cref="ConfirmarHeaderAsync"/> —
    /// design: Transactions — CONFIRMAR COMPRA, paso 1. Los valores son los que ESTE lock vio,
    /// nunca los leídos antes de entrar a la transacción. <c>IdProveedor</c>/<c>Total</c>
    /// ensanchan el <c>RETURNING</c> (stage-15-cc-proveedores-ledger, design decisión 4): la
    /// escritura del ledger de proveedor los necesita y este lock ya los tiene, así que leerlos
    /// del <c>preLectura</c> anterior o con un <c>SELECT</c> aparte sería confiar en un valor que
    /// un <c>PUT</c> concurrente pudo cambiar entre esa lectura y este lock (mutation target
    /// #15).
    ///
    /// <see cref="IdOrdenCompra"/> ensancha el <c>RETURNING</c> otra vez (stage-16-ordenes-de-
    /// compra, Slice 3, mismo criterio que decisión 4 de la 15 — mutation target #20): leerlo de
    /// <c>preLectura</c> (fuera de la transacción) confiaría en un valor que un <c>PUT</c>
    /// concurrente pudo cambiar entre esa lectura y ESTE lock.
    ///
    /// <see cref="DiscriminaIva"/> es el del comprobante tal como lo dejó el último guardado
    /// del borrador: con el costo efectivo de las líneas se calcula con él, no con el del tipo.
    /// <see cref="PreciosIncluyenIva"/> también: decide si el <c>total</c> de cada ítem ya trae el
    /// IVA al derivar el costo efectivo, y un <c>PUT</c> concurrente pudo cambiarlo antes del lock.</summary>
    private readonly record struct EncabezadoConfirmado(
        int IdPuntoVenta, int IdTipoComprobante, int IdProveedor, decimal Total, int? IdOrdenCompra, bool DiscriminaIva,
        bool PreciosIncluyenIva, int? IdComprobanteCompraAsociado);

    /// <summary>El predicado incluye <c>numero_externo</c>/<c>fecha_comprobante IS NOT NULL</c>
    /// además de <c>estado='borrador'</c> — validación bajo el mismo lock, resuelta por el propio
    /// predicado del UPDATE en vez de un chequeo posterior en C#: sin esto, un PUT concurrente que
    /// vacía esas columnas entre el pre-chequeo amistoso de <see cref="ConfirmarAsync"/> y este
    /// lock haría que este UPDATE viole <c>ck_comprobantes_compra_confirmada_completa</c> — un
    /// <c>PostgresException</c> crudo (nunca envuelto en <c>DbUpdateException</c>, a diferencia del
    /// camino de EF <c>SaveChanges</c>) que <c>ManejadorDeErrores</c> no puede clasificar y deja
    /// pasar como 500. <c>Ways.Application</c> no referencia Npgsql (Npgsql solo vive en
    /// Infrastructure), así que la única forma de evitar ese 500 sin acoplar la capa es que el
    /// propio predicado impida la violación en vez de atraparla después.</summary>
    private static async Task<EncabezadoConfirmado?> ConfirmarHeaderAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE comprobantes_compra SET estado = 'confirmada'::estado_compra, fecha_recepcion = $1, updated_at = $1 " +
            "WHERE id_comprobante_compra = $2 AND id_tenant = $3 AND estado = 'borrador'::estado_compra " +
            "AND numero_externo IS NOT NULL AND fecha_comprobante IS NOT NULL " +
            "RETURNING id_punto_venta, id_tipo_comprobante, id_proveedor, total, id_orden_compra, discrimina_iva, " +
            "precios_incluyen_iva, id_comprobante_compra_asociado";

        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return new EncabezadoConfirmado(
            lector.GetInt32(0), lector.GetInt32(1), lector.GetInt32(2), lector.GetDecimal(3),
            lector.IsDBNull(4) ? null : lector.GetInt32(4), lector.GetBoolean(5), lector.GetBoolean(6),
            lector.IsDBNull(7) ? null : lector.GetInt32(7));
    }

    /// <summary>Misma negativa que la anulación de una compra: el agregado del artículo y el saldo del lote no pueden
    /// quedar por debajo de cero. Los saldos son los del <c>RETURNING</c> de cada upsert, bajo el lock que ya tiene la
    /// transacción.</summary>
    private static void ExigirStockSuficienteParaLosAsientosQueSacan(
        IReadOnlyList<AsientoAplicado> asentados, bool esNotaDeCredito)
    {
        var codigo = esNotaDeCredito ? "nota_de_credito_stock_negativo" : "compra_stock_negativo";
        var documento = esNotaDeCredito ? "esta nota de crédito" : "esta compra";

        // El saldo que importa es el final de cada clave: dos líneas del mismo artículo (una que saca y otra que ingresa)
        // pasan por un saldo intermedio que no es el que queda. Se mira el último asiento de cada clave, y solo si en
        // neto esa clave saca stock. Depende de que AsentarAsync devuelva los asientos en el orden en que los aplicó.
        foreach (var porArticulo in asentados.GroupBy(a => (a.Asiento.IdSucursal, a.Asiento.IdArticulo)))
        {
            if (porArticulo.Sum(a => a.Asiento.Cantidad) < 0m && porArticulo.Last().CantidadAgregada < 0m)
            {
                throw new ErrorDominio(
                    codigo,
                    $"El artículo {porArticulo.Key.IdArticulo} quedaría con stock negativo al confirmar {documento}.",
                    409);
            }

            foreach (var porLote in porArticulo.Where(a => a.Asiento.IdLote is not null).GroupBy(a => a.Asiento.IdLote))
            {
                if (porLote.Sum(a => a.Asiento.Cantidad) < 0m && porLote.Last().CantidadDelLote < 0m)
                {
                    throw new ErrorDominio(
                        codigo,
                        $"El lote {porLote.Key} del artículo {porArticulo.Key.IdArticulo} quedaría con stock " +
                        $"negativo al confirmar {documento}.",
                        409);
                }
            }
        }
    }

    /// <summary>Lee razón social y CUIT del proveedor <c>FOR SHARE</c> (sin filtro de baja lógica: una baja no lo saca de
    /// una compra que ya lo referencia) y aplica <see cref="ReglaDeProveedorFiscal"/> sobre esa única lectura. Va en el
    /// recorrido de proveedores, el último de los locks de fila: una edición concurrente del proveedor espera a esta
    /// transacción o ya está comiteada y se la ve.</summary>
    private static async Task ExigirProveedorFiscalBajoLockAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idProveedor, bool registraLibroIva,
        CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT razon_social::text, cuit FROM proveedores WHERE id_proveedor = $1 AND id_tenant = $2 FOR SHARE";
        ParametrosDeComando.Agregar(comando, idProveedor);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            throw new InvalidOperationException($"No existe el proveedor {idProveedor} de la compra.");
        }

        ReglaDeProveedorFiscal.Exigir(
            registraLibroIva, lector.GetString(0), lector.IsDBNull(1) ? null : lector.GetString(1));
    }

    /// <summary>Las notas de crédito confirmadas que corrigen a esta factura. Se lee bajo el lock exclusivo del header de
    /// la factura, así que una nota que se está confirmando ya terminó (su FOR SHARE sobre la factura la hacía esperar) o
    /// todavía no tomó ese lock.</summary>
    private async Task<int> ContarNotasDeCreditoConfirmadasAsync(int idFactura, CancellationToken ct) =>
        await db.ComprobantesCompra.AsNoTracking()
            .CountAsync(c => c.IdComprobanteCompraAsociado == idFactura && c.Estado == EstadoCompra.Confirmada, ct);

    /// <summary>La factura que una nota de crédito dice corregir, leída <c>FOR SHARE</c> bajo la transacción de la
    /// confirmación de la nota: una anulación de la factura toma el header exclusivo, así que o espera a esta
    /// confirmación o ya está comiteada y se la ve anulada. Un solo statement trae la factura, su tipo y la empresa de su
    /// punto de venta; el lock es solo de la fila del comprobante.</summary>
    private static async Task<FacturaAsociada?> BloquearFacturaAsociadaAsync(
        DbConnection conexion, DbTransaction? transaccion, int idFactura, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT c.estado::text, c.id_proveedor, t.signo, t.registra_libro_iva, pv.id_empresa " +
            "FROM comprobantes_compra c " +
            "JOIN tipos_comprobante t ON t.id_tipo_comprobante = c.id_tipo_comprobante " +
            "JOIN puntos_venta pv ON pv.id_punto_venta = c.id_punto_venta " +
            "WHERE c.id_comprobante_compra = $1 AND c.id_tenant = $2 " +
            "FOR SHARE OF c";
        ParametrosDeComando.Agregar(comando, idFactura);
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

        return new FacturaAsociada(estado, lector.GetInt32(1), lector.GetInt16(2), lector.GetBoolean(3), lector.GetInt32(4));
    }

    /// <summary>Fila devuelta por el UPDATE...RETURNING de <see cref="MarcarAnuladaAsync"/>.
    /// <c>IdProveedor</c>/<c>Total</c> ensanchan el <c>RETURNING</c> (stage-15-cc-proveedores-
    /// ledger, design decisión 4/6). <c>Total</c> es una CORRECCIÓN registrada (tasks.md decisión
    /// 14, mismo criterio que la deviación 15 de slice 1): la lista literal de columnas de
    /// decisión 4 (`id_punto_venta, id_proveedor`) omite `total`, pero el paso 5 de la sección
    /// Transactions del propio design ("0 filas ⇒ compra pre-cutover ⇒ importeOriginal := total
    /// del RETURNING") exige leerlo de ESTE `RETURNING` — el mismo lock, cero round trips extra,
    /// exactamente la razón que decisión 4 da para ensanchar en primer lugar. `total` no cambia
    /// tras confirmar (spec comprobantes-compra: "confirmada... MUST be immutable"), así que este
    /// valor es tan autoritativo como cualquier otro leído bajo este lock.</summary>
    /// <c>IdOrdenCompra</c> ensancha el <c>RETURNING</c> otra vez (stage-16-ordenes-de-compra,
    /// Slice 3, mismo criterio que <c>EncabezadoConfirmado</c>): el paso 1.6 de
    /// <c>EjecutarAnulacionAsync</c> lo necesita para el guard de proyección, y este lock ya lo
    /// tiene.
    private readonly record struct EncabezadoAnulado(int IdPuntoVenta, int IdProveedor, decimal Total, int? IdOrdenCompra);

    private static async Task<EncabezadoAnulado?> MarcarAnuladaAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE comprobantes_compra SET estado = 'anulada'::estado_compra, updated_at = $1 " +
            "WHERE id_comprobante_compra = $2 AND id_tenant = $3 AND estado = 'confirmada'::estado_compra " +
            "RETURNING id_punto_venta, id_proveedor, total, id_orden_compra";

        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return new EncabezadoAnulado(
            lector.GetInt32(0), lector.GetInt32(1), lector.GetDecimal(2), lector.IsDBNull(3) ? null : lector.GetInt32(3));
    }

    private static async Task<bool> BloquearBorradorAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT 1 FROM comprobantes_compra " +
            "WHERE id_comprobante_compra = $1 AND id_tenant = $2 AND estado = 'borrador'::estado_compra " +
            "FOR UPDATE";

        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        var resultado = await comando.ExecuteScalarAsync(ct);
        return resultado is not null;
    }

    /// <summary><c>SELECT ... FOR SHARE</c> crudo, MISMO shape que <c>ServicioDePagos.ExigirCompraLigableAsync</c>: bajo la
    /// transacción de <see cref="EjecutarActualizacionAsync"/> y de <see cref="EjecutarAltaDeBorradorAsync"/> es un guard
    /// TOCTOU real contra una anulación concurrente de la MISMA OC (la anulación toma su propio lock EXCLUSIVO como primer
    /// statement): el <c>FOR SHARE</c> se sostiene hasta el commit del borrador. La autoridad VINCULANTE al confirmar sigue
    /// siendo el lock de posición 2 de <see cref="EjecutarConfirmarAsync"/>
    /// (<c>EscriturasDeOrdenDeCompra.BloquearYExigirRecibibleAsync</c>).
    /// Una orden solo se liga mientras está pendiente (una sola recepción la termina): <paramref name="esRecepcionNueva"/>
    /// es <c>false</c> cuando la compra confirmada YA es la recepción de esa orden y solo se revalida proveedor y punto de
    /// venta; una anulada nunca se liga.</summary>
    private async Task ExigirOrdenLigableAsync(
        int idOrdenCompra, int idTenant, int idProveedor, int idPuntoVenta, CancellationToken ct,
        bool esRecepcionNueva = true)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccionCruda;
        comando.CommandText =
            "SELECT estado::text, id_proveedor, id_punto_venta FROM ordenes_compra " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 FOR SHARE";
        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {idOrdenCompra}.");
        }

        var estado = lector.GetString(0);
        var idProveedorDeLaOrden = lector.GetInt32(1);
        var idPuntoVentaDeLaOrden = lector.GetInt32(2);

        var estadoDeLaOrden = EscriturasDeOrdenDeCompra.ParsearEstado(estado);
        if (estadoDeLaOrden == EstadoOrdenCompra.Anulada)
        {
            throw new ErrorDominio("orden_compra_anulada", "La orden de compra ligada está anulada.", 409);
        }

        if (esRecepcionNueva)
        {
            EscriturasDeOrdenDeCompra.ExigirRecibible(estadoDeLaOrden);
        }

        // mutation target #30: cada conjunto es su propia línea — borrar cualquiera de los dos
        // deja pasar una ligadura cruzada de proveedor o de punto de venta.
        if (idProveedorDeLaOrden != idProveedor)
        {
            throw new ErrorDominio(
                "proveedor_no_coincide_con_la_orden",
                "El proveedor indicado no coincide con el de la orden de compra.", 400);
        }

        if (idPuntoVentaDeLaOrden != idPuntoVenta)
        {
            throw new ErrorDominio(
                "punto_de_venta_no_coincide_con_la_orden",
                "El punto de venta indicado no coincide con el de la orden de compra.", 400);
        }
    }

    /// <summary>Asocia el código al artículo y al proveedor salvo que el proveedor ya lo tenga asignado (a este u otro
    /// artículo vivo). <c>ON CONFLICT DO NOTHING</c> contra <c>ux_codigos_proveedor_proveedor_codigo</c> hace el
    /// no-op idempotente y deja la transacción sana ante una asociación concurrente del mismo código, que un
    /// 23505 abortaría; el artículo se exige vivo en el mismo statement.</summary>
    private static async Task AsociarCodigoDeProveedorSiEstaLibreAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idArticulo, int idProveedor, string codigo,
        DateTimeOffset creadoEl, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "INSERT INTO codigos_proveedor (id_tenant, id_articulo, id_proveedor, codigo, created_at, updated_at) " +
            "SELECT $1, $2, $3, $4, $5, $5 " +
            "WHERE EXISTS (SELECT 1 FROM articulos WHERE id_articulo = $2 AND id_tenant = $1 AND deleted_at IS NULL) " +
            "ON CONFLICT (id_tenant, id_proveedor, codigo) WHERE deleted_at IS NULL DO NOTHING";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idArticulo);
        ParametrosDeComando.Agregar(comando, idProveedor);
        ParametrosDeComando.Agregar(comando, codigo);
        ParametrosDeComando.Agregar(comando, creadoEl);

        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>La familia de cada artículo de <paramref name="idsArticulo"/> que ES miembro (id de artículo →
    /// id de familia); los demás no aparecen. Un artículo dado de baja no es miembro. Es una lectura plana, sin
    /// lock de fila, DENTRO de la transacción de la confirmación y bajo el lock de membresía compartido: mientras
    /// la transacción corre ningún alta ni salida de una familia puede intercalarse, porque toman ese lock
    /// exclusivo. La baja lógica de un artículo no lo toma —se serializa por el lock de su fila—, así que puede
    /// comitear entre esta lectura y el bloqueo de <see cref="BloquearArticulosConCostoAsync"/>: el artículo
    /// dado de baja entonces no se devuelve en ese bloqueo ni recibe el costo de la familia, y los miembros que
    /// quedan siguen idénticos.</summary>
    private static async Task<IReadOnlyDictionary<int, int>> LeerFamiliasDeLosArticulosAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, IReadOnlyList<int> idsArticulo,
        CancellationToken ct)
    {
        var familiaPorArticulo = new Dictionary<int, int>();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT id_articulo, id_familia FROM articulos " +
            "WHERE id_tenant = $1 AND id_articulo = ANY($2) AND id_familia IS NOT NULL AND deleted_at IS NULL";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idsArticulo.ToArray());

        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            familiaPorArticulo[lector.GetInt32(0)] = lector.GetInt32(1);
        }

        return familiaPorArticulo;
    }

    /// <summary>Paso (2) del protocolo de locks de familias aplicado al costo: bloquea <c>FOR NO KEY
    /// UPDATE</c>, en UN statement ordenado por <c>id_articulo</c>, las filas de todos los artículos a los que
    /// la confirmación les escribe el costo —los miembros vivos de cada familia ganadora y los artículos
    /// sueltos ganadores— y devuelve cada uno con el costo que le toca, ascendentes por id. El orden del
    /// <c>ORDER BY</c> es el orden en que PostgreSQL toma los locks de fila, que es el que evita el ciclo con
    /// otro escritor de la misma familia; <c>NO KEY UPDATE</c> y no <c>UPDATE</c>, porque este último choca con
    /// el <c>FOR KEY SHARE</c> que toman las ventas por sus FK. Un artículo suelto ganador se escribe aunque
    /// esté dado de baja, como siempre —también uno dado de baja que conserva su <c>id_familia</c>, que ya no es
    /// miembro y entra por la segunda condición del <c>WHERE</c>—; los miembros de una familia, solo los
    /// vivos.</summary>
    private static async Task<List<(int IdArticulo, decimal Costo)>> BloquearArticulosConCostoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant,
        IReadOnlyList<ActualizacionDeCosto> actualizaciones, CancellationToken ct)
    {
        var costoPorFamilia = actualizaciones
            .Where(a => a.IdFamilia is not null)
            .ToDictionary(a => a.IdFamilia!.Value, a => a.Costo);
        var costoPorArticuloSuelto = actualizaciones
            .Where(a => a.IdFamilia is null)
            .ToDictionary(a => a.IdArticulo, a => a.Costo);

        var articulos = new List<(int IdArticulo, decimal Costo)>();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT id_articulo, id_familia FROM articulos " +
            "WHERE id_tenant = $1 AND ((id_familia = ANY($2) AND deleted_at IS NULL) OR id_articulo = ANY($3)) " +
            "ORDER BY id_articulo FOR NO KEY UPDATE";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, costoPorFamilia.Keys.ToArray());
        ParametrosDeComando.Agregar(comando, costoPorArticuloSuelto.Keys.ToArray());

        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            var idArticulo = lector.GetInt32(0);
            var costo = costoPorArticuloSuelto.TryGetValue(idArticulo, out var propio)
                ? propio
                : costoPorFamilia[lector.GetInt32(1)];

            articulos.Add((idArticulo, costo));
        }

        return articulos;
    }

    /// <summary>Escribe <c>costo_nominal</c> (y <c>updated_at</c>) de todos los artículos de
    /// <paramref name="articulos"/> con UN solo <c>UPDATE … FROM unnest(ids, costos)</c>, que empareja cada id con
    /// su costo por posición. Corre DESPUÉS de <see cref="BloquearArticulosConCostoAsync"/>, que ya dejó esas filas
    /// bloqueadas por esta transacción en orden ascendente: el <c>UPDATE</c> no espera a nadie y el orden en que
    /// recorre las filas no cambia el de los locks. Solo escribe los artículos que ese bloqueo devolvió —un miembro
    /// dado de baja en el medio no está—. Sin artículos no ejecuta ningún statement.</summary>
    private static async Task ActualizarCostosNominalesAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant,
        IReadOnlyList<(int IdArticulo, decimal Costo)> articulos, DateTimeOffset momento, CancellationToken ct)
    {
        if (articulos.Count == 0)
        {
            return;
        }

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE articulos SET costo_nominal = v.costo, updated_at = $1 " +
            "FROM unnest($2::int[], $3::numeric[]) AS v(id_articulo, costo) " +
            "WHERE articulos.id_articulo = v.id_articulo AND articulos.id_tenant = $4";

        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, articulos.Select(a => a.IdArticulo).ToArray());
        ParametrosDeComando.Agregar(comando, articulos.Select(a => a.Costo).ToArray());
        ParametrosDeComando.Agregar(comando, idTenant);

        await comando.ExecuteNonQueryAsync(ct);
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

    // ---- resolución de contexto (fuera de transacción) ---------------------------------------------

    private async Task<(
        TipoComprobante Tipo, Proveedor Proveedor, PuntoVenta PuntoVenta,
        IReadOnlyDictionary<int, Articulo> ArticuloPorId, IReadOnlyDictionary<int, decimal> PorcentajePorAlicuota,
        IReadOnlyDictionary<int, (decimal? MargenGrupo, decimal? MargenProveedor)> Margenes,
        decimal RedondeoDeSugerencia)>
        ResolverContextoAsync(SolicitudDeCompra solicitud, CancellationToken ct)
    {
        var tipo = await ResolverTipoDeCompraAsync(solicitud.IdTipoComprobante, ct);
        var proveedor = await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        var puntoVenta = await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);

        var idsArticulo = solicitud.Items.Where(i => i.IdArticulo is not null).Select(i => i.IdArticulo!.Value).Distinct().ToList();
        var articuloPorId = idsArticulo.Count == 0
            ? new Dictionary<int, Articulo>()
            : await db.Articulos.Where(a => idsArticulo.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);

        var idsArticuloFaltantes = idsArticulo.Except(articuloPorId.Keys).ToList();
        if (idsArticuloFaltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe el artículo {idsArticuloFaltantes[0]}.", 400);
        }

        var idsAlicuota = solicitud.Items.Select(i => i.IdAlicuotaIva).Distinct().ToList();
        var porcentajePorAlicuota = idsAlicuota.Count == 0
            ? new Dictionary<int, decimal>()
            : await db.AlicuotasIva.Where(a => idsAlicuota.Contains(a.Id)).ToDictionaryAsync(a => a.Id, a => a.Porcentaje, ct);

        var idsAlicuotaFaltantes = idsAlicuota.Except(porcentajePorAlicuota.Keys).ToList();
        if (idsAlicuotaFaltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la alícuota de IVA {idsAlicuotaFaltantes[0]}.", 400);
        }

        var margenes = await ResolverMargenesAsync(articuloPorId, ct);

        // Una compra no tiene empresa propia: es la de su punto de venta. Se resuelve una sola vez por compra.
        var redondeoDeSugerencia = await servicioDeParametros.ResolverRedondeoDeSugerenciaAsync(puntoVenta.IdEmpresa, ct);

        return (tipo, proveedor, puntoVenta, articuloPorId, porcentajePorAlicuota, margenes, redondeoDeSugerencia);
    }

    private async Task<IReadOnlyDictionary<int, (decimal? MargenGrupo, decimal? MargenProveedor)>> ResolverMargenesAsync(
        IReadOnlyDictionary<int, Articulo> articuloPorId, CancellationToken ct)
    {
        var idsGrupo = articuloPorId.Values.Where(a => a.IdGrupo is not null).Select(a => a.IdGrupo!.Value).Distinct().ToList();
        var margenPorGrupo = idsGrupo.Count == 0
            ? new Dictionary<int, decimal?>()
            : await db.Grupos.Where(g => idsGrupo.Contains(g.Id)).ToDictionaryAsync(g => g.Id, g => g.Margen, ct);

        var idsProveedor = articuloPorId.Values
            .Where(a => a.IdProveedorHabitual is not null)
            .Select(a => a.IdProveedorHabitual!.Value)
            .Distinct()
            .ToList();
        var margenPorProveedor = idsProveedor.Count == 0
            ? new Dictionary<int, decimal?>()
            : await db.Proveedores.Where(p => idsProveedor.Contains(p.Id)).ToDictionaryAsync(p => p.Id, p => p.Margen, ct);

        return articuloPorId.ToDictionary(
            kv => kv.Key,
            kv => (
                kv.Value.IdGrupo is { } g && margenPorGrupo.TryGetValue(g, out var mg) ? mg : (decimal?)null,
                kv.Value.IdProveedorHabitual is { } p && margenPorProveedor.TryGetValue(p, out var mp) ? mp : (decimal?)null));
    }

    private static (IReadOnlyList<LineaDeCompra> Lineas, CompraCalculada Calculada) Calcular(
        IReadOnlyList<LineaDeCompraSolicitada> items, bool discriminaIva,
        IReadOnlyDictionary<int, decimal> porcentajePorAlicuota,
        IReadOnlyDictionary<int, (decimal? MargenGrupo, decimal? MargenProveedor)> margenes,
        IReadOnlyDictionary<int, decimal>? ivaImpreso,
        bool preciosIncluyenIva,
        IReadOnlyList<PercepcionDeCompra> percepciones,
        decimal redondeoDeSugerencia,
        bool esNotaDeCredito = false)
    {
        var orden = 1;
        var lineas = items
            .Select(i => new LineaDeCompra(
                orden++, i.IdArticulo, i.Descripcion, i.Unidades, i.Bultos, i.UnidadesPorBulto,
                i.CostoUnitario, i.Descuento, i.IdAlicuotaIva, porcentajePorAlicuota[i.IdAlicuotaIva],
                !esNotaDeCredito && (i.ActualizaCosto ?? i.IdArticulo is not null), i.ImpuestoInterno))
            .ToList();

        // Una nota de crédito no mueve costos, así que tampoco sugiere precios: sin márgenes el cálculo no sugiere ninguno.
        var margenesDelCalculo = esNotaDeCredito
            ? new Dictionary<int, (decimal? MargenGrupo, decimal? MargenProveedor)>()
            : margenes;

        var calculada = CalculadorDeCompra.Calcular(
            lineas, discriminaIva, margenesDelCalculo, ivaImpreso, preciosIncluyenIva, percepciones, redondeoDeSugerencia);
        return (lineas, calculada);
    }

    private static IReadOnlyList<PercepcionDeCompra> ConvertirPercepciones(IReadOnlyList<PercepcionSolicitada>? percepciones) =>
        percepciones?.Select(p => new PercepcionDeCompra(p.Tipo, p.BaseImponible, p.Alicuota, p.Importe)).ToList() ?? [];

    private static List<PercepcionComprobanteCompra> MaterializarPercepciones(
        int idComprobante, int idTenant, CompraCalculada calculada, DateTimeOffset momento) =>
        calculada.Percepciones
            .Select(p => new PercepcionComprobanteCompra
            {
                IdTenant = idTenant,
                IdComprobanteCompra = idComprobante,
                Tipo = p.Tipo,
                BaseImponible = p.BaseImponible,
                Alicuota = p.Alicuota,
                Importe = p.Importe,
                CreatedAt = momento,
                UpdatedAt = momento
            })
            .ToList();

    /// <summary>Una alícuota repetida en el override es ambigua: se rechaza en vez de quedarse con
    /// una de las dos en silencio.</summary>
    private static IReadOnlyDictionary<int, decimal>? ConvertirIvaImpreso(IReadOnlyList<IvaImpresoSolicitado>? ivaImpreso)
    {
        if (ivaImpreso is null)
        {
            return null;
        }

        var porAlicuota = new Dictionary<int, decimal>(ivaImpreso.Count);
        foreach (var impreso in ivaImpreso)
        {
            if (!porAlicuota.TryAdd(impreso.IdAlicuotaIva, impreso.Iva))
            {
                throw new ErrorDominio(
                    "iva_impreso_duplicado", $"La alícuota {impreso.IdAlicuotaIva} viene repetida en el IVA impreso.", 400);
            }
        }

        return porAlicuota;
    }

    private static List<AlicuotaComprobanteCompra> MaterializarAlicuotas(
        int idComprobante, int idTenant, CompraCalculada calculada, DateTimeOffset momento) =>
        calculada.Alicuotas
            .Select(a => new AlicuotaComprobanteCompra
            {
                IdTenant = idTenant,
                IdComprobanteCompra = idComprobante,
                IdAlicuotaIva = a.IdAlicuotaIva,
                Porcentaje = a.Porcentaje,
                Neto = a.Neto,
                Iva = a.Iva,
                CreatedAt = momento,
                UpdatedAt = momento
            })
            .ToList();

    /// <summary>Etapa 12, slice 5 (design: Write site 2 — "codigo_lote y fecha_vencimiento pasan
    /// derecho por MaterializarItems, sin resolución"): <paramref name="solicitudItems"/> viaja en
    /// paralelo a <paramref name="lineas"/>/<paramref name="calculada"/> (mismo orden, mismo
    /// índice — <c>Calcular</c> los produjo a partir de la misma lista) solo para llevar el input
    /// crudo de lote hasta la entidad; <c>CalculadorDeCompra</c> (Domain, aritmética pura) no
    /// necesita saber que existen.</summary>
    private static List<ItemComprobanteCompra> MaterializarItems(
        int idComprobante, int idTenant, IReadOnlyList<LineaDeCompra> lineas, CompraCalculada calculada,
        IReadOnlyList<LineaDeCompraSolicitada> solicitudItems, IReadOnlyList<string?> codigosDeProveedor,
        DateTimeOffset momento)
    {
        var items = new List<ItemComprobanteCompra>(lineas.Count);

        for (var i = 0; i < lineas.Count; i++)
        {
            var linea = lineas[i];
            var item = calculada.Items[i];
            var solicitudItem = solicitudItems[i];

            items.Add(new ItemComprobanteCompra
            {
                IdTenant = idTenant,
                IdComprobanteCompra = idComprobante,
                Orden = linea.Orden,
                IdArticulo = linea.IdArticulo,
                Descripcion = linea.Descripcion,
                Cantidad = item.Cantidad,
                Bultos = linea.Bultos,
                UnidadesPorBulto = linea.UnidadesPorBulto,
                CostoUnitario = linea.CostoUnitario,
                Descuento = linea.Descuento,
                IdAlicuotaIva = linea.IdAlicuotaIva,
                PorcentajeIva = linea.PorcentajeIva,
                Total = item.Total,
                ImpuestoInterno = linea.ImpuestoInterno,
                ActualizaCosto = item.ActualizaCosto,
                PrecioSugerido = item.PrecioSugerido,
                CodigoLote = NormalizarOpcional(solicitudItem.CodigoLote),
                FechaVencimiento = solicitudItem.FechaVencimiento,
                CodigoProveedor = codigosDeProveedor[i],
                CreatedAt = momento,
                UpdatedAt = momento
            });
        }

        return items;
    }

    /// <summary>Recorta el código de proveedor de cada línea (vacío equivale a ninguno) y rechaza con 400 el que
    /// supera el máximo. Corre antes de abrir la transacción de escritura, así que un rechazo no toma ningún lock
    /// ni llega a la base.</summary>
    private static List<string?> NormalizarCodigosDeProveedor(IReadOnlyList<LineaDeCompraSolicitada> items) =>
        items.Select(i => ReglaDeCodigoProveedor.NormalizarOpcional(i.CodigoProveedor, "codigo_proveedor")).ToList();

    private static bool EsLineaQueSaca(LineaDeCompraSolicitada item) =>
        item.Unidades + (item.Bultos ?? 0m) * (item.UnidadesPorBulto ?? 0m) < 0m;

    /// <summary>Un concepto (sin artículo) no recibe mercadería, así que un lote no tiene dónde
    /// resolverse: <c>codigo_lote</c>/<c>fecha_vencimiento</c> se rechazan en vez de descartarse.
    /// Descripción, bultos y <c>actualizaCosto</c> los valida <see cref="CalculadorDeCompra"/>.</summary>
    private static void ValidarLineasDeConcepto(IReadOnlyList<LineaDeCompraSolicitada> items)
    {
        foreach (var item in items.Where(i => i.IdArticulo is null))
        {
            if (!string.IsNullOrWhiteSpace(item.CodigoLote) || item.FechaVencimiento is not null)
            {
                throw new ErrorDominio(
                    "concepto_con_lote", "Una línea por concepto no admite lote ni fecha de vencimiento.", 400);
            }
        }
    }

    /// <summary>Chequeo puro (spec comprobantes-compra: "Expired Reception Is Refused") — corre
    /// ANTES de cualquier lectura de base de datos, en cada guardado de borrador (creación o
    /// edición), no solo al confirmar. Deliberadamente incondicional a <c>controla_lote</c>: el
    /// esquema (<c>ck_items_comprobante_compra_lote_input</c>) ya permite que cualquier línea
    /// cargue <c>fecha_vencimiento</c>, y el spec no condiciona este rechazo a que el artículo sea
    /// lot-effective en ese momento.
    ///
    /// Guard primario (judgment-day, slice 5, FIX 1a): un <c>codigo_lote</c> no vacío sin
    /// <c>fecha_vencimiento</c> jamás puede resolver a un lote válido (<c>ResolverOCrearAsync</c>
    /// exige fecha) — se rechaza acá, ANTES de tocar la base, con el mismo código
    /// (<c>lote_input_incompleto</c>) que el backstop de esquema
    /// <c>ck_items_comprobante_compra_lote_input</c> traduce en <c>ManejadorDeErrores</c> por si
    /// algún camino futuro esquiva este guard.</summary>
    private static void ValidarVencimientosDeRecepcion(
        IReadOnlyList<LineaDeCompraSolicitada> items, DateOnly hoy, Func<LineaDeCompraSolicitada, bool>? sinVerificarVencimiento = null)
    {
        foreach (var item in items)
        {
            if (!string.IsNullOrWhiteSpace(item.CodigoLote) && item.FechaVencimiento is null)
            {
                throw new ErrorDominio(
                    "lote_input_incompleto",
                    $"El artículo {item.IdArticulo} trae codigo_lote sin fecha_vencimiento; ambos son " +
                    "requeridos juntos.",
                    400);
            }

            // E6: en la edición de una compra confirmada, la línea que conserva su lote ya entró al stock y no se
            // vuelve a verificar contra "hoy" (puede haber vencido desde entonces); solo el código sin fecha de arriba
            // sigue rechazándose en toda línea.
            // Una línea de cantidad negativa saca mercadería en vez de ingresarla: un lote vencido puede salir.
            if (item.FechaVencimiento is { } fecha && ReglaDeLotes.EstaVencido(fecha, hoy)
                && !EsLineaQueSaca(item) && sinVerificarVencimiento?.Invoke(item) != true)
            {
                throw new ErrorDominio(
                    "lote_vencido_en_recepcion",
                    $"La fecha de vencimiento del artículo {item.IdArticulo} ya pasó; una recepción no puede " +
                    "ingresar mercadería vencida.",
                    409);
            }
        }
    }

    /// <summary>Las validaciones del guardado de un borrador que dependen del tipo del comprobante. Una nota de crédito
    /// devuelve mercadería, así que un lote vencido puede devolverse y su fecha en el pasado no se rechaza; el resto de
    /// sus reglas (<see cref="ReglaDeNotaDeCredito"/>) y la factura asociada se validan acá. La lectura de la factura es
    /// un chequeo de UX sin lock: la autoridad es la relectura bajo lock de <see cref="EjecutarConfirmarAsync"/>.
    /// Devuelve si el tipo es una nota de crédito.</summary>
    private async Task<bool> ValidarSegunElTipoAsync(
        TipoComprobante tipo, SolicitudDeCompra solicitud, PuntoVenta puntoVenta, DateTimeOffset momento, CancellationToken ct)
    {
        var esNotaDeCredito = ReglaDeNotaDeCredito.EsNotaDeCredito(tipo.Signo);

        ValidarVencimientosDeRecepcion(
            solicitud.Items, DateOnly.FromDateTime(momento.UtcDateTime), esNotaDeCredito ? _ => true : null);
        ReglaDeNotaDeCredito.ExigirCoherenciaConElTipo(
            tipo.Signo, solicitud.IdComprobanteCompraAsociado, solicitud.IdOrdenCompra, solicitud.Items.Select(i => i.ActualizaCosto));

        if (solicitud.IdComprobanteCompraAsociado is { } idAsociada)
        {
            var asociada = await db.ComprobantesCompra.AsNoTracking()
                .Where(c => c.Id == idAsociada)
                .Join(
                    db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"]), c => c.IdTipoComprobante, t => t.Id,
                    (c, t) => new { c.Estado, c.IdProveedor, c.IdPuntoVenta, t.Signo, t.RegistraLibroIva })
                .FirstOrDefaultAsync(ct);

            var idEmpresaDeLaFactura = asociada is null
                ? 0
                : await db.PuntosVenta.IgnoreQueryFilters(["BajaLogica"])
                    .Where(pv => pv.Id == asociada.IdPuntoVenta)
                    .Select(pv => pv.IdEmpresa)
                    .FirstAsync(ct);

            ReglaDeNotaDeCredito.ExigirFacturaAsociable(
                asociada is null
                    ? null
                    : new FacturaAsociada(
                        asociada.Estado, asociada.IdProveedor, asociada.Signo, asociada.RegistraLibroIva, idEmpresaDeLaFactura),
                idAsociada, solicitud.IdProveedor, puntoVenta.IdEmpresa);
        }

        return esNotaDeCredito;
    }

    private async Task<TipoComprobante> ResolverTipoDeCompraAsync(int idTipoComprobante, CancellationToken ct)
    {
        var tipo = await db.TiposComprobante.FirstOrDefaultAsync(t => t.Id == idTipoComprobante, ct);

        if (tipo is null || !tipo.Activo || tipo.Clase != ClaseComprobante.Compra)
        {
            throw new ErrorDominio(
                "tipo_de_compra_invalido", $"El tipo de comprobante {idTipoComprobante} no es un tipo de compra válido.", 400);
        }

        return tipo;
    }

    private async Task<Proveedor> ResolverProveedorAsync(int idProveedor, CancellationToken ct) =>
        await db.Proveedores.FirstOrDefaultAsync(p => p.Id == idProveedor, ct)
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            ?? throw ErrorDominio.NoEncontrado($"No existe el proveedor {idProveedor}.");

    private async Task<PuntoVenta> ResolverPuntoVentaAsync(int idPuntoVenta, CancellationToken ct) =>
        await db.PuntosVenta.FirstOrDefaultAsync(pv => pv.Id == idPuntoVenta, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");

    private async Task<ComprobanteCompra> BuscarComprobanteAsync(int id, CancellationToken ct) =>
        await db.ComprobantesCompra.FirstOrDefaultAsync(c => c.Id == id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la compra {id}.");

    /// <summary>Etapa 12, slice 5 — mismo patrón que
    /// <c>ServicioDeLotes.ResolverDiasAlertaAsync</c> (Slice 3): una query filtrada por clave y
    /// empresa, delegando la precedencia PV &gt; empresa a <c>ResolucionDeParametros.Resolver</c>.
    /// Fuera del presupuesto de comandos del checkout — esta clase no lo comparte.</summary>
    private async Task<bool> ResolverLotesHabilitadoAsync(int idEmpresa, int idPuntoVenta, CancellationToken ct)
    {
        var valorJson = await ConsultaDeParametros.ResolverDePuntoVentaAsync(
            db, ParametroConocido.LotesHabilitado.Clave, idEmpresa, idPuntoVenta, ct);
        return JsonSerializer.Deserialize<bool>(valorJson);
    }

    private static string? NormalizarOpcional(string? valor)
    {
        var limpio = valor?.Trim();
        return string.IsNullOrEmpty(limpio) ? null : limpio;
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            ?? throw new InvalidOperationException(
                "ServicioDeCompras requiere un actor de tenant; GestionDeCatalogo no admite plataforma.");

    /// <summary>El costo de las líneas es del back-office: el vendedor lee las compras para saber
    /// cuánto debe pagar desde el turno, pero no ve costo, descuento, total de línea ni precio
    /// sugerido. Los totales del encabezado se conservan.</summary>
    private bool PuedeVerCostos => contexto.Rol is RolConocido.Admin or RolConocido.Supervisor;

    private CompraDetalle Proyectar(
        ComprobanteCompra comprobante, IReadOnlyList<ItemComprobanteCompra> items,
        IReadOnlyList<AlicuotaComprobanteCompra> alicuotas, IReadOnlyList<PercepcionComprobanteCompra> percepciones,
        decimal pagado, bool esNotaDeCredito = false) => new(
        comprobante.Id, comprobante.IdProveedor, comprobante.IdTipoComprobante, comprobante.IdPuntoVenta,
        comprobante.NumeroExterno, comprobante.FechaComprobante, comprobante.FechaRecepcion,
        comprobante.Subtotal, comprobante.DescuentoTotal, comprobante.IvaTotal, comprobante.Total,
        comprobante.Observaciones, comprobante.Estado,
        items
            .OrderBy(i => i.Orden)
            .Select(i => new ItemDeCompra(
                i.Orden, i.IdArticulo, i.Descripcion, i.Cantidad, i.Bultos, i.UnidadesPorBulto,
                PuedeVerCostos ? i.CostoUnitario : null, PuedeVerCostos ? i.Descuento : null, i.IdAlicuotaIva,
                i.PorcentajeIva, PuedeVerCostos ? i.Total : null, i.ActualizaCosto,
                PuedeVerCostos ? i.PrecioSugerido : null, i.CodigoLote, i.FechaVencimiento, i.IdLote, i.CodigoProveedor,
                PuedeVerCostos ? i.ImpuestoInterno : null))
            .ToList(),
        comprobante.IdOrdenCompra,
        comprobante.DiscriminaIva,
        alicuotas
            .OrderBy(a => a.IdAlicuotaIva)
            .Select(a => new AlicuotaDeCompra(
                a.IdAlicuotaIva, a.Porcentaje, PuedeVerCostos ? a.Neto : null, PuedeVerCostos ? a.Iva : null))
            .ToList(),
        comprobante.PreciosIncluyenIva,
        percepciones
            .OrderBy(x => x.Tipo, StringComparer.Ordinal)
            .Select(x => new PercepcionDeCompraDetalle(
                x.Tipo, x.Alicuota, PuedeVerCostos ? x.BaseImponible : null, PuedeVerCostos ? x.Importe : null))
            .ToList(),
        pagado,
        ReglaDePagoDeCompra.SaldoPendiente(comprobante.Estado, esNotaDeCredito, comprobante.Total, pagado),
        comprobante.Origen,
        comprobante.ImpuestosInternos,
        comprobante.IdComprobanteCompraAsociado);
}
