using Ways.Application.Articulos;
using Ways.Domain.Common;
using static Ways.Application.Articulos.DiferenciaDeCodigos;

namespace Ways.Application.Tests.Articulos;

public class DiferenciaDeCodigosTests
{
    [Fact]
    public void BarraAgregaLosNuevosDaDeBajaLosQueFaltanYConservaLosQueSiguen()
    {
        var plan = DeBarra(
            [new CodigoBarraVivo(1, "111"), new CodigoBarraVivo(2, "222"), new CodigoBarraVivo(3, "333")],
            ["333", "444", "111", "555"]);

        Assert.Equal(["444", "555"], plan.Agregar);
        Assert.Equal([2], plan.IdsADarDeBaja);
    }

    [Fact]
    public void BarraConUnaListaVaciaDaDeBajaTodosLosVivos()
    {
        var plan = DeBarra([new CodigoBarraVivo(5, "a"), new CodigoBarraVivo(4, "b")], []);

        Assert.Empty(plan.Agregar);
        Assert.Equal([4, 5], plan.IdsADarDeBaja);
    }

    [Fact]
    public void BarraDistingueMayusculas()
    {
        var plan = DeBarra([new CodigoBarraVivo(1, "abc")], ["ABC"]);

        Assert.Equal(["ABC"], plan.Agregar);
        Assert.Equal([1], plan.IdsADarDeBaja);
    }

    [Fact]
    public void BarraRepetidoEnLaListaEs400()
    {
        var error = Assert.Throws<ErrorDominio>(() => DeBarra([], ["777", "888", "777"]));

        Assert.Equal(("codigo_barra_repetido", 400), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void ProveedorConservaElParVivoYCambiaElCodigoDelQueSobraDelMismoProveedor()
    {
        var plan = DeProveedor(
            [new CodigoDeProveedorVivo(10, 1, "A"), new CodigoDeProveedorVivo(11, 2, "B")],
            [new CodigoDeProveedor(1, "A"), new CodigoDeProveedor(2, "B2")]);

        Assert.Empty(plan.Agregar);
        Assert.Equal([new CambioDeCodigo(11, "B2")], plan.Cambiar);
        Assert.Empty(plan.IdsADarDeBaja);
    }

    [Fact]
    public void ProveedorAgregaElDeUnProveedorNuevoYDaDeBajaElDeUnProveedorQueFalta()
    {
        var plan = DeProveedor(
            [new CodigoDeProveedorVivo(10, 1, "A"), new CodigoDeProveedorVivo(11, 2, "B")],
            [new CodigoDeProveedor(1, "A"), new CodigoDeProveedor(3, "C")]);

        Assert.Equal([new CodigoDeProveedor(3, "C")], plan.Agregar);
        Assert.Empty(plan.Cambiar);
        Assert.Equal([11], plan.IdsADarDeBaja);
    }

    [Fact]
    public void ProveedorEmparejaLosQueSobranPorIdAscendenteYAgregaElExcedente()
    {
        var plan = DeProveedor(
            [new CodigoDeProveedorVivo(21, 1, "Y"), new CodigoDeProveedorVivo(20, 1, "X")],
            [new CodigoDeProveedor(1, "N1"), new CodigoDeProveedor(1, "N2"), new CodigoDeProveedor(1, "N3")]);

        Assert.Equal([new CambioDeCodigo(20, "N1"), new CambioDeCodigo(21, "N2")], plan.Cambiar);
        Assert.Equal([new CodigoDeProveedor(1, "N3")], plan.Agregar);
        Assert.Empty(plan.IdsADarDeBaja);
    }

    [Fact]
    public void ProveedorConMenosDeseadosQueVivosDaDeBajaElSobrante()
    {
        var plan = DeProveedor(
            [new CodigoDeProveedorVivo(30, 1, "X"), new CodigoDeProveedorVivo(31, 1, "Y")],
            [new CodigoDeProveedor(1, "Z")]);

        Assert.Equal([new CambioDeCodigo(30, "Z")], plan.Cambiar);
        Assert.Empty(plan.Agregar);
        Assert.Equal([31], plan.IdsADarDeBaja);
    }

    [Fact]
    public void ProveedorRepetidoEnLaListaEs400()
    {
        var error = Assert.Throws<ErrorDominio>(() =>
            DeProveedor([], [new CodigoDeProveedor(1, "A"), new CodigoDeProveedor(1, "A")]));

        Assert.Equal(("codigo_proveedor_repetido", 400), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void ProveedorConElMismoCodigoEnDosProveedoresNoEsRepetido()
    {
        var plan = DeProveedor([], [new CodigoDeProveedor(1, "A"), new CodigoDeProveedor(2, "A")]);

        Assert.Equal([new CodigoDeProveedor(1, "A"), new CodigoDeProveedor(2, "A")], plan.Agregar);
    }
}
