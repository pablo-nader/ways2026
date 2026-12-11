using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

public class CalendarioDePedidosTests
{
    // 30 de noviembre de 2026 es lunes.
    private static readonly DateOnly Lunes = new(2026, 11, 30);

    [Theory]
    [InlineData(0)]
    [InlineData(3)]
    [InlineData(6)]
    public void LaSemanaEmpiezaElLunes(int desplazamiento) =>
        Assert.Equal(Lunes, CalendarioDePedidos.InicioDeSemana(Lunes.AddDays(desplazamiento)));

    [Theory]
    [InlineData("1999-12-31")]
    [InlineData("2101-01-01")]
    [InlineData("0001-01-01")]
    [InlineData("9999-12-31")]
    public void UnaFechaFueraDeRangoSeRechaza(string fecha)
    {
        var error = Assert.Throws<ErrorDominio>(() => CalendarioDePedidos.InicioDeSemana(DateOnly.Parse(fecha)));

        Assert.Equal("fecha_invalida", error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Theory]
    [InlineData("2000-01-01", "1999-12-27")]
    [InlineData("2100-12-31", "2100-12-27")]
    public void LosExtremosDelRangoSeAceptan(string fecha, string lunes) =>
        Assert.Equal(DateOnly.Parse(lunes), CalendarioDePedidos.InicioDeSemana(DateOnly.Parse(fecha)));

    [Fact]
    public void LosDiasIsoVanDeLunesUnoADomingoSiete() =>
        Assert.Equal([1, 2, 3, 4, 5, 6, 7], Enumerable.Range(0, 7).Select(i => CalendarioDePedidos.DiaIso(Lunes.AddDays(i))));

    [Theory]
    [InlineData(0, 1, 0)]  // lunes → lunes: el mismo día
    [InlineData(0, 2, 1)]  // lunes → martes
    [InlineData(0, 7, 6)]  // lunes → domingo
    [InlineData(4, 1, 7)]  // viernes → lunes de la semana siguiente
    [InlineData(6, 6, 12)] // domingo → sábado siguiente
    public void LaEntregaEsLaProximaOcurrenciaDelDiaDeEntrega(int pedido, int diaEntrega, int entrega) =>
        Assert.Equal(Lunes.AddDays(entrega), CalendarioDePedidos.FechaDeEntrega(Lunes.AddDays(pedido), diaEntrega));

    [Fact]
    public void SoloTocanLasReglasDelDiaDePedido()
    {
        ReglaDeCalendario[] reglas = [new(10, 1, 2), new(20, 2, 1), new(30, 1, 1)];

        var pedidos = CalendarioDePedidos.PedidosDelDia(Lunes, reglas, []);

        Assert.Equal(
            [new PedidoPlanificado(10, Lunes.AddDays(1), null), new PedidoPlanificado(30, Lunes, null)], pedidos);
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente)]
    [InlineData(EstadoOrdenCompra.Parcial)]
    [InlineData(EstadoOrdenCompra.Recibida)]
    public void UnaOrdenNoAnuladaDelProveedorConLaFechaDeEntregaDaElPedidoPorHecho(EstadoOrdenCompra estado)
    {
        var orden = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(1), estado);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [orden]));

        Assert.Equal(orden, pedido.Orden);
    }

    [Theory]
    [InlineData(11, 1, EstadoOrdenCompra.Pendiente)] // otro proveedor
    [InlineData(10, 0, EstadoOrdenCompra.Pendiente)] // un día antes
    [InlineData(10, 2, EstadoOrdenCompra.Pendiente)] // un día después
    [InlineData(10, 8, EstadoOrdenCompra.Pendiente)] // el mismo día de la semana siguiente
    [InlineData(10, 1, EstadoOrdenCompra.Anulada)]
    public void CualquierOtraOrdenDejaElPedidoPorHacer(int idProveedor, int desplazamiento, EstadoOrdenCompra estado)
    {
        var orden = new OrdenDelCalendario(5, 39, idProveedor, Lunes.AddDays(desplazamiento), estado);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [orden]));

        Assert.Null(pedido.Orden);
    }

    [Fact]
    public void UnProveedorConDosEntregasSinOrdenCuentaUnPedidoPorHacer()
    {
        var pedidos = CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2), new(10, 1, 3), new(20, 1, 1)], []);

        Assert.Equal(3, pedidos.Count);
        Assert.Equal(2, CalendarioDePedidos.ContarProveedoresConPedidoPorHacer(pedidos));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    public void UnaOrdenEnCualquieraDeLasEntregasDaElPedidoDelProveedorPorHecho(int desplazamiento)
    {
        var orden = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(desplazamiento), EstadoOrdenCompra.Pendiente);

        var pedidos = CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2), new(10, 1, 3)], [orden]);

        Assert.Equal(2, pedidos.Count);
        Assert.Equal(0, CalendarioDePedidos.ContarProveedoresConPedidoPorHacer(pedidos));
    }

    [Fact]
    public void ConVariasOrdenesQueCoincidenGanaLaMasVieja()
    {
        var entrega = Lunes.AddDays(1);
        OrdenDelCalendario[] ordenes =
        [
            new(9, 41, 10, entrega, EstadoOrdenCompra.Pendiente),
            new(3, 40, 10, entrega, EstadoOrdenCompra.Anulada),
            new(7, 39, 10, entrega, EstadoOrdenCompra.Recibida)
        ];

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], ordenes));

        Assert.Equal(7, pedido.Orden!.Value.Id);
    }

    [Theory]
    [InlineData(EstadoOrdenCompra.Pendiente, true)]
    [InlineData(EstadoOrdenCompra.Parcial, true)]
    [InlineData(EstadoOrdenCompra.Recibida, false)]
    [InlineData(EstadoOrdenCompra.Anulada, false)]
    public void SoloLasPendientesYParcialesSonEntregasPorVenir(EstadoOrdenCompra estado, bool esperado) =>
        Assert.Equal(esperado, CalendarioDePedidos.EsEntregaPendiente(estado));

    private static MarcaSinPedido Marca(int idProveedor, DateOnly fecha) =>
        new(idProveedor, fecha, IdUsuario: 3, new DateTimeOffset(2026, 11, 30, 12, 0, 0, TimeSpan.Zero));

    [Fact]
    public void UnaMarcaSinPedidoSeCopiaATodasLasEntregasDelProveedorEseDia()
    {
        var marca = Marca(10, Lunes);

        var pedidos = CalendarioDePedidos.PedidosDelDia(
            Lunes, [new(10, 1, 2), new(10, 1, 3), new(20, 1, 1)], [], [marca]);

        Assert.Equal([marca, marca, null], pedidos.Select(p => p.SinPedido));
    }

    [Fact]
    public void UnProveedorMarcadoNoCuentaComoPedidoPorHacerPeroLosDemasSi()
    {
        var pedidos = CalendarioDePedidos.PedidosDelDia(
            Lunes, [new(10, 1, 2), new(10, 1, 3), new(20, 1, 1)], [], [Marca(10, Lunes)]);

        Assert.Equal(1, CalendarioDePedidos.ContarProveedoresConPedidoPorHacer(pedidos));
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(1)]
    public void UnaMarcaDeOtroDiaNoAfectaElPedido(int desplazamiento)
    {
        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(
            Lunes, [new(10, 1, 2)], [], [Marca(10, Lunes.AddDays(desplazamiento))]));

        Assert.Null(pedido.SinPedido);
        Assert.Equal(1, CalendarioDePedidos.ContarProveedoresConPedidoPorHacer([pedido]));
    }

    [Fact]
    public void UnaOrdenEnCualquieraDeLasEntregasGanaSobreLaMarcaEnTodasEllas()
    {
        var orden = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(2), EstadoOrdenCompra.Pendiente);

        var pedidos = CalendarioDePedidos.PedidosDelDia(
            Lunes, [new(10, 1, 2), new(10, 1, 3)], [orden], [Marca(10, Lunes)]);

        Assert.All(pedidos, p => Assert.Null(p.SinPedido));
        Assert.Equal(0, CalendarioDePedidos.ContarProveedoresConPedidoPorHacer(pedidos));
    }

    [Fact]
    public void UnaOrdenAnuladaNoGanaSobreLaMarca()
    {
        var anulada = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(1), EstadoOrdenCompra.Anulada);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(
            Lunes, [new(10, 1, 2)], [anulada], [Marca(10, Lunes)]));

        Assert.NotNull(pedido.SinPedido);
        Assert.Null(pedido.Orden);
    }

    [Fact]
    public void UnaOrdenConLaFechaDePedidoDelDiaDaElPedidoPorHechoAunqueSeHayaMovidoLaEntrega()
    {
        var movida = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(4), EstadoOrdenCompra.Pendiente, Lunes);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [movida]));

        Assert.Equal(movida, pedido.Orden);
    }

    [Fact]
    public void UnaOrdenConFechaDePedidoDeOtroDiaNoDaElPedidoPorHechoAunqueCoincidaLaEntrega()
    {
        var deOtroDia = new OrdenDelCalendario(
            5, 39, 10, Lunes.AddDays(1), EstadoOrdenCompra.Pendiente, Lunes.AddDays(-7));

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [deOtroDia]));

        Assert.Null(pedido.Orden);
    }

    [Fact]
    public void SinFechaDePedidoLaOrdenSigueComparandoPorLaFechaDeEntrega()
    {
        var sinFecha = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(1), EstadoOrdenCompra.Pendiente, null);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [sinFecha]));

        Assert.Equal(sinFecha, pedido.Orden);
    }

    [Fact]
    public void UnaOrdenAnuladaConLaFechaDePedidoNoDaElPedidoPorHecho()
    {
        var anulada = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(1), EstadoOrdenCompra.Anulada, Lunes);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [anulada]));

        Assert.Null(pedido.Orden);
    }

    [Fact]
    public void UnaOrdenConFechaDePedidoDaPorHechasTodasLasEntregasDelProveedorEseDia()
    {
        var orden = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(5), EstadoOrdenCompra.Pendiente, Lunes);

        var pedidos = CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2), new(10, 1, 3)], [orden]);

        Assert.All(pedidos, p => Assert.Equal(orden, p.Orden));
        Assert.Equal(0, CalendarioDePedidos.ContarProveedoresConPedidoPorHacer(pedidos));
    }

    [Fact]
    public void UnaOrdenPorFechaDePedidoYOtraPorEntregaGanaLaMasVieja()
    {
        var porFecha = new OrdenDelCalendario(9, 41, 10, Lunes.AddDays(4), EstadoOrdenCompra.Pendiente, Lunes);
        var porEntrega = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(1), EstadoOrdenCompra.Pendiente);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(Lunes, [new(10, 1, 2)], [porFecha, porEntrega]));

        Assert.Equal(porEntrega, pedido.Orden);
    }

    [Fact]
    public void UnaOrdenConFechaDePedidoGanaSobreLaMarcaSinPedido()
    {
        var movida = new OrdenDelCalendario(5, 39, 10, Lunes.AddDays(4), EstadoOrdenCompra.Pendiente, Lunes);

        var pedido = Assert.Single(CalendarioDePedidos.PedidosDelDia(
            Lunes, [new(10, 1, 2)], [movida], [Marca(10, Lunes)]));

        Assert.Equal(movida, pedido.Orden);
        Assert.Null(pedido.SinPedido);
    }
}
