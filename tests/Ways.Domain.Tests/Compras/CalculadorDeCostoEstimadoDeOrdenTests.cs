using Ways.Domain.Articulos;
using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

/// <summary>El costo estimado sin IVA que sale del costo del artículo, sin base de datos: costo de lista por unidad o por bulto, con
/// o sin IVA, alícuota de la línea distinta de la del artículo, impuesto interno y el costo nominal como respaldo.</summary>
public class CalculadorDeCostoEstimadoDeOrdenTests
{
    private static CalculadorDeCostoEstimadoDeOrden.CostoDelArticulo Articulo(
        decimal? lista = null, CostoListaPor por = CostoListaPor.Unidad, bool incluyeIva = true, decimal? unidadesPorBulto = null,
        decimal impuestoInterno = 0m, decimal? nominal = null, decimal? porcentajeDelArticulo = 21m) =>
        new(lista, por, incluyeIva, unidadesPorBulto, impuestoInterno, nominal, porcentajeDelArticulo);

    [Fact]
    public void UnCostoDeListaConIvaSeLlevaASinIvaConLaAlicuotaDeLaLinea()
    {
        Assert.Equal(100m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(lista: 121m), 21m));
        Assert.Equal(109.5023m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(lista: 121m), 10.5m));
    }

    [Fact]
    public void UnCostoDeListaSinIvaYConLaMismaAlicuotaSeToma_TalCual()
    {
        Assert.Equal(100m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(lista: 100m, incluyeIva: false), 21m));
    }

    [Fact]
    public void UnCostoDeListaSinIvaConOtraAlicuotaDeLaLineaSeConvierteConservandoElCostoConIva()
    {
        Assert.Equal(109.5023m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(lista: 100m, incluyeIva: false), 10.5m));
    }

    [Fact]
    public void UnCostoPorBultoSeDivideEntreLasUnidadesPorBulto()
    {
        var articulo = Articulo(lista: 1200m, por: CostoListaPor.Bulto, unidadesPorBulto: 12m);

        Assert.Equal(82.6446m, CalculadorDeCostoEstimadoDeOrden.SinIva(articulo, 21m));
    }

    [Fact]
    public void ElImpuestoInternoSeQuitaDelCostoConIvaYPorBultoSeReparteEntreLasUnidades()
    {
        Assert.Equal(91.7355m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(lista: 121m, impuestoInterno: 10m), 21m));

        var porBulto = Articulo(lista: 1210m, por: CostoListaPor.Bulto, unidadesPorBulto: 10m, impuestoInterno: 100m);
        Assert.Equal(91.7355m, CalculadorDeCostoEstimadoDeOrden.SinIva(porBulto, 21m));
    }

    [Fact]
    public void ElImpuestoInternoNuncaDejaElCostoNegativo()
    {
        Assert.Equal(0m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(nominal: 5m, impuestoInterno: 10m), 21m));
    }

    [Fact]
    public void SinCostoDeListaUtilizableSeUsaElNominal()
    {
        Assert.Equal(200m, CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(nominal: 242m), 21m));

        // Bulto sin unidades por bulto y lista sin IVA con la alícuota del artículo ya inexistente: no sirven.
        Assert.Equal(100m, CalculadorDeCostoEstimadoDeOrden.SinIva(
            Articulo(lista: 999m, por: CostoListaPor.Bulto, nominal: 121m), 21m));
        Assert.Equal(100m, CalculadorDeCostoEstimadoDeOrden.SinIva(
            Articulo(lista: 999m, incluyeIva: false, nominal: 121m, porcentajeDelArticulo: null), 21m));
    }

    [Fact]
    public void SinNingunCostoUtilizableNoHayCosto()
    {
        Assert.Null(CalculadorDeCostoEstimadoDeOrden.SinIva(Articulo(), 21m));
        Assert.Null(CalculadorDeCostoEstimadoDeOrden.SinIva(
            Articulo(lista: 999m, por: CostoListaPor.Bulto), 21m));
    }
}
