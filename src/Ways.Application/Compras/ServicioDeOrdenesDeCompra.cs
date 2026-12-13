using System.Data;
using System.Data.Common;
using System.Linq.Expressions;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Composicion;
using Ways.Application.Listados;
using Ways.Application.Organizacion;
using Ways.Application.Ventas;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Reportes;
using Ways.Domain.Usuarios;

namespace Ways.Application.Compras;

/// <summary>
/// Órdenes de compra: creación ya numerada y pendiente (<see cref="CrearAsync"/>), edición y anulación solo mientras está
/// pendiente, y las lecturas (listado y detalle con cobertura). El estado posterior a la recepción lo escribe únicamente
/// <see cref="EscriturasDeOrdenDeCompra"/>, llamada SOLO desde <see cref="ServicioDeCompras"/>: una sola recepción —una
/// compra confirmada ligada— termina la orden como <c>recibida</c> o <c>parcial</c>.
///
/// OD9 (orquestador, apply de esta slice): los resolvers 404 de proveedor/punto de venta son
/// PRIVADOS y PROPIOS de esta clase — copian la FORMA exacta de
/// <see cref="ServicioDeCompras.ResolverProveedorAsync"/>/<c>ResolverPuntoVentaAsync</c> (ambos
/// <c>private</c> ahí, así que no hay nada que reusar por composición) en vez de promoverlos a un
/// helper compartido: mismo criterio que <c>ServicioDePagos</c> ya aplica frente a
/// <c>ServicioDeCompras</c> para el mismo par de resoluciones.
/// </summary>
public partial class ServicioDeOrdenesDeCompra(IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto)
{
    // ---- lectura: listado paginado (design decisión 15, task 5.2) ---------------------------------

    /// <summary>Lista las órdenes del filtro, con lo que la grilla muestra y un pie de totales sobre TODO el conjunto
    /// filtrado. Total estimado y sin recibir salen de las líneas de cada orden y del libro de recepción (no hay columna que
    /// los guarde), así que el filtro se resuelve en la base y el resto —orden, página y pie— en memoria sobre ese conjunto:
    /// ordenar por un importe derivado solo es correcto sobre todas las filas, no sobre la página.
    ///
    /// Sin orden pedido: <c>FechaEmision</c> e <c>Id</c> descendentes (el orden de siempre). Con orden: la columna pedida y
    /// SIEMPRE <c>Id</c> ascendente como desempate — <c>fecha_emision</c> es un solo <c>reloj.Ahora</c> por operación, así que
    /// un fixture entero bajo <c>RelojFijo</c> empata por construcción y la paginación duplica/saltea filas sin él (mutation
    /// target #34b, parte 1). Un valor ausente (sin número, sin fecha esperada, sin cotizar, proveedor o punto de venta
    /// dado de baja o con FK colgante) va al final en las dos direcciones; el estado ordena por su etiqueta.</summary>
    public async Task<PaginaDeOrdenesDeCompra> ListarAsync(
        int? idProveedor = null,
        int? idPuntoVenta = null,
        EstadoOrdenCompra? estado = null,
        DateTimeOffset? desde = null,
        DateTimeOffset? hasta = null,
        int pagina = 1,
        int tamanio = 25,
        string? orden = null,
        string? direccion = null,
        int? idLoteRecurrente = null,
        CancellationToken ct = default)
    {
        var puedeVerCostos = PuedeVerCostos;
        var ordenPedido = OrdenDeListado.Interpretar(
            orden, direccion, ClavesDeOrden, c => puedeVerCostos || !EsColumnaDeImporte(c));

        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        var query = ConstruirQuery(idProveedor, idPuntoVenta, estado, desde, hasta, idLoteRecurrente);
        var idsDelFiltro = query.Select(o => o.Id);

        var cabeceras = await query
            .Select(o => new CabeceraDeListado(
                o.Id, o.IdProveedor, o.IdPuntoVenta, o.Numero, o.FechaEmision, o.FechaEsperada, o.Estado, o.IdOrdenCompraRecurrente))
            .ToListAsync(ct);

        var items = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => idsDelFiltro.Contains(i.IdOrdenCompra) && i.DeletedAt == null)
            .ToListAsync(ct);
        var itemsPorOrden = items.ToLookup(i => i.IdOrdenCompra);

        var recibidoPorOrden = (await LeerRecibidoAsync(
                c => c.IdOrdenCompra != null && idsDelFiltro.Contains(c.IdOrdenCompra.Value), ct))
            .ToLookup(r => r.IdOrdenCompra);

