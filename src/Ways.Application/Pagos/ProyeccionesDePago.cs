using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Domain.Caja;
using Ways.Domain.Pagos;

namespace Ways.Application.Pagos;

/// <summary>Una sola proyección de <see cref="PagoListado"/> para <c>GET /api/pagos</c> y el
/// detalle del turno. Los ids de proveedor y área salen crudos (no anulados por una baja lógica del
/// catálogo): son los valores con los que se precarga la edición, y anularlos haría que guardarla
/// cambie el proveedor del pago sin que nadie lo haya pedido.</summary>
internal static class ProyeccionesDePago
{
    public static Expression<Func<Pago, PagoListado>> Listado(IWaysDbContext db) => g =>
        new PagoListado(
            g.Id,
            g.IdPuntoVenta,
            g.Fecha,
            g.Categoria,
            db.ItemsPago.Where(i => i.IdPago == g.Id && i.DeletedAt == null).OrderBy(i => i.Id)
                .Select(i => i.IdMedioPago).FirstOrDefault(),
            g.Importe,
            g.OrigenFondos,
            g.IdTurnoCaja,
            g.IdTurnoCaja != null && db.TurnosCaja.Any(t => t.Id == g.IdTurnoCaja && t.Estado == EstadoTurno.Abierto),
            g.IdProveedor,
            g.IdArea,
            g.Concepto,
            g.Detalle,
            g.NumeroFactura,
            g.IdComprobanteCompra,
            g.IdMovimientoPersonal,
            null!);

    /// <summary>Completa las líneas por medio de una página ya materializada con UNA lectura de los ítems vivos de todos sus
    /// pagos (el nombre del medio sale de una subquery correlacionada: un medio dado de baja deja el nombre en <c>null</c>).</summary>
    public static async Task<IReadOnlyList<PagoListado>> ConLineasAsync(
        IWaysDbContext db, IReadOnlyList<PagoListado> pagos, CancellationToken ct)
    {
        if (pagos.Count == 0)
        {
            return pagos;
        }

        var porPago = await LineasPorPagoAsync(db, pagos.Select(p => p.Id).ToList(), ct);
        return pagos.Select(p => p with { Lineas = porPago[p.Id].ToList() }).ToList();
    }

    /// <summary>Lo mismo que <see cref="ConLineasAsync(IWaysDbContext, IReadOnlyList{PagoListado}, CancellationToken)"/>
    /// para el historial de administración: una sola lectura de los ítems vivos de toda la página.</summary>
    public static async Task<IReadOnlyList<PagoDeAdministracionListado>> ConLineasAsync(
        IWaysDbContext db, IReadOnlyList<PagoDeAdministracionListado> pagos, CancellationToken ct)
    {
        if (pagos.Count == 0)
        {
            return pagos;
        }

        var ids = pagos.Select(p => p.Id).ToList();
        var porPago = await LineasPorPagoAsync(db, ids, ct);
        var aplicaciones = await AplicacionesPorPagoAsync(db, ids, ct);
        var redondeos = await LectorDeDisponiblePorPago.LeerRedondeoAsync(db, ids, ct);
        var personal = await PersonalPorPagoAsync(db, pagos, ct);
        var conciliados = await ConciliadosAsync(db, pagos, ct);

        return pagos
            .Select(p =>
            {
                var delPago = aplicaciones[p.Id].ToList();
                var aplicado = delPago.Sum(a => a.Importe);
                var compras = delPago.Select(a => a.IdComprobanteCompra).Distinct().ToList();
                var tieneEmpleado = personal.TryGetValue(p.Id, out var delEmpleado);
                return p with
                {
                    IdPersonal = tieneEmpleado ? delEmpleado.IdPersonal : null,
                    NombrePersonal = tieneEmpleado ? delEmpleado.Nombre : null,
                    CantidadDeCompras = compras.Count,
                    NumeroDeCompraAplicada = compras.Count == 1
                        ? delPago.First(a => a.IdComprobanteCompra == compras[0]).NumeroCompra
                        : null,
                    Conciliado = conciliados.Contains(p.Id),
                    Lineas = porPago[p.Id].ToList(),
                    Aplicado = aplicado,
                    // Solo un pago de proveedor tiene crédito; el resto (caja, personal) no se aplica a compras.
                    Disponible = p.Categoria == CategoriaPago.Proveedor
                        ? LectorDeDisponiblePorPago.Disponible(p.Importe, aplicado, redondeos.GetValueOrDefault(p.Id, 0m))
                        : null,
                    Aplicaciones = delPago
                };
            })
            .ToList();
    }

