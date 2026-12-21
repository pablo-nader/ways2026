using Ways.Domain.Asistente;
using Ways.Domain.Common;

namespace Ways.Domain.Tests.Asistente;

/// <summary>Las transiciones de una propuesta del asistente: solo se sale de <c>pendiente</c>, una sola vez, y una
/// vencida no se confirma ni se descarta.</summary>
public class PropuestaAsistenteTests
{
    private static readonly DateTimeOffset Alta = new(2026, 12, 21, 10, 0, 0, TimeSpan.Zero);

    private static PropuestaAsistente Nueva() =>
        PropuestaAsistente.Crear(7, "ajuste_de_stock", "{}", "Ajuste de stock", idUsuarioAutor: 3, Alta);

    [Fact]
    public void CrearDejaLaPropuestaPendienteConSuVencimientoAlosDiasDeVigencia()
    {
        var propuesta = Nueva();

        Assert.Equal(EstadosDePropuesta.Pendiente, propuesta.Estado);
        Assert.Equal(7, propuesta.IdTenant);
        Assert.Equal(3, propuesta.IdUsuarioAutor);
        Assert.Equal(Alta.AddDays(PropuestaAsistente.DiasDeVigencia), propuesta.VenceEl);
        Assert.Equal(7, PropuestaAsistente.DiasDeVigencia);
        Assert.Null(propuesta.IdUsuarioResolvio);
        Assert.Null(propuesta.ResueltaEl);
        Assert.Null(propuesta.IdEntidadResultante);
    }

