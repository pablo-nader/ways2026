using Ways.Application.Listados;
using Ways.Application.Pagos;

namespace Ways.Application.Tests.Pagos;

public class OrdenDeLaGrillaDePagosTests
{
    [Fact]
    public void CadaColumnaDelEnumTieneSuClaveYCadaClaveApuntaAUnaColumnaDistinta()
    {
        var columnas = Enum.GetValues<ColumnaDeOrdenDePagos>();

        Assert.Equal(columnas.Length, ServicioDePagos.ClavesDeOrden.Count);
        Assert.Equal(columnas.Order(), ServicioDePagos.ClavesDeOrden.Values.Order());
    }

    [Fact]
    public void LasClavesSonLasNueveColumnasDeDatosDeLaGrilla()
    {
        Assert.Equal(
            ["categoria", "concepto", "destinatario", "fecha", "importe", "medio", "origen", "puntoVenta", "sinAplicar"],
            ServicioDePagos.ClavesDeOrden.Keys.Order(StringComparer.Ordinal));
    }

    [Theory]
    [InlineData("nada", null, "orden_invalido")]
    [InlineData("fecha", "arriba", "direccion_invalida")]
    [InlineData(null, "ascendente", "direccion_sin_orden")]
    public void UnOrdenODireccionInvalidosSeRechazanConCuatrocientos(string? orden, string? direccion, string codigo)
    {
        var error = Assert.Throws<Ways.Domain.Common.ErrorDominio>(
            () => OrdenDeListado.Interpretar(orden, direccion, ServicioDePagos.ClavesDeOrden));

        Assert.Equal(codigo, error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }
}
