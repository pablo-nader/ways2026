using Ways.Domain.Articulos;

namespace Ways.Domain.Compras;

/// <summary>
/// El costo estimado de una línea de orden de compra (por unidad, SIN IVA y antes del descuento de la línea) que sale del costo
/// del artículo. Es la misma regla con la que la web precarga el importe de una línea de un comprobante que discrimina IVA y
/// carga precios netos (<c>costoDeArticuloParaCompra</c>): el costo de lista por unidad si se puede usar, el costo nominal si
/// no; el impuesto interno va aparte y no entra en el importe. El descuento de la línea no se toca. Regla pura, sin base de datos.
/// </summary>
public static class CalculadorDeCostoEstimadoDeOrden
{
    /// <summary>Lo que del artículo alcanza para calcular el costo: su costo de lista y cómo se cargó, su costo nominal, el
    /// impuesto interno y el porcentaje de su alícuota de IVA (<c>null</c> si la alícuota ya no existe).</summary>
    public readonly record struct CostoDelArticulo(
        decimal? CostoLista,
        CostoListaPor CostoListaPor,
        bool CostoListaIncluyeIva,
        decimal? UnidadesPorBulto,
        decimal ImpuestoInterno,
        decimal? CostoNominal,
        decimal? PorcentajeIvaDelArticulo);

    /// <summary>El costo sin IVA para una línea cuya alícuota es <paramref name="porcentajeIvaDeLaLinea"/>, redondeado a 4
    /// decimales (mitad lejos de cero, la escala de <c>costo_unitario_estimado</c>). <c>null</c> si el artículo no tiene un
    /// costo utilizable (ni de lista ni nominal): la línea conserva el que tiene.</summary>
    public static decimal? SinIva(CostoDelArticulo articulo, decimal porcentajeIvaDeLaLinea)
    {
        var internoPorUnidad = ImpuestoInternoPorUnidad(articulo);
        var porBulto = articulo.CostoListaPor == CostoListaPor.Bulto;
        var utilizable = articulo.CostoLista is not null
            && (!porBulto || articulo.UnidadesPorBulto is > 0m)
            && (articulo.CostoListaIncluyeIva || articulo.PorcentajeIvaDelArticulo is not null);

        if (utilizable)
        {
            var lista = articulo.CostoLista!.Value;
            var porUnidad = porBulto ? Redondear(lista / articulo.UnidadesPorBulto!.Value, 6) : lista;

            if (articulo.CostoListaIncluyeIva)
            {
                return Neto(Math.Max(0m, Redondear(porUnidad - internoPorUnidad, 8)), porcentajeIvaDeLaLinea);
            }

            var porcentajeDelArticulo = articulo.PorcentajeIvaDelArticulo!.Value;
            return porcentajeDelArticulo == porcentajeIvaDeLaLinea
                ? Redondear(porUnidad, 4)
                : Redondear(Redondear(porUnidad * (100m + porcentajeDelArticulo), 6) / (100m + porcentajeIvaDeLaLinea), 4);
        }

        if (articulo.CostoNominal is { } nominal)
        {
            return Neto(Math.Max(0m, Redondear(nominal - internoPorUnidad, 8)), porcentajeIvaDeLaLinea);
        }

        return null;
    }

    private static decimal Neto(decimal conIva, decimal porcentajeIva) =>
        Redondear(Redondear(conIva * 100m, 6) / (100m + porcentajeIva), 4);

    private static decimal ImpuestoInternoPorUnidad(CostoDelArticulo articulo)
    {
        if (articulo.ImpuestoInterno <= 0m)
        {
            return 0m;
        }

        if (articulo.CostoListaPor != CostoListaPor.Bulto)
        {
            return articulo.ImpuestoInterno;
        }

        return articulo.UnidadesPorBulto is > 0m ? articulo.ImpuestoInterno / articulo.UnidadesPorBulto.Value : 0m;
    }

    private static decimal Redondear(decimal valor, int decimales) =>
        Math.Round(valor, decimales, MidpointRounding.AwayFromZero);
}
