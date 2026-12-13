using Ways.Domain.Articulos;

namespace Ways.Domain.Tests.Articulos;

public class NombreDeArticuloTests
{
    [Theory]
    [InlineData("Coca-Cola", null, null, "Lata", "354", "ml", "Coca-Cola Lata 354ml")]
    [InlineData(null, "Coca-Cola", null, null, "1.5", "L", "Coca-Cola 1,5L")]
    [InlineData("Shampoo", "Sedal", "Ceramidas", "Doypack", "300", "ml", "Shampoo Sedal Ceramidas Doypack 300ml")]
    [InlineData("Gaseosa", null, null, null, "2.250", "L", "Gaseosa 2,25L")]
    [InlineData("Huevos", null, null, null, "12", "un", "Huevos x12")]
    [InlineData("Huevos", null, null, null, "12", "UN", "Huevos x12")]
    [InlineData("Arroz", null, null, null, "1000", "g", "Arroz 1000g")]
    [InlineData("Arroz", null, null, null, "10.000", "kg", "Arroz 10kg")]
    public void ComponeElNombreEnElOrdenFijo(
        string? producto, string? marca, string? variante, string? presentacion, string tamano, string unidad,
        string esperado)
    {
        var valor = decimal.Parse(tamano, System.Globalization.CultureInfo.InvariantCulture);

        Assert.Equal(esperado, NombreDeArticulo.Componer(producto, marca, variante, presentacion, valor, unidad));
    }

    [Fact]
    public void UnaUnidadSinTamanoSeOmite() =>
        Assert.Equal("Leche Sachet", NombreDeArticulo.Componer("Leche", null, null, "Sachet", null, "ml"));

    [Fact]
    public void UnTamanoCeroSeOmiteConSuUnidad() =>
        Assert.Equal("Leche", NombreDeArticulo.Componer("Leche", null, null, null, 0m, "ml"));

    [Fact]
    public void UnTamanoSinUnidadQuedaComoNumeroSolo() =>
        Assert.Equal("Leche 1,5", NombreDeArticulo.Componer("Leche", null, null, null, 1.5m, null));

    [Fact]
    public void RecortaCadaParteYOmiteLasVacias() =>
        Assert.Equal(
            "Yerba Suave 500g",
            NombreDeArticulo.Componer("  Yerba ", "   ", " Suave", "", 500m, " g "));

    [Fact]
    public void SinNingunaParteElNombreQuedaVacio() =>
        Assert.Equal(string.Empty, NombreDeArticulo.Componer(null, "", " ", null, null, "ml"));
}
