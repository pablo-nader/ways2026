using Ways.Application.Compras;

namespace Ways.Application.Tests.Compras;

public class ProyeccionDeOrdenDePosTests
{
    [Fact]
    public void ElCostoFinalEsElTotalConIvaSobreLasUnidadesADosDecimales()
    {
        var linea = ProyeccionDeOrdenDePos.Proyectar("Gaseosa", "G-1", 4m, 8m, 32m, 3872.00m);

        Assert.Equal(121.00m, linea.CostoFinal);
        Assert.Equal(3872.00m, linea.Subtotal);
    }

    [Fact]
    public void ElCostoFinalRedondeaElMedioCentavoHaciaArriba()
    {
        var linea = ProyeccionDeOrdenDePos.Proyectar("Agua", null, null, null, 8m, 1.00m);

        Assert.Equal(0.13m, linea.CostoFinal);
    }

    [Fact]
    public void UnaLineaSinCotizarNoTieneImportes()
    {
        var linea = ProyeccionDeOrdenDePos.Proyectar("Sin cotizar", null, null, null, 2m, null);

        Assert.Null(linea.CostoFinal);
        Assert.Null(linea.Subtotal);
        Assert.Equal(2m, linea.Unidades);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(4, null)]
    [InlineData(null, 8)]
    [InlineData(0, 8)]
    public void SinBultosCompletosLaLineaEsPorUnidadesSueltas(int? bultos, int? porBulto)
    {
        var linea = ProyeccionDeOrdenDePos.Proyectar("Suelto", null, bultos, porBulto, 5m, 10m);

        Assert.Null(linea.Bultos);
        Assert.Null(linea.UnidadesPorBulto);
    }

    [Fact]
    public void ConBultosCompletosLosConserva()
    {
        var linea = ProyeccionDeOrdenDePos.Proyectar("Pack", null, 4m, 8m, 32m, 10m);

        Assert.Equal(4m, linea.Bultos);
        Assert.Equal(8m, linea.UnidadesPorBulto);
    }
}
