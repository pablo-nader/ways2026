using Ways.Application.Pagos;
using Ways.Domain.Common;
using Ways.Domain.Pagos;

namespace Ways.Application.Tests.Pagos;

public class HuellaDePagoDeAdministracionTests
{
    private static readonly ComandoDePagoDeAdministracion Base = new(
        new DateOnly(2026, 3, 10), 1, 2, CategoriaPago.Proveedor, 3, 4, "Concepto", "Detalle",
        [new LineaDePago(5, 100m, "A"), new LineaDePago(6, 50m, null)], "F-1", 7,
        [new AplicacionSolicitada(8, 10m), new AplicacionSolicitada(9, 20m)]);

    private static string Huella(ComandoDePagoDeAdministracion comando) =>
        HuellaDePagoDeAdministracion.Calcular(
            comando, ReglaDeLineasDePago.Planificar(comando.Lineas), comando.Aplicaciones ?? []);

    private static readonly Dictionary<string, ComandoDePagoDeAdministracion> Variantes = new()
    {
        [nameof(Base.Fecha)] = Base with { Fecha = new DateOnly(2026, 3, 11) },
        [nameof(Base.IdEmpresa)] = Base with { IdEmpresa = 11 },
        [nameof(Base.IdPuntoVenta)] = Base with { IdPuntoVenta = null },
        [nameof(Base.Categoria)] = Base with { Categoria = CategoriaPago.Otros },
        [nameof(Base.IdProveedor)] = Base with { IdProveedor = null },
        [nameof(Base.IdArea)] = Base with { IdArea = 44 },
        [nameof(Base.Concepto)] = Base with { Concepto = "Concepto " },
        [nameof(Base.Detalle)] = Base with { Detalle = null },
        [nameof(Base.Lineas)] = Base with { Lineas = [Base.Lineas[1], Base.Lineas[0]] },
        [nameof(Base.NumeroFactura)] = Base with { NumeroFactura = "" },
        [nameof(Base.IdComprobanteCompra)] = Base with { IdComprobanteCompra = null },
        [nameof(Base.Aplicaciones)] = Base with { Aplicaciones = [new AplicacionSolicitada(8, 10.01m), new AplicacionSolicitada(9, 20m)] }
    };

    /// <summary>Un campo nuevo del comando sin su variante acá rompe este test: hay que sumarlo a la huella o justificar por qué
    /// no cambia lo que se escribe.</summary>
    [Fact]
    public void CadaCampoDelComandoSalvoLaClaveTieneSuVariante() =>
        Assert.Equal(
            typeof(ComandoDePagoDeAdministracion).GetProperties().Select(p => p.Name)
                .Where(n => n != nameof(ComandoDePagoDeAdministracion.ClaveDeIdempotencia)).Order(),
            Variantes.Keys.Order());

    [Theory]
    [InlineData(nameof(ComandoDePagoDeAdministracion.Fecha))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.IdEmpresa))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.IdPuntoVenta))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.Categoria))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.IdProveedor))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.IdArea))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.Concepto))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.Detalle))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.Lineas))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.NumeroFactura))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.IdComprobanteCompra))]
    [InlineData(nameof(ComandoDePagoDeAdministracion.Aplicaciones))]
    public void CambiarUnCampoCambiaLaHuella(string campo) => Assert.NotEqual(Huella(Base), Huella(Variantes[campo]));

    [Fact]
    public void LoQueEscribeLoMismoDaLaMismaHuella()
    {
        var equivalente = Base with
        {
            Lineas = [new LineaDePago(5, 100.00m, " A "), new LineaDePago(6, 50.00m, "  ")],
            Aplicaciones = [new AplicacionSolicitada(9, 20.00m), new AplicacionSolicitada(8, 10.00m)],
            ClaveDeIdempotencia = Guid.NewGuid().ToString()
        };

        Assert.Equal(Huella(Base), Huella(equivalente));
        Assert.Equal(Huella(Base with { Aplicaciones = null }), Huella(Base with { Aplicaciones = [] }));
    }

    [Fact]
    public void SinClaveNoHayIdempotencia() => Assert.Null(HuellaDePagoDeAdministracion.LeerClave(null));

    [Theory]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData("x")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public void UnaClavePresenteQueNoSirveSeRechaza(string clave)
    {
        var error = Assert.Throws<ErrorDominio>(() => HuellaDePagoDeAdministracion.LeerClave(clave));

        Assert.Equal("clave_de_idempotencia_invalida", error.Codigo);
    }
}
