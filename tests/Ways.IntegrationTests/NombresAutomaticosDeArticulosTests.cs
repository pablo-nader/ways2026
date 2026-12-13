using System.Net;
using System.Net.Http.Json;
using Npgsql;
using Ways.Application.ArticulosBase;
using Ways.Application.Articulos;
using Ways.Application.Catalogos;
using static Ways.IntegrationTests.ApoyoDeNombresDeArticulos;

namespace Ways.IntegrationTests;

/// <summary>
/// El nombre automático de un artículo (doc 10 §3): el contrato del alta y de la edición, la copia de producto, marca y
/// variante de la base, la propagación de cada cambio que participa del nombre y el lock que impide guardar uno viejo.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class NombresAutomaticosDeArticulosTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeFamilias _apoyo = new(fixture);

    private sealed record Partes(int Producto, int Marca, int Variante, int Presentacion, int Unidad)
    {
        public CaracteristicasDeArticulo Automaticas(int? idBase = null) => new(
            idBase, idBase is null ? Producto : null, idBase is null ? Variante : null, Presentacion, 473m, Unidad,
            NombrePersonalizado: false);
    }

    private const string Nombre = "Gaseosa Acme Cola lata 473ml";

    private static async Task<Partes> SembrarPartesAsync(ApoyoDeFamilias.Entorno e) => new(
        await CrearProductoAsync(e.Admin, "Gaseosa"),
        await CrearMarcaAsync(e.Admin, "Acme"),
        await CrearVarianteAsync(e.Admin, "Cola"),
        await CrearPresentacionAsync(e.Admin, "Lata", "lata"),
        await CrearUnidadAsync(e.Admin, "Mililitros", "ml"));

    [Fact]
    public async Task ElAltaComponeElNombreYDevuelveLasCaracteristicas()
    {
        using var e = await _apoyo.PrepararAsync("nombre-alta");
        var p = await SembrarPartesAsync(e);

        var creado = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(), p.Marca));

        Assert.Equal(Nombre, creado.Nombre);
        var guardado = await ArticuloAsync(e.Admin, creado.Id);
        Assert.Equal(
            (p.Producto, p.Marca, p.Variante, p.Presentacion, 473m, p.Unidad, false),
            (guardado.IdProducto!.Value, guardado.IdMarca!.Value, guardado.IdVariante!.Value,
                guardado.IdPresentacion!.Value, guardado.Tamano!.Value, guardado.IdUnidadMedida!.Value,
                guardado.NombrePersonalizado));

        var pagina = await e.Admin.GetStringAsync("/api/articulos?pagina=1&tamanio=50");
        Assert.Contains("\"nombrePersonalizado\":false", pagina, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SinCaracteristicasElNombreEsPersonalizado()
    {
        using var e = await _apoyo.PrepararAsync("nombre-sin-caracteristicas");

        var creado = await CrearArticuloAsync(e.Admin, Alta(e, "A mano"));

        Assert.True(creado.NombrePersonalizado);
        Assert.Null(creado.IdArticuloBase);
        await ExigirErrorAsync(
            await PostArticuloAsync(e.Admin, Alta(e, null)), HttpStatusCode.BadRequest, "nombre_requerido");
    }

    [Fact]
    public async Task ElAltaRechazaLosPedidosInvalidos()
    {
        using var e = await _apoyo.PrepararAsync("nombre-rechazos");
        var p = await SembrarPartesAsync(e);
        var largo = await CrearProductoAsync(e.Admin, new string('a', 150));

        async Task RechazaAsync(AltaArticulo alta, string codigo) =>
            await ExigirErrorAsync(await PostArticuloAsync(e.Admin, alta), HttpStatusCode.BadRequest, codigo);

        await RechazaAsync(Alta(e, "Escrito", p.Automaticas(), p.Marca), "nombre_con_automatico");
        await RechazaAsync(Alta(e, null, new CaracteristicasDeArticulo(NombrePersonalizado: false)), "nombre_requerido");
        await RechazaAsync(
            Alta(e, null, new CaracteristicasDeArticulo(IdProducto: largo, IdVariante: p.Variante, NombrePersonalizado: false)),
            "nombre_muy_largo");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(Tamano: 0m)), "tamano_invalido");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(Tamano: 1.2345m)), "tamano_invalido");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(Tamano: 1_000_000_000m)), "tamano_invalido");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(IdProducto: 999_999)), "referencia_invalida");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(IdVariante: 999_999)), "referencia_invalida");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(IdPresentacion: 999_999)), "referencia_invalida");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(IdUnidadMedida: 999_999)), "referencia_invalida");
        await RechazaAsync(Alta(e, "x", new CaracteristicasDeArticulo(IdArticuloBase: 999_999)), "referencia_invalida");
    }

    [Fact]
    public async Task ConBaseElServidorCopiaSusDatosYRechazaOtros()
    {
        using var e = await _apoyo.PrepararAsync("nombre-base");
        var p = await SembrarPartesAsync(e);
        var otraMarca = await CrearMarcaAsync(e.Admin, "Beta");
        var otroProducto = await CrearProductoAsync(e.Admin, "Jugo");
        var baseDeArticulos = await CrearBaseAsync(e.Admin, p.Producto, p.Marca, p.Variante);

        var sinDatos = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(baseDeArticulos.Id)));
        var conLosMismos = await CrearArticuloAsync(e.Admin, Alta(
            e, "A mano", new CaracteristicasDeArticulo(baseDeArticulos.Id, p.Producto, p.Variante), p.Marca));

        Assert.Equal(Nombre, sinDatos.Nombre);
        foreach (var articulo in new[] { sinDatos, conLosMismos })
        {
            Assert.Equal(
                (p.Producto, p.Marca, p.Variante),
                (articulo.IdProducto!.Value, articulo.IdMarca!.Value, articulo.IdVariante!.Value));
        }

        await ExigirErrorAsync(
            await PostArticuloAsync(e.Admin, Alta(e, "x", new CaracteristicasDeArticulo(baseDeArticulos.Id), otraMarca)),
            HttpStatusCode.BadRequest, "campos_del_articulo_base");
        await ExigirErrorAsync(
            await PostArticuloAsync(
                e.Admin, Alta(e, "x", new CaracteristicasDeArticulo(baseDeArticulos.Id, IdProducto: otroProducto))),
            HttpStatusCode.BadRequest, "campos_del_articulo_base");
        // Sin características en el PUT, la marca de un artículo con base sigue siendo la de la base.
        await ExigirErrorAsync(
            await PutArticuloAsync(e.Admin, conLosMismos.Id, Edicion(conLosMismos, "A mano", idMarca: otraMarca)),
            HttpStatusCode.BadRequest, "campos_del_articulo_base");
    }

    [Fact]
    public async Task UnClienteQueNoConoceLasCaracteristicasLasConservaYSoloPersonalizaSiCambiaElNombre()
    {
        using var e = await _apoyo.PrepararAsync("nombre-cliente-viejo");
        var p = await SembrarPartesAsync(e);
        var otraMarca = await CrearMarcaAsync(e.Admin, "Beta");
        var creado = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(), p.Marca));

        var mismo = await LeerAsync<ArticuloListado>(
            await PutArticuloAsync(e.Admin, creado.Id, Edicion(creado, Nombre, idMarca: otraMarca)));

        Assert.Equal("Gaseosa Beta Cola lata 473ml", mismo.Nombre);
        Assert.False(mismo.NombrePersonalizado);
        Assert.Equal((p.Presentacion, 473m), (mismo.IdPresentacion!.Value, mismo.Tamano!.Value));

        var otro = await LeerAsync<ArticuloListado>(
            await PutArticuloAsync(e.Admin, creado.Id, Edicion(mismo, "Mi gaseosa", idMarca: otraMarca)));

        Assert.Equal("Mi gaseosa", otro.Nombre);
        Assert.True(otro.NombrePersonalizado);
        Assert.Equal((p.Producto, p.Unidad), (otro.IdProducto!.Value, otro.IdUnidadMedida!.Value));
    }

    [Fact]
    public async Task LaEdicionConCaracteristicasReemplazaTodas()
    {
        using var e = await _apoyo.PrepararAsync("nombre-reemplazo");
        var p = await SembrarPartesAsync(e);
        var creado = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(), p.Marca));

        await ExigirErrorAsync(
            await PutArticuloAsync(e.Admin, creado.Id, Edicion(creado, Nombre, p.Automaticas(), p.Marca)),
            HttpStatusCode.BadRequest, "nombre_con_automatico");

        var editado = await LeerAsync<ArticuloListado>(await PutArticuloAsync(
            e.Admin, creado.Id,
            Edicion(creado, null, new CaracteristicasDeArticulo(IdProducto: p.Producto, NombrePersonalizado: false))));

        Assert.Equal("Gaseosa", editado.Nombre);
        Assert.Equal(
            (null, null, null, null, null),
            (editado.IdMarca, editado.IdVariante, editado.IdPresentacion, editado.Tamano, editado.IdUnidadMedida));
    }

    [Fact]
    public async Task ElGuardadoCompletoComponeElNombre()
    {
        using var e = await _apoyo.PrepararAsync("nombre-guardado");
        var p = await SembrarPartesAsync(e);

        var alta = await LeerAsync<ArticuloListado>(
            await e.Admin.PostAsJsonAsync(
                "/api/articulos/guardado", new GuardadoDeAltaDeArticulo(Alta(e, null, p.Automaticas(), p.Marca)), Json),
            HttpStatusCode.Created);
        Assert.Equal(Nombre, alta.Nombre);

        var edicion = await LeerAsync<ArticuloListado>(await e.Admin.PutAsJsonAsync(
            $"/api/articulos/{alta.Id}/guardado",
            new GuardadoDeEdicionDeArticulo(Edicion(
                alta, null, p.Automaticas() with { Tamano = 1.5m }, p.Marca)),
            Json));
        Assert.Equal("Gaseosa Acme Cola lata 1,5ml", edicion.Nombre);
    }

    [Fact]
    public async Task LasCaracteristicasDeUnMiembroDeFamiliaSonPropias()
    {
        using var e = await _apoyo.PrepararAsync("nombre-familia");
        var p = await SembrarPartesAsync(e);
        var referencia = await CrearArticuloAsync(e.Admin, Alta(e, "Miembro uno", familiaNueva: "Familia de nombres"));
        var miembro = await CrearArticuloAsync(
            e.Admin, Alta(e, null, p.Automaticas(), p.Marca, idFamilia: referencia.IdFamilia));

        var editado = await LeerAsync<ArticuloListado>(await PutArticuloAsync(
            e.Admin, miembro.Id, Edicion(miembro, null, p.Automaticas() with { Tamano = 2m }, p.Marca)));

        Assert.Equal("Gaseosa Acme Cola lata 2ml", editado.Nombre);
        Assert.Equal(referencia.IdFamilia, editado.IdFamilia);
        var intacto = await ArticuloAsync(e.Admin, referencia.Id);
        Assert.Equal(("Miembro uno", null), (intacto.Nombre, intacto.Tamano));
    }

    [Theory]
    [InlineData("productos", "Bebida Acme Cola lata 473ml")]
    [InlineData("marcas", "Gaseosa Bebida Cola lata 473ml")]
    [InlineData("variantes", "Gaseosa Acme Bebida lata 473ml")]
    [InlineData("presentaciones", "Gaseosa Acme Cola bot 473ml")]
    [InlineData("unidades-medida", "Gaseosa Acme Cola lata 473cc")]
    public async Task RenombrarUnCatalogoRecomponeLosNombresAutomaticosYNoLosPersonalizados(string recurso, string esperado)
    {
        using var e = await _apoyo.PrepararAsync($"propaga-{recurso}");
        var p = await SembrarPartesAsync(e);
        var automatico = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(), p.Marca));
        var personalizado = await CrearArticuloAsync(
            e.Admin, Alta(e, "A mano", p.Automaticas() with { NombrePersonalizado = true }, p.Marca));

        var (id, cuerpo) = recurso switch
        {
            "productos" => (p.Producto, (object)new ProductoAlta("Bebida", null)),
            "marcas" => (p.Marca, new MarcaAlta("Bebida", null)),
            "variantes" => (p.Variante, new VarianteAlta("Bebida", null)),
            "presentaciones" => (p.Presentacion, new PresentacionAlta("Botella", null, "bot")),
            _ => (p.Unidad, new UnidadMedidaAlta("Centímetros cúbicos", null, "cc"))
        };

        Assert.Equal(HttpStatusCode.OK, (await e.Admin.PutAsJsonAsync($"/api/catalogos/{recurso}/{id}", cuerpo)).StatusCode);

        var recompuesto = await ArticuloAsync(e.Admin, automatico.Id);
        Assert.Equal(esperado, recompuesto.Nombre);
        Assert.Equal("A mano", (await ArticuloAsync(e.Admin, personalizado.Id)).Nombre);
    }

    [Fact]
    public async Task EditarLaBaseCopiaSusDatosYRecomponeLosNombresAutomaticos()
    {
        using var e = await _apoyo.PrepararAsync("propaga-base");
        var p = await SembrarPartesAsync(e);
        var jugo = await CrearProductoAsync(e.Admin, "Jugo");
        var baseDeArticulos = await CrearBaseAsync(e.Admin, p.Producto, p.Marca, p.Variante);
        var automatico = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(baseDeArticulos.Id)));
        var personalizado = await CrearArticuloAsync(
            e.Admin, Alta(e, "A mano", new CaracteristicasDeArticulo(baseDeArticulos.Id)));

        await LeerAsync<ArticuloBaseDetalle>(await e.Admin.PutAsJsonAsync(
            $"/api/articulos-base/{baseDeArticulos.Id}", new EdicionArticuloBase(IdProducto: jugo), Json));

        var recompuesto = await ArticuloAsync(e.Admin, automatico.Id);
        Assert.Equal("Jugo lata 473ml", recompuesto.Nombre);
        Assert.Equal((jugo, null, null), (recompuesto.IdProducto!.Value, recompuesto.IdMarca, recompuesto.IdVariante));
        var intacto = await ArticuloAsync(e.Admin, personalizado.Id);
        Assert.Equal(("A mano", jugo, null), (intacto.Nombre, intacto.IdProducto!.Value, intacto.IdMarca));
    }

    [Fact]
    public async Task UnCambioQueDejaUnNombreDemasiadoLargoOVacioSeRechazaEntero()
    {
        using var e = await _apoyo.PrepararAsync("propaga-rechazo");
        var p = await SembrarPartesAsync(e);
        var soloPresentacion = await CrearArticuloAsync(e.Admin, Alta(
            e, null, new CaracteristicasDeArticulo(IdPresentacion: p.Presentacion, NombrePersonalizado: false)));
        var completo = await CrearArticuloAsync(e.Admin, Alta(e, null, p.Automaticas(), p.Marca));

        await ExigirErrorAsync(
            await e.Admin.PutAsJsonAsync($"/api/catalogos/productos/{p.Producto}", new ProductoAlta(new string('a', 140), null)),
            HttpStatusCode.BadRequest, "nombre_muy_largo");
        await ExigirErrorAsync(
            await e.Admin.PutAsJsonAsync(
                $"/api/catalogos/presentaciones/{p.Presentacion}", new PresentacionAlta("Lata", null, null)),
            HttpStatusCode.BadRequest, "nombre_requerido");

        var productos = await LeerAsync<List<ProductoListado>>(await e.Admin.GetAsync("/api/catalogos/productos"));
        Assert.Equal("Gaseosa", Assert.Single(productos).Nombre);
        Assert.Equal("lata", (await ArticuloAsync(e.Admin, soloPresentacion.Id)).Nombre);
        Assert.Equal(Nombre, (await ArticuloAsync(e.Admin, completo.Id)).Nombre);
    }

    /// <summary>Un cambio de catálogo a medio confirmar: el alta con nombre automático espera el lock y compone con el
    /// nombre nuevo, nunca con el que todavía se lee.</summary>
    [Fact]
    public async Task ElAltaEsperaAUnRenombreEnCursoYComponeConElNombreNuevo()
    {
        using var e = await _apoyo.PrepararAsync("lock-alta");
        var producto = await CrearProductoAsync(e.Admin, "Viejo");

        await using var conexion = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var observador = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var transaccion = await conexion.BeginTransactionAsync();
        await EjecutarAsync(conexion, "SELECT pg_advisory_xact_lock($1)", LockDeNombresDeArticulos.ClaveDe(e.IdTenant));
        await EjecutarAsync(conexion, "UPDATE productos SET nombre = 'Nuevo' WHERE id_producto = $1", producto);

        var alta = PostArticuloAsync(
            e.Admin, Alta(e, null, new CaracteristicasDeArticulo(IdProducto: producto, NombrePersonalizado: false)));
        Assert.True(await EsperarPedidoDelLockDeNombresAsync(observador, e.IdTenant), "El alta no pidió el lock de nombres.");
        await transaccion.CommitAsync();

        Assert.Equal("Nuevo", (await LeerAsync<ArticuloListado>(await alta, HttpStatusCode.Created)).Nombre);
    }

    /// <summary>Una escritura de artículo en curso (lock compartido) frena a los renombres y a la edición de bases.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ElRenombreYLaEdicionDeBaseEsperanALasEscriturasDeArticulos(bool esBase)
    {
        using var e = await _apoyo.PrepararAsync($"lock-renombre-{esBase}");
        var producto = await CrearProductoAsync(e.Admin, "Viejo");
        var baseDeArticulos = await CrearBaseAsync(e.Admin, producto, null, null);

        await using var conexion = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var observador = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var transaccion = await conexion.BeginTransactionAsync();
        await EjecutarAsync(
            conexion, "SELECT pg_advisory_xact_lock_shared($1)", LockDeNombresDeArticulos.ClaveDe(e.IdTenant));

        var escritura = esBase
            ? e.Admin.PutAsJsonAsync(
                $"/api/articulos-base/{baseDeArticulos.Id}", new EdicionArticuloBase(IdProducto: producto), Json)
            : e.Admin.PutAsJsonAsync($"/api/catalogos/productos/{producto}", new ProductoAlta("Nuevo", null));
        Assert.True(await EsperarPedidoDelLockDeNombresAsync(observador, e.IdTenant), "No pidió el lock de nombres.");
        await transaccion.CommitAsync();

        Assert.Equal(HttpStatusCode.OK, (await escritura).StatusCode);
    }

    private static async Task EjecutarAsync(NpgsqlConnection conexion, string sql, object parametro)
    {
        await using var comando = new NpgsqlCommand(sql, conexion);
        comando.Parameters.AddWithValue(parametro);
        await comando.ExecuteNonQueryAsync();
    }
}
