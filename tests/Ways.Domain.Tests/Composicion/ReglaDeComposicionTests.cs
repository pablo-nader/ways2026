using Ways.Domain.Articulos;
using Ways.Domain.Common;
using Ways.Domain.Composicion;

namespace Ways.Domain.Tests.Composicion;

public class ReglaDeComposicionTests
{
    private static ComponenteDeReceta Componente(
        int id = 2, UnidadVenta unidad = UnidadVenta.Unidad, bool esProducto = true, bool esCompuesto = false,
        decimal cantidad = 1m) =>
        new(id, unidad, esProducto, esCompuesto, cantidad);

    private static ErrorDominio Rechazo(
        IReadOnlyList<ComponenteDeReceta> componentes, IReadOnlyList<ConceptoDeReceta>? conceptos = null,
        bool compuestoEsComponenteDeOtro = false, UnidadVenta unidadDelCompuesto = UnidadVenta.Unidad) =>
        Assert.Throws<ErrorDominio>(() => ReglaDeComposicion.ValidarReceta(
            1, unidadDelCompuesto, compuestoEsComponenteDeOtro, componentes, conceptos ?? []));

    [Fact]
    public void UnaRecetaConComponentesYConceptosValidosPasa()
    {
        ReglaDeComposicion.ValidarReceta(
            1, UnidadVenta.Unidad, false,
            [Componente(2, cantidad: 3m), Componente(3, UnidadVenta.Peso, cantidad: 0.125m)],
            [new ConceptoDeReceta("Mano de obra", 0.5m, 0m)]);
    }

    [Fact]
    public void SoloConceptosNoEsUnaReceta()
    {
        var error = Rechazo([], [new ConceptoDeReceta("Armado", 1m, 10m)]);

        Assert.Equal("compuesto_sin_componentes", error.Codigo);
    }