    /// <summary>El empleado de cada pago nacido de un pago de personal, en UNA lectura de los movimientos de la página; el nombre sale de
    /// una subconsulta correlacionada, así que un empleado no visible deja el nombre en <c>null</c> sin tirar la fila.</summary>
    private static async Task<Dictionary<int, (int IdPersonal, string? Nombre)>> PersonalPorPagoAsync(
        IWaysDbContext db, IReadOnlyList<PagoDeAdministracionListado> pagos, CancellationToken ct)
    {
        var idsDeMovimientos = pagos.Where(p => p.IdMovimientoPersonal != null).Select(p => p.IdMovimientoPersonal!.Value).Distinct().ToList();
        if (idsDeMovimientos.Count == 0)
        {
            return [];
        }

        var porMovimiento = await db.MovimientosPersonal
            .Where(m => idsDeMovimientos.Contains(m.Id))
            .Select(m => new
            {
                m.Id,
                m.IdPersonal,
                Nombre = db.Personal.Where(e => e.Id == m.IdPersonal).Select(e => e.Nombre).FirstOrDefault()
            })
            .ToDictionaryAsync(m => m.Id, ct);

        return pagos
            .Where(p => p.IdMovimientoPersonal is { } id && porMovimiento.ContainsKey(id))
            .ToDictionary(
                p => p.Id,
                p => (porMovimiento[p.IdMovimientoPersonal!.Value].IdPersonal, porMovimiento[p.IdMovimientoPersonal!.Value].Nombre));
    }

    /// <summary>Ids de los pagos de la página que están conciliados: la marca vigente de su empresa (una lectura por empresa) es mayor o
    /// igual a la fecha con la que el pago cuenta para el libro (la suya o, si es menor, la del cierre de su turno).</summary>
    private static async Task<HashSet<int>> ConciliadosAsync(
        IWaysDbContext db, IReadOnlyList<PagoDeAdministracionListado> pagos, CancellationToken ct)
    {
        var marcas = new Dictionary<int, DateTimeOffset?>();
        foreach (var idEmpresa in pagos.Select(p => p.IdEmpresa).Distinct())
        {
            marcas[idEmpresa] = await GuardaDeConciliacion.LeerMarcaAsync(db, idEmpresa, ct);
        }

        if (marcas.Values.All(m => m is null))
        {
            return [];
        }

        var idsDeTurnos = pagos.Where(p => p.IdTurnoCaja != null).Select(p => p.IdTurnoCaja!.Value).Distinct().ToList();
        var cierres = await db.TurnosCaja
            .Where(t => idsDeTurnos.Contains(t.Id))
            .Select(t => new { t.Id, t.FechaCierre })
            .ToDictionaryAsync(t => t.Id, t => t.FechaCierre, ct);

        return pagos
            .Where(p => ReglasDeConciliacion.EstaCongelado(
                ReglaDePagosAplicadosALaCompra.FechaQueCuentaParaElLibro(
                    p.Fecha, p.IdTurnoCaja is { } t ? cierres.GetValueOrDefault(t) : null),
                marcas[p.IdEmpresa]))
            .Select(p => p.Id)
            .ToHashSet();
    }

    /// <summary>Aplicaciones vivas de toda la página en UNA lectura; el número de la compra sale de una subquery
    /// correlacionada, así que una compra no visible deja el número en <c>null</c> sin tirar la fila.</summary>
    private static async Task<ILookup<int, AplicacionDePagoListada>> AplicacionesPorPagoAsync(
        IWaysDbContext db, List<int> ids, CancellationToken ct)
    {
        var filas = await db.AplicacionesPago
            .Where(a => ids.Contains(a.IdPago))
            .OrderBy(a => a.Id)
            .Select(a => new
            {
                a.IdPago,
                Aplicacion = new AplicacionDePagoListada(
                    a.Id,
                    a.IdComprobanteCompra,
                    db.ComprobantesCompra.Where(c => c.Id == a.IdComprobanteCompra).Select(c => c.NumeroExterno).FirstOrDefault(),
                    a.Importe,
                    a.Fecha)
            })
            .ToListAsync(ct);

        return filas.ToLookup(x => x.IdPago, x => x.Aplicacion);
    }

    private static async Task<ILookup<int, LineaDePagoListada>> LineasPorPagoAsync(
        IWaysDbContext db, List<int> ids, CancellationToken ct)
    {
        var lineas = await db.ItemsPago
            .Where(i => ids.Contains(i.IdPago) && i.DeletedAt == null)
            .OrderBy(i => i.Id)
            .Select(i => new
            {
                i.IdPago,
                Linea = new LineaDePagoListada(
                    i.Id,
                    i.IdMedioPago,
                    db.MediosPago.Where(m => m.Id == i.IdMedioPago).Select(m => m.Nombre).FirstOrDefault(),
                    i.Importe,
                    i.Referencia)
            })
            .ToListAsync(ct);

        return lineas.ToLookup(x => x.IdPago, x => x.Linea);
    }
}
