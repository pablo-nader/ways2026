using Ways.Domain.Common;

namespace Ways.Domain.CuentaCorriente;

/// <summary>El instante que guarda un ajuste manual con fecha elegida, juzgada en la zona horaria de la empresa.</summary>
public static class ReglaDeFechaDeAjuste
{
    private static readonly DateOnly Minima = new(2000, 1, 1);

    /// <summary>Hoy (en <paramref name="zona"/>) es <paramref name="momento"/>, así el ajuste de hoy no queda antes de lo ya
    /// asentado en el día; un día pasado es su medianoche local, expresada en UTC.</summary>
    public static DateTimeOffset Instante(DateOnly fecha, DateTimeOffset momento, TimeZoneInfo zona)
    {
        var hoy = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(momento, zona).DateTime);

        if (fecha > hoy)
        {
            throw new ErrorDominio("ajuste_fecha_futura", "La fecha del ajuste no puede ser futura.", 400);
        }

        if (fecha < Minima)
        {
            throw new ErrorDominio("ajuste_fecha_invalida", "La fecha del ajuste está fuera de rango.", 400);
        }

        if (fecha == hoy)
        {
            return momento;
        }

        // GetUtcOffset y no ConvertTimeToUtc: este último revienta si la medianoche local no existe por un cambio de hora.
        var local = fecha.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        return new DateTimeOffset(local, zona.GetUtcOffset(local)).ToUniversalTime();
    }
}