    [Fact]
    public void UnCompuestoQueYaEsComponenteNoPuedeTenerReceta()
    {
        var error = Rechazo([Componente()], compuestoEsComponenteDeOtro: true);

        Assert.Equal(("compuesto_ya_es_componente", 409), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void UnComponenteCompuestoNoSeAnida()
    {
        var error = Rechazo([Componente(esCompuesto: true)]);

        Assert.Equal(("componente_compuesto", 409), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void ElMismoArticuloNoFiguraDosVeces() =>
        Assert.Equal("componente_repetido", Rechazo([Componente(), Componente()]).Codigo);

    [Fact]
    public void UnArticuloNoEsComponenteDeSiMismo() =>
        Assert.Equal("componente_de_si_mismo", Rechazo([Componente(1)]).Codigo);

    [Fact]
    public void UnServicioNoEsComponente() =>
        Assert.Equal("componente_no_es_producto", Rechazo([Componente(esProducto: false)]).Codigo);

    [Fact]
    public void UnArticuloPorImporteNoEsComponente() =>
        Assert.Equal("componente_por_importe", Rechazo([Componente(unidad: UnidadVenta.Importe)]).Codigo);

    [Fact]
    public void UnCompuestoPorPesoSoloAdmiteComponentesPorPeso()
    {
        ReglaDeComposicion.ValidarReceta(
            1, UnidadVenta.Peso, false, [Componente(2, UnidadVenta.Peso, cantidad: 0.5m)], []);

        var error = Rechazo(
            [Componente(2, UnidadVenta.Peso), Componente(3)], unidadDelCompuesto: UnidadVenta.Peso);

        Assert.Equal("componente_no_es_por_peso", error.Codigo);
    }

    [Theory]
    [InlineData(UnidadVenta.Peso, UnidadVenta.Unidad, "componente_no_es_por_peso")]
    [InlineData(UnidadVenta.Peso, UnidadVenta.Peso, null)]
    [InlineData(UnidadVenta.Unidad, UnidadVenta.Unidad, null)]
    public void LaUnidadDelCompuestoDecideSiAdmiteElComponente(
        UnidadVenta delCompuesto, UnidadVenta delComponente, string? codigo)
    {
        var error = Record.Exception(() => ReglaDeComposicion.ExigirComponentePorPeso(delCompuesto, delComponente));

        Assert.Equal(codigo, (error as ErrorDominio)?.Codigo);
    }

    [Theory]
    [InlineData(UnidadVenta.Unidad, "0")]
    [InlineData(UnidadVenta.Unidad, "-1")]
    [InlineData(UnidadVenta.Unidad, "1.5")]
    [InlineData(UnidadVenta.Peso, "0.0005")]
    [InlineData(UnidadVenta.Peso, "1000000000")]
    public void LaCantidadSigueLaReglaDeLaUnidadDelComponente(UnidadVenta unidad, string cantidad)
    {
        var error = Rechazo([Componente(unidad: unidad, cantidad: decimal.Parse(cantidad, System.Globalization.CultureInfo.InvariantCulture))]);

        Assert.Equal("componente_cantidad_invalida", error.Codigo);
    }

    [Theory]
    [InlineData(null, "1", "1", "concepto_nombre_invalido")]
    [InlineData("   ", "1", "1", "concepto_nombre_invalido")]
    [InlineData("Armado", "0", "1", "concepto_cantidad_invalida")]
    [InlineData("Armado", "0.0001", "1", "concepto_cantidad_invalida")]
    [InlineData("Armado", "1", "-0.01", "concepto_costo_invalido")]
    [InlineData("Armado", "1", "0.001", "concepto_costo_invalido")]
    public void UnConceptoInvalidoSeRechaza(string? nombre, string cantidad, string costo, string codigo)
    {
        var cultura = System.Globalization.CultureInfo.InvariantCulture;

        var error = Rechazo(
            [Componente()],
            [new ConceptoDeReceta(nombre, decimal.Parse(cantidad, cultura), decimal.Parse(costo, cultura))]);

        Assert.Equal(codigo, error.Codigo);
    }

    [Fact]
    public void ElNombreDeUnConceptoAdmiteHasta150Caracteres()
    {
        ReglaDeComposicion.ValidarReceta(1, UnidadVenta.Unidad, false, [Componente()], [new ConceptoDeReceta(new string('a', 150), 1m, 1m)]);

        var error = Rechazo([Componente()], [new ConceptoDeReceta(new string('a', 151), 1m, 1m)]);

        Assert.Equal("concepto_nombre_invalido", error.Codigo);
    }

    [Fact]
    public void ElCostoCalculadoSumaYRedondeaADosDecimalesAlejandoDeCero()
    {
        // 0,5 × 0,01 = 0,005: el redondeo bancario daría 0,00.
        Assert.Equal(0.01m, ReglaDeComposicion.CostoCalculado([(0.5m, 0.01m)]));
        Assert.Equal(25.50m, ReglaDeComposicion.CostoCalculado([(2m, 10m), (1m, 5.50m)]));
    }

    [Fact]
    public void UnRenglonSinCostoDejaElCostoEnNuloYNoEnUnaSumaParcial()
    {
        Assert.Null(ReglaDeComposicion.CostoCalculado([(2m, 10m), (1m, null)]));
        Assert.Null(ReglaDeComposicion.CostoCalculado([]));
    }

    [Fact]
    public void UnCostoQueNoEntraEnLaColumnaQuedaNuloAlRecalcularYSeRechazaAlCargarLaReceta()
    {
        ReglaDeComposicion.ExigirCostoRepresentable([(1m, 999_999_999_999.99m)]);
        Assert.Equal(999_999_999_999.99m, ReglaDeComposicion.CostoCalculado([(1m, 999_999_999_999.99m)]));

        (decimal, decimal?)[] excedida = [(1m, 999_999_999_999.99m), (1m, 0.01m)];

        Assert.Null(ReglaDeComposicion.CostoCalculado(excedida));
        var error = Assert.Throws<ErrorDominio>(() => ReglaDeComposicion.ExigirCostoRepresentable(excedida));
        Assert.Equal("costo_de_compuesto_fuera_de_rango", error.Codigo);
    }

    [Theory]
    [InlineData("10", "3", 3)]
    [InlineData("2", "3", 0)]
    [InlineData("-4", "1", 0)]
    public void AlcanzaParaRedondeaHaciaAbajoYNuncaEsNegativo(string stock, string cantidad, long esperado)
    {
        var cultura = System.Globalization.CultureInfo.InvariantCulture;

        var alcanza = ReglaDeComposicion.AlcanzaPara([(decimal.Parse(cantidad, cultura), decimal.Parse(stock, cultura))]);

        Assert.Equal(esperado, alcanza);
    }

    [Fact]
    public void AlcanzaParaLoDecideElComponenteMasEscaso()
    {
        Assert.Equal(2, ReglaDeComposicion.AlcanzaPara([(1m, 10m), (0.5m, 1.2m)]));
        Assert.Equal(0, ReglaDeComposicion.AlcanzaPara([]));
    }

    [Theory]
    [InlineData(UnidadVenta.Importe, false, "compuesto_por_importe")]
    [InlineData(UnidadVenta.Unidad, true, "compuesto_con_lote")]
    public void UnCompuestoNoSeVendePorImporteNiControlaLote(UnidadVenta unidad, bool controlaLote, string codigo)
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDeComposicion.ExigirAtributosDeCompuesto(unidad, controlaLote));

        Assert.Equal((codigo, 409), (error.Codigo, error.EstadoHttp));
    }

    [Theory]
    [InlineData("10", "0", "0")]
    [InlineData(null, "5", "0")]
    [InlineData(null, "0", "1")]
    public void UnCompuestoNoAdmiteCostoCargado(string? lista, string descuento, string impuesto)
    {
        var cultura = System.Globalization.CultureInfo.InvariantCulture;

        var error = Assert.Throws<ErrorDominio>(() => ReglaDeComposicion.ExigirSinCostoCargado(
            lista is null ? null : decimal.Parse(lista, cultura), decimal.Parse(descuento, cultura),
            decimal.Parse(impuesto, cultura)));

        Assert.Equal(("costo_de_compuesto_calculado", 409), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void AlcanzaSumandoSucursalesNoJuntaComponentesDeSucursalesDistintas() =>
        Assert.Equal(0, ReglaDeComposicion.AlcanzaSumandoSucursales(
            [(1, 1m), (2, 1m)],
            [new Dictionary<int, decimal> { [1] = 40m }, new Dictionary<int, decimal> { [2] = 20m }]));

    [Fact]
    public void AlcanzaSumandoSucursalesSumaLoQueArmaCadaUna() =>
        Assert.Equal(3, ReglaDeComposicion.AlcanzaSumandoSucursales(
            [(1, 1m), (2, 2m)],
            [
                new Dictionary<int, decimal> { [1] = 1m, [2] = 3m },
                new Dictionary<int, decimal> { [1] = 2m, [2] = 4m }
            ]));

    [Fact]
    public void AlcanzaSumandoSucursalesRedondeaEnCadaUna() =>
        Assert.Equal(2, ReglaDeComposicion.AlcanzaSumandoSucursales(
            [(1, 1m)],
            [new Dictionary<int, decimal> { [1] = 1.5m }, new Dictionary<int, decimal> { [1] = 1.5m }]));

    [Fact]
    public void AlcanzaSumandoSucursalesNoRestaPorElStockNegativoDeUna() =>
        Assert.Equal(6, ReglaDeComposicion.AlcanzaSumandoSucursales(
            [(1, 1m)],
            [new Dictionary<int, decimal> { [1] = -5m }, new Dictionary<int, decimal> { [1] = 6m }]));

    [Fact]
    public void AlcanzaSumandoSucursalesSinSucursalesEsCero() =>
        Assert.Equal(0, ReglaDeComposicion.AlcanzaSumandoSucursales([(1, 1m)], []));
}
