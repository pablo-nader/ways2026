using Microsoft.EntityFrameworkCore;
using Ways.Application.Listados;
using Ways.Domain.Caja;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Pagos;

namespace Ways.Application.Pagos;

public partial class ServicioDePagos
{
    /// <summary>Etiquetas con las que la pantalla muestra la categoría; el orden por esa columna es el del texto.</summary>
    private static readonly IReadOnlyDictionary<CategoriaPago, string> EtiquetasDeCategoria =
        new Dictionary<CategoriaPago, string>
        {
            [CategoriaPago.Proveedor] = "Proveedor",
            [CategoriaPago.Sueldos] = "Sueldos",
            [CategoriaPago.Viaticos] = "Viáticos",
            [CategoriaPago.Impuestos] = "Impuestos",
            [CategoriaPago.Servicios] = "Servicios",
            [CategoriaPago.Otros] = "Otros",
        };

    private static readonly IReadOnlyDictionary<OrigenFondosPago, string> EtiquetasDeOrigen =
        new Dictionary<OrigenFondosPago, string>
        {
            [OrigenFondosPago.CajaTurno] = "Caja del turno",
            [OrigenFondosPago.Tesoreria] = "Tesorería",
        };

    public static readonly IReadOnlyDictionary<string, ColumnaDeOrdenDePagos> ClavesDeOrden =
        new Dictionary<string, ColumnaDeOrdenDePagos>
        {
            ["fecha"] = ColumnaDeOrdenDePagos.Fecha,
            ["destinatario"] = ColumnaDeOrdenDePagos.Destinatario,
            ["categoria"] = ColumnaDeOrdenDePagos.Categoria,
            ["concepto"] = ColumnaDeOrdenDePagos.Concepto,
            ["medio"] = ColumnaDeOrdenDePagos.Medio,
            ["origen"] = ColumnaDeOrdenDePagos.Origen,
            ["puntoVenta"] = ColumnaDeOrdenDePagos.PuntoVenta,
            ["importe"] = ColumnaDeOrdenDePagos.Importe,
            ["sinAplicar"] = ColumnaDeOrdenDePagos.SinAplicar,
        };

    /// <summary>Un pago del historial con lo que se calcula en la consulta para ordenar y totalizar: el destinatario que muestra la
    /// celda, el medio de su primera línea, el punto de venta y lo que queda sin aplicar. El orden, los totales y la fila leen de
    /// acá; <see cref="LectorDeDisponiblePorPago"/> sigue siendo la fórmula de la fila, y esta es la misma (importe − aplicado −
    /// redondeo absorbido).</summary>
    private sealed class FilaDePagoDeAdministracion
    {
        public int Id { get; init; }
        public DateTimeOffset Fecha { get; init; }
        public CategoriaPago Categoria { get; init; }
        public string Concepto { get; init; } = "";
        public OrigenFondosPago OrigenFondos { get; init; }
        public decimal Importe { get; init; }
        public string? Destinatario { get; init; }
        public string? NombreMedio { get; init; }
        public string? NombrePuntoVenta { get; init; }
        public decimal? SinAplicar { get; init; }
    }

    /// <summary>Historial de gestión (<c>GET /api/pagos/administracion</c>): filtros, orden de todo el conjunto antes de paginar y
    /// totales de todo el conjunto filtrado. <c>desde</c>/<c>hasta</c> viajan como <see cref="DateTimeOffset"/> y acotan
    /// <c>Fecha</c> directo.
    ///
    /// dangling-fk-read-models: proveedor, personal, medio y punto de venta se resuelven con subconsultas correlacionadas
    /// (nunca un join que dependa de que la fila exista): un catálogo dado de baja deja el nombre en <c>null</c>, el pago no
    /// desaparece ni desalinea <c>total</c>, y los filtros por proveedor, personal y medio exigen la fila VISIBLE para no matchear
    /// un id ya invisible. Orden: sin <c>orden</c>, fecha descendente e id descendente; con <c>orden</c>, la columna pedida e id
    /// ascendente como desempate; los vacíos van al final en las dos direcciones.</summary>
    public async Task<PaginaDePagosDeAdministracion> ListarDeAdministracionAsync(
        FiltrosDePagosDeAdministracion filtros,
        int pagina = 1,
        int tamanio = 25,
        string? orden = null,
        string? direccion = null,
        CancellationToken ct = default)
    {
        var ordenPedido = OrdenDeListado.Interpretar(orden, direccion, ClavesDeOrden);
        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        var filas = ConstruirFilasDeAdministracion(filtros);

        var total = await filas.CountAsync(ct);
        var totalImporte = await filas.SumAsync(f => (decimal?)f.Importe, ct) ?? 0m;
        var totalSinAplicar = await filas.SumAsync(f => f.SinAplicar, ct) ?? 0m;

        var idsDePagina = await OrdenarFilas(filas, ordenPedido)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .Select(f => f.Id)
            .ToListAsync(ct);

        var porId = (await db.Pagos
                .Where(g => idsDePagina.Contains(g.Id))
                .Select(ProyeccionDeAdministracion())
                .ToListAsync(ct))
            .ToDictionary(p => p.Id);
        var items = idsDePagina.Where(porId.ContainsKey).Select(id => porId[id]).ToList();

        return new PaginaDePagosDeAdministracion(
            await ProyeccionesDePago.ConLineasAsync(db, items, ct), total, pagina, tamanio, totalImporte, totalSinAplicar);
    }

