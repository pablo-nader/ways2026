using Ways.Application.Articulos;
using Ways.Domain.Common;

namespace Ways.Application.Tests.Articulos;

/// <summary>Contrato del orden de <c>GET /api/articulos/grilla</c>: lista cerrada, nunca
/// aceptar-y-ignorar. La parte de SQL se prueba contra Postgres en <c>ArticulosGrillaOrdenEndpointTests</c>.</summary>
public class ArticulosOrdenDeGrillaTests
{
    [Theory]
    [InlineData("codigo", ColumnaDeOrdenDeGrilla.Codigo)]
    [InlineData("nombre", ColumnaDeOrdenDeGrilla.Nombre)]
    [InlineData("costo", ColumnaDeOrdenDeGrilla.Costo)]
    [InlineData("precio", ColumnaDeOrdenDeGrilla.Precio)]
    [InlineData("proveedor", ColumnaDeOrdenDeGrilla.Proveedor)]
    [InlineData("familia", ColumnaDeOrdenDeGrilla.Familia)]
    [InlineData("stock", ColumnaDeOrdenDeGrilla.Stock)]
    [InlineData("disponibilidad", ColumnaDeOrdenDeGrilla.Disponibilidad)]
    [InlineData("estado", ColumnaDeOrdenDeGrilla.Estado)]
    public void CadaColumnaDeLaGrillaTieneSuClave(string clave, ColumnaDeOrdenDeGrilla esperada)
    {
        var orden = OrdenDeGrillaDeArticulos.Interpretar(clave, null, puedeVerCostos: true);

        Assert.Equal(new OrdenDeGrillaDeArticulos(esperada, false), orden);
    }

    [Fact]
    public void SinOrdenNiDireccionNoHayOrdenPedido()
    {
        Assert.Null(OrdenDeGrillaDeArticulos.Interpretar(null, null, puedeVerCostos: true));
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("ascendente", false)]
    [InlineData("descendente", true)]
    public void LaDireccionOmitidaEsAscendente(string? direccion, bool descendente)
    {
        var orden = OrdenDeGrillaDeArticulos.Interpretar("nombre", direccion, puedeVerCostos: true);

        Assert.Equal(descendente, orden!.Value.Descendente);
    }

    [Theory]
    [InlineData("acciones")]
    [InlineData("Nombre")]
    [InlineData("")]
    [InlineData("nombre; drop table articulos")]
    public void UnaClaveDesconocidaSeRechazaConCuatrocientos(string clave)
    {
        var error = Assert.Throws<ErrorDominio>(() => OrdenDeGrillaDeArticulos.Interpretar(clave, null, puedeVerCostos: true));

        Assert.Equal("orden_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Theory]
    [InlineData("asc")]
    [InlineData("Descendente")]
    [InlineData("")]
    public void UnaDireccionDesconocidaSeRechaza(string direccion)
    {
        var error = Assert.Throws<ErrorDominio>(() => OrdenDeGrillaDeArticulos.Interpretar("nombre", direccion, puedeVerCostos: true));

        Assert.Equal("direccion_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void UnaDireccionSinOrdenSeRechaza()
    {
        var error = Assert.Throws<ErrorDominio>(() => OrdenDeGrillaDeArticulos.Interpretar(null, "descendente", puedeVerCostos: true));

        Assert.Equal("direccion_sin_orden", error.Codigo);
    }

    [Fact]
    public void QuienNoVeCostosNoPuedeOrdenarPorCosto()
    {
        var error = Assert.Throws<ErrorDominio>(() => OrdenDeGrillaDeArticulos.Interpretar("costo", "ascendente", puedeVerCostos: false));

        Assert.Equal("orden_no_permitido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void QuienNoVeCostosSiPuedeOrdenarPorLasDemasColumnas()
    {
        foreach (var clave in new[] { "codigo", "nombre", "precio", "proveedor", "familia", "stock", "disponibilidad", "estado" })
        {
            Assert.NotNull(OrdenDeGrillaDeArticulos.Interpretar(clave, null, puedeVerCostos: false));
        }
    }

    [Fact]
    public void ElMensajeDeUnaClaveInvalidaListaFamiliaYStock()
    {
        var error = Assert.Throws<ErrorDominio>(() => OrdenDeGrillaDeArticulos.Interpretar("acciones", null, puedeVerCostos: true));

        Assert.Contains("familia", error.Message);
        Assert.Contains("stock", error.Message);
    }

    [Theory]
    [InlineData("con")]
    [InlineData("sin")]
    [InlineData("negativo")]
    [InlineData(null)]
    public void ElFiltroDeStockAceptaSoloLosTresValores(string? stock)
    {
        var filtros = FiltrosDeGrilla.Armar(null, null, null, false, null, null, false, stock);

        Assert.Equal(stock is null, filtros.Stock is null);
    }

    [Theory]
    [InlineData("todos")]
    [InlineData("Con")]
    [InlineData("")]
    public void UnFiltroDeStockDesconocidoSeRechaza(string stock)
    {
        var error = Assert.Throws<ErrorDominio>(() => FiltrosDeGrilla.Armar(null, null, null, false, null, null, false, stock));

        Assert.Equal("filtro_stock_invalido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void IdFamiliaYSinFamiliaJuntosSeRechazan()
    {
        var error = Assert.Throws<ErrorDominio>(() => FiltrosDeGrilla.Armar(null, null, null, false, null, 3, true, null));

        Assert.Equal("filtro_familia_ambiguo", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }
}
