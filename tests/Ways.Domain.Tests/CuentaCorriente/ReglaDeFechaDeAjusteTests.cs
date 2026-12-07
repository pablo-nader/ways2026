using Ways.Domain.Common;
using Ways.Domain.CuentaCorriente;

namespace Ways.Domain.Tests.CuentaCorriente;

public class ReglaDeFechaDeAjusteTests
{
    private static readonly TimeZoneInfo BuenosAires = TimeZoneInfo.FindSystemTimeZoneById("America/Argentina/Buenos_Aires");

    // 01:30 UTC del 10 es todavía el 9 en Buenos Aires.
    private static readonly DateTimeOffset Momento = new(2026, 12, 10, 1, 30, 0, TimeSpan.Zero);

    [Fact]
    public void HoyEnLaZonaEsElInstanteActual() =>
        Assert.Equal(Momento, ReglaDeFechaDeAjuste.Instante(new DateOnly(2026, 12, 9), Momento, BuenosAires));

    [Fact]
    public void UnDiaPasadoEsLaMedianocheLocalEnUtc()
    {
        var instante = ReglaDeFechaDeAjuste.Instante(new DateOnly(2026, 12, 8), Momento, BuenosAires);

        Assert.Equal(new DateTimeOffset(2026, 12, 8, 3, 0, 0, TimeSpan.Zero), instante);
        Assert.Equal(TimeSpan.Zero, instante.Offset);
    }

    [Fact]
    public void ElDiaSiguienteAlDeLaZonaEsFuturoAunqueEnUtcYaSeaHoy()
    {
        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDeFechaDeAjuste.Instante(new DateOnly(2026, 12, 10), Momento, BuenosAires));

        Assert.Equal("ajuste_fecha_futura", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void UnaFechaAnteriorAlAnio2000SeRechaza()
    {
        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDeFechaDeAjuste.Instante(new DateOnly(1999, 12, 31), Momento, BuenosAires));

        Assert.Equal("ajuste_fecha_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }
}
