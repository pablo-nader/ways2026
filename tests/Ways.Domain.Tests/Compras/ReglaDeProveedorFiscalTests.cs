using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

public class ReglaDeProveedorFiscalTests
{
    [Theory]
    [InlineData("Proveedor SA", "30-12345678-9")]
    [InlineData("Proveedor SA", "30123456789")]
    [InlineData("Proveedor SA", " 30 12345678 9 ")]
    public void UnComprobanteFiscalConRazonSocialYCuitValidoPasa(string razonSocial, string cuit) =>
        ReglaDeProveedorFiscal.Exigir(registraLibroIva: true, razonSocial, cuit);

    [Theory]
    [InlineData(null, null)]
    [InlineData("", "")]
    [InlineData("Proveedor SA", null)]
    [InlineData("Proveedor SA", "  ")]
    [InlineData("  ", "30-12345678-9")]
    public void UnRemitoNoExigeNingunDatoFiscal(string? razonSocial, string? cuit) =>
        ReglaDeProveedorFiscal.Exigir(registraLibroIva: false, razonSocial, cuit);

    [Fact]
    public void SinCuitEsConflictoYNombraElCuit()
    {
        var error = Assert.Throws<ErrorDominio>(() =>
            ReglaDeProveedorFiscal.Exigir(registraLibroIva: true, "Proveedor SA", null));

        Assert.Equal("proveedor_sin_datos_fiscales", error.Codigo);
        Assert.Equal(409, error.EstadoHttp);
        Assert.Contains("el CUIT", error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("razón social", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void SinRazonSocialNombraLaRazonSocial()
    {
        var error = Assert.Throws<ErrorDominio>(() =>
            ReglaDeProveedorFiscal.Exigir(registraLibroIva: true, " ", "30-12345678-9"));

        Assert.Equal("proveedor_sin_datos_fiscales", error.Codigo);
        Assert.Contains("la razón social", error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("CUIT", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void SinNingunoDeLosDosNombraAmbos()
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDeProveedorFiscal.Exigir(registraLibroIva: true, "", ""));

        Assert.Contains("la razón social y el CUIT", error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("123")]
    [InlineData("30-1234567-9")]
    [InlineData("ABC-12345678-9")]
    public void UnCuitQueNoTieneOnceDigitosEsInvalido(string cuit)
    {
        var error = Assert.Throws<ErrorDominio>(() =>
            ReglaDeProveedorFiscal.Exigir(registraLibroIva: true, "Proveedor SA", cuit));

        Assert.Equal("proveedor_sin_datos_fiscales", error.Codigo);
        Assert.Contains("CUIT válido", error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("Proveedor SA", "30-12345678-9", true)]
    [InlineData("Proveedor SA", null, false)]
    [InlineData("Proveedor SA", "123", false)]
    [InlineData("  ", "30-12345678-9", false)]
    public void CumpleDiceLoMismoQueExigirSinLanzar(string? razonSocial, string? cuit, bool esperado)
    {
        Assert.Equal(esperado, ReglaDeProveedorFiscal.Cumple(razonSocial, cuit));

        var lanza = Record.Exception(() => ReglaDeProveedorFiscal.Exigir(registraLibroIva: true, razonSocial, cuit)) is not null;
        Assert.Equal(!esperado, lanza);
    }
}
