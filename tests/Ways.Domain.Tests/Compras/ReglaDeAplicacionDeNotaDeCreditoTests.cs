using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

public class ReglaDeAplicacionDeNotaDeCreditoTests
{
    private static ErrorDominio Rechazo(Action accion) => Assert.Throws<ErrorDominio>(accion);

    private static AplicacionDeNotaDeCreditoPedida Pedida(int idFactura, decimal importe = 10m) => new(idFactura, importe);

    [Theory]
    [InlineData(100, 0, 100)]
    [InlineData(100, 30.5, 69.5)]
    [InlineData(100, 100, 0)]
    [InlineData(100, 120, 0)]
    public void ElDisponibleEsElTotalMenosLoAplicadoYNuncaNegativo(double total, double aplicado, double esperado)
    {
        Assert.Equal((decimal)esperado, ReglaDeAplicacionDeNotaDeCredito.Disponible((decimal)total, (decimal)aplicado));
    }

    [Fact]
    public void UnPedidoValidoSeDevuelveTalCual()
    {
        var pedidas = new AplicacionDeNotaDeCreditoPedida?[] { Pedida(1), Pedida(2) };

        Assert.Equal([1, 2], ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas(pedidas).Select(p => p.IdComprobanteCompra));
    }

    [Fact]
    public void UnPedidoNuloOVacioEsSinCompras()
    {
        Assert.Equal("aplicacion_sin_compras", Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas(null)).Codigo);
        Assert.Equal("aplicacion_sin_compras", Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas([])).Codigo);
        Assert.Equal(
            "aplicacion_sin_compras", Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas([Pedida(1), null])).Codigo);
    }

    [Fact]
    public void ElMaximoPorPedidoEsVeinteYLaFacturaRepetidaEsRechazada()
    {
        var veinte = Enumerable.Range(1, 20).Select(i => (AplicacionDeNotaDeCreditoPedida?)Pedida(i)).ToList();
        var veintiuna = Enumerable.Range(1, 21).Select(i => (AplicacionDeNotaDeCreditoPedida?)Pedida(i)).ToList();

        Assert.Equal(20, ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas(veinte).Count);
        Assert.Equal("aplicacion_demasiadas_compras", Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas(veintiuna)).Codigo);
        Assert.Equal(
            "aplicacion_compra_repetida",
            Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirPedidas([Pedida(1), Pedida(1, 5m)])).Codigo);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("1.005")]
    public void UnImporteCeroNegativoOConTresDecimalesEsInvalido(string importe)
    {
        var valor = decimal.Parse(importe, System.Globalization.CultureInfo.InvariantCulture);

        var error = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirImportesValidos([10m, valor]));

        Assert.Equal(("aplicacion_importe_invalido", 400), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void UnImporteConDosDecimalesEsValido()
    {
        ReglaDeAplicacionDeNotaDeCredito.ExigirImportesValidos([0.01m, 1234.56m]);
    }

    [Fact]
    public void LasNotasDelPagoSonDeCeroAVeinteSinNulosNiRepetidas()
    {
        Assert.Empty(ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas(null));
        Assert.Empty(ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas([]));
        var validas = new AplicacionDeNotaDeCreditoExistente?[] { new(1, 5m), new(2, 6m) };
        Assert.Equal([1, 2], ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas(validas).Select(n => n.IdNotaDeCredito));

        var veintiuna = Enumerable.Range(1, 21).Select(i => (AplicacionDeNotaDeCreditoExistente?)new(i, 1m)).ToList();
        Assert.Equal("aplicacion_demasiadas_notas", Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas(veintiuna)).Codigo);
        Assert.Equal(
            "aplicacion_importe_invalido",
            Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas([new(1, 5m), null])).Codigo);
        Assert.Equal(
            "aplicacion_nota_repetida",
            Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirNotasPedidas([new(1, 5m), new(1, 6m)])).Codigo);
    }

    [Fact]
    public void SoloUnaNotaDeCreditoConfirmadaSeAplica()
    {
        ReglaDeAplicacionDeNotaDeCredito.ExigirNota(EstadoCompra.Confirmada, -1);

        var noEsNota = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirNota(EstadoCompra.Confirmada, 1));
        Assert.Equal(("compra_no_es_nota_de_credito", 400), (noEsNota.Codigo, noEsNota.EstadoHttp));
        foreach (var estado in new[] { EstadoCompra.Borrador, EstadoCompra.Anulada })
        {
            var noConfirmada = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirNota(estado, -1));
            Assert.Equal(("nota_de_credito_no_confirmada", 409), (noConfirmada.Codigo, noConfirmada.EstadoHttp));
        }
    }

    [Fact]
    public void SoloUnaFacturaConfirmadaDelMismoProveedorRecibeAplicaciones()
    {
        ReglaDeAplicacionDeNotaDeCredito.ExigirFactura(EstadoCompra.Confirmada, 1, 7, 7);

        var esNota = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirFactura(EstadoCompra.Confirmada, -1, 7, 7));
        Assert.Equal(("compra_es_nota_de_credito", 400), (esNota.Codigo, esNota.EstadoHttp));
        var anulada = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirFactura(EstadoCompra.Anulada, 1, 7, 7));
        Assert.Equal(("compra_anulada", 409), (anulada.Codigo, anulada.EstadoHttp));
        var borrador = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirFactura(EstadoCompra.Borrador, 1, 7, 7));
        Assert.Equal(("compra_no_confirmada", 409), (borrador.Codigo, borrador.EstadoHttp));
        var otroProveedor = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirFactura(EstadoCompra.Confirmada, 1, 8, 7));
        Assert.Equal(("compra_de_otro_proveedor", 409), (otroProveedor.Codigo, otroProveedor.EstadoHttp));
    }

    [Fact]
    public void LosTopesMidenCadaNotaContraSuDisponibleYCadaFacturaContraSuSaldo()
    {
        var disponible = new Dictionary<int, decimal> { [1] = 100m, [2] = 50m };
        var saldo = new Dictionary<int, decimal> { [10] = 80m, [11] = 70m };

        // Cada nota y cada factura justo en su tope: pasa.
        ReglaDeAplicacionDeNotaDeCredito.ExigirTopes(
            disponible, saldo, [new(1, 10, 80m), new(1, 11, 20m), new(2, 11, 50m)]);

        var notaExcedida = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirTopes(
            disponible, saldo, [new(1, 10, 60m), new(1, 11, 40.01m)]));
        Assert.Equal(("aplicacion_excede_disponible", 409), (notaExcedida.Codigo, notaExcedida.EstadoHttp));

        var facturaExcedida = Rechazo(() => ReglaDeAplicacionDeNotaDeCredito.ExigirTopes(
            disponible, saldo, [new(1, 11, 30m), new(2, 11, 40.01m)]));
        Assert.Equal(("aplicacion_excede_saldo", 409), (facturaExcedida.Codigo, facturaExcedida.EstadoHttp));
    }
}
