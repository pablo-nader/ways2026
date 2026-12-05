using Ways.Domain.Pagos;

namespace Ways.Domain.Tests.Pagos;

public class ReglaDePagosAplicadosALaCompraTests
{
    [Theory]
    [InlineData(OrigenFondosPago.Tesoreria, OrigenAplicacionPago.PagoDeCompra, "Tesorería")]
    [InlineData(OrigenFondosPago.CajaTurno, OrigenAplicacionPago.PagoDeCompra, "Caja del turno")]
    [InlineData(OrigenFondosPago.Tesoreria, OrigenAplicacionPago.Migracion, "Tesorería")]
    [InlineData(OrigenFondosPago.CajaTurno, OrigenAplicacionPago.Migracion, "Caja del turno")]
    [InlineData(OrigenFondosPago.Tesoreria, OrigenAplicacionPago.Aplicacion, "Pago a cuenta")]
    [InlineData(OrigenFondosPago.CajaTurno, OrigenAplicacionPago.Aplicacion, "Pago a cuenta")]
    public void ElOrigenSaleDeLaAplicacionYDeDondeSalioElPago(
        OrigenFondosPago fondos, OrigenAplicacionPago aplicacion, string esperado) =>
        Assert.Equal(esperado, ReglaDePagosAplicadosALaCompra.OrigenDelPago(fondos, aplicacion));

    [Fact]
    public void ElPagoCuentaParaElLibroEnSuFechaOEnElCierreDeSuTurnoSiEsAnterior()
    {
        var fecha = new DateTimeOffset(2026, 12, 5, 12, 0, 0, TimeSpan.Zero);
        var anterior = fecha.AddHours(-3);
        var posterior = fecha.AddHours(3);

        Assert.Equal(fecha, ReglaDePagosAplicadosALaCompra.FechaQueCuentaParaElLibro(fecha, null));
        Assert.Equal(anterior, ReglaDePagosAplicadosALaCompra.FechaQueCuentaParaElLibro(fecha, anterior));
        Assert.Equal(fecha, ReglaDePagosAplicadosALaCompra.FechaQueCuentaParaElLibro(fecha, posterior));
    }

    [Fact]
    public void ElExcesoSeTomaDelUltimoPagoYPasaAlAnteriorSiNoAlcanza()
    {
        var pedidas = new List<(int IdPago, decimal Importe)> { (1, 600m), (2, 700m) };

        var cedido = ReglaDePagosAplicadosALaCompra.RepartirExceso(pedidas, 300m);
        Assert.Equal(new Dictionary<int, decimal> { [2] = 300m }, cedido);

        var cedidoDeLosDos = ReglaDePagosAplicadosALaCompra.RepartirExceso(pedidas, 800m);
        Assert.Equal(new Dictionary<int, decimal> { [2] = 700m, [1] = 100m }, cedidoDeLosDos);
    }

    [Fact]
    public void SinExcesoNoSeCedeNada() =>
        Assert.Empty(ReglaDePagosAplicadosALaCompra.RepartirExceso([(1, 500m)], 0m));
}
