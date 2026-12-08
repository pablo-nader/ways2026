using Ways.Domain.Ventas;

namespace Ways.Domain.Tests.Ventas;

/// <summary>
/// Tabla de paridad servidor/web del piso de costo: los mismos vectores y los mismos totales y ajustes por piso que
/// <c>src/Ways.Web/src/pos/paridadDePisoDeCosto.test.ts</c> (<c>calcularTotalesDeLinea</c>). Un cambio de un número en una de
/// las dos tablas exige el mismo cambio en la otra.
/// </summary>
public class ParidadDePisoDeCostoConElCalculadorWebTests
{
    // cantidad, precio, descuento unitario, porcentaje manual, piso unitario, total esperado, ajuste por piso esperado
    public static TheoryData<double, double, double, double?, double?, double, double> Vectores => new()
    {
        { 1, 30, 0, null, 2750, 2750, 2720 },
        { 3, 10, 0, null, 2750.50, 8252, 8222 },
        { 3, 10, 0, null, 2750.10, 8251, 8221 },
        { 2, 3000, 1500, -50, 2750, 5500, 4000 },
        { 0.25, 100, 0, null, 2750, 688, 663 },
        { 1, 3000, 0, null, 2750, 3000, 0 },
        { -1, 30, 0, null, 2750, -30, 0 },
        { 1, 30, 0, null, null, 30, 0 },
        { 1.5, 1000, 0, null, 1333.33, 2000, 500 },
        { 3, 3000, 0, null, 3333.34, 10001, 1001 },
    };

    [Theory]
    [MemberData(nameof(Vectores))]
    public void ElCalculadorDaLosMismosTotalesQueElWeb(
        double cantidad, double precio, double descuento, double? porcentaje, double? piso, double total, double ajustePorPiso)
    {
        var resultado = CalculadorDeTotales.Calcular(
        [
            new LineaParaCalcular(
                (decimal)cantidad, (decimal)precio, (decimal)descuento, (decimal?)porcentaje, PrecioMinimoUnitario: (decimal?)piso)
        ]);

        Assert.Equal((decimal)total, resultado.Items[0].Total);
        Assert.Equal((decimal)ajustePorPiso, resultado.Items[0].AjustePorPiso);
    }
}
