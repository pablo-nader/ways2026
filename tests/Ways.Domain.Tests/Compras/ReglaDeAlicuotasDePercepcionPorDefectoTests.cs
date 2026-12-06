using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

public class ReglaDeAlicuotasDePercepcionPorDefectoTests
{
    [Fact]
    public void UnProveedorQuePercibeRecibeLaAlicuotaDeLaEmpresa()
    {
        Assert.Equal(3m, ReglaDeAlicuotasDePercepcionPorDefecto.Iva(true, 3m));
        Assert.Equal(2.5m, ReglaDeAlicuotasDePercepcionPorDefecto.Iibb(true, 2.5m));
    }

    [Fact]
    public void UnProveedorSinElTildeNoRecibeAlicuotaAunqueLaEmpresaTengaUna()
    {
        Assert.Null(ReglaDeAlicuotasDePercepcionPorDefecto.Iva(false, 3m));
        Assert.Null(ReglaDeAlicuotasDePercepcionPorDefecto.Iibb(false, 2.5m));
    }

    [Fact]
    public void SinAlicuotaEnLaEmpresaQuedaVaciaAunqueElProveedorPercibaYUnaAlicuotaEnCeroSeConserva()
    {
        Assert.Null(ReglaDeAlicuotasDePercepcionPorDefecto.Iva(true, null));
        Assert.Equal(0m, ReglaDeAlicuotasDePercepcionPorDefecto.Iibb(true, 0m));
    }

    [Fact]
    public void LosDosImpuestosSeDecidenPorSeparado()
    {
        Assert.Equal(3m, ReglaDeAlicuotasDePercepcionPorDefecto.Iva(true, 3m));
        Assert.Null(ReglaDeAlicuotasDePercepcionPorDefecto.Iibb(false, 2.5m));
    }
}
