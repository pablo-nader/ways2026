using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Parametros;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Reportes;
using Ways.Domain.Stock;

namespace Ways.Application.Stock;

public sealed record FiltroDeMovimientosDeStock(
    int? IdArticulo, int? IdPuntoVenta, DateOnly? Desde, DateOnly? Hasta, MotivoStock? Motivo, int Limite);

/// <summary>Los nombres son <c>null</c> cuando la fila referenciada está dada de baja. <c>Momento</c> viene en la zona
/// horaria <c>Zona</c>, la de la sucursal del movimiento.</summary>
public sealed record MovimientoDeStockListado(
    int Id, DateTimeOffset Momento, string Zona, int IdArticulo, string? Articulo, string? CodigoArticulo,
    int IdPuntoVenta, string? PuntoVenta, int IdSucursal, string? Sucursal, int? IdSucursalDestino, string? SucursalDestino,
    MotivoStock Motivo, decimal Cantidad, int? IdLote, string? Lote, int IdEmpleado, string? Empleado,
    string? Observaciones, int? IdComprobanteVenta, int? IdComprobanteCompra, int? IdRemito);

/// <summary><c>Total</c> cuenta todo lo que cumple el filtro, aunque <c>Movimientos</c> traiga solo los más nuevos.</summary>
public sealed record MovimientosDeStockConsultados(IReadOnlyList<MovimientoDeStockListado> Movimientos, int Total);

