using Ways.Domain.Common;
using Ways.Domain.Ofertas;

namespace Ways.Domain.Tests.Ofertas;

/// <summary><see cref="ResolvedorDeOfertas.SobreListaDerivada"/>: lo resuelto contra el precio de la lista base se lleva a la
/// lista derivada. Pancho a 3000 en la base con "2 x 5000" (2500 la unidad), lista derivada a -10 %.</summary>
public class SobreListaDerivadaTests
{
    private static PrecioConOfertas DosPorCincoMil() =>
        new(3000m, 2500m, 500m, [new OfertaAplicada(1, "2 x 5000", 500m)]);

    [Fact]
    public void LaOfertaResueltaSobreLaBaseSeLlevaALaListaDerivadaConSuPorcentaje()
    {
        var resultado = ResolvedorDeOfertas.SobreListaDerivada(DosPorCincoMil(), -10m);

        Assert.Equal((2700m, 2250m, 450m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
        Assert.Equal(450m, Assert.Single(resultado.Aplicadas).DescuentoUnitario);
    }

    [Fact]
    public void SinOfertasDaElPrecioDerivadoDeSiempre()
    {
        var resultado = ResolvedorDeOfertas.SobreListaDerivada(new PrecioConOfertas(3000m, 3000m, 0m, []), -10m);

        Assert.Equal((2700m, 2700m, 0m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
        Assert.Empty(resultado.Aplicadas);
    }

    [Fact]
    public void UnRecargoSubeElPrecioDeListaElFinalYElDescuentoDeLaOferta()
    {
        var resultado = ResolvedorDeOfertas.SobreListaDerivada(DosPorCincoMil(), 10m);

        Assert.Equal((3300m, 2750m, 550m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
        Assert.Equal(550m, Assert.Single(resultado.Aplicadas).DescuentoUnitario);
    }

    [Fact]
    public void ElRedondeoEsElDeLaListaDerivadaDeSiempreYElDescuentoNuncaSuperaAlPrecioDeLista()
    {
        // 1001 × 0,95 = 950,95 y 600,5 × 0,95 = 570,475 → 570,48 (lejos de cero).
        var resultado = ResolvedorDeOfertas.SobreListaDerivada(
            new PrecioConOfertas(1001m, 600.5m, 400.5m, [new OfertaAplicada(1, "oferta", 400.5m, MultiploDe: 2m)]), -5m);

        Assert.Equal((950.95m, 570.48m, 380.47m), (resultado.PrecioOriginal, resultado.PrecioFinal, resultado.DescuentoUnitario));
        var aplicada = Assert.Single(resultado.Aplicadas);
        Assert.Equal((380.48m, 2m), (aplicada.DescuentoUnitario, aplicada.MultiploDe));
    }

    [Fact]
    public void UnPorcentajeQueDejaElPrecioNegativoSigueSiendoPrecioDerivadoInvalido()
    {
        var error = Assert.Throws<ErrorDominio>(() => ResolvedorDeOfertas.SobreListaDerivada(DosPorCincoMil(), -150m));

        Assert.Equal("precio_derivado_invalido", error.Codigo);
    }
}
