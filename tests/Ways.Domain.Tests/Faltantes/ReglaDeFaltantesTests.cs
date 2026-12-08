using Ways.Domain.Common;
using Ways.Domain.Faltantes;

namespace Ways.Domain.Tests.Faltantes;

public class ReglaDeFaltantesTests
{
    private static readonly Guid IdLocal = Guid.NewGuid();

    [Theory]
    [InlineData("Yerba Suave", "yerba suave")]
    [InlineData("  AZÚCAR   impalpable ", "azucar impalpable")]
    [InlineData("Azúcar", "azucar")]
    [InlineData("pañales\txg\n", "pañales xg")]
    [InlineData("CAÑA", "caña")]
    [InlineData("can\u0303a", "caña")]
    [InlineData("Cana", "cana")]
    [InlineData("São", "sao")]
    [InlineData("   ", "")]
    public void NormalizarTextoQuitaMayusculasAcentosYEspaciosRepetidos(string texto, string esperado) =>
        Assert.Equal(esperado, ReglaDeFaltantes.NormalizarTexto(texto));

    // En código y no en InlineData: los argumentos de un atributo se guardan en UTF-8 y no conservan un sustituto suelto.
    [Fact]
    public void NormalizarTextoNoLanzaAnteLoQueStringNormalizeRechaza()
    {
        Assert.Equal("cafe\uFFFD", ReglaDeFaltantes.NormalizarTexto("Café\uFFFE"));
        Assert.Equal("cafe\uFFFD", ReglaDeFaltantes.NormalizarTexto("Café\uD800"));
    }

    [Fact]
    public void UnTextoLibreLlegaRecortadoYSinArticulo()
    {
        var pedido = ReglaDeFaltantes.Validar(IdLocal, null, "  Yerba  ", "  la verde  ");

        Assert.Equal(new PedidoDeFaltante(IdLocal, null, "Yerba", "la verde"), pedido);
    }

    [Fact]
    public void UnArticuloConTextoYObservacionEnBlancoLosDejaEnNulo()
    {
        var pedido = ReglaDeFaltantes.Validar(IdLocal, 7, "   ", "  ");

        Assert.Equal(new PedidoDeFaltante(IdLocal, 7, null, null), pedido);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(null, "   ")]
    [InlineData(7, "Yerba")]
    public void HaceFaltaExactamenteUnoEntreArticuloYTexto(int? idArticulo, string? texto)
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDeFaltantes.Validar(IdLocal, idArticulo, texto, null));

        Assert.Equal(("faltante_articulo_o_texto", 400), (error.Codigo, error.EstadoHttp));
    }

    [Fact]
    public void UnIdLocalVacioSeRechaza()
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDeFaltantes.Validar(Guid.Empty, null, "Yerba", null));

        Assert.Equal("id_local_invalido", error.Codigo);
    }

    [Fact]
    public void ElTextoAdmite150CaracteresYNiUnoMas()
    {
        Assert.Equal(150, ReglaDeFaltantes.Validar(IdLocal, null, new string('a', 150), null).Texto!.Length);

        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDeFaltantes.Validar(IdLocal, null, new string('a', 151), null));

        Assert.Equal("texto_demasiado_largo", error.Codigo);
    }

    [Fact]
    public void LaObservacionAdmite255CaracteresYNiUnoMas()
    {
        Assert.Equal(255, ReglaDeFaltantes.Validar(IdLocal, 1, null, new string('a', 255)).Observacion!.Length);

        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDeFaltantes.Validar(IdLocal, 1, null, new string('a', 256)));

        Assert.Equal("observacion_demasiado_larga", error.Codigo);
    }

    [Fact]
    public void LaFechaFuturaSeRecortaAAhoraYLaPasadaSeConservaEnUtc()
    {
        var ahora = new DateTimeOffset(2026, 12, 7, 15, 0, 0, TimeSpan.Zero);
        var ayer = new DateTimeOffset(2026, 12, 6, 22, 0, 0, TimeSpan.FromHours(-3));

        Assert.Equal(ahora, ReglaDeFaltantes.FechaDeCarga(null, ahora));
        Assert.Equal(ahora, ReglaDeFaltantes.FechaDeCarga(ahora.AddSeconds(1), ahora));

        var conservada = ReglaDeFaltantes.FechaDeCarga(ayer, ahora);
        Assert.Equal(ayer, conservada);
        Assert.Equal(TimeSpan.Zero, conservada.Offset);
    }

    [Theory]
    [InlineData(null, EstadoDeFaltante.Pendientes)]
    [InlineData("pendientes", EstadoDeFaltante.Pendientes)]
    [InlineData("repuestos", EstadoDeFaltante.Repuestos)]
    [InlineData("todos", EstadoDeFaltante.Todos)]
    public void ElEstadoDelFiltroSeLeeDeSuNombre(string? estado, EstadoDeFaltante esperado) =>
        Assert.Equal(esperado, ReglaDeFaltantes.LeerEstado(estado));

    [Theory]
    [InlineData("")]
    [InlineData("1")]
    [InlineData("anulados")]
    public void UnEstadoDesconocidoSeRechaza(string estado) =>
        Assert.Equal("estado_invalido", Assert.Throws<ErrorDominio>(() => ReglaDeFaltantes.LeerEstado(estado)).Codigo);
}
