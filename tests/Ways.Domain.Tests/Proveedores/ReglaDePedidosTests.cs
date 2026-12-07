using Ways.Domain.Common;
using Ways.Domain.Proveedores;

namespace Ways.Domain.Tests.Proveedores;

public class ReglaDePedidosTests
{
    private static ErrorDominio Rechazo(bool cualquierDia, int demora, IReadOnlyList<(int, int)>? dias)
    {
        var error = Assert.Throws<ErrorDominio>(() => ReglaDePedidos.Validar(cualquierDia, demora, dias));
        Assert.Equal(400, error.EstadoHttp);
        return error;
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(5)]
    [InlineData(7)]
    public void CualquierDiaAceptaCadaDemoraAdmitidaYNoLlevaDias(int demora)
    {
        Assert.Empty(ReglaDePedidos.Validar(cualquierDia: true, demora, dias: null));
        Assert.Empty(ReglaDePedidos.Validar(cualquierDia: true, demora, dias: []));
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(4)]
    [InlineData(6)]
    [InlineData(8)]
    public void UnaDemoraFueraDeLaListaSeRechazaEnLosDosModos(int demora)
    {
        Assert.Equal("demora_entrega_invalida", Rechazo(true, demora, null).Codigo);
        Assert.Equal("demora_entrega_invalida", Rechazo(false, demora, [(1, 2)]).Codigo);
    }

    [Fact]
    public void CualquierDiaConDiasSeRechaza()
    {
        Assert.Equal("dias_pedido_no_corresponden", Rechazo(true, 1, [(1, 2)]).Codigo);
    }

    [Fact]
    public void SinCualquierDiaHaceFaltaAlMenosUnDia()
    {
        Assert.Equal("dias_pedido_requeridos", Rechazo(false, 1, null).Codigo);
        Assert.Equal("dias_pedido_requeridos", Rechazo(false, 1, []).Codigo);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(8, 1)]
    [InlineData(1, 0)]
    [InlineData(1, 8)]
    [InlineData(-3, 2)]
    public void LosDiasDePedidoYDeEntregaVanDel1Al7(int diaPedido, int diaEntrega)
    {
        Assert.Equal("dia_invalido", Rechazo(false, 1, [(diaPedido, diaEntrega)]).Codigo);
    }

    [Fact]
    public void UnMismoPedidoYEntregaRepetidoSeRechaza()
    {
        Assert.Equal("dia_pedido_repetido", Rechazo(false, 1, [(1, 2), (3, 4), (1, 2)]).Codigo);
    }

    [Fact]
    public void UnDiaDePedidoAdmiteVariasEntregasDistintas()
    {
        var dias = ReglaDePedidos.Validar(false, 1, [(3, 5), (3, 4), (1, 2)]);

        Assert.Equal(
            [new DiaDePedidoValidado(1, 2), new DiaDePedidoValidado(3, 4), new DiaDePedidoValidado(3, 5)], dias);
    }

    [Fact]
    public void ElConjuntoVuelveOrdenadoPorDiaDePedidoYAdmiteEntregaElMismoDiaOAnterior()
    {
        var dias = ReglaDePedidos.Validar(false, 1, [(5, 5), (1, 3), (7, 1)]);

        Assert.Equal(
            [new DiaDePedidoValidado(1, 3), new DiaDePedidoValidado(5, 5), new DiaDePedidoValidado(7, 1)], dias);
    }

    [Fact]
    public void ConDiasLaDemoraSeValidaPeroNoSeUsa()
    {
        Assert.Single(ReglaDePedidos.Validar(false, 7, [(2, 4)]));
    }

    // Miércoles 12 de agosto de 2026 a las 22:30 en Buenos Aires (UTC-3) es jueves 13 a la 01:30 UTC.
    private static readonly DateTimeOffset MiercolesANocheEnArgentina = new(2026, 8, 13, 1, 30, 0, TimeSpan.Zero);

    private static TimeZoneInfo Zona(string id) => TimeZoneInfo.FindSystemTimeZoneById(id);

