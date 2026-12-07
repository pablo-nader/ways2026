using Ways.Domain.Common;
using Ways.Domain.Ventas;

namespace Ways.Domain.Tests.Ventas;

/// <summary>Piso de venta: costo nominal más el margen mínimo configurable. Puro, sin base de datos.</summary>
public class PisoDeCostoTests
{
    [Theory]
    [InlineData(2500, 10, 2750)]
    [InlineData(1000.05, 10, 1100.06)]
    [InlineData(333.33, 10, 366.66)]
    [InlineData(100, 0, 100)]
    public void ElPrecioMinimoUnitarioEsElCostoPorUnoMasElMargenConDosDecimales(double costo, double margen, double esperado)
    {
        Assert.Equal((decimal)esperado, ReglaDePisoDeCosto.PrecioMinimoUnitario((decimal)costo, (decimal)margen));
    }

    [Fact]
    public void SinCostoPositivoNoHayPiso()
    {
        Assert.Null(ReglaDePisoDeCosto.PrecioMinimoUnitario(null, 10m));
        Assert.Null(ReglaDePisoDeCosto.PrecioMinimoUnitario(0m, 10m));
        Assert.Null(ReglaDePisoDeCosto.PrecioMinimoUnitario(-5m, 10m));
    }

    [Fact]
    public void ElPisoDeLaLineaSeRedondeaHaciaArribaAlPesoEntero()
    {
        // 3 × 2750,50 = 8251,50: el techo evita quedar por debajo del piso.
        Assert.Equal(8252m, ReglaDePisoDeCosto.TotalMinimoDeLinea(3m, 2750.50m));
        Assert.Equal(688m, ReglaDePisoDeCosto.TotalMinimoDeLinea(0.250m, 2750m));
        Assert.Equal(2750m, ReglaDePisoDeCosto.TotalMinimoDeLinea(1m, 2750m));
        // 3 × 2750,10 = 8250,30: redondear al más cercano daría 8250, por debajo del piso.
        Assert.Equal(8251m, ReglaDePisoDeCosto.TotalMinimoDeLinea(3m, 2750.10m));
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(0)]
    public void UnaCantidadNoPositivaNoTienePiso(double cantidad)
    {
        Assert.Null(ReglaDePisoDeCosto.TotalMinimoDeLinea((decimal)cantidad, 2750m));
    }

    [Fact]
    public void SinPrecioMinimoNoHayPisoDeLinea()
    {
        Assert.Null(ReglaDePisoDeCosto.TotalMinimoDeLinea(2m, null));
    }

    [Theory]
    [InlineData(-0.01)]
    [InlineData(-10)]
    [InlineData(1000.01)]
    [InlineData(1e12)]
    public void UnMargenNegativoSeRechaza(double margen)
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDePisoDeCosto.ValidarMargen((decimal)margen));

        Assert.Equal("margen_minimo_invalido", error.Codigo);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(10)]
    [InlineData(250.5)]
    [InlineData(1000)]
    public void UnMargenNoNegativoSeAcepta(double margen)
    {
        ReglaDePisoDeCosto.ValidarMargen((decimal)margen);
    }

    [Fact]
    public void LaListaDerivadaMuyBajaCobraElPiso()
    {
        // Pancho: costo 2500, margen 10 % => piso 2750; lista derivada -99 % sobre 3000 => 30.
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(1m, 30m, 0m, PrecioMinimoUnitario: 2750m)]);

        var item = resultado.Items[0];
        Assert.Equal(2750m, item.Total);
        Assert.Equal(2720m, item.AjustePorPiso);
        Assert.Equal(2750m, resultado.Total);
        Assert.Equal(2720m, resultado.AjustePorPisoTotal);
    }

    [Fact]
    public void LaOfertaYElAjusteManualQueBajanPorDebajoDelPisoSeLevantan()
    {
        // 2 × 3000 con oferta de 1500 por unidad (neto 3000) y -50 % manual: queda en 1500, el piso es 2 × 2750.
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(2m, 3000m, 1500m, -50m, PrecioMinimoUnitario: 2750m)]);

        var item = resultado.Items[0];
        Assert.Equal(-1500m, item.AjusteManual);
        Assert.Equal(5500m, item.Total);
        Assert.Equal(4000m, item.AjustePorPiso);
    }

    [Fact]
    public void ElPisoSeAplicaDespuesDelComboQueDejaLaLineaPorDebajo()
    {
        // 2 unidades a 3000 consumidas por un combo que las cobra 100: el piso (2 × 2750) manda.
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(2m, 3000m, 0m, null, 2m, 5900m, PrecioMinimoUnitario: 2750m)]);

        Assert.Equal(5500m, resultado.Items[0].Total);
        Assert.Equal(5400m, resultado.Items[0].AjustePorPiso);
    }

    [Fact]
    public void UnaLineaPorEncimaDelPisoNoCambia()
    {
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(1m, 3000m, 0m, PrecioMinimoUnitario: 2750m)]);

        Assert.Equal(3000m, resultado.Items[0].Total);
        Assert.Equal(0m, resultado.Items[0].AjustePorPiso);
        Assert.Equal(0m, resultado.AjustePorPisoTotal);
    }

    [Fact]
    public void ConUnPisoDeLineaFraccionarioElPesoSiguienteEsElMinimo()
    {
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(3m, 10m, 0m, PrecioMinimoUnitario: 2750.50m)]);

        Assert.Equal(8252m, resultado.Items[0].Total);
        Assert.Equal(8222m, resultado.Items[0].AjustePorPiso);
    }

    [Fact]
    public void SinPrecioMinimoElCalculoEsElDeSiempre()
    {
        var resultado = CalculadorDeTotales.Calcular([new LineaParaCalcular(1m, 30m, 0m)]);

        Assert.Equal(30m, resultado.Items[0].Total);
        Assert.Equal(0m, resultado.Items[0].AjustePorPiso);
    }

    [Fact]
    public void UnaCantidadNegativaNoLlevaPiso()
    {
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(-1m, 30m, 0m, PrecioMinimoUnitario: 2750m)]);

        Assert.Equal(-30m, resultado.Items[0].Total);
        Assert.Equal(0m, resultado.Items[0].AjustePorPiso);
    }

    [Fact]
    public void ElPisoCobradoPorElDispositivoSeGrabaTalCualSinRecalcular()
    {
        var resultado = CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(1m, 30m, 0m, AjustePorPisoCobrado: 2700m, PrecioMinimoUnitario: 9999m)]);

        Assert.Equal(2700m, resultado.Items[0].AjustePorPiso);
        Assert.Equal(2730m, resultado.Items[0].Total);
    }

    [Fact]
    public void ElTotalDelDocumentoSumaElPisoDeVariasLineas()
    {
        var resultado = CalculadorDeTotales.Calcular(
        [
            new LineaParaCalcular(1m, 30m, 0m, PrecioMinimoUnitario: 2750m),
            new LineaParaCalcular(1m, 500m, 0m)
        ]);

        Assert.Equal(3250m, resultado.Total);
        Assert.Equal(2720m, resultado.AjustePorPisoTotal);
        Assert.Equal(530m, resultado.Subtotal);
    }
}
