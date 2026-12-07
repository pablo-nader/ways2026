using Ways.Application.Plantel;
using Ways.Domain.Pagos;
using Ways.Domain.Plantel;

namespace Ways.Application.Tests.Plantel;

public class HuellaDePagoDePersonalTests
{
    private static readonly SolicitudDePagoDePersonal Base = new(
        new DateOnly(2026, 3, 10), 1, 2, OrigenFondosPago.Tesoreria, 25m,
        [new LineaDeSolicitudDePago(5, 100m, "A"), new LineaDeSolicitudDePago(6, 50m, null)], "Detalle");

    private static string Huella(SolicitudDePagoDePersonal solicitud, int idPersonal = 9, bool delPos = false) =>
        HuellaDePagoDePersonal.Calcular(
            idPersonal, delPos, solicitud,
            ReglaDePagoDePersonal.Planificar(
                solicitud.DescuentoDeCuentaCorriente,
                solicitud.Lineas?.Select(l => (LineaDePagoDePersonal?)new LineaDePagoDePersonal(l.IdMedioPago, l.Importe, l.Referencia))
                    .ToList(),
                solicitud.OrigenFondos, solicitud.Detalle));

    private static readonly Dictionary<string, SolicitudDePagoDePersonal> Variantes = new()
    {
        [nameof(Base.Fecha)] = Base with { Fecha = null },
        [nameof(Base.IdEmpresa)] = Base with { IdEmpresa = 11 },
        [nameof(Base.IdPuntoVenta)] = Base with { IdPuntoVenta = null },
        [nameof(Base.OrigenFondos)] = Base with { OrigenFondos = OrigenFondosPago.CajaTurno },
        [nameof(Base.DescuentoDeCuentaCorriente)] = Base with { DescuentoDeCuentaCorriente = null },
        [nameof(Base.Lineas)] = Base with { Lineas = [Base.Lineas![1], Base.Lineas[0]] },
        [nameof(Base.Detalle)] = Base with { Detalle = null }
    };

    /// <summary>Un campo nuevo de la solicitud sin su variante acá rompe este test: hay que sumarlo a la huella o justificar por
    /// qué no cambia lo que se escribe (ver <see cref="LaHuellaDeUnaSolicitudFijaNoCambiaEntreVersiones"/>).</summary>
    [Fact]
    public void CadaCampoDeLaSolicitudSalvoLaClaveTieneSuVariante() =>
        Assert.Equal(
            typeof(SolicitudDePagoDePersonal).GetProperties().Select(p => p.Name)
                .Where(n => n != nameof(SolicitudDePagoDePersonal.ClaveDeIdempotencia)).Order(),
            Variantes.Keys.Order());

    [Theory]
    [InlineData(nameof(SolicitudDePagoDePersonal.Fecha))]
    [InlineData(nameof(SolicitudDePagoDePersonal.IdEmpresa))]
    [InlineData(nameof(SolicitudDePagoDePersonal.IdPuntoVenta))]
    [InlineData(nameof(SolicitudDePagoDePersonal.OrigenFondos))]
    [InlineData(nameof(SolicitudDePagoDePersonal.DescuentoDeCuentaCorriente))]
    [InlineData(nameof(SolicitudDePagoDePersonal.Lineas))]
    [InlineData(nameof(SolicitudDePagoDePersonal.Detalle))]
    public void CambiarUnCampoCambiaLaHuella(string campo) => Assert.NotEqual(Huella(Base), Huella(Variantes[campo]));

    private static readonly Dictionary<string, SolicitudDePagoDePersonal> VariantesDeUnSubcampo = new()
    {
        ["importe del descuento"] = Base with { DescuentoDeCuentaCorriente = 25.01m },
        ["medio de una línea"] = Base with { Lineas = [new LineaDeSolicitudDePago(55, 100m, "A"), Base.Lineas![1]] },
        ["importe de una línea"] = Base with { Lineas = [new LineaDeSolicitudDePago(5, 100.01m, "A"), Base.Lineas[1]] },
        ["referencia de una línea"] = Base with { Lineas = [new LineaDeSolicitudDePago(5, 100m, "B"), Base.Lineas[1]] }
    };

    [Theory]
    [InlineData("importe del descuento")]
    [InlineData("medio de una línea")]
    [InlineData("importe de una línea")]
    [InlineData("referencia de una línea")]
    public void CambiarUnSubcampoCambiaLaHuella(string subcampo) =>
        Assert.NotEqual(Huella(Base), Huella(VariantesDeUnSubcampo[subcampo]));

    [Fact]
    public void OtroEmpleadoCambiaLaHuella() => Assert.NotEqual(Huella(Base), Huella(Base, idPersonal: 10));

    [Fact]
    public void LaOtraRutaCambiaLaHuella() => Assert.NotEqual(Huella(Base), Huella(Base, delPos: true));

    /// <summary>Valor literal: las huellas ya guardadas tienen que seguir coincidiendo. Si este test falla, un reintento de un pago
    /// anterior al cambio recibiría 409; no se actualiza el literal, se corrige el cálculo.</summary>
    [Fact]
    public void LaHuellaDeUnaSolicitudFijaNoCambiaEntreVersiones()
    {
        var solicitud = new SolicitudDePagoDePersonal(
            new DateOnly(2026, 1, 2), 1, 2, OrigenFondosPago.Tesoreria, 25.50m,
            [new LineaDeSolicitudDePago(4, 150.50m, "TR-1"), new LineaDeSolicitudDePago(5, 50m, null)], "Sueldo");

        Assert.Equal("b97ddd0a041177481a6f599c82d8d3552abb227e78bf50aeb47816c5aa2d3e11", Huella(solicitud));
    }

    [Fact]
    public void LoQueEscribeLoMismoDaLaMismaHuella()
    {
        var equivalente = Base with
        {
            DescuentoDeCuentaCorriente = 25.00m,
            Lineas = [new LineaDeSolicitudDePago(5, 100.00m, " A "), new LineaDeSolicitudDePago(6, 50.00m, "  ")],
            Detalle = "  Detalle ",
            ClaveDeIdempotencia = Guid.NewGuid().ToString()
        };

        Assert.Equal(Huella(Base), Huella(equivalente));
    }
}
