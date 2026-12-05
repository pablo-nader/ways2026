namespace Ways.Domain.Pagos;

/// <summary>
/// Reglas puras de lo que se muestra y se corrige sobre los pagos aplicados a una compra: el origen legible de cada pago,
/// si cuenta como conciliado y cómo se reparte el exceso de lo aplicado sobre el saldo cuando se cierra en cero.
/// </summary>
public static class ReglaDePagosAplicadosALaCompra
{
    public const string OrigenTesoreria = "Tesorería";
    public const string OrigenCajaDelTurno = "Caja del turno";
    public const string OrigenPagoACuenta = "Pago a cuenta";

    /// <summary>Una aplicación hecha después sobre un crédito del proveedor (<see cref="OrigenAplicacionPago.Aplicacion"/>) es
    /// un pago a cuenta; el resto sale de donde salió el pago.</summary>
    public static string OrigenDelPago(OrigenFondosPago origenFondos, OrigenAplicacionPago origenAplicacion) =>
        origenAplicacion == OrigenAplicacionPago.Aplicacion
            ? OrigenPagoACuenta
            : origenFondos == OrigenFondosPago.Tesoreria ? OrigenTesoreria : OrigenCajaDelTurno;

    /// <summary>La fecha con la que el pago cuenta para el libro de tesorería: la suya o, si es menor, la del cierre de su turno.</summary>
    public static DateTimeOffset FechaQueCuentaParaElLibro(DateTimeOffset fechaDelPago, DateTimeOffset? cierreDelTurno) =>
        cierreDelTurno is { } cierre && cierre < fechaDelPago ? cierre : fechaDelPago;

    /// <summary>
    /// Reparte <paramref name="exceso"/> (lo aplicado de más sobre el saldo) entre los pagos pedidos, tomándolo del último al
    /// primero por id: cada pago cede como máximo su importe pedido. Devuelve lo que cada pago deja sin aplicar a la compra.
    /// </summary>
    public static IReadOnlyDictionary<int, decimal> RepartirExceso(
        IReadOnlyList<(int IdPago, decimal Importe)> pedidas, decimal exceso)
    {
        var cedido = new Dictionary<int, decimal>();
        var pendiente = exceso;
        foreach (var (idPago, importe) in pedidas.OrderByDescending(p => p.IdPago))
        {
            if (pendiente <= 0m)
            {
                break;
            }

            var toma = Math.Min(importe, pendiente);
            cedido[idPago] = toma;
            pendiente -= toma;
        }

        return cedido;
    }
}
