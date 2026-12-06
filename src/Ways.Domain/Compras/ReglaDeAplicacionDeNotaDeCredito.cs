using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>Una factura pedida y el importe que se le aplica de una nota de crédito.</summary>
public sealed record AplicacionDeNotaDeCreditoPedida(int IdComprobanteCompra, decimal Importe);

/// <summary>Parte del crédito de una nota de crédito ya confirmada que se consume al pagar una factura. Se usa en
/// <c>notasDeCredito</c> del pago de una compra: <c>idNotaDeCredito</c> elige la nota e <c>importe</c> es lo que se aplica.</summary>
public sealed record AplicacionDeNotaDeCreditoExistente(int IdNotaDeCredito, decimal Importe);

/// <summary>Un par nota-factura con lo que se le aplica, ya resuelto por quien lo pide.</summary>
public sealed record ParDeAplicacionDeNota(int IdNota, int IdFactura, decimal Importe);

/// <summary>
/// Reglas de las aplicaciones de notas de crédito de compra a facturas, puras: las mismas que los constraint triggers
/// diferidos de <c>aplicaciones_nota_credito_compra</c> y con códigos paralelos a los de las aplicaciones de pago, para
/// que el servicio rechace antes de escribir. Los triggers son el contrato; esto es la respuesta temprana, medida bajo los
/// locks de la nota y de las facturas.
/// </summary>
public static class ReglaDeAplicacionDeNotaDeCredito
{
    public const int MaximoPorPedido = 20;

    /// <summary>Lo que queda de una nota para aplicar: su total menos lo aplicado a facturas. Nunca negativo.</summary>
    public static decimal Disponible(decimal totalDeLaNota, decimal aplicado) => Math.Max(0m, totalDeLaNota - aplicado);

    /// <summary>dto-contract-honesty: de 1 a <see cref="MaximoPorPedido"/> entradas, sin nulos y sin facturas repetidas.
    /// Los importes se validan aparte (<see cref="ExigirImportesValidos"/>), después del 404 de cada factura.</summary>
    public static IReadOnlyList<AplicacionDeNotaDeCreditoPedida> ExigirPedidas(
        IReadOnlyList<AplicacionDeNotaDeCreditoPedida?>? pedidas)
    {
        if (pedidas is null || pedidas.Count == 0)
        {
            throw new ErrorDominio("aplicacion_sin_compras", "Indicá al menos una factura a la que aplicar.", 400);
        }

        if (pedidas.Count > MaximoPorPedido)
        {
            throw new ErrorDominio(
                "aplicacion_demasiadas_compras", $"Se pueden aplicar hasta {MaximoPorPedido} facturas por pedido.", 400);
        }

        if (pedidas.Any(p => p is null))
        {
            throw new ErrorDominio("aplicacion_sin_compras", "Cada aplicación tiene que indicar factura e importe.", 400);
        }

        if (pedidas.Select(p => p!.IdComprobanteCompra).Distinct().Count() != pedidas.Count)
        {
            throw new ErrorDominio("aplicacion_compra_repetida", "Una factura no puede figurar dos veces.", 400);
        }

        return pedidas!;
    }

    /// <summary>dto-contract-honesty para el pago de una factura: de 0 a <see cref="MaximoPorPedido"/> notas, sin nulos y sin
    /// notas repetidas. Los importes se validan aparte (<see cref="ExigirImportesValidos"/>), después del 404 de cada nota.</summary>
    public static IReadOnlyList<AplicacionDeNotaDeCreditoExistente> ExigirNotasPedidas(
        IReadOnlyList<AplicacionDeNotaDeCreditoExistente?>? pedidas)
    {
        if (pedidas is null || pedidas.Count == 0)
        {
            return [];
        }

        if (pedidas.Count > MaximoPorPedido)
        {
            throw new ErrorDominio(
                "aplicacion_demasiadas_notas", $"Se pueden aplicar hasta {MaximoPorPedido} notas de crédito por pedido.", 400);
        }

        if (pedidas.Any(p => p is null))
        {
            throw new ErrorDominio(
                "aplicacion_importe_invalido", "Cada nota de crédito a aplicar tiene que indicar nota e importe.", 400);
        }

        if (pedidas.Select(p => p!.IdNotaDeCredito).Distinct().Count() != pedidas.Count)
        {
            throw new ErrorDominio("aplicacion_nota_repetida", "Una nota de crédito no puede figurar dos veces.", 400);
        }

        return pedidas!;
    }

