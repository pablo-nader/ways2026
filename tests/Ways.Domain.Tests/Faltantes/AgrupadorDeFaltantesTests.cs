using Ways.Domain.Faltantes;

namespace Ways.Domain.Tests.Faltantes;

public class AgrupadorDeFaltantesTests
{
    private static readonly DateTimeOffset Base = new(2026, 12, 7, 12, 0, 0, TimeSpan.Zero);
    private static readonly ArticuloDeFaltante Yerba = new(5, "A-100", "Yerba Suave 1kg");

    private static RenglonDeFaltante Renglon(
        int id, string descripcion, ArticuloDeFaltante? articulo = null, int idEmpresa = 1, int minutos = 0,
        string? observacion = null, string? puntoDeVenta = "Caja 1", bool repuesto = false) =>
        new(id, idEmpresa, articulo, descripcion, observacion, Base.AddMinutes(minutos), puntoDeVenta, repuesto);

    [Fact]
    public void ElGrupoDeUnArticuloMuestraSuNombreYCodigoVigentesAunqueSeCargoConOtroNombre()
    {
        var grupo = Assert.Single(AgrupadorDeFaltantes.Agrupar(
        [
            Renglon(1, "Yerba nombre viejo", Yerba, minutos: 0, puntoDeVenta: "Caja 2"),
            Renglon(2, "Yerba Suave 1kg", Yerba, minutos: 10),
            Renglon(3, "Yerba Suave 1kg", Yerba, minutos: 5)
        ]));

        Assert.Equal(
            (1, (int?)5, "A-100", "Yerba Suave 1kg", 3),
            (grupo.IdEmpresa, grupo.IdArticulo, grupo.Codigo, grupo.Descripcion, grupo.Pedidos));
        Assert.Equal(Base.AddMinutes(10), grupo.UltimoPedido);
        Assert.Equal(["Caja 1", "Caja 2"], grupo.PuntosDeVenta);
        Assert.True(grupo.Pendiente);
    }

    [Fact]
    public void ElTextoLibreSeAgrupaPorTextoNormalizadoYMuestraElMasNuevo()
    {
        var grupo = Assert.Single(AgrupadorDeFaltantes.Agrupar(
        [
            Renglon(1, "azucar impalpable", minutos: 0),
            Renglon(2, "AZÚCAR  impalpable", minutos: 5)
        ]));

        Assert.Equal(
            ((int?)null, (string?)null, "AZÚCAR  impalpable", 2),
            (grupo.IdArticulo, grupo.Codigo, grupo.Descripcion, grupo.Pedidos));
    }

    [Fact]
    public void UnArticuloYUnTextoIgualQueSuNombreSonGruposDistintos()
    {
        var grupos = AgrupadorDeFaltantes.Agrupar([Renglon(1, "Yerba Suave 1kg", Yerba), Renglon(2, "Yerba Suave 1kg")]);

        Assert.Equal(2, grupos.Count);
    }

    [Fact]
    public void ElMismoArticuloEnDosEmpresasSonDosGrupos()
    {
        var grupos = AgrupadorDeFaltantes.Agrupar(
            [Renglon(1, "Yerba", Yerba, idEmpresa: 1), Renglon(2, "Yerba", Yerba, idEmpresa: 2, minutos: 1)]);

        Assert.Equal([2, 1], grupos.Select(g => g.IdEmpresa));
    }

    [Fact]
    public void LasObservacionesSonDistintasNoVaciasYDeLaMasNuevaALaMasVieja()
    {
        var grupo = Assert.Single(AgrupadorDeFaltantes.Agrupar(
        [
            Renglon(1, "x", minutos: 0, observacion: "vieja"),
            Renglon(2, "x", minutos: 1, observacion: "repetida"),
            Renglon(3, "x", minutos: 2),
            Renglon(4, "x", minutos: 3, observacion: ""),
            Renglon(5, "x", minutos: 4, observacion: "nueva"),
            Renglon(6, "x", minutos: 5, observacion: "repetida")
        ]));

        Assert.Equal(["repetida", "nueva", "vieja"], grupo.Observaciones);
    }

    [Theory]
    [InlineData(true, true, false)]
    [InlineData(true, false, true)]
    [InlineData(false, true, true)]
    public void ElGrupoEstaPendienteSiAlgunRenglonLoEsta(bool primeroRepuesto, bool segundoRepuesto, bool pendiente)
    {
        var grupo = Assert.Single(AgrupadorDeFaltantes.Agrupar(
            [Renglon(1, "x", repuesto: primeroRepuesto), Renglon(2, "x", repuesto: segundoRepuesto)]));

        Assert.Equal(pendiente, grupo.Pendiente);
    }

    [Fact]
    public void LosGruposSalenDelPedidoMasNuevoAlMasViejo()
    {
        var grupos = AgrupadorDeFaltantes.Agrupar([Renglon(1, "a", minutos: 0), Renglon(2, "b", minutos: 9)]);

        Assert.Equal(["b", "a"], grupos.Select(g => g.Descripcion));
    }

    [Theory]
    [InlineData("suave", true)]
    [InlineData("  YÉRBA  suave ", true)]
    [InlineData("a-10", true)]
    [InlineData("nombre viejo", false)]
    [InlineData("azucar", false)]
    [InlineData("", true)]
    [InlineData(null, true)]
    public void BuscarMiraLaDescripcionMostradaYElCodigoDelArticulo(string? buscar, bool coincide) =>
        Assert.Equal(coincide, AgrupadorDeFaltantes.Coincide(Renglon(1, "Yerba nombre viejo", Yerba), buscar));

    [Fact]
    public void BuscarEnTextoLibreIgnoraAcentos() =>
        Assert.True(AgrupadorDeFaltantes.Coincide(Renglon(1, "Azúcar rubia"), "azucar"));

    [Theory]
    [InlineData("panales")]
    [InlineData("pañales")]
    public void BuscarTomaLaEnieComoEne(string buscar) =>
        Assert.True(AgrupadorDeFaltantes.Coincide(Renglon(1, "Pañales talle M"), buscar));
}
