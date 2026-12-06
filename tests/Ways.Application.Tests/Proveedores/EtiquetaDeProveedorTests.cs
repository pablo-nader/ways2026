using Ways.Application.Proveedores;

namespace Ways.Application.Tests.Proveedores;

public class EtiquetaDeProveedorTests
{
    [Theory]
    [InlineData("Distribuidora Norte SA", null, "Distribuidora Norte SA")]
    [InlineData("Distribuidora Norte SA", "", "Distribuidora Norte SA")]
    [InlineData("Distribuidora Norte SA", "   ", "Distribuidora Norte SA")]
    [InlineData("Distribuidora Norte SA", "  El Norte ", "El Norte")]
    public void LaEtiquetaEsLaFantasiaRecortadaOLaRazonSocial(string razon, string? fantasia, string esperada) =>
        Assert.Equal(esperada, EtiquetaDeProveedor.De(razon, fantasia));

    [Fact]
    public void ElOrdenNoDistingueMayusculasNiAcentos()
    {
        string[] etiquetas = ["árbol", "Zeta", "Alfa", "beta", "Ángel"];

        var ordenadas = etiquetas
            .Select((e, i) => (Etiqueta: e, Id: i))
            .OrderBy(x => x, Comparer<(string Etiqueta, int Id)>.Create(
                (a, b) => EtiquetaDeProveedor.Comparar(a.Etiqueta, a.Id, b.Etiqueta, b.Id)))
            .Select(x => x.Etiqueta);

        Assert.Equal(["Alfa", "Ángel", "árbol", "beta", "Zeta"], ordenadas);
    }

    [Fact]
    public void LaEnieEsUnaLetraPropiaEntreLaNYLaO()
    {
        string[] etiquetas = ["Oso", "Ñandú", "Nube", "Nzo"];

        var ordenadas = etiquetas
            .Select((e, i) => (Etiqueta: e, Id: i))
            .OrderBy(x => x, Comparer<(string Etiqueta, int Id)>.Create(
                (a, b) => EtiquetaDeProveedor.Comparar(a.Etiqueta, a.Id, b.Etiqueta, b.Id)))
            .Select(x => x.Etiqueta);

        Assert.Equal(["Nube", "Nzo", "Ñandú", "Oso"], ordenadas);
    }

    [Fact]
    public void LaEnieDescompuestaSeOrdenaComoLaPrecompuesta()
    {
        string[] etiquetas = ["Oso", "Ñandú", "Nube", "Nzo", "ñata"];

        var ordenadas = etiquetas
            .OrderBy(EtiquetaDeProveedor.ClaveDeOrden, StringComparer.Ordinal)
            .ToList();

        Assert.Equal(["Nube", "Nzo", "Ñandú", "ñata", "Oso"], ordenadas);
        Assert.Equal(
            EtiquetaDeProveedor.ClaveDeOrden("Ñandú"), EtiquetaDeProveedor.ClaveDeOrden("Ñandú"));
    }

    [Fact]
    public void ConLaMismaEtiquetaDesempataPorId()
    {
        Assert.True(EtiquetaDeProveedor.Comparar("Alfa", 1, "alfa", 2) != 0);
        Assert.True(EtiquetaDeProveedor.Comparar("Alfa", 1, "Alfa", 2) < 0);
        Assert.True(EtiquetaDeProveedor.Comparar("Alfa", 5, "Alfa", 2) > 0);
    }
}