    [Fact]
    public void ElDiaSeCuentaEnLaZonaYNoEnUtc()
    {
        Assert.Equal(3, ReglaDePedidos.DiaIsoDeLaSemana(MiercolesANocheEnArgentina, Zona("America/Argentina/Buenos_Aires")));
        Assert.Equal(4, ReglaDePedidos.DiaIsoDeLaSemana(MiercolesANocheEnArgentina, TimeZoneInfo.Utc));
    }

    [Fact]
    public void UnaZonaAdelantadaCruzaLaMedianocheHaciaElDiaSiguiente()
    {
        // 22:30 del miércoles en Buenos Aires ya es jueves 11:30 en Tokio (UTC+9).
        Assert.Equal(4, ReglaDePedidos.DiaIsoDeLaSemana(MiercolesANocheEnArgentina, Zona("Asia/Tokyo")));
    }

    [Theory]
    [InlineData(2026, 8, 10, 3, 0, 0, 1)] // lunes 10 a las 00:00 en Buenos Aires: lunes
    [InlineData(2026, 8, 10, 2, 59, 59, 7)] // un segundo antes de esa hora: todavía domingo 9
    [InlineData(2026, 8, 16, 14, 0, 0, 7)] // domingo 16 al mediodía: 7, no 0
    [InlineData(2026, 8, 17, 2, 59, 0, 7)] // domingo 16 a las 23:59
    public void ElLimiteDeMedianocheYElDomingoSonIso(int anio, int mes, int dia, int hora, int minuto, int segundo, int esperado)
    {
        var instante = new DateTimeOffset(anio, mes, dia, hora, minuto, segundo, TimeSpan.Zero);

        Assert.Equal(esperado, ReglaDePedidos.DiaIsoDeLaSemana(instante, Zona("America/Argentina/Buenos_Aires")));
    }

    [Fact]
    public void ElOffsetDelInstanteNoCambiaElResultado()
    {
        var conOffset = new DateTimeOffset(2026, 8, 12, 22, 30, 0, TimeSpan.FromHours(-3));

        Assert.Equal(
            ReglaDePedidos.DiaIsoDeLaSemana(MiercolesANocheEnArgentina, Zona("America/Argentina/Buenos_Aires")),
            ReglaDePedidos.DiaIsoDeLaSemana(conOffset, Zona("America/Argentina/Buenos_Aires")));
    }

    [Fact]
    public void ConCompraPersonalLosRenglonesConElMismoDiaDePedidoYEntregaSeAceptan()
    {
        var dias = ReglaDePedidos.Validar(false, 1, [(3, 3), (5, 5)], seCompraPersonalmente: true);

        Assert.Equal([new DiaDePedidoValidado(3, 3), new DiaDePedidoValidado(5, 5)], dias);
    }

    [Theory]
    [InlineData(3, 4)]
    [InlineData(5, 1)]
    public void ConCompraPersonalUnDiaDeEntregaDistintoSeRechazaSinReescribirlo(int pedido, int entrega)
    {
        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDePedidos.Validar(false, 1, [(pedido, entrega)], seCompraPersonalmente: true));

        Assert.Equal("entrega_en_compra_personal", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(7)]
    public void ConCompraPersonalYCualquierDiaUnaDemoraDistintaDeCeroSeRechaza(int demora)
    {
        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDePedidos.Validar(true, demora, [], seCompraPersonalmente: true));

        Assert.Equal("entrega_en_compra_personal", error.Codigo);
    }

    [Fact]
    public void ConCompraPersonalYCualquierDiaLaDemoraCeroSeAcepta()
    {
        Assert.Empty(ReglaDePedidos.Validar(true, 0, [], seCompraPersonalmente: true));
    }

    [Fact]
    public void ConCompraPersonalUnDiaInvalidoSigueSiendoDiaInvalido()
    {
        var error = Assert.Throws<ErrorDominio>(
            () => ReglaDePedidos.Validar(false, 1, [(8, 3)], seCompraPersonalmente: true));

        Assert.Equal("dia_invalido", error.Codigo);
    }

    [Fact]
    public void SinCompraPersonalLaEntregaEnOtroDiaSigueValida()
    {
        Assert.Single(ReglaDePedidos.Validar(false, 1, [(3, 4)]));
        Assert.Empty(ReglaDePedidos.Validar(true, 3, []));
    }
}
