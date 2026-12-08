using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using System.Text.Json;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Ventas;

namespace Ways.Application.CuentaCorriente;

/// <summary>
/// El escaneo de elegibilidad de la reliquidación (design decision 3, task 3.3): 2 consultas fijas
/// (elegibilidad + items), independiente de N — el mismo presupuesto constante que el resto de la
/// cuenta corriente. DEBE llamarse DESPUÉS de que el llamador ya tomó el lock del cliente (design
/// decisión 4: "scan runs after it, inside the same transaction") — este lector no toma ningún
/// lock propio, confía en el del llamador.
/// </summary>
public class LectorDeConsumosReliquidables(IWaysDbContext db)
{
    /// <summary>Uno más que el cap real (<see cref="ReliquidadorDeConsumos.LimiteConsumosPorCorrida"/>)
    /// — el sentinel que le permite al calculador puro derivar <c>HayMas</c> de su propio input,
    /// sin una segunda consulta de conteo (design: Eligibility — "capped at 500 consumos per
    /// run").</summary>
    private const int LimiteDeLaConsulta = ReliquidadorDeConsumos.LimiteConsumosPorCorrida + 1;

    /// <summary>Elegibilidad (design: Eligibility, todos los predicados requeridos): <c>tipo =
    /// 'consumo'</c>, <c>id_movimiento_actualizacion IS NULL</c> (el índice parcial
    /// <c>ix_movimientos_cuenta_corriente_consumos_pendientes</c> ES esta predicate), <c>importe
    /// &gt; 0</c>, el comprobante <c>estado = 'emitido'</c> (un anulado NUNCA se reliquida — deja
    /// pasar la deuda contra-movida por la anulación) y <c>comprobante.total &gt; 0</c>. Ordenado
    /// por <c>fecha ASC, id ASC</c> — el desempate por <c>id</c> hace determinístico el corte del
    /// slot 500 cuando dos consumos comparten <c>fecha</c>.</summary>
    public async Task<IReadOnlyList<ConsumoAReliquidar>> LeerElegiblesAsync(int idCliente, CancellationToken ct)
    {
        var elegibles = await (
                from m in db.MovimientosCuentaCorriente
                join c in db.ComprobantesVenta on m.IdComprobanteVenta equals (int?)c.Id
                where m.IdCliente == idCliente
                    && m.Tipo == TipoMovimientoCc.Consumo
                    && m.IdMovimientoActualizacion == null
                    && m.Importe > 0
                    && c.Estado == EstadoComprobante.Emitido
                    && c.Total > 0
                orderby m.Fecha ascending, m.Id ascending
                select new { m.Id, IdComprobanteVenta = c.Id, c.IdPuntoVenta, m.Importe, c.Total })
            .Take(LimiteDeLaConsulta)
            .ToListAsync(ct);

        if (elegibles.Count == 0)
        {
            return [];
        }

        var idsComprobante = elegibles.Select(e => e.IdComprobanteVenta).Distinct().ToList();

        // Una línea vendida por importe cobró el monto que se tipeó y no se re-precifica: lo dice la propia línea
        // (por_importe), no la unidad que tenga hoy el artículo, que pudo cambiar después de la venta.
        var items = await db.ItemsComprobanteVenta
            .Where(i => idsComprobante.Contains(i.IdComprobanteVenta))
            .Select(i => new
            {
                i.IdComprobanteVenta, i.IdArticulo, i.Cantidad, i.PrecioUnitario, i.Descuento, i.Total,
                i.AjusteManualPorcentaje, i.PorImporte
            })
            .ToListAsync(ct);

        var itemsPorComprobante = items.ToLookup(i => i.IdComprobanteVenta);

        // El piso de costo más margen: el costo es del artículo de hoy y el margen el del punto de venta de cada consumo.
        // Son 3 consultas más, constantes (puntos de venta, parámetros, costos), independientes de N.
        var margenPorPuntoVenta = await MargenPorPuntoDeVentaAsync(
            elegibles.Select(e => e.IdPuntoVenta).Distinct().ToList(), ct);
        var idsArticulo = items.Where(i => i.IdArticulo != null).Select(i => i.IdArticulo!.Value).Distinct().ToList();
        var costoPorArticulo = await db.Articulos
            .Where(a => idsArticulo.Contains(a.Id))
            .Select(a => new { a.Id, a.CostoNominal })
            .ToDictionaryAsync(a => a.Id, a => a.CostoNominal, ct);

        return elegibles
            .Select(e => new ConsumoAReliquidar(
                e.Id, e.IdComprobanteVenta, e.Importe, e.Total,
                itemsPorComprobante[e.IdComprobanteVenta]
                    .Select(i => new LineaAReliquidar(
                        i.IdArticulo, i.Cantidad, i.PrecioUnitario, i.Descuento, i.Total, i.AjusteManualPorcentaje, i.PorImporte,
                        i.IdArticulo is { } idArticulo && costoPorArticulo.TryGetValue(idArticulo, out var costo)
                            ? ReglaDePisoDeCosto.PrecioMinimoUnitario(costo, margenPorPuntoVenta[e.IdPuntoVenta])
                            : null))
                    .ToList()))
            .ToList();
    }

    /// <summary>El margen mínimo sobre el costo que rige en cada punto de venta (punto de venta &gt; empresa &gt; default), con una
    /// consulta para los puntos de venta y otra para sus filas de parámetros.</summary>
    private async Task<Dictionary<int, decimal>> MargenPorPuntoDeVentaAsync(IReadOnlyList<int> idsPuntoVenta, CancellationToken ct)
    {
        var clave = ParametroConocido.MargenMinimoCostoPorcentaje.Clave;
        var puntos = await db.PuntosVenta
            .Where(pv => idsPuntoVenta.Contains(pv.Id))
            .Select(pv => new { pv.Id, pv.IdEmpresa, pv.IdSucursal })
            .ToListAsync(ct);
        var idsEmpresa = puntos.Select(p => p.IdEmpresa).Distinct().ToList();
        var candidatos = await db.Parametros
            .Where(p => p.Clave == clave && idsEmpresa.Contains(p.IdEmpresa))
            .ToListAsync(ct);

        return puntos.ToDictionary(
            p => p.Id,
            p => JsonSerializer.Deserialize<decimal>(ResolucionDeParametros.Resolver(
                clave,
                candidatos.Where(c => c.IdEmpresa == p.IdEmpresa
                    && (c.IdPuntoVenta == null || c.IdPuntoVenta == p.Id)
                    && (c.IdSucursal == null || c.IdSucursal == p.IdSucursal)).ToList(),
                p.Id,
                p.IdSucursal)));
    }
}
