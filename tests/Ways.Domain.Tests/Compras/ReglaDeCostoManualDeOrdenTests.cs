using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

/// <summary>Cuándo una línea de una orden de un lote deja de seguir al costo del artículo, sin base de datos: la línea cuyo costo
/// estimado cambió queda manual, las demás conservan su marca, y el emparejamiento de líneas es por artículo (o descripción del
/// concepto) y orden de aparición.</summary>
public class ReglaDeCostoManualDeOrdenTests
{
    private static ReglaDeCostoManualDeOrden.LineaGuardada Guardada(int? articulo, decimal? costo, bool manual = false, string descripcion = "x") =>
        new(articulo, descripcion, costo, manual);

    private static ReglaDeCostoManualDeOrden.LineaNueva Nueva(int? articulo, decimal? costo, string descripcion = "x") =>
        new(articulo, descripcion, costo);

    [Fact]
    public void LaLineaCuyoCostoCambioQuedaManualYLaQueNoCambioConservaSuMarca()
    {
        var guardadas = new[] { Guardada(1, 10m), Guardada(2, 20m, manual: true), Guardada(3, 30m) };
        var nuevas = new[] { Nueva(1, 11m), Nueva(2, 20m), Nueva(3, 30m) };

        var cambiado = ReglaDeCostoManualDeOrden.CostoCambiado(guardadas, nuevas);
        var marcas = ReglaDeCostoManualDeOrden.Marcas(cambiado, guardadas, nuevas);

        Assert.Equal([true, false, false], cambiado);
        Assert.Equal([true, true, false], marcas);
    }

    [Fact]
    public void CompararCostosEsCompararValoresYElNuloSoloEsIgualAlNulo()
    {
        var guardadas = new[] { Guardada(1, 10m), Guardada(2, null), Guardada(3, 5m) };
        var nuevas = new[] { Nueva(1, 10.0000m), Nueva(2, null), Nueva(3, null) };

        Assert.Equal([false, false, true], ReglaDeCostoManualDeOrden.CostoCambiado(guardadas, nuevas));
    }

    [Fact]
    public void UnaLineaSinParejaEsNuevaYNoNaceManual()
    {
        var guardadas = new[] { Guardada(1, 10m) };
        var nuevas = new[] { Nueva(1, 10m), Nueva(9, 99m) };

        var cambiado = ReglaDeCostoManualDeOrden.CostoCambiado(guardadas, nuevas);

        Assert.Equal([false, false], cambiado);
        Assert.Equal([false, false], ReglaDeCostoManualDeOrden.Marcas(cambiado, guardadas, nuevas));
    }

    [Fact]
    public void UnArticuloRepetidoSeEmparejaPorOrdenDeAparicion()
    {
        var guardadas = new[] { Guardada(1, 10m), Guardada(1, 20m, manual: true) };
        var nuevas = new[] { Nueva(1, 10m), Nueva(1, 20m) };

        var marcas = ReglaDeCostoManualDeOrden.Marcas(ReglaDeCostoManualDeOrden.CostoCambiado(guardadas, nuevas), guardadas, nuevas);

        Assert.Equal([false, true], marcas);
    }

    [Fact]
    public void LosConceptosSeEmparejanPorDescripcion()
    {
        var guardadas = new[] { Guardada(null, 500m, descripcion: "Flete"), Guardada(null, 100m, descripcion: "Seguro") };
        var nuevas = new[] { Nueva(null, 100m, "Seguro"), Nueva(null, 600m, "Flete") };

        Assert.Equal([false, true], ReglaDeCostoManualDeOrden.CostoCambiado(guardadas, nuevas));
    }

    [Fact]
    public void ElCambioMedidoEnLaEditadaMarcaLasLineasDeLasOtrasOrdenesYConservaSusMarcas()
    {
        var editada = new[] { Guardada(1, 10m), Guardada(2, 20m) };
        var otra = new[] { Guardada(1, 10m), Guardada(2, 25m, manual: true) };
        var nuevas = new[] { Nueva(1, 12m), Nueva(2, 20m) };

        var cambiado = ReglaDeCostoManualDeOrden.CostoCambiado(editada, nuevas);

        Assert.Equal([true, false], ReglaDeCostoManualDeOrden.Marcas(cambiado, editada, nuevas));
        Assert.Equal([true, true], ReglaDeCostoManualDeOrden.Marcas(cambiado, otra, nuevas));
    }

    [Fact]
    public void HaceFaltaUnValorDeCostoCambiadoPorCadaLineaNueva()
    {
        Assert.Throws<ArgumentException>(() =>
            ReglaDeCostoManualDeOrden.Marcas([true], [], [Nueva(1, 1m), Nueva(2, 2m)]));
    }
}
