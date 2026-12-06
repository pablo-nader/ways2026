using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Articulos;
using Ways.Application.Precios;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Precios;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeFamilias;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>POST /api/articulos/guardado</c> y <c>PUT /api/articulos/{id}/guardado</c> contra Postgres real: datos, disponibilidad,
/// códigos de barra, códigos de proveedor y precios en UNA transacción. Cada prueba de rechazo afirma, además del código,
/// que no quedó nada escrito.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosGuardadoCompletoTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeFamilias apoyo = new(fixture);

    private static AltaArticulo Alta(Entorno e, string nombre, int? idFamilia = null, string? nombreFamiliaNueva = null)
    {
        var v = ValoresBase(e);

        return new AltaArticulo(
            CodigoInterno: null, Nombre: nombre, Descripcion: null, IdArea: v.IdArea, IdCategoria: v.IdCategoria,
            IdMarca: null, IdGrupo: v.IdGrupo, IdProveedorHabitual: v.IdProveedorHabitual, IdAlicuotaIva: v.IdAlicuotaIva,
            UnidadVenta: v.UnidadVenta, UnidadesPorBulto: v.UnidadesPorBulto, EsProducto: v.EsProducto,
            CostoLista: v.CostoLista, CostoListaPor: v.CostoListaPor, CostoListaIncluyeIva: v.CostoListaIncluyeIva,
            DescuentoProveedor: v.DescuentoProveedor, ImpuestoInterno: v.ImpuestoInterno, ControlaLote: v.ControlaLote,
            AcumulaEnVenta: v.AcumulaEnVenta, IdFamilia: idFamilia, NombreFamiliaNueva: nombreFamiliaNueva);
    }

    private static EdicionArticulo Edicion(Entorno e, string nombre, AlcanceDeFamilia? alcance = null)
    {
        var v = ValoresBase(e);

        return new EdicionArticulo(
            Nombre: nombre, Descripcion: null, IdArea: v.IdArea, IdCategoria: v.IdCategoria, IdMarca: null,
            IdGrupo: v.IdGrupo, IdProveedorHabitual: v.IdProveedorHabitual, IdAlicuotaIva: v.IdAlicuotaIva,
            UnidadVenta: v.UnidadVenta, UnidadesPorBulto: v.UnidadesPorBulto, EsProducto: v.EsProducto,
            CostoLista: v.CostoLista, DescuentoProveedor: v.DescuentoProveedor, DisponibleParaTodas: true,
            IdsEmpresas: null, Activo: true, ControlaLote: v.ControlaLote, AcumulaEnVenta: v.AcumulaEnVenta,
            Alcance: alcance, CostoListaPor: v.CostoListaPor, CostoListaIncluyeIva: v.CostoListaIncluyeIva,
            ImpuestoInterno: v.ImpuestoInterno);
    }

    private static Task<HttpResponseMessage> PostAsync(HttpClient cliente, GuardadoDeAltaDeArticulo pedido) =>
        cliente.PostAsJsonAsync("/api/articulos/guardado", pedido, OpcionesJson);

    private static Task<HttpResponseMessage> PutAsync(HttpClient cliente, int id, GuardadoDeEdicionDeArticulo pedido) =>
        cliente.PutAsJsonAsync($"/api/articulos/{id}/guardado", pedido, OpcionesJson);

    private static async Task<ArticuloListado> LeerDetalleAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        Assert.Equal(esperado, respuesta.StatusCode);

        return (await respuesta.Content.ReadFromJsonAsync<ArticuloListado>(OpcionesJson))!;
    }

    private static async Task AssertProblemaAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        Assert.Equal(estado, respuesta.StatusCode);
        Assert.Equal(codigo, (await ProblemaAsync(respuesta)).Codigo);
    }

    private static string Unico(string prefijo) => $"{prefijo}{Guid.NewGuid().ToString("N")[..10]}";

    private static DateTimeOffset FechaFutura(int dias) =>
        new DateTimeOffset(DateTimeOffset.UtcNow.AddDays(dias).Date, TimeSpan.Zero).AddHours(9);

    private WaysDbContextDePrueba Base() => new(fixture);

    /// <summary>Lecturas de la base desde un contexto nuevo de plataforma, nunca el que escribió.</summary>
    private sealed class WaysDbContextDePrueba(WaysApiFixture fixture)
    {
        public async Task<List<Precio>> PreciosAsync(int idArticulo)
        {
            await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

            return await db.Precios.IgnoreQueryFilters().AsNoTracking()
                .Where(p => p.IdArticulo == idArticulo && p.DeletedAt == null)
                .OrderBy(p => p.IdListaPrecio).ThenBy(p => p.VigenteDesde).ThenBy(p => p.Id)
                .ToListAsync();
        }

        public async Task<int> ContarPreciosAsync(int idTenant)
        {
            await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

            return await db.Precios.IgnoreQueryFilters().CountAsync(p => p.IdTenant == idTenant);
        }

        public async Task<List<string>> CodigosBarraVivosAsync(int idArticulo)
        {
            await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

            return await db.CodigosBarra.IgnoreQueryFilters()
                .Where(c => c.IdArticulo == idArticulo && c.DeletedAt == null)
                .OrderBy(c => c.Codigo).Select(c => c.Codigo).ToListAsync();
        }

        public async Task<List<(int Id, int IdProveedor, string Codigo, bool Vivo)>> CodigosProveedorAsync(int idArticulo)
        {
            await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

            var filas = await db.CodigosProveedor.IgnoreQueryFilters()
                .Where(c => c.IdArticulo == idArticulo)
                .OrderBy(c => c.Id)
                .Select(c => new { c.Id, c.IdProveedor, c.Codigo, Vivo = c.DeletedAt == null })
                .ToListAsync();

            return [.. filas.Select(f => (f.Id, f.IdProveedor, f.Codigo, f.Vivo))];
        }

        public async Task<int> ContarArticulosAsync(int idTenant, string nombre)
        {
            await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

            return await db.Articulos.IgnoreQueryFilters().CountAsync(a => a.IdTenant == idTenant && a.Nombre == nombre);
        }

        public async Task<int> ContarFamiliasAsync(int idTenant)
        {
            await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

            return await db.Familias.IgnoreQueryFilters().CountAsync(f => f.IdTenant == idTenant);
        }
    }

    private static async Task AgregarCodigoBarraAsync(Entorno e, int idArticulo, string codigo)
    {
        var respuesta = await e.Admin.PostAsJsonAsync($"/api/articulos/{idArticulo}/codigos-barra", new AltaCodigoBarra(codigo));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
    }

    private static async Task AgregarCodigoProveedorAsync(Entorno e, int idArticulo, int idProveedor, string codigo)
    {
        var respuesta = await e.Admin.PostAsJsonAsync(
            $"/api/articulos/{idArticulo}/codigos-proveedor", new AltaCodigoProveedor(idProveedor, codigo));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
    }

    // =================================================================================================
    // Alta
    // =================================================================================================

    /// <summary>Un solo pedido crea el artículo con su disponibilidad, sus códigos y sus precios: el de la lista general
    /// rige desde el instante del alta y el de la mayorista queda programado con su fecha.</summary>
    [Fact]
    public async Task UnAltaCompletaCreaArticuloDisponibilidadCodigosYPrecios()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaCompletaCreaArticuloDisponibilidadCodigosYPrecios));
        var barra1 = Unico("B");
        var barra2 = Unico("B");
        var programado = FechaFutura(4);

        var detalle = await LeerDetalleAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(
                Alta(e, "completo"),
                DisponibleVenta: false,
                DisponibleOnline: false,
                CodigosBarra: [barra1, $"  {barra2}  "],
                CodigosProveedor: [new(e.Proveedores[0], "PX-1"), new(e.Proveedores[1], "PY-1")],
                Precios: [new(e.IdListaGeneral, 100m), new(e.IdListaMayorista, 90m, programado)])),
            HttpStatusCode.Created);

        Assert.Equal("completo", detalle.Nombre);
        Assert.False(detalle.DisponibleVenta);
        Assert.False(detalle.DisponibleOnline);

        var articulo = await apoyo.LeerAsync(detalle.Id);
        Assert.Equal((false, false), (articulo.DisponibleVenta, articulo.DisponibleOnline));

        Assert.Equal(
            new[] { barra1, barra2 }.Order(StringComparer.Ordinal).ToList(),
            (await Base().CodigosBarraVivosAsync(detalle.Id)).Order(StringComparer.Ordinal).ToList());
        Assert.Equal(
            [(e.Proveedores[0], "PX-1", true), (e.Proveedores[1], "PY-1", true)],
            (await Base().CodigosProveedorAsync(detalle.Id)).Select(c => (c.IdProveedor, c.Codigo, c.Vivo)).ToList());

        var precios = await Base().PreciosAsync(detalle.Id);
        Assert.Equal(2, precios.Count);
        var general = precios.Single(p => p.IdListaPrecio == e.IdListaGeneral);
        Assert.Equal((100m, articulo.CreatedAt, (DateTimeOffset?)null), (general.Monto, general.VigenteDesde, general.VigenteHasta));
        var mayorista = precios.Single(p => p.IdListaPrecio == e.IdListaMayorista);
        Assert.Equal((90m, programado, (DateTimeOffset?)null), (mayorista.Monto, mayorista.VigenteDesde, mayorista.VigenteHasta));
    }

    /// <summary>Sin disponibilidad, códigos ni precios el artículo nace como en el alta de siempre: disponible a la
    /// venta y online, sin códigos y sin precios.</summary>
    [Fact]
    public async Task UnAltaSinLoOpcionalNaceDisponibleYSinCodigosNiPrecios()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaSinLoOpcionalNaceDisponibleYSinCodigosNiPrecios));

        var detalle = await LeerDetalleAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Alta(e, "minimo"))), HttpStatusCode.Created);

        Assert.True(detalle.DisponibleVenta);
        Assert.True(detalle.DisponibleOnline);
        Assert.Empty(await Base().CodigosBarraVivosAsync(detalle.Id));
        Assert.Empty(await Base().CodigosProveedorAsync(detalle.Id));
        Assert.Empty(await Base().PreciosAsync(detalle.Id));
    }

    /// <summary>Cláusula: <c>DisponibleOnlineDelAlta</c>. Un artículo por importe no se publica en la tienda online: pedirlo
    /// encendido en el alta es 400 y no queda nada escrito.</summary>
    [Fact]
    public async Task UnAltaPorImporteQuePideLaTiendaOnlineEs400SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaPorImporteQuePideLaTiendaOnlineEs400SinEscribirNada));
        var porImporte = Alta(e, "importe online") with { UnidadVenta = UnidadVenta.Importe, AcumulaEnVenta = false };

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(porImporte, DisponibleOnline: true)),
            HttpStatusCode.BadRequest, "articulo_por_importe_no_publicable");

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "importe online"));
    }

    /// <summary>Cláusula: <c>DisponibleOnlineDelAlta</c>. Sin pedir nada, un artículo por importe nace fuera de la tienda
    /// online (y disponible a la venta), no con el <c>true</c> con que nace todo artículo.</summary>
    [Fact]
    public async Task UnAltaPorImporteSinDisponibleOnlineNaceFueraDeLaTiendaOnline()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaPorImporteSinDisponibleOnlineNaceFueraDeLaTiendaOnline));
        var porImporte = Alta(e, "importe sin online") with { UnidadVenta = UnidadVenta.Importe, AcumulaEnVenta = false };

        var detalle = await LeerDetalleAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(porImporte)), HttpStatusCode.Created);

        Assert.False(detalle.DisponibleOnline);
        Assert.True(detalle.DisponibleVenta);
        Assert.Equal((true, false), ((await apoyo.LeerAsync(detalle.Id)).DisponibleVenta, (await apoyo.LeerAsync(detalle.Id)).DisponibleOnline));
    }

    /// <summary>Con <c>nombreFamiliaNueva</c> el alta crea la familia, el artículo es su único miembro y los precios del
    /// pedido son los suyos.</summary>
    [Fact]
    public async Task UnAltaConFamiliaNuevaCreaLaFamiliaYEscribeLosPrecios()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaConFamiliaNuevaCreaLaFamiliaYEscribeLosPrecios));

        var detalle = await LeerDetalleAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(
                Alta(e, "fundador", nombreFamiliaNueva: "Familia del guardado"),
                Precios: [new(e.IdListaGeneral, 210m)])),
            HttpStatusCode.Created);

        Assert.NotNull(detalle.IdFamilia);
        Assert.Equal("Familia del guardado", (await apoyo.LeerFamiliaAsync(detalle.IdFamilia!.Value)).Nombre);
        Assert.Equal([210m], (await Base().PreciosAsync(detalle.Id)).Select(p => p.Monto).ToList());
    }

    /// <summary>Con <c>idFamilia</c> el artículo hereda el estado de precios del miembro de referencia, como el alta de
    /// siempre.</summary>
    [Fact]
    public async Task UnAltaEnUnaFamiliaExistenteCopiaLosPreciosDeLaFamilia()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaEnUnaFamiliaExistenteCopiaLosPreciosDeLaFamilia));
        var idFamilia = await apoyo.SembrarFamiliaAsync(e, "Existente");
        var idReferencia = await apoyo.SembrarArticuloAsync(e, "referencia", ValoresBase(e), idFamilia);
        await apoyo.SembrarPrecioVigenteAsync(e, idReferencia, e.IdListaGeneral, 333m);

        var detalle = await LeerDetalleAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Alta(e, "nuevo miembro", idFamilia), CodigosBarra: [Unico("F")])),
            HttpStatusCode.Created);

        Assert.Equal(idFamilia, detalle.IdFamilia);
        var precio = Assert.Single(await Base().PreciosAsync(detalle.Id));
        Assert.Equal((e.IdListaGeneral, 333m), (precio.IdListaPrecio, precio.Monto));
    }

    [Fact]
    public async Task UnAltaEnUnaFamiliaExistenteConPreciosPropiosSeRechazaPorqueLosHeredaDeLaFamilia()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaEnUnaFamiliaExistenteConPreciosPropiosSeRechazaPorqueLosHeredaDeLaFamilia));
        var idFamilia = await apoyo.SembrarFamiliaAsync(e, "Con precios");
        await apoyo.SembrarArticuloAsync(e, "referencia", ValoresBase(e), idFamilia);

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(
                Alta(e, "rechazado", idFamilia), Precios: [new(e.IdListaGeneral, 1m)])),
            HttpStatusCode.BadRequest, "precios_de_la_familia");

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "rechazado"));
    }

    /// <summary>El campo viejo <c>datos.codigoProveedor</c> no se acepta en el guardado completo: los códigos van en
    /// <c>codigosProveedor</c>, así que tiene un único destino y no se descarta en silencio.</summary>
    [Fact]
    public async Task UnAltaConElCodigoDeProveedorDentroDeLosDatosSeRechaza()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaConElCodigoDeProveedorDentroDeLosDatosSeRechaza));

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Alta(e, "viejo") with { CodigoProveedor = "X-1" })),
            HttpStatusCode.BadRequest, "codigo_proveedor_en_datos");

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "viejo"));
    }

    /// <summary>Los campos <c>datos.codigoBarra</c> y <c>datos.precioGeneral</c> son del alta simple: el guardado completo
    /// los toma de <c>codigosBarra</c> y <c>precios</c>, así que no se aceptan en <c>datos</c> ni se descartan en silencio.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task UnAltaConCodigoDeBarraOPrecioGeneralDentroDeLosDatosSeRechaza(bool conCodigoDeBarra)
    {
        using var e = await apoyo.PrepararAsync(nameof(UnAltaConCodigoDeBarraOPrecioGeneralDentroDeLosDatosSeRechaza) + conCodigoDeBarra);

        var datos = conCodigoDeBarra
            ? Alta(e, "viejo-cb") with { CodigoBarra = "7790001112223" }
            : Alta(e, "viejo-cb") with { PrecioGeneral = 10m };

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(datos)),
            HttpStatusCode.BadRequest, "codigo_barra_o_precio_en_datos");

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "viejo-cb"));
    }

    /// <summary>Cláusula: la transacción única del alta. El código de barras ya tomado por otro artículo se detecta
    /// DESPUÉS de insertar el artículo, la familia nueva y sus precios; el 409 tiene que revertirlos. Mutante verificado:
    /// confirmar la transacción de <c>GuardarAltaAsync</c> apenas insertado el artículo (y seguir en otra) deja el artículo
    /// escrito y esta prueba falla en el conteo de artículos.</summary>
    [Fact]
    public async Task UnCodigoDeBarraDuplicadoRevierteElAltaEnteraConSuFamiliaYSusPrecios()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnCodigoDeBarraDuplicadoRevierteElAltaEnteraConSuFamiliaYSusPrecios));
        var otro = await apoyo.SembrarArticuloAsync(e, "dueño del código", ValoresBase(e));
        var tomado = Unico("T");
        await AgregarCodigoBarraAsync(e, otro, tomado);
        var preciosAntes = await Base().ContarPreciosAsync(e.IdTenant);
        var familiasAntes = await Base().ContarFamiliasAsync(e.IdTenant);

        var respuesta = await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(
            Alta(e, "revertido", nombreFamiliaNueva: "Familia revertida"),
            CodigosBarra: [tomado],
            Precios: [new(e.IdListaGeneral, 100m)]));

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "revertido"));
        Assert.Equal(familiasAntes, await Base().ContarFamiliasAsync(e.IdTenant));
        Assert.Equal(preciosAntes, await Base().ContarPreciosAsync(e.IdTenant));
        await AssertProblemaAsync(respuesta, HttpStatusCode.Conflict, "codigo_barra_duplicado");
    }

    [Fact]
    public async Task UnCodigoDeBarraRepetidoEnElPedidoEs400SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnCodigoDeBarraRepetidoEnElPedidoEs400SinEscribirNada));
        var codigo = Unico("R");

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Alta(e, "repetido"), CodigosBarra: [codigo, codigo])),
            HttpStatusCode.BadRequest, "codigo_barra_repetido");

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "repetido"));
    }

    [Fact]
    public async Task UnaListaDePrecioRepetidaEs400SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaListaDePrecioRepetidaEs400SinEscribirNada));

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(
                Alta(e, "lista repetida"), Precios: [new(e.IdListaGeneral, 1m), new(e.IdListaGeneral, 2m, FechaFutura(3))])),
            HttpStatusCode.BadRequest, "lista_de_precio_repetida");

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "lista repetida"));
    }

    // =================================================================================================
    // Edición
    // =================================================================================================

    /// <summary>Un solo pedido edita los datos y la disponibilidad, reemplaza las listas de códigos (conserva, agrega,
    /// cambia el código del mismo proveedor y da de baja lógica los que faltan), escribe un precio y cancela el programado
    /// de otra lista, que deja vigente el precio anterior.</summary>
    [Fact]
    public async Task UnaEdicionCompletaEscribeDatosDisponibilidadCodigosYPrecios()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaEdicionCompletaEscribeDatosDisponibilidadCodigosYPrecios));
        var id = await apoyo.SembrarArticuloAsync(e, "original", ValoresBase(e));
        var sigue = Unico("S");
        var sale = Unico("X");
        var entra = Unico("N");
        await AgregarCodigoBarraAsync(e, id, sigue);
        await AgregarCodigoBarraAsync(e, id, sale);
        await AgregarCodigoProveedorAsync(e, id, e.Proveedores[0], "VIEJO-1");
        await AgregarCodigoProveedorAsync(e, id, e.Proveedores[1], "SALE-2");
        await apoyo.SembrarPrecioVigenteAsync(e, id, e.IdListaGeneral, 100m);
        await apoyo.SembrarPrecioPendienteAsync(e, id, e.IdListaMayorista, montoVigente: 80m, montoPendiente: 95m);
        var codigosAntes = await Base().CodigosProveedorAsync(id);

        var detalle = await LeerDetalleAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "editado"),
                DisponibleVenta: false,
                DisponibleOnline: null,
                CodigosBarra: [sigue, entra],
                CodigosProveedor: [new(e.Proveedores[0], "NUEVO-1")],
                Precios: [new(e.IdListaGeneral, 150m)],
                CancelarProgramados: [e.IdListaMayorista])),
            HttpStatusCode.OK);

        Assert.Equal(("editado", false, true), (detalle.Nombre, detalle.DisponibleVenta, detalle.DisponibleOnline));
        Assert.Equal(
            new[] { sigue, entra }.Order(StringComparer.Ordinal).ToList(),
            (await Base().CodigosBarraVivosAsync(id)).Order(StringComparer.Ordinal).ToList());

        var codigos = await Base().CodigosProveedorAsync(id);
        Assert.Equal(
            [
                (codigosAntes[0].Id, e.Proveedores[0], "NUEVO-1", true),
                (codigosAntes[1].Id, e.Proveedores[1], "SALE-2", false)
            ],
            codigos);

        var precios = await Base().PreciosAsync(id);
        var general = precios.Where(p => p.IdListaPrecio == e.IdListaGeneral).ToList();
        Assert.Equal([100m, 150m], general.Select(p => p.Monto).ToList());
        Assert.NotNull(general[0].VigenteHasta);
        Assert.Equal(general[0].VigenteHasta, general[1].VigenteDesde);
        Assert.Null(general[1].VigenteHasta);

        var mayorista = precios.Where(p => p.IdListaPrecio == e.IdListaMayorista).ToList();
        Assert.Equal([80m, 95m], mayorista.Select(p => p.Monto).ToList());
        Assert.Null(mayorista[0].VigenteHasta);
        Assert.Equal(mayorista[1].VigenteDesde, mayorista[1].VigenteHasta);
    }

    /// <summary>Un precio con fecha futura queda programado y el vigente sigue rigiendo hasta esa fecha.</summary>
    [Fact]
    public async Task UnPrecioConFechaFuturaQuedaProgramado()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnPrecioConFechaFuturaQuedaProgramado));
        var id = await apoyo.SembrarArticuloAsync(e, "programable", ValoresBase(e));
        await apoyo.SembrarPrecioVigenteAsync(e, id, e.IdListaGeneral, 100m);
        var desde = FechaFutura(5);

        await LeerDetalleAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "programable"), Precios: [new(e.IdListaGeneral, 130m, desde)])),
            HttpStatusCode.OK);

        var precios = await Base().PreciosAsync(id);
        Assert.Equal(
            [(100m, (DateTimeOffset?)desde), (130m, null)],
            precios.Select(p => (p.Monto, p.VigenteHasta)).ToList());
        Assert.Equal(desde, precios[1].VigenteDesde);
    }

    [Fact]
    public async Task CancelarUnProgramadoQueNoExisteEs409SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(CancelarUnProgramadoQueNoExisteEs409SinEscribirNada));
        var id = await apoyo.SembrarArticuloAsync(e, "sin programado", ValoresBase(e));
        await apoyo.SembrarPrecioVigenteAsync(e, id, e.IdListaMayorista, 100m);

        await AssertProblemaAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "no se escribe"), Precios: [new(e.IdListaGeneral, 5m)], CancelarProgramados: [e.IdListaMayorista])),
            HttpStatusCode.Conflict, "precio_programado_inexistente");

        Assert.Equal("sin programado", (await apoyo.LeerAsync(id)).Nombre);
        Assert.Equal([100m], (await Base().PreciosAsync(id)).Select(p => p.Monto).ToList());
    }

    /// <summary>Encender la tienda online de un artículo por importe es la misma regla que la disponibilidad suelta, y
    /// revierte la edición entera.</summary>
    [Fact]
    public async Task EncenderLaTiendaOnlineDeUnArticuloPorImporteEs400SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(EncenderLaTiendaOnlineDeUnArticuloPorImporteEs400SinEscribirNada));
        var porImporte = ValoresBase(e) with { UnidadVenta = UnidadVenta.Importe, AcumulaEnVenta = false };
        var id = await apoyo.SembrarArticuloAsync(e, "por importe", porImporte);
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.Articulos.IgnoreQueryFilters().Where(a => a.Id == id)
                .ExecuteUpdateAsync(s => s.SetProperty(a => a.DisponibleOnline, false));
        }

        var edicion = Edicion(e, "renombrado") with { UnidadVenta = UnidadVenta.Importe, AcumulaEnVenta = false };

        await AssertProblemaAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(edicion, DisponibleOnline: true)),
            HttpStatusCode.BadRequest, "articulo_por_importe_no_publicable");

        var articulo = await apoyo.LeerAsync(id);
        Assert.Equal(("por importe", false), (articulo.Nombre, articulo.DisponibleOnline));
    }

    /// <summary>Cláusula: la transacción única de la edición. El código de proveedor tomado por otro artículo se detecta
    /// después de escribir los datos y el precio, y el 409 los revierte.</summary>
    [Fact]
    public async Task UnCodigoDeProveedorDuplicadoRevierteLaEdicionEntera()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnCodigoDeProveedorDuplicadoRevierteLaEdicionEntera));
        var id = await apoyo.SembrarArticuloAsync(e, "intacto", ValoresBase(e));
        var otro = await apoyo.SembrarArticuloAsync(e, "otro", ValoresBase(e));
        await AgregarCodigoProveedorAsync(e, otro, e.Proveedores[0], "TOMADO");
        await apoyo.SembrarPrecioVigenteAsync(e, id, e.IdListaGeneral, 100m);

        await AssertProblemaAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "no queda"),
                DisponibleVenta: false,
                CodigosProveedor: [new(e.Proveedores[0], "TOMADO")],
                Precios: [new(e.IdListaGeneral, 999m)])),
            HttpStatusCode.Conflict, "codigo_proveedor_duplicado");

        var articulo = await apoyo.LeerAsync(id);
        Assert.Equal(("intacto", true), (articulo.Nombre, articulo.DisponibleVenta));
        Assert.Equal([(100m, (DateTimeOffset?)null)], (await Base().PreciosAsync(id)).Select(p => (p.Monto, p.VigenteHasta)).ToList());
        Assert.Empty(await Base().CodigosProveedorAsync(id));
    }

    // =================================================================================================
    // Familias
    // =================================================================================================

    private async Task<(int IdFamilia, int Editado, int Otro)> SembrarFamiliaConPreciosAsync(Entorno e)
    {
        var idFamilia = await apoyo.SembrarFamiliaAsync(e, "Familia editada");
        var editado = await apoyo.SembrarArticuloAsync(e, "miembro editado", ValoresBase(e), idFamilia);
        var otro = await apoyo.SembrarArticuloAsync(e, "otro miembro", ValoresBase(e), idFamilia);
        await apoyo.SembrarPrecioVigenteAsync(e, editado, e.IdListaGeneral, 100m);
        await apoyo.SembrarPrecioVigenteAsync(e, otro, e.IdListaGeneral, 100m);

        return (idFamilia, editado, otro);
    }

    /// <summary>Un miembro que escribe precios sin alcance se rechaza como un cambio de campos compartidos: ni sus datos
    /// propios ni ningún precio quedan escritos.</summary>
    [Fact]
    public async Task UnMiembroQueEscribePreciosSinAlcanceEs409SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnMiembroQueEscribePreciosSinAlcanceEs409SinEscribirNada));
        var (_, editado, otro) = await SembrarFamiliaConPreciosAsync(e);

        await AssertProblemaAsync(
            await PutAsync(e.Admin, editado, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "renombrado"), Precios: [new(e.IdListaGeneral, 120m)])),
            HttpStatusCode.Conflict, "alcance_requerido");

        Assert.Equal("miembro editado", (await apoyo.LeerAsync(editado)).Nombre);
        Assert.Equal([100m], (await Base().PreciosAsync(editado)).Select(p => p.Monto).ToList());
        Assert.Equal([100m], (await Base().PreciosAsync(otro)).Select(p => p.Monto).ToList());
    }

    /// <summary>Un miembro que solo cambia sus campos propios, sin precios, no necesita alcance.</summary>
    [Fact]
    public async Task UnMiembroQueSoloCambiaCamposPropiosNoPideAlcance()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnMiembroQueSoloCambiaCamposPropiosNoPideAlcance));
        var (idFamilia, editado, _) = await SembrarFamiliaConPreciosAsync(e);

        var detalle = await LeerDetalleAsync(
            await PutAsync(e.Admin, editado, new GuardadoDeEdicionDeArticulo(Edicion(e, "solo el nombre"), CodigosBarra: [Unico("P")])),
            HttpStatusCode.OK);

        Assert.Equal(("solo el nombre", idFamilia), (detalle.Nombre, detalle.IdFamilia));
    }

    [Fact]
    public async Task ConAlcanceFamiliaElPrecioLlegaATodosLosMiembros()
    {
        using var e = await apoyo.PrepararAsync(nameof(ConAlcanceFamiliaElPrecioLlegaATodosLosMiembros));
        var (idFamilia, editado, otro) = await SembrarFamiliaConPreciosAsync(e);

        var detalle = await LeerDetalleAsync(
            await PutAsync(e.Admin, editado, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "con familia", AlcanceDeFamilia.Familia), Precios: [new(e.IdListaGeneral, 120m)])),
            HttpStatusCode.OK);

        Assert.Equal(idFamilia, detalle.IdFamilia);
        Assert.Equal([100m, 120m], (await Base().PreciosAsync(editado)).Select(p => p.Monto).ToList());
        Assert.Equal([100m, 120m], (await Base().PreciosAsync(otro)).Select(p => p.Monto).ToList());
        Assert.Equal("otro miembro", (await apoyo.LeerAsync(otro)).Nombre);
    }

    [Fact]
    public async Task ConAlcanceSoloEsteElArticuloSaleDeLaFamiliaYElPrecioEsSoloSuyo()
    {
        using var e = await apoyo.PrepararAsync(nameof(ConAlcanceSoloEsteElArticuloSaleDeLaFamiliaYElPrecioEsSoloSuyo));
        var (idFamilia, editado, otro) = await SembrarFamiliaConPreciosAsync(e);

        var detalle = await LeerDetalleAsync(
            await PutAsync(e.Admin, editado, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "suelto", AlcanceDeFamilia.SoloEste), Precios: [new(e.IdListaGeneral, 120m)])),
            HttpStatusCode.OK);

        Assert.Null(detalle.IdFamilia);
        Assert.Null((await apoyo.LeerAsync(editado)).IdFamilia);
        Assert.Equal(idFamilia, (await apoyo.LeerAsync(otro)).IdFamilia);
        Assert.Equal([100m, 120m], (await Base().PreciosAsync(editado)).Select(p => p.Monto).ToList());
        Assert.Equal([100m], (await Base().PreciosAsync(otro)).Select(p => p.Monto).ToList());
    }

    // =================================================================================================
    // 404 primero
    // =================================================================================================

    /// <summary>Un id inexistente, dado de baja o de otro tenant es 404 aunque el cuerpo sea inválido (sin datos) o
    /// traiga un código repetido: la existencia se decide antes que el pedido.</summary>
    [Fact]
    public async Task UnArticuloQueNoExisteParaElTenantEs404AntesQueCualquierValidacionDelPedido()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnArticuloQueNoExisteParaElTenantEs404AntesQueCualquierValidacionDelPedido));
        using var otroTenant = await apoyo.PrepararAsync($"{nameof(UnArticuloQueNoExisteParaElTenantEs404AntesQueCualquierValidacionDelPedido)}-otro");
        var dadoDeBaja = await apoyo.SembrarArticuloAsync(e, "dado de baja", ValoresBase(e), dadoDeBaja: true);
        var ajeno = await apoyo.SembrarArticuloAsync(otroTenant, "ajeno", ValoresBase(otroTenant));
        var repetido = Unico("D");

        foreach (var id in new[] { 999_999_999, dadoDeBaja, ajeno })
        {
            await AssertProblemaAsync(
                await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(Datos: null!)),
                HttpStatusCode.NotFound, "no_encontrado");
            await AssertProblemaAsync(
                await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(Edicion(e, "x"), CodigosBarra: [repetido, repetido])),
                HttpStatusCode.NotFound, "no_encontrado");
        }

        Assert.Equal("ajeno", (await apoyo.LeerAsync(ajeno)).Nombre);
    }

    [Fact]
    public async Task SinDatosEs400()
    {
        using var e = await apoyo.PrepararAsync(nameof(SinDatosEs400));
        var id = await apoyo.SembrarArticuloAsync(e, "con datos", ValoresBase(e));

        await AssertProblemaAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(Datos: null!)), HttpStatusCode.BadRequest, "datos_requeridos");
        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Datos: null!)), HttpStatusCode.BadRequest, "datos_requeridos");
    }

    // =================================================================================================
    // Códigos, listas y precios: rechazos y casos límite
    // =================================================================================================

    /// <summary>Con <c>codigosBarra</c> y <c>codigosProveedor</c> en <c>null</c> la edición no toca los códigos vivos.</summary>
    [Fact]
    public async Task UnaEdicionSinListasDeCodigosNoTocaLosCodigosExistentes()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaEdicionSinListasDeCodigosNoTocaLosCodigosExistentes));
        var id = await apoyo.SembrarArticuloAsync(e, "con codigos", ValoresBase(e));
        var barra = Unico("K");
        await AgregarCodigoBarraAsync(e, id, barra);
        await AgregarCodigoProveedorAsync(e, id, e.Proveedores[0], "CONSERVADO-1");
        var codigosAntes = await Base().CodigosProveedorAsync(id);

        await LeerDetalleAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "renombrado"), CodigosBarra: null, CodigosProveedor: null)),
            HttpStatusCode.OK);

        Assert.Equal("renombrado", (await apoyo.LeerAsync(id)).Nombre);
        Assert.Equal([barra], await Base().CodigosBarraVivosAsync(id));
        Assert.Equal(codigosAntes, await Base().CodigosProveedorAsync(id));
    }

    /// <summary>Las listas vacías son "ninguno": dan de baja lógica todos los códigos vivos, de barra y de proveedor.</summary>
    [Fact]
    public async Task UnaEdicionConListasVaciasDaDeBajaTodosLosCodigos()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaEdicionConListasVaciasDaDeBajaTodosLosCodigos));
        var id = await apoyo.SembrarArticuloAsync(e, "vaciable", ValoresBase(e));
        await AgregarCodigoBarraAsync(e, id, Unico("V"));
        await AgregarCodigoBarraAsync(e, id, Unico("W"));
        await AgregarCodigoProveedorAsync(e, id, e.Proveedores[0], "BAJA-1");
        await AgregarCodigoProveedorAsync(e, id, e.Proveedores[1], "BAJA-2");

        await LeerDetalleAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(Edicion(e, "vaciable"), CodigosBarra: [], CodigosProveedor: [])),
            HttpStatusCode.OK);

        Assert.Empty(await Base().CodigosBarraVivosAsync(id));
        var proveedor = await Base().CodigosProveedorAsync(id);
        Assert.Equal(2, proveedor.Count);
        Assert.All(proveedor, c => Assert.False(c.Vivo));
    }

    /// <summary>Un proveedor de otro tenant o dado de baja es 404 en el alta y en la edición, y no queda nada escrito.</summary>
    [Fact]
    public async Task UnProveedorAjenoODadoDeBajaEnLosCodigosEs404SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnProveedorAjenoODadoDeBajaEnLosCodigosEs404SinEscribirNada));
        using var otro = await apoyo.PrepararAsync($"{nameof(UnProveedorAjenoODadoDeBajaEnLosCodigosEs404SinEscribirNada)}-otro");
        var id = await apoyo.SembrarArticuloAsync(e, "intacto", ValoresBase(e));
        var idProveedorBaja = e.Proveedores[1];
        await apoyo.DarDeBajaAsync("proveedores", "id_proveedor", idProveedorBaja);

        foreach (var idProveedor in new[] { otro.Proveedores[0], idProveedorBaja })
        {
            await AssertProblemaAsync(
                await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                    Edicion(e, "no queda"), CodigosProveedor: [new(idProveedor, "X-1")])),
                HttpStatusCode.NotFound, "no_encontrado");
            Assert.Equal("intacto", (await apoyo.LeerAsync(id)).Nombre);
            Assert.Empty(await Base().CodigosProveedorAsync(id));

            await AssertProblemaAsync(
                await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(
                    Alta(e, "alta rechazada"), CodigosProveedor: [new(idProveedor, "X-1")])),
                HttpStatusCode.NotFound, "no_encontrado");
            Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "alta rechazada"));
        }
    }

    /// <summary>Una lista de otro tenant es 400 <c>referencia_invalida</c> y una derivada 400 <c>lista_no_es_fija</c>, en el
    /// precio a escribir y en el programado a cancelar, sin escribir nada.</summary>
    [Fact]
    public async Task UnaListaAjenaOQueNoEsFijaEs400SinEscribirNada()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnaListaAjenaOQueNoEsFijaEs400SinEscribirNada));
        using var otro = await apoyo.PrepararAsync($"{nameof(UnaListaAjenaOQueNoEsFijaEs400SinEscribirNada)}-otro");
        var id = await apoyo.SembrarArticuloAsync(e, "intacto", ValoresBase(e));
        var derivada = await apoyo.SembrarListaDerivadaAsync(e, "Derivada", e.IdListaGeneral);
        var preciosAntes = await Base().ContarPreciosAsync(e.IdTenant);

        var casos = new (GuardadoDeEdicionDeArticulo Pedido, string Codigo)[]
        {
            (new(Edicion(e, "no queda"), Precios: [new(otro.IdListaGeneral, 1m)]), "referencia_invalida"),
            (new(Edicion(e, "no queda"), CancelarProgramados: [otro.IdListaGeneral]), "referencia_invalida"),
            (new(Edicion(e, "no queda"), Precios: [new(derivada, 1m)]), "lista_no_es_fija"),
            (new(Edicion(e, "no queda"), CancelarProgramados: [derivada]), "lista_no_es_fija")
        };

        foreach (var (pedido, codigo) in casos)
        {
            await AssertProblemaAsync(await PutAsync(e.Admin, id, pedido), HttpStatusCode.BadRequest, codigo);
        }

        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Alta(e, "alta rechazada"), Precios: [new(otro.IdListaGeneral, 1m)])),
            HttpStatusCode.BadRequest, "referencia_invalida");
        await AssertProblemaAsync(
            await PostAsync(e.Admin, new GuardadoDeAltaDeArticulo(Alta(e, "alta rechazada"), Precios: [new(derivada, 1m)])),
            HttpStatusCode.BadRequest, "lista_no_es_fija");

        Assert.Equal("intacto", (await apoyo.LeerAsync(id)).Nombre);
        Assert.Equal(preciosAntes, await Base().ContarPreciosAsync(e.IdTenant));
        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "alta rechazada"));
        Assert.Equal(0, await Base().ContarPreciosAsync(otro.IdTenant));
    }

    /// <summary>Escribir un precio en una lista que ya tiene uno programado pide confirmar el reemplazo: sin
    /// <c>confirmarReemplazo</c> es 409 <c>precio_pendiente_existe</c> y no se escribe nada; con él, el programado deja de
    /// regir y el precio nuevo queda abierto.</summary>
    [Fact]
    public async Task UnPrecioSobreUnProgramadoPideConfirmarElReemplazo()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnPrecioSobreUnProgramadoPideConfirmarElReemplazo));
        var id = await apoyo.SembrarArticuloAsync(e, "con programado", ValoresBase(e));
        await apoyo.SembrarPrecioPendienteAsync(e, id, e.IdListaMayorista, montoVigente: 80m, montoPendiente: 95m);
        var antes = (await Base().PreciosAsync(id)).Select(p => (p.Monto, p.VigenteDesde, p.VigenteHasta)).ToList();

        await AssertProblemaAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "no queda"), Precios: [new(e.IdListaMayorista, 99m)])),
            HttpStatusCode.Conflict, "precio_pendiente_existe");

        Assert.Equal("con programado", (await apoyo.LeerAsync(id)).Nombre);
        Assert.Equal(antes, (await Base().PreciosAsync(id)).Select(p => (p.Monto, p.VigenteDesde, p.VigenteHasta)).ToList());

        await LeerDetalleAsync(
            await PutAsync(e.Admin, id, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "queda"), Precios: [new(e.IdListaMayorista, 99m, ConfirmarReemplazo: true)])),
            HttpStatusCode.OK);

        var despues = await Base().PreciosAsync(id);
        Assert.Equal([99m], despues.Where(p => p.VigenteHasta == null).Select(p => p.Monto).ToList());
        var reemplazado = despues.Single(p => p.Monto == 95m);
        Assert.Equal(reemplazado.VigenteDesde, reemplazado.VigenteHasta);
        Assert.Equal("queda", (await apoyo.LeerAsync(id)).Nombre);
    }

    /// <summary>Con alcance Familia, cancelar el programado de una lista solo lo cancela en los miembros que lo tienen: el
    /// resto no tiene nada que cancelar y no hace fallar el pedido.</summary>
    [Fact]
    public async Task CancelarProgramadosConAlcanceFamiliaSoloAfectaALosMiembrosQueLoTienen()
    {
        using var e = await apoyo.PrepararAsync(nameof(CancelarProgramadosConAlcanceFamiliaSoloAfectaALosMiembrosQueLoTienen));
        var (_, editado, otro) = await SembrarFamiliaConPreciosAsync(e);
        await apoyo.SembrarPrecioPendienteAsync(e, editado, e.IdListaMayorista, montoVigente: 80m, montoPendiente: 95m);
        var preciosDelOtroAntes = (await Base().PreciosAsync(otro)).Select(p => (p.IdListaPrecio, p.Monto, p.VigenteHasta)).ToList();

        await LeerDetalleAsync(
            await PutAsync(e.Admin, editado, new GuardadoDeEdicionDeArticulo(
                Edicion(e, "miembro editado", AlcanceDeFamilia.Familia), CancelarProgramados: [e.IdListaMayorista])),
            HttpStatusCode.OK);

        var mayorista = (await Base().PreciosAsync(editado)).Where(p => p.IdListaPrecio == e.IdListaMayorista).ToList();
        Assert.Equal([80m, 95m], mayorista.Select(p => p.Monto).ToList());
        Assert.Null(mayorista[0].VigenteHasta);
        Assert.Equal(mayorista[1].VigenteDesde, mayorista[1].VigenteHasta);
        Assert.Equal(preciosDelOtroAntes, (await Base().PreciosAsync(otro)).Select(p => (p.IdListaPrecio, p.Monto, p.VigenteHasta)).ToList());
    }

    // =================================================================================================
    // Autorización
    // =================================================================================================

    /// <summary>El guardado completo es gestión de catálogo: un Vendedor recibe 403 en el alta y en la edición, y no se
    /// escribe nada.</summary>
    [Fact]
    public async Task UnVendedorEs403EnElAltaYEnLaEdicion()
    {
        using var e = await apoyo.PrepararAsync(nameof(UnVendedorEs403EnElAltaYEnLaEdicion));
        var id = await apoyo.SembrarArticuloAsync(e, "intacto", ValoresBase(e));
        var mail = $"vendedor-{Guid.NewGuid().ToString("N")[..8]}@ways.test";
        const string password = "vendedor-password-larga";
        var alta = await e.Admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario($"vend-{Guid.NewGuid().ToString("N")[..8]}", mail, (int)RolConocido.Vendedor, password));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);

        using var vendedor = fixture.CreateClient();
        var login = await vendedor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, password));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, (await PostAsync(vendedor, new GuardadoDeAltaDeArticulo(Alta(e, "del vendedor")))).StatusCode);
        Assert.Equal(
            HttpStatusCode.Forbidden,
            (await PutAsync(vendedor, id, new GuardadoDeEdicionDeArticulo(Edicion(e, "del vendedor")))).StatusCode);

        Assert.Equal(0, await Base().ContarArticulosAsync(e.IdTenant, "del vendedor"));
        Assert.Equal("intacto", (await apoyo.LeerAsync(id)).Nombre);
    }
}
