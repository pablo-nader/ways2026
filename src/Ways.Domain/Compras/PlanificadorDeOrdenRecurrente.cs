using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>
/// Qué órdenes genera un lote recurrente: una por cada fecha del rango cuyo día de la semana fue elegido. Puro, sobre
/// <see cref="DateOnly"/> (sin zona ni horario de verano). Los días viajan como número ISO (1 = lunes ... 7 = domingo) y se
/// guardan como máscara de bits (<c>1 &lt;&lt; (dia - 1)</c>).
/// </summary>
public static class PlanificadorDeOrdenRecurrente
{
    /// <summary>Tope de órdenes que crea un lote en una sola operación (todas se generan por adelantado).</summary>
    public const int TopeDeOrdenes = 120;

    public const short MascaraDeTodosLosDias = 0b111_1111;

    /// <summary>400 <c>lote_sin_dias</c> sin ningún día y 400 <c>lote_dias_invalidos</c> con un número fuera de 1 a 7. Un día
    /// repetido cuenta una sola vez.</summary>
    public static short CodificarDias(IEnumerable<int>? dias)
    {
        var mascara = 0;
        var hay = false;

        foreach (var dia in dias ?? [])
        {
            if (dia is < 1 or > 7)
            {
                throw new ErrorDominio(
                    "lote_dias_invalidos", "Los días son números de 1 (lunes) a 7 (domingo).", 400);
            }

            mascara |= 1 << (dia - 1);
            hay = true;
        }

        return hay
            ? (short)mascara
            : throw new ErrorDominio("lote_sin_dias", "El lote necesita al menos un día de la semana.", 400);
    }

    /// <summary>Los días ISO de la máscara, en orden ascendente.</summary>
    public static IReadOnlyList<int> DecodificarDias(short mascara) =>
        Enumerable.Range(1, 7).Where(d => (mascara & (1 << (d - 1))) != 0).ToList();

    public static int DiaIso(DateOnly fecha) => ((int)fecha.DayOfWeek + 6) % 7 + 1;

    /// <summary>Las fechas del lote, en orden cronológico, extremos incluidos. 400 <c>lote_rango_invalido</c> si
    /// <paramref name="desde"/> es posterior a <paramref name="hasta"/>; 400 <c>lote_sin_ordenes</c> si ninguna fecha del
    /// rango cae en un día elegido; 400 <c>lote_demasiado_grande</c> si superan <paramref name="tope"/>. Corta al pasar el
    /// tope, así que un rango enorme no se recorre entero.</summary>
    public static IReadOnlyList<DateOnly> FechasDelLote(
        DateOnly desde, DateOnly hasta, short mascaraDeDias, int tope = TopeDeOrdenes)
    {
        if (desde > hasta)
        {
            throw new ErrorDominio("lote_rango_invalido", "La fecha desde no puede ser posterior a la fecha hasta.", 400);
        }

        var fechas = new List<DateOnly>();

        for (var numeroDeDia = desde.DayNumber; numeroDeDia <= hasta.DayNumber; numeroDeDia++)
        {
            var dia = DateOnly.FromDayNumber(numeroDeDia);

            if ((mascaraDeDias & (1 << (DiaIso(dia) - 1))) == 0)
            {
                continue;
            }

            if (fechas.Count == tope)
            {
                throw new ErrorDominio(
                    "lote_demasiado_grande", $"Un lote no puede crear más de {tope} órdenes de compra.", 400);
            }

            fechas.Add(dia);
        }

        return fechas.Count > 0
            ? fechas
            : throw new ErrorDominio(
                "lote_sin_ordenes", "Ninguna fecha del rango cae en los días elegidos: el lote no crearía órdenes.", 400);
    }
}