    [Theory]
    [InlineData("", "{}", "resumen")]
    [InlineData("tipo", "", "resumen")]
    [InlineData("tipo", "{}", "  ")]
    public void CrearRechazaUnTipoUnPayloadOUnResumenVacios(string tipo, string payload, string resumen)
    {
        var error = Assert.Throws<ErrorDominio>(() => PropuestaAsistente.Crear(7, tipo, payload, resumen, 3, Alta));

        Assert.Equal("propuesta_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void CrearRechazaUnResumenQueNoEntraEnLaColumna()
    {
        var resumen = new string('x', PropuestaAsistente.LargoMaximoDeResumen + 1);

        var error = Assert.Throws<ErrorDominio>(() => PropuestaAsistente.Crear(7, "t", "{}", resumen, 3, Alta));

        Assert.Equal("propuesta_invalida", error.Codigo);
    }

    [Fact]
    public void ConfirmarRegistraQuienResolvioYCuando()
    {
        var propuesta = Nueva();
        var ahora = Alta.AddHours(2);

        propuesta.Confirmar(idUsuario: 9, ahora);

        Assert.Equal(EstadosDePropuesta.Confirmada, propuesta.Estado);
        Assert.Equal(9, propuesta.IdUsuarioResolvio);
        Assert.Equal(ahora, propuesta.ResueltaEl);
    }

    [Fact]
    public void DescartarRegistraQuienResolvioYCuando()
    {
        var propuesta = Nueva();
        var ahora = Alta.AddHours(2);

        propuesta.Descartar(idUsuario: 3, ahora);

        Assert.Equal(EstadosDePropuesta.Descartada, propuesta.Estado);
        Assert.Equal(3, propuesta.IdUsuarioResolvio);
        Assert.Equal(ahora, propuesta.ResueltaEl);
    }

    [Fact]
    public void UnaPropuestaYaConfirmadaNoSeConfirmaNiSeDescartaDeNuevo()
    {
        var propuesta = Nueva();
        propuesta.Confirmar(9, Alta.AddHours(1));

        var alConfirmar = Assert.Throws<ErrorDominio>(() => propuesta.Confirmar(10, Alta.AddHours(2)));
        var alDescartar = Assert.Throws<ErrorDominio>(() => propuesta.Descartar(10, Alta.AddHours(2)));

        Assert.Equal("propuesta_no_pendiente", alConfirmar.Codigo);
        Assert.Equal(409, alConfirmar.EstadoHttp);
        Assert.Equal("propuesta_no_pendiente", alDescartar.Codigo);
        Assert.Equal(9, propuesta.IdUsuarioResolvio);
    }

    [Fact]
    public void UnaPropuestaDescartadaNoSeConfirma()
    {
        var propuesta = Nueva();
        propuesta.Descartar(3, Alta.AddHours(1));

        var error = Assert.Throws<ErrorDominio>(() => propuesta.Confirmar(9, Alta.AddHours(2)));

        Assert.Equal("propuesta_no_pendiente", error.Codigo);
        Assert.Equal(EstadosDePropuesta.Descartada, propuesta.Estado);
    }

    [Fact]
    public void EstaVencidaEmpiezaEnElInstanteDelVencimiento()
    {
        var propuesta = Nueva();

        Assert.False(propuesta.EstaVencida(propuesta.VenceEl.AddTicks(-1)));
        Assert.True(propuesta.EstaVencida(propuesta.VenceEl));
        Assert.True(propuesta.EstaVencida(propuesta.VenceEl.AddDays(1)));
    }

    [Fact]
    public void UnaPropuestaYaResueltaNoEstaVencidaAunqueHayaPasadoElPlazo()
    {
        var propuesta = Nueva();
        propuesta.Confirmar(9, Alta.AddHours(1));

        Assert.False(propuesta.EstaVencida(propuesta.VenceEl.AddDays(30)));
        Assert.Equal(EstadosDePropuesta.Confirmada, propuesta.EstadoVigente(propuesta.VenceEl.AddDays(30)));
    }

    [Fact]
    public void EstadoVigenteInformaVencidaUnaPendienteConElPlazoCumplido()
    {
        var propuesta = Nueva();

        Assert.Equal(EstadosDePropuesta.Pendiente, propuesta.EstadoVigente(Alta.AddDays(1)));
        Assert.Equal(EstadosDePropuesta.Vencida, propuesta.EstadoVigente(propuesta.VenceEl));
    }

    [Fact]
    public void ConfirmarYDescartarUnaVencidaSeRechazanComoVencida()
    {
        var propuesta = Nueva();
        var tarde = propuesta.VenceEl.AddMinutes(1);

        var alConfirmar = Assert.Throws<ErrorDominio>(() => propuesta.Confirmar(9, tarde));
        var alDescartar = Assert.Throws<ErrorDominio>(() => propuesta.Descartar(9, tarde));

        Assert.Equal("propuesta_vencida", alConfirmar.Codigo);
        Assert.Equal(409, alConfirmar.EstadoHttp);
        Assert.Equal("propuesta_vencida", alDescartar.Codigo);
        Assert.Equal(EstadosDePropuesta.Pendiente, propuesta.Estado);
    }

    [Fact]
    public void VencerPasaAVencidaSinResolutorYConLaFechaDeResolucion()
    {
        var propuesta = Nueva();
        var tarde = propuesta.VenceEl.AddMinutes(1);

        propuesta.Vencer(tarde);

        Assert.Equal(EstadosDePropuesta.Vencida, propuesta.Estado);
        Assert.Null(propuesta.IdUsuarioResolvio);
        Assert.Equal(tarde, propuesta.ResueltaEl);
    }

    [Fact]
    public void VencerAntesDelPlazoSeRechaza()
    {
        var propuesta = Nueva();

        var error = Assert.Throws<ErrorDominio>(() => propuesta.Vencer(propuesta.VenceEl.AddTicks(-1)));

        Assert.Equal("propuesta_no_vencida", error.Codigo);
        Assert.Equal(EstadosDePropuesta.Pendiente, propuesta.Estado);
    }

    [Fact]
    public void VencerUnaPropuestaYaResueltaSeRechazaComoNoPendiente()
    {
        var propuesta = Nueva();
        propuesta.Descartar(3, Alta.AddHours(1));

        var error = Assert.Throws<ErrorDominio>(() => propuesta.Vencer(propuesta.VenceEl.AddDays(1)));

        Assert.Equal("propuesta_no_pendiente", error.Codigo);
    }

    [Fact]
    public void AsentarResultadoSoloVaEnUnaConfirmada()
    {
        var pendiente = Nueva();
        Assert.Throws<ErrorDominio>(() => pendiente.AsentarResultado(55));

        var confirmada = Nueva();
        confirmada.Confirmar(9, Alta.AddHours(1));
        confirmada.AsentarResultado(55);

        Assert.Equal(55, confirmada.IdEntidadResultante);
    }
}