    /// <summary>Cada importe positivo y con hasta dos decimales.</summary>
    public static void ExigirImportesValidos(IEnumerable<decimal> importes)
    {
        foreach (var importe in importes)
        {
            if (importe <= 0m || decimal.Round(importe, 2) != importe)
            {
                throw new ErrorDominio(
                    "aplicacion_importe_invalido",
                    "El importe a aplicar tiene que ser positivo y con hasta dos decimales.", 400);
            }
        }
    }

    /// <summary>El comprobante que se aplica tiene que ser una nota de crédito (tipo de signo negativo) confirmada.</summary>
    public static void ExigirNota(EstadoCompra estado, short signoDelTipo)
    {
        if (!ReglaDeNotaDeCredito.EsNotaDeCredito(signoDelTipo))
        {
            throw new ErrorDominio(
                "compra_no_es_nota_de_credito", "La compra indicada no es una nota de crédito.", 400);
        }

        if (estado != EstadoCompra.Confirmada)
        {
            throw new ErrorDominio(
                "nota_de_credito_no_confirmada", "La nota de crédito tiene que estar confirmada para aplicarse.", 409);
        }
    }

    /// <summary>La compra a la que se aplica tiene que ser una factura (no otra nota de crédito) confirmada y del mismo
    /// proveedor que la nota. La empresa no es una condición, igual que en las aplicaciones de pago.</summary>
    public static void ExigirFactura(EstadoCompra estado, short signoDelTipo, int idProveedorDeLaFactura, int idProveedorDeLaNota)
    {
        if (ReglaDeNotaDeCredito.EsNotaDeCredito(signoDelTipo))
        {
            throw new ErrorDominio(
                "compra_es_nota_de_credito", "La compra es una nota de crédito: no admite pagos ni aplicaciones.", 400);
        }

        if (estado == EstadoCompra.Anulada)
        {
            throw new ErrorDominio("compra_anulada", "La compra ligada está anulada.", 409);
        }

        if (estado != EstadoCompra.Confirmada)
        {
            throw new ErrorDominio("compra_no_confirmada", "La compra ligada todavía no está confirmada.", 409);
        }

        if (idProveedorDeLaFactura != idProveedorDeLaNota)
        {
            throw new ErrorDominio(
                "compra_de_otro_proveedor", "La compra indicada es de otro proveedor que el de la nota de crédito.", 409);
        }
    }

    /// <summary>Los topes de un pedido: lo aplicado de cada nota no supera su disponible y lo aplicado a cada factura no
    /// supera su saldo pendiente (que ya cuenta pagos, redondeo y notas aplicadas antes).</summary>
    public static void ExigirTopes(
        IReadOnlyDictionary<int, decimal> disponiblePorNota, IReadOnlyDictionary<int, decimal> saldoPorFactura,
        IReadOnlyCollection<ParDeAplicacionDeNota> pares)
    {
        foreach (var grupo in pares.GroupBy(p => p.IdNota))
        {
            if (grupo.Sum(p => p.Importe) > disponiblePorNota[grupo.Key])
            {
                throw new ErrorDominio(
                    "aplicacion_excede_disponible", "El importe a aplicar supera lo disponible de la nota de crédito.", 409);
            }
        }

        foreach (var grupo in pares.GroupBy(p => p.IdFactura))
        {
            if (grupo.Sum(p => p.Importe) > saldoPorFactura[grupo.Key])
            {
                throw new ErrorDominio(
                    "aplicacion_excede_saldo", "El importe a aplicar supera el saldo pendiente de la compra.", 409);
            }
        }
    }
}
