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
    /// no cambia lo que se escribe. La huella guardada no tiene versión: el campo nuevo se agrega al final del texto y solo cuando
    /// difiere de su valor por defecto, para que un reintento que cruza un despliegue conserve su huella
    /// (ver <see cref="LaHuellaDeUnaSolicitudFijaNoCambiaEntreVersiones"/>).</summary>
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

    private static readonly Dictionary<string, ComandoDePagoDeAdministracion> VariantesDeUnSubcampo = new()
    {
        ["medio de una línea"] = Base with { Lineas = [new LineaDePago(55, 100m, "A"), Base.Lineas[1]] },
        ["importe de una línea"] = Base with { Lineas = [new LineaDePago(5, 100.01m, "A"), Base.Lineas[1]] },
        ["referencia de una línea"] = Base with { Lineas = [new LineaDePago(5, 100m, "B"), Base.Lineas[1]] },
        // La compra 7 sigue ordenando antes que la 9: solo cambia el id, no el orden de los importes.
        ["compra de una aplicación"] = Base with { Aplicaciones = [new AplicacionSolicitada(7, 10m), new AplicacionSolicitada(9, 20m)] },
        ["importe de una aplicación"] = Base with { Aplicaciones = [new AplicacionSolicitada(8, 10m), new AplicacionSolicitada(9, 20.01m)] }
    };

    [Theory]
    [InlineData("medio de una línea")]
    [InlineData("importe de una línea")]
    [InlineData("referencia de una línea")]
    [InlineData("compra de una aplicación")]
    [InlineData("importe de una aplicación")]
    public void CambiarUnSubcampoCambiaLaHuella(string subcampo) =>
        Assert.NotEqual(Huella(Base), Huella(VariantesDeUnSubcampo[subcampo]));

    /// <summary>Valor literal: las huellas ya guardadas tienen que seguir coincidiendo. Si este test falla, un reintento de un alta
    /// anterior al cambio recibiría 409; no se actualiza el literal, se corrige el cálculo. Un campo nuevo queda en su valor por
    /// defecto en esta solicitud.</summary>
    [Fact]
    public void LaHuellaDeUnaSolicitudFijaNoCambiaEntreVersiones()
    {
        var solicitud = new ComandoDePagoDeAdministracion(
            new DateOnly(2026, 1, 2), 1, 2, CategoriaPago.Proveedor, 3, null, "Pago", null,
            [new LineaDePago(4, 150.50m, "TR-1"), new LineaDePago(5, 50m, null)], "A-1", null,
            [new AplicacionSolicitada(6, 200.50m)]);

        Assert.Equal("d6dc113f0754d2b430e9db46fe352729cfa023fe82cfe606f64f97d492c85cad", Huella(solicitud));
    }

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
