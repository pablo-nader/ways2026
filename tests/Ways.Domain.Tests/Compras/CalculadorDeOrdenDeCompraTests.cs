using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

/// <summary>Aritmética de la orden de compra sin base de datos: líneas con bultos, descuento en porcentaje, IVA y líneas por
/// concepto; cobertura por línea, costo real sin IVA, desvío y atraso.</summary>
public class CalculadorDeOrdenDeCompraTests
{
    private static LineaDeOrden Linea(
        int orden, int? idArticulo, decimal unidades, decimal? costo, decimal descuento = 0m, decimal iva = 21m,
        decimal? bultos = null, decimal? porBulto = null, string descripcion = "Detalle") =>
        new(orden, idArticulo, descripcion, unidades, bultos, porBulto, costo, descuento, (int)(iva * 10m), iva);

    [Fact]
    public void UnaLineaConDescuentoEnPorcentajeYIvaCalculaNetoCostoNetoYTotalConIva()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular([Linea(1, 7, unidades: 10, costo: 100m, descuento: 10m)]);

        var linea = Assert.Single(calculada.Lineas);
        Assert.Equal(10m, linea.Cantidad);
        Assert.Equal(900m, linea.Total);
        Assert.Equal(90m, linea.CostoNeto);
        Assert.Equal(1089m, linea.TotalConIva);
        Assert.Equal(900m, calculada.Neto);
        Assert.Equal(189m, calculada.Iva);
        Assert.Equal(1089m, calculada.Total);
    }

    [Fact]
    public void LosBultosSeMultiplicanPorLasUnidadesPorBultoYSeSumanALasUnidadesSueltas()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular(
            [Linea(1, 7, unidades: 3, costo: 10m, bultos: 2, porBulto: 12m)]);

        var linea = Assert.Single(calculada.Lineas);
        Assert.Equal(27m, linea.Cantidad);
        Assert.Equal(270m, linea.Total);
    }

    [Fact]
    public void UnaLineaSinCotizarTieneCantidadPeroNingunImporteYNoAportaAlTotal()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular(
        [
            Linea(1, 7, unidades: 5, costo: null),
            Linea(2, 8, unidades: 2, costo: 50m, iva: 10.5m)
        ]);

        var sinCotizar = calculada.Lineas[0];
        Assert.Equal(5m, sinCotizar.Cantidad);
        Assert.Null(sinCotizar.Total);
        Assert.Null(sinCotizar.CostoNeto);
        Assert.Null(sinCotizar.TotalConIva);
        Assert.Equal(100m, calculada.Neto);
        Assert.Equal(10.5m, calculada.Iva);
        Assert.Equal(110.5m, calculada.Total);
    }

    [Fact]
    public void SinNingunaLineaCotizadaLosTotalesSonNulosYNuncaCero()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular([Linea(1, 7, unidades: 5, costo: null)]);

        Assert.Null(calculada.Neto);
        Assert.Null(calculada.Iva);
        Assert.Null(calculada.Total);
    }

    [Fact]
    public void UnaOrdenDeMercaderiaConCostoCeroNoSeRechazaPorTotalNoPositivo()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular([Linea(1, 7, unidades: 5, costo: 0m)]);

        Assert.Equal(0m, calculada.Total);
    }

    [Fact]
    public void UnaLineaPorConceptoSumaSuIvaPropioSinNecesitarArticulo()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular(
        [
            Linea(1, 7, unidades: 10, costo: 100m, descuento: 10m),
            Linea(2, null, unidades: 1, costo: 500m, iva: 10.5m, descripcion: "Flete")
        ]);

        Assert.Null(calculada.Lineas[1].IdArticulo);
        Assert.Equal(552.5m, calculada.Lineas[1].TotalConIva);
        Assert.Equal(1400m, calculada.Neto);
        Assert.Equal(241.5m, calculada.Iva);
        Assert.Equal(1641.5m, calculada.Total);
    }

    [Theory]
    [InlineData("concepto_con_bultos")]
    [InlineData("concepto_sin_descripcion")]
    [InlineData("cantidad_de_item_invalida")]
    [InlineData("cantidad_de_item_invalida_bultos")]
    [InlineData("descuento_de_item_invalido_alto")]
    [InlineData("descuento_de_item_invalido_negativo")]
    [InlineData("costo_de_item_invalido")]
    [InlineData("bultos_con_mas_decimales")]
    [InlineData("unidades_por_bulto_con_mas_decimales")]
    [InlineData("unidades_con_mas_decimales")]
    [InlineData("bultos_fuera_de_rango")]
    [InlineData("unidades_por_bulto_fuera_de_rango")]
    [InlineData("unidades_fuera_de_rango")]
    [InlineData("cantidad_total_con_mas_decimales")]
    [InlineData("cantidad_total_fuera_de_rango")]
    [InlineData("descuento_con_mas_decimales")]
    [InlineData("costo_con_mas_decimales")]
    public void LasLineasInvalidasSeRechazanConSuCodigo(string caso)
    {
        var (linea, codigo) = caso switch
        {
            "concepto_con_bultos" => (Linea(1, null, 1, 10m, bultos: 1, porBulto: 2m), "concepto_con_bultos"),
            "concepto_sin_descripcion" => (Linea(1, null, 1, 10m, descripcion: " "), "concepto_sin_descripcion"),
            "cantidad_de_item_invalida" => (Linea(1, 7, 0, 10m), "cantidad_de_item_invalida"),
            "cantidad_de_item_invalida_bultos" => (Linea(1, 7, 1, 10m, bultos: -1, porBulto: 2m), "cantidad_de_item_invalida"),
            "descuento_de_item_invalido_alto" => (Linea(1, 7, 1, 10m, descuento: 100.01m), "descuento_de_item_invalido"),
            "descuento_de_item_invalido_negativo" => (Linea(1, 7, 1, 10m, descuento: -1m), "descuento_de_item_invalido"),
            "bultos_con_mas_decimales" => (Linea(1, 7, 1, 10m, bultos: 0.333m, porBulto: 3m), "cantidad_de_item_invalida"),
            "unidades_por_bulto_con_mas_decimales" => (Linea(1, 7, 1, 10m, bultos: 3m, porBulto: 0.333m), "cantidad_de_item_invalida"),
            "unidades_con_mas_decimales" => (Linea(1, 7, 1.2345m, 10m), "cantidad_de_item_invalida"),
            "bultos_fuera_de_rango" => (Linea(1, 7, 1, 10m, bultos: 100_000_000m, porBulto: 1m), "cantidad_de_item_invalida"),
            "unidades_por_bulto_fuera_de_rango" => (Linea(1, 7, 1, 10m, bultos: 1m, porBulto: 100_000_000m), "cantidad_de_item_invalida"),
            "unidades_fuera_de_rango" => (Linea(1, 7, 1_000_000_000m, 10m), "cantidad_de_item_invalida"),
            "cantidad_total_con_mas_decimales" => (Linea(1, 7, 1, 10m, bultos: 0.33m, porBulto: 0.33m), "cantidad_de_item_invalida"),
            "cantidad_total_fuera_de_rango" => (Linea(1, 7, 999_999_999m, 10m, bultos: 1m, porBulto: 2m), "cantidad_de_item_invalida"),
            "descuento_con_mas_decimales" => (Linea(1, 7, 1, 10m, descuento: 10.555m), "descuento_de_item_invalido"),
            "costo_con_mas_decimales" => (Linea(1, 7, 1, 10.12345m), "costo_de_item_invalido"),
            _ => (Linea(1, 7, 1, -1m), "costo_de_item_invalido")
        };

        var error = Assert.Throws<ErrorDominio>(() => CalculadorDeOrdenDeCompra.Calcular([linea]));

        Assert.Equal(codigo, error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void LosValoresEnElLimiteDeSuColumnaSeAceptanSinRedondeo()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular(
        [
            Linea(1, 7, 1.125m, 10.1234m, descuento: 12.5m, bultos: 0.5m, porBulto: 3m),
            Linea(2, 8, 999_999_999.999m, 0m)
        ]);

        Assert.Equal(2.625m, calculada.Lineas[0].Cantidad); // 1,125 sueltas + 0,5 × 3
        Assert.Equal(999_999_999.999m, calculada.Lineas[1].Cantidad);
    }

    [Fact]
    public void UnDescuentoDelCienPorCientoDejaLaLineaEnCeroSinFallar()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular([Linea(1, 7, unidades: 4, costo: 25m, descuento: 100m)]);

        Assert.Equal(0m, Assert.Single(calculada.Lineas).Total);
    }

    // ---- costo real sin IVA ----------------------------------------------------------------------------------------

    [Theory]
    [InlineData(1000, 10, 21, true, false, 100)] // discrimina con precios netos: el total ya es neto
    [InlineData(1210, 10, 21, true, true, 100)] // discrimina con precios finales: se le saca el IVA
    [InlineData(1210, 10, 21, false, false, 100)] // no discrimina: el total es el final, se le saca el IVA
    [InlineData(1000, 10, 0, false, false, 100)] // alícuota cero: nada que sacar
    public void ElCostoRealSeExpresaSiempreSinIva(
        double total, double cantidad, double iva, bool discrimina, bool incluyen, double esperado)
    {
        var recepcion = CalculadorDeOrdenDeCompra.AgruparRecepcion(
            [new LineaRecibida((decimal)total, (decimal)cantidad, (decimal)iva, discrimina, incluyen)]);

        Assert.Equal((decimal)cantidad, recepcion.Cantidad);
        Assert.Equal((decimal)esperado, recepcion.CostoRealSinIva);
    }

    [Fact]
    public void ElCostoRealDeVariasLineasEsElPromedioPonderadoPorCantidad()
    {
        var recepcion = CalculadorDeOrdenDeCompra.AgruparRecepcion(
        [
            new LineaRecibida(1000m, 10m, 21m, true, false),
            new LineaRecibida(1200m, 20m, 21m, true, false)
        ]);

        Assert.Equal(30m, recepcion.Cantidad);
        Assert.Equal(73.3333m, recepcion.CostoRealSinIva);
    }

    [Fact]
    public void UnNetoRecibidoNoPositivoNoCuentaComoRecibidoNiTieneCosto()
    {
        var recepcion = CalculadorDeOrdenDeCompra.AgruparRecepcion(
        [
            new LineaRecibida(1000m, 10m, 21m, true, false),
            new LineaRecibida(-1500m, -15m, 21m, true, false)
        ]);

        Assert.Equal(0m, recepcion.Cantidad);
        Assert.Null(recepcion.CostoRealSinIva);
    }

    // ---- cobertura por línea ---------------------------------------------------------------------------------------

    private static LineaDeOrdenCalculada Pedida(int orden, int? idArticulo, decimal cantidad, decimal? costoNeto, decimal iva = 21m) =>
        new(orden, idArticulo, cantidad, iva, costoNeto,
            costoNeto is { } c ? c * cantidad : null,
            costoNeto is { } c2 ? Math.Round(c2 * cantidad * (1 + iva / 100m), 2, MidpointRounding.AwayFromZero) : null);

    [Fact]
    public void LoRecibidoDeUnArticuloSeReparteEntreSusLineasEnOrden()
    {
        var lineas = new[]
        {
            Pedida(1, 7, 10m, 90m),
            Pedida(2, 7, 5m, 90m),
            Pedida(3, null, 1m, 500m),
            Pedida(4, 8, 3m, 10m)
        };

        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            lineas, new Dictionary<int, RecepcionDeArticulo> { [7] = new(12m, 99m) });

        Assert.Equal((10m, 0m), (cubiertas[0].Recibida!.Value, cubiertas[0].Faltante!.Value));
        Assert.Equal((2m, 3m), (cubiertas[1].Recibida!.Value, cubiertas[1].Faltante!.Value));
        Assert.Equal((0m, 3m), (cubiertas[3].Recibida!.Value, cubiertas[3].Faltante!.Value));
        Assert.Null(cubiertas[3].CostoReal);
        Assert.Null(cubiertas[3].Desvio);
    }

    [Fact]
    public void UnaLineaPorConceptoNoTieneNingunDatoDeRecepcion()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, null, 1m, 500m)], new Dictionary<int, RecepcionDeArticulo>());

        var concepto = Assert.Single(cubiertas);
        Assert.Null(concepto.Recibida);
        Assert.Null(concepto.Faltante);
        Assert.Null(concepto.CostoReal);
        Assert.Null(concepto.Desvio);
        Assert.Null(concepto.ImporteFaltante);
    }

    [Fact]
    public void LoRecibidoDeMasNoGeneraFaltanteNegativoNiRecibidoMayorQueLoPedido()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m)], new Dictionary<int, RecepcionDeArticulo> { [7] = new(15m, 90m) });

        var linea = Assert.Single(cubiertas);
        Assert.Equal(10m, linea.Recibida);
        Assert.Equal(0m, linea.Faltante);
    }

    [Fact]
    public void ElDesvioDeLaLineaCompararElCostoRealConElEstimadoYSubeOBajaConSuSigno()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m), Pedida(2, 8, 10m, 100m)],
            new Dictionary<int, RecepcionDeArticulo> { [7] = new(10m, 99m), [8] = new(10m, 80m) });

        Assert.Equal(10m, cubiertas[0].Desvio);
        Assert.Equal(-20m, cubiertas[1].Desvio);
        Assert.Equal(99m, cubiertas[0].CostoReal);
    }

    [Fact]
    public void LosImportesDeLaCoberturaVanConElIvaDeLaLineaYElFaltanteEsProporcionalAlTotalDeLaLinea()
    {
        // 10 unidades a 90 neto con 21%: total con IVA 1089; se recibieron 4 a 99 reales.
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m)], new Dictionary<int, RecepcionDeArticulo> { [7] = new(4m, 99m) });

        var linea = Assert.Single(cubiertas);
        Assert.Equal(479.16m, linea.ImporteRecibido); // 4 × 99 × 1,21
        Assert.Equal(435.60m, linea.ImporteRecibidoEstimado); // 1089 × 4 / 10
        Assert.Equal(653.40m, linea.ImporteFaltante); // 1089 × 6 / 10
    }

    [Fact]
    public void ElFaltanteDeUnaLineaSinRecepcionEsElTotalConIvaExacto()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 3m, 33.3333m)], new Dictionary<int, RecepcionDeArticulo>());

        Assert.Equal(Pedida(1, 7, 3m, 33.3333m).TotalConIva, cubiertas[0].ImporteFaltante);
    }

    [Fact]
    public void UnaLineaSinCotizarTieneFaltanteEnUnidadesPeroNoEnImporte()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 5m, null)], new Dictionary<int, RecepcionDeArticulo>());

        Assert.Equal(5m, cubiertas[0].Faltante);
        Assert.Null(cubiertas[0].ImporteFaltante);
    }

    // ---- totales -------------------------------------------------------------------------------------------------------

    [Fact]
    public void LosTotalesSumanRecibidoYFaltanteYComparanLasMismasUnidadesParaElDesvio()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m), Pedida(2, 8, 10m, 100m)],
            new Dictionary<int, RecepcionDeArticulo> { [7] = new(10m, 99m) });

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Parcial, 2299m);

        Assert.Equal(1197.9m, totales.Recibido); // 10 × 99 × 1,21
        Assert.Equal(1210m, totales.Faltante); // 10 × 100 × 1,21
        Assert.Equal(10m, totales.FaltanteUnidades);
        Assert.Equal(10m, totales.Desvio); // 1197,9 contra 1089 de las mismas 10 unidades
    }

    [Fact]
    public void SinNadaRecibidoElRecibidoYElDesvioNoSonComparablesYNuncaCero()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m)], new Dictionary<int, RecepcionDeArticulo>());

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Pendiente, 1089m);

        Assert.Null(totales.Recibido);
        Assert.Null(totales.Desvio);
        Assert.Equal(1089m, totales.Faltante);
    }

    [Fact]
    public void SinNingunaLineaCotizadaElFaltanteEnImporteEsNuloPeroLasUnidadesSeCuentan()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 4m, null)], new Dictionary<int, RecepcionDeArticulo>());

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Pendiente, null);

        Assert.Null(totales.Faltante);
        Assert.Equal(4m, totales.FaltanteUnidades);
    }

    [Fact]
    public void ElFaltanteDeUnaOrdenPendienteEsElTotalEstimadoDelEncabezadoAunqueLasLineasRedondeenDistinto()
    {
        // Dos líneas de neto 0,50 al 21%: el encabezado redondea el IVA una vez (1,21); cada línea sola da 0,61 (1,22 en suma).
        var calculada = CalculadorDeOrdenDeCompra.Calcular([Linea(1, 7, 1, 0.5m), Linea(2, 8, 1, 0.5m)]);
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(calculada.Lineas, new Dictionary<int, RecepcionDeArticulo>());
        Assert.Equal(1.22m, cubiertas.Sum(c => c.ImporteFaltante!.Value));

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Pendiente, calculada.Total);

        Assert.Equal(1.21m, calculada.Total);
        Assert.Equal(calculada.Total, totales.Faltante);
    }

    [Fact]
    public void UnaOrdenPendienteSoloDeConceptosFaltaPorSuTotalEstimadoCompleto()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular([Linea(1, null, 1, 100m, descripcion: "Flete")]);
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(calculada.Lineas, new Dictionary<int, RecepcionDeArticulo>());

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Pendiente, calculada.Total);

        Assert.Equal(121m, totales.Faltante);
        Assert.Equal(0m, totales.FaltanteUnidades);
    }

    [Fact]
    public void EnUnaOrdenParcialElFaltanteEsElTotalEstimadoMenosLoRecibidoDeLosArticulosYElConceptoSigueFaltando()
    {
        var calculada = CalculadorDeOrdenDeCompra.Calcular(
        [
            Linea(1, 7, 3, 0.5m), Linea(2, 8, 3, 0.5m), Linea(3, null, 1, 0.5m, descripcion: "Flete")
        ]);
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            calculada.Lineas, new Dictionary<int, RecepcionDeArticulo> { [7] = new(1m, 1m) });

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Parcial, calculada.Total);

        Assert.Equal(4.24m, calculada.Total);
        Assert.Equal(0.61m, cubiertas[0].ImporteRecibidoEstimado); // 1,82 × 1 / 3
        Assert.Equal(3.63m, totales.Faltante); // 4,24 − 0,61
        Assert.Equal(calculada.Total, totales.Faltante + cubiertas[0].ImporteRecibidoEstimado);
    }

    [Fact]
    public void ElFaltanteDeUnaOrdenParcialNuncaBajaDeCero()
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m)], new Dictionary<int, RecepcionDeArticulo> { [7] = new(10m, 90m) });

        var totales = CalculadorDeOrdenDeCompra.Totalizar(cubiertas, EstadoOrdenCompra.Parcial, 1000m);

        Assert.Equal(0m, totales.Faltante);
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Recibida)]
    [InlineData(EstadoOrdenCompra.Anulada)]
    public void UnaOrdenRecibidaOAnuladaNoFaltaNada(EstadoOrdenCompra estado)
    {
        var cubiertas = CalculadorDeOrdenDeCompra.Cubrir(
            [Pedida(1, 7, 10m, 90m)], new Dictionary<int, RecepcionDeArticulo>());

        Assert.Equal(0m, CalculadorDeOrdenDeCompra.Totalizar(cubiertas, estado, 1089m).Faltante);
    }

    // ---- desvío y atraso -------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(100, 110, 10.00)]
    [InlineData(100, 80, -20.00)]
    [InlineData(3, 4, 33.33)]
    public void ElDesvioEsElPorcentajeDelCostoRealSobreElEstimado(double estimado, double real, double esperado)
    {
        Assert.Equal((decimal)esperado, CalculadorDeOrdenDeCompra.DesvioPorcentual((decimal)estimado, (decimal)real));
    }

    [Theory]
    [InlineData(null, 10.0)]
    [InlineData(0.0, 10.0)]
    [InlineData(10.0, null)]
    public void SinAlgunLadoComparableElDesvioEsNuloYNuncaCero(double? estimado, double? real)
    {
        Assert.Null(CalculadorDeOrdenDeCompra.DesvioPorcentual((decimal?)estimado, (decimal?)real));
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, "2026-12-05", true)]
    [InlineData(EstadoOrdenCompra.Pendiente, "2026-12-06", false)] // vence al terminar el día de la fecha esperada
    [InlineData(EstadoOrdenCompra.Pendiente, "2026-12-07", false)]
    [InlineData(EstadoOrdenCompra.Pendiente, null, false)]
    [InlineData(EstadoOrdenCompra.Parcial, "2026-12-01", false)]
    [InlineData(EstadoOrdenCompra.Recibida, "2026-12-01", false)]
    [InlineData(EstadoOrdenCompra.Anulada, "2026-12-01", false)]
    public void SoloUnaOrdenPendienteConFechaEsperadaAnteriorAHoyEstaAtrasada(
        EstadoOrdenCompra estado, string? esperada, bool atrasada)
    {
        DateOnly? fecha = esperada is null ? null : DateOnly.Parse(esperada);

        Assert.Equal(atrasada, CalculadorDeOrdenDeCompra.EstaAtrasada(estado, fecha, new DateOnly(2026, 12, 6)));
    }
}
