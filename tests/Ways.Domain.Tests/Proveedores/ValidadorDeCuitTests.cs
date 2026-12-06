using Ways.Domain.Proveedores;

namespace Ways.Domain.Tests.Proveedores;

public class ValidadorDeCuitTests
{
    [Theory]
    [InlineData("20123456786")]
    [InlineData("20-12345678-6")]
    [InlineData(" 30 71234567 1 ")]
    [InlineData("30712345689")]
    public void UnCuitConSuDigitoVerificadorEsValido(string texto) =>
        Assert.True(ValidadorDeCuit.EsValido(texto));

    [Theory]
    [InlineData("20000003000")]
    [InlineData("20000006009")]
    public void ElRestoOnceSeConvierteEnCeroYElRestoDiezEnNueve(string texto) =>
        Assert.True(ValidadorDeCuit.EsValido(texto));

    [Theory]
    [InlineData("20123456780")]
    [InlineData("20-12345678-9")]
    [InlineData("20000003001")]
    [InlineData("20000006000")]
    [InlineData("20000006008")]
    public void UnDigitoVerificadorQueNoCoincideEsInvalido(string texto) =>
        Assert.False(ValidadorDeCuit.EsValido(texto));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("2012345678")]
    [InlineData("201234567860")]
    [InlineData("20-12345678")]
    public void SinOnceDigitosNoEsValido(string? texto) =>
        Assert.False(ValidadorDeCuit.EsValido(texto));
}
