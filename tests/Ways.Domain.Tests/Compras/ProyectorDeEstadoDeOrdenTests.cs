using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

/// <summary>Reglas puras del ciclo de vida de la orden de compra: proyección desde el libro de recepción y
/// transiciones admitidas por cada estado, sin base de datos.</summary>
public class ProyectorDeEstadoDeOrdenTests
{
    // estadoActual × hayRecepcion × completa: los tres estados no terminales cruzados con los dos booleanos.
    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, false, false, EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Pendiente, false, true, EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Pendiente, true, false, EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Pendiente, true, true, EstadoOrdenCompra.Recibida)]
    [InlineData(EstadoOrdenCompra.Parcial, false, false, EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Parcial, false, true, EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Parcial, true, false, EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Parcial, true, true, EstadoOrdenCompra.Recibida)]
    [InlineData(EstadoOrdenCompra.Recibida, false, false, EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Recibida, false, true, EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Recibida, true, false, EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Recibida, true, true, EstadoOrdenCompra.Recibida)]
    public void LaMatrizDeVerdadCompletaProyectaElEstadoEsperado(
        EstadoOrdenCompra estadoActual, bool hayRecepcion, bool completa, EstadoOrdenCompra esperado)
    {
        Assert.Equal(esperado, ProyectorDeEstadoDeOrden.Proyectar(estadoActual, hayRecepcion, completa));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public void AnuladaEsTerminalSeaCualSeaElLibro(bool hayRecepcion, bool completa)
    {
        Assert.Equal(
            EstadoOrdenCompra.Anulada,
            ProyectorDeEstadoDeOrden.Proyectar(EstadoOrdenCompra.Anulada, hayRecepcion, completa));
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, true)]
    [InlineData(EstadoOrdenCompra.Parcial, false)]
    [InlineData(EstadoOrdenCompra.Recibida, false)]
    [InlineData(EstadoOrdenCompra.Anulada, false)]
    public void EditarYAnularSoloAdmitenPendiente(EstadoOrdenCompra estado, bool admitida)
    {
        Assert.Equal(admitida, ProyectorDeEstadoDeOrden.AdmiteEdicion(estado));
        Assert.Equal(admitida, ProyectorDeEstadoDeOrden.AdmiteAnulacion(estado));
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, true)]
    [InlineData(EstadoOrdenCompra.Parcial, true)]
    [InlineData(EstadoOrdenCompra.Recibida, true)]
    [InlineData(EstadoOrdenCompra.Anulada, false)]
    public void UnaOrdenAdmiteOtraCompraEnCualquierEstadoSalvoAnulada(EstadoOrdenCompra estado, bool admitida) =>
        Assert.Equal(admitida, ProyectorDeEstadoDeOrden.AdmiteNuevaRecepcion(estado));

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, false, false)]
    [InlineData(EstadoOrdenCompra.Pendiente, true, true)]
    [InlineData(EstadoOrdenCompra.Parcial, true, false)]
    [InlineData(EstadoOrdenCompra.Recibida, true, true)]
    public void LaMarcaManualProyectaRecibidaSeaCualSeaElLibro(
        EstadoOrdenCompra estadoActual, bool hayRecepcion, bool completa)
    {
        Assert.Equal(
            EstadoOrdenCompra.Recibida,
            ProyectorDeEstadoDeOrden.Proyectar(estadoActual, hayRecepcion, completa, recibidaManual: true));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, true)]
    public void AnuladaGanaSobreLaMarcaManual(bool hayRecepcion, bool completa)
    {
        Assert.Equal(
            EstadoOrdenCompra.Anulada,
            ProyectorDeEstadoDeOrden.Proyectar(EstadoOrdenCompra.Anulada, hayRecepcion, completa, recibidaManual: true));
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, false, DecisionDeMarcaManual.Marcar)]
    [InlineData(EstadoOrdenCompra.Parcial, false, DecisionDeMarcaManual.Marcar)]
    [InlineData(EstadoOrdenCompra.Recibida, false, DecisionDeMarcaManual.YaRecibidaPorCompras)]
    [InlineData(EstadoOrdenCompra.Recibida, true, DecisionDeMarcaManual.YaMarcada)]
    [InlineData(EstadoOrdenCompra.Anulada, false, DecisionDeMarcaManual.Anulada)]
    [InlineData(EstadoOrdenCompra.Anulada, true, DecisionDeMarcaManual.Anulada)]
    public void DecidirMarcaCubreLosEstadosYLaMarcaPrevia(
        EstadoOrdenCompra estado, bool recibidaManual, DecisionDeMarcaManual esperada)
    {
        Assert.Equal(esperada, ProyectorDeEstadoDeOrden.DecidirMarca(estado, recibidaManual));
    }

    [Fact]
    public void SoloSeDesmarcaLoMarcadoALaMano()
    {
        Assert.True(ProyectorDeEstadoDeOrden.AdmiteDesmarcar(true));
        Assert.False(ProyectorDeEstadoDeOrden.AdmiteDesmarcar(false));
    }

    [Fact]
    public void ElEnumConservaElOrdenDelTipoNativo()
    {
        Assert.Equal(
            [EstadoOrdenCompra.Pendiente, EstadoOrdenCompra.Parcial, EstadoOrdenCompra.Recibida, EstadoOrdenCompra.Anulada],
            Enum.GetValues<EstadoOrdenCompra>());
    }

    [Fact]
    public void HayRecepcionExigeNetoPositivoEnAlgunArticuloYNoCuentaConceptosNiNetosEnCeroONegativos()
    {
        Assert.True(ProyectorDeEstadoDeOrden.HayRecepcion([(1, 5m)]));
        Assert.True(ProyectorDeEstadoDeOrden.HayRecepcion([(1, 5m), (2, -3m)]));
        Assert.False(ProyectorDeEstadoDeOrden.HayRecepcion([]));
        Assert.False(ProyectorDeEstadoDeOrden.HayRecepcion([(null, 1m)]));
        Assert.False(ProyectorDeEstadoDeOrden.HayRecepcion([(1, 5m), (1, -5m)]));
        Assert.False(ProyectorDeEstadoDeOrden.HayRecepcion([(1, -2m)]));
    }
}
