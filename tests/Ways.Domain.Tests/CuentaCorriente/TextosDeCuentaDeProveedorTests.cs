using Ways.Domain.CuentaCorriente;

namespace Ways.Domain.Tests.CuentaCorriente;

public class TextosDeCuentaDeProveedorTests
{
    [Theory]
    [InlineData("C-FA", "FC-A 0003-1")]
    [InlineData("C-FB", "FC-B 0003-1")]
    [InlineData("C-FC", "FC-C 0003-1")]
    [InlineData("C-NCA", "NC-A 0003-1")]
    [InlineData("C-NCB", "NC-B 0003-1")]
    [InlineData("C-NCC", "NC-C 0003-1")]
    [InlineData("C-RM", "Remito 0003-1")]
    [InlineData("C-ZZ", "C-ZZ 0003-1")]
    public void ElComprobanteSeRotulaConLaAbreviaturaDeSuTipoYSuNumero(string codigo, string esperado) =>
        Assert.Equal(esperado, TextosDeCuentaDeProveedor.Comprobante(codigo, "0003-1", 8));

    [Theory]
    [InlineData("C-FA", null, "FC-A #8")]
    [InlineData("C-FA", "  ", "FC-A #8")]
    [InlineData(null, "0003-1", "Compra #8")]
    public void SinNumeroSeUsaElIdYSinTipoVisibleLaCompra(string? codigo, string? numero, string esperado) =>
        Assert.Equal(esperado, TextosDeCuentaDeProveedor.Comprobante(codigo, numero, 8));

    [Fact]
    public void ElPagoSeRotulaConSuNumero() => Assert.Equal("Pago #4877", TextosDeCuentaDeProveedor.Pago(4877));

    [Fact]
    public void ElDetalleDeUnaCompraPrefiereLasObservacionesLuegoMercaderiaYLuegoLosConceptos()
    {
        Assert.Equal("Obs", TextosDeCuentaDeProveedor.DetalleDeCompra(" Obs ", true, ["Flete"]));
        Assert.Equal("Mercadería", TextosDeCuentaDeProveedor.DetalleDeCompra("  ", true, ["Flete"]));
        Assert.Equal("Flete, Alquiler", TextosDeCuentaDeProveedor.DetalleDeCompra(null, false, ["Flete", "Alquiler", "Flete"]));
        Assert.Null(TextosDeCuentaDeProveedor.DetalleDeCompra(null, false, []));
    }

    [Fact]
    public void ElDetalleDeUnPagoDiceLosMediosYAQueSeAplico() =>
        Assert.Equal(
            "Transferencia + Efectivo · aplicado a FC-A 1, FC-A 2",
            TextosDeCuentaDeProveedor.DetalleDePago(["Transferencia", "Efectivo", "Transferencia"], ["FC-A 1", "FC-A 2"], "Nota", "Concepto"));

    [Theory]
    [InlineData("Anticipo", "Concepto", "Efectivo · Anticipo")]
    [InlineData(null, "Concepto", "Efectivo · Concepto")]
    [InlineData(" ", " ", "Efectivo")]
    public void SinAplicacionesElDetalleDeUnPagoDiceSuTexto(string? detalle, string concepto, string esperado) =>
        Assert.Equal(esperado, TextosDeCuentaDeProveedor.DetalleDePago(["Efectivo"], [], detalle, concepto));
}
