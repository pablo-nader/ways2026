using Ways.Domain.Catalogos;
using Ways.Domain.Common;

namespace Ways.Domain.Tests.Catalogos;

public class ParametroConocidoTests
{
    [Theory]
    [InlineData("tolerancia_pago")]
    [InlineData("importe_adicional_recarga")]
    [InlineData("importe_envio")]
    [InlineData("slots_tickets_espera")]
    [InlineData("zona_horaria")]
    [InlineData("comision_porcentaje")]
    [InlineData("lotes_habilitado")]
    [InlineData("dias_alerta_vencimiento")]
    [InlineData("dias_rotacion")]
    [InlineData("dias_cobertura_objetivo")]
    [InlineData("redondeo_sugerencia_precio")]
    [InlineData("tolerancia_redondeo_pago_proveedor")]
    [InlineData("margen_minimo_costo_porcentaje")]
    public void LasDoceClavesConocidasEstanRegistradas(string clave)
    {
        var conocido = ParametroConocido.Buscar(clave);

        Assert.Equal(clave, conocido.Clave);
    }

    [Fact]
    public void ToleranciaRedondeoPagoProveedorDeclaraElDefaultEn500()
    {
        Assert.Equal(typeof(decimal), ParametroConocido.ToleranciaRedondeoPagoProveedor.TipoClr);
        Assert.Equal("500", ParametroConocido.ToleranciaRedondeoPagoProveedor.ValorPorDefecto);
    }

    [Fact]
    public void MargenMinimoCostoDeclaraElDefaultEn10YAlcanceDeCaja()
    {
        Assert.Equal(typeof(decimal), ParametroConocido.MargenMinimoCostoPorcentaje.TipoClr);
        Assert.Equal("10", ParametroConocido.MargenMinimoCostoPorcentaje.ValorPorDefecto);
        Assert.Equal(AlcanceDeParametro.Caja, ParametroConocido.MargenMinimoCostoPorcentaje.Alcance);
    }

    [Fact]
    public void ImporteEnvioDeclaraElDefaultEnCero()
    {
        Assert.Equal(typeof(decimal), ParametroConocido.ImporteEnvio.TipoClr);
        Assert.Equal("0", ParametroConocido.ImporteEnvio.ValorPorDefecto);
    }

    [Fact]
    public void LotesHabilitadoDeclaraElDefaultEnFalse()
    {
        Assert.Equal(typeof(bool), ParametroConocido.LotesHabilitado.TipoClr);
        Assert.Equal("false", ParametroConocido.LotesHabilitado.ValorPorDefecto);
    }

    [Fact]
    public void DiasAlertaVencimientoDeclaraElDefaultEn30()
    {
        Assert.Equal(typeof(int), ParametroConocido.DiasAlertaVencimiento.TipoClr);
        Assert.Equal("30", ParametroConocido.DiasAlertaVencimiento.ValorPorDefecto);
    }

    [Fact]
    public void DiasRotacionDeclaraElDefaultEn30()
    {
        Assert.Equal(typeof(int), ParametroConocido.DiasRotacion.TipoClr);
        Assert.Equal("30", ParametroConocido.DiasRotacion.ValorPorDefecto);
    }

    [Fact]
    public void DiasCoberturaObjetivoDeclaraElDefaultEn7()
    {
        Assert.Equal(typeof(int), ParametroConocido.DiasCoberturaObjetivo.TipoClr);
        Assert.Equal("7", ParametroConocido.DiasCoberturaObjetivo.ValorPorDefecto);
    }

    [Fact]
    public void RedondeoSugerenciaPrecioDeclaraElDefaultEn100()
    {
        Assert.Equal(typeof(decimal), ParametroConocido.RedondeoSugerenciaPrecio.TipoClr);
        Assert.Equal("100", ParametroConocido.RedondeoSugerenciaPrecio.ValorPorDefecto);
    }

    [Fact]
    public void ZonaHorariaDeclaraElDefaultComoStringJsonQuoteado()
    {
        Assert.Equal(typeof(string), ParametroConocido.ZonaHoraria.TipoClr);
        Assert.Equal("\"America/Argentina/Buenos_Aires\"", ParametroConocido.ZonaHoraria.ValorPorDefecto);
    }

    [Fact]
    public void ComisionPorcentajeDeclaraElDefaultEnCero()
    {
        Assert.Equal(typeof(decimal), ParametroConocido.ComisionPorcentaje.TipoClr);
        Assert.Equal("0", ParametroConocido.ComisionPorcentaje.ValorPorDefecto);
    }

    [Fact]
    public void UnaClaveDesconocidaTiraErrorDeDominio400()
    {
        var error = Assert.Throws<ErrorDominio>(() => ParametroConocido.Buscar("no_existe"));

        Assert.Equal("parametro_desconocido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void VueltoMaximoSeEliminoDelRegistroYAhoraEsUnaClaveDesconocida()
    {
        // Decisión del dueño, 2026-09-16 (ver migración QuitarVueltoMaximo): vuelto_maximo dejó
        // de ser un parámetro válido, con el mismo comportamiento que cualquier otra clave que
        // nunca existió.
        var error = Assert.Throws<ErrorDominio>(() => ParametroConocido.Buscar("vuelto_maximo"));

        Assert.Equal("parametro_desconocido", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void LaBusquedaEsInsensibleAMayusculas()
    {
        var conocido = ParametroConocido.Buscar("TOLERANCIA_PAGO");

        Assert.Same(ParametroConocido.ToleranciaPago, conocido);
    }
}
