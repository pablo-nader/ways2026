using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;

namespace Ways.Application.Compras;

/// <summary>
/// Lo aplicado de notas de crédito de compra (<c>aplicaciones_nota_credito_compra</c>, doc 10 §5), leído desde los dos lados:
/// por factura (lo que ya bajó su saldo pendiente) y por nota (lo que ya salió de su crédito). La baja lógica de las
/// aplicaciones liberadas la filtra el modelo. El pagado de una factura lo lee <see cref="LectorDePagadoPorCompra"/>, que
/// suma lo de acá; esta clase existe para quien necesita solo la parte de las notas.
/// </summary>
public static class LectorDeAplicacionesDeNotaDeCredito
{
    /// <summary>Lo aplicado de notas a cada factura pedida, en una consulta acotada por
    /// <c>ix_aplicaciones_nota_credito_compra_compra</c>. Las facturas sin notas aplicadas no figuran.</summary>
    public static async Task<IReadOnlyDictionary<int, decimal>> LeerAplicadoALasFacturasAsync(
        IWaysDbContext db, IReadOnlyCollection<int> idsFacturas, CancellationToken ct)
    {
        if (idsFacturas.Count == 0)
        {
            return new Dictionary<int, decimal>();
        }

        return await db.AplicacionesNotaCreditoCompra
            .Where(a => idsFacturas.Contains(a.IdComprobanteCompra))
            .GroupBy(a => a.IdComprobanteCompra)
            .Select(grupo => new { IdFactura = grupo.Key, Total = grupo.Sum(a => a.Importe) })
            .ToDictionaryAsync(g => g.IdFactura, g => g.Total, ct);
    }

    /// <summary>Lo aplicado de cada nota pedida a facturas, en una consulta acotada por
    /// <c>ix_aplicaciones_nota_credito_compra_nota</c>. Las notas sin aplicaciones no figuran.</summary>
    public static async Task<IReadOnlyDictionary<int, decimal>> LeerAplicadoDeLasNotasAsync(
        IWaysDbContext db, IReadOnlyCollection<int> idsNotas, CancellationToken ct)
    {
        if (idsNotas.Count == 0)
        {
            return new Dictionary<int, decimal>();
        }

        return await db.AplicacionesNotaCreditoCompra
            .Where(a => idsNotas.Contains(a.IdNotaCredito))
            .GroupBy(a => a.IdNotaCredito)
            .Select(grupo => new { IdNota = grupo.Key, Total = grupo.Sum(a => a.Importe) })
            .ToDictionaryAsync(g => g.IdNota, g => g.Total, ct);
    }
}