    private IQueryable<FilaDePagoDeAdministracion> ConstruirFilasDeAdministracion(FiltrosDePagosDeAdministracion filtros)
    {
        var query = db.Pagos.AsQueryable();

        if (filtros.IdEmpresa is { } e) query = query.Where(g => g.IdEmpresa == e);
        if (filtros.IdPuntoVenta is { } pv) query = query.Where(g => g.IdPuntoVenta == pv);
        if (filtros.Desde is { } d) query = query.Where(g => g.Fecha >= d);
        if (filtros.Hasta is { } h) query = query.Where(g => g.Fecha <= h);
        if (filtros.Categoria is { } c) query = query.Where(g => g.Categoria == c);
        if (filtros.OrigenFondos is { } o) query = query.Where(g => g.OrigenFondos == o);
        if (filtros.IdProveedor is { } idp)
        {
            query = query.Where(g => g.IdProveedor == idp && db.Proveedores.Any(p => p.Id == idp));
        }

        if (filtros.IdPersonal is { } idpe)
        {
            query = query.Where(g => g.IdMovimientoPersonal != null
                && db.MovimientosPersonal.Any(m => m.Id == g.IdMovimientoPersonal && m.IdPersonal == idpe)
                && db.Personal.Any(p => p.Id == idpe));
        }

        if (filtros.IdMedioPago is { } idm)
        {
            query = query.Where(g => db.ItemsPago.Any(i => i.IdPago == g.Id && i.DeletedAt == null && i.IdMedioPago == idm)
                && db.MediosPago.Any(m => m.Id == idm));
        }

        if (!string.IsNullOrWhiteSpace(filtros.Concepto))
        {
            var patron = "%" + filtros.Concepto.Trim().ToLowerInvariant()
                .Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            query = query.Where(g => EF.Functions.Like(g.Concepto.ToLower(), patron, "\\"));
        }

        return
            from g in query
            select new FilaDePagoDeAdministracion
            {
                Id = g.Id,
                Fecha = g.Fecha,
                Categoria = g.Categoria,
                Concepto = g.Concepto,
                OrigenFondos = g.OrigenFondos,
                Importe = g.Importe,
                Destinatario = g.IdProveedor != null
                    ? db.Proveedores.Where(p => p.Id == g.IdProveedor).Select(p => p.RazonSocial).FirstOrDefault()
                    : g.IdMovimientoPersonal == null
                        ? null
                        : db.MovimientosPersonal.Where(m => m.Id == g.IdMovimientoPersonal)
                            .Select(m => db.Personal.Where(p => p.Id == m.IdPersonal).Select(p => p.Nombre).FirstOrDefault())
                            .FirstOrDefault(),
                NombreMedio = db.ItemsPago.Where(i => i.IdPago == g.Id && i.DeletedAt == null).OrderBy(i => i.Id)
                    .Select(i => db.MediosPago.Where(m => m.Id == i.IdMedioPago).Select(m => m.Nombre).FirstOrDefault())
                    .FirstOrDefault(),
                NombrePuntoVenta = g.IdPuntoVenta == null
                    ? null
                    : db.PuntosVenta.Where(p => p.Id == g.IdPuntoVenta).Select(p => p.Nombre).FirstOrDefault(),
                SinAplicar = g.Categoria == CategoriaPago.Proveedor
                    ? g.Importe
                        - (db.AplicacionesPago.Where(a => a.IdPago == g.Id).Sum(a => (decimal?)a.Importe) ?? 0m)
                        - (db.MovimientosCuentaCorrienteProveedor
                            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Redondeo && m.IdPago == g.Id)
                            .Sum(m => (decimal?)m.Importe) ?? 0m)
                    : (decimal?)null
            };
    }

    private static IOrderedQueryable<FilaDePagoDeAdministracion> OrdenarFilas(
        IQueryable<FilaDePagoDeAdministracion> query, OrdenDeListado<ColumnaDeOrdenDePagos>? orden)
    {
        if (orden is not { } pedido)
        {
            return query.OrderByDescending(f => f.Fecha).ThenByDescending(f => f.Id);
        }

        var desc = pedido.Descendente;
        var ordenado = pedido.Columna switch
        {
            ColumnaDeOrdenDePagos.Fecha => OrdenarPor.Clave(query, f => f.Fecha, desc),
            ColumnaDeOrdenDePagos.Destinatario => OrdenarPor.ClaveConVacios(query, f => f.Destinatario, desc),
            ColumnaDeOrdenDePagos.Categoria => OrdenarPor.Clave(
                query, EtiquetaPorCaso.Selector((FilaDePagoDeAdministracion f) => f.Categoria, EtiquetasDeCategoria), desc),
            ColumnaDeOrdenDePagos.Concepto => OrdenarPor.Clave(query, f => f.Concepto, desc),
            ColumnaDeOrdenDePagos.Medio => OrdenarPor.ClaveConVacios(query, f => f.NombreMedio, desc),
            ColumnaDeOrdenDePagos.Origen => OrdenarPor.Clave(
                query, EtiquetaPorCaso.Selector((FilaDePagoDeAdministracion f) => f.OrigenFondos, EtiquetasDeOrigen), desc),
            ColumnaDeOrdenDePagos.PuntoVenta => OrdenarPor.ClaveConVacios(query, f => f.NombrePuntoVenta, desc),
            ColumnaDeOrdenDePagos.Importe => OrdenarPor.Clave(query, f => f.Importe, desc),
            ColumnaDeOrdenDePagos.SinAplicar => OrdenarPor.ClaveConVacios(query, f => f.SinAplicar, desc),
            _ => query.OrderByDescending(f => f.Fecha),
        };

        return ordenado.ThenBy(f => f.Id);
    }
}