/// <summary>Lectura del libro de movimientos de stock, del más nuevo al más viejo. Los días de <c>Desde</c> y
/// <c>Hasta</c> se cortan en la zona horaria de la sucursal de cada movimiento, con <see cref="RangoDeReporte"/>.</summary>
public class ServicioDeMovimientosDeStock(IWaysDbContext db, ServicioDeParametros parametros)
{
    public async Task<MovimientosDeStockConsultados> ListarAsync(
        FiltroDeMovimientosDeStock filtro, CancellationToken ct = default)
    {
        if (filtro.Desde is null != filtro.Hasta is null)
        {
            throw new ErrorDominio("rango_incompleto", "'desde' y 'hasta' van juntos.", 400);
        }

        if (filtro.IdArticulo is { } idArticulo && !await db.Articulos.AnyAsync(a => a.Id == idArticulo, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el artículo {idArticulo}.");
        }

        if (filtro.IdPuntoVenta is { } idPuntoVenta && !await db.PuntosVenta.AnyAsync(p => p.Id == idPuntoVenta, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");
        }

        var consulta = db.MovimientosStock.AsQueryable();
        if (filtro.IdArticulo is { } articulo)
        {
            consulta = consulta.Where(m => m.IdArticulo == articulo);
        }

        if (filtro.IdPuntoVenta is { } puntoVenta)
        {
            consulta = consulta.Where(m => m.IdPuntoVenta == puntoVenta);
        }

        if (filtro.Motivo is { } motivo)
        {
            consulta = consulta.Where(m => m.Motivo == motivo);
        }

        var zonas = await ZonasPorSucursalAsync(ct);
        var total = 0;
        var filas = new List<MovimientoStock>();

        if (filtro.Desde is { } desde && filtro.Hasta is { } hasta)
        {
            // Un corte por zona: casi siempre hay una sola, y entonces es una sola consulta.
            foreach (var grupo in zonas.GroupBy(z => z.Value))
            {
                var rango = RangoDeReporte.Crear(
                    desde, hasta, Granularidad.Dia, TimeZoneInfo.FindSystemTimeZoneById(grupo.Key));
                var (desdeUtc, hastaUtc) = (rango.DesdeUtc, rango.HastaUtcExclusivo);
                var ids = grupo.Select(z => z.Key).ToList();
                var delGrupo = consulta.Where(m => ids.Contains(m.IdSucursal) && m.CreadoEl >= desdeUtc && m.CreadoEl < hastaUtc);

                total += await delGrupo.CountAsync(ct);
                filas.AddRange(await MasNuevos(delGrupo, filtro.Limite).ToListAsync(ct));
            }

            filas = filas.OrderByDescending(m => m.CreadoEl).ThenByDescending(m => m.Id).Take(filtro.Limite).ToList();
        }
        else
        {
            total = await consulta.CountAsync(ct);
            filas = await MasNuevos(consulta, filtro.Limite).ToListAsync(ct);
        }

        return new MovimientosDeStockConsultados(await ProyectarAsync(filas, zonas, ct), total);
    }

    private static IQueryable<MovimientoStock> MasNuevos(IQueryable<MovimientoStock> consulta, int limite) =>
        consulta.OrderByDescending(m => m.CreadoEl).ThenByDescending(m => m.Id).Take(limite);

    /// <summary>La zona de cada sucursal, también de las dadas de baja: sus movimientos siguen en el libro. Una
    /// sucursal dada de baja ya no admite su propio parámetro y toma el de la empresa.</summary>
    private async Task<Dictionary<int, string>> ZonasPorSucursalAsync(CancellationToken ct)
    {
        var sucursales = await db.Sucursales
            .IgnoreQueryFilters(new[] { "BajaLogica" })
            .Select(s => new { s.Id, s.IdEmpresa, Vigente = s.DeletedAt == null })
            .ToListAsync(ct);

        var zonas = new Dictionary<int, string>();
        foreach (var sucursal in sucursales)
        {
            var clave = ParametroConocido.ZonaHoraria.Clave;
            var resuelto = sucursal.Vigente
                ? await parametros.ResolverDeSucursalAsync(clave, sucursal.IdEmpresa, sucursal.Id, ct)
                : await parametros.ResolverAsync(clave, sucursal.IdEmpresa, idPuntoVenta: null, ct);
            zonas[sucursal.Id] = JsonSerializer.Deserialize<string>(resuelto.Valor)!;
        }

        return zonas;
    }

    private async Task<IReadOnlyList<MovimientoDeStockListado>> ProyectarAsync(
        IReadOnlyList<MovimientoStock> filas, IReadOnlyDictionary<int, string> zonas, CancellationToken ct)
    {
        var idsArticulo = filas.Select(m => m.IdArticulo).Distinct().ToList();
        var idsPuntoVenta = filas.Select(m => m.IdPuntoVenta).Distinct().ToList();
        var idsLote = filas.Where(m => m.IdLote != null).Select(m => m.IdLote!.Value).Distinct().ToList();
        var idsEmpleado = filas.Select(m => m.IdEmpleado).Distinct().ToList();

        var articulos = await db.Articulos.Where(a => idsArticulo.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, a => new { a.Nombre, a.CodigoInterno }, ct);
        var puntosVenta = await db.PuntosVenta.Where(p => idsPuntoVenta.Contains(p.Id))
            .ToDictionaryAsync(p => p.Id, p => p.Nombre, ct);
        var sucursales = await db.Sucursales.ToDictionaryAsync(s => s.Id, s => s.Nombre, ct);
        var lotes = await db.Lotes.Where(l => idsLote.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.Codigo, ct);
        var empleados = await db.Usuarios.Where(u => idsEmpleado.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => u.NombreUsuario, ct);

        return filas
            .Select(m =>
            {
                var zona = zonas[m.IdSucursal];
                return new MovimientoDeStockListado(
                    m.Id, TimeZoneInfo.ConvertTime(m.CreadoEl, TimeZoneInfo.FindSystemTimeZoneById(zona)), zona,
                    m.IdArticulo, articulos.GetValueOrDefault(m.IdArticulo)?.Nombre,
                    articulos.GetValueOrDefault(m.IdArticulo)?.CodigoInterno,
                    m.IdPuntoVenta, puntosVenta.GetValueOrDefault(m.IdPuntoVenta),
                    m.IdSucursal, sucursales.GetValueOrDefault(m.IdSucursal),
                    m.IdSucursalDestino,
                    m.IdSucursalDestino is { } destino ? sucursales.GetValueOrDefault(destino) : null,
                    m.Motivo, m.Cantidad, m.IdLote, m.IdLote is { } lote ? lotes.GetValueOrDefault(lote) : null,
                    m.IdEmpleado, empleados.GetValueOrDefault(m.IdEmpleado), m.Observaciones,
                    m.IdComprobanteVenta, m.IdComprobanteCompra, m.IdRemito);
            })
            .ToList();
    }
}
