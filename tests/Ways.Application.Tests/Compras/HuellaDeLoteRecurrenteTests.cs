using Ways.Application.Compras;
using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Application.Tests.Compras;

public class HuellaDeLoteRecurrenteTests
{
    private static readonly DateOnly Desde = new(2030, 3, 4);
    private static readonly DateOnly Hasta = new(2030, 3, 24);

    private static LineaDeOrdenSolicitada Linea(string descripcion = "Pan", decimal cantidad = 3m) =>
        new(7, descripcion, cantidad, 10m, Bultos: 2m, UnidadesPorBulto: 12m, DescuentoPorcentaje: 5m, IdAlicuotaIva: 1);

    private static SolicitudDeLoteRecurrente Solicitud(
        int idProveedor = 1, int idPuntoVenta = 2, DateOnly? desde = null, DateOnly? hasta = null,
        IReadOnlyList<LineaDeOrdenSolicitada>? items = null, string? observaciones = null) =>
        new(idProveedor, idPuntoVenta, desde ?? Desde, hasta ?? Hasta, [1, 3], observaciones, items ?? [Linea(), Linea("Leche")]);

    private static string Huella(SolicitudDeLoteRecurrente solicitud, short mascara = 0b101, string? observaciones = null) =>
        HuellaDeLoteRecurrente.Calcular(solicitud, mascara, observaciones);

    [Fact]
    public void LaMismaSolicitudDaSiempreLaMismaHuellaDe64CaracteresHexadecimales()
    {
        var huella = Huella(Solicitud());

        Assert.Equal(huella, Huella(Solicitud()));
        Assert.Matches("^[0-9a-f]{64}$", huella);
    }

    [Fact]
    public void LosDiasEquivalentesEnOtroOrdenDanLaMismaMascaraYPorLoTantoLaMismaHuella()
    {
        var a = PlanificadorDeOrdenRecurrente.CodificarDias([1, 3]);
        var b = PlanificadorDeOrdenRecurrente.CodificarDias([3, 1, 3]);

        Assert.Equal(Huella(Solicitud(), a), Huella(Solicitud(), b));
    }

    [Fact]
    public void ElOrdenDeLasLineasCuenta()
    {
        var uno = Solicitud(items: [Linea("Pan"), Linea("Leche")]);
        var otro = Solicitud(items: [Linea("Leche"), Linea("Pan")]);

        Assert.NotEqual(Huella(uno), Huella(otro));
    }

    [Fact]
    public void UnDecimalConOSinCerosDeRellenoNoCambiaLaHuella()
    {
        var uno = Solicitud(items: [Linea(cantidad: 3m)]);
        var otro = Solicitud(items: [Linea(cantidad: 3.000m)]);

        Assert.Equal(Huella(uno), Huella(otro));
    }

    [Fact]
    public void CadaCampoDeLaSolicitudCambiaLaHuella()
    {
        var baseHuella = Huella(Solicitud());

        var distintas = new[]
        {
            Huella(Solicitud(idProveedor: 9)),
            Huella(Solicitud(idPuntoVenta: 9)),
            Huella(Solicitud(desde: Desde.AddDays(1))),
            Huella(Solicitud(hasta: Hasta.AddDays(1))),
            Huella(Solicitud(), mascara: 0b111),
            Huella(Solicitud(), observaciones: "Pedido semanal"),
            Huella(Solicitud(items: [Linea(cantidad: 4m), Linea("Leche")])),
            Huella(Solicitud(items: [Linea(), Linea("Leche con otro texto")])),
            Huella(Solicitud(items: [Linea()])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { CostoUnitarioEstimado = 11m }])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { IdArticulo = null }])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { Bultos = null }])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { UnidadesPorBulto = 6m }])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { DescuentoPorcentaje = 0m }])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { IdAlicuotaIva = 2 }])),
            Huella(Solicitud(items: [Linea(), Linea("Leche") with { CostoEstimadoCargado = 10m }]))
        };

        Assert.DoesNotContain(baseHuella, distintas);
        Assert.Equal(distintas.Length, distintas.Distinct().Count());
    }

    [Fact]
    public void UnCampoAusenteNoSeConfundeConUnoVacio()
    {
        Assert.NotEqual(Huella(Solicitud(), observaciones: null), Huella(Solicitud(), observaciones: ""));
    }

    [Fact]
    public void LaClaveAusenteOEnBlancoSeRechazaConSuCodigo()
    {
        foreach (var clave in new string?[] { null, "", "   " })
        {
            var error = Assert.Throws<ErrorDominio>(() => HuellaDeLoteRecurrente.ExigirClave(clave));
            Assert.Equal(("clave_de_idempotencia_requerida", 400), (error.Codigo, error.EstadoHttp));
        }
    }

    [Theory]
    [InlineData("no-es-un-guid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    [InlineData("3f2504e0-4f89-11d3-9a0c-0305e82c3301-de-mas")]
    public void UnaClaveQueNoEsUnGuidUtilizableSeRechazaConSuCodigo(string clave)
    {
        var error = Assert.Throws<ErrorDominio>(() => HuellaDeLoteRecurrente.ExigirClave(clave));

        Assert.Equal(("clave_de_idempotencia_invalida", 400), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void UnGuidValidoSeAceptaConEspaciosYEnCualquierFormato()
    {
        var guid = Guid.NewGuid();

        Assert.Equal(guid, HuellaDeLoteRecurrente.ExigirClave($" {guid} "));
        Assert.Equal(guid, HuellaDeLoteRecurrente.ExigirClave(guid.ToString("N")));
    }
}