        var comprasPorOrden = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.IdOrdenCompra != null && idsDelFiltro.Contains(c.IdOrdenCompra.Value) && c.DeletedAt == null)
            .GroupBy(c => c.IdOrdenCompra!.Value)
            .Select(g => new { IdOrden = g.Key, Cantidad = g.Count() })
            .ToDictionaryAsync(g => g.IdOrden, g => g.Cantidad, ct);

        var lotes = await LeerResumenesDeLotesAsync(
            cabeceras.Where(c => c.IdLote is not null).Select(c => c.IdLote!.Value).Distinct().ToList(), ct);
        var proveedores = await ReferenciasDeListado.ProveedoresVisiblesAsync(
            db, contexto,
            cabeceras.Select(c => c.IdProveedor).Concat(lotes.Values.Select(l => l.IdProveedor)).Distinct().ToList(), ct);
        var idsPuntoVenta = cabeceras.Select(c => c.IdPuntoVenta).Distinct().ToList();
        var puntosVenta = await db.PuntosVenta.AsNoTracking()
            .Where(pv => idsPuntoVenta.Contains(pv.Id))
            .ToDictionaryAsync(pv => pv.Id, pv => pv.Nombre, ct);
        var zonas = await ResolverZonasAsync(idsPuntoVenta, ct);
        var ahora = reloj.Ahora;
        var zonaPorDefecto = ZonaPorDefecto();

        var filas = cabeceras
            .Select(c =>
            {
                var metricas = CalcularMetricas(c.Estado, itemsPorOrden[c.Id].ToList(), recibidoPorOrden[c.Id].ToList());
                var hoy = PeriodoDeConsulta.HoyLocal(ahora, zonas.GetValueOrDefault(c.IdPuntoVenta) ?? zonaPorDefecto);

                return new FilaDeListado(
                    c.Id, c.FechaEmision,
                    new OrdenDeCompraListada(
                        c.Id, c.IdProveedor, c.IdPuntoVenta, c.Numero, c.FechaEmision, c.FechaEsperada, c.Estado,
                        proveedores.GetValueOrDefault(c.IdProveedor),
                        puntosVenta.GetValueOrDefault(c.IdPuntoVenta),
                        puedeVerCostos ? metricas.Calculada.Total : null,
                        puedeVerCostos ? metricas.Totales.Faltante : null,
                        metricas.Totales.FaltanteUnidades,
                        CalculadorDeOrdenDeCompra.EstaAtrasada(c.Estado, c.FechaEsperada, hoy),
                        comprasPorOrden.GetValueOrDefault(c.Id),
                        c.IdLote,
                        c.IdLote is { } idLote && lotes.TryGetValue(idLote, out var lote)
                            ? new ResumenDeLoteRecurrente(
                                lote.Id, lote.Desde, lote.Hasta, PlanificadorDeOrdenRecurrente.DecodificarDias(lote.Mascara),
                                proveedores.GetValueOrDefault(lote.IdProveedor))
                            : null));
            })
            .ToList();

        var pie = new TotalesDeListadoDeOrdenes(
            puedeVerCostos ? SumarOnull(filas.Select(f => f.Fila.TotalEstimado)) : null,
            puedeVerCostos ? SumarOnull(filas.Select(f => f.Fila.SinRecibir)) : null,
            filas.Sum(f => f.Fila.SinRecibirUnidades));

        var pagina_ = Ordenar(filas, ordenPedido)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .Select(f => f.Fila)
            .ToList();

        return new PaginaDeOrdenesDeCompra(pagina_, filas.Count, pagina, tamanio, pie);
    }

    private static decimal? SumarOnull(IEnumerable<decimal?> valores)
    {
        var presentes = valores.Where(v => v is not null).Select(v => v!.Value).ToList();
        return presentes.Count > 0 ? presentes.Sum() : null;
    }

    private static bool EsColumnaDeImporte(ColumnaDeOrdenDeOrdenesDeCompra columna) =>
        columna is ColumnaDeOrdenDeOrdenesDeCompra.TotalEstimado or ColumnaDeOrdenDeOrdenesDeCompra.SinRecibir;

    private sealed record CabeceraDeListado(
        int Id, int IdProveedor, int IdPuntoVenta, long? Numero, DateTimeOffset FechaEmision, DateOnly? FechaEsperada,
        EstadoOrdenCompra Estado, int? IdLote);

    private sealed record LoteDeListado(int Id, int IdProveedor, DateOnly Desde, DateOnly Hasta, short Mascara);

    /// <summary>Los lotes de las órdenes de la consulta, en una sola lectura. Un lote dado de baja lógica igual se muestra:
    /// la orden sigue siendo de él.</summary>
    private async Task<IReadOnlyDictionary<int, LoteDeListado>> LeerResumenesDeLotesAsync(
        IReadOnlyList<int> idsLote, CancellationToken ct) =>
        idsLote.Count == 0
            ? new Dictionary<int, LoteDeListado>()
            : await db.OrdenesCompraRecurrentes.AsNoTracking()
                .IgnoreQueryFilters(["BajaLogica"])
                .Where(l => idsLote.Contains(l.Id))
                .Select(l => new LoteDeListado(l.Id, l.IdProveedor, l.Desde, l.Hasta, l.DiasDeLaSemana))
                .ToDictionaryAsync(l => l.Id, ct);

    private sealed record FilaDeListado(int Id, DateTimeOffset FechaEmision, OrdenDeCompraListada Fila);

    private static IEnumerable<FilaDeListado> Ordenar(
        IReadOnlyList<FilaDeListado> filas, OrdenDeListado<ColumnaDeOrdenDeOrdenesDeCompra>? orden)
    {
        if (orden is not { } pedido)
        {
            return filas.OrderByDescending(f => f.FechaEmision).ThenByDescending(f => f.Id);
        }

        Func<OrdenDeCompraListada, IComparable?> clave = pedido.Columna switch
        {
            ColumnaDeOrdenDeOrdenesDeCompra.Numero => o => o.Numero,
            ColumnaDeOrdenDeOrdenesDeCompra.Proveedor => o => o.NombreProveedor,
            ColumnaDeOrdenDeOrdenesDeCompra.PuntoVenta => o => o.NombrePuntoVenta,
            ColumnaDeOrdenDeOrdenesDeCompra.Estado => o => EtiquetasDeEstadoDeDocumento.OrdenCompra[o.Estado],
            ColumnaDeOrdenDeOrdenesDeCompra.FechaEmision => o => o.FechaEmision,
            ColumnaDeOrdenDeOrdenesDeCompra.FechaEsperada => o => o.FechaEsperada,
            ColumnaDeOrdenDeOrdenesDeCompra.TotalEstimado => o => o.TotalEstimado,
            ColumnaDeOrdenDeOrdenesDeCompra.SinRecibir => o => o.SinRecibir,
            _ => throw new InvalidOperationException($"Columna de orden sin clave: {pedido.Columna}.")
        };

        var lista = filas.ToList();
        lista.Sort((a, b) =>
        {
            var ka = clave(a.Fila);
            var kb = clave(b.Fila);

            if (ka is null || kb is null)
            {
                return ka is null && kb is null ? a.Id.CompareTo(b.Id) : ka is null ? 1 : -1;
            }

            var comparacion = ka is string ta
                ? string.Compare(ta, (string)kb, StringComparison.OrdinalIgnoreCase)
                : ka.CompareTo(kb);

            return comparacion != 0 ? (pedido.Descendente ? -comparacion : comparacion) : a.Id.CompareTo(b.Id);
        });

        return lista;
    }

    public static readonly IReadOnlyDictionary<string, ColumnaDeOrdenDeOrdenesDeCompra> ClavesDeOrden =
        new Dictionary<string, ColumnaDeOrdenDeOrdenesDeCompra>(StringComparer.Ordinal)
        {
            ["numero"] = ColumnaDeOrdenDeOrdenesDeCompra.Numero,
            ["proveedor"] = ColumnaDeOrdenDeOrdenesDeCompra.Proveedor,
            ["puntoVenta"] = ColumnaDeOrdenDeOrdenesDeCompra.PuntoVenta,
            ["estado"] = ColumnaDeOrdenDeOrdenesDeCompra.Estado,
            ["fechaEmision"] = ColumnaDeOrdenDeOrdenesDeCompra.FechaEmision,
            ["fechaEsperada"] = ColumnaDeOrdenDeOrdenesDeCompra.FechaEsperada,
            ["totalEstimado"] = ColumnaDeOrdenDeOrdenesDeCompra.TotalEstimado,
            ["sinRecibir"] = ColumnaDeOrdenDeOrdenesDeCompra.SinRecibir,
        };

    /// <summary>Cláusulas bajo prueba (<c>mutation-proof-tests</c>, design.md:194-204, mutation
    /// target #34b), en orden de daño si se pierden (el orden y la paginación viven ahora en <see cref="Ordenar"/>):
    ///   <c>Where(o => o.IdProveedor == p)</c> / <c>Where(o => o.Id == id)</c> → una OC filtra las
    ///                                                                          de otra entidad
    ///   el desempate por <c>Id</c> de <see cref="Ordenar"/> → con <c>fecha_emision</c> empatada (<c>RelojFijo</c>)
    ///                                        la paginación duplica y saltea
    ///   cada <c>if (idProveedor/idPuntoVenta/estado/desde/hasta is { } x)</c> → un filtro ignorado
    ///                                                                          devuelve de más, en silencio
    /// </summary>
    private IQueryable<OrdenCompra> ConstruirQuery(
        int? idProveedor, int? idPuntoVenta, EstadoOrdenCompra? estado, DateTimeOffset? desde, DateTimeOffset? hasta,
        int? idLoteRecurrente = null)
    {
        var query = db.OrdenesCompra.AsQueryable();

        if (idProveedor is { } p)
        {
            query = query.Where(o => o.IdProveedor == p);
        }

        if (idPuntoVenta is { } pv)
        {
            query = query.Where(o => o.IdPuntoVenta == pv);
        }

        if (estado is { } e)
        {
            query = query.Where(o => o.Estado == e);
        }

        if (desde is { } d)
        {
            query = query.Where(o => o.FechaEmision >= d);
        }

        if (hasta is { } h)
        {
            query = query.Where(o => o.FechaEmision <= h);
        }

        if (idLoteRecurrente is { } lote)
        {
            query = query.Where(o => o.IdOrdenCompraRecurrente == lote);
        }

        return query;
    }

    // ---- lectura: detalle con cobertura por artículo + desvío informativo (design decisiones 12-14, task 5.3) ----

    /// <summary>design decisión 12: <see cref="OrdenCompra.Estado"/> se LEE de la columna — esta
    /// clase NUNCA re-deriva el estado (lo escribe únicamente <see
    /// cref="EscriturasDeOrdenDeCompra"/>, slices 3/4). <c>mutation-proof-tests</c> regla 12(a) se
    /// prueba literal: un <c>UPDATE</c> crudo que desincroniza <c>estado</c> a un sentinela hace que
    /// este endpoint devuelva el sentinela (task 5.8/5.9).
    ///
    /// Tres vistas de lo mismo. <see cref="OrdenDeCompraDetalle.Lineas"/> y <see cref="OrdenDeCompraDetalle.Totales"/> son la
    /// vista por línea (pedida, recibida, faltante, costo estimado y real sin IVA, desvío) con los totales con IVA.
    /// <see cref="OrdenDeCompraDetalle.Cobertura"/> es la cobertura POR ARTÍCULO, con su derivación LINQ propia —deliberadamente separada de la
    /// derivación raw-ADO de <see cref="EscriturasDeOrdenDeCompra.ProyectarEstadoAsync"/>, cuya consistencia prueba la fixture
    /// de "projection fidelity" (task 5.9)—; la recepción de compras la usa para precargar lo pendiente.</summary>
    public async Task<OrdenDeCompraDetalle> ObtenerDetalleAsync(int id, CancellationToken ct = default)
    {
        var orden = await db.OrdenesCompra.AsNoTracking().FirstOrDefaultAsync(o => o.Id == id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        var itemsLeidos = await LeerItemsAsync(id, ct);
        var recibido = await LeerRecibidoAsync(c => c.IdOrdenCompra == id, ct);
        var metricas = CalcularMetricas(orden.Estado, itemsLeidos, recibido);

        var puedeVerCostos = PuedeVerCostos;
        var codigos = await LeerCodigosDeProveedorAsync(orden.IdProveedor, itemsLeidos, ct);
        var items = itemsLeidos
            .Select(i => ProyectarItem(i, metricas.Calculada, puedeVerCostos) with
            {
                CodigoProveedor = i.IdArticulo is { } idArticulo ? codigos.GetValueOrDefault(idArticulo) : null
            })
            .ToList();

        var cobertura = await ObtenerCoberturaAsync(id, ct);

        var comprobantesLigados = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.IdOrdenCompra == id)
            .OrderBy(c => c.Id)
            .Select(c => c.Id)
            .ToListAsync(ct);

        var lineas = itemsLeidos
            .OrderBy(i => i.Orden)
            .Zip(metricas.Cubiertas, (item, cubierta) => (item, cubierta))
            .Select(x =>
            {
                var calculada = metricas.Calculada.Lineas.First(l => l.Orden == x.item.Orden);
                return new LineaDeOrdenDetalle(
                    x.item.Orden, x.item.IdArticulo, x.item.Descripcion, x.item.CantidadPedida,
                    x.cubierta.Recibida, x.cubierta.Faltante,
                    puedeVerCostos ? calculada.CostoNeto : null,
                    puedeVerCostos ? x.cubierta.CostoReal : null,
                    puedeVerCostos ? x.cubierta.Desvio : null);
            })
            .ToList();

        var totales = new TotalesDeOrden(
            metricas.Calculada.Neto, metricas.Calculada.Iva, metricas.Calculada.Total,
            metricas.Totales.Recibido, metricas.Totales.Faltante, metricas.Totales.FaltanteUnidades, metricas.Totales.Desvio);

        if (!puedeVerCostos)
        {
            cobertura = cobertura.Select(c => c with { CostoEstimado = null, CostoReal = null, Desvio = null }).ToList();
            totales = new TotalesDeOrden(null, null, null, null, null, totales.FaltanteUnidades, null);
        }

        var zonas = await ResolverZonasAsync([orden.IdPuntoVenta], ct);
        var hoy = PeriodoDeConsulta.HoyLocal(reloj.Ahora, zonas.GetValueOrDefault(orden.IdPuntoVenta) ?? ZonaPorDefecto());

        return new OrdenDeCompraDetalle(
            orden.Id, orden.IdProveedor, orden.IdPuntoVenta, orden.Numero, orden.FechaEmision,
            orden.FechaEsperada, orden.Observaciones, orden.Estado, items, cobertura,
            comprobantesLigados, lineas, totales,
            CalculadorDeOrdenDeCompra.EstaAtrasada(orden.Estado, orden.FechaEsperada, hoy),
            orden.IdOrdenCompraRecurrente, orden.FechaPedido);
    }

    /// <summary>Todo el dinero de la orden es del back-office: el vendedor la lee para saber qué se
    /// espera recibir y recibe las cantidades, pero ningún costo ni total.</summary>
    private bool PuedeVerCostos => contexto.Rol is RolConocido.Admin or RolConocido.Supervisor;

    // ---- lecturas y cálculo compartidos entre listado, detalle y faltantes ------------------------------------------

    private sealed record RecibidoDeOrden(
        int IdOrdenCompra, int IdArticulo, decimal Cantidad, decimal Total, decimal PorcentajeIva, bool DiscriminaIva,
        bool PreciosIncluyenIva);

    private sealed record MetricasDeOrden(
        OrdenCalculada Calculada, IReadOnlyList<LineaCubierta> Cubiertas, TotalesDeRecepcion Totales);

    /// <summary>Un código por artículo: el vivo más antiguo del proveedor de la orden. Una sola consulta para todas las líneas; el filtro de
    /// baja lógica oculta los códigos dados de baja, así que un artículo sin código vivo queda fuera del diccionario.</summary>
    private async Task<Dictionary<int, string>> LeerCodigosDeProveedorAsync(
        int idProveedor, IReadOnlyList<ItemOrdenCompra> items, CancellationToken ct)
    {
        var idsDeArticulo = items.Where(i => i.IdArticulo != null).Select(i => i.IdArticulo!.Value).Distinct().ToList();
        if (idsDeArticulo.Count == 0)
        {
            return [];
        }

        var codigos = await db.CodigosProveedor.AsNoTracking()
            .Where(c => c.IdProveedor == idProveedor && idsDeArticulo.Contains(c.IdArticulo))
            .OrderBy(c => c.Id)
            .Select(c => new { c.IdArticulo, c.Codigo })
            .ToListAsync(ct);

        return codigos.GroupBy(c => c.IdArticulo).ToDictionary(g => g.Key, g => g.First().Codigo);
    }

    private async Task<List<ItemOrdenCompra>> LeerItemsAsync(int idOrdenCompra, CancellationToken ct) =>
        await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => i.IdOrdenCompra == idOrdenCompra && i.DeletedAt == null)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

    /// <summary>Las líneas de artículo de las compras CONFIRMADAS ligadas (mismo criterio de "recibida" que <see
    /// cref="EscriturasDeOrdenDeCompra"/>: <c>deleted_at IS NULL</c> en ambos lados, una línea por concepto no recibe).</summary>
    private async Task<List<RecibidoDeOrden>> LeerRecibidoAsync(
        Expression<Func<ComprobanteCompra, bool>> filtroDeCompra, CancellationToken ct) =>
        await (
            from ic in db.ItemsComprobanteCompra.AsNoTracking()
            join c in db.ComprobantesCompra.AsNoTracking().Where(filtroDeCompra) on ic.IdComprobanteCompra equals c.Id
            where c.Estado == EstadoCompra.Confirmada && c.DeletedAt == null && ic.DeletedAt == null && ic.IdArticulo != null
            select new RecibidoDeOrden(
                c.IdOrdenCompra!.Value, ic.IdArticulo!.Value, ic.Cantidad, ic.Total, ic.PorcentajeIva, c.DiscriminaIva,
                c.PreciosIncluyenIva))
        .ToListAsync(ct);

    /// <summary>Calcula una orden contra lo recibido. Las líneas guardadas ya traen su cantidad en unidades, así que entran
    /// sin bultos. Una orden anulada no espera nada: su faltante es cero, en las líneas y en el total. El importe faltante del
    /// total sale del total estimado del encabezado, no de las líneas (<see cref="CalculadorDeOrdenDeCompra.Totalizar"/>).</summary>
    private static MetricasDeOrden CalcularMetricas(
        EstadoOrdenCompra estado, IReadOnlyList<ItemOrdenCompra> items, IReadOnlyList<RecibidoDeOrden> recibido)
    {
        var calculada = CalcularDeItems(items);

        var recepciones = recibido
            .GroupBy(r => r.IdArticulo)
            .ToDictionary(
                g => g.Key,
                g => CalculadorDeOrdenDeCompra.AgruparRecepcion(
                    g.Select(r => new LineaRecibida(r.Total, r.Cantidad, r.PorcentajeIva, r.DiscriminaIva, r.PreciosIncluyenIva))));

        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(calculada.Lineas, recepciones);

        if (estado == EstadoOrdenCompra.Anulada)
        {
            cubiertas = cubiertas
                .Select(c => c.Faltante is null ? c : c with { Faltante = 0m, ImporteFaltante = c.ImporteFaltante is null ? null : 0m })
                .ToList();
        }

        return new MetricasDeOrden(calculada, cubiertas, CalculadorDeOrdenDeCompra.Totalizar(cubiertas, estado, calculada.Total));
    }

    private static OrdenCalculada CalcularDeItems(IReadOnlyList<ItemOrdenCompra> items) =>
        CalculadorDeOrdenDeCompra.Calcular(
            items.OrderBy(i => i.Orden)
                .Select(i => new LineaDeOrden(
                    i.Orden, i.IdArticulo, i.Descripcion, i.CantidadPedida, null, null, i.CostoUnitarioEstimado,
                    i.DescuentoPorcentaje, i.IdAlicuotaIva, i.PorcentajeIva))
                .ToList());

    private static ItemDeOrden ProyectarItem(ItemOrdenCompra i, OrdenCalculada calculada, bool puedeVerCostos)
    {
        var linea = calculada.Lineas.First(l => l.Orden == i.Orden);
        return new ItemDeOrden(
            i.Orden, i.IdArticulo, i.Descripcion, i.CantidadPedida,
            puedeVerCostos ? i.CostoUnitarioEstimado : null,
            Math.Round(i.CantidadPedida - (i.Bultos ?? 0m) * (i.UnidadesPorBulto ?? 0m), 3, MidpointRounding.AwayFromZero),
            i.Bultos, i.UnidadesPorBulto,
            puedeVerCostos ? i.DescuentoPorcentaje : null,
            i.IdAlicuotaIva, i.PorcentajeIva,
            puedeVerCostos ? linea.Total : null,
            puedeVerCostos ? linea.TotalConIva : null,
            i.CostoEstimadoManual);
    }

    /// <summary>"Hoy" de cada punto de venta en su zona horaria (parámetro <c>zona_horaria</c> de la empresa y la sucursal):
    /// la fecha de calendario local, no la UTC. Una consulta por empresa, no por orden. Un punto de venta dado de baja no se
    /// resuelve acá: quien consulta usa la zona por defecto.</summary>
    private async Task<IReadOnlyDictionary<int, TimeZoneInfo>> ResolverZonasAsync(
        IReadOnlyList<int> idsPuntoVenta, CancellationToken ct)
    {
        if (idsPuntoVenta.Count == 0)
        {
            return new Dictionary<int, TimeZoneInfo>();
        }

        var puntosVenta = await db.PuntosVenta.AsNoTracking()
            .Where(pv => idsPuntoVenta.Contains(pv.Id))
            .Select(pv => new UbicacionDePuntoVenta(pv.Id, pv.IdEmpresa, pv.IdSucursal))
            .ToListAsync(ct);

        return await ResolverZonasDeAsync(puntosVenta, ct);
    }

    private sealed record UbicacionDePuntoVenta(int Id, int IdEmpresa, int IdSucursal);

    private async Task<IReadOnlyDictionary<int, TimeZoneInfo>> ResolverZonasDeAsync(
        IReadOnlyList<UbicacionDePuntoVenta> puntosVenta, CancellationToken ct)
    {
        var idsEmpresa = puntosVenta.Select(pv => pv.IdEmpresa).Distinct().ToList();
        var parametros = await db.Parametros.AsNoTracking()
            .Where(p => p.Clave == ParametroConocido.ZonaHoraria.Clave && idsEmpresa.Contains(p.IdEmpresa)
                && p.IdPuntoVenta == null)
            .ToListAsync(ct);

        return puntosVenta.ToDictionary(
            pv => pv.Id,
            pv =>
            {
                var candidatos = parametros
                    .Where(p => p.IdEmpresa == pv.IdEmpresa && (p.IdSucursal == null || p.IdSucursal == pv.IdSucursal))
                    .ToList();
                var zonaId = JsonSerializer.Deserialize<string>(
                    ResolucionDeParametros.Resolver(ParametroConocido.ZonaHoraria.Clave, candidatos, pv.Id, pv.IdSucursal))!;
                return TimeZoneInfo.FindSystemTimeZoneById(zonaId);
            });
    }

    private static TimeZoneInfo ZonaPorDefecto() =>
        TimeZoneInfo.FindSystemTimeZoneById(JsonSerializer.Deserialize<string>(ParametroConocido.ZonaHoraria.ValorPorDefecto)!);

    /// <summary>Deriva la cobertura per-artículo (design decisión 13): agrupa <c>items_orden_compra</c>
    /// (pedido) e <c>items_comprobante_compra</c> de comprobantes CONFIRMADOS ligados a esta orden
    /// (recibido) — mismo criterio de "confirmada" que <see
    /// cref="EscriturasDeOrdenDeCompra"/>. Ambos lados se traen materializados (<c>ToListAsync</c>)
    /// porque <see cref="CalculadorDeCompra.CalcularCostoEfectivoDesdeItem"/> es Domain puro en C#,
    /// no traducible a SQL — el promedio ponderado por artículo se calcula en memoria, LINQ-to-
    /// Objects (design decisión 14). La unión de artículos pedidos ∪ recibidos es lo que hace
    /// visible un recibido-no-pedido con <c>Pedida = 0</c> (decisión 13). Las líneas por concepto
    /// (<c>id_articulo IS NULL</c>) quedan fuera de los dos lados: no tienen artículo que agrupar.</summary>
    private async Task<IReadOnlyList<CoberturaDeArticulo>> ObtenerCoberturaAsync(int idOrdenCompra, CancellationToken ct)
    {
        // deleted_at IS NULL explícito en ambos lados — mismo defense-in-depth que la derivación
        // raw-ADO de EscriturasDeOrdenDeCompra.DerivarAsync (design decisión 3). Ninguna entidad de
        // este repo tiene HasQueryFilter global (RLS cubre tenant, nada cubre soft-delete acá), así
        // que sin este filtro explícito una recepción soft-deleted contaría en esta lectura pero NO
        // en la derivación de escritura — exactamente la divergencia que la fixture de "soft-deleted
        // reception" (design: Testing Strategy) y la prueba de projection fidelity (task 5.9) están
        // para atrapar.
        var itemsPedido = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => i.IdOrdenCompra == idOrdenCompra && i.DeletedAt == null && i.IdArticulo != null)
            .Select(i => new { IdArticulo = i.IdArticulo!.Value, i.CantidadPedida, i.CostoUnitarioEstimado })
            .ToListAsync(ct);

        var itemsRecibido = await (
            from ic in db.ItemsComprobanteCompra.AsNoTracking()
            join c in db.ComprobantesCompra.AsNoTracking() on ic.IdComprobanteCompra equals c.Id
            where c.IdOrdenCompra == idOrdenCompra && c.Estado == EstadoCompra.Confirmada
                  && c.DeletedAt == null && ic.DeletedAt == null && ic.IdArticulo != null
            select new { IdArticulo = ic.IdArticulo!.Value, ic.Cantidad, ic.Total, ic.PorcentajeIva, ic.ImpuestoInterno, c.DiscriminaIva, c.PreciosIncluyenIva })
            .ToListAsync(ct);

        var pedidaPorArticulo = itemsPedido
            .GroupBy(i => i.IdArticulo)
            .ToDictionary(g => g.Key, g => g.Sum(x => x.CantidadPedida));

        // Promedio ponderado por cantidad SOLO sobre las líneas cotizadas (CostoUnitarioEstimado
        // != null) — una línea sin cotizar no aporta ceros al promedio del artículo.
        var costoEstimadoPorArticulo = itemsPedido
            .Where(i => i.CostoUnitarioEstimado is not null)
            .GroupBy(i => i.IdArticulo)
            .ToDictionary(g => g.Key, g =>
            {
                var cantidad = g.Sum(x => x.CantidadPedida);
                return cantidad > 0m
                    ? g.Sum(x => x.CostoUnitarioEstimado!.Value * x.CantidadPedida) / cantidad
                    : (decimal?)null;
            });

        var recibidoPorArticulo = itemsRecibido
            .GroupBy(i => i.IdArticulo)
            .ToDictionary(g => g.Key, g =>
            {
                var cantidad = g.Sum(x => x.Cantidad);
                var totalEfectivo = g.Sum(x =>
                    CalculadorDeCompra.CalcularCostoEfectivoDesdeItem(
                        x.Total, x.Cantidad, x.PorcentajeIva, x.DiscriminaIva, x.PreciosIncluyenIva, x.ImpuestoInterno) * x.Cantidad);
                // Líneas negativas pueden dejar el neto del artículo por debajo de cero: no cuenta como recibido
                // (mismo criterio que la derivación del estado) y nunca agranda lo pendiente más allá de lo pedido.
                return (Cantidad: Math.Max(cantidad, 0m), CostoReal: cantidad > 0m ? (decimal?)(totalEfectivo / cantidad) : null);
            });

        var idsArticulo = pedidaPorArticulo.Keys.Union(recibidoPorArticulo.Keys).OrderBy(x => x);

        var resultado = new List<CoberturaDeArticulo>();
        foreach (var idArticulo in idsArticulo)
        {
            var pedida = pedidaPorArticulo.GetValueOrDefault(idArticulo, 0m);
            var costoEstimado = costoEstimadoPorArticulo.GetValueOrDefault(idArticulo);

            var tieneRecibido = recibidoPorArticulo.TryGetValue(idArticulo, out var recibidoDeArticulo);
            var recibida = tieneRecibido ? recibidoDeArticulo.Cantidad : 0m;
            var costoReal = tieneRecibido ? recibidoDeArticulo.CostoReal : null;

            var pendiente = Math.Max(pedida - recibida, 0m);

            // Desvio null cuando cualquiera de los dos lados no es comparable — JAMÁS 0
            // (mutation target #34b, parte 3; ordenes-de-compra/spec.md: "no comparable, never 0").
            decimal? desvio = costoEstimado is { } ce && ce != 0m && costoReal is { } cr
                ? Math.Round((cr - ce) / ce * 100m, 2, MidpointRounding.AwayFromZero)
                : null;

            resultado.Add(new CoberturaDeArticulo(idArticulo, pedida, recibida, pendiente, costoEstimado, costoReal, desvio));
        }

        return resultado;
    }

    // ---- compras ligadas y "volver a pedir faltantes" ---------------------------------------------------------------

    /// <summary>Las compras ligadas a la orden, de cualquier estado, para "Ver compras". 404 si la orden no existe para el
    /// tenant; el total va <c>null</c> para quien no ve costos.</summary>
    public async Task<IReadOnlyList<CompraLigadaAOrden>> ObtenerComprasLigadasAsync(int id, CancellationToken ct = default)
    {
        if (!await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == id, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");
        }

        var puedeVerCostos = PuedeVerCostos;
        var compras = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.IdOrdenCompra == id && c.DeletedAt == null)
            .OrderBy(c => c.Id)
            .Select(c => new { c.Id, c.NumeroExterno, c.FechaComprobante, c.FechaRecepcion, c.Estado, c.Total })
            .ToListAsync(ct);

        return compras
            .Select(c => new CompraLigadaAOrden(
                c.Id, c.NumeroExterno, c.FechaComprobante, c.FechaRecepcion, c.Estado, puedeVerCostos ? c.Total : null))
            .ToList();
    }

    /// <summary>Las compras que se pueden ligar a la orden: del mismo proveedor y punto de venta, sin orden ligada, ni anuladas
    /// ni notas de crédito (el signo del tipo es del catálogo global, leído sin el filtro de baja lógica como en
    /// <c>EsNotaDeCreditoAsync</c>). De la más reciente a la más vieja por fecha del comprobante; un borrador sin fecha va al
    /// final. 404 si la orden no existe para el tenant; el total va <c>null</c> para quien no ve costos. Es una lectura sin
    /// lock: la autoridad es <c>ServicioDeCompras.VincularCompraAsync</c>, que revalida todo bajo lock.</summary>
    public async Task<IReadOnlyList<CompraVinculableAOrden>> ObtenerComprasVinculablesAsync(int id, CancellationToken ct = default)
    {
        var orden = await db.OrdenesCompra.AsNoTracking()
            .Where(o => o.Id == id)
            .Select(o => new { o.IdProveedor, o.IdPuntoVenta })
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        var puedeVerCostos = PuedeVerCostos;
        var compras = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.IdProveedor == orden.IdProveedor && c.IdPuntoVenta == orden.IdPuntoVenta
                && c.IdOrdenCompra == null && c.DeletedAt == null && c.Estado != EstadoCompra.Anulada)
            .Join(
                db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"]),
                c => c.IdTipoComprobante, t => t.Id, (c, t) => new { Compra = c, Tipo = t })
            .Where(x => x.Tipo.Signo >= 0)
            .OrderBy(x => x.Compra.FechaComprobante == null)
            .ThenByDescending(x => x.Compra.FechaComprobante)
            .ThenByDescending(x => x.Compra.Id)
            .Select(x => new
            {
                x.Compra.Id, x.Compra.NumeroExterno, Tipo = x.Tipo.Nombre, x.Compra.FechaComprobante, x.Compra.Estado,
                x.Compra.Total
            })
            .ToListAsync(ct);

        return compras
            .Select(c => new CompraVinculableAOrden(
                c.Id, c.NumeroExterno, c.Tipo, c.FechaComprobante, c.Estado, puedeVerCostos ? c.Total : null))
            .ToList();
    }

    /// <summary>La precarga de una orden nueva con lo que le faltó recibir a una orden PARCIAL: mismo proveedor y punto de
    /// venta, una línea por cada línea de artículo con faltante, por ese faltante en unidades (el reparto por línea de
    /// <see cref="CalculadorDeOrdenDeCompra.Cubrir"/>) y con el costo estimado y el descuento originales, sin IVA. Las líneas
    /// por concepto no se vuelven a pedir. Solo lee: la orden nueva la crea el <c>POST</c> normal. 404 si la orden no existe;
    /// 409 <c>orden_compra_no_parcial</c> si no está parcial.</summary>
    public async Task<PrecargaDeOrdenFaltante> ObtenerFaltantesAsync(int id, CancellationToken ct = default)
    {
        var orden = await db.OrdenesCompra.AsNoTracking().FirstOrDefaultAsync(o => o.Id == id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        if (orden.Estado != EstadoOrdenCompra.Parcial)
        {
            throw new ErrorDominio(
                "orden_compra_no_parcial", "Solo una orden de compra parcial puede volver a pedirse por lo que le faltó.", 409);
        }

        var items = await LeerItemsAsync(id, ct);
        var metricas = CalcularMetricas(orden.Estado, items, await LeerRecibidoAsync(c => c.IdOrdenCompra == id, ct));

        var faltantes = items
            .Zip(metricas.Cubiertas, (item, cubierta) => (item, cubierta))
            .Where(x => x.item.IdArticulo is not null && x.cubierta.Faltante > 0m)
            .Select(x => new LineaDeOrdenFaltante(
                x.item.IdArticulo, x.item.Descripcion, x.cubierta.Faltante!.Value, x.item.CostoUnitarioEstimado,
                x.item.CostoUnitarioEstimado is null ? null : x.item.DescuentoPorcentaje, x.item.IdAlicuotaIva))
            .ToList();

        return new PrecargaDeOrdenFaltante(orden.Id, orden.Numero, orden.IdProveedor, orden.IdPuntoVenta, faltantes);
    }

    // ---- crear: numerada y pendiente desde el primer momento -----------------------------------------

    /// <summary>La orden nace numerada (serie <c>'OC'</c>) y <see cref="EstadoOrdenCompra.Pendiente"/>: no hay borrador. El
    /// número se asigna y COMITEA en su propia transacción chica ANTES de abrir la que escribe la orden (mismo shape que
    /// <c>ServicioDeVentas.EmitirAsync</c>, que documenta por qué esa transacción va separada: "el número se consume aunque
    /// falle el resto" tiene que ser literal) — <c>AsignadorDeNumeroComprobante.AsignarComprometidoAsync</c> no se toca. Un
    /// fallo posterior deja un hueco en la serie, aceptado.</summary>
    public async Task<OrdenDeCompraEscrita> CrearAsync(SolicitudDeOrdenDeCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        ExigirItemsPresentes(solicitud.Items);
        ExigirFechaDePedidoPlausible(solicitud.FechaPedido);

        // El alcance es de la edición de una orden de un lote: una orden nueva no lo tiene y la solicitud no lo descarta en silencio.
        if (solicitud.Alcance is not null)
        {
            throw new ErrorDominio(
                "alcance_no_aplica", "El alcance solo se indica al editar una orden de un lote recurrente.", 400);
        }

        var lineas = await ResolverLineasAsync(solicitud.Items, ct);

        var estrategiaNumeracion = db.Database.CreateExecutionStrategy();
        var numero = await estrategiaNumeracion.ExecuteAsync(async () =>
            await AsignadorDeNumeroComprobante.AsignarComprometidoAsync(db, idTenant, solicitud.IdPuntoVenta, "OC", ct));

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarCreacionAsync(idTenant, idEmpleado, solicitud, lineas, numero, momento, ct));
    }

    private static void ExigirFechaDePedidoPlausible(DateOnly? fechaPedido)
    {
        if (fechaPedido is { } fecha && !CalendarioDePedidos.EsFechaPlausible(fecha))
        {
            throw new ErrorDominio("fecha_pedido_invalida", "La fecha de pedido tiene que estar entre 2000 y 2100.", 400);
        }
    }

    private async Task<OrdenDeCompraEscrita> EjecutarCreacionAsync(
        int idTenant, int idEmpleado, SolicitudDeOrdenDeCompra solicitud, LineasResueltas lineas, long numero,
        DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var orden = new OrdenCompra
        {
            IdTenant = idTenant,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            IdProveedor = solicitud.IdProveedor,
            IdEmpleado = idEmpleado,
            Numero = numero,
            FechaEmision = momento,
            FechaEsperada = solicitud.FechaEsperada,
            FechaPedido = solicitud.FechaPedido,
            Observaciones = NormalizarOpcional(solicitud.Observaciones),
            Estado = EstadoOrdenCompra.Pendiente,
            CreatedAt = momento,
            UpdatedAt = momento
        };
        db.OrdenesCompra.Add(orden);
        await db.SaveChangesAsync(ct);

        var items = MaterializarItems(orden.Id, idTenant, lineas, momento);
        db.ItemsOrdenCompra.AddRange(items);
        await db.SaveChangesAsync(ct);
        await ExigirLineasSinCompuestosAsync(lineas, ct);
        await transaccion.CommitAsync(ct);

        return Proyectar(orden, items);
    }

    // ---- editar: replace-set solo mientras está pendiente --------------------------------------------

    /// <summary>Replace-set completo bajo <c>SELECT … FOR UPDATE</c> (mismo criterio que
    /// <see cref="ServicioDeCompras.ActualizarBorradorAsync"/>). El estado se lee bajo ese lock y lo decide
    /// <see cref="ProyectorDeEstadoDeOrden.AdmiteEdicion"/>: editar una orden con recepción o anulada es imposible. Una
    /// orden inexistente, borrada o de otro tenant responde 404 ANTES de validar el cuerpo (update-404-first).
    ///
    /// Una orden de un lote recurrente exige <see cref="SolicitudDeOrdenDeCompra.Alcance"/> (400 <c>alcance_requerido</c>); una
    /// que no lo es lo rechaza (400 <c>alcance_no_aplica</c>). Con <see cref="AlcanceDeEdicionDeOrden.SoloEsta"/> se edita solo
    /// esa orden; con <see cref="AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote"/> las líneas y las observaciones se aplican a
    /// toda orden pendiente del lote en UNA transacción, y la respuesta lista las actualizadas y las omitidas. En ambos casos las
    /// líneas cuyo costo estimado cambió quedan marcadas como manuales (<see cref="ReglaDeCostoManualDeOrden"/>) y dejan de seguir
    /// al costo del artículo.</summary>
    public async Task<OrdenDeCompraEscrita> ActualizarAsync(
        int id, SolicitudDeOrdenDeCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        // La pertenencia a un lote no cambia nunca después de crear la orden (nada reasigna id_orden_compra_recurrente), así que
        // leerla antes del lock decide solo el ruteo; todo lo que se muta se lee bajo el lock.
        var cabecera = await db.OrdenesCompra.AsNoTracking()
            .Where(o => o.Id == id)
            .Select(o => new { o.IdOrdenCompraRecurrente })
            .FirstOrDefaultAsync(ct);
        if (cabecera is null)
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");
        }

        var idLote = cabecera.IdOrdenCompraRecurrente;
        var alcance = ExigirAlcanceCoherente(idLote, solicitud.Alcance);

        await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        ExigirItemsPresentes(solicitud.Items);
        ExigirFechaDePedidoPlausible(solicitud.FechaPedido);
        var lineas = await ResolverLineasAsync(solicitud.Items, ct);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarActualizacionAsync(id, idTenant, idLote, alcance, solicitud, lineas, momento, ct));
    }

    /// <summary>Interpreta el alcance pedido (el nombre de <see cref="AlcanceDeEdicionDeOrden"/>, sin distinguir mayúsculas; un
    /// número no es un nombre) y lo cruza con la pertenencia de la orden a un lote.</summary>
    private static AlcanceDeEdicionDeOrden? ExigirAlcanceCoherente(int? idLote, string? pedido)
    {
        var alcance = InterpretarAlcance(pedido);

        if (idLote is null && alcance is not null)
        {
            throw new ErrorDominio(
                "alcance_no_aplica", "El alcance solo se indica al editar una orden de un lote recurrente.", 400);
        }

        if (idLote is not null && alcance is null)
        {
            throw new ErrorDominio(
                "alcance_requerido",
                "Una orden de un lote recurrente se edita indicando el alcance: solo esta orden o todas las pendientes del lote.",
                400);
        }

        return alcance;
    }

    private static AlcanceDeEdicionDeOrden? InterpretarAlcance(string? pedido)
    {
        if (pedido is null)
        {
            return null;
        }

        var texto = pedido.Trim();
        foreach (var valor in Enum.GetValues<AlcanceDeEdicionDeOrden>())
        {
            if (string.Equals(texto, valor.ToString(), StringComparison.OrdinalIgnoreCase))
            {
                return valor;
            }
        }

        throw new ErrorDominio(
            "alcance_invalido", "El alcance de la edición no es válido: SoloEsta o TodasLasPendientesDelLote.", 400);
    }

    private async Task<OrdenDeCompraEscrita> EjecutarActualizacionAsync(
        int id, int idTenant, int? idLote, AlcanceDeEdicionDeOrden? alcance, SolicitudDeOrdenDeCompra solicitud,
        LineasResueltas lineas, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var propaga = idLote is not null && alcance == AlcanceDeEdicionDeOrden.TodasLasPendientesDelLote;

        // Con alcance de lote se toman, en UN statement y por id ascendente, los locks de TODAS las órdenes del lote: es el orden
        // con el que también las toma la actualización automática de costos, así que dos escritores de un mismo lote nunca se
        // esperan en ciclo. Sin alcance de lote es el lock de siempre sobre la única orden.
        var bloqueadas = propaga
            ? await BloquearOrdenesDelLoteAsync(conexion, transaccionCruda, idLote!.Value, idTenant, ct)
            : await BloquearSoloLaOrdenAsync(conexion, transaccionCruda, id, idTenant, ct);

        var bloqueada = bloqueadas.FirstOrDefault(o => o.Id == id)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        if (!ProyectorDeEstadoDeOrden.AdmiteEdicion(EscriturasDeOrdenDeCompra.ParsearEstado(bloqueada.Estado)))
        {
            throw new ErrorDominio(
                "orden_compra_no_editable", "Solo una orden de compra pendiente puede editarse.", 409);
        }

        // El número pertenece a la serie del punto de venta de la creación: moverlo podría chocar con un número ya
        // usado en la serie de destino, así que el punto de venta no se edita. Lo que llegó en el cuerpo se usa
        // (para esta comparación) o se rechaza, nunca se descarta en silencio.
        if (solicitud.IdPuntoVenta != bloqueada.IdPuntoVenta)
        {
            throw new ErrorDominio(
                "orden_compra_punto_venta_inmutable",
                "El punto de venta de una orden de compra no se puede cambiar: su número es de la serie de ese punto de venta.",
                400);
        }

        // El proveedor es del lote: la orden que lo cambiara dejaría al lote diciendo un proveedor que ya no es el suyo.
        if (idLote is not null && solicitud.IdProveedor != bloqueada.IdProveedor)
        {
            throw new ErrorDominio(
                "orden_lote_proveedor_inmutable",
                "El proveedor de una orden de un lote recurrente no se puede cambiar: es el del lote.", 400);
        }

        // Una compra ligada (borrador o confirmada) exige el mismo proveedor que la orden: cambiarlo rompería esa
        // invariante, que ExigirOrdenLigableAsync solo verifica al ligar o editar la compra. Se lee bajo el lock de la orden:
        // una compra que liga después espera ese lock y ve el proveedor ya cambiado. Sin ligadas, el cambio es libre.
        if (solicitud.IdProveedor != bloqueada.IdProveedor
            && await TieneComprobanteLigadoVigenteAsync(conexion, transaccionCruda, id, idTenant, ct))
        {
            throw new ErrorDominio(
                "orden_compra_proveedor_con_compras_ligadas",
                "El proveedor de una orden de compra con compras ligadas no se puede cambiar.", 409);
        }

        // Las órdenes que se escriben: la editada y, con alcance de lote, toda otra pendiente. El estado sale del lock de arriba.
        var idsAEscribir = propaga
            ? bloqueadas
                .Where(o => o.Id == id
                    || EscriturasDeOrdenDeCompra.ParsearEstado(o.Estado) == EstadoOrdenCompra.Pendiente)
                .Select(o => o.Id)
                .ToList()
            : [id];

        // El lock de fila crudo de arriba ya serializa cualquier escritor concurrente sobre estos headers: esta es la ÚNICA
        // lectura de cada entidad, nacida después del lock (single-read-under-lock).
        var ordenes = await db.OrdenesCompra.Where(o => idsAEscribir.Contains(o.Id)).ToListAsync(ct);
        var itemsExistentes = await db.ItemsOrdenCompra.Where(i => idsAEscribir.Contains(i.IdOrdenCompra)).ToListAsync(ct);

        // Las líneas resueltas y las de la solicitud van en el mismo orden: el costo que el cliente cargó es el de la misma posición.
        var nuevas = lineas.Lineas
            .Select((l, i) => new ReglaDeCostoManualDeOrden.LineaNueva(
                l.IdArticulo, l.Descripcion, l.CostoUnitarioEstimado,
                ReglaDeCostoManualDeOrden.Redondear(solicitud.Items[i].CostoEstimadoCargado)))
            .ToList();
        var guardadas = idsAEscribir.ToDictionary(
            idOrden => idOrden,
            idOrden => (IReadOnlyList<ReglaDeCostoManualDeOrden.LineaGuardada>)itemsExistentes
                .Where(i => i.IdOrdenCompra == idOrden)
                .OrderBy(i => i.Orden)
                .Select(i => new ReglaDeCostoManualDeOrden.LineaGuardada(
                    i.IdArticulo, i.Descripcion, i.CostoUnitarioEstimado, i.CostoEstimadoManual))
                .ToList());

        // Lo que cambió se mide una sola vez, contra la orden editada: es la que la persona tenía delante.
        var costoCambiado = ReglaDeCostoManualDeOrden.CostoCambiado(guardadas[id], nuevas);

        db.ItemsOrdenCompra.RemoveRange(itemsExistentes);

        var observaciones = NormalizarOpcional(solicitud.Observaciones);
        List<ItemOrdenCompra> itemsDeLaEditada = [];

        foreach (var orden in ordenes.OrderBy(o => o.Id))
        {
            var esLaEditada = orden.Id == id;
            if (esLaEditada)
            {
                orden.IdProveedor = solicitud.IdProveedor;
                orden.FechaEsperada = solicitud.FechaEsperada;

                // La fecha de pedido enviada manda; omitida se conserva, salvo que cambie el proveedor: era de su calendario.
                if (solicitud.FechaPedido is { } fechaPedido)
                {
                    orden.FechaPedido = fechaPedido;
                }
                else if (solicitud.IdProveedor != bloqueada.IdProveedor)
                {
                    orden.FechaPedido = null;
                }
            }

            orden.Observaciones = observaciones;
            orden.UpdatedAt = momento;

            // La marca solo significa algo en una orden de un lote: una orden común no la lleva.
            // El costo de cada línea y su marca salen de lo que ESA orden ya tenía: una línea cuyo costo no cambió en la editada
            // conserva el suyo (y su marca) en cada orden, no se pisa con el valor guardado en la editada.
            var marcas = idLote is null ? null : ReglaDeCostoManualDeOrden.Marcas(costoCambiado, guardadas[orden.Id], nuevas);
            var costos = idLote is null ? null : ReglaDeCostoManualDeOrden.Costos(costoCambiado, guardadas[orden.Id], nuevas);
            var itemsNuevos = MaterializarItems(orden.Id, idTenant, lineas, momento, marcas, costos);
            db.ItemsOrdenCompra.AddRange(itemsNuevos);

            if (esLaEditada)
            {
                itemsDeLaEditada = itemsNuevos;
            }
        }

        await db.SaveChangesAsync(ct);
        await ExigirLineasSinCompuestosAsync(lineas, ct);
        await transaccion.CommitAsync(ct);

        var escrita = Proyectar(ordenes.First(o => o.Id == id), itemsDeLaEditada);
        return propaga
            ? escrita with
            {
                Propagacion = new PropagacionDeLote(
                    [.. idsAEscribir.Order()],
                    [.. bloqueadas
                        .Where(o => !idsAEscribir.Contains(o.Id))
                        .Select(o => new OrdenOmitidaDeLote(o.Id, o.Numero, EscriturasDeOrdenDeCompra.ParsearEstado(o.Estado)))])
            }
            : escrita;
    }

    // ---- anular: solo pendiente ----------------------------------------------------------------------

    /// <summary>Anulación solo mientras la orden está pendiente (<see cref="ProyectorDeEstadoDeOrden.AdmiteAnulacion"/>):
    /// con recepción —parcial o total— es un hecho y no se anula. Statement 1 (<c>SELECT … FOR UPDATE</c>) es el ÚNICO lock
    /// de fila de todo el método; el statement 2 (comprobante ligado todavía en borrador) no toma lock alguno: un
    /// <c>FOR SHARE</c> acá armaría el ciclo confirm-quiere-OC / anular-quiere-comprobante. Todos los guards fallidos
    /// colapsan al mismo código <c>orden_compra_con_recepciones</c>.
    ///
    /// El punto de venta de una orden no cambia después de crearla (su número es de esa serie), así que verificar el guard
    /// de dispositivo contra el punto de venta de la pre-lectura es suficiente: no hay un valor distinto bajo el lock.</summary>
    public async Task<OrdenDeCompraEscrita> AnularAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        var idPuntoVenta = await db.OrdenesCompra.AsNoTracking()
            .Where(o => o.Id == id)
            .Select(o => (int?)o.IdPuntoVenta)
            .FirstOrDefaultAsync(ct);
        if (idPuntoVenta is { } pv)
        {
            await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, pv, ct);
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarAnulacionDeOrdenAsync(id, idTenant, momento, ct));
    }

    private async Task<OrdenDeCompraEscrita> EjecutarAnulacionDeOrdenAsync(
        int id, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 0 filas ⇒ la orden no existe para este tenant (ADR-8: mismo 404 para "no existe" y "es de otro tenant").
        var bloqueada = await BloquearYLeerEstadoOrdenAsync(conexion, transaccionCruda, id, idTenant, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        if (!ProyectorDeEstadoDeOrden.AdmiteAnulacion(EscriturasDeOrdenDeCompra.ParsearEstado(bloqueada.Estado)))
        {
            throw new ErrorDominio(
                "orden_compra_con_recepciones", "Solo una orden de compra pendiente puede anularse.", 409);
        }

        if (await TieneComprobanteLigadoEnBorradorAsync(conexion, transaccionCruda, id, idTenant, ct))
        {
            throw new ErrorDominio(
                "orden_compra_con_recepciones",
                "La orden de compra tiene un comprobante ligado todavía en borrador.", 409);
        }

        // El lock de arriba ya serializa cualquier escritor concurrente sobre esta fila — 0 filas acá sería un invariante
        // roto (nadie más pudo mover el estado entretanto), nunca un ErrorDominio.
        _ = await MarcarOrdenAnuladaAsync(conexion, transaccionCruda, id, idTenant, momento, ct)
            ?? throw new InvalidOperationException(
                $"La anulación de la orden de compra {id} no afectó ninguna fila bajo el lock ya tomado.");

        await transaccion.CommitAsync(ct);

        return await ObtenerParaRespuestaAsync(id, ct);
    }

    // ---- statements crudos (sibling raw SQL, mismo criterio que ServicioDeCompras) ----------------

    /// <summary>El ÚNICO <c>FOR UPDATE</c> de los métodos de edición y anulación. <c>null</c> ⇒ la fila no existe para este
    /// tenant. <c>id_punto_venta</c> viaja en el mismo <c>SELECT</c>: la edición lo compara contra el del cuerpo.</summary>
    private static async Task<EstadoOrdenBloqueado?> BloquearYLeerEstadoOrdenAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT estado::text, id_punto_venta, id_proveedor FROM ordenes_compra " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 FOR UPDATE";

        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return new EstadoOrdenBloqueado(lector.GetString(0), lector.GetInt32(1), lector.GetInt32(2));
    }

    private readonly record struct EstadoOrdenBloqueado(string Estado, int IdPuntoVenta, int IdProveedor);

    /// <summary>Una orden del lote tal como la devuelve el statement de lock: lo que la edición necesita decidir bajo el lock.</summary>
    private sealed record OrdenBloqueada(int Id, long? Numero, string Estado, int IdPuntoVenta, int IdProveedor);

    private static async Task<IReadOnlyList<OrdenBloqueada>> BloquearSoloLaOrdenAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, CancellationToken ct)
    {
        var bloqueada = await BloquearYLeerEstadoOrdenAsync(conexion, transaccion, id, idTenant, ct);
        return bloqueada is { } o ? [new OrdenBloqueada(id, null, o.Estado, o.IdPuntoVenta, o.IdProveedor)] : [];
    }

    /// <summary>Bloquea TODAS las órdenes vivas del lote con UN <c>SELECT … ORDER BY id FOR UPDATE</c>: el lock se toma sobre cada
    /// fila en el orden en que el <c>SELECT</c> las devuelve, o sea por id ascendente. Ese es el orden global de locks de orden de
    /// compra de las escrituras de más de una orden (esta y <see cref="PropagadorDeCostoAOrdenesDeCompra"/>); la confirmación de una
    /// compra toma una o dos órdenes por id ascendente, así que ningún par de escritores se espera en ciclo.</summary>
    private static async Task<IReadOnlyList<OrdenBloqueada>> BloquearOrdenesDelLoteAsync(
        DbConnection conexion, DbTransaction? transaccion, int idLote, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT id_orden_compra, numero, estado::text, id_punto_venta, id_proveedor FROM ordenes_compra " +
            "WHERE id_orden_compra_recurrente = $1 AND id_tenant = $2 AND deleted_at IS NULL " +
            "ORDER BY id_orden_compra FOR UPDATE";

        ParametrosDeComando.Agregar(comando, idLote);
        ParametrosDeComando.Agregar(comando, idTenant);

        var resultado = new List<OrdenBloqueada>();
        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            resultado.Add(new OrdenBloqueada(
                lector.GetInt32(0), lector.IsDBNull(1) ? null : lector.GetInt64(1), lector.GetString(2),
                lector.GetInt32(3), lector.GetInt32(4)));
        }

        return resultado;
    }

    /// <summary>EXISTS de una compra ligada borrador o confirmada (la anulada es historia y no ata el proveedor) — SIN lock de
    /// fila, por la misma razón que <see cref="TieneComprobanteLigadoEnBorradorAsync"/>: el orden de locks de la confirmación
    /// es comprobante primero y orden después.</summary>
    private static async Task<bool> TieneComprobanteLigadoVigenteAsync(
        DbConnection conexion, DbTransaction? transaccion, int idOrdenCompra, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT EXISTS (" +
            "    SELECT 1 FROM comprobantes_compra " +
            "    WHERE id_orden_compra = $1 AND id_tenant = $2 " +
            "      AND estado IN ('borrador'::estado_compra, 'confirmada'::estado_compra) AND deleted_at IS NULL" +
            ")";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        return (bool)(await comando.ExecuteScalarAsync(ct))!;
    }

    /// <summary>EXISTS de un comprobante ligado todavía en <c>borrador</c> — SIN lock de fila, a propósito: agregar
    /// <c>FOR SHARE</c> acá cierra el ciclo de deadlock contra <c>EjecutarConfirmarAsync</c>, que toma
    /// <c>comprobantes_compra</c> primero y <c>ordenes_compra</c> después — el orden inverso exacto de esta transacción.</summary>
    private static async Task<bool> TieneComprobanteLigadoEnBorradorAsync(
        DbConnection conexion, DbTransaction? transaccion, int idOrdenCompra, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT EXISTS (" +
            "    SELECT 1 FROM comprobantes_compra " +
            "    WHERE id_orden_compra = $1 AND id_tenant = $2 " +
            "      AND estado = 'borrador'::estado_compra AND deleted_at IS NULL" +
            ")";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        return (bool)(await comando.ExecuteScalarAsync(ct))!;
    }

    /// <summary>La ÚNICA autoridad de transición a <c>anulada</c>; el predicado repite que solo sale de <c>pendiente</c>.</summary>
    private static async Task<string?> MarcarOrdenAnuladaAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE ordenes_compra SET estado = 'anulada'::estado_orden_compra, updated_at = $1 " +
            "WHERE id_orden_compra = $2 AND id_tenant = $3 AND estado = 'pendiente'::estado_orden_compra " +
            "RETURNING estado::text";

        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        var resultado = await comando.ExecuteScalarAsync(ct);
        return resultado as string;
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

    // ---- resolución de contexto (fuera de transacción, resolvers PRIVADOS PROPIOS — OD9) ---------

    private static void ExigirItemsPresentes(IReadOnlyList<LineaDeOrdenSolicitada>? items)
    {
        if (items is null || items.Count == 0)
        {
            throw new ErrorDominio(
                "orden_compra_sin_items", "La orden de compra necesita al menos una línea.", 400);
        }
    }

    /// <summary>Las líneas de la solicitud ya resueltas contra el catálogo y calculadas: <see cref="Lineas"/> y su
    /// <see cref="Calculada"/>, en el mismo orden.</summary>
    private sealed record LineasResueltas(IReadOnlyList<LineaDeOrden> Lineas, OrdenCalculada Calculada);

    /// <summary>Un artículo compuesto no tiene documentos de stock: no entra en una línea de orden de compra. Este es el
    /// chequeo que decide: se llama después de insertar las líneas, cuya FK bloqueó las filas de sus artículos. El de
    /// <see cref="ResolverLineasAsync"/>, sin lock, existe para que un rechazo no consuma números de la serie.</summary>
    private Task ExigirLineasSinCompuestosAsync(LineasResueltas lineas, CancellationToken ct) =>
        ConsultasDeComposicion.ExigirSinCompuestosAsync(
            db, [.. lineas.Lineas.Where(l => l.IdArticulo is not null).Select(l => l.IdArticulo!.Value).Distinct()], ct);

    /// <summary>Resuelve y valida las líneas ANTES de abrir ninguna transacción: el artículo existe (400
    /// <c>referencia_invalida</c>), la alícuota existe y, si la solicitud no la trae, es la del artículo
    /// — un concepto no tiene artículo del que
    /// tomarla, así que la exige (400 <c>concepto_sin_alicuota_iva</c>) — y la aritmética de <see
    /// cref="CalculadorDeOrdenDeCompra"/> acepta la línea. Nada de lo que acepta la solicitud se descarta: cada campo termina en
    /// <see cref="ItemOrdenCompra"/> o la solicitud se rechaza.</summary>
    private async Task<LineasResueltas> ResolverLineasAsync(
        IReadOnlyList<LineaDeOrdenSolicitada> items, CancellationToken ct)
    {
        var idsArticulo = items.Where(i => i.IdArticulo is not null).Select(i => i.IdArticulo!.Value).Distinct().ToList();
        var alicuotaDelArticulo = idsArticulo.Count == 0
            ? new Dictionary<int, int>()
            : await db.Articulos
                .Where(a => idsArticulo.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id, a => a.IdAlicuotaIva, ct);

        var faltantes = idsArticulo.Except(alicuotaDelArticulo.Keys).ToList();
        if (faltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe el artículo {faltantes[0]}.", 400);
        }

        await ConsultasDeComposicion.ExigirSinCompuestosAsync(db, idsArticulo, ct);

        var idsAlicuota = items
            .Select(i => i.IdAlicuotaIva
                ?? (i.IdArticulo is { } idArticulo
                    ? alicuotaDelArticulo[idArticulo]
                    : throw new ErrorDominio(
                        "concepto_sin_alicuota_iva", "Una línea por concepto necesita su alícuota de IVA.", 400)))
            .ToList();

        var idsAlicuotaDistintos = idsAlicuota.Distinct().ToList();
        var porcentajePorAlicuota = await db.AlicuotasIva
            .Where(a => idsAlicuotaDistintos.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, a => a.Porcentaje, ct);

        var alicuotasFaltantes = idsAlicuotaDistintos.Except(porcentajePorAlicuota.Keys).ToList();
        if (alicuotasFaltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la alícuota de IVA {alicuotasFaltantes[0]}.", 400);
        }

        var lineas = items
            .Select((i, indice) => new LineaDeOrden(
                indice + 1, i.IdArticulo, i.Descripcion, i.CantidadPedida, i.Bultos, i.UnidadesPorBulto,
                i.CostoUnitarioEstimado, i.DescuentoPorcentaje ?? 0m, idsAlicuota[indice],
                porcentajePorAlicuota[idsAlicuota[indice]]))
            .ToList();

        return new LineasResueltas(lineas, CalculadorDeOrdenDeCompra.Calcular(lineas));
    }

    private async Task ResolverProveedorAsync(int idProveedor, CancellationToken ct)
    {
        var existe = await db.Proveedores.AsNoTracking().AnyAsync(p => p.Id == idProveedor, ct);
        if (!existe)
        {
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            throw ErrorDominio.NoEncontrado($"No existe el proveedor {idProveedor}.");
        }
    }

    private async Task ResolverPuntoVentaAsync(int idPuntoVenta, CancellationToken ct)
    {
        var existe = await db.PuntosVenta.AsNoTracking().AnyAsync(pv => pv.Id == idPuntoVenta, ct);
        if (!existe)
        {
            throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");
        }
    }

    private async Task<OrdenDeCompraEscrita> ObtenerParaRespuestaAsync(int id, CancellationToken ct)
    {
        var orden = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == id, ct);
        var items = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => i.IdOrdenCompra == id)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

        return Proyectar(orden, items);
    }

    private static List<ItemOrdenCompra> MaterializarItems(
        int idOrdenCompra, int idTenant, LineasResueltas resueltas, DateTimeOffset momento,
        IReadOnlyList<bool>? marcasManuales = null, IReadOnlyList<decimal?>? costos = null)
    {
        var resultado = new List<ItemOrdenCompra>(resueltas.Lineas.Count);

        for (var i = 0; i < resueltas.Lineas.Count; i++)
        {
            var linea = resueltas.Lineas[i];
            resultado.Add(new ItemOrdenCompra
            {
                IdTenant = idTenant,
                IdOrdenCompra = idOrdenCompra,
                Orden = linea.Orden,
                IdArticulo = linea.IdArticulo,
                Descripcion = linea.Descripcion,
                CantidadPedida = resueltas.Calculada.Lineas[i].Cantidad,
                Bultos = linea.Bultos,
                UnidadesPorBulto = linea.UnidadesPorBulto,
                CostoUnitarioEstimado = costos is null ? linea.CostoUnitarioEstimado : costos[i],
                CostoEstimadoManual = marcasManuales?[i] ?? false,
                DescuentoPorcentaje = linea.DescuentoPorcentaje,
                IdAlicuotaIva = linea.IdAlicuotaIva,
                PorcentajeIva = linea.PorcentajeIva,
                CreatedAt = momento,
                UpdatedAt = momento
            });
        }

        return resultado;
    }

    private static string? NormalizarOpcional(string? valor)
    {
        var limpio = valor?.Trim();
        return string.IsNullOrEmpty(limpio) ? null : limpio;
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            ?? throw new InvalidOperationException(
                "ServicioDeOrdenesDeCompra requiere un actor de tenant; GestionDeCatalogo no admite plataforma.");

    // Sin enmascarado por rol: solo lo usan las respuestas de escritura, que exigen GestionDeCatalogo (admin).
    private static OrdenDeCompraEscrita Proyectar(OrdenCompra orden, IReadOnlyList<ItemOrdenCompra> items)
    {
        var calculada = CalcularDeItems(items);

        return new OrdenDeCompraEscrita(
            orden.Id, orden.IdProveedor, orden.IdPuntoVenta, orden.Numero, orden.FechaEmision,
            orden.FechaEsperada, orden.Observaciones, orden.Estado,
            items.OrderBy(i => i.Orden).Select(i => ProyectarItem(i, calculada, puedeVerCostos: true)).ToList(),
            FechaPedido: orden.FechaPedido);
    }
}
