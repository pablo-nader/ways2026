using Ways.Domain.Precios;

namespace Ways.Domain.Tests.Precios;

/// <summary>
/// stage-3-articulos-y-precios, Slice 2 (task 2.6, spec: precios / Margin-Based Price
/// Suggestion) — función pura, sin base de datos. Los casos de margen y costo usan múltiplo 0 (sin
/// redondeo a múltiplos) para aislar su regla; el redondeo tiene sus propios casos más abajo.
/// </summary>
public class SugeridorDePrecioTests
{
    private const decimal SinMultiplo = 0m;

    /// <summary>Spec: Grupo margin wins over proveedor margin.</summary>
    [Fact]
    public void ElMargenDeGrupoGanaAlDeProveedor()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 100m, margenGrupo: 30m, margenProveedor: 20m, SinMultiplo);

        Assert.Equal(130m, sugerido);
    }

    /// <summary>Spec: Falls back to proveedor margin without a grupo margin.</summary>
    [Fact]
    public void SinMargenDeGrupoUsaElDeProveedor()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 100m, margenGrupo: null, margenProveedor: 15m, SinMultiplo);

        Assert.Equal(115m, sugerido);
    }

    [Fact]
    public void SinCostoBaseNoHaySugerencia()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: null, margenGrupo: 30m, margenProveedor: 20m, multiploDeRedondeo: 100m);

        Assert.Null(sugerido);
    }

    [Fact]
    public void SinMargenNoHaySugerencia()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 100m, margenGrupo: null, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Null(sugerido);
    }

    [Fact]
    public void SinMultiploRedondeaADosDecimalesAlejandoDeCero()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 100m, margenGrupo: 33.335m, margenProveedor: null, SinMultiplo);

        // 100 * 1.33335 = 133.335 -> AwayFromZero redondea a 133.34, no 133.33 (banker's).
        Assert.Equal(133.34m, sugerido);
    }

    [Fact]
    public void UnMultiploNegativoTambienRedondeaADosDecimales()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 100m, margenGrupo: 33.335m, margenProveedor: null, multiploDeRedondeo: -100m);

        Assert.Equal(133.34m, sugerido);
    }

    [Fact]
    public void SubeAlMultiploSiguiente()
    {
        // 2000 * 1.4005 = 2801 -> con múltiplo 100 sube a 2900, nunca baja a 2800.
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 2000m, margenGrupo: 40.05m, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Equal(2900m, sugerido);
    }

    [Fact]
    public void UnPrecioQueYaEsMultiploNoSube()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 2900m, margenGrupo: 0m, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Equal(2900m, sugerido);
    }

    [Fact]
    public void UnCentavoPorEncimaDelMultiploSubeAlSiguiente()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 2900.01m, margenGrupo: 0m, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Equal(3000m, sugerido);
    }

    [Fact]
    public void UnResiduoMenorAMedioCentavoNoSubeElMultiplo()
    {
        // 2900.004 se redondea a 2900.00 antes de subir al múltiplo: no salta a 3000 por un resto invisible.
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 2900.004m, margenGrupo: 0m, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Equal(2900m, sugerido);
    }

    [Fact]
    public void ElRedondeoSeAplicaAlPrecioConElMargenYNoAlCosto()
    {
        // 1000 * 1.1 = 1100 -> con múltiplo 1000 sube a 2000; el costo solo quedaría en 1000.
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 1000m, margenGrupo: 10m, margenProveedor: null, multiploDeRedondeo: 1000m);

        Assert.Equal(2000m, sugerido);
    }

    [Theory]
    [InlineData(2896, 50, 2900)]
    [InlineData(2851, 50, 2900)]
    [InlineData(2850, 50, 2850)]
    public void AdmiteUnMultiploDistintoDeCien(decimal costoBase, decimal multiplo, decimal esperado)
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: costoBase, margenGrupo: 0m, margenProveedor: null, multiploDeRedondeo: multiplo);

        Assert.Equal(esperado, sugerido);
    }

    [Theory]
    [InlineData(10.3, 10.5)]
    [InlineData(10.01, 10.5)]
    [InlineData(10.0, 10.0)]
    public void AdmiteUnMultiploFraccionario(decimal costoBase, decimal esperado)
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: costoBase, margenGrupo: 0m, margenProveedor: null, multiploDeRedondeo: 0.5m);

        Assert.Equal(esperado, sugerido);
    }

    [Fact]
    public void UnPrecioMenorQueElMultiploSubeAlPrimerMultiplo()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 33.333m, margenGrupo: 20m, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Equal(100m, sugerido);
    }

    [Fact]
    public void UnPrecioCeroNoSubeAlMultiplo()
    {
        var sugerido = SugeridorDePrecio.Sugerir(
            costoBase: 0m, margenGrupo: 30m, margenProveedor: null, multiploDeRedondeo: 100m);

        Assert.Equal(0m, sugerido);
    }

    [Fact]
    public void ElDetalleInformaPrecioExactoMargenOrigenYMultiplo()
    {
        var detalle = SugeridorDePrecio.Detallar(
            costoBase: 2000m, margenGrupo: null, margenProveedor: 40.05m, multiploDeRedondeo: 100m);

        Assert.NotNull(detalle);
        Assert.Equal(2801m, detalle.PrecioExacto);
        Assert.Equal(2900m, detalle.PrecioSugerido);
        Assert.Equal(new MargenResuelto(40.05m, OrigenDelMargen.Proveedor), detalle.Margen);
        Assert.Equal(100m, detalle.MultiploDeRedondeo);
    }

    [Fact]
    public void ElMargenResueltoPrefiereElGrupo()
    {
        Assert.Equal(new MargenResuelto(30m, OrigenDelMargen.Grupo), SugeridorDePrecio.ResolverMargen(30m, 20m));
        Assert.Equal(new MargenResuelto(20m, OrigenDelMargen.Proveedor), SugeridorDePrecio.ResolverMargen(null, 20m));
        Assert.Null(SugeridorDePrecio.ResolverMargen(null, null));
    }
}
