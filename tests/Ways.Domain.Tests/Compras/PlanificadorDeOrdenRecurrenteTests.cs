using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Domain.Tests.Compras;

/// <summary>Qué fechas genera un lote recurrente, sin base de datos: selección por día de la semana, extremos incluidos,
/// cruces de mes, año y año bisiesto, tope y codificación de los días.</summary>
public class PlanificadorDeOrdenRecurrenteTests
{
    // 2026-12-07 es lunes.
    private static readonly DateOnly Lunes = new(2026, 12, 7);

    private static short Dias(params int[] dias) => PlanificadorDeOrdenRecurrente.CodificarDias(dias);

    private static void ExigirRechazo(Action accion, string codigo)
    {
        var error = Assert.Throws<ErrorDominio>(accion);
        Assert.Equal(codigo, error.Codigo);
        Assert.Equal(400, error.EstadoHttp);
    }

    [Fact]
    public void ElMismoDiaDeLaSemanaGeneraUnaFechaPorSemanaConLosExtremosIncluidos()
    {
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, Lunes.AddDays(14), Dias(1));

        Assert.Equal([Lunes, Lunes.AddDays(7), Lunes.AddDays(14)], fechas);
    }

    [Fact]
    public void ElDesdeQueNoCaeEnUnDiaElegidoNoGeneraOrdenYElHastaTampoco()
    {
        // martes 8 al miércoles 16, solo lunes: el único lunes es el 14.
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes.AddDays(1), Lunes.AddDays(9), Dias(1));

        Assert.Equal([Lunes.AddDays(7)], fechas);
    }

    [Fact]
    public void UnLoteDeUnSoloDiaGeneraUnaOrdenSiEseDiaEsElElegido()
    {
        Assert.Equal([Lunes], PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, Lunes, Dias(1)));
    }

    [Fact]
    public void VariosDiasSalenEnOrdenCronologico()
    {
        // lunes 7 al domingo 13 con vie, lun y mié (pedidos desordenados): lun 7, mié 9, vie 11.
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, Lunes.AddDays(6), Dias(5, 1, 3));

        Assert.Equal([Lunes, Lunes.AddDays(2), Lunes.AddDays(4)], fechas);
    }

    [Fact]
    public void TodosLosDiasGeneranUnaFechaPorDiaDelRango()
    {
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, Lunes.AddDays(6), Dias(1, 2, 3, 4, 5, 6, 7));

        Assert.Equal(7, fechas.Count);
        Assert.Equal(Lunes, fechas[0]);
        Assert.Equal(Lunes.AddDays(6), fechas[^1]);
    }

    [Fact]
    public void ElDomingoEsElDiaSieteYNoElCero()
    {
        // domingo 13 de diciembre de 2026.
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, Lunes.AddDays(6), Dias(7));

        Assert.Equal([new DateOnly(2026, 12, 13)], fechas);
        Assert.Equal(7, PlanificadorDeOrdenRecurrente.DiaIso(new DateOnly(2026, 12, 13)));
        Assert.Equal(1, PlanificadorDeOrdenRecurrente.DiaIso(Lunes));
    }

    [Fact]
    public void ElRangoQueCruzaMesYAnioSigueElCalendario()
    {
        // 28/12/2026 (lun) al 10/01/2027: lunes y viernes.
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(new DateOnly(2026, 12, 28), new DateOnly(2027, 1, 10), Dias(1, 5));

        Assert.Equal(
            [
                new DateOnly(2026, 12, 28), new DateOnly(2027, 1, 1), new DateOnly(2027, 1, 4), new DateOnly(2027, 1, 8)
            ],
            fechas);
    }

    [Fact]
    public void ElDiaBisiestoEntraSoloCuandoExiste()
    {
        // 29/02/2028 es martes.
        Assert.Equal(
            [new DateOnly(2028, 2, 29)],
            PlanificadorDeOrdenRecurrente.FechasDelLote(new DateOnly(2028, 2, 28), new DateOnly(2028, 3, 1), Dias(2)));
        Assert.Equal(
            [new DateOnly(2027, 3, 2)],
            PlanificadorDeOrdenRecurrente.FechasDelLote(new DateOnly(2027, 2, 28), new DateOnly(2027, 3, 3), Dias(2)));
    }

    [Fact]
    public void ElTopeSeAdmiteExactoYSeRechazaConUnaMas()
    {
        var hasta = Lunes.AddDays(7 * 119);

        Assert.Equal(120, PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, hasta, Dias(1)).Count);
        ExigirRechazo(() => PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, hasta.AddDays(7), Dias(1)), "lote_demasiado_grande");
    }

    [Fact]
    public void UnRangoEnormeCortaAlPasarElTopeSinRecorrerseEntero()
    {
        ExigirRechazo(
            () => PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes, DateOnly.MaxValue, Dias(1, 2, 3, 4, 5, 6, 7)),
            "lote_demasiado_grande");
    }

    [Fact]
    public void ElHastaEnElMaximoDelCalendarioNoDesbordaLaIteracion()
    {
        var hasta = DateOnly.MaxValue;
        var fechas = PlanificadorDeOrdenRecurrente.FechasDelLote(hasta, hasta, Dias(1, 2, 3, 4, 5, 6, 7));

        Assert.Equal([hasta], fechas);
    }

    [Fact]
    public void ElDesdePosteriorAlHastaSeRechaza()
    {
        ExigirRechazo(() => PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes.AddDays(1), Lunes, Dias(1)), "lote_rango_invalido");
    }

    [Fact]
    public void UnRangoSinNingunDiaElegidoNoCreaOrdenesYSeRechaza()
    {
        // martes 8 al jueves 10, solo lunes.
        ExigirRechazo(
            () => PlanificadorDeOrdenRecurrente.FechasDelLote(Lunes.AddDays(1), Lunes.AddDays(3), Dias(1)), "lote_sin_ordenes");
    }

    [Fact]
    public void SinDiasSeRechazaYUnDiaFueraDeRangoTambien()
    {
        ExigirRechazo(() => PlanificadorDeOrdenRecurrente.CodificarDias([]), "lote_sin_dias");
        ExigirRechazo(() => PlanificadorDeOrdenRecurrente.CodificarDias([0]), "lote_dias_invalidos");
        ExigirRechazo(() => PlanificadorDeOrdenRecurrente.CodificarDias([1, 8]), "lote_dias_invalidos");
        ExigirRechazo(() => PlanificadorDeOrdenRecurrente.CodificarDias([-1]), "lote_dias_invalidos");
    }

    [Fact]
    public void LaCodificacionEsUnaMascaraDeBitsQueSeDecodificaOrdenadaYSinRepetidos()
    {
        var mascara = Dias(7, 1, 1, 3);

        Assert.Equal(0b100_0101, mascara);
        Assert.Equal([1, 3, 7], PlanificadorDeOrdenRecurrente.DecodificarDias(mascara));
        Assert.Equal(PlanificadorDeOrdenRecurrente.MascaraDeTodosLosDias, Dias(1, 2, 3, 4, 5, 6, 7));
    }
}
