using Ways.Domain.Common;
using Ways.Domain.Composicion;

namespace Ways.Domain.Tests.Composicion;

public class ReglaDeConsumoTests
{
    private static decimal D(string valor) => decimal.Parse(valor, System.Globalization.CultureInfo.InvariantCulture);

    [Theory]
    [InlineData("0.100", "3", "0.3")]
    [InlineData("2", "-4", "8")]
    // 0,350 × 0,125 = 0,04375 y 0,5 × 0,001 = 0,0005: el redondeo bancario daría 0,044 y 0,000.
    [InlineData("0.350", "0.125", "0.044")]
    [InlineData("0.5", "0.001", "0.001")]
    public void ElConsumoEsLaCantidadDeLaRecetaPorLaDeLaLineaATresDecimales(string receta, string linea, string esperado) =>
        Assert.Equal(D(esperado), ReglaDeConsumo.DeLaLinea(D(receta), D(linea)));

    [Fact]
    public void UnConsumoQueNoEntraEnLaColumnaSeRechaza()
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDeConsumo.DeLaLinea(999_999_999m, 2m));

        Assert.Equal("consumo_fuera_de_rango", error.Codigo);
    }

    [Fact]
    public void DevolverEnVariasVecesReponeExactamenteLoConsumido()
    {
        // 1 sobre 3 unidades: 0,333… no es exacto en tres decimales.
        var primera = ReglaDeConsumo.AReponer(consumido: 1m, vendidas: 3m, devueltasAntes: 0m, devueltas: 1m, repuestoAntes: 0m);
        var segunda = ReglaDeConsumo.AReponer(1m, 3m, 1m, 1m, primera);
        var tercera = ReglaDeConsumo.AReponer(1m, 3m, 2m, 1m, primera + segunda);

        Assert.Equal((0.333m, 0.334m, 0.333m), (primera, segunda, tercera));
    }

    [Fact]
    public void DevolverTodoDeUnaVezReponeTodoLoConsumido() =>
        Assert.Equal(0.3m, ReglaDeConsumo.AReponer(0.3m, 3m, 0m, 3m, 0m));

    [Fact]
    public void NuncaReponeUnaCantidadNegativa() =>
        // Una nota anterior repuso de más respecto de la proporción vigente (otra se anuló en el medio).
        Assert.Equal(0m, ReglaDeConsumo.AReponer(1m, 3m, 0m, 1m, repuestoAntes: 0.667m));
}
