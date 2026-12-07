using Ways.Domain.Common;

namespace Ways.Domain.Proveedores;

/// <summary>Un renglón del calendario de pedidos: día de pedido y día de entrega, ambos ISO (1 = lunes … 7 = domingo).</summary>
public readonly record struct DiaDePedidoValidado(int DiaPedido, int DiaEntrega);

/// <summary>Reglas puras de los pedidos y entregas de un proveedor: sin base de datos, para probarlas directo.</summary>
public static class ReglaDePedidos
{
    public const int DemoraPorDefecto = 1;

    /// <summary>Demoras de entrega admitidas, en días, para un proveedor al que se le pide cualquier día.</summary>
    public static readonly IReadOnlyList<int> DemorasAdmitidas = [0, 1, 2, 3, 5, 7];

    public static bool EsDiaIso(int dia) => dia is >= 1 and <= 7;

    /// <summary>Valida el conjunto y lo devuelve ordenado por día de pedido y de entrega. <c>cualquierDia</c> exige que no haya
    /// renglones; sin <c>cualquierDia</c> exige al menos uno, sin el mismo par (pedido, entrega) repetido y con días entre 1 y 7. Un
    /// día de pedido puede tener varias entregas distintas. La
    /// demora tiene que ser una de <see cref="DemorasAdmitidas"/> en los dos casos: es lo que la base acepta.</summary>
    public static IReadOnlyList<DiaDePedidoValidado> Validar(
        bool cualquierDia, int demoraDias, IReadOnlyList<(int DiaPedido, int DiaEntrega)>? dias)
    {
        if (!DemorasAdmitidas.Contains(demoraDias))
        {
            throw new ErrorDominio(
                "demora_entrega_invalida", "La demora de entrega tiene que ser 0, 1, 2, 3, 5 o 7 días.", 400);
        }

        var renglones = dias ?? [];

        if (cualquierDia)
        {
            if (renglones.Count > 0)
            {
                throw new ErrorDominio(
                    "dias_pedido_no_corresponden",
                    "Un proveedor al que se le pide cualquier día no lleva días de pedido.", 400);
            }

            return [];
        }

        if (renglones.Count == 0)
        {
            throw new ErrorDominio(
                "dias_pedido_requeridos", "Indicá al menos un día de pedido o marcá cualquier día.", 400);
        }

        foreach (var (diaPedido, diaEntrega) in renglones)
        {
            if (!EsDiaIso(diaPedido) || !EsDiaIso(diaEntrega))
            {
                throw new ErrorDominio(
                    "dia_invalido", "Los días de pedido y de entrega tienen que estar entre 1 (lunes) y 7 (domingo).", 400);
            }
        }

        if (renglones.Distinct().Count() != renglones.Count)
        {
            throw new ErrorDominio(
                "dia_pedido_repetido", "Un pedido y entrega no puede figurar dos veces.", 400);
        }

        return [.. renglones.OrderBy(r => r.DiaPedido).ThenBy(r => r.DiaEntrega).Select(r => new DiaDePedidoValidado(r.DiaPedido, r.DiaEntrega))];
    }

    /// <summary>Día ISO de la semana (1 = lunes … 7 = domingo) del <paramref name="instante"/> visto en la zona.</summary>
    public static int DiaIsoDeLaSemana(DateTimeOffset instante, TimeZoneInfo zona)
    {
        var local = TimeZoneInfo.ConvertTime(instante, zona);
        return local.DayOfWeek == DayOfWeek.Sunday ? 7 : (int)local.DayOfWeek;
    }
}
