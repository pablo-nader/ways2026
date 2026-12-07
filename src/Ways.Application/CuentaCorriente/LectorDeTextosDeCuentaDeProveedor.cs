using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Pagos;

namespace Ways.Application.CuentaCorriente;

/// <summary>Lo que el estado de cuenta necesita saber de un movimiento para armar sus textos.</summary>
internal sealed record MovimientoARotular(
    int Id, TipoMovimientoCcProveedor Tipo, string? Detalle, int? IdComprobanteCompra, int? IdPago);

internal sealed record TextosDeMovimiento(string? Comprobante, string? Detalle, bool EsNotaDeCredito);

/// <summary>Arma Comprobante, Detalle y la marca de nota de crédito de un conjunto de movimientos con una cantidad fija de
/// consultas, sin importar cuántos sean. La misma salida se muestra y se ordena.</summary>
internal static class LectorDeTextosDeCuentaDeProveedor
{
    private sealed record Compra(int Id, string? NumeroExterno, int IdTipoComprobante, string? Observaciones);

    private sealed record Tipo(string Codigo, short Signo);

    private sealed record PagoLeido(int Id, string? Detalle, string Concepto, bool EsDelProveedor);

    public static async Task<IReadOnlyDictionary<int, TextosDeMovimiento>> LeerAsync(
        IWaysDbContext db, int idProveedor, IReadOnlyList<MovimientoARotular> movimientos, CancellationToken ct)
    {
        var idsPagos = movimientos.Where(m => m.IdPago != null).Select(m => m.IdPago!.Value).Distinct().ToList();

        var pagos = await db.Pagos
            .Where(p => idsPagos.Contains(p.Id))
            .Select(p => new PagoLeido(
                p.Id, p.Detalle, p.Concepto, p.Categoria == CategoriaPago.Proveedor && p.IdProveedor == idProveedor))
            .ToDictionaryAsync(p => p.Id, ct);

        // Un medio dado de baja no resuelve y no se nombra.
        var medios = (await db.ItemsPago
                .Where(i => idsPagos.Contains(i.IdPago))
                .Join(db.MediosPago, i => i.IdMedioPago, m => m.Id, (i, m) => new { i.Id, i.IdPago, m.Nombre })
                .ToListAsync(ct))
            .OrderBy(i => i.Id)
            .ToLookup(i => i.IdPago, i => i.Nombre);

        var aplicaciones = (await db.AplicacionesPago
                .Where(a => idsPagos.Contains(a.IdPago))
                .Select(a => new { a.Id, a.IdPago, a.IdComprobanteCompra })
                .ToListAsync(ct))
            .OrderBy(a => a.Id)
            .ToLookup(a => a.IdPago, a => a.IdComprobanteCompra);

        var idsCompras = movimientos.Where(m => m.IdComprobanteCompra != null)
            .Select(m => m.IdComprobanteCompra!.Value)
            .Concat(aplicaciones.SelectMany(grupo => grupo))
            .Distinct()
            .ToList();

        var compras = await db.ComprobantesCompra
            .Where(c => idsCompras.Contains(c.Id))
            .Select(c => new Compra(c.Id, c.NumeroExterno, c.IdTipoComprobante, c.Observaciones))
            .ToDictionaryAsync(c => c.Id, ct);

        // Un tipo retirado sigue rotulando y clasificando los comprobantes que ya existen. Consulta aparte: IgnoreQueryFilters
        // alcanza a toda la consulta donde aparece.
        var tipos = await db.TiposComprobante.IgnoreQueryFilters(["BajaLogica"])
            .Select(t => new { t.Id, t.Codigo, t.Signo })
            .ToDictionaryAsync(t => t.Id, t => new Tipo(t.Codigo, t.Signo), ct);

        var conArticulos = (await db.ItemsComprobanteCompra
                .Where(i => idsCompras.Contains(i.IdComprobanteCompra) && i.IdArticulo != null)
                .Select(i => i.IdComprobanteCompra)
                .Distinct()
                .ToListAsync(ct))
            .ToHashSet();

        var conceptos = (await db.ItemsComprobanteCompra
                .Where(i => idsCompras.Contains(i.IdComprobanteCompra) && i.IdArticulo == null)
                .Select(i => new { i.Id, i.IdComprobanteCompra, i.Descripcion })
                .ToListAsync(ct))
            .OrderBy(i => i.Id)
            .ToLookup(i => i.IdComprobanteCompra, i => i.Descripcion);

        string Rotular(int idCompra) =>
            compras.TryGetValue(idCompra, out var compra)
                ? TextosDeCuentaDeProveedor.Comprobante(
                    tipos.GetValueOrDefault(compra.IdTipoComprobante)?.Codigo, compra.NumeroExterno, idCompra)
                : TextosDeCuentaDeProveedor.Comprobante(null, null, idCompra);

        string? DetalleArmado(MovimientoARotular m) => m switch
        {
            { Tipo: TipoMovimientoCcProveedor.Compra, IdComprobanteCompra: { } idCompra }
                when compras.TryGetValue(idCompra, out var compra) =>
                TextosDeCuentaDeProveedor.DetalleDeCompra(
                    compra.Observaciones, conArticulos.Contains(idCompra), [.. conceptos[idCompra]]),
            { Tipo: TipoMovimientoCcProveedor.Pago, IdPago: { } idPago } when pagos.TryGetValue(idPago, out var pago) =>
                TextosDeCuentaDeProveedor.DetalleDePago(
                    [.. medios[idPago]],
                    pago.EsDelProveedor ? [.. aplicaciones[idPago].Select(Rotular)] : [],
                    pago.Detalle, pago.Concepto),
            { Tipo: TipoMovimientoCcProveedor.Ajuste, IdComprobanteCompra: not null } =>
                TextosDeCuentaDeProveedor.AnulacionDeLaCompra,
            _ => null,
        };

        return movimientos.ToDictionary(
            m => m.Id,
            m => new TextosDeMovimiento(
                // El pago primero: un asiento de pago imputado lleva además la compra.
                m.IdPago is { } idPago ? TextosDeCuentaDeProveedor.Pago(idPago)
                    : m.IdComprobanteCompra is { } idCompra ? Rotular(idCompra)
                    : null,
                string.IsNullOrWhiteSpace(m.Detalle) ? DetalleArmado(m) : m.Detalle,
                m.Tipo == TipoMovimientoCcProveedor.Compra && m.IdComprobanteCompra is { } id
                    && compras.TryGetValue(id, out var comprobante)
                    && tipos.GetValueOrDefault(comprobante.IdTipoComprobante) is { Signo: < 0 }));
    }
}
